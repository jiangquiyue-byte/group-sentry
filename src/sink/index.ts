import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { Config } from '../config/index.js';
import type { Store } from '../store/index.js';
import { forSharing, type Digest } from '../digest/index.js';
import { DeliveryError, destination, type Channel, type Request } from './channels.js';

type Receipt = { channel: Channel; state: 'sent' | 'skipped' | 'failed' | 'unknown'; detail: string };

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function fingerprints(digest: Digest) {
  // 同一秒不同候选在掩码后可能变成相同文本。保留其出现次数，避免漏掉其中一条。
  const seen = new Map<string, number>();
  return digest.entries.map(entry => {
    const id = hash([entry.time, entry.text]);
    const ordinal = seen.get(id) ?? 0;
    seen.set(id, ordinal + 1);
    return hash([id, ordinal]);
  });
}

function client(transport: typeof fetch, current: () => boolean, signal?: AbortSignal): Request {
  return async (url, method, headers, body, beforeWrite) => {
    for (let attempt = 1; ; attempt++) {
      if (beforeWrite) await beforeWrite();
      if (signal?.aborted) throw new DeliveryError('发送前已取消投递');
      if (!current()) throw new DeliveryError('配置已变更或不可读，已取消投递');
      const timeout = AbortSignal.timeout(10000);
      const response = await transport(url, {
        method, headers: { ...headers, 'Content-Type':'application/json' },
        ...(body === undefined ? {} : {body}), redirect:'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
      if (response.ok) {
        if (method !== 'GET') await response.body?.cancel();
        return response;
      }
      await response.body?.cancel();
      const status = response.status;
      const wait = Number(response.headers.get('retry-after') ?? 0) * 1000;
      // 网关报错时上游可能已经写入。Webhook 也不一定实施幂等键，不能盲目重试。
      if (method !== 'GET' && status >= 500) throw Error();
      const retriable = status === 429 || [500,502,503,504].includes(status);
      if (attempt >= 3 || !retriable || !Number.isFinite(wait) || wait > 10000) {
        throw new DeliveryError('HTTP ' + status);
      }
      try { await pause(Math.max(250 * 2 ** (attempt - 1), wait), undefined, { signal }); }
      catch (error) {
        if (signal?.aborted) throw new DeliveryError('等待重试时已取消投递');
        throw error;
      }
    }
  };
}

export async function deliver(config: Config, store: Store, digest: Digest,
  signal?: AbortSignal, transport: typeof fetch = fetch, current: () => boolean = () => true): Promise<Receipt[]> {
  const channels = (Object.keys(config.sink) as Channel[]).filter(name => config.sink[name].enabled);
  const shared = forSharing(digest);
  const ids = fingerprints(shared);
  return Promise.all(channels.map(async (channel): Promise<Receipt> => {
    if (!config.filter.enabled) return {channel, state:'failed', detail:'内容过滤已关闭，禁止投递'};
    if (!shared.entries.length) return {channel, state:'skipped', detail:'没有候选'};
    let claimed = '';
    try {
      const target = destination(channel, config.sink, shared.window);
      const key = hash([channel, target.target, digest.window.start, digest.window.end]);
      const claim = store.claimDelivery(key, ids);
      if (claim.state === 'sent') return {channel, state:'skipped', detail:'本期已投递'};
      if (claim.state === 'legacy') return {channel, state:'skipped', detail:'旧版已投递，无法逐条核对，请检查本期是否有迟到消息'};
      if (claim.state === 'pending') return {channel, state:'unknown', detail:'上次投递尚未确认，已阻止重复发送'};
      claimed = key;
      const missing = new Set(claim.missing);
      const entries = shared.entries.filter((_, index) => missing.has(ids[index]!));
      const batch = claim.supplement
        ? { window: shared.window, entries, hits: entries.reduce((sum, item) => sum + item.count, 0), supplement:true }
        : shared;
      const requestId = claim.supplement ? hash([key, claim.missing]) : key;
      await target.send(client(transport, current, signal), requestId, batch);
      store.finishDelivery(key, claim.missing);
      return {channel, state:'sent', detail:claim.supplement ? '已补发 ' + entries.length + ' 项' : '已投递'};
    } catch (error) {
      if (claimed && !(error instanceof DeliveryError)) {
        return {channel, state:'unknown', detail:'投递结果不确定，请核对目标后再处理'};
      }
      if (claimed) {
        try { store.finishDelivery(claimed, []); }
        catch { return {channel, state:'unknown', detail:'无法更新投递记录'}; }
      }
      return {channel, state:'failed', detail:error instanceof DeliveryError ? error.message : '渠道配置或数据库不可用'};
    }
  }));
}

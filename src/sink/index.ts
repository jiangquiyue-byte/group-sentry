import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { Config } from '../config/index.js';
import type { Store } from '../store/index.js';
import { forSharing, type Digest } from '../digest/index.js';
import { DeliveryError, destination, type Channel, type Request } from './channels.js';

type Receipt = { channel: Channel; state: 'sent' | 'skipped' | 'failed' | 'unknown'; detail: string };

function client(transport: typeof fetch, signal?: AbortSignal): Request {
  return async (url, method, headers, body) => {
    for (let attempt = 1; ; attempt++) {
      signal?.throwIfAborted();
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
      // Notion 追加没有幂等保证。服务端错误时不能判定是否已经写入。
      if (method === 'PATCH' && status >= 500) throw Error();
      const retriable = status === 429 || [500,502,503,504].includes(status);
      if (attempt >= 3 || !retriable || !Number.isFinite(wait) || wait > 10000) {
        throw new DeliveryError('HTTP ' + status);
      }
      await pause(Math.max(250 * 2 ** (attempt - 1), wait), undefined, { signal });
    }
  };
}

export async function deliver(config: Config, store: Store, digest: Digest,
  signal?: AbortSignal, transport: typeof fetch = fetch): Promise<Receipt[]> {
  const channels = (Object.keys(config.sink) as Channel[]).filter(name => config.sink[name].enabled);
  const shared = forSharing(digest);
  return Promise.all(channels.map(async (channel): Promise<Receipt> => {
    if (!config.filter.enabled) return {channel, state:'failed', detail:'内容过滤已关闭，禁止投递'};
    if (!shared.entries.length) return {channel, state:'skipped', detail:'没有候选'};
    let claimed = '';
    try {
      const target = destination(channel, config.sink, shared);
      const key = createHash('sha256').update(JSON.stringify([
        channel, target.target, digest.window.start, digest.window.end
      ])).digest('hex');
      const state = store.claimDelivery(key);
      if (state === 'sent') return {channel, state:'skipped', detail:'本期已投递'};
      if (state === 'pending') return {channel, state:'unknown', detail:'上次投递尚未确认，已阻止重复发送'};
      claimed = key;
      await target.send(client(transport, signal), key);
      store.finishDelivery(key, true);
      return {channel, state:'sent', detail:'已投递'};
    } catch (error) {
      if (claimed && !(error instanceof DeliveryError)) {
        return {channel, state:'unknown', detail:'投递结果不确定，请核对目标后再处理'};
      }
      if (claimed) {
        try { store.finishDelivery(claimed, false); }
        catch { return {channel, state:'unknown', detail:'无法更新投递记录'}; }
      }
      return {channel, state:'failed', detail:error instanceof DeliveryError ? error.message : '渠道配置或数据库不可用'};
    }
  }));
}

import { refine } from './llm.js';
import { redact, singleLine } from './privacy.js';
import type { Config } from '../config/index.js';
import type { Message } from '../adapter/event.js';
import { createFilter } from '../filter/index.js';
import type { Store } from '../store/index.js';
import { lastWindow } from '../scheduler/window.js';

export { redact } from './privacy.js';

export function summarize(config: Config, messages: Message[]) {
  const select = createFilter(config);
  const groups = new Map(config.adapter.groups.map((id, i) => [id, '群' + (i + 1)]));
  const items = new Map<string, {
    time: number; body: string; sources: Set<string>; reasons: string[]; count: number
  }>();
  let hits = 0;
  for (const m of messages) {
    const reasons = select(m);
    if (!reasons.length) continue;
    hits++;
    // 用脱敏前的完整文本折叠，避免把开头相同、截止时间不同的通知合并。
    const key = JSON.stringify([m.mentionAll, m.body]);
    const item = items.get(key) ?? {
      time: m.time, body: config.digest.redact ? redact(singleLine(m.body)) : singleLine(m.body),
      sources: new Set<string>(), reasons, count: 0
    };
    item.sources.add(groups.get(m.groupId)!);
    item.count++;
    items.set(key, item);
  }
  return { hits, items: [...items.values()] };
}

const priorityNames = { high: '优先查看', normal: '一般通知', low: '低优先级', pending: '待核对' };
const rank = { high: 0, pending: 1, normal: 2, low: 3 };

export async function buildDigest(config: Config, store: Store, now = new Date(), signal?: AbortSignal) {
  const { start, end } = lastWindow(config.scheduler, now);
  const { hits, items } = summarize(config, store.window(start, end));
  const { reviews, warnings } = await refine(config, items.map(item => item.body), signal);
  const enabled = config.digest.llm.enabled;
  const entries = items.map((item, index) => {
    const review = reviews.get(index + 1);
    const reasons = item.reasons.map(singleLine);
    return {
      source: review ? 'llm' : 'rules',
      time: item.time,
      groups: [...item.sources],
      count: item.count,
      reasons,
      ...(review ?? {
        priority: 'pending' as const,
        title: reasons.join('、'),
        summary: item.body,
        action: '回到来源群核对原通知'
      })
    };
  });
  entries.sort((a, b) => rank[a.priority] - rank[b.priority] || a.time - b.time);
  return {
    window: { start, end, timezone: config.scheduler.timezone },
    hits, entries, warnings: [...warnings],
    ai: { enabled, reviewed: reviews.size, fallback: enabled ? entries.length - reviews.size : 0 }
  };
}

export type Digest = Awaited<ReturnType<typeof buildDigest>>;

export function renderDigest(digest: Digest): string {
  const { window: { start, end, timezone }, entries, hits, ai, warnings } = digest;
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const when = (time: number) => format.format(time * 1000);
  const result = [
    ai.reviewed ? 'GroupSentry · AI 精筛摘要' : 'GroupSentry · 本地规则摘要',
    when(start) + ' 至 ' + when(end) + '（不含结束时刻，' + timezone + '）',
    '命中 ' + hits + ' 条，合并后 ' + entries.length + ' 项'
  ];
  if (ai.enabled) result.push('AI 精筛 ' + ai.reviewed + ' 项，规则回退 ' + ai.fallback + ' 项');
  for (const warning of warnings) result.push('提示 · ' + warning);
  for (const item of entries) {
    const repeated = item.count > 1 ? ' ×' + item.count : '';
    const heading = item.source === 'llm' ? priorityNames[item.priority] + ' · ' + item.title
      : (ai.enabled ? '待核对 · ' : '') + item.title;
    result.push('', when(item.time) + ' · ' + item.groups.join('、') + repeated + ' · ' + heading,
      '  ' + item.summary);
    if (item.source === 'llm') result.push('  建议 · ' + item.action);
  }
  return result.join('\n');
}

export async function report(config: Config, store: Store, now = new Date(), json = false, signal?: AbortSignal) {
  const digest = await buildDigest(config, store, now, signal);
  return json ? JSON.stringify(digest) : renderDigest(digest);
}

import { externalText, redact, singleLine } from './privacy.js';
import type { Config } from '../config/index.js';
import type { Message } from '../adapter/event.js';
import { createFilter } from '../filter/index.js';
import type { Store } from '../store/index.js';
import { lastWindow } from '../scheduler/window.js';

export { redact } from './privacy.js';

export function summarize(config: Config, messages: Iterable<Message>) {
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

export function buildDigest(config: Config, store: Store, now = new Date(), current = false) {
  const last = lastWindow(config.scheduler, now);
  const { start, end } = current
    ? { start: last.end, end: Math.floor(now.getTime() / 1000) + 1 }
    : last;
  const { hits, items } = summarize(config, store.messages(start, end));
  const entries = items.map(item => ({
    time: item.time, groups: [...item.sources], count: item.count,
    reasons: item.reasons.map(singleLine), text: item.body
  }));
  return { window: { start, end, timezone: config.scheduler.timezone }, hits, entries };
}

export type Digest = ReturnType<typeof buildDigest>;

export function forSharing(digest: Digest): Digest {
  return { ...digest, entries: digest.entries.map(entry => ({
    ...entry, text: externalText(entry.text), reasons: entry.reasons.map(externalText)
  })) };
}

export function renderDigest(digest: Digest): string {
  const { window: { start, end, timezone }, entries, hits } = digest;
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const when = (time: number) => format.format(time * 1000);
  const result = [
    'GroupSentry · 群消息候选',
    when(start) + ' 至 ' + when(end) + '（不含结束时刻，' + timezone + '）',
    '命中 ' + hits + ' 条，合并后 ' + entries.length + ' 项'
  ];
  for (const item of entries) {
    const repeated = item.count > 1 ? ' ×' + item.count : '';
    result.push('', when(item.time) + ' · ' + item.groups.join('、') + repeated +
      ' · ' + item.reasons.join('、'), '  ' + item.text);
  }
  return result.join('\n');
}

export function report(config: Config, store: Store, now = new Date(), json = false) {
  const digest = buildDigest(config, store, now);
  return json ? JSON.stringify(digest) : renderDigest(digest);
}

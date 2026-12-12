import { stripVTControlCharacters } from 'node:util';
import type { Config } from '../config/index.js';
import type { Message } from '../adapter/event.js';
import { createFilter } from '../filter/index.js';
import type { Store } from '../store/index.js';
import { lastWindow } from '../scheduler/window.js';

function singleLine(body: string) {
  return stripVTControlCharacters(body).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
}

export function redact(body: string): string {
  return body
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[邮箱]')
    .replace(/\d{17}[\dXx]|\d{15}(?!\d)/g, '[证件号]')
    .replace(/(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}/g, '[手机]')
    .replace(/(?:姓名|联系人|负责人)\s*[:：]\s*[\p{Script=Han}·]{2,8}/gu, '[姓名]')
    .replace(/\d{6,}/g, '[号码]');
}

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

export function report(config: Config, store: Store, now = new Date()): string {
  const { start, end } = lastWindow(config.scheduler, now);
  const format = new Intl.DateTimeFormat('sv-SE', {
    timeZone: config.scheduler.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const when = (time: number) => format.format(time * 1000);
  const { hits, items } = summarize(config, store.window(start, end));
  const result = [
    'GroupSentry · 本地规则摘要',
    when(start) + ' 至 ' + when(end) + '（不含结束时刻，' + config.scheduler.timezone + '）',
    '命中 ' + hits + ' 条，合并后 ' + items.length + ' 项'
  ];
  for (const item of items) {
    const repeated = item.count > 1 ? ' ×' + item.count : '';
    result.push('', when(item.time) + ' · ' + [...item.sources].join('、') + repeated +
      ' · ' + item.reasons.map(singleLine).join('、'), '  ' + item.body);
  }
  return result.join('\n');
}

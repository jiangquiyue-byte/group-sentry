import type { Message } from '../adapter/event.js';
import type { Config } from '../config/index.js';

export function createFilter(config: Config) {
  const rules = config.filter;
  const groups = new Set(config.adapter.groups);
  const allow = new Set(rules.allowSenders);
  const deny = new Set(rules.denySenders);
  const patterns = rules.patterns.map(source => new RegExp(source, 'u'));
  return (message: Message): string[] => {
    // 再次应用当前白名单，防止已移除群的历史记录出现在摘要中。
    if (!groups.has(message.groupId) || deny.has(message.senderId)
      || (allow.size && !allow.has(message.senderId))) return [];
    if (!rules.enabled) return ['未启用内容过滤'];
    const contains = (word: string) => message.body.includes(word);
    if (rules.exclude.some(contains)) return [];
    const reasons = rules.keywordGroups.filter(group => group.words.some(contains)).map(group => group.name);
    if (patterns.some(pattern => pattern.test(message.body))) reasons.push('正则');
    if (rules.mentionAll && message.mentionAll) reasons.push('@全体');
    return reasons;
  };
}

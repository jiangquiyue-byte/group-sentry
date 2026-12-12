import { z } from 'zod';
import { ids, nonempty } from '../config/fields.js';

const pattern = nonempty.refine(source => {
  try {
    new RegExp(source, 'u');
    return true;
  } catch {
    return false;
  }
}, '正则表达式无效');

export const filterSchema = z.strictObject({
  enabled: z.boolean(),
  keywordGroups: z.array(z.strictObject({
    name: nonempty,
    words: z.array(nonempty).min(1, '关键词组不能为空')
  })),
  exclude: z.array(nonempty),
  patterns: z.array(pattern),
  allowSenders: ids,
  denySenders: ids,
  mentionAll: z.boolean()
}).superRefine((rule, ctx) => {
  if (rule.enabled && !rule.keywordGroups.length && !rule.patterns.length && !rule.mentionAll) {
    ctx.addIssue({ code: 'custom', message: '启用过滤时至少设置一组关键词、正则或 @全体' });
  }
  if (rule.allowSenders.some(id => rule.denySenders.includes(id))) {
    ctx.addIssue({ code: 'custom', path: ['denySenders'], message: '发送者黑白名单不能重叠' });
  }
});

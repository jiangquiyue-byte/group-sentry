import { CronExpressionParser } from 'cron-parser';
import { z } from 'zod';
import { nonempty } from '../config/fields.js';

const timezone = nonempty.refine(zone => {
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}, '时区无效，请使用 Asia/Shanghai 等时区名称');

const cron = nonempty.refine(value => {
  if (value.split(/\s+/).length !== 5) return false;
  try {
    CronExpressionParser.parse(value);
    return true;
  } catch {
    return false;
  }
}, '请填写有效的五段 cron 表达式（分 时 日 月 星期）');

export const schedulerSchema = z.strictObject({
  timezone,
  cron: z.array(cron).min(1, '至少填写一个定时计划'),
  realtime: z.boolean()
});

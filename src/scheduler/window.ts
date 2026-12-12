import { CronExpressionParser } from 'cron-parser';
import type { Config } from '../config/index.js';

export function lastWindow(schedule: Config['scheduler'], now = new Date()) {
  function previous(before: number) {
    return Math.max(...schedule.cron.map(expression => CronExpressionParser.parse(expression, {
      currentDate: new Date(before), tz: schedule.timezone
    }).prev().getTime()));
  }
  // 精确到秒的事件使用 [start, end)，整点启动也包含刚结束的窗口。
  const end = previous(now.getTime() + 1);
  return { start: previous(end) / 1000, end: end / 1000 };
}

export function scheduleReports(schedule: Config['scheduler'], emit: (end: Date) => void | Promise<void>,
  started = new Date()) {
  function next(after: Date) {
    return Math.min(...schedule.cron.map(expression => CronExpressionParser.parse(expression, {
      currentDate: after, tz: schedule.timezone
    }).next().getTime()));
  }
  let due = next(started);
  return (now = new Date()) => {
    if (now.getTime() < due) return;
    // 从睡眠恢复时只打印最近一期，避免长时间离线后一口气输出过期内容。
    const { end } = lastWindow(schedule, now);
    due = next(now);
    return emit(new Date(end * 1000));
  };
}

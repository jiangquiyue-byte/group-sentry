import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { desktop, openBrowser } from './desktop.js';
import { freshImage, openViewer } from './viewer.js';

export type Health = 'healthy' | 'offline' | 'unknown' | 'collector' | 'config';
type Problem = Exclude<Health, 'healthy'> | 'scan';
type Incident = { since: number; last: number; lastScan: number };
const labels: Record<Problem, string> = {
  scan: 'QQ 需要手机扫码登录', offline: '协议端已离线',
  config: '配置不可读或数据库路径已改变',
  collector: '采集器未连接或心跳异常', unknown: '无法确认协议端或采集器状态'
};

export interface Options {
  title: string;
  stateFile: string;
  qrFile?: string;
  log: (message: string) => void;
  probe: () => Promise<Health>;
  browser?: typeof openBrowser;
  ui?: ReturnType<typeof desktop>;
}

export function monitor(options: Options) {
  const { stateFile, qrFile, log } = options;
  const browser = options.browser ?? openBrowser;
  const ui = options.ui ?? desktop(options.title, log);
  let viewer: Awaited<ReturnType<typeof openViewer>> | undefined;
  let incident: Incident | undefined;
  let opened = false;
  let lastImageAt = 0;
  let previous = '';
  try {
    const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (saved && [saved.since, saved.last, saved.lastScan].every(Number.isFinite)) incident = saved;
  } catch { /* 初次运行或状态文件损坏时重新检测 */ }

  function persist() {
    const value = JSON.stringify(incident ?? null);
    if (value === previous) return;
    try {
      mkdirSync(dirname(stateFile), { recursive: true });
      const tmp = stateFile + '.' + process.pid + '.tmp';
      writeFileSync(tmp, value, { mode: 0o600 });
      renameSync(tmp, stateFile);
      previous = value;
    } catch { log('提醒状态无法保存，继续本次巡检'); }
  }

  function closePage() {
    viewer?.close();
    viewer = undefined;
    opened = false;
  }

  async function check(now = Date.now()) {
    let health: Health;
    try { health = await options.probe(); }
    catch { health = 'unknown'; }
    const scan = (health === 'offline' || health === 'unknown') && !!freshImage(qrFile, now);
    // 换码可能先删除旧文件再写入新文件。间隙保留页面，图片接口仍逐次校验有效期。
    if (scan) lastImageAt = now;
    else if (health === 'healthy' || health === 'collector' || health === 'config' ||
      now < lastImageAt || now - lastImageAt > 180000) closePage();
    if (health === 'healthy') {
      if (incident?.last) {
        const minutes = Math.max(1, Math.ceil((now - incident.since) / 60000));
        ui.show('群消息采集已恢复，异常持续约 ' + minutes + ' 分钟。请核对期间是否有遗漏。', true);
      }
      incident = undefined;
      persist();
      return;
    }
    const kind = scan ? 'scan' : health;
    if (!incident || now < incident.since || now < incident.last) incident = { since:now, last:0, lastScan:0 };
    const elapsed = now - incident.since;
    // 普通断线先等一分钟，出现新登录码立即处理。换码不重复启动浏览器。
    if (scan && qrFile && !opened && (options.browser || process.platform === 'win32')) {
      try {
        viewer ??= await openViewer(qrFile);
        opened = await browser(viewer.url);
        log(opened ? '已请求浏览器打开本机扫码页' : '打开扫码页失败，下轮重试');
      } catch { log('启动扫码页失败，下轮重试'); }
    }
    const firstScan = scan && !incident.lastScan;
    if (firstScan || (!incident.last && elapsed >= 60000) ||
        (incident.last && now - incident.last >= 15 * 60000)) {
      const duration = elapsed >= 60000 ? '（已持续 ' + Math.floor(elapsed / 60000) + ' 分钟）' : '';
      const headline = labels[kind] + duration + '，可能漏收群通知。';
      const hint = scan ? (opened ? '请用手机 QQ 扫描刚打开的本机页面。' : '请打开协议端，检查登录二维码。')
        : health === 'config' ? '请检查配置文件并重启 collect 和 alerts。'
        : '请检查登录状态和采集器，恢复后会再次通知。';
      const reopen = scan && viewer && !firstScan ? () => {
        if (viewer && freshImage(qrFile)) void browser(viewer.url);
      } : undefined;
      ui.show(headline + '\n' + (reopen ? '是否重新打开本机扫码页？' : hint), false, reopen);
      incident.last = now;
      if (scan) incident.lastScan = now;
    }
    persist();
  }
  return { check, close() { closePage(); ui.clear(); } };
}

export async function runMonitor(options: Options, signal: AbortSignal) {
  const service = monitor(options);
  try {
    while (!signal.aborted) {
      const start = Date.now();
      await service.check();
      if (!signal.aborted) await wait(Math.max(1000, 30000 - (Date.now() - start)), undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally { service.close(); }
}

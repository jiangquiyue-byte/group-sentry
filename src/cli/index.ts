import { ConfigError, loadConfigSnapshot, type Config } from '../config/index.js';

function summary(config: Config): string {
  const { adapter, store, filter, digest, sink, scheduler } = config;
  const channels = Object.entries(sink).filter(([, c]) => c.enabled).map(([name]) => name);
  const state = (flag: boolean) => flag ? '开启' : '关闭';
  return [
    'GroupSentry · 配置校验通过（仅本地检查，未连接任何服务）',
    `OneBot ${adapter.mode === 'forward' ? '正向' : '反向'} WebSocket，白名单 ${adapter.groups.length} 个群`,
    `SQLite 保留 ${store.retentionDays} 天，过滤${state(filter.enabled)}，关键词 ${filter.keywordGroups.length} 组`,
    `脱敏${state(digest.redact)}，分发渠道 ${channels.join('、') || '无'}`,
    `定时计划 ${scheduler.cron.length} 条，外部投递需显式使用 --deliver`,
    ...(scheduler.realtime ? ['提示 · realtime 当前不生效，仅支持按时段读取和投递。'] : [])
  ].join('\n');
}

async function main(args: string[]) {
  const json = args.includes('--json');
  if (json) args.splice(args.indexOf('--json'), 1);
  const local = args.includes('--local');
  if (local) args.splice(args.indexOf('--local'), 1);
  const send = args.includes('--deliver');
  if (send) args.splice(args.indexOf('--deliver'), 1);
  const commands = ['check', 'dry-run', 'collect', 'doctor', 'digest', 'watch', 'init'];
  const command = commands.includes(args[0] ?? '') ? args.shift()! : 'check';
  const help = '用法  npm start -- [' + commands.join('|') + '] [配置文件路径] [--json] [--local|--deliver]';
  if (args[0] === '--help' || args[0] === '-h') return console.log(help);
  if ((json && !['digest', 'watch', 'dry-run'].includes(command)) ||
      (local && send) || ((local || send) && !['digest', 'watch'].includes(command)) ||
      args.length > 1 || args[0]?.startsWith('-') || (['dry-run', 'init'].includes(command) && args.length)) {
    throw new ConfigError(help);
  }
  if (command === 'init') {
    const { copyFile, constants } = await import('node:fs/promises');
    try {
      await copyFile(new URL('../../config.example.yaml', import.meta.url), 'config.yaml', constants.COPYFILE_EXCL);
    } catch {
      throw new ConfigError('无法新建 config.yaml，请检查文件是否已存在和目录权限。已有配置不会被覆盖。');
    }
    return console.log('已生成 config.yaml，请先修改示例群白名单和连接地址。');
  }
  if (command === 'dry-run') {
    const { demo } = await import('./demo.js');
    return console.log(await demo(json));
  }
  const { config, current } = await loadConfigSnapshot(args[0]);
  const changed = '配置已变更或不可读，已停止使用旧配置。请检查配置后重启命令。';
  if (command === 'check') return console.log(summary(config));
  const { Store } = await import('../store/index.js');
  const readOnly = command !== 'collect' && !send;
  if (send) {
    if (!config.filter.enabled) throw new ConfigError('投递前请开启内容过滤');
    if (!Object.values(config.sink).some(s => s.enabled)) throw new ConfigError('请先配置并开启投递渠道');
    const { existsSync } = await import('node:fs');
    if (!existsSync(config.store.path)) throw new ConfigError('没有可读取的数据库，请先启动 collect');
  }
  let store: InstanceType<typeof Store>;
  try {
    store = new Store(config.store.path, readOnly);
  } catch {
    throw new ConfigError('数据库不可用，请确认路径、权限及是否为 GroupSentry 独立库' +
      (readOnly ? '。首次使用请先启动 collect' : ''));
  }
  try {
    if (command === 'doctor') {
      const health = store.health();
      console.log('采集状态 · ' + health);
      if (health !== '近期收到事件') process.exitCode = 1;
    } else if (command === 'digest' || command === 'watch') {
      const { buildDigest, renderDigest } = await import('../digest/index.js');
      const output = async (end: Date, signal?: AbortSignal) => {
        if (!current()) throw new ConfigError(changed);
        const digest = buildDigest(config, store, end);
        console.log(json ? JSON.stringify(digest) : renderDigest(digest));
        if (!send) return;
        const { deliver } = await import('../sink/index.js');
        for (const receipt of await deliver(config, store, digest, signal, fetch, current)) {
          console.error(receipt.channel + ' · ' + receipt.detail);
          if (receipt.state === 'failed' || receipt.state === 'unknown') process.exitCode = 1;
        }
      };
      if (command === 'digest') return await output(new Date());
      const { scheduleReports } = await import('../scheduler/window.js');
      const { setTimeout: pause } = await import('node:timers/promises');
      const controller = new AbortController();
      const { signal } = controller;
      const stop = () => controller.abort();
      const tick = scheduleReports(config.scheduler, end => output(end, signal));
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      console.error('等待下一个定时时刻，按 Ctrl+C 停止。');
      try {
        while (!signal.aborted) {
          await pause(5000, undefined, { signal });
          if (!current()) throw new ConfigError(changed);
          await tick();
        }
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
      }
    } else {
      const { collect } = await import('../collector.js');
      let finish!: () => void;
      const done = new Promise<void>(resolve => { finish = resolve; });
      const stop = collect(config, store, () => {
        console.error(current() ? '监听或本地写入失败，采集已停止' : changed);
        process.exitCode = 1;
        finish();
      }, 1000, current);
      process.once('SIGINT', finish);
      process.once('SIGTERM', finish);
      console.log('已启动只读采集器，连接状态请用 npm run doctor 查看。按 Ctrl+C 停止。');
      await done;
      stop();
    }
  } finally {
    store.close();
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof ConfigError ? error.message : '运行失败，请检查本地配置及运行环境');
  process.exitCode = 1;
}

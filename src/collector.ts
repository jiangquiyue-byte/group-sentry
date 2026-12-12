import type { Config } from './config/index.js';
import { toMessage } from './adapter/event.js';
import { subscribe } from './adapter/socket.js';
import { Store, nowSeconds } from './store/index.js';

export function ingest(config: Config, store: Store) {
  const groups = new Set(config.adapter.groups);
  return (event: unknown, now = nowSeconds()) => {
    const message = toMessage(event, groups);
    if (!message || message.time < now - config.store.retentionDays * 86400
      || message.time > now + 300) return 'ignored';
    return store.insert(message) ? 'inserted' : 'duplicate';
  };
}

export function collect(config: Config, store: Store, failed: () => void, baseDelay = 1000,
  current: () => boolean = () => true) {
  const accept = ingest(config, store);
  let connected = false;
  let upstreamOffline = false;
  let lastFrame = 0;
  let lastCleanup = 0;
  function heartbeat() {
    try {
      if (!current()) return failed();
      const now = nowSeconds();
      if (now - lastCleanup >= 3600) {
        store.prune(now - config.store.retentionDays * 86400);
        lastCleanup = now;
      }
      store.beat(connected, lastFrame, now, upstreamOffline);
    } catch { failed(); }
  }

  const start = () => subscribe(config.adapter, {
    event(value) {
      try {
        if (!current()) return failed();
        const now = nowSeconds();
        accept(value, now);
        const previous = upstreamOffline;
        if (value && typeof value === 'object' && 'post_type' in value && value.post_type === 'meta_event'
            && 'meta_event_type' in value && value.meta_event_type === 'heartbeat'
            && 'status' in value && value.status && typeof value.status === 'object') {
          const status = value.status;
          const online = 'online' in status ? status.online : undefined;
          const good = 'good' in status ? status.good : undefined;
          if (online === false || good === false) upstreamOffline = true;
          else if (online === true || good === true) upstreamOffline = false;
        }
        const resumed = lastFrame === 0 || now - lastFrame > 180;
        lastFrame = now;
        if (resumed || previous !== upstreamOffline) heartbeat();
      } catch { failed(); }
    },
    state(isOpen) {
      connected = isOpen;
      // WebSocket 重连不能撤销上游的离线报告，等明确的正常心跳再恢复。
      lastFrame = 0;
      heartbeat();
    },
    failed
  }, baseDelay);
  store.acquireCollector();
  let stop: () => void;
  try { stop = start(); }
  catch (error) {
    store.releaseCollector();
    throw error;
  }
  const timer = setInterval(heartbeat, 30_000);
  heartbeat();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    stop();
    try { store.beat(false, lastFrame); }
    finally { store.releaseCollector(); }
  };
}

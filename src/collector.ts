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

export function collect(config: Config, store: Store, failed: () => void, baseDelay = 1000) {
  const accept = ingest(config, store);
  let connected = false;
  let lastFrame = 0;
  let lastCleanup = 0;
  function heartbeat() {
    try {
      const now = nowSeconds();
      if (now - lastCleanup >= 3600) {
        store.prune(now - config.store.retentionDays * 86400);
        lastCleanup = now;
      }
      store.beat(connected, lastFrame, now);
    } catch { failed(); }
  }

  const stop = subscribe(config.adapter, {
    event(value) {
      try {
        const now = nowSeconds();
        accept(value, now);
        const initial = lastFrame === 0;
        lastFrame = now;
        if (initial) heartbeat();
      } catch { failed(); }
    },
    state(isOpen) {
      connected = isOpen;
      lastFrame = 0;
      heartbeat();
    },
    failed
  }, baseDelay);
  const timer = setInterval(heartbeat, 30_000);
  heartbeat();
  return () => {
    clearInterval(timer);
    stop();
    store.beat(false, lastFrame);
  };
}

import WebSocket, { WebSocketServer } from 'ws';
import { addressIssue } from './config.js';
import { ConfigError, type Config } from '../config/index.js';

type Hooks = {
  event: (event: unknown) => void;
  state: (connected: boolean) => void;
  failed: () => void;
};

export function subscribe(adapter: Config['adapter'], hooks: Hooks, baseDelay = 1000, pingMs = 30_000) {
  const url = new URL(adapter.url);
  const token = adapter.tokenEnv && process.env[adapter.tokenEnv];
  if (adapter.tokenEnv && !token) throw new ConfigError('未设置 adapter.tokenEnv 指定的环境变量');
  const issue = addressIssue(adapter.mode, url);
  if (issue) throw new ConfigError(issue);
  const options = { maxPayload: 1024 * 1024, perMessageDeflate: false };
  const authorization = token ? 'Bearer ' + token : '';
  let stopped = false;
  let socket: WebSocket | undefined;
  let server: WebSocketServer | undefined;
  let retry: NodeJS.Timeout | undefined;
  let delay = baseDelay;

  function attach(ws: WebSocket) {
    socket = ws;
    // 休眠或断网时 TCP 不一定发出 close。控制帧只判断链路存活，不更新 QQ 在线状态。
    let waiting = false;
    let timer: NodeJS.Timeout | undefined;
    const alive = () => { waiting = false; };
    ws.on('pong', alive);
    const connected = () => {
      if (stopped) return ws.terminate();
      timer = setInterval(() => {
        if (stopped || ws.readyState !== WebSocket.OPEN) return;
        if (waiting) return ws.terminate();
        waiting = true;
        ws.ping();
      }, pingMs);
      hooks.state(true);
    };
    if (ws.readyState === WebSocket.OPEN) connected();
    else ws.once('open', connected);
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, binary) => {
      alive();
      if (binary || stopped) return;
      let value: unknown;
      try { value = JSON.parse(data.toString()); }
      catch { return; }
      if (!value || typeof value !== 'object' || !('post_type' in value)) return;
      delay = baseDelay;
      hooks.event(value);
    });
    ws.once('close', () => {
      clearInterval(timer);
      if (stopped) return;
      socket = undefined;
      hooks.state(false);
      if (adapter.mode === 'forward') {
        retry = setTimeout(connect, delay);
        delay = Math.min(60_000, delay * 2);
      }
    });
  }

  function connect() {
    attach(new WebSocket(url, {
      ...options, handshakeTimeout: 10_000,
      headers: authorization ? { Authorization: authorization } : {}
    }));
  }

  if (adapter.mode === 'forward') {
    connect();
  } else {
    server = new WebSocketServer({
      ...options, host: url.hostname.replace(/[\[\]]/g, ''), port: Number(url.port), path: url.pathname,
      verifyClient: ({ req }: { req: import('node:http').IncomingMessage }) =>
        !socket && (!authorization || req.headers.authorization === authorization)
    });
    server.on('error', hooks.failed);
    server.on('connection', attach);
  }
  return () => {
    stopped = true;
    clearTimeout(retry);
    socket?.terminate();
    server?.close();
  };
}

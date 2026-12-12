import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { Store, nowSeconds } from '../dist/store/index.js';
import { collect } from '../dist/collector.js';
import { loadConfig } from '../dist/config/index.js';

const config = await loadConfig('config.example.yaml');
const frame = (message_id, group_id = 1) => JSON.stringify({
  time: nowSeconds(), post_type: 'message', message_type: 'group',
  group_id, message_id, user_id: 9, message: '活动报名'
});
async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await pause(20);
  }
  assert.fail('等待模拟事件超时');
}

test('正向连接断开后自动恢复，重放不重复，采集端不发送应用消息', async t => {
  const db = new Store(':memory:');
  const server = new WebSocketServer({host:'127.0.0.1', port:0});
  await once(server, 'listening');
  const c = structuredClone(config);
  c.adapter.url = 'ws://127.0.0.1:' + server.address().port;
  let connections = 0, outbound = 0, failures = 0;
  server.on('connection', ws => {
    connections++;
    ws.on('message', () => outbound++);
    ws.send('invalid json');
    ws.send(frame(1, 3));
    ws.send(frame(1));
    if (connections === 1) ws.close();
    else ws.send(frame(2));
  });
  const stop = collect(c, db, () => failures++, 25);
  t.after(() => { stop(); db.close(); server.close(); });
  await until(() => db.window(0, nowSeconds()+2).length === 2);
  assert.equal(connections, 2);
  assert.equal(db.health(), '近期收到事件');
  assert.equal(outbound, 0);
  assert.equal(failures, 0);
});

test('反向连接校验令牌与路径，断开后可重新接入', async t => {
  const probe = new WebSocketServer({host:'127.0.0.1', port:0});
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const db = new Store(':memory:');
  const c = structuredClone(config);
  c.adapter.url = 'ws://127.0.0.1:' + port + '/events';
  c.adapter.mode = 'reverse';
  c.adapter.tokenEnv = 'GS_TEST_' + randomUUID().replaceAll('-', '');
  const token = randomUUID();
  process.env[c.adapter.tokenEnv] = token;
  let outbound = 0, failures = 0;
  const stop = collect(c, db, () => failures++);
  t.after(() => { stop(); db.close(); delete process.env[c.adapter.tokenEnv]; });
  const headers = { Authorization: 'Bearer ' + token };
  for (const [path, opts] of [['', {}], ['/bad', {headers}]]) {
    const bad = new WebSocket(c.adapter.url + path, opts);
    await assert.rejects(once(bad, 'open'), /Unexpected server response/);
  }
  for (const n of [1, 2]) {
    const ws = new WebSocket(c.adapter.url, { headers });
    ws.on('message', () => outbound++);
    await once(ws, 'open');
    ws.send(frame(n));
    await until(() => db.window(0, nowSeconds()+2).length === n);
    ws.close();
    await once(ws, 'close');
    await until(() => db.health() === '未连接');
  }
  assert.equal(outbound, 0);
  assert.equal(failures, 0);
});

test('拒绝对外反向监听，缺少约定令牌时不降级', () => {
  const c = structuredClone(config);
  c.adapter.mode = 'reverse';
  c.adapter.url = 'ws://0.0.0.0:3001/';
  const db = new Store(':memory:');
  try {
    assert.throws(() => collect(c, db, assert.fail), /本机地址/);
    c.adapter.url = 'ws://127.0.0.1:3001/';
    c.adapter.tokenEnv = 'GS_TEST_' + randomUUID().replaceAll('-', '');
    assert.throws(() => collect(c, db, assert.fail), /环境变量/);
  } finally { db.close(); }
});

test('半开连接无响应时释放并重连，空闲但回应控制帧的连接保持稳定', async t => {
  const { subscribe } = await import('../dist/adapter/socket.js');
  const server = new WebSocketServer({host:'127.0.0.1', port:0, autoPong:false});
  await once(server,'listening');
  let connections=0, dataFrames=0, pongs=0;
  server.on('connection', peer => {
    connections++;
    peer.on('message', () => dataFrames++);
    if (connections > 1) peer.on('ping', data => { pongs++; peer.pong(data); });
  });
  const stop = subscribe({...config.adapter,url:'ws://127.0.0.1:'+server.address().port},
    {state(){},event(){},failed:assert.fail}, 10, 80);
  t.after(()=>{ stop(); for(const peer of server.clients) peer.terminate(); server.close(); });
  await until(()=>pongs>=3);
  assert.equal(connections,2);
  assert.equal(dataFrames,0);
});

test('上游明确离线后，重连的生命周期事件不能提前宣告恢复', async t=>{
  const db=new Store(':memory:');
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const c=structuredClone(config);
  c.adapter.url='ws://127.0.0.1:'+server.address().port;
  const peers=[];
  server.on('connection', peer=>peers.push(peer));
  const stop=collect(c,db,assert.fail,15);
  t.after(()=>{stop();db.close();server.close();});
  const beat=online=>JSON.stringify({post_type:'meta_event',meta_event_type:'heartbeat',status:{online}});
  await until(()=>peers.length===1);
  peers[0].send(beat(false));
  await until(()=>db.alertHealth()==='offline');
  peers[0].close();
  await until(()=>peers.length===2);
  peers[1].send(JSON.stringify({post_type:'meta_event',meta_event_type:'lifecycle'}));
  // 收到后续消息证明前面的事件已处理。
  peers[1].send(frame(3));
  await until(()=>db.window(0,nowSeconds()+2).length===1);
  assert.equal(db.alertHealth(),'offline');
  peers[1].send(beat(true));
  await until(()=>db.alertHealth()==='healthy');
});

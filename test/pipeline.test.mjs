import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../dist/config/index.js';
import { toMessage } from '../dist/adapter/event.js';
import { ingest } from '../dist/collector.js';
import { Store } from '../dist/store/index.js';
import { createFilter } from '../dist/filter/index.js';
import { lastWindow, scheduleReports } from '../dist/scheduler/window.js';
import { summarize, report, redact } from '../dist/digest/index.js';
import { demo } from '../dist/cli/demo.js';

const config = await loadConfig('config.example.yaml');
const allowed = new Set(config.adapter.groups);
const date = new Date('2026-01-02T19:50:00+08:00');
const now = date.getTime() / 1000;
const event = (fields = {}) => ({
  post_type: 'message', message_type: 'group', group_id: 1, user_id: 9, message_id: -1,
  message: '校内比赛报名', time: now - 1, ...fields
});
const msg = fields => toMessage(event(fields), allowed);
const dbPath = (t, close = () => {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'gs-test-'));
  t.after(() => {
    close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return join(dir, 'test.db');
};

test('先拒绝非白名单、私聊和非群消息，再访问正文', () => {
  for (const fields of [{ group_id: 3 }, { message_type: 'private' }, { post_type: 'notice' }]) {
    const data = event(fields);
    Object.defineProperty(data, 'message', {get() { throw Error('不应处理正文'); }});
    assert.equal(toMessage(data, allowed), null);
  }
  for (const fields of [{message_id: undefined}, {message: ''}, {time: -5}, {user_id: null}]) {
    assert.equal(msg(fields), null);
  }
});

test('识别 CQ 和数组形式 @全体，不将普通提及、转义文本误判', () => {
  const select = createFilter(config);
  for (const message of ['[CQ:at,qq=all]', [{type: 'at', data: {qq: 'all'}}]]) {
    assert.deepEqual(select(msg({ message })), ['@全体']);
  }
  for (const message of ['[CQ:at,qq=7]', '&#91;CQ:at,qq=all&#93;', '@全体']) {
    assert.deepEqual(select(msg({ message })), []);
  }
  assert.equal(msg({ message: [{type: 'text', data: {text: '活动'}},
    {type: 'image', data: {url: 'PRIVATE_URL'}}] }).body, '活动');
});

test('关键词组、正则、排除词和发送者名单组合', () => {
  const c = structuredClone(config);
  c.filter.patterns = ['讲座[0-9]+'];
  c.filter.allowSenders = ['9'];
  c.filter.denySenders = ['8'];
  const select = createFilter(c);
  assert.deepEqual(select(msg({ message: '讲座2报名，提交表格' })), ['比赛与活动', '班级通知', '正则']);
  assert.deepEqual(select(msg({ message: '讲座1' })), ['正则']);
  assert.deepEqual(select(msg({ message: '广告 [CQ:at,qq=all] 报名' })), []);
  assert.deepEqual(select(msg({ user_id: 7 })), []);
  assert.deepEqual(select(msg({ user_id: 8 })), []);
  c.filter.allowSenders = [];
  c.filter.enabled = false;
  assert.deepEqual(createFilter(c)(msg({ user_id: 8 })), []);
  assert.deepEqual(createFilter(c)(msg({ message: '闲聊' })), ['未启用内容过滤']);
  c.adapter.groups = ['2'];
  assert.deepEqual(createFilter(c)(msg({})), []);
});

test('SQLite 重启后去重，同 ID 不同群保留，过期清理边界正确', t => {
  let second;
  const file = dbPath(t, () => second?.close());
  const first = new Store(file);
  assert.equal(ingest(config, first)(event(), now), 'inserted');
  first.close();
  second = new Store(file);
  const accept = ingest(config, second);
  assert.equal(accept(event(), now), 'duplicate');
  assert.equal(accept(event({ group_id: 2 }), now), 'inserted');
  assert.equal(accept(event({ time: now - 31 * 86400, message_id: 3 }), now), 'ignored');
  assert.equal(accept(event({ time: now + 301, message_id: 4 }), now), 'ignored');
  assert.equal(second.window(0, now).length, 2);
  assert.equal(second.prune(now - 1), 0);
  assert.equal(second.prune(now), 2);
});

test('拒绝打开其他用途的数据库，现有表不受影响', t => {
  const file = dbPath(t);
  const original = new DatabaseSync(file);
  original.exec('CREATE TABLE unrelated(id TEXT)');
  original.close();
  assert.throws(() => new Store(file), /不属于/);
  const verify = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(verify.prepare('SELECT name FROM sqlite_schema').all().map(r => r.name), ['unrelated']);
  verify.close();
});

test('心跳与连接事件分开检查，只读巡检不执行写入', t => {
  let db, reader;
  const file = dbPath(t, () => { reader?.close(); db?.close(); });
  db = new Store(file);
  reader = new Store(file, true);
  assert.equal(reader.health(now), '未启动');
  db.beat(true, now, now);
  assert.equal(reader.health(now), '近期收到事件');
  assert.equal(reader.health(now + 181), '采集心跳过期');
  db.beat(true, now - 181, now);
  assert.match(reader.health(now), /静默/);
  db.beat(false, now, now);
  assert.equal(reader.health(now), '未连接');
  assert.throws(() => reader.prune(now));
});

test('跨日早报、晚报使用相邻半开区间，整点消息只入下一期', async t => {
  const db = new Store(':memory:');
  t.after(() => db.close());
  const morning = lastWindow(config.scheduler, new Date('2026-01-02T11:50:00+08:00'));
  const evening = lastWindow(config.scheduler, date);
  assert.deepEqual(morning, { start: now - 86400, end: now - 8 * 3600 });
  assert.deepEqual(evening, { start: morning.end, end: now });
  assert.deepEqual(lastWindow(config.scheduler, new Date(date.getTime() - 1)), morning);
  for (const time of [morning.start, morning.end, evening.end]) db.insert(msg({message_id: time, time}));
  assert.deepEqual(db.window(morning.start, morning.end).map(m => m.time), [morning.start]);
  assert.deepEqual(db.window(evening.start, evening.end).map(m => m.time), [morning.end]);
  assert.match(await report(config, db, date), /命中 1 条/);
  assert.equal(lastWindow({...config.scheduler, timezone:'UTC'}, date).end, now);
});

test('完整正文折叠，保留相同开头不同截止时间的通知', () => {
  const prefix = '比赛报名通知'.repeat(8);
  const rows = [msg({message: prefix+'周一'}), msg({message: prefix+'周二'}), msg({group_id: 2, message: prefix+'周一'})];
  const {hits, items} = summarize(config, rows);
  assert.equal(hits, 3);
  assert.equal(items.length, 2);
  assert.deepEqual([...items[0].sources], ['群1','群2']);
});

test('掩码仅作用于摘要，不覆盖本地原文', () => {
  assert.equal(redact('联系人：示例甲 199-0000-0000 00000000000000000X demo@example.org'),
    '[姓名] [手机] [证件号] [邮箱]');
  const original = msg({message: '报名 demo@example.org'});
  assert.equal(summarize(config, [original]).items[0].body, '报名 [邮箱]');
  assert.equal(original.body, '报名 demo@example.org');
});

test('演示全程使用固定样例', async () => {
  const text = await demo();
  assert.match(text, /入库 5 条，重复 1 条，忽略 1 条/);
  assert.match(text, /命中 3 条，合并后 2 项/);
  assert.doesNotMatch(text, /example.invalid|群外|广告|晚上/);
});

test('定时输出每个时刻只触发一次，睡眠跨过多期只输出最新一期', () => {
  const events = [];
  const tick = scheduleReports(config.scheduler, end => events.push(end.getTime()),
    new Date(date.getTime() - 1000));
  tick(new Date(date.getTime() - 500));
  assert.deepEqual(events, []);
  tick(date);
  tick(new Date(date.getTime() + 5000));
  assert.deepEqual(events, [date.getTime()]);
  tick(new Date(date.getTime() + 86400001));
  assert.deepEqual(events, [date.getTime(), date.getTime() + 86400000]);
});

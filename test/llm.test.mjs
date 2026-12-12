import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { stringify } from 'yaml';
import { loadConfig, configSchema } from '../dist/config/index.js';
import { buildDigest, renderDigest, report } from '../dist/digest/index.js';
import { Store } from '../dist/store/index.js';
import { lastWindow } from '../dist/scheduler/window.js';

const base = await loadConfig('config.example.yaml');
const now = new Date('2026-01-02T19:50:00+08:00');
const { start } = lastWindow(base.scheduler, now);
const review = (id, priority = 'normal') => ({
  id, priority, title: '通知' + id, summary: '请核对报名时间', action: '查看活动安排'
});
const wrap = content => JSON.stringify({ choices: [{ message: { content } }] });
const answer = items => wrap(JSON.stringify({ items }));

async function setup(t, reply) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ raw, headers: req.headers, url: req.url, method: req.method });
    reply(res, requests.length);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env = 'GS_MOCK_' + randomUUID().replaceAll('-', '');
  const key = randomUUID();
  process.env[env] = key;
  const config = structuredClone(base);
  config.digest.llm = {
    enabled: true, model: 'mock', apiKeyEnv: env,
    baseURL: 'http://127.0.0.1:' + server.address().port + '/v1/',
    timeoutMs: 3000, maxBatches: 4
  };
  const store = new Store(':memory:');
  t.after(() => {
    delete process.env[env];
    server.closeAllConnections();
    server.close();
    store.close();
  });
  let i = 0;
  const add = (body, groupId = '1') => store.insert({
    groupId, senderId: '98765', messageId: String(++i), time: start+i, mentionAll: false, body
  });
  return { config, store, add, key, requests };
}

test('只外发去重后的命中文本和临时编号，分级排序后仍使用本地来源、时间', async t => {
  const { config, store, add, key, requests } = await setup(t, res => {
    res.end(wrap('\x60\x60\x60json\n' + JSON.stringify({ items: [
      { ...review(2, 'high'), action: '查收 demo@example.org\n不要回信' },
      review(1, 'low')
    ] }) + '\n\x60\x60\x60'));
  });
  config.digest.redact = false;
  const body = '比赛报名 联系人：虚构甲 199-0000-0000 demo@example.org https://example.org/invite?key=PRIVATE';
  add(body);
  add(body, '2');
  add('不相关聊天');
  add('广告 报名');
  add('比赛 外部群', '3');
  add('提交材料', '2');
  const digest = await buildDigest(config, store, now);
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.authorization, 'Bearer ' + key);
  const api = JSON.parse(request.raw);
  assert.equal(api.model, 'mock');
  assert.equal(api.messages[0].role, 'system');
  assert.deepEqual(JSON.parse(api.messages[1].content), [
    {id:1, text:'比赛报名 [姓名] [手机] [邮箱] [链接]'}, {id:2, text:'提交材料'}
  ]);
  assert.doesNotMatch(request.raw, /虚构甲|example|199-|PRIVATE|不相关|广告|外部群|98765|群1|比赛与活动/);
  assert.ok(!request.raw.includes(key));
  assert.equal(digest.hits, 3);
  assert.deepEqual(digest.ai, { enabled: true, reviewed: 2, fallback: 0 });
  assert.deepEqual(digest.entries.map(e => e.priority), ['high','low']);
  assert.deepEqual(digest.entries[0].groups, ['群2']);
  assert.equal(digest.entries[0].time, start + 6);
  assert.deepEqual(digest.entries[1].groups, ['群1','群2']);
  assert.equal(digest.entries[1].count, 2);
  assert.match(renderDigest(digest), /优先查看 · 通知2/);
  assert.match(renderDigest(digest), /建议 · 查收 \[邮箱\] 不要回信/);
  assert.equal(store.window(start,start+10)[0].body, body);
});

test('模型漏项、编号重复、越界和额外字段不能覆盖本地数据', async t => {
  const { config, store, add } = await setup(t, res => res.end(answer([
    review(1), review(1), review(2, 'high'), { ...review(3), groups:['伪造来源'] }, review(99)
  ])));
  for (let i = 1; i <= 4; i++) add('报名' + i);
  const digest = JSON.parse(await report(config, store, now, true));
  assert.deepEqual(digest.ai, { enabled:true, reviewed:1, fallback:3 });
  assert.equal(digest.entries.length, 4);
  assert.equal(digest.entries[0].title, '通知2');
  assert.deepEqual(digest.entries.slice(1).map(e=>e.summary), ['报名1', '报名3', '报名4']);
  assert.doesNotMatch(JSON.stringify(digest), /伪造来源|通知99/);
});

for (const [name, reply, warning] of [
  ['限流', res => res.writeHead(429).end('PRIVATE_DETAIL'), /429/],
  ['非 JSON 响应', res => res.end('PRIVATE_DETAIL'), /响应格式/],
  ['无效内容', res => res.end(wrap('PRIVATE_DETAIL')), /响应格式/],
  ['超大响应', res => res.end('x'.repeat(270000)), /响应格式/],
  ['请求超时', () => {}, /超时/],
  ['连接中断', res => res.destroy(), /连接失败/],
  ['阻止重定向', res => res.writeHead(307,{ Location:'/other' }).end(), /连接失败/]
]) {
  test(name + '时保留全部规则条目，不输出接口错误正文或密钥', async t => {
    const { config, store, add, requests, key } = await setup(t, reply);
    if (name === '请求超时') config.digest.llm.timeoutMs = 200;
    for (let i = 0; i < 12; i++) add('报名' + i + ' sample@example.org');
    const d = await buildDigest(config, store, now);
    assert.equal(d.entries.length, 12);
    assert.equal(d.ai.fallback, 12);
    assert.equal(requests.length, 1);
    assert.match(renderDigest(d), warning);
    assert.match(renderDigest(d), /报名11 \[邮箱\]/);
    assert.doesNotMatch(JSON.stringify(d), /example.org|PRIVATE_DETAIL/);
    assert.ok(!JSON.stringify(d).includes(key));
  });
}

test('无命中、关闭模型、关闭初筛或无密钥均不发请求', async t => {
  const {config, store, add, requests} = await setup(t, res => res.end(answer([])));
  const run = () => buildDigest(config, store, now);
  assert.equal((await run()).entries.length, 0);
  add('比赛报名');
  config.digest.llm.enabled = false;
  assert.equal((await run()).ai.fallback, 0);
  config.digest.llm.enabled = true;
  config.filter.enabled = false;
  assert.match(renderDigest(await run()), /未开启内容过滤/);
  config.filter.enabled = true;
  delete process.env[config.digest.llm.apiKeyEnv];
  assert.match(renderDigest(await run()), /未设置模型密钥/);
  assert.equal(requests.length, 0);
});

test('限制批次与文本长度，不截断长通知，后一批故障不影响前一批', async t => {
  const {config, store, add, requests} = await setup(t, (res, n) => {
    if (n === 1) res.end(answer(Array.from({length:8},(_,i)=>review(i+2))));
    else res.writeHead(503).end();
  });
  config.digest.llm.maxBatches = 2;
  add('比赛' + '长'.repeat(1500) + '截止');
  for (let i = 0; i < 20; i++) add('报名' + i);
  const result = await buildDigest(config, store, now);
  assert.equal(requests.length, 2);
  assert.doesNotMatch(requests[0].raw, /长/);
  assert.equal(result.ai.reviewed, 8);
  assert.equal(result.ai.fallback, 13);
  assert.equal(result.entries.length, 21);
  assert.match(renderDigest(result), /长截止/);
  assert.match(renderDigest(result), /批次上限/);
});

test('非本机接口使用 HTTPS，拒绝地址携带密钥，超时和批次必须在范围内', () => {
  const config = structuredClone(base);
  config.digest.llm = {enabled:true, model:'mock', apiKeyEnv:'MOCK_KEY', baseURL:'https://example.invalid/v1'};
  const valid = configSchema.parse(config);
  assert.equal(valid.digest.llm.timeoutMs, 15000);
  assert.equal(valid.digest.llm.maxBatches, 4);
  for (const change of [{baseURL:'http://example.invalid/v1'}, {baseURL:'https://example.invalid/v1?key=something'},
    {baseURL:'not-a-url'}, {timeoutMs: 0}, {maxBatches:21}]) {
    const copy = structuredClone(config);
    Object.assign(copy.digest.llm, change);
    assert.equal(configSchema.safeParse(copy).success, false);
  }
});

test('真实 CLI 读取磁盘库，--local 禁止请求，--json 仅向标准输出写一份摘要', async t => {
  const { config, requests } = await setup(t, res => res.end(answer([review(1, 'high')])));
  const cwd = mkdtempSync(join(tmpdir(), 'gs-digest-'));
  t.after(() => rmSync(cwd, { recursive:true, force:true, maxRetries:3 }));
  writeFileSync(join(cwd, 'config.yaml'), stringify(config));
  const db = new Store(join(cwd, config.store.path));
  try {
    const { start, end } = lastWindow(config.scheduler);
    // 同时覆盖相邻两期，避免测试恰好跨过整点时刻。
    for (const time of [start, end]) {
      db.insert({ groupId:'1', messageId:String(time), senderId:'5', time,
        body:'比赛报名 sample@example.org', mentionAll:false });
    }
  } finally { db.close(); }
  const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
  const run = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args, '--json'], { cwd, timeout:10000 });
    return JSON.parse(stdout);
  };
  assert.equal((await run('dry-run')).ai.enabled, false);
  const local = await run('digest','--local');
  assert.equal(local.entries[0].source, 'rules');
  assert.equal(requests.length, 0);
  const ai = await run('digest');
  assert.equal(requests.length, 1);
  assert.equal(ai.entries[0].priority, 'high');
  assert.equal(ai.entries[0].source, 'llm');
  assert.equal(ai.entries[0].time, local.entries[0].time);
  assert.doesNotMatch(requests[0].raw, /sample@example/);
});

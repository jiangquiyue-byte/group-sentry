import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Store, nowSeconds } from '../dist/store/index.js';
import { lastWindow } from '../dist/scheduler/window.js';

const main = fileURLToPath(new URL('../dist/mcp/index.js', import.meta.url));
async function connect(t, arg) {
  const client = new Client({ name:'fixture', version:'1.0.0' });
  const transport = new StdioClientTransport({ command:process.execPath, args:[main, arg], stderr:'ignore' });
  await client.connect(transport);
  t.after(() => client.close());
  return client;
}

test('MCP 只提供两个只读工具，虚构数据可分页，不包含自动判断', async t => {
  const client = await connect(t, '--demo');
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['groupsentry_candidates','groupsentry_status']);
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint));
  const status = await client.callTool({ name:'groupsentry_status', arguments:{} });
  assert.equal(status.structuredContent.demo, true);
  const page = args => client.callTool({ name:'groupsentry_candidates', arguments:args });
  const a = (await page({limit:1})).structuredContent;
  assert.equal(a.total, 2);
  assert.equal(a.nextOffset, 1);
  assert.deepEqual(a.entries[0].groups, ['群1','群2']);
  assert.equal(a.entries[0].count, 2);
  assert.match(a.entries[0].text, /\[邮箱\]/);
  assert.deepEqual(Object.keys(a.entries[0]).sort(), ['count','groups','reasons','text','time','truncated']);
  const b = (await page({offset:a.nextOffset})).structuredContent;
  assert.equal(b.nextOffset, null);
  assert.deepEqual(b.entries[0].reasons, ['@全体']);
  assert.equal((await page({limit:100})).isError, true);
  assert.equal((await page({path:'another.db'})).isError, true);
});

test('同一 MCP 进程重读白名单，强制脱敏、忽略旧配置，禁用规则时拒绝读取', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gs-mcp-'));
  const config = parse(readFileSync('config.example.yaml', 'utf8'));
  const file = join(dir,'config.yaml');
  config.digest = { redact:false, llm:{ enabled:true } };
  const save = () => writeFileSync(file, stringify(config));
  save();
  const db = new Store(join(dir,config.store.path));
  const {start,end} = lastWindow(config.scheduler);
  const times = new Set([start, end, nowSeconds()]);
  for (const time of times) db.insert({ groupId:'1', senderId:'5', messageId:String(time), time,
    body:'报名 demo@example.org https://example.invalid/private', mentionAll:false });
  db.close();
  const client = await connect(t, file);
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const call = (window='latest') => client.callTool({ name:'groupsentry_candidates', arguments:{window} });
  for (const window of ['latest','current']) {
    const r = await call(window);
    assert.equal(r.structuredContent.entries[0].text,'报名 [邮箱] [链接]');
    assert.doesNotMatch(JSON.stringify(r),/example|private|senderId|messageId/);
  }
  const page = args => client.callTool({ name:'groupsentry_candidates', arguments:args });
  const writer = new Store(join(dir, config.store.path));
  const add = (time, body) => writer.insert({groupId:'1',senderId:'5',messageId:'m'+time,time,
    body:'报名 '+body,mentionAll:false});
  const boundary = lastWindow(config.scheduler).start;
  let first;
  try {
    add(boundary+20,'A');
    add(boundary+40,'B');
    first = (await page({limit:2})).structuredContent;
    add(boundary+10,'迟到');
  } finally { writer.close(); }
  const next = (await page({snapshot:first.snapshot,offset:first.nextOffset})).structuredContent;
  assert.equal(next.total,3);
  assert.equal(next.entries[0].text,'报名 B');
  assert.equal(next.nextOffset,null);
  const updated = (await page({limit:1})).structuredContent;
  assert.equal(updated.total,4);
  assert.equal((await page({snapshot:first.snapshot,offset:2})).isError,true);
  config.adapter.groups = ['2'];
  save();
  assert.equal((await page({snapshot:updated.snapshot,offset:1})).isError,true);
  assert.equal((await call()).structuredContent.total,0);
  config.filter.enabled = false;
  save();
  assert.equal((await call()).isError,true);
});

test('同一窗口连续发起查询后，缺少快照的翻页不能误读另一份结果',async t=>{
  const client=await connect(t,'--demo');
  const page=args=>client.callTool({name:'groupsentry_candidates',arguments:args});
  const a=(await page({limit:1})).structuredContent;
  const b=(await page({limit:1})).structuredContent;
  assert.notEqual(a.snapshot,b.snapshot);
  assert.equal((await page({offset:a.nextOffset})).isError,true);
  const next=await page({offset:b.nextOffset,snapshot:b.snapshot});
  assert.equal(next.structuredContent.entries[0].text,'[@全体] 明天改到二楼集合');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { sample } from '../dist/cli/demo.js';
import { buildDigest } from '../dist/digest/index.js';
import { deliver } from '../dist/sink/index.js';
import { Store } from '../dist/store/index.js';
import { lastWindow } from '../dist/scheduler/window.js';

async function fixture(t) {
  const { config, store, now } = await sample();
  const key = 'GS_' + randomUUID().replaceAll('-', '');
  const hook = key + '_WEBHOOK';
  process.env[key] = randomUUID();
  process.env[hook] = 'https://example.invalid/events?token=PRIVATE';
  t.after(() => { store.close(); delete process.env[key]; delete process.env[hook]; });
  config.sink = {
    notion: { enabled:true, tokenEnv:key, pageId:randomUUID() },
    github: { enabled:true, tokenEnv:key, repository:'example/inbox', path:'daily notes/' },
    webhook: { enabled:true, urlEnv:hook }
  };
  const digest = buildDigest(config,store,now);
  digest.entries[0].text = '报名 demo@example.invalid https://example.invalid/PRIVATE';
  return { config, store, digest, hook };
}

test('三渠道并行、脱敏，私有仓库只新建，同一目标同一期仅投递一次', async t => {
  const {config, store, digest} = await fixture(t);
  const sent = [];
  const mock = async (url, opts) => {
    sent.push({url,...opts});
    return Response.json({private:true});
  };
  const run = () => deliver(config, store, digest, undefined, mock);
  const first = run();
  const simultaneous = await run();
  assert.ok(simultaneous.every(r => r.state==='unknown'));
  assert.ok((await first).every(r => r.state==='sent'));
  assert.ok((await run()).every(r => r.state==='skipped'));
  assert.equal(sent.length,4);
  assert.ok(sent.every(r => r.redirect==='error'));
  const patch = sent.find(r => r.method==='PATCH');
  assert.match(patch.url,/^https:\/\/api.notion.com\/v1\/blocks\/[a-f0-9]{32}\/children$/);
  assert.match(JSON.parse(patch.body).children[0].paragraph.rich_text[0].text.content,/报名 \[邮箱\] \[链接\]/);
  const put = sent.find(r => r.method==='PUT');
  assert.match(put.url,/contents\/daily%20notes\/digest-\d+-\d+\.json$/);
  assert.ok(!('sha' in JSON.parse(put.body)));
  const json = Buffer.from(JSON.parse(put.body).content,'base64').toString('utf8');
  const post = sent.find(r => r.method==='POST');
  assert.match(post.headers['Idempotency-Key'],/^[a-f0-9]{64}$/);
  assert.deepEqual(JSON.parse(json),JSON.parse(post.body));
  assert.doesNotMatch(json,/PRIVATE|example.invalid/);
  assert.match(digest.entries[0].text,/PRIVATE/);
});

test('拒绝向公开仓库写入，限流最多尝试三次，其他渠道可独立成功', async t => {
  const {config, store, digest} = await fixture(t);
  const calls = [];
  const mock = async (_,opts) => {
    calls.push(opts.method);
    if (opts.method==='GET') return Response.json({private:false});
    if (opts.method==='POST') return new Response('PRIVATE', {status:429});
    return Response.json({});
  };
  const result = await deliver(config, store, digest, undefined, mock);
  assert.deepEqual(result.map(r=>r.state),['sent','failed','failed']);
  assert.equal(calls.filter(x=>x==='POST').length,3);
  assert.equal(calls.includes('PUT'),false);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  const again = await deliver(config,store,digest,undefined,async () => Response.json({private:true}));
  assert.deepEqual(again.map(r=>r.state),['skipped','sent','sent']);
});

test('未配置凭据、无命中、关闭过滤、非法地址时不投递', async t => {
  const {config, store, digest, hook} = await fixture(t);
  let calls = 0;
  const run = () => deliver(config,store,digest,undefined,async()=>{calls++;return Response.json({});});
  config.filter.enabled = false;
  assert.ok((await run()).every(r=>r.state==='failed'));
  config.filter.enabled = true;
  delete process.env[config.sink.notion.tokenEnv];
  process.env[hook] = 'http://example.invalid/PRIVATE';
  assert.ok((await run()).every(r=>r.state==='failed'));
  digest.entries = [];
  assert.ok((await run()).every(r=>r.state==='skipped'));
  assert.equal(calls,0);
});

test('Notion 拆分长段落，连接中断后保留待确认标记，避免重复追加', async t => {
  const {config, store, digest} = await fixture(t);
  config.sink.github.enabled = config.sink.webhook.enabled = false;
  digest.entries[0].text = '活动'.repeat(2500);
  const calls = [];
  const fail = async (_,opts) => { calls.push(opts); throw Error('PRIVATE'); };
  const run = () => deliver(config,store,digest,undefined,fail);
  assert.equal((await run())[0].state,'unknown');
  assert.equal((await run())[0].state,'unknown');
  assert.equal(calls.length,1);
  const blocks = JSON.parse(calls[0].body).children;
  assert.ok(blocks.length>=3);
  assert.ok(blocks.every(b=>b.paragraph.rich_text[0].text.content.length<=1800));
});

test('真实 CLI 仅 --deliver 才投递到本机 Webhook，重启后跳过已送达窗口', async t => {
  const {config,hook} = await fixture(t);
  config.sink.github.enabled = config.sink.notion.enabled = false;
  const calls = [];
  const srv = createServer(async(req,res) => {
    let body='';
    for await (const part of req) body+=part;
    calls.push(JSON.parse(body));
    res.writeHead(204).end();
  });
  srv.listen(0,'127.0.0.1');
  await once(srv,'listening');
  process.env[hook]='http://127.0.0.1:'+srv.address().port+'/events';
  const dir=mkdtempSync(join(tmpdir(),'gs-hook-'));
  t.after(()=>{srv.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  config.store.path=join(dir,'test.db');
  config.digest.redact=false;
  writeFileSync(join(dir,'config.yaml'),stringify(config));
  const store=new Store(config.store.path);
  const {start,end}=lastWindow(config.scheduler);
  for(const time of [start,end]) store.insert({
    groupId:'1', senderId:'9', time, messageId:String(time), mentionAll:false, body:'报名 cli@example.invalid'
  });
  store.close();
  const cli=fileURLToPath(new URL('../dist/cli/index.js',import.meta.url));
  const run=(...args)=>promisify(execFile)(process.execPath,[cli,'digest','--json',...args],{cwd:dir,timeout:10000});
  await run();
  await run('--local');
  await assert.rejects(run('--local','--deliver'));
  assert.equal(calls.length,0);
  const sent = await run('--deliver');
  assert.match(sent.stderr,/已投递/);
  assert.equal(JSON.parse(sent.stdout).entries[0].text,'报名 cli@example.invalid');
  assert.equal(calls[0].entries[0].text,'报名 [邮箱]');
  const repeat = await run('--deliver');
  assert.match(repeat.stderr,/本期已投递/);
  assert.equal(calls.length,1);
  const writer = new Store(config.store.path);
  writer.insert({ groupId:'1', senderId:'9', time:start+5, messageId:'77', mentionAll:false, body:'报名补充' });
  writer.close();
  const extra = await run('--deliver');
  assert.match(extra.stderr,/已补发 1 项/);
  assert.equal(calls.length,2);
  assert.equal(calls[1].entries.length,1);
  assert.equal(calls[1].entries[0].text,'报名补充');
  assert.equal(calls[1].supplement,true);
  await run('--deliver');
  assert.equal(calls.length,2);
});

test('补发与原批次分开去重，补发失败后只重试未确认的新增项', async t => {
  const {config,store,digest}=await fixture(t);
  const requests=[];
  let reject=false;
  const mock = async(url,opts) => {
    requests.push({url,...opts});
    if (reject && opts.method==='POST') return new Response('', {status:400});
    return Response.json({private:true});
  };
  const run=()=>deliver(config,store,digest,undefined,mock);
  await run();
  digest.entries.push({...digest.entries[0], text:'新报名',time:digest.window.start+2,count:1});
  reject=true;
  assert.deepEqual((await run()).map(r=>r.state),['sent','sent','failed']);
  reject=false;
  assert.deepEqual((await run()).map(r=>r.state),['skipped','skipped','sent']);
  const posts=requests.filter(r=>r.method==='POST');
  assert.notEqual(posts[0].headers['Idempotency-Key'],posts[1].headers['Idempotency-Key']);
  assert.equal(posts[1].headers['Idempotency-Key'],posts[2].headers['Idempotency-Key']);
  assert.equal(JSON.parse(posts[2].body).entries.length,1);
  assert.match(requests.filter(r=>r.method==='PUT')[1].url,/-extra-[a-f0-9]+\.json$/);
  assert.match(requests.filter(r=>r.method==='PATCH')[1].body,/本期补充/);
});

test('投递重试前再次检查配置是否有效', async t=>{
  const {config,store,digest}=await fixture(t);
  config.sink.github.enabled=config.sink.notion.enabled=false;
  let calls=0;
  const mock=async()=>{calls++;return new Response('',{status:429});};
  const r=await deliver(config,store,digest,undefined,mock,()=>calls===0);
  assert.equal(calls,1);
  assert.equal(r[0].state,'failed');
  assert.match(r[0].detail,/配置已变更/);
});

test('旧版整期投递凭据不重放、不假定已核对新增消息', async t=>{
  const {config,digest,hook}=await fixture(t);
  config.sink.github.enabled=config.sink.notion.enabled=false;
  const id=createHash('sha256').update(JSON.stringify(['webhook',process.env[hook],digest.window.start,digest.window.end])).digest('hex');
  const dir=mkdtempSync(join(tmpdir(),'gs-legacy-'));
  const file=join(dir,'legacy.db');
  new Store(file).close();
  const sql=new DatabaseSync(file);
  sql.exec('CREATE TABLE deliveries(id TEXT PRIMARY KEY,state TEXT NOT NULL,updated INTEGER NOT NULL) STRICT');
  sql.prepare("INSERT INTO deliveries VALUES(?, 'sent', 1)").run(id);
  sql.close();
  const store=new Store(file);
  let count=0;
  try {
    const r=await deliver(config,store,digest,undefined,async()=>{count++;return Response.json({});});
    assert.equal(count,0);
    assert.match(r[0].detail,/旧版已投递/);
  } finally {store.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});}
});

test('限流等待中停止 watch 没有发出第二次请求，重新运行可以正常投递',async t=>{
  const {config,store,digest}=await fixture(t);
  config.sink.notion.enabled=config.sink.github.enabled=false;
  const ctrl=new AbortController();
  const first=await deliver(config,store,digest,ctrl.signal,async()=>{
    setTimeout(()=>ctrl.abort(),15);
    return new Response(null,{status:429});
  });
  const next=await deliver(config,store,digest,undefined,async()=>new Response(null,{status:204}));
  assert.deepEqual([first[0].state,next[0].state],['failed','sent']);
});

test('Webhook 返回网关错误时不重复提交结果未知的请求',async t=>{
  const {config,store,digest}=await fixture(t);
  config.sink.github.enabled=config.sink.notion.enabled=false;
  let calls=0;
  const run=()=>deliver(config,store,digest,undefined,async()=>{
    calls++;
    return new Response(null,{status:504});
  });
  const [a]=await run();
  const [b]=await run();
  assert.deepEqual([a.state,b.state,calls],['unknown','unknown',1]);
});

test('GitHub 在限流重试时重新核对目标可见性，转为公开后不再提交',async t=>{
  const {config,store,digest}=await fixture(t);
  config.sink.notion.enabled=config.sink.webhook.enabled=false;
  let writes=0;
  const [result]=await deliver(config,store,digest,undefined,async(_,opts)=>{
    if(opts.method==='GET') return Response.json({private:writes===0});
    writes++;
    return new Response(null,{status:writes===1 ? 429 : 201});
  });
  assert.equal(writes,1);
  assert.equal(result.state,'failed');
  assert.match(result.detail,/私有/);
});

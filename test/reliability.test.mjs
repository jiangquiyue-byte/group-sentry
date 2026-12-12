import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { parse, stringify } from 'yaml';
import { WebSocketServer } from 'ws';
import { loadConfigSnapshot, configSchema } from '../dist/config/index.js';
import { Store } from '../dist/store/index.js';
import { collect } from '../dist/collector.js';
import { externalText, redact } from '../dist/digest/privacy.js';
import { setTimeout as pause } from 'node:timers/promises';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gs-reliability-'));
  const config = parse(readFileSync('config.example.yaml','utf8'));
  const file = join(dir,'config.yaml');
  const save = () => writeFileSync(file, stringify(config));
  const db = join(dir,'store.db');
  config.store.path = db;
  save();
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  return {dir, config, file, save, db};
}

test('校验阶段拒绝不能启动的正反向连接配置', t => {
  const {config} = setup(t);
  for (const [mode,url] of [['reverse','ws://127.0.0.1:0'],['reverse','ws://example.invalid:3333'],
    ['reverse','wss://127.0.0.1:3001'],['forward','ws://example.invalid'],['forward','ws://127.0.0.1:0']]) {
    Object.assign(config.adapter,{mode,url});
    assert.equal(configSchema.safeParse(config).success,false);
  }
});

test('保留链接后的中文截止提醒、日期和标注金额，遮盖联系方式和未标识号码', () => {
  const text = '报名 https://example.invalid/notice，周五截止 20261212 奖金 100000 元 联系 199.0000.0000 群号 20261212';
  for (const candidate of [externalText(text), externalText(redact(text))]) {
    assert.match(candidate, /周五截止 2026-12-12 奖金 100000 元 联系 \[手机\] 群号 \[号码\]/);
    assert.doesNotMatch(candidate,/example|199\.|20261212/);
  }
  assert.equal(redact('截止 20260231'), '截止 [号码]');
});

test('上次进程异常退出后允许接管，同库其他实例不能覆盖心跳', async t => {
  const {file,config,db,save}=setup(t);
  const module = pathToFileURL(resolve('dist/store/index.js')).href;
  const prev=spawnSync(process.execPath,['--input-type=module','-e',
    'import {Store} from '+JSON.stringify(module)+';new Store(process.argv[1]).acquireCollector()',db]);
  assert.equal(prev.status,0);
  const server = new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  config.adapter.url='ws://127.0.0.1:'+server.address().port;
  save();
  const {config:settings,current}=await loadConfigSnapshot(file);
  const a=new Store(db), b=new Store(db);
  const link=once(server,'connection');
  let failed=false, stop;
  try {
    stop=collect(settings,a,()=>{failed=true;},20,current);
    const [ws]=await link;
    const waitFor=async check=>{
      for(let n=0;n<100;n++){if(check())return;await pause(15);}
      assert.fail('数据库状态没有按预期更新');
    };
    const heartbeat=online=>ws.send(JSON.stringify({post_type:'meta_event',meta_event_type:'heartbeat',status:{online,good:online}}));
    heartbeat(false);
    await waitFor(()=>a.health().includes('离线'));
    assert.throws(()=>collect(settings,b,assert.fail),/已有采集器/);
    assert.equal(server.clients.size,1);
    heartbeat(true);
    await waitFor(()=>b.health()==='近期收到事件');
    config.adapter.groups=['2'];
    save();
    const now=Math.floor(Date.now()/1000);
    ws.send(JSON.stringify({post_type:'message',message_type:'group',message_id:7,user_id:9,
      time:now,group_id:1,message:'报名'}));
    await waitFor(()=>failed);
    assert.equal(a.window(0,now+10).length,0);
    stop();
    b.acquireCollector();
    b.releaseCollector();
  } finally {
    stop?.(); a.close(); b.close(); server.close();
  }
});

test('watch 投递前发现群和渠道被撤销，不输出旧消息也不请求旧地址', {timeout:20000}, async t => {
  const {dir,config,file,db,save}=setup(t);
  const clock=join(dir,'clock.mjs');
  writeFileSync(clock, [
    'const Original=Date; const start=Date.now();',
    'const base=Date.parse("2026-01-02T19:49:57+08:00");',
    'globalThis.Date=class extends Original {',
    'constructor(...args) {if(args.length)super(...args);else super(base+Original.now()-start)}',
    'static now(){return base+Original.now()-start}};'
  ].join('\n'));
  const store=new Store(db);
  store.insert({time:Date.parse('2026-01-02T19:48:00+08:00')/1000,groupId:'1',senderId:'9',messageId:'1',body:'报名 REVOKED',mentionAll:false});
  store.close();
  let calls=0;
  const server=createServer((_,res)=>{calls++;res.writeHead(204).end();});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  config.sink.webhook={enabled:true,urlEnv:'GS_LOCAL_TEST_HOOK'};
  save();
  const child=spawn(process.execPath,['--import',pathToFileURL(clock).href,'dist/cli/index.js','watch',file,'--deliver','--json'],{
    env:{...process.env,GS_LOCAL_TEST_HOOK:'http://127.0.0.1:'+server.address().port+'/fixture'}
  });
  const timer=setTimeout(()=>child.kill(),14000);
  let changed=false,out='',err='';
  child.stderr.setEncoding('utf8').on('data',text=>{
    err+=text;
    if (!changed && err.includes('等待下一个')) {
      changed=true;
      config.adapter.groups=['2'];config.sink.webhook.enabled=false;save();
    }
  });
  child.stdout.on('data',text=>{out+=text;});
  const [exit]=await once(child,'close');
  clearTimeout(timer);server.close();
  assert.equal(changed,true);
  assert.equal(calls,0);
  assert.doesNotMatch(out,/REVOKED/);
  assert.match(err,/配置已变更/);
  assert.equal(exit,1);
});

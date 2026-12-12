import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../dist/store/index.js';
import { monitor } from '../dist/alerts/monitor.js';
import { freshImage } from '../dist/alerts/viewer.js';

// 两个纯色像素样本，不读取任何真实登录文件。
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const second = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'gs-alert-'));
  const qrFile = join(dir,'fixture.png');
  const stateFile = join(dir,'state.json');
  const events = [], urls = [], log = [];
  const source = { health:'healthy' };
  const opts = {
    title:'测试', qrFile, stateFile, log:message=>log.push(message),
    probe:async()=>source.health,
    browser:async url=>{urls.push(url);return true;},
    ui:{ show:(text,recovered,reopen)=>events.push({text,recovered,reopen}),clear:()=>{} }
  };
  const service = monitor(opts);
  t.after(()=>{service.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  return {opts, source, events, urls, service, qrFile, stateFile, log};
}

test('正常在线和短暂闪断不打扰，持续离线有重复提醒，跨进程恢复仅提醒一次',async t=>{
  const {opts,source,service,events,urls,stateFile}=setup(t);
  const start=Date.now();
  await service.check(start);
  source.health='offline';
  await service.check(start+1000);
  source.health='healthy';
  await service.check(start+30000);
  assert.equal(events.length,0);
  source.health='offline';
  await service.check(start+60000);
  await service.check(start+119999);
  assert.equal(events.length,0);
  await service.check(start+120000);
  assert.equal(events.length,1);
  service.close();
  const next=monitor(opts);
  t.after(()=>next.close());
  await next.check(start+120001);
  await next.check(start+120000+899999);
  assert.equal(events.length,1);
  await next.check(start+120000+900000);
  assert.equal(events.length,2);
  assert.equal(urls.length,0);
  source.health='healthy';
  await next.check(start+1100000);
  await next.check(start+1130000);
  assert.deepEqual(events.map(e=>e.recovered),[false,false,true]);
  assert.equal(JSON.parse(readFileSync(stateFile,'utf8')),null);
});

test('新码立即打开本机页面，轮换不重复开页，旧地址不再可读，恢复后关闭监听',async t=>{
  const {source,service,events,urls,qrFile,stateFile,log}=setup(t);
  writeFileSync(qrFile,pixel);
  const now=Date.now();
  await service.check(now);
  assert.equal(urls.length,0);
  source.health='offline';
  await service.check(now+1000);
  assert.equal(events.length,1);
  assert.match(events[0].text,/扫码/);
  assert.equal(urls.length,1);
  const url=new URL(urls[0]);
  assert.equal(url.hostname,'127.0.0.1');
  assert.equal((await fetch(url.origin+'/')).status,404);
  assert.equal((await fetch(url.origin+'/image')).status,404);
  const page=await fetch(url);
  assert.equal(page.status,200);
  assert.match(page.headers.get('cache-control'),/no-store/);
  assert.equal(page.headers.get('referrer-policy'),'no-referrer');
  assert.match(await page.text(),/3000/);
  const get=()=>fetch(new URL('image',url));
  assert.deepEqual(Buffer.from(await (await get()).arrayBuffer()),pixel);
  writeFileSync(qrFile,second);
  await service.check(now+30000);
  assert.deepEqual(Buffer.from(await (await get()).arrayBuffer()),second);
  assert.equal(events.length,1);
  assert.equal(urls.length,1);
  assert.ok(!readFileSync(stateFile,'utf8').includes(url.pathname));
  assert.ok(!log.join('').includes(url.pathname));
  const earlier=(Date.now()-181000)/1000;
  utimesSync(qrFile,earlier,earlier);
  assert.equal((await get()).status,404);
  source.health='healthy';
  await service.check(now+40000);
  assert.equal(events.at(-1).recovered,true);
  await assert.rejects(fetch(url));
});

test('故障升级为等待扫码时即时通知，15 分钟后可主动重开，状态恢复前不能误报',async t=>{
  const {source,service,events,urls,qrFile}=setup(t);
  const now=Date.now();
  source.health='unknown';
  await service.check(now-970000);
  await service.check(now-910000);
  writeFileSync(qrFile,pixel);
  const earlier=(now-900000)/1000;
  utimesSync(qrFile,earlier,earlier);
  await service.check(now-900000);
  assert.equal(events.length,2);
  assert.match(events[1].text,/扫码/);
  writeFileSync(qrFile,second);
  await service.check(now);
  assert.equal(events.length,3);
  assert.equal(urls.length,1);
  events.at(-1).reopen();
  assert.equal(urls.length,2);
  source.health='collector';
  await service.check(now+1000);
  assert.ok(!events.some(e=>e.recovered));
  await assert.rejects(fetch(urls[0]));
  source.health='healthy';
  await service.check(now+5000);
  assert.equal(events.at(-1).recovered,true);
});

test('旧二维码、无效文件和心跳异常不会错误打开浏览器',async t=>{
  const {source,service,urls,events,qrFile}=setup(t);
  const now=Date.now();
  writeFileSync(qrFile,'not a png');
  assert.equal(freshImage(qrFile),undefined);
  writeFileSync(qrFile,pixel);
  assert.equal(freshImage(qrFile,now+181000),undefined);
  source.health='collector';
  await service.check(now);
  await service.check(now+60000);
  assert.equal(events.length,1);
  assert.equal(urls.length,0);
  assert.match(events[0].text,/心跳/);
});

test('失去状态探针或浏览器启动失败时仍告警，下一轮重试开页',async t=>{
  const {opts,events,qrFile}=setup(t);
  writeFileSync(qrFile,pixel);
  let launches=0;
  const service=monitor({...opts,probe:async()=>{throw Error('temporary')},browser:async()=>++launches>1});
  t.after(()=>service.close());
  const now=Date.now();
  await service.check(now);
  await service.check(now+30000);
  await service.check(now+60000);
  assert.equal(launches,2);
  assert.equal(events.length,1);
});

test('实时数据库健康判断区分进程停摆、账号离线、等待事件和真正恢复',()=>{
  const db=new Store(':memory:');
  try {
    const now=Date.now()/1000|0;
    assert.equal(db.alertHealth(now),'unknown');
    db.beat(false,0,now);
    assert.equal(db.alertHealth(now),'offline');
    db.beat(true,now,now,true);
    assert.equal(db.alertHealth(now),'offline');
    db.beat(true,0,now);
    assert.equal(db.alertHealth(now),'collector');
    db.beat(true,now-181,now);
    assert.equal(db.alertHealth(now),'collector');
    db.beat(true,now,now);
    assert.equal(db.alertHealth(now),'healthy');
    assert.equal(db.alertHealth(now+181),'unknown');
  } finally {db.close();}
});

test('换码文件短暂消失时旧图不可读，新图沿用同一页且不重复启动浏览器',async t=>{
  const {source,service,urls,events,qrFile}=setup(t);
  source.health='offline';
  writeFileSync(qrFile,pixel);
  const now=Date.now();
  await service.check(now);
  const get=()=>fetch(new URL('image',urls[0]));
  rmSync(qrFile);
  await service.check(now+30000);
  assert.equal((await get()).status,404);
  writeFileSync(qrFile,second);
  await service.check(now+60000);
  assert.equal(urls.length,1);
  assert.equal(events.length,1);
  assert.deepEqual(Buffer.from(await (await get()).arrayBuffer()),second);
});

test('系统时间回拨后，未来的旧心跳和消息时间不再表示在线',()=>{
  const db=new Store(':memory:');
  try {
    const now=1700000000;
    db.beat(true,now+3600,now+3600);
    assert.equal(db.alertHealth(now),'unknown');
    assert.notEqual(db.health(now),'近期收到事件');
    db.beat(true,now+3600,now);
    assert.equal(db.alertHealth(now),'collector');
    assert.notEqual(db.health(now),'近期收到事件');
    db.beat(true,now,now);
    assert.equal(db.alertHealth(now),'healthy');
  } finally {db.close();}
});

test('配置换库时巡检不能继续报告旧库在线，配置失效时不启动扫码',async t=>{
  const {probeDatabase}=await import('../dist/alerts/probe.js');
  const {parse,stringify}=await import('yaml');
  const {opts,events,urls,qrFile,stateFile}=setup(t);
  const path=stateFile+'.db';
  const file=stateFile+'.yaml';
  const config=parse(readFileSync('config.example.yaml','utf8'));
  config.store.path=path;
  writeFileSync(file,stringify(config));
  const db=new Store(path);
  db.beat(true,Math.floor(Date.now()/1000));
  db.close();
  const probe=()=>probeDatabase(file,path);
  assert.equal(await probe(),'healthy');
  config.store.path=path+'.new';
  writeFileSync(file,stringify(config));
  assert.equal(await probe(),'config');
  writeFileSync(qrFile,pixel);
  const agent=monitor({...opts,probe});
  t.after(()=>agent.close());
  const now=Date.now();
  await agent.check(now);
  rmSync(file);
  await agent.check(now+60000);
  assert.equal(urls.length,0);
  assert.match(events.at(-1).text,/配置/);
});

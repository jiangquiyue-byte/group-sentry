import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parse, stringify } from 'yaml';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { collect } from '../dist/collector.js';
import { loadConfig } from '../dist/config/index.js';
import { Store, nowSeconds } from '../dist/store/index.js';
import { lastWindow } from '../dist/scheduler/window.js';

function run(module, ...args) {
  const result = spawnSync(process.execPath, [resolve('dist/mcp', module + '.js'), ...args],
    { timeout: 20000, encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}
function ok(module, ...args) {
  const result = run(module, ...args);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test('不同宿主配置保留绝对路径、空格和中文，拒绝歧义参数', () => {
  const path = '示例 路径/用户.yaml';
  const spec = {command:process.execPath, args:[resolve('dist/mcp/index.js'),resolve(path)]};
  assert.deepEqual(JSON.parse(ok('config',path)), {mcpServers:{'group-sentry':spec}});
  for (const [format, key] of [['servers','servers'],['stdio','mcpServers']]) {
    assert.deepEqual(JSON.parse(ok('config','--format',format,path)),
      {[key]:{'group-sentry':{type:'stdio',...spec}}});
  }
  const toml = ok('config',path,'--format','toml').split(/\r?\n/);
  assert.equal(toml[0],'[mcp_servers.group-sentry]');
  assert.equal(JSON.parse(toml[1].split(' = ')[1]),spec.command);
  assert.deepEqual(JSON.parse(toml[2].split(' = ')[1]),spec.args);
  assert.equal(JSON.parse(ok('config','--demo')).mcpServers['group-sentry'].args[1],'--demo');
  for (const args of [['--format'], ['--format','bad'], ['--demo',path], ['--typo']]) {
    const result = run('config',...args);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
  }
});

test('自检实际调用演示服务，明确演示和真实数据的区别，不回显正文', () => {
  const check = JSON.parse(ok('check','check','--demo'));
  assert.deepEqual(check,{demo:true,collector:'离线示例',filterEnabled:true,window:'latest',total:2});
  const result = JSON.parse(ok('check','query','latest','--demo'));
  assert.equal(result.entries.length,2);
  assert.equal(result.hasMore,false);
  assert.match(result.entries[0].text,/\[邮箱\]/);
  assert.equal(run('check','query','--demo').status,1);
});

test('模拟 OneBot 登录恢复后，真实采集器和独立 MCP 进程可以查询授权群的通知', async t => {
  const dir = mkdtempSync(join(tmpdir(),'gs-login-'));
  const server = new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  const config = parse(readFileSync('config.example.yaml','utf8'));
  config.adapter.url = 'ws://127.0.0.1:' + server.address().port;
  config.adapter.groups = ['1'];
  const file = join(dir,'config.yaml');
  writeFileSync(file,stringify(config));
  const local = await loadConfig(file);
  const db = new Store(local.store.path);
  const connection = once(server,'connection');
  const stop = collect(local,db,() => assert.fail('采集失败'));
  t.after(() => {
    stop();
    db.close();
    for (const peer of server.clients) peer.terminate();
    server.close();
    rmSync(dir,{recursive:true,force:true,maxRetries:3});
  });
  const [socket] = await connection;
  const heartbeat = online => socket.send(JSON.stringify({
    post_type:'meta_event',meta_event_type:'heartbeat',status:{online}
  }));
  async function until(ok) {
    for (let n=0;n<200;n++) {
      if (ok()) return;
      await pause(15);
    }
    assert.fail('模拟协议端超时');
  }
  heartbeat(false);
  await until(() => db.health() === '协议端报告离线或异常');
  assert.equal(JSON.parse(ok('check','check',file)).collector,'协议端报告离线或异常');
  heartbeat(true);
  const time = nowSeconds();
  for (const group_id of [2,1]) socket.send(JSON.stringify({
    post_type:'message',message_type:'group',time,group_id,user_id:7,message_id:group_id,
    message:'报名 group'+group_id+'@example.invalid'
  }));
  await until(() => db.window(time,time+1).length > 0);
  const status = JSON.parse(ok('check','check',file));
  assert.equal(status.demo,false);
  assert.equal(status.collector,'近期收到事件');
  // 测试跨过分期边界时，事件可能刚刚归入上一期。
  let page = JSON.parse(ok('check','query','current',file));
  if (!page.total) page = JSON.parse(ok('check','query','latest',file));
  assert.equal(page.total,1);
  assert.equal(page.entries[0].text,'报名 [邮箱]');
  assert.deepEqual(page.entries[0].groups,['群1']);
});

test('本机 MCP 自检能区分空窗口与上游离线，查询始终脱敏并标明溢出', t => {
  const dir = mkdtempSync(join(tmpdir(),'gs-agent-'));
  t.after(() => rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const path = join(dir,'配置 1.yaml');
  const config = parse(readFileSync('config.example.yaml','utf8'));
  config.digest.redact = false;
  writeFileSync(path,stringify(config));
  assert.equal(run('check','check',path).status,1);
  const store = new Store(join(dir,config.store.path));
  try {
    store.beat(true,nowSeconds());
    assert.deepEqual(JSON.parse(ok('check','check',path)),{
      demo:false,collector:'近期收到事件',filterEnabled:true,window:'current',total:0
    });
    store.beat(true,nowSeconds(),nowSeconds(),true);
    assert.equal(JSON.parse(ok('check','check',path)).collector,'协议端报告离线或异常');
    const time = lastWindow(config.scheduler).start;
    for (let n=0;n<51;n++) store.insert({groupId:'1',senderId:'2',messageId:String(n),
      time,body:'比赛报名 '+n+' test@example.invalid',mentionAll:false});
    const page = JSON.parse(ok('check','query','latest',path));
    assert.equal(page.entries.length,50);
    assert.equal(page.hasMore,true);
    assert.equal(page.total,51);
    assert.doesNotMatch(JSON.stringify(page),/test@example|senderId|snapshot/);
    config.filter.enabled = false;
    writeFileSync(path,stringify(config));
    const denied = run('check','check',path);
    assert.equal(denied.status,1);
    assert.equal(denied.stdout,'');
    assert.match(denied.stderr,/filter.enabled/);
  } finally { store.close(); }
});

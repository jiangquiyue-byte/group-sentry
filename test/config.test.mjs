import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { ConfigError, parseConfig } from '../dist/config/index.js';

const example = readFileSync(new URL('../config.example.yaml', import.meta.url), 'utf8');
const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));

test('示例可直接加载，默认开启脱敏，所有分发渠道关闭', () => {
  const value = parseConfig(example);
  assert.equal(value.digest.redact, true);
  assert.deepEqual(value.digest, { redact:true });
  assert.ok(Object.values(value.sink).every(channel => !channel.enabled));
  assert.deepEqual(value.scheduler.cron, ['50 11 * * *', '50 19 * * *']);
  const raw = parse(example);
  delete raw.digest.redact;
  delete raw.store.retentionDays;
  const defaults = parseConfig(stringify(raw));
  assert.equal(defaults.digest.redact, true);
  assert.equal(defaults.store.retentionDays, 30);
});

for (const [label, change, expected] of [
  ['空白名单', c => c.adapter.groups = [], /adapter\.groups/],
  ['数字类型群号', c => c.adapter.groups = [1], /adapter\.groups\.0/],
  ['重复群号', c => c.adapter.groups = ['1', '1'], /不能重复/],
  ['非 WebSocket 地址', c => c.adapter.url = 'https://example.invalid', /adapter\.url/],
  ['无效保留天数', c => c.store.retentionDays = 0, /store\.retentionDays/],
  ['无效正则', c => c.filter.patterns = ['['], /filter\.patterns\.0/],
  ['发送者名单重叠', c => { c.filter.allowSenders = ['3']; c.filter.denySenders = ['3']; }, /filter\.denySenders/],
  ['拼错的字段', c => c.digest.redcat = false, /digest 下有未定义/],
  ['非法脱敏开关', c => c.digest.redact = 'yes', /digest\.redact/],
  ['缺少 Notion 参数', c => c.sink.notion.enabled = true, /sink\.notion\.pageId/],
  ['无效页面 ID', c => c.sink.notion = { enabled:true, tokenEnv:'DEMO', pageId:'invalid' }, /sink\.notion\.pageId/],
  ['无效仓库目录', c => c.sink.github = { enabled:true, tokenEnv:'DEMO', repository:'example/inbox', path:'../' }, /sink\.github\.path/],
  ['缺少 GitHub 参数', c => c.sink.github.enabled = true, /sink\.github\.repository/],
  ['缺少 Webhook 参数', c => c.sink.webhook.enabled = true, /sink\.webhook\.urlEnv/],
  ['无效时区', c => c.scheduler.timezone = 'Invalid/Zone', /scheduler\.timezone/],
  ['无效时间', c => c.scheduler.cron = ['90 25 * * *'], /scheduler\.cron\.0/]
]) {
  test('拒绝' + label + '并提示字段', () => {
    const raw = parse(example);
    change(raw);
    assert.throws(() => parseConfig(stringify(raw)), error =>
      error instanceof ConfigError && expected.test(error.message));
  });
}

test('YAML 语法错误和重复键提示行号，不回显原文', () => {
  for (const bad of ['a: value\na: PRIVATE_TEXT', 'a: [PRIVATE_TEXT']) {
    assert.throws(() => parseConfig(bad), error =>
      /第 \d+ 行/.test(error.message) && !error.message.includes('PRIVATE_TEXT'));
  }
});

test('CLI 从工作目录读取 config.yaml，启用渠道也只校验，输出不含原始值', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'group-sentry-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = () => spawnSync(process.execPath, [cli], { cwd, encoding: 'utf8' });
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /找不到配置文件/);
  const c = parse(example);
  c.adapter.groups = ['1234'];
  c.adapter.mode = 'reverse';
  c.filter.exclude = ['PRIVATE_TEXT'];
  c.digest.llm = { enabled: true, model: 'PRIVATE_MODEL', baseURL: 'https://example.invalid/v1', apiKeyEnv: 'PRIVATE_KEY_ENV' };
  c.sink.github = { enabled: true, repository: 'example/PRIVATE_REPO', tokenEnv: 'PRIVATE_TOKEN', path: 'digests/' };
  c.sink.notion = { enabled: true, pageId: 'a'.repeat(32), tokenEnv: 'PRIVATE_TOKEN' };
  c.sink.webhook = { enabled: true, urlEnv: 'PRIVATE_URL' };
  const save = () => writeFileSync(join(cwd, 'config.yaml'), stringify(c));
  save();
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /反向 WebSocket/);
  assert.match(valid.stdout, /notion、github、webhook/);
  assert.doesNotMatch(valid.stdout + valid.stderr, /1234|PRIVATE|example\.invalid/);
  assert.deepEqual(parseConfig(stringify(c)).digest, { redact:true });
  c.sink.github.tokenEnv = 'invalid-PRIVATE_VALUE';
  save();
  const invalid = run();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /sink\.github\.tokenEnv/);
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /1234|PRIVATE/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, nowSeconds } from '../dist/store/index.js';
import { loadConfig } from '../dist/config/index.js';
import { lastWindow } from '../dist/scheduler/window.js';

const cli = fileURLToPath(new URL('../dist/cli/index.js', import.meta.url));
test('独立目录首次初始化、拒绝覆盖、巡检与手动摘要', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'gs-cli-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true, maxRetries: 3}));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 10000 });
  assert.equal(run('init').status, 0);
  const yaml = join(cwd, 'config.yaml');
  const source = readFileSync(yaml, 'utf8') + '\n# LOCAL EDIT\n';
  writeFileSync(yaml, source);
  assert.equal(run('init').status, 1);
  assert.equal(readFileSync(yaml,'utf8'), source);
  const config = await loadConfig(yaml);
  assert.equal(run('doctor').status, 1);
  assert.equal(run('dry-run').status, 0);
  const path = config.store.path;
  assert.equal(path, join(cwd, 'data/messages.db'));
  assert.equal(existsSync(path), false);
  const store = new Store(path);
  try {
    const {end} = lastWindow(config.scheduler);
    store.insert({groupId:'1', messageId:'1', senderId:'9', time:end-30, body:'报名 cli@example.invalid', mentionAll:false});
    store.beat(true, nowSeconds());
    assert.equal(run('doctor').status, 0);
    const result = run('digest');
    assert.equal(result.status, 0);
    assert.match(result.stdout, /报名 \[邮箱\]/);
    assert.doesNotMatch(result.stdout, /example.invalid/);
  } finally {store.close();}
});

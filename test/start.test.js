import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const entry = fileURLToPath(new URL('../start.js', import.meta.url));
const target = 'https://byyxt.pupedu.cn/fixture/statudentsHomeDetails?training_id=1&spu_guid=2';

function sandbox(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'byyxt-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, LOCALAPPDATA: root, XDG_STATE_HOME: root };
  for (const key of ['TARGET', 'BROWSER', 'LIMIT']) delete env['BYYXT_' + key];
  return {
    data: path.join(root, 'byyxt-autoplay'),
    run(args = [], input = '') {
      const result = spawnSync(process.execPath, [entry, ...args], { env, input, encoding: 'utf8', timeout: 10000 });
      if (result.error) throw result.error;
      return result;
    },
  };
}

test('help exits and creates no data', t => {
  const { data, run } = sandbox(t);
  assert.equal(run(['--help']).status, 0);
  assert.throws(() => readFileSync(path.join(data, 'run.log')), { code: 'ENOENT' });
});

test('first-run wizard retries invalid input and can be cancelled', t => {
  const { data, run } = sandbox(t);
  const result = run([], 'https://example.invalid/something\n\n');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /请重新粘贴任务地址/);
  assert.match(result.stdout, /已取消初始化/);
  for (const file of ['.run.lock', 'config.local.json']) {
    assert.throws(() => readFileSync(path.join(data, file)), { code: 'ENOENT' });
  }
  assert.equal(JSON.parse(readFileSync(path.join(data, 'progress.json'), 'utf8')).finished, true);
});

test('foreign address is rejected before browser launch and recorded as failure', t => {
  const { data, run } = sandbox(t);
  const badTarget = target.replace('byyxt.pupedu.cn', 'example.invalid');
  assert.equal(run(['--target', badTarget]).status, 1);
  assert.equal(JSON.parse(readFileSync(path.join(data, 'result.json'), 'utf8')).ok, false);
  assert.doesNotMatch(readFileSync(path.join(data, 'run.log'), 'utf8'), /example\.invalid/);
});

test('invalid config is rejected and another process keeps ownership of its lock', t => {
  const { data, run } = sandbox(t);
  run();
  const configFile = path.join(data, 'config.json');
  writeFileSync(configFile, '{"timeoutMs":"invalid"}');
  const invalid = run(['--check']);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /timeoutMs/);
  rmSync(configFile);
  const lockFile = path.join(data, '.run.lock');
  writeFileSync(lockFile, String(process.pid));
  assert.equal(run(['--target', target]).status, 1);
  assert.equal(readFileSync(lockFile, 'utf8'), String(process.pid));
});

test('cancelling a course address change keeps the saved address', t => {
  const { data, run } = sandbox(t);
  run();
  const file = path.join(data, 'config.local.json');
  const saved = JSON.stringify({ targetUrl: target + '&tab=6&form=detail' });
  writeFileSync(file, saved);
  const result = run(['--choose-target']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /更换课程地址/);
  assert.equal(readFileSync(file, 'utf8'), saved);
});

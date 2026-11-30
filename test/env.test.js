import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { browserOptions } from '../src/env.js';

test('Windows auto mode prefers installed Edge while explicit overrides take precedence', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'byyxt-edge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { 'ProgramFiles(x86)': root };
  assert.deepEqual(browserOptions('auto', 'win32', env), {});
  const exe = path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  mkdirSync(path.dirname(exe), { recursive: true });
  writeFileSync(exe, '');
  assert.deepEqual(browserOptions('auto', 'win32', env), { executablePath: exe });
  assert.deepEqual(browserOptions('auto', 'linux', env), {});
  assert.deepEqual(browserOptions('chromium', 'win32', env), {});
  assert.deepEqual(browserOptions('chrome', 'win32', env), { channel: 'chrome' });
  assert.deepEqual(browserOptions('edge', 'linux', env), { channel: 'msedge' });
});

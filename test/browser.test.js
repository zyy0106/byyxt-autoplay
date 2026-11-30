import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { ensureLogin } from '../src/login.js';
import { ProgressReporter } from '../src/reporter.js';
import { run } from '../src/runner.js';

const projectDir = fileURLToPath(new URL('../', import.meta.url));
const noop = () => {};

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'byyxt-browser-'));
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    response.setHeader('content-type', 'text/html; charset=utf-8');
    if (url.searchParams.has('denied')) return response.writeHead(403).end('denied');
    if (url.searchParams.has('limited')) return response.end('登录设备数超限');
    const done = url.searchParams.has('done') ? 'Union' : '';
    response.end(`<script>localStorage.setItem("token_fixture", "local-test")</script>
      <div class="categroy_item">
        <img class="CoursewareIcon" src="/video.png">
        <div class="done_box"><i class="ymhicon ${done}"></i></div>
        <div class="categroy_item_left"><span>本地测试视频</span></div>
      </div>`);
  });
  let context;
  t.after(async () => {
    try { await context?.close(); }
    finally {
      await new Promise(resolve => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context = await chromium.launchPersistentContext(path.join(dir, 'browser'), { headless: true });
  const page = context.pages()[0];
  return { dir, page, url: `http://127.0.0.1:${server.address().port}/fixture/statudentsHomeDetails` };
}

test('official-page flow checks session, HTTP rejection and device limits', async t => {
  const { page, url } = await fixture(t);
  assert.equal(await ensureLogin(page, url, noop), 'ready');
  assert.equal(await ensureLogin(page, url + '?denied', noop), 'auth');
  assert.equal(await ensureLogin(page, url + '?limited', noop), 'limited');
});

test('completed state is read from the list and reported to disk', async t => {
  const { dir, page, url } = await fixture(t);
  const reporter = new ProgressReporter({ projectDir: dir, log: message => assert.fail(message) });
  const result = await run(page, { projectDir }, {
    targetUrl: url + '?done', timeoutMs: 5000, maxWatchMs: 100,
  }, { onProgress: data => reporter.update(data) }, noop);
  assert.deepEqual(result, { stopReason: 'done', pending: 0 });
  assert.equal(JSON.parse(await readFile(path.join(dir, 'progress.json'), 'utf8')).pending, 0);
});

test('a skipped video remains incomplete', async t => {
  const { page, url } = await fixture(t);
  await page.goto(url);
  await page.evaluate(() => sessionStorage.setItem('__byyxt_autoplay__', JSON.stringify({
    running: true, totalPending: 1, skip: ['本地测试视频'],
  })));
  const result = await run(page, { projectDir }, {
    targetUrl: url, timeoutMs: 5000, maxWatchMs: 100,
  }, { onProgress: noop }, noop);
  assert.deepEqual(result, { stopReason: 'incomplete', pending: 1 });
});

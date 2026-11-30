import fs from 'node:fs';
import path from 'node:path';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function launchBrowser(ctx, log) {
  const launchOpts = {
    ...ctx.browserOptions,
    headless: false,
    chromiumSandbox: true,
    viewport: { width: 1440, height: 900 },
  };
  const profileDir = path.join(ctx.dataDir, 'browser');
  log('浏览器数据目录: ' + profileDir);
  const context = await ctx.pw.chromium.launchPersistentContext(profileDir, launchOpts);
  const page = context.pages()[0] || await context.newPage();
  return { context, page };
}

function readUserscript(ctx) {
  const p = path.join(ctx.projectDir, 'byyxt-autoplay.user.js');
  let src = fs.readFileSync(p, 'utf8');
  src = src.replace(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/, '').trim();
  return src;
}

export async function run(page, ctx, config, hooks, log) {
  const { targetUrl } = config;
  const limit = Number(config.limit || 0);
  const timeoutMs = Number(config.timeoutMs || 8 * 60 * 60 * 1000);
  const inject = {
    maxWatchMs: config.maxWatchMs,
    playbackRate: config.playbackRate,
    mute: config.mute,
    limit,
  };
  const source = readUserscript(ctx);
  const origin = new URL(targetUrl).origin;
  await page.addInitScript({
    content: `if (location.origin === ${JSON.stringify(origin)} && window === window.top) {
      window.__BYYXT_CONFIG__ = ${JSON.stringify(inject)};
      ${source}
    }`,
  });

  let authIssue = false;
  const onResponse = response => {
    const request = response.request();
    if ([401, 403].includes(response.status()) &&
        new URL(response.url()).origin === origin &&
        (request.isNavigationRequest() || ['xhr', 'fetch'].includes(request.resourceType()))) {
      authIssue = true;
    }
  };
  page.on('response', onResponse);
  try {
    return await monitor();
  } finally {
    page.off('response', onResponse);
  }

  async function monitor() {
    const deadline = Date.now() + timeoutMs;
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: Math.min(timeoutMs, 60000) });
    let lastStatus = '';
    let pending;
    while (Date.now() < deadline) {
      if (page.isClosed()) return { stopReason: 'cancelled', pending };
      if (authIssue) return { stopReason: 'auth', pending };
      if (new URL(page.url()).origin !== origin) return { stopReason: 'auth', pending };
      const state = await page.evaluate(() => {
        const items = [...document.querySelectorAll('.categroy_item')];
        const videos = items.filter(item => /video_icon\.png|video\.png/.test(
          item.querySelector('img.CoursewareIcon')?.getAttribute('src') || ''));
        const pending = videos.filter(item => !/Union|successTrainTeg/.test(
          item.querySelector('.done_box .ymhicon')?.getAttribute('class') || '')).length;
        let activity = {};
        try { activity = JSON.parse(sessionStorage.getItem('__byyxt_autoplay__') || '{}'); } catch {}
        const onList = /\/statudentsHomeDetails\/?$/.test(location.pathname);
        const limited = /登录超过最大限制数|登录设备数超限|已在别处登录|账号在其它设备登录|无权访问|没有访问权限/.test(document.body?.innerText || '');
        const video = onList ? null : document.querySelector('video');
        const playback = video && {
          elapsedSeconds: Math.floor(video.currentTime),
          durationSeconds: Number.isFinite(video.duration) ? Math.floor(video.duration) : null,
          rate: video.playbackRate,
          paused: video.paused,
          ended: video.ended,
        };
        return { pending, videos: videos.length, onList, limited, activity, playback };
      }).catch(() => null);
      if (state) {
        if (state.limited) return { stopReason: 'limited', pending };
        if (state.onList && state.videos > 0) pending = state.pending;
        const { playback } = state;
        const current = state.onList ? '' : String(state.activity.currentName || '').slice(0, 120);
        let status = '等待播放器';
        if (state.onList) status = '任务列表';
        if (playback) status = playback.ended ? '本节播放结束' : playback.paused ? '等待播放' : '正在播放';
        if (state.activity.paused) status = '已暂停';

        const percent = playback?.durationSeconds > 0
          ? Math.min(100, Math.floor(playback.elapsedSeconds / playback.durationSeconds * 100))
          : null;
        const key = JSON.stringify([status, current, pending, playback?.rate,
          playback ? Math.floor(playback.elapsedSeconds / 15) : null]);
        if (key !== lastStatus) {
          lastStatus = key;
          const progress = percent === null ? '' : '，本节播放 ' + percent + '%';
          log(status + (current ? '：' + current : '') + progress +
            (playback ? '，' + playback.rate + '×' : '') +
            (pending === undefined ? '' : '，未完成 ' + pending));
          hooks.onProgress({ time: new Date().toISOString(), status, pending, current, percent, playback });
        }
        if (state.activity.stopped) return { stopReason: 'cancelled', pending };
        if (state.onList && state.videos > 0 && pending === 0) return { stopReason: 'done', pending };
        if (state.onList && pending !== undefined && state.activity.totalPending != null &&
            limit > 0 && state.activity.totalPending - pending >= limit) {
          return { stopReason: 'limit', pending };
        }
        if (state.onList && state.activity.running === false) {
          return { stopReason: 'incomplete', pending };
        }
      }
      await sleep(1000);
    }
    return { stopReason: 'timeout', pending };
  }
}

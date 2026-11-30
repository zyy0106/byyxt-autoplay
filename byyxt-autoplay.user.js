// ==UserScript==
// @name         byyxt 云学堂视频自动播放完成
// @namespace    byyxt-autoplay
// @version      1.0.0
// @description  自动逐个播放 byyxt.pupedu.cn 培训任务里的视频,完成后自动返回列表继续下一个,直到全部完成。
// @match        https://byyxt.pupedu.cn/*
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  /* ====================== 配置 ====================== */
  const CFG = {
    autoStart: true,          // 进入任务详情页后自动开始
    limit: 0,
    playbackRate: null,
    mute: false,
    doneWaitMs: 3500,         // 服务端确认完成后的停留时间
    sectionTimeoutMs: 30000,  // 等待课程区域/视频出现的超时
    maxWatchMs: 45 * 60 * 1000, // 单个视频最长等待(到时间还没完成就跳过)
    pollMs: 700,              // 状态轮询间隔
  };
  // 允许外部程序(命令行执行器)覆盖配置
  try { if (window.__BYYXT_CONFIG__) Object.assign(CFG, window.__BYYXT_CONFIG__); } catch (e) {}

  const STATE_KEY = '__byyxt_autoplay__';
  const log = (...a) => console.log('%c[byyxt]', 'color:#0b8a5f;font-weight:bold', ...a);

  /* ====================== 状态 ====================== */
  let playbackRevision = 0;
  let state = {
    running: false,
    paused: false,
    stopped: false,
    returnUrl: '',
    currentName: '',
    totalPending: null,
    doneCount: 0,
    playCounts: {},
    attempts: {},   // 课程名 -> 尝试次数
    skip: [],       // 跳过名单
  };

  function loadState() {
    try {
      const raw = sessionStorage.getItem(STATE_KEY);
      if (raw) state = Object.assign(state, JSON.parse(raw));
    } catch (e) {}
  }
  function saveState() {
    try { sessionStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch (e) {}
  }
  function resetState() {
    state = { running: false, paused: false, stopped: false, returnUrl: '', currentName: '', totalPending: null, doneCount: 0, playCounts: {}, attempts: {}, skip: [] };
    try { sessionStorage.removeItem(STATE_KEY); } catch (e) {}
  }

  /* ====================== 拦截 window.open,把课程页转到当前标签 ====================== */
  function hookWindowOpen() {
    const orig = window.open;
    window.open = function (url, name, features) {
      try {
        const u = String(url || '');
        const target = new URL(u, location.href);
        if (u && target.origin === location.origin && /\/c\/pc\/viewer|\/e-textbook2/.test(target.pathname)) {
          try { sessionStorage.setItem(STATE_KEY + '_nav', u); } catch (e) {}
          setTimeout(() => { location.assign(u); }, 60);
          return null;
        }
      } catch (e) {}
      return orig.apply(this, arguments);
    };
  }

  /* ====================== 通用工具 ====================== */
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function waitFor(fn, timeout, interval = 500) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try { const v = fn(); if (v) return v; } catch (e) {}
      await sleep(interval);
    }
    return null;
  }
  const isTrainingPage = () => /\/statudentsHomeDetails/.test(location.pathname);
  const isViewerPage = () => /\/c\/pc\/viewer|\/e-textbook2/.test(location.pathname);
  const loginLimited = () => /登录超过最大限制数|登录设备数超限|已在别处登录|账号在其它设备登录/.test(document.body ? document.body.innerText : '');
  const warnStop = msg => {
    state.running = false;
    saveState();
    setStatus(msg);
  };

  /* ====================== 悬浮面板 ====================== */
  let panel = null, statusEl = null;
  function ensurePanel() {
    if (panel || !document.body) return;
    panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:999999;background:#0f172a;color:#e2e8f0;' +
      'font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif;border-radius:10px;padding:10px 12px;' +
      'box-shadow:0 8px 24px rgba(0,0,0,.35);max-width:300px;';
    const title = document.createElement('div');
    title.textContent = 'byyxt 视频自动播放';
    title.style.cssText = 'font-weight:700;margin-bottom:4px;';
    statusEl = document.createElement('div');
    statusEl.id = 'byyxt-status';
    statusEl.style.cssText = 'color:#94a3b8;min-height:20px;';
    const bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:8px;margin-top:6px;';
    const mkBtn = (text, fn) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.style.cssText = 'flex:1;border:0;border-radius:6px;padding:4px 0;cursor:pointer;font-size:12px;';
      b.style.background = '#334155';
      b.style.color = '#e2e8f0';
      b.onclick = fn;
      return b;
    };
    const pauseBtn = mkBtn('暂停', () => {
      state.paused = !state.paused;
      playbackRevision++;
      if (state.paused) pickVideo()?.pause();
      saveState();
      pauseBtn.textContent = state.paused ? '继续' : '暂停';
      if (!state.paused) run();
    });
    const stopBtn = mkBtn('停止', () => {
      state.running = false; state.stopped = true; saveState();
      playbackRevision++;
      pickVideo()?.pause();
      setStatus('已停止');
    });
    bar.append(pauseBtn, stopBtn);
    panel.append(title, statusEl, bar);
    document.body.appendChild(panel);
  }
  function setStatus(text) {
    log(text);
    ensurePanel();
    if (statusEl) statusEl.textContent = text;
  }

  /* ====================== 任务列表页 ====================== */
  function getItemName(el) {
    const s = el.querySelector('.categroy_item_left span');
    return (s ? s.textContent : '').trim() || '(未知课程)';
  }
  function isVideoItem(el) {
    const img = el.querySelector('img.CoursewareIcon');
    if (!img) return false;
    const src = img.getAttribute('src') || '';
    return /video_icon\.png|video\.png/.test(src);
  }
  function isDoneItem(el) {
    const icon = el.querySelector('.done_box .ymhicon');
    const cls = icon ? icon.className : '';
    return /Union|successTrainTeg/.test(cls);
  }
  function getPendingVideos() {
    return [...document.querySelectorAll('.categroy_item')].filter(el =>
      isVideoItem(el) && !isDoneItem(el) && !state.skip.includes(getItemName(el))
    );
  }
  async function clickTabByName(text) {
    const tabs = [...document.querySelectorAll('.headerBox p, .tabBox p, p.active')];
    const tab = tabs.find(t => (t.textContent || '').includes(text));
    if (tab) { tab.click(); await sleep(2500); }
  }
  function recordAttempt(name) {
    state.attempts[name] = (state.attempts[name] || 0) + 1;
    if (state.attempts[name] >= 2 && !state.skip.includes(name)) {
      state.skip.push(name);
      log('连续两次无法完成,跳过:', name);
    }
    saveState();
  }

  async function trainingLoop() {
    if (!state.running || state.paused || state.stopped) return;
    // 外部(测试驱动)可写入该标记让脚本在下一轮停止
    try {
      if (sessionStorage.getItem('__byyxt_autoplay_stop__') === '1') {
        state.running = false;
        saveState();
        setStatus('⏹ 已按限制停止');
        return;
      }
    } catch (e) {}
    if (loginLimited()) { warnStop('⚠ 检测到该账号存在其他登录(登录设备数超限),已停止。请在其他设备退出登录后重试'); return; }
    await waitFor(() => document.querySelector('.categroy_item'), 30000);
    let items = getPendingVideos();
    if (!items.length) {
      if (loginLimited()) { warnStop('⚠ 检测到该账号存在其他登录(登录设备数超限),已停止。请在其他设备退出登录后重试'); return; }
      await clickTabByName('内容目录');
      await waitFor(() => document.querySelector('.categroy_item'), 15000);
      items = getPendingVideos();
    }
    if (loginLimited()) { warnStop('⚠ 检测到该账号存在其他登录(登录设备数超限),已停止。请在其他设备退出登录后重试'); return; }
    if (!items.length) {
      setStatus('没有可继续播放的任务，请在列表核对完成状态');
      state.running = false;
      saveState();
      return;
    }
    if (state.totalPending === null) {
      state.totalPending = items.length;
      saveState();
    }
    const remaining = [...document.querySelectorAll('.categroy_item')].filter(el =>
      isVideoItem(el) && !isDoneItem(el)
    ).length;
    if (CFG.limit > 0 && state.totalPending - remaining >= CFG.limit) {
      warnStop('已达到本次处理数量');
      return;
    }
    if (state.paused || state.stopped) return;
    const item = items[0];
    const name = getItemName(item);
    const played = (state.playCounts && state.playCounts[name]) || 0;
    if (played >= 2) {
      if (!state.skip.includes(name)) {
        state.skip.push(name);
        saveState();
      }
      if (items.length <= 1) {
        state.running = false;
        saveState();
        setStatus('⚠ 同一视频反复播放仍未被标记完成,可能是登录失效或任务未开放,已停止');
        return;
      }
      setStatus(`跳过反复无法完成的视频: ${name}`);
      await sleep(300);
      trainingLoop();
      return;
    }
    state.playCounts[name] = played + 1;
    state.currentName = name;
    state.returnUrl = location.href;
    saveState();
    setStatus(`待处理 ${items.length}/${state.totalPending} 个 → 打开: ${name}`);
    try { item.scrollIntoView({ block: 'center' }); } catch (e) {}
    item.click();
    await sleep(2500);
    if (isTrainingPage()) {
      recordAttempt(name);
      setStatus('页面未跳转,尝试下一个…');
      await sleep(500);
      trainingLoop();
    }
  }

  /* ====================== 课程播放页 ====================== */
  function pickVideo() {
    const sels = ['.viewer-player video', '.video_player_box video', '.video_box video', '.video_content video', 'video'];
    for (const s of sels) {
      const v = document.querySelector(s);
      if (v) return v;
    }
    return null;
  }

  const configuredVideos = new WeakSet();

  async function watchVideo(video, revision) {
    if (!configuredVideos.has(video)) {
      configuredVideos.add(video);
      if (CFG.mute === true) video.muted = true;
      if (Number.isFinite(CFG.playbackRate) && CFG.playbackRate >= 0.25 && CFG.playbackRate <= 16) {
        try { video.playbackRate = CFG.playbackRate; } catch {}
      }
    }
    const start = Date.now();
    let mediaError = false;
    const markError = () => { mediaError = true; };
    video.addEventListener('error', markError, { once: true });
    try {
      try {
        await video.play();
      } catch {
        setStatus('请在播放器中手动点击播放');
      }
      while (revision === playbackRevision && !state.stopped && !state.paused && !loginLimited() &&
             !video.ended && !mediaError && Date.now() - start < CFG.maxWatchMs) {
        await sleep(CFG.pollMs);
      }
      return video.ended;
    } finally {
      video.removeEventListener('error', markError);
    }
  }

  function goBack() {
    const ret = state.returnUrl;
    if (ret && ret !== location.href) {
      location.assign(ret);
    } else if (history.length > 1) {
      history.back();
    } else {
      location.assign(ret || '/');
    }
  }

  async function viewerLoop() {
    if (!state.running || state.stopped || state.paused) return;
    if (loginLimited()) { warnStop('⚠ 检测到该账号存在其他登录(登录设备数超限),已停止。请在其他设备退出登录后重试'); return; }
    const revision = ++playbackRevision;
    setStatus(`播放中: ${state.currentName || '(课程)'}`);
    const guid = new URLSearchParams(location.search).get('section_guid');

    let video = await waitFor(pickVideo, CFG.sectionTimeoutMs);

    // 旧版课程区域兜底:展开标题并点播放遮罩
    if (!video && guid) {
      const section = await waitFor(() => document.getElementById(guid), 8000);
      if (section) {
        const title = section.querySelector('.video_title');
        if (title) { try { title.click(); } catch (e) {} await sleep(600); }
        const overlay = section.querySelector('.def_img_box') || document.querySelector('.def_img_box');
        if (overlay) { try { overlay.click(); } catch (e) {} }
        video = await waitFor(pickVideo, 12000);
      }
    }

    if (revision !== playbackRevision || state.stopped || state.paused) return;
    if (!video) {
      // 可能视频接口较慢或页面未就绪:整页重载一次再试(状态仍在 sessionStorage)
      if (!new URL(location.href).searchParams.has('__retry')) {
        const u = new URL(location.href);
        u.searchParams.set('__retry', '1');
        location.replace(u.toString());
        return;
      }
      recordAttempt(state.currentName);
      setStatus('未找到视频,返回列表');
      goBack();
      return;
    }

    const ended = await watchVideo(video, revision);
    if (revision !== playbackRevision || state.stopped || state.paused) return;
    if (loginLimited()) {
      warnStop('检测到登录设备限制，已停止');
      return;
    }
    if (ended) {
      setStatus('播放结束，返回列表核对任务状态…');
    } else {
      recordAttempt(state.currentName);
      setStatus('播放异常或超时，返回任务列表');
    }
    await sleep(CFG.doneWaitMs);
    if (revision === playbackRevision && !state.stopped && !state.paused) goBack();
  }

  /* ====================== 主入口 ====================== */
  function run() {
    loadState();
    ensurePanel();
    if (!state.running || state.paused || state.stopped) {
      if (state.stopped) setStatus('已停止');
      return;
    }
    if (isTrainingPage()) trainingLoop();
    else if (isViewerPage()) viewerLoop();
  }

  function boot() {
    try { hookWindowOpen(); } catch (e) { log('window.open 拦截失败', e); }
    loadState();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        ensurePanel();
        if (CFG.autoStart && isTrainingPage() && !state.stopped) {
          state.running = true;
          saveState();
          setStatus('自动播放已启动,正在扫描视频…');
          trainingLoop();
        } else if (isViewerPage()) {
          run();
        }
      });
    } else {
      ensurePanel();
      if (CFG.autoStart && isTrainingPage() && !state.stopped) {
        state.running = true;
        saveState();
        setStatus('自动播放已启动,正在扫描视频…');
        trainingLoop();
      } else if (isViewerPage()) {
        run();
      }
    }
  }

  boot();
})();

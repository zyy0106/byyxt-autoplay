import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ensureDependencies } from './src/env.js';
import * as login from './src/login.js';
import * as runner from './src/runner.js';
import { ProgressReporter } from './src/reporter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'byyxt-autoplay')
  : path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'byyxt-autoplay');
const defaults = {
  targetUrl: '',
  browser: 'auto',
  playbackRate: null,
  mute: false,
  limit: 0,
  timeoutMs: 28800000,
  maxWatchMs: 2700000,
};
const lockPath = path.join(dataDir, '.run.lock');
const resultPath = path.join(dataDir, 'result.json');
let ownsLock = false;
let context;
let closing = false;
let dataReady = false;

function log(message) {
  const safe = String(message).replace(/https?:\/\/[^\s"'<>]+/gi, '[网址]');
  console.log('[byyxt]', safe);
  if (dataReady) {
    try {
      fs.appendFileSync(path.join(dataDir, 'run.log'), new Date().toISOString() + ' ' + safe + '\n');
    } catch (error) {
      console.error('[byyxt] 无法写入日志:', error.code);
    }
  }
}

function readConfigFile(name) {
  const file = path.join(dataDir, name);
  if (!fs.existsSync(file)) return {};
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
    return config;
  } catch {
    throw new Error(name + ' 格式错误，请检查或移走此文件。');
  }
}

function loadConfig() {
  return { ...readConfigFile('config.json'), ...readConfigFile('config.local.json') };
}

function readArgs(argv) {
  const config = {};
  for (let i = 0; i < argv.length; i++) {
    const option = argv[i];
    if (option === '--headful') continue;
    if (option === '--mute') {
      config.mute = true;
      continue;
    }
    const key = { '--target': 'targetUrl', '--browser': 'browser', '--limit': 'limit', '--rate': 'playbackRate' }[option];
    if (!key || !argv[i + 1] || argv[i + 1].startsWith('--')) {
      throw new Error('启动参数无效，请查看 --help。');
    }
    config[key] = ['limit', 'playbackRate'].includes(key) ? Number(argv[++i]) : argv[++i];
  }
  return config;
}

function validateTarget(raw) {
  let url;
  try { url = new URL(raw); } catch {}
  if (typeof raw !== 'string' || url?.origin !== 'https://byyxt.pupedu.cn' || url.username || url.password ||
      !/^\/[A-Za-z0-9_-]+\/statudentsHomeDetails\/?$/.test(url.pathname) ||
      !url.searchParams.get('training_id') || !url.searchParams.get('spu_guid') ||
      url.searchParams.get('training_id') === '你的培训ID' || url.searchParams.get('spu_guid') === '你的课程ID') {
    throw new Error('请粘贴云学堂官方 HTTPS 培训任务详情页地址。');
  }
  return url.href;
}

async function chooseTarget(replacing) {
  console.log(replacing ? '\n更换课程地址' : '\n首次使用');
  console.log('1. 在博雅云学堂打开课程，进入「学习任务」。');
  console.log('2. 复制包含 statudentsHomeDetails 的完整地址。');
  console.log('3. 粘贴到这里并按回车。直接按回车可取消。');
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write('任务地址: ');
    for await (const line of input) {
      const value = line.trim();
      if (!value) return null;
      try {
        return validateTarget(value);
      } catch (error) {
        console.log(error.message);
        process.stdout.write('请重新粘贴任务地址: ');
      }
    }
    return null;
  } finally {
    input.close();
  }
}

async function checkEnvironment(config) {
  const { pw, browserOptions } = await ensureDependencies(config, log);
  const browser = await pw.chromium.launch({ ...browserOptions, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<title>byyxt diagnostic</title>');
    if (await page.title() !== 'byyxt diagnostic') throw new Error('浏览器自检失败。');
  } finally {
    await browser.close();
  }
  log('配置和浏览器自检通过。本次未打开课程网站。');
}

function acquireLock() {
  try {
    fs.writeFileSync(lockPath, String(process.pid), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(fs.readFileSync(lockPath, 'utf8'));
    if (Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); }
      catch (probe) {
        if (probe.code === 'ESRCH') {
          // Keep ambiguous locks intact so concurrent instances cannot remove each other's lock.
          throw new Error('发现上次运行遗留的锁。确认程序已关闭后，删除数据目录中的 .run.lock 再启动。');
        }
      }
    }
    throw new Error('应用已在运行，或有遗留锁。请先关闭其他窗口。');
  }
  ownsLock = true;
}

async function cleanup(code) {
  if (closing) return;
  closing = true;
  try { await context?.close(); } catch {}
  if (ownsLock) {
    try { fs.unlinkSync(lockPath); } catch {}
  }
  process.exit(code);
}

process.on('SIGINT', () => void cleanup(130));
process.on('SIGTERM', () => void cleanup(143));

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help')) {
    console.log('用法: 双击 start.bat，或 node start.js [--target URL] [--browser auto|edge|chrome|chromium] [--limit N] [--rate N] [--mute] [--check] [--choose-target]');
    return;
  }
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('需要 Node.js 20 或以上。');
  const check = argv.includes('--check');
  const replacing = argv.includes('--choose-target');
  const args = readArgs(argv.filter(option => !['--check', '--choose-target'].includes(option)));
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const config = {
    ...defaults,
    ...loadConfig(),
    ...(process.env.BYYXT_TARGET ? { targetUrl: process.env.BYYXT_TARGET } : {}),
    ...(process.env.BYYXT_BROWSER ? { browser: process.env.BYYXT_BROWSER } : {}),
    ...(process.env.BYYXT_LIMIT ? { limit: Number(process.env.BYYXT_LIMIT) } : {}),
    ...args,
  };
  for (const key of ['limit', 'timeoutMs', 'maxWatchMs']) {
    if (!Number.isSafeInteger(config[key]) || config[key] < (key === 'limit' ? 0 : 1)) {
      throw new Error('配置项 ' + key + ' 必须是有效整数。');
    }
  }
  if (!['auto', 'edge', 'chrome', 'chromium'].includes(config.browser)) throw new Error('browser 必须是 auto、edge、chrome 或 chromium。');
  if (config.playbackRate !== null &&
      (!Number.isFinite(config.playbackRate) || config.playbackRate < 0.25 || config.playbackRate > 16)) {
    throw new Error('配置项 playbackRate 必须是 0.25 到 16 之间的数字，或 null。');
  }
  if (typeof config.mute !== 'boolean') throw new Error('配置项 mute 必须是布尔值。');
  if (typeof config.targetUrl !== 'string') throw new Error('配置项 targetUrl 必须是字符串。');
  if (check) {
    if (config.targetUrl) validateTarget(config.targetUrl);
    await checkEnvironment(config);
    return;
  }

  acquireLock();
  dataReady = true;
  log('数据目录: ' + dataDir);
  const reporter = new ProgressReporter({ projectDir: dataDir, log });
  reporter.update({ time: new Date().toISOString(), status: '准备启动' });

  fs.rmSync(resultPath, { force: true });
  if (replacing || !config.targetUrl) {
    config.targetUrl = await chooseTarget(replacing);
    if (!config.targetUrl) {
      reporter.update({ time: new Date().toISOString(), status: '已取消初始化', finished: true });
      log('已取消初始化。');
      await cleanup(0);
      return;
    }
    const localConfig = path.join(dataDir, 'config.local.json');
    const persisted = { targetUrl: config.targetUrl };
    const previous = readConfigFile('config.local.json');
    for (const key of ['browser', 'limit', 'timeoutMs', 'maxWatchMs', 'playbackRate', 'mute']) {
      const localValue = previous[key];
      if (localValue !== undefined) persisted[key] = localValue;
    }
    fs.writeFileSync(localConfig + '.tmp', JSON.stringify(persisted, null, 2) + '\n');
    fs.renameSync(localConfig + '.tmp', localConfig);
    log('已保存课程地址。');
  } else {
    config.targetUrl = validateTarget(config.targetUrl);
  }

  console.log('本次打开的课程地址：' + config.targetUrl);
  log('正在检查浏览器运行环境…');
  const dependencies = await ensureDependencies(config, log);
  const ctx = { projectDir: __dirname, dataDir, ...dependencies };
  const launched = await runner.launchBrowser(ctx, log);
  context = launched.context;
  const loginResult = await login.ensureLogin(launched.page, config.targetUrl, log);
  const result = loginResult === 'ready'
    ? await runner.run(launched.page, ctx, config, { onProgress: data => reporter.update(data) }, log)
    : { stopReason: loginResult };
  const summary = {
    time: new Date().toISOString(),
    ok: result.stopReason === 'done',
    stopReason: result.stopReason,
    pending: result.pending,
  };
  fs.writeFileSync(resultPath, JSON.stringify(summary, null, 2) + '\n');
  reporter.update({ ...summary, finished: true });
  const descriptions = {
    done: '任务列表显示全部视频已完成。',
    limit: '已达到本次处理数量。',
    incomplete: '还有未确认完成或无法处理的任务，请查看官方任务列表。',
    limited: '平台提示设备或权限受限，请在官方页面处理。',
    auth: '平台拒绝访问或会话已失效，请重新启动并检查登录状态。',
    timeout: '本次运行已超时，请查看任务列表。',
    'login-timeout': '等待课程任务页超时。请在程序打开的浏览器完成登录，或用「更换课程地址」核对链接。',
    cancelled: '本次运行已停止。',
  };
  log(descriptions[summary.stopReason] || '运行结束: ' + summary.stopReason);
  await cleanup(summary.ok || summary.stopReason === 'limit' ? 0 : 2);
}

main().catch(error => {
  log('启动或运行失败: ' + (error.message || error));
  if (dataReady) {
    const failure = { time: new Date().toISOString(), ok: false, stopReason: 'error' };
    try {
      fs.writeFileSync(resultPath, JSON.stringify(failure, null, 2) + '\n');
    } catch (writeError) {
      log('无法写入运行结果: ' + writeError.code);
    }
    new ProgressReporter({ projectDir: dataDir, log }).update({ ...failure, finished: true });
  }
  void cleanup(1);
});

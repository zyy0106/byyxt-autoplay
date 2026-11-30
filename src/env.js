import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(__dirname, '..');

export function findExecutable(names) {
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    for (const name of names) {
      const cands = process.platform === 'win32' ? [name, name + '.exe'] : [name];
      for (const c of cands) {
        const p = path.join(dir, c);
        try { if (fs.existsSync(p)) return p; } catch {}
      }
    }
  }
  return null;
}

function resolveNpmCli(npmPath) {
  // npm.cmd 只是包装脚本,真正的入口是 npm-cli.js;
  // 直接用 node 执行它可以避免 Windows 下带空格路径被 cmd 截断的问题。
  const dir = path.dirname(npmPath);
  const candidates = [
    path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch {}
  }
  return null;
}

export function runNpm(args, cwd) {
  const npm = findExecutable(['npm', 'npm.cmd']);
  if (!npm) return null;

  // 首选:用 node 直接执行 npm-cli.js(不经过 shell,路径带空格也安全)
  const cliJs = resolveNpmCli(npm);
  if (cliJs && process.execPath) {
    return spawnSync(process.execPath, [cliJs, ...args], { cwd, stdio: 'inherit', timeout: 10 * 60 * 1000 });
  }

  // 兜底:经 cmd 执行,路径用引号包裹
  if (process.platform === 'win32') {
    const command = '""' + npm + '" ' + args.join(' ') + '"';
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command],
      { cwd, stdio: 'inherit', timeout: 10 * 60 * 1000 });
  }
  return spawnSync(npm, args, { cwd, stdio: 'inherit', timeout: 10 * 60 * 1000 });
}

export function browserOptions(mode, platform = process.platform, env = process.env) {
  if (mode === 'chrome') return { channel: 'chrome' };
  if (platform === 'win32' && (mode === 'auto' || mode === 'edge')) {
    for (const root of [env['ProgramFiles(x86)'], env.ProgramFiles, env.ProgramW6432, env.LOCALAPPDATA]) {
      if (!root || !path.isAbsolute(root)) continue;
      const executablePath = path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
      if (fs.existsSync(executablePath)) return { executablePath };
    }
  }
  return mode === 'edge' ? { channel: 'msedge' } : {};
}

export async function ensureDependencies(config, log) {
  const require = createRequire(path.join(projectDir, 'package.json'));
  const expected = require('./package-lock.json').packages['node_modules/playwright'].version;
  const packageDir = path.join(projectDir, 'node_modules', 'playwright');
  const loadPlaywright = () => {
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
      return manifest.version === expected ? require(packageDir) : null;
    } catch {
      return null;
    }
  };

  let pw = loadPlaywright();
  if (!pw) {
    log('正在安装 Playwright，请保持网络连接…');
    const result = runNpm(['ci', '--no-audit', '--no-fund'], projectDir);
    if (result?.status !== 0) throw new Error('Playwright 安装失败，请检查 npm、网络和软件目录权限。');
    pw = loadPlaywright();
    if (!pw) throw new Error('安装后仍无法加载要求的 Playwright 版本。');
  }

  const options = browserOptions(config.browser);
  const managed = !options.channel && !options.executablePath;
  if (options.executablePath || options.channel === 'msedge') {
    log('使用已安装的 Microsoft Edge，跳过 Chromium 下载。');
  }
  if (managed && !fs.existsSync(pw.chromium.executablePath())) {
    log('正在下载 Chromium，请保持网络连接…');
    const cli = path.join(packageDir, 'cli.js');
    const result = spawnSync(process.execPath, [cli, 'install', 'chromium'],
      { cwd: projectDir, stdio: 'inherit', timeout: 15 * 60 * 1000 });
    if (result.status !== 0 || !fs.existsSync(pw.chromium.executablePath())) {
      throw new Error('Chromium 安装失败，请检查网络和磁盘空间。');
    }
  }
  return { pw, browserOptions: options };
}

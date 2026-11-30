const limitedText = /登录超过最大限制数|登录设备数超限|已在别处登录|账号在其它设备登录|无权访问|没有访问权限/;

export async function ensureLogin(page, targetUrl, log) {
  const target = new URL(targetUrl);
  const guid = target.pathname.split('/')[1];
  const response = await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
  if ([401, 403].includes(response?.status())) {
    log('平台拒绝访问。请检查账号和课程权限。');
    return 'auth';
  }
  log('如页面要求登录，请在官方浏览器页面完成登录、验证及协议确认。');
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    if (page.isClosed()) return 'cancelled';
    const status = await page.evaluate(({ origin, guid, pattern }) => {
      if (location.origin !== origin) return 'waiting';
      if (new RegExp(pattern).test(document.body?.innerText || '')) return 'limited';
      return localStorage.getItem('token_' + guid) ? 'ready' : 'waiting';
    }, { origin: target.origin, guid, pattern: limitedText.source }).catch(() => 'waiting');
    if (status === 'limited') {
      log('平台提示设备或访问受限。请在官方页面处理后再启动。');
      return status;
    }
    if (status === 'ready') return status;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  log('等待网页登录超时，请重新启动。');
  return 'login-timeout';
}

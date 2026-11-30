const limitedText = /登录超过最大限制数|登录设备数超限|已在别处登录|账号在其它设备登录|无权访问|没有访问权限/;

export async function ensureLogin(page, targetUrl, log) {
  const target = new URL(targetUrl);
  const guid = target.pathname.split('/')[1];
  const openTarget = () => page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const response = await openTarget();
  if ([401, 403].includes(response?.status())) {
    log('平台拒绝访问。请检查账号和课程权限。');
    return 'auth';
  }
  log('若打开的是未登录页面，请在本次打开的浏览器窗口点击登录，完成官方登录和验证。');
  const deadline = Date.now() + 5 * 60 * 1000;
  const details = {
    origin: target.origin,
    pathname: target.pathname.replace(/\/$/, ''),
    training: target.searchParams.get('training_id'),
    course: target.searchParams.get('spu_guid'),
    guid,
    pattern: limitedText.source,
  };
  let returning = false;
  while (Date.now() < deadline) {
    if (page.isClosed()) return 'cancelled';
    const status = await page.evaluate(({ origin, pathname, training, course, guid, pattern }) => {
      if (location.origin !== origin) return 'waiting';
      if (new RegExp(pattern).test(document.body?.innerText || '')) return 'limited';
      const loginDialog = document.querySelector('.el-dialog.login-dialog');
      if (loginDialog?.getClientRects().length) return 'waiting';
      const params = new URLSearchParams(location.search);
      const onCourse = location.pathname.replace(/\/$/, '') === pathname &&
        params.get('training_id') === training && params.get('spu_guid') === course;
      if (onCourse && document.querySelector('.categroy_item')) return 'ready';
      if (!localStorage.getItem('token_' + guid)) return 'waiting';
      return onCourse ? 'loading-course' : 'return-to-course';
    }, details).catch(() => 'navigating');

    if (status === 'limited') {
      log('平台提示设备或访问受限。请在官方页面处理后再启动。');
      return status;
    }
    if (status === 'ready') return status;
    if (status === 'waiting') returning = false;
    if (status === 'return-to-course' && !returning) {
      returning = true;
      log('检测到登录会话，正在返回本次保存的课程地址。');
      const retry = await openTarget();
      if ([401, 403].includes(retry?.status())) return 'auth';
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  log('等待课程任务页超时。请确认已经登录并打开正确的课程。');
  return 'login-timeout';
}

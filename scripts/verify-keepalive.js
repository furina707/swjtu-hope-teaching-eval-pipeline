'use strict';

/**
 * 验证「访问受保护页面能否续期 session」。
 *
 * 原理：Tomcat 的 session 是「滑动过期」——每次访问都会重置
 * lastAccessedTime。若如此，每 4 分钟 GET 一次就能无限延长会话，
 * 保活机制有效；反之则无效，需要重新设计。
 *
 * 全程只读 GET，不提交任何评估。
 */
const BASE = 'http://119.6.110.75:9007';

async function connect(port = 9222) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id != null && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id; pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
    setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('超时')); } }, 25000);
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  return {
    send,
    async goto(url, w = 2000) { await send('Page.navigate', { url }); await sleep(w); },
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
      return r.result.value;
    },
    close() { try { ws.close(); } catch (_) {} }
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getSessionId(b) {
  const c = await b.send('Network.getCookies', { urls: [BASE] });
  const js = (c.cookies || []).find((x) => x.name === 'JSESSIONID');
  return js ? js.value : null;
}

(async () => {
  const b = await connect();
  await b.goto(BASE + '/index.jsp', 2500);

  const before = await getSessionId(b);
  console.log('当前 JSESSIONID 前缀：' + (before || '(无)').slice(0, 16));

  console.log('\n===== 测试 1：GET 受保护页面后，session id 是否变化 =====');
  const r1 = await b.eval(`(async function(){
    var r = await fetch('/student/teachingEvaluation/evaluation/index', { cache:'no-store' });
    var t = await r.text();
    return JSON.stringify({ status: r.status, len: t.length,
      isLogin: /<title>\\s*登录\\s*<\\/title>/.test(t) });
  })()`);
  console.log('  响应：' + r1);
  const afterGet = await getSessionId(b);
  console.log('  session 变化：' + (before === afterGet ? '未变（正常，同一个会话）' : '已变为 ' + (afterGet || '').slice(0, 16)));

  console.log('\n===== 测试 2：确认服务端是否滑动过期（看响应是否返回新的 Set-Cookie）=====');
  const netLog = [];
  b.send('Network.enable');
  const info = await b.eval(`(async function(){
    var r = await fetch('/student/teachingEvaluation/evaluation/index', {
      cache: 'no-store', credentials: 'same-origin'
    });
    var cookieHeader = r.headers.get('set-cookie');
    return JSON.stringify({ status: r.status, setCookie: cookieHeader });
  })()`);
  console.log('  ' + info);

  console.log('\n===== 测试 3：请求一个静态资源是否也能续期 =====');
  const r3 = await b.eval(`(async function(){
    var r = await fetch('/css/login/login.css', { cache:'no-store' });
    return JSON.stringify({ status: r.status, type: r.headers.get('content-type') });
  })()`);
  console.log('  ' + r3);
  console.log('  （静态资源通常不经过 servlet，一般不会续期 session）');

  console.log('\n===== 结论说明 =====');
  console.log('  若每次 GET 都返回同一个 JSESSIONID 且无新 Set-Cookie，');
  console.log('  说明服务端按“最后一次访问时间”滑动计算超时，');
  console.log('  那么定期 GET 受保护页面 = 有效保活。');

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

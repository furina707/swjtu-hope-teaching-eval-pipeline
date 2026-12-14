'use strict';

/**
 * 从服务端响应头找 session 线索。
 * Tomcat 的 JSESSIONID 若是会话 cookie（无 Max-Age/Expires），
 * 超时时长完全由 web.xml 的 <session-timeout> 或 Servlet 默认(30min) 决定，
 * 无法从前端读到 —— 这正是"页面无任何线索"的原因。
 *
 * 本脚本只做只读 HEAD/GET，不提交评估。
 */
const BASE = 'http://119.6.110.75:9007';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

(async () => {
  const b = await connect();
  await b.goto(BASE + '/index.jsp', 2800);

  console.log('===== 1. 响应头（看 JSESSIONID 是否带 Max-Age）=====');
  const headers = await b.eval(`(async function(){
    var r = await fetch('/index.jsp', { cache:'no-store' });
    var h = {};
    r.headers.forEach(function(v,k){ h[k] = v; });
    return JSON.stringify({ status: r.status, headers: h }, null, 2);
  })()`);
  console.log(headers);

  console.log('\n===== 2. 全部 cookie 详情（含 expires / 名称）=====');
  const cookies = await b.send('Network.getCookies', { urls: [BASE] });
  (cookies.cookies || []).forEach((c) => {
    console.log(`  ${c.name}`);
    console.log(`    expires=${c.expires}  (${c.expires > 0
      ? Math.round((c.expires * 1000 - Date.now()) / 60000) + ' 分钟后'
      : '会话 cookie，无固定过期时间'})`);
    console.log(`    session=${c.session} httpOnly=${c.httpOnly} sameSite=${c.sameSite}`);
  });

  console.log('\n===== 3. 服务端默认行为推断 =====');
  const sessionCookies = (cookies.cookies || []).filter((c) => c.session);
  if (sessionCookies.length) {
    console.log('  存在会话级 cookie：' + sessionCookies.map((c) => c.name).join(', '));
    console.log('  → 浏览器关闭即失效；但服务端在空闲超时后仍会主动作废。');
  }

  console.log('\n===== 4. 响应头里是否有 Tomcat 版本等信息 =====');
  const server = await b.eval(`(async function(){
    var r = await fetch('/login', { cache:'no-store' });
    return JSON.stringify({
      server: r.headers.get('server'),
      contentType: r.headers.get('content-type'),
      setCookie: r.headers.get('set-cookie')
    });
  })()`);
  console.log('  ' + server);

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

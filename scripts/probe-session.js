'use strict';
/* 只读勘察：session 时效相关。
 * 1. 登录后 cookie 及其 Max-Age/Expires
 * 2. 页面里是否有心跳/保活/超时跳转逻辑
 * 3. 未登录时接口的响应特征（用于脚本检测掉线）
 */
const { sleep } = require('../tests/e2e/cdp.js');

const BASE = 'http://119.6.110.75:9007';

async function connect(port = 9222) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  let id = 0; const pending = new Map(); const handlers = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id != null && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      return;
    }
    if (msg.method) (handlers.get(msg.method) || []).forEach((f) => f(msg.params));
  });
  const send = (m, p = {}) => new Promise((resolve, reject) => {
    const mid = ++id; pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method: m, params: p }));
    setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('超时 ' + m)); } }, 30000);
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  return {
    send,
    on: (m, f) => { if (!handlers.has(m)) handlers.set(m, []); handlers.get(m).push(f); },
    async goto(url, w = 2500) { await send('Page.navigate', { url }); await sleep(w); },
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

  /* ---- 1. Cookie ---- */
  console.log('===== 当前 cookie =====');
  const cookies = await b.send('Network.getCookies', { urls: [BASE] });
  (cookies.cookies || []).forEach((c) => {
    const ttl = c.expires > 0
      ? Math.round((c.expires * 1000 - Date.now()) / 60000) + ' 分钟后过期'
      : '会话 cookie（浏览器关闭即失效）';
    console.log(`  ${c.name} = ${String(c.value).slice(0, 24)}...`);
    console.log(`     domain=${c.domain} path=${c.path} httpOnly=${c.httpOnly} secure=${c.secure}`);
    console.log(`     expires=${c.expires} -> ${ttl}`);
  });

  /* ---- 2. 页面里的超时/心跳逻辑 ---- */
  await b.goto(BASE + '/student/teachingEvaluation/evaluation/index', 2500);
  console.log('\n===== 页面源码中的超时/心跳相关代码 =====');
  const hits = await b.eval(`(function(){
    var html = document.documentElement.outerHTML;
    var out = {};
    var pats = {
      setTimeoutMs: /setTimeout\\s*\\([^,]+,\\s*(\\d{4,})\\s*\\)/g,
      heartbeat: /(heartbeat|keepalive|keep-alive|ping|refresh)/gi,
      sessionTimeout: /(sessionTimeout|session_timeout|timeout|失效|超时|重新登录|重新登陆)/g,
      jumpLogin: /(location\\.href\\s*=\\s*[\\"'][^\\"']*login[^\\"']*[\\"'])/gi
    };
    var m;
    out.timeouts = [];
    while ((m = pats.setTimeoutMs.exec(html)) && out.timeouts.length < 20) out.timeouts.push(m[1]);
    out.heartbeat = [];
    while ((m = pats.heartbeat.exec(html)) && out.heartbeat.length < 10) out.heartbeat.push(m[0]);
    out.keywords = [];
    while ((m = pats.sessionTimeout.exec(html)) && out.keywords.length < 10) out.keywords.push(m[0]);
    out.jumpLogin = [];
    while ((m = pats.jumpLogin.exec(html)) && out.jumpLogin.length < 8) out.jumpLogin.push(m[1]);
    return out;
  })()`);
  console.log(JSON.stringify(hits, null, 2));

  /* ---- 3. 全局 JS 里有没有定时器 / 保活 ---- */
  console.log('\n===== 全局范围内与登录相关的函数 =====');
  const fns = await b.eval(`(function(){
    var out = [];
    for (var k in window) {
      try {
        if (typeof window[k] === 'function' && /login|logout|session|timeout|alive|keep/i.test(k)) out.push(k);
      } catch(e){}
    }
    return out;
  })()`);
  console.log(JSON.stringify(fns, null, 2));

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

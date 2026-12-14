'use strict';
/* 检查全局 ajax 拦截器/错误处理，以及 401/302 的处理方式。只读。 */
const fs = require('node:fs');
const path = require('node:path');
const BASE = 'http://119.6.110.75:9007';
const OUT = path.resolve(__dirname, '../.probe/src');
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
  await send('Page.enable'); await send('Runtime.enable');
  return {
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
  await b.goto(BASE + '/index.jsp', 3000);

  // 1. ajaxSetup 全局配置
  console.log('===== $.ajaxSetup / 全局 ajax 拦截 =====');
  const ajaxSetup = await b.eval(`(function(){
    try {
      var s = jQuery.ajaxSettings || {};
      return JSON.stringify({
        timeout: s.timeout,
        statusCodeKeys: s.statusCode ? Object.keys(s.statusCode) : null,
        hasGlobalHandlers: !!(jQuery(document).data('events') && jQuery(document).data('events').ajaxError)
      });
    } catch(e) { return JSON.stringify({ err: String(e) }); }
  })()`);
  console.log('  ' + ajaxSetup);

  // 2. 页面里所有 ajaxError / ajaxComplete 绑定
  console.log('\n===== 源码中的 ajaxError / ajaxComplete / 302 处理 =====');
  const html = await b.eval('document.documentElement.outerHTML');
  const pats = [
    /ajaxError[^;]{0,200}/g,
    /ajaxComplete[^;]{0,200}/g,
    /status\s*==\s*302[^;]{0,150}/g,
    /status\s*==\s*401[^;]{0,150}/g,
    /status\s*==\s*500[^;]{0,150}/g,
    /responseText[^;]{0,120}login/g
  ];
  pats.forEach((re) => {
    const ms = html.match(re);
    if (ms) ms.slice(0, 3).forEach((m) => console.log('  ' + m.replace(/\s+/g, ' ').slice(0, 220)));
  });

  // 3. urpjs.js 全文检查（URP 自定义核心）
  const urpjs = fs.existsSync(path.join(OUT, 'top__js_customjs_urpjs.js'))
    ? fs.readFileSync(path.join(OUT, 'top__js_customjs_urpjs.js'), 'utf8') : '';
  console.log('\n===== urpjs.js 大小：' + urpjs.length + ' 字符 =====');
  ['login', 'timeout', 'expire', 'session', '302'].forEach((k) => {
    const idx = urpjs.toLowerCase().indexOf(k);
    if (idx >= 0) {
      console.log(`  含 "${k}" @${idx}: ${urpjs.slice(Math.max(0, idx - 120), idx + 200).replace(/\s+/g, ' ')}`);
    }
  });

  // 4. 关键：模拟一次过期请求，看响应码（不发真实提交，只 GET）
  console.log('\n===== 未登录时 GET 列表页的真实响应 =====');
  const resp = await b.eval(`(async function(){
    var r = await fetch('/student/teachingEvaluation/evaluation/index', {
      cache: 'no-store', redirect: 'follow'
    });
    var t = await r.text();
    return JSON.stringify({
      status: r.status,
      redirected: r.redirected,
      finalUrl: r.url,
      len: t.length,
      looksLogin: /<title>\\s*登录\\s*<\\/title>/.test(t)
    });
  })()`);
  console.log('  ' + resp);

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

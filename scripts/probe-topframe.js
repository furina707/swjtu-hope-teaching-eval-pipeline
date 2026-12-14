'use strict';

/**
 * 检查顶层框架 / iframe / 所有 JS 全局里的 session 超时机制。
 * URP 常把列表页嵌在 index.jsp 的 iframe 中，顶层才有超时跳转脚本。
 * 只读。
 */

const fs = require('node:fs');
const path = require('node:path');

const BASE = 'http://119.6.110.75:9007';
const OUT_DIR = path.resolve(__dirname, '../.probe/src');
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
    setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('超时 ' + method)); } }, 25000);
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
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // 打开首页框架
  console.log('打开 index.jsp 顶层框架…');
  await b.goto(BASE + '/index.jsp', 3500);

  const info = await b.eval(`JSON.stringify({
    url: location.href,
    title: document.title,
    frameCount: window.frames.length,
    iframes: Array.prototype.map.call(document.querySelectorAll('iframe'), function(f){
      return { id: f.id, name: f.name, src: f.src };
    })
  })`);
  console.log('顶层：' + info);

  const top = JSON.parse(info);
  if (top.url.includes('/login')) {
    console.log('>>> 已掉线到登录页，请重新登录后再跑。');
    b.close();
    return;
  }

  // 抓顶层 HTML
  const topHtml = await b.eval('document.documentElement.outerHTML');
  fs.writeFileSync(path.join(OUT_DIR, 'top-frame.html'), topHtml, 'utf8');
  console.log('顶层 HTML：' + topHtml.length + ' 字符');

  // 顶层所有 script
  const scripts = await b.eval(`(function(){
    var out = [];
    document.querySelectorAll('script[src]').forEach(function(s){
      if (out.indexOf(s.src) < 0) out.push(s.src);
    });
    return out;
  })()`);
  console.log('顶层脚本 ' + scripts.length + ' 个：');
  scripts.forEach((s) => console.log('  ' + s));

  // 逐个抓 + 搜索
  const PATTERNS = [
    /setMaxInactiveInterval/i,
    /sessionTime/i, /session_time/i, /timeout/i,
    /\b(1800|1200|900|600)\b/,
    /重新登录/, /登录超时/, /会话超时/, /已超时/, /过期/,
    /location\.href\s*=\s*['"][^'"]*login/i,
    /top\.location/i,
    /window\.open\s*\(\s*['"][^'"]*login/i
  ];

  const allResources = [];
  for (const src of scripts) {
    const body = await b.eval(`(async function(){
      try {
        var r = await fetch(${JSON.stringify(src)});
        if (!r.ok) return null;
        return await r.text();
      } catch(e) { return null; }
    })()`);
    if (typeof body === 'string') {
      const name = 'top_' + src.replace(BASE, '').replace(/[^a-zA-Z0-9._-]/g, '_');
      fs.writeFileSync(path.join(OUT_DIR, name), body, 'utf8');
      allResources.push({ src, name, text: body });
    }
  }
  // 顶层 HTML 也纳入
  allResources.push({ src: '(top html)', name: 'top-frame.html', text: topHtml });

  console.log('\n===== 顶层资源中的超时线索 =====');
  let found = 0;
  for (const res of allResources) {
    for (const re of PATTERNS) {
      const m = res.text.match(re);
      if (!m) continue;
      found += 1;
      const idx = Math.max(0, res.text.indexOf(m[0]) - 150);
      const ctx = res.text.slice(idx, idx + 320).replace(/\s+/g, ' ');
      console.log(`\n  [${res.name}] 命中 <${m[0]}>`);
      console.log(`    ${ctx}`);
    }
  }
  if (!found) console.log('  顶层资源中未找到超时配置');

  /* 全局定时器普查：看有没有基于 setInterval 的心跳或倒计时跳转 */
  console.log('\n===== 全局定时器线索 =====');
  const timers = await b.eval(`(function(){
    var out = [];
    for (var k in window) {
      try {
        var v = window[k];
        if (typeof v === 'function' && /time|alive|keep|heart|check|login|out/i.test(k)) {
          out.push({ name: k, body: String(v).replace(/\\s+/g,' ').slice(0, 260) });
        }
      } catch(e){}
    }
    return out.slice(0, 20);
  })()`);
  timers.forEach((t) => {
    console.log(`\n  ${t.name}()`);
    console.log(`    ${t.body}`);
  });
  if (!timers.length) console.log('  无相关全局函数');

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

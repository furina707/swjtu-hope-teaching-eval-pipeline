'use strict';

/**
 * 从已登录的浏览器里抓取页面源码与所有 JS 资源，搜索 session 超时线索。
 * 全程只读：GET 页面与静态资源，不提交任何评估。
 */

const fs = require('node:fs');
const path = require('node:path');

const BASE = 'http://119.6.110.75:9007';
const INDEX = BASE + '/student/teachingEvaluation/evaluation/index';
const OUT_DIR = path.resolve(__dirname, '../.probe/src');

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const b = await connect();
  fs.mkdirSync(OUT_DIR, { recursive: true });

  await b.goto(INDEX, 2800);

  /* 1. 抓当前页 HTML */
  const html = await b.eval('document.documentElement.outerHTML');
  fs.writeFileSync(path.join(OUT_DIR, 'index-live.html'), html, 'utf8');
  console.log('已保存实时列表页 HTML：' + html.length + ' 字符');

  /* 2. 列出所有 script src，并逐个抓取 */
  const scripts = await b.eval(`(function(){
    var out = [];
    document.querySelectorAll('script[src]').forEach(function(s){
      if (out.indexOf(s.src) < 0) out.push(s.src);
    });
    return out;
  })()`);
  console.log('\n脚本资源共 ' + scripts.length + ' 个');

  const fetched = [];
  for (const src of scripts) {
    const body = await b.eval(`(async function(){
      try {
        var r = await fetch(${JSON.stringify(src)}, { cache: 'force-cache' });
        if (!r.ok) return null;
        return await r.text();
      } catch(e) { return null; }
    })()`);
    if (typeof body === 'string') {
      const name = src.replace(BASE, '').replace(/[^a-zA-Z0-9._-]/g, '_');
      fs.writeFileSync(path.join(OUT_DIR, name), body, 'utf8');
      fetched.push({ src, name, len: body.length });
    }
  }
  console.log('成功抓取 ' + fetched.length + ' 个脚本');

  /* 3. 搜索超时线索 */
  const PATTERNS = [
    /sessionTimeOut/i, /sessionTimeout/i, /SESSION_TIMEOUT/i,
    /timeout\s*[:=]\s*\d+/i, /maxInactive/i,
    /\b30\s*\*\s*60\b/, /\b1800\b/, /\b1200\b/, /\b900\b/,
    /session\.setMaxInactiveInterval/i,
    /重新登录/, /登录超时/, /会话超时/, /已过期/, /失效/
  ];

  console.log('\n===== 在抓取到的资源中搜索超时线索 =====');
  const hits = [];
  for (const f of fetched) {
    const text = fs.readFileSync(path.join(OUT_DIR, f.name), 'utf8');
    for (const re of PATTERNS) {
      const m = text.match(re);
      if (m) {
        const idx = Math.max(0, text.indexOf(m[0]) - 100);
        hits.push({
          file: f.name,
          pattern: String(re),
          match: m[0],
          context: text.slice(idx, idx + 240).replace(/\s+/g, ' ')
        });
      }
    }
  }
  // 同时在 HTML 里搜
  for (const re of PATTERNS) {
    const m = html.match(re);
    if (m) {
      const idx = Math.max(0, html.indexOf(m[0]) - 100);
      hits.push({
        file: 'index-live.html',
        pattern: String(re),
        match: m[0],
        context: html.slice(idx, idx + 240).replace(/\s+/g, ' ')
      });
    }
  }

  if (!hits.length) {
    console.log('  未找到明确的超时配置');
  } else {
    hits.slice(0, 25).forEach((h) => {
      console.log(`\n  [${h.file}] 命中 ${h.match}`);
      console.log(`    ${h.context}`);
    });
  }

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

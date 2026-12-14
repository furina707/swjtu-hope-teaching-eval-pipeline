'use strict';

/**
 * 实测 session 超时：保持登录，每 60 秒探测一次受保护页面，记录多久掉线。
 *
 * 用法：node scripts/session-timer.js [最长分钟数]
 *
 * 只会 GET 列表页（只读），不会提交任何评估。
 * 结果同时写入 .probe/session-timer.log。
 */

const fs = require('node:fs');
const path = require('node:path');

const BASE = 'http://119.6.110.75:9007';
const PROBE_URL = BASE + '/student/teachingEvaluation/evaluation/index';
const MAX_MIN = parseInt(process.argv[2] || '60', 10);
const LOG = path.resolve(__dirname, '../.probe/session-timer.log');
const INTERVAL_MS = 60 * 1000;

async function connect(port = 9222) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('没有页面目标');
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
    setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('超时')); } }, 20000);
  });
  await send('Runtime.enable');
  return {
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description };
      return r.result.value;
    },
    close() { try { ws.close(); } catch (_) {} }
  };
}

/** 探测一次：返回是否仍在线。用 fetch 读内容判定，避免 redirect 判断不了。 */
async function probe(b) {
  return b.eval(`(async function(){
    try {
      var r = await fetch('/student/teachingEvaluation/evaluation/index', {
        cache: 'no-store', credentials: 'same-origin'
      });
      var t = await r.text();
      var isLogin = /<title>\\s*登录\\s*<\\/title>/i.test(t) ||
                    /type=["']password["']/i.test(t);
      return { online: !isLogin, status: r.status, len: t.length, redirected: r.redirected };
    } catch (e) {
      return { online: null, err: String(e) };
    }
  })()`);
}

(async () => {
  const b = await connect();
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  const lines = [];
  const log = (s) => {
    console.log(s);
    lines.push(s);
    fs.writeFileSync(LOG, lines.join('\n') + '\n', 'utf8');
  };

  log('session 超时实测开始 ' + new Date().toLocaleString('zh-CN'));
  log('探测频率：每 60 秒，最长 ' + MAX_MIN + ' 分钟');
  log('');

  const start = Date.now();
  let lastOnline = null;

  for (let i = 0; i <= MAX_MIN; i += 1) {
    const r = await probe(b);
    const elapsed = Math.round((Date.now() - start) / 60000);
    const stamp = new Date().toLocaleTimeString('zh-CN');

    if (r.online === null) {
      log(`[${stamp}] +${elapsed}min  探测异常：${r.err}`);
    } else if (r.online) {
      lastOnline = elapsed;
      log(`[${stamp}] +${elapsed}min  在线 (status=${r.status}, len=${r.len})`);
    } else {
      log(`[${stamp}] +${elapsed}min  已掉线 (status=${r.status}, redirected=${r.redirected})`);
      log('');
      log('>>> 结论：session 在上次在线(+' + lastOnline + 'min) 到本次(+' +
          elapsed + 'min) 之间过期，即约 ' + lastOnline + '~' + elapsed + ' 分钟。');
      break;
    }

    if (i < MAX_MIN) await new Promise((r2) => setTimeout(r2, INTERVAL_MS));
  }

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

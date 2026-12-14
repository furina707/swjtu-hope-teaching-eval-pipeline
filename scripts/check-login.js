'use strict';
/* 快速检查当前浏览器登录状态 */
async function connect(port = 9222) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('无页面');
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
      p.resolve(m.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const mid = ++id; pending.set(mid, { resolve });
    ws.send(JSON.stringify({ id: mid, method, params }));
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

(async () => {
  const b = await connect();
  const info = await b.eval(`JSON.stringify({
    url: location.href,
    title: document.title,
    hasPassword: !!document.querySelector('input[type=password]')
  })`);
  console.log(info);

  const probe = await b.eval(`(async function(){
    try {
      var r = await fetch('/student/teachingEvaluation/evaluation/index', { cache:'no-store' });
      var t = await r.text();
      return JSON.stringify({ status: r.status, len: t.length,
        isLogin: /<title>\\s*登录\\s*<\\/title>/i.test(t) || /type=["']password["']/i.test(t) });
    } catch(e) { return JSON.stringify({ err: String(e) }); }
  })()`);
  console.log(probe);
  b.close();
})().catch((e) => { console.error(e); process.exitCode = 1; });

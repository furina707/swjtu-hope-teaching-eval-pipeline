'use strict';
/* 只读：统计列表页未评行数量，并检查 navigable 行为。
 * 不点击任何按钮（除非 --click 显式传入，且只点未评行的「评估」）。 */

const { sleep } = require('../tests/e2e/cdp.js');
const INDEX = 'http://119.6.110.75:9007/student/teachingEvaluation/evaluation/index';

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
    setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('超时')); } }, 20000);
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
  await b.goto(INDEX, 2800);

  const stats = await b.eval(`(function(){
    var rows = [];
    document.querySelectorAll('table tbody tr, table tr').forEach(function(tr){
      var tds = tr.querySelectorAll('td');
      if (tds.length < 5) return;
      var btn = tr.querySelector('button');
      rows.push({
        op: (tds[0].innerText||'').trim(),
        who: (tds[2].innerText||'').trim(),
        done: (tds[4].innerText||'').trim(),
        btnFn: btn ? (btn.getAttribute('onclick')||'').split('(')[0] : null
      });
    });
    var undone = rows.filter(function(r){ return r.done !== '是'; });
    return {
      total: rows.length,
      done: rows.filter(function(r){ return r.done === '是'; }).length,
      undone: undone.length,
      undoneList: undone.slice(0, 10),
      hasEvalFn: typeof window.evaluation === 'function',
      hasEvalResultFn: typeof window.evaluationResult === 'function'
    };
  })()`);

  console.log('===== 列表页统计 =====');
  console.log('  总行数  : ' + stats.total);
  console.log('  已评    : ' + stats.done);
  console.log('  未评    : ' + stats.undone);
  console.log('  未评明细: ' + JSON.stringify(stats.undoneList, null, 2));
  console.log('  window.evaluation()      存在: ' + stats.hasEvalFn);
  console.log('  window.evaluationResult() 存在: ' + stats.hasEvalResultFn);

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

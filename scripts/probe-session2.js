'use strict';
/* 实测 session 掉线特征：观察鉴权失败时接口的响应形态。
 * 只调用只读接口（列表页/详情页），不触碰 assessment 提交接口。 */
const { sleep } = require('../tests/e2e/cdp.js');

const BASE = 'http://119.6.110.75:9007';
const INDEX = BASE + '/student/teachingEvaluation/evaluation/index';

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
    setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('超时 ' + method)); } }, 30000);
  });
  await send('Page.enable'); await send('Runtime.enable');
  return {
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

  /* A. 正常登录态下，关键接口的响应头 */
  await b.goto(INDEX, 2500);
  console.log('===== 登录态：index 页响应特征 =====');
  const ok = await b.eval(`(async function(){
    var r = await fetch('/student/teachingEvaluation/evaluation/index', {redirect:'manual'});
    return {
      status: r.status,
      type: r.type,
      redirected: r.redirected,
      url: r.url,
      len: (await r.text()).length
    };
  })()`);
  console.log(JSON.stringify(ok, null, 2));

  /* B. 详情页在登录态下的响应 */
  console.log('\n===== 登录态：evaluationPage（不带参数）=====');
  const detailNoParam = await b.eval(`(async function(){
    var r = await fetch('/student/teachingEvaluation/teachingEvaluation/evaluationPage', {
      method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:'', redirect:'manual'
    });
    var t = await r.text();
    return { status: r.status, len: t.length, head: t.slice(0,200).replace(/\\s+/g,' ') };
  })()`);
  console.log(JSON.stringify(detailNoParam, null, 2));

  /* C. 伪造过期：清掉 JSESSIONID，看未登录特征 */
  console.log('\n===== 模拟掉线：删除 JSESSIONID 后 =====');
  const drop = await b.eval(`(async function(){
    document.cookie = 'JSESSIONID=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    var results = {};
    try {
      var r1 = await fetch('/student/teachingEvaluation/evaluation/index', {redirect:'manual'});
      var t1 = await r1.text();
      results.index = { status: r1.status, len: t1.length,
        isLoginPage: /登录|login|username|password/i.test(t1.slice(0,3000)),
        head: t1.replace(/\\s+/g,' ').slice(0,150) };
    } catch(e) { results.index = { err: String(e) }; }

    try {
      var r2 = await fetch('/student/teachingEvaluation/teachingEvaluation/evaluationPage', {
        method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:'', redirect:'manual'
      });
      var t2 = await r2.text();
      results.detail = { status: r2.status, len: t2.length,
        isLoginPage: /登录|login|username|password/i.test(t2.slice(0,3000)),
        head: t2.replace(/\\s+/g,' ').slice(0,150) };
    } catch(e) { results.detail = { err: String(e) }; }

    return results;
  })()`);
  console.log(JSON.stringify(drop, null, 2));

  /* D. 恢复：重新访问首页看是否还会被弹回登录 */
  console.log('\n===== 掉线后再访问首页 =====');
  const after = await b.eval(`(async function(){
    var r = await fetch('/index.jsp', {redirect:'manual'});
    var t = await r.text();
    return { status: r.status, len: t.length,
      isLogin: /登录/.test(t.slice(0,2000)) };
  })()`);
  console.log(JSON.stringify(after, null, 2));

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

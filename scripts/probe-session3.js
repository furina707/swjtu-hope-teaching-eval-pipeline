'use strict';
/* 用导航方式（而非 fetch）观察掉线后的真实现象：
 * 直接导航到受保护页面，看最终落地 URL 与页面标题。
 * 这是脚本实际会遇到的场景。 */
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
    async goto(url, w = 2500) { await send('Page.navigate', { url }); await sleep(w); },
    async eval(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
      return r.result.value;
    },
    close() { try { ws.close(); } catch (_) {} }
  };
}

async function snapshot(b, label) {
  const url = await b.eval('location.href');
  const title = await b.eval('document.title');
  const hasLoginForm = await b.eval(
    '!!document.querySelector("input[type=password]") || /登录/.test(document.title)'
  );
  const hasEvalTable = await b.eval(
    '!document.querySelector("table") ? false : document.querySelectorAll("table tr").length > 3'
  );
  console.log(`[${label}]`);
  console.log('  URL      : ' + url);
  console.log('  标题     : ' + title);
  console.log('  有登录表单: ' + hasLoginForm);
  console.log('  有评教表格: ' + hasEvalTable);
  return { url, title, hasLoginForm, hasEvalTable };
}

(async () => {
  const b = await connect();

  console.log('===== 当前状态（刚才删过 JSESSIONID）=====');
  await b.goto(INDEX, 2500);
  const now = await snapshot(b, '当前');

  if (now.url.includes('login') || now.hasLoginForm) {
    console.log('\n>>> 当前已掉线，说明删除 JSESSIONID 立即失效。');
    console.log('>>> 这就是掉线的可检测特征。');
  } else {
    console.log('\n>>> 仍在登录态。');
    /* 主动制造掉线：把 JSESSIONID 设成无效值 */
    console.log('\n===== 制造无效 session（JSESSIONID 设为假值）=====');
    await b.eval(`document.cookie = 'JSESSIONID=INVALID_SESSION_FOR_TEST; path=/'`);
    await b.goto(INDEX, 3000);
    await snapshot(b, '无效 session 后');

    // 测试直接访问受保护页面
    console.log('\n===== 无效 session 下访问 evaluationPage =====');
    const r = await b.eval(`(async function(){
      var fd = new URLSearchParams();
      fd.append('evaluatedPeople','x'); fd.append('evaluatedPeopleNumber','1');
      fd.append('questionnaireCode','1'); fd.append('questionnaireName','x');
      fd.append('coureSequenceNumber','1'); fd.append('evaluationContentNumber','1');
      fd.append('evaluationContentContent',''); fd.append('count','1');
      var resp = await fetch('/student/teachingEvaluation/teachingEvaluation/evaluationPage', {
        method:'POST',
        headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8'},
        body: fd.toString()
      });
      var t = await resp.text();
      return { status: resp.status, len: t.length,
        head: t.replace(/\\s+/g,' ').slice(0, 300) };
    })()`);
    console.log('  响应：' + JSON.stringify(r, null, 2));
  }

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

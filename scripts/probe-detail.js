'use strict';
/* 只读探查 v5：把真实 evaluationPage 的 HTML 存到本地，供离线分析。
 * 仅 GET/POST 读取页面，绝不调用提交接口。 */

const fs = require('node:fs');
const path = require('node:path');
const { sleep } = require('../tests/e2e/cdp.js');

const INDEX_URL = 'http://119.6.110.75:9007/student/teachingEvaluation/evaluation/index';
const OUT = path.resolve(__dirname, '../.probe/evaluationPage.html');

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
    const msg = JSON.parse(ev.data);
    if (msg.id != null && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  });
  const send = (m, p = {}) => new Promise((resolve, reject) => {
    const mid = ++id; pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method: m, params: p }));
    setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('超时 ' + m)); } }, 30000);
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
  await b.goto(INDEX_URL, 3000);

  const rows = await b.eval(`(function(){
    var out = [];
    document.querySelectorAll('table tbody tr').forEach(function(tr){
      var tds = tr.querySelectorAll('td');
      if (tds.length < 5) return;
      var btn = tr.querySelector('button');
      out.push({
        who: (tds[2].innerText||'').trim(),
        course: (tds[3].innerText||'').trim(),
        done: (tds[4].innerText||'').trim(),
        onclick: btn ? btn.getAttribute('onclick') : null
      });
    });
    return out;
  })()`);

  console.log('共 ' + rows.length + ' 行，已评估标记分布：');
  const byDone = {};
  rows.forEach((r) => { byDone[r.done] = (byDone[r.done] || 0) + 1; });
  console.log(JSON.stringify(byDone));

  const m = /evaluationResult\("([^"]*)","([^"]*)","([^"]*)","([^"]*)","([^"]*)"\)/.exec(rows[0].onclick || '');
  if (!m) { console.log('参数解析失败'); b.close(); return; }
  const [, qnCode, qnName, peopleNumber, people, evalContentNo] = m;

  const html = await b.eval(`(async function(){
    var fd = new URLSearchParams();
    fd.append('count', '15');
    fd.append('evaluatedPeople', ${JSON.stringify(people)});
    fd.append('evaluatedPeopleNumber', ${JSON.stringify(peopleNumber)});
    fd.append('questionnaireCode', ${JSON.stringify(qnCode)});
    fd.append('questionnaireName', ${JSON.stringify(qnName)});
    fd.append('coureSequenceNumber', '1');
    fd.append('evaluationContentNumber', ${JSON.stringify(evalContentNo)});
    fd.append('evaluationContentContent', '');
    fd.append('tokenValue', document.forms.WjList.tokenValue.value);
    var r = await fetch('/student/teachingEvaluation/teachingEvaluation/evaluationPage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: fd.toString()
    });
    return await r.text();
  })()`);

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, html, 'utf8');
  console.log('\n已保存到 ' + OUT + '  (' + html.length + ' 字符)');
  console.log('教师：' + people + '（' + peopleNumber + '）');

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

'use strict';

/**
 * 在真实详情页上验证「勾选 + 填评语」，但**绝不提交**。
 *
 * 做法：在页面里覆盖 window.toEvaluation，让它只记录调用、不真正提交；
 * 然后注入脚本让它跑完勾选和填评语，最后打印结果。
 *
 * 这样可以在真实 DOM 上验证选择逻辑，而不会产生任何评估记录。
 *
 * 用法：node scripts/verify-real-live.js
 */

const { sleep } = require('../tests/e2e/cdp.js');

const BASE = 'http://119.6.110.75:9007';
const INDEX = BASE + '/student/teachingEvaluation/evaluation/index';
const DETAIL = BASE + '/student/teachingEvaluation/teachingEvaluation/evaluationPage';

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

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond });
  console.log(`  ${cond ? '✔' : '✘'} ${name}${detail !== undefined ? ' — ' + detail : ''}`);
}

(async () => {
  const b = await connect();

  // 1. 从列表页取第一个教师的参数
  await b.goto(INDEX, 2800);
  const param = await b.eval(`(function(){
    var tr = document.querySelector('table tbody tr') || document.querySelectorAll('table tr')[1];
    var btn = tr.querySelector('button');
    var m = /evaluationResult\\("([^"]*)","([^"]*)","([^"]*)","([^"]*)","([^"]*)"\\)/.exec(btn.getAttribute('onclick')||'');
    if (!m) return null;
    return {
      questionnaireCode: m[1], questionnaireName: m[2],
      evaluatedPeopleNumber: m[3], evaluatedPeople: m[4],
      evaluationContentNumber: m[5],
      token: document.forms.WjList.tokenValue.value
    };
  })()`);

  if (!param) { console.log('无法取得参数'); b.close(); return; }
  console.log('目标教师：' + param.evaluatedPeople + '（' + param.evaluatedPeopleNumber + '）');
  console.log('问卷：' + param.questionnaireName);

  // 2. 用 POST 打开真实详情页（与点「评估」等效，只打开不提交）
  console.log('\n打开真实详情页（不提交）…');
  await b.eval(`(function(){
    var f = document.forms.WjList;
    f.evaluatedPeople.value = ${JSON.stringify(param.evaluatedPeople)};
    f.evaluatedPeopleNumber.value = ${JSON.stringify(param.evaluatedPeopleNumber)};
    f.questionnaireCode.value = ${JSON.stringify(param.questionnaireCode)};
    f.questionnaireName.value = ${JSON.stringify(param.questionnaireName)};
    f.evaluationContentNumber.value = ${JSON.stringify(param.evaluationContentNumber)};
    f.coureSequenceNumber.value = '1';
    f.submit();
  })()`);
  await sleep(3500);

  const onDetail = await b.eval(`JSON.stringify({
    url: location.href,
    title: document.title,
    hasStDaForm: !!document.forms.StDaForm,
    radioCount: document.querySelectorAll('input[type=radio]').length,
    hasZgpj: !!document.querySelector('textarea[name=zgpj]'),
    remainM: (document.getElementById('RemainM')||{}).textContent,
    remainS: (document.getElementById('RemainS')||{}).textContent,
    hasToEvaluation: typeof window.toEvaluation === 'function'
  })`);
  console.log('详情页：' + onDetail);
  const d = JSON.parse(onDetail);
  if (!d.hasStDaForm) {
    console.log('\n>>> 没进到详情页，可能被重定向或需要不同入口，停止验证。');
    b.close();
    return;
  }

  // 3. 关键：禁掉真实提交，避免产生评估记录
  await b.eval(`(function(){
    window.__realSubmitCalls = [];
    window.toEvaluation = function(optType){
      window.__realSubmitCalls.push(optType);
      // 不调用原实现，不弹确认框，不提交
      return false;
    };
    // 同时拦掉直接的表单提交
    var f = document.forms.StDaForm;
    if (f) f.addEventListener('submit', function(e){ e.preventDefault(); });
    return true;
  })()`);
  console.log('\n已拦截 toEvaluation，真实提交被禁用。');

  // 4. 注入 core.js，在真实 DOM 上跑勾选
  const fs = require('node:fs');
  const path = require('node:path');
  const coreSrc = fs.readFileSync(path.resolve(__dirname, '../src/core.js'), 'utf8');

  await b.eval(`(function(){
    ${coreSrc}
    return typeof AutoEvalCore !== 'undefined';
  })()`);

  const reportJson = await b.eval(`(function(){
    var C = window.AutoEvalCore;
    if (!C) return JSON.stringify({ err: 'core 未加载' });
    var r = C.selectAllAnswers(document, window);
    var c = C.fillComment(document, window, '老师授课认真，逻辑清晰，非常有收获。');
    var remain = C.getRemainSeconds(document);
    var teacher = C.detectTeacherKey(document, location.href);
    return JSON.stringify({ report: r, comment: c, remain: remain, teacher: teacher });
  })()`);

  const out = JSON.parse(reportJson);
  if (out.err) { console.log('失败：' + out.err); b.close(); return; }

  const r = out.report;
  console.log('\n===== 真实页面上的勾选结果 =====');
  console.log('  题目分组 : ' + r.groups);
  console.log('  已勾选   : ' + r.changed);
  console.log('  跳过     : ' + r.skipped);
  console.log('  得分     : ' + r.scorePercent + '%');
  r.details.forEach((x) => console.log(`    ${x.name} -> ${x.value} (权重 ${x.weight})`));

  console.log('\n===== 断言 =====');
  check('识别出 5 道评教题', r.groups === 5, r.groups);
  check('5 题全部勾选', r.changed === 5, r.changed);
  check('无遗漏', r.unchecked.length === 0, r.unchecked.length);
  check('得分 100%', r.scorePercent === 100, r.scorePercent + '%');
  check('全部满分档', r.details.every((x) => x.weight === 1));

  // 页面上实际的 checked 状态复核
  const verified = await b.eval(`(function(){
    var groups = {};
    document.querySelectorAll('input[type=radio]').forEach(function(x){
      if (!x.name) return;
      if (!/^\\d+_/.test(x.value || '')) return;
      groups[x.name] = groups[x.name] || [];
      groups[x.name].push({ v: x.value, checked: x.checked });
    });
    var bad = [];
    Object.keys(groups).forEach(function(n){
      var sel = groups[n].filter(function(o){ return o.checked; });
      if (sel.length !== 1 || !/_1$/.test(sel[0].v)) bad.push({ name: n, sel: sel.map(function(o){return o.v;}) });
    });
    return JSON.stringify({
      groupCount: Object.keys(groups).length,
      bad: bad,
      checkedTotal: document.querySelectorAll('input[type=radio]:checked').length,
      zcmsChecked: Array.prototype.filter.call(
        document.querySelectorAll('input[name=zcms]'), function(x){ return x.checked; }).length,
      commentLen: (document.querySelector('textarea[name=zgpj]').value || '').length
    });
  })()`);
  const v = JSON.parse(verified);
  console.log('  页面实际：' + JSON.stringify(v));

  check('页面上每题恰好 1 项被选中', v.bad.length === 0, JSON.stringify(v.bad));
  check('页面共 5 组题', v.groupCount === 5, v.groupCount);
  check('zcms 未被勾选', v.zcmsChecked === 0, v.zcmsChecked);
  check('评语已写入 textarea', v.commentLen > 0, v.commentLen + ' 字');
  check('倒计时可读', out.remain !== null, out.remain + ' 秒');

  // 5. 确认没有任何提交发生
  const submits = await b.eval(`JSON.stringify(window.__realSubmitCalls || [])`);
  check('全程未触发提交', submits === '[]', submits);

  const fail = results.filter((x) => !x.ok).length;
  console.log('\n汇总：' + (results.length - fail) + '/' + results.length + ' 通过');
  console.log('\n注意：本次未提交任何评估，toEvaluation 已被拦截。');
  process.exitCode = fail ? 1 : 0;

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

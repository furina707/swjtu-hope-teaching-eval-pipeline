'use strict';

/**
 * 用真实抓取的 evaluationPage.html 验证 core.js 的选择逻辑。
 *
 * 这是最接近实战的离线验证：DOM 结构、value 格式、name、zcms 干扰
 * 全部来自真实教务网页面，不是仿真。
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const Core = require('../src/core.js');
const { Document, Element } = require('../tests/dom-stub.js');

const HTML_FILE = path.resolve(__dirname, '../.probe/evaluationPage.html');

if (!fs.existsSync(HTML_FILE)) {
  console.error('缺少 ' + HTML_FILE + '，请先运行 scripts/probe5.js');
  process.exit(1);
}

const html = fs.readFileSync(HTML_FILE, 'utf8');

/**
 * 极简 HTML 解析：只关心 input / textarea 及其属性，足够验证选择逻辑。
 * 不追求完整 DOM 语义。
 */
function parseRealHtml(html, doc) {
  const stStart = html.indexOf('name="StDaForm"');
  const stEnd = html.indexOf('</form>', stStart);
  const seg = html.slice(stStart, stEnd > 0 ? stEnd : stStart + 40000);

  // 题目 radio
  const radios = [...seg.matchAll(/<input([^>]*)>/g)];
  let count = 0;
  const names = new Set();
  radios.forEach((m) => {
    const attrs = m[1];
    const type = (/type="([^"]*)"/.exec(attrs) || [])[1];
    if (type !== 'radio') return;
    const name = (/name="([^"]*)"/.exec(attrs) || [])[1];
    const value = (/value="([^"]*)"/.exec(attrs) || [])[1];
    if (!name) return;
    const node = doc.createElement('input');
    node.setAttribute('type', 'radio');
    node.setAttribute('name', name);
    node.setAttribute('value', value);
    doc.body.appendChild(node);
    count += 1;
    names.add(name);
  });

  // textarea[name=zgpj]
  const taMatch = /<textarea[^>]*name="zgpj"[^>]*>/.exec(html);
  if (taMatch) {
    const ta = doc.createElement('textarea');
    ta.setAttribute('name', 'zgpj');
    doc.body.appendChild(ta);
  }

  // 倒计时
  if (/id="RemainM"/.test(html)) {
    const m = doc.createElement('span');
    m.setAttribute('id', 'RemainM');
    m.textContent = '1';
    doc.body.appendChild(m);
  }
  if (/id="RemainS"/.test(html)) {
    const s = doc.createElement('span');
    s.setAttribute('id', 'RemainS');
    s.textContent = '30';
    doc.body.appendChild(s);
  }

  // 页面上那个无关的 zcms 组（在 StDaForm 外，但同页）
  ['1', '2', '3'].forEach((v) => {
    const node = doc.createElement('input');
    node.setAttribute('type', 'radio');
    node.setAttribute('name', 'zcms');
    node.setAttribute('value', v);
    doc.body.appendChild(node);
  });

  return { count, names: [...names], hasZgpj: !!taMatch };
}

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail });
  console.log(`  ${cond ? '✔' : '✘'} ${name}${detail ? ' — ' + detail : ''}`);
}

const doc = new Document();
const info = parseRealHtml(html, doc);

console.log('真实页面解析结果：');
console.log('  题目 radio 数：' + info.count);
console.log('  题目 name   ：' + JSON.stringify(info.names));
console.log('  有评语框    ：' + info.hasZgpj);

const win = { Event: require('../tests/dom-stub.js').Event,
               MouseEvent: require('../tests/dom-stub.js').MouseEvent };

console.log('\n运行 selectAllAnswers：');
const report = Core.selectAllAnswers(doc, win);

console.log('  分组数：' + report.groups);
console.log('  已勾选：' + report.changed);
console.log('  跳过  ：' + report.skipped);
console.log('  得分  ：' + report.scorePercent + '%');
console.log('  明细  ：');
report.details.forEach((d) => {
  console.log(`    ${d.name} -> ${d.value} (权重 ${d.weight})`);
});

console.log('\n断言：');
check('只识别出 5 道评教题', report.groups === 5, '实际 ' + report.groups);
check('zcms 未被当成题目', report.groups === info.names.length, '真实题目 name 数 ' + info.names.length);
check('5 题全部勾选', report.changed === 5, '实际 ' + report.changed);
check('没有遗漏题目', report.unchecked.length === 0);
check('总分 100%', report.scorePercent === 100, '实际 ' + report.scorePercent + '%');

// 每题必须选到满分档
const allFull = report.details.every((d) => d.weight === 1);
check('所有题都选中满分档（_1）', allFull,
  allFull ? '5/5 均为满分' : JSON.stringify(report.details.filter((d) => d.weight !== 1)));

// zcms 组不应被勾选
const zcmsChecked = doc.querySelectorAll('input[name="zcms"]').filter((r) => r.checked);
check('zcms 组没有被勾选', zcmsChecked.length === 0, '实际勾选 ' + zcmsChecked.length);

// 评语
const cf = Core.fillComment(doc, win, '老师授课认真，逻辑清晰，非常有收获。');
check('评语可填写', cf.ok, JSON.stringify(cf));

// 倒计时
const remain = Core.getRemainSeconds(doc);
check('倒计时可解析', remain === 90, '解析为 ' + remain + ' 秒');

const fail = results.filter((r) => !r.ok).length;
console.log('\n汇总：' + (results.length - fail) + '/' + results.length + ' 通过');
process.exitCode = fail ? 1 : 0;

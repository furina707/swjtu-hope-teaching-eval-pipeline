'use strict';

/**
 * 端到端测试：真实 Chrome 加载仿真 URP 页面，注入脚本，验证行为。
 *
 * 用法：node tests/e2e/run.js [--heads-up]
 *   --heads-up  显示浏览器窗口，便于肉眼观察
 */

const fs = require('node:fs');
const path = require('node:path');
const { launch, installInterception, sleep } = require('./cdp.js');

const ROOT = path.resolve(__dirname, '../..');
const FIXTURES = path.resolve(__dirname, '../fixtures');
const DIST = path.join(ROOT, 'dist', 'swjtu-hope-eval-pipeline.user.js');
const V1 = path.join(ROOT, 'reference', 'v1.1.user.js');

const ORIGIN = 'http://119.6.110.75:9007';
const INDEX_URL = ORIGIN + '/student/teachingEvaluation/evaluation/index';
const DETAIL_URL = ORIGIN + '/student/teachingEvaluation/teachingEvaluation/evaluationPage';

/* 去掉元数据块，只留可执行代码（fixture 用 localhost 直连，不需要 @match） */
function stripMeta(src) {
  return src.replace(/^\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*/, '');
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const icon = ok ? '✔' : '✘';
  console.log(`  ${icon} ${name}${detail ? ' — ' + detail : ''}`);
}

function assert(name, cond, detail) {
  record(name, !!cond, cond ? detail : (detail || '断言失败'));
  return !!cond;
}

/* ------------------------------------------------------------------ */

async function testV12SingleDetail(browser) {
  console.log('\n[用例] v1.2 单页评教：勾选 A + 填评语 + 倒计时提交');

  await browser.goto(`${DETAIL_URL}?teacherName=张三&cd=2`, { waitMs: 1200 });

  // 面板应已创建
  const panel = await browser.eval('!!document.getElementById("auto-eval-panel")');
  assert('控制面板已注入', panel);

  // 点击开始
  await browser.eval('document.querySelector("#auto-eval-panel .ae-start").click()');

  // 等待提交结果
  const got = await browser.waitFor('!!window.__submitResult', { timeout: 20000 });
  if (!assert('在超时前产生提交结果', got)) return;

  const res = await browser.eval('window.__submitResult');
  assert('提交成功', res.ok, res.ok ? `共 ${res.count} 题` : res.reasons.join(' / '));

  // 每题都必须选 A
  const answers = res.answers || {};
  const notA = Object.keys(answers).filter((k) => !/_1$/.test(answers[k]));
  assert('每题都选了 A（value 以 _1 结尾）', notA.length === 0,
    notA.length ? ('未选 A 的题：' + notA.join(',')) : Object.keys(answers).length + ' 题全部为 A');

  assert('评语非空', !!(res.comment && res.comment.trim()), `评语：${res.comment}`);

  // 页面内部状态（证明事件真的派发了）
  const state = await browser.eval('window.__evalState');
  const stateEmpty = Object.keys(state.answers || {}).length === 0;
  assert('页面内部状态已更新（事件确实派发）', !stateEmpty,
    stateEmpty ? '页面没收到任何 change/click，说明是直接赋值' : Object.keys(state.answers).length + ' 题被页面记录');

  // 日志里应能看到提交
  const logText = await browser.eval('document.getElementById("ae-log").textContent');
  assert('面板日志记录了提交', /已调用提交/.test(logText), logText.replace(/\s+/g, ' ').slice(-70));
}

async function testV12Variant(browser, name, query, expect) {
  console.log(`\n[用例] v1.2 题目结构变体：${name}`);
  await browser.goto(`${DETAIL_URL}?${query}`, { waitMs: 1200 });

  await browser.eval('document.querySelector("#auto-eval-panel .ae-start").click()');
  const got = await browser.waitFor('!!window.__submitResult', { timeout: 20000 });
  if (!assert('产生提交结果', got)) return;

  const res = await browser.eval('window.__submitResult');
  assert(expect.label, expect.check(res), expect.describe(res));
}

/* ------------------------------------------------------------------ */

async function testV11Contrast(browser) {
  console.log('\n[对照] v1.1 原版在同一页面上的表现（应失败）');

  await browser.goto(`${DETAIL_URL}?teacherName=张三&cd=2`, { waitMs: 1200 });

  // v1.1 注入时脚本已被替换成 v1.1 源码（见 run()），其按钮 id 是 auto-eval-btn
  const hasBtn = await browser.eval('!!document.getElementById("auto-eval-btn")');
  if (!assert('v1.1 按钮已注入', hasBtn)) return;

  await browser.eval('document.getElementById("auto-eval-btn").click()');

  const got = await browser.waitFor('!!window.__submitResult', { timeout: 20000 });
  if (!assert('v1.1 产生了提交结果', got)) return;

  const res = await browser.eval('window.__submitResult');
  // 这里期望「失败」——正是 v1.1 的缺陷。若意外成功，说明 fixture 不够严格。
  assert('v1.1 提交被拒（复现缺陷）', res.ok === false,
    res.ok ? '意外成功，仿真页未能复现缺陷' : res.reasons.join(' / '));

  const state = await browser.eval('window.__evalState');
  assert('v1.1 未让页面收到事件（页面状态为空）',
    Object.keys(state.answers || {}).length === 0,
    '页面内部 state.answers 为空，证实直接赋值 checked 不触发监听');
}

/* ------------------------------------------------------------------ */

async function testV12Pipeline(browser) {
  console.log('\n[用例] v1.2 流水线：列表页逐位推进，全部完成后收工');

  // 先清空 localStorage，从干净状态开始
  await browser.goto(INDEX_URL, { waitMs: 800 });
  await browser.eval('localStorage.clear()');
  await browser.goto(INDEX_URL, { waitMs: 1000 });

  await browser.eval('document.querySelector("#auto-eval-panel .ae-start").click()');

  // 轮询：直到回到列表页且显示「全部教师评估完成」或超时
  const finished = await browser.waitFor(
    '/全部教师评估完成/.test(document.getElementById("ae-status")?.textContent || "")',
    { timeout: 60000, interval: 400 }
  );

  const status = await browser.eval('document.getElementById("ae-status").textContent');
  const logText = await browser.eval('document.getElementById("ae-log").textContent');
  const visited = await browser.eval('JSON.parse(localStorage.getItem("auto_eval_visited") || "{}")');

  assert('流水线跑到「全部教师评估完成」', finished, status);
  assert('三位教师都被记录为已评', Object.keys(visited).length === 3,
    '记录的教师：' + Object.keys(visited).join(', '));

  // 注意：state.log 随页面跳转重建，无法跨页累计，
  // 因此这里以 localStorage 里的 visited 记录作为“确实逐位推进”的证据。
  const names = Object.keys(visited).sort();
  assert('推进顺序覆盖全部三位教师',
    JSON.stringify(names) === JSON.stringify(['张三', '李四', '王五'].sort()),
    names.join(', '));

  // 运行标记应已被清除
  const flag = await browser.eval('localStorage.getItem("auto_eval_running")');
  assert('结束后清除了运行标记', flag === null, 'auto_eval_running=' + flag);

  // 再点一次开始，应立即判定全部完成（不重复评）
  await browser.eval('document.querySelector("#auto-eval-panel .ae-start").click()');
  await sleep(2500);
  const status2 = await browser.eval('document.getElementById("ae-status").textContent');
  assert('再次开始时不重复评教', /全部教师评估完成/.test(status2), status2);
}

/* ------------------------------------------------------------------ */

async function testResume(browser) {
  console.log('\n[用例] 接力：详情页中断后重新打开能自动继续');

  await browser.goto(INDEX_URL, { waitMs: 800 });
  await browser.eval('localStorage.clear()');
  await browser.eval('localStorage.setItem("auto_eval_running", "true")');

  await browser.goto(`${DETAIL_URL}?teacherName=张三&cd=2`, { waitMs: 1200 });
  const auto = await browser.waitFor('!!window.__submitResult', { timeout: 20000 });
  const res = await browser.eval('window.__submitResult || {}');

  assert('带运行标记进入详情页时自动开始', auto && res.ok === true,
    auto ? (res.ok ? '自动完成提交' : JSON.stringify(res.reasons)) : '未自动开始');
}

/* ------------------------------------------------------------------ */

async function testSessionLost(browser) {
  console.log('\n[用例] session 过期：页面跳回登录页时应暂停而非空转');

  await browser.goto(INDEX_URL, { waitMs: 800 });
  await browser.eval('localStorage.clear()');
  await browser.eval('localStorage.setItem("auto_eval_visited", JSON.stringify({"已评老师":1}))');

  // 直接落到登录页，模拟 session 过期后的跳转
  await browser.goto(ORIGIN + '/login', { waitMs: 1500 });

  const hasPanel = await browser.eval('!!document.getElementById("auto-eval-panel")');
  assert('登录页也注入了面板', hasPanel);

  const tip = await browser.eval('!!document.getElementById("ae-relogin-tip")');
  assert('登录页显示了过期提示条', tip);

  const status = await browser.eval('document.getElementById("ae-status")?.textContent || ""');
  assert('状态提示登录过期', /登录|过期/.test(status), status);

  const visited = await browser.eval('JSON.parse(localStorage.getItem("auto_eval_visited") || "{}")');
  assert('已评进度被保留（重新登录后不会重复评）', Object.keys(visited).length === 1,
    Object.keys(visited).join(','));

  // 运行标记应被清掉，避免在登录页上继续跑
  const flag = await browser.eval('localStorage.getItem("auto_eval_running")');
  assert('登录页上清除了运行标记', flag === null, 'flag=' + flag);

  // 点击「开始」也不应在登录页上跑起来
  const before = await browser.eval('document.getElementById("ae-status")?.textContent || ""');
  await sleep(1500);
  const after = await browser.eval('document.getElementById("ae-status")?.textContent || ""');
  assert('登录页上没有开始空转', before === after, `"${after}"`);
}

/* ------------------------------------------------------------------ */

async function run() {
  const headsup = process.argv.includes('--heads-up');
  const v12Source = stripMeta(fs.readFileSync(DIST, 'utf8'));
  const v11Source = stripMeta(fs.readFileSync(V1, 'utf8'));

  console.log('端到端测试');
  console.log('  v1.2 产物：' + path.relative(ROOT, DIST));
  console.log('  v1.1 原始：' + path.relative(ROOT, V1));
  console.log('  浏览器：' + (headsup ? '有界面' : '无头') + ' Chrome');

  // 两个独立浏览器实例，分别注入不同版本，避免互相污染
  console.log('\n======== 运行 v1.2 ========');
  const b12 = await launch({ headless: !headsup });
  try {
    await installInterception(b12.client, { fixturesDir: FIXTURES, injectedScript: v12Source });
    await testV12SingleDetail(b12);
    await testV12Variant(b12, '某题没有 A 选项', 'teacherName=李四&cd=1&hunt=noA', {
      label: '无 A 选项的题回退到次优项，不整题空白',
      check: (r) => r.ok === false && !r.reasons.some((x) => /未作答/.test(x)),
      describe: (r) => (r.ok ? '整体通过' : r.reasons.join(' / '))
    });
    await testV12Variant(b12, '首题 A 项被禁用', 'teacherName=王五&cd=1&hunt=disabled', {
      label: '跳过 disabled 选项，选下一个可用项',
      check: (r) => r.ok === false ? !r.reasons.some((x) => /未作答/.test(x)) : true,
      describe: (r) => (r.ok ? '整体通过' : r.reasons.join(' / '))
    });
    await testV12Pipeline(b12);
    await testResume(b12);
    await testSessionLost(b12);
  } finally {
    await b12.close();
  }

  console.log('\n======== 运行 v1.1（对照） ========');
  const b11 = await launch({ headless: !headsup });
  try {
    await installInterception(b11.client, { fixturesDir: FIXTURES, injectedScript: v11Source });
    await testV11Contrast(b11);
  } finally {
    await b11.close();
  }

  /* 汇总 */
  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log('\n======== 汇总 ========');
  console.log(`  通过 ${pass} / ${results.length}，失败 ${fail}`);
  if (fail) {
    console.log('\n  失败项：');
    results.filter((r) => !r.ok).forEach((r) => console.log(`    ✘ ${r.name} — ${r.detail}`));
  }
  process.exitCode = fail ? 1 : 0;
}

run().catch((err) => {
  console.error('测试崩溃：', err);
  process.exitCode = 1;
});

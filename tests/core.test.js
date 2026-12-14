'use strict';

const test = require('node:test');
const assert = require('node:assert');

const Core = require('../src/core.js');
const { Document, el } = require('./dom-stub.js');

function makeWindow() {
  const win = {
    Event: require('./dom-stub.js').Event,
    MouseEvent: require('./dom-stub.js').MouseEvent
  };
  return win;
}

/** 造一个典型的 URP 评教详情页：3 道题，每题 5 个选项，value 形如 "1_1".."1_5"。 */
function buildDetailDoc({ questions = 3, options = 5, withCountdown = true } = {}) {
  const doc = new Document();
  const form = el(doc, 'form', { parent: doc.body });
  for (let q = 1; q <= questions; q += 1) {
    for (let o = 1; o <= options; o += 1) {
      el(doc, 'input', {
        type: 'radio',
        name: 'pj0' + q,
        value: q + '_' + o,
        parent: form
      });
    }
  }
  el(doc, 'textarea', { name: 'zgpj', parent: form });
  if (withCountdown) {
    el(doc, 'span', { id: 'RemainM', text: '0', parent: doc.body });
    el(doc, 'span', { id: 'RemainS', text: '3', parent: doc.body });
  }
  return doc;
}

test('isIndexPage / isDetailPage 能正确判别 URL', () => {
  assert.equal(Core.isIndexPage('http://119.6.110.75:9007/student/teachingEvaluation/evaluation/index?x=1'), true);
  assert.equal(Core.isDetailPage('http://119.6.110.75:9007/student/teachingEvaluation/teachingEvaluation/evaluationPage?evaluationId=9'), true);
  assert.equal(Core.isIndexPage('http://119.6.110.75:9007/student/teachingEvaluation/teachingEvaluation/evaluationPage'), false);
  assert.equal(Core.isDetailPage('http://119.6.110.75:9007/student/teachingEvaluation/evaluation/index'), false);
});

test('scoreOption 识别 A 项，并给出回退排序值', () => {
  assert.equal(Core.scoreOption({ value: '1_1' }).isPositive, true);
  assert.equal(Core.scoreOption({ value: '3_1' }).isPositive, true);
  assert.equal(Core.scoreOption({ value: '2_3' }).isPositive, false);
  assert.equal(Core.scoreOption({ value: '2_3' }).rank, 3);
  assert.equal(Core.scoreOption({ value: '1' }).isPositive, true);
});

test('selectAllAnswers：每题都选中 A，且不是全选', () => {
  const doc = buildDetailDoc({ questions: 3, options: 5 });
  const report = Core.selectAllAnswers(doc, makeWindow());

  assert.equal(report.groups, 3);
  assert.equal(report.changed, 3);
  assert.equal(report.skipped, 0);
  assert.deepEqual(report.unchecked, []);

  for (let q = 1; q <= 3; q += 1) {
    const group = doc.querySelectorAll('input[name="pj0' + q + '"]');
    const checked = group.filter((r) => r.checked);
    assert.equal(checked.length, 1, '第 ' + q + ' 题应恰好选中一项');
    assert.equal(checked[0].value, q + '_1');
  }
});

test('selectAllAnswers：没有满分档时回退到权重最大项，不留空白', () => {
  const doc = new Document();
  const form = el(doc, 'form', { parent: doc.body });
  // 该题没有 _1（满分）档
  ['20_0.7', '20_0.5', '20_0'].forEach((v) => {
    el(doc, 'input', { type: 'radio', name: 'q1', value: v, parent: form });
  });

  const report = Core.selectAllAnswers(doc, makeWindow());
  assert.equal(report.changed, 1);
  assert.equal(report.unchecked.length, 0);
  assert.equal(doc.querySelector('input[name="q1"][value="20_0.7"]').checked, true);
});

test('selectAllAnswers：跳过 disabled 选项', () => {
  const doc = new Document();
  const form = el(doc, 'form', { parent: doc.body });
  el(doc, 'input', { type: 'radio', name: 'q1', value: '1_1', disabled: true, parent: form });
  el(doc, 'input', { type: 'radio', name: 'q1', value: '1_2', parent: form });

  const report = Core.selectAllAnswers(doc, makeWindow());
  assert.equal(doc.querySelector('input[value="1_1"]').checked, false);
  assert.equal(doc.querySelector('input[value="1_2"]').checked, true);
  assert.equal(report.changed, 1);
});

test('selectAllAnswers：勾选时派发 change 事件（v1.1 的致命缺陷回归测试）', () => {
  const doc = buildDetailDoc({ questions: 1, options: 5 });
  const win = makeWindow();
  const target = doc.querySelector('input[value="1_1"]');

  const seen = [];
  target.addEventListener('change', () => seen.push('change'));
  target.addEventListener('input', () => seen.push('input'));
  target.addEventListener('click', () => seen.push('click'));

  Core.selectAllAnswers(doc, win);

  assert.ok(seen.includes('change'), '必须派发 change，否则 jQuery 状态不更新');
  assert.ok(seen.includes('click'));
});

test('fillComment 写入评语并派发 input', () => {
  const doc = buildDetailDoc({ questions: 1 });
  const win = makeWindow();
  const ta = doc.querySelector('textarea[name="zgpj"]');

  const seen = [];
  ta.addEventListener('input', () => seen.push('input'));

  const res = Core.fillComment(doc, win, '测试评语');
  assert.equal(res.ok, true);
  assert.equal(ta.value, '测试评语');
  assert.deepEqual(seen, ['input']);
});

test('fillComment 空字符串回落到默认评语', () => {
  const doc = buildDetailDoc({ questions: 1 });
  const res = Core.fillComment(doc, makeWindow(), '   ');
  assert.equal(res.ok, true);
  assert.equal(doc.querySelector('textarea').value, Core.DEFAULT_COMMENT);
});

test('fillComment 无 textarea 时优雅失败', () => {
  const doc = new Document();
  const res = Core.fillComment(doc, makeWindow(), 'x');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no-textarea');
});

test('getRemainSeconds 解析倒计时', () => {
  const doc = buildDetailDoc({ questions: 1 });
  assert.equal(Core.getRemainSeconds(doc), 3);

  doc.querySelector('#RemainM').textContent = '1';
  doc.querySelector('#RemainS').textContent = '30';
  assert.equal(Core.getRemainSeconds(doc), 90);

  const empty = new Document();
  assert.equal(Core.getRemainSeconds(empty), null);
});

/** 造一个 index 页：若干行，每行一位教师 + 一个评估按钮。 */
function buildIndexDoc(rows) {
  const doc = new Document();
  const table = el(doc, 'table', { parent: doc.body });
  rows.forEach((row) => {
    const tr = el(doc, 'tr', { parent: table });
    el(doc, 'td', { text: row.name, parent: tr });
    const td = el(doc, 'td', { parent: tr });
    el(doc, 'button', { text: row.text, parent: td, disabled: !!row.disabled });
  });
  return doc;
}

test('pickNextEvaluationTarget：跳过“查看”按钮', () => {
  const doc = buildIndexDoc([
    { name: '张三', text: '查看' },
    { name: '李四', text: '评估' }
  ]);
  const btn = Core.pickNextEvaluationTarget(doc, {});
  assert.ok(btn);
  assert.equal(Core.targetKey(btn), '李四');
});

test('pickNextEvaluationTarget：跳过 visited 里的教师，逐个推进', () => {
  const doc = buildIndexDoc([
    { name: '张三', text: '评估' },
    { name: '李四', text: '评估' },
    { name: '王五', text: '评估' }
  ]);

  const first = Core.pickNextEvaluationTarget(doc, {});
  assert.equal(Core.targetKey(first), '张三');

  const second = Core.pickNextEvaluationTarget(doc, { 张三: 1 });
  assert.equal(Core.targetKey(second), '李四');

  const third = Core.pickNextEvaluationTarget(doc, { 张三: 1, 李四: 1 });
  assert.equal(Core.targetKey(third), '王五');

  const done = Core.pickNextEvaluationTarget(doc, { 张三: 1, 李四: 1, 王五: 1 });
  assert.equal(done, null, '全部评完应返回 null，从而结束流水线');
});

test('pickNextEvaluationTarget：跳过已评/禁用按钮', () => {
  const doc = buildIndexDoc([
    { name: '张三', text: '已评' },
    { name: '李四', text: '评估', disabled: true },
    { name: '王五', text: '评估' }
  ]);
  assert.equal(Core.targetKey(Core.pickNextEvaluationTarget(doc, {})), '王五');
});

test('targetKey：不把序号列当成教师名（真实列表页回归）', () => {
  const doc = new Document();
  const table = el(doc, 'table', { parent: doc.body });
  ['张三', '李四'].forEach((name, i) => {
    const tr = el(doc, 'tr', { parent: table });
    el(doc, 'td', { text: String(i + 1), parent: tr });   // 序号列
    el(doc, 'td', { text: name, parent: tr });            // 姓名列
    el(doc, 'td', { text: '高等数学', parent: tr });      // 课程列
    const opTd = el(doc, 'td', { parent: tr });
    el(doc, 'button', { text: '评估', parent: opTd });
  });

  const buttons = doc.querySelectorAll('button');
  assert.equal(Core.targetKey(buttons[0]), '张三');
  assert.equal(Core.targetKey(buttons[1]), '李四');
});

test('detectTeacherKey：优先取教师名容器', () => {
  const doc = new Document();
  el(doc, 'div', { id: 'teacherName', text: '赵老师', parent: doc.body });
  assert.equal(Core.detectTeacherKey(doc, ''), '赵老师');
});

test('detectTeacherKey：退化到 URL 参数', () => {
  const doc = new Document();
  doc.title = '';
  const key = Core.detectTeacherKey(doc, 'http://x/y?teacherName=%E9%92%B1%E8%80%81%E5%B8%88');
  assert.equal(key, '钱老师');
});

test('submitEvaluation：优先使用页面自带的 toEvaluation', () => {
  const doc = buildDetailDoc({ questions: 1 });
  const calls = [];
  const win = Object.assign(makeWindow(), { toEvaluation: (a) => calls.push(a) });

  const res = Core.submitEvaluation(doc, win);
  assert.equal(res.ok, true);
  assert.equal(res.via, 'toEvaluation');
  assert.deepEqual(calls, ['submit']);
});

test('submitEvaluation：函数抛错时如实返回失败', () => {
  const doc = buildDetailDoc({ questions: 1 });
  const win = Object.assign(makeWindow(), {
    toEvaluation: () => { throw new Error('boom'); }
  });
  const res = Core.submitEvaluation(doc, win);
  assert.equal(res.ok, false);
  assert.equal(res.error, 'boom');
});

test('submitEvaluation：没有全局函数时回退到提交按钮', () => {
  const doc = buildDetailDoc({ questions: 1 });
  const btn = el(doc, 'button', { text: '提交', parent: doc.body });
  const clicked = [];
  btn.addEventListener('click', () => clicked.push(1));

  const res = Core.submitEvaluation(doc, makeWindow());
  assert.equal(res.ok, true);
  assert.equal(res.via, 'button');
  assert.equal(clicked.length, 1);
});

test('confirmDialog 能点到 layui 确认按钮', () => {
  const doc = new Document();
  const btn = el(doc, 'a', { class: 'layui-layer-btn0', text: '确定', parent: doc.body });
  const clicked = [];
  btn.addEventListener('click', () => clicked.push(1));

  assert.equal(Core.confirmDialog(doc, makeWindow()), true);
  assert.equal(clicked.length, 1);
});

test('运行标记：可写可清', () => {
  const store = {
    _m: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null; },
    setItem(k, v) { this._m[k] = String(v); },
    removeItem(k) { delete this._m[k]; }
  };

  Core.writeStore(store, Core.RUN_FLAG, true);
  assert.equal(Core.readStore(store, Core.RUN_FLAG, false), true);

  Core.clearRunFlag(store);
  assert.equal(Core.readStore(store, Core.RUN_FLAG, false), false);
  assert.equal(store.getItem(Core.RUN_FLAG), null);
});

test('visited 记录：markVisited 后可读、resetVisited 后清空', () => {
  const store = {
    _m: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null; },
    setItem(k, v) { this._m[k] = String(v); },
    removeItem(k) { delete this._m[k]; }
  };

  Core.markVisited(store, '张三');
  assert.deepEqual(Object.keys(Core.readVisited(store)), ['张三']);

  Core.markVisited(store, '李四');
  assert.deepEqual(Object.keys(Core.readVisited(store)).sort(), ['张三', '李四'].sort());

  Core.resetVisited(store);
  assert.deepEqual(Core.readVisited(store), {});
});

test('readVisited 遇到脏数据返回空对象而不是崩溃', () => {
  const store = {
    getItem() { return 'not-json'; },
    setItem() {},
    removeItem() {}
  };
  assert.deepEqual(Core.readVisited(store), {});
});

/* ============ 以下用例基于 2026-12 对真实教务网的勘察结果 ============ */

/** 真实详情页的题目结构：value 是「题号_权重」，满分档为 _1。 */
function buildRealDetailDoc() {
  const doc = new Document();
  const form = el(doc, 'form', { name: 'StDaForm', parent: doc.body });
  const questions = [
    { name: '0000000034', values: ['30_1', '30_0.75', '30_0.5', '30_0.25', '30_0'] },
    { name: '0000000087', values: ['20_1', '20_0.7', '20_0.5', '20_0'] },
    { name: '0000000028', values: ['20_1', '20_0.6', '20_0'] },
    { name: '0000000150', values: ['10_1', '10_0.2', '10_0'] },
    { name: '0000000017', values: ['20_1', '20_0.7', '20_0.5', '20_0'] }
  ];
  questions.forEach((q) => {
    q.values.forEach((v) => {
      el(doc, 'input', { type: 'radio', name: q.name, value: v, parent: form });
    });
  });
  el(doc, 'textarea', { name: 'zgpj', parent: form });
  el(doc, 'span', { id: 'RemainM', text: '1', parent: doc.body });
  el(doc, 'span', { id: 'RemainS', text: '0', parent: doc.body });
  // 页面上的无关 radio：「选择周次模式」，在评教表单外
  const other = el(doc, 'div', { parent: doc.body });
  ['1', '2', '3'].forEach((v) => {
    el(doc, 'input', { type: 'radio', name: 'zcms', value: v, parent: other });
  });
  return doc;
}

test('真实结构：scoreOption 按权重判档，_1 为满分项', () => {
  assert.equal(Core.scoreOption({ value: '30_1' }).isPositive, true);
  assert.equal(Core.scoreOption({ value: '30_1' }).weight, 1);
  assert.equal(Core.scoreOption({ value: '30_0.75' }).isPositive, false);
  assert.equal(Core.scoreOption({ value: '30_0.75' }).weight, 0.75);
  assert.equal(Core.scoreOption({ value: '20_0' }).weight, 0);
  assert.equal(Core.scoreOption({ value: '10_0.2' }).weight, 0.2);
});

test('真实结构：isQuestionRadio 排除 zcms 等无关 radio', () => {
  assert.equal(Core.isQuestionRadio({ name: 'zcms', value: '1' }), false);
  assert.equal(Core.isQuestionRadio({ name: '0000000017', value: '20_1' }), true);
});

test('真实结构：5 题全部选中满分项，得分 100%', () => {
  const doc = buildRealDetailDoc();
  const report = Core.selectAllAnswers(doc, makeWindow());

  assert.equal(report.groups, 5, '只应统计 5 道评教题，不含 zcms');
  assert.equal(report.changed, 5);
  assert.equal(report.scorePercent, 100);
  assert.deepEqual(report.unchecked, []);

  const groups = ['0000000034', '0000000087', '0000000028', '0000000150', '0000000017'];
  groups.forEach((name) => {
    const checked = doc.querySelectorAll('input[name="' + name + '"]').filter((r) => r.checked);
    assert.equal(checked.length, 1);
    assert.ok(/_1$/.test(checked[0].value), name + ' 应选中满分档，实际 ' + checked[0].value);
  });
});

test('真实结构：zcms 组不应被勾选（回归）', () => {
  const doc = buildRealDetailDoc();
  Core.selectAllAnswers(doc, makeWindow());
  const zcms = doc.querySelectorAll('input[name="zcms"]').filter((r) => r.checked);
  assert.equal(zcms.length, 0, '「选择周次模式」不是评教题，不应被改动');
});

test('真实结构：某题满分档被禁用时，回退到权重最大的项而非 0 分档', () => {
  const doc = new Document();
  const form = el(doc, 'form', { name: 'StDaForm', parent: doc.body });
  el(doc, 'input', { type: 'radio', name: 'q1', value: '30_1', disabled: true, parent: form });
  ['30_0.75', '30_0.5', '30_0.25', '30_0'].forEach((v) => {
    el(doc, 'input', { type: 'radio', name: 'q1', value: v, parent: form });
  });

  Core.selectAllAnswers(doc, makeWindow());
  const checked = doc.querySelectorAll('input[name="q1"]').filter((r) => r.checked);
  assert.equal(checked.length, 1);
  assert.equal(checked[0].value, '30_0.75',
    '禁用满分档后必须回退到次高档，绝不能选 30_0（0 分）');
});

test('真实结构：满分基准取该组最高档，全部选满即 100%', () => {
  const doc = new Document();
  const form = el(doc, 'form', { name: 'StDaForm', parent: doc.body });
  // 只有低分档可选（模拟满分档缺失的极端情况）
  ['30_0.5', '30_0.25', '30_0'].forEach((v) => {
    el(doc, 'input', { type: 'radio', name: 'q1', value: v, parent: form });
  });
  const report = Core.selectAllAnswers(doc, makeWindow());
  // 该组最高档是 0.5，选到它就等于拿满这一题
  assert.equal(report.scorePercent, 100);
  assert.equal(doc.querySelector('input[name="q1"][value="30_0.5"]').checked, true);
});

test('真实列表页结构：按「是否已评估」列挑选未评行', () => {
  const doc = new Document();
  const table = el(doc, 'table', { parent: doc.body });
  const tbody = el(doc, 'tbody', { parent: table });

  const rows = [
    { op: '查看', qn: '2026-2027学年秋季学期中期学生评教', who: '刘洋（数学）', course: '离散数学', done: '是' },
    { op: '查看', qn: '2026-2027学年秋季学期中期学生评教', who: '蒋娇', course: '家庭投资理财', done: '是' },
    { op: '评估', qn: '2026-2027学年秋季学期中期学生评教', who: '张兰', course: '大学英语Ⅲ', done: '否' }
  ];

  rows.forEach((r) => {
    const tr = el(doc, 'tr', { parent: tbody });
    [r.op, r.qn, r.who, r.course, r.done].forEach((text) => {
      el(doc, 'td', { text, parent: tr });
    });
    // 操作列按钮其实是第一个 td 里的
    const firstTd = tr.childNodes[0];
    el(doc, 'button', { text: r.op, parent: firstTd });
  });

  const btn = Core.pickNextEvaluationTarget(doc, {});
  assert.ok(btn, '应找到未评的那一行');
  assert.equal(btn.textContent, '评估');

  const cells = btn.closest('tr').querySelectorAll('td');
  assert.equal(Core.rowKey(cells, btn), '张兰', '应取被评人列而非问卷名或序号');
});

test('真实列表页结构：全部已评时返回 null', () => {
  const doc = new Document();
  const table = el(doc, 'table', { parent: doc.body });
  const tbody = el(doc, 'tbody', { parent: table });
  [1, 2].forEach((i) => {
    const tr = el(doc, 'tr', { parent: tbody });
    const opTd = el(doc, 'td', { parent: tr });
    el(doc, 'button', { text: '查看', parent: opTd });
    ['2026-2027学年秋季学期中期学生评教', '刘洋' + i, '离散数学', '是'].forEach((t) => {
      el(doc, 'td', { text: t, parent: tr });
    });
  });

  assert.equal(Core.pickNextEvaluationTarget(doc, {}), null);
});

test('真实提交框：确认按钮文字是「是」', () => {
  const doc = new Document();
  const layer = el(doc, 'div', { class: 'layui-layer', parent: doc.body });
  const btnBox = el(doc, 'div', { class: 'layui-layer-btn', parent: layer });
  const yes = el(doc, 'a', { text: '是', parent: btnBox });
  el(doc, 'a', { text: '我再想一下', parent: btnBox });

  const clicked = [];
  yes.addEventListener('click', () => clicked.push(1));

  assert.equal(Core.confirmDialog(doc, makeWindow()), true);
  assert.equal(clicked.length, 1);
});

/* ============ session 过期（掉回登录页）检测 ============ */

test('isLoginPage：URL 命中 /login', () => {
  assert.equal(Core.isLoginPage('http://119.6.110.75:9007/login', null), true);
  assert.equal(Core.isLoginPage('http://119.6.110.75:9007/login?error=1', null), true);
});

test('isLoginPage：识别 invalidSession（真实掉线跳转，来自 index.jsp）', () => {
  assert.equal(
    Core.isLoginPage('http://119.6.110.75:9007/login?errorCode=invalidSession', null),
    true
  );
});

test('isLoginPage：评教页不算登录页', () => {
  assert.equal(
    Core.isLoginPage('http://119.6.110.75:9007/student/teachingEvaluation/evaluation/index', null),
    false
  );
  assert.equal(
    Core.isLoginPage('http://119.6.110.75:9007/student/teachingEvaluation/teachingEvaluation/evaluationPage', null),
    false
  );
});

test('isLoginPage：靠密码框识别（URL 未变但已被踢回登录）', () => {
  const doc = new Document();
  el(doc, 'input', { type: 'password', parent: doc.body });
  assert.equal(Core.isLoginPage('http://119.6.110.75:9007/student/x', doc), true);
});

test('isLoginPage：靠标题识别', () => {
  const doc = new Document();
  doc.title = '登录';
  assert.equal(Core.isLoginPage('http://119.6.110.75:9007/student/x', doc), true);

  const doc2 = new Document();
  doc2.title = '学生评估问卷列表';
  assert.equal(Core.isLoginPage('http://119.6.110.75:9007/student/x', doc2), false);
});

// ==UserScript==
// @name         西南交通大学希望学院教务网教学评估流水线
// @namespace    https://scriptcat.org/zh-CN/script-show-page/4956
// @version      1.2.0
// @description  进入教学评估自动选 A、自动填评语、倒计时结束自动提交，并依次完成所有教师。有问题可以联系我 993264636
// @author       furina707
// @match        *://119.6.110.75:9007/student/teachingEvaluation/evaluation/index*
// @match        *://119.6.110.75:9007/student/teachingEvaluation/teachingEvaluation/evaluationPage*
// @grant        none
// @run-at       document-end
// @license      MIT
// ==/UserScript==

/**
 * 西南交通大学希望学院教务网教学评估流水线 —— 核心逻辑
 *
 * 该文件不依赖任何第三方库，同时支持：
 *   - 浏览器 <script> 直接引入（挂到 window.AutoEvalCore）
 *   - CommonJS require（用于 node 单元测试）
 *
 * 所有 DOM 操作都以注入的 `doc` / `win` 为入口，方便在测试中用最小桩件替换。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AutoEvalCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * 常量
   * ------------------------------------------------------------------ */

  /** 评教选项的 value 形如 `1_1` / `2_1`（题号_选项位置），末位 `_1` 即 A 项。 */
  var POSITIVE_SUFFIX = '_1';

  /** 默认评语（可在面板里改）。 */
  var DEFAULT_COMMENT = '老师授课认真，逻辑清晰，非常有收获。';

  /** index 页按钮挑选时排除的关键字。 */
  var SKIP_BUTTON_WORDS = ['查看', '已评', '编辑'];

  /** index 页按钮挑选时要求包含的关键字。 */
  var MATCH_BUTTON_WORDS = ['评估', '评教'];

  /* ------------------------------------------------------------------ *
   * 页面判别
   * ------------------------------------------------------------------ */

  function isIndexPage(href) {
    return /\/student\/teachingEvaluation\/evaluation\/index/i.test(String(href || ''));
  }

  function isDetailPage(href) {
    return /\/student\/teachingEvaluation\/teachingEvaluation\/evaluationPage/i.test(String(href || ''));
  }

  /* ------------------------------------------------------------------ *
   * DOM 事件工具
   * ------------------------------------------------------------------ */

  /**
   * 主动派发事件。
   *
   * 教务系统（URP）前端用 jQuery 绑定了 change/click，直接给 `.checked = true`
   * 或 `.value = xxx` 赋值**不会**触发监听，最终提交时后端收到的是空答案 ——
   * 这正是 v1.1 最主要的失败原因。
   */
  function dispatch(el, type, win) {
    if (!el) return false;
    var view = win || (typeof window !== 'undefined' ? window : null);
    var EventCtor = (view && view.Event) || (typeof Event !== 'undefined' ? Event : null);
    var MouseEventCtor = (view && view.MouseEvent) || (typeof MouseEvent !== 'undefined' ? MouseEvent : null);

    var evt;
    try {
      if ((type === 'click' || type === 'mousedown' || type === 'mouseup') && MouseEventCtor) {
        evt = new MouseEventCtor(type, { bubbles: true, cancelable: true, view: view });
      } else if (EventCtor) {
        evt = new EventCtor(type, { bubbles: true, cancelable: true });
      } else {
        return false;
      }
      el.dispatchEvent(evt);
      return true;
    } catch (err) {
      // 极老的浏览器 / 桩件环境：退化为直接调用 on<type>
      try {
        if (typeof el['on' + type] === 'function') {
          el['on' + type](evt || { type: type, target: el });
          return true;
        }
      } catch (err2) { /* 忽略 */ }
      return false;
    }
  }

  /**
   * 通过原生 setter 赋值并派发 input/change，兼容受控组件与普通表单。
   *
   * 走原型上的原生 setter 是为了绕过页面上可能存在的 value 拦截器，
   * 之后补派发事件，让 jQuery 的 $.on('input'/'change') 真正收到通知。
   */
  function setValue(el, value, win) {
    if (!el) return false;
    var view = win || (typeof window !== 'undefined' ? window : null);
    var proto =
      (view && view.HTMLTextAreaElement && view.HTMLTextAreaElement.prototype) || null;
    var desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    try {
      if (desc && typeof desc.set === 'function') desc.set.call(el, value);
      else el.value = value;
    } catch (err) {
      try { el.value = value; } catch (err2) { return false; }
    }
    dispatch(el, 'input', win);
    dispatch(el, 'change', win);
    dispatch(el, 'blur', win);
    return true;
  }

  /* ------------------------------------------------------------------ *
   * 选项判定
   * ------------------------------------------------------------------ */

  /**
   * 判断某个 radio 是否为“满意项”。
   *
   * 优先级：
   *   1. value 以 `_1` 结尾（URP 标准，A 项）
   *   2. value 恰为 `1` / `A` / `a`
   *   3. 同组内 value 数值最小者（URP 里 1 代表最高评价）
   *
   * 返回 { isPositive, rank }，rank 用于第 3 条回退。
   */
  function scoreOption(radio) {
    var raw = radio && radio.value != null ? String(radio.value) : '';
    var value = raw.trim();
    if (value.slice(-POSITIVE_SUFFIX.length) === POSITIVE_SUFFIX) {
      return { isPositive: true, rank: 0 };
    }
    if (value === '1' || value === 'A' || value === 'a') {
      return { isPositive: true, rank: 0 };
    }
    var num = parseFloat(value.replace(/^.*?(\d+)$/, '$1'));
    return { isPositive: false, rank: isNaN(num) ? Number.MAX_SAFE_INTEGER : num };
  }

  /**
   * 按 name 分组后，为每一组勾选满意项。
   *
   * 相比 v1.1 的“把所有 value 以 _1 结尾的都勾上”：
   *   - 分组处理，避免跨题误伤；
   *   - 组内没有 `_1` 时回退到数值最小项，不会出现整题空白；
   *   - 勾选同时派发 click/change/input，让页面状态真正更新。
   */
  function selectAllAnswers(doc, win, options) {
    var opts = options || {};
    var radios = toArray(doc.querySelectorAll('input[type="radio"]'));
    var groups = {};
    var order = [];

    radios.forEach(function (radio) {
      var name = radio.name || radio.getAttribute && radio.getAttribute('name') || ('__anon_' + order.length);
      if (!groups[name]) {
        groups[name] = [];
        order.push(name);
      }
      groups[name].push(radio);
    });

    var report = { groups: 0, changed: 0, skipped: 0, details: [] };

    order.forEach(function (name) {
      var list = groups[name];
      if (!list || !list.length) return;
      report.groups += 1;

      var target = null;
      for (var i = 0; i < list.length; i += 1) {
        if (scoreOption(list[i]).isPositive && !disabled(list[i])) {
          target = list[i];
          break;
        }
      }

      if (!target) {
        // 回退：同组内数值最小且可用的选项
        var best = null;
        var bestRank = Infinity;
        list.forEach(function (radio) {
          if (disabled(radio)) return;
          var rank = scoreOption(radio).rank;
          if (rank < bestRank) {
            bestRank = rank;
            best = radio;
          }
        });
        target = best;
      }

      if (!target) {
        report.skipped += 1;
        report.details.push({ name: name, status: 'skipped', reason: 'no-enabled-option' });
        return;
      }

      var clickable = findClickable(target, doc);
      if (clickable && clickable !== target) dispatch(clickable, 'click', win);
      try { target.checked = true; } catch (err) { /* 忽略 */ }
      dispatch(target, 'click', win);
      dispatch(target, 'change', win);
      dispatch(target, 'input', win);
      if (target.setAttribute && !target.getAttribute('checked')) {
        target.setAttribute('checked', 'checked');
      }

      report.changed += 1;
      report.details.push({ name: name, status: 'checked', value: target.value });
    });

    if (opts.verify !== false) {
      report.unchecked = order.filter(function (name) {
        return !groups[name].some(function (r) { return r.checked; });
      });
    }

    return report;
  }

  /** 找到 radio 实际可点击的载体（label 包裹层或自身）。 */
  function findClickable(radio, doc) {
    try {
      if (radio.closest) {
        var label = radio.closest('label');
        if (label) return label;
      }
    } catch (err) { /* 忽略 */ }
    return radio;
  }

  function disabled(el) {
    if (!el) return true;
    if (el.disabled) return true;
    if (el.getAttribute && el.getAttribute('disabled') != null) return true;
    return false;
  }

  /* ------------------------------------------------------------------ *
   * 评语
   * ------------------------------------------------------------------ */

  function fillComment(doc, win, text) {
    var content = (text == null ? '' : String(text)).trim() || DEFAULT_COMMENT;
    var field =
      doc.querySelector('textarea[name="zgpj"]') ||
      doc.querySelector('textarea[name="pjnr"]') ||
      doc.querySelector('textarea');
    if (!field) return { ok: false, reason: 'no-textarea' };
    if (disabled(field) || (field.getAttribute && field.getAttribute('readonly') != null)) {
      return { ok: false, reason: 'readonly' };
    }
    setValue(field, content, win);
    return { ok: true, length: content.length };
  }

  /* ------------------------------------------------------------------ *
   * 倒计时
   * ------------------------------------------------------------------ */

  function getRemainSeconds(doc) {
    var mEl = doc.getElementById ? doc.getElementById('RemainM') : doc.querySelector('#RemainM');
    var sEl = doc.getElementById ? doc.getElementById('RemainS') : doc.querySelector('#RemainS');
    var m = mEl ? parseInt(String(mEl.textContent || mEl.innerText || '').trim(), 10) : NaN;
    var s = sEl ? parseInt(String(sEl.textContent || sEl.innerText || '').trim(), 10) : NaN;
    if (isNaN(m) && isNaN(s)) return null;
    return (isNaN(m) ? 0 : m) * 60 + (isNaN(s) ? 0 : s);
  }

  /* ------------------------------------------------------------------ *
   * index 页：挑选下一个待评教师
   * ------------------------------------------------------------------ */

  /**
   * 返回 index 页上“下一个该点的评估按钮”。
   *
   * 相比 v1.1 的 `buttons.find(...)`（永远只点第一个）：
   *   - 支持 button 与 a 两种载体；
   *   - 跳过“查看 / 已评 / 编辑”；
   *   - 跳过 visited 里记录过的教师名，从而真正推进到“所有老师”。
   */
  function pickNextEvaluationTarget(doc, visited) {
    var seen = visited || {};
    var nodes = toArray(doc.querySelectorAll('button')).concat(
      toArray(doc.querySelectorAll('a'))
    );

    var candidates = nodes.filter(function (el) {
      var text = textOf(el);
      if (!text) return false;
      var hasMatch = MATCH_BUTTON_WORDS.some(function (w) { return text.indexOf(w) >= 0; });
      if (!hasMatch) return false;
      var hasSkip = SKIP_BUTTON_WORDS.some(function (w) { return text.indexOf(w) >= 0; });
      if (hasSkip) return false;
      if (disabled(el)) return false;
      var key = targetKey(el);
      if (key && seen[key]) return false;
      return true;
    });

    return candidates.length ? candidates[0] : null;
  }

  /**
   * 生成稳定的教师标识：从所在行里挑出“教师姓名”那一格。
   *
   * 不能直接取第一个 td —— 列表页首列通常是序号(1/2/3)，
   * 取错会让所有教师共用一个 key，流水线就卡在同一位老师上。
   * 策略：排除承载操作按钮的格子、排除纯数字，取剩下的第一个。
   */
  function targetKey(el) {
    if (!el) return '';
    var row = el.closest ? el.closest('tr') : null;
    if (row) {
      var cells = toArray(row.querySelectorAll('td'));
      for (var i = 0; i < cells.length; i += 1) {
        var cell = cells[i];
        if (!textOf(cell)) continue;
        if (isActionCell(cell, el)) continue;
        var text = textOf(cell);
        if (/^[\d.、\s]+$/.test(text)) continue;
        return text;
      }
    }
    if (!isContainer(el)) return textOf(el);
    return '';
  }

  function isActionCell(cell, btn) {
    if (cell === btn) return true;
    // 格子本身就是按钮/a 的容器，或里面还有别的按钮
    if (cell.querySelectorAll) {
      if (cell.querySelectorAll('button').length) return true;
      if (cell.querySelectorAll('a').length) return true;
    }
    return false;
  }

  function isContainer(el) {
    var tag = (el.tagName || '').toUpperCase();
    return tag === 'BODY' || tag === 'HTML' || tag === 'MAIN';
  }

  /**
   * 从详情页上识别教师姓名，用于记录“已评”，避免重复进入同一位教师。
   *
   * 顺序很重要：URL 参数必须排在 doc.title 之前。标题通常是“教学评估”这类
   * 通用文案，若先取标题，所有教师会被记成同一个 key，流水线就推进不下去。
   */
  function detectTeacherKey(doc, href) {
    var selectors = [
      '#teacherName', '.teacher-name', '.teacherName',
      '.evaluation-title', '.pj-title', '.layui-card-header'
    ];
    for (var i = 0; i < selectors.length; i += 1) {
      var node = doc.querySelector(selectors[i]);
      var text = node ? textOf(node) : '';
      if (text) return text;
    }

    var query = String(href || '').split('?')[1] || '';
    var hit = /(?:teacherName|jsxm|teacherId|evaluationId|jxb_id)=([^&]+)/.exec(query);
    if (hit) {
      try { return decodeURIComponent(hit[1]); } catch (err) { return hit[1]; }
    }

    var title = doc.title ? String(doc.title) : '';
    var m = title.match(/[（(]([^（）()]{2,20})[）)]/);
    if (m) return m[1].replace(/\s+/g, '');

    // 标题若只是通用文案（如“教学评估”），不能作为唯一标识
    var normalized = title.replace(/\s+/g, '');
    if (normalized && normalized.length <= 12 && !/教学评估|评价|评教/.test(normalized)) {
      return normalized;
    }

    return 'detail-' + Date.now();
  }

  function textOf(el) {
    if (!el) return '';
    var t = el.innerText != null ? el.innerText : el.textContent;
    return String(t == null ? '' : t).replace(/\s+/g, '');
  }

  function toArray(list) {
    if (!list) return [];
    if (Array.isArray(list)) return list;
    var out = [];
    var n = typeof list.length === 'number' ? list.length : 0;
    for (var i = 0; i < n; i += 1) out.push(list[i]);
    return out;
  }

  /* ------------------------------------------------------------------ *
   * 提交
   * ------------------------------------------------------------------ */

  /**
   * 触发提交：优先调用页面自带的 window.toEvaluation('submit')，
   * 否则回退到点击提交按钮。
   */
  function submitEvaluation(doc, win) {
    var fn = win && win.toEvaluation;
    if (typeof fn === 'function') {
      try {
        fn('submit');
        return { ok: true, via: 'toEvaluation' };
      } catch (err) {
        return { ok: false, via: 'toEvaluation', error: String(err && err.message || err) };
      }
    }

    var btn = doc.querySelector('#btnSubmit') ||
      doc.querySelector('button[type="submit"]') ||
      toArray(doc.querySelectorAll('button')).filter(function (b) {
        return /提交/.test(textOf(b));
      })[0];
    if (btn) {
      dispatch(btn, 'click', win);
      return { ok: true, via: 'button' };
    }
    return { ok: false, reason: 'no-submit-entry' };
  }

  /** 点击 layui 的确认弹层（“确定”按钮）。 */
  function confirmDialog(doc, win) {
    var btn =
      doc.querySelector('.layui-layer-btn0') ||
      doc.querySelector('.layui-layer-btn .layui-layer-btn0') ||
      toArray(doc.querySelectorAll('button')).filter(function (b) {
        return /^(确定|确认|是|OK)$/.test(textOf(b));
      })[0];
    if (!btn) return false;
    dispatch(btn, 'click', win);
    return true;
  }

  /* ------------------------------------------------------------------ *
   * 运行态开关（替代 v1.1 那个永不清除的 localStorage 标记）
   * ------------------------------------------------------------------ */

  var RUN_FLAG = 'auto_eval_running';
  var VISITED_KEY = 'auto_eval_visited';

  function readStore(store, key, fallback) {
    try {
      var raw = store && store.getItem(key);
      if (raw == null) return fallback;
      return JSON.parse(raw);
    } catch (err) {
      return fallback;
    }
  }

  function writeStore(store, key, value) {
    try {
      store.setItem(key, JSON.stringify(value));
      return true;
    } catch (err) {
      return false;
    }
  }

  function clearRunFlag(store) {
    try { store && store.removeItem(RUN_FLAG); } catch (err) { /* 忽略 */ }
  }

  function readVisited(store) {
    var v = readStore(store, VISITED_KEY, {});
    return v && typeof v === 'object' ? v : {};
  }

  function markVisited(store, key) {
    if (!key) return;
    var v = readVisited(store);
    v[key] = Date.now();
    writeStore(store, VISITED_KEY, v);
  }

  function resetVisited(store) {
    try { store && store.removeItem(VISITED_KEY); } catch (err) { /* 忽略 */ }
  }

  return {
    POSITIVE_SUFFIX: POSITIVE_SUFFIX,
    DEFAULT_COMMENT: DEFAULT_COMMENT,
    isIndexPage: isIndexPage,
    isDetailPage: isDetailPage,
    dispatch: dispatch,
    setValue: setValue,
    scoreOption: scoreOption,
    selectAllAnswers: selectAllAnswers,
    fillComment: fillComment,
    getRemainSeconds: getRemainSeconds,
    pickNextEvaluationTarget: pickNextEvaluationTarget,
    targetKey: targetKey,
    detectTeacherKey: detectTeacherKey,
    submitEvaluation: submitEvaluation,
    confirmDialog: confirmDialog,
    RUN_FLAG: RUN_FLAG,
    VISITED_KEY: VISITED_KEY,
    readStore: readStore,
    writeStore: writeStore,
    clearRunFlag: clearRunFlag,
    readVisited: readVisited,
    markVisited: markVisited,
    resetVisited: resetVisited
  };
});

/**
 * 西南交通大学希望学院教务网教学评估流水线 —— UserScript 外壳
 *
 * 组装顺序：core.js -> 本文件，构建脚本会把两者拼成一个 .user.js。
 * 本文件负责：面板 UI、状态机、倒计时轮询、index <-> detail 的串场推进。
 */
(function () {
  'use strict';

  var Core = (typeof AutoEvalCore !== 'undefined')
    ? AutoEvalCore
    : (typeof require === 'function' ? require('./core.js') : null);
  if (!Core) return;

  var STYLE_ID = 'auto-eval-style';
  var PANEL_ID = 'auto-eval-panel';

  var state = {
    running: false,
    timer: null,
    log: [],
    comment: Core.DEFAULT_COMMENT,
    autoStart: false
  };

  /* ------------------------------------------------------------------ *
   * 样式
   * ------------------------------------------------------------------ */

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      '#' + PANEL_ID + '{position:fixed;top:88px;right:18px;z-index:2147483646;',
      'width:236px;font:13px/1.5 system-ui,-apple-system,"Microsoft YaHei",sans-serif;',
      'background:#fff;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.18);overflow:hidden}',
      '#' + PANEL_ID + ' .ae-head{display:flex;align-items:center;justify-content:space-between;',
      'padding:9px 12px;background:#4caf50;color:#fff;font-weight:600;cursor:move;user-select:none}',
      '#' + PANEL_ID + ' .ae-head.busy{background:#ff9800}',
      '#' + PANEL_ID + ' .ae-head.err{background:#e53935}',
      '#' + PANEL_ID + ' .ae-body{padding:10px 12px 12px}',
      '#' + PANEL_ID + ' .ae-row{display:flex;gap:6px;margin-top:8px}',
      '#' + PANEL_ID + ' button{flex:1;padding:7px 0;border:0;border-radius:7px;cursor:pointer;',
      'font-size:12px;font-weight:600;color:#fff;background:#4caf50}',
      '#' + PANEL_ID + ' button.gray{background:#90a4ae}',
      '#' + PANEL_ID + ' button:disabled{opacity:.5;cursor:not-allowed}',
      '#' + PANEL_ID + ' textarea{width:100%;box-sizing:border-box;height:52px;resize:vertical;',
      'border:1px solid #cfd8dc;border-radius:7px;padding:6px;font:inherit;color:#333}',
      '#' + PANEL_ID + ' .ae-status{margin-top:8px;color:#546e7a;font-size:12px;min-height:18px}',
      '#' + PANEL_ID + ' .ae-log{margin-top:6px;max-height:104px;overflow:auto;font-size:11px;',
      'color:#78909c;border-top:1px dashed #e0e0e0;padding-top:6px}',
      '#' + PANEL_ID + ' .ae-log div{margin:2px 0;word-break:break-all}',
      '#' + PANEL_ID + ' .ae-min{background:transparent;color:#fff;flex:0 0 auto;font-size:14px;',
      'padding:0 4px;line-height:1}'
    ].join('');
    (document.head || document.documentElement).appendChild(style);
  }

  /* ------------------------------------------------------------------ *
   * 日志 / UI
   * ------------------------------------------------------------------ */

  function log(msg, level) {
    var stamp = new Date().toTimeString().slice(0, 8);
    state.log.push({ t: stamp, msg: msg, level: level || 'info' });
    if (state.log.length > 200) state.log.shift();
    console.log('[自动评教]', msg);
    renderLog();
  }

  function setStatus(text) {
    var el = document.getElementById('ae-status');
    if (el) el.textContent = text;
  }

  function renderLog() {
    var box = document.getElementById('ae-log');
    if (!box) return;
    var frag = document.createDocumentFragment();
    state.log.slice(-6).forEach(function (item) {
      var line = document.createElement('div');
      line.textContent = item.t + ' ' + item.msg;
      if (item.level === 'err') line.style.color = '#e53935';
      else if (item.level === 'ok') line.style.color = '#2e7d32';
      frag.appendChild(line);
    });
    box.textContent = '';
    box.appendChild(frag);
    box.scrollTop = box.scrollHeight;
  }

  function setHeadState(cls) {
    var head = document.querySelector('#' + PANEL_ID + ' .ae-head');
    if (head) head.className = 'ae-head' + (cls ? ' ' + cls : '');
  }

  function createPanel() {
    if (document.getElementById(PANEL_ID)) return;
    injectStyle();

    var panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.innerHTML = [
      '<div class="ae-head">',
      '  <span class="ae-title">自动评教 v1.2</span>',
      '  <button class="ae-min" title="折叠/展开">–</button>',
      '</div>',
      '<div class="ae-body">',
      '  <textarea class="ae-comment" placeholder="评语（留空则用默认）"></textarea>',
      '  <div class="ae-row">',
      '    <button class="ae-start">▶ 开始</button>',
      '    <button class="ae-stop gray" disabled>⏹ 停止</button>',
      '  </div>',
      '  <div class="ae-row">',
      '    <button class="ae-reset gray">↺ 清空进度</button>',
      '  </div>',
      '  <div class="ae-status" id="ae-status">就绪</div>',
      '  <div class="ae-log" id="ae-log"></div>',
      '</div>'
    ].join('');

    document.body.appendChild(panel);

    var ta = panel.querySelector('.ae-comment');
    ta.value = state.comment;

    panel.querySelector('.ae-start').addEventListener('click', function () {
      start();
    });
    panel.querySelector('.ae-stop').addEventListener('click', function () {
      stop('手动停止');
    });
    panel.querySelector('.ae-reset').addEventListener('click', function () {
      Core.resetVisited(localStorage);
      Core.clearRunFlag(localStorage);
      log('已清空已评教师记录', 'ok');
      setStatus('进度已清空');
    });
    panel.querySelector('.ae-min').addEventListener('click', function (e) {
      e.stopPropagation();
      var body = panel.querySelector('.ae-body');
      body.style.display = body.style.display === 'none' ? '' : 'none';
    });
    ta.addEventListener('input', function () {
      state.comment = ta.value.trim() || Core.DEFAULT_COMMENT;
    });

    makeDraggable(panel, panel.querySelector('.ae-head'));
    renderLog();
  }

  function makeDraggable(panel, handle) {
    var dragging = false;
    var offsetX = 0;
    var offsetY = 0;

    handle.addEventListener('mousedown', function (e) {
      if (e.target.classList.contains('ae-min')) return;
      dragging = true;
      var rect = panel.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;
      panel.style.left = rect.left + 'px';
      panel.style.top = rect.top + 'px';
      panel.style.right = 'auto';
      e.preventDefault();
    });
    document.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      panel.style.left = (e.clientX - offsetX) + 'px';
      panel.style.top = (e.clientY - offsetY) + 'px';
    });
    document.addEventListener('mouseup', function () {
      dragging = false;
    });
  }

  function syncButtons() {
    var start = document.querySelector('#' + PANEL_ID + ' .ae-start');
    var stopBtn = document.querySelector('#' + PANEL_ID + ' .ae-stop');
    if (start) start.disabled = state.running;
    if (stopBtn) stopBtn.disabled = !state.running;
    setHeadState(state.running ? 'busy' : '');
  }

  /* ------------------------------------------------------------------ *
   * 主流程
   * ------------------------------------------------------------------ */

  function start() {
    if (state.running) return;
    state.running = true;
    state.autoStart = true;
    Core.writeStore(localStorage, Core.RUN_FLAG, true);
    syncButtons();
    log('开始运行');
    tick();
  }

  function stop(reason) {
    state.running = false;
    state.autoStart = false;
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    Core.clearRunFlag(localStorage);
    syncButtons();
    setHeadState('gray');
    setStatus('已停止：' + reason);
    log('停止：' + reason, 'err');
  }

  function finish(reason) {
    state.running = false;
    state.autoStart = false;
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    Core.clearRunFlag(localStorage);
    syncButtons();
    setStatus(reason);
    log(reason, 'ok');
  }

  /** 有规律的轮询：每秒检查一次当前页面该做什么。 */
  function tick() {
    if (state.timer) clearInterval(state.timer);
    state.timer = setInterval(step, 1000);
    step();
  }

  var detailDone = false;
  var navigating = false;

  function step() {
    if (!state.running) return;
    try {
      if (Core.isDetailPage(location.href)) {
        stepDetail();
      } else if (Core.isIndexPage(location.href)) {
        stepIndex();
      } else {
        setStatus('当前页面不是评教页');
      }
    } catch (err) {
      log('异常：' + (err && err.message || err), 'err');
    }
  }

  function stepDetail() {
    if (detailDone) return;

    var result = Core.selectAllAnswers(document, window);
    detailDone = true;

    log('已勾选 ' + result.changed + '/' + result.groups + ' 题' +
      (result.skipped ? '（' + result.skipped + ' 题无可用选项）' : ''));

    var unchecked = result.unchecked || [];
    if (unchecked.length) {
      log('仍有 ' + unchecked.length + ' 题未选中，尝试提交可能失败', 'err');
    }

    var comment = Core.fillComment(document, window, state.comment);
    if (!comment.ok) log('评语填写失败：' + comment.reason, 'err');

    var teacher = Core.detectTeacherKey(document, location.href);
    Core.markVisited(localStorage, teacher);
    log('当前教师：' + teacher);

    setStatus('等待倒计时结束…');
    waitForCountdown();
  }

  function waitForCountdown() {
    var remain = Core.getRemainSeconds(document);
    if (remain == null) {
      // 页面没有倒计时元素，短暂等待后直接提交
      log('未找到倒计时元素，5 秒后提交');
      setTimeout(doSubmit, 5000);
      return;
    }
    if (remain <= 0) {
      doSubmit();
      return;
    }
    setStatus('倒计时剩余 ' + remain + ' 秒');
    setTimeout(waitForCountdown, 1000);
  }

  function doSubmit() {
    if (!state.running) return;
    var res = Core.submitEvaluation(document, window);
    if (!res.ok) {
      log('提交入口调用失败：' + (res.error || res.reason), 'err');
      stop('提交失败');
      return;
    }
    log('已调用提交（' + res.via + '）', 'ok');

    setTimeout(function () {
      if (Core.confirmDialog(document, window)) log('已确认弹层');
      setTimeout(goIndex, 2500);
    }, 1000);
  }

  function goIndex() {
    if (!state.running) return;
    location.href = '/student/teachingEvaluation/evaluation/index';
  }

  function stepIndex() {
    if (navigating) return;
    if (document.querySelector('#RemainM') || document.querySelector('#RemainS')) return;

    var visited = Core.readVisited(localStorage);
    var target = Core.pickNextEvaluationTarget(document, visited);

    if (!target) {
      finish('全部教师评估完成');
      return;
    }

    navigating = true;
    var key = Core.targetKey(target);
    log('进入：' + (key || '未知教师'));
    setStatus('正在打开 ' + (key || '评估页'));
    Core.writeStore(localStorage, Core.RUN_FLAG, true);
    Core.dispatch(target, 'click', window);

    // 若点击没有触发跳转（弹窗/异步），3 秒后解锁重试
    setTimeout(function () { navigating = false; }, 3000);
  }

  /* ------------------------------------------------------------------ *
   * 启动
   * ------------------------------------------------------------------ */

  function boot() {
    createPanel();

    // v1.1 那个 localStorage 标记只作本次流水线内的“接力棒”，
    // 每次页面加载都会重新校验，流水线结束后立即清除，不会无限自动运行。
    var wasRunning = Core.readStore(localStorage, Core.RUN_FLAG, false) === true;

    if (Core.isDetailPage(location.href) && wasRunning) {
      log('接力：继续当前教师');
      start();
    } else if (Core.isIndexPage(location.href) && wasRunning) {
      log('接力：进入下一位教师');
      start();
    } else if (Core.isDetailPage(location.href)) {
      setStatus('点击「开始」自动勾选并提交');
    } else {
      setStatus('点击「开始」逐位自动评教');
    }

    // 注意：这里**不要**在 beforeunload 里清除接力标记。
    // 流水线正是靠这个标记跨页面传递的，页面正常跳转时清掉它，
    // 下一位教师就接不上力了（stop/finish 已经负责收尾清理）。
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // 暴露给控制台，便于排查
  window.__autoEval = { core: Core, state: state, start: start, stop: stop };
})();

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

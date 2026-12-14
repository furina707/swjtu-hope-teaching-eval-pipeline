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

  /** 评教选项的 value 形如 `30_1` / `30_0.75`（题号_权重），权重 1 为最高档。 */
  var POSITIVE_SUFFIX = '_1';

  /** 页面上与评教无关、必须排除的 radio 组名。 */
  var IGNORED_RADIO_NAMES = ['zcms'];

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

  /**
   * 判断当前是否已经掉回登录页。
   *
   * 教务网的 session 由服务端 JSESSIONID 控制，页面内没有任何心跳/保活，
   * 停留过久或服务端超时后会直接跳转 /login。脚本必须能识别这种情况，
   * 否则会继续在登录页上找按钮、空转，甚至误判成“全部完成”。
   *
   * 真实机制（已从 index.jsp 源码确认）：
   *   子框架 session 失效 → 服务端返回登录页 → 登录页脚本执行
   *   `top.location.href = "/login?errorCode=invalidSession"`
   * 所以 URL 里会出现 errorCode=invalidSession，这是最精确的判据。
   *
   * 三重判据：URL 含 /login、页面上有密码框、标题是“登录”。
   */
  function isLoginPage(href, doc) {
    var url = String(href || '');
    if (/errorCode\s*=\s*invalidSession/i.test(url)) return true;
    if (/\/login(\?|$|\/)/i.test(url)) return true;

    var d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d) return false;

    try {
      if (d.querySelector && d.querySelector('input[type="password"]')) return true;
      if (d.title && /^\s*登录\s*$/.test(String(d.title))) return true;
    } catch (err) { /* 忽略 */ }

    return false;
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
   * 判断某个 radio 是否为“满意项”，并给出档位权重用于回退排序。
   *
   * 真实教务网的 value 形如：
   *   30_1   30_0.75   30_0.5   30_0.25   30_0
   *   20_1   20_0.7    20_0.5   20_0
   *   10_1   10_0.2    10_0
   * 即「题号_权重」，权重 1 是最高分档（A 项），0 是最低分档。
   *
   * 因此回退**必须取权重最大**的选项。取最小会选中 0 分档，
   * 而教务要求评教总分 > 40，选到 0 分会被判 Less_than_specified_fraction。
   */
  function scoreOption(radio) {
    var raw = radio && radio.value != null ? String(radio.value) : '';
    var value = raw.trim();

    // 形如 30_1 / 20_0.75：按权重判档
    var m = /^(\d+)_([0-9]*\.?[0-9]+)$/.exec(value);
    if (m) {
      var weight = parseFloat(m[2]);
      return {
        isPositive: weight === 1,
        rank: isNaN(weight) ? -1 : weight,
        weight: isNaN(weight) ? -1 : weight,
        matched: true
      };
    }

    // 兼容无下划线的写法
    if (value === '1' || value === 'A' || value === 'a') {
      return { isPositive: true, rank: 1, weight: 1, matched: true };
    }

    var num = parseFloat(value);
    return {
      isPositive: false,
      rank: isNaN(num) ? -1 : num,
      weight: isNaN(num) ? -1 : num,
      matched: false
    };
  }

  /**
   * 判断某个 radio 是否属于评教题目。
   *
   * 真实页面里除了题目，还有「选择周次模式」这类无关 radio（name="zcms"）。
   * 虽然它通常不在评教表单内，但在详情页上确实是同页元素，
   * 若无差别扫描会把 value="1" 当成 A 项误勾。
   */
  function isQuestionRadio(radio) {
    if (!radio) return false;
    var name = radio.name || (radio.getAttribute && radio.getAttribute('name')) || '';
    if (!name) return false;
    if (IGNORED_RADIO_NAMES.indexOf(name) >= 0) return false;

    // 题目的 value 必须符合「题号_权重」格式
    var value = radio.value != null ? String(radio.value).trim() : '';
    return /^\d+_[0-9]*\.?[0-9]+$/.test(value);
  }

  /**
   * 按 name 分组后，为每一组勾选满意项。
   *
   * 相比 v1.1 的“把所有 value 以 _1 结尾的都勾上”：
   *   - 分组处理，避免跨题误伤；
   *   - 组内没有满分项时回退到**权重最大**的可用项（不是最小，最小是 0 分）；
   *   - 勾选同时派发 click/change/input，让页面状态真正更新。
   */
  function selectAllAnswers(doc, win, options) {
    var opts = options || {};
    var radios = toArray(doc.querySelectorAll('input[type="radio"]'));
    var groups = {};
    var order = [];

    radios.forEach(function (radio) {
      if (opts.onlyQuestions !== false && !isQuestionRadio(radio)) return;
      var name = radio.name || (radio.getAttribute && radio.getAttribute('name'));
      if (!name) return;
      if (!groups[name]) {
        groups[name] = [];
        order.push(name);
      }
      groups[name].push(radio);
    });

    var report = { groups: 0, changed: 0, skipped: 0, details: [], totalMax: 0, totalGot: 0 };

    order.forEach(function (name) {
      var list = groups[name];
      if (!list || !list.length) return;
      report.groups += 1;

      // 该题满分（用于统计总分，便于判断是否会被“总分过低”拒绝）
      var maxWeight = list.reduce(function (acc, r) {
        var w = scoreOption(r).weight;
        return w > acc ? w : acc;
      }, 0);
      report.totalMax += maxWeight;

      // 优先满分项
      var target = null;
      for (var i = 0; i < list.length; i += 1) {
        if (scoreOption(list[i]).isPositive && !disabled(list[i])) {
          target = list[i];
          break;
        }
      }

      // 回退：取权重最大的可用项（绝不能取最小，那是 0 分档）
      if (!target) {
        var best = null;
        var bestWeight = -Infinity;
        list.forEach(function (radio) {
          if (disabled(radio)) return;
          var w = scoreOption(radio).weight;
          if (w > bestWeight) {
            bestWeight = w;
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
      report.totalGot += scoreOption(target).weight;
      report.details.push({
        name: name,
        status: 'checked',
        value: target.value,
        weight: scoreOption(target).weight
      });
    });

    if (opts.verify !== false) {
      report.unchecked = order.filter(function (name) {
        return !groups[name].some(function (r) { return r.checked; });
      });
    }

    // 满分 100 时，低于 40 会被教务拒绝（Less_than_specified_fraction）
    report.scorePercent = report.totalMax > 0
      ? Math.round((report.totalGot / report.totalMax) * 100)
      : null;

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
   * 真实列表页结构（已核实）：
   *   操作 | 问卷名称 | 被评人 | 评估内容 | 是否已评估
   *   查看 | 2026-2027学年秋季学期中期学生评教 | 刘洋（数学） | 离散数学 | 是
   *
   * 未评的行，操作列文本是「评估」；已评的行是「查看」且最后一列为「是」。
   * 因此优先用「是否已评估」列判定，其次看按钮文字。
   */
  function pickNextEvaluationTarget(doc, visited) {
    var seen = visited || {};
    var rows = toArray(doc.querySelectorAll('tr'));
    var candidates = [];

    rows.forEach(function (row) {
      var cells = toArray(row.querySelectorAll('td'));
      if (cells.length < 3) return;

      var btn = row.querySelector('button') || row.querySelector('a');
      if (!btn || disabled(btn)) return;

      var texts = cells.map(function (c) { return textOf(c); });
      var btnText = textOf(btn);

      // 优先按「是否已评估」列判断
      var doneCell = texts[texts.length - 1];
      var evaluated = /^(是|已评|已完成)$/.test(doneCell);

      // 按钮文字佐证
      if (/查看|已评|编辑/.test(btnText)) evaluated = true;
      if (evaluated) return;

      // 必须是"去评教"的入口
      if (!MATCH_BUTTON_WORDS.some(function (w) { return btnText.indexOf(w) >= 0; })) return;

      var key = rowKey(cells, btn);
      if (key && seen[key]) return;

      candidates.push({ el: btn, key: key });
    });

    if (candidates.length) return candidates[0].el;

    // 回退：表格结构不标准时，按按钮文字找
    var nodes = toArray(doc.querySelectorAll('button')).concat(toArray(doc.querySelectorAll('a')));
    var fallback = nodes.filter(function (el) {
      var t = textOf(el);
      if (!MATCH_BUTTON_WORDS.some(function (w) { return t.indexOf(w) >= 0; })) return false;
      if (SKIP_BUTTON_WORDS.some(function (w) { return t.indexOf(w) >= 0; })) return false;
      if (disabled(el)) return false;
      var key = targetKey(el);
      return !(key && seen[key]);
    })[0];

    return fallback || null;
  }

  /**
   * 从一行里取出「被评人」作为唯一标识。
   *
   * 真实表格：操作 / 问卷名称 / 被评人 / 评估内容 / 是否已评估
   * 被评人通常在第 3 列，但为稳妥起见取"看起来像人名"的那一列：
   * 跳过操作文字、纯数字、纯问卷名。
   */
  function rowKey(cells, btn) {
    var texts = cells
      .map(function (c) { return textOf(c); })
      .filter(function (t) {
        if (!t) return false;
        if (/^(评估|查看|已评|编辑|删除)$/.test(t)) return false;
        if (/^[\d.\s]+$/.test(t)) return false;
        if (/^(是|否)$/.test(t)) return false;
        return true;
      });

    // 问卷名称通常含「评教」「问卷」「学年」等词，人名不会
    var likely = texts.filter(function (t) {
      return !/评教|问卷|学年|学期|中期|期末/.test(t);
    });

    if (likely.length) return likely[0];
    if (texts.length) return texts[0];

    var t = btn ? textOf(btn) : '';
    return t;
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

  /**
   * 点击 layer 的确认弹层。
   *
   * 真实页面的确认框由 layer.confirm 生成，按钮文字是「是 / 我再想一下」，
   * 不是 layui 的 .layui-layer-btn0。所以要按文字匹配，同时兼容 layui 类名。
   */
  function confirmDialog(doc, win) {
    // 1) layui 的标准确定按钮
    var known = ['.layui-layer-btn0', '.layui-layer-btn .layui-layer-btn0'];
    for (var i = 0; i < known.length; i += 1) {
      var node = doc.querySelector(known[i]);
      if (node) {
        dispatch(node, 'click', win);
        return true;
      }
    }

    // 2) 按文字找「是 / 确定 / 确认」
    //    注意用宽选择器 + 文字过滤，避免依赖复杂的后代选择器
    var pool = toArray(doc.querySelectorAll('a')).concat(
      toArray(doc.querySelectorAll('button')),
      toArray(doc.querySelectorAll('.layui-layer-btn'))
    );

    var target = pool.filter(function (el) {
      var t = textOf(el);
      return /^是$|^确定$|^确认$|^OK$/i.test(t);
    })[0];

    if (target) {
      dispatch(target, 'click', win);
      return true;
    }
    return false;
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
    IGNORED_RADIO_NAMES: IGNORED_RADIO_NAMES,
    DEFAULT_COMMENT: DEFAULT_COMMENT,
    isIndexPage: isIndexPage,
    isDetailPage: isDetailPage,
    isLoginPage: isLoginPage,
    dispatch: dispatch,
    setValue: setValue,
    scoreOption: scoreOption,
    isQuestionRadio: isQuestionRadio,
    selectAllAnswers: selectAllAnswers,
    fillComment: fillComment,
    getRemainSeconds: getRemainSeconds,
    pickNextEvaluationTarget: pickNextEvaluationTarget,
    rowKey: rowKey,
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

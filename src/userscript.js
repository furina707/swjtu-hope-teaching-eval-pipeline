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
    stopKeepAlive();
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
    stopKeepAlive();
    Core.clearRunFlag(localStorage);
    syncButtons();
    setStatus(reason);
    log(reason, 'ok');
  }

  /** 有规律的轮询：每秒检查一次当前页面该做什么。 */
  function tick() {
    if (state.timer) clearInterval(state.timer);
    state.timer = setInterval(step, 1000);
    startKeepAlive();
    step();
  }

  /* ------------------------------------------------------------------ *
   * 会话保活
   * ------------------------------------------------------------------ */

  var KEEPALIVE_MS = 4 * 60 * 1000;   // 4 分钟一次
  var keepAliveTimer = null;

  /**
   * 定期触摸一个受保护的轻量页面，让服务端续期 JSESSIONID。
   *
   * 教务网的 session 时效由服务端控制（页面内没有心跳），
   * 停留过久会被踢回登录页。评教一位老师要等 120 秒倒计时，
   * 连续评多位老师时累计时间可能触及超时，所以运行期间必须保活。
   *
   * 用 fetch + no-store，失败不抛错，交给 step() 的掉线检测兜底。
   */
  function startKeepAlive() {
    stopKeepAlive();
    keepAliveTimer = setInterval(function () {
      if (!state.running) return;
      try {
        fetch('/student/teachingEvaluation/evaluation/index', {
          method: 'GET',
          cache: 'no-store',
          credentials: 'same-origin'
        }).then(function (r) {
          if (r && r.redirected) {
            log('保活请求被重定向，登录可能已过期', 'err');
          }
        }).catch(function () { /* 网络抖动忽略 */ });
      } catch (err) { /* 忽略 */ }
    }, KEEPALIVE_MS);
  }

  function stopKeepAlive() {
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
  }

  var detailDone = false;
  var navigating = false;

  function step() {
    if (!state.running) return;

    // 掉线检查必须放在最前面：session 过期后页面会跳回 /login，
    // 此时任何“找按钮/勾选项”的动作都是无意义的空转。
    if (Core.isLoginPage(location.href, document)) {
      onSessionLost();
      return;
    }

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

  /**
   * 检测到掉线：停止运行、保留进度、提示用户重新登录。
   *
   * 已评记录保留在 localStorage 里，重新登录后再点「开始」会从断点继续，
   * 不会把已经评过的老师重复评一遍。
   */
  function onSessionLost() {
    state.running = false;
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    stopKeepAlive();
    Core.clearRunFlag(localStorage);
    syncButtons();
    setHeadState('err');

    var visitedCount = Object.keys(Core.readVisited(localStorage)).length;
    setStatus('登录已过期，请重新登录');
    log('检测到已跳回登录页，已暂停', 'err');
    log('已评 ' + visitedCount + ' 位，重新登录后点「开始」可接着评', 'err');

    // 在登录页上放一个醒目提示
    if (!document.getElementById('ae-relogin-tip')) {
      var tip = document.createElement('div');
      tip.id = 'ae-relogin-tip';
      tip.textContent = '自动评教已暂停：登录过期，请重新登录后回到评教页点「开始」（已完成 ' +
        visitedCount + ' 位，不会重复）';
      tip.style.cssText = [
        'position:fixed;left:50%;top:16px;transform:translateX(-50%)',
        'z-index:2147483647;padding:10px 18px;border-radius:8px',
        'background:#e53935;color:#fff;font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif',
        'box-shadow:0 4px 16px rgba(0,0,0,.25);max-width:80vw;text-align:center'
      ].join(';');
      document.body.appendChild(tip);
    }
  }

  function stepDetail() {
    if (detailDone) return;

    var result = Core.selectAllAnswers(document, window);
    detailDone = true;

    log('已勾选 ' + result.changed + '/' + result.groups + ' 题' +
      (result.skipped ? '（' + result.skipped + ' 题无可用选项）' : ''));

    if (result.scorePercent != null) {
      var scoreMsg = '预计得分 ' + result.scorePercent + '%';
      if (result.scorePercent <= 40) {
        log(scoreMsg + '，低于教务要求的 40% 下限，提交会被拒绝', 'err');
      } else {
        log(scoreMsg, 'ok');
      }
    }

    var unchecked = result.unchecked || [];
    if (unchecked.length) {
      log('仍有 ' + unchecked.length + ' 题未选中，提交必定失败', 'err');
      setStatus('有题目未选中，已暂停');
      stop('题目未选全');
      return;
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
    var key = Core.rowKey(
      Array.prototype.slice.call(
        (target.closest && target.closest('tr') || { querySelectorAll: function () { return []; } })
          .querySelectorAll('td')
      ),
      target
    );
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

    // 掉线落地：已经在登录页，就别再自动跑了，直接提示
    if (Core.isLoginPage(location.href, document)) {
      var visitedWhenLost = Object.keys(Core.readVisited(localStorage)).length;
      if (visitedWhenLost > 0) {
        onSessionLost();
        return;
      }
      setStatus('请先登录教务网');
      return;
    }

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

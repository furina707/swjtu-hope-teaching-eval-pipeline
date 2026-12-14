'use strict';

/**
 * 借助浏览器已保存的密码登录。
 *
 * 安全边界：
 *   - 绝不读取、打印、传输任何密码字段的值；
 *   - 只检查字段是否“非空”（长度/有无），用于判断自动填充是否生效；
 *   - 若未自动填充，直接退出并提示用户手动点击，不尝试输入。
 *
 * 用法：node scripts/login-auto.js
 */

const { sleep } = require('../tests/e2e/cdp.js');

const LOGIN_URL = 'http://119.6.110.75:9007/login';

async function connect(port = 9222) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('无页面目标');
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
    setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); reject(new Error('超时 ' + method)); } }, 20000);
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

  await b.goto(LOGIN_URL, 3000);

  // 只问“有没有值 / 有多长”，绝不取值
  const form = await b.eval(`(function(){
    var pw = document.querySelector('input[type=password]');
    var user = null;
    var inputs = document.querySelectorAll('input');
    for (var i = 0; i < inputs.length; i++) {
      var t = (inputs[i].getAttribute('type') || 'text').toLowerCase();
      if (t !== 'password' && t !== 'hidden' && inputs[i].name !== '') { user = inputs[i]; break; }
    }
    return {
      hasPassword: !!pw,
      passwordFilled: pw ? (pw.value || '').length > 0 : false,
      passwordLen: pw ? (pw.value || '').length : 0,
      userFilled: user ? (user.value || '').length > 0 : false,
      userField: user ? (user.name || user.id || '(未命名)') : null,
      hasCaptcha: !!document.querySelector('input[name*="aptcha"], input[name*="yzm"], #captcha, img[src*="captcha"], img[src*="yzm"]'),
      buttons: Array.prototype.map.call(document.querySelectorAll('button,input[type=button],input[type=submit],a'), function(x){
        return (x.innerText || x.value || '').replace(/\\s+/g,' ').trim().slice(0, 12);
      }).filter(Boolean).slice(0, 12)
    };
  })()`);

  console.log('登录页检查（不读取任何密码内容）：');
  console.log('  有密码框      : ' + form.hasPassword);
  console.log('  密码框已填充  : ' + form.passwordFilled + (form.passwordFilled ? '（长度 ' + form.passwordLen + '）' : ''));
  console.log('  账号框已填充  : ' + form.userFilled + (form.userField ? '（字段 ' + form.userField + '）' : ''));
  console.log('  有验证码      : ' + form.hasCaptcha);
  console.log('  按钮          : ' + JSON.stringify(form.buttons));

  if (!form.passwordFilled || !form.userFilled) {
    console.log('\n>>> 没有自动填充，我无法（也不会）输入密码。');
    console.log('>>> 请在那个 Chrome 窗口里手动点一下登录，完成后告诉我。');
    b.close();
    return;
  }

  if (form.hasCaptcha) {
    console.log('\n>>> 页面有验证码，需要你手动输入。');
    b.close();
    return;
  }

  console.log('\n>>> 已自动填充，点击登录按钮（我不接触密码内容）…');
  await b.eval(`(function(){
    var btns = document.querySelectorAll('button,input[type=button],input[type=submit]');
    for (var i = 0; i < btns.length; i++) {
      var t = (btns[i].innerText || btns[i].value || '').trim();
      if (/登录|登陆|login/i.test(t)) { btns[i].click(); return 'clicked:' + t; }
    }
    if (btns.length) { btns[0].click(); return 'clicked-first'; }
    return 'no-button';
  })()`);

  await sleep(4000);
  const after = await b.eval(`JSON.stringify({
    url: location.href,
    title: document.title,
    hasPassword: !!document.querySelector('input[type=password]')
  })`);
  console.log('  结果：' + after);

  const parsed = JSON.parse(after);
  if (parsed.hasPassword) {
    console.log('\n>>> 仍在登录页，可能需要验证码或密码未保存成功。');
  } else {
    console.log('\n>>> 登录成功。');
  }

  b.close();
})().catch((e) => { console.error('崩溃：', e); process.exitCode = 1; });

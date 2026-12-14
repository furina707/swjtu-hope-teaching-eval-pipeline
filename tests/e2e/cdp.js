'use strict';

/**
 * 极简 CDP 驱动：用 Node 内置 WebSocket 控制 Chrome，不引入 puppeteer。
 *
 * 提供：导航、执行脚本、读取返回值、请求拦截（把假域名映射到本地 fixture）。
 */

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(os.homedir(), 'AppData', 'Local', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];

function findChrome() {
  for (const p of CHROME_CANDIDATES) if (fs.existsSync(p)) return p;
  throw new Error('未找到 Chrome/Edge');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        (this.handlers.get(msg.method) || []).forEach((fn) => fn(msg.params));
      }
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP 超时: ' + method));
        }
      }, 20000);
    });
  }
}

async function launch({ headless = true, port = 0 } = {}) {
  const chrome = findChrome();
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ae-test-'));
  const args = [
    '--remote-debugging-port=' + (port || 0),
    '--user-data-dir=' + userDir,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-features=Translate',
    'about:blank'
  ];
  if (headless) args.unshift('--headless=new');

  const proc = spawn(chrome, args, { stdio: 'ignore' });

  // 等待 DevTools 端口就绪
  const portFile = path.join(userDir, 'DevToolsActivePort');
  let devPort = null;
  for (let i = 0; i < 150; i += 1) {
    if (fs.existsSync(portFile)) {
      const txt = fs.readFileSync(portFile, 'utf8').split('\n');
      if (txt[0]) { devPort = parseInt(txt[0], 10); break; }
    }
    await sleep(100);
  }
  if (!devPort) {
    try { proc.kill(); } catch (_) { /* ignore */ }
    throw new Error('Chrome DevTools 端口未就绪');
  }

  const targets = await (await fetch(`http://127.0.0.1:${devPort}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });

  const client = new Cdp(ws);
  await client.send('Page.enable');
  await client.send('Runtime.enable');

  return {
    client,
    proc,
    devPort,
    async goto(url, { waitMs = 600 } = {}) {
      await client.send('Page.navigate', { url });
      await sleep(waitMs);
    },
    async eval(expr) {
      const r = await client.send('Runtime.evaluate', {
        expression: expr,
        returnByValue: true,
        awaitPromise: true
      });
      if (r.exceptionDetails) {
        throw new Error('页面异常: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      }
      return r.result.value;
    },
    async waitFor(expr, { timeout = 15000, interval = 200 } = {}) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        try {
          if (await this.eval(expr)) return true;
        } catch (_) { /* 页面正在跳转，忽略 */ }
        await sleep(interval);
      }
      return false;
    },
    async currentUrl() {
      return this.eval('location.href');
    },
    async close() {
      try { ws.close(); } catch (_) { /* ignore */ }
      try { proc.kill(); } catch (_) { /* ignore */ }
      await sleep(200);
      try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }
  };
}

/**
 * 把假域名请求映射到本地 fixture 文件。
 *
 * 教务网 URL 形如 http://119.6.110.75:9007/student/teachingEvaluation/evaluation/index
 * 而本地 fixture 放在 tests/fixtures/ 下，需要按路径做映射并注入 UserScript。
 */
async function installInterception(client, { fixturesDir, injectedScript }) {
  await client.send('Fetch.enable', {
    patterns: [{ urlPattern: '*', requestStage: 'Request' }]
  });

  client.on('Fetch.requestPaused', async (params) => {
    const { requestId, request } = params;
    let url;
    try { url = new URL(request.url); } catch (_) {
      return client.send('Fetch.continueRequest', { requestId }).catch(() => {});
    }

    // 只接管目标域名，其余放行
    if (!url.hostname.endsWith('119.6.110.75') && !url.hostname.includes('fixture.local')) {
      return client.send('Fetch.continueRequest', { requestId }).catch(() => {});
    }

    const p = url.pathname;
    let file = null;
    if (/\/student\/teachingEvaluation\/teachingEvaluation\/evaluationPage/.test(p) || /evaluationPage\.html/.test(p)) {
      file = 'evaluationPage.html';
    } else if (/\/student\/teachingEvaluation\/evaluation\/index/.test(p) || /\/index\.html$/.test(p) || p === '/') {
      file = 'index.html';
    } else if (/\/login/.test(p)) {
      file = 'login.html';
    }

    if (!file) {
      return client.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 404,
        body: Buffer.from('not found').toString('base64')
      }).catch(() => {});
    }

    let html = fs.readFileSync(path.join(fixturesDir, file), 'utf8');

    // 注入 UserScript（模拟油猴在 document-end 注入）
    if (injectedScript) {
      html = html.replace(
        '</body>',
        '<script>\n' + injectedScript + '\n</script>\n</body>'
      );
    }

    return client.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'text/html; charset=utf-8' },
        { name: 'Cache-Control', value: 'no-store' }
      ],
      body: Buffer.from(html, 'utf8').toString('base64')
    }).catch(() => {});
  });
}

module.exports = { launch, installInterception, sleep, findChrome };

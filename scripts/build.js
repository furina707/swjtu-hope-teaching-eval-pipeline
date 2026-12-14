#!/usr/bin/env node
/**
 * 构建脚本：src/ -> dist/*.user.js
 *
 * 做三件事：
 *   1. 把 meta.txt 的版本号替换为 package.json 的 version；
 *   2. 拼装 meta + core.js + userscript.js；
 *   3. 做一次语法检查（new Function 编译），语法错误直接失败，避免发出坏脚本。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');

function read(file) {
  return fs.readFileSync(path.join(SRC, file), 'utf8');
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = pkg.version;

  const meta = read('meta.txt').replace(/\{\{VERSION\}\}/g, version).trimEnd();
  const core = read('core.js').trimEnd();
  const shell = read('userscript.js').trimEnd();

  const bundle = [meta, '', core, '', shell, ''].join('\n');

  // 语法检查：去掉 UserScript 元数据块后编译一次
  const body = bundle.replace(/^\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*/, '');
  try {
    new vm.Script(body, { filename: 'bundle.user.js' });
  } catch (err) {
    console.error('[build] 语法检查失败：' + err.message);
    process.exit(1);
  }

  if (!/^\/\/ @version\s+\d+\.\d+\.\d+/m.test(bundle)) {
    console.error('[build] 元数据里没有合法的 @version');
    process.exit(1);
  }

  fs.mkdirSync(DIST, { recursive: true });
  const outName = '西南交通大学希望学院教务网教学评估流水线.user.js';
  const outPath = path.join(DIST, outName);
  fs.writeFileSync(outPath, bundle, 'utf8');

  const kb = (Buffer.byteLength(bundle, 'utf8') / 1024).toFixed(1);
  console.log(`[build] v${version} -> dist/${outName} (${kb} KB)`);
}

main();

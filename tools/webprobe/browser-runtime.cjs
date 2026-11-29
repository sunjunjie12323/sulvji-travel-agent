"use strict";
// 探针共用的浏览器运行时。
//
// 原来这里写死 require('playwright-core')，要求先 `npm i` 到 tools/node_modules；
// 但本机一直是「playwright-core 装在用户级 node_modules、浏览器在 ms-playwright
// 缓存里」的状态，装与没装都能跑才是对的。故按候选路径逐个尝试加载，再逐个探测
// chromium 可执行文件，任一命中即可，失败才报错并说明该设哪个环境变量。
const fs = require('fs');
const path = require('path');

function firstExisting(list) {
  return list.filter(Boolean).find((p) => { try { return fs.existsSync(p); } catch { return false; } });
}

function loadPlaywright() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const appdata = process.env.APPDATA || '';
  const roots = [
    path.join(__dirname, '..', 'node_modules', 'playwright-core'), // tools/node_modules（npm i 之后）
    process.env.PLAYWRIGHT_CORE_PATH,                              // 显式覆盖
    home && path.join(home, 'node_modules', 'playwright-core'),     // 本机既有安装
    appdata && path.join(appdata, 'npm', 'node_modules', 'playwright-core'),
  ];
  for (const r of roots) {
    if (!r) continue;
    try { return require(r); } catch (e) { if (e && e.code !== 'MODULE_NOT_FOUND') throw e; }
  }
  try { return require('playwright-core'); } catch (e) { /* fallthrough */ }
  throw new Error('playwright-core 不可用：在 tools/ 下 npm i，或设置 PLAYWRIGHT_CORE_PATH');
}

const { chromium } = loadPlaywright();

// 浏览器版本号会随 playwright 升级变化（本机目前是 chromium-1223），所以扫目录而不是写死。
function discoverChrome() {
  const roots = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright'),
    process.env.HOME && path.join(process.env.HOME, '.cache', 'ms-playwright'),
    process.env.PLAYWRIGHT_BROWSERS_PATH,
  ].filter(Boolean);
  const out = [];
  for (const root of roots) {
    let dirs = [];
    try { dirs = fs.readdirSync(root); } catch { continue; }
    for (const d of dirs) {
      out.push(path.join(root, d, 'chrome-win64', 'chrome.exe'));
      out.push(path.join(root, d, 'chrome-linux', 'chrome'));
    }
  }
  return out;
}

const candidates = [
  process.env.CHROMIUM_PATH,
  '/usr/local/bin/chromium',
  '/usr/bin/chromium',
  ...discoverChrome(),
].filter(Boolean);

const executablePath = firstExisting(candidates);
if (!executablePath) throw new Error('Chromium 不可用：设置 CHROMIUM_PATH 指向 chrome 可执行文件');

module.exports = { chromium, EXE: executablePath };

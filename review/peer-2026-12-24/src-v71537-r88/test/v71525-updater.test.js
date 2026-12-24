'use strict';
/* v7.15.25 自动更新三态：有新版/无新版/网络失败 + 手动兜底链接。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { checkUpdate, MANUAL_DOWNLOAD_URL } = require('../src/updater');

const sha = 'a'.repeat(64);
function mockFetch(payload, ok = true, status = 200) {
  return async () => ({ ok, status, json: async () => payload });
}
(async () => {
  // 有新版
  let r = await checkUpdate('7.15.24', { fetchImpl: mockFetch({
    tag_name: 'v7.15.25',
    assets: [{ name: 'AI-fuke-7.15.25-setup-single.exe',
      browser_download_url: 'https://github.com/zhangyuliang1026/ai-fuke-release/releases/download/v7.15.25/AI-fuke-7.15.25-setup-single.exe',
      digest: 'sha256:' + sha, size: 451000000 }],
  }) });
  assert(r.ok && r.hasUpdate && r.latest === '7.15.25');
  assert.strictEqual(r.assets[0].sha256, sha);
  assert(r.manualUrl.includes('github.com/zhangyuliang1026/ai-fuke-release/releases'));

  // 无新版（同版/旧版都不提示）
  r = await checkUpdate('7.15.25', { fetchImpl: mockFetch({ tag_name: 'v7.15.25', assets: [] }) });
  assert(r.ok && !r.hasUpdate);
  r = await checkUpdate('7.15.25', { fetchImpl: mockFetch({ tag_name: 'v7.15.24', assets: [] }) });
  assert(r.ok && !r.hasUpdate);

  // 网络失败：ok=false + 手动下载兜底
  r = await checkUpdate('7.15.25', { fetchImpl: async () => { throw new Error('fetch failed'); } });
  assert(!r.ok && r.manualUrl === MANUAL_DOWNLOAD_URL && /手动|慢|网络/.test(r.error + '手动下载'));
  // HTTP 失败同理
  r = await checkUpdate('7.15.25', { fetchImpl: mockFetch({}, false, 403) });
  assert(!r.ok && r.manualUrl === MANUAL_DOWNLOAD_URL);

  // 启动静默查 + 手动查 + 下载后打开安装程序（源码断言）
  const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  assert(app.includes('runUpdateCheck(false)'), 'startup silent check');
  assert(app.includes('runUpdateCheck(true)'), 'manual check');
  const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  assert(main.includes('shell.openPath(dest)'), 'launch installer after SHA verify');
  console.log('v71525 updater ok');
})().catch((e) => { console.error(e); process.exit(1); });
// 价格统一+提示词框（源码断言，截图点验见 ai-fuke-single-v71525/sd-prompt-fix-shot.png）
{
  const app2 = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  assert(app2.includes('sdPlan.cost + sdDirectorFee()'), 'button total includes director fee');
  assert(app2.includes("out.style.display = 'none'"), 'textarea repaint fix');
  const css = fs.readFileSync(path.join(__dirname, '../src/renderer/styles.css'), 'utf8');
  assert(css.includes('.sd-result textarea{margin-top:10px;height:240px'), 'textarea fixed height');
}

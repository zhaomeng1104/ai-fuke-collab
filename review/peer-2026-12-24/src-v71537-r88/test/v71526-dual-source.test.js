'use strict';
/* v7.15.26 双源更新 + 失败/暂停卡删除入口 */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
const { checkUpdate, downloadAsset, giteeConfig } = require('../src/updater');
const payload = Buffer.from('fake-setup-bytes');
const sha = crypto.createHash('sha256').update(payload).digest('hex');
const gh = { tag_name: 'v7.15.26', assets: [{ name: 'AI-fuke-7.15.26-setup-single.exe',
  browser_download_url: 'https://github.com/zhangyuliang1026/meinanzi/releases/download/v7.15.26/AI-fuke-7.15.26-setup-single.exe',
  digest: 'sha256:' + sha, size: payload.length }] };
const gt = { tag_name: 'v7.15.26', body: 'SHA256: ' + sha, assets: [{ name: 'AI-fuke-7.15.26-setup-single.exe',
  browser_download_url: 'https://gitee.com/tester/meinanzi/releases/download/v7.15.26/AI-fuke-7.15.26-setup-single.exe' }] };
const cfg = { giteeOwner: 'tester', giteeRepo: 'meinanzi' };
(async () => {
  // 已配置 Gitee handsome-yout/handsome-man（2026-12-23 用户建仓）
  assert.strictEqual(giteeConfig({}).owner, 'handsome-yout');
  assert.strictEqual(giteeConfig({}).repo, 'handsome-man');
  let r = await checkUpdate('7.15.25', { fetchImpl: async (u) => ({ ok: true, status: 200, json: async () => (u.includes('gitee') ? gt : gh) }) });
  assert(r.ok && r.sourceName === 'github' && r.mirrorConfigured);

  // GitHub 失败自动切 Gitee，body 里 SHA 被解析
  r = await checkUpdate('7.15.25', Object.assign({}, cfg, { fetchImpl: async (u) => {
    if (u.includes('github')) throw new Error('timeout');
    return { ok: true, status: 200, json: async () => gt }; } }));
  assert(r.ok && r.sourceName === 'gitee' && r.hasUpdate && r.assets[0].sha256 === sha);
  assert(r.manualUrls.length === 2);

  // 双源同版：GitHub 资产挂 Gitee altUrls
  r = await checkUpdate('7.15.25', Object.assign({}, cfg, { fetchImpl: async (u) => (
    { ok: true, status: 200, json: async () => (u.includes('gitee') ? gt : gh) }) }));
  assert(r.ok && r.assets[0].altUrls && r.assets[0].altUrls[0].includes('gitee.com'));

  // 两源都失败：手动链接兜底
  r = await checkUpdate('7.15.25', Object.assign({}, cfg, { fetchImpl: async () => { throw new Error('down'); } }));
  assert(!r.ok && r.manualUrls.length === 2 && /Gitee/.test(r.error));

  // 下载主源失败切备源，SHA 校验不变
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const dest = await downloadAsset({ name: 'AI-fuke-7.15.26-setup-single.exe', url: gh.assets[0].browser_download_url,
    altUrls: [gt.assets[0].browser_download_url], sha256: sha, size: payload.length }, dir,
    { fetchImpl: async (u) => { if (u.includes('github')) throw new Error('slow');
      return { ok: true, status: 200, arrayBuffer: async () => payload }; } });
  assert(fs.readFileSync(dest).equals(payload));

  // 失败/暂停卡删除入口，未完成无下载/画质提升（源码断言）
  const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  assert((app.match(/保留删除/g) || []).length >= 3, '删除入口多处'); assert(app.includes('等待卡保留删除'));
  assert(app.includes('未完成不显示下载/画质提升'));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version, '7.15.35');
  console.log('v71526 dual-source ok');
})().catch((e) => { console.error(e); process.exit(1); });

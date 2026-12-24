'use strict';
/* v7.15.29 Gitee 分卷国内源：逐卷下载合并整包校验，断卷重试单卷 */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
const { checkUpdate, downloadAsset, GITHUB_RELEASE_API } = require('../src/updater');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const payload = Buffer.concat([Buffer.from('A'.repeat(5000)), Buffer.from('B'.repeat(3000)), Buffer.from('C'.repeat(1000))]);
const chunks = [payload.subarray(0, 5000), payload.subarray(5000, 8000), payload.subarray(8000)];
const base = 'AI-fuke-7.15.29-setup-single.exe';
const man = { name: base, totalSize: payload.length, sha256: sha(payload),
  parts: chunks.map((c, i) => ({ name: base + '.part00' + i, size: c.length, sha256: sha(c) })) };
const gtAssets = man.parts.map((p) => ({ name: p.name, browser_download_url: 'https://gitee.com/handsome-yout/handsome-man/releases/download/v7.15.29/' + p.name, size: p.size }))
  .concat([{ name: base + '.manifest.json', browser_download_url: 'https://gitee.com/handsome-yout/handsome-man/releases/download/v7.15.29/' + base + '.manifest.json' }]);
const gt = { tag_name: 'v7.15.29', body: 'SHA256: ' + sha(payload), assets: gtAssets };
const gh = { tag_name: 'v7.15.29', assets: [{ name: base, browser_download_url: 'https://github.com/zhangyuliang1026/ai-fuke-release/releases/download/v7.15.29/' + base, digest: 'sha256:' + sha(payload), size: payload.length }] };
(async () => {
  assert(GITHUB_RELEASE_API.includes('ai-fuke-release'), 'GitHub 主源新仓');
  // GitHub 失败切 Gitee：分卷组装成合成资产
  let r = await checkUpdate('7.15.26', { fetchImpl: async (u) => {
    if (u.includes('github')) throw new Error('timeout');
    return { ok: true, status: 200, json: async () => gt }; } });
  assert(r.ok && r.sourceName === 'gitee' && r.assets.length === 1 && r.assets[0].split && r.assets[0].parts.length === 3);
  // 逐卷下载合并，part001 首试断、重试单卷成功
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'split-'));
  let part1Tries = 0; const progress = [];
  const dest = await downloadAsset(r.assets[0], dir, { onProgress: (p) => progress.push(p.part),
    fetchImpl: async (u) => {
      if (u.endsWith('.manifest.json')) return { ok: true, status: 200, json: async () => man };
      const i = Number(u.slice(-1));
      if (i === 1 && ++part1Tries === 1) throw new Error('断卷');
      return { ok: true, status: 200, arrayBuffer: async () => chunks[i] }; } });
  assert(fs.readFileSync(dest).equals(payload)); assert.strictEqual(part1Tries, 2);
  assert.deepStrictEqual(progress, [1, 2, 3]);
  // 清单整包 SHA 与 Release 说明不一致拒绝
  await assert.rejects(() => downloadAsset(r.assets[0], dir, { fetchImpl: async (u) =>
    u.endsWith('.manifest.json') ? { ok: true, status: 200, json: async () => Object.assign({}, man, { sha256: sha(Buffer.from('x')) }) }
      : { ok: true, status: 200, arrayBuffer: async () => chunks[0] } }), /不一致/);
  // 双源同版：GitHub 整包挂 Gitee 分卷 alt，整包失败切分卷
  r = await checkUpdate('7.15.26', { fetchImpl: async (u) => ({ ok: true, status: 200, json: async () => (u.includes('gitee') ? gt : gh) }) });
  assert(r.assets[0].altAssets && r.assets[0].altAssets[0].split);
  const dest2 = await downloadAsset(r.assets[0], dir, { fetchImpl: async (u) => {
    if (u.includes('github')) throw new Error('slow');
    if (u.endsWith('.manifest.json')) return { ok: true, status: 200, json: async () => man };
    return { ok: true, status: 200, arrayBuffer: async () => chunks[Number(u.slice(-1))] }; } });
  assert(fs.readFileSync(dest2).equals(payload));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version, '7.15.35');
  console.log('v71527 gitee-split ok');
})().catch((e) => { console.error(e); process.exit(1); });

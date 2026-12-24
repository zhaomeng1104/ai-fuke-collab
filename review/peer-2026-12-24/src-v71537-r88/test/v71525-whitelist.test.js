'use strict';
/* v7.15.25 下载白名单：zzai MiniMax H3 成片域名放行、仿冒仍拦、
   重试只下载不重提（downloadToFile 无提交路径 + 卡片拉取成片）。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isAllowedDownloadUrl, downloadToFile } = require('../src/net-fetch');

// 故障域名放行（含子域）
assert(isAllowedDownloadUrl('https://rh-hk-images.xiaoyaoyou.com/a/b.mp4'));
assert(isAllowedDownloadUrl('https://cdn.xiaoyaoyou.com/x.mp4'));
// 已有平台/CDN不回退
assert(isAllowedDownloadUrl('https://tmp.cangyuansuanli.cn/x.mp4'));
assert(isAllowedDownloadUrl('https://www.zzai.app/x.mp4'));
assert(isAllowedDownloadUrl('https://bucket.oss-cn-beijing.aliyuncs.com/x.mp4'));
// 仿冒仍拦：缺前导点、后缀不在末尾、http、未知域名
assert(!isAllowedDownloadUrl('https://evilxiaoyaoyou.com/x.mp4'));
assert(!isAllowedDownloadUrl('https://xiaoyaoyou.com.evil.com/x.mp4'));
assert(!isAllowedDownloadUrl('https://rh-hk-images.xiaoyaoyou.com.evil.com/x.mp4'));
assert(!isAllowedDownloadUrl('http://rh-hk-images.xiaoyaoyou.com/x.mp4'));
assert(!isAllowedDownloadUrl('https://unknown-cdn.example.com/x.mp4'));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-'));
  const dest = path.join(dir, 'out.bin');
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    assert(url.includes('rh-hk-images.xiaoyaoyou.com'));
    return {
      ok: true, status: 200, url,
      headers: { get: (n) => (n === 'content-type' ? 'video/mp4' : n === 'content-length' ? '4' : null) },
      arrayBuffer: async () => Buffer.from([0, 0, 0, 24]),
    };
  };
  // enforceWhitelist 强制走白名单；只 GET 下载，无任何生成提交
  const n = await downloadToFile('https://rh-hk-images.xiaoyaoyou.com/v.mp4', dest,
    { fetchImpl, enforceWhitelist: true, expectVideo: false });
  assert.strictEqual(n, 4);
  assert.strictEqual(calls, 1);
  assert(fs.existsSync(dest));

  // 仿冒域名 downloadToFile 直接拦、fetch 不被调用
  let evilCalls = 0;
  await assert.rejects(
    downloadToFile('https://xiaoyaoyou.com.evil.com/v.mp4', path.join(dir, 'e.bin'),
      { fetchImpl: async () => { evilCalls++; }, enforceWhitelist: true, expectVideo: false }),
    /不在白名单/);
  assert.strictEqual(evilCalls, 0);

  // 卡片重试走拉取成片（hasRemoteTask），不是重新提交
  const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  assert(app.includes("t.hasRemoteTask ? '拉取成片' : '重试'"), 'failed card with remote task pulls film');
  const pipe = fs.readFileSync(path.join(__dirname, '../src/pipeline.js'), 'utf8');
  assert(pipe.includes('重试只重新轮询+下载，不重新生成不重复扣'), 'retry downloads only');
  console.log('v71525 whitelist ok');
})().catch((e) => { console.error(e); process.exit(1); });

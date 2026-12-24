/* v7.15.22 后端专项：M3两档门/M6状态/M5角色回执/B1退费/N4校验/N5下载/
   反推限额/omni15秒报价/模板分解费。0付费、mock下载不真联网。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const qc = require('../src/quality-check');
const media = require('../src/media');
const models = require('../src/models');
const cangyuan = require('../src/cangyuan');
const jobState = require('../src/job-state');
const { buildPreflight } = require('../src/preflight');
const netFetch = require('../src/net-fetch');
const tpl = require('../src/templateDecompose');

let n = 0;
function ok(cond, msg) { assert.ok(cond, msg); n++; }
function eq(a, b, msg) { assert.strictEqual(a, b, msg); n++; }
async function rejects(promise, re, msg) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  ok(err && re.test(String(err.message || err)), msg + '（实际：' + (err && err.message) + '）');
  return err;
}

(async () => {
  /* ---- M3 单段门 ---- */
  const probe = { duration: 15, width: 720, height: 1280, fps: 24, frameCount: 360, bitrateKbps: 1500, hasAudio: true };
  const sha = 'a'.repeat(64);
  eq(qc.singleSegmentGate({ ref: probe, out: { ...probe }, refSha: sha, outSha: sha }).level, 'ok', '单段全对齐过');
  eq(qc.singleSegmentGate({ ref: probe, out: { ...probe }, refSha: sha, outSha: 'b'.repeat(64) }).level, 'bad', '单段SHA不一致拦');
  eq(qc.singleSegmentGate({ ref: probe, out: { ...probe, frameCount: 300 }, refSha: sha, outSha: sha }).level, 'bad', '单段裁帧拦');
  eq(qc.singleSegmentGate({ ref: probe, out: { ...probe, duration: 12 }, refSha: sha, outSha: sha }).level, 'bad', '单段时长错位拦');
  eq(qc.singleSegmentGate({ ref: probe, out: { ...probe, bitrateKbps: 700 }, refSha: sha, outSha: sha }).level, 'bad', '单段码率不对齐拦');
  eq(qc.singleSegmentGate({ ref: probe, out: { ...probe } }).level, 'bad', '单段SHA缺失拦');

  /* ---- M3 多段门：不设码率相等硬门 ---- */
  const seg = (s, br) => ({ duration: 15, frameCount: 360, bitrateKbps: br, sha256: s });
  const multi = qc.multiSegmentGate({
    segments: [seg(sha, 1500), seg('c'.repeat(64), 900)],
    out: { duration: 30, width: 720, height: 1280, fps: 24, frameCount: 720, bitrateKbps: 700, hasAudio: true },
    expectedDuration: 30, expectedFrameCount: 720,
  });
  eq(multi.level, 'ok', '多段码率不同仍过（无码率相等硬门）');
  eq(multi.bitrateGate, false, '多段明示无码率硬门');
  eq(multi.segmentShas.length, 2, '多段记录各段原片SHA');
  eq(qc.multiSegmentGate({ segments: [seg(sha, 1), { duration: 15, frameCount: 360 }], out: { duration: 30, frameCount: 720 } }).level, 'bad', '多段缺段SHA拦');
  eq(qc.multiSegmentGate({ segments: [{ ...seg(sha, 1), expectedSha256: 'd'.repeat(64) }, seg(sha, 1)], out: { duration: 30, frameCount: 720 } }).level, 'bad', '多段段SHA与预期不符拦');
  eq(qc.multiSegmentGate({ segments: [seg(sha, 1), seg(sha, 1)], out: { duration: 25, frameCount: 600 }, expectedDuration: 30, expectedFrameCount: 720 }).level, 'bad', '多段总时长/帧数错位拦');

  /* ---- probe 码率/帧数 ---- */
  const parsed = media._parseProbeStderr(
    'Duration: 00:00:10.00, start: 0.000000, bitrate: 1600 kb/s\n'
    + 'Stream #0:0: Video: h264, yuv420p, 720x1280, 1500 kb/s, 24 fps\n'
    + 'Stream #0:1: Audio: aac, 44100 Hz');
  eq(parsed.bitrateKbps, 1500, 'probe读视频流码率');
  eq(parsed.frameCount, 240, 'probe帧数=时长×fps');
  eq(parsed.frameCountEstimated, true, '帧数明示估算');

  /* ---- M6 状态拆分 ---- */
  eq(media.postProcessState({ rawSaved: true, skipped: true }).state, 'skipped', '直存跳过后处理=skipped');
  eq(media.postProcessState({ rawSaved: true, skipped: false }).state, 'rawSaved', '直存完成合法=rawSaved');
  eq(media.postProcessState({ rawSaved: true, postProcessed: true }).state, 'postProcessed', '手动另存完成=postProcessed');
  const t6 = {};
  media.applyPostProcessState(t6, { rawSaved: true, skipped: true, reason: 'no-detector' });
  ok(t6.rawSaved && !t6.postProcessed && t6.postProcessSkipped, 'skipped不冒充postProcessed');
  eq(t6.postProcessState, 'skipped', '任务落skipped状态');

  /* ---- omni 15秒口径/报价同源 ---- */
  eq(models.quoteOmni(15).cost, 1, 'omni15秒¥1');
  eq(models.quoteOmni(30).cost, 2, 'omni30秒¥2');
  assert.deepStrictEqual(models.quoteOmni(30).segmentSeconds, [15, 15]); n++;
  eq(models.quoteOmni(44).cost, 3, 'omni44秒ceil(44/15)=3段¥3');
  eq(models.quoteExternal('cangyuan-omni', 30).cost, models.quoteOmni(30).cost, 'quoteExternal同源');
  ok(/duration仍填10/.test(models.quoteOmni(15).note), '报价明示提交duration=10');
  ok(/实扣无法核实/.test(models.quoteOmni(15).note), '报价明示实扣无法核实挂价¥1/条');
  const omni = models.getModel('cangyuan-omni');
  eq(omni.segmentSeconds, 15, 'omni15秒一段');
  ok(/真人脸/.test(omni.face || omni.priceRange || ''), '真人脸审核拦截明示保留');
  const body = cangyuan.buildBody({ modelKey: 'cangyuan-omni', seconds: 15, refVideoSeconds: 15, prompt: 'x', ratio: '9:16' });
  eq(body.duration, 10, 'omni提交duration仍填10');
  eq(body.model, 'omni-v2v-no-water', 'omni模型id不变');

  /* ---- M5 角色9图回执 ---- */
  const imgs = Array.from({ length: 9 }, (_, i) => 'https://x/r' + i + '.jpg');
  const rBody = { reference_images: imgs, reference_videos: ['https://x/v.mp4'] };
  const v9 = cangyuan.verifyReceipt(rBody, { reference_images: imgs, reference_videos: ['https://x/v.mp4'] }, { roleImageCount: 9 });
  ok(v9.verified && v9.roleImages.verified && v9.roleImages.expected === 9, '角色9图回执核接收');
  const v5 = cangyuan.verifyReceipt(rBody, { reference_images: imgs.slice(0, 5), reference_videos: ['https://x/v.mp4'] }, { roleImageCount: 9 });
  ok(v5.dropped && v5.dropped.length, '回执只认5图判dropped');
  const vNone = cangyuan.verifyReceipt(rBody, { id: 'x' }, { roleImageCount: 9 });
  ok(!vNone.verified && vNone.unconfirmed, '回执不回显计数不冒充已验');

  /* ---- B1 退费状态机 ---- */
  eq(jobState.classifyRefund({ status: 502 }).refundState, 'unknown', '502退费未知');
  eq(jobState.classifyRefund({ status: 504 }).refundState, 'unknown', '504退费未知');
  eq(jobState.classifyRefund({ pollTimeout: true }).refundState, 'unknown', '超时退费未知');
  eq(jobState.classifyRefund({ receipt: { refund_status: 'refunded', refund_amount: 1 } }).refundState, 'refunded', '明确字段才refunded');
  eq(jobState.classifyRefund({ receipt: { refund_status: 'refunding' } }).refundState, 'refunding', '退款中状态');
  eq(jobState.classifyRefund({ receipt: { refunded: false } }).refundState, 'not_refunded', '明确未退');
  eq(jobState.classifyRefund({ receipt: { status: 'failed' } }).refundState, 'unknown', '终态失败无退费字段=未知不标退款');
  const begin = (t) => jobState.beginAttempt(t, 's0', { provider: 'cangyuan', modelKey: 'cangyuan-omni', seconds: 15 }, () => {});
  const tB = { attemptLedger: {} }; begin(tB);
  jobState.markUnknown(tB, 's0', Object.assign(new Error('bad gateway'), { status: 502 }), () => {});
  eq(tB.attemptLedger.s0.refundState, 'unknown', '台账unknown退费未知');
  ok(/502/.test(tB.attemptLedger.s0.refundBasis), '台账退费依据字段');
  let assembleErr = null;
  try { jobState.assertNoUnknownForAssemble(tB); } catch (e) { assembleErr = e; }
  ok(assembleErr && /不拼接|不要拼接|不.*拼接/.test(assembleErr.message), 'unknown段不拼接');
  const tB2 = { attemptLedger: {} }; begin(tB2);
  jobState.markRejected(tB2, 's0', new Error('参数不对'), () => {});
  eq(tB2.attemptLedger.s0.refundState, 'not_refunded', '被拒未建单未扣费');
  const tB3 = { attemptLedger: {} }; begin(tB3);
  jobState.markSubmitted(tB3, 's0', 'remote-1', '', () => {});
  jobState.markSucceeded(tB3, 's0', 1, () => {});
  eq(tB3.attemptLedger.s0.refundState, 'not_refunded', '成功已扣费不标退款');

  /* ---- N4 preflight dry-run ---- */
  const good = buildPreflight({
    modelKey: 'cangyuan-omni', provider: 'cangyuan', group: 'video', purpose: 'replication',
    segments: [15, 15], prompts: ['换人换产品', '换人换产品'], resolution: '720p', ratio: '9:16',
    roleImageCount: 9, productImageCount: 3, sceneImageCount: 1,
    changes: { person: true }, dialogue_new: '这款真好用', hasChange: true,
    segmentMaterials: [{ images: 5, videos: 1 }, { images: 5, videos: 1 }],
  });
  ok(good.ok, 'N4正常输入过：' + (good.errors || []).join('；'));
  eq(good.preview.dryRun, true, 'dry-run预览标记');
  eq(good.preview.submitted, false, 'dry-run未提交');
  eq(good.preview.charged, false, 'dry-run未扣费');
  const bad = buildPreflight({
    modelKey: 'cangyuan-omni', provider: 'zzai', group: 'smart', segments: [15],
    prompts: ['x'], resolution: '1080p', ratio: '7:5', roleImageCount: 10,
    productImageCount: 10, sceneImageCount: 10, changes: { person: false },
    dialogue_new: '字'.repeat(501), segmentMaterials: [{ images: 5, videos: 1 }],
  });
  ok(!bad.ok && bad.errors.length >= 5, 'N4坏输入多项拦下：' + bad.errors.join('；'));
  ok(bad.errors.some((e) => /线路|provider|平台/.test(e)), 'N4线路校验');
  ok(bad.errors.some((e) => /比例/.test(e)), 'N4比例校验');
  ok(bad.errors.some((e) => /角色/.test(e)), 'N4角色配额9校验');
  ok(bad.errors.some((e) => /对白|dialogue/.test(e)), 'N4对白500字校验');
  const noChange = buildPreflight({
    modelKey: 'cangyuan-omni', segments: [15], prompts: ['x'], resolution: '720p', ratio: '9:16',
    changes: { person: 'keep', product: false }, segmentMaterials: [{ images: 1, videos: 1 }],
  });
  ok(!noChange.ok, 'N4至少一项变更校验');
  const feeCap = buildPreflight({
    modelKey: 'cangyuan-omni', segments: [15, 15], prompts: ['x', 'y'], resolution: '720p', ratio: '9:16',
    changes: { person: true }, totalFeeCap: 1, segmentMaterials: [{ images: 1, videos: 1 }, { images: 1, videos: 1 }],
  });
  ok(!feeCap.ok, 'N4费用上限校验（30秒¥2>上限¥1）');

  /* ---- N5 下载白名单/probe/SHA（mock） ---- */
  ok(netFetch.isAllowedDownloadUrl('https://www.zzai.app/a.mp4'), '平台域名放行');
  ok(netFetch.isAllowedDownloadUrl('https://bucket.oss-cn-beijing.aliyuncs.com/a.mp4'), '登记CDN后缀放行');
  ok(!netFetch.isAllowedDownloadUrl('https://evil.example.com/a.mp4'), '假域名拦');
  ok(!netFetch.isAllowedDownloadUrl('http://www.zzai.app/a.mp4'), 'http默认拦');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v71522-'));
  const resp = (buf, headers, status) => ({
    ok: (status || 200) < 400, status: status || 200, url: '',
    headers: { get: (k) => (headers || {})[String(k).toLowerCase()] || null },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  });
  const noSleep = async () => {};
  let fetched = 0;
  const e1 = await rejects(netFetch.downloadToFile('https://evil.example.com/a.mp4', path.join(dir, 'a.mp4'), {
    fetchImpl: async () => { fetched++; return resp(Buffer.from('x')); },
    enforceWhitelist: true, sleepImpl: noSleep, baseMs: 1,
  }), /白名单|不.*下载/, '假域名下载拦下');
  eq(fetched, 0, '假域名未发起请求');
  ok(e1.downloadBlocked, '假域名标记downloadBlocked不重试');
  await rejects(netFetch.downloadToFile('https://www.zzai.app/a.mp4', path.join(dir, 'b.mp4'), {
    fetchImpl: async () => resp(Buffer.from('<html>error</html>'), { 'content-type': 'video/mp4' }),
    enforceWhitelist: true, sleepImpl: noSleep, baseMs: 1, maxAttempts: 1,
  }), /空文件\/错误页/, 'HTML冒充视频拦下');
  const eTrunc = await rejects(netFetch.downloadToFile('https://www.zzai.app/a.mp4', path.join(dir, 'c.mp4'), {
    fetchImpl: async () => resp(Buffer.from('12345'), { 'content-type': 'video/mp4', 'content-length': '9999' }),
    enforceWhitelist: true, sleepImpl: noSleep, baseMs: 1, maxAttempts: 1,
  }), /截断/, '截断样本拦下');
  ok(eTrunc.truncated, '截断标记');
  // 跳转到假域名复查拦下
  await rejects(netFetch.downloadToFile('https://www.zzai.app/a.mp4', path.join(dir, 'd.mp4'), {
    fetchImpl: async () => resp(Buffer.alloc(0), { location: 'https://evil.example.com/x.mp4' }, 302),
    enforceWhitelist: true, sleepImpl: noSleep, baseMs: 1, maxAttempts: 1,
  }), /白名单/, '跳转假域名复查拦下');
  // probe不合格不落盘标成功
  const probeDest = path.join(dir, 'e.mp4');
  const eProbe = await rejects(netFetch.downloadToFile('https://www.zzai.app/a.mp4', probeDest, {
    fetchImpl: async () => resp(Buffer.from('not-a-video'), { 'content-type': 'video/mp4' }),
    enforceWhitelist: true, sleepImpl: noSleep, baseMs: 1, maxAttempts: 1,
    probeFn: async () => ({ duration: 0, width: 0, height: 0 }),
  }), /probe/, '落盘probe不合格拦下');
  ok(eProbe.probeFailed && !fs.existsSync(probeDest), 'probe失败不留成片文件');
  // 成功：记录SHA/probe/host；重试上限
  let tries = 0;
  const info = {};
  const bytes = await netFetch.downloadToFile('https://www.zzai.app/a.mp4', path.join(dir, 'f.mp4'), {
    fetchImpl: async () => { tries++; if (tries < 3) return resp(Buffer.from('err'), {}, 503); return resp(Buffer.from('video-bytes'), { 'content-type': 'video/mp4' }); },
    enforceWhitelist: true, sleepImpl: noSleep, baseMs: 1, maxAttempts: 4, downloadInfo: info,
    probeFn: async () => ({ duration: 15, width: 720, height: 1280, fps: 24, frameCount: 360, bitrateKbps: 1500 }),
  });
  eq(bytes, 11, '下载成功字节数');
  eq(tries, 3, '503重试后成功');
  ok(/^[0-9a-f]{64}$/.test(info.sha256), '下载记录SHA256');
  eq(info.probe.frameCount, 360, '下载记录probe帧数');
  eq(info.host, 'www.zzai.app', '下载记录host');
  let tries2 = 0;
  await rejects(netFetch.downloadToFile('https://www.zzai.app/a.mp4', path.join(dir, 'g.mp4'), {
    fetchImpl: async () => { tries2++; return resp(Buffer.from('err'), {}, 503); },
    enforceWhitelist: true, sleepImpl: noSleep, baseMs: 1, maxAttempts: 99,
  }), /503/, '持续503最终失败');
  ok(tries2 <= 4, '重试上限封顶4次（实际' + tries2 + '）');

  /* ---- 反推限额 ---- */
  ok(media.validateReverseInput({ sizeBytes: 150 * 1024 * 1024, durationSec: 180, shotCount: 60 }).ok, '反推边界150MB/180秒/60镜过');
  const over = media.validateReverseInput({ sizeBytes: 151 * 1024 * 1024, durationSec: 181, shotCount: 61 });
  ok(!over.ok && over.errors.length === 3, '反推三项超限全拦');
  ok(over.errors.every((e) => /切段|拆/.test(e)), '超限提示切段');
  ok(/不扣费|未扣费/.test(over.errors.join('')), '超限明示不扣费');

  /* ---- 模板分解费 ---- */
  const fee0 = tpl.decomposeFeeBreakdown({ executed: false });
  eq(fee0.total, 0, '不执行拆解分解费0');
  eq(fee0.perCopy, 0, '不执行每条0');
  ok(/不收|¥0/.test(fee0.note), '不执行明示不收');
  const fee1 = tpl.decomposeFeeBreakdown({ executed: true, shots: 4, asrSeconds: 15, copies: 2 });
  eq(fee1.total, tpl.DECOMPOSE_FEE_YUAN, '执行分解费单一来源总额');
  eq(Math.round((fee1.components.asr + fee1.components.vision + fee1.components.rewrite) * 100), Math.round(fee1.total * 100), '分解费构成相加=总额');
  eq(fee1.perCopy, 0.10, '分解费按条数分摊');
  ok(/ASR/.test(fee1.note) && /视觉/.test(fee1.note), '分解费明示构成金额');

  /* ---- 源码接线断言（main/preload/pipeline） ---- */
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const pipeSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'pipeline.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  ok(/quote-external/.test(mainSrc) && /quoteExternal/.test(preloadSrc), '报价同源IPC+preload入口');
  ok(/REV_ASR_CAP_YUAN = 0\.30/.test(mainSrc) && /REV_VISION_CAP_YUAN = 0\.30/.test(mainSrc), '反推费用封顶ASR¥0.30+视觉¥0.30');
  ok(/validateReverseInput/.test(mainSrc) && /assertReverseInput/.test(mainSrc), 'main反推后端校验接线');
  ok(/decomposeExecuted/.test(mainSrc) && /decomposeExecuted/.test(pipeSrc), '分解费执行标记接线');
  ok(/singleSegmentGate/.test(pipeSrc) && /multiSegmentGate/.test(pipeSrc), 'pipeline两档门接线');
  ok(/assertNoUnknownForAssemble/.test(pipeSrc), 'pipeline unknown不拼接接线');
  ok(/postprocessed\.mp4/.test(pipeSrc), '手动后处理另存文件');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('v71522-backend: ' + n + ' assertions passed');
})().catch((e) => { console.error(e); process.exit(1); });

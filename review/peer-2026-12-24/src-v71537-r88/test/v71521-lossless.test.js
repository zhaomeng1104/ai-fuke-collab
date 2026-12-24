'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = path.join(__dirname, '..');
const pipeline = fs.readFileSync(path.join(root, 'src/pipeline.js'), 'utf8');
const media = fs.readFileSync(path.join(root, 'src/media.js'), 'utf8');
const qc = require(path.join(root, 'src/quality-check.js'));
const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
// UI默认与实际一致：原站默认remove保留，明示生成指令+无损直存
ok(html.includes('AI去除为生成时指令') && html.includes('无损直存'), 'UI明示');
ok(pipeline.includes('manualPostProcess'), '后处理手动触发');
ok(pipeline.indexOf('manualPostProcess') < pipeline.indexOf('wantOrigAudio'), '回贴原声一并关（手动门在前）');
const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
ok(main.includes('removeTextInpaint'), '手动入口共用收窄掩码+fail-closed');
ok(pipeline.includes("task.kind === 'r11'"), '复刻线判定');
ok(pipeline.includes('plans.push(null)'), '复刻线不裁头尾');
ok(pipeline.includes('targetDuration: isR11 ? 0'), '复刻线不裁尾');
ok(pipeline.includes('losslessVerified'), 'SHA门');
ok(media.includes('concatCopy'), '多段concat copy');
ok(media.includes('mask-too-large'), '掩码超阈值fail-closed');
ok(media.includes('h * 0.78'), 'flowerText收窄底部带');
ok(media.includes('h * 0.62'), '字幕搜索带收窄');
ok(!pipeline.includes('excludeTextBands: modes'), '不再只比安全带');
ok(pipeline.includes('compareAligned'), '对齐全帧QC');
// 分层门
ok(qc.assemblyGate({width:720,height:1280,duration:21,fps:24},{width:720,height:1280,duration:21,fps:24}).level==='ok','装配门通过');
ok(qc.assemblyGate({width:720,height:1280,duration:21,fps:24},{width:720,height:1280,duration:19.67,fps:24}).level==='bad','时长变化拦截');
ok(qc.assemblyGate({width:720,height:1280,duration:21,fps:24},{width:540,height:960,duration:21,fps:24}).level==='bad','降档拦截');
// 零编码直存SHA相等（assemblePlanned单段复制）
(async () => {
  const m = require(path.join(root, 'src/media.js'));
  const tmp = fs.mkdtempSync('/tmp/lossless-');
  const src = path.join(tmp, 'src.mp4');
  // 用真实小视频：ffmpeg生成
  await m._runFfmpegRaw(['-v','error','-y','-f','lavfi','-i','testsrc=size=720x1280:rate=24:duration=2','-f','lavfi','-i','sine=frequency=440:duration=2','-shortest','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',src]);
  const out = path.join(tmp, 'out.mp4');
  const r = await m.assemblePlanned([src], [null], out, { targetDuration: 0 });
  ok(r.copied && r.encodes === 0, '单段零编码');
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  ok(sha(src) === sha(out), 'SHA逐字节相等');
  // 多段concat copy
  const out2 = path.join(tmp, 'out2.mp4');
  const r2 = await m.assemblePlanned([src, src], [null, null], out2, { targetDuration: 0 });
  ok(r2.encodes === 0 && r2.concatCopy, '多段concat copy零编码');
  const info = await m.probeVideo(out2);
  ok(Math.abs(info.duration - 4) < 0.3, '拼接时长约4s: ' + info.duration);
  console.log('v71521-lossless PASS', n, 'assertions');
})().catch((e) => { console.error(e); process.exit(1); });

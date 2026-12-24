'use strict';
/* 成片画质自检：后处理前后 SSIM 对比，低于 0.98 不合格、回滚原文件，
   不靠人眼先发现。用打包 ffmpeg 的 ssim 滤镜（VMAF 需 libvmaf 编译，
   多数 ffmpeg 无，SSIM 通用）。
   去字幕/去水印时被修区域本来就会变，全帧 SSIM 必然掉分、会误回滚
   用户要的去除效果；excludeTextBands 时只比安全带（画面 20%–40% 高
   的横条，避开底部字幕带与四角水印区），编码变糊是全帧性的，
   安全带足够检出。分辨率被降档直接判不合格（scale2ref 会掩盖降档）。
   SSIM 只看画面：音轨被丢、时长被截时 SSIM 仍可满分（实测无声版
   SSIM=1.000、3s 截到 2.5s SSIM=0.986 都曾判通过），所以音轨与
   时长单独设门，任一不过即不合格回滚。 */
const media = require('./media');

const SSIM_THRESHOLD = 0.98;

function parseSsim(stderr) {
  // 取最后一个 All:（汇总行在末尾；逐帧行若有也以汇总为准）
  const all = [...String(stderr || '').matchAll(/SSIM.*?All:([0-9.]+)/g)];
  return all.length ? parseFloat(all[all.length - 1][1]) : null;
}
function verdict(ssim) {
  if (ssim === null || !isFinite(ssim)) return { level: 'unknown', note: '画质自检未测出分数' };
  if (ssim >= SSIM_THRESHOLD) return { level: 'ok', note: '画质自检通过 SSIM ' + ssim.toFixed(3) };
  return { level: 'bad', note: '画质自检不合格：SSIM ' + ssim.toFixed(3) + '（门槛 ' + SSIM_THRESHOLD + '），已回滚保留处理前成片' };
}
async function compareQuality(refPath, outPath, opts) {
  const o = opts || {};
  try {
    const ref = await media.probeVideo(refPath);
    const out = await media.probeVideo(outPath);
    if (ref.width && out.width && (out.width < ref.width || out.height < ref.height)) {
      return {
        ssim: null, level: 'bad',
        note: '画质自检不合格：分辨率被降档 ' + ref.width + 'x' + ref.height
          + ' → ' + out.width + 'x' + out.height + '，已回滚保留处理前成片',
      };
    }
    if (ref.hasAudio && !out.hasAudio) {
      return {
        ssim: null, level: 'bad',
        note: '画质自检不合格：处理后音轨丢失，已回滚保留处理前成片',
      };
    }
    if (ref.duration > 0 && out.duration > 0) {
      const diff = Math.abs(out.duration - ref.duration);
      const limit = Math.max(0.35, Math.min(2, ref.duration * 0.1));
      if (diff > limit) {
        return {
          ssim: null, level: 'bad',
          note: '画质自检不合格：时长变化过大 ' + ref.duration.toFixed(2) + 's → '
            + out.duration.toFixed(2) + 's，已回滚保留处理前成片',
        };
      }
    }
    if (ref.frameCount > 0 && out.frameCount > 0
        && Math.abs(out.frameCount - ref.frameCount) > Math.max(2, (ref.fps || 24) * 0.35)) {
      return { ssim: null, level: 'bad',
        note: '画质自检不合格：帧数变化过大（裁帧/错位）' + ref.frameCount + ' → ' + out.frameCount + ' 帧，已回滚保留处理前成片' };
    }
    const crop = o.excludeTextBands
      ? "crop='trunc(iw*0.9/2)*2':'trunc(ih*0.2/2)*2':'trunc(iw*0.05/2)*2':'trunc(ih*0.2/2)*2',"
      : '';
    const { stderr } = await media._runFfmpegRaw(['-v', 'info', '-i', outPath, '-i', refPath,
      '-filter_complex',
      '[0:v]' + crop + 'fps=10,settb=AVTB[main];[1:v]' + crop + 'fps=10,settb=AVTB[ref];[main][ref]ssim',
      '-f', 'null', '-'], { allowFail: true, timeoutMs: o.timeoutMs });
    const ssim = parseSsim(stderr);
    return { ssim, ...verdict(ssim) };
  } catch (e) { return { ssim: null, level: 'unknown', note: '画质自检失败：' + String(e.message || e).slice(0, 80) }; }
}
/* v7.15.21 分层门 + v7.15.22 M3/A2 两档门：
   单段直存：SHA 逐字节一致 + 时长/帧数/码率对齐（任一对不上拦下，
   错位/裁帧样本在此被拦）；多段拼接：各段原片 SHA 记录/核对 +
   总时长/总帧数对齐，不设码率相等硬门（concat copy 容器码率本就
   与单段不同，设硬门会误杀合法拼接）。装配相对原片不设全帧 SSIM
   通用门（换人换物本就不同）；后处理 prePost vs cur 用对齐全帧 SSIM。 */
function numOrNull(v) { const n = Number(v); return isFinite(n) && n > 0 ? n : null; }
function alignmentBad(ref, out, opts) {
  const o = opts || {}; const bad = [];
  const r = ref || {}; const x = out || {};
  if (r.width && x.width && (x.width < r.width || x.height < r.height)) bad.push('分辨率降档');
  const rd = numOrNull(o.expectedDuration) || numOrNull(r.duration);
  const xd = numOrNull(x.duration);
  const durTol = o.durationTolerance !== undefined ? Number(o.durationTolerance)
    : Math.max(0.35, (rd || 0) * 0.02);
  if (rd && xd && Math.abs(xd - rd) > durTol) bad.push('时长变化');
  if (r.fps && x.fps && Math.abs(x.fps - r.fps) > 0.5) bad.push('帧率变化');
  const rf = numOrNull(o.expectedFrameCount) || numOrNull(r.frameCount);
  const xf = numOrNull(x.frameCount);
  const frameTol = o.frameTolerance !== undefined ? Number(o.frameTolerance)
    : Math.max(2, (r.fps || x.fps || 24) * 0.35);
  if (rf && xf && Math.abs(xf - rf) > frameTol) bad.push('帧数变化（裁帧/错位）');
  if (r.hasAudio && x.hasAudio === false) bad.push('音轨丢失');
  return bad;
}
function assemblyGate(ref, out, opts) {
  const bad = alignmentBad(ref, out, opts);
  return { level: bad.length ? 'bad' : 'ok', bad, tier: 'assembly',
    note: bad.length ? '装配门不合格：' + bad.join('、') : '装配门通过（时长/帧数/分辨率/帧率一致，不设码率相等硬门）' };
}
/* 单段直存门：ref/out 为 probe 结果，refSha/outSha 为 SHA256。
   SHA 缺失或不一致、时长/帧数/码率任一不对齐 = bad。 */
function singleSegmentGate(input) {
  const x = input || {};
  const ref = x.ref || x.source || {}; const out = x.out || x.output || {};
  const refSha = x.refSha || x.sourceSha || ref.sha256 || '';
  const outSha = x.outSha || x.outputSha || out.sha256 || '';
  const bad = alignmentBad(ref, out, x);
  if (!refSha || !outSha) bad.push('SHA缺失（单段直存必须逐字节核对）');
  else if (String(refSha).toLowerCase() !== String(outSha).toLowerCase()) bad.push('SHA不一致（非逐字节直存）');
  const rb = numOrNull(ref.bitrateKbps); const xb = numOrNull(out.bitrateKbps);
  if (rb && xb && Math.abs(xb - rb) > Math.max(2, rb * 0.01)) bad.push('码率不对齐');
  else if ((rb && !xb) || (!rb && xb)) bad.push('码率缺失（单段直存须对齐核对）');
  return { level: bad.length ? 'bad' : 'ok', bad, tier: 'single',
    shaVerified: !!refSha && String(refSha).toLowerCase() === String(outSha).toLowerCase(),
    note: bad.length ? '单段直存门不合格：' + bad.join('、')
      : '单段直存门通过（SHA一致，时长/帧数/码率对齐）' };
}
/* 多段拼接门：segments=[{sha256,expectedSha256?,duration,frameCount,
   width,height,fps,bitrateKbps}]，out=成片 probe。核各段原片 SHA
   （有期望值必须一致、无 SHA 记 bad），总时长/总帧数对齐；
   码率只记录不设相等硬门。expectedDuration/expectedFrameCount
   可由调用方按裁切/xfade/裁尾计划传入。 */
function multiSegmentGate(input) {
  const x = input || {};
  const segs = Array.isArray(x.segments) ? x.segments : [];
  const out = x.out || x.output || {};
  const bad = [];
  if (segs.length < 2) bad.push('多段门段数不足（' + segs.length + '）');
  const segmentShas = segs.map((sg, i) => {
    const sha = (sg && (sg.sha256 || sg.sha)) || '';
    const exp = (sg && (sg.expectedSha256 || sg.expectedSha)) || '';
    if (!sha) bad.push('第' + (i + 1) + '段原片SHA缺失');
    else if (exp && String(sha).toLowerCase() !== String(exp).toLowerCase()) {
      bad.push('第' + (i + 1) + '段原片SHA不一致');
    }
    return sha;
  });
  const sumDur = segs.reduce((a, sg) => a + (numOrNull(sg && sg.duration) || 0), 0);
  const sumFrames = segs.reduce((a, sg) => a + (numOrNull(sg && sg.frameCount) || 0), 0);
  const ref = {
    width: Math.max(0, ...segs.map((sg) => Number(sg && sg.width) || 0)),
    height: Math.max(0, ...segs.map((sg) => Number(sg && sg.height) || 0)),
    fps: segs.length ? (Number(segs[0].fps) || 0) : 0,
    duration: sumDur, frameCount: sumFrames,
    hasAudio: segs.some((sg) => sg && sg.hasAudio),
  };
  bad.push(...alignmentBad(ref, out, {
    expectedDuration: x.expectedDuration, expectedFrameCount: x.expectedFrameCount,
    durationTolerance: x.durationTolerance !== undefined ? x.durationTolerance
      : Math.max(0.35, segs.length * 0.15),
    frameTolerance: x.frameTolerance !== undefined ? x.frameTolerance
      : Math.max(2, segs.length * 2, (ref.fps || 24) * 0.35),
  }));
  return { level: bad.length ? 'bad' : 'ok', bad, tier: 'multi', segmentShas,
    expectedDuration: numOrNull(x.expectedDuration) || sumDur || null,
    expectedFrameCount: numOrNull(x.expectedFrameCount) || sumFrames || null,
    bitrateGate: false,
    note: bad.length ? '多段拼接门不合格：' + bad.join('、')
      : '多段拼接门通过（各段原片SHA已记录，总时长/总帧数对齐；不设码率相等硬门）' };
}
async function compareAligned(refPath, outPath, opts) {
  const o = opts || {};
  try {
    const ref = await media.probeVideo(refPath);
    const out = await media.probeVideo(outPath);
    const bad = alignmentBad(ref, out, o);
    if (bad.length) {
      return { ssim: null, level: 'bad', aligned: true, fullFrame: true, bad,
        note: '对齐全帧自检不合格：' + bad.join('、') + '，已回滚保留处理前成片' };
    }
    const { stderr } = await media._runFfmpegRaw(['-v','info','-i',outPath,'-i',refPath,
      '-filter_complex','[0:v]fps=10,settb=AVTB[main];[1:v]fps=10,settb=AVTB[ref];[main][ref]ssim',
      '-f','null','-'], { allowFail: true, timeoutMs: o.timeoutMs });
    const ssim = parseSsim(stderr);
    return { ssim, ...verdict(ssim), aligned: true, fullFrame: true };
  } catch (e) { return { ssim: null, level: 'unknown', note: '对齐全帧自检失败：' + String(e.message||e).slice(0,80) }; }
}
module.exports = { parseSsim, verdict, compareQuality, compareAligned, assemblyGate, singleSegmentGate, multiSegmentGate, alignmentBad, SSIM_THRESHOLD };

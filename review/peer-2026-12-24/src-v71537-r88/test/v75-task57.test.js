/**
 * AI 批量复刻 — v7.5 任务 57 回归测试
 * 用法：node test/v75-task57.test.js
 * 不用真实 key、不登录、不付费、不调生成接口。
 *
 * 任务 57（2026-12-09，用户自己的 v7.4 运行，17.03 秒靴子视频，Wan 3.0）：
 * 第 1 段（8 秒）生成成功后，取它末帧做第 2 段连续帧时 extractFrame 用
 * -sseof -0.06，Wan 成片视频流恰好整秒结束、容器因音频尾略长，seek 落到
 * 末帧时间戳之后、无帧可抽，ffmpeg 报错，pipeline 直接崩掉，任务变失败。
 * 用户在 v7.4 上重试几次都在同一处再崩，且没有重复扣费（仍是 ¥2.91）。
 * 本文件回归三项修复：
 *  ① extractFrame 改成 -sseof -0.3（音频尾视频也能取到末帧）；
 *  ② planSegmentsForVideo 回落路径遵守 o.maxSeg（零切点 18 秒视频不再回落
 *     成单个 18 秒段、视频不再被静默丢弃）；
 *  ③ pipeline 单段瞬时失败只重试一次（isTransientError 只认瞬时错误，
 *     402/400/401/403 参数与鉴权错误不重试）。
 * 失败时进程退出码非 0。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const planner = require('../src/planner');
const media = require('../src/media');
const { isTransientError } = require('../src/pipeline');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v75-task57-'));
let pass = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error('FAIL  ' + name + (extra ? ' —— ' + extra : '')); process.exitCode = 1; return; }
  pass++;
  console.log('PASS  ' + name);
}
function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

(async () => {
  /* ---- ② 回落路径遵守 maxSeg ---- */
  {
    // 零切点 18 秒视频（videoPath=null 直接走回落），1:1 Wan maxSeg=15：
    // 之前直接返回 planSegments 的 [18]，随后视频被静默丢弃。
    const r18 = await planner.planSegmentsForVideo(null, 18, 'wan-3.0', { maxSeg: 15 });
    ok('planSegmentsForVideo 回落 18 秒 + maxSeg 15 → [9,9]，不返回超限段',
      JSON.stringify(r18.segments) === '[9,9]' && r18.sceneSplit === false,
      'segments=' + JSON.stringify(r18.segments));
    const r32 = await planner.planSegmentsForVideo(null, 32, 'wan-3.0', { maxSeg: 15 });
    ok('planSegmentsForVideo 回落 32 秒 + maxSeg 15 → 每段 ≤15 且总和 32',
      r32.segments.every((s) => s <= 15) && r32.segments.reduce((a, b) => a + b, 0) === 32,
      'segments=' + JSON.stringify(r32.segments));
    const r18noMax = await planner.planSegmentsForVideo(null, 18, 'wan-3.0', {});
    ok('planSegmentsForVideo 回落 18 秒不传 maxSeg → 按模型上限 30 不拆（[18]）',
      JSON.stringify(r18noMax.segments) === '[18]',
      'segments=' + JSON.stringify(r18noMax.segments));
  }

  /* ---- ① 音频尾视频取末帧 ---- */
  {
    // 造一段 Wan 成片同款视频：视频流整 5.000 秒（30fps，末帧 4.967 秒），
    // 音频流 5.035 秒，容器 5.035 秒。
    const video = path.join(tmp, 'audio-tail.mp4');
    const mk = await run('ffmpeg', ['-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=5:size=320x180:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5.035',
      '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-t', '5.035', video]);
    ok('造音频尾测试视频（视频 5.000s / 音频 5.035s / 容器 5.035s）',
      mk.code === 0 && fs.existsSync(video), 'ffmpeg exit=' + mk.code);
    // 对照：旧 -0.06 在这段视频上必须失败（否则这段视频没复现出 bug，测试无意义）。
    const oldOut = path.join(tmp, 'old.jpg');
    const old = await run('ffmpeg', ['-y', '-v', 'error', '-sseof', '-0.06', '-i', video,
      '-update', '1', '-frames:v', '1', '-y', oldOut]);
    ok('对照：旧 -sseof -0.06 在音频尾视频上失败（复现任务 57 的崩溃）',
      old.code !== 0 && !fs.existsSync(oldOut), 'exit=' + old.code);
    // 新 -0.3 必须成功。
    const out = path.join(tmp, 'last.jpg');
    await media.extractFrame(video, out, null);
    ok('extractFrame（-sseof -0.3）音频尾视频取末帧成功，出图非空',
      fs.existsSync(out) && fs.statSync(out).size > 0,
      'size=' + (fs.existsSync(out) ? fs.statSync(out).size : 0));
  }

  /* ---- ③ 瞬时失败判定 ---- */
  {
    ok('isTransientError：Wan 1011 模型繁忙是瞬时失败',
      isTransientError(new Error('Wan 1011 model busy')) === true);
    ok('isTransientError：网络错误是瞬时失败',
      isTransientError(new Error('fetch failed')) === true &&
      isTransientError(new Error('socket hang up')) === true);
    ok('isTransientError：402 余额不足不是瞬时失败（不重试）',
      isTransientError(new Error('余额不足（平台返回 402）')) === false);
    ok('isTransientError：400/401/403 参数与鉴权不是瞬时失败',
      isTransientError(new Error('400 参数错误')) === false &&
      isTransientError(new Error('401 未授权')) === false &&
      isTransientError(new Error('403 quota')) === false);
  }

  console.log('共 ' + pass + ' 项通过');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
})().catch((e) => { console.error('FAIL  异常：' + (e && e.stack || e)); process.exitCode = 1; });

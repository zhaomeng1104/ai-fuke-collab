'use strict';
/* 储备工具：SeedVR2 高质量超分档（Apache-2.0）。模型大（3B/7B 权重数 GB）、慢、需独显大显存，
   只作高质量离线档，不作默认。仿 sttn.js / local-asr.js 适配层模式：引擎在包内
   （seedvr2-bin/win/python.exe + run_seedvr2.py + weights/*.pth|safetensors，或 seedvr2.exe + weights/）
   优先用真 SeedVR2；引擎未随包/不完整时回落现有 Real-ESRGAN（media.enhanceVideoAI）并明示，
   Real-ESRGAN 也缺失时明确报错，绝不假装用了 SeedVR2、也不悄悄降成普通放大。
   当前状态：引擎未随包（seedvr2-bin 只有 README），放法见 seedvr2-bin/README.txt。
   环境变量 AI_FUKE_SEEDVR2_BIN 可指向单独下载的引擎根目录。 */
const fs = require('fs'); const path = require('path'); const os = require('os');
const { execFile } = require('child_process');
const media = require('./media');

const LICENSE = 'Apache-2.0';
const HEAVY_NOTE = 'SeedVR2 模型大（3B/7B 权重数 GB）、出片慢、需独显大显存，只适合高质量离线档';
const NOT_BUNDLED_NOTE = 'SeedVR2 引擎未随包（seedvr2-bin 只有 README，' + HEAVY_NOTE + '），'
  + '本次回落 Real-ESRGAN 超分；把引擎和权重放进 seedvr2-bin/win 后重启即可用真 SeedVR2';

function candidateRoots(opts) {
  opts = opts || {};
  const sub = process.platform === 'win32' ? 'win' : 'linux';
  const roots = [];
  const push = (r) => { if (r && !roots.includes(r)) roots.push(r); };
  if (opts.engineRoot) { push(path.join(opts.engineRoot, sub)); push(opts.engineRoot); }
  if (process.env.AI_FUKE_SEEDVR2_BIN) { push(path.join(process.env.AI_FUKE_SEEDVR2_BIN, sub)); push(process.env.AI_FUKE_SEEDVR2_BIN); }
  if (process.resourcesPath) {
    push(path.join(process.resourcesPath, 'seedvr2-bin', sub));
    push(path.join(process.resourcesPath, 'app.asar.unpacked', 'seedvr2-bin', sub));
  }
  push(path.join(__dirname, '..', 'seedvr2-bin', sub));
  return roots;
}
function findWeights(root) {
  for (const dir of [path.join(root, 'weights'), root]) {
    try {
      for (const n of fs.readdirSync(dir)) {
        if (/\.(pth|safetensors)$/i.test(n)) {
          const p = path.join(dir, n);
          try { if (fs.statSync(p).isFile() && fs.statSync(p).size > 0) return p; } catch { /* ignore */ }
        }
      }
    } catch { /* 目录不存在 */ }
  }
  return null;
}
function locateSeedVr2(opts) {
  const pyName = process.platform === 'win32' ? 'python.exe' : 'python3';
  const exeName = process.platform === 'win32' ? 'seedvr2.exe' : 'seedvr2';
  let partial = null;
  for (const root of candidateRoots(opts)) {
    const py = path.join(root, pyName), runner = path.join(root, 'run_seedvr2.py'), exe = path.join(root, exeName);
    const weights = findWeights(root);
    if (fs.existsSync(py) && fs.existsSync(runner)) {
      if (weights) return { kind: 'python', exe: py, runner, weights, root, missing: [] };
      if (!partial) partial = { kind: 'python', exe: py, runner, weights: null, root, missing: ['权重文件 weights/*.pth 或 *.safetensors（数 GB）'] };
    } else if (fs.existsSync(exe)) {
      if (weights) return { kind: 'exe', exe, runner: null, weights, root, missing: [] };
      if (!partial) partial = { kind: 'exe', exe, runner: null, weights: null, root, missing: ['权重文件 weights/*.pth 或 *.safetensors（数 GB）'] };
    } else if (fs.existsSync(runner) && !partial) {
      partial = { kind: 'python', exe: null, runner, weights, root, missing: ['嵌入式 ' + pyName] };
    }
  }
  return partial;
}
function findSeedVr2(opts) {
  const loc = locateSeedVr2(opts);
  return loc && !loc.missing.length ? loc : null;
}
function statusSeedVr2(opts) {
  const loc = locateSeedVr2(opts);
  if (loc && !loc.missing.length) {
    return { available: true, engine: 'SeedVR2', license: LICENSE, bundled: true, root: loc.root, weights: loc.weights,
      note: 'SeedVR2 引擎已就位（' + loc.root + '）；' + HEAVY_NOTE };
  }
  if (loc) {
    return { available: false, engine: null, license: LICENSE, bundled: false,
      note: 'SeedVR2 引擎不完整：缺' + loc.missing.join('、') + '，视为未随包，回落 Real-ESRGAN 并明示' };
  }
  return { available: false, engine: null, license: LICENSE, bundled: false, note: NOT_BUNDLED_NOTE };
}
function runEngine(found, args, opts) {
  const timeoutMs = (opts && opts.timeoutMs > 0) ? opts.timeoutMs : 2 * 60 * 60 * 1000;
  return new Promise((resolve, reject) => {
    const full = (found.kind === 'python' ? [found.runner] : []).concat(args);
    const env = { ...process.env, PYTHONUTF8: '1' };
    const child = execFile(found.exe, full,
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true, cwd: found.root, env, timeout: timeoutMs, killSignal: 'SIGKILL' },
      (err, stdout, stderr) => {
        clearInterval(timer);
        if (err) reject(new Error(err.killed && !(opts && opts.isCancelled && opts.isCancelled())
          ? 'SeedVR2 执行超时（超过 ' + Math.round(timeoutMs / 60000) + ' 分钟已强制结束）'
          : 'SeedVR2 执行失败：' + String(stderr || stdout || err.message).slice(-300)
            + '（' + HEAVY_NOTE + '，显存不足最常见）'));
        else resolve({ stdout, stderr });
      });
    const timer = setInterval(() => {
      if (opts && opts.isCancelled && opts.isCancelled()) { try { child.kill('SIGKILL'); } catch { /* ignore */ } }
    }, 1000);
  });
}
/**
 * 高质量超分到 targetRes（'1080P'/'720P'）或 opts.targetHeight。
 * 返回 { ok, engine, fallback, note, path }，调用方必须把 note 显示给用户。
 * opts: { targetRes, targetHeight, fps, allowFallback=true, engineRoot, fallbackFn, onProgress, isCancelled }
 * fallbackFn 仅供测试/调用方注入等价 Real-ESRGAN 实现，默认 media.enhanceVideoAI。
 */
async function upscaleSeedVr2(inPath, outPath, opts) {
  opts = opts || {};
  if (!fs.existsSync(inPath)) throw new Error('SeedVR2 超分输入不存在：' + inPath);
  if (media._samePath(inPath, outPath)) throw new Error('超分的输出路径与原文件相同，已停止以免覆盖原片：' + outPath);
  const found = findSeedVr2(opts);
  if (!found) {
    if (opts.allowFallback === false) {
      return { ok: false, available: false, engine: null, fallback: false, path: null,
        note: statusSeedVr2(opts).note + '；已按要求不回落，未生成文件' };
    }
    const fallbackFn = opts.fallbackFn || ((i, o) => media.enhanceVideoAI(i, o, opts.targetRes, opts.fps,
      { onProgress: opts.onProgress, isCancelled: opts.isCancelled }));
    try {
      await fallbackFn(inPath, outPath);
    } catch (e) {
      throw new Error('SeedVR2 未随包，回落 Real-ESRGAN 也失败：' + e.message
        + '。没有悄悄改成普通放大；请改选「快速放大」，或按 seedvr2-bin/README.txt 放入 SeedVR2 引擎');
    }
    return { ok: true, engine: 'Real-ESRGAN', fallback: true, path: outPath, note: NOT_BUNDLED_NOTE };
  }
  const info = await media.probeVideo(inPath);
  if (!info.height) throw new Error('读不到源视频分辨率，无法 SeedVR2 超分');
  const wantH = Number(opts.targetHeight) || (opts.targetRes === '720P' ? 720 : 1080);
  const h = Math.max(wantH, info.height); // 源片更高绝不缩小（与 enhanceVideoAI 一致）
  const srcFps = info.fps > 0 ? info.fps : 30;
  const outFps = Math.max(Number(opts.fps) || 30, Math.round(srcFps) || 0);
  const report = (p, note) => { if (opts.onProgress) try { opts.onProgress(p, note); } catch { /* ignore */ } };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-seedvr2-'));
  const framesDir = path.join(work, 'frames'), outDir = path.join(work, 'out');
  fs.mkdirSync(framesDir); fs.mkdirSync(outDir);
  try {
    report(3, '抽帧中…');
    await media._runFfmpegRaw(['-v', 'error', '-y', '-i', inPath, '-vf', 'fps=' + srcFps, media._framePattern(framesDir)]);
    const total = fs.readdirSync(framesDir).filter((f) => f.endsWith('.png')).length;
    if (!total) throw new Error('SeedVR2 超分抽帧失败：没有抽到画面帧');
    if (opts.isCancelled && opts.isCancelled()) throw new Error('已取消');
    report(8, 'SeedVR2 超分中（' + total + ' 帧，' + HEAVY_NOTE + '）…');
    // runner 契约见 seedvr2-bin/README.txt：逐帧 PNG 进、逐帧 PNG 出，同名同数
    await runEngine(found, ['--input-dir', framesDir, '--output-dir', outDir,
      '--target-height', String(h), '--weights', found.weights], opts);
    const done = fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).length;
    if (done !== total) throw new Error('SeedVR2 输出帧数不对（输入 ' + total + ' -> 输出 ' + done + '），未生成成片');
    report(92, '编码合成中（回贴原声）…');
    const args = ['-v', 'error', '-y', '-framerate', String(srcFps), '-i', media._framePattern(outDir), '-i', inPath,
      '-map', '0:v:0'];
    if (info.hasAudio) args.push('-map', '1:a:0');
    args.push('-vf', 'scale=-2:' + h + ':flags=lanczos', '-r', String(outFps),
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p');
    if (info.duration > 0) args.push('-t', info.duration.toFixed(3)); // 不用 -shortest 截画面
    if (info.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k'); else args.push('-an');
    args.push('-movflags', '+faststart', outPath);
    await media._runFfmpegRaw(args);
    report(100, 'SeedVR2 超分完成');
    return { ok: true, engine: 'SeedVR2', fallback: false, path: outPath,
      note: '真 SeedVR2 高质量超分到 ' + h + 'p（crf14 编码、回贴原声）；' + HEAVY_NOTE };
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
module.exports = { findSeedVr2, statusSeedVr2, upscaleSeedVr2, trySeedVr2: upscaleSeedVr2, LICENSE, HEAVY_NOTE, NOT_BUNDLED_NOTE };

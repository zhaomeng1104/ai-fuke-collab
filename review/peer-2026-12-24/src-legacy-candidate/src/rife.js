'use strict';
/* 储备工具：RIFE 补帧到 60（rife-ncnn-vulkan，MIT）。
   仿 sttn.js / local-asr.js 适配层模式：引擎在包内（rife-bin/win/rife-ncnn-vulkan.exe
   + 模型目录 rife-v4.6/flownet.param+flownet.bin）优先用真 RIFE；引擎未随包/不完整时
   回落 ffmpeg minterpolate 补帧，并在返回 note 里明示回落，绝不假装用了 RIFE。
   当前状态：引擎未随包（rife-bin 只有 README），放法见 rife-bin/README.txt。
   环境变量 AI_FUKE_RIFE_BIN 可指向单独下载的引擎根目录（含 win/linux 子目录或直接放文件）。 */
const fs = require('fs'); const path = require('path'); const os = require('os');
const { execFile } = require('child_process');
const media = require('./media');

const LICENSE = 'MIT';
const NOT_BUNDLED_NOTE = 'RIFE 引擎未随包（rife-bin 只有 README），本次回落 ffmpeg minterpolate 补帧，'
  + '效果不如 RIFE（快速运动可能重影/果冻）；把 rife-ncnn-vulkan.exe 和模型目录放进 rife-bin/win 后重启即可用真 RIFE';

function candidateRoots(opts) {
  opts = opts || {};
  const sub = process.platform === 'win32' ? 'win' : 'linux';
  const roots = [];
  const push = (r) => { if (r && !roots.includes(r)) roots.push(r); };
  if (opts.engineRoot) { push(path.join(opts.engineRoot, sub)); push(opts.engineRoot); }
  if (process.env.AI_FUKE_RIFE_BIN) { push(path.join(process.env.AI_FUKE_RIFE_BIN, sub)); push(process.env.AI_FUKE_RIFE_BIN); }
  if (process.resourcesPath) {
    push(path.join(process.resourcesPath, 'rife-bin', sub));
    push(path.join(process.resourcesPath, 'app.asar.unpacked', 'rife-bin', sub));
  }
  push(path.join(__dirname, '..', 'rife-bin', sub));
  return roots;
}
function findModelDir(root) {
  // 模型目录：rife-v4.6 / rife-v4 等含 flownet.param + flownet.bin 的子目录，或 root 本身
  const dirs = [];
  try {
    for (const n of fs.readdirSync(root)) {
      const p = path.join(root, n);
      try { if (fs.statSync(p).isDirectory()) dirs.push(p); } catch { /* ignore */ }
    }
  } catch { /* root 不存在 */ }
  dirs.sort((a, b) => path.basename(b).localeCompare(path.basename(a))); // 版本号大的优先
  for (const d of dirs.concat([root])) {
    if (fs.existsSync(path.join(d, 'flownet.param')) && fs.existsSync(path.join(d, 'flownet.bin'))) return d;
  }
  return null;
}
function locateRife(opts) {
  const exeName = process.platform === 'win32' ? 'rife-ncnn-vulkan.exe' : 'rife-ncnn-vulkan';
  let partial = null;
  for (const root of candidateRoots(opts)) {
    const exe = path.join(root, exeName);
    if (!fs.existsSync(exe)) continue;
    const modelDir = findModelDir(root);
    if (modelDir) return { exe, modelDir, root, missing: [] };
    if (!partial) partial = { exe, modelDir: null, root, missing: ['模型目录（rife-v4.6/flownet.param + flownet.bin）'] };
  }
  return partial; // null = 完全没放引擎
}
function findRife(opts) {
  const loc = locateRife(opts);
  return loc && !loc.missing.length ? loc : null;
}
function statusRife(opts) {
  const loc = locateRife(opts);
  if (loc && !loc.missing.length) {
    return { available: true, engine: 'RIFE', license: LICENSE, bundled: true, exe: loc.exe, modelDir: loc.modelDir,
      note: 'RIFE 引擎已就位（' + loc.root + '），补帧走真 RIFE（需 Vulkan 显卡）' };
  }
  if (loc) {
    return { available: false, engine: null, license: LICENSE, bundled: false,
      note: 'RIFE 引擎不完整：有 exe 但缺' + loc.missing.join('、') + '，视为未随包，回落 ffmpeg 补帧并明示' };
  }
  return { available: false, engine: null, license: LICENSE, bundled: false, note: NOT_BUNDLED_NOTE };
}
function runExe(exe, args, opts) {
  opts = opts || {};
  const timeoutMs = opts.timeoutMs > 0 ? opts.timeoutMs : 60 * 60 * 1000;
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args,
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true, cwd: path.dirname(exe), timeout: timeoutMs, killSignal: 'SIGKILL' },
      (err, stdout, stderr) => {
        clearInterval(timer);
        if (err) reject(new Error(err.killed && !(opts.isCancelled && opts.isCancelled())
          ? 'RIFE 执行超时（超过 ' + Math.round(timeoutMs / 60000) + ' 分钟已强制结束）'
          : 'RIFE 执行失败：' + String(stderr || stdout || err.message).slice(-300)
            + '（多半是显卡不支持 Vulkan 或模型目录不对）'));
        else resolve({ stdout, stderr });
      });
    // 取消要能打断正在跑的一遍，不能只在遍与遍之间检查
    const timer = setInterval(() => {
      if (opts.isCancelled && opts.isCancelled()) { try { child.kill('SIGKILL'); } catch { /* ignore */ } }
    }, 1000);
  });
}
function listPng(dir) {
  return fs.readdirSync(dir).filter((f) => /\.png$/i.test(f)).sort();
}
function renumberPng(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const files = listPng(srcDir);
  files.forEach((f, i) => fs.copyFileSync(path.join(srcDir, f), path.join(dstDir, String(i + 1).padStart(6, '0') + '.png')));
  return files.length;
}
async function encodeFrames(framesDir, effFps, targetFps, inPath, info, outPath) {
  const args = ['-v', 'error', '-y', '-framerate', String(effFps), '-i', media._framePattern(framesDir), '-i', inPath,
    '-map', '0:v:0'];
  if (info.hasAudio) args.push('-map', '1:a:0');
  args.push('-vf', 'fps=' + targetFps, '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p');
  if (info.duration > 0) args.push('-t', info.duration.toFixed(3)); // 不用 -shortest 截画面
  if (info.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k'); else args.push('-an');
  args.push('-movflags', '+faststart', outPath);
  await media._runFfmpegRaw(args);
}
async function fallbackFfmpeg60(inPath, outPath, targetFps, info) {
  const vf = 'minterpolate=fps=' + targetFps + ':mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1';
  const args = ['-v', 'error', '-y', '-i', inPath, '-vf', vf,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p'];
  if (info.hasAudio) args.push('-c:a', 'copy'); else args.push('-an');
  args.push('-movflags', '+faststart', outPath);
  await media._runFfmpegRaw(args);
}
/**
 * 补帧到 targetFps（默认 60）。返回 { ok, engine, fallback, note, path, srcFps, targetFps }。
 * 调用方必须把 note 显示给用户（回落时明示没用上 RIFE）。
 * opts: { targetFps, allowFallback=true, engineRoot, onProgress, isCancelled }
 */
async function interpolateTo60(inPath, outPath, opts) {
  opts = opts || {};
  // 钳到 120：异常帧率（如 100000）会让 minterpolate/RIFE 无限算下去
  const targetFps = Math.min(120, Math.max(1, Math.round(Number(opts.targetFps) || 60)));
  if (!fs.existsSync(inPath)) throw new Error('补帧输入不存在：' + inPath);
  if (media._samePath(inPath, outPath) && targetFps > 0) {
    const probe = await media.probeVideo(inPath);
    if ((probe.fps || 0) < targetFps) throw new Error('补帧的输出路径与原文件相同，已停止以免覆盖原片：' + outPath);
  }
  const info = await media.probeVideo(inPath);
  const srcFps = info.fps > 0 ? info.fps : 30;
  const report = (p, note) => { if (opts.onProgress) try { opts.onProgress(p, note); } catch { /* ignore */ } };
  if (srcFps >= targetFps) {
    if (path.resolve(inPath) !== path.resolve(outPath)) fs.copyFileSync(inPath, outPath);
    return { ok: true, engine: '无（源已≥' + targetFps + '帧）', fallback: false, path: outPath, srcFps, targetFps,
      note: '源视频已是 ' + srcFps + 'fps ≥ ' + targetFps + '，不补帧、原文件直拷（无损）' };
  }
  const found = findRife(opts);
  if (!found) {
    if (opts.allowFallback === false) {
      return { ok: false, available: false, engine: null, fallback: false, path: null, srcFps, targetFps,
        note: statusRife(opts).note + '；已按要求不回落，未生成文件' };
    }
    report(10, 'RIFE 未随包，回落 ffmpeg 补帧到 ' + targetFps + '…');
    await fallbackFfmpeg60(inPath, outPath, targetFps, info);
    report(100, 'ffmpeg 补帧完成（非 RIFE）');
    return { ok: true, engine: 'ffmpeg minterpolate', fallback: true, path: outPath, srcFps, targetFps,
      note: NOT_BUNDLED_NOTE };
  }
  // 真 RIFE：抽帧 -> 每过一遍帧数约翻倍，直到 ≥ targetFps -> 编码到 targetFps + 回贴原声
  const passes = Math.min(3, Math.max(1, Math.ceil(Math.log2(targetFps / srcFps))));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-rife-'));
  try {
    report(3, '抽帧中…');
    let curDir = path.join(work, 'frames0');
    fs.mkdirSync(curDir);
    await media._runFfmpegRaw(['-v', 'error', '-y', '-i', inPath, '-vf', 'fps=' + srcFps, media._framePattern(curDir)]);
    let count = listPng(curDir).length;
    if (!count) throw new Error('RIFE 补帧抽帧失败：没有抽到画面帧');
    for (let pass = 1; pass <= passes; pass++) {
      if (opts.isCancelled && opts.isCancelled()) throw new Error('已取消');
      const rawDir = path.join(work, 'raw' + pass);
      const nextDir = path.join(work, 'frames' + pass);
      fs.mkdirSync(rawDir);
      report(10 + Math.round(70 * (pass - 1) / passes), 'RIFE 补帧第 ' + pass + '/' + passes + ' 遍（' + count + ' 帧）…');
      await runExe(found.exe, ['-i', curDir, '-o', rawDir, '-m', found.modelDir], opts);
      const outCount = renumberPng(rawDir, nextDir);
      if (outCount < count) throw new Error('RIFE 输出帧数异常（输入 ' + count + ' -> 输出 ' + outCount + '），未生成成片');
      count = outCount; curDir = nextDir;
    }
    report(92, '编码合成中（回贴原声）…');
    await encodeFrames(curDir, srcFps * Math.pow(2, passes), targetFps, inPath, info, outPath);
    report(100, 'RIFE 补帧完成');
    return { ok: true, engine: 'RIFE', fallback: false, path: outPath, srcFps, targetFps, passes,
      note: '真 RIFE 补帧 ' + srcFps + '->' + targetFps + 'fps（' + passes + ' 遍，crf14 编码、回贴原声）' };
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
module.exports = { findRife, statusRife, interpolateTo60, tryRife: interpolateTo60, LICENSE, NOT_BUNDLED_NOTE };

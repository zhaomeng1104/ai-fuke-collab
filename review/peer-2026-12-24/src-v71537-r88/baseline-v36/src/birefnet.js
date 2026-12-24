'use strict';
/* 储备工具：BiRefNet 抠图 / 白底图（MIT，可商用；RMBG 权重非商用，不打包、不用）。
   仿 sttn.js / local-asr.js 适配层模式：引擎在包内
   （birefnet-bin/win/python.exe + run_birefnet.py + weights/birefnet.onnx|.pth，或 birefnet.exe + weights/）
   才做真抠图；引擎未随包/不完整时明示不可用并返回 ok:false，不生成文件、不拿原图冒充抠图结果。
   当前状态：引擎未随包（birefnet-bin 只有 README），放法见 birefnet-bin/README.txt。
   环境变量 AI_FUKE_BIREFNET_BIN 可指向单独下载的引擎根目录。 */
const fs = require('fs'); const path = require('path'); const os = require('os');
const { execFile } = require('child_process');
const media = require('./media');

const LICENSE = 'MIT';
const NOT_BUNDLED_NOTE = 'BiRefNet 抠图引擎未随包（birefnet-bin 只有 README），抠图/白底图当前不可用，未生成任何文件；'
  + '把引擎和权重放进 birefnet-bin/win 后重启即可用（RMBG 非商用权重不打包）';

function candidateRoots(opts) {
  opts = opts || {};
  const sub = process.platform === 'win32' ? 'win' : 'linux';
  const roots = [];
  const push = (r) => { if (r && !roots.includes(r)) roots.push(r); };
  if (opts.engineRoot) { push(path.join(opts.engineRoot, sub)); push(opts.engineRoot); }
  if (process.env.AI_FUKE_BIREFNET_BIN) { push(path.join(process.env.AI_FUKE_BIREFNET_BIN, sub)); push(process.env.AI_FUKE_BIREFNET_BIN); }
  if (process.resourcesPath) {
    push(path.join(process.resourcesPath, 'birefnet-bin', sub));
    push(path.join(process.resourcesPath, 'app.asar.unpacked', 'birefnet-bin', sub));
  }
  push(path.join(__dirname, '..', 'birefnet-bin', sub));
  return roots;
}
function findWeights(root) {
  for (const dir of [path.join(root, 'weights'), root]) {
    try {
      for (const n of fs.readdirSync(dir)) {
        if (/birefnet.*\.(onnx|pth)$/i.test(n)) {
          const p = path.join(dir, n);
          try { if (fs.statSync(p).isFile() && fs.statSync(p).size > 0) return p; } catch { /* ignore */ }
        }
      }
    } catch { /* 目录不存在 */ }
  }
  return null;
}
function locateBiRefNet(opts) {
  const pyName = process.platform === 'win32' ? 'python.exe' : 'python3';
  const exeName = process.platform === 'win32' ? 'birefnet.exe' : 'birefnet';
  let partial = null;
  for (const root of candidateRoots(opts)) {
    const py = path.join(root, pyName), runner = path.join(root, 'run_birefnet.py'), exe = path.join(root, exeName);
    const weights = findWeights(root);
    if (fs.existsSync(py) && fs.existsSync(runner)) {
      if (weights) return { kind: 'python', exe: py, runner, weights, root, missing: [] };
      if (!partial) partial = { kind: 'python', exe: py, runner, weights: null, root, missing: ['权重 weights/birefnet.onnx 或 birefnet.pth'] };
    } else if (fs.existsSync(exe)) {
      if (weights) return { kind: 'exe', exe, runner: null, weights, root, missing: [] };
      if (!partial) partial = { kind: 'exe', exe, runner: null, weights: null, root, missing: ['权重 weights/birefnet.onnx 或 birefnet.pth'] };
    } else if (fs.existsSync(runner) && !partial) {
      partial = { kind: 'python', exe: null, runner, weights, root, missing: ['嵌入式 ' + pyName] };
    }
  }
  return partial;
}
function findBiRefNet(opts) {
  const loc = locateBiRefNet(opts);
  return loc && !loc.missing.length ? loc : null;
}
function statusBiRefNet(opts) {
  const loc = locateBiRefNet(opts);
  if (loc && !loc.missing.length) {
    return { available: true, engine: 'BiRefNet', license: LICENSE, bundled: true, root: loc.root, weights: loc.weights,
      note: 'BiRefNet 引擎已就位（' + loc.root + '），可抠图/出白底图' };
  }
  if (loc) {
    return { available: false, engine: null, license: LICENSE, bundled: false,
      note: 'BiRefNet 引擎不完整：缺' + loc.missing.join('、') + '，抠图不可用，未生成文件' };
  }
  return { available: false, engine: null, license: LICENSE, bundled: false, note: NOT_BUNDLED_NOTE };
}
function runEngine(found, args, opts) {
  const timeoutMs = (opts && opts.timeoutMs > 0) ? opts.timeoutMs : 10 * 60 * 1000;
  return new Promise((resolve, reject) => {
    const full = (found.kind === 'python' ? [found.runner] : []).concat(args);
    const env = { ...process.env, PYTHONUTF8: '1' };
    execFile(found.exe, full,
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true, cwd: found.root, env, timeout: timeoutMs, killSignal: 'SIGKILL' },
      (err, stdout, stderr) => {
        if (err) reject(new Error(err.killed
          ? 'BiRefNet 执行超时（超过 ' + Math.round(timeoutMs / 60000) + ' 分钟已强制结束）'
          : 'BiRefNet 执行失败：' + String(stderr || stdout || err.message).slice(-300)));
        else resolve({ stdout, stderr });
      });
  });
}
/**
 * 抠图：background 'transparent'（透明 PNG）或 'white'（白底图，适配层用 ffmpeg 合成白底）。
 * 引擎缺失返回 { ok:false, available:false, engine:null, note } 且不生成 outPath；
 * 调用方必须把 note 显示给用户。opts: { background, engineRoot }
 */
async function removeBackground(inPath, outPath, opts) {
  opts = opts || {};
  const background = opts.background || 'transparent';
  if (background !== 'transparent' && background !== 'white') {
    throw new Error('抠图背景只支持 transparent（透明）或 white（白底），收到：' + background);
  }
  if (!fs.existsSync(inPath)) throw new Error('抠图输入不存在：' + inPath);
  if (media._samePath(inPath, outPath)) throw new Error('抠图的输出路径与原图相同，已停止以免覆盖原图：' + outPath);
  const found = findBiRefNet(opts);
  if (!found) {
    return { ok: false, available: false, engine: null, fallback: false, path: null, background,
      note: statusBiRefNet(opts).note };
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-birefnet-'));
  const cutPng = path.join(work, 'cut.png');
  try {
    // runner 契约见 birefnet-bin/README.txt：输入图 -> 透明底 PNG
    await runEngine(found, ['--input', inPath, '--output', cutPng, '--weights', found.weights], opts);
    if (!fs.existsSync(cutPng) || !fs.statSync(cutPng).size) {
      throw new Error('BiRefNet 无输出文件，未生成抠图结果');
    }
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    if (background === 'transparent') {
      fs.copyFileSync(cutPng, outPath);
    } else {
      const info = await media.probeVideo(cutPng);
      if (!info.width || !info.height) throw new Error('读不到抠图结果尺寸，无法合成白底图');
      await media._runFfmpegRaw(['-v', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=white:s=' + info.width + 'x' + info.height,
        '-i', cutPng, '-filter_complex', '[0:v][1:v]overlay=0:0,format=rgb24',
        '-update', '1', '-frames:v', '1', outPath]);
    }
    return { ok: true, available: true, engine: 'BiRefNet', fallback: false, path: outPath, background,
      note: '真 BiRefNet 抠图完成（' + (background === 'white' ? '白底图' : '透明底 PNG') + '）' };
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
module.exports = { findBiRefNet, statusBiRefNet, removeBackground, tryBiRefNet: removeBackground, LICENSE, NOT_BUNDLED_NOTE };

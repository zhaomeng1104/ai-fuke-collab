'use strict';
/* 去字幕 STTN 引擎适配：随包 sttn-bin/win（嵌入式 Python + VideoWipe/STTN ONNX，
   DirectML GPU 优先、CPU 兜底，输出 crf14）。引擎不在包内时返回 null，
   调用方回落本机逐帧补画并明示，不假装 STTN。ProPainter 非商用权重不打包。 */
const fs = require('fs'); const path = require('path'); const { execFile } = require('child_process');
const media = require('./media'); // media 只在函数内懒加载本模块，无循环依赖

function sttnRoots() {
  const sub = process.platform === 'win32' ? 'win' : 'linux';
  const roots = [];
  if (process.resourcesPath) {
    roots.push(path.join(process.resourcesPath, 'sttn-bin', sub));
    roots.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'sttn-bin', sub));
  }
  roots.push(path.join(__dirname, '..', 'sttn-bin', sub));
  return roots;
}
function findSttn() {
  for (const root of sttnRoots()) {
    const py = path.join(root, process.platform === 'win32' ? 'python.exe' : 'python3');
    if (fs.existsSync(py) && fs.existsSync(path.join(root, 'run_sttn.py'))
      && fs.existsSync(path.join(root, 'weights', 'sttn_transformer.onnx.data'))) return root;
    for (const n of ['videowipe.exe', 'sttn.exe', 'videowipe', 'sttn']) {
      const p = path.join(root, n); if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
function ffmpegDir() {
  const sub = process.platform === 'win32' ? 'win' : 'linux';
  const cands = [];
  if (process.resourcesPath) cands.push(path.join(process.resourcesPath, 'ffmpeg-bin', sub));
  cands.push(path.join(__dirname, '..', 'ffmpeg-bin', sub));
  return cands.find((d) => fs.existsSync(d)) || null;
}
function runSttn(root, inPath, outPath, mode, opts) {
  const timeoutMs = (opts && opts.timeoutMs > 0) ? opts.timeoutMs : 30 * 60 * 1000;
  return new Promise((resolve, reject) => {
    const outDir = outPath + '.sttn-out-' + process.pid + '-' + Date.now();
    fs.mkdirSync(outDir, { recursive: true });
    const isDir = fs.existsSync(path.join(root, 'run_sttn.py'));
    const exe = isDir ? path.join(root, process.platform === 'win32' ? 'python.exe' : 'python3') : root;
    const args = (isDir ? [path.join(root, 'run_sttn.py')] : [])
      .concat(['clean', inPath, '-o', outDir, '--target', mode === 'watermark' ? 'watermark' : 'subtitle', '--ocr', 'off', '--model', 'sttn', '-g', '15', '--detect-mode', 'fast']);
    const env = { ...process.env, PYTHONUTF8: '1' };
    if (isDir) {
      env.VIDEOWIPE_WEIGHTS_DIR = path.join(root, 'weights');
      env.VIDEOWIPE_JOBS_DIR = path.join(outDir, 'jobs');
    }
    const ff = ffmpegDir();
    if (ff) env.PATH = ff + path.delimiter + (env.PATH || '');
    execFile(exe, args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true, env, timeout: timeoutMs, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
      try {
        if (err) {
          try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
          return reject(new Error('STTN 执行失败：' + String(stderr || err.message).slice(-300)));
        }
        const cand = fs.readdirSync(outDir).filter((f) => /\.mp4$/i.test(f))
          .map((f) => ({ f, t: fs.statSync(path.join(outDir, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0];
        if (!cand) {
          try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
          return reject(new Error('STTN 无输出文件：' + String(stdout || '').slice(-200)));
        }
        resolve(path.join(outDir, cand.f));
      } catch (e) { reject(e); }
      // outDir 由 trySttn 在校验/拷贝完成后清理（校验前不能删输出）
    });
  });
}
async function trySttn(inPath, outPath, mode, opts) {
  const root = findSttn();
  if (!root) return null;
  if (media._samePath(inPath, outPath)) throw new Error('去字幕/水印的输出路径与原文件相同，已停止以免覆盖原片：' + outPath);
  const produced = await runSttn(root, inPath, outPath, mode, opts);
  const outDir = path.dirname(produced);
  try {
    /* 引擎输出必须校验再交付：降分辨率/截时长直接抛错，调用方回落本机
       补画；音轨被引擎丢掉时回贴原声（画面 copy 不重编）。此前引擎
       输出什么就交付什么，降档+无声也报成功。 */
    const src = await media.probeVideo(inPath);
    const got = await media.probeVideo(produced);
    if (!got.width || !got.height || !got.duration) throw new Error('STTN 输出不是有效视频，已回落本机补画');
    if (src.width && (got.width < src.width || got.height < src.height)) {
      throw new Error('STTN 输出分辨率被降档 ' + src.width + 'x' + src.height + ' → '
        + got.width + 'x' + got.height + '，已回落本机补画');
    }
    if (src.duration > 0 && Math.abs(got.duration - src.duration) > Math.max(0.6, src.duration * 0.1)) {
      throw new Error('STTN 输出时长异常 ' + src.duration.toFixed(2) + 's → ' + got.duration.toFixed(2) + 's，已回落本机补画');
    }
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    if (src.hasAudio && !got.hasAudio) {
      const muxed = path.join(outDir, 'muxed.mp4');
      const r = await media.muxOriginalAudio(produced, inPath, muxed);
      if (!r) throw new Error('STTN 输出丢音轨且回贴原声失败，已回落本机补画');
      fs.copyFileSync(muxed, outPath);
    } else {
      fs.copyFileSync(produced, outPath);
    }
    return { engine: 'STTN', path: outPath };
  } finally {
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
module.exports = { findSttn, trySttn };

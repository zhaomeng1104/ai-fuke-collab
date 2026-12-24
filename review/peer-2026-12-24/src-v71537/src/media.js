/**
 * AI 批量复刻 — 本地媒体处理（打包的 ffmpeg.exe）
 * 用途：探时长、抽帧（首帧参考）、解码音频做能量谷分析、
 * 能量谷裁切、0.12s 交叉溶解装配。
 * 规则来自 skill（trim_assemble.py / SKILL.md §8）：
 *  - 能量谷：-28 dBFS、50ms 窗；头部静音连画面一起裁（<0.25s 不裁），尾部留 0.10s 缓冲
 *  - 全程 1.0 倍速，不变速（变速会破口型）
 *  - 接缝 0.12s xfade + acrossfade，不超过 0.25s
 */
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const { resolveUpscaleConfig, upscaleArgs } = require('./upscale-config');

function resolveFfmpeg() {
  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const sub = process.platform === 'win32' ? 'win' : 'linux';
  const candidates = [];
  // 打包后优先：app.asar.unpacked/ffmpeg-bin/win/（asar 里的 exe 无法直接执行，必须解包）
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'ffmpeg-bin', sub, exeName));
    candidates.push(path.join(process.resourcesPath, 'ffmpeg-bin', sub, exeName));
  }
  // 开发环境：项目内 ffmpeg-bin
  candidates.push(path.join(__dirname, '..', 'ffmpeg-bin', sub, exeName));
  candidates.push('ffmpeg');
  for (const c of candidates) {
    if (c === 'ffmpeg') return c;
    if (fs.existsSync(c)) return c;
  }
  return 'ffmpeg';
}

/* ffmpeg 绝不无限挂：默认 60 分钟超时强杀（长片 crf14 编码足够），
   opts.timeoutMs 可覆盖（0=不设超时，仅测试/特殊调用）。此前无超时，
   ffmpeg 卡死=任务永久「生成中」。错误信息取 stderr 尾部（头部是
   version 横幅，取头部等于没给原因）。 */
const FFMPEG_TIMEOUT_MS = 60 * 60 * 1000;
function ffmpegArgValue(args, flag) {
  const i = (args || []).indexOf(flag);
  return i >= 0 && args[i + 1] ? String(args[i + 1]) : '';
}
function ffmpegFailure(err, stderr, ff, args, timeoutMs, stage) {
  const tail = String(stderr || '').trim().slice(-500);
  const spawnFailed = !!(err && (err.syscall || (typeof err.code === 'string' && err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')));
  const timedOut = !!(err && err.killed && timeoutMs > 0);
  const input = ffmpegArgValue(args, '-i');
  const output = args && args.length ? String(args[args.length - 1]) : '';
  let msg;
  if (timedOut) {
    msg = '本机处理超时（ffmpeg 超过 ' + Math.round(timeoutMs / 1000) + ' 秒已强制结束）。请缩短视频后重试，或改选「快速放大」。';
  } else if (spawnFailed) {
    msg = '本机 ffmpeg 启动失败（阶段：' + (stage || '启动 ffmpeg') + '；错误码 ' + (err.code || '未知') + '）。'
      + '客户端自带 ffmpeg.exe 可能缺失、被杀毒软件拦截，或安装不完整；请把客户端加入杀毒白名单后重试，仍失败请重新安装完整版。'
      + 'ffmpeg 路径：' + ff + (tail ? '。详情：' + tail : '');
  } else if (tail) {
    msg = '本机 ffmpeg 处理失败（阶段：' + (stage || '执行 ffmpeg') + '；退出码 ' + (err && err.code !== undefined ? err.code : '未知')
      + (err && err.signal ? '；信号 ' + err.signal : '') + '）。详情：' + tail;
  } else {
    msg = '本机 ffmpeg 处理失败（阶段：' + (stage || '执行 ffmpeg') + '；退出码 ' + (err && err.code !== undefined ? err.code : '未知')
      + (err && err.signal ? '；信号 ' + err.signal : '') + '；ffmpeg 没有返回错误详情）。'
      + '常见原因：输出文件正被播放器占用、保存文件夹无写入权限、源文件被移走，或杀毒软件拦截了客户端子进程。'
      + '请关闭占用源/输出文件的程序，换一个可写文件夹，并把客户端加入杀毒白名单后重试。'
      + (input ? '源文件：' + path.basename(input) + '。' : '')
      + (output && output !== '-' && output !== input ? '输出文件：' + path.basename(output) + '。' : '')
      + 'ffmpeg 路径：' + ff;
  }
  const e = new Error(msg);
  e.stage = timedOut ? 'ffmpeg-timeout' : (spawnFailed ? 'ffmpeg-spawn' : 'ffmpeg-exit');
  e.code = err && err.code; e.signal = err && err.signal; e.stderrTail = tail; e.ffmpegPath = ff;
  return e;
}
function runFfmpeg(args, opts) {
  const o = opts || {};
  const timeoutMs = (o.timeoutMs !== undefined && o.timeoutMs !== null && isFinite(Number(o.timeoutMs)))
    ? Number(o.timeoutMs) : FFMPEG_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const ff = resolveFfmpeg();
    const execOpts = { maxBuffer: 64 * 1024 * 1024, windowsHide: true };
    if (timeoutMs > 0) { execOpts.timeout = timeoutMs; execOpts.killSignal = 'SIGKILL'; }
    const child = execFile(ff, args, execOpts, (err, stdout, stderr) => {
      if (err) {
        const failure = ffmpegFailure(err, stderr, ff, args, timeoutMs, o.stage);
        // allowFail 只容忍 ffmpeg 正常启动后以非零码退出（例如 -i 探查无输出文件）；
        // 启动失败/超时不能吞掉，否则上层会误报成“读不到分辨率”。
        if (!o.allowFail || failure.stage !== 'ffmpeg-exit') { reject(failure); return; }
      }
      resolve({ stdout, stderr, ffmpegPath: ff, exitCode: err ? err.code : 0, signal: err ? (err.signal || null) : null });
    });
    if (child.stdin) child.stdin.on('error', () => {});
  });
}

function runFfmpegStream(args, opts) {
  // 返回 stdout 原始字节（用于解码 PCM）；带超时与内存上限，超大文件不爆内存
  const o = opts || {};
  const timeoutMs = (o.timeoutMs !== undefined && o.timeoutMs !== null && isFinite(Number(o.timeoutMs)))
    ? Number(o.timeoutMs) : 30 * 60 * 1000;
  const maxBytes = o.maxBytes > 0 ? o.maxBytes : 256 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const ff = resolveFfmpeg();
    const child = spawn(ff, args, { windowsHide: true });
    const chunks = [];
    let total = 0, errText = '', settled = false;
    const fail = (e) => { if (!settled) { settled = true; clearTimeout(timer); reject(e); } };
    const timer = timeoutMs > 0 ? setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      fail(new Error('ffmpeg 解码超时（超过 ' + Math.round(timeoutMs / 1000) + ' 秒已强制结束）'));
    }, timeoutMs) : null;
    child.stdout.on('data', (d) => {
      total += d.length;
      if (total > maxBytes) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        fail(new Error('音频数据过大（超过 ' + Math.round(maxBytes / 1024 / 1024) + 'MB 上限），已停止解码'));
        return;
      }
      chunks.push(d);
    });
    child.stderr.on('data', (d) => { errText = (errText + d.toString()).slice(-4000); });
    child.on('error', (e) => fail(ffmpegFailure(e, errText, ff, args, 0, '启动 ffmpeg 解码')));
    child.on('close', (code) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (code !== 0) reject(ffmpegFailure({ code }, errText, ff, args, 0, 'ffmpeg 解码'));
      else resolve(Buffer.concat(chunks));
    });
  });
}

/* 帧序列输出路径：目录名含 %（如用户文件夹「100%成片」）时，image2
   muxer 会把 % 当序列占位符，抽帧直接失败/写错名。目录部分的 %
   必须写成 %% 转义，只有末尾 %06d.png 是真占位符。 */
function framePattern(dir) {
  return path.join(dir, '%06d.png').replace(/%(?!\d+d\.png$)/g, '%%');
}
/* 输入=输出同路径：ffmpeg 会拒绝或截断原片。编码类操作直接抛中文错；
   纯复制类由调用方先判 samePath 跳过复制（真无损原地保留）。 */
function samePath(a, b) {
  if (!a || !b) return false;
  const ra = path.resolve(String(a)), rb = path.resolve(String(b));
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}
function assertDistinct(inPath, outPath, what) {
  if (samePath(inPath, outPath)) {
    throw new Error((what || '处理') + '的输出路径与原文件相同，已停止以免覆盖原片：' + outPath);
  }
}

async function ffmpegExists() {
  const ff = resolveFfmpeg();
  if (ff === 'ffmpeg') {
    try { await runFfmpeg(['-version']); return true; } catch { return false; }
  }
  return fs.existsSync(ff);
}

/** 用 ffmpeg -i 解析 Duration（不依赖 ffprobe，打包只带 ffmpeg.exe） */
async function probeDuration(filePath) {
  const info = await probeVideo(filePath);
  if (!info.duration) throw new Error(info.error || ('读不到视频时长（文件可能损坏或不是视频）：' + path.basename(filePath)));
  return info.duration;
}

function parseProbeStderr(stderr) {
  const text = String(stderr || '');
  const durM = text.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  const streams = [];
  for (const line of text.split(/\r?\n/)) {
    if (!/Stream #\d+:\d+.*Video:/.test(line)) continue;
    const dim = line.match(/,\s(\d+)x(\d+)(?:[,\s]|$)/);
    if (!dim) continue;
    const fpsM = line.match(/,\s([\d.]+)\s+fps/);
    streams.push({
      width: parseInt(dim[1], 10), height: parseInt(dim[2], 10),
      fps: fpsM ? parseFloat(fpsM[1]) : 0,
      attachedPic: /attached pic/i.test(line),
    });
  }
  const real = streams.filter((v) => !v.attachedPic);
  const chosen = (real.length ? real : streams).sort((a, b) => (b.width * b.height) - (a.width * a.height))[0] || null;
  let width = chosen ? chosen.width : 0;
  let height = chosen ? chosen.height : 0;
  const rotateM = text.match(/rotate\s*:\s*(-?\d+)/i);
  if (rotateM && Math.abs(parseInt(rotateM[1], 10)) % 180 === 90) { const t = width; width = height; height = t; }
  const duration = durM ? parseInt(durM[1], 10) * 3600 + parseInt(durM[2], 10) * 60 + parseFloat(durM[3]) : 0;
  const fps = chosen ? chosen.fps : 0;
  const streamBr = text.match(/Video:[^\n]*?,\s(\d+)\s+kb\/s/);
  const contBr = text.match(/bitrate:\s*(\d+)\s+kb\/s/);
  const bitrateKbps = streamBr ? parseInt(streamBr[1], 10) : (contBr ? parseInt(contBr[1], 10) : 0);
  return {
    duration, width, height, fps, bitrateKbps,
    frameCount: (duration > 0 && fps > 0) ? Math.round(duration * fps) : 0,
    frameCountEstimated: true,
    hasAudio: /Stream #\d+:\d+.*Audio:/.test(text),
  };
}

function quoteCmdArg(a) { return '"' + String(a).replace(/"/g, '\\"') + '"'; }
function probeDiagnostic(filePath, ff, extra) {
  let readable = false, size = null;
  try { fs.accessSync(filePath, fs.constants.R_OK); readable = true; } catch {}
  try { size = fs.statSync(filePath).size; } catch {}
  return {
    ffmpegPath: ff, exitCode: extra && extra.exitCode !== undefined ? extra.exitCode : null,
    signal: extra && extra.signal ? extra.signal : null,
    fileReadable: readable, fileSize: size,
    manualCommand: quoteCmdArg(ff) + ' -i ' + quoteCmdArg(filePath),
  };
}
function diagText(d) {
  return '诊断：ffmpeg 路径 ' + d.ffmpegPath + '；退出码 ' + (d.exitCode === null ? '未知' : d.exitCode)
    + '；信号 ' + (d.signal || '无') + '；源文件可读 ' + (d.fileReadable ? '是' : '否')
    + '；源文件大小 ' + (d.fileSize === null ? '未知' : d.fileSize + ' 字节')
    + '。手动同命令对比（在命令行粘贴运行，看是否同样失败）：' + d.manualCommand;
}
async function probeVideo(filePath) {
  const base = { duration: 0, width: 0, height: 0, fps: 0, bitrateKbps: 0, frameCount: 0, frameCountEstimated: true, hasAudio: false, ok: false, stage: '', error: '', stderrTail: '', ffmpegPath: resolveFfmpeg(), exitCode: null, signal: null, fileReadable: false, fileSize: null, manualCommand: '', diagnostic: null };
  const withDiag = (obj, extra) => {
    const d = probeDiagnostic(filePath, obj.ffmpegPath || base.ffmpegPath, extra || obj);
    return { ...obj, ...d, diagnostic: d };
  };
  if (!filePath || !fs.existsSync(filePath)) {
    const r = withDiag({ ...base, stage: 'source-missing' });
    r.error = '源视频不存在或已被移走，无法继续本机处理：' + path.basename(String(filePath || '')) + '。请重新选择源视频。' + diagText(r.diagnostic);
    return r;
  }
  try { fs.accessSync(filePath, fs.constants.R_OK); } catch (e) {
    const r = withDiag({ ...base, stage: 'source-unreadable', exitCode: e.code || null });
    r.error = '源视频无法读取（阶段：读取源文件；错误码 ' + (e.code || '未知') + '）：' + path.basename(filePath) + '。请确认文件未被占用/加密，并换到本地可读文件夹后重试。' + diagText(r.diagnostic);
    return r;
  }
  try {
    const { stderr, ffmpegPath, exitCode, signal } = await runFfmpeg(['-i', filePath], { allowFail: true, stage: '探查源视频' });
    const info = parseProbeStderr(stderr);
    const tail = String(stderr || '').trim().slice(-500);
    if (!info.width || !info.height) {
      const r = withDiag({ ...base, ...info, ok: false, stage: 'probe-parse', ffmpegPath, stderrTail: tail, exitCode, signal });
      r.error = '本机 ffmpeg 已启动，但没有从源视频里解析到画面流/分辨率（阶段：探查源视频）：' + path.basename(filePath)
        + '。这不是显卡/Vulkan 阶段；请确认文件是完整视频而非损坏文件/纯音频，换一条视频验证。'
        + (tail ? ' ffmpeg 详情：' + tail + '。' : ' ffmpeg 没有返回详情，请把客户端加入杀毒白名单后重试。')
        + diagText(r.diagnostic);
      return r;
    }
    return withDiag({ ...base, ...info, ok: true, stage: 'probe-ok', ffmpegPath, stderrTail: tail, exitCode, signal });
  } catch (e) {
    const r = withDiag({ ...base, stage: e.stage || 'probe-failed', stderrTail: e.stderrTail || '', ffmpegPath: e.ffmpegPath || base.ffmpegPath, exitCode: e.code !== undefined ? e.code : null, signal: e.signal || null });
    r.error = (e.message || String(e)) + '。' + diagText(r.diagnostic);
    return r;
  }
}

function probeFailure(info, action) {
  const detail = info && info.error ? info.error : '本机 ffmpeg 探查源视频失败。';
  return new Error((action || '本机处理') + '未开始：' + detail);
}

/** 抽一帧（jpg），atSec 为 null 时取末帧前 0.3s
 * 2026-12-09 v7.4 验证发现：-sseof -0.06 在 Wan 成片上会失败——视频流恰好
 * 整秒结束（如 7.000s）而容器略长（7.035s，音频尾），seek 目标（容器-0.06）
 * 落到末帧时间戳之后，无帧可抽，ffmpeg 报错退出，pipeline.run 直接崩掉
 * （v7.4 验证 1 第 3 段生成完后就崩在这里）。改成 -0.3：目标仍在末尾附近
 * （连续帧只要末尾附近一帧即可），留足余量，不再踩到末帧之后。 */
async function extractFrame(videoPath, outPath, atSec) {
  assertDistinct(videoPath, outPath, '抽帧');
  const args = ['-v', 'error'];
  if (atSec === null || atSec === undefined) args.push('-sseof', '-0.3');
  else {
    const at = Number(atSec);
    if (!isFinite(at) || at < 0) throw new Error('抽帧时间不合法：' + atSec);
    args.push('-ss', String(at));
  }
  args.push('-i', videoPath, '-map', '0:v:0', '-update', '1', '-frames:v', '1', '-y', outPath);
  // 先删旧图：抽帧失败时不能让调用方读到上一轮的残留帧冒充本帧
  try { fs.unlinkSync(outPath); } catch { /* ignore */ }
  await runFfmpeg(args);
  if (!fs.existsSync(outPath) || !fs.statSync(outPath).size) {
    throw new Error('抽帧失败：' + atSec + ' 秒处没有画面帧（可能超出视频时长）');
  }
  return outPath;
}

/**
 * 尾帧接力：抽视频最后一帧为 PNG（无损，下一段首帧锚点用）。
 * 抽法：-sseof -2 只解码末尾 2 秒 + -update 1 逐帧覆盖同一文件，
 * 写完剩下的就是真最后一帧。不能用 -sseof -0.3 -frames:v 1：
 * 那取的是末尾前 0.3 秒附近的第一帧，且音频尾比视频流长时
 * seek 目标落到末帧之后直接报错/无帧（2026-12-18 实测：
 * 视频 2.5 秒+音频尾到 3.0 秒，旧抽法失败，新抽法拿到真尾帧）。
 * 兜底链：sseof -2 → sseof -5 → 全片解码覆盖（段长 ≤30 秒，
 * 全解码也可接受）；每档校验 PNG 魔数+非空才算成功。
 * outPath 非 .png 时自动改后缀，返回实际路径。失败抛错，
 * 调用方（pipeline.takeLastFrame）捕获后不阻断生成。
 */
async function extractTailFrame(videoPath, outPath) {
  let out = String(outPath || '');
  if (!/\.png$/i.test(out)) out = out.replace(/\.[^.\\/]*$/, '') + '.png';
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const attempts = [['-sseof', '-2'], ['-sseof', '-5'], []];
  let lastErr = null;
  for (const seek of attempts) {
    try {
      try { fs.unlinkSync(out); } catch { /* ignore */ }
      await runFfmpeg(['-v', 'error', ...seek, '-i', videoPath,
        '-map', '0:v:0', '-update', '1', '-c:v', 'png', '-y', out]);
      const buf = fs.readFileSync(out);
      const isPng = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      if (isPng) return out;
      lastErr = new Error('尾帧文件不是有效 PNG（' + buf.length + ' 字节）');
    } catch (e) { lastErr = e; }
  }
  throw new Error('抽尾帧失败：' + String((lastErr && lastErr.message) || lastErr).slice(0, 200));
}

/**
 * 抽音频供语音转写（视频反推 ASR 用）：16kHz 单声道 WAV。
 * 只抽音轨、不动画面；300 秒视频约 9.6MB，在转写接口单文件限额内。
 */
async function extractAudio(videoPath, outPath) {
  assertDistinct(videoPath, outPath, '抽音频');
  await runFfmpeg(['-v', 'error', '-y', '-i', videoPath, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outPath]);
  return outPath;
}

/** 按镜切一段音频供本地 ASR 逐镜转写（v7.15.35）：窗口由
   reverse.planShotAudio 给（切点前重叠0.25秒），16k单声道WAV同整段口径。 */
async function extractAudioSegment(videoPath, outPath, startSec, endSec) {
  assertDistinct(videoPath, outPath, '按镜抽音频');
  const start = Math.max(0, Number(startSec) || 0);
  const end = Number(endSec) || 0;
  if (!(end > start)) throw new Error('按镜抽音频窗口不对：' + start + '-' + end + ' 秒');
  await runFfmpeg(['-v', 'error', '-y', '-ss', start.toFixed(3), '-to', end.toFixed(3),
    '-i', videoPath, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outPath]);
  return outPath;
}

/**
 * 压高光（skill §9 实测）：参考图高光像素亮度接近 240 时，H3 会读成“亮”、
 * 一路往亮里画，人脸发油。先把 168 以上的高光压掉（lutyuv），再轻微降饱和、
 * 提对比、加一点噪点，得到哑光基准图再当 <Picture 1> 用。
 * 只处理参考图，不动原视频和成片。
 */
async function pressHighlights(inPath, outPath) {
  assertDistinct(inPath, outPath, '压高光');
  // -update 1：输出名含 %03d 之类时也写到指定文件名，不写成序列图
  await runFfmpeg(['-v', 'error', '-y', '-i', inPath, '-vf',
    "lutyuv=y='if(gt(val,168),168+(val-168)*0.45,val)',eq=saturation=0.92:contrast=1.04,noise=alls=6:allf=t+u",
    '-update', '1', '-frames:v', '1', outPath]);
  return outPath;
}

/** 从原片指定时间抽一帧并做产品中心裁剪（碗/产品通常在画面中下部） */
async function extractProductCrop(videoPath, outPath, atSec) {
  assertDistinct(videoPath, outPath, '抽产品图');
  const tmp = outPath + '.full.jpg';
  try {
    await extractFrame(videoPath, tmp, atSec);
    // 中心偏下裁 80% 宽 × 62% 高：保留碗和产品，去掉顶部路人/招牌干扰
    await runFfmpeg(['-v', 'error', '-y', '-i', tmp, '-vf',
      'crop=iw*0.8:ih*0.62:(iw-ow)/2:ih*0.30', '-update', '1', '-frames:v', '1', outPath]);
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
  return outPath;
}

/** 取一帧的平均 RGB（缩到 64x36 后算均值），用于原片帧 vs 生成帧的场景漂移比对 */

/** 取一帧的 8×8×8 颜色直方图（归一化），用于场景比对 */









const SR = 16000;
const THR_DB = -28.0;

function windowDb(samples, start, len) {
  let sum = 0;
  for (let i = start; i < start + len && i < samples.length; i++) sum += samples[i] * samples[i];
  const n = Math.min(len, samples.length - start);
  if (n <= 0) return -120;
  return 20 * Math.log10(Math.sqrt(sum / n) + 1e-12);
}

/** 解码音频为 16k 单声道 float32，返回 Float32Array */
async function decodeAudio(filePath) {
  const buf = await runFfmpegStream(['-v', 'error', '-i', filePath, '-vn', '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-']);
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));
}

/** 能量谷：返回 {head, end, duration}（秒），与 skill trim_assemble.py 同口径 */
function speechBounds(samples) {
  const w = Math.floor(SR * 0.05);
  const n = Math.floor(samples.length / w);
  const r = [];
  for (let i = 0; i < n; i++) r.push(windowDb(samples, i * w, w));
  let first = -1, last = -1;
  for (let i = 0; i < n; i++) { if (r[i] > THR_DB) { first = i; break; } }
  for (let i = n - 1; i >= 0; i--) { if (r[i] > THR_DB) { last = i; break; } }
  const dur = samples.length / SR;
  return {
    head: first < 0 ? 0 : (first * w) / SR,
    end: last < 0 ? dur : Math.min(dur, ((last + 1) * w) / SR),
    duration: dur,
  };
}


/** 能量谷裁切计划（只分析音频、不编码）：返回 {head,end,duration,needsTrim}。
 * needsTrim=false 时调用方必须直接复制原文件（真无损），不许重编码。 */
async function planTrim(srcPath, overrideEnd) {
  const samples = await decodeAudio(srcPath).catch(() => null);
  const info = await probeVideo(srcPath);
  if (!samples || !samples.length) {
    // 无音轨/解不出音频：不裁，保留原文件
    return { head: 0, end: info.duration, duration: info.duration, needsTrim: false, info };
  }
  const b = speechBounds(samples);
  let head = b.head < 0.25 ? 0 : b.head;
  let end = overrideEnd !== undefined && overrideEnd !== null ? Number(overrideEnd) : b.end + 0.10;
  if (overrideEnd !== undefined && overrideEnd !== null) head = 0;
  end = Math.min(b.duration, end);
  if (end - head < 0.5) { head = 0; end = b.duration; }
  const needsTrim = !(head <= 0.01 && end >= b.duration - 0.05);
  return { head: needsTrim ? head : 0, end: needsTrim ? end : b.duration, duration: b.duration, needsTrim, info };
}

/** 能量谷裁切：头部静音（<0.25s 不裁）+ 尾部留 0.10s 缓冲；override 可精确指定结束秒。
 * 不需要裁时直接复制原文件（真无损）；需要裁时一次 crf14 编码、原分辨率原帧率。 */
async function trimTake(srcPath, outPath, overrideEnd) {
  const plan = await planTrim(srcPath, overrideEnd);
  if (!plan.needsTrim) {
    if (!samePath(srcPath, outPath)) fs.copyFileSync(srcPath, outPath);
    return { head: 0, end: plan.duration, duration: plan.info.duration, outPath, copied: true, encodes: 0 };
  }
  assertDistinct(srcPath, outPath, '裁切');
  const args = ['-v', 'error', '-y', '-ss', plan.head.toFixed(3), '-i', srcPath, '-t', (plan.end - plan.head).toFixed(3),
    '-map', '0:v:0'];
  if (plan.info.hasAudio) args.push('-map', '0:a:0');
  args.push('-c:v', 'libx264', '-crf', '14', '-preset', 'medium', '-pix_fmt', 'yuv420p');
  if (plan.info.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000'); else args.push('-an');
  args.push('-movflags', '+faststart', outPath);
  await runFfmpeg(args);
  const info = await probeVideo(outPath);
  return { head: plan.head, end: plan.end, duration: info.duration, outPath, copied: false, encodes: 1 };
}

/** 按目标时长裁切成品尾部（MiniMax 分段补齐的修正，见 pipeline.trimAndAssemble）：
 *  只在超出 >0.25 秒时动手。注意：新链路在 assemblePlanned 里一次编码内
 *  完成裁尾，不再单独调用本函数叠加第二次编码；保留给旧调用/单测。 */
async function trimToDuration(srcPath, outPath, targetSec) {
  const info = await probeVideo(srcPath);
  const over = info.duration - targetSec;
  if (over <= 0.25) return { trimmed: false, duration: info.duration, cut: 0 };
  assertDistinct(srcPath, outPath, '裁尾');
  const args = ['-v', 'error', '-y', '-i', srcPath, '-t', targetSec.toFixed(3), '-map', '0:v:0'];
  if (info.hasAudio) args.push('-map', '0:a:0');
  args.push('-c:v', 'libx264', '-crf', '14', '-preset', 'medium', '-pix_fmt', 'yuv420p');
  if (info.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000'); else args.push('-an');
  args.push('-movflags', '+faststart', outPath);
  await runFfmpeg(args);
  const after = await probeVideo(outPath);
  return { trimmed: true, duration: after.duration, cut: +over.toFixed(2) };
}

function evenDim(n) { const v = Math.round(Number(n) || 0); return v % 2 ? v - 1 : v; }

/** 装配目标规格：取各段最大宽高（绝不降分辨率）+ 最大帧率（绝不降帧率）。
 * opts.width/height/fps 显式给定时以 opts 为准（调用方已确认的规格）。 */
function assembleTarget(infos, opts) {
  const o = opts || {};
  const W = evenDim(o.width || Math.max(...infos.map((x) => x.width || 0)));
  const H = evenDim(o.height || Math.max(...infos.map((x) => x.height || 0)));
  const fps = Number(o.fps) || Math.max(...infos.map((x) => x.fps || 0)) || 30;
  return { W, H, fps };
}
function segVideoFilter(info, target, trim) {
  let f = '';
  if (trim && trim.needsTrim) f += 'trim=start=' + trim.head.toFixed(3) + ':end=' + trim.end.toFixed(3) + ',setpts=PTS-STARTPTS,';
  if (info.width !== target.W || info.height !== target.H) {
    f += 'scale=' + target.W + ':' + target.H + ':flags=lanczos:force_original_aspect_ratio=decrease,'
      + 'pad=' + target.W + ':' + target.H + ':(ow-iw)/2:(oh-ih)/2,';
  }
  f += 'setsar=1,format=yuv420p';
  if (Math.abs((info.fps || target.fps) - target.fps) > 0.01) f += ',fps=' + target.fps;
  return f;
}

/**
 * 装配（一次编码）：多段 trim 用 0.12s xfade + acrossfade 串起来。
 * 保原分辨率（各段最大宽高）+ 原帧率（各段最大 fps），不再写死
 * 768x1360/30fps 把 1080p/60fps 成片降档变糊。单段直接复制（真无损）。
 * opts.extraVideoFilter：如烧字幕 drawtext，拼进同一次编码，不叠加第二次。
 */
async function assemble(trims, outPath, ratio, opts) {
  if (!trims.length) throw new Error('没有可装配的片段');
  const o = opts || {};
  if (trims.length === 1 && !o.extraVideoFilter) {
    if (!samePath(trims[0], outPath)) fs.copyFileSync(trims[0], outPath);
    return outPath;
  }
  const plans = trims.map(() => null);
  await assemblePlanned(trims, plans, outPath, o);
  return outPath;
}

/**
 * 裁切+装配+裁尾合并为至多一次编码（成片糊的根治链）：
 *  - 单段、无需能量谷裁切、时长不超 target+0.25、无附加滤镜
 *    → 直接复制官网下载的原文件，零编码真无损；
 *  - 其余情况 → 单次 filter_complex（trim/atrim + xfade/acrossfade
 *    + 目标时长封顶 + extraVideoFilter）一次 crf14 编码，
 *    原分辨率、原帧率、无码率封顶。
 * plans 与 takes 一一对应（planTrim 结果，可为 null=不裁）。
 * 返回 {outPath, copied, encodes, trimmed, cutSec, duration}。
 */
async function assemblePlanned(takes, plans, outPath, opts) {
  const o = opts || {};
  if (!takes.length) throw new Error('没有可装配的片段');
  const infos = [];
  for (const t of takes) infos.push(await probeVideo(t));
  const target = assembleTarget(infos, o);
  const segDur = takes.map((_, i) => {
    const pl = plans && plans[i];
    return pl && pl.needsTrim ? Math.max(0.1, pl.end - pl.head) : (infos[i].duration || 0);
  });
  const X = takes.length > 1 ? 0.12 : 0;
  const joinedDur = segDur.reduce((a, b) => a + b, 0) - X * (takes.length - 1);
  const cap = Number(o.targetDuration) > 0 && joinedDur > Number(o.targetDuration) + 0.25
    ? Number(o.targetDuration) : 0;
  const anyTrim = (plans || []).some((pl) => pl && pl.needsTrim);
  if (takes.length === 1 && !anyTrim && !cap && !o.extraVideoFilter) {
    if (!samePath(takes[0], outPath)) fs.copyFileSync(takes[0], outPath);
    return { outPath, copied: true, encodes: 0, trimmed: false, cutSec: 0, duration: infos[0].duration };
  }
  // v7.15.21 多段无损拼接：无裁切/无滤镜/同规格时 concat copy，零编码
  if (takes.length > 1 && !anyTrim && !cap && !o.extraVideoFilter
      && infos.every((x) => x.width === infos[0].width && x.height === infos[0].height
        && Math.abs((x.fps||0) - (infos[0].fps||0)) < 0.01 && !!x.hasAudio === !!infos[0].hasAudio)) {
    takes.forEach((t) => assertDistinct(t, outPath, '装配'));
    const listPath = outPath + '.concat.txt';
    fs.writeFileSync(listPath, takes.map((t) => "file '" + String(t).replace(/'/g, "'\\''") + "'").join('\n'));
    try {
      await runFfmpeg(['-v','error','-y','-f','concat','-safe','0','-i',listPath,'-c','copy','-movflags','+faststart',outPath]);
      const after = await probeVideo(outPath).catch(() => ({ duration: joinedDur }));
      /* v7.15.34 拼接护栏：以视频时长核对，偏差>0.1秒明示报错不静默交付 */
      const dev = Math.abs((after.duration || 0) - joinedDur);
      if (dev > 0.1) throw new Error('无损拼接后时长偏差 ' + dev.toFixed(2) + ' 秒（预期 ' + joinedDur.toFixed(2) + ' 秒，实际 ' + Number(after.duration||0).toFixed(2) + ' 秒），已停下请检查各段文件');
      return { outPath, copied: true, encodes: 0, trimmed: false, cutSec: 0, duration: after.duration, concatCopy: true, durationDev: dev };
    } catch { /* concat copy 失败回落一次编码并明示 */ } finally { try { fs.unlinkSync(listPath); } catch {} }
  }
  /* v7.15.34 单段/多段无损护栏：guardLossless 时禁止静音裁/滤镜/封顶重编码 */
  if (o.guardLossless && (anyTrim || cap || o.extraVideoFilter)) throw new Error('无损护栏：本次装配需裁切/滤镜/时长封顶重编码，已停下（原文件未动）');
  takes.forEach((t) => assertDistinct(t, outPath, '装配'));
  const args = ['-v', 'error', '-y'];
  takes.forEach((t) => args.push('-i', t));
  // 缺音轨的段补静音输入，acrossfade 才能串；全无音轨则纯画面
  const anyAudio = infos.some((x) => x.hasAudio);
  const silenceIdx = {};
  if (anyAudio) {
    infos.forEach((info, i) => {
      if (!info.hasAudio) {
        silenceIdx[i] = args.filter((a) => a === '-i').length;
        args.push('-f', 'lavfi', '-t', String(Math.max(1, segDur[i] + 1)),
          '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
      }
    });
  }
  let filter = '';
  takes.forEach((_, i) => {
    filter += '[' + i + ':v]' + segVideoFilter(infos[i], target, plans && plans[i]) + '[v' + i + '];';
    if (anyAudio) {
      const pl = plans && plans[i];
      const src = infos[i].hasAudio ? i + ':a' : silenceIdx[i] + ':a';
      filter += '[' + src + ']'
        + (pl && pl.needsTrim && infos[i].hasAudio
          ? 'atrim=start=' + pl.head.toFixed(3) + ':end=' + pl.end.toFixed(3) + ',asetpts=PTS-STARTPTS,'
          : (!infos[i].hasAudio ? 'atrim=end=' + segDur[i].toFixed(3) + ',asetpts=PTS-STARTPTS,' : ''))
        + 'aresample=48000[a' + i + '];';
    }
  });
  let curV = 'v0';
  for (let i = 1; i < takes.length; i++) {
    const offset = segDur.slice(0, i).reduce((a, b) => a + b, 0) - X * i;
    const out = i === takes.length - 1 && !o.extraVideoFilter ? 'vout' : 'vx' + i;
    filter += '[' + curV + '][v' + i + ']xfade=transition=fade:duration=' + X
      + ':offset=' + offset.toFixed(3) + '[' + out + '];';
    curV = out;
  }
  if (o.extraVideoFilter) {
    filter += '[' + curV + ']' + o.extraVideoFilter + '[vout];';
    curV = 'vout';
  } else if (takes.length === 1) {
    filter += '[v0]null[vout];';
    curV = 'vout';
  }
  let curA = 'a0';
  if (anyAudio) {
    for (let i = 1; i < takes.length; i++) {
      const out = i === takes.length - 1 ? 'aout' : 'ax' + i;
      filter += '[' + curA + '][a' + i + ']acrossfade=d=' + X + ':c1=tri:c2=tri[' + out + '];';
      curA = out;
    }
    if (takes.length === 1) { filter += '[a0]anull[aout];'; curA = 'aout'; }
  }
  args.push('-filter_complex', filter.replace(/;$/, ''), '-map', '[vout]');
  if (anyAudio) args.push('-map', '[aout]');
  if (cap) args.push('-t', cap.toFixed(3));
  args.push('-c:v', 'libx264', '-crf', '14', '-preset', 'medium', '-pix_fmt', 'yuv420p');
  if (anyAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000'); else args.push('-an');
  args.push('-movflags', '+faststart', outPath);
  await runFfmpeg(args);
  const after = await probeVideo(outPath).catch(() => ({ duration: cap || joinedDur }));
  return {
    outPath, copied: false, encodes: 1,
    trimmed: !!cap, cutSec: cap ? +(joinedDur - cap).toFixed(2) : 0,
    duration: after.duration,
  };
}

/**
 * 画质提升：本机 ffmpeg 重编码到目标分辨率与帧率（不调任何接口、不收费）。
 * scale=-2:720/1080：宽按比例自适应、高固定到目标，画面不变形；
 * 音轨直接复制（不重新编码，不损失音质）。
 */
async function enhanceVideo(inPath, outPath, targetRes, fps) {
  assertDistinct(inPath, outPath, '画质提升');
  const info = await probeVideo(inPath);
  if (!info.height) throw probeFailure(info, '快速放大');
  const wantH = targetRes === '1080P' ? 1080 : 720;
  const h = Math.max(wantH, info.height || wantH); // 源片更高绝不缩小
  const outFps = Math.min(120, Math.max(Number(fps)||30, Math.round(info.fps||0)||0));
  const vf = 'hqdn3d=1.2:1.2:4:4,scale=-2:' + h + ':flags=lanczos,unsharp=5:5:0.6:5:5:0.0';
  const args = ['-v','error','-y','-i',inPath,'-vf',vf,'-r',String(outFps),
    '-c:v','libx264','-preset','medium','-crf','14','-pix_fmt','yuv420p'];
  if (info.hasAudio) args.push('-c:a','copy'); else args.push('-an');
  args.push('-movflags','+faststart',outPath);
  await runFfmpeg(args, { stage: '快速放大编码' });
  return outPath;
}

/**
 * 本地免费 AI 超分（Real-ESRGAN ncnn-vulkan，BSD-3，随客户端打包 upscale-bin/win）。
 * 抽帧 PNG -> realesrgan-x4plus 逐帧超分（需 Vulkan 独显）-> 按目标高缩放编码 + 回贴原声。
 * 生成式增强，非无损还原，耗时较长；无独显/驱动不支持 Vulkan 时明确报错，不冒充成功。
 */
function findRealEsrgan() {
  const exeName = process.platform === 'win32' ? 'realesrgan-ncnn-vulkan.exe' : 'realesrgan-ncnn-vulkan';
  const sub = process.platform === 'win32' ? 'win' : 'linux';
  const cands = [];
  if (process.env.AI_FUKE_REALESRGAN) cands.push(process.env.AI_FUKE_REALESRGAN);
  if (process.resourcesPath) {
    cands.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'upscale-bin', sub, exeName));
    cands.push(path.join(process.resourcesPath, 'upscale-bin', sub, exeName));
  }
  cands.push(path.join(__dirname, '..', 'upscale-bin', sub, exeName));
  for (const c of cands) if (c && fs.existsSync(c)) return c;
  return null;
}

/* 黑块闸门（2026-12-21 真机基准）：tile 352 起显存溢出时 Real-ESRGAN
   不报错、静默把象限写成黑块（右下亮度 16、PSNR 5.4dB）。超分是生成式
   增强，不能用 SSIM>=0.98 保真门误杀；改查输出尺寸=源x倍率 + 四象限
   亮度：源象限不黑而输出象限近黑/骤降即判定损坏，拦截不交付。 */
function pngSize(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(24);
    if (fs.readSync(fd, buf, 0, 24, 0) < 24) return null;
    if (buf.toString('ascii', 1, 4) !== 'PNG') return null;
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } finally { fs.closeSync(fd); }
}
const QUADRANT_NAMES = ['左上', '右上', '左下', '右下'];
function evaluateQuadrants(srcMeans, outMeans) {
  const bad = [];
  for (let i = 0; i < 4; i++) {
    const s = srcMeans[i], o = outMeans[i];
    if (!isFinite(s) || !isFinite(o)) { bad.push({ quadrant: QUADRANT_NAMES[i], src: s, out: o, reason: '亮度读不到' }); continue; }
    // 源本身近黑（夜景/黑场）不判；源不黑而输出近黑或骤降到源的 35% 以下判黑块
    if (s >= 40 && (o <= 20 || (o < s * 0.35 && s - o > 30))) {
      bad.push({ quadrant: QUADRANT_NAMES[i], src: Math.round(s), out: Math.round(o), reason: '黑块' });
    }
  }
  return bad;
}
async function quadrantMeans(file) {
  const means = [];
  const pos = [[0, 0], [1, 0], [0, 1], [1, 1]];
  for (const [qx, qy] of pos) {
    const vf = 'crop=iw/2:ih/2:iw/2*' + qx + ':ih/2*' + qy + ',scale=1:1,format=gray';
    const raw = await runFfmpegStream(['-v', 'error', '-i', file, '-vf', vf, '-frames:v', '1', '-f', 'rawvideo', '-'],
      { stage: 'AI超分黑块自检', maxBytes: 1024 * 1024 });
    means.push(raw.length ? raw[0] : NaN);
  }
  return means;
}
async function upscaleBlackBlockGate(framesDir, outDir, srcW, srcH, scale) {
  const srcFiles = fs.readdirSync(framesDir).filter((f) => f.endsWith('.png')).sort();
  const outFiles = fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).sort();
  if (!srcFiles.length || outFiles.length < srcFiles.length) {
    throw new Error('AI超分自检失败：输出帧数 ' + outFiles.length + '/' + srcFiles.length + '，已拦截不交付，请重试或改选「快速放大」。');
  }
  const idx = [...new Set([0, Math.floor(srcFiles.length / 2), srcFiles.length - 1])];
  for (const i of idx) {
    const outFile = path.join(outDir, outFiles[i]);
    const size = pngSize(outFile);
    const wantW = srcW * scale, wantH = srcH * scale;
    if (!size || Math.abs(size.width - wantW) > 2 || Math.abs(size.height - wantH) > 2) {
      throw new Error('AI超分自检失败：第 ' + (i + 1) + ' 帧尺寸 '
        + (size ? size.width + 'x' + size.height : '读不到') + '，应为 ' + wantW + 'x' + wantH
        + '（源 ' + srcW + 'x' + srcH + ' x' + scale + '），已拦截不交付，请重试或改选「快速放大」。');
    }
    const bad = evaluateQuadrants(
      await quadrantMeans(path.join(framesDir, srcFiles[i])),
      await quadrantMeans(outFile));
    if (bad.length) {
      const d = bad.map((b) => b.quadrant + '象限源亮度' + b.src + '→输出' + b.out).join('、');
      throw new Error('AI超分自检拦截：第 ' + (i + 1) + ' 帧检出黑块（' + d
        + '），多为显存不足时超分静默损坏。已停止交付损坏成片；请关闭占用显存的程序后重试，仍失败请改选「快速放大」。');
    }
  }
}

async function enhanceVideoAI(inPath, outPath, targetRes, fps, opts) {
  opts = opts || {};
  assertDistinct(inPath, outPath, 'AI超分');
  const exe = opts.exePath || findRealEsrgan();
  if (!exe) throw new Error('本地AI超分组件缺失（realesrgan-ncnn-vulkan 未随客户端打包），请改选「快速放大」或重新下载客户端');
  const info = await probeVideo(inPath);
  if (!info.height) throw probeFailure(info, 'AI超分');
  const wantH = targetRes === '1080P' ? 1080 : 720;
  const h = Math.max(wantH, info.height); // 源片更高绝不缩小
  const srcFps = info.fps > 0 ? info.fps : 30;
  const outFps = Math.min(120, Math.max(Number(fps) || 30, Math.round(srcFps) || 0));
  const ratio = h / info.height;
  const scale = ratio <= 2 ? 2 : (ratio <= 3 ? 3 : 4);
  const os = require('os');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-esrgan-'));
  const framesDir = path.join(work, 'frames');
  const outDir = path.join(work, 'out');
  fs.mkdirSync(framesDir); fs.mkdirSync(outDir);
  const report = (p, note) => { if (opts.onProgress) try { opts.onProgress(p, note); } catch {} };
  try {
    report(3, '抽帧中…');
    await runFfmpeg(['-v', 'error', '-y', '-i', inPath, '-vf', 'fps=' + srcFps, framePattern(framesDir)], { stage: 'AI超分抽帧' });
    const total = fs.readdirSync(framesDir).filter((f) => f.endsWith('.png')).length;
    if (!total) throw new Error('抽帧失败：没有抽到画面帧');
    const srCfg = resolveUpscaleConfig(opts.upscaleConfig);
    report(8, 'AI超分中 0/' + total + ' 帧（0%，生成式增强非无损还原，耗时较长）…');
    await new Promise((resolve, reject) => {
      const child = spawn(exe, upscaleArgs(srCfg, framesDir, outDir, scale),
        { cwd: path.dirname(exe), windowsHide: true });
      let err = '';
      const deadline = Date.now() + (opts.timeoutMs > 0 ? opts.timeoutMs : 2 * 60 * 60 * 1000);
      const timer = setInterval(() => {
        if (Date.now() > deadline) { try { child.kill('SIGKILL'); } catch {} clearInterval(timer); reject(new Error('AI超分超时（超过 ' + Math.round((opts.timeoutMs > 0 ? opts.timeoutMs : 2 * 60 * 60 * 1000) / 60000) + ' 分钟已强制结束），请改选「快速放大」或缩短视频')); return; }
        if (opts.isCancelled && opts.isCancelled()) { try { child.kill(); } catch {} clearInterval(timer); reject(new Error('已取消')); return; }
        let done = 0;
        try { done = fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).length; } catch {}
        report(8 + Math.round(80 * Math.min(1, done / total)), 'AI超分中 ' + done + '/' + total + ' 帧（' + Math.round(100 * Math.min(1, done / total)) + '%，生成式增强非无损还原，耗时较长）…');
      }, 2000);
      child.stderr.on('data', (d) => { err = (err + d.toString()).slice(-2000); });
      child.stdout.on('data', (d) => { err = (err + d.toString()).slice(-2000); });
      child.on('error', (e) => { clearInterval(timer); reject(new Error('AI超分组件启动失败（阶段：启动 Real-ESRGAN；错误码 ' + (e.code || '未知') + '）：' + e.message + '。组件可能缺失或被杀毒软件拦截，请加入白名单或改选「快速放大」。')); });
      child.on('close', (code) => {
        clearInterval(timer);
        let done = 0;
        try { done = fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).length; } catch {}
        if (code !== 0 || done < total) {
          reject(new Error('AI超分失败（阶段：Real-ESRGAN/Vulkan 超分；完成 ' + done + '/' + total + ' 帧；退出码 ' + code + '）。请更新显卡驱动并确认 Vulkan 可用，或改选「快速放大」。' + (err ? ' 详情：' + err.slice(-300) : ' 组件没有返回详情。')));
        } else resolve();
      });
    });
    report(90, 'AI超分自检中（尺寸与黑块检测）…');
    await upscaleBlackBlockGate(framesDir, outDir, info.width, info.height, scale);
    report(92, '编码合成中（回贴原声）…');
    const args = ['-v', 'error', '-y', '-framerate', String(srcFps), '-i', framePattern(outDir), '-i', inPath,
      '-map', '0:v:0'];
    if (info.hasAudio) args.push('-map', '1:a:0');
    args.push('-vf', 'scale=-2:' + h + ':flags=lanczos', '-r', String(outFps),
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p');
    // 不用 -shortest：音轨比画面短时会把整片截到音轨长度（实测3s→1s）。
    // 以画面时长封顶，音轨不足处由编码器自然结束、不截画面。
    if (info.duration > 0) args.push('-t', info.duration.toFixed(3));
    if (info.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k'); else args.push('-an');
    args.push('-movflags', '+faststart', outPath);
    await runFfmpeg(args, { stage: 'AI超分编码合成' });
    report(100, 'AI超分完成');
    return outPath;
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
  }
}

/** 把原片音轨回贴到成片（音色/音乐保持时真处理，不靠提示词）。时长不一致时以成片为准裁/补静音。 */
async function muxOriginalAudio(videoPath, origPath, outPath) {
  assertDistinct(videoPath, outPath, '回贴原声');
  assertDistinct(origPath, outPath, '回贴原声');
  const info = await probeVideo(videoPath);
  const orig = await probeVideo(origPath);
  if (!orig.hasAudio) return null;
  // 画面永远 copy 不重编码；时长对齐时音轨也 copy（真无损），
  // 不对齐才 apad/atrim + aac 192k 重编音轨。
  if (Math.abs((orig.duration || 0) - (info.duration || 0)) <= 0.25) {
    try {
      await runFfmpeg(['-v','error','-y','-i',videoPath,'-i',origPath,
        '-map','0:v:0','-map','1:a:0','-c','copy',
        '-t', Number(info.duration || 0).toFixed(3),'-movflags','+faststart',outPath]);
      return outPath;
    } catch { /* 原声音轨编码与 mp4 容器不兼容（如 opus）时落到下面重编音轨，画面仍 copy */ }
  }
  await runFfmpeg(['-v','error','-y','-i',videoPath,'-i',origPath,
    '-map','0:v:0','-map','1:a:0','-c:v','copy',
    '-af','apad,atrim=0:' + Number(info.duration||0).toFixed(3),
    '-c:a','aac','-b:a','192k','-ar','48000','-movflags','+faststart',outPath]);
  return outPath;
}

/* v7.15.22 M6 后处理状态拆分：rawSaved=原片直存合法完成；
   postProcessed=手动后处理真改动完成；skipped=明示跳过。
   跳过时绝不把复制原文件标成 postProcessed。 */
function postProcessState(o) {
  const x = o || {};
  const postProcessed = !!x.postProcessed;
  const skipped = !postProcessed && x.skipped !== false;
  return {
    rawSaved: x.rawSaved !== false, postProcessed, skipped,
    state: postProcessed ? 'postProcessed' : (skipped ? 'skipped' : 'rawSaved'),
    reason: x.reason || (postProcessed ? 'manual-post-processed' : 'not-triggered'),
    note: x.note || (postProcessed
      ? '手动后处理已完成并另存，平台原片直存件保留'
      : '平台原片已无损直存（rawSaved 合法完成）；本机后处理已跳过（skipped），未复制原文件冒充后处理完成'),
  };
}
function applyPostProcessState(task, o) {
  const st = postProcessState(o);
  if (task && typeof task === 'object') {
    task.rawSaved = st.rawSaved; task.postProcessed = st.postProcessed;
    task.postProcessSkipped = st.skipped; task.postProcessState = st.state;
    task.postProcessReason = st.reason;
  }
  return st;
}
function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}
/* v7.15.22 反推后端校验：≤150MB / ≤180秒 / ≤60镜，超限提示切段 */
const REVERSE_MAX_BYTES = 150 * 1024 * 1024;
const REVERSE_MAX_SECONDS = 180;
const REVERSE_MAX_SHOTS = 60;
function validateReverseInput(o) {
  const x = o || {}; const errors = [];
  const sizeBytes = Number(x.sizeBytes);
  const durationSec = Number(x.durationSec);
  const shotCount = Number(x.shotCount);
  if (isFinite(sizeBytes) && sizeBytes > REVERSE_MAX_BYTES) errors.push('反推视频 ' + (sizeBytes / 1024 / 1024).toFixed(1) + 'MB 超过 150MB 上限，已拦下未反推、未扣费。请先切段（每段 ≤180 秒、≤150MB）再逐段反推');
  if (isFinite(durationSec) && durationSec > REVERSE_MAX_SECONDS) errors.push('反推视频 ' + durationSec.toFixed(1) + ' 秒超过 180 秒上限，已拦下未反推、未扣费。请先按 180 秒以内切段再逐段反推');
  if (isFinite(shotCount) && shotCount > REVERSE_MAX_SHOTS) errors.push('反推切镜 ' + shotCount + ' 镜超过 60 镜上限，已拦下未反推、未扣费。请先切段再逐段反推');
  return { ok: errors.length === 0, errors,
    limits: { maxBytes: REVERSE_MAX_BYTES, maxSeconds: REVERSE_MAX_SECONDS, maxShots: REVERSE_MAX_SHOTS },
    sizeBytes: isFinite(sizeBytes) ? sizeBytes : null,
    durationSec: isFinite(durationSec) ? durationSec : null,
    shotCount: isFinite(shotCount) ? shotCount : null };
}
function assertReverseInput(o) {
  const r = validateReverseInput(o);
  if (!r.ok) { const e = new Error(r.errors.join('；')); e.code = 'REVERSE_LIMIT'; e.reverseValidation = r; throw e; }
  return r;
}

/**
 * 视频反推：本机实测，不编造。
 * 返回真实读到的时长/分辨率/有无音频 + 按时间均匀抽的帧（每 5 秒 1 帧，
 * 最多 12 帧）。提示词/结构/分镜/台词四块内容由主进程根据这些实测值
 * 拼出来（台词只在 ASR 真转写成功时填，否则留空并说明原因）。
 */

/* 反推整视频分析代理：降到360宽/12fps省token（探针同口径），带音频轨。 */
async function makeAnalysisProxy(videoPath, outPath) {
  assertDistinct(videoPath, outPath, '反推代理');
  await runFfmpeg(['-v','error','-y','-i',videoPath,'-vf','scale=360:-2,fps=12',
    '-c:v','libx264','-crf','28','-preset','veryfast','-pix_fmt','yuv420p',
    '-c:a','aac','-b:a','64k','-movflags','+faststart',outPath]);
  return outPath;
}

async function reverseAnalyze(videoPath, outDir) {
  let sizeBytes = null;
  try { sizeBytes = fs.statSync(videoPath).size; } catch { /* probe 报源缺失 */ }
  if (sizeBytes !== null) assertReverseInput({ sizeBytes });
  const info = await probeVideo(videoPath);
  const dur = info.duration || 0;
  if (!dur || !info.width || !info.height) {
    throw new Error('读不到视频时长/分辨率（文件可能损坏、不是视频或只有音频），无法反推：' + path.basename(videoPath));
  }
  assertReverseInput({ sizeBytes, durationSec: dur });
  fs.mkdirSync(outDir, { recursive: true });
  let cuts = [];
  try { cuts = await detectScenes(videoPath); } catch { cuts = []; }
  const bounds = [0, ...cuts.filter((c)=>c>0.25&&c<dur-0.25), dur]; /* v7.15.33 快切尾镜保留 */
  let shots = [];
  for (let i=0;i<bounds.length-1;i++) shots.push({index:i+1,start:+bounds[i].toFixed(1),end:+bounds[i+1].toFixed(1),duration:+(bounds[i+1]-bounds[i]).toFixed(1)});
  const originalShotCount = shots.length;
  if (shots.length>60) { // 本地反推：最多60镜不丢切点，超60才合并最短相邻镜
    while(shots.length>60){let mi=0;for(let i=1;i<shots.length;i++)if(shots[i].duration<shots[mi].duration)mi=i;
      const j=mi===0?1:mi-1,a=Math.min(mi,j),b=Math.max(mi,j);
      shots.splice(a,2,{index:a+1,start:shots[a].start,end:shots[b].end,duration:+(shots[b].end-shots[a].start).toFixed(1)});
      shots.forEach((s,i)=>s.index=i+1);}
  }
  if (!shots.length) shots=[{index:1,start:0,end:+dur.toFixed(1),duration:+dur.toFixed(1)}];
  const frames=[];
  for (const sh of shots){
    const at=Math.min((sh.start+sh.end)/2, Math.max(0,dur-0.1));
    const out=path.join(outDir,'rev'+sh.index+'.jpg');
    await extractFrame(videoPath,out,at);
    frames.push({at:+at.toFixed(1),path:out,shot:sh.index});
    sh.frame=out;
  }
  return { info, frames, cuts, shots, originalShotCount, shotCount: shots.length };
}

/**
 * 场景检测（N-01 按镜头切分）：本地 ffmpeg select 滤镜找真实镜头切点。
 * 阈值实测（2026-12-09，ref-20s.mp4 KN95 前 20 秒，目视逐帧核对）：
 *  - 0.3：误切——10.03s（同一口播镜头内的人头移动）、15.63s（同一特写
 *    镜头内的手部动作）都不是真切点；
 *  - 0.4：3 个切点 11.43s（口播→手部特写）、17.73s（特写→贴砖场景）、
 *    19.13s（贴砖→口罩特写）全部是真镜头切换；
 *  - 0.5：与 0.4 相同（3 个切点），没有漏切。
 * 结论：默认 0.4。0.3 太敏感、0.5 与 0.4 相同，0.4 是最稳的默认档。
 * 返回切点秒数数组（升序，已去重、去掉 <0.3s 的首帧误报和彼此 <0.5s 的
 * 重复报点）。检不出切点返回 []（调用方回落到按时间均匀切）。
 */
async function detectScenes(videoPath, threshold) {
  const th = threshold !== undefined && threshold !== null ? Number(threshold) : 0.4;
  if (!isFinite(th) || th <= 0 || th >= 1) throw new Error('场景检测阈值不合法（应在 0–1 之间）：' + threshold);
  const { stderr } = await runFfmpeg(['-v', 'info', '-nostats', '-i', videoPath,
    '-vf', "select='gt(scene," + th + ")',showinfo", '-f', 'null', '-'],
    { allowFail: true });
  const cuts = [];
  const re = /pts_time:([0-9.]+)/g;
  let m;
  while ((m = re.exec(stderr || '')) !== null) {
    const t = parseFloat(m[1]);
    if (!isFinite(t) || t < 0.3) continue;
    if (cuts.length && t - cuts[cuts.length - 1] < 0.25) continue;
    cuts.push(t);
  }
  return cuts;
}

/**
 * 精确裁一段（N-01 每段整段编辑的片段来源）：-ss 在 -i 之后精确定位，
 * 重编码（libx264 crf 14 + aac），保证片段时长与段长精确一致。
 * -c copy 不能用：-ss 找关键帧会让片段开头提前、时长变长；Seedance edit
 * 模式 duration=-1 时输出长度 = 片段长度，片段长了成片就长了。
 * 返回 outPath。
 */
async function cutClip(videoPath, outPath, startSec, durationSec) {
  assertDistinct(videoPath, outPath, '切段');
  const start = Number(startSec), dur = Number(durationSec);
  if (!isFinite(start) || start < 0 || !isFinite(dur) || dur <= 0) {
    throw new Error('切段参数不合法（开始 ' + startSec + ' 秒、时长 ' + durationSec + ' 秒）');
  }
  const info = await probeVideo(videoPath);
  const args = ['-v', 'error', '-y', '-ss', start.toFixed(3), '-i', videoPath,
    '-t', dur.toFixed(3), '-map', '0:v:0'];
  if (info.hasAudio) args.push('-map', '0:a:0');
  args.push('-c:v', 'libx264', '-crf', '14', '-preset', 'fast', '-pix_fmt', 'yuv420p');
  if (info.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000'); else args.push('-an');
  args.push('-movflags', '+faststart', outPath);
  await runFfmpeg(args);
  return outPath;
}

/**
 * 按切点把整条视频切成片段（N-01）：cuts 是 detectScenes 返回的切点秒数，
 * 片段覆盖 [0, duration] 全程。返回 [{start, end, duration, path}]，
 * 文件名为 scene01.mp4、scene02.mp4…。切点本身就是原片镜头切换处，
 * 所以按它切出来的片段装配时接缝就是一次正常切镜。
 */
async function splitByScenes(videoPath, outDir, cuts) {
  const info = await probeVideo(videoPath);
  const duration = info.duration || 0;
  if (!duration) throw new Error('读不到视频时长，无法按镜头切分：' + path.basename(videoPath));
  fs.mkdirSync(outDir, { recursive: true });
  const bounds = [0];
  (cuts || []).slice().sort((a, b) => a - b).forEach((c) => {
    if (c > 0.3 && c < duration - 0.3) bounds.push(c);
  });
  bounds.push(duration);
  const clips = [];
  let segStart = bounds[0];
  for (let i = 1; i < bounds.length; i++) {
    const end = bounds[i];
    // 过短段并入下一段而不是跳过：跳过会在成片里挖掉一截（覆盖不连续）
    if (end - segStart < 0.2 && i < bounds.length - 1) continue;
    const outPath = path.join(outDir, 'scene' + String(clips.length + 1).padStart(2, '0') + '.mp4');
    await cutClip(videoPath, outPath, segStart, end - segStart);
    clips.push({ start: +segStart.toFixed(3), end: +end.toFixed(3), duration: +(end - segStart).toFixed(3), path: outPath });
    segStart = end;
  }
  return clips;
}

/**
 * 预处理原片（第 1 步“去水印 / 去字幕”，点“应用到当前原片”时真实执行）：
 *  - 去水印：不处理（不动）/ 智能擦除（delogo 右上角默认框）/ 边缘裁切（裁掉四边各 4%）/ 模糊遮盖（右上角模糊）
 *  - 去字幕：不处理（不动）/ 擦除字幕带 / 裁切底部字幕（两者都是裁掉底部 12%，字幕通常在底部）
 * 只动画面区域，不转码压缩原片画质（libx264 crf 14），音轨直接复制。
 * 返回 outPath。调用方要把处理后的文件当作新的原片。
 */
async function preprocessVideo(inPath, outPath, opts) {
  const wm = (opts && (opts.wm || opts.watermark)) || '不处理';
  const sub = (opts && (opts.sub || opts.subtitle)) || '不处理';
  const wmActive = ['边缘裁切', '智能擦除', '模糊遮盖'].includes(wm);
  const subActive = ['擦除字幕带', '裁切底部字幕'].includes(sub);
  if (!wmActive && !subActive) { // 无处理真无损
    if (!samePath(inPath, outPath)) fs.copyFileSync(inPath, outPath);
    return outPath;
  }
  assertDistinct(inPath, outPath, '预处理');
  const args = ['-v', 'error', '-y', '-i', inPath];
  const filters = [];
  // 画面裁切（去水印边缘裁切 + 去字幕裁底部可以合并成一次 crop）
  let cropW = 1, cropH = 1;
  if (wm === '边缘裁切') { cropW = 0.92; cropH = 0.92; }
  if (sub === '擦除字幕带' || sub === '裁切底部字幕') { cropH = Math.min(cropH, 0.88); }
  if (cropW !== 1 || cropH !== 1) {
    // 裁后宽高取偶数：奇数尺寸会让 libx264 退到 yuv444/奇数画幅，播放器兼容差
    filters.push('crop=trunc(iw*' + cropW + '/2)*2:trunc(ih*' + cropH + '/2)*2:(iw-ow)/2:0');
  }
  if (wm === '智能擦除') {
    // delogo 的 x/y/w/h 只收整数，不支持 iw/ih 表达式：先读真实尺寸再算
    const info = await probeVideo(inPath);
    const vw = info.width || 1280, vh = info.height || 720;
    // delogo 要求框严格在画面内、不能贴边：右/下各留 1px，y 从 1 开始
    const dx = Math.round(vw * 0.8), dw = Math.max(8, Math.round(vw * 0.2) - 1), dh = Math.max(8, Math.round(vh * 0.1) - 1);
    filters.push('delogo=x=' + dx + ':y=1:w=' + dw + ':h=' + dh);
  }
  if (wm === '模糊遮盖') {
    // 右上角 20%×10% 区域模糊：需要 filter_complex，单独走
    let chain = '[0:v]';
    if (filters.length) chain += filters.join(',') + '[c];[c]';
    chain += 'split[a][b];[a]crop=iw*0.2:ih*0.1:iw*0.8:0,boxblur=20:1:5:1[wm];[b][wm]overlay=W*0.8:0[v]';
    const info = await probeVideo(inPath);
    const blurArgs = [...args, '-filter_complex', chain, '-map', '[v]'];
    if (info.hasAudio) blurArgs.push('-map', '0:a:0');
    blurArgs.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p');
    if (info.hasAudio) blurArgs.push('-c:a', 'copy'); else blurArgs.push('-an');
    blurArgs.push('-movflags', '+faststart', outPath);
    await runFfmpeg(blurArgs);
    return outPath;
  }
  if (filters.length) args.push('-vf', filters.join(','));
  args.push('-map', '0:v:0');
  const info2 = await probeVideo(inPath);
  if (info2.hasAudio) args.push('-map', '0:a:0');
  args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p');
  if (info2.hasAudio) args.push('-c:a', 'copy'); else args.push('-an');
  args.push('-movflags', '+faststart', outPath);
  await runFfmpeg(args);
  return outPath;
}

/**
 * 素材混剪（第 1 步）：把 2 条以上素材按顺序拼成一条新素材。
 *  - 统一比例：每条先缩放到目标尺寸（9:16 → 720×1280；16:9 → 1280×720；跟随第一条 → 第一条的尺寸）
 *  - 转场：无转场（concat 直拼）/ 交叉溶解 0.12 秒（xfade fade + acrossfade）/ 闪白（xfade fadewhite + acrossfade）
 * 音频：各条都有音频时一起拼（acrossfade 或 concat），否则只拼画面。
 * 返回 { outPath, duration }。
 */
async function mixVideos(inputs, outPath, opts) {
  const transition = (opts && opts.transition) || '交叉溶解 0.12 秒';
  const ratio = (opts && opts.ratio) || '9:16';
  if (!inputs || inputs.length < 2) throw new Error('混剪至少要选 2 条素材');
  inputs.forEach((p) => assertDistinct(p, outPath, '混剪'));
  // 目标尺寸
  let tw = 720, th = 1280;
  if (ratio === '16:9') { tw = 1280; th = 720; }
  else if (ratio === '跟随第一条') {
    const first = await probeVideo(inputs[0]);
    if (first.width && first.height) { tw = first.width; th = first.height; }
  }
  tw = evenDim(tw); th = evenDim(th); // 跟随第一条时奇数尺寸也要取偶，否则编码退档
  const infos = [];
  for (const p of inputs) infos.push(await probeVideo(p));
  // 一条无声不能把其他条的声音全丢掉：无声段补等长静音（与装配同口径）
  const anyAudio = infos.some((x) => x.hasAudio);
  const mixFps = Math.max(...infos.map((x) => x.fps || 0)) || 30; // 保原帧率，不降到30
  const n = inputs.length;
  const args = ['-v', 'error', '-y'];
  inputs.forEach((p) => args.push('-i', p));
  const silenceIdx = {};
  if (anyAudio) {
    infos.forEach((info, i) => {
      if (!info.hasAudio) {
        silenceIdx[i] = args.filter((a) => a === '-i').length;
        args.push('-f', 'lavfi', '-t', String(Math.max(1, (info.duration || 0) + 1)),
          '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
      }
    });
  }
  let fc = '';
  // 每条先缩放到目标尺寸（保持比例，黑边填充不变形）
  for (let i = 0; i < n; i++) {
    fc += '[' + i + ':v]scale=' + tw + ':' + th + ':flags=lanczos:force_original_aspect_ratio=decrease,pad=' + tw + ':' + th + ':(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,fps=' + mixFps + '[v' + i + '];';
    if (anyAudio) {
      const src = infos[i].hasAudio ? i + ':a' : silenceIdx[i] + ':a';
      fc += '[' + src + ']'
        + (infos[i].hasAudio ? '' : 'atrim=end=' + Math.max(0.1, infos[i].duration || 0).toFixed(3) + ',asetpts=PTS-STARTPTS,')
        + 'aresample=48000[a' + i + '];';
    }
  }
  if (transition === '无转场') {
    let concatIn = '';
    for (let i = 0; i < n; i++) {
      concatIn += '[v' + i + ']';
      if (anyAudio) concatIn += '[a' + i + ']';
    }
    fc += concatIn + 'concat=n=' + n + ':v=1:a=' + (anyAudio ? 1 : 0) + '[v]' + (anyAudio ? '[a]' : '') + ';';
    args.push('-filter_complex', fc, '-map', '[v]');
    if (anyAudio) args.push('-map', '[a]');
  } else {
    const xf = transition === '闪白' ? 'fadewhite' : 'fade';
    const durs = infos.map((x) => x.duration || 0);
    // 视频 xfade 链
    let cur = 'v0';
    let offset = durs[0] - 0.12;
    for (let i = 1; i < n; i++) {
      const out = i === n - 1 ? 'vout' : 'x' + i;
      fc += '[' + cur + '][v' + i + ']xfade=transition=' + xf + ':duration=0.12:offset=' + offset.toFixed(3) + '[' + out + '];';
      cur = out;
      offset += durs[i] - 0.12;
    }
    if (anyAudio) {
      let acur = 'a0';
      let aoffset = durs[0] - 0.12;
      for (let i = 1; i < n; i++) {
        const aout = i === n - 1 ? 'aout' : 'ax' + i;
        fc += '[' + acur + '][a' + i + ']acrossfade=d=0.12:c1=tri:c2=tri[' + aout + '];';
        acur = aout;
        aoffset += durs[i] - 0.12;
      }
      args.push('-filter_complex', fc, '-map', '[vout]', '-map', '[aout]');
    } else {
      args.push('-filter_complex', fc, '-map', '[vout]');
    }
  }
  args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p');
  if (anyAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000'); else args.push('-an');
  args.push('-movflags', '+faststart', outPath);
  await runFfmpeg(args);
  const info = await probeVideo(outPath);
  return { outPath, duration: info.duration };
}

/** 烧字幕 drawtext 滤镜串（可拼进 assemblePlanned 的同一次编码）。 */
function buildBurnFilter(dialogue, durationSec) {
  const text = String(dialogue || '').trim();
  if (!text) return '';
  const dur = Math.max(1, Number(durationSec) || 15);
  const sentences = text.split(/(?<=[。！？!?；;])/).map((x) => x.trim()).filter(Boolean);
  const parts = sentences.length ? sentences : [text];
  const seg = dur / parts.length;
  const fontCandidates = [
    'C:/Windows/Fonts/msyh.ttc', 'C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/simsun.ttc',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  ];
  const font = fontCandidates.find((f) => { try { return fs.existsSync(f); } catch { return false; } });
  const esc = (t) => t.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%');
  return parts.map((part, i) => {
    const start = (i * seg).toFixed(2), end = ((i + 1) * seg).toFixed(2);
    const wrapped = part.replace(/(.{14})/g, '$1\n');
    return "drawtext=" + (font ? "fontfile='" + font.replace(/:/g, '\\:') + "':" : '')
      + "text='" + esc(wrapped) + "':fontsize=42:fontcolor=white:borderw=3:bordercolor=black"
      + ":x=(w-text_w)/2:y=h-text_h-60:enable='between(t," + start + "," + end + ")'";
  }).join(',');
}

/** v7.8 后期烧字幕（可选）：一次 crf14 编码、原分辨率原帧率、音轨 copy。
 * 失败抛错由调用方保留原片。能拼进装配编码时优先用 buildBurnFilter。 */
async function burnSubtitleText(inPath, dialogue) {
  const text = String(dialogue || '').trim();
  if (!text) return inPath;
  const info = await probeVideo(inPath);
  const filters = buildBurnFilter(text, info.duration);
  // 非 .mp4 输入（如 .mov）也要换名：旧版只替换 .mp4 后缀，输出=输入直接失败
  const outPath = /\.[^.\\/]+$/.test(inPath)
    ? inPath.replace(/\.[^.\\/]+$/, '_字幕.mp4') : inPath + '_字幕.mp4';
  assertDistinct(inPath, outPath, '烧字幕');
  const args = ['-v', 'error', '-y', '-i', inPath, '-vf', filters, '-map', '0:v:0'];
  if (info.hasAudio) args.push('-map', '0:a:0');
  args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p');
  if (info.hasAudio) args.push('-c:a', 'copy'); else args.push('-an');
  args.push('-movflags', '+faststart', outPath);
  await runFfmpeg(args);
  return outPath;
}


/** v7.10 上传前自动压缩（真机故障：参考视频经 zzai 上传 HTTP 413，
 * 服务端单文件上限 50MB）。>45MB 的视频/图片/音频上传前先本地压缩到
 * <45MB：视频转 720p（长边 ≤1280、保画幅保时长）+ 按时长限码率，
 * 图片长边 ≤1920 转 jpg，音频转 128k mp3。压缩失败抛中文提示。
 * 压缩产物放原文件旁 *_upload.*，源文件没变就复用，不重复压。 */
const UPLOAD_TARGET_BYTES = 45 * 1024 * 1024; // 目标 <45MB（服务端上限 50MB，留余量）
const VIDEO_EXTS = ['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v'];
const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];
const AUDIO_EXTS = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'];

/** 纯函数（单测覆盖）：判断要不要压 + 压缩参数。
 * 视频码率 = 目标字节×8/时长 − 音频 128k，钳制 250–4000 kbps；
 * 时长未知时给 1500 kbps 兜底（压完仍超会二压降码率）。 */
function planUploadCompress(opts) {
  const o = opts || {};
  const size = Number(o.sizeBytes) || 0;
  const ext = String(o.ext || '').toLowerCase();
  const kind = VIDEO_EXTS.includes(ext) ? 'video' : IMAGE_EXTS.includes(ext) ? 'image' : AUDIO_EXTS.includes(ext) ? 'audio' : 'other';
  const needed = size > UPLOAD_TARGET_BYTES;
  const plan = { needed, kind, targetBytes: UPLOAD_TARGET_BYTES, sizeBytes: size };
  if (!needed) return plan;
  if (kind === 'video') {
    const dur = Number(o.duration) || 0;
    let kbps = dur > 0 ? Math.floor((UPLOAD_TARGET_BYTES * 8) / dur / 1000) - 128 : 1500;
    plan.videoBitrateKbps = Math.min(4000, Math.max(250, kbps));
    plan.audioBitrateKbps = 128;
    // 720p：长边 ≤1280、保画幅、偶数尺寸（yuv420p 要求）
    const w = Number(o.width) || 0, h = Number(o.height) || 0;
    plan.scaleFilter = (w && h && w > h) ? "scale='min(1280,iw)':-2" : "scale=-2:'min(1280,ih)'";
    plan.outExt = '.mp4';
  } else if (kind === 'image') {
    plan.scaleFilter = "scale='min(1920,iw)':-2";
    plan.outExt = '.jpg';
  } else if (kind === 'audio') {
    plan.audioBitrateKbps = 128;
    plan.outExt = '.mp3';
  }
  return plan;
}

async function compressForUpload(inPath) {
  let stat;
  try { stat = fs.statSync(inPath); } catch { return inPath; }
  const ext = path.extname(inPath).toLowerCase();
  let plan = planUploadCompress({ sizeBytes: stat.size, ext });
  if (!plan.needed) return inPath;
  const sizeMB = (stat.size / 1024 / 1024).toFixed(1);
  if (plan.kind === 'other') {
    throw new Error(`文件过大（${path.basename(inPath)}，${sizeMB}MB，上传上限 50MB），且这类文件没法自动压缩，请换小一点的文件再重试`);
  }
  const dir = path.dirname(inPath);
  const base = path.basename(inPath, path.extname(inPath));
  const outPath = path.join(dir, base + '_upload' + plan.outExt);
  // 缓存复用：压缩产物比源文件新、已达标且能探出真实时长/尺寸才复用。
  // 只看大小+时间会把上次压缩失败留下的残缺文件当成品上传（实测垃圾文件被复用）。
  try {
    const os = fs.statSync(outPath);
    if (os.size > 0 && os.size <= UPLOAD_TARGET_BYTES && os.mtimeMs >= stat.mtimeMs) {
      const ci = await probeVideo(outPath).catch(() => null);
      const valid = ci && (plan.kind === 'image' ? ci.width > 0
        : plan.kind === 'audio' ? ci.duration > 0
        : ci.duration > 0 && ci.width > 0);
      if (valid) return outPath;
    }
  } catch { /* 没有缓存，往下压 */ }
  try {
    if (plan.kind === 'video') {
      const info = await probeVideo(inPath).catch(() => ({}));
      plan = planUploadCompress({ sizeBytes: stat.size, ext, duration: info.duration, width: info.width, height: info.height });
      for (let attempt = 0; attempt < 2; attempt++) {
        const kbps = attempt === 0 ? plan.videoBitrateKbps : Math.max(200, Math.floor(plan.videoBitrateKbps * 0.55));
        await runFfmpeg(['-v', 'error', '-y', '-i', inPath,
          '-vf', plan.scaleFilter, '-c:v', 'libx264', '-preset', 'veryfast',
          '-b:v', kbps + 'k', '-maxrate', kbps + 'k', '-bufsize', (kbps * 2) + 'k',
          '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', plan.audioBitrateKbps + 'k',
          '-movflags', '+faststart', outPath]);
        if (fs.statSync(outPath).size <= UPLOAD_TARGET_BYTES) break;
      }
    } else if (plan.kind === 'image') {
      await runFfmpeg(['-v', 'error', '-y', '-i', inPath, '-vf', plan.scaleFilter, '-q:v', '3', outPath]);
    } else {
      await runFfmpeg(['-v', 'error', '-y', '-i', inPath, '-vn', '-c:a', 'libmp3lame', '-b:a', plan.audioBitrateKbps + 'k', outPath]);
    }
  } catch (e) {
    try { fs.unlinkSync(outPath); } catch { /* 删残缺产物，免得下次被当缓存 */ }
    throw new Error(`文件过大（${path.basename(inPath)}，${sizeMB}MB，上传上限 50MB），自动压缩失败：${String((e && e.message) || e).slice(0, 200)}。请手动把文件压缩到 50MB 以内再重试`);
  }
  const outSize = fs.existsSync(outPath) ? fs.statSync(outPath).size : 0;
  if (!outSize || outSize > UPLOAD_TARGET_BYTES) {
    throw new Error(`文件过大（${path.basename(inPath)}，${sizeMB}MB），自动压缩后仍有 ${(outSize / 1024 / 1024).toFixed(1)}MB，超过上传上限 50MB。请手动压缩或换小一点的文件再重试`);
  }
  return outPath;
}

/** 把一段原片加速/减速到目标段长（框架复刻外部线：原片比例映射到压缩时长）。
 * factor = 原片段时长 / 目标时长；画面 setpts、声音 atempo 同倍率。 */
async function speedClip(videoPath, outPath, startSec, sourceDurationSec, targetDurationSec) {
  assertDistinct(videoPath, outPath, '变速切段');
  const srcDur = Number(sourceDurationSec), tgtDur = Number(targetDurationSec);
  if (!isFinite(srcDur) || srcDur <= 0 || !isFinite(tgtDur) || tgtDur <= 0
    || !isFinite(Number(startSec)) || Number(startSec) < 0) {
    throw new Error('变速切段参数不合法（源时长 ' + sourceDurationSec + '、目标时长 ' + targetDurationSec + '）');
  }
  const factor = srcDur / tgtDur;
  if (Math.abs(factor - 1) < 0.01) return cutClip(videoPath, outPath, startSec, targetDurationSec);
  const info = await probeVideo(videoPath);
  // -t 必须给目标时长：给源时长时减速（factor<1）输出会被截回源时长
  //（实测 2s→4s 只出 2s）。输入侧用 -t 源时长在 -i 前限定读取范围。
  const args = ['-v', 'error', '-y', '-ss', Number(startSec).toFixed(3),
    '-t', srcDur.toFixed(3), '-i', videoPath,
    '-vf', 'setpts=PTS/' + factor.toFixed(4)];
  if (info.hasAudio) {
    let rest = factor; const parts = [];
    while (rest > 2) { parts.push('atempo=2'); rest /= 2; }
    while (rest < 0.5) { parts.push('atempo=0.5'); rest /= 0.5; }
    parts.push('atempo=' + rest.toFixed(4));
    args.push('-af', parts.join(','));
  }
  args.push('-map', '0:v:0');
  if (info.hasAudio) args.push('-map', '0:a:0');
  args.push('-t', tgtDur.toFixed(3),
    '-c:v', 'libx264', '-crf', '14', '-preset', 'fast', '-pix_fmt', 'yuv420p');
  if (info.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000');
  else args.push('-an');
  args.push('-movflags', '+faststart', outPath);
  await runFfmpeg(args);
  return outPath;
}

/* ===== 去字幕 / 去水印：检测文字区域后逐帧邻域修复（不是模糊遮盖、不是裁切） =====
 * Electron 主进程用 nativeImage 解码/编码帧图；纯 Node 测试环境没有 nativeImage 时
 * 回落 ffmpeg delogo（同样是邻域插值修复）。复杂纹理/手指边缘可能有轻微涂抹。 */
function _dilateMask(mask, w, h, radius, x0, y0, x1, y1) {
  let cur = mask;
  for (let r = 0; r < radius; r++) {
    const next = new Uint8Array(cur);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * w + x;
        if (cur[i]) continue;
        if ((x > x0 && cur[i - 1]) || (x + 1 < x1 && cur[i + 1]) || (y > y0 && cur[i - w]) || (y + 1 < y1 && cur[i + w])) next[i] = 1;
      }
    }
    cur = next;
  }
  return cur;
}
function buildSubtitleMask(bitmap, w, h) {
  const mask = new Uint8Array(w * h);
  const white = new Uint8Array(w * h);
  const x0 = Math.floor(w * 0.03), x1 = Math.ceil(w * 0.97);
  const y0 = Math.floor(h * 0.62), y1 = Math.ceil(h * 0.99); // v7.15.21 字幕搜索带收窄到底部，防误判主体纹理
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * w + x, o = i * 4;
    const b = bitmap[o], g = bitmap[o + 1], r = bitmap[o + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx > 185 && mx - mn < 48) white[i] = 1;
  }
  const radius = Math.max(3, Math.round(w / 300)); // v7.15.37 mask 外扩+1档覆盖文字抗锯齿边，减残边
  const whiteNear = _dilateMask(white, w, h, radius * 2, x0, y0, x1, y1);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * w + x, o = i * 4;
    const b = bitmap[o], g = bitmap[o + 1], r = bitmap[o + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const darkOutline = mx < 82;
    const flowerText = y > h * 0.78 && x > w * 0.08 && x < w * 0.92 && mx > 175 && mx - mn > 110; // v7.15.21 源头收窄：花字只搜底部字幕带，防误判鞋面花纹
    if (white[i] || (whiteNear[i] && (darkOutline || flowerText))) mask[i] = 1;
  }
  return _dilateMask(mask, w, h, radius, x0, y0, x1, y1);
}
function buildWatermarkMask(bitmap, w, h) {
  const mask = new Uint8Array(w * h);
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    gray[i] = bitmap[o + 2] * 0.299 + bitmap[o + 1] * 0.587 + bitmap[o] * 0.114;
  }
  const regions = [
    [Math.floor(w * 0.68), Math.floor(h * 0.005), Math.ceil(w * 0.995), Math.ceil(h * 0.18)],
    [Math.floor(w * 0.005), Math.floor(h * 0.005), Math.ceil(w * 0.32), Math.ceil(h * 0.18)],
    [Math.floor(w * 0.68), Math.floor(h * 0.82), Math.ceil(w * 0.995), Math.ceil(h * 0.995)],
    [Math.floor(w * 0.005), Math.floor(h * 0.82), Math.ceil(w * 0.32), Math.ceil(h * 0.995)],
  ];
  const radius = Math.max(3, Math.round(w / 300)); // v7.15.37 mask 外扩+1档覆盖文字抗锯齿边，减残边
  for (const [x0, y0, x1, y1] of regions) {
    const seed = new Uint8Array(w * h);
    let seeds = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * w + x, o = i * 4;
      const b = bitmap[o], g = bitmap[o + 1], r = bitmap[o + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const edge = Math.max(
        x + 1 < x1 ? Math.abs(gray[i] - gray[i + 1]) : 0,
        y + 1 < y1 ? Math.abs(gray[i] - gray[i + w]) : 0,
      );
      const logoLike = (mx > 190 && mx - mn < 55) || (mx > 175 && mx - mn > 100);
      if (edge > 42 && (logoLike || mx < 70)) { seed[i] = 1; seeds++; }
    }
    const area = Math.max(1, (x1 - x0) * (y1 - y0));
    if (!seeds || seeds / area > 0.45) continue; // 纹理太复杂时不乱修整块画面
    const dilated = _dilateMask(seed, w, h, radius, x0, y0, x1, y1);
    for (let i = 0; i < mask.length; i++) if (dilated[i]) mask[i] = 1;
  }
  return mask;
}
function inpaintBitmap(bitmap, w, h, mask) {
  const out = Buffer.from(bitmap);
  const filled = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  for (let i = 0; i < w * h; i++) if (!mask[i]) filled[i] = 1;
  const enqueue = (i) => { if (mask[i] && !filled[i]) { filled[i] = 2; queue[tail++] = i; } };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!mask[i]) continue;
    if ((x > 0 && filled[i - 1] === 1) || (x + 1 < w && filled[i + 1] === 1)
      || (y > 0 && filled[i - w] === 1) || (y + 1 < h && filled[i + w] === 1)) enqueue(i);
  }
  while (head < tail) {
    const i = queue[head++], x = i % w, y = Math.floor(i / w), o = i * 4;
    let sb = 0, sg = 0, sr = 0, n = 0;
    const visit = (j) => {
      if (filled[j] !== 1) return;
      const oo = j * 4; sb += out[oo]; sg += out[oo + 1]; sr += out[oo + 2]; n++;
    };
    if (x > 0) visit(i - 1);
    if (x + 1 < w) visit(i + 1);
    if (y > 0) visit(i - w);
    if (y + 1 < h) visit(i + w);
    if (n) { out[o] = Math.round(sb / n); out[o + 1] = Math.round(sg / n); out[o + 2] = Math.round(sr / n); out[o + 3] = 255; }
    filled[i] = 1;
    if (x > 0) enqueue(i - 1);
    if (x + 1 < w) enqueue(i + 1);
    if (y > 0) enqueue(i - w);
    if (y + 1 < h) enqueue(i + w);
  }
  return out;
}
function _nativeImage() {
  try {
    const electron = require('electron');
    return electron && electron.nativeImage ? electron.nativeImage : null;
  } catch { return null; }
}
/** 抽样检测文字 mask（2fps PNG + nativeImage）：决定要不要处理。
 * 返回 true/false；无 nativeImage 或检测失败返回 null（未知）。
 * 没检测到 = 绝不重编码（此前 STTN 路径绕过检测、无字幕也整片重编变糊）。 */
async function detectTextMaskSample(inPath, modes, info) {
  const nativeImage = _nativeImage();
  if (!nativeImage) return null;
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-detect-'));
  try {
    await runFfmpeg(['-v', 'error', '-y', '-i', inPath, '-vf', 'fps=2', framePattern(dir)]);
    const frames = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort();
    if (!frames.length) return null;
    for (const f of frames) {
      const img = nativeImage.createFromPath(path.join(dir, f));
      if (!img || img.isEmpty()) continue;
      const size = img.getSize();
      const bitmap = img.toBitmap();
      for (const mode of modes) {
        const mask = mode === 'watermark'
          ? buildWatermarkMask(bitmap, size.width, size.height)
          : buildSubtitleMask(bitmap, size.width, size.height);
        if (mask.some((v) => v)) return true;
      }
    }
    return false;
  } catch { return null; } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/**
 * 去字幕/去水印（可双开关合并）：至多一次视频编码。
 *  - 先抽样检测：没检测到文字 → {skipped:true}，原文件不动、零编码
 *    （任意时长都跳过；旧版 >15s 分块时没检测到也逐块重编码）。
 *  - 单模式且检测到 → STTN 一次 crf14（原分辨率原帧率）；
 *    STTN 不可用/失败 → 本机逐帧补画一次编码。
 *  - 双模式（字幕+水印）→ 本机逐帧双 mask 合并、PNG 中间帧、
 *    一次 crf14 编码（STTN 双遍=两次编码，是变糊主因，不再走）。
 *  - 本机路径保原帧率（不四舍五入 fps）、音轨 copy 不重编。
 *  - 无检测器又无 STTN → skipped 明示，不盲目 delogo 整片重编。
 * opts: {modes:['subtitle'|'watermark'], mode, engine, onProgress, isCancelled}
 * 返回 outPath 或 {skipped:true, reason} 或 {engine,path}（STTN）。
 */
async function removeTextInpaintMulti(inPath, outPath, opts) {
  assertDistinct(inPath, outPath, '去字幕/水印');
  const o = opts || {};
  const modes = (o.modes && o.modes.length ? o.modes : [o.mode === 'watermark' ? 'watermark' : 'subtitle'])
    .filter((m, i, a) => (m === 'subtitle' || m === 'watermark') && a.indexOf(m) === i);
  const info = await probeVideo(inPath);
  if (!info.duration || !info.width || !info.height) {
    throw new Error('读不到视频信息，无法去' + (modes.includes('watermark') && modes.length === 1 ? '水印' : '字幕'));
  }
  const detected = o.skipDetect ? true : await detectTextMaskSample(inPath, modes, info);
  if (detected === false) return { skipped: true, reason: 'no-mask', encodes: 0 };
  if (modes.length === 1 && o.engine !== 'local') {
    try {
      const sttn = require('./sttn');
      const r = await sttn.trySttn(inPath, outPath, modes[0]);
      if (r) return { ...r, encodes: 1 };
    } catch (e) {
      if (o.onProgress) o.onProgress(0); /* STTN失败回落本机补画 */
    }
  }
  const nativeImage = _nativeImage();
  if (!nativeImage) {
    // 无检测/补画能力时不盲目整片重编码糊掉成片，如实跳过
    return { skipped: true, reason: 'no-detector', encodes: 0 };
  }
  const fps = info.fps > 0 ? info.fps : 30; // 原帧率，不四舍五入
  const workDir = outPath + '.inpaint-' + process.pid + '-' + Date.now();
  const frameDir = path.join(workDir, 'frames');
  fs.mkdirSync(frameDir, { recursive: true });
  let anyMask = false;
  try {
    await runFfmpeg(['-v', 'error', '-y', '-i', inPath, '-vf', 'fps=' + fps, framePattern(frameDir)]);
    const frames = fs.readdirSync(frameDir).filter((f) => f.endsWith('.png')).sort();
    if (!frames.length) throw new Error('抽帧失败，无法去字幕/水印');
    for (let i = 0; i < frames.length; i++) {
      if (o.isCancelled && o.isCancelled()) throw new Error('已取消');
      const fp = path.join(frameDir, frames[i]);
      const img = nativeImage.createFromPath(fp);
      if (!img || img.isEmpty()) continue;
      const size = img.getSize();
      let bitmap = img.toBitmap();
      let repaired = false;
      for (const mode of modes) {
        const mask = mode === 'watermark'
          ? buildWatermarkMask(bitmap, size.width, size.height)
          : buildSubtitleMask(bitmap, size.width, size.height);
        const maskCount = mask.reduce((a, v) => a + v, 0);
        const maskRatio = maskCount / Math.max(1, size.width * size.height);
        if (maskRatio > 0.12) return { skipped: true, reason: 'mask-too-large', encodes: 0, maskRatio }; // v7.15.21 命中面积超阈值 fail-closed，不抹主体
        if (maskCount) { bitmap = inpaintBitmap(bitmap, size.width, size.height, mask); repaired = true; }
      }
      if (repaired) {
        anyMask = true;
        const outImg = nativeImage.createFromBitmap(bitmap, { width: size.width, height: size.height });
        fs.writeFileSync(fp, outImg.toPNG()); // PNG 无损中间帧
      }
      if (o.onProgress) o.onProgress(((i + 1) / frames.length) * 100);
    }
    if (!anyMask) return { skipped: true, reason: 'no-mask', encodes: 0 };
    const args = ['-v', 'error', '-y', '-framerate', String(fps), '-i', framePattern(frameDir),
      '-i', inPath, '-map', '0:v:0'];
    if (info.hasAudio) args.push('-map', '1:a:0');
    args.push('-t', info.duration.toFixed(3),
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p');
    if (info.hasAudio) args.push('-c:a', 'copy'); else args.push('-an');
    args.push('-movflags', '+faststart', outPath);
    await runFfmpeg(args);
    return { path: outPath, engine: modes.length > 1 ? 'local-combined' : 'local', encodes: 1 };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function removeTextInpaint(inPath, outPath, opts) {
  const o = opts || {};
  return removeTextInpaintMulti(inPath, outPath, { ...o, modes: [o.mode === 'watermark' ? 'watermark' : 'subtitle'] });
}

module.exports = {
  _runFfmpegRaw: runFfmpeg, _parseProbeStderr: parseProbeStderr, _ffmpegFailure: ffmpegFailure, _framePattern: framePattern, _samePath: samePath,
  _pngSize: pngSize, _evaluateQuadrants: evaluateQuadrants, _upscaleBlackBlockGate: upscaleBlackBlockGate,
  resolveFfmpeg, ffmpegExists, probeDuration, probeVideo, extractFrame, extractTailFrame, extractAudio, extractAudioSegment,
  decodeAudio, speechBounds, planTrim, trimTake, assemble, assemblePlanned,
  pressHighlights, extractProductCrop,
  trimToDuration, enhanceVideo, enhanceVideoAI, findRealEsrgan, muxOriginalAudio, reverseAnalyze, makeAnalysisProxy, preprocessVideo, mixVideos,
  detectScenes, cutClip, splitByScenes, burnSubtitleText, buildBurnFilter, speedClip, buildSubtitleMask, buildWatermarkMask, inpaintBitmap, removeTextInpaint, removeTextInpaintMulti, detectTextMaskSample,
  UPLOAD_TARGET_BYTES, planUploadCompress, compressForUpload,
  postProcessState, applyPostProcessState, sha256File,
  REVERSE_MAX_BYTES, REVERSE_MAX_SECONDS, REVERSE_MAX_SHOTS,
  validateReverseInput, assertReverseInput,
};

'use strict';
/* 媒体/本地工具审计专项（v7.15.6）：真 ffmpeg 小样本 + 假引擎复现后修复的证实 bug。
   覆盖：变速减速截断、混剪丢声、QC 音轨/时长门、% 路径帧序列、烧字幕非 mp4、
   上传压缩残缺缓存、STTN 降档/丢音轨、抖音垃圾输入外发/下载崩进程/残留、
   ffmpeg/引擎超时、同路径覆盖守卫、切段参数、抽帧残留。
   假引擎只验适配层校验，不证明真引擎效果。 */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { execFileSync } = require('child_process');
const media = require('../src/media');
const qc = require('../src/quality-check');
const dy = require('../src/douyin-parse');
const asr = require('../src/local-asr');
const rife = require('../src/rife');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; console.log('ok', m); };
const rejects = async (fn, re, m) => {
  let err = null;
  try { await fn(); } catch (e) { err = e; }
  ok(err && re.test(err.message), m + (err ? '' : '（未抛错）'));
};

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '中文 #100% 空格-audit-'));
  const mk = (name, args) => {
    const p = path.join(dir, name);
    execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, p]);
    return p;
  };
  const src = mk('源 片.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']);
  const silent = mk('silent.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30:duration=2',
    '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p']);

  // 1 变速：减速 2s→4s 不再被截回 2s；加速 3s→1s 时长对
  const slow = path.join(dir, 'slow.mp4');
  await media.speedClip(src, slow, 0, 2, 4);
  const slowInfo = await media.probeVideo(slow);
  ok(slowInfo.duration > 3.7 && slowInfo.duration < 4.3 && slowInfo.hasAudio,
    'speedClip 减速2→4s 时长=' + slowInfo.duration.toFixed(2));
  const fast = path.join(dir, 'fast.mp4');
  await media.speedClip(src, fast, 0, 3, 1);
  const fastInfo = await media.probeVideo(fast);
  ok(fastInfo.duration > 0.8 && fastInfo.duration < 1.3, 'speedClip 加速3→1s 时长=' + fastInfo.duration.toFixed(2));
  await rejects(() => media.speedClip(src, path.join(dir, 'x.mp4'), 0, 0, 1), /不合法/, 'speedClip 源时长0拒绝');
  await rejects(() => media.cutClip(src, path.join(dir, 'x.mp4'), 0, 0), /不合法/, 'cutClip 时长0拒绝（旧版出262字节空文件）');
  await rejects(() => media.cutClip(src, src, 0, 1), /相同/, 'cutClip 输出=输入拒绝覆盖原片');
  await rejects(() => media.enhanceVideo(src, src, '720P', 30), /相同/, 'enhanceVideo 输出=输入拒绝');
  await rejects(() => media.assemblePlanned([src, src], [null, null], src, {}), /相同/, 'assemble 输出=片段拒绝');

  // 2 抽帧：超时长失败且不留残留旧图；% 文件名写到指定名
  const stale = path.join(dir, 'stale.jpg');
  fs.writeFileSync(stale, 'STALE');
  await rejects(() => media.extractFrame(src, stale, 999), /抽帧|ffmpeg/, 'extractFrame 超时长报错');
  ok(!fs.existsSync(stale), 'extractFrame 失败不留残留旧图');
  const frame = path.join(dir, 'f.jpg');
  await media.extractFrame(src, frame, 1);
  const pctImg = path.join(dir, 'frame%03d.jpg');
  await media.pressHighlights(frame, pctImg);
  ok(fs.existsSync(pctImg) && !fs.existsSync(path.join(dir, 'frame001.jpg')),
    'pressHighlights %03d 文件名写到指定路径');

  // 3 % 目录帧序列（去字幕/超分抽帧同款路径）
  const pctDir = path.join(dir, 'frames');
  fs.mkdirSync(pctDir);
  await media._runFfmpegRaw(['-v', 'error', '-y', '-i', src, '-vf', 'fps=2', media._framePattern(pctDir)]);
  ok(fs.readdirSync(pctDir).filter((f) => f.endsWith('.png')).length >= 5,
    '% 目录 framePattern 抽帧成功（中文/#/%/空格路径）');

  // 4 混剪：一条无声不丢全部声音；无转场+交叉溶解都保声
  for (const tr of ['无转场', '交叉溶解 0.12 秒']) {
    const o = path.join(dir, 'mix-' + (tr === '无转场' ? 'a' : 'b') + '.mp4');
    await media.mixVideos([src, silent], o, { transition: tr, ratio: '跟随第一条' });
    const mi = await media.probeVideo(o);
    ok(mi.hasAudio && mi.duration > 4.5, 'mixVideos ' + tr + ' 一条无声仍保声 时长=' + mi.duration.toFixed(2));
  }

  // 5 QC：无声版/截断版判不合格，同文件通过，SSIM 取汇总
  const noaudio = mk('noaudio.mp4', ['-i', src, '-an', '-c:v', 'copy']);
  ok((await qc.compareQuality(src, noaudio, {})).level === 'bad', 'QC 音轨丢失判不合格（旧版SSIM=1通过）');
  const trunc = mk('trunc.mp4', ['-i', src, '-t', '2.5', '-c', 'copy']);
  ok((await qc.compareQuality(src, trunc, {})).level === 'bad', 'QC 时长截断3→2.5s判不合格（旧版SSIM=0.986通过）');
  const qSame = await qc.compareQuality(src, src, { excludeTextBands: true });
  ok(qSame.level === 'ok' && qSame.ssim >= 0.98, 'QC 同文件通过 SSIM=' + qSame.ssim);
  ok(qc.parseSsim('SSIM All:0.5\nSSIM Y:0.99 All:0.987') === 0.987, 'parseSsim 取末尾汇总');

  // 6 烧字幕 .mov 输入不再输出=输入
  const mov = path.join(dir, 'in.mov');
  fs.copyFileSync(src, mov);
  const burned = await media.burnSubtitleText(mov, '你好世界，这是一句字幕。');
  ok(burned !== mov && fs.existsSync(burned) && (await media.probeVideo(burned)).hasAudio,
    'burnSubtitleText .mov 输出 _字幕.mp4 且保声');

  // 7 上传压缩：残缺缓存不复用
  const huge = path.join(dir, 'huge.mp4');
  const fd = fs.openSync(huge, 'w'); fs.ftruncateSync(fd, 46 * 1024 * 1024); fs.closeSync(fd);
  fs.writeFileSync(path.join(dir, 'huge_upload.mp4'), 'GARBAGE-NOT-VIDEO');
  await rejects(() => media.compressForUpload(huge), /自动压缩失败|仍有/,
    'compressForUpload 垃圾缓存不复用、真压失败如实报错');
  ok(!fs.existsSync(path.join(dir, 'huge_upload.mp4')), 'compressForUpload 失败删残缺产物');

  // 8 AI 超分假引擎：音轨短于画面不再截画面（旧版 -shortest 3s→1s）
  const shortAud = mk('shortaud.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30:duration=3',
    '-f', 'lavfi', '-i', 'sine=duration=1', '-map', '0:v', '-map', '1:a',
    '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac']);
  const fakeExe = path.join(dir, 'fake-esrgan.sh');
  fs.writeFileSync(fakeExe, '#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -i) IN=$2;shift 2;; -o) OUT=$2;shift 2;; *) shift;; esac; done\ncp "$IN"/*.png "$OUT"/\n', { mode: 0o755 });
  const enhAi = path.join(dir, 'enhai.mp4');
  await media.enhanceVideoAI(shortAud, enhAi, '720P', 30, { exePath: fakeExe });
  const enhInfo = await media.probeVideo(enhAi);
  ok(enhInfo.duration > 2.7 && enhInfo.hasAudio, 'enhanceVideoAI 音轨1s/画面3s 不截画面 时长=' + enhInfo.duration.toFixed(2));

  // 9 ffmpeg 超时强杀
  const t0 = Date.now();
  await rejects(() => media._runFfmpegRaw(
    ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=60:duration=600',
      '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '14', path.join(dir, 'hang.mp4')],
    { timeoutMs: 800 }), /超时/, 'ffmpeg 超时强杀报错');
  ok(Date.now() - t0 < 15000, 'ffmpeg 超时及时返回 ' + (Date.now() - t0) + 'ms');

  // 10 STTN 假引擎：降档拒绝；同分辨率丢音轨自动回贴原声
  const res = path.join(dir, 'res');
  const sroot = path.join(res, 'sttn-bin', 'linux');
  fs.mkdirSync(path.join(sroot, 'weights'), { recursive: true });
  try { fs.symlinkSync('/usr/bin/python3', path.join(sroot, 'python3')); } catch { /* 已有 */ }
  fs.writeFileSync(path.join(sroot, 'weights', 'sttn_transformer.onnx.data'), 'x');
  const writeRunner = (vf) => fs.writeFileSync(path.join(sroot, 'run_sttn.py'),
    'import subprocess,sys,os\nout=sys.argv[sys.argv.index("-o")+1]; inp=sys.argv[2]\n'
    + 'subprocess.run(["ffmpeg","-v","error","-y","-i",inp,"-vf","' + vf + '","-an","-c:v","libx264","-crf","14",os.path.join(out,"clean.mp4")],check=True)\n');
  process.resourcesPath = res;
  delete require.cache[require.resolve('../src/sttn')];
  const sttn = require('../src/sttn');
  writeRunner('scale=180:320');
  await rejects(() => sttn.trySttn(src, path.join(dir, 'sttn1.mp4'), 'subtitle'), /降档/,
    'STTN 输出降档拒绝（回落本机补画）');
  ok(!fs.readdirSync(dir).some((f) => f.includes('.sttn-out-')), 'STTN 失败不留临时目录');
  writeRunner('null');
  const sttnOut = path.join(dir, 'sttn2.mp4');
  const sr = await sttn.trySttn(src, sttnOut, 'subtitle');
  const si = await media.probeVideo(sttnOut);
  ok(sr && sr.engine === 'STTN' && si.width === 360 && si.hasAudio,
    'STTN 丢音轨自动回贴原声 ' + si.width + 'x' + si.height + ' hasAudio=' + si.hasAudio);

  // 11 本地转写：日志行不污染台词；假引擎超时
  ok(asr.parseSherpaOutput('{"text":"你好"}\nlog noise\n{"text":"世界"}') === '你好世界',
    'parseSherpaOutput 忽略非JSON日志行');
  const aroot = path.join(res, 'asr-bin');
  fs.mkdirSync(path.join(aroot, 'linux'), { recursive: true });
  fs.writeFileSync(path.join(aroot, 'linux', 'sherpa-onnx-offline'),
    '#!/bin/sh\nsleep 5\necho \'{"text":"你好"}\'\n', { mode: 0o755 });
  fs.writeFileSync(path.join(aroot, 'model.int8.onnx'), 'x');
  fs.writeFileSync(path.join(aroot, 'tokens.txt'), 'x');
  await rejects(() => asr.transcribeLocal(src, { timeoutMs: 600 }), /超时/, '本地转写超时强杀');
  process.resourcesPath = undefined;

  // 12 RIFE 帧率钳制（旧版 100000fps 无限算）
  const rifeOut = path.join(dir, 'rife120.mp4');
  const rr = await rife.interpolateTo60(silent, rifeOut, { targetFps: 100000 });
  ok(rr.targetFps === 120 && (await media.probeVideo(rifeOut)).fps >= 110,
    'RIFE targetFps 钳到120 实际fps=' + (await media.probeVideo(rifeOut)).fps);

  // 13 抖音：垃圾输入不外发；下载 HTML 拒绝/残留清理/目录自动建
  const realFetch = global.fetch;
  const calls = [];
  global.fetch = async (u) => {
    calls.push(String(u));
    return { ok: true, status: 200, url: String(u), headers: { get: () => null },
      text: async () => '{"code":500,"msg":"fail"}' };
  };
  const garbage = await dy.parseDouyinVideo('这不是链接 /Users/secret/file.mp4');
  ok(!garbage.ok && calls.length === 0, '抖音垃圾输入不发任何网络请求（不外发本机路径）');
  global.fetch = async () => ({ ok: true, status: 200,
    headers: { get: (h) => (h === 'content-type' ? 'text/html' : null) },
    body: (async function* () { yield Buffer.from('<html>error</html>'); })() });
  const htmlDest = path.join(dir, 'html.mp4');
  await rejects(() => dy.downloadVideo('https://example.com/v.mp4', htmlDest, 0), /不是视频/,
    'downloadVideo HTML 冒充视频拒绝');
  ok(!fs.existsSync(htmlDest), 'downloadVideo HTML 不留文件');
  global.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null },
    body: (async function* () { yield Buffer.alloc(1000); throw new Error('conn reset'); })() });
  const partialDest = path.join(dir, 'sub', 'partial.mp4');
  await rejects(() => dy.downloadVideo('https://example.com/v.mp4', partialDest, 0), /conn reset/,
    'downloadVideo 中途断开报错（不崩进程）');
  ok(!fs.existsSync(partialDest), 'downloadVideo 失败删残留半截文件');
  await rejects(() => dy.downloadVideo('file:///etc/passwd', path.join(dir, 'x.mp4'), 0), /不合法/,
    'downloadVideo 非 http 地址拒绝');
  global.fetch = realFetch;

  // 14 按镜头切分：过短段并入不挖洞
  const clips = await media.splitByScenes(src, path.join(dir, 'scenes'), [1, 1.1]);
  ok(clips.length === 2 && clips[0].start === 0 && clips[1].start === 1
    && Math.abs(clips[1].end - 3) < 0.01, 'splitByScenes 覆盖连续不挖洞 ' + JSON.stringify(clips.map((c) => [c.start, c.end])));

  // 15 反推纯音频如实报错；场景阈值校验
  const aud = mk('aud.mp3', ['-f', 'lavfi', '-i', 'sine=duration=2', '-c:a', 'libmp3lame']);
  await rejects(() => media.reverseAnalyze(aud, path.join(dir, 'rev')), /无法反推/, 'reverseAnalyze 纯音频报错');
  await rejects(() => media.detectScenes(src, NaN), /阈值/, 'detectScenes NaN 阈值报错');

  // 16 预处理裁切偶数尺寸 + 保声
  const prep = path.join(dir, 'prep.mp4');
  await media.preprocessVideo(src, prep, { wm: '边缘裁切', sub: '擦除字幕带' });
  const pi = await media.probeVideo(prep);
  ok(pi.width % 2 === 0 && pi.height % 2 === 0 && pi.hasAudio,
    'preprocess 裁切偶数尺寸保声 ' + pi.width + 'x' + pi.height);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('v7156-media-audit', n, 'passed');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });

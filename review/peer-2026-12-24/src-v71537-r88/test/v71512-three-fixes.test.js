const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const media = require('../src/media');
const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
(async () => {
  // 1 模板墙：IO + 首屏补扫 + 悬停/静音补加载，旧 observer 断开
  ok(app.includes('function ensureWallVideo(card)'), 'ensureWallVideo');
  ok(app.includes('function playWallVideo(card)'), 'playWallVideo');
  ok(app.includes('sweepVisibleWallVideos(cards)'), '首屏补扫');
  ok(app.includes('grid.__wallObs.disconnect()'), '旧 observer 断开');
  ok(app.includes("c.addEventListener('mouseenter', function () { playWallVideo(c); })"), '悬停补加载播放');
  ok(app.includes('c.__wallWantPlay = false'), '移出取消待播放');
  ok(app.includes('ensureWallVideo(wcard)'), '静音点击补加载');
  ok(!app.includes('if (v && v.src) { var pr = v.play()'), '旧悬停无兜底已删');

  // 2 本机诊断：解析多流/封面流、缺文件、坏文件、命令失败不甩整条命令
  const parsed = media._parseProbeStderr([
    'Duration: 00:00:16.04, start: 0.000000, bitrate: 1000 kb/s',
    'Stream #0:0: Video: mjpeg, yuvj420p, 320x320, 25 fps (attached pic)',
    'Stream #0:1: Video: h264, yuv420p, 720x1280, 30 fps',
    'Stream #0:2: Audio: aac, 44100 Hz',
  ].join('\n'));
  assert.deepStrictEqual([parsed.width, parsed.height, parsed.fps, parsed.hasAudio], [720, 1280, 30, true]); n++;
  const missing = await media.probeVideo(path.join(os.tmpdir(), 'aifuke-no-such-file-71512.mp4'));
  ok(missing.stage === 'source-missing' && /不存在或已被移走/.test(missing.error), '缺文件阶段');
  const bad = path.join(os.tmpdir(), 'aifuke-bad-71512.mp4');
  fs.writeFileSync(bad, 'not a video');
  const badInfo = await media.probeVideo(bad);
  ok(!badInfo.height && /不是显卡\/Vulkan 阶段/.test(badInfo.error), '坏文件不误报显卡: ' + badInfo.error);
  let aiErr = '';
  try { await media.enhanceVideoAI(bad, bad + '.out.mp4', '1080P', 30, { exePath: process.execPath }); }
  catch (e) { aiErr = e.message; }
  ok(/AI超分未开始/.test(aiErr) && !/读不到源视频分辨率，无法AI超分/.test(aiErr), 'AI超分真实阶段: ' + aiErr);
  let ffErr = '';
  try { await media._runFfmpegRaw(['-v', 'error', '-i', bad, '-vf', 'scale=bad', '-y', bad + '.x.mp4'], { stage: '快速放大编码' }); }
  catch (e) { ffErr = e.message; }
  ok(/快速放大编码/.test(ffErr) && !/Command failed/.test(ffErr), 'ffmpeg 失败不甩整条命令: ' + ffErr);
  const spawnErr = media._ffmpegFailure({ code: 'ENOENT', syscall: 'spawn ffmpeg.exe' }, '', 'ffmpeg.exe', ['-i', 'a.mp4', 'b.mp4'], 0, '探查源视频');
  ok(spawnErr.stage === 'ffmpeg-spawn' && /杀毒软件拦截/.test(spawnErr.message), '启动失败可操作提示');
  const emptyErr = media._ffmpegFailure({ code: 1 }, '', 'ffmpeg.exe', ['-i', 'a.mp4', 'b.mp4'], 0, '快速放大编码');
  ok(/没有返回错误详情/.test(emptyErr.message) && /输出文件正被播放器占用/.test(emptyErr.message) && !/Command failed/.test(emptyErr.message), '空 stderr 给候选原因');
  try { fs.unlinkSync(bad); } catch {}

  // 3 本机任务标签：旧任务残留 Wan 也不贴付费模型名
  ok(app.includes("if (t.kind === 'enh') return '本机处理 · '"), 'enh 本机标签');
  ok(app.includes('var modelName = localLabel || t.model'), 'taskItem 类型守卫');
  ok(app.includes("localTaskLabel(t) : '') || t.model"), 'vm 类型守卫');
  ok(app.includes("t.ratio && t.kind !== 'enh'"), 'enh 不贴写死比例');
  const helper = app.match(/function localTaskLabel\(t\) \{[\s\S]*?\n  \}/)[0];
  const localTaskLabel = eval('(' + helper.replace('function localTaskLabel', 'function') + ')');
  assert.strictEqual(localTaskLabel({ kind: 'enh', kindData: { mode: 'fast' }, model: 'Wan 3.0' }), '本机处理 · 快速放大（免费）'); n++;
  assert.strictEqual(localTaskLabel({ kind: 'enh', kindData: { mode: 'ai' } }), '本机处理 · AI超分（免费）'); n++;
  assert.strictEqual(localTaskLabel({ kind: 'r11', model: 'Wan 3.0' }), ''); n++;
  console.log('v71512-three-fixes', n, '项全过');
})().catch((e) => { console.error(e); process.exit(1); });

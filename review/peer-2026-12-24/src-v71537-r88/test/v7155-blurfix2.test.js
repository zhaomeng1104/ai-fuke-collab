'use strict';
/* 成片糊根治专项：无处理直存原文件（哈希一致）、必须处理只一次编码
   crf14+原分辨率原帧率、没检测到不编码、SSIM<0.98 判不合格回滚。
   真 ffmpeg 合成片实测，不付费生成。 */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const media = require('../src/media');
const qc = require('../src/quality-check');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; console.log('ok', m); };
const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blurfix2-'));
  const src = path.join(dir, 'src.mp4');
  // 720x1280 60fps 3s 带声音（模拟官网成片规格）
  execFileSync('ffmpeg', ['-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=60:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
    '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
  const info = await media.probeVideo(src);
  ok(info.width === 720 && info.height === 1280 && Math.round(info.fps) === 60, '源片 720x1280 60fps');

  // 1 单段无处理：零编码复制，哈希一致真无损
  const out1 = path.join(dir, 'out1.mp4');
  const r1 = await media.assemblePlanned([src], [await media.planTrim(src, null)], out1, { targetDuration: 3 });
  ok(r1.copied && r1.encodes === 0 && hash(out1) === hash(src), '单段无处理直存原文件哈希一致');

  // 2 单段裁切+裁尾：一次编码，保分辨率帧率
  const out2 = path.join(dir, 'out2.mp4');
  const r2 = await media.assemblePlanned([src],
    [{ head: 0.5, end: 3, duration: 3, needsTrim: true }], out2, { targetDuration: 2 });
  const i2 = await media.probeVideo(out2);
  ok(r2.encodes === 1 && i2.width === 720 && i2.height === 1280 && Math.round(i2.fps) === 60
    && i2.duration > 1.8 && i2.duration < 2.2, '单段裁切一次编码保720x1280/60fps/时长2s');

  // 3 多段拼接：一次编码，不降到 768x1360/30fps
  const small = path.join(dir, 'small.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', src, '-vf', 'scale=540:960',
    '-c:v', 'libx264', '-crf', '18', '-c:a', 'copy', small]);
  const out3 = path.join(dir, 'out3.mp4');
  const r3 = await media.assemblePlanned([src, small], [null, null], out3, {});
  const i3 = await media.probeVideo(out3);
  ok(r3.encodes === 1 && i3.width === 720 && i3.height === 1280 && Math.round(i3.fps) === 60
    && i3.duration > 5.5 && i3.duration < 6.1, '多段拼接一次编码保最大分辨率/原帧率');

  // 4 assemble 兼容入口同样保规格
  const out4 = path.join(dir, 'out4.mp4');
  await media.assemble([src, src], out4, '9:16');
  const i4 = await media.probeVideo(out4);
  ok(i4.width === 720 && Math.round(i4.fps) === 60, 'assemble 不再写死768x1360/30fps');

  // 5 能量谷：全程有声不裁；尾部静音才裁
  const loud = await media.planTrim(src, null);
  ok(!loud.needsTrim, '全程有声 planTrim 不裁');
  const tail = path.join(dir, 'tail.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-filter_complex', '[1:a]apad=whole_dur=4[a]', '-map', '0:v', '-map', '[a]',
    '-c:v', 'libx264', '-crf', '20', '-c:a', 'aac', '-t', '4', tail]);
  const tailPlan = await media.planTrim(tail, null);
  ok(tailPlan.needsTrim && tailPlan.end < 3, '尾部静音 planTrim 判定裁切');

  // 6 预处理无处理：复制真无损
  const out6 = path.join(dir, 'out6.mp4');
  await media.preprocessVideo(src, out6, { wm: '不处理', sub: '不处理' });
  ok(hash(out6) === hash(src), 'preprocess 无处理复制原文件');

  // 7 去字幕/水印：沙箱无检测器无 STTN → 跳过不编码、不生成糊文件
  const out7 = path.join(dir, 'out7.mp4');
  const r7 = await media.removeTextInpaintMulti(src, out7, { modes: ['subtitle', 'watermark'] });
  ok(r7.skipped && r7.encodes === 0 && !fs.existsSync(out7), '无检测能力跳过不盲目重编码');

  // 8 SSIM：同文件=1 通过；降档判不合格；重糊判不合格；crf14 一次编码通过
  const qSame = await qc.compareQuality(src, src, { excludeTextBands: true });
  ok(qSame.level === 'ok' && qSame.ssim >= 0.98, 'SSIM 同文件通过 ' + qSame.ssim);
  const qDown = await qc.compareQuality(src, small, { excludeTextBands: true });
  ok(qDown.level === 'bad', 'SSIM 降分辨率判不合格回滚');
  const blurred = path.join(dir, 'blurred.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', src, '-vf', 'boxblur=12:2',
    '-c:v', 'libx264', '-crf', '28', '-c:a', 'copy', blurred]);
  const qBlur = await qc.compareQuality(src, blurred, { excludeTextBands: true });
  ok(qBlur.level === 'bad' && qBlur.ssim < 0.98, 'SSIM 重糊判不合格 ' + qBlur.ssim);
  const qCrf14 = await qc.compareQuality(src, out2, { excludeTextBands: true });
  console.log('  crf14裁切SSIM(时移0.5s仅参考)=', qCrf14.ssim);
  const reenc = path.join(dir, 'reenc.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', src,
    '-c:v', 'libx264', '-crf', '14', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'copy', reenc]);
  const qRe = await qc.compareQuality(src, reenc, { excludeTextBands: true });
  ok(qRe.level === 'ok' && qRe.ssim >= 0.98, 'SSIM crf14一次编码通过 ' + qRe.ssim);
  ok(qc.verdict(0.979).level === 'bad' && qc.verdict(0.98).level === 'ok', 'SSIM 门槛0.98');

  // 9 回贴原声：画面 copy、时长对齐音轨也 copy
  const out9 = path.join(dir, 'out9.mp4');
  await media.muxOriginalAudio(reenc, src, out9);
  const i9 = await media.probeVideo(out9);
  ok(i9.hasAudio && Math.abs(i9.duration - 3) < 0.3, '回贴原声 copy 完成');

  // 10 静态链路：pipeline 不再叠 trimTake/assemble/trimToDuration、双开关合并一次
  const pipe = fs.readFileSync(path.join(__dirname, '../src/pipeline.js'), 'utf8');
  const trimAssemble = pipe.slice(pipe.indexOf('async trimAndAssemble'), pipe.indexOf('/** 外部复刻上下文'));
  ok(!trimAssemble.includes('media.trimTake') && !trimAssemble.includes('media.trimToDuration')
    && trimAssemble.includes('media.assemblePlanned'), 'pipeline 裁切装配合并一次编码');
  const post = pipe.slice(pipe.indexOf('async postProcessSwitches'), pipe.indexOf('async trimAndAssemble'));
  ok((post.match(/media\.removeTextInpaintMulti\(/g) || []).length === 1
    && post.includes("qc.level === 'bad'") && post.includes('excludeTextBands'),
  'pipeline 双开关合并一次+SSIM回滚');
  const mediaSrc = fs.readFileSync(path.join(__dirname, '../src/media.js'), 'utf8');
  ok(!/scale=768|\? 768|1360 :/.test(mediaSrc), 'media 无写死降档尺寸');
  ok(!/'-crf', ?'(16|18|20|23|28)'/.test(mediaSrc), 'media 编码全 crf14');
  ok(mediaSrc.includes("reason: 'no-mask'") && mediaSrc.includes("'%06d.png'"), '没检测到跳过+PNG中间帧');
  const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  ok(main.includes('assemblePlanned') && main.includes('buildBurnFilter')
    && !main.includes('media.burnSubtitleText(finalPath'), '模板拼接裁尾烧字幕合并一次编码');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('v7155-blurfix2', n, 'passed');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });

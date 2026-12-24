'use strict';
/* tile320 黑块闸门（2026-12-21 真机基准 RX 560 XT 4GB）：
   tile 320 安全提速约5%；352 起显存溢出静默黑块；双进程 OOM。
   闸门一：配置默认 320、硬拦 >320 与多进程；
   闸门二：超分后尺寸=源x倍率 + 四象限黑块检测，损坏拦截不交付。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { UPSCALE_CONFIG, MAX_SAFE_TILE, resolveUpscaleConfig, upscaleArgs } = require('../src/upscale-config');
const media = require('../src/media');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

ok(UPSCALE_CONFIG.tile === 320 && MAX_SAFE_TILE === 320, 'default tile 320');
ok(resolveUpscaleConfig().tile === 320, 'resolve default 320');
ok(resolveUpscaleConfig({ tile: 256 }).tile === 256, 'tile 256 allowed');
ok(resolveUpscaleConfig({ tile: 320 }).tile === 320, 'tile 320 allowed');
for (const bad of [321, 352, 400, 512, 0, -1, 320.5]) {
  assert.throws(() => resolveUpscaleConfig({ tile: bad }), /tile/, 'tile ' + bad + ' blocked'); n++;
}
assert.throws(() => resolveUpscaleConfig({ tile: 352 }), /黑块/, '352 names black block'); n++;
assert.throws(() => resolveUpscaleConfig({ processes: 2 }), /单进程/, 'dual process blocked'); n++;
ok(upscaleArgs(resolveUpscaleConfig(), 'in', 'out', 4).join(' ').includes('-t 320'), 'args carry -t 320');

// 象限判定：基准黑块样本（右下源亮→输出16）必须判坏；夜景源本身黑不误杀
ok(media._evaluateQuadrants([120, 110, 100, 130], [118, 112, 99, 16]).length === 1, 'black quadrant caught');
ok(media._evaluateQuadrants([10, 12, 8, 15], [9, 11, 8, 14]).length === 0, 'dark scene not false positive');
ok(media._evaluateQuadrants([120, 110, 100, 130], [125, 108, 104, 128]).length === 0, 'healthy passes');
ok(media._evaluateQuadrants([200, 200, 200, 200], [60, 200, 200, 200]).length === 1, 'sudden drop caught');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tile320-gate-'));
  const frames = path.join(tmp, 'frames'), out = path.join(tmp, 'out');
  fs.mkdirSync(frames); fs.mkdirSync(out);
  const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
  // 源帧 64x64 全灰；健康输出 128x128 全灰（x2）；黑块输出右下象限涂黑
  ff(['-f', 'lavfi', '-i', 'color=c=gray:s=64x64', '-frames:v', '1', path.join(frames, '000001.png')]);
  ff(['-f', 'lavfi', '-i', 'color=c=gray:s=128x128', '-frames:v', '1', path.join(out, '000001.png')]);
  ok(media._pngSize(path.join(out, '000001.png')).width === 128, 'pngSize reads IHDR');
  await media._upscaleBlackBlockGate(frames, out, 64, 64, 2); n++; // 健康不抛
  ff(['-f', 'lavfi', '-i', 'color=c=gray:s=128x128', '-vf', 'drawbox=x=64:y=64:w=64:h=64:color=black:t=fill',
    '-frames:v', '1', path.join(out, '000001.png')]);
  await assert.rejects(() => media._upscaleBlackBlockGate(frames, out, 64, 64, 2), /黑块/); n++;
  // 尺寸不对（没放大）也拦截
  ff(['-f', 'lavfi', '-i', 'color=c=gray:s=64x64', '-frames:v', '1', path.join(out, '000001.png')]);
  await assert.rejects(() => media._upscaleBlackBlockGate(frames, out, 64, 64, 2), /尺寸/); n++;
  const mediaSrc = fs.readFileSync(path.join(__dirname, '..', 'src/media.js'), 'utf8');
  ok(mediaSrc.includes('upscaleBlackBlockGate(framesDir, outDir, info.width, info.height, scale)'), 'gate wired before encode');
  console.log('v71513-tile320-gate: ' + n + ' assertions passed');
})().catch((e) => { console.error(e); process.exit(1); });

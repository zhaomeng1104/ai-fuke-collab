'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const media = require('../src/media');
const { UPSCALE_CONFIG, resolveUpscaleConfig, upscaleArgs } = require('../src/upscale-config');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
(async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  ok(pkg.version === '7.15.15', 'version 7.15.13');
  ok(fs.readFileSync(path.join(__dirname, '..', 'src/main.js'), 'utf8').includes("APP_VERSION = '7.15.15'"), 'APP_VERSION');
  // probe missing: diagnostic fields present
  const miss = await media.probeVideo(path.join(os.tmpdir(), 'no-such-71513.mp4'));
  ok(miss.ok === false && miss.stage === 'source-missing', 'missing stage');
  ok(!!miss.ffmpegPath && miss.fileReadable === false && miss.manualCommand.includes(' -i '), 'missing diag');
  ok(miss.error.includes('ffmpeg 路径') && miss.error.includes('退出码') && miss.error.includes('信号') && miss.error.includes('源文件可读') && miss.error.includes('手动同命令对比'), 'missing diag text');
  // probe non-video file: parse failure carries exit code/readable/manual command
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v71513-'));
  const fake = path.join(tmp, 'fake.mp4'); fs.writeFileSync(fake, 'not a video');
  const bad = await media.probeVideo(fake);
  ok(bad.ok === false && bad.fileReadable === true && bad.fileSize === 11, 'fake readable/size');
  ok(bad.exitCode !== null && bad.manualCommand.includes(fake), 'fake exit/manual');
  ok(bad.error.includes('不是显卡/Vulkan') && bad.error.includes('手动同命令对比'), 'fake diag text');
  // upscale config table, not hardcoded in media spawn
  ok(UPSCALE_CONFIG.model === 'realesrgan-x4plus' && UPSCALE_CONFIG.tile === 320 && UPSCALE_CONFIG.processes === 1, 'config baseline');
  const args = upscaleArgs(resolveUpscaleConfig({ tile: 128, jobs: '1:2:2' }), 'in', 'out', 4);
  ok(args.includes('128') && args.includes('-j') && args.includes('1:2:2'), 'config override args');
  assert.throws(() => resolveUpscaleConfig({ tile: -1 })); n++;
  assert.throws(() => resolveUpscaleConfig({ jobs: 'bad' })); n++;
  const mediaSrc = fs.readFileSync(path.join(__dirname, '..', 'src/media.js'), 'utf8');
  ok(mediaSrc.includes('upscaleArgs(srCfg') && !mediaSrc.includes("'-t', '256'"), 'media uses config');
  ok(mediaSrc.includes('生成式增强非无损还原，耗时较长'), 'progress copy');
  const html = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/index.html'), 'utf8');
  ok(html.includes('生成式增强，非无损还原，耗时较长'), 'ui copy');
  console.log('v71513-probe-upscale: ' + n + ' assertions passed');
})().catch((e) => { console.error(e); process.exit(1); });

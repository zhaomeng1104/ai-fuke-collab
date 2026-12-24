'use strict';
/* Real-ESRGAN 管线配置表：基准结果只改这里，不散落硬编码。
   真机基准（RX 560 XT 4GB、x4plus 4x、720x1280 帧，2026-12-21）：
   tile 256→320 安全提速约 5%（21.4→20.1 秒/帧，PSNR 47.9dB）；
   tile 352 起显存溢出静默写黑块（右下象限亮度 16、PSNR 5.4dB），
   400/512 同样损坏；-j 线程无收益、双进程 OOM segfault。
   故默认 tile=320，闸门硬拦 tile>320；jobs/processes 保持默认/单进程。 */
const MAX_SAFE_TILE = 320;
const UPSCALE_CONFIG = Object.freeze({
  model: 'realesrgan-x4plus',
  tile: 320,
  jobs: null, // null=用组件默认；基准后可填如 '1:2:2'
  processes: 1,
  format: 'png',
  note: '生成式增强，非无损还原，耗时较长',
});
function resolveUpscaleConfig(overrides) {
  const o = overrides || {};
  const cfg = { ...UPSCALE_CONFIG, ...o };
  if (!Number.isInteger(cfg.tile) || cfg.tile <= 0) throw new Error('超分 tile 配置不合法：' + cfg.tile);
  if (cfg.tile > MAX_SAFE_TILE) {
    throw new Error('超分 tile=' + cfg.tile + ' 已拦截：真机实测 tile 352 起显存溢出会静默写黑块，'
      + '安全上限 ' + MAX_SAFE_TILE + '（默认 320，约比 256 快 5%）。请把 tile 降到 ' + MAX_SAFE_TILE + ' 或以下重试。');
  }
  if (cfg.jobs !== null && !/^\d+:\d+:\d+$/.test(String(cfg.jobs))) throw new Error('超分 jobs 配置不合法：' + cfg.jobs);
  if (!Number.isInteger(cfg.processes) || cfg.processes < 1) throw new Error('超分 processes 配置不合法：' + cfg.processes);
  if (cfg.processes > 1) throw new Error('超分 processes=' + cfg.processes + ' 已拦截：真机实测双进程显存溢出崩溃，只允许单进程。');
  return cfg;
}
function upscaleArgs(cfg, framesDir, outDir, scale) {
  const args = ['-i', framesDir, '-o', outDir, '-n', cfg.model, '-s', String(scale), '-f', cfg.format, '-t', String(cfg.tile)];
  if (cfg.jobs) args.push('-j', String(cfg.jobs));
  return args;
}
module.exports = { UPSCALE_CONFIG, MAX_SAFE_TILE, resolveUpscaleConfig, upscaleArgs };

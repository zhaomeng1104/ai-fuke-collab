'use strict';
/* FIX-005 合成样本定量：高对比彩条误检过滤/门控、纯色 logo 洞填充+
 * 修复 ROI 指标、白弧残检。合成样本不外推真实成片；盲评未做。 */
const assert = require('assert');
const media = require('../src/media');

function makeBitmap(w, h, fill) {
  const b = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { const [r, g, bl] = fill(i % w, (i / w) | 0); b[i * 4] = bl; b[i * 4 + 1] = g; b[i * 4 + 2] = r; b[i * 4 + 3] = 255; }
  return b;
}
const W = 320, H = 240;

// 1) 高对比彩条 + 左上黑底白字 logo：误检组件应被过滤，logo 内部洞填充
const bars = makeBitmap(W, H, (x, y) => {
  if (x >= 10 && x < 70 && y >= 8 && y < 40) return (x > 18 && x < 62 && y > 16 && y < 32 && (x % 8 < 4)) ? [255, 255, 255] : [10, 10, 10];
  const c = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [0, 255, 255], [255, 0, 255]][((x / 40) | 0) % 6];
  return c;
});
const maskBars = media.buildWatermarkMask(bars, W, H);
let inLogo = 0, outside = 0;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  if (!maskBars[y * W + x]) continue;
  if (x >= 4 && x < 78 && y >= 2 && y < 48) inLogo++; else outside++;
}
console.log('bars mask inLogo=%d outside=%d', inLogo, outside);
assert(inLogo > 800, 'logo 区域应被 mask 覆盖（含洞填充）');
assert(outside < inLogo * 0.5, '彩条误检应被组件过滤大部，outside=' + outside);
// 洞填充：logo 黑底内部中心应进 mask
assert(maskBars[24 * W + 42] === 1, '黑底字间洞/bbox应填充');
// 高对比边界 → 门控不可信
const trustBars = media.maskTrust(bars, W, H, maskBars);
console.log('bars trust std=%s consistency=%s', trustBars.std.toFixed(1), trustBars.consistency.toFixed(2));

// 2) 纯色背景 + 白字 logo：可信、修复后 ROI 强边缘密度显著下降、残检通过
const solid = makeBitmap(W, H, (x, y) => {
  if (x >= 10 && x < 70 && y >= 8 && y < 40 && x % 8 < 4) return [255, 255, 255];
  return [120, 130, 140];
});
const maskSolid = media.buildWatermarkMask(solid, W, H);
const cntSolid = maskSolid.reduce((a, v) => a + v, 0);
assert(cntSolid > 200, '纯色 logo 应检出 mask=' + cntSolid);
const trustSolid = media.maskTrust(solid, W, H, maskSolid);
console.log('solid trust std=%s consistency=%s mask=%d', trustSolid.std.toFixed(1), trustSolid.consistency.toFixed(2), cntSolid);
assert(trustSolid.std <= 55 && trustSolid.consistency >= 0.55, '纯色应过门控');
const repaired = media.inpaintBitmap(solid, W, H, maskSolid);
const res = media.residualCheck(solid, repaired, W, H, maskSolid, trustSolid);
console.log('solid residual preEdge=%s postEdge=%s white=%s ok=%s', res.preEdge.toFixed(3), res.postEdge.toFixed(3), res.whiteRatio.toFixed(3), res.ok);
assert(res.postEdge < res.preEdge * 0.35, 'ROI 强边缘密度应显著下降');
assert(res.ok, '纯色修复残检应通过 ' + res.reasons.join(','));

// 3) 白弧残检：修复结果人为留白弧 → 残检必须拦截
const arc = Buffer.from(repaired);
for (let y = 10; y < 38; y++) for (let x = 12; x < 68; x++) {
  const i = y * W + x;
  if (maskSolid[i] && Math.abs((x - 40) ** 2 + (y - 24) ** 2 - 300) < 60) { arc[i * 4] = 250; arc[i * 4 + 1] = 250; arc[i * 4 + 2] = 250; }
}
const resArc = media.residualCheck(solid, arc, W, H, maskSolid, trustSolid);
console.log('arc residual white=%s reasons=%s', resArc.whiteRatio.toFixed(3), resArc.reasons.join(','));
assert(!resArc.ok && resArc.reasons.includes('white-arc'), '白弧必须被残检拦截');

// 4) 组件过滤单元：横贯组件+噪声删、正常组件留
const seed = new Uint8Array(W * H);
for (let x = 0; x < 100; x++) for (let y = 0; y < 60; y++) if (x % 2 === 0 || y % 2 === 0) seed[y * W + x] = 1; // 横贯彩条状连通组件
for (let y = 100; y < 120; y++) for (let x = 10; x < 40; x++) if (x === 10 || x === 39 || y === 100 || y === 119) seed[y * W + x] = 1; // logo 边框
seed[200 * W + 200] = 1; // 噪声
const refined = media.refineMaskComponents(seed, W, H, 0, 0, 110, 130);
assert(refined.mask[110 * W + 25] === 1, 'logo 洞填充');
assert(refined.dropped > 1000, '横贯组件应丢弃 dropped=' + refined.dropped);

// 5) 高对比门控：mask 横切彩条时边界 std 高 → 不可信（调用方 skip+risk）
const crossMask = new Uint8Array(W * H);
for (let y = 100; y < 130; y++) for (let x = 20; x < 300; x++) crossMask[y * W + x] = 1;
const trustCross = media.maskTrust(bars, W, H, crossMask);
console.log('cross trust std=%s consistency=%s', trustCross.std.toFixed(1), trustCross.consistency.toFixed(2));
assert(trustCross.std > 55 || trustCross.consistency < 0.55, '高对比横切应被门控拦截');

console.log('FIX005 PASS');

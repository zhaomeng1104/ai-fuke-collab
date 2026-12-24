/**
 * AI 批量复刻 — v7.6 尾段根治回归测试
 * 用法：node test/v76-tail.test.js
 * 背景（2026-12-10 用户 04:32 任务）：15.09 秒原片按镜头切成 [5,6,3,2]，
 * 末段名义 2 秒、实际内容只有 1.09 秒（ceil 补齐的水分全在末段），低于
 * Wan 3.0 的 2 秒下限，模型稳不住“靴子正面悬浮”的结尾镜头，自己编了
 * 一个男人拿着靴子对着镜头的画面。修复：切点尾侧用实际时长算 +
 * 末段实际不足 minSeg 时并入前一段（并入超上限则切点前移重均分）。
 * 不用真实 key、不登录、不付费、不调生成接口：只验证分段逻辑。
 * 失败时进程退出码非 0。断言不放宽：每段名义与实际都要在 [minSeg, maxSeg] 内。
 */
'use strict';
const assert = require('assert');
const planner = require('../src/planner');

const USER_VIDEO = '/home/hatch/workspace/user/media_library/video/ca/ca425c408d2d23757fdfb4fa90817c290e53990a621ad982d1b0943c0a15d00a.mp4';

let pass = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
async function okAsync(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
/** 每段实际内容长度：前段 = 名义长度（整秒切点内），末段 = 总时长 - 前面段长和 */
function actualLens(segs, durationSec) {
  const out = [];
  let acc = 0;
  for (let i = 0; i < segs.length; i++) {
    if (i === segs.length - 1) out.push(durationSec - acc);
    else { out.push(segs[i]); acc += segs[i]; }
  }
  return out;
}
function assertAllInRange(segs, durationSec, minSeg, maxSeg, label) {
  const actual = actualLens(segs, durationSec);
  actual.forEach((a, i) => {
    assert.ok(a >= minSeg - 1e-9, `${label} 第 ${i + 1} 段实际 ${a.toFixed(2)} 秒 < 最短 ${minSeg} 秒（分段 ${JSON.stringify(segs)}）`);
    assert.ok(segs[i] <= maxSeg, `${label} 第 ${i + 1} 段名义 ${segs[i]} 秒 > 上限 ${maxSeg} 秒`);
  });
}

(async () => {
  /* ---------- 1. 用户原案：15.09 秒、切点 [5.42, 11.25, 13.875] ---------- */
  ok('用户原案 planSceneSegments(15.09, 真切点, Wan) = [5,6,5]（13.875 切点只剩 1.09 秒尾巴，丢弃）', () => {
    const segs = planner.planSceneSegments(15.09, [5.416667, 11.25, 13.875], 'wan-3.0', { maxSeg: 15 });
    assert.deepStrictEqual(segs, [5, 6, 5]);
    assertAllInRange(segs, 15.09, 2, 15, '用户原案');
  });
  ok('用户原案：旧逻辑会产出 [5,6,3,2]、末段实际仅 1.09 秒——新逻辑不再产出短尾', () => {
    const segs = planner.planSceneSegments(15.09, [5.416667, 11.25, 13.875], 'wan-3.0', { maxSeg: 15 });
    assert.notDeepStrictEqual(segs, [5, 6, 3, 2], '不应再是旧的 [5,6,3,2]');
    const actual = actualLens(segs, 15.09);
    assert.ok(actual[actual.length - 1] >= 2, '末段实际 ' + actual[actual.length - 1].toFixed(2) + ' 秒');
  });

  /* ---------- 2. fixShortTail 单元 ---------- */
  ok('fixShortTail 并入前一段（不超上限）：[5,6,3,2] @15.09s → [5,6,5]', () => {
    assert.deepStrictEqual(planner.fixShortTail([5, 6, 3, 2], 15.09, 2, 15), [5, 6, 5]);
  });
  ok('fixShortTail 并入超上限则切点前移重均分：[14,2] @15.09s → [8,8]', () => {
    const out = planner.fixShortTail([14, 2], 15.09, 2, 15);
    assert.deepStrictEqual(out, [8, 8]);
    assertAllInRange(out, 15.09, 2, 15, '[14,2]重均分');
  });
  ok('fixShortTail 并入超上限（Seedance 2.0）：[14,2] @15.09s maxSeg15 minSeg4 → [8,8]', () => {
    const out = planner.fixShortTail([14, 2], 15.09, 4, 15);
    assert.deepStrictEqual(out, [8, 8]);
    assertAllInRange(out, 15.09, 4, 15, 'Seedance重均分');
  });
  ok('fixShortTail 不动够长的尾：[5,6,3,2] @16s（整数时长，末段实际 2 秒）原样返回', () => {
    assert.deepStrictEqual(planner.fixShortTail([5, 6, 3, 2], 16, 2, 15), [5, 6, 3, 2]);
  });
  ok('fixShortTail 单段/空数组不动（没法并，无前一段）', () => {
    assert.deepStrictEqual(planner.fixShortTail([5], 5.09, 2, 15), [5]);
    assert.deepStrictEqual(planner.fixShortTail([], 15.09, 2, 15), []);
    assert.strictEqual(planner.fixShortTail(null, 15.09, 2, 15), null);
  });
  ok('fixShortTail 不改原数组', () => {
    const src = [5, 6, 3, 2];
    planner.fixShortTail(src, 15.09, 2, 15);
    assert.deepStrictEqual(src, [5, 6, 3, 2]);
  });

  /* ---------- 3. 既有行为不受影响 ---------- */
  ok('ref-20s Wan 仍是 [11,7,2]（整数时长，切点过滤与旧逻辑一致）', () => {
    assert.deepStrictEqual(planner.planSceneSegments(20, [11.43, 17.73, 19.13], 'wan-3.0'), [11, 7, 2]);
  });
  ok('Seedance 2.5 edit 仍是 [11,9]（2 秒尾巴不够 4 秒，并回上一段）', () => {
    assert.deepStrictEqual(planner.planSceneSegments(20, [11.43, 17.73, 19.13], 'seedance-2.5', { maxSeg: 30 }), [11, 9]);
  });
  ok('45 秒单镜头 Wan 上限 15 仍是 [10,12,12,11]', () => {
    assert.deepStrictEqual(planner.planSceneSegments(45, [10], 'wan-3.0', { maxSeg: 15 }), [10, 12, 12, 11]);
  });
  ok('MiniMax 不走场景切分：planSegments(19.09, minimax-std) 仍是 [15,5]（三档规则不动）', () => {
    assert.deepStrictEqual(planner.planSegments(19.09, 'minimax-std'), [15, 5]);
  });

  /* ---------- 4. 性质检查：多组小数时长，每段实际都在 [minSeg, maxSeg] 内 ---------- */
  ok('性质检查：小数时长 + 晚切点，每段实际内容都不短于 minSeg', () => {
    const cases = [
      [15.09, [5.4, 11.25, 13.875], 'wan-3.0', 15, 2],
      [16.4, [8, 15.9], 'wan-3.0', 15, 2],
      [20.9, [6, 12, 19.5], 'wan-3.0', 15, 2],
      [30.5, [10, 20, 29.2], 'wan-3.0', 15, 2],
      [15.09, [13.5], 'seedance-2.0', 15, 4],
      [25.7, [8, 16, 24.9], 'seedance-2.5', 30, 4],
    ];
    for (const [dur, cuts, model, maxSeg, minSeg] of cases) {
      const segs = planner.planSceneSegments(dur, cuts, model, { maxSeg });
      if (!segs) continue; // 无可用切点会回落均匀切（回落路径另有守门），这里只验场景切分
      assertAllInRange(segs, dur, minSeg, maxSeg, `dur=${dur} cuts=${JSON.stringify(cuts)}`);
    }
  });

  /* ---------- 5. 端到端：用户原视频真跑 planSegmentsForVideo ---------- */
  await okAsync('planSegmentsForVideo 用户原视频 = [5,6,5]、sceneSplit=true、末段实际 ≥2 秒', async () => {
    const r = await planner.planSegmentsForVideo(USER_VIDEO, 15.09, 'wan-3.0', { maxSeg: 15 });
    assert.strictEqual(r.sceneSplit, true, '应按镜头切分');
    assert.deepStrictEqual(r.segments, [5, 6, 5]);
    assertAllInRange(r.segments, 15.09, 2, 15, '用户原视频端到端');
  });

  console.log(`\n${pass} 项通过（v76-tail）`);
})();

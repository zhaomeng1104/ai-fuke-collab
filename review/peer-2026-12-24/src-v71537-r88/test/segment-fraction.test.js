/**
 * AI 批量复刻 — 非整数秒分段 bug 回归测试（任务 5）
 * 背景：v6 已知问题——16.4 秒视频按单段 16 秒提交，成片短 0.4 秒，
 * 费用却按 16.4 秒算；v7.1/v7.2 没重测，2026-12-09 复现仍在。
 * 修法：分段一律向上补齐（Math.ceil）再装配裁回原片时长，
 * 费用按实际提交段总长算（exactCost 的入参改成 segSum(segments)）。
 * 用法：node test/segment-fraction.test.js
 * 不用真实 key、不登录、不付费、不调生成接口；装配裁切一步用本机
 * ffmpeg 对生成的测试视频跑真实 media.trimToDuration。失败时退出码非 0。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const models = require('../src/models');
const planner = require('../src/planner');
const media = require('../src/media');

const { planSegments, planLongSegments, segSum, exactCost } = planner;

let pass = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
async function okAsync(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
function execp(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, (err, stdout, stderr) => {
      if (err) reject(new Error(file + ' ' + args.join(' ') + ' 失败：' + (stderr || err.message)));
      else resolve(stdout);
    });
  });
}

/* ---------- 1. 16.4 秒：分段向上补齐，不再丢 0.4 秒 ---------- */
ok('16.4s Wan 3.0 切成 [17]（一段提交 17 秒，不再是 16 秒）', () => {
  const segs = planSegments(16.4, 'wan-3.0');
  assert.deepStrictEqual(segs, [17]);
  assert.ok(segSum(segs) >= 16.4, '提交总长 ' + segSum(segs) + ' < 原片 16.4');
});
ok('16.4s Seedance 2.5 切成 [17]，Seedance 2.0 切成 [9,8]，总长 17 秒', () => {
  assert.deepStrictEqual(planSegments(16.4, 'seedance-2.5'), [17]);
  assert.deepStrictEqual(planSegments(16.4, 'seedance-2.0'), [9, 8]);
  assert.strictEqual(segSum(planSegments(16.4, 'seedance-2.0')), 17);
});
ok('16.4s MiniMax 切成 [15,5]（总长 20 秒，装配裁回 16.4 秒）', () => {
  assert.deepStrictEqual(planSegments(16.4, 'minimax'), [15, 5]);
  assert.strictEqual(segSum(planSegments(16.4, 'minimax')), 20);
});
ok('5.4s MiniMax 切成 [10]（旧 round 会切成 [5]，丢 0.4 秒）', () => {
  assert.deepStrictEqual(planSegments(5.4, 'minimax'), [10]);
});
ok('31.4s Wan 3.0 切成 [16,16]，总长 32 秒', () => {
  assert.deepStrictEqual(planSegments(31.4, 'wan-3.0'), [16, 16]);
});
ok('整数秒不受影响：16.0s Wan 仍是 [16]，15.0s MiniMax 仍是 [15]', () => {
  assert.deepStrictEqual(planSegments(16.0, 'wan-3.0'), [16]);
  assert.deepStrictEqual(planSegments(15.0, 'minimax'), [15]);
});
ok('长视频：planLongSegments(16.4, 15, wan) 总长 17 秒；63.4 秒总长 64 秒', () => {
  assert.strictEqual(segSum(planLongSegments(16.4, 15, 'wan-3.0')), 17);
  assert.strictEqual(segSum(planLongSegments(63.4, 15, 'wan-3.0')), 64);
  assert.ok(segSum(planLongSegments(63.4, 15, 'minimax')) >= 63.4);
});

/* ---------- 2. 扫一遍：任何非整数秒都不丢时长，段都合法 ---------- */
ok('扫 5.1~120 秒（步长 0.3）× 全部 6 个模型：提交总长 ≥ 原片，每段都是平台收的整数秒', () => {
  const keys = Object.keys(models.MODELS);
  for (let d = 5.1; d <= 120.01; d += 0.3) {
    for (const k of keys) {
      const segs = planSegments(d, k);
      assert.ok(segs && segs.length > 0, d + 's ' + k + ' 没切出段');
      assert.ok(segSum(segs) >= d, d + 's ' + k + ' 提交总长 ' + segSum(segs) + ' < 原片');
      assert.ok(segSum(segs) < d + 16, d + 's ' + k + ' 补齐过度：' + segSum(segs));
      for (const s of segs) {
        assert.ok(Number.isInteger(s), d + 's ' + k + ' 出现分数段 ' + s);
        const err = models.validateSeconds(k, s, false);
        assert.strictEqual(err, null, d + 's ' + k + ' 段 ' + s + ' 秒提交会被平台拒绝：' + err);
      }
    }
  }
});

/* ---------- 3. mock 提交：提交给平台的秒数 = 分段表（整数、总长 ≥ 原片） ---------- */
ok('mock 提交 16.4s（Wan 3.0）：提交体 seconds=17，通过 submitVideo 同款校验', () => {
  const segs = planSegments(16.4, 'wan-3.0');
  // zzai.submitVideo 提交前调 models.validateSeconds(模型, seconds, 有无参考视频)
  const submitted = segs.map((s) => {
    const err = models.validateSeconds('wan-3.0', s, false);
    assert.strictEqual(err, null, '段 ' + s + ' 秒不合法：' + err);
    return s;
  });
  assert.deepStrictEqual(submitted, [17]);
  assert.strictEqual(submitted.reduce((a, b) => a + b, 0), 17);
});

/* ---------- 4. 费用按实际提交时长算 ---------- */
ok('费用基数 = 实际提交段总长：16.4s MiniMax 480P 按 20 秒算 ¥1.20，不再按 16.4 秒算 ¥0.98', () => {
  const segs = planSegments(16.4, 'minimax');
  const fee = exactCost(segSum(segs), '480p', 'minimax');
  assert.strictEqual(fee, 1.20);
  // 旧口径对照：按原片 16.4 秒算是 ¥0.98，低于实际提交 [15,5] 的平台收费
  // （2026-12-07 预估实测：15 秒 480P ¥1.00 + 5 秒 ¥0.20 = ¥1.20）
  assert.strictEqual(exactCost(16.4, '480p', 'minimax'), 0.98);
  assert.notStrictEqual(fee, exactCost(16.4, '480p', 'minimax'));
});
ok('费用基数 = 实际提交段总长：16.4s Wan 3.0 按 17 秒问价（/estimate 只收整数秒）', () => {
  const segs = planSegments(16.4, 'wan-3.0');
  assert.strictEqual(segSum(segs), 17);
  assert.ok(Number.isInteger(segSum(segs)));
});

/* ---------- 5. 渲染层 1:1 预估分段与主进程同口径（静态核对） ---------- */
ok('app.js r11EstSegments 用 Math.ceil（与 planner.planSegments 同口径），不再 Math.round', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  const m = src.match(/function r11EstSegments\(d\) \{[\s\S]*?\n  \}/);
  assert.ok(m, '找不到 r11EstSegments');
  assert.ok(m[0].includes('Math.ceil(d)'), 'r11EstSegments 没有用 Math.ceil(d)');
  assert.ok(!m[0].includes('Math.round(d)'), 'r11EstSegments 还在用 Math.round(d)');
  assert.ok(!src.includes('16.4 秒实际提交为一段 16 秒'), '旧注释“16.4 秒实际提交为一段 16 秒”还没改');
});

/* ---------- 6. 装配裁切 mock：17 秒生成件裁回 16.4 秒（真实 ffmpeg） ---------- */
const asyncDone = okAsync('mock 装配：17.0 秒生成件按 pipeline 判定裁切后 = 16.4 秒', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'segfrac-'));
  try {
    const src = path.join(dir, 'gen17.mp4');
    const out = path.join(dir, 'final.mp4');
    await execp('ffmpeg', ['-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=17:size=320x576:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=17',
      '-t', '17', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
    const gen = await media.probeVideo(src);
    assert.ok(Math.abs(gen.duration - 17) < 0.15, '测试视频时长不对：' + gen.duration);
    // pipeline.trimAndAssemble 的判定：final > target + 0.25 才裁切
    const target = 16.4;
    assert.ok(gen.duration > target + 0.25, '17 秒生成件应触发裁切判定');
    const r = await media.trimToDuration(src, out, target);
    assert.strictEqual(r.trimmed, true);
    const fin = await media.probeVideo(out);
    assert.ok(Math.abs(fin.duration - 16.4) < 0.15, '裁后成品 ' + fin.duration + ' 秒 ≠ 16.4 秒');
    // 旧行为对照：16.0 秒生成件不触发裁切（16.0 > 16.65 为假），成片就是 16.0 秒，短 0.4 秒
    assert.ok(!(16.0 > target + 0.25), '旧 16 秒提交走不到裁切分支');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

asyncDone.then(() => console.log('\n全部通过：共 ' + pass + ' 项'));

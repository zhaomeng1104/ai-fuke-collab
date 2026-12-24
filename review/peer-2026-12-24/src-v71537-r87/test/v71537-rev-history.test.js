'use strict';
/* v7.15.37 回归：反推历史回填/旧格式迁移/404文案/占位图/mask外扩。
   0付费纯逻辑+源码断言。 */
const fs = require('fs'), assert = require('assert');
const reverse = require('../src/reverse');
const updater = require('../src/updater');
const app = fs.readFileSync('src/renderer/app.js', 'utf8');
const main = fs.readFileSync('src/main.js', 'utf8');
const media = fs.readFileSync('src/media.js', 'utf8');

// 1. 历史回填接线：启动回填 + 点卡回填 + 编辑保护
assert(app.includes('function restoreLatestRevResult()'), 'restore fn');
assert(app.includes('restoreLatestRevResult(); /* v7.15.37'), 'init restore call');
assert(app.includes("promptEl.value.trim()) return false"), 'empty-only auto fill');
assert(app.includes("[data-task], [data-task-check]"), 'card click delegation');
assert(app.includes('未覆盖你的修改'), 'edited no-overwrite policy');
assert(app.includes('fillRevResult(ct.revResult, ct)'), 'card fill');
assert(app.includes('revState.duration = dur'), 'duration restore');
assert(!main.includes('migrateLegacyRevResult(t.revResult'), '定稿A: 启动不自动迁移');
assert(main.includes('revguard.guardRevIpc'), 'main authoritative guard');
assert(app.includes('禁止静默走旧裁剪兜底') || app.includes('请重新反推后再生成'), 'regen intercept');

// 2. 旧格式 100.4s/23镜迁移（首镜 0.0–16.7 长镜，复刻真实旧数据形态）
const bounds = [0, 16.7];
for (let i = 1; i < 22; i++) bounds.push(+(16.7 + i * (100.4 - 16.7) / 22).toFixed(1));
bounds.push(100.4);
assert.strictEqual(bounds.length, 24);
const shotLines = [];
for (let i = 0; i < 23; i++) {
  shotLines.push('分镜 ' + (i + 1) + ' · ' + bounds[i].toFixed(1) + 's–' + bounds[i + 1].toFixed(1) + 's：第' + (i + 1) + '镜货架前展示绿色罐装产品' + (i === 0 ? ' 台词：「高蛋白香酥鹰嘴豆」' : ''));
}
const legacy = {
  prompt: '一段100.4秒9:161080×1920带货短视频（有声）。逐镜：\n' + shotLines.join('\n') + '\n保持上述分镜顺序、动作与节奏，画面真实自然，不加多余文字。',
  structure: '旧结构', shots: shotLines.join('\n'), lines: '', frames: [],
  info: { duration: 100.4, width: 1080, height: 1920 },
};
const mig = reverse.migrateLegacyRevResult(legacy, {});
assert(mig.ok && mig.migrated, 'legacy migrated');
const segs = mig.result.segments, secs = mig.result.segmentSeconds;
assert(segs.length >= 7, 'segments count ' + segs.length);
assert.strictEqual(segs.length, secs.length, 'segmentPrompts/segmentSeconds 一一对应');
segs.forEach((sg, i) => {
  assert(sg.duration <= 15 && sg.duration > 0, 'seg<=15 #' + i);
  assert.strictEqual(secs[i], sg.duration, 'seconds match #' + i);
  assert(sg.prompt.includes('<Subject 1>'), 'self-contained lock #' + i);
  assert(!/9:161080/.test(sg.prompt), 'no粘连 #' + i);
  // 段内相对时间不得超过段长（15s目标不出现 0.0–16.7s 错位）
  for (const m of sg.prompt.matchAll(/(\d+\.\d+)-(\d+\.\d+)秒/g)) {
    assert(Number(m[2]) <= sg.duration + 0.01, 'rel time within seg #' + i + ' ' + m[0]);
  }
});
assert(!/9:161080/.test(mig.result.prompt), 'pack prompt no粘连');
assert(mig.result.prompt.includes('9:16 1080×1920'), 'ratio/res spaced');
assert(segs[0].prompt.includes('高蛋白香酥鹰嘴豆'), 'dialogue carried');
// 缺失对白不编造：无台词镜不得出现 [Mandarin] 编造句（首段除外）
assert(!segs[segs.length - 1].prompt.includes('[Mandarin]'), 'no invented dialogue');
// 迁移不了明确失败
const bad = reverse.migrateLegacyRevResult({ prompt: '一段15秒视频', shots: '没有分镜行' }, {});
assert(!bad.ok && /重新反推/.test(bad.error), 'unmigratable blocked');
// 已有 segments 不重复迁移、补 segmentSeconds
const again = reverse.migrateLegacyRevResult(mig.result, {});
assert(again.ok && !again.migrated && again.result.segmentSeconds.length === segs.length, 'idempotent');
// 迁移总时长偏差明示：99 vs 100.4 缺口1.4秒，容差内但必须断言
const migTotal = secs.reduce((a,b)=>a+b,0);
assert.strictEqual(migTotal, 99, 'migration total 99');
assert.strictEqual(Math.round((100.4-migTotal)*10)/10, 1.4, 'deviation 1.4 disclosed');

// 3. 检查更新 404 文案与网络超时分开
assert(/待核验/.test(updater.classifyUpdateError('HTTP 404')), '404 wording pending verification');
assert(!/不是你的网络问题/.test(updater.classifyUpdateError('HTTP 404')), '404 no premature root-cause claim');
assert(/网络超时或连不上/.test(updater.classifyUpdateError('fetch failed ETIMEDOUT')), 'timeout wording');
(async () => {
  const r = await updater.checkUpdate('7.15.37', { fetchImpl: async () => ({ ok: false, status: 404 }) });
  assert(!r.ok && r.notFound === true, 'all404 flag');
  assert(/HTTP 404/.test(r.error) && !/网络不通或访问慢/.test(r.error), 'error text classified: ' + r.error);
  const r2 = await updater.checkUpdate('7.15.37', { fetchImpl: async () => { throw new Error('fetch failed ETIMEDOUT'); } });
  assert(!r2.ok && !r2.notFound && /网络超时/.test(r2.error), 'timeout error text');

  // 4. 占位图内联 SVG + onerror 隐藏，无缺失文件引用
  assert(!app.includes('thumb-placeholder'), 'no missing placeholder file');
  assert(app.includes('THUMB_PLACEHOLDER') && app.includes('data:image/svg+xml'), 'inline svg placeholder');
  assert(app.includes('onerror='), 'img onerror hide');

  // 5. mask 外扩 + 局部残差提示
  assert((media.match(/Math\.max\(3, Math\.round\(w \/ 300\)\)/g) || []).length === 2, 'mask radius expanded x2');
  assert(main.includes('全图 SSIM 对局部文字残留不敏感'), 'local residual hint');

  console.log('v71537 rev-history ok segments=' + segs.length + ' secs=' + secs.join('+'));
})().catch((e) => { console.error(e); process.exit(1); });

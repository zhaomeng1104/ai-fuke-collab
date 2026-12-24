/** v7.15.7 主进程付费管线残留专项（静态 + 纯函数 mock）：
 * 1 空段文件不当完成；2 模板/编导总价含拆解/编导费且剩余闸门不重复算已付；
 * 3 zzai 直出消费 receipt/verification，参考被丢弃停下 blocked 不轮询；
 * 4 反推 ASR+逐镜视觉总费用上限闸门；5 编导同指纹复用不重调；
 * 6 main 侧总价口径 = plan.cost + extraFee，与渲染层 sdPlan.cost + sdDirectorFee() 一致。
 * 不发真实请求、不付费、不含真实密钥。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
const renderer = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');

let pass = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
/* 从 main.js 抽纯函数源码在沙箱里真跑（main.js 本身 require electron 不能直接 require） */
function extractFn(name) {
  const start = main.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'main.js 应有函数 ' + name);
  let i = main.indexOf('{', start); let depth = 0; const begin = i;
  for (; i < main.length; i++) {
    if (main[i] === '{') depth++;
    else if (main[i] === '}' && --depth === 0) return main.slice(start, i + 1);
  }
  throw new Error('函数 ' + name + ' 抽取失败');
}
function loadFns(names, prelude) {
  const src = (prelude || '') + names.map(extractFn).join('\n')
    + '\nreturn { ' + names.join(', ') + ' };';
  return new Function('fs', 'path', 'crypto', src)(fs, path, require('crypto'));
}

ok('1 空段文件不当完成：segFileReady 存在且非空，模板外部线三处都用它', () => {
  const { segFileReady } = loadFns(['segFileReady']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seg-'));
  const empty = path.join(dir, 'seg0.mp4'); fs.writeFileSync(empty, '');
  const full = path.join(dir, 'seg1.mp4'); fs.writeFileSync(full, 'x');
  assert.strictEqual(segFileReady(empty), false, '空文件不能算完成');
  assert.strictEqual(segFileReady(full), true);
  assert.strictEqual(segFileReady(path.join(dir, 'nope.mp4')), false);
  assert.ok(!/fs\.existsSync\(segPathOf\(i\)\)/.test(main), 'needsSubmit/doneSegs 不应再用 existsSync(segPathOf)');
  assert.ok(!/if \(fs\.existsSync\(segPath\)\) return segPath/.test(main), 'runSeg 不应空文件直接返回');
  assert.ok((main.match(/segFileReady\(segPath/g) || []).length >= 3, '三处都走 segFileReady');
});

ok('2 总价含拆解/编导费：extraFeeOf/totalWithExtraFee 口径与剩余闸门', () => {
  const { extraFeeOf, totalWithExtraFee, remainingGenCost } = loadFns(
    ['roundCent', 'extraFeeOf', 'totalWithExtraFee', 'remainingGenCost']);
  // 模板：estCost = plan.cost + 0.20/条数（渲染层口径），plan.cost 不得覆盖掉拆解费
  assert.deepStrictEqual(totalWithExtraFee({ kind: 'tpl', estCost: 0.28 }, 0.08),
    { extraFee: 0.20, total: 0.28 });
  // 编导：estCost = sdPlan.cost + sdDirectorFee()（1.80+0.01）
  assert.deepStrictEqual(totalWithExtraFee({ kind: 'gen', estCost: 1.81 }, 1.80),
    { extraFee: 0.01, total: 1.81 });
  // 普通生成无附加费；estCost 缺失/异常差额不编造
  assert.deepStrictEqual(totalWithExtraFee({ kind: 'gen', estCost: 1.80 }, 1.80),
    { extraFee: 0, total: 1.80 });
  assert.deepStrictEqual(totalWithExtraFee({ kind: 'gen', estCost: null }, 1.80),
    { extraFee: 0, total: 1.80 });
  assert.strictEqual(extraFeeOf({ estCost: 9.99 }, 1.80), 0, '差额过大是旧预估口径不同，不当附加费');
  // 显式字段优先（编导 usage 实算落 kindData.directorFeeEst）
  assert.strictEqual(extraFeeOf({ estCost: 1.81, kindData: { directorFeeEst: 0.01 } }, 1.80), 0.01);
  // 剩余闸门：已完成/已提交段与已付附加费不重复算
  const segs = [11, 11, 11];
  const segCost = () => 0.08;
  assert.strictEqual(remainingGenCost(segs, segCost, [true, false, false], [null, 'remote1', null]), 0.08);
  assert.strictEqual(remainingGenCost(segs, segCost, [true, true, true], [null, null, null]), 0);
  assert.ok(!/task\.estCost = plan\.cost;/.test(main), '不得再用 plan.cost 覆盖总价');
  assert.ok(!/task\.spent = plan\.cost;/.test(main), 'spent 应含附加费与卡片/资金明细一致');
  assert.ok(main.includes('task.estCost = fee.total'), 'estCost 写总价');
  assert.ok(main.includes('task.spent = fee.total'), 'spent 写总价');
});

ok('3 zzai 直出消费 receipt/verification：丢弃停下 blocked、不轮询、同参数不重提', () => {
  const direct = main.slice(main.indexOf("jobState.beginAttempt(task, 'direct'"));
  assert.ok(direct.includes('sub.receipt'), '存档 receipt');
  assert.ok(direct.includes('sub.verification'), '消费 verification');
  assert.ok(direct.includes('task.zzaiRefDropped'), '丢弃记录落任务');
  assert.ok(direct.includes("jobState.markBlocked(task, 'direct'"), '丢弃标 blocked（同参数 beginAttempt 拦截重提）');
  const blockedAt = direct.indexOf("jobState.markBlocked(task, 'direct'");
  const pollAt = direct.indexOf('zzai.pollVideo');
  assert.ok(blockedAt > 0 && pollAt > blockedAt, 'blocked 在轮询之前停下，不轮询冒充复刻');
  assert.ok(direct.includes('e.jobBlocked = true'), '错误标 jobBlocked');
  // 台账真跑：blocked 后同参数 beginAttempt 拦截，改参数才允许新尝试
  const jobState = require('../src/job-state');
  const task = {};
  const meta = { provider: 'zzai', modelKey: 'wan-3.0', seconds: 15, fingerprintPayload: { prompt: 'a' } };
  const begin = jobState.beginAttempt(task, 'direct', meta, () => {});
  assert.strictEqual(begin.action, 'submit');
  jobState.markSubmitted(task, 'direct', 'remote-1', '', () => {});
  jobState.markBlocked(task, 'direct', '参考被丢弃', () => {});
  const again = jobState.beginAttempt(task, 'direct', meta, () => {});
  assert.strictEqual(again.action, 'blocked', '同参数不重提');
  const changed = jobState.beginAttempt(task, 'direct',
    { ...meta, fingerprintPayload: { prompt: 'b' } }, () => {});
  assert.strictEqual(changed.action, 'submit', '改参数后允许新尝试');
});

ok('4 反推总费用闸门：ASR 按分钟 + 逐镜视觉上限估算，超限不调付费', () => {
  const { estimateReverseCost } = loadFns(
    ['roundCent', 'estimateReverseCost'], 'const REV_PAID_CAP_YUAN = 0.60;\nconst REV_ASR_CAP_YUAN = 0.30;\nconst REV_VISION_CAP_YUAN = 0.30;\nconst REV_VISION_YUAN_PER_SHOT = 0.005;\n');
  assert.ok(main.includes('const REV_PAID_CAP_YUAN = 0.60'), '闸门上限 ¥0.60 明示在 main');
  assert.ok(main.includes('const REV_VISION_YUAN_PER_SHOT = 0.005'), '逐镜视觉上限估算明示');
  const a = estimateReverseCost({ durationSec: 180, shotCount: 60, hasAudio: true, hasKey: true, localAsr: false });
  assert.strictEqual(a.asr, 0.30, '180 秒 ASR 封顶 ¥0.30');
  assert.strictEqual(a.vision, 0.30, '60 镜视觉上限估算');
  assert.strictEqual(a.total, 0.60);
  assert.ok(a.total <= a.cap, '180 秒正常反推不打断');
  const b = estimateReverseCost({ durationSec: 3600, shotCount: 60, hasAudio: true, hasKey: true, localAsr: false });
  assert.ok(b.overCap, '长视频超限要拦（封顶后total=cap，overCap以原始估算判定）');
  const c = estimateReverseCost({ durationSec: 300, shotCount: 60, hasAudio: true, hasKey: true, localAsr: true });
  assert.strictEqual(c.asr, 0, '本地 ASR 免费');
  const d = estimateReverseCost({ durationSec: 300, shotCount: 60, hasAudio: true, hasKey: false, localAsr: false });
  assert.strictEqual(d.total, 0, '无 key 不调付费');
  assert.ok(main.includes('revCostEstimate'), '任务上明示预计费用上限');
  assert.ok(main.includes('overCap'), 'runReverseTask/submit-reverse 有超限闸门');
});

ok('5 编导同指纹复用：主进程缓存/在途去重，参数变才重调', () => {
  assert.ok(main.includes('sdDirectorCache'), '主进程编导缓存');
  assert.ok(main.includes('sdDirectorFingerprint'), '主进程指纹');
  const handler = main.slice(main.indexOf("ipcMain.handle('run-sd-director'"));
  const cacheAt = handler.indexOf('sdDirectorCacheGet');
  const chatAt = handler.indexOf('zzai.chatText');
  assert.ok(cacheAt > 0 && chatAt > cacheAt, '先查缓存命中直接复用，不调 AI');
  assert.ok(handler.includes('cached: true'), '命中明示 cached');
  assert.ok(main.includes('mtimeMs'), '指纹含文件大小/修改时间，同路径换文件失效');
  const { sdDirectorFingerprint, directorFeeFromUsage } = loadFns(
    ['sdDirectorFingerprint', 'directorFeeFromUsage']);
  const base = { name: 'x', plain: 'y', files: [{ path: '/a/1.jpg', size: 10, mtimeMs: 1 }] };
  assert.strictEqual(sdDirectorFingerprint(base), sdDirectorFingerprint(JSON.parse(JSON.stringify(base))),
    '同素材同参数指纹一致 → 复用');
  assert.notStrictEqual(sdDirectorFingerprint(base),
    sdDirectorFingerprint({ ...base, plain: 'z' }), '需求变了指纹变 → 重调');
  assert.notStrictEqual(sdDirectorFingerprint(base),
    sdDirectorFingerprint({ ...base, files: [{ path: '/a/1.jpg', size: 11, mtimeMs: 2 }] }),
    '同路径文件换了指纹变 → 重调');
  assert.strictEqual(directorFeeFromUsage(null), 0.01);
  assert.ok(directorFeeFromUsage({ prompt_tokens: 2000, completion_tokens: 1000 }) > 0);
});

ok('6 费用口径一致：渲染层 sdPlan.cost + sdDirectorFee()，main 总价 plan.cost + extraFee', () => {
  assert.ok(renderer.includes('sdPlan.cost + sdDirectorFee()'), '渲染层现写法（dryrun 旧断言 shootNum 已过期，不回退）');
  assert.ok(/total: roundCent\(\(Number\(genCost\) \|\| 0\) \+ extraFee\)/.test(main),
    'main 侧总价 = 生成费 + 附加费，与渲染层同口径');
});

console.log('\nv7157-main-residual: ' + pass + ' 项通过' + (process.exitCode ? '（有失败）' : ''));

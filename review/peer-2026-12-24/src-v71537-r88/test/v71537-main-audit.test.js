'use strict';
/* v7.15.37 主进程审计高危项：未知modelKey/排队分发/逐段maxCost/
   渲染口径/preflight/批量下载空数组/费用负数NaN/工具0时长大小 */
const fs = require('fs');
const assert = require('assert');
const models = require('../src/models');
const { buildPreflight } = require('../src/preflight');
const main = fs.readFileSync('src/main.js', 'utf8');
const app = fs.readFileSync('src/renderer/app.js', 'utf8');
const pipe = fs.readFileSync('src/pipeline.js', 'utf8');

/* 抽取主进程纯函数真跑（unknownModelError/costFieldsError） */
function extractFn(src, name) {
  const i = src.indexOf('function ' + name + '(');
  assert(i >= 0, 'missing ' + name);
  let depth = 0;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
  }
  throw new Error('unbalanced ' + name);
}
const helpers = new Function('models',
  extractFn(main, 'unknownModelError') + '\n' + extractFn(main, 'costFieldsError')
  + '\nreturn { unknownModelError, costFieldsError };')(models);

/* 1 未知 modelKey 四处拦截不回落 Wan（生成/建任务入口/改任务/反推） */
assert(helpers.unknownModelError('no-such-model').includes('不回落'), 'unknown blocked');
assert.strictEqual(helpers.unknownModelError('wan-3.0'), '', 'known ok');
assert.strictEqual(helpers.unknownModelError(''), '', 'missing legacy default');
assert.strictEqual(helpers.unknownModelError(undefined), '', 'undefined legacy default');
for (const site of ['unknownModelError(draft.modelKey)', 'unknownModelError(patch.modelKey)',
  'unknownModelError(payload.modelKey)']) {
  assert(main.includes(site), 'site ' + site);
}
assert((main.match(/unknownModelError\(/g) || []).length >= 5, 'four sites + def');
assert(main.includes("draft.modelKey !== 'zzai-charswap' && draft.modelKey !== 'cangyuan-omni'"), 'swap unknown blocked');
/* 入口拦截在框架真拆解（付费）之前 */
const createHandler = main.slice(main.indexOf("ipcMain.handle('create-tasks'"));
assert(createHandler.indexOf('unknownModelError(draft.modelKey)')
  < createHandler.indexOf('decomposeTemplate'), 'model check before paid decompose');

/* 2 排队反推 drain 走 runReverseTask；画质提升满并发入队+完成重调 */
const drain = main.slice(main.indexOf('function drainTaskQueue()'), main.indexOf('function enqueueTask'));
assert(drain.includes("t.kind === 'rev'") && drain.includes('runReverseTask(id)'), 'drain rev');
assert(drain.includes("t.kind === 'enh'") && drain.includes('runEnhanceQueue()'), 'drain enh');
assert(main.includes('enqueueTask(t.id);\n        break;'), 'enh full enqueue');
assert(main.includes('created.forEach((t) => enqueueTask(t.id))'), 'submit-enhance full enqueue');
assert(main.includes('finally { enhQueueRunning = false; drainTaskQueue(); }'), 'enh done re-drain');
assert(main.includes("if (t.kind === 'rev') { await runReverseTask(id);"), 'runTaskById rev guard');

/* 3 zzai 反推逐段 maxCost 传 task.maxCost（不再 null） */
assert(main.includes("ratio: task.ratio || '9:16', maxCost: task.maxCost,"), 'seg maxCost');
assert(!main.includes("ratio: task.ratio || '9:16', maxCost: null,"), 'seg maxCost not null');

/* 4 渲染 lineCostYuan ceil + externalPlan 段数与主进程一致（抽取真跑对照） */
const lineCostYuan = new Function(extractFn(app, 'lineCostYuan') + '\nreturn lineCostYuan;')();
assert.strictEqual(lineCostYuan('cangyuan-muse2', 15.2), 0.96, 'ceil 16s muse2');
assert.strictEqual(lineCostYuan('cangyuan-omni', 15.2), 2, 'ceil omni 2 seg');
assert.strictEqual(lineCostYuan('cangyuan-omni', 15), 1, 'omni 15 exact');
assert.strictEqual(lineCostYuan('liangzi-happywan', 40.1), 6.5, 'ceil liangzi 2 seg');
const isExternalModel = (m) => !!(m && m.provider && (m.provider !== 'zzai' || m.segmented));
const externalPlan = new Function('isExternalModel',
  extractFn(app, 'externalPlan') + '\nreturn externalPlan;')(isExternalModel);
for (const [key, dur] of [['cangyuan-vidu', 16], ['cangyuan-vidu', 30], ['cangyuan-muse2', 30],
  ['cangyuan-omni', 16], ['cangyuan-omni', 30], ['liangzi-happywan', 40], ['manxiaobai-kling', 22]]) {
  const m = models.getModel(key);
  const r = externalPlan(m, dur);
  const p = models.planExternalSegments(key, dur);
  assert.strictEqual(r.count, p.count, key + ' ' + dur + ' count');
  assert.deepStrictEqual(r.segmentSeconds, p.segmentSeconds, key + ' ' + dur + ' segs');
  assert.strictEqual(r.cost, p.cost, key + ' ' + dur + ' cost');
}
assert.strictEqual(externalPlan(models.getModel('cangyuan-vidu'), 16).count, 1, 'vidu 16 one seg');

/* 5 preflight 商品图上限与流水线一致（17张不硬拦）+ 编辑/延长纯文字 */
const prod17 = buildPreflight({
  modelKey: 'cangyuan-muse2', segments: [30], prompts: ['换产品'], resolution: '720p', ratio: '9:16',
  productImageCount: 17, imageCount: 17, videoCount: 1, hasChange: true, estCost: 1.8,
});
assert(prod17.ok, 'muse2 17 prod ok: ' + prod17.errors.join('；'));
const prod21 = buildPreflight({
  modelKey: 'cangyuan-muse2', segments: [30], prompts: ['换产品'], resolution: '720p', ratio: '9:16',
  productImageCount: 21, imageCount: 20, videoCount: 1, hasChange: true, estCost: 1.8,
});
assert(!prod21.ok && prod21.errors.some((e) => e.includes('商品参考图')), 'muse2 21 prod blocked');
for (const mode of ['editMode', 'extendMode']) {
  const r = buildPreflight({
    modelKey: 'cangyuan-omni', segments: [15], prompts: ['把字幕改成新文案'], resolution: '720p',
    ratio: '9:16', imageCount: 0, videoCount: 1, hasChange: false, estCost: 1, [mode]: true,
  });
  assert(r.ok, mode + ' pure text ok: ' + r.errors.join('；'));
}
const noChange = buildPreflight({
  modelKey: 'cangyuan-omni', segments: [15], prompts: ['x'], resolution: '720p', ratio: '9:16',
  imageCount: 0, videoCount: 1, hasChange: false, estCost: 1,
});
assert(!noChange.ok, 'no change still blocked');
assert((pipe.match(/editMode: !!/g) || []).length === 2, 'pipeline passes edit/extend both paths');

/* 6 download-tasks-batch 空数组不下全部 */
const batch = main.slice(main.indexOf("ipcMain.handle('download-tasks-batch'"),
  main.indexOf("ipcMain.handle('open-output-dir'"));
assert(batch.includes('if (!wanted.size)'), 'batch empty guard');
assert(!batch.includes(': store.tasks)'), 'batch no all fallback');

/* 7 estCost/maxCost 负数 NaN 拦截（真跑助手） */
assert(helpers.costFieldsError({ estCost: -1 }), 'est negative');
assert(helpers.costFieldsError({ estCost: NaN }), 'est NaN');
assert(helpers.costFieldsError({ estCost: 'abc' }), 'est non-numeric');
assert(helpers.costFieldsError({ maxCost: -5 }), 'max negative');
assert(helpers.costFieldsError({ maxCost: NaN }), 'max NaN');
assert(helpers.costFieldsError({ maxCost: 0 }), 'max zero');
assert.strictEqual(helpers.costFieldsError({ estCost: 0, maxCost: 10 }), '', 'valid costs');
assert.strictEqual(helpers.costFieldsError({}), '', 'unset costs');
assert.strictEqual(helpers.costFieldsError({ estCost: null, maxCost: '' }), '', 'null/empty unset');
for (const site of ['costFieldsError(draft)', 'costFieldsError(patch)']) {
  assert(main.includes(site), 'cost site ' + site);
}

/* 8 createToolTasks 0 时长/大小不绕过：实测补齐+无条件范围校验 */
const tool = main.slice(main.indexOf('async function createToolTasks'),
  main.indexOf("ipcMain.handle('create-tasks'"));
assert(tool.includes('probeVideoWithTimeout(v.path)'), 'tool probe duration');
assert(tool.includes('fs.statSync(v.path).size'), 'tool stat size');
assert(tool.includes('if (!(duration > 0) || !(sizeMB > 0))'), 'tool zero blocked');
assert(!tool.includes('if (duration &&'), 'tool no duration bypass');
assert(!tool.includes('if (sizeMB &&'), 'tool no size bypass');
assert(tool.includes('if (duration < 5 || duration > 300)'), 'swap range unconditional');
assert(tool.includes('if (sizeMB > 150)'), 'swap size unconditional');

console.log('v71537 main-audit ok');

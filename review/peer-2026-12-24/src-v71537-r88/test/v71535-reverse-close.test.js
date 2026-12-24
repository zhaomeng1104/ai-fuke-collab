// v7.15.35 反推闭环：segmentPrompts赋值/段数对齐、本地按镜对白、费用文案、长镜拆段（0付费）
const assert = require('assert');
const fs = require('fs'); const path = require('path');
const rev = require('../src/reverse');
const models = require('../src/models');
const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');

// 1 段计划尊重反推段时长，不均匀重切
let plan = models.planSegmentPrompts('cangyuan-muse2', [15, 15, 10]);
assert.deepStrictEqual(plan.segmentSeconds, [15, 15, 10]);
assert.strictEqual(plan.count, 3); assert.strictEqual(plan.target, 40);
assert.strictEqual(plan.cost, 2.4); // ¥0.06/秒×40
plan = models.planSegmentPrompts('cangyuan-muse2', [15, 2]);
assert.deepStrictEqual(plan.segmentSeconds, [15, 4], '尾段抬到最短4秒、段数不变');
assert.ok(models.planSegmentPrompts('manxiaobai-kling', [15]).error.includes('固定 11 秒'), '固定段长对不上拦截');
assert.ok(models.planSegmentPrompts('cangyuan-muse2', [31]).error.includes('单段最长'), '超上限拦截');
assert.ok(models.planSegmentPrompts('minimax', [7]).error.includes('只收'), 'secondsAllowed拦截');
plan = models.planSegmentPrompts('seedance-2.5', [15, 15, 15]);
assert.strictEqual(plan.count, 3); assert.strictEqual(plan.cost, null, 'zzai不本地编价');
// 接线：renderer 建一条任务带 segmentPrompts+segmentSeconds，main 建任务/运行时双拦截
assert.ok(app.includes('segmentPrompts: revSegs.map') && app.includes('segmentSeconds: segDurs'), 'renderer赋值segmentPrompts');
assert.ok(!app.includes('segList.length + \' 条反推重新生成'), '不再建N条独立任务');
assert.ok(main.includes('planSegmentPrompts(modelKey, kd.segmentSeconds)'), '外部plan尊重段时长');
assert.ok(main.includes("slot = 'revseg' + i") && main.includes('assemblePlanned(segPaths'), 'zzai逐段提交拼接');
assert.ok(main.includes('对不上，已拦下未建任务'), '建任务段数对齐拦截');
assert.ok(main.includes('防段提示词错位'), '运行时错位拦截');

// 2 本地按镜对白：切音频计划±0.25重叠、切点归后镜去重、分配进分镜
const windows = rev.planShotAudio([{ index: 1, start: 0, end: 5 }, { index: 2, start: 5, end: 9.5 }], 9.5);
assert.strictEqual(windows[0].cutStart, 0);
assert.strictEqual(windows[1].cutStart, 4.75, '切点前重叠0.25');
assert.strictEqual(windows[1].cutEnd, 9.5);
assert.deepStrictEqual(rev.dedupeShotDialogue(['香酥脆好吃', '好吃不贵']), ['香酥脆', '好吃不贵'], '切点重复归后镜');
assert.deepStrictEqual(rev.dedupeShotDialogue(['同一句', '同一句']), ['', '同一句']);
const dlg = rev.assignDialogue(
  [{ index: 1, start: 0, end: 5, dialogue: '' }, { index: 2, start: 5, end: 9.5, dialogue: '' }],
  { segments: [{ start: 0, text: '香酥脆' }, { start: 5, text: '好吃不贵' }] });
assert.strictEqual(dlg.shots[0].dialogue, '香酥脆');
assert.strictEqual(dlg.shots[1].dialogue, '好吃不贵');
const un = rev.assignDialogue([{ index: 1, start: 0, end: 5, dialogue: '' }], { lines: '无时间戳整段台词' });
assert.ok(un.unassigned && un.unassignedText.includes('无时间戳'), '无时间戳明示未分配不丢弃');
assert.ok(main.includes('planShotAudio(revShots') && main.includes('extractAudioSegment') && main.includes('dedupeShotDialogue'), 'main本地按镜转写接线');
assert.ok(main.includes('对白未按镜分配'), '未分配明示进结果');
const media = fs.readFileSync(path.join(__dirname, '../src/media.js'), 'utf8');
assert.ok(media.includes('async function extractAudioSegment'), '按镜抽音频工具');

// 3 费用文案与整视频公式一致
assert.ok(main.includes('整视频视觉 ¥') && main.includes('¥0.02 + '), 'note整视频公式');
assert.ok(!main.includes('镜 × 上限 ¥'), '旧逐镜文案已删');
assert.ok(app.includes('整视频视觉约') && !app.includes('逐镜视觉约'), 'renderer费用文案');

// 4 长镜>15拆续段尾部带入
const pack = rev.compilePromptPack({ info: { duration: 40, width: 720, height: 1280 }, kd: {},
  shots: [{ index: 1, start: 0, end: 40, desc: '长镜托举绿罐', dialogue: '台词一句' }] });
assert.strictEqual(pack.segments.length, 3);
assert.deepStrictEqual(pack.segments.map(s => s.duration), [15, 15, 10]);
assert.strictEqual(pack.segments[2].end, 40, '尾部带入');
assert.ok(pack.prompt.includes('长镜') && pack.prompt.includes('尾部全部带入'), '长镜明示');
assert.ok(pack.segments[0].prompt.includes('台词一句') && !pack.segments[1].prompt.includes('台词一句'), '台词只放首续段');
assert.strictEqual(pack.longShotsSplit, 1);

// 5 enable_thinking 保持现状（400去参重试），本轮未改、真接口未测
const zzai = fs.readFileSync(path.join(__dirname, '../src/zzai.js'), 'utf8');
assert.ok(zzai.includes('enable_thinking: false') && zzai.includes('e.status === 400'), '关思考现状保留');

assert.strictEqual(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version, '7.15.37');
console.log('v71535 reverse-close ok');

/**
 * AI 批量复刻 — v7.15.1 判官团七维质检 + 尾帧接力 + 付费前预览硬校验
 * 用法：node test/v7151-judge.test.js ；退出码 0 = 全部通过
 * 不启动 Electron、不调真接口、不花钱（¥0）：pipeline 部分 zzai/media
 * 打桩；尾帧抽取用本机真 ffmpeg 造片验证真最后一帧。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const judge = require('../src/judge-panel');
const preflight = require('../src/preflight');
const media = require('../src/media');
const zzai = require('../src/zzai');
const { Pipeline } = require('../src/pipeline');

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + (e && e.message)); process.exitCode = 1; }
}
const FULL = { visual: 90, temporal: 90, script: 90, subject: 90, action: 90, continuity: 90, text: 90 };

(async () => {
  /* ---------- 1. 判官团七维结构 ---------- */
  await ok('七维齐全（画面/时序/脚本遵循/人物商品/动作/连续性/文字）权重合计 1', async () => {
    assert.deepStrictEqual(judge.DIMENSIONS.map((d) => d.label),
      ['画面', '时序', '脚本遵循', '人物商品', '动作', '连续性', '文字']);
    const w = judge.DIMENSIONS.reduce((a, d) => a + d.weight, 0);
    assert.ok(Math.abs(w - 1) < 1e-9, '权重合计应为 1，实际 ' + w);
  });

  await ok('段结论：高分无缺陷=可交付；应改=只重做本段；硬伤=必须重做；未评完=不下结论', async () => {
    assert.strictEqual(judge.evaluateSegment({ index: 0, scores: FULL, defects: [] }).verdict, 'pass');
    const fix = judge.evaluateSegment({ index: 1, scores: FULL, defects: [
      { dimension: '文字', severity: '应改', quote: '精选夏威夷果', evidence: '字幕写成精选夏威夷裸', suggestion: '重做本段' }] });
    assert.strictEqual(fix.verdict, 'fix');
    assert.strictEqual(fix.defects[0].dimension, 'text', '中文维度名应归一');
    assert.strictEqual(fix.defects[0].severity, 'shouldFix', '中文分级名应归一');
    const redo = judge.evaluateSegment({ index: 2, scores: FULL, defects: [
      { dimension: 'subject', severity: 'hard', quote: '换成考拉包装', evidence: '产品还是原品牌', suggestion: '加强产品锁定重做' }] });
    assert.strictEqual(redo.verdict, 'redo');
    const unrated = judge.evaluateSegment({ index: 3, scores: { visual: 95 }, defects: [] });
    assert.strictEqual(unrated.verdict, 'unrated', '未评完不能报通过');
    assert.strictEqual(unrated.complete, false);
    const low = judge.evaluateSegment({ index: 4, scores: { visual: 60, temporal: 60, script: 60, subject: 60, action: 60, continuity: 60, text: 60 }, defects: [] });
    assert.strictEqual(low.verdict, 'redo', '总分低于 70 必须重做');
  });

  await ok('挑刺引用原句：硬伤/应改没带 quote 不成立抛错，品味可不带', async () => {
    assert.throws(() => judge.evaluateSegment({ index: 0, scores: FULL, defects: [
      { dimension: 'text', severity: 'hard', evidence: '字幕乱码' }] }), /必须引用原句/);
    const taste = judge.evaluateSegment({ index: 0, scores: FULL, defects: [
      { dimension: 'visual', severity: 'taste', evidence: '色调偏暖' }] });
    assert.strictEqual(taste.verdict, 'pass', '只有品味缺陷不重做');
    assert.throws(() => judge.evaluateSegment({ index: 0, scores: { visual: 101 }, defects: [] }), /0–100/);
    assert.throws(() => judge.normalizeDefect({ dimension: '配乐', severity: 'hard', quote: 'x' }), /维度不对/);
  });

  await ok('判官团汇总：只重做坏段，好段保留，未评单列不混进通过', async () => {
    const panel = judge.evaluatePanel([
      { seconds: 15, scores: FULL, defects: [] },
      { seconds: 15, scores: FULL, defects: [
        { dimension: 'subject', severity: 'hard', quote: '人物换成@图片2', evidence: '第 2 段还是原片人物', suggestion: '只重做 u02' }] },
      { seconds: 5, scores: { visual: 88 }, defects: [] },
    ]);
    assert.strictEqual(panel.verdict, 'partial-redo');
    assert.deepStrictEqual(panel.redoSegments.map((s) => s.segId), ['u02'], '只重做坏段 u02');
    assert.strictEqual(panel.redoSegments[0].reasons[0].quote, '人物换成@图片2', '重做原因带原句');
    assert.deepStrictEqual(panel.keepSegments, ['u01']);
    assert.deepStrictEqual(panel.unratedSegments, ['u03']);
    assert.ok(panel.suggestion.includes('只重做坏段 u02') && panel.suggestion.includes('不重复扣费'));
    assert.strictEqual(panel.defectCounts.hard, 1);
    const allBad = judge.evaluatePanel([
      { scores: FULL, defects: [{ dimension: 'text', severity: 'hard', quote: '原字幕', evidence: '乱码' }] },
    ]);
    assert.strictEqual(allBad.verdict, 'redo-all');
  });

  await ok('报告骨架/保留已填/汇总回写 + 判官提示词与 JSON 解析', async () => {
    const report = judge.createJudgeReport({ taskId: 't1', segments: [15, 15] });
    assert.strictEqual(report.segments.length, 2);
    assert.strictEqual(report.verdict, 'unrated');
    assert.strictEqual(report.segments[0].scores.visual, null, '骨架不伪造分数');
    report.segments[0].scores = { ...FULL };
    const kept = judge.ensureJudgeReport(report, { taskId: 't1', segments: [15, 15] });
    assert.strictEqual(kept.segments[0].scores.visual, 90, '段数一致保留已填分数');
    const fresh = judge.ensureJudgeReport(report, { taskId: 't1', segments: [15, 15, 5] });
    assert.strictEqual(fresh.segments.length, 3, '段数变了重建骨架');
    const summed = judge.summarizeReport(report);
    assert.strictEqual(summed.segments[0].verdict, 'pass');
    assert.strictEqual(summed.verdict, 'unrated', '还有未评段整片不报通过');
    const prompt = judge.buildJudgePrompt({ segId: 'u02', seconds: 15, scriptLine: '精选夏威夷果' });
    for (const k of judge.DIMENSION_KEYS) assert.ok(prompt.includes(k), '判官提示词含维度 ' + k);
    assert.ok(prompt.includes('quote') && prompt.includes('引用原句'));
    const parsed = judge.parseJudgeResult('```json\n{"scores":' + JSON.stringify(FULL) + ',"defects":[]}\n```', { index: 0 });
    assert.strictEqual(parsed.verdict, 'pass');
    assert.throws(() => judge.parseJudgeResult('没有 JSON'), /解析失败/);
  });

  /* ---------- 2. 付费前预览硬校验 ---------- */
  await ok('dryRun 预览：提示词全文/镜数/参考数/费用齐全，通过不阻断', async () => {
    const r = preflight.buildPreflight({
      modelKey: 'minimax-std', segments: [15, 15], prompts: ['提示词甲全文', '提示词乙全文'],
      lines: ['精选夏威夷果，颗颗饱满', '现在下单立减十元'], shotCount: 8,
      imageCount: 4, videoCount: 1, audioCount: 1, estCost: 3.0, maxCost: 5,
    });
    assert.strictEqual(r.ok, true, JSON.stringify(r.errors));
    assert.deepStrictEqual(r.preview.prompts, ['提示词甲全文', '提示词乙全文']);
    assert.strictEqual(r.preview.shotCount, 8);
    assert.strictEqual(r.preview.segmentCount, 2);
    assert.strictEqual(r.preview.countsPerSegment[0].images, 4);
    assert.strictEqual(r.preview.estCost, 3.0);
    assert.ok(preflight.formatPreflightSummary(r).includes('付费前预览硬校验通过'));
  });

  await ok('超配额/余额不足/参考超限/段长非法：阻断并中文报错', async () => {
    const over = preflight.buildPreflight({
      modelKey: 'minimax-std', segments: [15], prompts: ['x'], estCost: 6, maxCost: 5 });
    assert.strictEqual(over.blocked, true);
    assert.ok(over.errors[0].includes('超过配额上限') && over.errors[0].includes('未提交、未扣费'));
    assert.throws(() => preflight.assertPreflight({
      modelKey: 'minimax-std', segments: [15], prompts: ['x'], estCost: 6, maxCost: 5 }),
      (e) => e.code === 'PREFLIGHT_BLOCKED' && /超过配额上限/.test(e.message));
    const bal = preflight.buildPreflight({
      modelKey: 'minimax-std', segments: [15], prompts: ['x'], estCost: 6, balance: 2 });
    assert.ok(bal.errors.some((e) => e.includes('超过平台余额')));
    const mat = preflight.buildPreflight({
      modelKey: 'minimax-std', segments: [15], prompts: ['x'], imageCount: 10, estCost: 1 });
    assert.ok(mat.errors.some((e) => e.includes('参考图最多 9 张')), JSON.stringify(mat.errors));
    const sec = preflight.buildPreflight({
      modelKey: 'minimax-std', segments: [7], prompts: ['x'], estCost: 1 });
    assert.ok(sec.errors.some((e) => e.includes('只收 5 / 10 / 15 秒')), JSON.stringify(sec.errors));
    const none = preflight.buildPreflight({ modelKey: 'minimax-std', segments: [], prompts: [] });
    assert.strictEqual(none.blocked, true);
  });

  await ok('台词密度过高只警告不阻断；费用未知+有配额警告；空提示词按 requirePrompt 分级', async () => {
    const dense = preflight.buildPreflight({
      modelKey: 'minimax-std', segments: [5], prompts: ['x'],
      lines: ['这是一段非常非常长的台词塞进五秒钟里面根本说不完还要继续说下去才行啊真的说不完啊'], estCost: 0.5 });
    assert.strictEqual(dense.ok, true, '台词密不阻断');
    assert.ok(dense.warnings.some((w) => w.includes('台词密度过高')));
    assert.strictEqual(dense.preview.dialogueDensity[0].level, 'strong');
    const unknown = preflight.buildPreflight({
      modelKey: 'wan-3.0', segments: [15], prompts: ['x'], estCost: null, maxCost: 5 });
    assert.strictEqual(unknown.ok, true);
    assert.ok(unknown.warnings.some((w) => w.includes('无法在提交前核对配额上限')));
    const emptyWarn = preflight.buildPreflight({ modelKey: 'wan-3.0', segments: [15], prompts: [''], estCost: 1 });
    assert.strictEqual(emptyWarn.ok, true);
    const emptyBlock = preflight.buildPreflight({
      modelKey: 'wan-3.0', segments: [15], prompts: [''], estCost: 1, requirePrompt: true });
    assert.strictEqual(emptyBlock.blocked, true);
  });

  /* ---------- 3. 尾帧接力：真 ffmpeg 抽真最后一帧 PNG ---------- */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v7151-'));
  await ok('extractTailFrame：音频尾长于视频也拿到真最后一帧（蓝）PNG', async () => {
    if (!(await media.ffmpegExists())) { console.log('  (本机无 ffmpeg，跳过真抽帧)'); return; }
    const video = path.join(tmp, 'tail.mp4');
    // 视频 2 秒红 + 0.5 秒蓝（末帧蓝），音频 3 秒（音频尾比视频长 0.5 秒）
    await media._runFfmpegRaw(['-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=64x64:r=10:d=2',
      '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=10:d=0.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:d=3',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', video]);
    const out = await media.extractTailFrame(video, path.join(tmp, 'u01_tail.png'));
    const buf = fs.readFileSync(out);
    assert.ok(buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50, '应为 PNG');
    const { stdout } = await media._runFfmpegRaw(
      ['-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' });
    const raw = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout, 'binary');
    let r = 0, b = 0; const px = raw.length / 3;
    for (let i = 0; i < raw.length; i += 3) { r += raw[i]; b += raw[i + 2]; }
    assert.ok(b / px > 200 && r / px < 60, '尾帧应为蓝色末帧，实际 R=' + Math.round(r / px) + ' B=' + Math.round(b / px));
    // 后缀归一：传 .jpg 也落 .png
    const out2 = await media.extractTailFrame(video, path.join(tmp, 'x.jpg'));
    assert.ok(out2.endsWith('.png') && fs.existsSync(out2));
    await assert.rejects(() => media.extractTailFrame(path.join(tmp, '不存在.mp4'), path.join(tmp, 'y.png')), /抽尾帧失败/);
  });

  /* ---------- 4. pipeline 接入：逐段尾帧锚点 / 一起生成不带 / 硬校验拦提交 ---------- */
  const submits = [];
  media.ffmpegExists = async () => true;
  media.probeVideo = async () => ({ duration: 32 });
  media.extractFrame = async (_v, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'frame'); return out; };
  media.extractTailFrame = async (_v, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'tailpng'); return out; };
  media.pressHighlights = async (_i, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'pressed'); return out; };
  media.extractProductCrop = async (_v, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'crop'); return out; };
  media.cutClip = async (_v, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'clip'); return out; };
  media.planTrim = async () => ({ head: 0, end: 15, duration: 15, needsTrim: false });
  media.assemblePlanned = async (_t, _p, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'final'); return { outPath: out, copied: false, encodes: 1, trimmed: false, cutSec: 0, duration: 32 }; };
  media.assemble = async (_t, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'final'); return out; };
  zzai.uploadFile = async (_b, _k, p) => 'https://up.test/' + path.basename(p);
  zzai.estimateVideo = async () => ({ ok: true, amount: 1, approximate: false });
  zzai.submitVideo = async (_b, _k, opts) => {
    submits.push({ images: opts.imageUrls.slice(), prompt: opts.prompt, seconds: opts.seconds });
    return { taskId: 'task_' + submits.length };
  };
  zzai.pollVideo = async () => ({ url: 'https://up.test/out.mp4', cost: 1 });
  zzai.downloadFile = async (_u, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'segvideo'); return out; };

  function makeEnv(genMode, extra) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v7151-pipe-'));
    const tasksDir = path.join(root, 'tasks'); const outDir = path.join(root, 'out');
    fs.mkdirSync(tasksDir, { recursive: true }); fs.mkdirSync(outDir, { recursive: true });
    const srcVideo = path.join(root, 'source.mp4'); fs.writeFileSync(srcVideo, 'video');
    const roleImg = path.join(root, 'role.png'); fs.writeFileSync(roleImg, 'img');
    const prodImg = path.join(root, 'prod.png'); fs.writeFileSync(prodImg, 'img');
    const store = { settings: { apiKey: 'sk-test', baseUrl: 'https://www.zzai.app' },
      tasksDir, outputDir: outDir, ensureOutputDir: () => ({ ok: true, dir: outDir, fellBack: false }) };
    const task = { id: 't-v7151-' + Math.random().toString(36).slice(2, 8), name: 'v7151测试',
      kind: 'r11', mode: 'short', genMode,
      kindData: { prompt: '严格编辑@视频1，商品换成@图片1，人物换成@图片2。', line: 4,
        r11Set: { product: 'upload', person: 'upload', scene: 'keep', voice: 'replace', subtitle: 'keep', watermark: 'keep', bgm: 'remove' } },
      modelKey: 'minimax-std', ratio: '9:16', quality: '768p', sourceDuration: 32,
      segments: [15, 15, 5], segLines: ['', '', ''], script: '', confirmed: true,
      segmentFiles: {}, spent: null, estCost: null,
      files: { video: srcVideo, refRole: roleImg, refProd: prodImg }, ...(extra || {}) };
    return { store, task };
  }

  await ok('逐段模式：尾帧 PNG 进下一段参考图+首帧锚点句，preflight/judgeReport 落任务', async () => {
    submits.length = 0;
    const { store, task } = makeEnv('serial');
    const p = new Pipeline(store, () => {});
    const r = await p.run(task);
    assert.ok(r.finalPath && fs.existsSync(r.finalPath));
    assert.strictEqual(submits.length, 3);
    assert.ok(!submits[0].images.some((u) => u.includes('_tail.png')), '第 1 段无尾帧');
    assert.ok(submits[1].images.some((u) => u.includes('u01_tail.png')), '第 2 段带第 1 段尾帧 PNG');
    assert.ok(submits[2].images.some((u) => u.includes('u02_tail.png')), '第 3 段带第 2 段尾帧 PNG');
    assert.ok(submits[1].prompt.includes('首帧锚点：@图片'), '第 2 段提示词有首帧锚点句');
    assert.ok(!submits[0].prompt.includes('首帧锚点'), '第 1 段无锚点句');
    assert.ok(task.segTailFrames && task.segTailFrames.u01.endsWith('u01_tail.png'), '尾帧登记 task.segTailFrames');
    assert.ok(task.preflight && task.preflight.prompts.length === 3, 'preflight 预览存任务');
    assert.ok(task.preflight.prompts[1].includes('首帧锚点'), '预览提示词与真提交同口径（含锚点句）');
    assert.strictEqual(task.preflight.genMode, 'serial');
    assert.ok(task.judgeReport && task.judgeReport.segments.length === 3, '判官骨架挂任务');
    assert.strictEqual(task.judgeReport.verdict, 'unrated', '未评不伪造通过');
  });

  await ok('一起生成：不带尾帧、无锚点句（误传尾帧也被挡）', async () => {
    submits.length = 0;
    const { store, task } = makeEnv('parallel');
    const p = new Pipeline(store, () => {});
    await p.run(task);
    assert.strictEqual(submits.length, 3);
    for (const s of submits) {
      assert.ok(!s.images.some((u) => u.includes('_tail.png')), '一起生成不带尾帧');
      assert.ok(!s.prompt.includes('首帧锚点'), '一起生成无锚点句');
    }
    assert.strictEqual(task.preflight.genMode, 'parallel');
    // 直接误传尾帧给 buildSegmentInputs 也被挡
    const env = { base: 'https://x', key: 'sk', segsDir: tmp, refs: { prodList: [], roleList: [], sceneList: [] },
      audioUrls: [], segments: [15, 15], lines: ['', ''], segFirstUrls: ['https://x/f1.jpg', 'https://x/f2.jpg'],
      prodUrl: null, productLock: {}, starts: [0, 15], refVideoUrl: null, segClipUrls: null };
    const r2 = await p.buildSegmentInputs(task, env, 1, 'https://x/u01_tail.png');
    assert.strictEqual(r2.continuityUrl, null, 'parallel 误传尾帧应被挡');
  });

  await ok('尾帧保位：替换图塞满 9 张时尾帧仍进数组（占末位）', async () => {
    const { store, task } = makeEnv('serial');
    const p = new Pipeline(store, () => {});
    const prodList = Array.from({ length: 9 }, (_, i) => 'https://x/prod' + i + '.png');
    const env = { base: 'https://x', key: 'sk', segsDir: tmp,
      refs: { prod: prodList[0], prodList, roleList: [], sceneList: [] },
      audioUrls: [], segments: [15, 15], lines: ['', ''],
      segFirstUrls: ['https://x/f1.jpg', 'https://x/f2.jpg'],
      prodUrl: null, productLock: {}, starts: [0, 15], refVideoUrl: null, segClipUrls: null };
    const r = await p.buildSegmentInputs(task, env, 1, 'https://x/u01_tail.png');
    assert.strictEqual(r.images.length, 9);
    assert.ok(r.images.includes('https://x/u01_tail.png'), '尾帧不能被挤出上限');
    assert.strictEqual(r.continuityIndex, 9);
    assert.ok(r.prompt.includes('首帧锚点：@图片9'), '锚点句编号与数组位置一致');
  });

  await ok('付费前硬校验接入：超配额在提交前拦下，零提交', async () => {
    submits.length = 0;
    const { store, task } = makeEnv('serial', { maxCost: 0.01 });
    const p = new Pipeline(store, () => {});
    let err = null;
    try { await p.run(task); } catch (e) { err = e; }
    assert.ok(err && err.code === 'PREFLIGHT_BLOCKED', '应被硬校验拦下，实际：' + (err && err.message));
    assert.ok(/超过配额上限/.test(err.message));
    assert.strictEqual(submits.length, 0, '拦下后零提交、未扣费');
  });

  await ok('尾帧抽取失败不阻断：takeLastFrame 返回 null', async () => {
    const { store, task } = makeEnv('serial');
    const p = new Pipeline(store, () => {});
    const orig = media.extractTailFrame;
    media.extractTailFrame = async () => { throw new Error('ffmpeg 炸了'); };
    try {
      const r = await p.takeLastFrame(task, tmp, 'u01', path.join(tmp, 'seg.mp4'), 0, 3, 50);
      assert.strictEqual(r, null);
    } finally { media.extractTailFrame = orig; }
  });

  console.log('v7151-judge', pass, 'passed');
  if (process.exitCode) console.error('有失败项，见上');
})();

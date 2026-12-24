/**
 * AI 批量复刻 — v7.7 一起生成（并行分段）+ 一致性加强 mock 测试
 * 用法：node test/v77-parallel.test.js ；退出码 0 = 全部通过
 * 不启动 Electron、不调真接口、不花钱（¥0）：zzai / media 模块打桩，
 * 真实 Pipeline.run 全流程跑，捕获每段提交体逐段比对。
 * 断言口径（用户要求保证效果、能落地）：
 *  1. 并行模式各段在上一段完成前就已提交（真并发，不是假并行）；
 *  2. 每段参考图集合与顺序完全一致（共享参考图同位置，只有本段首帧/
 *     本段视频片段随段变化），人物/产品/场景锁定句逐段原文一致；
 *  3. 逐段模式行为不变（顺序提交、带连续帧、不加并行锁定句）；
 *  4. 并行某段确定性失败 → 任务如实失败并指出哪段，不拼缺段成片；
 *     明确被拒的瞬时失败（1011 模型繁忙）退避重试；提交结果未知
 *     （503/网络）不自动重提防重复扣费；断点续跑只补未完成段。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zzai = require('../src/zzai');
const media = require('../src/media');
const { Pipeline, PARALLEL_CONCURRENCY } = require('../src/pipeline');

const PROMPT7 = '严格编辑@视频1 ，完全保留@视频1 里的角色动作/运镜路径/镜头角度/卡点节奏不变。\n\n'
  + '1.将@视频1 里角色所展示介绍的商品100%完全替换为@图片1 。\n'
  + '2.将@视频1 里的主体角色(的人物或动物)替换为@图片2 ，完全使用@图片2 里的人物或动物等角色外貌(包括五官/服装/配饰/肤色等)，根据时间线将替换后的角色@图片2 复用@视频1 里主体角色的动作(包括动作幅度/朝向/比例/站位/表情/情绪/眼神等)改。\n'
  + '3.完全100%保持@视频1 里的背景场景不变。\n'
  + '4.完全100%保持@视频1 里的人物对白、人物音色、口型、语速、情绪及环境音/特效音不变。\n'
  + '5.将视频里的所有对白字幕、文字字幕、花字贴纸全部彻底清除，视频里不要出现任何对白字幕、文字字幕、花字贴纸。\n'
  + '6.将视频里的所有水印、Logo、台标及角标全部彻底清除，视频里不要出现任何水印、Logo、台标及角标。\n'
  + '7.完全100%保持@视频1 里的背景音乐(BGM)不变。';

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + (e && e.message)); process.exitCode = 1; }
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* ---------- 打桩：media（本地 ffmpeg 全部假装成功并写文件） ---------- */
const mediaCalls = { assemble: [], trimTake: [] };
media.ffmpegExists = async () => true;
media.probeVideo = async () => ({ duration: 32 });
media.extractFrame = async (_v, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'frame'); return out; };
media.extractTailFrame = async (_v, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'tailpng'); return out; };
media.pressHighlights = async (_i, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'pressed'); return out; };
media.extractProductCrop = async (_v, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'crop'); return out; };
media.cutClip = async (_v, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'clip'); return out; };
media.planTrim = async (src) => { mediaCalls.trimTake.push(src); return { head: 0, end: 15, duration: 15, needsTrim: false }; };
media.assemblePlanned = async (takes, _plans, out) => { mediaCalls.assemble.push(takes.slice()); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'final'); return { outPath: out, copied: takes.length === 1, encodes: takes.length > 1 ? 1 : 0, trimmed: false, cutSec: 0, duration: 32 }; };
media.assemble = async (trims, out) => { mediaCalls.assemble.push(trims.slice()); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'final'); return out; };

/* ---------- 打桩：zzai（捕获每段提交体 + 时序） ---------- */
let submits = [];      // {t, seq, seg, seconds, images, prompt, videoUrls}
let eventSeq = 0;      // 全局事件序号（时序断言用序号，不用毫秒时间戳，免同毫秒竞态）
let completions = [];  // {t, seg}
let inFlight = 0, maxInFlight = 0;
let submitBehavior = null; // (seg, attemptOfSeg) => Error|null
const segAttempts = {};
function segOfImages(images) {
  const f = (images || []).find((u) => /seg\d+_first\.jpg/.test(u));
  return f ? parseInt(f.match(/seg(\d+)_first/)[1], 10) : 0;
}
zzai.uploadFile = async (_base, _key, p) => 'https://up.test/' + path.basename(p);
zzai.estimateVideo = async () => ({ ok: true, amount: 1, approximate: false, range: null });
zzai.submitVideo = async (_base, _key, opts) => {
  const seg = segOfImages(opts.imageUrls);
  segAttempts[seg] = (segAttempts[seg] || 0) + 1;
  submits.push({ t: Date.now(), seq: ++eventSeq, seg, seconds: opts.seconds, images: opts.imageUrls.slice(), prompt: opts.prompt, videoUrls: (opts.videoUrls || []).slice() });
  if (submitBehavior) {
    const err = submitBehavior(seg, segAttempts[seg]);
    if (err) throw err;
  }
  inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
  return { taskId: 'task_seg' + seg + '_' + segAttempts[seg] };
};
let pollDelayMs = 300;
zzai.pollVideo = async (_base, _key, taskId) => {
  await sleep(pollDelayMs);
  inFlight--;
  const seg = parseInt(taskId.match(/task_seg(\d+)_/)[1], 10);
  completions.push({ t: Date.now(), seq: ++eventSeq, seg });
  return { url: 'https://up.test/out' + seg + '.mp4', cost: 1 };
};
zzai.downloadFile = async (_url, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, 'segvideo'); return out; };

function resetCapture() {
  submits = []; completions = []; inFlight = 0; maxInFlight = 0; eventSeq = 0;
  submitBehavior = null; mediaCalls.assemble = []; mediaCalls.trimTake = [];
  for (const k of Object.keys(segAttempts)) delete segAttempts[k];
}

function makeEnv(genMode, segments, duration) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v77-'));
  const tasksDir = path.join(root, 'tasks');
  const outDir = path.join(root, 'out');
  fs.mkdirSync(tasksDir, { recursive: true }); fs.mkdirSync(outDir, { recursive: true });
  const srcVideo = path.join(root, 'source.mp4'); fs.writeFileSync(srcVideo, 'video');
  const roleImg = path.join(root, 'role.png'); fs.writeFileSync(roleImg, 'img');
  const prodImg = path.join(root, 'prod.png'); fs.writeFileSync(prodImg, 'img');
  const store = {
    settings: { apiKey: 'sk-test', baseUrl: 'https://www.zzai.app' },
    tasksDir, outputDir: outDir,
    ensureOutputDir: () => ({ ok: true, dir: outDir, fellBack: false }),
  };
  const task = {
    id: 't-v77-' + Math.random().toString(36).slice(2, 8),
    name: 'v77测试', kind: 'r11', mode: 'short', genMode,
    kindData: { prompt: PROMPT7, line: 4, r11Set: { product: 'upload', person: 'upload', scene: 'keep', voice: 'keep', subtitle: 'remove', watermark: 'remove', bgm: 'keep' } },
    modelKey: 'minimax-std', ratio: '9:16', quality: '768p',
    sourceDuration: duration, segments: segments.slice(), segLines: segments.map(() => ''),
    script: '', confirmed: true, segmentFiles: {}, spent: null, estCost: null,
    files: { video: srcVideo, refRole: roleImg, refProd: prodImg },
  };
  return { root, store, task };
}

(async () => {
  /* ---------- 1. 并行：真并发提交 + 参考图/锁定句逐段一致 ---------- */
  await ok('一起生成 32 秒 3 段：3 段在第 1 段完成前全部提交（真并发）', async () => {
    resetCapture(); pollDelayMs = 800;
    const { store, task } = makeEnv('parallel', [15, 15, 5], 32);
    const p = new Pipeline(store, () => {});
    const r = await p.run(task);
    assert.strictEqual(submits.length, 3, '应提交 3 段，实际 ' + submits.length);
    const firstCompleteSeq = Math.min(...completions.map((c) => c.seq));
    submits.forEach((s) => assert.ok(s.seq < firstCompleteSeq, '第 ' + s.seg + ' 段应在首段完成前已提交（并发提交）'));
    assert.strictEqual(maxInFlight, 3, '3 段应同时在跑，maxInFlight=' + maxInFlight);
    assert.ok(r.finalPath && fs.existsSync(r.finalPath), '成片应生成');
    assert.strictEqual(mediaCalls.assemble.length, 1, '只拼接一次');
    // 拼接顺序 = 原片段顺序 u01,u02,u03
    const trimOrder = mediaCalls.trimTake.map((f) => path.basename(f).slice(0, 3));
    assert.deepStrictEqual(trimOrder, ['u01', 'u02', 'u03'], '拼接段顺序应为 u01,u02,u03，实际 ' + trimOrder);
    // 一致性核对帧已抽存
    ['u01', 'u02', 'u03'].forEach((id) => {
      assert.ok(task.segGenFirstFrames && task.segGenFirstFrames[id] && fs.existsSync(task.segGenFirstFrames[id]), id + ' 核对首帧应存在');
    });
  });

  await ok('一起生成一致性：每段参考图集合与顺序完全一致（共享图同位置）', async () => {
    // 沿用上一例的 submits
    const bySeg = {};
    submits.forEach((s) => { bySeg[s.seg] = s; });
    const lens = [1, 2, 3].map((i) => bySeg[i].images.length);
    assert.deepStrictEqual(lens, [4, 4, 4], '每段图片张数应相同，实际 ' + lens);
    // 位置 0=商品图 1=人物图 3=场景锚点（第1段首帧），逐段完全相同
    [0, 1, 3].forEach((pos) => {
      assert.strictEqual(bySeg[1].images[pos], bySeg[2].images[pos], '位置 ' + pos + ' 第1/2段应相同');
      assert.strictEqual(bySeg[2].images[pos], bySeg[3].images[pos], '位置 ' + pos + ' 第2/3段应相同');
    });
    assert.ok(bySeg[1].images[0].endsWith('prod.png'), '@图片1 应为商品图');
    assert.ok(bySeg[1].images[1].endsWith('role.png'), '@图片2 应为人物图');
    // 位置 2 = 本段原片首帧，随段变化且对号
    [1, 2, 3].forEach((i) => assert.ok(bySeg[i].images[2].includes('seg0' + i + '_first.jpg'), '第 ' + i + ' 段首帧应对号'));
    assert.ok(bySeg[1].images[3].includes('seg01_first.jpg'), '锚点应为第 1 段首帧');
    // 每段参考视频片段对号
    [1, 2, 3].forEach((i) => {
      assert.strictEqual(bySeg[i].videoUrls.length, 1, '第 ' + i + ' 段应带 1 个参考视频片段');
      assert.ok(bySeg[i].videoUrls[0].includes('seg0' + i + '_clip'), '第 ' + i + ' 段视频片段应对号：' + bySeg[i].videoUrls[0]);
    });
  });

  await ok('一起生成一致性：人物/产品/场景锁定句逐段原文一致，7 条款保留', async () => {
    const bySeg = {};
    submits.forEach((s) => { bySeg[s.seg] = s; });
    const lockBlock = (prompt) => prompt.split('\n').slice(0, 3).join('\n');
    assert.strictEqual(lockBlock(bySeg[1].prompt), lockBlock(bySeg[2].prompt), '第1/2段锁定句应原文一致');
    assert.strictEqual(lockBlock(bySeg[2].prompt), lockBlock(bySeg[3].prompt), '第2/3段锁定句应原文一致');
    const lb = lockBlock(bySeg[1].prompt);
    assert.ok(lb.includes('场景锁定：') && lb.includes('@图片4'), '场景锁定句应引用锚点 @图片4：' + lb);
    assert.ok(lb.includes('人物锁定：全片出镜人物统一为@图片2 中的人物'), '人物锁定句应锁 @图片2');
    assert.ok(lb.includes('各段是同一个人、同一套衣服'), '人物锁定句应写明同一人同一套衣服');
    assert.ok(lb.includes('产品锁定：全片商品统一为@图片1 中的商品'), '产品锁定句应锁 @图片1');
    [1, 2, 3].forEach((i) => assert.ok(bySeg[i].prompt.endsWith(PROMPT7), '第 ' + i + ' 段 7 条款原文保留在锁定句之后'));
  });

  /* ---------- 2. 逐段模式行为不变 ---------- */
  await ok('逐段生成（默认）：顺序提交、带连续帧、不加并行锁定句', async () => {
    resetCapture(); pollDelayMs = 150;
    const { store, task } = makeEnv('serial', [15, 15, 5], 32);
    const p = new Pipeline(store, () => {});
    await p.run(task);
    assert.strictEqual(submits.length, 3);
    const subSeq = {}; submits.forEach((s) => { subSeq[s.seg] = s.seq; });
    const compSeq = {}; completions.forEach((c) => { compSeq[c.seg] = c.seq; });
    assert.ok(subSeq[2] > compSeq[1], '第 2 段应在第 1 段完成后才提交');
    assert.ok(subSeq[3] > compSeq[2], '第 3 段应在第 2 段完成后才提交');
    assert.strictEqual(maxInFlight, 1, '逐段模式同时只有 1 段在跑');
    const bySeg = {}; submits.forEach((s) => { bySeg[s.seg] = s; });
    assert.strictEqual(bySeg[1].images.length, 3, '逐段第 1 段图片 [商品,人物,首帧]');
    assert.strictEqual(bySeg[2].images.length, 5, '逐段第 2 段图片 [商品,人物,首帧,连续帧,锚点]');
    assert.ok(bySeg[2].images[3].includes('u01_tail.png'), '第 2 段应带第 1 段尾帧 PNG 作首帧锚点');
    [1, 2, 3].forEach((i) => {
      assert.ok(!bySeg[i].prompt.includes('人物锁定：'), '逐段模式不加人物锁定句');
      assert.ok(!bySeg[i].prompt.includes('产品锁定：'), '逐段模式不加产品锁定句');
    });
  });

  /* ---------- 3. 并行失败如实 ---------- */
  await ok('一起生成某段 401 确定性失败：任务如实失败指出哪段、不拼缺段成片', async () => {
    resetCapture(); pollDelayMs = 120;
    submitBehavior = (seg) => {
      if (seg === 2) { const e = new Error('HTTP 401（/v1/video/generations）：Invalid token'); e.status = 401; return e; }
      return null;
    };
    const { store, task } = makeEnv('parallel', [15, 15, 5], 32);
    const p = new Pipeline(store, () => {});
    let err = null;
    try { await p.run(task); } catch (e) { err = e; }
    assert.ok(err, 'run 应抛错');
    assert.ok(/一起生成有 1 段失败/.test(err.message), '错误应说明一起生成失败段数：' + err.message);
    assert.ok(err.message.includes('第 2 段'), '错误应指出第 2 段：' + err.message);
    assert.strictEqual(mediaCalls.assemble.length, 0, '缺段时绝不拼接成片');
    assert.ok(task.segmentFiles.u01 && task.segmentFiles.u03, '成功段应保存供断点续跑');
    assert.ok(!task.segmentFiles.u02, '失败段不应登记成片文件');
    assert.strictEqual(segAttempts[2], 1, '401 确定性错误不重试');
  });

  await ok('一起生成明确被拒瞬时失败退避重试后成功，成片正常拼接', async () => {
    resetCapture(); pollDelayMs = 100;
    submitBehavior = (seg, attempt) => {
      // 1011 模型繁忙 = 平台明确拒绝、未建任务，退避后新尝试安全；
      // 503/网络类提交结果未知则不自动重提（v7141 台账专项覆盖）
      if (seg === 1 && attempt === 1) { const e = new Error('1011 model busy'); e.status = 429; return e; }
      return null;
    };
    const { store, task } = makeEnv('parallel', [15, 15, 5], 32);
    const p = new Pipeline(store, () => {});
    const r = await p.run(task);
    assert.strictEqual(segAttempts[1], 2, '第 1 段被拒瞬时失败应退避重试一次');
    assert.ok(r.finalPath && fs.existsSync(r.finalPath), '重试成功后应出成片');
    assert.strictEqual(mediaCalls.assemble.length, 1);
  });

  await ok('一起生成断点续跑：已生成段跳过，只补未完成段', async () => {
    resetCapture(); pollDelayMs = 100;
    const { store, task, root } = makeEnv('parallel', [15, 15, 5], 32);
    const doneFile = path.join(root, 'u01_done.mp4'); fs.writeFileSync(doneFile, 'done');
    task.segmentFiles = { u01: doneFile };
    const p = new Pipeline(store, () => {});
    await p.run(task);
    const segsSubmitted = submits.map((s) => s.seg).sort();
    assert.deepStrictEqual(segsSubmitted, [2, 3], '只应提交第 2、3 段，实际 ' + segsSubmitted);
    assert.strictEqual(mediaCalls.assemble.length, 1, '补齐后正常拼接');
  });

  /* ---------- 4. 并发上限 ---------- */
  await ok('一起生成并发上限 ' + PARALLEL_CONCURRENCY + ' 段：6 段同时最多跑 ' + PARALLEL_CONCURRENCY + ' 段', async () => {
    resetCapture(); pollDelayMs = 600;
    const { store, task } = makeEnv('parallel', [5, 5, 5, 5, 5, 5], 30);
    media.probeVideo = async () => ({ duration: 30 });
    try {
      const p = new Pipeline(store, () => {});
      await p.run(task);
    } finally {
      media.probeVideo = async () => ({ duration: 32 });
    }
    assert.strictEqual(submits.length, 6, '6 段都应提交');
    assert.ok(maxInFlight <= PARALLEL_CONCURRENCY, '并发不应超过上限，maxInFlight=' + maxInFlight);
    assert.ok(maxInFlight >= 3, '应真并发（>=3），maxInFlight=' + maxInFlight);
    const trimOrder = mediaCalls.trimTake.map((f) => path.basename(f).slice(0, 3));
    assert.deepStrictEqual(trimOrder, ['u01', 'u02', 'u03', 'u04', 'u05', 'u06'], '拼接顺序按原片段序');
  });

  /* ---------- 5. 带场景上传的并行一致性（buildSegmentInputs 直测） ---------- */
  await ok('一起生成带场景图：每段图片同集合同顺序、锁定句编号逐段相同', async () => {
    const p = new Pipeline({});
    p.uploadIfLocal = async () => null;
    const task = { kind: 'r11', genMode: 'parallel', kindData: { prompt: PROMPT7 }, modelKey: 'minimax-std', ratio: '9:16', quality: '768p', segments: [15, 15] };
    const env = {
      base: 'https://www.zzai.app', key: 'sk-test', segsDir: '/tmp/fake-segs',
      segments: [15, 15], lines: ['', ''],
      segFirstUrls: ['https://up.test/seg01_first.jpg', 'https://up.test/seg02_first.jpg'],
      refs: { prod: 'https://up.test/prod.png', role: 'https://up.test/role.png', scene: 'https://up.test/scene.jpg' },
      audioUrls: [], prodUrl: null, productLock: {}, starts: [0, 15], refVideoUrl: null, segClipUrls: null,
    };
    const a = await p.buildSegmentInputs(task, env, 0, null);
    const b = await p.buildSegmentInputs(task, env, 1, null);
    assert.deepStrictEqual(a.images, ['https://up.test/prod.png', 'https://up.test/role.png', 'https://up.test/scene.jpg', 'https://up.test/seg01_first.jpg', 'https://up.test/scene.jpg']);
    assert.deepStrictEqual(b.images, ['https://up.test/prod.png', 'https://up.test/role.png', 'https://up.test/scene.jpg', 'https://up.test/seg02_first.jpg', 'https://up.test/scene.jpg']);
    const lockBlock = (prompt) => prompt.split('\n').slice(0, 3).join('\n');
    assert.strictEqual(lockBlock(a.prompt), lockBlock(b.prompt), '锁定句逐段原文一致');
    assert.ok(lockBlock(a.prompt).includes('场景锁定：全片背景场景统一为@图片5'), '场景锁定引用末尾锚点 @图片5');
  });

  /* ---------- 6. 单段并行 = 逐段路径 ---------- */
  await ok('单段视频选一起生成：走逐段路径、不加锁定句、正常完成', async () => {
    resetCapture(); pollDelayMs = 80;
    const { store, task } = makeEnv('parallel', [15], 15);
    media.probeVideo = async () => ({ duration: 15 });
    try {
      const p = new Pipeline(store, () => {});
      const r = await p.run(task);
      assert.ok(r.finalPath);
    } finally {
      media.probeVideo = async () => ({ duration: 32 });
    }
    assert.strictEqual(submits.length, 1);
    assert.ok(!submits[0].prompt.includes('人物锁定：'), '单段不加并行锁定句');
  });

  console.log('\nv77-parallel: ' + pass + ' passed' + (process.exitCode ? ' (有失败)' : ''));
})();

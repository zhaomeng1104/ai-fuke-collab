/**
 * AI 批量复刻 — 全功能 dry-run 测试（多模型版 v2）
 * 用法：node test/functional-v2.test.js
 * 不用真实 key、不登录、不付费、不调真实接口：
 *  - zzai 提交/轮询/下载/上传全部 mock（只走 pipeline 的真实代码路径）；
 *  - 媒体处理（抽帧/QC/裁切/装配）用本机系统 ffmpeg + 生成的测试视频跑真实逻辑；
 *  - 渲染层（app.js）是浏览器代码，在 Node 里跑不了，用 Electron 实机冒烟另测，
 *    这里只校验它依赖的注册表/改写逻辑和 HTML 里的控件是否存在。
 * 失败时进程退出码非 0。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');

const models = require('../src/models');
const planner = require('../src/planner');
const media = require('../src/media');
const { Store } = require('../src/store');
const { Pipeline } = require('../src/pipeline');

let pass = 0;
const pending = [];
function ok(name, fn) {
  try { fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
function okAsync(name, fn) {
  pending.push(async () => {
    try { await fn(); pass++; console.log('PASS  ' + name); }
    catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
  });
}
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(cmd + ' 失败：' + (stderr || err.message).slice(0, 300)));
      else resolve({ stdout, stderr });
    });
  });
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-func-'));
const SRC_VIDEO = path.join(TMP, 'source_32s.mp4');
const SEG_VIDEO = path.join(TMP, 'segment.mp4');

/* ---------- 1. 模型注册表（现行 14 个：6 zzai + 8 外部线） ---------- */
ok('模型注册表：14 个模型，默认 Wan 3.0，主力线实价在册', () => {
  const list = Object.values(models.MODELS);
  assert.strictEqual(list.length, 14);
  assert.strictEqual(list.filter((m) => !m.provider || m.provider === 'zzai').length, 6);
  assert.strictEqual(models.DEFAULT_MODEL_KEY, 'wan-3.0');
  assert.strictEqual(models.getModel('cangyuan-omni').unitPrice, 1); // ¥1.00/10秒段
  assert.strictEqual(models.getModel('cangyuan-muse2').pricePerSecond, 0.06); // 30 秒 ¥1.80
  assert.strictEqual(models.getModel('manxiaobai-mini').unitPrice, 1.44);
  assert.strictEqual(models.getModel('manxiaobai-kling').unitPrice, 0.08);
  for (const m of list) {
    assert.ok(m.name && m.priceRange && m.resolutions.length, m.key + ' 缺名称/价格/分辨率');
    assert.ok(!/全程锁定|保证不走样/.test(m.face || ''), m.key + ' 人脸写了未经证实的保证');
  }
});
ok('渲染层 HTML：超级编导费用实价 + 兑换页无假算力 + 语音不可用明示', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.includes('编导 ¥0.01 + 出片 ¥1.80 = ¥1.81'), '超级编导初始费用应为编导¥0.01+出片¥1.80=¥1.81（与网页版一致）');
  assert.ok(html.includes('这里没有算力可兑换'), '兑换页应明示无算力可兑换');
  assert.ok(!html.includes('教程同款'), '兑换页不应再有教程同款假文案');
  assert.ok(!html.includes('今日剩余 05:00'), '语音不应显示假剩余时长');
  assert.ok(html.includes('id="modelDialog"'), '缺模型选择弹窗');
});

/* ---------- 4. 长视频分段（按模型上限） ---------- */
ok('长视频分段：Wan 125 秒按 15 秒切，总和 125，每段 ≤15', () => {
  const segs = planner.planLongSegments(125, 15, 'wan-3.0');
  assert.strictEqual(planner.segSum(segs), 125);
  assert.ok(segs.every((s) => s >= 2 && s <= 15), '分段越界：' + segs.join('+'));
});
ok('长视频分段：Wan 125 秒按 30 秒切成 5 段，每段 25 秒', () => {
  const segs = planner.planLongSegments(125, 30, 'wan-3.0');
  assert.deepStrictEqual(segs, [25, 25, 25, 25, 25]);
});
ok('长视频分段：MiniMax 选 30 秒被钳回 15 秒（不支持 30 秒段）', () => {
  const segs = planner.planLongSegments(125, 30, 'minimax');
  assert.ok(segs.every((s) => s <= 15), 'MiniMax 出现超 15 秒段：' + segs.join('+'));
  assert.strictEqual(planner.segSum(segs), 125);
});
ok('短视频分段：32 秒 Wan 切 16+16，MiniMax 切 15+15+5（补齐规则）', () => {
  assert.deepStrictEqual(planner.planSegments(32, 'wan-3.0'), [16, 16]);
  assert.deepStrictEqual(planner.planSegments(32, 'minimax'), [15, 15, 5]);
});
ok('分段台词：长视频按时长占比 + 标点吸附切分，末段取剩余全部', () => {
  const segs = [25, 25, 25, 25, 25];
  const lines = planner.splitScriptLong('第一句台词在这里。第二句台词在这里。第三句台词在这里。第四句台词在这里。第五句台词在这里。', segs, 125);
  assert.strictEqual(lines.length, 5);
  assert.strictEqual(lines.join(''), '第一句台词在这里。第二句台词在这里。第三句台词在这里。第四句台词在这里。第五句台词在这里。');
});

/* ---------- 5. 1:1 任务记录字段（线路/替换/提示词/比例/分辨率/时长） ---------- */
ok('1:1 任务记录：主进程建任务存下模型/比例/分辨率/改动清单/产品锁/字幕/换产品/逐段台词', () => {
  const mainJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  for (const f of ['modelKey', 'model: model.name', 'ratio', 'quality', 'changes', 'productLock', 'subtitleMode', 'swap', 'segLines', 'segments', 'maxCost']) {
    assert.ok(mainJs.includes(f), 'main.js 建任务缺字段：' + f);
  }
  // 改动清单 6 组都在（产品/人物/场景文字/构图/字幕/新增元素）
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  for (const g of ['product', 'person', 'scene', 'voice', 'subtitle', 'watermark', 'bgm']) {
    assert.ok(html.includes('data-r11-set="' + g + '"'), '缺 1:1 替换开关：' + g);
  }
});
ok('1:1 任务记录：水印、背景音乐两项替换有独立选项（网页版 1:1 的 7 项之一）', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.includes('data-r11-set="watermark"'), '缺“水印”替换项（网页版 1:1 有，客户端没有）');
  assert.ok(html.includes('data-r11-set="bgm"'), '缺“背景音乐”替换项（网页版 1:1 有，客户端没有）');
});
ok('1:1 提示词：水印/背景音乐按所选开关写进提示词（保留就保留，去除就禁掉）', () => {
  const pKeep = planner.buildPrompt({
    segmentIndex: 0, segmentSeconds: 10, scriptLine: '你好', ratio: '9:16',
    avatar: { name: '测试人物', age: 30, style: '日常', scene: '室内' }, personCount: 1, changes: { subtitle: '不要字幕' },
    watermarkMode: 'keep', bgmMode: 'keep',
  });
  assert.ok(!/no watermarks/i.test(pKeep), '水印选“保留”，提示词还在禁水印');
  assert.ok(!/absolutely NO music/i.test(pKeep), 'BGM 选“保留”，提示词还在禁音乐');
  const pRemove = planner.buildPrompt({
    segmentIndex: 0, segmentSeconds: 10, scriptLine: '你好', ratio: '9:16',
    avatar: { name: '测试人物', age: 30, style: '日常', scene: '室内' }, personCount: 1, changes: { subtitle: '不要字幕' },
    watermarkMode: 'remove', bgmMode: 'remove',
  });
  assert.ok(/no watermark/i.test(pRemove), '水印选“去除”，提示词没禁水印');
  assert.ok(/absolutely NO music/i.test(pRemove), 'BGM 选“去除”，提示词没禁音乐');
});

/* ---------- 6. 费用显示（预估接口口径） ---------- */
ok('费用显示：非 MiniMax 模型固定单价返回 null（以预估为准，不编数字）', () => {
  assert.strictEqual(planner.segCost(10, '720p', 'wan-3.0'), null);
  assert.strictEqual(planner.costFor(10, '720p', 3, 'seedance-2.5'), null);
  assert.strictEqual(typeof planner.segCost(10, '768p', 'minimax'), 'number');
  assert.strictEqual(planner.costFor(10, '768p', 3, 'minimax'), 10 * 0.10 + 3 * 0.044);
});

/* ---------- 7. 输出文件夹（可选 + 回落） ---------- */
okAsync('输出文件夹：自定义文件夹可用时创建并使用', async () => {
  const custom = path.join(TMP, 'my-output');
  const store = new Store(path.join(TMP, 'ud1'), path.join(TMP, 'default-out'));
  store.outputDir = custom;
  const chk = store.ensureOutputDir();
  assert.strictEqual(chk.ok, true);
  assert.strictEqual(chk.dir, custom);
  assert.ok(fs.existsSync(custom), '自定义文件夹没建出来');
});
okAsync('输出文件夹：自定义文件夹建不出来时回落默认，不丢成片', async () => {
  const blocker = path.join(TMP, 'blocker-file');
  fs.writeFileSync(blocker, 'x');
  const store = new Store(path.join(TMP, 'ud2'), path.join(TMP, 'default-out2'));
  store.outputDir = path.join(blocker, 'sub'); // 父级是文件，mkdir 一定失败
  const chk = store.ensureOutputDir();
  assert.strictEqual(chk.ok, true);
  assert.strictEqual(chk.fellBack, true);
  assert.strictEqual(chk.dir, path.join(TMP, 'default-out2'));
});

/* ---------- 8. 真实媒体处理（系统 ffmpeg + 生成的测试视频） ---------- */
okAsync('准备测试视频：32 秒 360x640 测试源 + 16 秒段视频', async () => {
  await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=32:size=360x640:rate=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=32', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', SRC_VIDEO]);
  await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=16:size=360x640:rate=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=16', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', SEG_VIDEO]);
  const info = await media.probeVideo(SRC_VIDEO);
  assert.ok(Math.abs(info.duration - 32) < 0.5, '源视频时长不对：' + info.duration);
});
okAsync('抽帧：extractFrame 真实抽出帧图文件（frameQC 已移除，现行质检靠抽帧对比）', async () => {
  const frame = path.join(TMP, 'qc-frame.jpg');
  await media.extractFrame(SEG_VIDEO, frame, 1);
  assert.ok(fs.existsSync(frame) && fs.statSync(frame).size > 1000, '帧图没抽出来');
});
okAsync('装配：两段 16 秒用 0.12 秒交叉溶解拼成约 31.88 秒', async () => {
  const t1 = path.join(TMP, 'trim1.mp4');
  const t2 = path.join(TMP, 'trim2.mp4');
  await media.trimTake(SEG_VIDEO, t1, null);
  await media.trimTake(SEG_VIDEO, t2, null);
  const out = path.join(TMP, 'assembled.mp4');
  await media.assemble([t1, t2], out, '9:16');
  const info = await media.probeVideo(out);
  // 两段各约 16 秒（裁切可能去掉少量静音头尾），接缝 0.12 秒重叠，总长约 31.88 秒上下 1 秒
  assert.ok(info.duration > 30 && info.duration < 33, '装配总长不对：' + info.duration);
});

/* ---------- 9. 流水线端到端（mock zzai，不碰真实网络） ---------- */
okAsync('流水线端到端：Wan 3.0、32 秒短视频，生成→QC→装配全走通，任务记录完整', async () => {
  const zzai = require('../src/zzai');
  let submitCalls = 0;
  let pollCalls = 0;
  const origSubmit = zzai.submitVideo;
  const origPoll = zzai.pollVideo;
  const origDownload = zzai.downloadFile;
  const origUpload = zzai.uploadFile;
  const origEstimate = zzai.estimateVideo;
  zzai.uploadFile = async () => 'https://mock.zzai.app/up/' + Math.random().toString(36).slice(2, 8) + '.jpg';
  zzai.submitVideo = async () => { submitCalls++; return { taskId: 'mock-task-' + submitCalls }; };
  zzai.pollVideo = async () => { pollCalls++; return { url: SEG_VIDEO, cost: 1.23 }; };
  zzai.downloadFile = async (url, dest) => { fs.copyFileSync(SEG_VIDEO, dest); };
  zzai.estimateVideo = async () => ({ ok: true, amount: 2.5, approximate: false, note: 'mock' });
  try {
    const userData = path.join(TMP, 'ud-pipe');
    const outDir = path.join(TMP, 'pipe-out');
    const store = new Store(userData, outDir);
    store.settings.apiKey = 'sk-test-fake-key-never-sent';
    store.settings.baseUrl = 'https://www.zzai.app';
    const pipe = new Pipeline(store, () => {});
    const task = {
      id: 't-func-001', name: '功能测试任务', sourceName: 'source_32s.mp4',
      sourceDuration: 32, mode: 'short', segLen: 15, modelKey: 'wan-3.0',
      personCount: 1, avatarId: 1, avatarIdB: 3, posA: '左侧', posB: '右侧',
      outfitA: '', outfitB: '', ratio: '9:16', quality: '720p', maxCost: 10,
      script: '这汤圆手工现包，黑芝麻馅，皮薄馅大，咬一口满嘴香。',
      swap: { oldProduct: '油条', newProduct: '汤圆', oldPoints: '金黄酥脆', newPoints: '手工现包', originalScript: '', maxChars: 0 },
      changes: { sceneText: '去除', product: '换成我的产品', person: '换成所选数字人', framing: '完全按原片', subtitle: '不要字幕', extra: '不新增', watermark: 'AI去除', bgm: '去除' },
      keepTexts: [], productLock: { name: '汤圆', colour: '白色', shape: '圆球形', filling: '黑芝麻馅' },
      subtitleMode: 'remove', confirmed: true, files: { video: SRC_VIDEO }, refs: {},
      segmentFiles: {}, qc: {}, spent: 0,
    };
    const res = await pipe.run(task);
    assert.deepStrictEqual(res.segments, [16, 16], '分段不对：' + JSON.stringify(res.segments));
    assert.strictEqual(submitCalls, 2, '应提交 2 段，实际 ' + submitCalls);
    assert.ok(fs.existsSync(res.finalPath), '成片没生成：' + res.finalPath);
    const fin = await media.probeVideo(res.finalPath);
    assert.ok(fin.duration > 28 && fin.duration < 34, '成片时长不对：' + fin.duration);
    assert.strictEqual(task.model, 'Wan 3.0');
    // Wan 没有固定单价：建任务时 estCost 为 null，开始生成时调 /estimate 预估
    // （mock 预估每段 2.5 元 × 2 段），跑完后 estCost 应为预估值 5.00
    assert.strictEqual(task.estCost, 5, 'Wan 的 estCost 应为预估接口值 2.5×2=5，实际 ' + task.estCost);
    assert.ok(task.estimate && task.estimate.ok, '预估记录缺失');
    assert.strictEqual(task.spent, 2.46, '实扣应累计 2 段 × 1.23，实际 ' + task.spent);
    assert.ok(task.segmentFiles && Object.keys(task.segmentFiles).length >= 2, '段文件记录缺失');
    assert.deepStrictEqual(task.needsRedo, [], '不应有待重做段：' + JSON.stringify(task.needsRedo));
    assert.ok(task.outputPath === res.finalPath, '任务 outputPath 未记录');
    // 断点续跑：再跑一次，不应再提交（全部段已完成并通过质检）
    const before = submitCalls;
    const res2 = await pipe.run(task);
    assert.strictEqual(submitCalls, before, '断点续跑重复提交了（应 0 次新提交）');
    assert.ok(fs.existsSync(res2.finalPath), '断点续跑后成片缺失');
    // 只重做失败段（现行机制：删该段文件后重跑，断点续跑只补这一段）
    const beforeRedo = submitCalls;
    delete task.segmentFiles.u01;
    const redo = await pipe.run(task);
    assert.strictEqual(submitCalls, beforeRedo + 1, '重做应只提交 1 段');
    assert.ok(fs.existsSync(redo.finalPath), '重做后成片缺失');
  } finally {
    zzai.submitVideo = origSubmit; zzai.pollVideo = origPoll;
    zzai.downloadFile = origDownload; zzai.uploadFile = origUpload;
    zzai.estimateVideo = origEstimate;
  }
});
okAsync('流水线：没配 key 时明确报错，不静默失败、不伪造输出', async () => {
  const store = new Store(path.join(TMP, 'ud-nokey'), path.join(TMP, 'out-nokey'));
  store.settings.apiKey = '';
  const pipe = new Pipeline(store, () => {});
  const task = { id: 't-nokey', confirmed: true, files: { video: SRC_VIDEO }, segmentFiles: {}, qc: {} };
  let err = null;
  try { await pipe.run(task); } catch (e) { err = e; }
  assert.ok(err && /API key/.test(err.message), '没配 key 应报 API key 错误，实际：' + (err && err.message));
});
okAsync('流水线端到端：MiniMax 16.4 秒，提交段仍是 [15,5]，estCost 按提交段总长 ¥2.00', async () => {
  const zzai = require('../src/zzai');
  let submitCalls = 0;
  const origSubmit = zzai.submitVideo;
  const origPoll = zzai.pollVideo;
  const origDownload = zzai.downloadFile;
  const origUpload = zzai.uploadFile;
  const origEstimate = zzai.estimateVideo;
  zzai.uploadFile = async () => 'https://mock.zzai.app/up/' + Math.random().toString(36).slice(2, 8) + '.jpg';
  zzai.submitVideo = async () => { submitCalls++; return { taskId: 'mock-task-mm-' + submitCalls }; };
  zzai.pollVideo = async () => ({ url: SEG_VIDEO, cost: 1.23 });
  zzai.downloadFile = async (url, dest) => { fs.copyFileSync(SEG_VIDEO, dest); };
  zzai.estimateVideo = async () => ({ ok: true, amount: 2.5, approximate: false, note: 'mock' });
  try {
    const SRC164 = path.join(TMP, 'source_16_4s.mp4');
    await run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=16.4:size=360x640:rate=15',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=16.4', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', SRC164]);
    const info164 = await media.probeVideo(SRC164);
    assert.ok(Math.abs(info164.duration - 16.4) < 0.5, '16.4 秒测试源时长不对：' + info164.duration);
    const userData = path.join(TMP, 'ud-pipe-mm');
    const outDir = path.join(TMP, 'pipe-out-mm');
    const store = new Store(userData, outDir);
    store.settings.apiKey = 'sk-test-minimax-e2e';
    store.settings.baseUrl = 'https://www.zzai.app';
    const pipe = new Pipeline(store, () => {});
    const task = {
      id: 't-func-mm164', name: 'MiniMax 精确计费测试任务', sourceName: 'source_16_4s.mp4',
      sourceDuration: 16.4, mode: 'short', segLen: 15, modelKey: 'minimax',
      personCount: 1, avatarId: 1, avatarIdB: 3, posA: '左侧', posB: '右侧',
      outfitA: '', outfitB: '', ratio: '9:16', quality: '768p', maxCost: 10,
      script: '这汤圆手工现包，黑芝麻馅，皮薄馅大，咬一口满嘴香。',
      swap: { oldProduct: '油条', newProduct: '汤圆', oldPoints: '金黄酥脆', newPoints: '手工现包', originalScript: '', maxChars: 0 },
      changes: { sceneText: '去除', product: '换成我的产品', person: '换成所选数字人', framing: '完全按原片', subtitle: '不要字幕', extra: '不新增', watermark: 'AI去除', bgm: '去除' },
      keepTexts: [], productLock: { name: '汤圆', colour: '白色', shape: '圆球形', filling: '黑芝麻馅' },
      subtitleMode: 'remove', confirmed: true, files: { video: SRC164 }, refs: {},
      segmentFiles: {}, qc: {}, spent: 0,
    };
    const res = await pipe.run(task);
    // 提交约束未动：MiniMax 只收 5/10/15，16.4 秒仍切成 [15,5] 提交
    assert.deepStrictEqual(res.segments, [15, 5], '分段不对：' + JSON.stringify(res.segments));
    assert.strictEqual(submitCalls, 2, '应提交 2 段，实际 ' + submitCalls);
    // 计费口径（现行）：按实际提交段总长 15+5=20 秒 × ¥0.10/秒 = ¥2.00，
    // 按原片 16.4 秒算会低估实扣（pipeline.js 注释口径）
    assert.strictEqual(task.estCost, 2, 'MiniMax 的 estCost 应为提交段总长计费 2.00，实际 ' + task.estCost);
    assert.strictEqual(task.model, 'MiniMax-H3');
    assert.ok(fs.existsSync(res.finalPath), '成片没生成：' + res.finalPath);
    const fin = await media.probeVideo(res.finalPath);
    assert.ok(fin.duration > 15.4 && fin.duration < 17.4, '成片应按原片 16.4 秒裁切，实际 ' + fin.duration);
  } finally {
    zzai.submitVideo = origSubmit; zzai.pollVideo = origPoll;
    zzai.downloadFile = origDownload; zzai.uploadFile = origUpload;
    zzai.estimateVideo = origEstimate;
  }
});

(async () => {
  for (const t of pending) await t();
  console.log('\n通过 ' + pass + ' 项，exit=' + (process.exitCode || 0));
  console.log('临时目录（可删）：' + TMP);
})();

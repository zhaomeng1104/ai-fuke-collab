/**
 * AI 批量复刻 — 多模型端口 dry-run 测试
 * 用法：node test/dryrun-models.test.js
 * 不用真实 key、不登录、不付费、不调真实接口：global.fetch 全部 mock，
 * 只验证：请求体组装、接口分流、状态解析、费用预估、时长/分辨率校验、
 * 分段规划。失败时进程退出码非 0。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const models = require('../src/models');
const zzai = require('../src/zzai');
const planner = require('../src/planner');
const media = require('../src/media');

let pass = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
async function okAsync(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}

/* ---------- mock fetch ---------- */
const calls = [];
const pollCount = {};
function jsonResp(status, data) {
  return {
    ok: status >= 200 && status < 300, status, statusText: status === 200 ? 'OK' : 'Error',
    text: async () => JSON.stringify(data),
  };
}
global.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const method = (init.method || 'GET').toUpperCase();
  const key = method + ' ' + u.pathname;
  let body = null;
  try { body = init.body ? JSON.parse(init.body) : null; } catch { body = init.body; }
  calls.push({ key, body, headers: init.headers || {} });
  // 预估
  if (key === 'POST /v1/video/generations/estimate') {
    return jsonResp(200, { object: 'price_estimate', model: body.model, estimate_available: true, amount: 2.5, currency: 'CNY', basis: 'fixed', approximate: false, range: { low: 2.0, high: 3.0 } });
  }
  if (key === 'POST /v1/videos/estimate') {
    return jsonResp(404, { message: 'not found' }); // 文档未列出，按 404 走回退
  }
  // 提交：新接口
  if (key === 'POST /v1/videos') return jsonResp(200, { id: 'task_new_1', object: 'video', model: body.model, status: 'queued', progress: 0 });
  // 提交：旧接口
  if (key === 'POST /v1/video/generations') return jsonResp(200, { task_id: 'task_old_1' });
  // 轮询：新接口（第一次 in_progress，第二次 completed）
  if (key === 'GET /v1/videos/task_new_1') {
    pollCount.new = (pollCount.new || 0) + 1;
    if (pollCount.new === 1) return jsonResp(200, { id: 'task_new_1', status: 'in_progress', progress: 42 });
    return jsonResp(200, { id: 'task_new_1', status: 'completed', metadata: { url: 'https://cdn.example.com/seedance-out.mp4' }, usage: { amount: 1.23, currency: 'CNY' } });
  }
  if (key === 'GET /v1/videos/task_new_fail') {
    return jsonResp(200, { id: 'task_new_fail', status: 'failed', error: { code: 'CONTENT_POLICY', message: 'reference image rejected' } });
  }
  // 轮询：旧接口
  if (key === 'GET /v1/video/generations/task_old_1') {
    return jsonResp(200, { data: { status: 'SUCCESS', result_url: 'https://cdn.example.com/wan-out.mp4', usage: { amount: 0.45, currency: 'CNY' } } });
  }
  if (key === 'GET /v1/video/generations/task_old_fail') {
    return jsonResp(200, { data: { status: 'FAILURE', fail_reason: 'insufficient balance' } });
  }
  // 自检
  if (key === 'GET /v1/models') {
    return jsonResp(200, { data: [
      { id: 'wan-3.0-r2v' }, { id: 'seedance-2.5-standard-multi' }, { id: 'seedance-2.0-standard-multi' },
      { id: 'seedance-2.0-fast-multi' }, { id: 'minimax-h3-ow-r2v-fast' }, { id: 'minimax-h3-ow-r2v' }, { id: 'zhenzhen-image-g-v2.6-lowprice' },
    ] });
  }
  if (key === 'POST /v1/videos' || key === 'POST /v1/image/generations') {
    return jsonResp(400, { message: 'missing params' });
  }
  return jsonResp(404, { message: 'unknown route ' + key });
};

const IMG = 'https://up.example.com/frame1.jpg';
const IMG2 = 'https://up.example.com/frame2.jpg';
const AUD = 'https://up.example.com/voice.mp3';

(async () => {
  /* ---------- 1. 模型注册表 ---------- */
  ok('注册表 14 个模型（6 zzai + 8 外部主力/旧线），默认 Wan 3.0', () => {
    assert.strictEqual(Object.keys(models.MODELS).length, 14);
    assert.strictEqual(Object.values(models.MODELS).filter((m) => !m.provider || m.provider === 'zzai').length, 6);
    assert.strictEqual(models.getModel('cangyuan-muse2').pricePerSecond, 0.06); // 30 秒 ¥1.80
    assert.strictEqual(models.getModel('cangyuan-omni').unitPrice, 1);
    assert.strictEqual(models.DEFAULT_MODEL_KEY, 'wan-3.0');
    assert.strictEqual(models.getModel('wan-3.0').modelId, 'wan-3.0-r2v');
    assert.strictEqual(models.getModel('seedance-2.5').modelId, 'seedance-2.5-standard-multi');
    assert.strictEqual(models.getModel('seedance-2.0').modelId, 'seedance-2.0-standard-multi');
    assert.strictEqual(models.getModel('seedance-2.0-fast').modelId, 'seedance-2.0-fast-multi');
    assert.strictEqual(models.getModel('minimax').modelId, 'minimax-h3-ow-r2v-fast');
    assert.strictEqual(models.getModel('nope').key, 'wan-3.0'); // 未知 key 回落默认
  });
  ok('老任务按显示名映射回 MiniMax', () => {
    assert.strictEqual(models.resolveModelKey({ model: 'MiniMax-H3' }), 'minimax');
    assert.strictEqual(models.resolveModelKey({ modelKey: 'seedance-2.5' }), 'seedance-2.5');
    assert.strictEqual(models.resolveModelKey({}), 'wan-3.0');
  });

  /* ---------- 2. 分辨率映射：768P 只有 MiniMax 有 ---------- */
  ok('分辨率映射：768p 在 Seedance/Wan 上映射到 720p/720P', () => {
    assert.strictEqual(models.resolutionFor('minimax', '768p'), '768P');
    assert.strictEqual(models.resolutionFor('minimax', '480p'), '480P');
    assert.strictEqual(models.resolutionFor('seedance-2.5', '768p'), '720p');
    assert.strictEqual(models.resolutionFor('seedance-2.0', '768p'), '720p');
    assert.strictEqual(models.resolutionFor('seedance-2.0-fast', '1080p'), '1080p');
    assert.strictEqual(models.resolutionFor('wan-3.0', '768p'), '720P');
    assert.strictEqual(models.resolutionFor('wan-3.0', '1080p'), '1080P');
  });

  /* ---------- 3. 时长校验 ---------- */
  ok('时长校验：MiniMax 只收 5/10/15', () => {
    assert.strictEqual(models.validateSeconds('minimax', 10, false), null);
    assert.ok(models.validateSeconds('minimax', 7, false));
    assert.ok(models.validateSeconds('minimax', 30, false));
  });
  ok('时长校验：Wan 带参考视频超 15 秒拦截（防静默改成 5 秒）', () => {
    assert.strictEqual(models.validateSeconds('wan-3.0', 15, true), null);
    assert.ok(models.validateSeconds('wan-3.0', 20, true));
    assert.strictEqual(models.validateSeconds('wan-3.0', 30, false), null); // 无参考视频可到 30 秒
    assert.ok(models.validateSeconds('wan-3.0', 31, false));
  });
  ok('时长校验：Seedance 2.5 最长 30 秒、2.0 最长 15 秒', () => {
    assert.strictEqual(models.validateSeconds('seedance-2.5', 30, false), null);
    assert.ok(models.validateSeconds('seedance-2.5', 31, false));
    assert.ok(models.validateSeconds('seedance-2.5', 3, false));
    assert.strictEqual(models.validateSeconds('seedance-2.0', 15, false), null);
    assert.ok(models.validateSeconds('seedance-2.0', 16, false));
  });
  ok('素材数量校验：MiniMax r2v-fast 参考视频最多 1 个', () => {
    assert.ok(models.validateMaterials('minimax', 9, 2, 0));
    assert.strictEqual(models.validateMaterials('minimax', 9, 1, 3), null);
    assert.ok(models.validateMaterials('seedance-2.5', 31, 0, 0));
    assert.strictEqual(models.validateMaterials('seedance-2.5', 30, 10, 10), null);
  });

  /* ---------- 4. 请求体组装（buildVideoBody 纯函数） ---------- */
  ok('Seedance 2.5：新接口 + content 数组 + 无顶层 images；光有图片时不加 edit（真 key 实测：edit 必须带参考视频，否则 400）', () => {
    const b = zzai.buildVideoBody({ modelKey: 'seedance-2.5', prompt: 'p', imageUrls: [IMG, IMG2], videoUrls: [], audioUrls: [AUD], seconds: 30, resolution: '768p', ratio: '9:16' });
    assert.strictEqual(b.path, '/v1/videos');
    assert.strictEqual(b.body.model, 'seedance-2.5-standard-multi');
    assert.strictEqual(b.body.seconds, '30');
    assert.strictEqual(b.body.metadata.resolution, '720p');
    assert.strictEqual(b.body.images, undefined);
    assert.strictEqual(b.body.metadata.content.length, 3);
    assert.strictEqual(b.body.metadata.content[0].type, 'image_url');
    assert.strictEqual(b.body.metadata.content[2].type, 'audio_url');
    assert.strictEqual(b.body.metadata.omni_reference_task_type, undefined);
  });
  ok('Seedance 2.5：带参考视频时加 edit 模式', () => {
    const b = zzai.buildVideoBody({ modelKey: 'seedance-2.5', prompt: 'p', imageUrls: [IMG], videoUrls: ['https://example.com/ref.mp4'], audioUrls: [], seconds: 5, resolution: '480p', ratio: '9:16' });
    assert.strictEqual(b.body.metadata.omni_reference_task_type, 'edit');
    assert.strictEqual(b.body.metadata.content[1].type, 'video_url');
  });
  ok('Seedance 2.0 Fast：新接口 + content，无 edit 模式', () => {
    const b = zzai.buildVideoBody({ modelKey: 'seedance-2.0-fast', prompt: 'p', imageUrls: [IMG], videoUrls: [], audioUrls: [], seconds: 5, resolution: '480p', ratio: '9:16' });
    assert.strictEqual(b.path, '/v1/videos');
    assert.strictEqual(b.body.metadata.resolution, '480p');
    assert.strictEqual(b.body.metadata.omni_reference_task_type, undefined);
  });
  ok('Wan 3.0：旧接口 + content 为主、顶层 images 兜底', () => {
    const b = zzai.buildVideoBody({ modelKey: 'wan-3.0', prompt: 'p', imageUrls: [IMG, IMG2], videoUrls: [], audioUrls: [], seconds: 15, resolution: '768p', ratio: '9:16' });
    assert.strictEqual(b.path, '/v1/video/generations');
    assert.strictEqual(b.body.model, 'wan-3.0-r2v');
    assert.strictEqual(b.body.metadata.resolution, '720P');
    assert.strictEqual(b.body.metadata.content.length, 2);
    assert.deepStrictEqual(b.body.images, [IMG, IMG2]);
  });
  ok('MiniMax：旧接口 + 顶层 images + audio_urls，无 content', () => {
    const b = zzai.buildVideoBody({ modelKey: 'minimax', prompt: 'p', imageUrls: [IMG], videoUrls: [], audioUrls: [AUD], seconds: 10, resolution: '768p', ratio: '9:16' });
    assert.strictEqual(b.path, '/v1/video/generations');
    assert.strictEqual(b.body.metadata.resolution, '768P');
    assert.strictEqual(b.body.metadata.content, undefined);
    assert.deepStrictEqual(b.body.images, [IMG]);
    assert.deepStrictEqual(b.body.metadata.audio_urls, [AUD]);
  });
  ok('X-Max-Cost：设了上限才带请求头', () => {
    const withCap = zzai.buildVideoBody({ modelKey: 'wan-3.0', prompt: 'p', imageUrls: [IMG], seconds: 5, resolution: '720p', ratio: '9:16', maxCost: 8 });
    assert.strictEqual(withCap.headers['X-Max-Cost'], '8');
    const noCap = zzai.buildVideoBody({ modelKey: 'wan-3.0', prompt: 'p', imageUrls: [IMG], seconds: 5, resolution: '720p', ratio: '9:16' });
    assert.strictEqual(noCap.headers['X-Max-Cost'], undefined);
  });
  ok('非法参数提交前拦截：MiniMax 7 秒、Wan 带视频 20 秒', () => {
    assert.throws(() => zzai.buildVideoBody({ modelKey: 'minimax', prompt: 'p', imageUrls: [IMG], seconds: 7, resolution: '768p', ratio: '9:16' }), /只收 5 \/ 10 \/ 15/);
    assert.throws(() => zzai.buildVideoBody({ modelKey: 'wan-3.0', prompt: 'p', imageUrls: [IMG], videoUrls: ['https://up.example.com/ref.mp4'], seconds: 20, resolution: '720p', ratio: '9:16' }), /静默改成 5 秒/);
  });

  /* ---------- 5. 提交 + 轮询（mock fetch，两套接口） ---------- */
  await okAsync('提交 Seedance：走 POST /v1/videos，返回 id 字段', async () => {
    calls.length = 0;
    const r = await zzai.submitVideo('https://www.zzai.app', 'sk-test', { modelKey: 'seedance-2.5', prompt: 'p', imageUrls: [IMG], seconds: 15, resolution: '768p', ratio: '9:16' });
    assert.strictEqual(r.taskId, 'task_new_1');
    assert.strictEqual(r.modelKey, 'seedance-2.5');
    const c = calls.find((x) => x.key === 'POST /v1/videos');
    assert.ok(c, '应调用新接口');
    assert.strictEqual(c.body.model, 'seedance-2.5-standard-multi');
    assert.strictEqual(c.headers.Authorization, 'Bearer sk-test');
  });
  await okAsync('提交 Wan：走 POST /v1/video/generations，返回 task_id 字段', async () => {
    calls.length = 0;
    const r = await zzai.submitVideo('https://www.zzai.app', 'sk-test', { modelKey: 'wan-3.0', prompt: 'p', imageUrls: [IMG], seconds: 15, resolution: '768p', ratio: '9:16' });
    assert.strictEqual(r.taskId, 'task_old_1');
    assert.ok(calls.find((x) => x.key === 'POST /v1/video/generations'));
  });
  await okAsync('轮询 Seedance：in_progress → completed，取 metadata.url + usage.amount', async () => {
    pollCount.new = 0;
    const r = await zzai.pollVideo('https://www.zzai.app', 'sk-test', 'task_new_1', 'seedance-2.5', () => {});
    assert.strictEqual(r.url, 'https://cdn.example.com/seedance-out.mp4');
    assert.strictEqual(r.cost, 1.23);
    assert.strictEqual(r.currency, 'CNY');
  });
  await okAsync('轮询 Wan：SUCCESS，取 data.result_url + usage.amount', async () => {
    const r = await zzai.pollVideo('https://www.zzai.app', 'sk-test', 'task_old_1', 'wan-3.0', () => {});
    assert.strictEqual(r.url, 'https://cdn.example.com/wan-out.mp4');
    assert.strictEqual(r.cost, 0.45);
  });
  await okAsync('轮询失败路径：新接口 failed、旧接口 FAILURE 都抛错', async () => {
    await assert.rejects(zzai.pollVideo('https://www.zzai.app', 'sk-test', 'task_new_fail', 'seedance-2.5', () => {}), /reference image rejected/);
    await assert.rejects(zzai.pollVideo('https://www.zzai.app', 'sk-test', 'task_old_fail', 'wan-3.0', () => {}), /insufficient balance/);
  });

  /* ---------- 6. 预估接口 ---------- */
  await okAsync('预估：旧接口返回金额', async () => {
    const r = await zzai.estimateVideo('https://www.zzai.app', 'sk-test', { modelKey: 'wan-3.0', prompt: 'p', imageUrls: [IMG], seconds: 10, resolution: '720p', ratio: '9:16' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.amount, 2.5);
    assert.strictEqual(r.currency, 'CNY');
  });
  await okAsync('预估：新接口 404 时改走老接口报价（2026-12-07 实测口径）', async () => {
    const r = await zzai.estimateVideo('https://www.zzai.app', 'sk-test', { modelKey: 'seedance-2.5', prompt: 'p', imageUrls: [IMG], seconds: 10, resolution: '720p', ratio: '9:16' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.amount, 2.5);
  });

  /* ---------- 7. 自检：5 个模型 + 两套路由 ---------- */
  await okAsync('自检：6 个 zzai 模型全部在列表中（外部线不拿 zzai 列表核对），两套提交路由都存在', async () => {
    const r = await zzai.selfCheck('https://www.zzai.app', 'sk-test-key-12345');
    assert.strictEqual(r.ok, true, JSON.stringify(r.results.filter((x) => !x.ok)));
    assert.ok(!r.results.some((x) => x.name.includes('沧元') || x.name.includes('漫小白')), '自检不应拿外部线核 zzai 列表');
    for (const name of ['Wan 3.0', 'Seedance 2.5 Standard', 'Seedance 2.0 Standard', 'Seedance 2.0 Fast', 'MiniMax-H3', 'MiniMax H3 稳定③']) {
      const row = r.results.find((x) => x.name.includes(name));
      assert.ok(row && row.ok, '应包含模型 ' + name);
    }
    assert.ok(r.results.find((x) => x.name.includes('/v1/videos') && x.ok));
    assert.ok(r.results.find((x) => x.name.includes('/v1/video/generations') && x.ok));
  });

  /* ---------- 8. 分段规划（planner） ---------- */
  ok('分段：Seedance 2.5 32 秒 → 16+16；MiniMax 32 秒 → 15+15+5', () => {
    assert.deepStrictEqual(planner.planSegments(32, 'seedance-2.5'), [16, 16]);
    assert.deepStrictEqual(planner.planSegments(32, 'minimax'), [15, 15, 5]);
    assert.deepStrictEqual(planner.planSegments(100, 'wan-3.0'), [25, 25, 25, 25]);
    assert.deepStrictEqual(planner.planSegments(12, 'seedance-2.0'), [12]); // 12 秒 ≤ 15 秒上限，一段即可
  });
  ok('长视频分段：Seedance 2.5 段长 30 可选；MiniMax 段长 30 被钳回 15', () => {
    assert.deepStrictEqual(planner.planLongSegments(100, 30, 'seedance-2.5'), [25, 25, 25, 25]);
    assert.deepStrictEqual(planner.planLongSegments(100, 30, 'minimax'), [15, 15, 15, 15, 15, 15, 10]);
    assert.deepStrictEqual(planner.planLongSegments(100, 25, 'wan-3.0'), [25, 25, 25, 25]);
  });
  ok('费用：非 MiniMax 返回 null（以预估为准），MiniMax 仍按固定单价', () => {
    assert.strictEqual(planner.segCost(10, '768p', 'wan-3.0'), null);
    assert.strictEqual(planner.segCost(10, '768p', 'seedance-2.5'), null);
    assert.strictEqual(planner.segCost(10, '768p', 'minimax'), 1.0);
    assert.strictEqual(planner.costFor(10, '768p', 3, 'wan-3.0'), null);
    assert.strictEqual(planner.costFor(10, '768p', 3, 'minimax'), 1.0 + 3 * 0.044);
  });
  ok('精确计费：16.4/20.6/63.7 秒在 720P/1080P 下按精确时长算（不用分段总和）', () => {
    // 720P·768P ¥0.10/秒
    assert.strictEqual(planner.exactCost(16.4, '720p', 'minimax'), 1.64);
    assert.strictEqual(planner.exactCost(20.6, '720p', 'minimax'), 2.06);
    assert.strictEqual(planner.exactCost(63.7, '720p', 'minimax'), 6.37);
    assert.strictEqual(planner.exactCost(16.4, '768p', 'minimax'), 1.64);
    // 1080P ¥0.15/秒（63.7 秒注意浮点：直接 toFixed(2) 会错算成 9.55）
    assert.strictEqual(planner.exactCost(16.4, '1080p', 'minimax'), 2.46);
    assert.strictEqual(planner.exactCost(20.6, '1080p', 'minimax'), 3.09);
    assert.strictEqual(planner.exactCost(63.7, '1080p', 'minimax'), 9.56);
    // 480P ¥0.06/秒
    assert.strictEqual(planner.exactCost(11.9, '480p', 'minimax'), 0.71);
    // 与网页版 1:1 同口径：用户那条 11.9 秒视频，线路一 720P ¥1.19
    assert.strictEqual(planner.exactCost(11.9, '720p', 'minimax'), 1.19);
  });
  ok('精确计费：非 MiniMax 与无效时长返回 null；分段总和不参与计费', () => {
    assert.strictEqual(planner.exactCost(16.4, '768p', 'wan-3.0'), null);
    assert.strictEqual(planner.exactCost(16.4, '768p', 'seedance-2.5'), null);
    assert.strictEqual(planner.exactCost(16.4, '768p', 'seedance-2.0'), null);
    assert.strictEqual(planner.exactCost(0, '768p', 'minimax'), null);
    assert.strictEqual(planner.exactCost(-5, '768p', 'minimax'), null);
    assert.strictEqual(planner.exactCost(NaN, '768p', 'minimax'), null);
    assert.strictEqual(planner.exactCost(undefined, '768p', 'minimax'), null);
    // 16.4 秒 MiniMax 提交段是 [15,5]、总和 20 秒，但计费按精确 16.4 秒：
    // 按分段总和算会是 ¥2.00，精确计费是 ¥1.64，两者必须不一样
    assert.deepStrictEqual(planner.planSegments(16.4, 'minimax'), [15, 5]);
    assert.strictEqual(planner.segSum(planner.planSegments(16.4, 'minimax')), 20);
    assert.notStrictEqual(planner.exactCost(16.4, '768p', 'minimax'), 2.00);
  });
  ok('渲染层费用接线：外部线本地实价、zzai 线预估、超级编导脚本¥0.01+出片实价', () => {
    const appSrc = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
    assert.ok(appSrc.includes('function requestUnitEst('), 'zzai 线应走预估接口缓存');
    assert.ok(appSrc.includes('function externalPlan('), '外部线应本地精确算价');
    assert.ok(appSrc.includes("fee.textContent = '⚡ 出片 ¥' + (sdPlan.cost + sdDirectorFee()).toFixed(2)"), '超级编导费用应为脚本费+出片实价（小胶囊只显示总价）');
    assert.ok(!appSrc.includes("fee.textContent = '⚡ ¥0.10'"), '超级编导不应再写死 ¥0.10');
    assert.ok(appSrc.includes('imgPaths: sdState.imgs.map'), '超级编导应传素材图路径真看图');
    assert.ok(!/openTutorial/.test(appSrc), '教程死代码应已清');
    const mainSrc = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
    assert.ok(mainSrc.includes('buildDirectorMessages(system, user, labeledUrls)'), '主进程应以 image_url 发素材图');
    assert.ok(!mainSrc.includes('open-tutorial'), '主进程教程死代码应已清');
    const pipeSrc = fs.readFileSync(path.join(__dirname, '../src/pipeline.js'), 'utf8');
    assert.ok(pipeSrc.includes('segmentRefDropped'), '流水线应处理回执验参考丢弃');
  });

  /* ---------- 9. pipeline 可加载（不跑生成） ---------- */
  ok('pipeline.js 可正常 require（不启动 Electron）', () => {
    const p = require('../src/pipeline');
    assert.ok(p.Pipeline && typeof p.orderRefImages === 'function');
  });

  /* ---------- 10. 成品裁切：MiniMax 补齐后成品总长等于原片时长 ---------- */
  ok('resolveMode：long 只接 >=60 秒的视频，不足 60 秒纠回 short', () => {
    assert.strictEqual(planner.resolveMode('long', 61), 'long');
    assert.strictEqual(planner.resolveMode('long', 60), 'long');
    assert.strictEqual(planner.resolveMode('long', 59), 'short');
    assert.strictEqual(planner.resolveMode('long', 16), 'short');
    assert.strictEqual(planner.resolveMode('short', 120), 'short');
    assert.strictEqual(planner.resolveMode(null, 90), 'long');
    assert.strictEqual(planner.resolveMode(null, 30), 'short');
    assert.strictEqual(planner.resolveMode(undefined, 45), 'short');
  });
  ok('分段：MiniMax 16 秒→15+5=20、26 秒→15+15=30、61 秒长视频→65，生成总长比原片长（待装配裁切）', () => {
    assert.deepStrictEqual(planner.planSegments(16, 'minimax'), [15, 5]);
    assert.deepStrictEqual(planner.planSegments(26, 'minimax'), [15, 15]);
    assert.deepStrictEqual(planner.planLongSegments(61, 15, 'minimax'), [15, 15, 15, 15, 5]);
    assert.strictEqual(planner.segSum(planner.planSegments(16, 'minimax')), 20);
    assert.strictEqual(planner.segSum(planner.planSegments(26, 'minimax')), 30);
    assert.strictEqual(planner.segSum(planner.planLongSegments(61, 15, 'minimax')), 65);
  });
  function runCmd(cmd, args) {
    return new Promise((resolve, reject) => {
      execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) reject(new Error(cmd + ' 失败：' + (stderr || err.message).slice(0, 300)));
        else resolve({ stdout, stderr });
      });
    });
  }
  async function makeClip(outPath, seconds) {
    await runCmd('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x568:rate=15:duration=' + seconds,
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=' + seconds,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-shortest', outPath]);
  }
  await okAsync('裁切：20 秒成片按原片 16 秒裁切后 ≈16 秒；6 秒按 5 秒裁切后 ≈5 秒；不超长不裁', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuke-trim-'));
    try {
      const clip20 = path.join(dir, 'clip20.mp4');
      await makeClip(clip20, 20);
      const out16 = path.join(dir, 'out16.mp4');
      const r16 = await media.trimToDuration(clip20, out16, 16);
      assert.strictEqual(r16.trimmed, true);
      assert.ok(Math.abs(r16.duration - 16) < 0.4, '裁后应≈16 秒，实际 ' + r16.duration);
      const clip6 = path.join(dir, 'clip6.mp4');
      await makeClip(clip6, 6);
      const out5 = path.join(dir, 'out5.mp4');
      const r5 = await media.trimToDuration(clip6, out5, 5);
      assert.strictEqual(r5.trimmed, true);
      assert.ok(Math.abs(r5.duration - 5) < 0.4, '裁后应≈5 秒，实际 ' + r5.duration);
      const out6 = path.join(dir, 'out6.mp4');
      const r6 = await media.trimToDuration(clip6, out6, 6);
      assert.strictEqual(r6.trimmed, false, '不超长不应裁切');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  await okAsync('裁切：65 秒成片按原片 61 秒裁切后 ≈61 秒（长视频 61 秒 MiniMax 情形）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuke-trim61-'));
    try {
      const clip65 = path.join(dir, 'clip65.mp4');
      await makeClip(clip65, 65);
      const out61 = path.join(dir, 'out61.mp4');
      const r = await media.trimToDuration(clip65, out61, 61);
      assert.strictEqual(r.trimmed, true);
      assert.ok(Math.abs(r.duration - 61) < 0.4, '裁后应≈61 秒，实际 ' + r.duration);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  console.log('\n通过 ' + pass + ' 项，exit=' + (process.exitCode || 0));
})();

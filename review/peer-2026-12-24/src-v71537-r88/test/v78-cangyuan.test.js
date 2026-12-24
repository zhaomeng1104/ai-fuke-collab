/* v7.8 沧元 HappyWan 线单测（mock，不真提交）：分段/费用/请求体/轮询/死命令 */
const assert = require('assert');
const cy = require('../src/cangyuan');
const models = require('../src/models');

let pass = 0, fail = 0;
function t(name, fn) {
  return Promise.resolve().then(fn).then(() => { pass++; console.log('ok -', name); })
    .catch((e) => { fail++; console.log('FAIL -', name, e.message); });
}

(async () => {
  await t('分段 ≤45 一条直出（32.44→33）', () => assert.deepStrictEqual(cy.planCangyuanSegments(32.44), [33]));
  await t('分段 45 整', () => assert.deepStrictEqual(cy.planCangyuanSegments(45), [45]));
  await t('分段 46→23+23', () => assert.deepStrictEqual(cy.planCangyuanSegments(46), [23, 23]));
  await t('分段 120→40+40+40', () => assert.deepStrictEqual(cy.planCangyuanSegments(120), [40, 40, 40]));
  await t('分段 300 每段≤45 且和=300', () => {
    const s = cy.planCangyuanSegments(300);
    assert.strictEqual(s.reduce((a, b) => a + b, 0), 300);
    assert.ok(s.every((x) => x <= 45 && x >= 3));
  });
  await t('费用 33秒=¥2.50', () => assert.strictEqual(cy.costForDuration(32.44), 2.5));
  await t('费用 120秒=¥7.50', () => assert.strictEqual(cy.costForDuration(120), 7.5));
  await t('请求体模型名 happywan', () => {
    const b = cy.buildBody({ prompt: 'p', seconds: 33, resolution: '1080P', ratio: '9:16', imageUrls: ['https://a/1.jpg'], videoUrls: ['https://a/v.mp4'] });
    assert.strictEqual(b.model, 'happywan-TE');
    assert.strictEqual(b.duration, 33);
    assert.deepStrictEqual(b.reference_image_urls, ['https://a/1.jpg']);
    assert.deepStrictEqual(b.reference_videos, ['https://a/v.mp4']);
  });
  await t('输出时长≥参考时长（32秒输出+32.44参考→33）', () => {
    const b = cy.buildBody({ prompt: 'p', seconds: 32, refVideoSeconds: 32.44 });
    assert.strictEqual(b.duration, 33);
  });
  await t('时长封顶45/下限3', () => {
    assert.strictEqual(cy.buildBody({ prompt: 'p', seconds: 90 }).duration, 45);
    assert.strictEqual(cy.buildBody({ prompt: 'p', seconds: 1 }).duration, 3);
  });
  await t('死命令禁原品牌且不写死品牌名/无罐口误导', () => {
    const h = cy.hardCommandPrompt({ hasProduct: true, hasPerson: true });
    assert.ok(!h.includes('罐口') && !h.includes('瓶口') && h.includes('禁止出现原视频里的品牌'));
    assert.ok(!h.includes('金太郎') && !h.includes('马小眼'));
  });
  await t('无替换图不加死命令', () => assert.strictEqual(cy.hardCommandPrompt({}), ''));
  await t('轮询完成读 video_url', async () => {
    let n = 0;
    const r = await cy.pollSegment('sk-x', 'task_1', null, null, {
      intervalMs: 1, timeoutMs: 5000,
      fetchPoll: async () => (++n < 3 ? { status: 'in_progress', progress: 99 } : { status: 'completed', video_url: 'https://a/out.mp4' }),
    });
    assert.strictEqual(r.url, 'https://a/out.mp4');
    assert.strictEqual(r.cost, 2.5);
  });
  await t('轮询失败抛错带退款说明', async () => {
    await assert.rejects(
      cy.pollSegment('sk-x', 'task_2', null, null, { intervalMs: 1, timeoutMs: 5000, fetchPoll: async () => ({ status: 'failed', error: { message: 'boom' } }) }),
      /未确认不标已退款/);
  });
  await t('轮询超时带 taskId 可恢复', async () => {
    try {
      await cy.pollSegment('sk-x', 'task_3', null, null, { intervalMs: 1, timeoutMs: 20, fetchPoll: async () => ({ status: 'in_progress', progress: 99 }) });
      assert.fail('应超时');
    } catch (e) {
      assert.strictEqual(e.taskId, 'task_3');
      assert.strictEqual(e.pollTimeout, true);
    }
  });
  await t('模型注册表沧元条目', () => {
    const m = models.getModel('cangyuan-happywan');
    assert.strictEqual(m.provider, 'cangyuan');
    assert.strictEqual(m.modelId, 'happywan-TE');
    assert.strictEqual(m.secondsMax, 45);
    assert.strictEqual(models.resolutionFor('cangyuan-happywan', '1080p'), '1080P');
    assert.strictEqual(models.validateSeconds('cangyuan-happywan', 33, true), null);
    assert.strictEqual(models.validateSeconds('cangyuan-happywan', 46, true), null); // 外部线自动分段
  });
  await t('并发钳制 1–30 默认10', () => {
    assert.strictEqual(cy.clampConcurrency(undefined), 10);
    assert.strictEqual(cy.clampConcurrency(0), 1);
    assert.strictEqual(cy.clampConcurrency(99), 30);
    assert.strictEqual(cy.clampConcurrency(10), 10);
  });
  await t('并发闸门限流', async () => {
    let peak = 0;
    const job = async () => {
      await cy.acquireSlot(3, null);
      peak = Math.max(peak, cy.activeCount());
      await new Promise((r) => setTimeout(r, 30));
      cy.releaseSlot();
    };
    await Promise.all([job(), job(), job(), job(), job(), job()]);
    assert.ok(peak <= 3, 'peak=' + peak);
    assert.strictEqual(cy.activeCount(), 0);
  });
  await t('vidu 请求体：模型/1080p/不烧字幕', () => {
    const b = cy.buildBody({ modelId: cy.VIDU_MODEL_ID, prompt: '口播台词', seconds: 15, ratio: '9:16', imageUrls: ['https://a/1.jpg'] });
    assert.strictEqual(b.model, 'vd1-vidu-q4');
    assert.strictEqual(b.resolution, '1080p');
    assert.strictEqual(b.duration, 15);
    assert.ok(b.prompt.includes('不要烧录任何字幕'));
    assert.deepStrictEqual(b.reference_image_urls, ['https://a/1.jpg']);
  });
  await t('vidu 时长钳制 2–16', () => {
    assert.strictEqual(cy.buildBody({ modelId: cy.VIDU_MODEL_ID, prompt: 'p', seconds: 30 }).duration, 16);
    assert.strictEqual(cy.buildBody({ modelId: cy.VIDU_MODEL_ID, prompt: 'p', seconds: 1 }).duration, 2);
  });
  await t('vidu 价格 ¥0.95 模型注册', () => {
    assert.strictEqual(cy.VIDU_PRICE, 0.95);
    const m = models.getModel('cangyuan-vidu');
    assert.strictEqual(m.provider, 'cangyuan');
    assert.strictEqual(models.validateSeconds('cangyuan-vidu', 15, false), null);
    assert.strictEqual(models.validateSeconds('cangyuan-vidu', 20, false), null); // 外部线自动分段
  });
  console.log(`\nv78-cangyuan: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();

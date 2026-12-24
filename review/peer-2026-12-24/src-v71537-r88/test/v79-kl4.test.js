/* v7.9 沧元 kl4 模板线单测（mock，不真提交） */
const assert = require('assert');
const cy = require('../src/cangyuan');
const models = require('../src/models');
let pass = 0, fail = 0;
function t(name, fn) {
  return Promise.resolve().then(fn).then(() => { pass++; console.log('ok -', name); })
    .catch((e) => { fail++; console.log('FAIL -', name, e.message); });
}
(async () => {
  await t('kl4 请求体：模型/固定11秒/720p/不烧字幕', () => {
    const b = cy.buildBody({ modelId: cy.KL4_MODEL_ID, prompt: '口播台词', seconds: 15, ratio: '9:16', imageUrls: ['https://a/1.jpg'] });
    assert.strictEqual(b.model, 'kl4-kling-4.0-flash');
    assert.strictEqual(b.duration, 11);
    assert.strictEqual(b.resolution, '720p');
    assert.ok(b.prompt.includes('不要烧录'));
    assert.deepStrictEqual(b.reference_image_urls, ['https://a/1.jpg']);
  });
  await t('kl4 时长传什么都固定11', () => {
    assert.strictEqual(cy.buildBody({ modelId: cy.KL4_MODEL_ID, prompt: 'p', seconds: 5 }).duration, 11);
    assert.strictEqual(cy.buildBody({ modelId: cy.KL4_MODEL_ID, prompt: 'p', seconds: 30 }).duration, 11);
    assert.strictEqual(cy.buildBody({ modelId: cy.KL4_MODEL_ID, prompt: 'p' }).duration, 11);
  });
  await t('kl4 参考图上限10', () => {
    const imgs = Array.from({ length: 15 }, (_, i) => 'https://a/' + i + '.jpg');
    assert.strictEqual(cy.buildBody({ modelId: cy.KL4_MODEL_ID, prompt: 'p', imageUrls: imgs }).reference_image_urls.length, 10);
  });
  await t('kl4 价格 ¥0.49 模板线配置', () => {
    assert.strictEqual(cy.KL4_PRICE, 0.49);
    const line = cy.templateLine('cangyuan-kl4');
    assert.strictEqual(line.price, 0.49);
    assert.strictEqual(line.fixedSeconds, 11);
    assert.strictEqual(cy.templateLine('cangyuan-vidu').price, 0.95);
    assert.strictEqual(cy.templateLine('wan-3.0'), null);
  });
  await t('kl4 模型注册+固定时长校验放行任意模板时长', () => {
    const m = models.getModel('cangyuan-kl4');
    assert.strictEqual(m.modelId, 'kl4-kling-4.0-flash');
    assert.strictEqual(m.fixedSeconds, 11);
    assert.strictEqual(m.provider, 'cangyuan');
    assert.strictEqual(models.validateSeconds('cangyuan-kl4', 15, false), null);
    assert.strictEqual(models.validateSeconds('cangyuan-kl4', 5, false), null);
    assert.strictEqual(models.validateSeconds('cangyuan-kl4', 30, false), null);
  });
  await t('vidu 请求体不受影响', () => {
    const b = cy.buildBody({ modelId: cy.VIDU_MODEL_ID, prompt: 'p', seconds: 15, imageUrls: ['https://a/1.jpg'] });
    assert.strictEqual(b.model, 'vd1-vidu-q4');
    assert.strictEqual(b.duration, 15);
    assert.strictEqual(b.resolution, '1080p');
  });
  await t('kl4 自动拼接分段/总价', () => {
    assert.deepStrictEqual(cy.planTemplateSegments('cangyuan-kl4', 11).segmentSeconds, [11]);
    assert.strictEqual(cy.planTemplateSegments('cangyuan-kl4', 15).count, 2);
    assert.strictEqual(cy.planTemplateSegments('cangyuan-kl4', 15).cost, 0.98);
    assert.strictEqual(cy.planTemplateSegments('cangyuan-kl4', 22).cost, 0.98);
    assert.strictEqual(cy.planTemplateSegments('cangyuan-kl4', 30).count, 3);
    assert.strictEqual(cy.planTemplateSegments('cangyuan-kl4', 30).cost, 1.47);
    assert.strictEqual(cy.planTemplateSegments('cangyuan-kl4', 33).cost, 1.47);
  });
  await t('vidu 自动拼接分段/总价', () => {
    assert.deepStrictEqual(cy.planTemplateSegments('cangyuan-vidu', 15).segmentSeconds, [15]);
    assert.deepStrictEqual(cy.planTemplateSegments('cangyuan-vidu', 22).segmentSeconds, [11, 11]);
    assert.strictEqual(cy.planTemplateSegments('cangyuan-vidu', 30).cost, 1.9);
    assert.strictEqual(cy.planTemplateSegments('cangyuan-vidu', 33).count, 3);
    assert.strictEqual(cy.planTemplateSegments('cangyuan-vidu', 33).cost, 2.85);
    assert.strictEqual(cy.planTemplateSegments('wan-3.0', 15), null);
  });
  await t('分段锁定句进提示词', () => {
    const b = cy.buildBody({ modelId: cy.KL4_MODEL_ID, prompt: 'p', segmentNote: '第 2/3 段锁定', imageUrls: ['https://a/1.jpg'] });
    assert.ok(b.prompt.includes('第 2/3 段锁定'));
  });
  await t('沧元余额=充值-用量/100', async () => {
    const r = await cy.readBalance('sk-x', async (p) => p.includes('subscription') ? { hard_limit_usd: 10 } : { total_usage: 644 });
    assert.strictEqual(r.balance, 3.56);
    await assert.rejects(cy.readBalance('sk-x', async () => ({})), /未返回/);
  });
  console.log(`\nv79-kl4: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();

// v7.15.31 86318 HappyWan 线路六：¥3.25/40秒段480P、参考回执、白名单、密钥栏
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const models = require('../src/models');
const lz = require('../src/liangzi86318');
const netFetch = require('../src/net-fetch');

const m = models.getModel('liangzi-happywan');
assert.strictEqual(m.modelId, 'cc-happywan-t-480-720');
assert.strictEqual(m.provider, 'liangzi86318');
assert.strictEqual(models.isExternalModel('liangzi-happywan'), true);
assert.strictEqual(models.modelSupportsPurpose('liangzi-happywan', 'replication'), true);
assert.strictEqual(models.modelSupportsPurpose('liangzi-happywan', 'template'), false);
// 分段价格：40秒一段¥3.25、80秒两段¥6.50、54秒两段¥6.50
assert.deepStrictEqual(models.planExternalSegments('liangzi-happywan', 40).segmentSeconds, [40]);
assert.strictEqual(models.planExternalSegments('liangzi-happywan', 40).cost, 3.25);
assert.strictEqual(models.planExternalSegments('liangzi-happywan', 80).cost, 6.50);
assert.strictEqual(models.planExternalSegments('liangzi-happywan', 54).count, 2);
assert.strictEqual(models.quoteExternal('liangzi-happywan', 40).cost, 3.25);
assert.strictEqual(models.resolutionFor('liangzi-happywan', '720p'), '480p', '固定480P不误报720');
// 提交体与实测成功份同构
const body = lz.buildBody({ modelKey: 'liangzi-happywan', prompt: '编辑@视频1 换@图片1', seconds: 40,
  imageUrls: ['https://x/p.jpg'], videoUrls: ['https://x/v.mp4'], ratio: '9:16' });
assert.strictEqual(body.model, 'cc-happywan-t-480-720');
assert.strictEqual(body.seconds, 40); assert.strictEqual(body.resolution, '480P');
assert.ok(body.prompt.includes('@Video1') && body.prompt.includes('@Image1'));
assert.deepStrictEqual(body.reference_videos, ['https://x/v.mp4']);
assert.deepStrictEqual(body.reference_image_urls, ['https://x/p.jpg']);
// 超段/无参考视频硬拦未提交
(async () => {
  await assert.rejects(() => lz.submitSegment('sk-test', { seconds: 41, videoUrls: ['https://x/v.mp4'] }), /单段最长 40/);
  await assert.rejects(() => lz.submitSegment('sk-test', { seconds: 40, videoUrls: [] }), /必须带参考视频/);
  // mock 提交：回执无参考回显=unconfirmed不冒充已确认
  const sub = await lz.submitSegment('sk-test', { seconds: 40, prompt: 'x', imageUrls: ['https://x/p.jpg'],
    videoUrls: ['https://x/v.mp4'], postJson: async () => ({ id: 'task_1', status: 'queued' }) });
  assert.strictEqual(sub.taskId, 'task_1');
  assert.ok(sub.verification.unconfirmed.length > 0);
  // 轮询解析实测回执形状
  const done = await lz.fetchSegmentStatus('sk-test', 'task_1', { retries: 0,
    fetchPoll: async () => ({ status: 'completed', progress: 100, video_url: 'https://plcdn.meaicc.com/a.mp4' }) });
  assert.strictEqual(done.done, true); assert.ok(done.url.includes('meaicc'));
  const bal = await lz.readBalance('sk-test', async () => ({ data: { user_quota: { total_available: 6555000 } } }));
  assert.strictEqual(bal.balance, 13.11);
  // 下载白名单：meaicc放行、仿冒拦
  assert.strictEqual(netFetch.isAllowedDownloadUrl('https://plcdn.meaicc.com/a.mp4'), true);
  assert.strictEqual(netFetch.isAllowedDownloadUrl('https://evilmeaicc.com/a.mp4'), false);
  assert.strictEqual(netFetch.isAllowedDownloadUrl('https://meaicc.com.evil.com/a.mp4'), false);
  // 接线
  const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  assert.ok(app.includes("modelKey: 'liangzi-happywan'") && app.includes('线路六'));
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  assert.ok(html.includes('id="liangzi86318KeyInput"'));
  const pipe = fs.readFileSync(path.join(__dirname, '../src/pipeline.js'), 'utf8');
  assert.ok(pipe.includes("require('./liangzi86318')"));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version, '7.15.37');
  console.log('v71531 liangzi86318 ok');
})().catch((e) => { console.error(e); process.exit(1); });

// v7.15.30 zzai 角色替换极速版：¥0.03/秒、1图+源视频、15秒段分段、只换人不换产品
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const models = require('../src/models');
const zzai = require('../src/zzai');

const m = models.getModel('zzai-charswap');
assert.strictEqual(m.modelId, 'minimax-h3-comfyui-charswap-fast-token');
assert.strictEqual(m.provider, 'zzai');
assert.strictEqual(models.isExternalModel('zzai-charswap'), true, '分段路径');
assert.strictEqual(models.modelSupportsPurpose('zzai-charswap', 'replication'), true);
assert.strictEqual(models.modelSupportsPurpose('zzai-charswap', 'template'), false);

// 分段与价格：15秒¥0.45、30秒两段¥0.90、54秒4段计费54秒¥1.62、极短按5秒计
assert.deepStrictEqual(models.planExternalSegments('zzai-charswap', 15).segmentSeconds, [15]);
assert.strictEqual(models.planExternalSegments('zzai-charswap', 15).cost, 0.45);
assert.deepStrictEqual(models.planExternalSegments('zzai-charswap', 30).segmentSeconds, [15, 15]);
assert.strictEqual(models.planExternalSegments('zzai-charswap', 30).cost, 0.90);
assert.strictEqual(models.planExternalSegments('zzai-charswap', 54).count, 4);
assert.strictEqual(models.quoteExternal('zzai-charswap', 30).cost, 0.90);

// 提交体：无 prompt、ratio auto、768P、images 顶层+content 图在前视频在后
const built = zzai.buildVideoBody({ modelKey: 'zzai-charswap', seconds: 15,
  imageUrls: ['https://x/person.jpg'], videoUrls: ['https://x/src.mp4'], resolution: '768p', ratio: '9:16', maxCost: 0.45 });
assert.strictEqual(built.path, '/v1/video/generations');
assert.strictEqual(built.body.model, 'minimax-h3-comfyui-charswap-fast-token');
assert.ok(!('prompt' in built.body), '极速版不发 prompt');
assert.strictEqual(built.body.seconds, '15');
assert.strictEqual(built.body.metadata.ratio, 'auto');
assert.strictEqual(built.body.metadata.resolution, '768P');
assert.deepStrictEqual(built.body.images, ['https://x/person.jpg']);
assert.deepStrictEqual(built.body.metadata.content, [
  { type: 'image_url', image_url: { url: 'https://x/person.jpg' } },
  { type: 'video_url', video_url: { url: 'https://x/src.mp4' } },
]);
assert.strictEqual(built.headers['X-Max-Cost'], '0.45');

// 素材上限：2张图/2个视频/音频都拦
assert.ok(models.validateMaterials('zzai-charswap', 2, 1, 0));
assert.ok(models.validateMaterials('zzai-charswap', 1, 2, 0));
assert.ok(models.validateMaterials('zzai-charswap', 1, 1, 1));
assert.strictEqual(models.validateMaterials('zzai-charswap', 1, 1, 0), null);
assert.ok(models.validateSeconds('zzai-charswap', 20, true) === null, '总时长分段放行');

// 界面与流水线接线
const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
assert.ok(app.includes("modelKey: 'zzai-charswap'"), '1:1 线路五');
assert.ok(app.includes('只换人不换产品'));
const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
assert.ok(html.includes('id="swapLine"') && html.includes('zzai-charswap'));
const pipe = fs.readFileSync(path.join(__dirname, '../src/pipeline.js'), 'utf8');
assert.ok(pipe.includes("require('./zzai-charswap')"));
assert.ok(pipe.includes('roleUrls.slice(0, 1)'), '只带1张人物图');
assert.strictEqual(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version, '7.15.37');
console.log('v71530 charswap ok');

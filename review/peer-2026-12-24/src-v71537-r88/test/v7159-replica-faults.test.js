'use strict';
/* v7.15.9 复刻故障回归（2026-12-20 对联第二段整段变面霜）：
   1) Muse Video 2.0 提示词中文引用转官方 @Video/@Image/@Audio；
   2) 产品死命令去掉罐口/瓶口误导词；
   3) omni 单段上限 10 秒（15 秒真机被上游拒绝），44 秒切 5 段 ¥5；
   4) 外部线逐段真串行 + 首段回执未确认暂停后续段（源码锁）；
   5) 素材链接付费前验证外部可抓取。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cangyuan = require('../src/cangyuan');
const models = require('../src/models');
let n = 0;
function ok(cond, m) { n++; assert(cond, m); }

// 1) 标签适配
const body = cangyuan.buildBody({
  modelKey: 'cangyuan-muse2', mode: 'replication', seconds: 10, refVideoSeconds: 10,
  prompt: '严格编辑@视频1 ，将@视频1 里商品替换为@图片1 ，人物换@图片2，音色@音频1',
  imageUrls: ['https://x/a.jpg', 'https://x/b.jpg'], videoUrls: ['https://x/v.mp4'], audioUrls: ['https://x/a.mp3'],
});
ok(body.prompt.includes('@Video1'), 'video tag converted');
ok(body.prompt.includes('@Image1') && body.prompt.includes('@Image2'), 'image tags converted in order');
ok(body.prompt.includes('@Audio1'), 'audio tag converted');
ok(!/@视频|@图片|@音频/.test(body.prompt), 'no chinese tags left for muse2');
const omniBody = cangyuan.buildBody({
  modelKey: 'cangyuan-omni', mode: 'replication', seconds: 10, refVideoSeconds: 10,
  prompt: '编辑@视频1 商品换@图片1', imageUrls: ['https://x/a.jpg'], videoUrls: ['https://x/v.mp4'],
});
ok(omniBody.prompt.includes('@视频1'), 'omni prompt untouched (unverified format)');

// 2) 死命令无罐口误导
const hard = cangyuan.hardCommandPrompt({ hasProduct: true, hasPerson: false });
ok(!hard.includes('罐口') && !hard.includes('瓶口'), 'no jar/bottle misleading words');
ok(hard.includes('逐字'), 'text lock wording present');

// 3) omni 10 秒
ok(cangyuan.lineConfig('cangyuan-omni').maxSeconds === 10, 'omni max 10');
ok(cangyuan.lineConfig('cangyuan-omni').segmentSeconds === 10, 'omni segment 10');
ok(models.getModel('cangyuan-omni').segmentSeconds === 10, 'models omni segment 10');
const plan = models.planExternalSegments('cangyuan-omni', 44);
ok(plan.count === 5 && plan.cost === 5, '44s omni = 5 segments ¥5, got ' + JSON.stringify(plan));
ok(plan.segmentSeconds.every((s) => s <= 10), 'no omni segment over 10s');

// 4) 流水线源码锁：逐段串行 + 首段闸门 + 未确认暂停
const pipe = fs.readFileSync(path.join(__dirname, '../src/pipeline.js'), 'utf8');
ok(pipe.includes("genMode: task.genMode === 'parallel' ? 'parallel' : 'serial'"), 'preflight genMode real');
ok(!pipe.includes("genMode: 'parallel', refTruncationNote"), 'preflight not hardcoded parallel');
ok(pipe.includes('gatePause'), 'receipt gate pause present');
ok(pipe.includes('已暂停后续段防整条烧钱'), 'gate pause wording');
ok(pipe.includes('verifyMaterialUrl'), 'material url verify present');
ok(pipe.includes('大字/对联/海报类产品'), 'big-text warning present');
ok(pipe.includes('会降档'), '720p downgrade warning present');

// 5) 素材链接验证行为（mock fetch，不联网不扣费）
(async () => {
  const { Pipeline } = require('../src/pipeline');
  const p = new Pipeline({ settings: {} }, () => {});
  p._fetchMaterial = async () => ({ ok: true, status: 206, headers: { get: () => 'video/mp4' }, body: { cancel: async () => {} } });
  ok(await p.verifyMaterialUrl('https://x/v.mp4', '参考视频') === 'https://x/v.mp4', 'fetchable url passes');
  p._fetchMaterial = async () => ({ ok: false, status: 403, headers: { get: () => 'text/html' }, body: { cancel: async () => {} } });
  await assert.rejects(p.verifyMaterialUrl('https://x/v.mp4', '参考视频'), /未提交、未扣费/); n++;
  p._fetchMaterial = async () => { throw new Error('ECONNREFUSED'); };
  await assert.rejects(p.verifyMaterialUrl('https://x/v.mp4', '参考视频'), /抓不到/); n++;
  console.log('v7159-replica-faults: ' + n + ' assertions passed');
})().catch((e) => { console.error(e); process.exit(1); });

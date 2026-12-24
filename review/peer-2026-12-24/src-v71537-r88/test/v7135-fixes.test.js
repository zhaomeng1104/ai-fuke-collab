/** v7.13.5 漏洞修复专项测试：超级编导真看图/费用实价/教程死代码/
 * 兑换页文案/语音明示/沧元回执验参考。纯本地 mock，不付费。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zzai = require('../src/zzai');
const cangyuan = require('../src/cangyuan');
const models = require('../src/models');
let pass = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
async function okAsync(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

(async () => {
  ok('真看图：buildDirectorMessages 带 image_url + 标签，不是只报张数', () => {
    const msgs = zzai.buildDirectorMessages('sys', '需求', [
      { label: '商品素材', url: 'https://up.example.com/a.jpg' },
      { label: '固定人物', url: 'https://up.example.com/p.jpg' },
    ]);
    const content = msgs[1].content;
    const imgs = content.filter((c) => c.type === 'image_url');
    assert.strictEqual(imgs.length, 2);
    assert.strictEqual(imgs[0].image_url.url, 'https://up.example.com/a.jpg');
    assert.ok(content.some((c) => c.type === 'text' && c.text.includes('固定人物')));
  });
  ok('真看图接线：渲染传 imgPaths/personPath/scenePath，主进程上传后 image_url 发送', () => {
    const app = read('src/renderer/app.js');
    assert.ok(app.includes('imgPaths: sdState.imgs.map'));
    assert.ok(app.includes('personPath: sdState.person'));
    assert.ok(app.includes('scenePath: sdState.scene'));
    const main = read('src/main.js');
    assert.ok(main.includes('zzai.uploadFile(base, store.apiKey, it.path)'));
    assert.ok(main.includes('buildDirectorMessages(system, user, labeledUrls)'));
    assert.ok(main.includes("reason: 'no-image'"), '没图应明示无法看图');
  });
  ok('费用实价：脚本¥0.01，出片默认 Muse2 30秒=¥1.80 且随模型/时长算', () => {
    assert.strictEqual(models.planExternalSegments('cangyuan-muse2', 30).cost, 1.8);
    assert.strictEqual(models.planExternalSegments('cangyuan-muse2', 15).cost, 0.9);
    assert.strictEqual(models.planExternalSegments('cangyuan-omni', 30).cost, 3); // 10秒/段×3
    const html = read('src/renderer/index.html');
    assert.ok(html.includes('⚡ 出片 ¥1.81') && html.includes('已含编导费：编导 ¥0.01')) // v7.13.6 编导费加到出片总价小胶囊;
    assert.ok(html.includes('AI 编导写脚本</span>')); // v7.13.6 编导费并入出片总价，按钮不再单独标¥0.01
    assert.ok(html.includes('一键出片 ¥1.80'));
    const app = read('src/renderer/app.js');
    assert.ok(app.includes("'⚡ 出片 ¥' + (sdPlan.cost + sdDirectorFee()).toFixed(2)")); // 编导费并入出片总价
    assert.ok(!app.includes("fee.textContent = '⚡ ¥0.10'"));
  });
  ok('教程死代码清：main/preload/renderer 无 open-tutorial/openTutorial/教程同款', () => {
    for (const rel of ['src/main.js', 'src/preload.js', 'src/renderer/app.js', 'src/renderer/index.html']) {
      const src = read(rel);
      assert.ok(!src.includes('open-tutorial') && !src.includes('openTutorial') && !src.includes('教程同款'), rel);
    }
  });
  ok('兑换页文案：明示无算力可兑换、列主力实价、无假省钱价', () => {
    const html = read('src/renderer/index.html');
    assert.ok(html.includes('这里没有算力可兑换'));
    assert.ok(html.includes('Muse Video 2.0 ¥0.06/秒、30 秒 ¥1.80'));
    assert.ok(!html.includes('花约 ¥1 提到 1080P'));
  });
  ok('语音不可用明示：无假剩余时长，开页标明请打字', () => {
    const app = read('src/renderer/app.js');
    const html = read('src/renderer/index.html');
    assert.ok(!app.includes('今日剩余 05:00') && !html.includes('今日剩余 05:00'));
    assert.ok(app.includes('语音不可用：本机客户端没有语音识别服务，请打字输入'));
    assert.ok(app.includes("vb.textContent = '语音不可用（请打字）'"));
  });
  ok('沧元回执验参考：回显齐全=已确认', () => {
    const v = cangyuan.verifyReceipt(
      { reference_image_urls: ['a', 'b'], reference_videos: ['v'] },
      { task_id: 't1', reference_image_urls: ['a', 'b'], reference_videos: ['v'] });
    assert.strictEqual(v.verified, true);
    assert.strictEqual(v.dropped.length, 0);
  });
  ok('沧元回执验参考：回执 videos=0=参考被丢弃（888教训）', () => {
    const v = cangyuan.verifyReceipt(
      { reference_image_urls: ['a'], reference_videos: ['v'] },
      { task_id: 't1', images: 1, videos: 0 });
    assert.strictEqual(v.verified, false);
    assert.strictEqual(v.dropped.length, 1);
    assert.ok(v.note.includes('不是复刻'));
  });
  ok('沧元回执验参考：未回显=未确认，不冒充已接收', () => {
    const v = cangyuan.verifyReceipt(
      { reference_image_urls: ['a'], reference_videos: ['v'] },
      { task_id: 't1', status: 'queued' });
    assert.strictEqual(v.verified, false);
    assert.strictEqual(v.dropped.length, 0);
    assert.ok(v.note.includes('未确认'));
  });
  await okAsync('沧元提交：回执与 verification 一并返回，调用方能存档停下', async () => {
    const sub = await cangyuan.submitSegment('sk-x', {
      modelKey: 'cangyuan-omni', mode: 'replication', prompt: 'p', seconds: 10,
      imageUrls: ['https://up.example.com/a.jpg'], videoUrls: ['https://up.example.com/v.mp4'],
      postJson: async () => ({ task_id: 't9', videos: 0, images: 1 }),
    });
    assert.strictEqual(sub.taskId, 't9');
    assert.strictEqual(sub.verification.dropped.length, 1);
    assert.ok(sub.receipt);
    const pipe = read('src/pipeline.js');
    assert.ok(pipe.includes('segmentRefDropped') && pipe.includes('不重复提交'));
    const main = read('src/main.js');
    assert.ok(main.includes('externalRefDropped'));
  });
  ok('余额顶栏常显：平台总余额三卡，取不到明示原因不显示—（v7.13.9 账户令牌口径）', () => {
    const html = read('src/renderer/index.html');
    const app = read('src/renderer/app.js');
    // v7.13.6 与网页版一致：余额方案B三小卡片 z/沧/漫 + 圆形刷新按钮
    assert.ok(html.includes('id="topBalances"') && html.includes('bal-refresh-btn'), '顶栏余额方案B三小卡片+刷新圆钮');
    assert.ok(app.includes("ch: 'z'") && app.includes("ch: '沧'") && app.includes("ch: '漫'"), '三卡首字 z/沧/漫');
    assert.ok(app.includes('accountBalances') && app.includes('st.note'), '三家总余额失败原因应保留');
    assert.ok(app.includes('平台总余额未取到。原因：'), '取不到应明示原因（悬停）');
    // v7.13.6 同步网页版：主题小圆按钮、演示视频、出片小胶囊总价含编导
    const css = read('src/renderer/styles.css');
    assert.ok(html.includes('id="themeBtn"') && app.includes('ai-fuke-theme-v1') && css.includes('[data-theme="dark"]'), '深浅主题切换');
    assert.ok((html.match(/demo-vid/g) || []).length >= 6 && !html.includes('演示素材待补充'), '三页演示视频对照');
    assert.ok(html.includes('sd-fee-pill') && html.includes('⚡ 出片 ¥1.81') && app.includes("'⚡ 出片 ¥'"), '出片小胶囊总价含编导¥0.01');
    assert.ok(app.includes("val = '填令牌'"), '未填令牌显示填令牌');
    assert.ok(app.includes('getAccountBalances()') && !app.includes('getProviderBalance'), '总余额走账户令牌，不走 key 额度');
    assert.ok(app.includes("gen: 'cangyuan-muse2'"), '视频生成默认模型与网页版一致');
  });
  console.log('\n通过 ' + pass + ' 项，exit=' + (process.exitCode || 0));
})();

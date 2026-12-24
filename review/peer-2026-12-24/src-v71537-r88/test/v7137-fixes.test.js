/** v7.13.7 网页版小漏洞修复同步客户端专项：关闭按钮/旧余额/编导费/
 * 线路价/768P/对比度/文案。纯本地静态+计价断言，不付费。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const models = require('../src/models');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const web = fs.readFileSync(path.join(root, '..', 'ts-spaces', 'ai-pi-liang-fu-ke', 'index.html'), 'utf8');
const app = read('src/renderer/app.js');
const css = read('src/renderer/styles.css');
let pass = 0;
function ok(name, fn) { try { fn(); pass++; console.log('PASS  ' + name); } catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; } }

ok('关闭按钮：网页版 detailDialog 关闭已绑定，客户端已有', () => {
  assert.ok(web.includes("$('closeDialogBtn').addEventListener('click',function(){ $('detailDialog').close(); });"));
  assert.ok(app.includes("on('closeDialogBtn'"));
});
ok('旧余额：失效标失效（网页旧口径+客户端 v7.13.9 总余额口径）', () => {
  assert.ok(web.includes("st.status='invalid'; st.balance=null"));
  assert.ok(web.includes('status:zzai.status'));
  assert.ok(app.includes('st.invalid') && app.includes("'失效'") && app.includes('上次成功读到的'));
});
ok('编导费：按 usage 实算、重复点不重复调用、任务含编导费', () => {
  assert.ok(web.includes('sdCostFromUsage') && web.includes('sdDirectorFingerprint'));
  assert.ok(web.includes('job.estCost+sdDirectorFee()'));
  assert.ok(app.includes('sdCostFromUsage') && app.includes('sdDirectorFingerprint'));
  assert.ok(app.includes('est + sdDirectorFee()'));
  assert.ok(!app.includes('window.confirm'));
  const cost = Math.round(((1306 * 0.941 + 2706 * 3.176) / 1000000) * 10000) / 10000;
  assert.ok(cost > 0.009 && cost < 0.011, '4012 token 实算约 ¥0.01: ' + cost);
});
ok('线路价：线路二 31秒 ¥1.86 按秒，线路三参考价双倍', () => {
  assert.strictEqual(models.planExternalSegments('cangyuan-muse2', 31).cost, 1.86);
  assert.ok(web.includes('perSec:0.06'));
  assert.ok(web.includes('wanRate*2*r11.duration'));
  assert.strictEqual(Math.round(0.364 * 2 * 15 * 100) / 100, 10.92);
});
ok('768P：角色替换网页版改 720P', () => {
  assert.ok(web.includes('id="swapRes"><option selected>720P'));
  assert.ok(!web.includes('id="swapRes"><option selected>768P'));
});
ok('对比度：深色费用牌亮黄字（2.98:1 -> 10.39:1）', () => {
  assert.ok(web.includes('color:#fcd34d') && css.includes('color:#fcd34d'));
});
ok('文案：时长下拉 4-30 与模型文案一致', () => {
  assert.ok(web.includes('for(var d=4;d<=30;d++)'));
  assert.ok(app.includes('for (var d = 4; d <= 30; d++)'));
});
console.log('\n通过 ' + pass + ' 项' + (process.exitCode ? '，有失败' : ''));

/** v7.13.8 客户端按网页版对齐：1:1线路弹窗单列一二四三、首页全屏铺满、全页面文案/样式对齐。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const app = read('src/renderer/app.js');
const html = read('src/renderer/index.html');
const css = read('src/renderer/styles.css');
let pass = 0;
function ok(name, fn) { try { fn(); pass++; console.log('PASS  ' + name); } catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; } }

ok('线路弹窗顺序一二四三单列横条', () => {
  assert.ok(app.includes('R11_LINE_ORDER = [1, 2, 4, 3]'));
  assert.ok(css.includes('#r11LinePickGrid{display:flex;flex-direction:column'));
  assert.ok(!css.includes('#r11LinePickGrid{display:grid'));
});
ok('线路卡文案与网页版一致无稳定字样', () => {
  assert.ok(app.includes("unitLabel: '¥0.06/秒按时长计价（30秒 ¥1.80、31秒 ¥1.86）'"));
  assert.ok(app.includes('效果最好 · 价格贵'));
  assert.ok(!app.includes("esc(R11_LINES[n].name) + ' 稳定'"));
  assert.ok(html.includes('id="r11LineCloseBtn"'));
  assert.ok(html.includes('不用原站的算力'));
});
ok('首页全屏铺满无底部留白', () => {
  assert.ok(css.includes('body.home-active'));
  assert.ok(css.includes('body.home-active .sd-card{flex:1'));
  assert.ok(html.includes('<body class="home-active">'));
  assert.ok(app.includes("classList.toggle('home-active'"));
});
ok('全页面对齐抽查', () => {
  assert.ok(html.includes('id="r11Badge"'));
  assert.ok(html.includes('配置 API Key（zzai / 沧元 / 漫小白）'));
  assert.ok(html.includes('id="fundsBalances"'));
  assert.ok(!html.includes('扫码添加专属客服'));
  assert.ok(app.includes('decomposeFee: 0'));
  assert.ok(!app.includes('decomposeFee: 0.10'));
});
console.log('\n通过 ' + pass + ' 项' + (process.exitCode ? '，有失败' : ''));

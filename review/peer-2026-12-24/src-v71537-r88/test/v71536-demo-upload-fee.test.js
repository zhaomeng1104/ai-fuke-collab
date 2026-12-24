// v7.15.36 演示抖动/商品图上传按钮/费用超限误拦（0付费）
const assert = require('assert');
const fs = require('fs'); const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const main = read('src/main.js'), app = read('src/renderer/app.js');
const html = read('src/renderer/index.html'), css = read('src/renderer/styles.css');

// 费用：100秒本地转写 rawVision=0.72封顶0.30 total=0.30 不得误拦
assert.ok(main.includes('overCap: total > cap'), '闸门按封顶后total判');
assert.ok(!main.includes('rawTotal > REV_PAID_CAP_YUAN'), '不再按未封顶rawTotal拦');
// 复算公式口径
const rawVision = Math.round((0.02 + 100 * 0.007) * 100) / 100;
assert.strictEqual(rawVision, 0.72);
assert.strictEqual(Math.min(rawVision, 0.30), 0.30);

// 上传：常驻按钮 + 大上传区可点 + 上传自动开启商品带入
assert.ok(html.includes('id="revProdUploadBtn"') && html.includes('上传商品图'), '常驻上传商品图按钮');
assert.ok(html.includes('id="revProdDrop"'), '大上传区有id可绑');
assert.ok(!html.includes('for="revProdImg"'), '不再label指向label点不动');
for (const id of ['revProdImg', 'revProdDrop', 'revProdUploadBtn'])
  assert.ok(app.includes("bindPick('" + id + "'"), id + ' 已绑选文件');
assert.ok(app.includes('revState.useProd = true'), '上传自动开启商品带入');

// 演示抖动：滚动条预留位 + 视频合成层锁尺寸
assert.ok(css.includes('scrollbar-gutter:stable'), '右栏滚动条预留位防列宽抖');
assert.ok(/\.demo-vid\{[^}]*transform:translateZ\(0\)/.test(css), '演示视频独立合成层');
assert.ok(/\.demo-vid\{[^}]*aspect-ratio:9\/16/.test(css), '演示视频固定宽高比');

assert.strictEqual(JSON.parse(read('package.json')).version, '7.15.37');
console.log('v71536 ok');

// 原站全功能：视频编辑/延长页+公告同步客户端
assert.ok(html.includes('data-nav="edit"') && html.includes('data-nav="extend"'), '侧栏编辑/延长入口');
assert.ok(html.includes('id="editPanel"') && html.includes('id="extendPanel"'), '编辑/延长面板');
assert.ok(html.includes('视频编辑--') && html.includes('视频延长--'), '公告同步原站');
assert.ok(app.includes("edit: 'editPanel'") && app.includes("extend: 'extendPanel'"), '导航面板映射');
assert.ok(app.includes('editMode: true') && app.includes('extendMode: true'), '真提交带模式标记');
assert.ok(app.includes('lineCostYuan'), '人民币费用计算');
console.log('v71536 edit/extend ok');

/* v7.9 线路弹窗确认按钮回归探针：底部栏固定 + 确认不溢出 */
const assert = require('assert');
const fs = require('fs');
const html = fs.readFileSync(__dirname + '/../src/renderer/index.html', 'utf8');
const css = fs.readFileSync(__dirname + '/../src/renderer/styles.css', 'utf8');
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; console.log('ok -', name); } catch (e) { fail++; console.log('FAIL -', name, e.message); } }
t('线路弹窗按钮在 dlg-foot 内并排', () => {
  const m = html.match(/<div class="dlg-foot">[\s\S]*?id="r11LineCancelBtn"[\s\S]*?id="r11LineConfirmBtn"[\s\S]*?<\/div>/);
  assert.ok(m, 'dlg-foot 包裹取消+确认');
});
t('确认按钮不再 width:100% flex 溢出', () => {
  assert.ok(!/id="r11LineConfirmBtn"[^>]*ckb-confirm/.test(html));
  assert.ok(/\.dlg-foot \.btn\.blue\{flex:1 1 auto;width:auto\}/.test(css));
});
t('底部栏 sticky 固定可见', () => assert.ok(/\.dlg-foot\{[^}]*position:sticky[^}]*bottom:0/.test(css)));
t('内容区可滚动', () => {
  assert.ok(/dialog\.ckb-dialog \.ckb-pick-list\{overflow-y:auto/.test(css));
  assert.ok(/dialog\.ckb-dialog \.modal-b\{display:flex;flex-direction:column;max-height:calc\(100vh - 32px\)/.test(css));
});
t('模型弹窗确认也在 dlg-foot', () => assert.ok(/<div class="dlg-foot"><button[^>]*id="modelConfirmBtn"/.test(html)));
console.log(`\nv79-dialog: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

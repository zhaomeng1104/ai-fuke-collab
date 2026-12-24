/* v7.10 1:1 商品/角色多图单测（mock，不真提交）
   真机故障：商品上传替换只能传一张。修：多选追加、逐张删、配额 9 图、
   沧元全带（商品在前角色在后）、其他线 cap 6 截取提示。 */
const assert = require('assert');
const fs = require('fs');
const { orderRefImages } = require('../src/pipeline');
const cy = require('../src/cangyuan');
const app = fs.readFileSync(__dirname + '/../src/renderer/app.js', 'utf8');
const main = fs.readFileSync(__dirname + '/../src/main.js', 'utf8');
const pipe = fs.readFileSync(__dirname + '/../src/pipeline.js', 'utf8');
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; console.log('ok -', name); } catch (e) { fail++; console.log('FAIL -', name, e.message); } }

t('顺序：全部商品图在前、全部角色图在后、场景最后', () => {
  assert.deepStrictEqual(
    orderRefImages(['p1', 'p2', 'p3'], ['r1', 'r2'], 's1', 9),
    ['p1', 'p2', 'p3', 'r1', 'r2', 's1']);
});
t('沧元 cap 9：3 商品+1 角色全带不截', () => {
  assert.strictEqual(orderRefImages(['p1', 'p2', 'p3'], ['r1'], null, 9).length, 4);
});
t('其他线 cap 6：9 张按序截前 6', () => {
  const out = orderRefImages(['p1', 'p2', 'p3', 'p4', 'p5'], ['r1', 'r2', 'r3'], 's1', 6);
  assert.deepStrictEqual(out, ['p1', 'p2', 'p3', 'p4', 'p5', 'r1']);
});
t('老任务无多图回落单图/空', () => {
  assert.deepStrictEqual(orderRefImages([], [], null, 9), []);
  assert.deepStrictEqual(orderRefImages(null, undefined, 's1', 9), ['s1']);
  assert.deepStrictEqual(orderRefImages(['p1', null, 'p2'], [null], null, 9), ['p1', 'p2']);
});
t('沧元请求体多图顺序原样保留', () => {
  const imgs = orderRefImages(['https://a/p1.jpg', 'https://a/p2.jpg', 'https://a/p3.jpg'], ['https://a/r1.jpg'], null, 9);
  const b = cy.buildBody({ prompt: 'x', seconds: 33, refVideoSeconds: 33, imageUrls: imgs, videoUrls: ['https://a/v.mp4'] });
  assert.deepStrictEqual(b.reference_image_urls, imgs);
  assert.strictEqual(b.model, 'happywan-TE');
});
t('渲染层：商品/角色/场景多选追加', () => {
  assert.ok(/bindPick\('r11Img-product', 'images'/.test(app));
  assert.ok(/bindPick\('r11Img-person', 'images'/.test(app));
  assert.ok(/function r11AddImgs/.test(app));
  assert.ok(!/r11\.ups\.product = files\[0\]/.test(app), '不再单图覆盖');
});
t('渲染层：配额三类合计 9 图 + 逐张删除', () => {
  assert.ok(/r11TotalUpImgs\(\) >= 9/.test(app));
  assert.ok(/data-r11-rm-idx/.test(app));
  assert.ok(/splice\(rIdx, 1\)/.test(app));
  assert.ok(/'剩余配额：' \+ \(9 - imgs\)/.test(app));
});
t('渲染层：线路上限按模型 maxImages（界面≤9）/ zzai 6 + 截取提示', () => {
  assert.ok(/Math\.min\(9, m\.maxImages/.test(app));
  assert.ok(/effUps\.truncated > 0/.test(app));
});
t('渲染层：提示词多图逐张编号、提交带 prodList/roleList', () => {
  assert.ok(/r11EffectiveUps\(\)/.test(app));
  assert.ok(/prodList: effUps\.product, roleList: effUps\.person/.test(app));
});
t('主进程：多图抄进任务目录', () => {
  assert.ok(/refProdList/.test(main) && /refRoleList/.test(main));
  assert.ok(/draft\.refs\[listKey\]/.test(main));
});
t('流水线：沧元上传全部商品+角色图、替换图 cap 9 全带', () => {
  assert.ok(/orderRefImages/.test(pipe));
  assert.ok(/refs\.prodList/.test(pipe) && /refs\.roleList/.test(pipe));
  assert.ok(/, 9\);/.test(pipe));
});
const media = require('../src/media');
t('压缩判断：≤45MB 不压，>45MB 压', () => {
  assert.strictEqual(media.planUploadCompress({ sizeBytes: 44 * 1024 * 1024, ext: '.mp4' }).needed, false);
  assert.strictEqual(media.planUploadCompress({ sizeBytes: 60 * 1024 * 1024, ext: '.mp4' }).needed, true);
  assert.strictEqual(media.UPLOAD_TARGET_BYTES, 45 * 1024 * 1024);
});
t('视频压缩参数：720p 保画幅 + 按时长限码率', () => {
  const port = media.planUploadCompress({ sizeBytes: 80 * 1024 * 1024, ext: '.mp4', duration: 33, width: 1080, height: 1920 });
  assert.strictEqual(port.kind, 'video');
  assert.ok(port.scaleFilter.includes('1280') && port.scaleFilter.startsWith('scale=-2'), '竖屏限高1280');
  // 45MB*8/33s ≈ 10909kbps-128 → 钳制 4000
  assert.strictEqual(port.videoBitrateKbps, 4000);
  const long = media.planUploadCompress({ sizeBytes: 200 * 1024 * 1024, ext: '.mov', duration: 300, width: 1920, height: 1080 });
  assert.ok(long.scaleFilter.startsWith("scale='min(1280,iw)'"), '横屏限宽1280');
  assert.ok(long.videoBitrateKbps >= 250 && long.videoBitrateKbps <= 1200, '长视频码率压到目标内: ' + long.videoBitrateKbps);
  const estMB = (long.videoBitrateKbps + 128) * 1000 * 300 / 8 / 1048576;
  assert.ok(estMB <= 46, '预估体积达标 ' + estMB.toFixed(1) + 'MB');
});
t('图片/音频/其他类型压缩计划', () => {
  const img = media.planUploadCompress({ sizeBytes: 60 * 1024 * 1024, ext: '.png' });
  assert.strictEqual(img.kind, 'image'); assert.strictEqual(img.outExt, '.jpg');
  assert.ok(img.scaleFilter.includes('1920'));
  const aud = media.planUploadCompress({ sizeBytes: 60 * 1024 * 1024, ext: '.wav' });
  assert.strictEqual(aud.kind, 'audio'); assert.strictEqual(aud.outExt, '.mp3');
  assert.strictEqual(media.planUploadCompress({ sizeBytes: 60 * 1024 * 1024, ext: '.zip' }).kind, 'other');
});
t('上传入口先压缩（zzai.uploadFile）', () => {
  const zz = fs.readFileSync(__dirname + '/../src/zzai.js', 'utf8');
  assert.ok(/compressForUpload\(filePath\)/.test(zz));
});
t('去掉预扣确认弹窗（沧元复刻+kl4/vidu模板）', () => {
  assert.ok(!/window\.confirm/.test(app), 'app.js 无 confirm 弹窗');
});
console.log(`\nv710-multiimg: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

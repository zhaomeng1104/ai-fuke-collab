'use strict';
/* v7.15.22 阶段2+4 界面口径静态断言（0付费）：客户端 renderer + 网页版。
   omni 口径（2026-12-23 实测更新）：¥1.00/15秒段、30秒¥2.00、参考15秒一段
   提交参数 duration=10；清旧10秒段报价，Mini 约15秒段保留，真人脸审核明示保留。 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/renderer/styles.css'), 'utf8');
const web = fs.readFileSync(path.join(root, '../ts-spaces/ai-pi-liang-fu-ke/index.html'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; } else { fail++; console.error('FAIL', name); } }
function has(name, s, sub) { ok(name, s.includes(sub)); }
function hasnt(name, s, sub) { ok(name, !s.includes(sub)); }

/* 1 omni 报价 */
for (const [tag, s] of [['client-app', app], ['client-html', html], ['web', web]]) {
  hasnt(tag + ' 无旧10秒段报价', s, '¥1.00/10秒段');
  hasnt(tag + ' 无omni约15秒段', s, 'omni ¥1.00/约15秒段');
  has(tag + ' omni15秒段', s, '¥1.00/15秒段');
  has(tag + ' 参考15秒duration=10', s, '参考15秒一段');
  has(tag + ' duration=10', s, 'duration=10');
  has(tag + ' Mini约15秒段保留', s, '¥2.90/约15秒段');
  has(tag + ' 真人脸审核明示', s, '真人脸');
}
has('omniQuote ceil/15', app, 'Math.ceil(Math.ceil(d) / 15)');
has('omni 30秒¥2', app, '30秒=¥2.00');
has('角色替换同口径', app, "ceil(' + Math.ceil(dur) + '/15)");
has('web omni segSec15', web, 'segSec:15');
has('web 角色替换30秒¥2', web, '30秒 ¥2.00');

/* 2 C6 对白台词 */
for (const [tag, s] of [['client-html', html], ['web', web]]) {
  has(tag + ' 新台词输入', s, 'id="r11DialogueNew"');
  has(tag + ' 500计数', s, 'r11DialogueCount');
  has(tag + ' maxlength500', s, 'maxlength="500"');
}
has('client dialogue_new提交体', app, 'dialogue_new');
has('client 保持档不带', app, "s0.dialogue === 'modify' ? String(r11.dialogueNew");
has('client 修改必填校验', app, "s.dialogue === 'modify' && !String(r11.dialogueNew");
has('web dialogue_new登记', web, 'dialogue_new:');
has('web 保持档不带', web, "r11.set.dialogue==='modify'?String(r11.dialogueNew");
has('web 修改必填', web, "r11.set.dialogue==='modify' && !String(r11.dialogueNew");
has('web 只登记明示', web, '网页版只登记，真实生成在桌面客户端');

/* 3 反推 */
for (const [tag, s] of [['client-html', html], ['web', web]]) {
  has(tag + ' 反推180秒', s, '180');
  has(tag + ' 反推150MB', s, '150MB');
  has(tag + ' 反推60镜', s, '60镜');
  has(tag + ' 反推切段', s, '切段');
  has(tag + ' 本地增强', s, '本地增强');
}
has('client 反推>180拦截', app, 'duration > 180');
has('web 反推>180拦截', web, 'revState.duration>180');
hasnt('web 反推无300上限', web, 'revState.duration>300');
has('client 商品带入默认关', app, 'useProd: false');
has('web 商品带入默认关', web, 'var revProdOn=false');

/* 4 短长切换 */
for (const [tag, s] of [['client-html', html], ['web', web]]) {
  has(tag + ' 公告165', s, '长视频生成功能已上线');
  has(tag + ' 46-165', s, '46');
  has(tag + ' 165', s, '165');
}
has('client 长视频分段提交字段', app, 'targetSeconds');
has('client lenMode字段', app, 'lenMode:');
has('client segments字段', app, 'segments:');
has('client 延长费人民币', app, '延长费人民币明示');
has('web 延长费人民币', web, '延长费人民币明示');
has('web 比30秒多', web, '比30秒多 ¥');
has('client 公告样式', css, '.announce-bar');

/* 5 超级编导 */
for (const [tag, s] of [['client-html', html], ['web', web]]) {
  for (const r of ['9:16', '16:9', '1:1', '3:4', '4:3']) has(tag + ' 比例' + r, s, r);
  hasnt(tag + ' 无假语音配额', s, '05:00 / 05:00');
}
has('client 画质顺序480<720<768<1080', html,
  '<option>480P</option><option selected>720P</option><option>768P</option><option>1080P</option>');
has('web 画质顺序', web, '<option>480P</option><option selected>720P</option><option>768P</option><option>1080P</option>');
has('client 编导音频进任务', app, 'directorAudio');
has('client refAudios', app, 'refAudios:');
has('web 编导音频进任务', web, 'directorAudio:sdState.audio');

/* 6 资产四弹窗 */
for (const [tag, s] of [['client-html', html], ['web', web]]) {
  has(tag + ' 发布全必填', s, '全部必填');
  has(tag + ' 无标题无标签', s, '无标题');
  has(tag + ' 三tab出售', s, '我的出售');
  has(tag + ' 三tab解锁', s, '解锁');
  has(tag + ' 三tab收藏', s, '收藏');
  has(tag + ' 1余额=100算力', s, '1余额 = 100算力');
  has(tag + ' 本地记录标注', s, '本机');
}
has('client 发布封面必填', app, '封面图必填');
has('web 发布封面必填', web, '封面图必填');
has('client 资金四列', html, '模式 · 时间 · 模型 · 分辨率');
has('web 资金四列', web, '模式 · 时间 · 模型 · 分辨率');

/* 7 N3 视频管理 */
has('client 本地保留', html, '本地保留');
has('web 本地保留', web, '本地保留口径');
has('client 仅完成失败可删', app, 'vmDeletable');
has('web 仅完成失败可删', web, 'vmDeletable');
has('client 批量20', app, '批量最多选 20 条');
has('web 批量20', web, '批量最多选20条');
has('client 悬停400', app, '}, 400);');
has('web 悬停400', web, '},400);');
for (const b of ['vmExportBtn', 'vmClearDoneBtn', 'vmCopyBtn']) hasnt('client 删多余按钮' + b, app, b);
has('web 11分类筛选', web, 'id="vmFilter"');
ok('web 分类数11', (web.match(/<option value="(r11|frame|tpl|prod|gen|swap|wm|sub|enh|rev)">/g) || []).length === 10);

/* 8 N2 轮询/429 */
has('client 定向轮询', app, 'pollRunningTasks');
has('client 只轮询running', app, "t.status === 'running'");
has('client getTaskDetail定向', app, 'getTaskDetail(t.id)');
has('client 终态刷余额', app, "r.task.status === 'done'");
has('client 429停平台', app, 'pollPausedProviders');
has('client 429明示', app, '已停止对');
has('client pollNotice', html, 'id="pollNotice"');

/* M4 去水印/去字幕同规格 */
for (const [tag, s] of [['client-html', html], ['web', web]]) {
  ok(tag + ' 15算力两处', (s.split('15算力/秒').length - 1) >= 2);
  has(tag + ' 255MB', s, '255MB');
  has(tag + ' 3-3600', s, '3-3600');
  has(tag + ' 本机免费', s, '本机免费');
}

console.log(`v71522-ui: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

'use strict';
/* v7.15.6 渲染层逐功能审计回归：只测 renderer（app.js/index.html），不碰主进程。
   静态断言 + 抽函数真跑（feeHtml/wallCardHtml/fileUrl）。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
let n = 0;
function ok(cond, msg) { n++; assert(cond, msg); }
function block(start, end) {
  const i = app.indexOf(start); assert(i >= 0, 'block start ' + start);
  const j = app.indexOf(end, i); assert(j > i, 'block end ' + end);
  return app.slice(i, j);
}

/* ---- 抽函数真跑：fileUrl 中文/#/%/空格路径 ---- */
{
  const m = app.match(/function fileUrl\(p\) \{[\s\S]*?\n  \}/);
  ok(m, 'fileUrl found');
  const fileUrl = eval('(' + m[0].replace('function fileUrl', 'function') + ')');
  const u = fileUrl('F:\\桌面 文件夹\\成片 #1 100%.mp4');
  ok(u.startsWith('file:///F:/'), 'fileUrl keeps drive: ' + u);
  ok(!u.includes('#') && !u.includes(' ') && u.includes('%23') && u.includes('%25'), 'fileUrl encodes #/%/space: ' + u);
  ok(decodeURIComponent(u.replace('file:///F:/', '')) === '桌面 文件夹/成片 #1 100%.mp4', 'fileUrl roundtrip');
}

/* ---- XSS：feeHtml 拼接的费用文案必须转义（模型名/价目来自注册表也不例外） ---- */
{
  const m = app.match(/function feeHtml\(ctx, opts\) \{[\s\S]*?\n  \}\n  \/\* v7\.3/);
  ok(m, 'feeHtml found');
  const esc = (s) => String(s ?? '').replace(/[&<>\"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const getModel = () => ({ name: '<img src=x onerror=alert(1)>', billing: '按秒' });
  const modSel = { gen: 'x' };
  const effRes = () => '720P';
  const money = (v) => '¥' + Number(v).toFixed(2);
  const decomposeFeeText = () => '约 ¥0.20';
  const feeHtml = eval('(' + m[0].replace(/\n  \/\* v7\.3$/, '').replace('function feeHtml', 'function') + ')');
  const out = feeHtml('gen', { decompose: false, durText: '10 秒', count: 1, feeText: '<script>alert(1)</script>', totalLabel: '预计费用：', totalText: '¥1.00', noteText: '<b onmouseover=x>hi</b>' });
  ok(!out.includes('<script>') && out.includes('&lt;script&gt;'), 'feeHtml escapes feeText');
  ok(!out.includes('<b onmouseover'), 'feeHtml escapes noteText');
}

/* ---- XSS：wallCardHtml 的 tpl/dur 也要转义（本机发布模板 id/dur 可被改） ---- */
{
  const m = app.match(/function wallCardHtml\(w\) \{[\s\S]*?\n  \}/);
  ok(m, 'wallCardHtml found');
  const esc = (s) => String(s ?? '').replace(/[&<>\"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TPLS = [];
  const wallCardHtml = eval('(' + m[0].replace('function wallCardHtml', 'function') + ')');
  const out = wallCardHtml({ tpl: '1"><script>alert(1)</script>', cat: '通用', dur: '<svg onload=x>', img: 'a.jpg', prod: 'b.jpg', video: '' });
  ok(!out.includes('<script>') && !out.includes('<svg onload'), 'wallCardHtml escapes tpl/dur: ' + out);
}

/* ---- 侧栏分组折叠：index 有 data-group + CSS .closed，app 必须有点击处理（假按钮） ---- */
ok(html.includes('data-group="gVideo"') && html.includes('data-group="gAsset"'), 'side groups in html');
ok(app.includes("closest('[data-group]')") || app.includes('data-group'), 'side group click handler exists');

/* ---- 比例切换必须重算费用（gen/prod/frame/td ratio seg） ---- */
{
  const seg = block('function handleSegButton(t) {', 'function renderOutDir()');
  ok(seg.includes('renderGenFee()'), 'gen ratio rerenders fee');
  ok(seg.includes('renderProdFee()'), 'prod ratio rerenders fee');
  ok(seg.includes('renderFrameFee()'), 'frame ratio rerenders fee');
  ok(seg.includes('renderTdFee()'), 'td ratio rerenders fee');
}

/* ---- 进度事件不能全量重渲染（进度/阶段根本不在卡片上显示，纯卡死源） ---- */
{
  const prog = block('window.api.onTaskProgress(function (ev) {', '  }\n  /* 通用段按钮');
  ok(!prog.includes('refreshTaskLists()'), 'onTaskProgress must not full-rerender');
}

/* ---- 视频反推提交防连点 + 异常有提示 ---- */
{
  const rev = block('async function submitReverse() {', '/* ================= 视频管理');
  ok(rev.includes("lockBtn('revStartBtn')"), 'submitReverse locks button');
  ok(rev.includes('unlockBtn'), 'submitReverse unlocks');
  ok(/try\s*\{/.test(rev) && /catch/.test(rev), 'submitReverse catches IPC errors');
}

/* ---- 1:1 批量删除要同步本地 tasks（否则卡片还留在屏幕上） ---- */
{
  const del = block("on('r11BatchDelBtn'", "on('r11BatchDownloadBtn'");
  ok(del.includes('tasks = tasks.filter'), 'r11 batch delete removes local tasks');
}

/* ---- 批量下载按“成片在本机”口径，不只看 status=done（waiting+成片也要能下） ---- */
{
  const r11dl = block("on('r11BatchDownloadBtn'", "on('r11LineField'");
  ok(r11dl.includes('outputExists'), 'r11 batch download uses outputExists');
  const vmdl = block("on('vmBatchDlBtn'", "on('vmExportBtn'");
  ok(vmdl.includes('outputExists'), 'vm batch download uses outputExists');
  ok(vmdl.includes("lockBtn('vmBatchDlBtn')"), 'vm batch download locks');
}

/* ---- 开始/重试防重复提交：有成片不重提 + 同 id 在途不重发 ---- */
{
  const start = block('async function startTaskIds(ids) {', '/* ================= 事件绑定');
  ok(start.includes('outputExists'), 'startTaskIds skips tasks with local output');
  ok(start.includes('startInFlight'), 'startTaskIds in-flight guard');
  const drain = block('async function drainAutoStart() {', 'async function startTaskIds');
  ok(drain.includes('outputExists'), 'drainAutoStart skips local-output tasks');
}

/* ---- 下载/画质提升按钮防连点 ---- */
ok(app.includes('downloadInFlight'), 'download in-flight guard');
ok(app.includes('enhanceInFlight'), 'enhance in-flight guard');

/* ---- 提交锁不能被费用重渲染冲掉（prod/r11/tool） ---- */
ok(app.includes('submitLocks'), 'submitLocks registry exists');
{
  const prod = block('function renderProdFee() {', '/* ================= 拆解重写');
  ok(prod.includes('submitLocks'), 'renderProdFee respects submit lock');
  const upd = block('function updateR11SubmitBtn(totalTxt) {', 'function renderR11Cost()');
  ok(upd.includes('submitLocks'), 'updateR11SubmitBtn respects submit lock');
  const tool = block('function renderToolState(kind) {', 'async function setToolVideo');
  ok(tool.includes('submitLocks'), 'renderToolState respects submit lock');
}

/* ---- 发布模板：名称 trim、时长钳 5–30、id 不复用、防连点、保存失败不谎报 ---- */
{
  const pub = block("on('pubSubmitBtn'", "on('vmBatchDlBtn'");
  ok(pub.includes('.trim()'), 'pub name trimmed');
  ok(/Math\.max\(5,\s*Math\.min\(30/.test(pub), 'pub dur clamped 5-30');
  ok(!pub.includes('1000 + userTpls.length + 1'), 'pub id not length-based (collision after delete)');
  ok(pub.includes("lockBtn('pubSubmitBtn')"), 'pub locks button');
}

/* ---- 超级编导：区间价胶囊不能显示“待预估”；出片前先验 key 再花编导费；
        指纹含路径（同名不同文件不复用旧脚本）；预估中不提交 ---- */
{
  const sd = block('function syncSdModel() {', 'var sdGenerating');
  ok(sd.includes('rangeOf('), 'sd fee handles range estimate');
  const shoot = block('async function sdShoot() {', 'async function sdToGen()');
  ok(shoot.indexOf('ensureModelKeys') < shoot.indexOf('sdGeneratePrompt'), 'sdShoot checks keys before paid director');
  ok(shoot.includes('estUnitPending'), 'sdShoot blocks while estimating');
  const gen = block('async function sdGeneratePrompt() {', '/* 超级编导一键出片');
  ok(gen.includes('f.path'), 'sd fingerprint includes file path');
  ok(gen.includes('sdDirectorCost = 0'), 'sd fallback zeroes director fee');
}

/* ---- 反推重新生成走 ensureModelKeys（外部模型也要分组 key），不只查 zzai ---- */
{
  const regen = block("on('revRegenBtn'", "on('tdCloseBtn'");
  ok(regen.includes('ensureModelKeys'), 'revRegen uses ensureModelKeys');
}

/* ---- 视频管理清理完成：失败不本地假删、清勾选、同步各页列表 ---- */
{
  const clr = block("on('vmClearDoneBtn'", "on('vmCopyBtn'");
  ok(clr.includes('r.ok') || clr.includes('!r'), 'vmClearDone checks result');
  ok(clr.includes('refreshTaskLists()'), 'vmClearDone refreshes mod lists');
  const copy = block("on('vmCopyBtn'", "['vmSearch'");
  ok(copy.includes("lockBtn('vmCopyBtn')"), 'vmCopy locks');
}

/* ---- 复制按钮剪贴板失败要有提示，不静默 ---- */
{
  const sdCopy = block("on('sdCopyBtn'", "on('sdFixBtn'");
  ok(sdCopy.includes('.catch('), 'sdCopy clipboard catch');
  const revCopy = block("on('revCopyBtn'", '/* F-04');
  ok(revCopy.includes('.catch('), 'revCopy clipboard catch');
}

/* ---- API Key 保存防连点（zzai 验证 + 分组 key 保存） ---- */
{
  const verify = block("on('zzaiVerifyBtn'", "on('zzaiShowKeyBtn'");
  ok(verify.includes("lockBtn('zzaiVerifyBtn')"), 'zzai verify locks');
  ok(app.includes('lockBtn(cfg.save)'), 'provider key save locks');
}

/* ---- 模板管理/资金等动态 id 转义（静态抽查） ---- */
{
  const mgr = block('function renderTplMgr() {', 'function renderFunds()');
  ok(mgr.includes('esc(t.id)') && mgr.includes('esc(t.dur)'), 'tplMgr escapes id/dur');
  const td = block('function renderTdFee() {', '/* 模板产品素材');
  ok(!td.includes("'预估接口暂不可用，每秒价：' + m.priceRange"), 'td fee escapes priceRange');
}

/* ---- 视频管理全选只选当前可见（筛选后）卡片，不误删隐藏任务 ---- */
{
  const selAll = block("on('vmSelectAll'", "on('vmBatchDelBtn'");
  ok(selAll.includes('#vmGrid .vm-check'), 'vm select-all scoped to visible cards');
  ok(!selAll.includes('tasks.forEach'), 'vm select-all does not select hidden tasks');
  const hdr = block('function updateVmHeader() {', 'var vmSig');
  ok(hdr.includes('submitLocks'), 'updateVmHeader respects batch-download lock');
}
/* ---- 勾选任务不全量重渲染（同步同 id 复选框 + 批量条即可） ---- */
{
  const chk = block("if (t.hasAttribute('data-task-check')) {", "if (t.hasAttribute('data-task-detail'))");
  ok(!chk.includes('refreshTaskLists()'), 'task check does not full-rerender');
}

console.log('v7156-renderer-audit: ' + n + ' assertions passed');

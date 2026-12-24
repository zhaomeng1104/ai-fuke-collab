'use strict';
/* v7.15.7 原站逐页对比专项：文案/类目映射计数/禁用态/卡片结构。
   只读 renderer 四文件，抽函数真跑（wallCardHtml/taskItemHtml/vmCardHtml）。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const R = path.join(__dirname, '../src/renderer');
const html = fs.readFileSync(path.join(R, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(R, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(R, 'styles.css'), 'utf8');
const tplSrc = fs.readFileSync(path.join(R, 'templates.js'), 'utf8');
let n = 0;
function ok(c, m) { n++; assert(c, m); }
function has(s, sub, m) { ok(s.includes(sub), m + ' missing: ' + sub); }
function panel(id, next) {
  const i = html.indexOf('id="' + id + '"'); assert(i >= 0, id);
  const j = next ? html.indexOf(next, i) : html.length;
  return html.slice(i, j > i ? j : html.length);
}

/* ---- 组A① 编导 ---- */
has(html, '<span id="sdGenLabel">生成提示词</span>', 'sd main btn');
ok(!html.includes('AI 编导写脚本'), 'sd old label gone');
has(app, "mat: '工厂 / 门店实拍素材'", 'factory label spaces');
has(app, 'plainEl.placeholder = t.plain', 'sd plain switches by mode');
has(app, '工厂实拍探访', 'factory long placeholder example');
has(app, 'for (var d = 5; d <= 30; d++)', 'sd dur 5-30');
has(app, "'>' + d + 's</option>'", 'sd dur 30s style');
has(app, '语音不可用：本机客户端没有语音识别服务', 'voice unavailable honest');

/* ---- 组A② 视频生成 ---- */
{
  const p = panel('genPanel', 'id="tplPanel"');
  has(p, '<h2 id="genTitle">AI视频生成</h2>', 'gen title');
  ok(!p.includes('未提交') && !p.includes('genPreviewBox') && !p.includes('视频预览'), 'gen badge/preview gone');
  const opts = [...p.matchAll(/<option value="(\d+)"/g)].map(m => m[1]).filter(v => ['5','10','15','30'].includes(v));
  // genDur 四档（res 等其它 select 无数字 value）
  ok(JSON.stringify(opts) === JSON.stringify(['5','10','15','30']), 'gen dur 4档: ' + opts);
  ok(!p.includes('竖屏') && !p.includes('横屏'), 'gen ratio no 竖屏/横屏');
  has(p, 'id="genSubmitBtn" disabled', 'gen submit initially disabled (empty prompt)');
  has(app, "gsb.disabled = !!submitLocks['genSubmitBtn'] || !(($('genPrompt')", 'gen submit disabled logic');
  has(p, '我的生成任务', 'gen task list kept');
}
ok(!html.includes('未提交'), 'all 未提交 badges gone');

/* ---- 组A③ 模板类目映射 ---- */
{
  const ctx = {};
  // templates.js 是 var 声明 + 函数，eval 后取变量
  const get = new Function(tplSrc + '\nreturn {WALL_CATS, WALL, TPLS, WALL_TPLS, wallCatOf};');
  const { WALL_CATS, WALL, TPLS, WALL_TPLS, wallCatOf } = get();
  const want = ['不限类目','通用','服饰鞋包','美妆个护','食品饮料','家居日用','数码家电','母婴玩具','运动户外','汽车用品','珠宝配饰','宠物用品','健康保健','办公文具','农产品','工业品','虚拟服务','本地生活','教育培训','其他'];
  ok(JSON.stringify(WALL_CATS) === JSON.stringify(want), 'cats 20 order: ' + WALL_CATS);
  ok(WALL.length === 131 && TPLS.length === 131 && WALL_TPLS.length === 131, '131 total unchanged');
  const counts = {};
  WALL.forEach(w => { counts[w.cat] = (counts[w.cat] || 0) + 1; });
  const expect = { '通用':19,'服饰鞋包':49,'美妆个护':10,'食品饮料':2,'家居日用':17,'数码家电':7,'母婴玩具':6,'运动户外':4,'汽车用品':6,'珠宝配饰':2,'宠物用品':4,'健康保健':2,'工业品':2,'其他':1 };
  ok(Object.keys(counts).length === Object.keys(expect).length && Object.keys(expect).every(k => counts[k] === expect[k]), 'mapped counts: ' + JSON.stringify(counts));
  // 每条映射都落在 20 类目内；有模板的类目筛选非空
  WALL.forEach(w => ok(want.includes(w.cat), 'cat in 20: ' + w.cat));
  Object.keys(expect).forEach(c => ok(WALL.filter(w => w.cat === c).length === expect[c], 'filter nonempty ' + c));
  ok(wallCatOf('车载汽配') === '汽车用品' && wallCatOf('3C数码') === '数码家电' && wallCatOf('五金工具') === '工业品', 'map spot checks');
  // 5 个原站类目当前无内置模板（不乱映射凑数）
  ['办公文具','农产品','虚拟服务','本地生活','教育培训'].forEach(c => ok(!counts[c], c + ' currently empty in source data'));
  const p = panel('tplPanel', 'id="prodPanel"');
  ok(!p.includes('tplPublishBtn') && !p.includes('加载更多') && !p.includes('tplWallMoreCount'), 'tpl publish/more/count gone');
  has(p, 'id="tplWallMoreWrap"', 'tpl sentinel kept');
  has(app, "bindWallMoreObserver('tpl')", 'tpl observer kept');
  has(app, 'data-wall-mute', 'wall mute btn');
  has(app, "wv.muted = !wv.muted; t.textContent = wv.muted ? '🔇' : '🔊'", 'wall mute toggle only that card');
}

/* ---- 组B④ 商品 ---- */
{
  const p = panel('prodPanel', 'id="framePanel"');
  has(p, '<h2 id="prodTitle">自由结构创作</h2>', 'prod title');
  has(p, 'id="prodBadge">AI 商品生视频<', 'prod badge not duplicate');
  const co = p.match(/<select class="input" id="prodCountry">(.*?)<\/select>/)[1];
  const list = [...co.matchAll(/<option>([^<]+)<\/option>/g)].map(m => m[1]);
  ok(JSON.stringify(list) === JSON.stringify(['中国','美国','英国','加拿大','澳大利亚','日本','韩国','印度尼西亚','泰国','越南','马来西亚','菲律宾','新加坡','印度','巴西','墨西哥','德国','法国','西班牙','意大利','俄罗斯']), 'prod countries 21: ' + list);
  has(p, 'class="fee-box hidden" id="prodFeeBox"', 'prod fee hidden initially');
  has(app, "box.classList.toggle('hidden', !prodState.imgs.length)", 'prod fee toggle by imgs');
  has(p, '浏览全部（共 9 套）›', 'prod browse btn');
  has(p, '爆款组合配方', 'prod recipe subtitle');
  ok(p.indexOf('3. 生成参数') < p.indexOf('id="prodName"') && p.indexOf('id="prodName"') < p.indexOf('id="prodCountry"'), 'prod name/info moved to section3 head');
  ok(p.indexOf('id="prodInfo"') < p.indexOf('id="prodCountry"'), 'prod info in section3');
}

/* ---- 组B⑤ 1:1 ---- */
{
  const p = panel('r11Panel', 'id="r11LineDialog"');
  has(p, '<h2 id="r11Title">视频1:1复刻</h2>', 'r11 title');
  has(p, '点击或拖拽文件到这里', 'r11 drop title');
  has(p, '最大 200MB，时长 5-300秒，最多 1 个文件', 'r11 drop sub');
  has(p, '添加视频', 'r11 add video');
  has(p, 'placeholder="粘贴抖音视频链接或分享口令"', 'r11 link ph');
  has(p, '提示词编辑区', 'r11 prompt divider');
  has(app, "closeBtn.classList.toggle('hidden', !r11.line)", 'r11 dialog X hidden before pick');
  has(app, "if (ev.key === 'Escape' && !r11.line)", 'r11 dialog Esc blocked before pick');
}

/* ---- 组B⑥⑦⑧ 框架/反推/画质 ---- */
{
  const f = panel('framePanel', 'id="enhPanel"');
  has(f, '<h2 id="frameTitle">视频框架复刻</h2>', 'frame title');
  has(f, '视频复刻 / 一键拆解全网爆款视频，AI精准像素级反推分镜与话术，换品生成你的专属带货视频', 'frame subtitle');
  has(f, 'id="frameSubmitBtn" disabled', 'frame submit disabled before dur');
  has(app, "'<b>待匹配</b>", 'frame model 待匹配');
  has(app, "fmf.disabled = true", 'frame model disabled before dur');
  const r = panel('revPanel', 'id="swapPanel"');
  has(r, '爆款视频拆解 / AI 逐帧全参考视觉分析引擎，精准拆解爆款视频的结构与卖点', 'rev subtitle');
  has(r, 'id="revStartBtn" style="min-height:48px;padding:11px 20px" disabled', 'rev start disabled before upload');
  has(r, '预计费用', 'rev start fee wording');
  has(app, "b.disabled = !!submitLocks['revStartBtn'] || !revState.video", 'rev start logic');
  const e = panel('enhPanel', 'id="revPanel"');
  has(e, '批量上传视频，一键提升画质至 1080P', 'enh subtitle');
  has(e, '已选文件 (0/10)', 'enh selected count');
  has(e, 'id="enhClearBtn"', 'enh clear btn');
  has(app, "on('enhClearBtn', function () { enhState.files = []; renderEnhList(); })", 'enh clear real');
  has(e, '暂无待处理视频', 'enh empty');
  has(e, 'id="enhSubmitBtn" style="min-height:48px;padding:11px 20px" disabled', 'enh submit disabled');
  has(app, '预计消耗：¥0.00（本机免费）', 'enh fee line');
}

/* ---- 组C⑨ 三页 ---- */
{
  has(html, '<h2 id="swapTitle">AI无缝替换视频人物', 'swap big title');
  ['swap','wm','sub'].forEach(k => has(html, `id="${k}LinkInput" placeholder="粘贴抖音视频链接或分享口令"`, k + ' ph'));
  ok(!html.includes('也可以直接在下方上传本地'), 'tool extra note gone');
  ok((html.match(/严格保留原视频比例/g) || []).length >= 2, 'wm/sub ratio wording');
  const s = panel('subPanel', 'id="pubtplPanel"');
  has(s, '内嵌字幕、花字与字幕底框', 'sub fee scope');
  has(s, '本机补画不保证无痕', 'sub fee no-trace');
  ok(!s.includes('水印') || s.indexOf('水印') > s.indexOf('我的去字幕任务'), 'sub fee does not talk watermark');
  ok(!s.includes('无损'), 'sub not claim lossless');
  ok((html.match(/<p class="demo-lab">处理后<\/p>/g) || []).length === 2, 'wm/sub demo 处理后 x2');
  has(html, '最多9张', 'swap person 9 kept');
}

/* ---- 组C⑩⑪ 卡片结构真跑 ---- */
{
  const esc = s => String(s ?? '').replace(/[&<>\"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fileUrl = p => 'file:///' + String(p).replace(/\\/g, '/');
  const taskDur = t => t.duration;
  const fmtDateTime = () => '2026-12-19 03:00';
  const fmtDur = d => d + 's';
  const statusLabel = x => ({waiting:'等待中',running:'生成中',done:'已完成',failed:'失败'}[x] || x);
  const selected = {};
  const svgSpeakerMuted = 'MUTED';
  const getModel = () => ({ name: '沧元 Muse Video 2.0' });
  let r11BatchMode = false;
  const mTask = app.match(/function taskItemHtml\(t\) \{[\s\S]*?\n  \}\n  \/\* 完成态缩略图懒加载/);
  ok(mTask, 'taskItemHtml found');
  const taskItemHtml = eval('(' + mTask[0].replace(/\n  \/\* 完成态缩略图懒加载$/, '').replace('function taskItemHtml', 'function') + ')');
  const base = { id:'t1', kind:'r11', name:'不应出现的任务名', model:'沧元 Muse Video 2.0', duration:15.2, ratio:'9:16', quality:'720p', createdAt:1, genMode:'serial' };
  let h = taskItemHtml({ ...base, status:'done', outputPath:'F:\\out.mp4', outputExists:true });
  ok(h.includes('task-thumb-video') && h.includes('autoplay muted'), 'task thumb autoplay muted');
  ok(h.includes('task-chip blue') && h.includes('沧元 Muse Video 2.0'), 'task model blue chip');
  ok(h.includes('>16s<') && h.includes('>9:16<') && h.includes('>720P<') && h.includes('逐段生成'), 'task gray chips ceil dur');
  ok(h.includes('2026-12-19 03:00'), 'task time row');
  ok(!h.includes('不应出现的任务名'), 'task no name title');
  ok(!h.includes('data-task-check'), 'task no checkbox outside batch');
  ok((h.match(/<button/g) || []).length === 4, 'task mute+3 buttons');
  r11BatchMode = true;
  h = taskItemHtml({ ...base, status:'done', outputPath:'F:\\out.mp4', outputExists:true });
  ok(h.includes('data-task-check'), 'task checkbox in batch mode');
  r11BatchMode = false;
  h = taskItemHtml({ ...base, status:'running', outputPath:'', outputExists:false });
  ok(h.includes('生成中…'), 'task running placeholder');
  ok((h.match(/disabled title="视频生成中 · 暂不可删除"/g) || []).length === 3, 'task running 3 disabled');
  h = taskItemHtml({ ...base, status:'failed', failReason:'boom', outputPath:'', outputExists:false });
  ok(h.includes('视频处理: 失败') && h.includes('boom') && h.includes('data-task-detail') && h.includes('data-task-retry'), 'task failed vertical detail/retry');
  h = taskItemHtml({ ...base, status:'waiting', hasRemoteTask:true, outputPath:'', outputExists:false });
  ok(h.includes('data-task-detail') && h.includes('拉取成片'), 'task waiting detail/pull kept');

  const mVm = app.match(/function vmCardHtml\(t\) \{[\s\S]*?\n  \}\n  \/\* 视频管理页画质提升/);
  ok(mVm, 'vmCardHtml found');
  const vmCardHtml = eval('(' + mVm[0].replace(/\n  \/\* 视频管理页画质提升$/, '').replace('function vmCardHtml', 'function') + ')');
  h = vmCardHtml({ ...base, status:'done', outputPath:'F:\\out.mp4', outputExists:true });
  ok(h.includes('>16s<') || h.includes('16s'), 'vm dur ceil');
  ok(h.includes('data-vm-mute="t1" aria-label="静音切换">🔇<'), 'vm mute initial 🔇');
  h = vmCardHtml({ ...base, status:'running', outputPath:'', outputExists:false });
  ok(h.includes('生成中…'), 'vm running placeholder');
  ok((h.match(/disabled title="视频生成中 · 暂不可删除"/g) || []).length === 3, 'vm running 3 disabled');
  h = vmCardHtml({ ...base, status:'failed', failReason:'boom', outputPath:'', outputExists:false });
  ok(h.includes('视频处理: 失败') && h.includes('boom'), 'vm failed wording');
  ok(!h.includes('算力已退还'), 'vm failed no refund copy');
  // wall card mute default
  const TPLS = [];
  const mWall = app.match(/function wallCardHtml\(w\) \{[\s\S]*?\n  \}/);
  const wallCardHtml = eval('(' + mWall[0].replace('function wallCardHtml', 'function') + ')');
  h = wallCardHtml({ tpl:1, cat:'服饰鞋包', dur:15, img:'a.jpg', prod:'b.jpg', video:'v.mp4' });
  ok(h.includes('data-wall-mute') && h.includes('>🔊</button>') && h.includes('服饰鞋包'), 'wall card mute default + cat label');
}
{
  const v = panel('vmPanel', 'id="tplDialog"');
  ok(v.indexOf('id="vmSelectAll"') < v.indexOf('id="vmSearch"'), 'vm select-all in title row');
  has(v, 'class="btn vm-batch-dl"', 'vm batch dl blue class');
  has(v, 'class="btn vm-batch-del"', 'vm batch del pink class');
  has(css, '.vm-batch-dl{background:var(--blue)', 'vm batch dl blue css');
  has(css, '.vm-batch-del{background:#fde8ef', 'vm batch del pink css');
  has(html, '—— 到底啦 ——', 'task list end');
  ok((html.match(/—— 到底啦 ——/g) || []).length >= 8, 'end line on side lists');
  // r11 refresh: intro card one + task card one, no standalone third
  ok((html.match(/id="r11Refresh/g) || []).length === 2, 'r11 refresh x2 (intro/task)');
  has(app, "introCard.style.display = r11Tasks.length ? 'none' : ''", 'r11 intro hidden when tasks');
}

/* ---- 组C⑫ 兑换 + 侧栏/顶栏 ---- */
has(html, 'href="https://ai.cangyuansuanli.cn" target="_blank"', 'cangyuan recharge link');
has(html, 'href="https://api.manxiaobai.online" target="_blank"', 'manxiaobai recharge link');
has(html, 'href="https://www.zzai.app/?s=Bcab" target="_blank"', 'zzai recharge link kept');
has(css, '.side{width:220px', 'side 220');
has(html, '<span class="topbar-brand">AI 批量复刻</span>', 'topbar brand');
has(css, '.topbar-brand{', 'topbar brand css');
has(css, '.task-item{display:flex;flex-direction:column', 'task vertical css');
has(css, '.task-item .task-thumb{width:100%;aspect-ratio:9/16', 'task thumb full width 9:16');
ok(!html.includes('服务条款') && !html.includes('隐私政策'), 'no fake terms/privacy links');

console.log('v7157-orig-pages: ' + n + ' assertions passed');

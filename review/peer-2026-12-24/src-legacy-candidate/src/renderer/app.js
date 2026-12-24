/* AI 批量复刻 — 桌面客户端渲染进程
 * 布局同步网页版 2026-12-14~17：超级编导首页、角色替换/去水印/去字幕、
 * 131 条模板；生成线路同步主力模型：沧元 omni/Mini、漫小白 Mini/Kling、
 * 沧元 Muse Video 2.0 ¥1.80/30秒直出主力，并保留 zzai 与旧沧元线（旧 Muse 线已下线）。沧元/漫小白按分组分别保存 key。
 * zzai 线路费用走 /estimate；外部主力线按段价/秒价本地精确计算。
 * 去水印/去字幕为本机逐帧检测+补画，不用模糊遮盖，也不保证复杂画面无痕。
 */
(function () {
  'use strict';
  /* ================= 状态 ================= */
  var tasks = [];
  var settings = {};
  var MODELS = []; // 主进程下发的 zzai + 沧元 + 漫小白模型
  var view = 'home';
  var userNavigated = false; // 启动期用户已点过侧栏导航：init 末尾不再强行跳回首页
  var selected = {};
  /* 平台总余额状态（v7.13.9）：三家各一份，balance 为人民币元或 null；
     stale=刷新失败保留的上次成功数字（界面明示是上次的），invalid=令牌
     失效或用户ID不对，note=失败真实原因。 */
  var accountBalances = {
    zzai: { balance: null, used: null, stale: false, invalid: false, note: '未填令牌' },
    cangyuan: { balance: null, used: null, stale: false, invalid: false, note: '未填令牌' },
    manxiaobai: { balance: null, used: null, stale: false, invalid: false, note: '未填令牌' }
  };
  var balanceLoading = false;
  var balanceRefreshSeq = 0; // 保存/清除令牌时递增，丢弃在途的旧刷新结果

  /* 各页的模型/分辨率/比例（默认值与网页版 modSel/modRes/modRatio 一致，
     只是模型键换成客户端的 key）。N-T2（2026-12-09）：模板默认模型改成
     MiniMax-std（minimax-h3-ow-r2v），与原站模板默认 MiniMax H3 稳定③对齐；
     30/25 秒模板 MiniMax 不支持，打开详情时 openTplDetail 的 R-T4 过滤会
     自动切到第一个适配的模型（Seedance 2.5），不用在这里特殊处理。 */
  var modSel = { gen: 'cangyuan-muse2', // 与网页版一致：视频生成默认沧元 Muse Video 2.0 ¥0.06/秒
     wall: 'manxiaobai-kling', prod: 'manxiaobai-kling', frame: 'cangyuan-omni', rev: 'seedance-2.5', sd: 'cangyuan-muse2' }; // 超级编导默认沧元 Muse Video 2.0（30秒直出主力）
  var modRes = { gen: '720P', wall: '720P', prod: '720P', frame: '720P', rev: '720P', sd: '720P' };
  var modRatio = { gen: '9:16', wall: '9:16', prod: '9:16', frame: '9:16', rev: '9:16', sd: '9:16' };
  var modelCtx = 'gen';

  var selectedModelKey = 'wan-3.0'; // 默认 Wan 3.0（1:1 复刻首选）

  /* 超级编导 / 视频生成页素材（均为本机文件对象，带真实 path） */
  var sdState = { mode: 'prod', lenMode: 'short', imgs: [], audio: null, person: null, scene: null };
  var genRefs = []; // [{path,name}]

  /* 模板页 */
  var wallCat = '不限类目', tplWallCat = '不限类目';
  var userTpls = []; // 本机发布的模板（存在内存里，随客户端保存到任务目录？不，本机只放内存——见发布模板说明）
  var tdTplId = null, tdAct = null;
  /* 模板收藏（localStorage 持久化，key ai-fuke-favs-v1，值 {tplId:true}） */
  var favTpls = {};
  try { favTpls = JSON.parse(localStorage.getItem('ai-fuke-favs-v1') || '{}') || {}; } catch (e) { favTpls = {}; }
  function saveFavs() { try { localStorage.setItem('ai-fuke-favs-v1', JSON.stringify(favTpls)); } catch (e) {} }
  /* 模板详情模型弹窗的时长过滤：打开详情时按模板时长只列能做的模型 */
  var modelFilterDur = null;
  /* 发布模板时上传的封面文件（无上传时按类目取默认图） */
  var pubCoverFile = null;

  /* 商品页 */
  /* 商品生视频 · 自由结构创作（2026-12-18 同步原站改版，与网页版一致）：
     一键套用配方（9 套）/ 自由搭配结构（60 种）共用已选结构（最多 12 个），
     时长 5–30 秒滑杆。旧版 13 种视频类型下拉（PROD_STRUCTS）已去掉。 */
  var PROD_RECIPES=[
  {name:'经典痛点带货',structs:['痛点暴击开场','核心功能一键演示','使用前后直观对比','真诚口播行动号召']},
  {name:'ASMR沉浸开箱',structs:['沉浸式ASMR开箱','核心材质微距特写','细节工艺放大解析','场景回归产品定格']},
  {name:'硬核实测暴击',structs:['悬念提问钩子','同类产品横向PK','极端耐造耐用实测','痛点解决反差定格']},
  {name:'欧美UGC真人种草',structs:['闺蜜好友种草对话','居家日常痛点还原','多场景一物多用','情绪价值幸福收尾']},
  {name:'高燃视觉卡点',structs:['极简颜值特写暴击','360°外观全景展示','高燃节奏卡点混剪','场景回归产品定格']},
  {name:'口碑反转种草',structs:['避坑反套路预警','无滤镜放大镜验货','家人室友抢着用剧情','清单式三大亮点复盘']},
  {name:'外星人科普带货',structs:['宇宙飞船光速穿越','外星科学家登场介绍','地球人类家居痛点','外星黑科技产品亮相','地球vs外星文明对比','宇宙级种草号召收尾']},
  {name:'古装短剧反转带货',structs:['古装客栈江湖开场','侠客/娘娘痛点登场','现代好物穿越亮相','古人惊叹试用反差','江湖口碑疯传剧情','古今同框种草收尾']},
  {name:'神曲改编反差带货',structs:['Honey反差开嗓钩子','主歌情歌式魔性嗨唱','捂耳机陶醉搭档伴舞','捧品推近唱出核心卖点','红布转场土潮音响副歌','卡点闪切源头工厂背书','贴脸特写唱出质感与心情','红旗全景领唱与全员齐喊']}
  ];
  var PROD_STRUCT60=['痛点暴击开场','悬念提问钩子','沉浸式ASMR开箱','极简颜值特写暴击','避坑反套路预警','闺蜜好友种草对话','街头随机采访开场','价格反差锚点开场','名人同款背书开场','实验室权威数据开场','一秒变装/变脸转场','失败翻车喜剧开场','居家日常痛点还原','厨房手忙脚乱实录','通勤出门匆忙实录','带娃/养宠真实日常','换季收纳大作战','宿舍/租房小空间痛点','熬夜加班状态特写','户外出行场景痛点','旅行行李整理痛点','车内空间使用痛点','核心功能一键演示','核心材质微距特写','细节工艺放大解析','同类产品横向PK','极端耐造耐用实测','无滤镜放大镜验货','成分/原料可视化解析','使用步骤傻瓜教学','多场景一物多用','拆解内部结构展示','360°外观全景展示','防水防污实测演示','承重/容量极限实测','静音/降噪实测对比','续航/效率数据实测','智能感应功能演示','家人室友抢着用剧情','萌宠互动出镜带货','亲子温馨使用日常','情侣互相种草对话','同事办公室安利剧情','邻里口碑传播剧情','使用前后直观对比','痛点解决反差定格','高燃节奏卡点混剪','情绪价值幸福收尾','清单式三大亮点复盘','真诚口播行动号召','限时福利紧迫收尾','场景回归产品定格','用户好评弹幕刷屏','回购囤货展示收尾','送礼场景温馨收尾','四季通用场景收尾','品牌logo记忆收尾','评论区互动引导收尾','对比旧款升级收尾','全家福产品矩阵收尾'];
  var PROD_MAX_STRUCT = 12;
  var prodState = { mode: 'recipe', lenMode: 'short', recipe: 0, structs: PROD_RECIPES[0].structs.slice(), dur: 5, imgs: [], personImg: null, sceneImg: null };
  var prodDraft = [];

  /* 框架页 */
  var frameState = { lenMode: 'short', video: null, videoName: '', duration: null, sizeMB: null, link: '', imgs: [], personImg: null, probing: false };

  /* 1:1 页：开关默认值照原站 remake2.html（商品/角色/场景/音色保持不变，
     字幕/水印 AI 去除，背景音乐保持不变）；生成数量固定 1（原站固定 1 条禁用，
     R-04，2026-12-09）。 */
  var r11 = { line: null, res: '720P', ratio: '9:16', count: 1, genMode: 'serial', video: null, videoName: '', sizeMB: null, duration: null, link: '', probing: false, set: { product: 'keep', person: 'keep', scene: 'keep', voice: 'keep', dialogue: 'keep', subtitle: 'remove', watermark: 'remove', bgm: 'keep' }, ups: { product: [], person: [], scene: [] }, dialogueNew: '' }; /* v7.10：商品/角色/场景图都是数组（多张），三类合计 ≤9 张配额 */
  /* 探查序号：上传开始 +1，probe/兜底返回后只认当前序号，防止用户快速换
     视频时旧的 probe 回来把 probing 误清、或把旧时长写到新视频上 */
  var r11ProbeSeq = 0, frameProbeSeq = 0;
  /* 模板详情演示视频是否加载失败（加载失败时只显示封面图，不再反复 play） */
  var tdVideoFailed = false;
  /* 演示视频控制栏自动隐藏的定时器 */
  var tdCtlTimer = null;
  var tempLine = 1;
  /* 与网页版对齐（2026-12-18）：1:1 只留四条，编号/模型/价格与网页版一致。
     线路一 omni、线路二 Muse Video 2.0、线路三 zzai Wan 3.0（效果最好、贵）、
     线路四 沧元 Mini。漫小白 Mini/MiniMax/旧 HappyWan 不再进 1:1（模型注册表保留，
     其他页/旧任务仍可用）。 */
  /* 与网页版一致：弹窗顺序一、二、四、三（便宜线在前，Wan 贵线最后） */
  var R11_LINE_ORDER = [1, 2, 6, 5, 4, 3];
  var R11_LINES = { 1: { name: '线路一 · 沧元 omni', unitLabel: '¥1.00/15秒段（参考15秒一段，提交参数duration=10）', res: ['720P'], def: '720P', modelKey: 'cangyuan-omni' }, 2: { name: '线路二 · 沧元 Muse Video 2.0', unitLabel: '¥0.06/秒按时长计价（30秒 ¥1.80、31秒 ¥1.86）', res: ['720P'], def: '720P', modelKey: 'cangyuan-muse2' }, 3: { name: '线路三 · zzai Wan 3.0', res: ['480P', '720P', '1080P'], def: '720P', modelKey: 'wan-3.0' }, 4: { name: '线路四 · 沧元 Mini', unitLabel: '¥2.90/约15秒段', res: ['720P'], def: '720P', modelKey: 'cangyuan-mini' }, 5: { name: '线路五 · zzai 角色替换极速版', unitLabel: '¥0.03/秒 · 只换人不换产品', res: ['768P'], def: '768P', modelKey: 'zzai-charswap' }, 6: { name: '线路六 · 86318 HappyWan', unitLabel: '¥3.25/40秒段 · 480P长段直出', res: ['480P'], def: '480P', modelKey: 'liangzi-happywan' } };
  /* 当前 1:1 线路跑的模型（线路 1–3 是 Wan 3.0，线路 4 是 MiniMax H3 稳定③）：
     预估、提交、人物支持判断都按它走，不要再写死 'wan-3.0'。 */
  function r11LineModelKey() { var L = R11_LINES[r11.line || 1]; return (L && L.modelKey) || 'wan-3.0'; }
  function r11LineModel() { return getModel(r11LineModelKey()); }
  /* v7.10 多图：商品/角色可多张上传（逐张删），三类合计 ≤9 张（原站 9图配额）。
     实际带图上限按线路：沧元 HappyWan 参考图上限 50，9 张全带；其他线路
     每段图片数组上限 9，还要带本段首帧/连续帧/场景锚点，替换图最多带
     6 张，超出按 商品→角色→场景 顺序截取并提示（提示词编号只编实际带
     的图，与流水线提交顺序一致）。 */
  function r11UpList(key) { return Array.isArray(r11.ups[key]) ? r11.ups[key] : (r11.ups[key] ? [r11.ups[key]] : []); }
  function r11TotalUpImgs() { return r11UpList('product').length + r11UpList('person').length + r11UpList('scene').length; }
  function r11ImgCap() { var m = r11LineModel(); if (m.provider && m.provider !== 'zzai') return Math.min(9, m.maxImages || 9); return 6; }
  function r11EffectiveUps() {
    var cap = r11ImgCap(), left = cap, out = { product: [], person: [], scene: [], truncated: 0 };
    ['product', 'person', 'scene'].forEach(function (key) {
      var list = (r11.set[key] === 'upload') ? r11UpList(key) : [];
      var take = list.slice(0, Math.max(0, left));
      out[key] = take; out.truncated += list.length - take.length; left -= take.length;
    });
    return out;
  }
  var R11_SET_LABEL = { product: '商品', person: '角色', scene: '场景', voice: '音色', dialogue: '对白台词', subtitle: '字幕', watermark: '水印', bgm: '背景音乐' };
  var R11_KEYS = ['product', 'person', 'scene', 'voice', 'subtitle', 'watermark', 'bgm', 'dialogue'];
  var R11_LINE_META = {
    1: { price: '¥1.00/15秒段（参考15秒一段，提交参数duration=10）（费用 = 段数 × ¥1.00 × 数量，精确到分；提交预扣、失败退款）', params: '5-300秒（参考15秒一段、提交参数duration=10，长视频分段生成拼接），720P，支持人脸，真人脸可能被审核拦截', stars: '★★★★☆', pro: '模型：沧元 omni。复刻主力，换人物换产品已实测；需填沧元传统 VIDEO 分组 key' },
    2: { price: '¥0.06/秒（30秒 ¥1.80；费用 = 时长 × ¥0.06 × 数量，31秒 ¥1.86，精确到分；提交预扣、失败退款）', params: '5-300秒（30秒一段，≤30 秒整段直出），720P，支持人脸', stars: '★★★★☆', pro: '模型：沧元 Muse Video 2.0。30秒整段直出，人物产品全换、字幕干净；需填沧元传统 VIDEO 分组 key' },
    4: { price: '¥2.90/约15秒段（费用 = 段数 × ¥2.90 × 数量，精确到分；提交预扣、失败退款）', params: '5-300秒（约15秒一段，长视频分段生成拼接），720P，支持人脸', stars: '★★★★☆', pro: '模型：沧元 Mini（seedance-2.0-mini）。补段线，便宜线漏换时补一段更稳；需填沧元传统 VIDEO 分组 key' },
    5: { price: '¥0.03/秒（15秒 ¥0.45、30秒两段 ¥0.90，精确到分；提交预扣、失败退款）', params: '5-300秒（15秒一段分段拼接），768P，1张人物图+源视频，只换人不换产品，保留动作/镜头/音轨', stars: '★★★★☆', pro: '模型：zzai 角色替换极速版。纯换人最便宜已实测；不换产品，要换产品选其他线路。需填 zzai key' },
    6: { price: '¥3.25/40秒段（费用 = 段数 × ¥3.25 × 数量，40秒整段直出、长视频40秒一段分段拼接，精确到分；提交预扣、失败退款以平台账单为准）', params: '5-300秒（40秒一段），480P，支持人脸；出片慢（实测约25分钟）', stars: '★★★★☆', pro: '模型：86318 HappyWan（cc-happywan-t-480-720）。40秒长段换人物换产品、字幕逐字正确已实测；480P低清，顶部标题可能漏换。需填 86318 key' },
    3: { price: '按秒：480P ¥0.182/秒 · 720P ¥0.364/秒 · 1080P ¥0.812/秒；带参考视频双倍（480P ¥0.364/秒 · 720P ¥0.728/秒 · 1080P ¥1.624/秒）', params: '5-300秒，480P / 720P / 1080P 可选，支持人脸', stars: '★★★★★', pro: '模型：zzai Wan 3.0。效果最好，价格最贵；分辨率可灵活切换，480P 最便宜。需填 zzai key' }
  };

  /* 画质提升页 */
  var enhState = { files: [] }; // [{path,name,size,duration,targetRes,fps}]

  /* 视频反推页 */
  var revState = { video: null, videoName: '', duration: null, sizeMB: null, useProd: false, imgs: [] };
  /* v7.15.37 占位缩略图内联 SVG（原占位 jpg 不在包内裂图）；加载失败隐藏 img 不裂图 */
  var THUMB_PLACEHOLDER = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='270' height='480'%3E%3Crect width='270' height='480' fill='%232a2f3a'/%3E%3Ctext x='135' y='245' fill='%238a93a6' font-size='20' text-anchor='middle'%3E暂无预览%3C/text%3E%3C/svg%3E";
  /* v7.15.36 视频编辑/延长（原站2026-12-24改版同步客户端） */
  var editState = { video: null, videoName: '', duration: null, imgs: [] };
  var extState = { video: null, videoName: '', duration: null, imgs: [] };
  function lineCostYuan(modelKey, dur) {
    /* 与主进程 models.planExternalSegments 同口径：总长向上取整
       ceil（15.2秒按16秒计），不用 round 少报费用。 */
    dur = Math.max(1, Math.ceil(Number(dur) || 0));
    if (modelKey === 'cangyuan-omni') return Math.ceil(dur / 15) * 1.00;
    if (modelKey === 'cangyuan-muse2') return Math.round(dur * 0.06 * 100) / 100;
    if (modelKey === 'cangyuan-mini') return Math.ceil(dur / 15) * 2.90;
    if (modelKey === 'liangzi-happywan') return Math.ceil(dur / 40) * 3.25;
    return null;
  }
  function lineQuality(modelKey) { return modelKey === 'liangzi-happywan' ? '480p' : '720p'; }
  function renderEditFee() {
    var el = $('editFeeText'); if (!el) return;
    if (!editState.duration) { el.textContent = '上传视频后按线路单价计算'; return; }
    var c = lineCostYuan(($('editLine') || {}).value, editState.duration);
    el.textContent = Math.round(editState.duration) + ' 秒 · 预计 ' + money(c) + '（自动分段拼接）';
  }
  function renderExtFee() {
    var el = $('extFeeText'); if (!el) return;
    var d = parseInt(($('extDur') || {}).value, 10) || 40;
    var v = $('extDurVal'); if (v) v.textContent = d + 's';
    var c = lineCostYuan(($('extLine') || {}).value, d);
    el.textContent = '延长 ' + d + ' 秒 · 预计 ' + money(c) + '（自动分段拼接）';
  }
  var toolState = {
    swap: { video: null, person: null, persons: [], probing: false },
    wm: { video: null, probing: false },
    sub: { video: null, probing: false }
  };


  /* ================= 工具 ================= */
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  /* toast 用 popover="manual"（见 index.html #toast）：<dialog> 的 showModal 会把
     弹窗放进浏览器顶层，普通 fixed 元素永远被盖住，v7.2 里模板弹窗开着时所有
     校验提示都看不见。popover 也进顶层，先 showPopover 再加 .show（淡入），
     隐藏时先去 .show 淡出 260ms 再 hidePopover。
     v7.6 顶层顺序（Chrome 156 实测，最小复现确认）：modal <dialog> 永远盖在
     popover 之上，后 showPopover 也盖不过去——v7.3 注释“后调用的在上”只对
     非 modal 成立。所以弹窗开着时把 toast 移进该 dialog 里当普通 fixed 元素
     （先去掉 popover 属性，否则 UA 样式会把它 display:none），它随 dialog
     一起画在顶层、落在 dialog 内容之上；没弹窗时放回 body 走 popover。
     每次 toast() 都先 hidePopover（已打开时 showPopover 是空操作，旧位置
     会被后开的 dialog 盖住），再按上面规则重挂。 */
  function toast(msg) {
    var t = $('toast'); if (!t) return;
    t.textContent = msg;
    clearTimeout(toast._hideTimer);
    clearTimeout(toast._popTimer);
    try { if (t.matches(':popover-open')) t.hidePopover(); } catch (e) {}
    var dlgs = document.querySelectorAll('dialog[open]');
    var dlg = dlgs.length ? dlgs[dlgs.length - 1] : null;
    if (dlg) {
      if (t.getAttribute('popover') !== null) t.removeAttribute('popover');
      if (t.parentNode !== dlg) dlg.appendChild(t);
    } else {
      if (t.getAttribute('popover') === null) t.setAttribute('popover', 'manual');
      if (t.parentNode !== document.body) document.body.appendChild(t);
      try { if (t.showPopover) t.showPopover(); } catch (e) {}
    }
    void t.offsetWidth;
    t.classList.add('show');
    toast._hideTimer = setTimeout(function () {
      t.classList.remove('show');
      toast._popTimer = setTimeout(function () {
        try { if (t.hidePopover && t.matches(':popover-open')) t.hidePopover(); } catch (e) {}
      }, 260);
    }, 2800);
  }
  function money(n) { return '¥' + (Math.round(n * 100) / 100).toFixed(2); }
  /* 主题切换（与网页版一致）：左下角小圆按钮，默认白色/浅色，按一下变深色，
     再按回浅色，记住选择（localStorage ai-fuke-theme-v1）。 */
  var THEME_KEY = 'ai-fuke-theme-v1';
  function effectiveTheme() { var a = document.documentElement.getAttribute('data-theme'); if (a === 'dark' || a === 'light') return a; return 'light'; }
  function renderThemeBtn() {
    var dark = effectiveTheme() === 'dark'; var b = $('themeBtn'); if (!b) return;
    b.innerHTML = dark
      ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M19.1 4.9l-1.7 1.7M6.6 17.4l-1.7 1.7"/></svg>'
      : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11z"/></svg>';
    b.title = dark ? '当前深色，点此切浅色' : '当前浅色，点此切深色';
    b.setAttribute('aria-label', b.title);
  }
  (function () {
    try { var saved = localStorage.getItem(THEME_KEY); if (saved === 'dark' || saved === 'light') document.documentElement.setAttribute('data-theme', saved); } catch (e) {}
    var b = $('themeBtn'); if (!b) return; renderThemeBtn();
    b.addEventListener('click', function () {
      var next = effectiveTheme() === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
      renderThemeBtn(); toast(next === 'dark' ? '已切深色主题' : '已切浅色主题');
    });
  })();
  /* 防连点：提交按钮在建任务请求往返期间禁用，建完再恢复。之前没有这道
     锁，连点一次提交会调两次 createTasks、建出两个同名同长的任务，视频
     管理页看起来就是两张重复卡片。 */
  /* 提交锁登记表：费用/状态重渲染会重写按钮 disabled（prod/r11/tool），
     只靠 b.disabled 会被重渲染冲掉、连点重复提交；登记表是锁的真源，
     各 render 函数置 disabled 时必须叠加 submitLocks[id]。 */
  var submitLocks = {};
  function lockBtn(id) { var b = $(id); if (!b || b.disabled || submitLocks[id]) return false; submitLocks[id] = true; b.disabled = true; return true; }
  /* 每次提交意图一个幂等键：主进程按它去重，重复调用回放已建任务 */
  function newClientRequestId() { return 'cr-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }
  function unlockBtn(id) { delete submitLocks[id]; var b = $(id); if (b) b.disabled = false; }
  /* 让出一个事件循环，好让按钮先画出“拆解重写中…”这类步骤文字再继续 */
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  /* 任务真实时长：任务对象上从来没有 duration 字段（这就是视频管理页全
     显示“0 秒”的根因：渲染层取了不存在的 t.duration），真实时长在
     sourceDuration（对标/生成时长；框架页是 effDuration 压缩后时长），
     成片生成后以 finalDuration（成片实测时长）为准。 */
  function taskDur(t) {
    var d = (t && (t.finalDuration || t.effDuration || t.sourceDuration)) || 0;
    return (isFinite(d) && d > 0) ? d : null;
  }
  function fmtDateTime(s) {
    if (!s) return '';
    var d = new Date(s);
    if (isNaN(d.getTime())) return String(s);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function fmtDur(sec) {
    if (sec === null || sec === undefined || !isFinite(sec)) return '';
    sec = Math.round(sec);
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), ss = sec % 60;
    function pp(n) { return (n < 10 ? '0' : '') + n; }
    if (h > 0) return h + '小时' + pp(m) + '分' + pp(ss) + '秒';
    if (m > 0) return m + '分' + pp(ss) + '秒';
    return ss + '秒';
  }
  /* 计费时长显示（live 原站同款）：“6 秒（原 5.04 秒）”——时长向上取整计费，
     括号里是原片实测时长。 */
  function fmtDurBilled(x) {
    var v = Number(x);
    if (!isFinite(v) || v <= 0) return '';
    return Math.ceil(v) + ' 秒（原 ' + v + ' 秒）';
  }
  function statusLabel(s) { return { waiting: '等待中', running: '生成中', done: '已完成', failed: '失败', redo: '待重做' }[s] || s; }
  function statusClass(s) { return { waiting: 'b-wait', running: 'b-run', done: 'b-done', failed: 'b-fail', redo: 'b-redo' }[s] || 'b-wait'; }
  /* 成片路径常含中文/空格/#/%（任务名拼进文件名）：逐段编码，否则 # 后面被当
     fragment 截断、% 被当转义，<video> 加载失败只剩黑屏。盘符冒号保留。 */
  function fileUrl(p) {
    var parts = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').split('/');
    return 'file:///' + parts.map(function (seg, i) {
      return (i === 0 && /^[A-Za-z]:$/.test(seg)) ? seg : encodeURIComponent(seg);
    }).join('/');
  }
  function getModel(key) {
    for (var i = 0; i < MODELS.length; i++) if (MODELS[i].key === key) return MODELS[i];
    return { key: 'wan-3.0', name: 'Wan 3.0', modelId: 'wan-3.0-r2v', rank: 3, rankLabel: '真实度第 3 · 1:1 复刻首选', secondsMin: 2, secondsMax: 30, secondsOptions: [5, 10, 15, 20, 25, 30], resolutions: ['480P', '720P', '1080P'], billing: '按秒', priceRange: '按秒：480P ¥0.182/秒 · 720P ¥0.364/秒 · 1080P ¥0.812/秒；带参考视频双倍', face: '实测可出片：人像参考图不拒收，首帧人脸锁定（2026-12-06 真 key 实测）', supportsFace: true, isDefault11: true };
  }
  function modelHas768(m) { return (m.resolutions || []).indexOf('768P') >= 0; }
  function modelEndpoint(m) {
    if (m.provider === 'manxiaobai') return 'POST /v1/videos/requests/{request_id}';
    if (m.provider === 'cangyuan') return 'POST /v1/videos';
    return m.api === 'new' ? 'POST /v1/videos' : 'POST /v1/video/generations';
  }
  /* 该模型是否支持人脸：只读模型记录的 supportsFace 布尔字段（主进程按
     2026-12-06 真 key 实测逐条记录，见 models.js）；false/缺失 = 不支持，
     界面不显示人物设定图入口。不要在这里硬编码“全部支持”。 */
  function modelSupportsFace(m) { return !!(m && m.supportsFace === true); }
  function providerLabel(provider) { return { zzai: 'zzai', cangyuan: '沧元', manxiaobai: '漫小白', liangzi86318: '86318量子跃迁' }[provider] || provider || 'zzai'; }
  function isExternalModel(m) { return !!(m && m.provider && (m.provider !== 'zzai' || m.segmented)); }
  function modelPurposeForCtx(ctx) {
    return { gen: 'generation', wall: 'template', prod: 'product', frame: 'replication', rev: 'generation', sd: 'generation' }[ctx] || 'generation';
  }
  function modelSupportsPurpose(m, purpose) {
    return !m || !Array.isArray(m.purposes) || m.purposes.indexOf(purpose) >= 0;
  }
  function externalPlan(m, durationSec) {
    if (!isExternalModel(m)) return null;
    var duration = Number(durationSec);
    if (!isFinite(duration) || duration <= 0) return null;
    var cap = m.segmentSeconds || m.secondsMax || 15;
    var total = Math.max(1, Math.ceil(duration));
    /* 与主进程 models.planExternalSegments 同口径：总长在单段上限
       secondsMax 内就一段直出（如段长规划15但上限30的30秒一条），
       不按 cap 切两段多报一倍。 */
    var count = (!m.fixedSeconds && m.secondsMax && total <= m.secondsMax)
      ? 1 : Math.max(1, Math.ceil(total / cap));
    var segs;
    if (m.fixedSeconds) {
      segs = [];
      for (var i = 0; i < count; i++) segs.push(m.fixedSeconds);
    } else {
      var base = Math.floor(total / count), extra = total - base * count;
      segs = [];
      for (var j = 0; j < count; j++) segs.push(base + (j < extra ? 1 : 0));
    }
    /* 极短时长按模型最低提交秒数计费（Muse Video 2.0 最低 4 秒、
       漫小白 Mini 最低 5 秒）：2 秒目标实际按 4 秒提交扣费，
       费用不能按 2 秒算。与主进程 models.planExternalSegments 同口径。 */
    var minSec = m.fixedSeconds || m.secondsMin || 1;
    var submitted = segs.reduce(function (a, b) { return a + Math.max(b, minSec); }, 0);
    var cost = m.billingType === 'perSecond'
      ? Math.round(submitted * (m.pricePerSecond || 0) * 100) / 100
      : Math.round(count * (m.unitPrice || 0) * 100) / 100;
    return { target: total, count: count, segmentSeconds: segs, submittedSeconds: submitted, cost: cost };
  }
  /* omni 报价口径（2026-12-23实测更新）：¥1.00/15秒段，费用=ceil(时长/15)*¥1.00（30秒=¥2.00）；
     参考视频15秒一段、提交参数duration=10，实测完整输出15.04秒含尾段。不依赖模型注册表段长，
     角色替换与1:1线路一同口径、实时重算。Mini约15秒段保留。真人脸素材可能被审核拦截。 */
  function omniQuote(durationSec) { var d = Number(durationSec); if (!isFinite(d) || d <= 0) return null; var count = Math.max(1, Math.ceil(Math.ceil(d) / 15)); return { count: count, cost: count * 1.00 }; }
  /* 长视频（46–165秒）分段计划：外部线走 externalPlan（现有分段执行路径），
     zzai线按单段上限切段逐段预估；提交带 lenMode/targetSeconds/segments，
     不登记死任务——建任务失败如实报错（zzai生成类后端分段为后端缺口，见长视频说明）。 */
  function longSegPlan(m, durationSec) {
    var ext = externalPlan(m, durationSec);
    if (ext) return ext;
    var total = Math.max(1, Math.ceil(Number(durationSec) || 0));
    var cap = m.secondsAllowed ? 15 : (m.secondsMax || 30);
    var count = Math.max(1, Math.ceil(total / cap));
    var base = Math.floor(total / count), extra = total - base * count, segs = [];
    for (var i = 0; i < count; i++) segs.push(base + (i < extra ? 1 : 0));
    if (m.secondsAllowed) { segs = []; var rem = total; while (rem > 15) { segs.push(15); rem -= 15; } if (rem > 0) segs.push(rem <= 5 ? 5 : (rem <= 10 ? 10 : 15)); count = segs.length; }
    return { target: total, count: count, segmentSeconds: segs, submittedSeconds: segs.reduce(function (a, b) { return a + b; }, 0), cost: null };
  }
  function longFeeEst(ctx, m, durationSec, res, ratio) {
    var plan = longSegPlan(m, durationSec);
    if (plan.cost !== null && plan.cost !== undefined) return { state: 'ok', amount: plan.cost, plan: plan };
    var byLen = {}; plan.segmentSeconds.forEach(function (x) { byLen[x] = (byLen[x] || 0) + 1; });
    var total = 0, pending = false, failed = false, noKey = false;
    Object.keys(byLen).forEach(function (len) {
      var e = requestUnitEst(ctx, { modelKey: m.key, seconds: Number(len), res: res, ratio: ratio, prompt: estPromptFor(ctx, { dur: Number(len) }) });
      if (e.state === 'ok') total += e.amount * byLen[len];
      else if (e.state === 'pending') pending = true;
      else { failed = true; if (e.noKey) noKey = true; }
    });
    if (pending) return { state: 'pending', amount: null, plan: plan };
    if (failed) return { state: 'failed', amount: null, plan: plan, noKey: noKey };
    return { state: 'ok', amount: Math.round(total * 100) / 100, plan: plan };
  }
  function longNoteText(m, dur, feeAmount) {
    var plan = longSegPlan(m, dur);
    var txt = '长视频 ' + dur + ' 秒：按 ' + m.name + ' 单段上限分 ' + plan.count + ' 段（' + plan.segmentSeconds.join('+') + ' 秒）生成后拼接，不是单模型一次直出；画质默认480P、比例9:16、素材剩9图0视1音、支持人脸（以模型为准）。';
    if (feeAmount !== null && feeAmount !== undefined) {
      txt += '延长费人民币明示：' + dur + ' 秒预计 ¥' + Number(feeAmount).toFixed(2);
      var baseFee = null;
      var bp = longSegPlan(m, 30);
      if (bp.cost !== null && bp.cost !== undefined) baseFee = bp.cost;
      if (baseFee !== null && dur > 30) txt += '（比30秒 ¥' + baseFee.toFixed(2) + ' 多 ¥' + Math.max(0, feeAmount - baseFee).toFixed(2) + '）';
      txt += '，提交预扣、失败退款以平台账单为准。';
    } else txt += '延长费按所选模型人民币实价×时长/段数计算，预估出来后明示金额。';
    if (!isExternalModel(m)) txt += '注：zzai线长视频按段预估，提交走分段路径；若后端未接通会当场报错、不登记死任务。';
    return txt;
  }
  function providerKeyInfo(provider, group) {
    var map = {
      'cangyuan:video': 'cangyuanVideo', 'cangyuan:smart': 'cangyuanSmart',
      'manxiaobai:seedance': 'manxiaobaiSeedance', 'manxiaobai:video': 'manxiaobaiVideo', 'liangzi86318:default': 'liangzi86318'
    };
    var info = settings.providerKeys && settings.providerKeys[map[provider + ':' + group]];
    if (info) return info;
    if (provider === 'cangyuan' && group === 'video') return { has: !!settings.hasCangyuanKey, masked: settings.maskedCangyuanKey || '' };
    return { has: false, masked: '' };
  }
  function hasProviderKeyForModel(m) {
    if (!isExternalModel(m) || m.provider === 'zzai') return !!settings.hasKey;
    if (providerKeyInfo(m.provider, m.group).has) return true;
    return !!(m.altGroup && providerKeyInfo(m.provider, m.altGroup).has);
  }
  function ensureModelKeys(m, needUpload) {
    if (!isExternalModel(m) || m.provider === 'zzai') {
      if (!settings.hasKey) { openZzaiDialog(); toast('请先配置 zzai API key'); return false; }
      return true;
    }
    if (!hasProviderKeyForModel(m)) {
      openZzaiDialog();
      toast('请先配置' + providerLabel(m.provider) + '「' + (m.groupLabel || m.group) + '」key（弹窗下方分组栏）');
      return false;
    }
    if (needUpload && !settings.hasKey) {
      openZzaiDialog();
      toast(providerLabel(m.provider) + '线还要 zzai key 上传本地参考素材，请先配置 zzai key');
      return false;
    }
    return true;
  }
  function modelDurationFits(m, duration) {
    if (isExternalModel(m)) return true; // 外部线自动分段拼接，目标总时长可超过单段上限
    if (m.fixedSeconds) return true;
    return duration >= m.secondsMin && duration <= m.secondsMax;
  }

  /* ================= 按模型实时预估（v7.3） ================= */
  /* 费用不再用写死的 MiniMax 固定单价算：旧 resRate()（480P ¥0.06/秒、768P ¥0.10/秒、
     1080P ¥0.15/秒）只看分辨率不看模型，选 Seedance 也显示 MiniMax 的价，模板页
     永远 ¥1.50，显示价 ≠ 实际扣费。现在一律按所选模型 + 时长 + 分辨率 + 比例调
     /estimate（window.api.estimateGen），显示价 = 实际扣费。
     单条（1 次生成）的预估按 (modelKey|seconds|res|ratio) 缓存：价格只跟这四个参数
     有关，提示词内容不影响价；数量只是 × N；模板/框架拆解重写费约 ¥0.20
     一次（缓存命中 ¥0）计入总价，商品页本机拼装 ¥0。
     预估失败时不编数字：显示模型页区间价（priceRange），提交时 estCost 记 null，
     按实际扣费结算（与 1:1 同口径）。 */
  var estCache = {}; // key -> { state: 'ok'|'failed'|'pending', amount, approx, seq, failedAt }
  var EST_FAIL_TTL_MS = 30000; // 预估失败只缓存 30 秒防刷接口，过期自动重试，不永久缓存
  function clearEstFailures() {
    Object.keys(estCache).forEach(function (k) { if (estCache[k] && estCache[k].state === 'failed') delete estCache[k]; });
    r11EstFailedKey = ''; r11EstFailedAt = 0;
  }
  var estSeq = 0;
  function estUnitKey(modelKey, seconds, res, ratio) { return [modelKey, seconds, res, ratio].join('|'); }
  /* 各页预估用的提示词：只为让接口返回金额（接口要一个非空提示词），价格本身
     不随提示词变；各页用提交时同款提示词拼法，没填时用占位。 */
  function estPromptFor(ctx, o) {
    o = o || {};
    if (ctx === 'gen' || ctx === 'sd') {
      var p = ((ctx === 'gen' ? $('genPrompt') : $('sdPlain')) || {}).value || '';
      return p.trim() || '生成一段视频';
    }
    if (ctx === 'prod') return buildRewritePrompt({ kind: 'prod', dur: o.dur, structText: o.structText || '', prodName: ($('prodName') || {}).value || '', desc: ($('prodInfo') || {}).value || '', country: ($('prodCountry') || {}).value || '中国', lang: ($('prodLang') || {}).value || '普通话', hasProdImg: (prodState.imgs || []).length > 0 });
    if (ctx === 'frame') return buildRewritePrompt({ kind: 'frame', dur: o.dur, keepText: '保持对标视频的叙事节奏、营销结构与镜头结构（分镜顺序、动作、节奏不变），只替换其中的人物、场景与商品。', prodName: ($('frameProdName') || {}).value || '', desc: ($('frameProdInfo') || {}).value || '', country: ($('frameCountry') || {}).value || '中国', lang: ($('frameLang') || {}).value || '普通话', hasProdImg: (frameState.imgs || []).length > 0 });
    if (ctx === 'wall') { var t = curTpl(); return buildRewritePrompt({ kind: 'tpl', dur: o.dur || (t && t.dur), structText: (t && t.struct) || '', tplName: (t && t.name) || '', tplCat: (t && t.cat) || '', prodName: ($('tdProdName') || {}).value || '', desc: ($('tdDesc') || {}).value || '', country: ($('tdCountry') || {}).value || '中国', lang: ($('tdLang') || {}).value || '普通话', hasProdImg: (tdRefs.media || []).length > 0 }); }
    return '生成一段视频';
  }
  /* 问一次单条预估（带缓存 + 序号防旧请求盖新结果，与 1:1 refreshR11Estimate 同套路）。
     返回缓存条目 { state, amount, approx }：'ok' 有金额；'pending' 正在估（调用方显示
     “正在预估…”）；'failed' 估失败（调用方显示区间价，不编数字）。估出后自动重画该页费用。 */
  function requestUnitEst(ctx, params) {
    var key = estUnitKey(params.modelKey, params.seconds, params.res, params.ratio) + (params.revSourceTaskId ? '|rev:' + params.revSourceTaskId + '|' + (params.revFingerprint || '') : '');
    var extModel = getModel(params.modelKey);
    var extPlan = externalPlan(extModel, params.seconds);
    if (extPlan) {
      estCache[key] = { state: 'ok', amount: extPlan.cost, approx: false, range: null, plan: extPlan };
      return estCache[key];
    }
    var hit = estCache[key];
    if (hit && hit.state === 'ok') return hit;
    if (hit && hit.state === 'pending') return hit;
    if (hit && hit.state === 'failed') {
      // 失败不永久缓存：没 key 时配上 key 立刻重试；接口失败 30 秒后重试
      var fresh = Date.now() - (hit.failedAt || 0) < EST_FAIL_TTL_MS;
      if (fresh && !(hit.noKey && settings.hasKey)) return hit;
      delete estCache[key];
    }
    if (!settings.hasKey) { estCache[key] = { state: 'failed', amount: null, noKey: true, failedAt: Date.now() }; return estCache[key]; }
    var seq = ++estSeq;
    estCache[key] = { state: 'pending', amount: null, seq: seq };
    window.api.estimateGen({ modelKey: params.modelKey, prompt: params.prompt, imageUrls: [], videoUrls: [], audioUrls: [], seconds: params.seconds, resolution: String(params.res || '720P').toLowerCase(), ratio: params.ratio || '9:16', revRegen: !!params.revRegen, revSourceTaskId: params.revSourceTaskId || null })
      .then(function (r) {
        var cur = estCache[key];
        if (!cur || cur.seq !== seq) return; // 参数又变了：丢弃这轮
        if (r && r.ok && r.amount !== null && r.amount !== undefined && isFinite(Number(r.amount))) estCache[key] = { state: 'ok', amount: Number(r.amount), approx: !!r.approximate, range: validRange(r.range) };
        else estCache[key] = { state: 'failed', amount: null, failedAt: Date.now() };
        rerenderFee(ctx);
      }, function () {
        var cur = estCache[key];
        if (!cur || cur.seq !== seq) return;
        estCache[key] = { state: 'failed', amount: null, failedAt: Date.now() };
        rerenderFee(ctx);
      });
    return estCache[key];
  }
  /* 当前参数的单条预估金额（已估出才返回数字，否则 null）；提交时用它，正在估
     时提交会被拦下提示稍等，估失败时提交记 null、按实际扣费结算。 */
  function estUnitNow(modelKey, seconds, res, ratio) {
    var e = estCache[estUnitKey(modelKey, seconds, res, ratio)];
    return (e && e.state === 'ok') ? e.amount : null;
  }
  function estUnitPending(modelKey, seconds, res, ratio) {
    var e = estCache[estUnitKey(modelKey, seconds, res, ratio)];
    return !!(e && e.state === 'pending');
  }
  /* v7.4：费用显示改区间价。预估接口返回 range {low, high} 时显示区间原值
     （精确到分：money() 本身就是 toFixed(2)，不四舍五入到角/元、不收窄，
     API 给多宽就显示多宽）；只给点值没给区间时（MiniMax 固定价 basis fixed、
     range 为 null）显示点值，不硬凑区间。只改显示，不改计费逻辑：estCost
     登记、X-Max-Cost 上限、planner.exactCost 都不动。 */
  function validRange(rg) {
    if (!rg) return null;
    var lo = Number(rg.low), hi = Number(rg.high);
    if (!isFinite(lo) || !isFinite(hi) || hi < lo) return null;
    return { low: lo, high: hi };
  }
  function rangeOf(est) { return (est && est.state === 'ok') ? validRange(est.range) : null; }
  function unitFeeText(est) { // 单条预估：有区间 → '约 ¥低–¥高'，无区间 → 点值
    var r = rangeOf(est);
    if (r) return '约 ' + money(r.low) + '–' + money(r.high);
    return money(est.amount) + (est.approx ? '（约）' : '');
  }
  function totalFeeText(est, count, extra, approxSuffix) { // 总价：区间按数量/拆解费缩放；无区间 → 点值
    var r = rangeOf(est);
    if (r) {
      var lo = Math.round(r.low * count * 100) / 100, hi = Math.round(r.high * count * 100) / 100;
      if (extra) { lo = Math.round((lo + extra) * 100) / 100; hi = Math.round((hi + extra) * 100) / 100; }
      return '约 ' + money(lo) + '–' + money(hi);
    }
    var p = Math.round(est.amount * count * 100) / 100;
    if (extra) p = Math.round((p + extra) * 100) / 100;
    return money(p) + (approxSuffix && est.approx ? '（约）' : '');
  }
  function estUnitEntry(modelKey, seconds, res, ratio) { return estCache[estUnitKey(modelKey, seconds, res, ratio)] || null; }
  function rerenderFee(ctx) {
    if (ctx === 'gen') renderGenFee();
    else if (ctx === 'prod') renderProdFee();
    else if (ctx === 'frame') renderFrameFee();
    else if (ctx === 'wall') renderTdFee();
    else if (ctx === 'sd') syncSdModel();
  }
  /* 分辨率自动纠正：所选模型没有当前分辨率档时，换成最接近的一档并提示。
     MiniMax 系没有 720P → 纠到 768P；其他模型没有 768P → 纠到 720P；再没有就取第一档。
     调用处：各页费用渲染开头（模型刚换、页面刚打开都覆盖到）。只改 modRes 与下拉框值，
     不触发 change 事件，不会循环。 */
  var RES_SEL_BY_CTX = { gen: 'genResSel', prod: 'prodResSel', frame: 'frameResSel', wall: 'tdResSel', rev: 'genResSel', sd: 'sdRes' };
  function autoFitRes(ctx) {
    var m = getModel(modSel[ctx]);
    var cur = (modRes[ctx] || '720P').toUpperCase();
    var avail = (m.resolutions || []).map(function (r) { return String(r).toUpperCase(); });
    if (avail.indexOf(cur) >= 0) return false;
    var next = null;
    if (cur === '720P' && avail.indexOf('768P') >= 0) next = '768P';
    else if (cur === '768P' && avail.indexOf('720P') >= 0) next = '720P';
    else next = avail[0] || '720P';
    modRes[ctx] = next;
    var sel = $(RES_SEL_BY_CTX[ctx]);
    if (sel) sel.value = next;
    toast(m.name + ' 没有 ' + cur + ' 这一档，已自动改成 ' + next);
    return true;
  }
  function effRes(ctx) {
    var m = getModel(modSel[ctx]);
    var r = modRes[ctx] || '720P';
    return (r === '768P' && !modelHas768(m)) ? '720P' : r;
  }
  function resNoteText(ctx) {
    var m = getModel(modSel[ctx]);
    if (modRes[ctx] === '768P' && !modelHas768(m)) return '768P 只有 MiniMax H3 有，' + m.name + ' 没有 768P，已自动映射到 720P 生成。';
    if (modRes[ctx] === '768P') return '768P 是 MiniMax H3 的原生档位。';
    if (isExternalModel(m)) return providerLabel(m.provider) + '「' + (m.groupLabel || m.group) + '」· ' + m.priceRange + '；参考图最多 ' + (m.maxImages || 9) + ' 张。';
    return '省钱打法：先用 480P/720P 生成，再去「画质提升」提到 1080P，比直接生成 1080P 省一半。';
  }
  /* 拆解重写费：模板/框架真拆解走 zzai 视觉逐镜 + ASR + 聊天重写，
     实测一次约 ¥0.20（templateDecompose.js 费用注释），缓存命中 ¥0。
     以前界面标免费、总价也不含，是假免费。现计入预计总价
     并明示约数与缓存口径，实扣以 zzai 账单为准。商品页拆解是本机
     规则拼装、不调 AI，仍为 ¥0.00 并明示。 */
  var DECOMPOSE_FEE_EST = 0.20;
  function decomposeFeeEst() { return settings.hasKey ? DECOMPOSE_FEE_EST : 0; } // 没配 zzai key 不真拆解、不预估这笔
  function decomposeFeeText() { return settings.hasKey ? '约 ¥0.20（首次拆解+重写，缓存命中 ¥0.00，以 zzai 账单为准）' : '¥0.00（未配 zzai key，本地组装；配 key 真拆解约 ¥0.20）'; }
  function feeHtml(ctx, opts) {
    var m = getModel(modSel[ctx]);
    /* 拆解重写费明示：opts.decomposeFeeText 传约数文案（模板/框架真拆解），
       decomposeFee 传数字（商品页本机拼装 ¥0）；都不传 = 本功能不涉及。 */
    var decText;
    if (opts.decomposeFeeText) decText = opts.decomposeFeeText;
    else if (opts.decomposeFee !== undefined && opts.decomposeFee !== null) decText = money(opts.decomposeFee) + (opts.decomposeFee === 0 ? '（本机拼装，不调 AI）' : '');
    else if (opts.decompose) decText = decomposeFeeText();
    else decText = '—（本功能不涉及拆解重写）';
    /* 费用文案全是纯文本（模型名/价目/备注），拼 innerHTML 前一律转义 */
    var h = '<div class="fee-row"><span>拆解重写费</span><b>' + esc(decText) + '</b></div>';
    h += '<div class="fee-row"><span>生成费</span><b>' + esc(opts.feeText || (m.name + ' × ' + opts.durText + ' × ' + effRes(ctx) + ' × ' + opts.count + ' 条 · ' + m.billing + ' · 以客户端预估接口为准')) + '</b></div>';
    h += '<div class="fee-row total"><span>' + esc(opts.totalLabel || '总计消耗') + '</span><b>' + esc(opts.totalText || '提交后由客户端预估接口返回') + '</b></div>';
    h += '<div class="fee-note">' + esc(opts.noteText || '生成失败自动退还生成费，未生成不扣费。') + '</div>';
    if (opts.saveTip) h += '<div class="fee-note save">省钱提示：分辨率不用纠结——选便宜的 480P/720P 生成，再用「画质提升」提到 1080P，比直接生成 1080P 省一半。</div>';
    return h;
  }
  /* v7.3：渲染层的 exactCost / resRate / RATES 已删除——费用一律走 /estimate
     （requestUnitEst），不再用 MiniMax 固定单价算任何页面的显示价。主进程
     planner.exactCost 还在（任务成本记账用，与显示无关），不要动它。 */
  function segSum(segs) { return segs ? segs.reduce(function (a, b) { return a + b; }, 0) : 0; }

  /* seg 容器里当前 active 按钮的某个 data-* 值（各页的比例/分辨率段都用这个读） */
  function activeSegVal(segId, attr) {
    var seg = $(segId);
    if (!seg) return null;
    var btn = seg.querySelector('button.active') || seg.querySelector('button');
    return btn ? btn.getAttribute(attr) : null;
  }
  var tdRefs = { media: [], person: null, scene: null };

  /* ================= 视频探查：probe + 浏览器兜底 ================= */
  /* probeVideoFile：主进程 ffmpeg 探查的包一层。e2e 回归测试可设
     window.__e2eProbeFail={probe:true} 模拟 probe 失败、设
     window.__e2eProbeDelayMs=毫秒 模拟 probe 变慢；正常使用时这两个
     钩子不存在，走真实 probe。 */
  function probeVideoFile(p) {
    var stub = window.__e2eProbeFail;
    function run() {
      if (stub && stub.probe) return Promise.resolve({ ok: false, error: 'e2e stub: probe 失败' });
      return window.api.probeVideo(p);
    }
    var delay = window.__e2eProbeDelayMs || 0;
    if (delay > 0) return new Promise(function (resolve) { setTimeout(function () { run().then(resolve, function (e) { resolve({ ok: false, error: String(e && e.message || e) }); }); }, delay); });
    return run();
  }
  /* readVideoDurationFallback：probe 读不到时长（ok:false 或 duration 为 0/
     无效）时，用浏览器 <video> 元素读元数据兜底。8 秒超时仍读不到就放弃，
     返回 null（调用方再提示手动填）。__e2eProbeFail.fallback=true 时
     直接返回 null，模拟“连浏览器也读不到”的回归场景。 */
  function readVideoDurationFallback(p) {
    if (window.__e2eProbeFail && window.__e2eProbeFail.fallback) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var v = document.createElement('video');
      v.preload = 'metadata';
      v.muted = true;
      var done = false;
      var timer = setTimeout(function () { finish(null); }, 8000);
      function finish(d) {
        if (done) return; done = true; clearTimeout(timer);
        try { v.removeAttribute('src'); v.load(); } catch (e) {}
        resolve(d);
      }
      v.onloadedmetadata = function () { var d = v.duration; finish(isFinite(d) && d > 0 ? d : null); };
      v.onerror = function () { finish(null); };
      v.src = fileUrl(p);
    });
  }
  function probeDurationOk(info) {
    return !!(info && info.ok && isFinite(info.duration) && info.duration > 0) ? info.duration : null;
  }
  /* F-01 / F-04：抖音链接解析（与小五小六同通道：公开解析服务 Bugpk，
     不调用原厂商后端，不绕过登录/验证码）。主进程负责解析 + 下载到本机，
     这里只拿回本地路径，再按各页“已上传本地视频”的同款流程登记——时长
     用主进程 ffprobe 实测值，Bugpk 的 duration 只当兜底。失败时如实返回
     原因，绝不编造标题/地址；部分解析（只有标题/封面）也带回展示。 */
  async function callParseDouyinLink(rawInput, maxMB, maxSeconds) {
    if (!window.api || !window.api.parseDouyinLink) return { ok: false, error: '当前版本不支持链接解析，请直接上传本地视频文件。' };
    try {
      var r = await window.api.parseDouyinLink(rawInput, { maxMB: maxMB || 200, maxSeconds: maxSeconds || 0 });
      return r || { ok: false, error: '解析服务没有返回结果' };
    } catch (e) {
      return { ok: false, error: '解析请求失败：' + (e && e.message || e) };
    }
  }
  /* 解析成功/部分解析的 chip：封面 + 标题 + 作者 + 时长。 */
  function linkParseChipHtml(p) {
    var inner = '';
    if (p.cover_url) inner += '<img src="' + esc(p.cover_url) + '" alt="">';
    inner += esc((p.title || p.name || '抖音视频') + (p.author_name ? ' · ' + p.author_name : '') + (p.duration ? ' · ' + fmtDur(p.duration) : ''));
    return '<span class="chip">' + inner + '</span>';
  }
  /* A-05：对标时长只读——只在视频已上传且时长已自动读到时锁定输入框；
     还没读到时长（探查失败 / 链接解析没接通）时保持可手动填，不堵路。
     解锁点：开始上传（时长清空时）、探查失败、点红 X 移除视频。 */
  function setDurLocked(inputId, locked) {
    var el = $(inputId);
    if (!el) return;
    el.disabled = !!locked;
    el.readOnly = !!locked;
    el.setAttribute('aria-readonly', locked ? 'true' : 'false');
    el.title = locked ? '时长跟随对标视频自动填入，不可修改' : '';
  }

  /* ================= 1:1 复刻（与网页版同逻辑） ================= */
  function r11IsLong() { return r11.duration !== null && r11.duration >= 16; }
  /* 1:1 计价（2026-12-07 用户决定）：走 Wan 3.0 的 /estimate 预估接口，
     不再用 MiniMax 固定单价（480P ¥0.06/秒等）算。真 key 实测：Wan 3.0 r2v
     按秒计费，不带参考视频时 480P ¥0.182/秒、720P ¥0.364/秒、
     1080P ¥0.812/秒；带参考视频（@视频1）时 Wan 单价翻倍（480P 约
     ¥0.36/秒，真 key 实测 15 秒 480P 实扣 ¥5.46）。参考图张数不影响价
     （0/1/4 张同价）。显示预估必须按提交体同口径传 videoUrls（见下面
     r11VideoUrlsFor，与主进程 pipeline.refVideoUrlsFor 同守门条件），
     否则 Wan 线路按钮总价会比实际扣费低一半。
     估价按“提交段”分段：与主进程 planner.planSegments / planLongSegments
     （Wan 3.0：短视频段长 ≤30 秒，≥60 秒长视频默认段长 15 秒）同口径的
     整数段；不同段长各调一次 /estimate，按段数加总（同段长同价，只调一次）。
     注意：/estimate 只收整数秒，分数段会被 400 拒绝，所以这里不用旧的
     planSegmentsExact（8.2 + 8.2 这类分数段只存在于旧显示里，已随旧口径
     一起去掉；16.4 秒向上补齐为一段 17 秒提交，按 17 秒预估，装配时裁回
     16.4 秒——与主进程 planSegments 的 Math.ceil 同口径，旧的按 16 秒提交
     会让成片短 0.4 秒，2026-12-09 已修）。 */
  var r11EstTotal = null; // 最近一次 /estimate 算出的 1:1 总价，null = 还没估出或估失败（不编数字）
  var r11EstRange = null; // v7.4：同次预估的区间总价 {low, high}（各段 range 原值加总，精确到分）；没给区间时为 null、显示点值
  var r11EstApprox = true; // 预估接口返回 approximate 时显示“约”
  var r11EstKey = ''; // 估出总价时对应的参数 key
  var r11EstFailedKey = ''; // 估失败时对应的参数 key（30 秒内同参数不再反复调，过期重试）
  var r11EstFailedAt = 0;
  var r11EstPendingKey = ''; // 正在估的参数 key
  var r11EstSeq = 0; // 估价序号：旧请求回来时丢弃，防止慢请求盖掉新参数的结果
  function r11EstSegments(d) {
    if (!d || !isFinite(d) || d <= 0) return null;
    var total = Math.ceil(d);
    var m = r11LineModel();
    var plan = externalPlan(m, total);
    if (plan) return plan.segmentSeconds;
    if (r11LineModelKey() === 'minimax-std') {
      var msegs = [], rem = total;
      while (rem > 15) { msegs.push(15); rem -= 15; }
      if (rem > 0) msegs.push(rem <= 5 ? 5 : (rem <= 10 ? 10 : 15));
      return msegs;
    }
    var maxSeg = (d >= 60 || r11.video) ? 15 : 30;
    if (total <= 2) return [Math.max(total, 2)];
    var n = Math.ceil(total / maxSeg);
    var base = Math.floor(total / n), extra = total - base * n, segs = [];
    for (var i = 0; i < n; i++) segs.push(base + (i < extra ? 1 : 0));
    return segs;
  }
  function r11EstCacheKey() { return [r11.line, r11.res, r11.ratio, r11.duration, r11.video ? 'v' : ''].join('|'); }
  /* 1:1 界面预估带不带参考视频（与主进程 pipeline.refVideoUrlsFor 同口径，
     逐段判断，len 是本段秒数）：
     - Wan 线路（线路 1–3，materials content+images）和 MiniMax 线路
       （线路四，materials images）都把参考视频发给模型：MiniMax 的视频
       字段是 metadata.content 里的 video_url，2026-12-09 真生成探测确认
       fast/std 都真用视频（见 zzai.buildVideoBody），v7.4 起不再按旧行为走 []。
     - 带视频时段长上限 15 秒：超长段流水线也不发（按不带视频的价），
       预估同口径不发，否则 validateSeconds 会抛错、整轮预估失败。
       （r11EstSegments 有视频时已把段长压到 ≤15 秒，这里是第二道防线。）
     - 渲染层没有已上传的 URL：传本地路径 r11.video。/estimate 只按请求体
       结构（metadata.content 里有没有 video_url）计价、不拉取视频；提交时
       流水线会先 uploadIfLocal 换成真实 URL 再发。若服务端日后校验 URL
       格式导致预估失败，走现有失败口径（不编数字），不要在这里硬编价格。
     - 1:1 各线路只有 Wan / MiniMax 两个模型键；日后若加 Seedance 线路，
       这里要跟 pipeline.refVideoUrlsFor 对齐（content 系才发；Seedance
       2.5 editMode 按段发片段、没有片段就不发，不回落整条原片），不要只
       按模型键硬编码。 */
  function r11VideoUrlsFor(len) {
    if (!r11.video) return [];
    var mk = r11LineModelKey();
    if (mk !== 'wan-3.0' && mk !== 'minimax-std' && mk !== 'minimax') return [];
    if (!len || len > 15) return [];
    return [r11.video];
  }
  function r11TotalCost() { return r11EstTotal; } // 提交时登记的预计费用：最近一次预估总价，没估出就是 null
  function refreshR11Estimate() {
    var key = r11EstCacheKey();
    if (!r11.line || !r11.duration || key === r11EstKey || key === r11EstPendingKey) return;
    // 预估失败不永久缓存：30 秒后同参数可重试；配上 key 后立刻可重试
    if (key === r11EstFailedKey && Date.now() - r11EstFailedAt < EST_FAIL_TTL_MS && settings.hasKey) return;
    var seq = ++r11EstSeq;
    r11EstPendingKey = key;
    renderR11Cost();
    var segs = r11EstSegments(r11.duration);
    if (!segs) { r11EstPendingKey = ''; r11EstFailedKey = key; r11EstFailedAt = Date.now(); if (seq === r11EstSeq) renderR11Cost(); return; }
    var extPlan = externalPlan(r11LineModel(), r11.duration);
    if (r11.line === 1) { var oq = omniQuote(r11.duration); if (oq) extPlan = { count: oq.count, cost: oq.cost, segmentSeconds: extPlan ? extPlan.segmentSeconds : [] }; }
    if (extPlan) {
      r11EstPendingKey = '';
      r11EstTotal = extPlan.cost;
      r11EstRange = null; r11EstApprox = false; r11EstKey = key;
      renderR11Cost();
      return;
    }
    if (!settings.hasKey) { r11EstPendingKey = ''; r11EstFailedKey = key; r11EstFailedAt = Date.now(); if (seq === r11EstSeq) renderR11Cost(); return; }
    var byLen = {};
    segs.forEach(function (s) { byLen[s] = (byLen[s] || 0) + 1; });
    var lens = Object.keys(byLen).map(function (x) { return Number(x); });
    var total = 0, totalLo = 0, totalHi = 0, hasRange = false, approx = false, ok = true, idx = 0;
    (function next() {
      if (seq !== r11EstSeq) return; // 参数又变了：丢弃这轮
      if (idx >= lens.length) {
        r11EstPendingKey = '';
        if (ok) { r11EstTotal = Math.round(total * 100) / 100; r11EstRange = hasRange ? { low: Math.round(totalLo * 100) / 100, high: Math.round(totalHi * 100) / 100 } : null; r11EstApprox = approx; r11EstKey = key; }
        else { r11EstTotal = null; r11EstRange = null; r11EstFailedKey = key; r11EstFailedAt = Date.now(); }
        renderR11Cost();
        return;
      }
      var len = lens[idx++];
      window.api.estimateGen({ modelKey: r11LineModelKey(), prompt: buildR11Prompt(), imageUrls: [], videoUrls: r11VideoUrlsFor(len), audioUrls: [], seconds: len, resolution: r11.res.toLowerCase(), ratio: r11.ratio })
        .then(function (r) {
          if (seq !== r11EstSeq) return;
          if (r && r.ok && r.amount !== null && r.amount !== undefined && isFinite(Number(r.amount))) {
            var amt = Number(r.amount);
            total += amt * byLen[len];
            var rg = validRange(r.range);
            if (rg) { hasRange = true; totalLo += rg.low * byLen[len]; totalHi += rg.high * byLen[len]; }
            else { totalLo += amt * byLen[len]; totalHi += amt * byLen[len]; } // 该段只给点值：点值即区间的两端，不硬凑
            if (r.approximate) approx = true;
          } else ok = false;
          next();
        }, function () { if (seq === r11EstSeq) { ok = false; next(); } });
    })();
  }
  function r11ValText(v) { return { keep: '保持不变', auto: '自动匹配', modify: '修改', upload: '上传替换', remove: 'AI 去除' }[v] || v; }
  /* 1:1 提示词自动组合（2026-12-07 按原站 remake2.html 源码逐字照搬，
     注释里那句“文案一字未改”就是它；记录文件
     ckb-r11-verified-2026-12-07.md 与源码一致，措辞、标点、@编号都以源码为准）：
     开头总起句 + 7 条，每条引用 @视频1；上传图按 商品→角色→场景 顺序编号
     @图片1/@图片2/@图片3（与流水线提交图的顺序一致，见 pipeline.buildSegmentInputs）。
     注意源码里的原样写法不要“修正”：第 2 条替换句末尾是“改。”、第 3 条
     自动匹配是“类似的的背景场景”、标签自带一个空格（“@图片1 ”），都是原站原样。 */
  function buildR11Prompt() {
    var s = r11.set, n = 0, tag = {};
    /* v7.10：多图逐张编号（商品图在前、角色图在后、场景图最后），
       只编当前线路实际带的图（r11EffectiveUps 截取口径与提交一致）；
       单张时文案与原站逐字一致，多张时并列引用全部编号。 */
    var eff = r11EffectiveUps();
    ['product', 'person', 'scene'].forEach(function (key) {
      if (eff[key].length) tag[key] = eff[key].map(function () { return '@图片' + (++n) + ' '; }).join('、');
    });
    var L = [];
    L.push('严格编辑@视频1 ，完全保留@视频1 里的角色动作/运镜路径/镜头角度/卡点节奏不变。');
    L.push('');
    if (tag.product) L.push('1.将@视频1 里角色所展示介绍的商品100%完全替换为' + tag.product + '。');
    else L.push('1.完全100%保持@视频1 里展示介绍的商品外观(包括颜色/尺寸/材质/形状/朝向/位置等)、展示/介绍动作不变。');
    if (tag.person) L.push('2.将@视频1 里的主体角色(的人物或动物)替换为' + tag.person + '，完全使用' + tag.person + '里的人物或动物等角色外貌(包括五官/服装/配饰/肤色等)，根据时间线将替换后的角色' + tag.person + '复用@视频1 里主体角色的动作(包括动作幅度/朝向/比例/站位/表情/情绪/眼神等)改。');
    else if (!r11IsLong() && s.person === 'auto') L.push('2.根据@视频1 里出境的人物或动物等主体角色，重新匹配替换相似的角色(年龄/性别/身高/身形/肤色/毛发/人种/国家要相同)。');
    else L.push('2.完全100%保持@视频1 里的人物或动物等角色不变(包括五官/服装/配饰/肤色/动作幅度/朝向/比例/站位/表情/情绪/眼神等，无角色出境可忽略)。');
    if (tag.scene) L.push('3.将视频中除角色和商品以外的全部背景环境彻底抹除并完全替换为' + tag.scene + '中的空间背景场景。');
    else if (s.scene === 'auto') L.push('3.根据时间线将视频里的场景背景更换为和@视频1 里类似的的背景场景。');
    else L.push('3.完全100%保持@视频1 里的背景场景不变。');
    if (!r11IsLong() && s.voice === 'auto') L.push('4.将视频里的人声音色更换成和@视频1 里不同的音色，并复用@视频1 中的口型、台词、语种、语速、情绪及停顿节奏，仅更换视频的人物说话的人声音色。');
    else L.push('4.完全100%保持@视频1 里的人物音色、口型、语速、情绪及环境音/特效音不变。');
    if (s.dialogue === 'modify') L.push('5.将@视频1 里人物的口播台词修改为“' + String(r11.dialogueNew || '').trim() + '”。');
    else L.push('5.完全100%保持@视频1 里的人物对白台词不变。');
    L.push(s.subtitle === 'remove' ? '6.将视频里的所有对白字幕、文字字幕、花字贴纸全部彻底清除，视频里不要出现任何对白字幕、文字字幕、花字贴纸。' : '6.完全100%保持@视频1 里的对白字幕、文字字幕、花字贴纸不变。');
    L.push(s.watermark === 'remove' ? '7.将视频里的所有水印、Logo、台标及角标全部彻底清除，视频里不要出现任何水印、Logo、台标及角标。' : '7.完全100%保持@视频1 里的水印、Logo、台标及角标不变。');
    L.push(s.bgm === 'remove' ? '8.将视频里的背景音乐(BGM)全部去除，仅保留人物说话人声与自然环境音。' : '8.完全100%保持@视频1 里的背景音乐(BGM)不变。');
    return L.join('\n');
  }
  /* 提示词编辑器是富文本框（原站同款）：@视频1 / @图片N / @商品图等
     @ 引用显示为红色。手动改过提示词后，切换设置不再自动覆盖（原站
     isPromptEdited 同款行为），点“重置为自动组合”才重新生成。 */
  var r11PromptEdited = false;
  function r11PromptHtml(text) {
    return esc(text || '').replace(/@(?:视频1|图片\d+|商品图|角色图|场景图|对标视频)/g, function (m) { return '<span class="at-hl">' + m + '</span>'; }).replace(/\n/g, '<br>');
  }
  function r11PromptText() {
    var el = $('r11Prompt');
    if (!el) return '';
    return (el.innerText !== undefined ? el.innerText : el.textContent || '').replace(/\u00a0/g, ' ');
  }
  function setR11Prompt(text) {
    var el = $('r11Prompt');
    if (el) el.innerHTML = r11PromptHtml(text);
  }
  function insertR11Mention(text) {
    var el = $('r11Prompt');
    if (!el) return;
    el.focus();
    var sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      var range = sel.getRangeAt(0);
      if (el.contains(range.commonAncestorContainer) || range.commonAncestorContainer === el) {
        range.deleteFromDocument();
        var sp = document.createElement('span');
        sp.className = 'at-hl';
        sp.textContent = text;
        range.insertNode(sp);
        range.setStartAfter(sp);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        r11PromptEdited = true;
        return;
      }
    }
    setR11Prompt(r11PromptText() + (r11PromptText() ? ' ' : '') + text + ' ');
    r11PromptEdited = true;
  }

  /* ================= 导航 ================= */
  var VIEW_PANELS = { home: 'homePanel', gen: 'genPanel', tpl: 'tplPanel', prod: 'prodPanel', frame: 'framePanel', enh: 'enhPanel', rev: 'revPanel', edit: 'editPanel', extend: 'extendPanel', swap: 'swapPanel', wm: 'wmPanel', sub: 'subPanel', pubtpl: 'pubtplPanel', tplmgr: 'tplmgrPanel', funds: 'fundsPanel', power: 'powerPanel', videos: 'vmPanel' };
  function showView(v) {
    Object.keys(VIEW_PANELS).forEach(function (k) {
      var el = $(VIEW_PANELS[k]);
      if (el) el.classList.toggle('hidden', k !== v);
    });
    var r11p = $('r11Panel');
    if (r11p) r11p.classList.toggle('hidden', v !== 'r11');
    view = v;
    /* live 原站同款：1:1 页整页不滚动，只有中间表单列内部滚动（见 styles.css
       body.r11-active 一组规则；窄屏 <1151px 时恢复整页滚动）。 */
    document.body.classList.toggle('r11-active', v === 'r11');
    document.body.classList.toggle('home-active', v === 'home');
  }
  function setSideActive(name) {
    document.querySelectorAll('[data-nav]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-nav') === name); });
  }
  function navTo(name) {
    userNavigated = true;
    if (name === 'r11') {
      showView('r11'); setSideActive('r11'); renderR11Cost(); renderR11Tasks();
      if (!r11.line) setTimeout(function () { if (view === 'r11' && !r11.line) openR11LineDialog(); }, 400);
      return;
    }
    if (name === 'videos' || name === 'tasks') { showView('videos'); setSideActive('videos'); renderVm(); return; }
    if (name === 'tplmgr') { showView('tplmgr'); setSideActive('tplmgr'); renderTplMgr(); return; }
    if (name === 'funds') { showView('funds'); setSideActive('funds'); renderFunds(); return; }
    if (name === 'tpl') { showView('tpl'); setSideActive('tpl'); renderTplWall(); return; }
    if (name === 'gen') { showView('gen'); setSideActive('gen'); renderGenFee(); renderModList('gen'); return; }
    if (name === 'prod') { showView('prod'); setSideActive('prod'); renderProdFee(); renderModList('prod'); return; }
    if (name === 'frame') { showView('frame'); setSideActive('frame'); renderFrameFee(); renderModList('frame'); return; }
    if (name === 'enh') { showView('enh'); setSideActive('enh'); renderEnhList(); renderModList('enh'); return; }
    if (name === 'rev') { showView('rev'); setSideActive('rev'); renderModList('rev'); return; }
    if (name === 'edit') { showView('edit'); setSideActive('edit'); renderEditFee(); return; }
    if (name === 'extend') { showView('extend'); setSideActive('extend'); renderExtFee(); return; }
    if (name === 'swap' || name === 'wm' || name === 'sub') { showView(name); setSideActive(name); renderToolState(name); renderModList(name); return; }
    if (name === 'pubtpl') { showView('pubtpl'); setSideActive('pubtpl'); return; }
    if (name === 'power') { showView('power'); setSideActive('power'); return; }
    showView('home'); setSideActive('home'); syncSdModel(); sdRenderMats();
  }
  /* ================= zzai 登录 / 平台总余额 =================
   * v7.13.9：顶栏 z/沧/漫、资金页、配置弹窗一律显示平台总余额
   * （系统访问令牌+用户ID 调 /api/user/self，账户 quota 换算）。
   * sk- 生成 key 只管生成，key 额度不再冒充总余额，也不再显示“无限”；
   * 没填账户令牌显示“填令牌”，点开配置引导填写。 */
  var ACCOUNT_FAMS = [
    { key: 'zzai', ch: 'z', name: 'zzai' },
    { key: 'cangyuan', ch: '沧', name: '沧元' },
    { key: 'manxiaobai', ch: '漫', name: '漫小白' }
  ];
  function accountAccessInfo(provider) {
    var info = settings.accountAccess && settings.accountAccess[provider];
    return info || { has: false, masked: '', userId: '' };
  }
  function accountFamName(provider) {
    for (var i = 0; i < ACCOUNT_FAMS.length; i++) if (ACCOUNT_FAMS[i].key === provider) return ACCOUNT_FAMS[i].name;
    return provider;
  }
  /* 一家总余额的完整说法（资金页/弹窗用）：未填令牌、读取中、上次成功
     （刷新失败保留旧数字时明示是上次的）、失效/未取到带真实原因。 */
  function accountBalanceText(provider) {
    var name = accountFamName(provider);
    var st = accountBalances[provider];
    if (!accountAccessInfo(provider).has) return '未填令牌（在配置弹窗“平台总余额”区填' + name + '系统访问令牌+用户ID后显示）';
    if (st.balance !== null && st.balance !== undefined) {
      return money(st.balance) + (st.stale ? '（上次成功读到的，刚才刷新失败：' + (st.note || '未知原因') + '）' : '');
    }
    if (balanceLoading) return '读取中…';
    return '未取到（' + (st.note || '还没读到，点刷新重读') + '）';
  }
  function balanceSummaryText() {
    return ACCOUNT_FAMS.map(function (fam) {
      var st = accountBalances[fam.key];
      var val;
      if (!accountAccessInfo(fam.key).has) val = '未填令牌';
      else if (st.balance !== null && st.balance !== undefined) val = money(st.balance) + (st.stale ? '（上次）' : '');
      else if (st.invalid) val = '令牌失效或用户ID不对';
      else val = '未取到（' + (st.note || '未知原因') + '）';
      return fam.name + '总余额 ' + val;
    }).join(' · ');
  }
  function renderFundsBalances() {
    var el = $('fundsBalances');
    if (!el) return;
    el.textContent = ACCOUNT_FAMS.map(function (fam) {
      return fam.name + '平台总余额：' + accountBalanceText(fam.key);
    }).join('；') + '。顶栏 z / 沧 / 漫 三格显示同一组总余额，点刷新按钮重读；总余额用系统访问令牌+用户ID读取（不是 sk- 生成 key，生成 key 读不到总余额）。';
  }
  function renderZzaiState() {
    var pill = $('apiPillBtn'), dot = $('apiDot'), txt = $('apiPillText');
    var balBox = $('topBalances'), refBtn = $('topRefreshBalBtn');
    if (!pill) return;
    var providerReady = ['cangyuanVideo', 'cangyuanSmart', 'manxiaobaiSeedance', 'manxiaobaiVideo', 'liangzi86318'].some(function (k) {
      return settings.providerKeys && settings.providerKeys[k] && settings.providerKeys[k].has;
    }) || settings.hasCangyuanKey;
    if (dot) dot.classList.toggle('ok', !!(settings.hasKey || providerReady));
    if (txt) txt.textContent = settings.hasKey ? 'API Key：zzai 已配置 ✓' : (providerReady ? 'API Key：外部线路已配置（zzai 未配置）' : 'API Key：未配置（点此配置）');
    if (balBox) {
      // 三张小卡片：彩色圆点+首字 z/沧/漫+平台总余额；没填账户令牌显示
      // “填令牌”点开配置，失效点开配置改令牌，正常点卡或刷新按钮重读。
      balBox.innerHTML = '';
      ACCOUNT_FAMS.forEach(function (fam) {
        var has = !!accountAccessInfo(fam.key).has;
        var st = accountBalances[fam.key];
        var val, state, detail;
        if (!has) {
          val = '填令牌'; state = 'is-empty';
          detail = '还没填' + fam.name + '系统访问令牌+用户ID，填好后这里显示' + fam.name + '平台总余额（不是 sk- 生成 key，生成 key 读不到总余额）。点击打开配置。';
        } else if (st.balance !== null && st.balance !== undefined) {
          val = money(st.balance) + (st.stale ? '（上次）' : '');
          state = st.stale ? 'is-warn' : 'is-ok';
          detail = fam.name + '平台总余额 ' + money(st.balance) + '（人民币，账户额度换算）'
            + (st.stale ? '。这是上次成功读到的数字，刚才刷新失败：' + (st.note || '未知原因') + '。点卡片或刷新按钮重试，令牌失效就点开配置重新生成。' : '。重新读取点卡片或旁边刷新按钮。');
        } else if (st.invalid) {
          val = '失效'; state = 'is-bad';
          detail = fam.name + '平台总余额未取到。原因：' + (st.note || '令牌失效或用户ID不对') + '。点击打开配置核对/重新生成令牌。';
        } else if (balanceLoading) {
          val = '读取中…'; state = 'is-warn';
          detail = '正在读取' + fam.name + '平台总余额…';
        } else {
          val = '未取到'; state = 'is-warn';
          detail = fam.name + '平台总余额未取到。原因：' + (st.note || '还没读到') + '。点卡片或刷新按钮重试。';
        }
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'bal-seg ' + state; b.setAttribute('data-bal-family', fam.key);
        b.title = detail;
        b.setAttribute('aria-label', fam.name + '平台总余额：' + val);
        b.innerHTML = '<span class="bal-dot" aria-hidden="true"></span><span class="bal-char">' + esc(fam.ch) + '</span><span class="bal-val">' + esc(val) + '</span>';
        b.addEventListener('click', function () {
          if (!has || st.invalid) openZzaiDialog(true);
          else refreshBalance(false);
        });
        balBox.appendChild(b);
      });
    }
    if (refBtn) { refBtn.classList.remove('hidden'); refBtn.classList.toggle('loading', !!balanceLoading); refBtn.disabled = !!balanceLoading; }
    renderFundsBalances();
    clearEstFailures(); // key/余额状态变了，旧的预估失败缓存作废，下次渲染重新预估
    if (typeof view !== 'undefined' && view === 'r11') renderR11Cost();
  }
  /* 刷新三家平台总余额：没填令牌的家直接标未填（主进程不发请求）；
     刷新失败但之前成功过，保留上次数字并标 stale 明示；鉴权失败标失效。 */
  async function refreshBalance(silent) {
    if (balanceLoading) return;
    var seq = balanceRefreshSeq;
    balanceLoading = true;
    renderZzaiState();
    renderAccountAccessBoxes();
    try {
      var r = await window.api.getAccountBalances();
      if (seq !== balanceRefreshSeq) return; // 刷新期间令牌已保存/清除，旧结果作废
      var balances = (r && r.balances) || {};
      ACCOUNT_FAMS.forEach(function (fam) {
        var st = accountBalances[fam.key];
        var item = balances[fam.key];
        if (!accountAccessInfo(fam.key).has || (item && item.reason === 'no-token')) {
          st.balance = null; st.used = null; st.stale = false; st.invalid = false; st.note = '未填令牌';
          return;
        }
        if (item && item.ok && isFinite(Number(item.balance))) {
          st.balance = Number(item.balance);
          st.used = item.used === null || item.used === undefined ? null : Number(item.used);
          st.stale = false; st.invalid = false; st.note = '';
          return;
        }
        var err = (item && item.error) || '接口未返回平台总余额';
        if (typeof check429 === 'function') check429(fam.key, err);
        st.invalid = !!(item && item.reason === 'auth');
        st.note = err;
        if (st.balance !== null && st.balance !== undefined) st.stale = true;
      });
    } catch (e) {
      var msg = (e && e.message) || '网络错误';
      ACCOUNT_FAMS.forEach(function (fam) {
        var st = accountBalances[fam.key];
        if (!accountAccessInfo(fam.key).has) { st.balance = null; st.note = '未填令牌'; return; }
        st.note = msg;
        if (st.balance !== null && st.balance !== undefined) st.stale = true;
      });
    } finally {
      balanceLoading = false;
      renderZzaiState();
      renderZzaiDialog();
      renderAccountAccessBoxes();
    }
    if (!silent) toast('平台总余额：' + balanceSummaryText());
  }
  function renderZzaiDialog() {
    var out = $('zzaiLoggedOutBox'), inn = $('zzaiLoggedInBox');
    if (!out || !inn) return;
    out.classList.toggle('hidden', !!settings.hasKey);
    inn.classList.toggle('hidden', !settings.hasKey);
    if (settings.hasKey) {
      var keyEl = $('zzaiKeyMasked');
      if (keyEl) keyEl.textContent = settings.maskedKey || '';
      var balEl = $('zzaiBalanceText');
      if (balEl) balEl.textContent = accountBalanceText('zzai');
      var noteEl = $('zzaiBalanceNote');
      if (noteEl) noteEl.textContent = accountAccessInfo('zzai').has ? '（平台总余额，账户额度换算；生成 key 本身读不到总余额）' : '（在下方“平台总余额”区填系统访问令牌+用户ID）';
      var linkRow = $('zzaiBalanceLinkRow');
      if (linkRow) linkRow.classList.toggle('hidden', accountAccessInfo('zzai').has && !accountBalances.zzai.invalid);
    }
  }
  var PROVIDER_KEY_UI = [
    { provider: 'cangyuan', group: 'video', label: '沧元传统 VIDEO 分组', input: 'cangyuanVideoKeyInput', state: 'cangyuanVideoKeyState', save: 'cangyuanVideoSaveBtn', clear: 'cangyuanVideoClearBtn' },
    { provider: 'cangyuan', group: 'smart', label: '沧元智能路由分组', input: 'cangyuanSmartKeyInput', state: 'cangyuanSmartKeyState', save: 'cangyuanSmartSaveBtn', clear: 'cangyuanSmartClearBtn' },
    { provider: 'manxiaobai', group: 'seedance', label: '漫小白 Seedance 分组', input: 'manxiaobaiSeedanceKeyInput', state: 'manxiaobaiSeedanceKeyState', save: 'manxiaobaiSeedanceSaveBtn', clear: 'manxiaobaiSeedanceClearBtn' },
    { provider: 'manxiaobai', group: 'video', label: '漫小白视频分组', input: 'manxiaobaiVideoKeyInput', state: 'manxiaobaiVideoKeyState', save: 'manxiaobaiVideoSaveBtn', clear: 'manxiaobaiVideoClearBtn' },
    { provider: 'liangzi86318', group: 'default', label: '86318量子跃迁', input: 'liangzi86318KeyInput', state: 'liangzi86318KeyState', save: 'liangzi86318SaveBtn', clear: 'liangzi86318ClearBtn' }
  ];
  function renderProviderKeyBoxes() {
    PROVIDER_KEY_UI.forEach(function (cfg) {
      var info = providerKeyInfo(cfg.provider, cfg.group);
      var st = $(cfg.state);
      if (st) st.textContent = info.has ? ('已配置：' + (info.masked || '')) : '未配置';
      var clr = $(cfg.clear);
      if (clr) clr.classList.toggle('hidden', !info.has);
    });
    var conc = $('cangyuanConcurrencyInput');
    if (conc && document.activeElement !== conc) conc.value = settings.cangyuanConcurrency || 10;
    var tconc = $('taskConcurrencyInput');
    if (tconc && document.activeElement !== tconc) tconc.value = settings.taskConcurrency || 20;
  }
  function renderCangyuanBox() { renderProviderKeyBoxes(); }
  /* 平台总余额（账户令牌）三家配置框：令牌输入永不回填（主进程只回
     遮罩），用户ID可回填；保存先真验证，成功才存（主进程保证）。 */
  var ACCOUNT_ACCESS_UI = [
    { provider: 'zzai', label: 'zzai', token: 'zzaiAccountTokenInput', userId: 'zzaiAccountUserIdInput', state: 'zzaiAccountState', balance: 'zzaiAccountBalance', msg: 'zzaiAccountMsg', save: 'zzaiAccountSaveBtn', clear: 'zzaiAccountClearBtn' },
    { provider: 'cangyuan', label: '沧元', token: 'cangyuanAccountTokenInput', userId: 'cangyuanAccountUserIdInput', state: 'cangyuanAccountState', balance: 'cangyuanAccountBalance', msg: 'cangyuanAccountMsg', save: 'cangyuanAccountSaveBtn', clear: 'cangyuanAccountClearBtn' },
    { provider: 'manxiaobai', label: '漫小白', token: 'manxiaobaiAccountTokenInput', userId: 'manxiaobaiAccountUserIdInput', state: 'manxiaobaiAccountState', balance: 'manxiaobaiAccountBalance', msg: 'manxiaobaiAccountMsg', save: 'manxiaobaiAccountSaveBtn', clear: 'manxiaobaiAccountClearBtn' }
  ];
  function renderAccountAccessBoxes() {
    ACCOUNT_ACCESS_UI.forEach(function (cfg) {
      var info = accountAccessInfo(cfg.provider);
      var st = $(cfg.state);
      if (st) st.textContent = info.has ? ('已配置：' + (info.masked || '') + ' · 用户ID ' + info.userId) : '未配置（未填令牌）';
      var bal = $(cfg.balance);
      if (bal) bal.textContent = cfg.label + '平台总余额：' + accountBalanceText(cfg.provider);
      var uid = $(cfg.userId);
      if (uid && document.activeElement !== uid && info.userId) uid.value = info.userId;
      var clr = $(cfg.clear);
      if (clr) clr.classList.toggle('hidden', !info.has);
    });
  }
  function openZzaiDialog(scrollToAccount) {
    renderZzaiDialog();
    renderProviderKeyBoxes();
    renderAccountAccessBoxes();
    var d = $('zzaiLoginDialog');
    if (d && !d.open) d.showModal();
    if (scrollToAccount) {
      var sec = $('accountAccessSection');
      if (sec) setTimeout(function () { sec.scrollIntoView({ block: 'start' }); }, 60);
    }
    refreshBalance(true).then(function () { renderZzaiDialog(); renderProviderKeyBoxes(); renderAccountAccessBoxes(); });
  }

  /* ================= 模型选择弹窗（客户端 5 个 zzai 模型） ================= */
  function modelById(id) { return getModel(id); }
  function renderModelPicker() {
    var grid = $('modelPickGrid');
    if (!grid) return;
    var purpose = modelPurposeForCtx(modelCtx);
    /* 旧线清理：HappyWan/vidu/kl4 等 legacy 线不再出现在选择列表
       （慢/贵/已被主力线取代）；模型注册表保留，老任务仍能跑、能看。
       当前已选中的旧线仍显示，方便用户看清并换走。 */
    var list = MODELS.filter(function (m) { return modelSupportsPurpose(m, purpose) && (!m.legacy || modSel[modelCtx] === m.key); });
    if (modelCtx === 'wall' && modelFilterDur !== null) {
      list = list.filter(function (m) { return modelDurationFits(m, modelFilterDur); });
    }
    var frameEff = (modelCtx === 'frame') ? frameEffDur() : null;
    grid.innerHTML = list.map(function (m) {
      var sel = modSel[modelCtx] === m.key;
      var dis = frameEff !== null && !isExternalModel(m) && (frameEff < m.secondsMin || frameEff > m.secondsMax);
      var disNote = dis ? '<span class="cp-note-red">当前实际生成 ' + frameEff + ' 秒，这个 zzai 模型支持 ' + m.secondsMin + '–' + m.secondsMax + ' 秒，选不了</span>' : '';
      var keyNote = isExternalModel(m)
        ? (hasProviderKeyForModel(m) ? '分组 key 已配置' : '未配置分组 key')
        : (settings.hasKey ? 'zzai key 已配置' : '未配置 zzai key');
      var segNote = isExternalModel(m) && m.segmentSeconds ? ('自动分段：约 ' + m.segmentSeconds + ' 秒/段') : (m.fixedSeconds ? '固定 ' + m.fixedSeconds + ' 秒/段' : m.secondsMin + '–' + m.secondsMax + ' 秒');
      return '<button type="button" class="ckb-pick' + (sel ? ' selected' : '') + '"' + (dis ? ' disabled' : '') + ' data-pick-model="' + esc(m.key) + '">'
        + '<span class="cp-head"><span class="cp-name">' + esc(m.name) + '</span><span class="cp-chip">' + esc(providerLabel(m.provider)) + ' · ' + esc(m.groupLabel || m.group || '') + '</span><span class="cp-chip">' + esc(m.billing) + '</span><span class="cp-check">✓</span></span>'
        + '<span class="cp-sub">' + esc(m.rankLabel) + ' · ' + esc(keyNote) + (m.legacy ? ' · 旧线' : '') + '</span>'
        + disNote
        + (sel ? '<span class="cp-detail">'
          + '<span class="cp-row"><span>每秒/按条价</span><b>' + esc(m.priceRange) + '</b></span>'
          + '<span class="cp-row"><span>参数支持</span><b>' + esc(segNote) + '，' + esc(m.resolutions.join(' / ')) + '，' + (modelSupportsFace(m) ? '支持人脸' : '不支持人脸') + '</b></span>'
          + '<span class="cp-row"><span>参考素材</span><b>图≤' + (m.maxImages === null || m.maxImages === undefined ? '—' : m.maxImages) + ' · 视频≤' + (m.maxVideos === null || m.maxVideos === undefined ? '—' : m.maxVideos) + ' · 音频≤' + (m.maxAudios === null || m.maxAudios === undefined ? '—' : m.maxAudios) + '</b></span>'
          + '<span class="cp-row"><span>人脸支持</span><b>' + esc(m.face) + '</b></span>'
          + '<span class="cp-row"><span>端口</span><b><code>' + modelEndpoint(m) + '</code> · model ID：<code>' + esc(m.modelId) + (m.altModelId ? ' / ' + esc(m.altModelId) : '') + '</code></b></span>'
          + '</span>' : '')
        + '</button>';
    }).join('');
    renderPortBox();
  }
  function modelPortText(m) {
    if (isExternalModel(m)) {
      return '端口：<code>' + modelEndpoint(m) + '</code> · model ID：<code>' + esc(m.modelId) + (m.altModelId ? ' / ' + esc(m.altModelId) : '') + '</code> · ' + esc(providerLabel(m.provider)) + '「' + esc(m.groupLabel || m.group) + '」key' + (hasProviderKeyForModel(m) ? '已配置' : '未配置') + ' · 本地参考素材另需 zzai key 上传';
    }
    return '端口：<code>' + modelEndpoint(m) + '</code> · model ID：<code>' + esc(m.modelId) + '</code> · 本机用 zzai key 调用';
  }
  function renderPortBox() {
    var box = $('modelPortBox');
    if (!box) return;
    var m = getModel(modSel[modelCtx]);
    box.innerHTML = '<b>' + esc(providerLabel(m.provider)) + ' · ' + esc(m.groupLabel || m.group || '') + '</b> · ' + modelPortText(m)
      + '<br>时长 ' + m.secondsMin + '–' + m.secondsMax + ' 秒' + (isExternalModel(m) && m.segmentSeconds ? '（目标更长自动分段拼接）' : '') + ' · 分辨率 ' + esc(m.resolutions.join(' / '))
      + '<br>人脸：' + esc(m.face)
      + '<br>' + (isExternalModel(m) ? '费用按段价/秒价本地精确计算，改时长/数量实时重算。' : '费用以 zzai 预估接口返回为准，改模型 / 时长 / 分辨率实时重算。');
  }
  function openModelPicker(ctx) {
    if (ctx === 'frame' && frameEffDur() === null) { toast('先上传对标视频读到时长，模型会自动匹配'); return; }
    modelCtx = ctx;
    renderModelPicker();
    var d = $('modelDialog');
    if (d && !d.open) d.showModal();
  }
  function syncModelField(ctx) {
    var fields = document.querySelectorAll('[data-model-field="' + ctx + '"]');
    if (!fields.length) return;
    var m = getModel(modSel[ctx]);
    fields.forEach(function (field) {
      if (ctx === 'sd') {
        field.innerHTML = '<span id="sdModelName">' + esc(m.name) + '</span><span class="sd-chev">▾</span>';
      } else {
        field.innerHTML = '<b>' + esc(m.name) + '</b> <span class="mf-sub">' + esc(m.rankLabel) + ' · ' + esc(providerLabel(m.provider)) + ' · ' + esc(m.resolutions.join('/')) + '</span><span class="mf-change">换模型</span>';
      }
    });
  }
  function syncModule(ctx) {
    syncModelField(ctx);
    var portIds = { gen: 'genPortLine', prod: 'prodPortLine', frame: 'framePortLine', rev: 'revPortLine', wall: 'wallPortLine' };
    var port = $(portIds[ctx]);
    if (port) port.innerHTML = modelPortText(getModel(modSel[ctx]));
    if (ctx === 'gen') renderGenFee();
    if (ctx === 'prod') renderProdFee();
    if (ctx === 'frame') renderFrameFee();
    if (ctx === 'wall') renderTdFee();
    if (ctx === 'sd') syncSdModel();
  }

  /* ================= 模板墙（模板生视频页） ================= */
  function wallCardHtml(w) {
    var tpl = null;
    for (var i = 0; i < TPLS.length; i++) if (TPLS[i].id === w.tpl) { tpl = TPLS[i]; break; }
    var name = tpl ? tpl.name : ('模板 ' + w.tpl);
    return '<article class="wall-card" data-tpl="' + esc(w.tpl) + '" tabindex="0">'
      + '<img class="cover" src="' + esc(w.img) + '" alt="' + esc(name) + '" loading="lazy">'
      + '<video class="wc-video" loop playsinline preload="none" data-vsrc="' + esc(w.video) + '"></video>'
      + '<span class="wc-cat"><span class="c1">' + esc(w.cat) + '</span><span class="c2">带货</span></span>'
      + '<button type="button" class="wc-mute" data-wall-mute aria-label="静音" title="静音">🔊</button>'
      + '<span class="wc-dur">' + esc(w.dur) + '秒</span>'
      + '<span class="wc-prod"><img src="' + esc(w.prod) + '" alt="产品图" loading="lazy"></span>'
      + '<span class="wc-hover"><span class="wc-act" data-act="lines">替换对白</span><span class="wc-act" data-act="product">替换产品</span><span class="wc-act" data-act="person">替换人物</span><span class="wc-act main" data-act="same">做同款</span><span class="wc-act" data-act="scene">替换场景</span><span class="wc-act" data-act="points">替换卖点</span></span>'
      + '</article>';
  }
  /* 本机发布的模板要出现在墙的最前面（A-36）：把 userTpls 映射成墙条目，
     排在内置 WALL 前面；模板详情按 id 查 allTpls（含 userTpls）能找到名字 */
  /* 旧类目 -> 原站 20 类目（本机发布的老模板类目也要映射，筛选才找得到） */
  var TPL_CAT_MAP = { '家居日用': '家居日用', '车载汽配': '汽车用品', '3C数码': '数码家电', '服饰内衣': '服饰鞋包', '鞋靴箱包': '服饰鞋包', '运动户外': '运动户外', '玩具潮玩': '母婴玩具', '宠物用品': '宠物用品', '母婴用品': '母婴玩具', '珠宝配饰': '珠宝配饰', '美妆个护': '美妆个护', '通用': '通用', '生活家电': '数码家电', '其他': '其他', '食品饮料': '食品饮料', '五金工具': '工业品', '健康保健': '健康保健' };
  function tplCatOf(c) { return TPL_CAT_MAP[c] || c; }
  function wallUserEntries() {
    return userTpls.map(function (u) {
      return { tpl: u.id, cat: tplCatOf(u.cat), dur: u.dur, img: u.img, prod: u.prodImg, prodImgs: u.prodImg ? [u.prodImg] : [], video: u.video || '' };
    });
  }
  /* A-42：模板墙分批渲染（原站首批 40 张，无限滚动）：每批 40 张，
     滚到底部（哨兵 IntersectionObserver）或点“加载更多”再追加一批；
     只追加新卡片，不重画已渲染的卡片，免得打断正在懒加载的视频。 */
  var WALL_BATCH = 40;
  var wallShown = WALL_BATCH, tplWallShown = WALL_BATCH;
  var wallCurrentList = [], tplWallCurrentList = [];
  var wallMoreObs = null, tplWallMoreObs = null;
  /* v7.4 S1 竞态：追加一批是同步 DOM 操作，但随后 40 张卡片的视频懒加载
     会形成风暴、主线程忙约数秒；这期间“加载更多”按钮和滚动哨兵可能同时
     触发 showMoreWall（重复追加/状态竞争），CDP 的点击求值也可能被拖慢。
     追加期间置 appending 标志并临时禁用按钮，哨兵/按钮在这 500ms 内触发
     的追加只记一次、500ms 后补追加一次；视频懒加载的触发范围也从 400px
     收窄到 100px，减少屏外视频同时起载。断言不变：仍是 131 张 + “到底啦”。 */
  function renderWall() {
    var grid = $('wallGrid');
    if (!grid) return;
    var cats = $('wallCats');
    if (cats) {
      cats.innerHTML = WALL_CATS.map(function (c) {
        return '<button type="button" class="wall-cat' + (c === wallCat ? ' active' : '') + '" data-cat="' + esc(c) + '">' + esc(c) + '</button>';
      }).join('');
    }
    wallCurrentList = wallUserEntries().concat(WALL).filter(function (w) { return wallCat === '不限类目' || w.cat === wallCat; });
    wallShown = WALL_BATCH;
    grid.innerHTML = wallCurrentList.length ? wallCurrentList.slice(0, wallShown).map(wallCardHtml).join('') : '<div class="empty" style="grid-column:1/-1;padding:30px">当前筛选条件下暂无数据，换个标签试试吧！</div>';
    bindWallVideos(grid);
    renderWallMore('wall');
    bindWallMoreObserver('wall');
  }
  function renderTplWall() {
    var grid = $('tplWallGrid');
    if (!grid) return;
    var cats = $('tplWallCats');
    if (cats) {
      cats.innerHTML = WALL_CATS.map(function (c) {
        return '<button type="button" class="wall-cat' + (c === tplWallCat ? ' active' : '') + '" data-cat="' + esc(c) + '">' + esc(c) + '</button>';
      }).join('');
    }
    tplWallCurrentList = wallUserEntries().concat(WALL).filter(function (w) { return tplWallCat === '不限类目' || w.cat === tplWallCat; });
    tplWallShown = WALL_BATCH;
    grid.innerHTML = tplWallCurrentList.length ? tplWallCurrentList.slice(0, tplWallShown).map(wallCardHtml).join('') : '<div class="empty" style="grid-column:1/-1;padding:30px">当前筛选条件下暂无数据，换个标签试试吧！</div>';
    bindWallVideos(grid);
    renderWallMore('tpl');
    bindWallMoreObserver('tpl');
  }
  var wallAppending = false, tplWallAppending = false; // v7.4 S1：追加进行中标志（见上）
  var wallRetryPending = false, tplWallRetryPending = false; // 哨兵触发的补追加只记一次，防级联
  /* 追加下一批（“加载更多”按钮和滚动哨兵共用入口；已全部显示时是空操作）。
     fromObserver=true 表示滚动哨兵触发：追加进行中时只记一次补追加；
     按钮点击触发（fromObserver 为空）进行中时直接丢弃——按钮在追加期间
     是禁用的，点一次只追加一批。 */
  function showMoreWall(which, fromObserver) {
    var isTpl = which === 'tpl';
    if (isTpl ? tplWallAppending : wallAppending) {
      if (fromObserver && !(isTpl ? tplWallRetryPending : wallRetryPending)) {
        if (isTpl) tplWallRetryPending = true; else wallRetryPending = true;
        setTimeout(function () {
          if (isTpl) tplWallRetryPending = false; else wallRetryPending = false;
          showMoreWall(which, true);
        }, 600);
      }
      return;
    }
    var list = isTpl ? tplWallCurrentList : wallCurrentList;
    var shown = isTpl ? tplWallShown : wallShown;
    if (shown >= list.length) { renderWallMore(which); return; }
    if (isTpl) tplWallAppending = true; else wallAppending = true;
    var grid = $(isTpl ? 'tplWallGrid' : 'wallGrid');
    if (!grid) { if (isTpl) tplWallAppending = false; else wallAppending = false; return; }
    var next = Math.min(list.length, shown + WALL_BATCH);
    var tmp = document.createElement('div');
    tmp.innerHTML = list.slice(shown, next).map(wallCardHtml).join('');
    var nodes = Array.prototype.slice.call(tmp.children);
    nodes.forEach(function (n) { grid.appendChild(n); });
    bindWallVideos(grid, nodes);
    if (isTpl) tplWallShown = next; else wallShown = next;
    renderWallMore(which);
    setTimeout(function () {
      if (isTpl) tplWallAppending = false; else wallAppending = false;
      renderWallMore(which);
    }, 500);
  }
  /* “加载更多”条 + “到底啦”尾巴的显隐：还有剩余才显示加载条，
     全部显示完才显示“到底啦”；筛空时两个都不显示（只留筛空提示） */
  function renderWallMore(which) {
    var isTpl = which === 'tpl';
    var list = isTpl ? tplWallCurrentList : wallCurrentList;
    var shown = isTpl ? tplWallShown : wallShown;
    var hasMore = shown < list.length;
    var wrap = $(isTpl ? 'tplWallMoreWrap' : 'wallMoreWrap');
    var end = $(isTpl ? 'tplWallEnd' : 'wallEnd');
    /* 模板页没有“加载更多”按钮/计数：wrap 只是滚动哨兵，还有剩余时露出来触发自动追加 */
    if (wrap) wrap.style.display = (list.length && hasMore) ? '' : 'none';
    if (end) end.style.display = (list.length && !hasMore) ? '' : 'none';
  }
  /* 滚动到底部自动追加：哨兵是“加载更多”条本身，进入视口附近即追加一批 */
  function bindWallMoreObserver(which) {
    var isTpl = which === 'tpl';
    if (isTpl ? tplWallMoreObs : wallMoreObs) return;
    var wrap = $(isTpl ? 'tplWallMoreWrap' : 'wallMoreWrap');
    if (!wrap || !('IntersectionObserver' in window)) return;
    var obs = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) showMoreWall(which, true); });
    }, { rootMargin: '600px' });
    obs.observe(wrap);
    if (isTpl) tplWallMoreObs = obs; else wallMoreObs = obs;
  }
  function ensureWallVideo(card) {
    if (!card) return null;
    var v = card.querySelector('.wc-video');
    if (!v) return null;
    var src = v.getAttribute('data-vsrc');
    if (src && !v.getAttribute('src')) {
      v.src = src;
      v.load();
      v.addEventListener('loadeddata', function () { v.classList.add('ready'); }, { once: true });
      v.addEventListener('error', function () { v.style.display = 'none'; }, { once: true });
    }
    return v;
  }
  function playWallVideo(card) {
    var v = ensureWallVideo(card);
    if (!v || !v.getAttribute('src')) return;
    card.__wallWantPlay = true;
    var tryPlay = function () {
      if (!card.__wallWantPlay) return;
      var pr = v.play();
      if (pr && pr.catch) pr.catch(function () {});
    };
    if (v.readyState >= 2) tryPlay();
    else {
      v.addEventListener('canplay', tryPlay, { once: true });
      v.addEventListener('loadeddata', tryPlay, { once: true });
    }
  }
  function sweepVisibleWallVideos(cards) {
    var vh = window.innerHeight || document.documentElement.clientHeight || 0;
    Array.prototype.forEach.call(cards || [], function (c) {
      if (!c || !c.getBoundingClientRect) return;
      var r = c.getBoundingClientRect();
      if (r.bottom >= -100 && r.top <= vh + 100 && r.right >= 0 && r.left <= (window.innerWidth || 0)) ensureWallVideo(c);
    });
  }
  function bindWallVideos(grid, nodes) {
    if (!grid) return;
    var cards = nodes || grid.querySelectorAll('.wall-card');
    // 全量重渲染时断开旧 observer，避免旧卡片/重复观察；追加批次复用同一 observer。
    if (!nodes && grid.__wallObs) { grid.__wallObs.disconnect(); grid.__wallObs = null; }
    if ('IntersectionObserver' in window && !grid.__wallObs) {
      grid.__wallObs = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (!en.isIntersecting) return;
          ensureWallVideo(en.target);
          grid.__wallObs.unobserve(en.target);
        });
      }, { rootMargin: '100px' }); // v7.4 S1：400px 会让屏外 40 张卡的视频同时起载，收窄到 100px
    }
    Array.prototype.forEach.call(cards, function (c) {
      if (grid.__wallObs) grid.__wallObs.observe(c);
      if (!c.__wallHover) { c.__wallHover = true;
        c.addEventListener('mouseenter', function () { playWallVideo(c); });
        c.addEventListener('mouseleave', function () {
          c.__wallWantPlay = false;
          var v = c.querySelector('.wc-video'); if (v) v.pause();
        });
      }
    });
    // IO 首次回调可能因渲染/显隐时序错过首屏卡片；下一帧按真实位置补扫，
    // 悬停/静音点击也都会 ensureWallVideo，不再依赖 IO 单点触发。
    if (window.requestAnimationFrame) window.requestAnimationFrame(function () { sweepVisibleWallVideos(cards); });
    else setTimeout(function () { sweepVisibleWallVideos(cards); }, 0);
  }
  function allTpls() {
    var base = (typeof TPLS !== 'undefined' ? TPLS : []).slice();
    userTpls.forEach(function (u) { var c = {}; for (var k in u) c[k] = u[k]; c.cat = tplCatOf(u.cat); base.push(c); });
    return base;
  }
  function curTpl() {
    var list = allTpls();
    for (var i = 0; i < list.length; i++) if (list[i].id === tdTplId) return list[i];
    return list[0] || null;
  }
  /* 沧元模板线自动拼接：kl4 每段 11 秒、vidu 每段 15 秒，段数向上取整，
     总价 = 单价 × 段数（与主进程 cangyuan.planTemplateSegments 同口径） */
  function cyTplPlan(modelKey, target) {
    var m = getModel(modelKey);
    var plan = externalPlan(m, target);
    if (!plan) return null;
    return { unit: m.unitPrice || 0, seg: m.segmentSeconds || m.secondsMax, count: plan.count, cost: plan.cost, segmentSeconds: plan.segmentSeconds };
  }
  function tdTargetSeconds(t) {
    var v = parseInt(($('tdTargetDur') || {}).value, 10) || 0;
    return v > 0 ? v : t.dur;
  }
  function renderTdFee() {
    var t = curTpl();
    if (!t) return;
    var c = Math.max(1, Math.min(50, parseInt(($('tdCount') || {}).value, 10) || 1));
    var m = getModel(modSel.wall);
    autoFitRes('wall');
    var res = effRes('wall');
    var ratio = activeSegVal('tdRatioSeg', 'data-td-ratio') || '9:16';
    var targetDur = tdTargetSeconds(t);
    var est = requestUnitEst('wall', { modelKey: m.key, seconds: targetDur, res: res, ratio: ratio, prompt: estPromptFor('wall', { dur: targetDur }) });
    var resNote = $('wallResNote');
    if (resNote) resNote.textContent = resNoteText('wall');
    var box = $('tdFeeBox');
    if (!box) return;
    var genLine, totalLine;
    var cyPlan = cyTplPlan(m.key, targetDur);
    if (cyPlan) {
      genLine = esc(m.name) + ' · 目标 ' + targetDur + ' 秒 = ' + cyPlan.count + ' 段（' + cyPlan.segmentSeconds.join('+') + ' 秒）= ¥' + cyPlan.cost.toFixed(2) + '/条 × ' + c + ' 条（自动拼接）';
      totalLine = '约 ¥' + (cyPlan.cost * c + decomposeFeeEst()).toFixed(2);
    } else if (est.state === 'ok') {
      genLine = esc(m.name) + ' · ' + res + ' 单条预估 ' + unitFeeText(est) + ' × ' + targetDur + ' 秒 × ' + c + ' 条';
      totalLine = totalFeeText(est, c, decomposeFeeEst(), false);
    } else if (est.state === 'pending') {
      genLine = esc(m.name) + ' · ' + res + ' 正在预估…';
      totalLine = '正在预估…';
    } else {
      genLine = esc(m.name) + ' · ' + res + ' ' + (est.noKey ? '配置 zzai key 后显示预估费用' : '预估接口暂不可用，每秒价：' + esc(m.priceRange));
      totalLine = '—';
    }
    box.innerHTML = '<div class="fr"><span>拆解重写:</span><b>模板拆解 + 提示词重写</b><span class="ret">' + decomposeFeeText() + '</span></div>'
      + '<div class="fr"><span>视频生成:</span><b>' + genLine + '</b><span class="ret">失败退还</span></div>'
      + '<div class="fr"><span>预计费用:</span><b>' + totalLine + '</b><span class="ret">含拆解重写费（一次拆解共用，金额见上行）· 改模型 / 分辨率 / 数量实时重算</span></div>';
  }
  /* 模板产品素材（原站样式）：60×60 方形缩略图排在“+”框左侧，中央叠加
     白色垃圾桶删除按钮，不显示文件名/大小；配额三段式 (9图 0视 0音），
     每加一张图减 1 图，删图加回来。只做显示和扣减，不拦提交。 */
  var TD_TRASH_SVG = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6"/></svg>';
  function tdMediaKind(f) {
    /* v7.3：按 MIME 判类型（跟网页版 f.type.indexOf('image/') 同口径），扩展名只作兜底。
       旧实现只认 6 种图片扩展名，.jfif、.heic、.tif、无扩展名一律判成音频显示成 ♪。
       原生对话框返回的 type 由主进程按扩展名映射给出（main.js MIME_BY_EXT，含
       jfif/heic/tif）；e2e 桩也按同样映射补 type。 */
    var t = (f.type || '').toLowerCase();
    if (t.indexOf('image/') === 0) return 'img';
    if (t.indexOf('video/') === 0) return 'video';
    if (t.indexOf('audio/') === 0) return 'audio';
    var n = (f.name || '').toLowerCase();
    if (/\.(png|jpe?g|jfif|gif|webp|bmp|avif|heic|heif|tiff?|svg)$/.test(n)) return 'img';
    if (/\.(mp4|mov|mkv|webm)$/.test(n)) return 'video';
    return 'audio';
  }
  function renderTdMedia() {
    var box = $('tdProdMediaChips');
    if (box) box.innerHTML = tdRefs.media.map(function (x, i) {
      var k = tdMediaKind(x);
      var inner = k === 'img' ? '<img src="' + esc(fileUrl(x.path)) + '" alt="">'
        : (k === 'video' ? '<video src="' + esc(fileUrl(x.path)) + '" muted playsinline preload="metadata"></video>'
        : '<span class="td-thumb-audio">♪</span>');
      return '<span class="td-thumb">' + inner + '<button type="button" class="td-thumb-del" data-tdmedia-del="' + i + '" aria-label="删除这张素材">' + TD_TRASH_SVG + '</button></span>';
    }).join('');
    var note = $('tdMatNote');
    if (note) note.textContent = '(' + Math.max(0, 9 - tdRefs.media.length) + '图 0视 0音)';
    /* R-T1（2026-12-09）：模板弹窗照抄商品页的 3–5 张引导——0 张显示静态
       建议，≥1 张按张数分级提示（prodImgNoteText，与商品页同一文案） */
    var tin = $('tdImgNote');
    if (tin) tin.textContent = tdRefs.media.length ? prodImgNoteText(tdRefs.media.length) : '产品图建议 3–5 张：1 张模型看不懂外观，太多会理解混乱';
  }
  function renderTdFav() {
    var on = !!favTpls[tdTplId];
    var star = $('tdFavStar'), txt = $('tdFavText'), btn = $('tdFavBtn');
    if (star) star.textContent = on ? '★' : '☆';
    if (txt) txt.textContent = on ? '取消收藏' : '加入收藏';
    if (btn) btn.classList.toggle('is-active', on);
  }
  function openTplDetail(tplId, act) {
    tdTplId = tplId; tdAct = act || 'same';
    tdRefs = { media: [], person: null, scene: null };
    var t = curTpl();
    if (!t) return;
    /* A-08：打开详情时按模板时长过滤模型弹窗 */
    modelFilterDur = t.dur;
    /* R-T4（2026-12-09）：当前已选模型不支持该模板时长时，打开时就自动切
       到第一个适配的模型（照抄框架页 fit 逻辑），而不是等到提交时才 toast
       拦下——提交处的事后校验随之删掉（见 tdStartBtn）。 */
    (function () {
      var cur = getModel(modSel.wall);
      if (modelSupportsPurpose(cur, 'template') && modelDurationFits(cur, t.dur)) return;
      var fit = MODELS.filter(function (m) { return modelSupportsPurpose(m, 'template') && !m.legacy && modelDurationFits(m, t.dur); });
      if (fit.length) modSel.wall = fit[0].key;
    })();
    renderTdFav();
    ['tdProdName','tdDesc'].forEach(function (id) { var e = $(id); if (e) e.value = ''; });
    var tdCnt = $('tdCount'); if (tdCnt) tdCnt.value = 1;
    var nameEl = $('tdTitle');
    if (nameEl) nameEl.textContent = t.name;
    var catEl = $('tdCatVal');
    if (catEl) catEl.textContent = t.cat;
    var catTag = $('tdCatTag');
    if (catTag) catTag.textContent = t.cat;
    var durEl = $('tdDurVal');
    if (durEl) durEl.textContent = t.dur + '秒';
    /* v7.3：左侧“产品图”改成纵向缩略图列表（原站 3 张，咱们之前只有 1 张）。
       本条产品图排第一，其余是同类目补图（见 templates.js _prodImgsFor）；
       本机发布的模板只有 1 张时只显示 1 张。 */
    var prodBox = $('tdProdImgs');
    if (prodBox) {
      var imgs = (t.prodImgs && t.prodImgs.length) ? t.prodImgs : (t.prodImg ? [t.prodImg] : []);
      prodBox.innerHTML = imgs.map(function (src, i) {
        return '<img src="' + esc(src) + '" alt="模板产品图' + (i + 1) + '">';
      }).join('');
    }
    var coverEl = $('tdCover');
    if (coverEl) coverEl.src = t.img;
    var vidEl = $('tdVideo');
    tdVideoFailed = false;
    if (vidEl) {
      try { vidEl.pause(); } catch (e) {}
      vidEl.classList.remove('on');
      vidEl.loop = true;
      vidEl.muted = false;
      vidEl.volume = 1;
      vidEl.removeAttribute('src');
      if (t.video) { vidEl.src = t.video; vidEl.load(); }
    }
    /* 演示视频控制栏 / 时间 / 进度条复位：时间 0:00 / 总时长，进度 0，
       缓冲圈先显示（有视频才缓冲），中央 ▶，控制栏播放键 ▶，声音开 */
    var playerEl = $('tdPlayer');
    if (playerEl) playerEl.classList.remove('playing', 'hide-ctl');
    tdSetTime(0, t.dur || 0);
    tdSetProgress(0);
    tdShowBuffer(!!t.video);
    var playBtn = $('tdPlayBtn');
    if (playBtn) playBtn.style.display = '';
    var playIcon = $('tdPlayIcon');
    if (playIcon) playIcon.textContent = '▶';
    var ctlIcon = $('tdCtlPlayIcon');
    if (ctlIcon) ctlIcon.textContent = '▶';
    var ctlVol = $('tdCtlVol');
    if (ctlVol) { ctlVol.textContent = '🔊'; ctlVol.setAttribute('aria-label', '静音'); }
    var loopTgl = $('tdLoopToggle');
    if (loopTgl) loopTgl.textContent = '循环播放：开';
    var moreMenu = $('tdMoreMenu');
    if (moreMenu) moreMenu.classList.add('hidden');
    var structNote = $('tdStructNote');
    if (structNote) structNote.textContent = t.prompt ? ('提示词全文（原站模板 ' + (t.origId || t.id) + '，' + t.prompt.length + ' 字）：\n' + t.prompt) : (t.struct ? ('镜头结构：' + t.struct) : '提示词未同步（原站提示词全文未取到）；提交时只按你的产品素材、商品名和描述生成，不编造原提示词。');
    var durFollow = $('tdDurFollow');
    if (durFollow) durFollow.textContent = '跟随模板「' + t.name + '」· ' + t.dur + ' 秒（不可改）';
    var pc = $('prodCountry'), tc = $('tdCountry');
    if (pc && tc && !tc.options.length) tc.innerHTML = pc.innerHTML;
    var pl = $('prodLang'), tl = $('tdLang');
    if (pl && tl && !tl.options.length) tl.innerHTML = pl.innerHTML;
    var mediaChips = $('tdProdMediaChips');
    if (mediaChips) renderTdMedia();
    var pChip = $('tdPersonImgChip');
    if (pChip) pChip.innerHTML = '';
    var sChip = $('tdSceneImgChip');
    if (sChip) sChip.innerHTML = '';
    syncModelField('wall');
    /* v7.4：先 tdApplyAct（操作提示 toast），再 renderTdFee——renderTdFee
       里 autoFitRes 在分辨率被自动纠正时会 toast（“MiniMax H3 稳定③ 没有
       720P 这一档，已自动改成 768P”）。之前顺序反了：纠正 toast 刚出来就
       被做同款提示 toast 盖掉，用户永远看不到纠正。 */
    var d = $('tplDialog');
    if (d && !d.open) d.showModal();
    tdApplyAct(tdAct);
    renderTdFee();
    /* 原站行为：点开弹窗，演示视频缓冲好后自己开始播（有声音，音量 100，
       不静音）。play() 在点模板卡片的手势链里同步调起，通常直接放行；
       若被浏览器的自动播放策略拒掉（NotAllowedError），不偷偷改静音播
       （原站不静音），只留 ▶ 播放按钮 + 提示，等用户点一下再播 */
    if (t.video && vidEl) tdAutoplay(vidEl);
  }
  function tdFmtTime(s) { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function tdSetTime(cur, dur) {
    var el = $('tdTimeText');
    if (el) el.textContent = tdFmtTime(cur) + ' / ' + tdFmtTime(dur);
  }
  function tdSetProgress(frac) {
    var el = $('tdProgressFill');
    if (el) el.style.width = (Math.max(0, Math.min(1, frac || 0)) * 100).toFixed(1) + '%';
  }
  function tdShowBuffer(show) {
    var el = $('tdBuffer');
    if (el) el.classList.toggle('hidden', !show);
  }
  function tdAutoplay(v) {
    var p = null;
    try { p = v.play(); } catch (e) { p = null; }
    if (p && p.catch) p.catch(function () {
      tdShowBuffer(false);
      var ic = $('tdPlayIcon'); if (ic) ic.textContent = '▶';
      var ci = $('tdCtlPlayIcon'); if (ci) ci.textContent = '▶';
      toast('演示视频需点一下 ▶ 才能播放（浏览器拦下了自动播放）');
    });
  }
  function tdTogglePlay() {
    var t = curTpl();
    var v = $('tdVideo');
    if (!t || !t.video || !v || !v.src) { toast('这个模板没有演示视频'); return; }
    if (tdVideoFailed) { toast('演示视频加载失败，正在显示封面图'); return; }
    if (v.paused) tdAutoplay(v);
    else v.pause();
  }
  function tdArmHideCtl() {
    clearTimeout(tdCtlTimer);
    tdCtlTimer = setTimeout(function () {
      var v = $('tdVideo'), pl = $('tdPlayer');
      if (v && !v.paused && pl) pl.classList.add('hide-ctl');
    }, 3000);
  }
  function tdShowCtl() {
    var pl = $('tdPlayer');
    if (pl) pl.classList.remove('hide-ctl');
    tdArmHideCtl();
  }
  function tdApplyAct(act) {
    var map = { same: 'tdProdName', product: 'tdProdName', person: 'tdPersonField', scene: 'tdSceneImg', lines: 'tdDesc', points: 'tdProdName' };
    var msgs = {
      same: '做同款：框架、节奏、镜头全按这个模板，填上你的商品名称就能提交',
      product: '替换产品：改商品名称和产品素材，画面里的产品就换成你的',
      person: '替换人物：上传人物设定图，出镜人物换成图里的人',
      scene: '替换场景：上传场景设定图，场景换成图里的环境',
      lines: '替换对白：改产品描述，口播按你的描述重写',
      points: '替换卖点：把卖点堆进商品名称，模型才知道卖什么、给谁用',
    };
    var id = map[act] || 'tdProdName';
    var el = $(id);
    if (el) {
      el.classList.remove('td-flash');
      void el.offsetWidth;
      el.classList.add('td-flash');
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (el.focus) el.focus({ preventScroll: true });
    }
    if (msgs[act]) toast(msgs[act]);
  }

  /* ================= 视频生成页 ================= */
  function renderGenFee() {
    var m = getModel(modSel.gen);
    var d = Math.max(1, parseInt(($('genDur') || {}).value, 10) || 10);
    var c = Math.max(1, Math.min(50, parseInt(($('genCount') || {}).value, 10) || 1));
    var warn = '';
    if (isExternalModel(m)) {
      var gp = externalPlan(m, d);
      warn = m.name + ' 自动分段拼接：' + gp.count + ' 段（' + gp.segmentSeconds.join('+') + ' 秒），参考图最多 ' + (m.maxImages || 9) + ' 张。';
    }
    else if (m.secondsAllowed && m.secondsAllowed.indexOf(String(d)) === -1) warn = m.name + ' 只支持 ' + m.secondsAllowed.join(' / ') + ' 秒，其他时长提交会被拦下，请改成这三档之一。';
    else if (d > m.secondsMax) warn = '时长 ' + d + ' 秒超过 ' + m.name + ' 上限 ' + m.secondsMax + ' 秒，请改短或换模型。';
    else if (d < m.secondsMin) warn = '时长 ' + d + ' 秒低于 ' + m.name + ' 下限 ' + m.secondsMin + ' 秒。';
    var note = $('genDurNote');
    if (note) note.textContent = warn || ('当前模型支持 ' + m.secondsMin + '–' + m.secondsMax + ' 秒 · ' + m.resolutions.join(' / '));
    autoFitRes('gen');
    var res = effRes('gen');
    var ratio = activeSegVal('genRatioSeg', 'data-gen-ratio') || '9:16';
    var est = requestUnitEst('gen', { modelKey: m.key, seconds: d, res: res, ratio: ratio, prompt: estPromptFor('gen') });
    var resNote = $('genResNote');
    if (resNote) resNote.textContent = resNoteText('gen');
    var feeText, totalText;
    if (est.state === 'ok') {
      feeText = m.name + ' · ' + res + ' 单条预估 ' + unitFeeText(est) + ' × ' + d + ' 秒 × ' + c + ' 条';
      totalText = totalFeeText(est, c, 0, false);
    } else if (est.state === 'pending') {
      feeText = m.name + ' · ' + res + ' 正在预估…';
      totalText = '正在预估…';
    } else {
      feeText = m.name + ' · ' + res + ' ' + (est.noKey ? '配置 zzai key 后显示预估费用' : '预估接口暂不可用，每秒价：' + m.priceRange);
      totalText = '—';
    }
    var box = $('genFeeBox');
    if (box) box.innerHTML = feeHtml('gen', { decompose: false, durText: d + ' 秒', count: c, saveTip: true, feeText: feeText, totalLabel: '预计费用：', totalText: totalText });
    var mn = $('genMatNote');
    if (mn) mn.innerHTML = '添加素材 (还可上传 <b>' + Math.max(0, Math.min(9, m.maxImages || 9) - genRefs.length) + '</b>图 <b>0</b>视 <b>0</b>音) ' + (modelSupportsFace(m) ? '<span style="color:var(--red);font-weight:700">(支持人脸)</span>' : '<span style="color:var(--red);font-weight:700">(不支持人脸，参考图里不能有人脸)</span>');
    var fw = $('genFaceWarn');
    if (fw) fw.classList.toggle('hidden', modelSupportsFace(m));
    var gsb = $('genSubmitBtn');
    if (gsb) gsb.disabled = !!submitLocks['genSubmitBtn'] || !(($('genPrompt') || {}).value || '').trim();
  }
  function renderGenRefs() {
    var box = $('genRefChips');
    if (!box) return;
    box.innerHTML = genRefs.map(function (r, i) {
      return '<span class="chip"><img src="' + esc(fileUrl(r.path)) + '" alt="">' + esc(r.name) + ' <b data-genref-del="' + i + '">×</b></span>';
    }).join('');
    renderGenFee();
  }
  async function submitGen() {
    var m = getModel(modSel.gen);
    if (!ensureModelKeys(m, true)) return;
    var prompt = ($('genPrompt') || {}).value || '';
    if (!prompt.trim()) { toast('请先写提示词（描述视频主体、动作、场景、镜头和风格）'); return; }
    var d = Math.max(1, parseInt(($('genDur') || {}).value, 10) || 10);
    var c = Math.max(1, Math.min(50, parseInt(($('genCount') || {}).value, 10) || 1));
    if (prompt.length > 4950) { toast('提示词超过 4950 字，请先删减'); return; }
    if (!isExternalModel(m) && m.secondsAllowed && m.secondsAllowed.indexOf(String(d)) === -1) { toast(m.name + ' 只支持 ' + m.secondsAllowed.join(' / ') + ' 秒'); return; }
    if (!isExternalModel(m) && d > m.secondsMax) { toast('时长超过 ' + m.name + ' 上限 ' + m.secondsMax + ' 秒'); return; }
    if (!isExternalModel(m) && d < m.secondsMin) { toast('时长低于 ' + m.name + ' 下限 ' + m.secondsMin + ' 秒'); return; }
    if (isExternalModel(m) && !genRefs.length) { toast(m.name + ' 至少需要 1 张参考图'); return; }
    if (isExternalModel(m) && genRefs.length > (m.maxImages || 9)) toast(m.name + ' 参考图最多 ' + m.maxImages + ' 张，超出部分不会带');
    autoFitRes('gen');
    var res = effRes('gen');
    var ratio = activeSegVal('genRatioSeg', 'data-gen-ratio') || '9:16';
    /* 单条预估 = /estimate 返回的整条金额（模型/时长/分辨率/比例），不是写死的
       MiniMax 单价 × 时长。正在估时拦下请用户稍等；估失败时记 null、按实际扣费结算。 */
    if (estUnitPending(m.key, d, res, ratio)) { toast('正在预估费用，请稍等'); return; }
    var est = estUnitNow(m.key, d, res, ratio);
    if (!lockBtn('genSubmitBtn')) return;
    try {
      var r = await window.api.createTasks({ clientRequestId: newClientRequestId(), kind: 'gen', name: '视频生成 · ' + d + ' 秒', modelKey: m.key, duration: d, count: c, quality: res.toLowerCase(), ratio: ratio, refImages: genRefs.slice(), kindData: { prompt: prompt }, estCost: est === null ? undefined : est, confirmed: true });
      if (!r.ok) { toast(r.error || '建任务失败'); return; }
      toast('已加入队列：' + (r.tasks || []).length + ' 条任务' + (est === null ? '' : '，每条预计 ' + unitFeeText(estUnitEntry(m.key, d, res, ratio))) + '，开始生成后可在右侧任务列表查看进度');
      enqueueAutoStart((r.tasks || []).map(function (t) { return t.id; }));
      renderModList('gen');
      var tasksEl = $('genTaskList');
      if (tasksEl) tasksEl.scrollIntoView({ block: 'nearest' });
    } finally { unlockBtn('genSubmitBtn'); renderGenFee(); }
  }

  /* ================= 商品生视频页（自由结构创作，与网页版一致） ================= */
  function prodRecipeName() { return prodState.recipe >= 0 ? PROD_RECIPES[prodState.recipe].name : ''; }
  function prodSetLenMode(mode) {
    prodState.lenMode = mode === 'long' ? 'long' : 'short';
    document.querySelectorAll('[data-prod-len]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-prod-len') === prodState.lenMode); });
    if (prodState.lenMode === 'long') {
      prodState.dur = 46;
      modRes.prod = '480P';
      document.querySelectorAll('#prodRatioSeg button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-prod-ratio') === '9:16'); });
      var rs = $('prodResSel'); if (rs) rs.value = '480P';
    } else { prodState.dur = 5; modRes.prod = '720P'; var rs2 = $('prodResSel'); if (rs2) rs2.value = '720P'; }
    renderProdFee();
  }
  function prodClampDur(notify) {
    var m = getModel(modSel.prod);
    if (prodState.lenMode === 'long') { prodState.dur = Math.max(46, Math.min(165, Math.round(prodState.dur) || 46)); return ''; }
    var max = isExternalModel(m) ? 30 : Math.min(30, m.secondsMax || 30);
    var d = Math.max(5, Math.min(30, Math.round(prodState.dur) || 5));
    var note = '';
    if (d > max) { note = '时长已按 ' + m.name + ' 上限自动钳到 ' + max + ' 秒，不会提交超限时长。'; d = max; }
    if ((m.key === 'minimax' || m.key === 'minimax-std') && [5, 10, 15].indexOf(d) === -1) { var snapped = d >= 15 ? 15 : (d >= 10 ? 10 : 5); note = 'MiniMax H3 只支持 5 / 10 / 15 秒，时长已自动调整为 ' + snapped + ' 秒。'; d = snapped; }
    if (d !== prodState.dur) { prodState.dur = d; if (notify && note) toast(note); }
    return note;
  }
  function prodRecipeCardsHtml() {
    return PROD_RECIPES.map(function (r, i) {
      return '<button type="button" class="prod-recipe-card' + (prodState.recipe === i ? ' selected' : '') + '" data-prod-recipe="' + i + '">'
        + '<span class="pr-head"><span class="pr-name">' + esc(r.name) + '</span>' + (r.name === '外星人科普带货' ? '<span class="pr-tag">固定人物</span>' : '') + '<span class="pr-count">' + r.structs.length + '段</span></span>'
        + '<span class="pr-chain">' + esc(r.structs.join(' → ')) + '</span></button>';
    }).join('');
  }
  function renderProdStructs() {
    var seg = $('prodModeSeg');
    if (seg) Array.prototype.forEach.call(seg.querySelectorAll('[data-prod-mode]'), function (b) { b.classList.toggle('active', b.getAttribute('data-prod-mode') === prodState.mode); });
    var free = prodState.mode === 'free';
    var ra = $('prodRecipeArea'); if (ra) ra.classList.toggle('hidden', free);
    var fa = $('prodFreeArea'); if (fa) fa.classList.toggle('hidden', !free);
    var cb = $('prodClearBtn'); if (cb) cb.classList.toggle('hidden', !free);
    var inline = $('prodRecipeGridInline'); if (inline) inline.innerHTML = prodRecipeCardsHtml();
    var st = $('prodSelTitle'); if (st) st.textContent = '已选结构 ' + prodState.structs.length + '/' + PROD_MAX_STRUCT;
    var sc = $('prodSelCount'); if (sc) sc.textContent = '已选 ' + prodState.structs.length + '/' + PROD_MAX_STRUCT;
    var list = $('prodSelList');
    if (list) {
      if (!prodState.structs.length) {
        list.innerHTML = '<div class="r11-preview-ph" style="padding:14px"><b>还没有选结构</b>' + (free ? '点下方「＋ 自由添加 / 搭配结构」添加，或切到「一键套用配方」套一套。' : '点上方任意配方卡套用一套。') + '</div>';
      } else if (free) {
        list.innerHTML = prodState.structs.map(function (s, i) {
          return '<div class="prod-free-card"><span class="num">' + (i + 1) + '</span><span class="nm">' + esc(s) + '</span>'
            + '<button class="btn small" type="button" data-prod-move="-1" data-idx="' + i + '"' + (i === 0 ? ' disabled' : '') + '>上移</button>'
            + '<button class="btn small" type="button" data-prod-move="1" data-idx="' + i + '"' + (i === prodState.structs.length - 1 ? ' disabled' : '') + '>下移</button>'
            + '<button class="btn small danger" type="button" data-prod-remove="' + i + '">移除</button></div>';
        }).join('');
      } else {
        list.innerHTML = '<div class="prod-sel-chips">' + prodState.structs.map(function (s, i) { return '<span class="prod-sel-chip">' + (i + 1) + '. ' + esc(s) + '</span>'; }).join('') + '</div>';
      }
    }
    var ord = $('prodSelOrder'); if (ord) ord.textContent = '当前顺序：' + (prodState.structs.length ? prodState.structs.join(' → ') : '未选择');
    renderProdFee();
  }
  function prodFreeChanged() { prodState.recipe = -1; renderProdStructs(); }
  function applyProdRecipe(i) {
    if (!PROD_RECIPES[i]) return;
    prodState.recipe = i;
    prodState.structs = PROD_RECIPES[i].structs.slice();
    prodState.mode = 'recipe';
    renderProdStructs();
    toast('已套用「' + PROD_RECIPES[i].name + '」');
  }
  function renderProdDraft() {
    var counts = {};
    prodDraft.forEach(function (s) { counts[s] = (counts[s] || 0) + 1; });
    var grid = $('prodStructGrid');
    if (grid) grid.innerHTML = PROD_STRUCT60.map(function (s) {
      var n = counts[s] || 0;
      return '<button type="button" class="prod-struct-btn" data-prod-addstruct="' + esc(s) + '">' + esc(s) + (n ? '<span class="xn">×' + n + '</span>' : '') + '</button>';
    }).join('');
    var t = $('prodDraftTitle'); if (t) t.textContent = '已选结构（' + prodDraft.length + '/' + PROD_MAX_STRUCT + '）';
    var sl = $('prodStructSelList');
    if (sl) sl.innerHTML = prodDraft.length ? prodDraft.map(function (s, i) {
      return '<div class="prod-draft-row"><span class="num">' + (i + 1) + '</span><span class="nm">' + esc(s) + '</span><button type="button" data-prod-draft-del="' + i + '" aria-label="删除 ' + esc(s) + '">×</button></div>';
    }).join('') : '<div style="font-size:12.5px;color:var(--muted)">还没有选结构，点左侧添加。</div>';
    var cf = $('prodStructConfirmBtn'); if (cf) cf.textContent = '确认搭配（' + prodDraft.length + '个结构）';
  }
  /* 商品图张数分级提示（与网页版一致） */
  function prodImgNoteText(n) {
    if (!n) return '';
    if (n === 1) return '只传了 1 张：模型对产品外观理解不够，建议补到 3–5 张。';
    if (n <= 5) return '已传 ' + n + ' 张，正好在 3–5 张的最佳范围。';
    return '已传 ' + n + ' 张：超过 5 张模型容易理解混乱，建议删到 3–5 张。';
  }
  function renderProdFee() {
    var c = Math.max(1, Math.min(50, parseInt(($('prodCount') || {}).value, 10) || 1));
    var clampNote = prodClampDur(true);
    var range = $('prodDurRange');
    var m = getModel(modSel.prod);
    if (range) { if (prodState.lenMode === 'long') { range.min = '46'; range.max = '165'; } else { range.min = '5'; range.max = String(isExternalModel(m) ? 30 : Math.min(30, m.secondsMax || 30)); } range.step = '1'; range.value = String(prodState.dur); }
    var pdl = $('prodDurLabel'); if (pdl) pdl.textContent = prodState.lenMode === 'long' ? '时长（秒）46-165s' : '时长（秒）5-30s';
    var dv = $('prodDurVal'); if (dv) dv.textContent = prodState.dur + ' 秒';
    var dn = $('prodDurNote'); if (dn) dn.textContent = prodState.lenMode === 'long' ? ('长视频 46–165 秒，当前 ' + prodState.dur + ' 秒') : (clampNote || ('当前模型 ' + m.name + ' 支持 ' + m.secondsMin + '–' + m.secondsMax + ' 秒' + (isExternalModel(m) && m.segmentSeconds ? '（约 ' + m.segmentSeconds + ' 秒/段，目标更长自动分段拼接）' : '') + '；时长不能超过模型上限，超了会自动钳到上限。'));
    var resNote = $('prodResNote');
    if (resNote) resNote.textContent = resNoteText('prod');
    var mn2 = $('prodModelNote');
    if (mn2) mn2.textContent = (m.supportsFace ? '当前模型支持人脸，可传人物设定图固定出镜人物。' : '当前模型不支持人脸：商品素材和人物设定图里都不能出现人脸，否则生成失败（失败退费）。');
    var fl = $('prodFaceLabel'); if (fl) fl.textContent = m.supportsFace ? '当前模型支持人脸' : '当前模型不支持人脸';
    var ic = $('prodImgCount'); if (ic) ic.textContent = String(prodState.imgs.length);
    var pc = $('prodPersonCount'); if (pc) pc.textContent = prodState.personImg ? '1' : '0';
    var scc = $('prodSceneCount'); if (scc) scc.textContent = prodState.sceneImg ? '1' : '0';
    var nc = $('prodNameCount'); if (nc) nc.textContent = (($('prodName') || {}).value || '').length + '/100';
    var box = $('prodFeeBox');
    if (!box) return;
    box.classList.toggle('hidden', !prodState.imgs.length);
    autoFitRes('prod');
    var res = effRes('prod');
    var ratio = activeSegVal('prodRatioSeg', 'data-prod-ratio') || '9:16';
    var rn = prodRecipeName();
    var est = prodState.lenMode === 'long' ? longFeeEst('prod', m, prodState.dur, res, ratio) : requestUnitEst('prod', { modelKey: m.key, seconds: prodState.dur, res: res, ratio: ratio, prompt: estPromptFor('prod', { dur: prodState.dur, structText: (rn ? '配方「' + rn + '」' : '自由搭配') + '：' + prodState.structs.join(' → ') }) });
    var genFee = null, total = null;
    if (est.state === 'ok') { genFee = Math.round(est.amount * c * 100) / 100; total = genFee; }
    var feeText = est.state === 'ok' ? totalFeeText(est, c, 0, false)
      : (est.state === 'pending' ? '正在预估…'
      : (est.noKey ? '配置对应 key 后显示预估费用' : '预估接口暂不可用，每秒价：' + m.priceRange));
    var totalText = est.state === 'ok' ? totalFeeText(est, c, 0, false) : (est.state === 'pending' ? '正在预估…' : '—');
    box.innerHTML = feeHtml('prod', { decompose: true, decomposeFee: 0, durText: prodState.dur + ' 秒', count: c, saveTip: true, feeText: feeText, totalLabel: '预计费用：', totalText: totalText, noteText: '生成费：' + m.name + ' · ' + res + ' 单条预估 ' + (est.state === 'ok' ? unitFeeText(est) : '—') + ' × ' + prodState.dur + ' 秒 × ' + c + ' 条；拆解重写为本机规则拼装、不调 AI，¥0.00；生成失败自动退还生成费，未生成不扣费。' });
    var pb2 = $('prodSubmitBtn');
    if (pb2) {
      if (!prodState.imgs.length) { pb2.disabled = true; pb2.textContent = '请先上传商品素材'; }
      else if (!prodState.structs.length) { pb2.disabled = true; pb2.textContent = '请先选择视频结构'; }
      else if (!(($('prodName') || {}).value || '').trim()) { pb2.disabled = true; pb2.textContent = '请先填商品名称'; }
      else { pb2.disabled = false; pb2.textContent = total === null ? '提交生成' : '提交生成 ' + (rangeOf(est) ? totalText : '约 ¥' + total.toFixed(2)); }
      if (submitLocks['prodSubmitBtn']) pb2.disabled = true; // 提交在途时费用重渲染不能解锁
    }
    var mn = $('prodImgNote');
    if (mn) mn.textContent = prodImgNoteText(prodState.imgs.length);
    var ql = $('prodQuotaLabel');
    if (ql) ql.textContent = prodState.lenMode === 'long' ? ('剩' + Math.max(0, 9 - prodState.imgs.length) + '图0视1音') : ('剩余 ' + Math.max(0, 9 - prodState.imgs.length) + '图/1视/0音');
    var pln = $('prodLongNote');
    if (pln) { pln.textContent = prodState.lenMode === 'long' ? longNoteText(m, prodState.dur, est.state === 'ok' ? est.amount : null) : ''; pln.classList.toggle('hidden', prodState.lenMode !== 'long'); }
  }
  /* ================= 拆解重写 ================= */
  /* 原站模板生成的第一步（拆解 10 算力）：先把模板/结构拆出来，再按用户
     产品重写提示词，然后才生成。咱们之前是模板提示词 + 产品图直接发给
     模型，提示词太弱（只写“模板：零食大礼包开箱……商品：二锅头”），模型
     直接照着模板原样出了零食。重写后的提示词必须做到：保留原模板的叙事
     节奏、营销结构与镜头结构；把原产品全部换成用户产品（写明产品名）；
     每一镜都出现用户产品、产品清晰可辨认；卖点按用户填的写。
     R-T2/R-T3/R-T6（2026-12-09，模板精准对照 CKB-TEMPLATE-PRECISE.md）：
     ①逐拍写：模板 struct 的 4 个节拍（“A → B → C → D”）拆开，逐拍写画面
       要求，每拍写明出现我的产品、做什么（节拍名就是动作），卖点按节拍
       轮流分配；节拍名之外的分镜细节不编——模板数据里没有逐镜头的真实
       描述。N-T1/N-T3（2026-12-09）：本地反推管线已接进来——模板第一
       次使用时现场拆演示视频（场景检测切镜 + 逐镜视觉描述 + ASR 对白，
       见 src/templateDecompose.js），拆完按模板 ID 缓存；2026-12-10 按
       产品重写：拆解的原始 desc/dialogue 是模板原产品内容，绝不能直接
       进生成提示词——提交前先调 runTplRewrite（一次聊天调用）按用户
       产品把每镜整个重写（只保留起止时间、节拍名、运镜、节奏），重写后
       的镜头才进这里（o.shots）；重写失败时 o.shots 为 null，回落到下面
       R-T2 逐拍写。原始 desc/dialogue 没有任何路径能进提示词。
     ②删否定句：模型从没见过模板原产品（模板演示视频不发给模型），“不得
       出现模板「XXX」里的原产品”是对空气下命令，删掉，改成正面描述。
     ③口播要点：按产品描述/卖点拆 2–3 句放进提示词，让模型按卖点说，不
       自己编；没填描述时不编口播。
     只做规则拼装，不调新接口；产品图另随请求发出（refImages）。
     结构数据全部取现成的（模板的 struct、商品结构的 name/desc、对标视频
     本身），不凭空编结构；原产品没有单独字段时，用模板名/对标视频指代。 */
  function buildRewritePrompt(o) {
    var prod = (o.prodName || '').trim();
    var sell = (o.desc || '').trim();
    var hasImg = !!o.hasProdImg;
    var prodRef = prod || (hasImg ? '随附产品图中的产品' : '');
    var parts = [];
    parts.push('按以下要求生成一条' + (o.dur ? o.dur + '秒' : '') + '带货短视频，只输出视频画面，不要加任何文字说明：');
    if (o.keepText) parts.push(o.keepText);
    /* 卖点拆句：按中文标点切，口播要点和按节拍分配都用它 */
    var sellPts = sell ? sell.split(/[，、；。！？\n]+/).map(function (s) { return s.trim(); }).filter(Boolean) : [];
    var beats = (o.structText || '').split('→').map(function (s) { return s.trim(); }).filter(Boolean);
    if (o.kind === 'tpl' && beats.length > 1) {
      /* N-T1/N-T3 真逐镜头拆解 + 2026-12-10 按产品重写：o.shots 是重写后
         的镜头（原始 desc/dialogue 已按用户产品整个重写过，见提交处
         runTplRewrite；原始内容没有任何路径能到这里）。有重写数据时用
         重写后的描述 + 对白逐镜写；没有时走下面 R-T2 逐拍写（两套不打架：
         有重写用重写，没重写用节拍）。重写只保留起止时间、节拍名、运镜、
         节奏，场景/人物/服装/旁白已全部换成用户产品。 */
      var shots = Array.isArray(o.shots) ? o.shots.filter(function (s) { return s && (s.desc || s.dialogue); }) : [];
      if (shots.length) {
        if (prodRef) parts.push('按以下 ' + shots.length + ' 个镜头依次拍摄，镜头顺序、动作、节奏不变，每一镜都要出现我的产品——' + prodRef + '，产品清晰可辨认：');
        else parts.push('按以下 ' + shots.length + ' 个镜头依次拍摄，镜头顺序、动作、节奏不变：');
        shots.forEach(function (sh, i) {
          var line = '第' + (i + 1) + '镜' + (sh.beat ? '（' + sh.beat + '）' : '') + '（' + sh.start + '–' + sh.end + '秒）：';
          if (sh.desc) line += sh.desc;
          if (sh.dialogue) line += '对白：“' + sh.dialogue + '”';
          if (sellPts.length) line += '；突出卖点：' + sellPts[i % sellPts.length];
          line += prodRef ? '；本镜只拍我的产品——' + prodRef + '，产品清晰可辨认。' : '。';
          parts.push(line);
        });
        if (o.tplName) parts.push('这是按模板重拍的视频，模板只提供结构，内容换成我的产品。');
      } else {
      /* R-T2：逐拍写，不再只写一句“每个分镜的动作、节奏、镜头顺序不变，
         只换其中的产品”。卖点按节拍轮流分配（第 1 拍第 1 个卖点……）。 */
      if (prodRef) parts.push('按以下 ' + beats.length + ' 个镜头依次拍摄，镜头顺序、动作、节奏不变，每一镜都要出现我的产品——' + prodRef + '，产品清晰可辨认：');
      else parts.push('按以下 ' + beats.length + ' 个镜头依次拍摄，镜头顺序、动作、节奏不变：');
      beats.forEach(function (b, i) {
        var line = '第' + (i + 1) + '镜（' + b + '）：' + (prodRef ? '我的产品——' + prodRef + '出镜，' : '产品出镜，') + b + '，产品清晰可辨认';
        if (sellPts.length) line += '；突出卖点：' + sellPts[i % sellPts.length];
        parts.push(line + '。');
      });
      if (o.tplName) parts.push('这是按模板重拍的视频，模板只提供结构，内容换成我的产品。');
      }
    } else {
      if (o.structText) parts.push('保留原结构与节奏——' + o.structText + '：每个分镜的动作、节奏、镜头顺序不变，只换其中的产品。');
      if (o.tplName) parts.push('这是按模板重拍的视频，模板只提供结构，内容必须换成我的产品。');
      if (o.kind === 'prod') {
        /* R-T3：删“不得出现其他商品”否定句，改正面描述 */
        if (prodRef) parts.push('画面主角必须是我的产品——' + prodRef + '，全程围绕它展示（多角度、特写、使用场景），画面里只拍我的产品，产品清晰可辨认。');
      } else if (prodRef) {
        /* R-T3：删“不得出现模板原产品”否定句，改正面描述 */
        parts.push('产品替换（必须执行）：每一镜都出现我的产品——' + prodRef + '，产品清晰可辨认；画面里只拍我的产品。');
      }
    }
    if (prod) parts.push('我的产品：' + prod + '。');
    if (sell) parts.push('卖点/描述：' + sell + (/[。！？；]$/.test(sell) ? '' : '。'));
    /* R-T6：口播要点——按卖点写 2–3 句，模型按这个说，不自己编 */
    if (sellPts.length) {
      var vo = sellPts.slice(0, 3);
      parts.push('口播要点（视频里的旁白按以下要点说，不要自己编其他卖点）：' + vo.map(function (s, i) { return (i + 1) + '）' + s; }).join('；') + '。');
    }
    if (o.country || o.lang) parts.push('目标国家：' + (o.country || '中国') + '，视频语言：' + (o.lang || '普通话') + '。');
    parts.push('画面真实自然，竖屏 9:16。');
    return parts.join('');
  }

  async function submitProd() {
    var m = getModel(modSel.prod);
    if (!ensureModelKeys(m, true)) return;
    var name = ($('prodName') || {}).value || '';
    if (!prodState.imgs.length) { toast('请先上传商品素材'); return; }
    if (!name.trim()) { toast('请先填商品名称'); var ne = $('prodName'); if (ne) ne.focus(); return; }
    if (!prodState.structs.length) { toast('请先选择视频结构：套用一套配方，或自由搭配至少 1 个结构'); return; }
    if (prodState.personImg && !m.supportsFace) { toast(m.name + ' 不支持人脸：你传了人物设定图，提交必失败。请换支持人脸的模型，或去掉人物设定图'); return; }
    prodClampDur(true);
    var info = ($('prodInfo') || {}).value || '';
    var c = Math.max(1, Math.min(50, parseInt(($('prodCount') || {}).value, 10) || 1));
    autoFitRes('prod');
    var res = effRes('prod');
    var ratio = activeSegVal('prodRatioSeg', 'data-prod-ratio') || '9:16';
    var prodLongEst = prodState.lenMode === 'long' ? longFeeEst('prod', m, prodState.dur, res, ratio) : null;
    if (prodLongEst && prodLongEst.state === 'pending') { toast('正在预估长视频分段费用，请稍等'); return; }
    if (prodState.lenMode !== 'long' && estUnitPending(m.key, prodState.dur, res, ratio)) { toast('正在预估费用，请稍等'); return; }
    var est = prodLongEst ? prodLongEst.amount : estUnitNow(m.key, prodState.dur, res, ratio);
    var country = ($('prodCountry') || {}).value || '中国';
    var lang = ($('prodLang') || {}).value || '普通话';
    var refs = prodState.imgs.slice();
    if (prodState.personImg) refs.push(prodState.personImg);
    if (prodState.sceneImg) refs.push(prodState.sceneImg);
    if (isExternalModel(m) && refs.length > (m.maxImages || 9)) toast(m.name + ' 参考图最多 ' + m.maxImages + ' 张，超出部分不会带');
    if (!lockBtn('prodSubmitBtn')) return;
    var prodBtn = $('prodSubmitBtn'), prodBtnText = prodBtn ? prodBtn.textContent : '';
    try {
      if (prodBtn) prodBtn.textContent = '拆解重写中…';
      await sleep(0);
      var rn = prodRecipeName();
      var chain = prodState.structs.join(' → ');
      var prompt = buildRewritePrompt({ kind: 'prod', dur: prodState.dur, structText: '自由结构创作 · ' + (rn ? '一键套用配方「' + rn + '」' : '自由搭配结构') + '，共 ' + prodState.structs.length + ' 个结构按此顺序分段叙事：' + prodState.structs.map(function (s, i) { return '第' + (i + 1) + '段「' + s + '」'; }).join(' → '), prodName: name, desc: info, country: country, lang: lang, hasProdImg: refs.length > 0 });
      if (prodBtn) prodBtn.textContent = prodBtnText;
      var r = await window.api.createTasks({ clientRequestId: newClientRequestId(), kind: 'prod', mode: prodState.lenMode === 'long' ? 'long' : 'short', name: '商品生视频 · ' + (prodState.lenMode === 'long' ? '长视频 ' + prodState.dur + '秒 · ' : '') + (rn || '自由搭配') + ' · ' + name.trim(), modelKey: m.key, duration: prodState.dur, count: c, quality: res.toLowerCase(), ratio: ratio, refImages: refs, kindData: { prompt: prompt, structName: rn || '自由搭配', prodRecipe: rn, prodStructs: chain, lenMode: prodState.lenMode, targetSeconds: prodState.dur, segments: prodState.lenMode === 'long' ? longSegPlan(m, prodState.dur).segmentSeconds : undefined }, estCost: est === null ? undefined : est, confirmed: true });
      if (!r.ok) { toast(r.error || '建任务失败'); return; }
      toast('已拆解重写并加入队列：' + (r.tasks || []).length + ' 条任务（' + (rn || '自由搭配') + ' · ' + prodState.dur + ' 秒），开始生成后可在右侧任务列表查看进度');
      enqueueAutoStart((r.tasks || []).map(function (t) { return t.id; }));
      renderModList('prod');
    } finally { if (prodBtn) prodBtn.textContent = prodBtnText; unlockBtn('prodSubmitBtn'); }
  }

  /* ================= 框架复刻页 ================= */
  function frameRange() { return frameState.lenMode === 'long' ? { min: 5, max: 165, label: '长视频' } : { min: 5, max: 45, label: '短视频' }; }
  function frameSetLenMode(mode) {
    frameState.lenMode = mode === 'long' ? 'long' : 'short';
    document.querySelectorAll('[data-frame-len]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-frame-len') === frameState.lenMode); });
    var intro = $('frameIntro');
    if (intro) intro.textContent = frameState.lenMode === 'long'
      ? '框架复刻（长视频）支持 5-165 秒对标视频，150MB内；按所选模型单段上限自动分段生成后拼接，延长费人民币明示（见下方费用）。'
      : '框架复刻（短视频）支持 5-45 秒对标视频，150MB内；超过 30 秒的，按比例压缩到 30 秒生成。更长的对标视频请切到「长视频」（5-165 秒）。';
    var hint = $('frameRangeHint'); if (hint) hint.textContent = frameState.lenMode === 'long' ? '(长视频限5-165秒，150MB内，支持人脸)' : '(短视频限5-45秒，长视频5-165秒，150MB内，支持人脸)';
    if (frameState.lenMode === 'long') { modRes.frame = '480P'; var rs = $('frameResSel'); if (rs) rs.value = '480P'; }
    renderFrameFee();
  }
  function frameEffDur() {
    if (!frameState.duration) return null;
    var d = frameState.duration;
    if (frameState.lenMode === 'long') return Math.min(165, Math.max(1, Math.round(d)));
    return d > 30 ? 30 : Math.round(d * 10) / 10;
  }
  function renderFrameFit() {
    var box = $('frameModelFit');
    if (!box) return;
    var eff = frameEffDur();
    if (eff === null) {
      box.innerHTML = '<b>模型筛选</b><span class="d">上传对标视频后自动匹配能做这个时长的模型。</span>';
      return;
    }
    box.innerHTML = '<b>模型筛选</b><span class="d">实际生成 ' + eff + ' 秒 · ✓ 能做 / ✕ 做不了（外部复刻线自动分段）</span>'
      + MODELS.filter(function (m) { return modelSupportsPurpose(m, 'replication') && !m.legacy; }).map(function (m) {
        var ok = frameState.lenMode === 'long' ? true : modelDurationFits(m, eff);
        var seg = isExternalModel(m) ? ('约 ' + m.segmentSeconds + ' 秒/段') : (m.secondsMin + '–' + m.secondsMax + ' 秒');
        return '<button type="button" class="model-chip' + (modSel.frame === m.key ? ' active' : '') + '"' + (ok ? '' : ' disabled') + ' data-frame-model="' + esc(m.key) + '">' + (ok ? '✓ ' : '✕ ') + esc(m.name) + ' · ' + seg + '</button>';
      }).join('');
  }
  /* A-20：读到时长后当前模型做不了时，自动换成能做的模型里真实度最高的
     （rank 最小）并 toast；只在时长刚读到/手动改时调，不在 render 里调 */
  function autoFitFrameModel() {
    var eff = frameEffDur();
    if (eff === null) return;
    var cur = getModel(modSel.frame);
    if (frameState.lenMode === 'long') return;
    if (modelSupportsPurpose(cur, 'replication') && modelDurationFits(cur, eff)) return;
    var fit = MODELS.filter(function (m) { return modelSupportsPurpose(m, 'replication') && !m.legacy && modelDurationFits(m, eff); });
    if (!fit.length) return;
    fit.sort(function (a, b) { return a.rank - b.rank; });
    modSel.frame = fit[0].key;
    syncModelField('frame');
    toast('当前模型做不了 ' + eff + ' 秒，已自动换成 ' + fit[0].name);
  }
  function renderFrameFee() {
    var eff = frameEffDur();
    var c = Math.max(1, Math.min(50, parseInt(($('frameCount') || {}).value, 10) || 1));
    var over = frameState.duration && frameState.duration > 30;
    var follow = $('frameDurFollow');
    if (follow) follow.textContent = eff === null ? '跟随对标视频（还没读到时长）' : ('跟随对标视频 ' + (Math.round(frameState.duration * 10) / 10) + ' 秒 → ' + (frameState.lenMode === 'long' ? ('长视频生成 ' + eff + ' 秒（分段拼接）') : ('实际生成 ' + eff + ' 秒' + (over ? '（超过 30 秒，按比例压缩到 30 秒）' : ''))));
    var note = $('frameDurNote');
    if (note) note.textContent = eff === null ? ('读到时长后，下方会自动匹配能做这个时长的模型。当前' + frameRange().label + '模式限 ' + frameRange().min + '-' + frameRange().max + ' 秒、150MB。') : (frameState.lenMode === 'long' ? longNoteText(getModel(modSel.frame), eff, null) : ('实际生成 ' + eff + ' 秒 · 外部复刻线自动分段，zzai 线路按单段上限筛选。'));
    var resNote = $('frameResNote');
    if (resNote) resNote.textContent = resNoteText('frame');
    var box = $('frameFeeBox');
    if (box) {
      /* 框架拆解重写费约 ¥0.20 一次计入预计费用（缓存命中 ¥0，以账单为准）；
         还没读到时长时生成费与预计费用的金额位置显示“—”，旁边小字备注写
         “上传对标视频后自动算出”；一旦读到时长立刻算出具体金额 */
      if (eff === null) {
        box.innerHTML = feeHtml('frame', { decompose: true, decomposeFeeText: decomposeFeeText(), durText: '—', count: c, saveTip: true, feeText: '—', totalLabel: '预计费用：', totalText: '—', noteText: '上传对标视频后自动算出生成费与预计费用；预计费用含拆解重写费（一次拆解供全部条数共用，金额见上行，以 zzai 账单为准）。' });
      } else {
        var fm = getModel(modSel.frame);
        autoFitRes('frame');
        var fres = effRes('frame');
        var fratio = activeSegVal('frameRatioSeg', 'data-frame-ratio') || '9:16';
        /* 预估只收整数秒（分数段会被 400 拒绝，见 1:1 refreshR11Estimate），用
           Math.round(eff) 问价；流水线按段计费，段长之和与取整后时长一致。 */
        var fest = frameState.lenMode === 'long' ? longFeeEst('frame', fm, Math.round(eff), fres, fratio) : requestUnitEst('frame', { modelKey: fm.key, seconds: Math.round(eff), res: fres, ratio: fratio, prompt: estPromptFor('frame', { dur: eff }) });
        var fgenFee = null, ftotal = null, ffeeText, ftotalText;
        if (fest.state === 'ok') { fgenFee = Math.round(fest.amount * c * 100) / 100; ftotal = Math.round((fgenFee + decomposeFeeEst()) * 100) / 100; ffeeText = totalFeeText(fest, c, 0, false); ftotalText = totalFeeText(fest, c, decomposeFeeEst(), false); }
        else if (fest.state === 'pending') { ffeeText = '正在预估…'; ftotalText = '正在预估…'; }
        else { ffeeText = fest.noKey ? '配置 zzai key 后显示预估费用' : '预估接口暂不可用，每秒价：' + fm.priceRange; ftotalText = '—'; }
        box.innerHTML = feeHtml('frame', { decompose: true, decomposeFeeText: decomposeFeeText(), durText: eff + ' 秒', count: c, saveTip: true, feeText: ffeeText, totalLabel: '预计费用：', totalText: ftotalText, noteText: (frameState.lenMode === 'long' ? (longNoteText(fm, eff, fest.state === 'ok' ? fest.amount : null) + ' ') : '') + '生成费：' + fm.name + ' · ' + fres + ' 单条预估 ' + (fest.state === 'ok' ? unitFeeText(fest) : '—') + ' × ' + eff + ' 秒 × ' + c + ' 条；预计费用 = 生成费 + 拆解重写费（一次拆解共用，金额见上行，以 zzai 账单为准）；生成失败自动退还生成费，拆解费已发生的以账单为准。' });
      }
    }
    var fmf = $('frameModelField');
    if (fmf) {
      if (eff === null) { fmf.disabled = true; fmf.innerHTML = '<b>待匹配</b> <span class="mf-sub">读到对标视频时长后自动匹配模型</span>'; }
      else { fmf.disabled = false; syncModelField('frame'); }
    }
    var fsb = $('frameSubmitBtn');
    if (fsb) fsb.disabled = !!submitLocks['frameSubmitBtn'] || eff === null;
    var pf = $('framePersonField');
    if (pf) pf.classList.toggle('hidden', !modelSupportsFace(getModel(modSel.frame)));
    var fn = $('frameProdImgNote');
    if (fn) fn.textContent = prodImgNoteText(frameState.imgs.length);
    renderFrameFit();
  }
  async function submitFrame() {
    var frameModel0 = getModel(modSel.frame);
    if (!ensureModelKeys(frameModel0, true)) return;
    if (frameState.probing) { toast('正在读取视频信息，请稍等'); return; }
    if (!frameState.video) { toast('请先上传对标视频'); return; }
    var eff = frameEffDur();
    if (eff === null) { toast('没读到视频时长，请在下方“时长 (随对标)”里手动填写时长后再提交'); return; }
    var fr2 = frameRange();
    if (frameState.duration < fr2.min || frameState.duration > fr2.max) { toast('对标视频 ' + Math.round(frameState.duration) + ' 秒超过 ' + fr2.max + ' 秒上限：框架复刻' + fr2.label + '限' + fr2.min + '-' + fr2.max + '秒' + (frameState.lenMode === 'short' ? '，请切到「长视频」（5-165秒）再提交' : '，请换一条')); return; }
    var m = getModel(modSel.frame);
    if (frameState.lenMode !== 'long' && !modelDurationFits(m, eff)) { toast(m.name + ' 不支持 ' + eff + ' 秒，请换模型'); return; }
    var c = Math.max(1, Math.min(50, parseInt(($('frameCount') || {}).value, 10) || 1));
    autoFitRes('frame');
    var fres2 = effRes('frame');
    var fratio2 = activeSegVal('frameRatioSeg', 'data-frame-ratio') || '9:16';
    /* 单条预估 = /estimate 返回的整条金额（取整后时长问价，见 renderFrameFee）。
       正在估时拦下请用户稍等；估失败时记 null、按实际扣费结算。 */
    var frameLongEst = frameState.lenMode === 'long' ? longFeeEst('frame', m, Math.round(eff), fres2, fratio2) : null;
    if (frameLongEst && frameLongEst.state === 'pending') { toast('正在预估长视频分段费用，请稍等'); return; }
    if (frameState.lenMode !== 'long' && estUnitPending(m.key, Math.round(eff), fres2, fratio2)) { toast('正在预估费用，请稍等'); return; }
    var est = frameLongEst ? frameLongEst.amount : estUnitNow(m.key, Math.round(eff), fres2, fratio2);
    if (!lockBtn('frameSubmitBtn')) return;
    var frameBtn = $('frameSubmitBtn'), frameBtnText = frameBtn ? frameBtn.textContent : '';
    try {
      /* 拆解重写是一步：先让按钮显示这一步（从对标视频拆出框架结构，再按
         用户产品重写提示词），画一帧后再执行重写 + 提交生成 */
      if (frameBtn) frameBtn.textContent = '拆解重写中…';
      await sleep(0);
      var framePrompt = buildRewritePrompt({ kind: 'frame', dur: eff, keepText: '保持对标视频的叙事节奏、营销结构与镜头结构（分镜顺序、动作、节奏不变），只替换其中的人物、场景与商品。', prodName: ($('frameProdName') || {}).value || '', desc: ($('frameProdInfo') || {}).value || '', country: ($('frameCountry') || {}).value || '中国', lang: ($('frameLang') || {}).value || '普通话', hasProdImg: frameState.imgs.length > 0 });
      if (frameBtn) frameBtn.textContent = frameBtnText;
      var r = await window.api.createTasks({
        clientRequestId: newClientRequestId(),
        videos: [{ path: frameState.video, name: frameState.videoName || frameState.video, duration: frameState.duration }],
        /* 框架产品图必须发：之前这里 prod 传 null，用户在框架页上传的 3–5 张
           产品图全被丢了，流水线没收到产品图就改从对标视频里裁原产品当参考
           ——等于把原产品又送回去了。首图进 refs.prod，其余的进
           kindData.refImages，主进程抄进 files.refList、流水线一起上传提交
           （F-05：之前其余图只“留档”不消费，只有第 1 张起作用）。 */
        refs: { role: frameState.personImg || null, scene: null, prod: (frameState.imgs[0] || null) },
        modelKey: m.key, quality: effRes('frame').toLowerCase(), ratio: activeSegVal('frameRatioSeg', 'data-frame-ratio') || '9:16',
        mode: frameState.lenMode === 'long' ? 'long' : 'short',
        kind: 'frame', kindData: { prompt: framePrompt, count: c, refImages: frameState.imgs.slice(1), lenMode: frameState.lenMode, targetSeconds: eff, segments: frameState.lenMode === 'long' ? longSegPlan(m, eff).segmentSeconds : undefined },
        script: '',
        estCost: est === null ? undefined : Math.round((est + decomposeFeeEst() / c) * 100) / 100,
        confirmed: true, // 框架页没有改动清单确认入口，提交即确认；不传流水线会直接报错、任务永远启动不了
      });
      if (!r.ok) { toast(r.error || '建任务失败'); return; }
      toast('已拆解重写并加入队列：' + (r.tasks || []).length + ' 条框架复刻任务（' + eff + ' 秒），开始生成后可在右侧任务列表查看进度');
      enqueueAutoStart((r.tasks || []).map(function (t) { return t.id; }));
      renderModList('frame');
    } finally { if (frameBtn) frameBtn.textContent = frameBtnText; unlockBtn('frameSubmitBtn'); renderFrameFee(); }
  }

  /* ================= 1:1 复刻页 ================= */
  function renderR11Quota() {
    var el = $('r11Quota'); if (!el) return;
    var imgs = r11TotalUpImgs();
    var vid = r11.video ? 1 : 0;
    el.textContent = '剩余配额：' + (9 - imgs) + '图' + (1 - vid) + '视';
  }
  /* 原站 canSubmit 同款（只核表单完整度，不核 key：没 key 时点提交会先弹
     登录框，和原来一样）：线路已选、视频已上传且不在探查中、时长在 5–300 秒、
     7 项不全是“保持不变”（原站：至少启用一项替换或去除）、选了“上传替换”的
     项都已传图、提示词非空。 */
  function r11CanSubmit() {
    if (!r11.line || !r11.video || r11.probing) return false;
    if (!r11.duration || !isFinite(r11.duration) || r11.duration < 5 || r11.duration > 300) return false;
    var s = r11.set;
    if (s.product === 'keep' && s.person === 'keep' && s.scene === 'keep' && s.voice === 'keep' && s.dialogue === 'keep' && s.subtitle === 'keep' && s.watermark === 'keep' && s.bgm === 'keep') return false;
    if ((s.product === 'upload' && !r11UpList('product').length) || (s.person === 'upload' && !r11UpList('person').length) || (s.scene === 'upload' && !r11UpList('scene').length)) return false;
    if (s.dialogue === 'modify' && !String(r11.dialogueNew || '').trim()) return false; /* C6：修改档新台词必填 */
    if (!String(r11PromptText() || '').replace(/[\s\u00a0\u3000]+/g, '')) return false;
    return true;
  }
  /* 生成数量 N 条的总价 = 单条预估 × N（原站 calculateTotalCost 同款）。 */
  function r11TotalWithCount() {
    if (r11EstTotal === null || r11EstTotal === undefined) return null;
    return Math.round(r11EstTotal * Math.max(1, r11.count || 1) * 100) / 100;
  }
  function updateR11SubmitBtn(totalTxt) {
    var btn = $('r11SubmitBtn');
    if (!btn) return;
    /* 原站同款：必填项没填满时按钮是浅蓝色禁用态（.btn.blue:disabled），
       不是能点出 toast 的活按钮；文案带 ✦（原站 MagicStick 图标同款）。 */
    btn.disabled = !!submitLocks['r11SubmitBtn'] || !r11CanSubmit();
    btn.textContent = '✦ 提交复刻' + (totalTxt ? ' ' + totalTxt : '');
  }
  /* live 原站同款：独立费用框已去掉，费用只留在提交按钮上
     （“✦ 提交复刻 约 ¥X.XX–¥Y.YY”）。这个函数只负责算总价、更新按钮文案。 */
  function renderR11Cost() {
    if (!r11.duration || !r11.line) {
      /* 没算出总价时按钮只写“提交复刻”，不带金额 */
      updateR11SubmitBtn(null);
      return;
    }
    var key = r11EstCacheKey();
    /* 已估出：显示预估总价（预估接口标 approximate 时前面加“约”）；数量 N 条时总价 × N */
    if (key === r11EstKey && r11EstTotal !== null && r11EstTotal !== undefined) {
      var total = r11TotalWithCount();
      var cnt = Math.max(1, r11.count || 1);
      var totalTxt;
      if (r11EstRange) { // v7.4：有区间显示区间总价（数量 × 区间，精确到分）；没区间显示点值
        totalTxt = '约 ' + money(Math.round(r11EstRange.low * cnt * 100) / 100) + '–' + money(Math.round(r11EstRange.high * cnt * 100) / 100);
      } else {
        totalTxt = (r11EstApprox ? '约 ' : '') + money(total);
      }
      /* 算出总价后按钮直接带总价：✦ 提交复刻 约 ¥X.XX（与网页版一致） */
      updateR11SubmitBtn(totalTxt);
      return;
    }
    /* 估失败 / 还没估：按钮不带金额；还没估时触发一次异步预估 */
    updateR11SubmitBtn(null);
    if (key !== r11EstKey) refreshR11Estimate();
  }
  /* 上传框内视频预览（与网页版 v39 同结构）：视频文件当 <video> 放进上传框，
     首帧即缩略图；叠加“视频已就绪”，文件名只当小字贴在左下角 */
  function renderR11DropPreview() {
    var drop = $('r11Drop'), v = $('r11DropVideo');
    if (!drop || !v) return;
    var show = !!(r11.video && r11.videoName);
    drop.classList.toggle('has-preview', show);
    if (show) {
      var url = fileUrl(r11.video);
      if (v.getAttribute('src') !== url) v.src = url;
      var nm = $('r11DropName');
      if (nm) nm.textContent = r11.videoName + (r11.sizeMB !== null && r11.sizeMB !== undefined ? ' · ' + r11.sizeMB.toFixed(1) + 'MB' : '');
    } else {
      v.removeAttribute('src');
      try { v.load(); } catch (e) {}
    }
  }
  function renderFrameDropPreview() {
    var drop = $('frameDrop'), v = $('frameDropVideo');
    if (!drop || !v) return;
    var show = !!(frameState.video && frameState.videoName);
    drop.classList.toggle('has-preview', show);
    if (show) {
      var url = fileUrl(frameState.video);
      if (v.getAttribute('src') !== url) v.src = url;
      var nm = $('frameDropName');
      if (nm) nm.textContent = frameState.videoName + (frameState.sizeMB !== null && frameState.sizeMB !== undefined ? ' · ' + frameState.sizeMB.toFixed(1) + 'MB' : '');
    } else {
      v.removeAttribute('src');
      try { v.load(); } catch (e) {}
    }
  }
  /* 点预览右上角红 X：清除该视频（清空输入、清掉时长和费用、恢复占位话、
     1:1 配额回到 9图1视、提交按钮变回不带金额的“提交复刻”） */
  function clearR11Video(silent) {
    r11.video = null; r11.videoName = ''; r11.sizeMB = null; r11.duration = null; r11.link = ''; r11.probing = false;
    var link = $('r11LinkInput'); if (link) link.value = '';
    var linkChip = $('r11LinkChip'); if (linkChip) linkChip.innerHTML = '';
    var dur = $('r11DurInput'); if (dur) dur.value = '';
    setDurLocked('r11DurInput', false); // A-05：视频已移除，时长栏恢复可填
    var src = $('r11SrcLine'); if (src) src.textContent = '还没选：上传 1 个视频文件，或粘贴抖音链接解析。';
    var follow = $('r11DurFollow'); if (follow) follow.value = '跟随对标视频';
    var warn = $('r11VideoWarn'); if (warn) warn.textContent = '';
    applyR11LongRule();
    renderR11DropPreview();
    renderR11Settings();
    if (!silent) toast('已移除对标视频');
  }
  function clearFrameVideo() {
    frameState.video = null; frameState.videoName = ''; frameState.sizeMB = null; frameState.duration = null; frameState.link = ''; frameState.probing = false;
    var link = $('frameLinkInput'); if (link) link.value = '';
    var linkChip = $('frameLinkChip'); if (linkChip) linkChip.innerHTML = '';
    var dur = $('frameDurInput'); if (dur) dur.value = '';
    setDurLocked('frameDurInput', false); // A-05：视频已移除，时长栏恢复可填
    var warn = $('frameVideoWarn'); if (warn) warn.textContent = '';
    renderFrameDropPreview();
    renderFrameFee();
    toast('已移除对标视频');
  }
  function openR11LineDialog() {
    tempLine = r11.line || 1;
    renderR11LineGrid();
    /* 未选过线路：隐藏 ✕ 且 Esc 不关（见 keydown 拦截）；已选后重开可关 */
    var closeBtn = $('r11LineCloseBtn');
    if (closeBtn) closeBtn.classList.toggle('hidden', !r11.line);
    var cancelBtn = $('r11LineCancelBtn');
    if (cancelBtn) cancelBtn.classList.toggle('hidden', !r11.line);
    var d = $('r11LineDialog');
    /* live 原站同款：首次打开（还没选过线路）底部只有“确认选择”，没有取消；
       已选过线路时点“切换线路”重开，底部才有左侧“取消”+ 右侧“确认选择”。 */
    if (d && !d.open) d.showModal();
  }
  function renderR11LineGrid() {
    var grid = $('r11LinePickGrid');
    if (!grid) return;
    /* 卡片格式与网页版同款（live 原站同款）：标题行“线路X 稳定 + 支持 5~300 秒
       徽章 + 蓝勾”，选中展开四行详情（成功几率 / 使用价格 / 参数支持 / 优点）。
       价格用本工具 Wan 实价（元/秒），不用原站算力。 */
    grid.innerHTML = R11_LINE_ORDER.map(function (n) {
      var m = R11_LINE_META[n];
      return '<button type="button" class="ckb-pick' + (tempLine === n ? ' selected' : '') + '" data-r11-line-pick="' + n + '">'
        + '<span class="cp-head"><span class="cp-name">' + esc(R11_LINES[n].name + (R11_LINES[n].unitLabel ? ' ' + R11_LINES[n].unitLabel : ' 效果最好 · 价格贵')) + '</span><span class="cp-chip">支持 5~300 秒</span><span class="cp-check">✓</span></span>'
        + '<span class="cp-detail">成功几率：<span class="st">' + m.stars + '</span><br>使用价格：' + esc(m.price) + '<br>参数支持：' + esc(m.params) + '<br>优点：' + esc(m.pro) + '</span>'
        + '</button>';
    }).join('');
  }
  function applyR11Line(n) {
    r11.line = n;
    /* 线路四是 MiniMax：v7.4 起 1:1 已支持视频参考（5 秒实测三镜全对），
       但 Wan 3.0 在 15 秒靴子实测中三镜全对、仍是 1:1 精度首选，选它时
       在选线路处下方显示提醒；切回 Wan 线路（1–3）时隐藏。 */
    var mw = $('r11MinimaxWarn');
    if (mw) { mw.textContent = n === 1 ? '沧元 omni 是复刻主力：¥1.00/15秒段（参考15秒一段，提交参数duration=10），需传统 VIDEO 分组 key；真人脸素材可能被审核拦截。' : (n === 2 ? '沧元 Muse Video 2.0 是 30 秒直出主力：¥0.06/秒，30 秒 ¥1.80，需传统 VIDEO 分组 key。' : (n === 4 ? '沧元 Mini 补段线：¥2.90/约15秒段，需传统 VIDEO 分组 key。' : (n === 3 ? 'zzai Wan 3.0 效果最好、价格贵，按预估接口实价，需 zzai key。' : (n === 5 ? 'zzai 角色替换极速版 ¥0.03/秒，只换人不换产品，保留动作/镜头/音轨；需 1 张人物图，需 zzai key。' : (n === 6 ? '86318 HappyWan ¥3.25/40秒段，480P长段直出换人物换产品，需填 86318 key。' : ''))))); mw.classList.toggle('hidden', !(n >= 1 && n <= 6)); }
    var def = R11_LINES[n].def;
    r11.res = def;
    var field = $('r11LineFieldText');
    /* live 原站同款：确认后字段只显示“线路X 稳定 支持 5~300 秒”，
       右侧按钮文案变“切换线路”；价格不塞进字段，弹窗和提交按钮上看得到。 */
    if (field) field.innerHTML = '<b>' + esc(R11_LINES[n].name + (R11_LINES[n].unitLabel ? ' · ' + R11_LINES[n].unitLabel : ' · 效果最好 · 价格贵')) + '</b> <span style="color:var(--muted);font-weight:400">' + esc(R11_LINES[n].res.join(' / ')) + ' · 支持人脸 · 5–300 秒</span>';
    var arrow = document.querySelector('#r11LineField .lf-arrow');
    if (arrow) arrow.textContent = '切换线路';
    var resSel = $('r11ResSel');
    if (resSel) {
      resSel.innerHTML = R11_LINES[n].res.map(function (r) { return '<option value="' + r + '"' + (r === def ? ' selected' : '') + '>' + r + '</option>'; }).join('');
      resSel.disabled = R11_LINES[n].res.length === 1;
    }
    /* v7.10：切线路后带图上限变了（沧元 9 / 其他 6），自动提示词的
       @图片N 编号要跟着实际带图重编（手动改过的不覆盖）。 */
    if (!r11PromptEdited) setR11Prompt(buildR11Prompt());
    renderR11Cost();
  }
  function r11SetLabel(key, val) {
    var base = R11_SET_LABEL[key] + '：' + r11ValText(val);
    if (val === 'upload' && (key === 'product' || key === 'person' || key === 'scene')) {
      var lst = r11UpList(key);
      if (lst.length) base += '（' + lst[0].name + (lst.length > 1 ? ' 等 ' + lst.length + ' 张' : '') + '）';
    }
    return base;
  }
  function renderR11Settings() {
    var box = $('r11Settings');
    if (!box) return;
    var faceOk = modelSupportsFace(r11LineModel()); // 按当前线路的模型判断（线路 1–3 Wan 3.0、线路 4 MiniMax H3 稳定③，都支持人脸）
    if (!faceOk && r11.set.person === 'upload') r11.set.person = 'keep';
    var personUpBtn = document.querySelector('[data-r11-set="person"] button[data-val="upload"]');
    if (personUpBtn) personUpBtn.style.display = faceOk ? '' : 'none';
    box.querySelectorAll('[data-r11-set]').forEach(function (g) {
      var key = g.getAttribute('data-r11-set');
      var cur = r11.set[key];
      g.querySelectorAll('button').forEach(function (b) {
        var val = b.getAttribute('data-val');
        var on = val === cur;
        b.classList.toggle('active', on);
        if (on) b.setAttribute('aria-pressed', 'true');
        else b.removeAttribute('aria-pressed');
      });
    });
    /* v7.7：生成方式开关（逐段/一起）与 7 个替换开关同款分段按钮，
       在生成参数配置区，不在 #r11Settings 里，单独同步选中态 */
    document.querySelectorAll('[data-r11-genmode] button').forEach(function (b) {
      var on = b.getAttribute('data-val') === (r11.genMode === 'parallel' ? 'parallel' : 'serial');
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-pressed', 'true');
      else b.removeAttribute('aria-pressed');
    });
    ['product', 'person', 'scene'].forEach(function (key) {
      var up = $('r11Up-' + key);
      if (up) up.classList.toggle('hidden', r11.set[key] !== 'upload');
      var dropLabel = $('r11Img-' + key);
      /* v7.10：多张缩略图排布、逐张小 × 删除；配额没满时上传框保留
         （可继续加图），满 9 张才隐藏。 */
      if (dropLabel) dropLabel.style.display = r11TotalUpImgs() >= 9 ? 'none' : '';
      var chip = $('r11ImgChip-' + key);
      if (chip) chip.innerHTML = r11UpList(key).map(function (f, idx) {
        return '<span class="r11-thumb"><img src="' + esc(fileUrl(f.path)) + '" alt=""><button type="button" class="r11-thumb-x" data-r11-rm-img="' + key + '" data-r11-rm-idx="' + idx + '" aria-label="移除图片">✕</button></span>';
      }).join('');
    });
    /* 长视频（≥16 秒）时原站把角色、音色的“自动匹配”选项隐藏并重置回
       保持不变（handleModelChange 同款）；场景的自动匹配不隐藏。 */
    var isLong = r11IsLong();
    ['person', 'voice'].forEach(function (key) {
      var g = box.querySelector('[data-r11-set="' + key + '"]');
      if (!g) return;
      g.querySelectorAll('button[data-val="auto"]').forEach(function (b) { b.style.display = isLong ? 'none' : ''; });
    });
    var dlgWrap = $('r11DialogueNewWrap');
    if (dlgWrap) dlgWrap.classList.toggle('hidden', r11.set.dialogue !== 'modify');
    var dlgCount = $('r11DialogueCount');
    if (dlgCount) dlgCount.textContent = String(r11.dialogueNew || '').length + '/500';
    var promptEl = $('r11Prompt');
    if (promptEl && !r11PromptEdited) setR11Prompt(buildR11Prompt());
    renderR11Quota();
    renderR11Cost();
  }
  function applyR11LongRule() {
    if (!r11IsLong()) return;
    if (r11.set.person === 'auto') { r11.set.person = 'keep'; }
    if (r11.set.voice === 'auto') { r11.set.voice = 'keep'; }
  }
  async function submitR11() {
    if (!r11.line) { toast('请先选择线路'); openR11LineDialog(); return; }
    if (!ensureModelKeys(r11LineModel(), true)) return;
    if (r11.probing) { toast('正在读取视频信息，请稍等'); return; }
    if (!r11.video) { toast('请先上传对标视频'); return; }
    if (!r11.duration || !isFinite(r11.duration) || r11.duration <= 0) { toast('没读到视频时长，请手动填写时长后再提交'); return; }
    if (r11.duration < 5 || r11.duration > 300) { toast('对标视频时长需在 5–300 秒之间'); return; }
    /* 原站 canSubmit 拦截：8 项全是“保持不变”不允许生成（提示词也非空才可提） */
    var s0 = r11.set;
    if (s0.product === 'keep' && s0.person === 'keep' && s0.scene === 'keep' && s0.voice === 'keep' && s0.dialogue === 'keep' && s0.subtitle === 'keep' && s0.watermark === 'keep' && s0.bgm === 'keep') { toast('至少需要启用一项替换或去除设置才能生成！'); return; }
    /* v7.10：按当前线路上限截取替换图（沧元全带，其他线最多 6 张），
       截了就明说，不静默丢图。 */
    var effUps = r11EffectiveUps();
    if (effUps.truncated > 0) toast('当前线路每段最多带 ' + r11ImgCap() + ' 张替换图，已按商品→角色→场景顺序截取前 ' + r11ImgCap() + ' 张，超出 ' + effUps.truncated + ' 张不带');
    if (s0.dialogue === 'modify' && !String(r11.dialogueNew || '').trim()) { toast('对白台词选了「修改」，请先填新台词（必填，最多500字）'); var dn = $('r11DialogueNew'); if (dn) dn.focus(); return; }
    var prompt = r11PromptText() || buildR11Prompt();
    var est = r11TotalCost();
    /* v7.10：去掉预扣确认弹窗（用户要求），费用已在提交按钮上显示，点提交直接提交。 */
    var count = 1; // R-04：原站 1:1 生成数量固定 1 条禁用（usage-compare：网页版与客户端固定 1 条禁用）；不再按 r11.count 建多条
    if (!lockBtn('r11SubmitBtn')) return;
    try {
      var createdIds = [];
      for (var ci = 0; ci < count; ci++) {
        var r = await window.api.createTasks({
          clientRequestId: newClientRequestId(),
          videos: [{ path: r11.video, name: r11.videoName || r11.video, duration: r11.duration }],
          refs: { role: effUps.person[0] || null, scene: effUps.scene[0] || null, prod: effUps.product[0] || null, prodList: effUps.product, roleList: effUps.person, sceneList: effUps.scene },
          mode: r11.duration >= 60 ? 'long' : 'short',
          genMode: r11.genMode === 'parallel' ? 'parallel' : 'serial', // v7.7 生成方式写进任务记录
          modelKey: r11LineModelKey(), quality: r11.res.toLowerCase(), ratio: r11.ratio,
          kind: 'r11', kindData: { prompt: prompt, line: r11.line, r11Set: r11.set, dialogue_new: s0.dialogue === 'modify' ? String(r11.dialogueNew || '').trim().slice(0, 500) : undefined, r11ImgCounts: { product: effUps.product.length, person: effUps.person.length, scene: effUps.scene.length } },
          script: '',
          estCost: est,
          confirmed: true, // 1:1 页没有改动清单确认入口，提交即确认；不传流水线会直接报错、任务永远启动不了
        });
        if (!r.ok) { toast(r.error || '建任务失败'); break; }
        createdIds = createdIds.concat((r.tasks || []).map(function (t) { return t.id; }));
      }
      if (!createdIds.length) return;
      toast('已加入队列：' + createdIds.length + ' 条 1:1 复刻任务（' + r11.duration + ' 秒' + (est !== null && est !== undefined ? ' · 单条预计 ' + (r11EstRange ? '约 ' + money(r11EstRange.low) + '–' + money(r11EstRange.high) : '¥' + est.toFixed(2)) : '') + '），开始生成后可在右侧任务列表查看进度');
      enqueueAutoStart(createdIds);
      /* live 原站同款：提交后表单清空（对标视频和替换图移除），开关选择保留，
         费用归零（按钮变回不带金额的“提交复刻”）。任务已在主进程建好，
         清空表单不影响已提交的任务；选了“上传替换”的项没图时提交按钮会
         再次置灰，和原站一样。 */
      clearR11Video(true);
      r11.ups = { product: [], person: [], scene: [] };
      r11PromptEdited = false;
      renderR11Settings();
      renderR11Tasks();
    } finally { unlockBtn('r11SubmitBtn'); renderR11Cost(); }
  }
  /* 批量管理模式：平时卡片上不显示复选框（live 原站同款），点“批量管理”
     进入批量模式才显示复选框，勾选后出现批量操作条。 */
  var r11BatchMode = false;
  function renderR11Tasks() {
    var list = $('r11TaskList'), empty = $('r11TaskEmpty');
    if (!list) return;
    var r11Tasks = tasks.filter(function (t) { return t.kind === 'r11'; });
    /* live 原站同款：无任务时右侧只有介绍卡，有任务时介绍卡被任务列表取代。 */
    var hero = $('r11PreviewBox'), card = $('r11TaskCard'), introCard = $('r11PreviewCard');
    if (hero) hero.style.display = r11Tasks.length ? 'none' : '';
    if (introCard) introCard.style.display = r11Tasks.length ? 'none' : '';
    if (card) card.style.display = r11Tasks.length ? '' : 'none';
    var endEl = $('r11TaskEnd');
    if (endEl) endEl.style.display = r11Tasks.length ? '' : 'none';
    if (empty) empty.style.display = r11Tasks.length ? 'none' : '';
    if (!r11Tasks.length) { list.innerHTML = ''; renderR11BatchBar(r11Tasks); return; }
    list.innerHTML = r11Tasks.map(function (t) { return taskItemHtml(t); }).join('');
    observeThumbVideos(list);
    renderR11BatchBar(r11Tasks);
  }
  function renderR11BatchBar(r11Tasks) {
    var bar = $('r11BatchBar');
    if (!bar) return;
    var sel = r11Tasks.filter(function (t) { return selected[t.id]; });
    /* 批量操作条在批量模式下就显示（哪怕 0 条选中，条上“已选 0 条”就是
       给这个状态看的），而不是等到勾了才出现——否则用户进批量模式看不到
       操作入口。只按选中数切换时，进批量模式条一直藏着（S15e 挂的根因）。 */
    bar.classList.toggle('hidden', !r11BatchMode || !r11Tasks.length);
    var info = $('r11BatchInfo');
    if (info) info.textContent = '已选 ' + sel.length + ' 条';
  }


  /* 完成态卡片缩略图右上角的圆形静音切换图标（原站同款；视频默认静音自动播放） */
  var svgSpeakerMuted = '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16.5 9.5l5 5m0-5l-5 5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>';
  var svgSpeakerOn = '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M18.8 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>';

  /* 各页任务列表（与视频管理页同口径）：生成中按原站占位卡显示——
     蓝绿渐变 9:16 占位 + “生成中… 您可以关掉页面，暂时离开”，无进度条、
     无百分比、无阶段文字、无任何按钮（2026-12-09 live 实测）。
     完成态按原站：缩略图是成片原地静音自动播放的视频（右上角圆形静音
     切换），下方线路标签 + “6s / 9:16 / 480P”+ 时间，按钮只有蓝色
     “下载”、绿色描边“画质提升”、红色描边“删除”（无详情、无打开）。
     点卡片正文无任何反应（live 实测）。失败卡保留详情/重试/删除——
     失败原因只在详情弹窗和视频管理页看得到，原站失败卡未实测，先保留。 */
  function localTaskLabel(t) {
    if (!t) return '';
    if (t.kind === 'enh') return '本机处理 · ' + ((t.kindData && t.kindData.mode === 'ai') ? 'AI超分' : '快速放大') + '（免费）';
    if (t.kind === 'wm') return '本机处理 · 去水印（免费）';
    if (t.kind === 'sub') return '本机处理 · 去字幕（免费）';
    return '';
  }
  /* v7.15.26 费用闸门暂停态：文案让点重试继续，卡片必须真有按钮 */
  function isGatePaused(t) { return !!(t && t.status === 'failed' && /已暂停后续段|回执未确认参考/.test(String(t.failReason || t.error || ''))); }
  function gatePausedActions(t) {
    return '<button class="btn small primary" type="button" data-task-retry="' + esc(t.id) + '">重试继续剩余段</button>'
      + '<button class="btn small" type="button" data-task-stop-line="' + esc(t.id) + '">停下换线</button>'
      + '<button class="btn small btn-red-line" type="button" data-task-del="' + esc(t.id) + '">删除</button>'; /* 未完成不显示下载/画质提升，失败/暂停保留删除清理入口 */
  }
  function taskItemHtml(t) {
    var d = taskDur(t);
    var cost = '';
    if (t.spent !== undefined && t.spent !== null) cost = '实扣 ¥' + Number(t.spent).toFixed(2);
    else if (t.estCost) cost = '预计 ¥' + Number(t.estCost).toFixed(2);
    /* 竖版卡（原站同款）：缩略图全宽 9:16 静音自播 + 右上静音图标，下方
       标签 chips（真实模型名蓝标 + 时长/比例/分辨率灰标 + 逐段/一起灰标）、
       时间行、三按钮；不显示任务名标题行。时长向上取整。 */
    var localLabel = (typeof localTaskLabel === 'function' ? localTaskLabel(t) : '');
    var modelName = localLabel || t.model || ((typeof getModel === 'function' ? getModel(t.modelKey || '') : null) || {}).name || t.modelKey || '';
    var chips = '';
    if (modelName) chips += '<span class="task-chip blue">' + esc(modelName) + '</span>';
    if (d) chips += '<span class="task-chip">' + Math.ceil(d) + 's</span>';
    if (t.ratio && t.kind !== 'enh') chips += '<span class="task-chip">' + esc(t.ratio) + '</span>';
    if (t.quality) chips += '<span class="task-chip">' + esc(String(t.quality).toUpperCase()) + '</span>';
    if (t.kind === 'r11') chips += '<span class="task-chip">' + (t.genMode === 'parallel' ? '一起生成' : '逐段生成') + '</span>';
    /* 成片文件真在本机（主进程 outputExists 核实）就按完成卡显示，不看 status：
       状态停在 waiting/running/failed 也不能黑屏、不能再给拉取/开始（点了会
       重复提交扣费）。无成片才走等待/生成中流程。 */
    var hasOutput = !isGatePaused(t) && !!(t.outputPath && t.outputExists === true && t.status !== 'running' && !(t.hasRemoteTask && t.status !== 'done')); /* 暂停卡优先：首段落盘也不算成片，显示重试/停下/删除 */ /* v7.15.20第7项:平台未完成/状态未知不显示下载 */
    var startLabel = t.hasRemoteTask ? '拉取成片' : '开始生成';
    var thumb;
    if (hasOutput) {
      /* 缩略图 data-src 懒加载：进视口才加载播放，滚出暂停卸 src 释放播放器 */
      thumb = '<div class="task-thumb-wrap"><video id="taskVideo-' + esc(t.id) + '" class="task-thumb task-thumb-video" data-src="' + esc(fileUrl(t.outputPath)) + '" autoplay muted loop playsinline preload="none"></video>'
        + '<button type="button" class="task-mute" data-task-mute="' + esc(t.id) + '" aria-label="切换静音">' + svgSpeakerMuted + '</button></div>';
    } else if (t.status === 'running') {
      thumb = '<div class="task-thumb task-gen-ph" title="生成中..."><b>生成中…</b><span>您可以关掉页面，暂时离开</span></div>';
    } else {
      thumb = '<img class="task-thumb" src="' + esc(t.thumb || THUMB_PLACEHOLDER) + '" alt="" onerror="this.style.display=\'none\'">';
    }
    var timeLine = t.createdAt ? esc(fmtDateTime(t.createdAt)) : '';
    var note = '';
    if (isGatePaused(t)) note = '<div class="task-note" style="color:var(--red)">视频处理: 失败 · ' + esc(t.failReason || t.error || '') + '</div>';
    else if (!hasOutput && t.status === 'failed') note = '<div class="task-note" style="color:var(--red)">视频处理: 失败' + ((t.failReason || t.error) ? ' · ' + esc(t.failReason || t.error) : '') + '</div>';
    else if (!hasOutput && t.status === 'waiting') note = '<div class="task-note">' + esc(statusLabel(t.status)) + (cost ? ' · ' + esc(cost) : '') + '</div>';
    var actions = '';
    if (isGatePaused(t)) {
      actions = gatePausedActions(t);
    } else if (hasOutput) {
      actions = '<button class="btn small primary" type="button" data-task-download="' + esc(t.id) + '">下载</button>'
        + '<button class="btn small btn-green-line" type="button" data-task-enhance-goto="' + esc(t.id) + '">画质提升</button>'
        + '<button class="btn small btn-red-line" type="button" data-task-del="' + esc(t.id) + '">删除</button>';
    } else if (t.status === 'running') {
      /* 生成中三按钮禁用（不挂动作属性，点不动），title 明示原因 */
      actions = ''; /* 生成中未完成：不显示下载/画质提升/删除 */
    } else {
      actions = '<button class="btn small" type="button" data-task-detail="' + esc(t.id) + '">详情</button>'
        + (t.status === 'waiting' ? '<button class="btn small primary" type="button" data-task-start="' + esc(t.id) + '">' + startLabel + '</button>'
          + '<button class="btn small btn-red-line" type="button" data-task-del="' + esc(t.id) + '">删除</button>' : '') /* 等待卡保留删除，卡死坏卡能清 */
        + (t.status === 'failed' ? '<button class="btn small" type="button" data-task-retry="' + esc(t.id) + '">' + (t.hasRemoteTask ? '拉取成片' : '重试') + '</button>'
          + '<button class="btn small btn-red-line" type="button" data-task-del="' + esc(t.id) + '">删除</button>' : ''); /* 失败保留删除清理入口，未完成不显示下载/画质提升 */
    }
    /* 复选框仅批量模式（1:1 页批量管理）出现 */
    var check = (typeof r11BatchMode !== 'undefined' && r11BatchMode && t.kind === 'r11')
      ? '<input type="checkbox" class="task-check" data-task-check="' + esc(t.id) + '"' + (selected[t.id] ? ' checked' : '') + '>' : '';
    return '<div class="task-item" data-task="' + esc(t.id) + '">'
      + check
      + thumb
      + (chips ? '<div class="task-chips">' + chips + '</div>' : '')
      + (timeLine ? '<div class="task-time">' + timeLine + '</div>' : '')
      + note
      + '<div class="task-actions">' + actions + '</div></div>';
  }
  /* 完成态缩略图懒加载（配合上面 data-src）：进入视口才加载并播放，
     滚出视口暂停并卸 src 释放 WebMediaPlayer。任务列表是 innerHTML 整
     体重渲染，MutationObserver 负责把新出现的 video 挂上观察器。 */
  var thumbObserver = null;
  function ensureThumbObserver() {
    if (thumbObserver) return thumbObserver;
    thumbObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        var v = en.target;
        if (en.isIntersecting) {
          v.muted = true; v.playsInline = true;
          if (!v.getAttribute('src')) v.src = v.getAttribute('data-src') || '';
          if (v.classList.contains('vm-thumb-video')) return; /* N3：视频管理悬停400ms才播，不自动播放 */
          var p = v.play && v.play();
          if (p && p.catch) p.catch(function () {
            // 自动播放被拦时定格 0.1 秒画首帧，不留黑屏
            try { if (v.readyState >= 2 && v.currentTime < 0.05) v.currentTime = 0.1; } catch (e) {}
          });
        } else {
          v.pause();
          if (v.getAttribute('src')) { v.removeAttribute('src'); v.load(); }
        }
      });
    }, { rootMargin: '100px' });
    return thumbObserver;
  }
  function observeThumbVideos(root) {
    var obs = ensureThumbObserver();
    (root || document).querySelectorAll('video.task-thumb-video, video.vm-thumb-video').forEach(function (v) {
      if (!v.__thumbObserved) {
        v.__thumbObserved = true;
        // 数据到了但没播起来（自动播放被拦）时定格 0.1 秒画首帧，不留黑屏
        v.addEventListener('loadeddata', function () {
          if (v.paused) { try { if (v.currentTime < 0.05) v.currentTime = 0.1; } catch (e) {} }
        });
        // 预览加载失败（成片被移走/损坏）明示，不留黑屏让用户猜
        v.addEventListener('error', function () {
          if (v.__thumbErr) return; v.__thumbErr = true;
          var ph = document.createElement('div');
          ph.className = 'vm-gen-ph';
          ph.innerHTML = '<b>预览加载失败</b><span>成片文件可能被移走或损坏，点下载试试，或重新生成</span>';
          if (v.parentNode) v.parentNode.replaceChild(ph, v);
        }, true);
        obs.observe(v);
      }
    });
  }
  new MutationObserver(function (muts) {
    muts.forEach(function (m) {
      m.addedNodes.forEach(function (n) {
        if (n.nodeType !== 1) return;
        if (n.matches && n.matches('video.task-thumb-video, video.vm-thumb-video')) observeThumbVideos(n.parentNode || document);
        else if (n.querySelectorAll) observeThumbVideos(n);
      });
    });
  }).observe(document.body, { childList: true, subtree: true });
  observeThumbVideos(document);
  /* 向导队列已随向导去掉：任务列表只在各功能页（视频生成 / 模板 / 商品 /
     框架 / 1:1 / 画质提升 / 视频反推）和「视频管理」里看 */
  function refreshTaskLists() {
    renderModLists();
    if (view === 'videos') renderVm();
    if (view === 'funds') renderFunds();
  }
  function renderModLists() {
    ['gen', 'prod', 'frame', 'enh', 'rev', 'swap', 'wm', 'sub'].forEach(function (p) { renderModList(p); });
    renderR11Tasks();
  }
  function renderModList(page) {
    var map = { gen: ['genTaskList', 'genTaskEmpty', ['gen', 'tpl', 'prod']], prod: ['prodTaskList', 'prodTaskEmpty', ['prod']], frame: ['frameTaskList', 'frameTaskEmpty', ['frame']], enh: ['enhTaskList', 'enhTaskEmpty', ['enh']], rev: ['revTaskList', 'revTaskEmpty', ['rev']], swap: ['swapTaskList', 'swapTaskEmpty', ['swap']], wm: ['wmTaskList', 'wmTaskEmpty', ['wm']], sub: ['subTaskList', 'subTaskEmpty', ['sub']] };
    var cfg = map[page];
    if (!cfg) return;
    var list = $(cfg[0]), empty = $(cfg[1]);
    if (!list) return;
    var sub = tasks.filter(function (t) { return cfg[2].indexOf(t.kind || 'gen') >= 0; });
    if (empty) empty.style.display = sub.length ? 'none' : '';
    var endLine = list.parentNode ? list.parentNode.querySelector('.task-list-end') : null;
    if (endLine) endLine.style.display = sub.length ? '' : 'none';
    list.innerHTML = sub.map(taskItemHtml).join('');
    observeThumbVideos(list);
  }

  function openDetail(id) {
    var t = tasks.find(function (x) { return x.id === id; });
    if (!t) return;
    var d0 = $('detailDialog');
    if (d0) d0.setAttribute('data-task-id', id);
    var title = $('detailTitle');
    if (title) title.textContent = t.name || t.id;
    var body = $('detailBody');
    if (body) {
      /* 实际发送的提示词要看得见：模板/商品/框架任务显示的是拆解重写后的
         提示词（提交前那一步的产物），1:1 显示的是 8 条自动组合的提示词，
         这样用户能核对“产品到底换没换”而不是只信按钮 */
      var promptText = (t.kindData && t.kindData.prompt) || t.script || '';
      var promptLabel = (t.kind === 'tpl' || t.kind === 'prod' || t.kind === 'frame') ? '提示词（拆解重写后，实际发送）' : '提示词（实际发送）';
      body.innerHTML = '<div class="kv"><span>状态</span><b>' + esc(statusLabel(t.status)) + '</b></div>'
        + '<div class="kv"><span>模型</span><b>' + esc((typeof localTaskLabel === 'function' ? localTaskLabel(t) : '') || t.model || t.modelKey || '') + '</b></div>'
        + '<div class="kv"><span>时长</span><b>' + (taskDur(t) ? fmtDur(taskDur(t)) : '—') + '</b></div>'
        + (t.estCost ? '<div class="kv"><span>预计费用</span><b>' + money(t.estCost) + '</b></div>' : '')
        + (t.spent !== undefined && t.spent !== null ? '<div class="kv"><span>实际扣费</span><b>¥' + Number(t.spent).toFixed(2) + '</b></div>' : '')
        + ((t.failReason || t.error) ? '<div class="kv"><span>失败原因</span><b>' + esc(t.failReason || t.error) + '</b></div>' : '')
        + (t.outputPath ? '<div class="kv"><span>成片</span><b>' + esc(t.outputPath) + '</b></div>' : '')
        + ((t.jobUnknownSlots && t.jobUnknownSlots.length)
          ? '<div style="margin-top:10px;color:var(--red);font-size:13px">有提交结果未知（' + esc(t.jobUnknownSlots.join('、')) + '）：请求可能已到平台建了任务并扣费，直接重试会重复扣费。先去平台后台核对，确认没有这条任务/扣费后，再点下面按钮允许重提。</div>'
            + '<button class="btn small danger" type="button" data-task-ack-unknown="' + esc(t.id) + '" style="margin-top:8px">已核对后台无此任务，允许重提</button>'
          : '')
        + (promptText ? '<div style="margin-top:10px"><span>' + promptLabel + '</span><div style="font-size:13px;margin-top:4px">' + esc(promptText) + '</div></div>' : '');
    }
    var d = $('detailDialog');
    if (d && !d.open) d.showModal();
  }

  /* ================= 画质提升 ================= */
  function renderEnhList() {
    var list = $('enhList'), empty = $('enhEmpty');
    if (!list) return;
    if (empty) empty.style.display = enhState.files.length ? 'none' : '';
    list.innerHTML = enhState.files.map(function (f, i) {
      var res = (f.width && f.height) ? (f.width + '×' + f.height) : '';
      var warn = f.overLimit ? '<span class="enh-warn">' + esc(f.overLimit) + '（提交时跳过）</span>' : '';
      var resSel = '<select data-enh-res="' + i + '" aria-label="目标分辨率"><option value="720P"' + (f.targetRes === '720P' ? ' selected' : '') + '>720P</option><option value="1080P"' + (f.targetRes !== '720P' ? ' selected' : '') + '>1080P</option></select>';
      var fpsSel = '<select data-enh-fps="' + i + '" aria-label="帧率"><option value="30"' + (f.fps !== 60 ? ' selected' : '') + '>30fps</option><option value="60"' + (f.fps === 60 ? ' selected' : '') + '>60fps</option></select>';
      return '<div class="enh-row"><span class="enh-name">' + esc(f.name) + '</span><span class="enh-meta">' + (f.sizeMB ? f.sizeMB.toFixed(1) + 'MB' : '') + ' · ' + (f.duration ? fmtDur(f.duration) : '') + (res ? ' · ' + res : '') + '</span>' + warn + '<span class="enh-ctl">目标分辨率 ' + resSel + ' 帧率 ' + fpsSel + '</span><span class="badge ' + (f.status === 'done' ? 'b-done' : (f.status === 'running' ? 'b-run' : (f.status === 'failed' ? 'b-fail' : 'b-wait'))) + '">' + (f.status === 'done' ? '已完成' : (f.status === 'running' ? '处理中' : (f.status === 'failed' ? '失败' : '等待中'))) + '</span><button class="btn small danger" type="button" data-enh-del="' + i + '">删除</button></div>';
    }).join('');
    var fee = $('enhFeeBox');
    if (fee) fee.innerHTML = '<div class="fr"><span>预计消耗：¥0.00（本机免费）</span></div><div class="fee-note">AI超分（Real-ESRGAN，需独显，生成式增强非无损还原，耗时较长）或快速放大（ffmpeg）。提升到 720P/1080P，单个 ≤128MB、≤300 秒，一次最多 10 个。</div>';
    var selCnt = $('enhSelCount');
    if (selCnt) selCnt.textContent = '已选文件 (' + enhState.files.length + '/10)';
    var clearBtn = $('enhClearBtn');
    if (clearBtn) clearBtn.disabled = !enhState.files.length;
    var esb = $('enhSubmitBtn');
    if (esb) esb.disabled = !!submitLocks['enhSubmitBtn'] || !enhState.files.length;
  }
  async function submitEnhance() {
    if (!enhState.files.length) { toast('请先上传视频'); return; }
    /* A-24：顶部默认值读 #enhResSeg button.active 的 data-enh-res
       （之前读不存在的 .seg-btn.active 恒回退 1080P） */
    var resBtn = document.querySelector('#enhResSeg button.active');
    var res = (resBtn && resBtn.getAttribute('data-enh-res')) || '1080P';
    var fps = parseInt(($('enhFps') || {}).value, 10) || 30;
    /* A-25：按每行下拉取值提交；A-26：超限文件只列出警告，提交时跳过 */
    var modeBtn = document.querySelector('#enhModeSeg button.active'); var mode = (modeBtn && modeBtn.getAttribute('data-enh-mode')) || 'ai';
    var items = enhState.files.filter(function (f) { return !f.overLimit; }).map(function (f) { return { path: f.path, name: f.name, targetRes: f.targetRes || res, fps: f.fps || fps, mode: mode }; });
    if (!items.length) { toast('没有合规视频（超限的已标红，不会提交）'); return; }
    var skipped = enhState.files.length - items.length;
    if (!lockBtn('enhSubmitBtn')) return;
    try {
      var r = await window.api.submitEnhance(items);
      if (!r.ok) { toast(r.error || '提交失败'); return; }
      (r.tasks || []).forEach(function (tk) {
        var f = enhState.files.find(function (x) { return x.name === tk.sourceName; });
        if (f) { f.status = 'running'; f.taskId = tk.id; }
      });
      renderEnhList();
      toast('画质提升已开始（' + (mode === 'ai' ? '本地AI超分，免费，需独显' : '快速放大，免费') + '），' + ((r.tasks && r.tasks.length) || 0) + ' 个文件依次处理，完成后在右侧任务列表查看' + (skipped ? '（已跳过 ' + skipped + ' 个超限文件）' : ''));
    } finally { unlockBtn('enhSubmitBtn'); renderEnhList(); }
  }

  /* ================= 视频反推 ================= */
  /* A-31：反推结果区渲染帧缩略图——用任务对象 revResult.frames 里主进程
     本机 ffmpeg 抽帧得到的真实帧图（{at, dataUrl}，一帧一张小图，配分镜
     序号与时间点，与上方“分镜语言”的分镜 N 序号一一对应）；frames 为空
     或某帧没有图时如实写“无图/没有抽到帧图”，不编造不存在的图。 */
  function renderRevFrames(res) {
    var box = $('revFrames');
    if (!box) return;
    var frames = (res && res.frames) || [];
    if (!frames.length) {
      box.innerHTML = '<span style="font-size:12.5px;color:var(--muted)">本次反推没有抽到帧图（视频可能过短或抽帧失败），分镜时间点见上方“分镜语言”。</span>';
      return;
    }
    box.innerHTML = frames.map(function (f, i) {
      var src = (f && (f.dataUrl || (f.path ? fileUrl(f.path) : ''))) || '';
      var at = (f && isFinite(f.at)) ? f.at : null;
      var cap = '分镜 ' + (i + 1) + (at !== null ? ' · ' + at.toFixed(1) + 's' : '');
      if (!src) return '<figure class="rev-frame"><span class="rev-frame-ph">无图</span><figcaption>' + esc(cap) + '</figcaption></figure>';
      return '<figure class="rev-frame"><img src="' + esc(src) + '" alt="' + esc(cap) + '" loading="lazy"><figcaption>' + esc(cap) + '</figcaption></figure>';
    }).join('');
  }
  /* v7.15.37 定稿A 整任务绑定：selectedRevTaskId+taskVersion+
     sourceFingerprint+dirty。回填只认选中任务，删 prompt 反查与
     跨任务取图；所有可编辑字段纳入 dirty，迟到事件不抢选中。 */
  var selectedRevTaskId = null, selectedRevTaskVersion = 0, selectedRevSnapshot = null, loadedRevPrompt = '', revLoadedSnapshot = '';
  var RB = window.RevBinding;
  function revBindingState() {
    return { selectedRevTaskId: selectedRevTaskId, selectedRevTaskVersion: selectedRevTaskVersion, selectedRevSnapshot: selectedRevSnapshot };
  }
  function revSnapshotCurrent(snap) { return RB.snapshotCurrent(snap, revBindingState(), tasks); }
  function clearRevSelection() {
    selectedRevTaskId = null; selectedRevTaskVersion++; selectedRevSnapshot = null; revLoadedSnapshot = '';
    renderRevLegacyMigrate(null, null); /* 解绑历史结果时旧版迁移入口一并隐藏/作废预览 */
  }
  function revEditableSnapshot() {
    return RB.editableSnapshot({ prompt: ($('revPrompt') || {}).value || '',
      prodName: ($('revProdName') || {}).value || '', prodInfo: ($('revProdInfo') || {}).value || '',
      country: ($('revCountry') || {}).value || '', lang: ($('revLang') || {}).value || '',
      useProd: !!revState.useProd, imgs: revState.imgs.map(function (x) { return x.path; }),
      struct: ($('revStruct') || {}).value || '', shots: ($('revShots') || {}).value || '',
      lines: ($('revLines') || {}).value || '',
      video: revState.video || null, videoName: revState.videoName || '',
      duration: revState.duration == null ? null : revState.duration,
      sourceDuration: revState.sourceDuration == null ? null : revState.sourceDuration,
      sizeMB: revState.sizeMB == null ? null : revState.sizeMB });
  }
  function revIsDirty() {
    if (selectedRevTaskId) return revEditableSnapshot() !== revLoadedSnapshot;
    /* 无选中态手改草稿也保护：任一可编辑内容非空即 dirty */
    return !!(($('revPrompt')||{}).value || ($('revStruct')||{}).value || ($('revShots')||{}).value ||
      ($('revLines')||{}).value || ($('revProdName')||{}).value || ($('revProdInfo')||{}).value ||
      revState.imgs.length || revState.video);
  }
  function revIsLegacy(res) { /* 与主进程 revguard.schemaVersionOf<2 同口径：声明v1即使带segments也按旧版 */ 
    if (!res) return true;
    var declared = Number(res.resultSchemaVersion);
    var hasSegs = Array.isArray(res.segments) && res.segments.length > 0;
    if (declared >= 2) return !hasSegs;
    if (declared >= 1) return true;
    return !hasSegs;
  }
  /* v7.15.37 卡1 旧版显式 opt-in 预览迁移：入口仅旧版结果显示；
     默认不迁移、不覆盖原件。预览走主进程按已存快照重算、不落盘；
     任一硬校验不通过确认按钮禁用。确认后主进程再权威重算，全过
     才建新副本，原件保留。 */
  var revLegacyPreviewState = null; /* {taskId, modelKey, ok} */
  function renderRevLegacyMigrate(res, task) {
    revLegacyPreviewState = null;
    var block = $('revLegacyMigrate');
    if (block) block.classList.toggle('hidden', !(res && task && task.id && revIsLegacy(res)));
    var pv = $('revLegacyPreview');
    if (pv) { pv.classList.add('hidden'); pv.innerHTML = ''; }
    var cf = $('revLegacyConfirmBtn');
    if (cf) { cf.classList.add('hidden'); cf.disabled = true; }
  }
  function renderRevLegacyPreview(preview) {
    var pv = $('revLegacyPreview'); if (!pv || !preview) return;
    var cov = preview.coverage || {}, md = preview.missingDialogue || {},
      tl = preview.timeline || {}, dd = preview.durationDeviation || {},
      mf = preview.modelFit || {}, segs = preview.segments || [];
    var mark = function (ok) { return ok ? '【通过】' : '【不通过】'; };
    var lines = [];
    lines.push('<b>迁移预览（不落盘，原件不变）' + (preview.ok ? '：全部通过，可确认生成副本' : '：未通过，不能生成副本') + '</b>');
    lines.push(mark(cov.ok) + '解析覆盖率 ' + cov.parsedShots + '/' + cov.totalShots + ' 镜（' + cov.percent + '%）。' + esc(cov.basis || ''));
    lines.push('缺失台词 ' + md.count + ' 镜' + (md.indexes && md.indexes.length ? '（镜号 ' + md.indexes.join('、') + '）' : '') + '：' + esc(md.note || ''));
    lines.push(mark(tl.ok) + '时间轴连续性：' + (tl.ok
      ? '共 ' + tl.shotCount + ' 镜，' + tl.firstStart + 's–' + tl.lastEnd + 's 无缺口/重叠/倒序（容差 ' + tl.toleranceSeconds + 's）'
      : esc((tl.issues || []).map(function (x) { return x.message; }).join('；'))));
    lines.push(mark(dd.ok) + '总时长偏差：迁移段和 ' + dd.segmentTotalSeconds + 's vs 源时长 ' + dd.sourceDuration
      + 's，偏差 ' + dd.deviationSeconds + 's（' + dd.deviationPercent + '%），' + esc(dd.toleranceNote || '')
      + ' ' + dd.toleranceSeconds + 's' + (dd.sourceDurationBasis ? '；源时长口径：' + esc(dd.sourceDurationBasis) : ''));
    var cons = [];
    if (mf.fixedSeconds) cons.push('固定 ' + mf.fixedSeconds + ' 秒/段');
    if (mf.secondsAllowed) cons.push('只收 ' + mf.secondsAllowed.join(' / ') + ' 秒');
    if (mf.segmentSecondsCap) cons.push('单段最长 ' + mf.segmentSecondsCap + ' 秒');
    if (mf.secondsMin) cons.push('单段最短 ' + mf.secondsMin + ' 秒');
    lines.push(mark(mf.ok) + '目标模型适配：' + esc(mf.modelName || '') + (cons.length ? '（' + cons.join('、') + '）' : '')
      + '，逐段判定 ' + (mf.perSegment || []).map(function (x) {
          return '第' + x.index + '段' + x.duration + 's' + (x.ok ? '✓' : '✗' + x.reasons.join('、'));
        }).join('；'));
    lines.push('分段预览共 ' + segs.length + ' 段：' + segs.map(function (sg) {
      return '第' + sg.index + '段 ' + sg.duration + 's（原片 ' + sg.start + '–' + sg.end + 's，镜 '
        + (sg.shotIndexes || []).join('、') + '）';
    }).join('；'));
    if (preview.errors && preview.errors.length) {
      lines.push('<span style="color:var(--red)">' + esc(preview.errors.join('；')) + '</span>');
    }
    pv.innerHTML = lines.map(function (x) { return '<div>' + x + '</div>'; }).join('');
    pv.classList.remove('hidden');
  }
  async function previewLegacyMigrationUI() {
    var snap = selectedRevSnapshot;
    if (!snap || !selectedRevTaskId) { toast('先在任务列表点选一条旧版反推结果，再预览迁移'); return; }
    if (!revSnapshotCurrent(snap)) { toast('反推结果已切换或更新，请重新点选旧版结果后再预览迁移'); return; }
    if (revIsDirty()) { toast('当前反推内容已修改，预览按已存旧结果计算、不含未保存修改；请先复制保存修改并重新点选这条旧版结果'); return; }
    if (!window.api.previewLegacyRevMigration) { toast('当前客户端不支持旧版迁移预览，请更新客户端'); return; }
    if (!lockBtn('revLegacyPreviewBtn')) return;
    var taskId = selectedRevTaskId, modelKey = modSel.rev;
    try {
      var r = await window.api.previewLegacyRevMigration({ taskId: taskId, modelKey: modelKey });
      if (selectedRevTaskId !== taskId || !revSnapshotCurrent(snap)) { toast('预览期间结果已切换，预览已作废，请重新预览'); return; }
      if (!r || !r.preview) { toast((r && r.error) || '迁移预览失败'); return; }
      revLegacyPreviewState = { taskId: taskId, modelKey: modelKey, ok: !!r.preview.ok };
      renderRevLegacyPreview(r.preview);
      var cf = $('revLegacyConfirmBtn');
      if (cf) { cf.classList.toggle('hidden', !r.preview.ok); cf.disabled = !r.preview.ok; }
      toast(r.preview.ok ? '迁移预览全部通过（未落盘）；确认后才生成迁移副本，原件保留'
        : '迁移预览未通过，不能生成副本：' + (r.preview.errors || []).join('；'));
    } catch (e) { toast('迁移预览失败：' + ((e && e.message) || e)); }
    finally { unlockBtn('revLegacyPreviewBtn'); }
  }
  async function confirmLegacyMigrationUI() {
    var st = revLegacyPreviewState, snap = selectedRevSnapshot;
    if (!st || !st.ok) { toast('先点「预览迁移」且预览全部通过，才能确认生成副本'); return; }
    if (st.taskId !== selectedRevTaskId || !snap || !revSnapshotCurrent(snap)) { toast('反推结果已切换或更新，预览已作废，请重新预览'); return; }
    if (st.modelKey !== modSel.rev) { toast('重新生成模型已更换，预览按旧模型判定已作废，请按当前模型重新预览'); return; }
    if (revIsDirty()) { toast('当前反推内容已修改，未覆盖你的修改；请先复制保存修改并重新点选、重新预览'); return; }
    if (!window.api.confirmLegacyRevMigration) { toast('当前客户端不支持旧版迁移，请更新客户端'); return; }
    if (!lockBtn('revLegacyConfirmBtn')) return;
    try {
      var r = await window.api.confirmLegacyRevMigration({ taskId: st.taskId, modelKey: st.modelKey, confirmed: true });
      if (!r || !r.ok) {
        if (r && r.preview) { revLegacyPreviewState = { taskId: st.taskId, modelKey: st.modelKey, ok: !!r.preview.ok }; renderRevLegacyPreview(r.preview); }
        toast((r && r.error) || '迁移副本生成失败，未建副本'); return;
      }
      var copy = r.task;
      if (copy && copy.id && !tasks.find(function (x) { return x.id === copy.id; })) tasks.unshift(copy);
      refreshTaskLists();
      toast(r.alreadyMigrated ? '这条旧版结果已有迁移副本，未重复建副本，原件保留'
        : '迁移副本已生成（原件保留未改），已切换到副本，可用反推结果重新生成');
      if (copy && copy.revResult) fillRevResult(copy.revResult, copy);
    } catch (e) { toast('迁移副本生成失败：' + ((e && e.message) || e)); }
    finally {
      unlockBtn('revLegacyConfirmBtn');
      var cf = $('revLegacyConfirmBtn');
      if (cf) cf.disabled = !(revLegacyPreviewState && revLegacyPreviewState.ok
        && revLegacyPreviewState.modelKey === modSel.rev
        && revLegacyPreviewState.taskId === selectedRevTaskId);
    }
  }
  function fillRevResult(res, task) {
    if (!res) return false;
    if (task && revIsDirty() && !(selectedRevTaskId === task.id && revEditableSnapshot() === revLoadedSnapshot)) { /* 同卡/无选中草稿都保护 */
      toast('当前反推内容已修改，未覆盖你的修改；想切换历史结果请先复制保存并清空，再点这张卡'); return false;
    }
    var promptEl = $('revPrompt');
    if (promptEl) promptEl.value = res.prompt || '';
    if (task) { selectedRevTaskId = task.id; selectedRevTaskVersion++; selectedRevSnapshot = RB.makeSnapshot(task, selectedRevTaskVersion); }
    loadedRevPrompt = res.prompt || '';
    var kd = (task && task.kindData) || {};
    var dur = (res.info && Number(res.info.duration)) || (task && Number(task.sourceDuration)) || null;
    if (dur) revState.duration = dur;
    revState.sourceDuration = dur;
    var srcVideo = (task && task.sourceVideo) || kd.videoPath || null;
    if (srcVideo) { revState.video = srcVideo; revState.videoName = kd.videoName || (task && task.sourceName) || revState.videoName; }
    else if (task) { revState.video = null; revState.videoName = ''; toast('这条历史反推的源视频路径已失效，仅可查看/复制结果；重新生成或重新反推请重新上传视频'); }
    revState.sizeMB = (task && Number(task.sourceSizeMB)) || revState.sizeMB || null;
    var prodImgs = (Array.isArray(res.prodImgs) && res.prodImgs.length ? res.prodImgs
      : (Array.isArray(kd.prodImgs) ? kd.prodImgs : (kd.prodImg ? [kd.prodImg] : []))).slice(0, 9);
    revState.imgs = prodImgs.map(function (pp) { return { path: pp, name: String(pp).split(/[\\/]/).pop() || '商品图' }; });
    revState.useProd = RB.resolveUseProd(kd, prodImgs); /* 按保存值恢复，false+有图仍 false */
    var seg = $('revProdSeg');
    if (seg) seg.querySelectorAll('button').forEach(function (b) { b.classList.toggle('active', (b.getAttribute('data-rev-prod') === 'on') === revState.useProd); });
    var block = $('revProdBlock'); if (block) block.style.display = revState.useProd ? '' : 'none';
    if ($('revProdName')) $('revProdName').value = kd.prodName || '';
    if ($('revProdInfo')) $('revProdInfo').value = kd.prodInfo || '';
    if ($('revCountry')) $('revCountry').value = kd.country || '中国';
    if ($('revLang')) $('revLang').value = (kd.lang === '中文' ? '普通话' : (kd.lang || '普通话'));
    var chips = $('revProdImgChips'); if (chips) chips.innerHTML = revState.imgs.map(function (x) { return '<span class="chip"><img src="' + esc(fileUrl(x.path)) + '" alt="">' + esc(x.name) + '</span>'; }).join('');
    var structEl = $('revStruct');
    if (structEl) structEl.textContent = (revIsLegacy(res) ? '【旧版结果，仅可查看/复制；重新生成请先重新反推】' : '') + (res.structure || '');
    var shotsEl = $('revShots'); if (shotsEl) shotsEl.textContent = res.shots || '';
    var linesEl = $('revLines'); if (linesEl) linesEl.textContent = res.lines || res.linesNote || '（未转写到台词，请自行填写）';
    renderRevFrames(res);
    renderRevLegacyMigrate(res, task); /* 仅旧版结果显示「预览迁移」入口，默认不迁移 */
    var box = $('revResult'); if (box) box.classList.remove('hidden');
    if (revIsLegacy(res)) toast('旧版反推结果默认仅可查看/复制；可点下方「预览迁移」核对后生成迁移副本，或重新反推后再生成');
    revLoadedSnapshot = revEditableSnapshot();
    var regenBtn = $('revRegenBtn');
    if (regenBtn) { var missingSrc = !revIsLegacy(res) && !revState.video;
      regenBtn.disabled = missingSrc;
      regenBtn.title = missingSrc ? '源视频路径已失效，重新上传视频后才能重新生成' : ''; }
    return true;
  }
  function restoreLatestRevResult() {
    var promptEl = $('revPrompt');
    if (promptEl && promptEl.value.trim()) return false;
    for (var i = 0; i < tasks.length; i++) {
      var t = tasks[i];
      if (t.kind === 'rev' && t.status === 'done' && t.revResult) return fillRevResult(t.revResult, t);
    }
    return false;
  }
  function renderRevStart() {
    var b = $('revStartBtn');
    if (!b) return;
    b.disabled = !!submitLocks['revStartBtn'] || !revState.video;
    var mins = revState.duration ? Math.max(1, Math.ceil(revState.duration / 60)) : null;
    b.textContent = '开始反推（≤180秒/≤150MB/最多60镜；预计费用：本机抽帧 ¥0.00' + (mins ? '；有声且已登录 key 时 ASR 约 ¥' + (mins * 0.10).toFixed(2) + '（约 ¥0.10/分钟 × ' + mins + ' 分钟）' : '；有声且已登录 key 时 ASR 约 ¥0.10/分钟') + ' + 整视频视觉约 ¥0.02+时长×¥0.007/秒（15秒约¥0.13、封顶¥0.30））';
  }
  async function submitReverse() {
    if (!revState.video) { toast('请先上传视频'); return; }
    if (revState.duration && revState.duration > 180) { toast('视频超过 180 秒上限（本地增强反推最多60镜），请先切段再反推'); return; }
    if (revState.sizeMB && revState.sizeMB > 150) { toast('视频超过 150MB 上限，请压缩或切段再反推'); return; }
    if (!lockBtn('revStartBtn')) return; // 连点会重复建反推任务、重复调 ASR/视觉扣费
    try {
    // 视频反推是本机读信息 + 抽帧，提示词按实测值拼；有声且已登录 key 时
    // 自动调 ASR 转写对白（约 ¥0.10/分钟音频），无声/无 key 时不调、不花钱
    // F-03：商品素材上限 9 张：prodImgs 带全 9 张路径（之前只传 prodImg 第 1 张，
    // 第 2 张起提交时丢弃）；prodImg 保留第 1 张，兼容已存的老任务
    var r = await window.api.submitReverse({ video: { path: revState.video, name: revState.videoName || revState.video, duration: revState.duration }, modelKey: modSel.rev, kindData: { useProd: revState.useProd, prodImg: revState.imgs[0] ? revState.imgs[0].path : null, prodImgs: revState.imgs.map(function (x) { return x.path; }), prodName: ($('revProdName') || {}).value || '', prodInfo: ($('revProdInfo') || {}).value || '', country: ($('revCountry') || {}).value || '中国', lang: ($('revLang') || {}).value || '中文' } });
    if (!r.ok) { toast(r.error || '反推失败'); return; }
    if (r.task && r.task.id) { selectedRevTaskId = r.task.id; selectedRevTaskVersion++; selectedRevSnapshot = null; revLoadedSnapshot = revEditableSnapshot(); }
    toast('反推已开始（本机读信息 + 抽帧；有声且已登录 key 时 ASR 转写约 ¥0.10/分钟 + 整视频视觉约 ¥0.02+时长×¥0.007/秒（封顶¥0.30），以 zzai 账单为准），完成后自动显示结果');
    renderModList('rev');
    } catch (e) { toast('反推提交失败：' + ((e && e.message) || e)); }
    finally { unlockBtn('revStartBtn'); renderRevStart(); }
  }

  /* ================= 视频管理 / 发布模板 / 模板管理 / 资金明细 ================= */
  /* 视频管理卡片（照原站 history 页）：视频缩略图为主体，可播放；左上勾选、
     右上静音；标签（模板 / 模型名）；时长 + 比例 + 日期时间；不要标题行、
     不要状态文字；按钮只有下载 / 画质提升 / 删除。点视频画面只播放，不弹详情。
     生成中（2026-12-07 用户决定，按原站 14:10 实测）：蓝绿渐变占位卡，
     大字“生成中...”+ 小字“您可以关掉页面，暂时离开”，无进度条、无百分比、
     无已用时间、无阶段文字，按钮只有删除；失败：显示失败原因 + 重试。
     成片文件在本机时不看 status，一律按完成卡预览 + 下载/画质提升/删除，
     不给拉取/开始和说明文字（状态停在 waiting 时曾黑屏无下载，2026-12-19 修） */
  function vmCardHtml(t) {
    var d = taskDur(t);
    var dur = d ? Math.ceil(d) + 's' : '—';
    var ratio = t.ratio || '9:16';
    var tags = [];
    if (t.kind === 'tpl' && t.kindData && t.kindData.tplName) tags.push('爆款模板');
    else if (t.kind === 'prod') tags.push('商品生视频');
    else if (t.kind === 'gen') tags.push('视频生成');
    else if (t.kind === 'r11') tags.push('视频复刻 1:1');
    else if (t.kind === 'frame') tags.push('框架复刻');
    else if (t.kind === 'enh') tags.push('画质提升');
    else if (t.kind === 'rev') tags.push('视频反推');
    else if (t.kind === 'swap') tags.push('角色替换');
    else if (t.kind === 'wm') tags.push('去水印');
    else if (t.kind === 'sub') tags.push('去字幕');
    var modelName = (typeof localTaskLabel === 'function' ? localTaskLabel(t) : '') || t.model || t.modelKey || '';
    if (modelName) tags.push(modelName);
    /* v7.7：视频管理卡同样标明 1:1 生成方式（逐段/一起） */
    if (t.kind === 'r11') tags.push(t.genMode === 'parallel' ? '一起生成' : '逐段生成');
    /* 成片文件真在本机（主进程 outputExists 核实）就按原站完成卡显示，
       不看 status：状态停在 waiting/running/failed 也必须预览 + 下载，
       不显示拉取成片/开始生成/说明文字（点了会重复提交扣费）。
       无成片才分：生成中蓝绿占位仅删除；等待才拉取/开始；失败才重试。 */
    var hasOutput = !isGatePaused(t) && !!(t.outputPath && t.outputExists === true && t.status !== 'running' && !(t.hasRemoteTask && t.status !== 'done')); /* 暂停卡优先：首段落盘也不算成片，显示重试/停下/删除 */ /* v7.15.20第7项:平台未完成/状态未知不显示下载 */
    var media = '';
    if (hasOutput) {
      /* 与任务卡同口径懒加载自动播放：preload=metadata 不画首帧会黑屏，
         data-src 进视口才挂 src 播放，滚出卸掉释放播放器 */
      media = '<video id="vmVideo-' + esc(t.id) + '" class="vm-thumb-video" data-vm-play="' + esc(t.id) + '" data-vm-hover="1" data-src="' + esc(fileUrl(t.outputPath)) + '" muted loop playsinline preload="metadata" title="悬停400ms播放"></video>';
    } else if (t.status === 'running') {
      media = '<div class="vm-gen-ph" title="生成中..."><b>生成中…</b><span>您可以关掉页面，暂时离开</span></div>';
    } else if (t.outputPath && t.outputExists === false) {
      media = '<div class="vm-gen-ph"><b>成片文件找不到了</b><span>可能被移走或删除，点开始生成可凭任务号恢复</span></div>';
    } else {
      media = '<img src="' + esc(t.thumb || THUMB_PLACEHOLDER) + '" alt="" onerror="this.style.display=\'none\'">';
    }
    var prog = '';
    if (!hasOutput && t.status === 'failed') {
      prog = '<div class="vm-meta" data-vm-note style="color:var(--red)" title="生成失败：' + esc(t.failReason || t.error || '未知原因') + '">视频处理: 失败 · ' + esc(t.failReason || t.error || '未知原因') + '</div>';
    } else if (!hasOutput && t.status === 'waiting') {
      prog = '<div class="vm-meta" data-vm-note style="color:var(--muted)">' + (t.hasRemoteTask ? '已有平台任务号，客户端自动对账拉取中，不重复提交' : '等待开始，点开始生成继续') + '</div>';
    }
    /* N3：卡片只保留下载/画质提升/删除；仅已完成/失败可删，等待/生成中删除禁用 */
    var vmDeletable = hasOutput || t.status === 'done' || t.status === 'failed' || t.status === 'waiting'; /* 等待坏卡也能删 */
    var delBtn = vmDeletable
      ? '<button class="btn small btn-red-line" type="button" data-task-del="' + esc(t.id) + '">删除</button>'
      : '<button class="btn small btn-red-line" type="button" disabled title="仅已完成/失败可删" data-task-del="' + esc(t.id) + '">删除</button>';
    var actions = '';
    if (isGatePaused(t)) {
      actions = gatePausedActions(t);
    } else if (hasOutput) {
      actions = '<button class="btn small primary" type="button" data-task-download="' + esc(t.id) + '">下载</button>'
        + '<button class="btn small btn-green-line" type="button" data-task-enhance="' + esc(t.id) + '">画质提升</button>'
        + delBtn;
    } else {
      actions = (t.status === 'failed' ? '<button class="btn small primary" type="button" data-task-retry="' + esc(t.id) + '">' + (t.hasRemoteTask ? '拉取成片' : '重试') + '</button>' + delBtn
        : (t.status === 'waiting' ? '<button class="btn small primary" type="button" data-task-start="' + esc(t.id) + '">' + (t.hasRemoteTask ? '拉取成片' : '开始生成') + '</button>' + delBtn : '')); /* 未完成不显示下载/画质提升，等待/失败保留删除 */
    }
    return '<div class="vm-card" data-vm-card="' + esc(t.id) + '">'
      + '<div class="vm-media">' + media
      + '<input type="checkbox" class="vm-check" data-task-check="' + esc(t.id) + '"' + (selected[t.id] ? ' checked' : '') + (vmDeletable ? '' : ' disabled title="仅已完成/失败可选"') + '>'
      + (hasOutput ? '<button type="button" class="vm-mute" data-vm-mute="' + esc(t.id) + '" aria-label="静音切换">🔇</button>' : '')
      + '</div>'
      + '<div class="vm-body">'
      + (tags.length ? '<div class="vm-tags">' + tags.map(function (g) { return '<span class="vm-tag">' + esc(g) + '</span>'; }).join('') + '</div>' : '')
      +  '<div class="vm-meta"><span class="vm-dur">' + esc(dur) + '</span>' + (t.kind === 'enh' ? '' : ' · ' + esc(ratio)) + ' · ' + esc(fmtDateTime(t.createdAt)) + '</div>'
      + prog
      + '<div class="vm-actions">' + actions + '</div></div></div>';
  }
  /* 视频管理页画质提升：有成片才进队列（复用本机 ffmpeg 画质提升，免费）；
     没成片只提示，不做假按钮 */
  var enhanceInFlight = {};
  async function enhanceVmTask(id) {
    if (enhanceInFlight[id]) return; // 连点不重复建画质提升任务
    var t = tasks.find(function (x) { return x.id === id; });
    if (!t) return;
    if (!t.outputPath) { toast('这条任务还没有成片，无法画质提升'); return; }
    enhanceInFlight[id] = true;
    try {
      var r = await window.api.submitEnhance([{ path: t.outputPath, name: t.sourceName || t.name || t.id, targetRes: '1080P', fps: 30 }]);
      if (!r.ok) { toast(r.error || '提交失败'); return; }
      toast('已加入画质提升队列（本机放大增强，非AI超分，免费），完成后在任务列表查看');
      refreshTaskLists();
    } catch (e) { toast('画质提升提交失败：' + ((e && e.message) || e)); }
    finally { delete enhanceInFlight[id]; }
  }
  function updateVmHeader() {
    var all = $('vmSelectAll');
    var cnt = $('vmSelCount');
    var sel = tasks.filter(function (t) { return selected[t.id]; }).length;
    if (all) all.checked = tasks.length > 0 && sel === tasks.length;
    if (cnt) cnt.textContent = '全选可选 (' + sel + '/' + tasks.length + ')';
    var dl = $('vmBatchDlBtn'), del = $('vmBatchDelBtn');
    if (dl) dl.disabled = !sel || !!submitLocks['vmBatchDlBtn'];
    if (del) del.disabled = !sel || !!submitLocks['vmBatchDelBtn'];
  }
  var vmSig = '';
  function renderVm() {
    var grid = $('vmGrid'), empty = $('vmEmpty');
    if (!grid) return;
    /* 按 id 去重兜底：连点提交曾一次建出两个同名任务（提交按钮现已防连点） */
    var seen = {}, list = [];
    tasks.forEach(function (t) { if (!seen[t.id]) { seen[t.id] = true; list.push(t); } });
    var q = (($('vmSearch')||{}).value||'').trim().toLowerCase();
    var kf = ($('vmKindFilter')||{}).value||'';
    var sf = ($('vmStatusFilter')||{}).value||'';
    if (q) list=list.filter(function(t){return ((t.name||'')+' '+(t.sourceName||'')+' '+(t.model||'')).toLowerCase().indexOf(q)>=0;});
    if (kf) list=list.filter(function(t){return t.kind===kf;});
    if (sf) list=list.filter(function(t){return t.status===sf;});
    if (empty) empty.style.display = list.length ? 'none' : '';
    if (!list.length) { grid.innerHTML = ''; vmSig = ''; updateVmHeader(); return; }
    /* 签名只含 id / 状态 / 成片 / 失败原因：签名不变时跳过重画，免得打断
       正在播放的卡片视频；进行中卡片的进度/已用时间只原地刷新 */
    var sig = q+'|'+kf+'|'+sf+'|'+list.map(function (t) { return t.id + ':' + t.status + ':' + (t.outputPath || '') + ':' + (t.outputExists ? '1' : '0') + ':' + (t.hasRemoteTask ? 'r' : '') + ':' + (t.failReason || ''); }).join('|');
    if (sig === vmSig) {
      /* 签名不变时跳过重画，免得打断正在播放的卡片视频；生成中卡片是原站
         占位卡（无进度条/百分比可刷新），这里只刷新表头勾选状态 */
      updateVmHeader();
      return;
    }
    vmSig = sig;
    grid.innerHTML = list.map(vmCardHtml).join('');
    observeThumbVideos(grid);
    updateVmHeader();
  }
  var tplMgrTab = 'sell';
  function renderTplMgr() {
    var list = $('tplMgrList'), count = $('tplmgrCount');
    if (!list) return;
    document.querySelectorAll('[data-prod-len]').forEach(function (b) { b.addEventListener('click', function () { prodSetLenMode(b.getAttribute('data-prod-len')); }); });
    document.querySelectorAll('[data-frame-len]').forEach(function (b) { b.addEventListener('click', function () { frameSetLenMode(b.getAttribute('data-frame-len')); }); });
    document.querySelectorAll('[data-sd-len]').forEach(function (b) { b.addEventListener('click', function () { sdSetLenMode(b.getAttribute('data-sd-len')); }); });
    var sdLongRange = $('sdDurLong');
    if (sdLongRange) sdLongRange.addEventListener('input', function () { var lv = $('sdDurLongVal'); if (lv) lv.textContent = sdDurNow() + 's'; syncSdModel(); });
    document.querySelectorAll('[data-tplmgr-tab]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-tplmgr-tab') === tplMgrTab); });
    var all = allTpls();
    var rows = tplMgrTab === 'sell' ? all.filter(function (t) { return !!t.user; })
      : tplMgrTab === 'fav' ? all.filter(function (t) { return !!favTpls[t.id]; })
      : all.filter(function (t) { return !t.user; });
    if (count) count.textContent = (tplMgrTab === 'sell' ? '我的出售（本机）' : tplMgrTab === 'fav' ? '收藏' : '解锁') + ' ' + rows.length + ' 个';
    if (!rows.length) { list.innerHTML = '<div class="empty">' + (tplMgrTab === 'sell' ? '还没有本机发布的模板。去「发布模板」页发布（本地记录，不冒充云端出售）。' : tplMgrTab === 'fav' ? '还没有收藏模板。在模板详情点「加入收藏」。' : '暂无解锁模板。') + '</div>'; return; }
    list.innerHTML = rows.map(function (t) {
      var isUser = !!t.user;
      return '<div class="tplmgr-row"><img src="' + esc(t.img) + '" alt=""><b>' + esc(t.name) + '</b><span>' + esc(t.cat) + ' · ' + esc(t.dur) + ' 秒' + (t.struct ? ' · ' + esc(t.struct) : '') + '</span>'
        + '<button class="btn small" type="button" data-tplmgr-use="' + esc(t.id) + '">去使用</button>'
        + (isUser ? '<button class="btn small danger" type="button" data-tplmgr-del="' + esc(t.id) + '">删除</button>' : '<span class="tag-gray">内置</span>')
        + '</div>';
    }).join('');
  }
  function renderFunds() {
    renderFundsBalances();
    var list = $('fundsList'), empty = $('fundsEmpty');
    if (!list) return;
    /* A-44：去掉 estCost/spent 过滤，全列任务，无金额的行显示“以客户端预估为准” */
    var rows = tasks.slice();
    if (empty) empty.style.display = rows.length ? 'none' : '';
    var kindLabel = { gen: '视频生成', tpl: '模板生视频', prod: '商品生视频', frame: '框架复刻', r11: '视频复刻 1:1', enh: '画质提升', rev: '视频反推', swap: '角色替换', wm: '去水印', sub: '去字幕' };
    list.innerHTML = rows.map(function (t) {
      /* A-43：行信息补模式 · 创建时间 · 模型 · 分辨率 */
      var mode = kindLabel[t.kind] || (t.kind || '—');
      if (t.mode === 'long') mode += ' · 长视频';
      var amount = (t.spent !== undefined && t.spent !== null)
        ? ('实扣 ¥' + Number(t.spent).toFixed(2))
        : (t.estCost ? ('预计 ¥' + Number(t.estCost).toFixed(2)) : '以客户端预估为准');
      return '<div class="fund-row"><span>' + esc(t.name || t.id) + '（本机记录）</span><span>' + esc(mode) + ' · ' + esc(fmtDateTime(t.createdAt)) + ' · ' + esc((typeof localTaskLabel === 'function' ? localTaskLabel(t) : '') || t.model || t.modelKey || '—') + ' · ' + esc((t.quality || '—').toUpperCase()) + '</span><span>' + esc(statusLabel(t.status)) + '</span><b>' + amount + '</b></div>';
    }).join('');
  }

  /* 提交后自动开始队列（A-01）：提交成功的新任务先进队，按顺序逐条跑；
     当前有任务在跑就等它跑完（onTaskChanged 收到 done/failed 再触发 drain），
     不会因为“已有任务正在生成”就把后提交的任务永远晾在 waiting 里 */
  var autoQueue = [];
  var autoDraining = false;
  function enqueueAutoStart(ids) {
    (ids || []).forEach(function (id) { if (id && autoQueue.indexOf(id) < 0) autoQueue.push(id); });
    drainAutoStart();
  }
  async function drainAutoStart() {
    if (autoDraining) return;
    autoDraining = true;
    try {
      while (autoQueue.length) {
        var id = autoQueue[0];
        var t = null;
        for (var i = 0; i < tasks.length; i++) if (tasks[i].id === id) { t = tasks[i]; break; }
        if (!t) break; // 任务还没合并进本地列表（task:changed 在路上），等它到了再触发 drain
        if (t.status === 'done' || t.status === 'failed' || t.status === 'running' || (t.outputPath && t.outputExists !== false)) { autoQueue.shift(); continue; } // 成片已在本机不再启动，防重复提交扣费
        var runningTasks = tasks.filter(function (x) { return x.status === 'running'; });
        var isExternalTask = function (x) { return x.kind === 'swap' || isExternalModel(getModel(x.modelKey)); };
        var isExt = isExternalTask(t);
        if (runningTasks.length >= (settings.taskConcurrency || 20)) break; // 满任务并发先排队，有任务完成再 drain 自动启动
        autoQueue.shift();
        var n = await startTaskIds([id]);
        if (!n) {
          var t2 = null;
          for (var j = 0; j < tasks.length; j++) if (tasks[j].id === id) { t2 = tasks[j]; break; }
          if (t2 && t2.status === 'waiting') { autoQueue.unshift(id); break; } // 启动失败，等下次触发再试
        }
      }
    } finally { autoDraining = false; }
  }
  var startInFlight = {};
  var downloadInFlight = {};
  async function startTaskIds(ids) {
    var started = 0;
    for (var i = 0; i < ids.length; i++) {
      var t = tasks.find(function (x) { return x.id === ids[i]; });
      /* 成片文件已在本机（状态可能停在 waiting/failed）绝不重提；
         同 id 启动请求在途时连点开始/重试不重复发 IPC。 */
      if (!t || t.status === 'running' || t.status === 'done' || (t.outputPath && t.outputExists !== false) || startInFlight[ids[i]]) continue;
      startInFlight[ids[i]] = true;
      try {
        var r = await window.api.startTask(ids[i]);
        if (!r.ok) { toast(r.error || '开始失败'); break; }
      if (r.queued) toast('已排队（第 ' + (r.position || 1) + ' 位），有空位自动开始');
        started++;
      } catch (e) { toast('开始失败：' + ((e && e.message) || e)); break; }
      finally { delete startInFlight[ids[i]]; }
    }
    return started;
  }

  /* ================= 事件绑定 ================= */

  /* ================= 超级编导（首页，2026-12-17 同步） ================= */
  var SD_TEXT = {
    prod: { mat: '商品素材', add: '添加素材', name: '商品名称', ph: '例：挂脖风扇USB充电静音便携式小风扇',
      hint: '建议包含核心品名、材质与关键属性，方便编导与语音识别精准捕捉关键词',
      plain: '请直接用大白话描述您的想法和需求，不需要专业术语，AI将会结合您的产品为您创作符合您想法和需求的提示词，一键出片\n\n示例：我想做一个夏天情侣日常的小剧情，整体要真实接地气，就像平时生活里真实发生的一样，不要那种假假的广告感，也不要出现字幕和文字。主角是一对二十多岁的年轻情侣，女生扎着马尾穿清爽夏装，男生穿简单T恤。一开始在闷热的房间里，女生刚化好妆准备出门约会，热得额头冒汗一直拿纸巾擦，烦得直抱怨天太热不想去了。这时男生笑着把挂脖风扇给她戴上打开，女生本来还有点嫌弃，担心戴着重、声音吵或者会卷头发，结果一打开凉风把碎发都吹动了，而且几乎没什么噪音，她表情一下子从烦躁变成惊喜。接着两人出门顶着大太阳逛街，女生戴着它一边喝冰饮一边逛，完全解放双手，顺手调大风力，边走边夸这风扇轻便不累脖子、无叶不卡头发、逛一整天都有电。最后女生开心挽着男生自然收尾，像跟朋友真心安利一样。整体对话要自然有情绪起伏，节奏紧凑别拖沓，声音保留真实人声和轻微环境音就好，不用加吵闹的背景音乐。',
      missMat: '请先上传至少 1 张商品图片', missName: '请先填写商品名称' },
    factory: { mat: '工厂 / 门店实拍素材', add: '添加实拍', name: '工厂 / 门店名称', ph: '例：XX五金制品厂 / XX服装批发档口',
      hint: '建议包含行业类型、核心特色或所在城市商圈，方便编导精准打造实景探访脚本',
      plain: '请直接用大白话描述您的想法和需求，不需要专业术语，AI将会结合您的工厂/门店为您创作符合您想法和需求的提示词，一键出片\n\n示例：我想做一个工厂实拍探访的小视频，整体要真实接地气，就像老板亲自带客户进厂看货一样，不要那种假假的广告感，也不要出现字幕和文字。开头先拍工厂大门和招牌，镜头跟着老板走进车间，一排排机器正在运转，工人熟练地操作、打包，货架上整齐码着成品。老板边走边介绍：咱们是源头工厂，做了十多年，原料都是自己把控，质检一道一道过，批发价直接给到客户，中间没有经销商加价。接着特写拍产品细节和打包发货区，一箱箱货装上车，强调现货充足、当天就能发。最后老板站在车间里对着镜头说：想拿货的直接来厂里看，量大价更优，支持贴牌定制。整体对话要自然有底气，节奏紧凑别拖沓，声音保留真实人声和轻微机器环境音就好，不用加吵闹的背景音乐。',
      missMat: '请先上传至少 1 张工厂 / 门店实拍素材图片', missName: '请先填写工厂 / 门店名称' }
  };
  function sdThumbHtml(f, kind, i) {
    var del = '<b data-sd-del="' + kind + ':' + i + '" title="移除">×</b>';
    if (kind === 'audio') return '<span class="chip">' + esc(f.name) + ' ' + del + '</span>';
    return '<span class="chip"><img src="' + esc(fileUrl(f.path)) + '" alt="">' + esc(f.name) + ' ' + del + '</span>';
  }
  function sdRenderMats() {
    var box = $('sdMatThumbs');
    if (box) {
      var html = sdState.imgs.map(function (f, i) { return sdThumbHtml(f, 'img', i); }).join('');
      if (sdState.audio) html += sdThumbHtml(sdState.audio, 'audio', 0);
      box.innerHTML = html;
    }
    var pb = $('sdPersonThumbs');
    if (pb) pb.innerHTML = sdState.person ? sdThumbHtml(sdState.person, 'person', 0) : '';
    var sb = $('sdSceneThumbs');
    if (sb) sb.innerHTML = sdState.scene ? sdThumbHtml(sdState.scene, 'scene', 0) : '';
    var q = $('sdQuota');
    if (q) q.textContent = '剩' + Math.max(0, 9 - sdState.imgs.length) + '图0视' + (sdState.audio ? 0 : 1) + '音';
    var gen = $('sdGenBtn');
    if (gen) gen.title = sdState.imgs.length ? '生成提示词' : SD_TEXT[sdState.mode].missMat;
  }
  function sdSetMode(mode) {
    sdState.mode = mode === 'factory' ? 'factory' : 'prod';
    var t = SD_TEXT[sdState.mode];
    document.querySelectorAll('[data-sd-mode]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-sd-mode') === sdState.mode);
    });
    var set = function (id, txt) { var el = $(id); if (el) el.textContent = txt; };
    set('sdMatLab', t.mat); set('sdMatAddLab', t.add); set('sdNameLab', t.name); set('sdNameHint', t.hint);
    var name = $('sdName'); if (name) name.placeholder = t.ph;
    var plainEl = $('sdPlain'); if (plainEl) plainEl.placeholder = t.plain;
    sdRenderMats();
  }
  function sdDurNow() {
    if (sdState.lenMode === 'long') return Math.max(46, Math.min(165, parseInt((($('sdDurLong') || {}).value), 10) || 46));
    return parseInt((($('sdDur') || {}).value), 10) || 30;
  }
  function sdSetLenMode(mode) {
    sdState.lenMode = mode === 'long' ? 'long' : 'short';
    document.querySelectorAll('[data-sd-len]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-sd-len') === sdState.lenMode); });
    var dw = $('sdDurWrap'), lw = $('sdDurLongWrap');
    if (dw) dw.classList.toggle('hidden', sdState.lenMode === 'long');
    if (lw) lw.classList.toggle('hidden', sdState.lenMode !== 'long');
    if (sdState.lenMode === 'long') {
      var r = $('sdRatio'); if (r) r.value = '9:16';
      modRes.sd = '480P';
      var lv = $('sdDurLongVal'); if (lv) lv.textContent = sdDurNow() + 's';
    } else { modRes.sd = '720P'; }
    syncSdModel();
  }
  function syncSdModel() {
    syncModelField('sd');
    var m = getModel(modSel.sd);
    var durSel = $('sdDur');
    if (durSel) {
      if (!durSel.options.length) {
        var opts = '';
        for (var d = 5; d <= 30; d++) opts += '<option value="' + d + '"' + (d === 30 ? ' selected' : '') + '>' + d + 's</option>';
        durSel.innerHTML = opts;
      }
      var dur = sdDurNow();
      var notes = [];
      if (sdState.lenMode === 'long') {
        var lplan = longSegPlan(m, dur);
        notes.push(longNoteText(m, dur, lplan.cost));
      } else if (!isExternalModel(m)) {
        var clamped = Math.max(m.secondsMin, Math.min(m.secondsMax, dur));
        if (m.secondsAllowed && m.secondsAllowed.indexOf(String(clamped)) === -1) {
          clamped = Number(m.secondsAllowed[m.secondsAllowed.length - 1]);
        }
        if (clamped !== dur) { durSel.value = String(clamped); notes.push('时长已按 ' + m.name + ' 支持范围改为 ' + clamped + ' 秒'); }
      } else if (m.segmentSeconds && dur > m.segmentSeconds) {
        var plan = externalPlan(m, dur);
        notes.push(m.name + ' 将自动分段拼接：' + plan.count + ' 段（' + plan.segmentSeconds.join('+') + ' 秒），预计 ¥' + plan.cost.toFixed(2));
      }
      var resSel = $('sdRes');
      if (resSel) {
        /* 画质档位顺序固定升序 480P/720P/768P/1080P；长视频统一480/720/1080默认480 */
        var resOpts = sdState.lenMode === 'long' ? ['480P', '720P', '1080P']
          : (m.resolutions || ['720P']).slice().sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
        var curOpts = Array.prototype.map.call(resSel.options, function (o) { return o.value; }).join(',');
        if (curOpts !== resOpts.join(',')) resSel.innerHTML = resOpts.map(function (r) { return '<option>' + r + '</option>'; }).join('');
        var want = modRes.sd || (sdState.lenMode === 'long' ? '480P' : '720P');
        if (resOpts.indexOf(want) === -1) want = resOpts[0];
        if (sdState.lenMode !== 'long' && m.resolutions.indexOf(want) === -1) {
          want = m.resolutions.slice().sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); })[0];
          notes.push('画质已按 ' + m.name + ' 支持范围改为 ' + want);
        }
        if (sdState.lenMode === 'long' && m.resolutions.indexOf(want) === -1) notes.push(m.name + ' 没有 ' + want + ' 档，实际按 ' + m.resolutions[0] + ' 生成计价');
        modRes.sd = want;
        resSel.value = want;
      }
      var note = $('sdClampNote');
      if (note) { note.textContent = notes.join('；'); note.classList.toggle('hidden', !notes.length); }
    }
    var face = $('sdFaceTag');
    if (face) { face.textContent = modelSupportsFace(m) ? '支持人脸' : '不支持人脸'; face.classList.toggle('blue', modelSupportsFace(m)); }
    /* 费用实价（v7.13.5）：AI 编导写脚本约 ¥0.01（zzai 聊天按 token 实扣、
       以账单为准，无 key/失败回落本机模板不扣费）；一键出片按所选线路实价
       ——外部线本地精确价（默认沧元 Muse Video 2.0 30 秒 ¥1.80），zzai 线
       走预估接口，没估出不编数字。改模型/时长/画质/比例实时重算。 */
    var sdDurNowV = sdDurNow();
    var sdResNow = ($('sdRes') || {}).value || modRes.sd || '720P';
    var sdRatioNow = ($('sdRatio') || {}).value || '9:16';
    var sdPlan = sdState.lenMode === 'long' ? null : externalPlan(m, sdDurNowV);
    var shootText, sdEstEntry = null;
    if (sdPlan) shootText = '¥' + sdPlan.cost.toFixed(2);
    else {
      sdEstEntry = sdState.lenMode === 'long' ? longFeeEst('sd', m, sdDurNowV, sdResNow, sdRatioNow) : requestUnitEst('sd', { modelKey: m.key, seconds: sdDurNowV, res: sdResNow, ratio: sdRatioNow, prompt: estPromptFor('sd') });
      shootText = sdEstEntry.state === 'ok' ? unitFeeText(sdEstEntry)
        : (sdEstEntry.state === 'pending' ? '正在预估…' : (sdEstEntry.noKey ? '配置 zzai key 后显示' : '预估暂不可用'));
    }
    var sdRange = null;
    var fee = $('sdFee');
    if (fee) {
      // 与网页版一致：编导费直接加到出片里，小胶囊只显示总价（默认 ¥1.81）；
      // 区间价（约 ¥低–¥高）两端各加编导费，不能误显“待预估”
      sdRange = rangeOf(sdEstEntry);
      if (sdPlan) fee.textContent = '⚡ 出片 ¥' + (sdPlan.cost + sdDirectorFee()).toFixed(2);
      else if (sdRange) fee.textContent = '⚡ 出片 约 ¥' + (sdRange.low + sdDirectorFee()).toFixed(2) + '–¥' + (sdRange.high + sdDirectorFee()).toFixed(2);
      else if (sdEstEntry && sdEstEntry.state === 'ok') fee.textContent = '⚡ 出片 ¥' + (sdEstEntry.amount + sdDirectorFee()).toFixed(2);
      else if (sdEstEntry && sdEstEntry.state === 'pending') fee.textContent = '⚡ 出片预估中…';
      else fee.textContent = '⚡ 出片待预估';
      fee.title = '出片总价已含编导费：' + sdDirectorFeeText() + ' + 出片 ' + shootText + '（' + m.name + ' ' + sdDurNowV + ' 秒 ' + sdResNow + '，失败退款以平台账单为准）';
    }
    var sdLn = $('sdLongNote');
    if (sdLn) {
      var sdFeeAmt = sdPlan ? sdPlan.cost : (sdEstEntry && sdEstEntry.state === 'ok' ? sdEstEntry.amount : null);
      sdLn.textContent = sdState.lenMode === 'long' ? longNoteText(m, sdDurNowV, sdFeeAmt) : '';
      sdLn.classList.toggle('hidden', sdState.lenMode !== 'long');
    }
    var shootBtn = $('sdShootBtn');
    /* v7.15.25 价格统一：按钮与右上胶囊同口径，均为含编导费总价
       （此前按钮只显出片价 ¥1.80、胶囊含编导费 ¥1.82，差2分像算错） */
    if (shootBtn) {
      var sdTotalText = shootText;
      if (sdPlan) sdTotalText = '¥' + (sdPlan.cost + sdDirectorFee()).toFixed(2);
      else if (sdRange) sdTotalText = '约 ¥' + (sdRange.low + sdDirectorFee()).toFixed(2) + '–¥' + (sdRange.high + sdDirectorFee()).toFixed(2);
      else if (sdEstEntry && sdEstEntry.state === 'ok') sdTotalText = '¥' + (sdEstEntry.amount + sdDirectorFee()).toFixed(2);
      shootBtn.textContent = '一键出片 ' + sdTotalText;
    }
    sdRenderMats();
  }
  var sdGenerating = false;
  /* 编导费按 usage 实算（输入 ¥0.941/百万、输出 ¥3.176/百万 token）；没跑过按约 ¥0.01 */
  var sdDirectorCost = null, sdDirectorUsage = null, sdDirectorFingerprint = '';
  function sdDirectorFee() { return sdDirectorCost !== null ? sdDirectorCost : 0.01; }
  function sdDirectorFeeText() { if (sdDirectorCost === 0) return '编导 ¥0.00（未调用 AI，不扣编导费）'; return sdDirectorCost !== null ? ('编导 ¥' + sdDirectorCost.toFixed(2) + '（按 token 实算' + (sdDirectorUsage ? '：输入 ' + sdDirectorUsage.prompt + ' + 输出 ' + sdDirectorUsage.completion + ' token' : '') + '，以 zzai 账单为准）') : '编导约 ¥0.01（按 token 实扣、以账单为准；无 key/失败时回落本机模板拼接不扣费）'; }
  function sdCostFromUsage(u) { if (!u) return null; var pin = Number(u.prompt_tokens), pout = Number(u.completion_tokens); if (!isFinite(pin) && !isFinite(pout)) return null; pin = isFinite(pin) ? pin : 0; pout = isFinite(pout) ? pout : 0; return { cost: Math.round(((pin * 0.941 + pout * 3.176) / 1000000) * 10000) / 10000, usage: { prompt: pin, completion: pout } }; }
  async function sdGeneratePrompt() {
    if (sdGenerating) return false;
    var t = SD_TEXT[sdState.mode];
    if (!sdState.imgs.length) { toast(t.missMat); return false; }
    var name = (($('sdName') || {}).value || '').trim();
    if (!name) { toast(t.missName); var ne = $('sdName'); if (ne) ne.focus(); return false; }
    var plain = (($('sdPlain') || {}).value || '').trim();
    if (!plain) { toast('请先用大白话描述你的需求'); var pe = $('sdPlain'); if (pe) pe.focus(); return false; }
    var m = getModel(modSel.sd);
    var dur = sdDurNow();
    var ratio = ($('sdRatio') || {}).value || '9:16';
    var res = ($('sdRes') || {}).value || modRes.sd || '720P';
    var country = ($('sdCountry') || {}).value || '中国';
    var lang = ($('sdLang') || {}).value || '普通话';
    /* 本机模板拼接（原逻辑）：AI 成功时作为硬约束草稿传给 AI，
       无 key / AI 失败时明示并直接用它，不冒充 AI 生成。 */
    var lines = [];
    lines.push('生成一条 ' + dur + ' 秒、' + ratio + '、' + res + ' 的' + (sdState.mode === 'factory' ? '工厂/门店探访' : '商品推广') + (sdState.lenMode === 'long' ? '长视频（分段生成拼接，每段只演对应时间段，人物服装场景全程一致）' : '短视频') + '。');
    lines.push((sdState.mode === 'factory' ? '工厂 / 门店名称：' : '商品名称：') + name);
    lines.push('目标国家：' + country + '；配音语言：' + lang + '。');
    lines.push('参考素材：' + sdState.imgs.length + ' 张' + t.mat + '图片，主体外观、包装、标签与参考图完全一致。');
    if (sdState.person) lines.push('固定人物：出镜人物全程使用参考的固定人物图，同一个人、同一服装。');
    if (sdState.scene) lines.push('固定场景：全程使用参考的固定场景图，环境保持一致。');
    if (sdState.audio) lines.push('参考音频：' + sdState.audio.name + '（音频保留进任务字段 directorAudio/refAudios，模型支持音频时带入）。');
    lines.push('需求描述：' + plain);
    lines.push('要求：真实接地气，镜头节奏紧凑，人物动作表情自然；口播用' + lang + '，声音保留真实人声和轻微环境音；不要烧录字幕、文字贴纸和水印。');
    lines.push('目标模型：' + m.name + '。');
    var draft = lines.join('\n');
    /* 指纹含完整路径：同名不同文件（换了图）必须重新写脚本，不能复用旧脚本 */
    var sdFp = [sdState.mode, name, plain, sdState.imgs.map(function (f) { return f.path || f.name; }).join(','), sdState.person ? (sdState.person.path || sdState.person.name) : '', sdState.scene ? (sdState.scene.path || sdState.scene.name) : '', sdState.audio ? (sdState.audio.path || sdState.audio.name) : '', dur, ratio, res, country, lang, m.key, sdState.lenMode].join('|');
    if (sdDirectorFingerprint && sdFp === sdDirectorFingerprint && (($('sdResultText') || {}).value || '').trim()) {
      toast('素材和需求没改，脚本已经写好了，不重复调用 AI 编导、不重复扣编导费；改一下需求或素材再点可重新写');
      return false;
    }
    var btn = $('sdGenBtn');
    var btnText = btn ? btn.textContent : '';
    sdGenerating = true;
    if (btn) { btn.disabled = true; btn.textContent = 'AI 看图写脚本中…'; }
    var r = null, callErr = '';
    try {
      if (window.api && window.api.runSdDirector) {
        r = await window.api.runSdDirector({
          mode: sdState.mode, name: name, plain: plain, dur: dur, ratio: ratio, res: res,
          country: country, lang: lang, modelName: m.name, imgCount: sdState.imgs.length,
          imgPaths: sdState.imgs.map(function (f) { return f.path; }),
          personPath: sdState.person ? sdState.person.path : '',
          scenePath: sdState.scene ? sdState.scene.path : '',
          hasPerson: !!sdState.person, hasScene: !!sdState.scene,
          audioName: sdState.audio ? sdState.audio.name : '', draft: draft
        });
      } else {
        callErr = '当前版本没有 AI 扩写接口';
      }
    } catch (e) { callErr = (e && e.message) || String(e || '未知错误'); }
    finally {
      sdGenerating = false;
      if (btn) { btn.disabled = false; btn.textContent = btnText || '生成提示词'; }
    }
    var out = $('sdResultText');
    var note = $('sdResultNote');
    if (r && r.ok && String(r.prompt || '').trim()) {
      sdDirectorFingerprint = sdFp;
      var sdCu = sdCostFromUsage(r.usage); if (sdCu) { sdDirectorCost = sdCu.cost; sdDirectorUsage = sdCu.usage; } else { sdDirectorCost = null; sdDirectorUsage = null; }
      if (out) out.value = String(r.prompt).trim();
      if (note) note.textContent = 'AI 看图生成（' + (r.model || 'qwen/qwen3.8-omni-flash') + '，已传 ' + (r.imgUsed || sdState.imgs.length) + ' 张素材图 image_url，' + sdDirectorFeeText() + '）；点「一键出片」按所选线路实价提交，也可带到视频生成页';
      toast('脚本已由 AI 看图生成（' + sdDirectorFeeText() + '）；一键出片按所选线路实价提交'); syncSdModel();
    } else {
      sdDirectorCost = 0; sdDirectorUsage = null; sdDirectorFingerprint = ''; // 回落模板没扣编导费，总价不加 ¥0.01；清指纹允许重试 AI
      if (out) out.value = draft;
      var why = (r && r.reason === 'no-key')
        ? '未配置 zzai key，未调用 AI'
        : 'AI 扩写失败：' + String(callErr || (r && r.error) || '未知错误').slice(0, 120);
      if (note) note.textContent = '模板拼接（' + why + '，已回落本机模板，不是 AI 生成）；配置 zzai key 后可 AI 扩写，不直接生成视频';
      toast('已用模板拼接生成提示词（' + why + '）'); syncSdModel();
    }
    var box = $('sdResult');
    if (box) { box.classList.remove('hidden'); box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    /* v7.15.25 长提示词多行重叠修复：隐藏状态赋值后显示，Chromium 文本域
       偶发不重绘导致行重叠。显示后回顶并强制重排触发重绘。 */
    if (out) { out.scrollTop = 0; void out.offsetHeight; out.style.display = 'none'; void out.offsetHeight; out.style.display = ''; out.scrollTop = 0; }
    return true;
  }

  /* 超级编导一键出片（与网页版对齐）：按当前脚本/提示词直接提交所选模型，
     进视频管理/任务列表，不再必须先带到视频生成页。费用：外部线按段精确价，
     zzai 模型按预估（没估出记 null 按实际扣费，不编数字）。 */
  async function sdShoot() {
    var m = getModel(modSel.sd);
    /* 先验出片 key/参考图再写脚本：没 key 时不先花编导费写完才拦下 */
    if (!ensureModelKeys(m, true)) return;
    var dur = sdDurNow();
    var ratio = ($('sdRatio') || {}).value || '9:16';
    var res = ($('sdRes') || {}).value || modRes.sd || '720P';
    var refs = sdState.imgs.slice();
    if (sdState.person) refs.push(sdState.person);
    if (sdState.scene) refs.push(sdState.scene);
    refs = refs.slice(0, m.maxImages || 9);
    if (isExternalModel(m) && !refs.length) { toast(m.name + ' 至少需要 1 张参考图'); return; }
    var prompt = (($('sdResultText') || {}).value || '').trim();
    if (!prompt) { await sdGeneratePrompt(); prompt = (($('sdResultText') || {}).value || '').trim(); if (!prompt) return; }
    var plan = sdState.lenMode === 'long' ? longSegPlan(m, dur) : externalPlan(m, dur);
    var longEst = sdState.lenMode === 'long' ? longFeeEst('sd', m, dur, res, ratio) : null;
    if (longEst && longEst.state === 'pending') { toast('正在预估长视频分段费用，请稍等'); return; }
    if (sdState.lenMode !== 'long' && estUnitPending(m.key, dur, res, ratio)) { toast('正在预估费用，请稍等'); return; }
    var est = longEst ? longEst.amount : (plan ? plan.cost : estUnitNow(m.key, dur, res, ratio));
    if (!lockBtn('sdShootBtn')) return;
    try {
      var r = await window.api.createTasks({ clientRequestId: newClientRequestId(), kind: 'gen', mode: sdState.lenMode === 'long' ? 'long' : 'short', name: '超级编导 · ' + (sdState.lenMode === 'long' ? '长视频 ' : '') + dur + ' 秒', modelKey: m.key, duration: dur, count: 1, quality: res.toLowerCase(), ratio: ratio, refImages: refs, refAudios: sdState.audio ? [sdState.audio] : [], kindData: { prompt: prompt, lenMode: sdState.lenMode, targetSeconds: dur, segments: plan ? plan.segmentSeconds : undefined, directorAudio: sdState.audio ? { path: sdState.audio.path, name: sdState.audio.name } : undefined }, estCost: (est === null || est === undefined) ? undefined : Math.round((est + sdDirectorFee()) * 100) / 100, confirmed: true });
      if (!r.ok) { toast(r.error || '建任务失败'); return; }
      toast('一键出片已提交：' + m.name + (est === null || est === undefined ? '' : '，预计 ¥' + (Number(est) + sdDirectorFee()).toFixed(2) + '（含编导费）') + '，进度见视频管理');
      enqueueAutoStart((r.tasks || []).map(function (t) { return t.id; }));
    } finally { unlockBtn('sdShootBtn'); }
  }
  async function sdToGen() {
    var prompt = (($('sdResultText') || {}).value || '').trim();
    if (!prompt) { await sdGeneratePrompt(); prompt = (($('sdResultText') || {}).value || '').trim(); if (!prompt) return; }
    modSel.gen = modSel.sd;
    modRes.gen = ($('sdRes') || {}).value || modRes.sd || '720P';
    var ratio = ($('sdRatio') || {}).value || '9:16';
    document.querySelectorAll('#genRatioSeg button').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-gen-ratio') === ratio);
    });
    var durSel = $('genDur');
    if (durSel) {
      var durNum = sdDurNow();
      /* 视频生成页时长只有 5/10/15/30 四档：编导时长就近对齐（等距取大档），不往下拉里塞新档 */
      var snapped = [5, 10, 15, 30].reduce(function (best, v) { return Math.abs(v - durNum) <= Math.abs(best - durNum) ? v : best; }, 5);
      durSel.value = String(snapped);
    }
    var resSel = $('genResSel');
    if (resSel) resSel.value = modRes.gen;
    var gp = $('genPrompt');
    if (gp) { gp.value = prompt; gp.dispatchEvent(new Event('input', { bubbles: true })); }
    genRefs = sdState.imgs.slice();
    if (sdState.person) genRefs.push(sdState.person);
    if (sdState.scene) genRefs.push(sdState.scene);
    genRefs = genRefs.slice(0, 9);
    navTo('gen');
    syncModule('gen');
    renderGenRefs();
    toast(sdState.audio ? '已带到视频生成（素材为本机文件）；参考音频已保留在编导任务字段，生成页提交时按模型音频上限带入' : '已带到视频生成，素材为本机文件，确认费用后再提交');
  }
  var sdRecog = null, sdRecogBase = '';
  function sdVoiceNote(txt) {
    var el = $('sdVoiceNote');
    if (el) { el.textContent = txt || ''; el.classList.toggle('hidden', !txt); }
  }
  function sdVoiceStart() {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { sdVoiceNote('语音不可用：本机客户端没有语音识别服务，按住说话用不了，请打字输入'); toast('语音不可用：客户端没有语音识别服务，请打字输入'); return; }
    if (sdRecog) return;
    sdRecogBase = (($('sdPlain') || {}).value || '');
    sdRecog = new SR();
    sdRecog.lang = 'zh-CN';
    sdRecog.interimResults = true;
    sdRecog.continuous = true;
    sdRecog.onresult = function (ev) {
      var txt = '';
      for (var i = 0; i < ev.results.length; i++) txt += ev.results[i][0].transcript;
      var pe = $('sdPlain');
      if (pe) {
        pe.value = (sdRecogBase + txt).slice(0, 4500);
        pe.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    sdRecog.onerror = function (ev) { sdVoiceNote('语音识别失败：' + (ev.error || '未知错误') + '，请打字输入'); };
    sdRecog.onend = function () { sdRecog = null; sdVoiceNote(''); };
    try { sdRecog.start(); sdVoiceNote('正在听…松开结束'); }
    catch (e) { sdRecog = null; sdVoiceNote('语音识别启动失败，请打字输入'); }
  }
  function sdVoiceStop() {
    if (sdRecog) { try { sdRecog.stop(); } catch (e) {} }
  }

  /* ================= 角色替换 / 去水印 / 去字幕 ================= */
  var TOOL_META = {
    swap: { label: '角色替换', maxMB: 150, minSec: 5, maxSec: 300, submit: 'swapSubmitBtn' },
    wm: { label: '去水印', maxMB: 255, minSec: 3, maxSec: 3600, submit: 'wmSubmitBtn' },
    sub: { label: '去字幕', maxMB: 255, minSec: 3, maxSec: 3600, submit: 'subSubmitBtn' }
  };
  function toolVideoError(kind, v) {
    var meta = TOOL_META[kind];
    if (!v) return '';
    var ext = String(v.name || '').split('.').pop().toLowerCase();
    if (kind !== 'swap' && ['mp4', 'mov', 'webm'].indexOf(ext) === -1) return '只支持 MP4 / MOV / WEBM 格式';
    if (v.sizeMB && v.sizeMB > meta.maxMB) return '视频超过 ' + meta.maxMB + 'MB 上限（当前 ' + v.sizeMB.toFixed(1) + 'MB）';
    if (v.duration && (v.duration < meta.minSec || v.duration > meta.maxSec)) {
      return '时长需在 ' + meta.minSec + '–' + meta.maxSec + ' 秒之间（当前 ' + Math.round(v.duration) + ' 秒）';
    }
    return '';
  }
  function renderToolState(kind) {
    var st = toolState[kind];
    if (!st) return;
    var info = $(kind + 'VidInfo'), err = $(kind + 'VidErr');
    if (info) {
      info.innerHTML = st.video
        ? '<span class="chip"><video src="' + esc(fileUrl(st.video.path)) + '" muted playsinline preload="metadata" style="width:44px;height:44px;object-fit:cover;border-radius:6px"></video>'
          + esc(st.video.name)
          + (st.video.duration ? ' · ' + fmtDur(st.video.duration) : (st.probing ? ' · 正在读取时长…' : ' · 没读到时长'))
          + (st.video.sizeMB ? ' · ' + st.video.sizeMB.toFixed(1) + 'MB' : '')
          + ' <b data-tool-del="' + kind + ':video" title="移除">×</b></span>'
        : '';
    }
    if (err) err.textContent = toolVideoError(kind, st.video);
    var submitBtn = $(kind + 'SubmitBtn');
    if (submitBtn) submitBtn.disabled = !!submitLocks[kind + 'SubmitBtn'] || !st.video || !!toolVideoError(kind, st.video) || (kind === 'swap' && !st.person);
    if (kind === 'swap') {
      var pinfo = $('swapImgInfo'), perr = $('swapImgErr');
      if (pinfo) pinfo.innerHTML = (st.persons&&st.persons.length?st.persons:(st.person?[st.person]:[])).map(function(x){return '<span class="chip"><img src="'+esc(fileUrl(x.path))+'" alt="">'+esc(x.name)+'</span>';}).join('') + (st.person?' <b data-tool-del="swap:person" title="移除全部">×</b>':'');
      if (perr) {
        var ext = st.person ? String(st.person.name || '').split('.').pop().toLowerCase() : '';
        perr.textContent = st.person && ['jpg', 'jpeg', 'png', 'webp'].indexOf(ext) === -1 ? '人物图片只支持 jpg / jpeg / png / webp' : '';
      }
      var fee = $('swapFeeText');
      if (fee) {
        var dur = st.video && st.video.duration;
        var swapMk = (($('swapLine') || {}).value) || 'zzai-charswap';
        if (swapMk === 'zzai-charswap') {
          if (dur) { var cp = externalPlan(getModel('zzai-charswap'), dur); fee.textContent = 'zzai 角色替换极速版 ¥0.03/秒 × ' + cp.submittedSeconds + ' 秒（' + cp.count + ' 段）= ¥' + cp.cost.toFixed(2) + '（只换人不换产品）'; }
          else fee.textContent = 'zzai 角色替换极速版 ¥0.03/秒（15秒 ¥0.45、30秒两段 ¥0.90；只换人不换产品）';
        } else if (dur) {
          var oq = omniQuote(dur);
          fee.textContent = '沧元 omni ' + oq.count + ' 段 × ¥1.00 = ¥' + oq.cost.toFixed(2) + '（参考15秒一段、提交参数duration=10；ceil(' + Math.ceil(dur) + '/15)×¥1.00）';
        } else fee.textContent = '沧元 omni ¥1.00/15秒段（参考15秒一段，提交参数duration=10；30秒 ¥2.00）';
      }
      var pc = $('swapPromptCount'), pp = $('swapPrompt');
      if (pc && pp) pc.textContent = pp.value.length + '/500';
    }
  }
  async function setToolVideo(kind, file) {
    var st = toolState[kind];
    st.video = { path: file.path, name: file.name, sizeMB: file.sizeMB || (file.size ? file.size / 1024 / 1024 : null), duration: file.duration || null };
    renderToolState(kind);
    if (!st.video.duration) {
      st.probing = true;
      renderToolState(kind);
      var info = null;
      try { info = await probeVideoFile(file.path); } catch (e) { info = { ok: false }; }
      var dur = probeDurationOk(info);
      if (dur === null) dur = await readVideoDurationFallback(file.path);
      st.probing = false;
      if (st.video && st.video.path === file.path) {
        st.video.duration = dur;
        if (info && info.ok && info.size && !st.video.sizeMB) st.video.sizeMB = info.size / 1024 / 1024;
      }
      renderToolState(kind);
    }
  }
  async function parseToolLink(kind) {
    var meta = TOOL_META[kind];
    var raw = (($ (kind + 'LinkInput') || {}).value || '').trim();
    if (!raw) { toast('请先粘贴抖音链接（或分享口令）'); return; }
    var btnId = kind + 'ParseBtn';
    if (!lockBtn(btnId)) return;
    toast('正在解析链接…');
    var p = await callParseDouyinLink(raw, meta.maxMB, meta.maxSec);
    unlockBtn(btnId);
    var chip = $(kind + 'LinkChip');
    if (!p.ok) {
      if (chip) chip.innerHTML = p.title ? linkParseChipHtml(p) : '';
      toast(p.error || '解析失败');
      return;
    }
    if (chip) chip.innerHTML = linkParseChipHtml(p);
    await setToolVideo(kind, { path: p.path, name: p.name, sizeMB: p.sizeMB || null, duration: p.duration || null });
    toast('已解析并下载：' + (p.title || p.name));
  }
  async function submitTool(kind) {
    var meta = TOOL_META[kind];
    var st = toolState[kind];
    if (!st.video) { toast('请先上传原视频，或粘贴抖音链接解析'); return; }
    if (st.probing) { toast('正在读取视频信息，请稍等'); return; }
    var verr = toolVideoError(kind, st.video);
    if (verr) { toast(verr); return; }
    if (!st.video.duration) { toast('没读到视频时长，无法确认是否在 ' + meta.minSec + '–' + meta.maxSec + ' 秒内，请换一条视频'); return; }
    var draft = {
      kind: kind,
      videos: [{ path: st.video.path, name: st.video.name, duration: st.video.duration, sizeMB: st.video.sizeMB }],
      confirmed: true
    };
    if (kind === 'swap') {
      if (!st.person) { toast('请先上传人物图片'); return; }
      var ext = String(st.person.name || '').split('.').pop().toLowerCase();
      if (['jpg', 'jpeg', 'png', 'webp'].indexOf(ext) === -1) { toast('人物图片只支持 jpg / jpeg / png / webp'); return; }
      var swapModelKey = (($('swapLine') || {}).value) || 'zzai-charswap';
      if (!ensureModelKeys(getModel(swapModelKey), true)) return;
      draft.modelKey = swapModelKey;
      draft.refs = { role: { path: st.person.path, name: st.person.name }, roleList: (st.persons&&st.persons.length?st.persons:[st.person]).map(function(x){return {path:x.path,name:x.name};}) };
      draft.ratio = ($('swapRatio') || {}).value || '9:16';
      draft.quality = swapModelKey === 'zzai-charswap' ? '768p' : '720p';
      draft.estCost = swapModelKey === 'zzai-charswap' ? externalPlan(getModel('zzai-charswap'), st.video.duration).cost : omniQuote(st.video.duration).cost;
      draft.kindData = { prompt: (($('swapPrompt') || {}).value || '').trim() || '仅替换视频中的主体人物，严格保持原视频的动作姿态、表情、光线和背景环境完全不变' };
    }
    if (!lockBtn(meta.submit)) return;
    try {
      draft.clientRequestId = draft.clientRequestId || newClientRequestId();
      var r = await window.api.createTasks(draft);
      if (!r.ok) { toast(r.error || '建任务失败'); return; }
      toast(meta.label + '任务已加入队列，开始处理后在右侧列表查看进度');
      enqueueAutoStart((r.tasks || []).map(function (t) { return t.id; }));
      renderModList(kind);
    } finally { unlockBtn(meta.submit); }
  }

  /* N2 定向轮询：只轮询进行中任务（running 或 waiting+已有平台任务号），
     用 getTaskDetail 逐条定向拉，不全量刷；终态刷余额（onTaskChanged 已有，
     这里轮询发现终态同样刷）。某平台出现429则停该平台轮询并明示，不再请求。 */
  var pollPausedProviders = {};
  var pollTimer = null, pollInFlight = false;
  function taskProvider(t) { var m = getModel(t.modelKey || ''); return (m && m.provider) || 'zzai'; }
  function note429(provider, msg) {
    if (!provider || pollPausedProviders[provider]) return;
    pollPausedProviders[provider] = true;
    var name = providerLabel(provider);
    var el = $('pollNotice');
    if (el) { el.textContent = name + ' 平台返回 429（请求过于频繁），已停止对 ' + name + ' 的定向轮询，避免继续触发限流；任务本身不受影响，稍后刷新页面或重启客户端恢复轮询。' + (msg ? '（' + String(msg).slice(0, 120) + '）' : ''); el.classList.remove('hidden'); }
    toast(name + ' 429限流：已停该平台轮询');
  }
  function check429(provider, text) { if (text && /(^|\D)429(\D|$)|too many requests|rate.?limit/i.test(String(text))) { note429(provider, text); return true; } return false; }
  async function pollRunningTasks() {
    if (pollInFlight || !window.api || !window.api.getTaskDetail) return;
    var targets = tasks.filter(function (t) {
      return (t.status === 'running' || (t.status === 'waiting' && t.hasRemoteTask)) && !pollPausedProviders[taskProvider(t)];
    });
    if (!targets.length) return;
    pollInFlight = true;
    try {
      for (var i = 0; i < targets.length; i++) {
        var t = targets[i];
        try {
          var r = await window.api.getTaskDetail(t.id);
          if (r && r.ok && r.task) {
            check429(taskProvider(r.task), (r.task.failReason || '') + ' ' + (r.task.stageNote || ''));
            var idx = tasks.findIndex(function (x) { return x.id === r.task.id; });
            var wasTerminal = t.status === 'done' || t.status === 'failed';
            if (idx >= 0) tasks[idx] = r.task;
            if (!wasTerminal && (r.task.status === 'done' || r.task.status === 'failed')) refreshBalance(true);
          } else if (r && r.error) check429(taskProvider(t), r.error);
        } catch (e) { check429(taskProvider(t), (e && e.message) || e); }
      }
      refreshTaskLists();
    } finally { pollInFlight = false; }
  }
  function startTaskPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(pollRunningTasks, 15000);
  }
  function bindEvents() {
    var announceClose = $('announceCloseBtn');
    if (announceClose) announceClose.addEventListener('click', function () { var b = $('announceBar'); if (b) b.classList.add('hidden'); });
    var dlgInput = $('r11DialogueNew');
    if (dlgInput) dlgInput.addEventListener('input', function () {
      r11.dialogueNew = dlgInput.value.slice(0, 500);
      var c = $('r11DialogueCount'); if (c) c.textContent = r11.dialogueNew.length + '/500';
      if (!r11PromptEdited) setR11Prompt(buildR11Prompt());
      renderR11Cost();
    });
    document.querySelectorAll('[data-tplmgr-tab]').forEach(function (b) {
      b.addEventListener('click', function () { tplMgrTab = b.getAttribute('data-tplmgr-tab'); renderTplMgr(); });
    });
    /* N3：视频管理悬停400ms播放，移开暂停 */
    var vmHoverTimer = null, vmHoverVideo = null;
    document.addEventListener('mouseover', function (e) {
      var v = e.target && e.target.closest ? e.target.closest('video[data-vm-hover]') : null;
      if (!v || v === vmHoverVideo) return;
      vmHoverVideo = v;
      clearTimeout(vmHoverTimer);
      vmHoverTimer = setTimeout(function () {
        if (vmHoverVideo !== v) return;
        if (!v.getAttribute('src')) v.src = v.getAttribute('data-src') || '';
        var pp = v.play && v.play(); if (pp && pp.catch) pp.catch(function () {});
      }, 400);
    });
    document.addEventListener('mouseout', function (e) {
      var v = e.target && e.target.closest ? e.target.closest('video[data-vm-hover]') : null;
      if (!v) return;
      clearTimeout(vmHoverTimer);
      if (vmHoverVideo === v) vmHoverVideo = null;
      try { v.pause(); } catch (err) {}
    });
    document.addEventListener('click', function (e) {
      /* 侧栏分组（视频/资产）折叠：CSS .closed 早有，之前没绑点击是假按钮 */
      var grp = e.target.closest('[data-group]');
      if (grp) {
        var items = $(grp.getAttribute('data-group'));
        var closed = grp.classList.toggle('closed');
        if (items) items.classList.toggle('closed', closed);
        grp.setAttribute('aria-expanded', closed ? 'false' : 'true');
        return;
      }
      /* 视频管理卡片：点视频画面只播放 / 暂停，不弹详情（放最前面，免得被
         下面的 closest() 分支抢走；勾选框和静音按钮是视频的兄弟元素，不受影响） */
      var vmPlay = e.target.closest('video[data-vm-play]');
      if (vmPlay) {
        if (vmPlay.paused) {
          if (!vmPlay.getAttribute('src')) vmPlay.src = vmPlay.getAttribute('data-src') || '';
          var pp = vmPlay.play(); if (pp && pp.catch) pp.catch(function () {});
        } else { vmPlay.pause(); }
        return;
      }
      var segBtn = e.target.closest('.seg button, .cseg button');
      /* v7.7：1:1 生成方式开关（逐段/一起），切换后记住（主进程 settings） */
      if (segBtn && segBtn.closest('[data-r11-genmode]')) {
        r11.genMode = segBtn.getAttribute('data-val') === 'parallel' ? 'parallel' : 'serial';
        renderR11Settings();
        if (window.api && window.api.setR11GenMode) window.api.setR11GenMode(r11.genMode);
        return;
      }
      if (segBtn && !segBtn.closest('[data-r11-set]')) { handleSegButton(segBtn); return; }
      if (segBtn && segBtn.closest('[data-r11-set]')) {
        var gEl = segBtn.closest('[data-r11-set]');
        r11.set[gEl.getAttribute('data-r11-set')] = segBtn.getAttribute('data-val');
        applyR11LongRule();
        renderR11Settings();
        return;
      }
      var t = e.target.closest('[data-nav], [data-wall-mute], [data-cat], [data-tpl], [data-act], [data-pick-model], [data-r11-line-pick], [data-frame-model], [data-task], [data-task-check], [data-task-start], [data-task-detail], [data-task-open], [data-task-download], [data-task-retry], [data-task-stop-line], [data-task-ack-unknown], [data-task-del], [data-task-enhance], [data-task-enhance-goto], [data-task-mute], [data-r11-rm-img], [data-vm-mute], [data-enh-del], [data-tplmgr-del], [data-tplmgr-use], [data-genref-del], [data-tdmedia-del], [data-at], [data-model-field], [data-sd-mode], [data-sd-del], [data-tool-del]');
      if (!t) return;
      if (t.hasAttribute('data-nav')) { e.preventDefault(); navTo(t.getAttribute('data-nav')); return; }
      if (t.hasAttribute('data-wall-mute')) {
        /* 模板卡静音切换：只切这一张卡的演示视频，不打开详情 */
        var wcard = t.closest('[data-tpl]');
        var wv = wcard ? ensureWallVideo(wcard) : null;
        if (wv) { wv.muted = !wv.muted; t.textContent = wv.muted ? '🔇' : '🔊'; }
        return;
      }
      if (t.hasAttribute('data-cat')) {
        var cat = t.getAttribute('data-cat');
        if (t.closest('#wallCats')) { wallCat = cat; renderWall(); }
        if (t.closest('#tplWallCats')) { tplWallCat = cat; renderTplWall(); }
        return;
      }
      if (t.hasAttribute('data-act')) {
        var cardEl = t.closest('[data-tpl]');
        if (cardEl) { openTplDetail(parseInt(cardEl.getAttribute('data-tpl'), 10), t.getAttribute('data-act')); return; }
      }
      if (t.hasAttribute('data-tpl')) {
        var actEl = e.target.closest('[data-act]');
        var act = actEl ? actEl.getAttribute('data-act') : 'same';
        openTplDetail(parseInt(t.getAttribute('data-tpl'), 10), act);
        return;
      }
      if (t.hasAttribute('data-pick-model')) {
        if (t.disabled) return; // A-20：超长模型卡片已禁用，点不动
        modSel[modelCtx] = t.getAttribute('data-pick-model');
        renderModelPicker();
        syncModule(modelCtx);
        return;
      }
      if (t.hasAttribute('data-r11-line-pick')) {
        tempLine = parseInt(t.getAttribute('data-r11-line-pick'), 10);
        renderR11LineGrid();
        return;
      }
      if (t.hasAttribute('data-frame-model')) {
        modSel.frame = t.getAttribute('data-frame-model');
        renderFrameFee();
        return;
      }
      if (t.hasAttribute('data-task') && !e.target.closest('button, input, select, a, video')) {
        var ct = tasks.find(function (x) { return x.id === t.getAttribute('data-task'); });
        if (ct && ct.kind === 'rev' && ct.status === 'done' && ct.revResult) {
          if (!fillRevResult(ct.revResult, ct)) return;
          navTo('rev');
          toast('已回填这条反推结果，可查看/复制/重新生成');
        }
        return;
      }
      if (t.hasAttribute('data-task-check')) {
        var cid = t.getAttribute('data-task-check');
        if (t.checked && t.closest('#vmGrid') && Object.keys(selected).length >= 20 && !selected[cid]) { t.checked = false; toast('批量最多选 20 条'); return; }
        if (t.checked) selected[cid] = true; else delete selected[cid];
        /* 只同步同 id 的其它复选框 + 批量条/表头，不全量重渲染任务列表
           （整表 innerHTML 会打断缩略图播放、堵渲染线程） */
        document.querySelectorAll('[data-task-check]').forEach(function (cb) {
          if (cb.getAttribute('data-task-check') === cid) cb.checked = !!selected[cid];
        });
        renderR11BatchBar(tasks.filter(function (x) { return x.kind === 'r11'; }));
        updateVmHeader();
        return;
      }
      if (t.hasAttribute('data-task-detail')) { openDetail(t.getAttribute('data-task-detail')); return; }
      if (t.hasAttribute('data-task-start')) { startTaskIds([t.getAttribute('data-task-start')]); return; }
      if (t.hasAttribute('data-task-open')) { window.api.openOutput(t.getAttribute('data-task-open')); return; }
      if (t.hasAttribute('data-task-download')) {
        var dlId = t.getAttribute('data-task-download');
        if (downloadInFlight[dlId]) return; // 连点不重复弹保存框
        downloadInFlight[dlId] = true;
        Promise.resolve(window.api.downloadTask(dlId)).then(function (r) { if (r && r.ok === false && r.error) toast(r.error); }).catch(function (err) { toast('下载失败：' + ((err && err.message) || err)); }).then(function () { delete downloadInFlight[dlId]; });
        return;
      }
      if (t.hasAttribute('data-task-retry')) { startTaskIds([t.getAttribute('data-task-retry')]); return; }
      if (t.hasAttribute('data-task-stop-line')) { toast('已停下这条（卡片未删）：不要整条重跑，去「视频复刻 1:1」页换线路重新提交。已完成段文件在本机任务目录，点「删除」会连段文件一起删，删前先自行留存。'); return; }
      if (t.hasAttribute('data-task-ack-unknown')) {
        (async function () {
          var ackId = t.getAttribute('data-task-ack-unknown');
          if (!confirm('确认已经去平台后台核对过、没有这条任务也没有扣费？确认后才允许重新提交；如果后台其实有任务，重提会重复扣费。')) return;
          var r = await window.api.acknowledgeUnknown(ackId);
          if (!r || !r.ok) { toast((r && r.error) || '对账确认失败'); return; }
          var idx = tasks.findIndex(function (x) { return x.id === ackId; });
          if (idx >= 0 && r.task) tasks[idx] = r.task;
          var dlg = $('detailDialog'); if (dlg && dlg.open) dlg.close();
          refreshTaskLists();
          toast('已对账确认，点开始/重试将以新尝试重新提交');
        })();
        return;
      }
      if (t.hasAttribute('data-task-del')) {
        if (t.disabled) return;
        (async function () {
          var delId = t.getAttribute('data-task-del');
          var delTask = tasks.find(function (x) { return x.id === delId; });
          if (delTask && t.closest('#vmGrid') && !(delTask.status === 'done' || delTask.status === 'failed' || (delTask.outputPath && delTask.outputExists === true))) { toast('仅已完成/失败可删'); return; }
          await window.api.deleteTasks([delId]);
          /* 主进程删完不会推送事件，本地列表也要去掉，否则卡片还留在屏幕上 */
          tasks = tasks.filter(function (x) { return x.id !== delId; });
          delete selected[delId];
          toast('已删除');
          refreshTaskLists();
        })();
        return;
      }
      if (t.hasAttribute('data-task-enhance')) { enhanceVmTask(t.getAttribute('data-task-enhance')); return; }
      /* A-03：任务列表里的画质提升按钮——跳到画质提升页并提示在左侧上传成片 */
      if (t.hasAttribute('data-task-enhance-goto')) { navTo('enh'); toast('在左侧上传这条任务的成片视频，即可提升画质'); return; }
      if (t.hasAttribute('data-vm-mute')) {
        var mv = document.getElementById('vmVideo-' + t.getAttribute('data-vm-mute'));
        if (mv) { mv.muted = !mv.muted; t.textContent = mv.muted ? '🔇' : '🔊'; }
        return;
      }
      /* 完成态卡片缩略图静音切换（原站同款：点右上角圆形图标切换静音） */
      if (t.hasAttribute('data-task-mute')) {
        var tv = document.getElementById('taskVideo-' + t.getAttribute('data-task-mute'));
        if (tv) { tv.muted = !tv.muted; t.innerHTML = tv.muted ? svgSpeakerMuted : svgSpeakerOn; }
        return;
      }
      /* 1:1 替换素材缩略图右上角小 ×：移除这张替换图 */
      if (t.hasAttribute('data-r11-rm-img')) {
        var rk = t.getAttribute('data-r11-rm-img');
        var rIdx = parseInt(t.getAttribute('data-r11-rm-idx'), 10);
        if (Array.isArray(r11.ups[rk]) && rIdx >= 0 && rIdx < r11.ups[rk].length) { r11.ups[rk].splice(rIdx, 1); renderR11Settings(); }
        return;
      }
      if (t.hasAttribute('data-enh-del')) {
        enhState.files.splice(parseInt(t.getAttribute('data-enh-del'), 10), 1);
        renderEnhList();
        return;
      }
      if (t.hasAttribute('data-tplmgr-del')) {
        userTpls = userTpls.filter(function (x) { return x.id !== parseInt(t.getAttribute('data-tplmgr-del'), 10); });
        renderTplMgr();
        return;
      }
      /* A-39：模板管理行“去使用”——打开该模板的详情弹窗 */
      if (t.hasAttribute('data-tplmgr-use')) { openTplDetail(parseInt(t.getAttribute('data-tplmgr-use'), 10), 'same'); return; }
      if (t.hasAttribute('data-genref-del')) {
        genRefs.splice(parseInt(t.getAttribute('data-genref-del'), 10), 1);
        renderGenRefs();
        return;
      }
      if (t.hasAttribute('data-sd-mode')) { sdSetMode(t.getAttribute('data-sd-mode')); return; }
      if (t.hasAttribute('data-sd-del')) {
        var sdParts = String(t.getAttribute('data-sd-del')).split(':');
        if (sdParts[0] === 'img') sdState.imgs.splice(parseInt(sdParts[1], 10), 1);
        else if (sdParts[0] === 'audio') sdState.audio = null;
        else if (sdParts[0] === 'person') sdState.person = null;
        else if (sdParts[0] === 'scene') sdState.scene = null;
        sdRenderMats();
        return;
      }
      if (t.hasAttribute('data-tool-del')) {
        var toolParts = String(t.getAttribute('data-tool-del')).split(':');
        if (toolState[toolParts[0]]) {
          if (toolParts[1] === 'person') { toolState[toolParts[0]].person = null; toolState[toolParts[0]].persons = []; }
          else toolState[toolParts[0]].video = null;
          renderToolState(toolParts[0]);
        }
        return;
      }
      if (t.hasAttribute('data-tdmedia-del')) {
        tdRefs.media.splice(parseInt(t.getAttribute('data-tdmedia-del'), 10), 1);
        renderTdMedia();
        return;
      }
      if (t.hasAttribute('data-at')) {
        insertR11Mention(t.getAttribute('data-at'));
        var menu2 = $('r11AtMenu');
        if (menu2) menu2.classList.add('hidden');
        return;
      }
      if (t.hasAttribute('data-model-field')) {
        openModelPicker(t.getAttribute('data-model-field'));
        return;
      }
    });

    /* 直接绑定的按钮（按 id） */
    function on(id, fn) { var el = $(id); if (el) el.addEventListener('click', fn); }
    on('apiPillBtn', openZzaiDialog);
    /* v7.15.25 自动更新：启动静默查（无新版/失败不打扰），手动查三态明示；
       下载失败给手动下载链接兜底（GitHub 国内可能慢）。配置密钥存用户目录，
       覆盖安装不动，更新后不用重填。 */
    var updateChecking = false;
    async function runUpdateCheck(manual) {
      if (updateChecking) return; updateChecking = true;
      var btn = $('checkUpdateBtn');
      if (manual && btn) { btn.disabled = true; btn.textContent = '检查中…'; }
      try {
        var r = await window.api.checkUpdate();
        if (!r || !r.ok) {
          if (manual) alert('查更新失败：' + ((r && r.error) || '网络不通') + '\n可手动下载最新版：' + ((r && r.manualUrl) || 'https://github.com/zhangyuliang1026/ai-fuke-release/releases/latest'));
          return;
        }
        if (!r.hasUpdate) { if (manual) alert('已是最新版 v' + r.current); return; }
        if (!confirm('发现新版 v' + r.latest + '（当前 v' + r.current + '），现在下载并覆盖安装？配置和密钥保留不用重填。')) return;
        var asset = (r.assets || []).find(function (x) { return /\.exe$/i.test(x.name); }) || (r.assets || [])[0];
        if (!asset) { alert('新版没有可下载的安装包，可手动下载：' + (r.manualUrl || '')); return; }
        if (btn) btn.textContent = '下载中…';
        var d = await window.api.downloadUpdate(asset);
        alert(d && d.ok ? ('更新包已下载并校验通过，安装程序已打开：' + d.path + '\n按向导覆盖安装即可，旧版会被自动关闭，配置密钥保留。')
          : ('下载失败：' + ((d && d.error) || '') + '\n可手动下载最新版：' + (r.manualUrl || '')));
      } catch (e) {
        if (manual) alert('查更新失败：' + e.message + '\n可手动下载最新版：https://github.com/zhangyuliang1026/ai-fuke-release/releases/latest');
      } finally {
        updateChecking = false;
        if (btn) { btn.disabled = false; btn.textContent = '检查更新'; }
      }
    }
    on('checkUpdateBtn', function () { runUpdateCheck(true); });
    setTimeout(function () { runUpdateCheck(false); }, 8000);
    on('topRefreshBalBtn', function () { refreshBalance(false); });
    /* 三页演示视频（与网页版一致）：原视频 → 处理后对照，两格同步播放/暂停 */
    Array.prototype.forEach.call(document.querySelectorAll('.demo-card'), function (card) {
      var vids = Array.prototype.slice.call(card.querySelectorAll('video.demo-vid'));
      var btn = card.querySelector('.demo-sync');
      if (!btn || !vids.length) return;
      function syncLabel() { var playing = vids.some(function (v) { return !v.paused && !v.ended; }); btn.textContent = playing ? '⏸ 两格同步暂停' : '▶ 两格同步播放'; }
      vids.forEach(function (v) { v.addEventListener('play', syncLabel); v.addEventListener('pause', syncLabel); v.addEventListener('ended', syncLabel); });
      btn.addEventListener('click', function () {
        var playing = vids.some(function (v) { return !v.paused && !v.ended; });
        if (playing) { vids.forEach(function (v) { v.pause(); }); }
        else {
          var t0 = Math.min.apply(null, vids.map(function (v) { return v.ended ? 0 : v.currentTime; }));
          vids.forEach(function (v) { try { v.currentTime = t0; } catch (e) {} var pr = v.play(); if (pr && pr.catch) pr.catch(function () {}); });
        }
        setTimeout(syncLabel, 60);
      });
    });
    on('zzaiVerifyBtn', async function () {
      var key = ($('zzaiKeyInput') || {}).value || '';
      if (!key.startsWith('sk-')) { toast('key 应该以 sk- 开头，请检查是不是复制全了'); return; }
      if (!lockBtn('zzaiVerifyBtn')) return; // 连点不重复保存/验证/清除竞态
      try {
      var msg = $('zzaiVerifyMsg');
      if (msg) msg.textContent = '验证中…（向 zzai 查一次 key 是否可用）';
      var r = await window.api.saveKey(key);
      if (!r.ok) { if (msg) msg.textContent = r.error || '保存失败'; toast(r.error || '保存失败'); return; }
      settings = (await window.api.getState()).settings || settings;
      var chk = await window.api.selfCheck();
      if (!chk.ok) {
        await window.api.clearKey();
        settings = (await window.api.getState()).settings || settings;
        if (msg) msg.textContent = '验证不通过，key 未保存：' + (chk.results || []).filter(function (x) { return !x.ok; }).map(function (x) { return x.name + '（' + x.note + '）'; }).join('；');
        renderZzaiDialog();
        renderZzaiState();
        toast('验证不通过，key 未保存');
        return;
      }
      await refreshBalance(true);
      renderZzaiDialog();
      renderZzaiState();
      if (msg) msg.textContent = '验证通过，已保存到本机';
      toast('key 已保存并验证通过；平台总余额 ' + balanceSummaryText());
      } catch (e) { toast('保存失败：' + ((e && e.message) || e)); }
      finally { unlockBtn('zzaiVerifyBtn'); }
    });
    on('zzaiShowKeyBtn', function () {
      var el = $('zzaiKeyInput');
      if (el) el.type = el.type === 'password' ? 'text' : 'password';
    });
    on('zzaiRefreshBalBtn', function () { refreshBalance(false); });
    on('zzaiChangeKeyBtn', function () {
      var out = $('zzaiLoggedOutBox'), inn = $('zzaiLoggedInBox');
      if (out) out.classList.remove('hidden');
      if (inn) inn.classList.add('hidden');
      var el = $('zzaiKeyInput');
      if (el) el.value = '';
    });
    /* 待定项 4：清除 API Key 是真清除（调已有的 clear-key IPC：清掉已存 key，
       刷新余额 UI 与顶栏，toast 确认），不再是死按钮 */
    on('zzaiLogoutBtn', async function () {
      await window.api.clearKey();
      settings = (await window.api.getState()).settings || settings;
      /* 清生成 key 不影响平台总余额（账户令牌单独保存），总余额照常显示 */
      renderZzaiDialog();
      renderZzaiState();
      toast('API Key 已清除');
    });
    PROVIDER_KEY_UI.forEach(function (cfg) {
      on(cfg.save, async function () {
        var key = (($ (cfg.input) || {}).value || '').trim();
        if (!key.startsWith('sk-')) { toast(cfg.label + ' key 应该以 sk- 开头，请检查是不是复制全了'); return; }
        if (!lockBtn(cfg.save)) return;
        try {
        var r = await window.api.saveProviderKey(cfg.provider, cfg.group, key);
        if (!r.ok) { toast(r.error || '保存失败'); return; }
        settings = (await window.api.getState()).settings || settings;
        var el = $(cfg.input); if (el) el.value = '';
        renderProviderKeyBoxes();
        renderZzaiState();
        await refreshBalance(true);
        renderProviderKeyBoxes();
        toast(cfg.label + ' key 已保存；平台总余额 ' + balanceSummaryText());
        } catch (e) { toast('保存失败：' + ((e && e.message) || e)); }
        finally { unlockBtn(cfg.save); }
      });
      on(cfg.clear, async function () {
        await window.api.clearProviderKey(cfg.provider, cfg.group);
        settings = (await window.api.getState()).settings || settings;
        renderProviderKeyBoxes();
        renderZzaiState();
        refreshBalance(true);
        toast(cfg.label + ' key 已清除');
      });
    });
    /* 平台总余额（账户令牌）：保存时主进程先真调 /api/user/self 验证，
       成功才保存；失败不保存、原样报原因，输入保留方便改用户ID重试。 */
    ACCOUNT_ACCESS_UI.forEach(function (cfg) {
      on(cfg.save, async function () {
        var token = (($ (cfg.token) || {}).value || '').trim();
        var userId = (($ (cfg.userId) || {}).value || '').trim();
        var msg = $(cfg.msg);
        function fail(text) { if (msg) msg.textContent = text; toast(text); }
        if (!token) { fail('请粘贴' + cfg.label + '系统访问令牌（已存的令牌不会回显，换用户ID也要重新粘贴令牌验证）'); return; }
        if (/^sk-/i.test(token)) { fail('这串是 sk- 开头的生成 key，不是系统访问令牌：请去' + cfg.label + '后台个人设置/个人资料里生成“系统访问令牌”再粘贴'); return; }
        if (!/^\d+$/.test(userId)) { fail(cfg.label + '用户ID应该是纯数字（后台个人资料里看），请核对后再保存'); return; }
        var btn = $(cfg.save);
        if (btn) btn.disabled = true;
        if (msg) msg.textContent = '验证中…（向' + cfg.label + '查一次平台总余额，验证成功才保存）';
        try {
          var r = await window.api.saveAccountAccess(cfg.provider, token, userId);
          if (!r || !r.ok) { fail('验证不通过，未保存：' + ((r && r.error) || '平台没有给出原因')); return; }
          settings = r.settings || (await window.api.getState()).settings || settings;
          balanceRefreshSeq++;
          var st = accountBalances[cfg.provider];
          st.balance = Number(r.balance); st.used = r.used === null || r.used === undefined ? null : Number(r.used);
          st.stale = false; st.invalid = false; st.note = '';
          var tokenEl = $(cfg.token); if (tokenEl) tokenEl.value = '';
          if (msg) msg.textContent = '验证通过，已保存到本机；' + cfg.label + '平台总余额 ' + money(st.balance);
          renderAccountAccessBoxes();
          renderZzaiDialog();
          renderZzaiState();
          toast(cfg.label + '平台总余额 ' + money(st.balance) + '，令牌已保存');
        } catch (e) {
          fail('验证不通过，未保存：' + ((e && e.message) || '网络错误'));
        } finally {
          if (btn) btn.disabled = false;
        }
      });
      on(cfg.clear, async function () {
        await window.api.clearAccountAccess(cfg.provider);
        balanceRefreshSeq++;
        settings = (await window.api.getState()).settings || settings;
        var st = accountBalances[cfg.provider];
        st.balance = null; st.used = null; st.stale = false; st.invalid = false; st.note = '未填令牌';
        var tokenEl = $(cfg.token); if (tokenEl) tokenEl.value = '';
        var uidEl = $(cfg.userId); if (uidEl) uidEl.value = '';
        var msg = $(cfg.msg); if (msg) msg.textContent = '';
        renderAccountAccessBoxes();
        renderZzaiDialog();
        renderZzaiState();
        toast(cfg.label + '账户令牌已清除（只清这一家，生成 key 不受影响）');
      });
    });
    on('fundsAccountBtn', function () { openZzaiDialog(true); });
    on('cangyuanConcurrencySaveBtn', async function () {
      var n = parseInt(($('cangyuanConcurrencyInput') || {}).value, 10);
      var r = await window.api.setCangyuanConcurrency(n);
      settings = (await window.api.getState()).settings || settings;
      renderProviderKeyBoxes();
      toast('外部线路并发已设为 ' + (r.cangyuanConcurrency || settings.cangyuanConcurrency) + ' 条（分段+多任务合计）');
    });
    on('taskConcurrencySaveBtn', async function () {
      var n = parseInt(($('taskConcurrencyInput') || {}).value, 10);
      var r = await window.api.setTaskConcurrency(n);
      settings = (await window.api.getState()).settings || settings;
      renderProviderKeyBoxes();
      toast('同时生成任务数已设为 ' + (r.taskConcurrency || settings.taskConcurrency) + ' 条，超出的自动排队');
      drainAutoStart();
    });
    on('zzaiLoginCloseBtn', function () { var d = $('zzaiLoginDialog'); if (d) d.close(); });
    /* A-06：侧栏法律按钮，toast 文案照抄 WEB_SPEC §3.9 末尾 */
    on('sideOutDirBtn', async function () {
      var r = await window.api.pickOutputDir();
      if (!r.ok) { if (r.error) toast(r.error); return; }
      if (r.ok) {
        settings = (await window.api.getState()).settings || settings;
        renderOutDir();
        toast('成品输出文件夹已改成：' + (r.outputDir || r.path || ''));
      }
    });
    on('sideOpenOutDirBtn', function () { window.api.openOutputDir(); });
    on('closeDialogBtn', function () { var d = $('detailDialog'); if (d) d.close(); });
    on('modelDlgCloseBtn', function () { var d = $('modelDialog'); if (d) d.close(); });
    on('modelConfirmBtn', function () { var d = $('modelDialog'); if (d) d.close(); syncModule(modelCtx); });
    on('genSubmitBtn', submitGen);
    on('prodSubmitBtn', submitProd);
    on('frameSubmitBtn', submitFrame);
    on('r11SubmitBtn', submitR11);
    on('sdGenBtn', sdGeneratePrompt);
    on('sdToGenBtn', sdToGen);
    on('sdShootBtn', sdShoot);
    on('sdCopyBtn', function () {
      var el = $('sdResultText');
      if (el && el.value) navigator.clipboard.writeText(el.value).then(function () { toast('提示词已复制'); }).catch(function () { toast('复制失败，请手动选中复制'); });
      else toast('还没有生成的提示词');
    });
    on('sdFixBtn', function () {
      var area = $('sdFixArea'), btn = $('sdFixBtn');
      if (area) area.classList.toggle('hidden');
      if (btn && area) btn.setAttribute('aria-expanded', area.classList.contains('hidden') ? 'false' : 'true');
    });
    on('sdFixHowBtn', function () { var d = $('sdFixDialog'); if (d && !d.open) d.showModal(); });
    on('sdFixDlgCloseBtn', function () { var d = $('sdFixDialog'); if (d) d.close(); });
    on('sdFixDlgOkBtn', function () { var d = $('sdFixDialog'); if (d) d.close(); });
    on('sdVoiceClearBtn', function () {
      var pe = $('sdPlain');
      if (pe) { pe.value = ''; pe.dispatchEvent(new Event('input', { bubbles: true })); }
      sdVoiceNote('');
    });
    (function () {
      var vb = $('sdVoiceBtn');
      if (!vb) return;
      /* 语音不可用明示（v7.13.5）：Electron 里通常没有 SpeechRecognition，
         开页就标明，不等用户按住才发现，也不再显示假的剩余时长。 */
      if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) {
        vb.textContent = '语音不可用（请打字）';
        vb.title = '本机客户端没有语音识别服务，按住说话用不了，请打字输入';
        vb.setAttribute('aria-disabled', 'true');
        sdVoiceNote('语音不可用：本机客户端没有语音识别服务，请打字输入');
      }
      vb.addEventListener('pointerdown', function (e) { e.preventDefault(); sdVoiceStart(); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) {
        vb.addEventListener(ev, function () { sdVoiceStop(); });
      });
    })();
    ['swap', 'wm', 'sub'].forEach(function (kind) {
      on(kind + 'ParseBtn', function () { parseToolLink(kind); });
      on(kind + 'SubmitBtn', function () { submitTool(kind); });
    });
    /* 上传框内预览右上角红 X：清除该视频（label 里套按钮，点 X 不能触发
       label 打开文件框，所以这里 preventDefault + stopPropagation） */
    on('r11DropX', function (e) { if (e) { e.preventDefault(); e.stopPropagation(); } clearR11Video(); });
    on('frameDropX', function (e) { if (e) { e.preventDefault(); e.stopPropagation(); } clearFrameVideo(); });
    /* A-42：模板墙“加载更多”按钮（滚动到底部也会自动追加一批） */
    /* 预览视频读到元数据后跳到 0.1 秒：首帧即缩略图，避免黑帧封面 */
    ['r11DropVideo', 'frameDropVideo'].forEach(function (id) {
      var pv = $(id);
      if (pv) pv.addEventListener('loadedmetadata', function () { try { this.currentTime = 0.1; } catch (e) {} });
    });
    /* live 原站同款：上传后预览是首帧静态图，点它无任何反应、不可播放。
       预览区点一下会冒泡到外层容器重新打开选文件框，这里拦住。
       注意：外层原来是 <label>，光 stopPropagation 不够——label 的激活
       行为会额外发一个点击到它里面第一个可 label 的后代（r11Drop 是
       r11AddVideoBtn，frameDrop 是 frameDropX，都是预览 span 的兄弟），
       那路点击不经过预览 span、直通容器，照样打开选文件框（连红 × 点
       一下也会顺带弹选文件框）；preventDefault 也拦不住这路激活。
       所以外层已改成 <div>，从根上消掉 label 激活行为。这里的
       preventDefault + stopPropagation 是双保险。 */
    ['r11DropPreview', 'frameDropPreview'].forEach(function (id) {
      var pv = $(id);
      if (pv) pv.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); });
    });
    on('r11RefreshBtn', function () { renderR11Tasks(); });
    on('r11RefreshTopBtn', function () { renderR11Tasks(); });
    on('r11BatchBtn', function () {
      r11BatchMode = !r11BatchMode;
      var list = $('r11TaskList');
      if (list) list.classList.toggle('batch-on', r11BatchMode);
      var btn = $('r11BatchBtn');
      if (btn) btn.textContent = r11BatchMode ? '退出批量管理' : '批量管理';
      if (!r11BatchMode) {
        tasks.filter(function (t) { return t.kind === 'r11'; }).forEach(function (t) { delete selected[t.id]; });
        renderR11Tasks();
      } else { toast('已进入批量管理，勾选任务后可批量开始 / 删除 / 下载'); renderR11Tasks(); }
    });
    on('r11BatchStartBtn', async function () {
      var ids = tasks.filter(function (t) { return t.kind === 'r11' && selected[t.id]; }).map(function (t) { return t.id; });
      if (!ids.length) { toast('请先勾选任务'); return; }
      var n = await startTaskIds(ids);
      if (n) toast('已开始生成 ' + n + ' 条 1:1 任务');
    });
    on('r11BatchDelBtn', async function () {
      var ids = tasks.filter(function (t) { return t.kind === 'r11' && selected[t.id]; }).map(function (t) { return t.id; });
      if (!ids.length) { toast('请先勾选任务'); return; }
      if (!lockBtn('r11BatchDelBtn')) return;
      try {
        await window.api.deleteTasks(ids);
        ids.forEach(function (id) { delete selected[id]; });
        tasks = tasks.filter(function (t) { return ids.indexOf(t.id) < 0; }); // 主进程不推送，本地同步去掉
        toast('已删除 ' + ids.length + ' 条');
        refreshTaskLists();
      } catch (e) { toast('删除失败：' + ((e && e.message) || e)); }
      finally { unlockBtn('r11BatchDelBtn'); }
    });
    on('r11BatchDownloadBtn', async function () {
      var ids = tasks.filter(function (t) { return t.kind === 'r11' && selected[t.id] && t.outputPath && t.outputExists !== false; }).map(function (t) { return t.id; }); // 成片在本机即可下，不看 status
      if (!ids.length) { toast('请先勾选已完成的任务'); return; }
      var r = await window.api.downloadTasksBatch(ids); if (r && r.ok) toast('已批量下载 ' + (r.count != null ? r.count : ids.length) + ' 条成片'); else toast((r && r.error) || '批量下载失败');
    });
    on('r11LineField', openR11LineDialog);
    /* live 原站同款：没选线路时 Esc 也关不掉弹窗（不确认看不到表单）；
       已选过线路时 Esc 等同于点“取消”。✕ 关闭按钮已按原站去掉。
       注意：Electron 45 的 Chromium 里 <dialog> 的 cancel 事件是不可取消的
       （cancelable=false），光在 cancel 上 preventDefault 拦不住 Esc，
       必须在 keydown 上拦（补测 A2 真机 Esc 实测证实）。 */
    var lineDlg = $('r11LineDialog');
    if (lineDlg) lineDlg.addEventListener('cancel', function (ev) { if (!r11.line) ev.preventDefault(); });
    if (lineDlg) lineDlg.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && !r11.line) { ev.preventDefault(); ev.stopPropagation(); } });
    on('r11LineCloseBtn', function () { if (!r11.line) return; var d = $('r11LineDialog'); if (d) d.close(); });
    on('r11LineCancelBtn', function () { if (!r11.line) return; var d = $('r11LineDialog'); if (d) d.close(); });
    on('r11LineConfirmBtn', function () {
      applyR11Line(tempLine);
      var d = $('r11LineDialog');
      if (d) d.close();
    });
    on('r11ParseBtn', async function () {
      var raw = (($('r11LinkInput') || {}).value || '').trim();
      if (!raw) { toast('请先粘贴抖音链接（或分享口令）'); return; }
      if (!lockBtn('r11ParseBtn')) return;
      toast('正在解析链接…');
      var p = await callParseDouyinLink(raw, 200, 300);
      unlockBtn('r11ParseBtn');
      var chip = $('r11LinkChip');
      if (!p.ok) {
        if (chip) chip.innerHTML = p.title ? linkParseChipHtml(p) : '';
        toast(p.error || '解析失败');
        return;
      }
      /* 按“已上传本地视频”同款登记：本地路径 + 实测时长，提交走同一链路 */
      r11.video = p.path; r11.videoName = p.name; r11.link = raw; r11.sizeMB = p.sizeMB || null;
      var durInput = $('r11DurInput'), src = $('r11SrcLine'), follow = $('r11DurFollow'), warn = $('r11VideoWarn');
      if (p.duration) {
        r11.duration = p.duration;
        if (durInput) durInput.value = Math.round(p.duration * 10) / 10;
        if (src) src.textContent = '已解析下载：' + p.name + ' · ' + fmtDur(p.duration) + (r11.sizeMB ? ' · ' + r11.sizeMB.toFixed(1) + 'MB' : '');
        if (follow) follow.value = fmtDurBilled(p.duration);
        if (warn) warn.textContent = (p.duration < 5 || p.duration > 300) ? ('时长需在 5–300 秒之间，当前 ' + p.duration + ' 秒') : '';
      } else {
        r11.duration = null;
        if (durInput) durInput.value = '';
        if (src) src.textContent = '已解析下载：' + p.name;
        if (follow) follow.value = '跟随对标视频';
        if (warn) warn.textContent = '没读到视频时长，请在下方“对标视频时长（秒）”里手动填写';
      }
      if (chip) chip.innerHTML = linkParseChipHtml(p);
      applyR11LongRule();
      renderR11DropPreview();
      renderR11Settings();
      toast('已解析并下载：' + (p.title || p.name));
    });
    on('r11PromptResetBtn', function () { r11PromptEdited = false; setR11Prompt(buildR11Prompt()); });
    on('frameParseBtn', async function () {
      var raw = (($('frameLinkInput') || {}).value || '').trim();
      if (!raw) { toast('请先粘贴抖音链接（或分享口令）'); return; }
      if (!lockBtn('frameParseBtn')) return;
      toast('正在解析链接…');
      var p = await callParseDouyinLink(raw, 150, 120);
      unlockBtn('frameParseBtn');
      var chip = $('frameLinkChip');
      if (!p.ok) {
        if (chip) chip.innerHTML = p.title ? linkParseChipHtml(p) : '';
        toast(p.error || '解析失败');
        return;
      }
      frameState.video = p.path; frameState.videoName = p.name; frameState.link = raw;
      frameState.sizeMB = p.sizeMB || null;
      var durInput = $('frameDurInput'), warn = $('frameVideoWarn');
      if (p.duration) {
        frameState.duration = p.duration;
        if (durInput) durInput.value = Math.round(p.duration * 10) / 10;
        if (warn) warn.textContent = (p.duration < frameRange().min || p.duration > frameRange().max) ? ('框架复刻' + frameRange().label + '只处理 ' + frameRange().min + '–' + frameRange().max + ' 秒，当前 ' + Math.round(p.duration) + ' 秒，提交会被拦下' + (frameState.lenMode === 'short' ? '，请切长视频' : '')) : (frameState.lenMode === 'short' && p.duration > 30 ? '超过 30 秒，生成时按比例压缩到 30 秒' : '');
        autoFitFrameModel();
      } else {
        frameState.duration = null;
        if (durInput) durInput.value = '';
        if (warn) warn.textContent = '没读到视频时长，请在下方“时长 (随对标)”里手动填写';
      }
      if (chip) chip.innerHTML = linkParseChipHtml(p);
      renderFrameDropPreview();
      renderFrameFee();
      toast('已解析并下载：' + (p.title || p.name));
    });
    on('enhSubmitBtn', submitEnhance);
    on('enhClearBtn', function () { enhState.files = []; renderEnhList(); });
    on('enhBatchDlBtn', function () {
      var done = enhState.files.filter(function (f) { return f.status === 'done' && f.taskId; });
      if (!done.length) { toast('还没有处理完成的视频'); return; }
      window.api.openOutput(done[0].taskId); toast('已打开成品文件夹（共 ' + done.length + ' 个处理后视频）');
    });
    /* A-27：批量删除 = 清空待提升列表 */
    on('enhBatchDelBtn', function () {
      enhState.files = [];
      renderEnhList();
    });
    on('revStartBtn', submitReverse);
    on('revLegacyPreviewBtn', previewLegacyMigrationUI);
    on('revLegacyConfirmBtn', confirmLegacyMigrationUI);
    on('revCopyBtn', function () {
      var el = $('revPrompt');
      if (el && el.value) { navigator.clipboard.writeText(el.value).then(function () { toast('提示词已复制'); }).catch(function () { toast('复制失败，请手动选中复制'); }); }
      else toast('还没有可复制的提示词');
    });
    /* F-04：反推页抖音链接解析（与 1:1 同通道：Bugpk 解析 + 下载到本机，
       再按“已上传本地视频”同款登记，提交走 submitReverse 同一链路） */
    on('revParseBtn', async function () {
      var raw = (($('revLinkInput') || {}).value || '').trim();
      if (!raw) { toast('请先粘贴抖音链接（或分享口令）'); return; }
      if (!lockBtn('revParseBtn')) return;
      toast('正在解析链接…');
      var p = await callParseDouyinLink(raw, 150, 180);
      unlockBtn('revParseBtn');
      if (!p.ok) { toast(p.error || '解析失败'); return; }
      clearRevSelection(); /* 新视频解绑历史结果，防串旧任务 */
      revState.video = p.path; revState.videoName = p.name;
      revState.duration = p.duration || null; revState.sourceDuration = revState.duration;
      revState.sizeMB = p.sizeMB || null;
      var chip = $('revChip');
      if (chip) chip.textContent = p.name + (p.duration ? ' · ' + fmtDur(p.duration) : '');
      var warn = $('revWarn');
      if (warn) warn.textContent = '已解析下载：' + p.name + (p.duration ? ' · ' + fmtDur(p.duration) : '') + (revState.sizeMB ? ' · ' + revState.sizeMB.toFixed(1) + 'MB' : '') + (p.title ? ' · ' + p.title : '');
      renderRevStart();
      toast('已解析并下载：' + (p.title || p.name));
    });
    /* A-29：用反推结果重新生成——校验提示词非空，用 revPrompt + modSel.rev
       模型创建 1 条 mode:'gen' 任务（名称前缀“反推重新生成 ·”），不再调
       submitReverse（之前点它会重新跑一遍反推，不生成视频） */
    on('revRegenBtn', async function () {
      var prompt = ($('revPrompt') || {}).value || '';
      if (!prompt.trim()) { toast('提示词为空：请先在上方填好反推提示词再重新生成'); return; }
      var m = getModel(modSel.rev);
      if (!ensureModelKeys(m, true)) return; // 外部模型还要分组 key，不能只查 zzai
      /* 时长按反推原片时长，夹进模型支持的范围；没反推过（只粘贴了提示词）
         默认 10 秒；MiniMax 系只收 5/10/15，夹完再对齐到 10 */
      /* v7.15.33 逐段提示词包：最近反推结果带segments且提示词未被改动时，
         按段逐段建任务（每段≤15秒≤4镜），绝不把全片提示词塞进一次生成；
         用户改过提示词则按单段走并做时长裁剪门禁。 */
      /* 定稿A：只认选中任务，删 prompt 全文反查；旧版结果拦截明示费用 */
      var snap = selectedRevSnapshot;
      var selRevTask = snap ? tasks.find(function (x) { return x.id === snap.id; }) : null;
      if (snap && !revSnapshotCurrent(snap)) { toast('反推结果已切换或更新，已中止本次生成，请重新选择历史结果后再点'); return; }
      var revSegs = null;
      if (selRevTask && selRevTask.revResult) {
        if (revIsLegacy(selRevTask.revResult)) {
          var ldur = Number(selRevTask.sourceDuration || (selRevTask.revResult.info && selRevTask.revResult.info.duration)) || 0;
          var lfee = Math.min(0.30, 0.02 + ldur * 0.007).toFixed(2);
          toast('旧版反推结果仅可查看/复制，已拦下未建任务、未扣费。请重新反推后再生成（预计整视频视觉约 ¥' + lfee + '，封顶 ¥0.30，另加 ASR 约 ¥0.10/分钟）');
          return;
        }
        if (prompt.trim() === String(selRevTask.revResult.prompt || '').trim()) revSegs = selRevTask.revResult.segments;
      }
      autoFitRes('rev');
      var res = effRes('rev');
      /* v7.15.35 反推逐段绑定：有 revSegs 时建一条 gen 任务，总时长=各段
         和，kindData.segmentPrompts/segmentSeconds 一一对应，运行时逐段
         生成后拼接成一条（外部线多段plan+assemble、zzai线逐段提交拼接）；
         kindData.prompt 保留全包（任务详情可见全貌、单段回落口径），
         实际提交用 segmentPrompts[i]。段长与模型对不上（固定段长/超上限/
         secondsAllowed）当场拦截明示不建任务，绝不均匀重切错位。
         estCost 按各段正确估：外部线按段价/秒价本地算，zzai线逐段
         /estimate 相加（旧版每段都用第一段估价、且建N条独立任务不拼接）。 */
      if (revSegs) {
        var segDurs = [], segErr = '';
        for (var sdi = 0; sdi < revSegs.length; sdi++) {
          var rawD = Math.round(Number(revSegs[sdi].duration) || 0);
          if (!(rawD > 0) || !String(revSegs[sdi].prompt || '').trim()) { segErr = '反推第 ' + (sdi + 1) + ' 段时长/提示词为空，已拦下未建任务'; break; }
          if (m.fixedSeconds && rawD !== m.fixedSeconds) { segErr = m.name + ' 是固定 ' + m.fixedSeconds + ' 秒/段，反推第 ' + (sdi + 1) + ' 段是 ' + rawD + ' 秒，对不上已拦下未建任务。请换 Muse Video 2.0 / Seedance / Wan 等可变段长模型'; break; }
          if (m.secondsAllowed && m.secondsAllowed.indexOf(String(rawD)) === -1) { segErr = m.name + ' 只收 ' + m.secondsAllowed.join(' / ') + ' 秒，反推第 ' + (sdi + 1) + ' 段是 ' + rawD + ' 秒，已拦下未建任务。请换 Seedance / Wan / Muse Video 2.0'; break; }
          var capD = isExternalModel(m) ? (m.segmentSeconds || m.secondsMax || 15) : (m.secondsMax || 30);
          if (rawD > capD) { segErr = m.name + ' 单段最长 ' + capD + ' 秒，反推第 ' + (sdi + 1) + ' 段是 ' + rawD + ' 秒，已拦下未建任务。请换单段上限更长的模型'; break; }
          segDurs.push(Math.max(rawD, m.secondsMin || 1));
        }
        if (segErr) { toast(segErr); return; }
        var totalD = segDurs.reduce(function (a, b) { return a + b; }, 0);
        var segEst = null;
        if (isExternalModel(m)) {
          segEst = m.billingType === 'perSecond'
            ? Math.round(segDurs.reduce(function (a, b) { return a + Math.max(b, m.secondsMin || 1); }, 0) * (m.pricePerSecond || 0) * 100) / 100
            : Math.round(segDurs.length * (m.unitPrice || 0) * 100) / 100;
        } else {
          var estSum = 0, estPending = false, estFailed = false;
          for (var sei = 0; sei < segDurs.length; sei++) {
            var e1 = requestUnitEst('rev', { revRegen: true, revSourceTaskId: snap ? snap.id : null, revFingerprint: snap ? snap.sourceFingerprint : '', modelKey: m.key, seconds: segDurs[sei], res: res, ratio: '9:16', prompt: revSegs[sei].prompt });
            if (e1.state === 'pending') estPending = true;
            else if (e1.state === 'ok') estSum += e1.amount;
            else estFailed = true;
          }
          if (estPending) { toast('正在预估费用，请稍等'); return; }
          segEst = estFailed ? null : Math.round(estSum * 100) / 100;
        }
        if (snap && !revSnapshotCurrent(snap)) { toast('反推结果已切换或更新，已中止本次生成，请重新选择历史结果后再点'); return; }
        if (!lockBtn('revRegenBtn')) return;
        try {
          var revImgs2 = revState.useProd ? revState.imgs.slice(0, 9) : [];
          if (isExternalModel(m) && !revImgs2.length) { toast(m.name + ' 至少需要 1 张参考图，请先在反推页上传商品图'); return; }
          var r2 = await window.api.createTasks({ clientRequestId: newClientRequestId(), kind: 'gen',
            name: '反推重新生成 · ' + totalD + ' 秒（' + segDurs.length + '段拼接）',
            modelKey: m.key, duration: totalD, count: 1, quality: res.toLowerCase(), ratio: '9:16', refImages: revImgs2,
            kindData: { revRegen: true, revSourceTaskId: snap ? snap.id : null, prompt: prompt, segmentPrompts: revSegs.map(function (sg) { return sg.prompt; }),
              segmentSeconds: segDurs, targetSeconds: totalD },
            estCost: segEst === null ? undefined : segEst, confirmed: true });
          if (!r2.ok) { toast(r2.error || '建任务失败'); return; }
          if (snap && !revSnapshotCurrent(snap)) { toast('生成期间反推结果已切换，任务已登记但未自动开始，请在任务列表确认后再开始'); renderModList('gen'); return; }
          toast('已登记 1 条反推重新生成任务（' + m.name + '，共 ' + segDurs.length + ' 段 ' + segDurs.join('+') + '=' + totalD + ' 秒，逐段生成后拼接'
            + (segEst === null ? '，费用按实际扣费结算' : '，预计 ¥' + segEst.toFixed(2)) + '），可在右侧任务列表查看进度'
            + (revImgs2.length ? '' : '；未带商品图，纯文生商品外观不保证'));
          enqueueAutoStart((r2.tasks || []).map(function (t) { return t.id; }));
          renderModList('gen');
        } finally { unlockBtn('revRegenBtn'); }
        return;
      }
      /* 单段/改过提示词：保持现有时长夹取+裁剪toast口径 */
      var d = revState.duration || 10;
      d = Math.max(m.secondsMin, Math.min(m.secondsMax, Math.round(d)));
      if (m.secondsAllowed && m.secondsAllowed.indexOf(String(d)) === -1) {
        var fit = m.secondsAllowed.map(Number).filter(function (x) { return x >= d; });
        d = fit.length ? Math.min.apply(null, fit) : Number(m.secondsAllowed[m.secondsAllowed.length - 1]);
      }
      if (revState.duration && revState.duration > d) {
        var shotLines = prompt.split('\n').filter(function (ln) { return /^分镜\s*\d+\s*·/.test(ln); });
        var keptLines = shotLines.filter(function (ln) { var mm = ln.match(/·\s*([\d.]+)s/); return mm && Number(mm[1]) < d; });
        if (shotLines.length && keptLines.length < shotLines.length) {
          prompt = prompt.split('\n').filter(function (ln) { return !/^分镜\s*\d+\s*·/.test(ln) || keptLines.indexOf(ln) !== -1; })
            .map(function (ln) { return ln.replace(/(分镜\s*\d+\s*·\s*[\d.]+s[–-])([\d.]+)s/, function (mm, pre, endS) { return pre + Math.min(Number(endS), d).toFixed(1) + 's'; }); }).join('\n')
            .replace(/一段[\d.]+秒/, '一段' + d + '秒')
            .replace(/(9:16|16:9)(\d)/g, '$1 $2'); /* v7.15.37 修比例分辨率粘连 */
          toast('原片' + Math.round(revState.duration) + '秒' + shotLines.length + '镜超过单段' + d + '秒，已裁为前' + keptLines.length + '镜，余' + (shotLines.length - keptLines.length) + '镜未带入');
        }
      }
      /* 反推页没有费用栏，提交时现问一次 /estimate：正在估时拦下请用户稍等，
         估失败时记 null、按实际扣费结算（与各页提交同口径）。 */
      var revEst = requestUnitEst('rev', { revRegen: !!snap, revSourceTaskId: snap ? snap.id : null, revFingerprint: snap ? snap.sourceFingerprint : '', modelKey: m.key, seconds: d, res: res, ratio: '9:16', prompt: prompt });
      if (revEst.state === 'pending') { toast('正在预估费用，请稍等'); return; }
      var est = revEst.state === 'ok' ? revEst.amount : null;
      if (snap && !revSnapshotCurrent(snap)) { toast('反推结果已切换或更新，已中止本次生成，请重新选择历史结果后再点'); return; }
      if (!lockBtn('revRegenBtn')) return;
      try {
        var revImgs = revState.useProd ? revState.imgs.slice(0, 9) : [];
        if (isExternalModel(m) && !revImgs.length) { toast(m.name + ' 至少需要 1 张参考图，请先在反推页上传商品图'); return; }
        var r = await window.api.createTasks({ clientRequestId: newClientRequestId(), kind: 'gen',
          name: '反推重新生成 · ' + d + ' 秒',
          modelKey: m.key, duration: d, count: 1, quality: res.toLowerCase(), ratio: '9:16', refImages: revImgs,
          kindData: { prompt: prompt, revRegen: !!snap, revSourceTaskId: snap ? snap.id : null }, estCost: est === null ? undefined : est, confirmed: true });
        if (!r.ok) { toast(r.error || '建任务失败'); return; }
        if (snap && !revSnapshotCurrent(snap)) { toast('生成期间反推结果已切换，任务已登记但未自动开始，请在任务列表确认后再开始'); renderModList('gen'); return; }
        toast('已登记 1 条反推重新生成任务（' + m.name + '，' + d + ' 秒），可在右侧任务列表查看进度'
          + (revImgs.length ? '' : '；未带商品图，纯文生商品外观不保证'));
        enqueueAutoStart((r.tasks || []).map(function (t) { return t.id; }));
        renderModList('gen');
      } finally { unlockBtn('revRegenBtn'); }
    });
    on('tdCloseBtn', function () { var d = $('tplDialog'); if (d) d.close(); });
    /* A-10：收藏切换（☆/★ + 加入收藏/取消收藏），状态随设置持久化 */
    on('tdFavBtn', function () {
      if (tdTplId === null || tdTplId === undefined) return;
      if (favTpls[tdTplId]) { delete favTpls[tdTplId]; toast('已取消收藏'); }
      else { favTpls[tdTplId] = true; toast('已加入收藏（本机）'); }
      saveFavs();
      renderTdFav();
    });
    /* 演示视频控制（跟原站一样）：点画面 / 中央大按钮 / 控制栏播放键都只
       切换播放暂停（不静音）；播放状态只由 video 的 playing/pause/waiting/
       timeupdate/ended/error 事件同步（图标、.on 可见类、缓冲态、时间、
       进度条、控制栏自动隐藏都在事件里改），按钮本身不手动改图标——
       图标和实际状态不会再对不上 */
    on('tdPlayBtn', function () { tdTogglePlay(); });
    on('tdCtlPlay', function () { tdTogglePlay(); });
    on('tdCtlVol', function () {
      var v = $('tdVideo');
      if (!v) return;
      v.muted = !v.muted;
      var b = $('tdCtlVol');
      if (b) { b.textContent = v.muted ? '🔇' : '🔊'; b.setAttribute('aria-label', v.muted ? '开启声音' : '静音'); }
    });
    on('tdCtlFs', function () {
      var pl = $('tdPlayer');
      if (!pl) return;
      if (document.fullscreenElement) { if (document.exitFullscreen) document.exitFullscreen(); }
      else if (pl.requestFullscreen) pl.requestFullscreen();
    });
    on('tdCtlMore', function () {
      var m = $('tdMoreMenu');
      if (m) m.classList.toggle('hidden');
    });
    on('tdLoopToggle', function () {
      var v = $('tdVideo');
      if (!v) return;
      v.loop = !v.loop;
      var b = $('tdLoopToggle');
      if (b) b.textContent = '循环播放：' + (v.loop ? '开' : '关');
      var m = $('tdMoreMenu');
      if (m) m.classList.add('hidden');
    });
    on('tdDlDemo', function () {
      var t = curTpl();
      var m = $('tdMoreMenu');
      if (m) m.classList.add('hidden');
      if (t && t.video) window.open(t.video, '_blank');
      else toast('这个模板没有演示视频');
    });
    var tdPlayerEl = $('tdPlayer');
    if (tdPlayerEl) {
      tdPlayerEl.addEventListener('mousemove', function () { var v = $('tdVideo'); if (v && !v.paused) tdShowCtl(); });
      tdPlayerEl.addEventListener('mouseleave', function () { var v = $('tdVideo'); if (v && !v.paused) { var pl = $('tdPlayer'); if (pl) pl.classList.add('hide-ctl'); } });
    }
    var tdVid = $('tdVideo');
    if (tdVid) {
      tdVid.addEventListener('click', function () { tdTogglePlay(); });
      tdVid.addEventListener('loadedmetadata', function () { tdSetTime(0, this.duration || (curTpl() || {}).dur || 0); });
      tdVid.addEventListener('waiting', function () { tdShowBuffer(true); });
      tdVid.addEventListener('playing', function () {
        tdShowBuffer(false);
        this.classList.add('on');
        var pl = $('tdPlayer'); if (pl) pl.classList.add('playing');
        var ic = $('tdPlayIcon'); if (ic) ic.textContent = '❚❚';
        var ci = $('tdCtlPlayIcon'); if (ci) ci.textContent = '❚❚';
        var cb = $('tdCtlPlay'); if (cb) cb.setAttribute('aria-label', '暂停');
        tdArmHideCtl();
      });
      tdVid.addEventListener('pause', function () {
        clearTimeout(tdCtlTimer);
        var pl = $('tdPlayer'); if (pl) pl.classList.remove('playing', 'hide-ctl');
        var ic = $('tdPlayIcon'); if (ic) ic.textContent = '▶';
        var ci = $('tdCtlPlayIcon'); if (ci) ci.textContent = '▶';
        var cb = $('tdCtlPlay'); if (cb) cb.setAttribute('aria-label', '播放');
      });
      tdVid.addEventListener('timeupdate', function () {
        var d = this.duration || (curTpl() || {}).dur || 0;
        tdSetTime(this.currentTime, d);
        tdSetProgress(d ? this.currentTime / d : 0);
      });
      tdVid.addEventListener('ended', function () {
        /* loop 开时浏览器自动从头重播；loop 关时停在结尾，图标回 ▶ */
        if (!this.loop) { var pl = $('tdPlayer'); if (pl) pl.classList.remove('playing'); }
      });
      tdVid.addEventListener('error', function () {
        tdVideoFailed = true;
        tdShowBuffer(false);
        this.classList.remove('on');
        var pl = $('tdPlayer'); if (pl) pl.classList.remove('playing', 'hide-ctl');
        var ic = $('tdPlayIcon'); if (ic) ic.textContent = '▶';
        var ci = $('tdCtlPlayIcon'); if (ci) ci.textContent = '▶';
      });
    }
    var tdDlg = $('tplDialog');
    if (tdDlg) tdDlg.addEventListener('close', function () { var v = $('tdVideo'); if (v) { try { v.pause(); } catch (e) {} } clearTimeout(tdCtlTimer); });
    on('tdStartBtn', async function () {
      var t = curTpl();
      if (!t) return;
      /* A-09：商品名必填 */
      var prodNameVal = ($('tdProdName') || {}).value || '';
      if (!prodNameVal.trim()) { toast('请先填商品名称'); var pe = $('tdProdName'); if (pe) pe.focus(); return; }
      /* 模板必须带产品素材：Seedance/Wan 新接口 0 素材直接 400（2026-12-07 用户实测：
         爆款模板 Seedance 2.0 没传产品图提交后“multimodal-video requires at least one
         reference image, video or audio”）。产品素材是 * 号必填项，人物/场景是选填，
         只拦产品素材（tdRefs.media）。 */
      if (!tdRefs.media.length) {
        /* v7.3：提示现在是 popover 顶层，弹窗开着也能看见；同时把表单滚回
           产品素材区并闪一下“+”框，让用户一眼看到该传图的地方。 */
        toast('请先上传产品素材');
        var plus = $('tdProdMedia');
        if (plus) {
          plus.classList.remove('td-flash');
          void plus.offsetWidth;
          plus.classList.add('td-flash');
          plus.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
        return;
      }
      var m = getModel(modSel.wall);
      if (!ensureModelKeys(m, true)) return;
      /* R-T4：提交时不再事后校验时长——打开模板时已按时长过滤模型列表并
         把不适配的已选模型自动切走（openTplDetail），模型弹窗里只列得出
         适配模型，提交到这里时长一定合法；主进程 validateSeconds 仍是
         最后一道防线（非法参数发不出去）。 */
      var c = Math.max(1, Math.min(50, parseInt(($('tdCount') || {}).value, 10) || 1));
      autoFitRes('wall');
      var res = effRes('wall');
      var tratio = activeSegVal('tdRatioSeg', 'data-td-ratio') || '9:16';
      /* 单条预估 = /estimate 返回的整条金额（与模板费用行同 key，renderTdFee
         已预热过）。正在估时拦下请用户稍等；估失败时记 null、按实际扣费结算。 */
      if (estUnitPending(m.key, tdTargetSeconds(t), res, tratio)) { toast('正在预估费用，请稍等'); return; }
      var est = estUnitNow(m.key, tdTargetSeconds(t), res, tratio);
      var refs = [];
      if (tdRefs.media) refs = refs.concat(tdRefs.media);
      if (tdRefs.person) refs.push(tdRefs.person);
      if (tdRefs.scene) refs.push(tdRefs.scene);
      if (!lockBtn('tdStartBtn')) return;
      var tdBtn = $('tdStartBtn'), tdBtnText = tdBtn ? tdBtn.textContent : '';
      try {
        /* 拆解重写是一步，不是附带动作：先让按钮显示这一步（从模板拆出结构，
           再按用户产品重写提示词），画一帧后再执行重写 + 提交生成 */
        if (tdBtn) tdBtn.textContent = '拆解重写中…';
        await sleep(0);
        /* N-T1/N-T3 懒加载真拆解：先读缓存（一次拆解永久复用），没有缓存
           且有演示视频时现场拆一次（约 ¥0.20，按钮会显示“正在拆解模板视频…”）；
           下载/拆解失败时 tplShots 为 null，buildRewritePrompt 回落到
           R-T2 逐拍写，不拦生成。 */
        var tplShots = null;
        try {
          var dc = await window.api.getTplDecompose(t.id);
          if (dc && dc.ok && dc.cached && dc.cached.shots) tplShots = dc.cached.shots;
          else if (t.video && t.struct && !t.prompt) {
            if (tdBtn) tdBtn.textContent = '正在拆解模板视频…';
            var rr = await window.api.runTplDecompose({ tplId: t.id, videoUrl: t.video, structText: t.struct || '' });
            if (rr && rr.ok && rr.data && rr.data.shots) tplShots = rr.data.shots;
          }
        } catch (e) { tplShots = null; }
        /* 2026-12-10 按产品重写（修 05:09 模板任务根本问题）：拆解的原始
           desc/dialogue 是模板原产品内容，绝不能直接进生成提示词；先调
           runTplRewrite 按用户产品把每镜整个重写，重写后的镜头才拼提示词。
           重写失败时 rwShots 为 null，buildRewritePrompt 回落到 R-T2 节拍版
           （只用节拍名+产品名+卖点写每镜），不拦生成。 */
        var rwShots = null;
        if (tplShots) {
          try {
            if (tdBtn) tdBtn.textContent = '正在按产品重写镜头…';
            var rw = await window.api.runTplRewrite({ tplId: t.id, tplName: t.name, structText: t.struct, shots: tplShots, prodName: ($('tdProdName') || {}).value, desc: ($('tdDesc') || {}).value || '', country: ($('tdCountry') || {}).value || '中国', lang: ($('tdLang') || {}).value || '普通话' });
            if (rw && rw.ok && rw.data && rw.data.shots) rwShots = rw.data.shots;
          } catch (e) { rwShots = null; }
        }
        var cyPlan2 = cyTplPlan(m.key, tdTargetSeconds(t));
        /* v7.10：kl4/vidu 同样去掉预扣确认弹窗，费用已显示，点提交直接提交。 */
        var prompt = t.prompt
          ? (t.prompt + '\n\n【按我的产品适配】我的产品：' + (($('tdProdName') || {}).value || '') + '。'
            + ((($('tdDesc') || {}).value || '') ? ('卖点/描述：' + ($('tdDesc') || {}).value + '。') : '')
            + '目标国家：' + (($('tdCountry') || {}).value || '中国') + '，视频语言：' + (($('tdLang') || {}).value || '普通话')
            + '。保留以上提示词的镜头、动作、节奏与画面结构，把其中产品/主体替换为我的产品（见随附产品图），产品清晰可辨认；竖屏 9:16。')
          : buildRewritePrompt({ kind: 'tpl', dur: cyPlan2 ? tdTargetSeconds(t) : t.dur, structText: t.struct, tplName: t.name, tplCat: t.cat, prodName: ($('tdProdName') || {}).value, desc: ($('tdDesc') || {}).value || '', country: ($('tdCountry') || {}).value || '中国', lang: ($('tdLang') || {}).value || '普通话', hasProdImg: refs.length > 0, shots: rwShots });
        if (tdBtn) tdBtn.textContent = tdBtnText;
        var r = await window.api.createTasks({ clientRequestId: newClientRequestId(), kind: 'tpl', name: '模板生视频 · ' + t.name, modelKey: m.key, duration: cyPlan2 ? tdTargetSeconds(t) : t.dur, count: c, quality: res.toLowerCase(), ratio: tratio, refImages: refs, kindData: { prompt: prompt, tplName: t.name, targetSeconds: cyPlan2 ? tdTargetSeconds(t) : t.dur, burnSubtitle: !!(($('tdBurnSubtitle') || {}).checked), dialogue: (($('tdDesc') || {}).value || '') }, estCost: cyPlan2 ? Math.round((cyPlan2.cost + decomposeFeeEst() / c) * 100) / 100 : (est === null ? undefined : Math.round((est + decomposeFeeEst() / c) * 100) / 100), confirmed: true });
        if (!r.ok) { toast(r.error || '建任务失败'); return; }
        var d = $('tplDialog');
        if (d) d.close();
        toast('已加入队列：模板「' + t.name + '」× ' + c + ' 条（目标 ' + (cyPlan2 ? tdTargetSeconds(t) : t.dur) + ' 秒' + ((t.struct || t.prompt) ? '' : '；原提示词未同步，未做拆解重写') + '），开始生成后在视频管理查看进度');
        enqueueAutoStart((r.tasks || []).map(function (tk) { return tk.id; }));
        renderModList('gen');
      } finally { if (tdBtn) tdBtn.textContent = tdBtnText; unlockBtn('tdStartBtn'); }
    });
    /* 发布模板默认封面（A-35，无上传时按类目取默认图；映射照抄 WEB_SPEC §3.9
       的 CAT_DEFAULT_IMG，运动户外与户外出行同取 out-1） */
    var CAT_DEFAULT_IMG = { '母婴玩具': 'toy-1', '汽车用品': 'car-1', '服饰鞋包': 'cloth-1', '家居日用': 'home-1', '美妆个护': 'beauty-1', '运动户外': 'out-1', '办公文具': 'office-1', '数码家电': 'digi-1', '食品饮料': 'food-1', '宠物用品': 'pet-1', '珠宝配饰': 'jewel-1', '健康保健': 'health-1', '工业品': 'tool-1', '通用': 'gen-1', '其他': 'other-1' };
    on('pubSubmitBtn', async function () {
      var name = (($('pubName') || {}).value || '').trim();
      var cat = ($('pubCat') || {}).value || '通用';
      var dur = Math.max(5, Math.min(30, parseInt(($('pubDur') || {}).value, 10) || 15));
      var struct = (($('pubStruct') || {}).value || '').trim();
      if (!name) { toast('模板名称必填'); return; }
      if (!cat) { toast('适用类目必填'); return; }
      if (!dur || dur < 5 || dur > 30) { toast('视频时长必填（5–30秒）'); return; }
      if (!struct) { toast('镜头结构必填'); return; }
      if (!pubCoverFile) { toast('封面图必填：请先上传封面图'); return; }
      if (!lockBtn('pubSubmitBtn')) return; // 连点不重复发布
      try {
        /* id 取现有最大值+1：按长度算会在删掉一条后再发布撞 id */
        var id = userTpls.reduce(function (mx, u) { return Math.max(mx, Number(u.id) || 0); }, 1000) + 1;
        var defBase = CAT_DEFAULT_IMG[cat] || 'toy-1';
        var coverImg = pubCoverFile ? fileUrl(pubCoverFile.path) : ('assets/wall/' + defBase + '.jpg');
        var coverProd = pubCoverFile ? fileUrl(pubCoverFile.path) : ('assets/wall/' + defBase + 'p.jpg');
        var tpl = { id: id, name: name, cat: cat, dur: dur, img: coverImg, prodImg: coverProd, video: '', struct: struct, user: true };
        userTpls.push(tpl);
        var r = await window.api.saveUserTpls(userTpls);
        if (!r || !r.ok) {
          userTpls = userTpls.filter(function (u) { return u !== tpl; }); // 保存失败回滚，不谎报已发布
          toast('模板保存失败，未发布：' + ((r && r.error) || '未知原因'));
          return;
        }
        toast('模板「' + name + '」已发布到本机模板库（存在本机，重启客户端仍在——见模板管理）');
        var pb2 = $('pubtplBadge');
        if (pb2) pb2.textContent = '已发布 · 见模板管理';
        renderTplWall();
        navTo('tplmgr');
      } catch (e) { toast('模板保存失败，未发布：' + ((e && e.message) || e)); }
      finally { unlockBtn('pubSubmitBtn'); }
    });
    on('vmBatchDlBtn', function () {
      var done = tasks.filter(function (t) { return selected[t.id] && t.outputPath && t.outputExists !== false; }); // 成片在本机即可下，不看 status
      if (!done.length) { toast('请先勾选有成片的视频'); return; }
      if (!lockBtn('vmBatchDlBtn')) return;
      window.api.downloadTasksBatch(done.map(function(t){return t.id;})).then(function(r){ toast(r&&r.ok?('已批量下载 '+r.count+' 条到 '+r.dir):((r&&r.error)||'批量下载取消')); }).catch(function(e){ toast('批量下载失败：'+((e&&e.message)||e)); }).then(function(){ unlockBtn('vmBatchDlBtn'); updateVmHeader(); });
    });
    ['vmSearch','vmKindFilter','vmStatusFilter'].forEach(function(id){ var el=$(id); if(el) el.addEventListener('input',function(){renderVm();}); if(el) el.addEventListener('change',function(){renderVm();}); });
    on('vmSelectAll', function () {
      var el = $('vmSelectAll');
      var on = !!(el && el.checked);
      /* 只选当前筛选后可见的卡片：全选不能把隐藏任务也选上批量删掉 */
      var vmPicked = 0;
      document.querySelectorAll('#vmGrid .vm-check').forEach(function (cb) {
        var id = cb.getAttribute('data-task-check');
        if (!on) { cb.checked = false; delete selected[id]; return; }
        if (cb.disabled || vmPicked >= 20) { cb.checked = false; delete selected[id]; return; }
        cb.checked = true; selected[id] = true; vmPicked++;
      });
      if (on && vmPicked >= 20) toast('批量最多选 20 条，已选前 20 条');
      updateVmHeader();
    });
    on('vmBatchDelBtn', async function () {
      var ids = tasks.filter(function (t) { return selected[t.id] && (t.status === 'done' || t.status === 'failed' || (t.outputPath && t.outputExists === true)); }).map(function (t) { return t.id; }).slice(0, 20);
      if (!ids.length) { toast('请先勾选已完成/失败的任务（批量最多20条）'); return; }
      await window.api.deleteTasks(ids);
      ids.forEach(function (id) { delete selected[id]; });
      /* 主进程删完不会推送事件，本地列表也要去掉，否则卡片还留在屏幕上 */
      tasks = tasks.filter(function (t) { return ids.indexOf(t.id) < 0; });
      toast('已删除 ' + ids.length + ' 条');
      renderVm();
      refreshTaskLists();
    });

    /* 文件选择（v7.3 根治 File.path 缺失） */
    /* 打包版 Electron 里 <input type=file> 选出的 File 没有 .path：旧 bindFileInput
       读 f.path 得到 undefined，1:1/框架在第一道关就抛“没读到视频文件，请重新上传”，
       图片输入没有 !f.path 检查，空路径悄悄往下流，缩略图拼出坏的 file:///，
       copyIntoTask 空路径复制失败被静默吞掉（Seedance 400、柿饼货不对板、图片
       不显示的根因），e2e 还用 .path 补丁把 bug 掩盖了几个版本。
       现在所有上传都走主进程原生对话框（main.js 里现成的 pick-video / pick-files /
       pick-image / pick-ref），返回真实 filePaths；渲染层不再放任何 <input type=file>。
       window.__e2ePick 是 e2e 桩：{ triggerId: [{path,name,size,type}] }，有桩时
       直接返回桩文件（模拟用户在原生框里选了这些文件），正常使用时不存在，
       走真实对话框。bindPick 的第三道防线：返回的文件里只要有一个没 path，
       就 toast 拦截、不往下流。 */
    var MIME_FROM_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff', svg: 'image/svg+xml', mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg' };
    function mimeFromName(name) {
      var ext = String(name || '').split('.').pop().toLowerCase();
      return MIME_FROM_EXT[ext] || 'application/octet-stream';
    }
    /* 补测 B2/B8/B9/B10：上传入口要验文件格式。原生对话框虽按扩展名过滤，
       但用户选“所有文件”仍能挑错格式；不拦的话 .txt 会被当成视频/图片
       登记下来，只在生成时才失败，提示也不直观。这里按扩展名先拦一道，
       与对话框的过滤口径一致（视频 mp4/mov/mkv/webm；图片 jpg/png/webp 等）。 */
    var VIDEO_EXTS = { mp4: 1, mov: 1, mkv: 1, webm: 1 };
    var IMAGE_EXTS = { jpg: 1, jpeg: 1, jfif: 1, png: 1, webp: 1, gif: 1, bmp: 1, avif: 1, heic: 1, heif: 1, tif: 1, tiff: 1, svg: 1 };
    function extOf(name) { return String(name || '').split('.').pop().toLowerCase(); }
    function isVideoFile(f) { return !!VIDEO_EXTS[extOf(f && f.name)]; }
    function isImageFile(f) { return !!IMAGE_EXTS[extOf(f && f.name)]; }
    function normalizePicked(files) {
      return (files || []).map(function (f) {
        var o = { path: f.path || '', name: f.name || '', size: f.size || 0, type: f.type || mimeFromName(f.name) };
        if (f.duration !== undefined) o.duration = f.duration;
        return o;
      });
    }
    function pickNative(kind, opts, triggerId) {
      var stub = window.__e2ePick && window.__e2ePick[triggerId];
      if (stub) { delete window.__e2ePick[triggerId]; return Promise.resolve(normalizePicked(stub)); }
      if (kind === 'video') return window.api.pickVideo().then(function (r) { return (r && r.ok) ? normalizePicked(r.files) : []; });
      if (kind === 'videos') return window.api.pickFiles({ title: (opts && opts.title) || '选择视频（可多选）', filters: [{ name: '视频', extensions: ['mp4', 'mov', 'mkv', 'webm'] }], probe: true }).then(function (r) { return (r && r.ok) ? normalizePicked(r.files) : []; });
      if (kind === 'image') return window.api.pickImage((opts && opts.title) || '选择图片').then(function (r) { return (r && r.ok && r.file) ? normalizePicked([r.file]) : []; });
      if (kind === 'images') return window.api.pickFiles({ title: (opts && opts.title) || '选择图片（可多选）', filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'jfif', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif', 'tif', 'tiff'] }] }).then(function (r) { return (r && r.ok) ? normalizePicked(r.files) : []; });
      if (kind === 'mixed') return window.api.pickFiles({ title: (opts && opts.title) || '选择素材（图片可多选，可带 1 个音频）', filters: [{ name: '图片/音频', extensions: ['jpg', 'jpeg', 'jfif', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif', 'tif', 'tiff', 'mp3', 'wav', 'm4a', 'aac', 'ogg'] }] }).then(function (r) { return (r && r.ok) ? normalizePicked(r.files) : []; });
      return Promise.resolve([]);
    }
    /* triggerId 是可点击的上传框元素 id（label / div，不再是 input id；r11/框架
       用上传框本身的 id r11Drop/frameDrop）。点它开原生对话框，选完调 fn；
       用户取消（空数组）静默不处理；键盘 Enter/空格也能触发。 */
    function bindPick(triggerId, kind, opts, fn) {
      var el = $(triggerId);
      if (!el) return;
      el.addEventListener('click', function (ev) {
        ev.preventDefault();
        pickNative(kind, opts, triggerId).then(function (files) {
          files = files || [];
          if (!files.length) return; // 用户取消
          if (files.some(function (f) { return !f.path; })) { toast('没读到文件路径，请重新选择'); return; }
          fn(files);
        }, function (e) { toast('选文件失败：' + (e && e.message || e)); });
      });
      el.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); el.click(); }
      });
      /* v7.15.37 F1/F3：大上传框 label.drop[for=trigger] 指向 label 非 labelable，
         点击不合成；在此把同容器大框也绑上，并支持真拖拽（Electron File.path）。 */
      var drops = document.querySelectorAll('label.drop[for="' + triggerId + '"]');
      drops.forEach(function (d) {
        d.addEventListener('click', function (ev) { ev.preventDefault(); el.click(); });
        d.addEventListener('dragover', function (ev) { ev.preventDefault(); d.classList.add('drag-over'); });
        d.addEventListener('dragleave', function () { d.classList.remove('drag-over'); });
        d.addEventListener('drop', function (ev) {
          ev.preventDefault(); d.classList.remove('drag-over');
          var fl = Array.prototype.slice.call((ev.dataTransfer && ev.dataTransfer.files) || []).map(function (f) { return { name: f.name, path: f.path || '', size: f.size }; });
          if (!fl.length) { toast('没读到拖入的文件，请点击选择'); return; }
          if (fl.some(function (f) { return !f.path; })) { toast('没读到文件路径，请点击选择'); return; }
          fn(fl);
        });
      });
      el.addEventListener('dragover', function (ev) { ev.preventDefault(); });
      el.addEventListener('drop', function (ev) {
        ev.preventDefault();
        var fl = Array.prototype.slice.call((ev.dataTransfer && ev.dataTransfer.files) || []).map(function (f) { return { name: f.name, path: f.path || '', size: f.size }; });
        if (fl.length && !fl.some(function (f) { return !f.path; })) fn(fl); else toast('没读到拖入的文件路径，请点击选择');
      });
    }
    bindPick('sdMatPick', 'mixed', { title: '选择素材（图片最多 9 张，可带 1 个音频）' }, function (files) {
      var bad = 0, over = 0;
      files.forEach(function (f) {
        var ext = extOf(f.name);
        if (['mp3', 'wav', 'm4a', 'aac', 'ogg'].indexOf(ext) >= 0) {
          if (sdState.audio) over++; else sdState.audio = f;
        } else if (isImageFile(f)) {
          if (sdState.imgs.length < 9) sdState.imgs.push(f); else over++;
        } else bad++;
      });
      if (bad) toast('请选择图片或音频文件，已跳过 ' + bad + ' 个');
      if (over) toast('素材已达上限（9 图 1 音），已跳过 ' + over + ' 个');
      sdRenderMats();
    });
    bindPick('sdPersonPick', 'image', { title: '选择固定人物图' }, function (files) {
      if (!isImageFile(files[0])) { toast('请选择图片文件（jpg / png / webp 等）'); return; }
      sdState.person = files[0]; sdRenderMats();
    });
    bindPick('sdScenePick', 'image', { title: '选择固定场景图' }, function (files) {
      if (!isImageFile(files[0])) { toast('请选择图片文件（jpg / png / webp 等）'); return; }
      sdState.scene = files[0]; sdRenderMats();
    });
    ['swap', 'wm', 'sub'].forEach(function (kind) {
      bindPick(kind + 'VidDrop', 'video', null, function (files) {
        var f = files[0];
        if (!f || !f.path) { toast('没读到视频文件，请重新上传'); return; }
        if (!isVideoFile(f)) { toast('请选择视频文件（mp4 / mov / mkv / webm）'); return; }
        setToolVideo(kind, f);
      });
    });
    bindPick('swapImgDrop', 'images', { title: '选择人物图片（可多选，最多9张）' }, function (files) {
      toolState.swap.persons = files.filter(isImageFile).slice(0,9);
      toolState.swap.person = toolState.swap.persons[0] || null;
      renderToolState('swap');
    });
    bindPick('genRefInput', 'images', { title: '选择参考图（可多选）' }, function (files) {
      var bad = 0;
      files.forEach(function (f) { if (!isImageFile(f)) { bad++; return; } if (genRefs.length < 9) genRefs.push(f); });
      if (bad) toast('请选择图片文件（jpg / png / webp 等），已跳过 ' + bad + ' 个');
      renderGenRefs();
    });
    bindPick('prodImg', 'images', { title: '选择商品图片（可多选）' }, function (files) {
      /* A-11：去掉 length<5 硬上限，改为上限 9 张 + 分级提示（见 renderProdFee）；
         超限时 toast，不再静默丢弃 */
      var over = 0, bad = 0;
      files.forEach(function (f) { if (!isImageFile(f)) { bad++; return; } if (prodState.imgs.length < 9) prodState.imgs.push(f); else over++; });
      if (bad) toast('请选择图片文件（jpg / png / webp 等），已跳过 ' + bad + ' 个');
      if (over) toast('商品素材最多 9 张，已跳过 ' + over + ' 张');
      renderProdFee();
      var chips = $('prodImgChips');
      if (chips) chips.innerHTML = prodState.imgs.map(function (x) { return '<span class="chip"><img src="' + esc(fileUrl(x.path)) + '" alt="">' + esc(x.name) + '</span>'; }).join('');
    });
    bindPick('prodPersonImg', 'image', { title: '选择人物设定图' }, function (files) { if (!isImageFile(files[0])) { toast('请选择图片文件（jpg / png / webp 等）'); return; } prodState.personImg = files[0]; var c = $('prodPersonImgChip'); if (c) c.textContent = files[0].name; renderProdFee(); });
    bindPick('prodSceneImg', 'image', { title: '选择场景设定图' }, function (files) { if (!isImageFile(files[0])) { toast('请选择图片文件（jpg / png / webp 等）'); return; } prodState.sceneImg = files[0]; var c = $('prodSceneImgChip'); if (c) c.textContent = files[0].name; renderProdFee(); });
    bindPick('frameDrop', 'video', null, async function (files) {
      var f = files[0];
      if (!f || !f.path) { toast('没读到视频文件，请重新上传'); return; }
      if (!isVideoFile(f)) { toast('请选择视频文件（mp4 / mov / mkv / webm）'); return; }
      if (f.size && f.size > 150 * 1024 * 1024) { toast('对标视频超过 150MB 上限'); return; }
      /* 先把视频登记下来再探查：上传后立刻点提交也不会报“请先上传”；
         探查期间提交会提示“正在读取视频信息，请稍等” */
      frameState.video = f.path;
      frameState.videoName = f.name;
      frameState.link = '';
      var linkInput = $('frameLinkInput'); if (linkInput) linkInput.value = '';
      var linkChip = $('frameLinkChip'); if (linkChip) linkChip.innerHTML = '';
      frameState.sizeMB = f.size ? f.size / 1024 / 1024 : null;
      frameState.duration = null;
      var durInput = $('frameDurInput'); if (durInput) durInput.value = '';
      setDurLocked('frameDurInput', false); // A-05：新上传、时长未读到，可手动填
      var warn = $('frameVideoWarn'); if (warn) warn.textContent = '';
      renderFrameDropPreview();
      renderFrameFee();
      var token = ++frameProbeSeq;
      frameState.probing = token;
      var info = null;
      try { info = await probeVideoFile(f.path); } catch (e) { info = { ok: false, error: String(e && e.message || e) }; }
      if (frameState.video !== f.path || frameState.probing !== token) return;
      var dur = probeDurationOk(info);
      if (dur === null) dur = await readVideoDurationFallback(f.path);
      if (frameState.video !== f.path || frameState.probing !== token) return;
      frameState.probing = false;
      if (dur !== null) {
        frameState.duration = dur;
        if (durInput) durInput.value = Math.round(dur * 10) / 10;
        setDurLocked('frameDurInput', true); // A-05：时长已自动读到，锁定不可改
        if (warn) warn.textContent = (dur < frameRange().min || dur > frameRange().max) ? ('框架复刻' + frameRange().label + '只处理 ' + frameRange().min + '–' + frameRange().max + ' 秒，当前 ' + Math.round(dur) + ' 秒，提交会被拦下' + (frameState.lenMode === 'short' ? '，请切长视频' : '')) : (frameState.lenMode === 'short' && dur > 30 ? '超过 30 秒，生成时按比例压缩到 30 秒' : '');
        /* A-20：读到时长后当前模型做不了就自动换成能做的里真实度最高的 */
        autoFitFrameModel();
      } else {
        frameState.duration = null;
        setDurLocked('frameDurInput', false); // A-05：探查失败，保持可手动填
        if (warn) warn.textContent = '没读到视频时长，请在下方“时长 (随对标)”里手动填写';
      }
      renderFrameFee();
    });
    bindPick('frameProdImg', 'images', { title: '选择商品图片（可多选）' }, function (files) {
      /* A-21：同 A-11，上限 9 张 + 分级提示（见 renderFrameFee 的 frameProdImgNote） */
      var over = 0, bad = 0;
      files.forEach(function (x) { if (!isImageFile(x)) { bad++; return; } if (frameState.imgs.length < 9) frameState.imgs.push(x); else over++; });
      if (bad) toast('请选择图片文件（jpg / png / webp 等），已跳过 ' + bad + ' 个');
      if (over) toast('商品素材最多 9 张，已跳过 ' + over + ' 张');
      renderFrameFee();
      var chips = $('frameProdImgChips');
      if (chips) chips.innerHTML = frameState.imgs.map(function (x) { return '<span class="chip"><img src="' + esc(fileUrl(x.path)) + '" alt="">' + esc(x.name) + '</span>'; }).join('');
    });
    bindPick('framePersonImg', 'image', { title: '选择人物设定图' }, function (files) { if (!isImageFile(files[0])) { toast('请选择图片文件（jpg / png / webp 等）'); return; } frameState.personImg = files[0]; var c = $('framePersonImgChip'); if (c) c.textContent = files[0].name; });
    bindPick('r11Drop', 'video', null, async function (files) {
      var f = files[0];
      if (!f || !f.path) { toast('没读到视频文件，请重新上传'); return; }
      if (!isVideoFile(f)) { toast('请选择视频文件（mp4 / mov / mkv / webm）'); return; }
      /* 文件大小用 File.size 同步判断，不用等 probe：超 200MB 直接拦下 */
      if (f.size && f.size > 200 * 1024 * 1024) { toast('对标视频超过 200MB 上限'); return; }
      /* 先把视频登记下来再探查：上传后立刻点提交也不会报“请先上传”；
         探查期间提交会提示“正在读取视频信息，请稍等” */
      r11.video = f.path;
      r11.videoName = f.name;
      r11.link = '';
      var linkInput = $('r11LinkInput'); if (linkInput) linkInput.value = '';
      var linkChip = $('r11LinkChip'); if (linkChip) linkChip.innerHTML = '';
      r11.sizeMB = f.size ? f.size / 1024 / 1024 : null;
      r11.duration = null;
      var durInput = $('r11DurInput'); if (durInput) durInput.value = '';
      setDurLocked('r11DurInput', false); // A-05：新上传、时长未读到，可手动填
      var src = $('r11SrcLine'); if (src) src.textContent = '已上传：' + f.name;
      var follow = $('r11DurFollow'); if (follow) follow.value = '跟随对标视频';
      var warn = $('r11VideoWarn'); if (warn) warn.textContent = '';
      renderR11DropPreview();
      renderR11Settings();
      var token = ++r11ProbeSeq;
      r11.probing = token;
      var info = null;
      try { info = await probeVideoFile(f.path); } catch (e) { info = { ok: false, error: String(e && e.message || e) }; }
      if (r11.video !== f.path || r11.probing !== token) return;
      var dur = probeDurationOk(info);
      if (dur === null) dur = await readVideoDurationFallback(f.path);
      if (r11.video !== f.path || r11.probing !== token) return;
      r11.probing = false;
      if (dur !== null) {
        r11.duration = dur;
        if (durInput) durInput.value = Math.round(dur * 10) / 10;
        setDurLocked('r11DurInput', true); // A-05：时长已自动读到，锁定不可改
        if (src) src.textContent = '已上传：' + f.name + ' · ' + fmtDur(dur) + (r11.sizeMB ? ' · ' + r11.sizeMB.toFixed(1) + 'MB' : '');
        if (follow) follow.value = fmtDurBilled(dur);
        if (warn) warn.textContent = (dur < 5 || dur > 300) ? ('时长需在 5–300 秒之间，当前 ' + dur + ' 秒') : '';
      } else {
        r11.duration = null;
        setDurLocked('r11DurInput', false); // A-05：探查失败，保持可手动填（链接解析没接通也是这条路）
        if (follow) follow.value = '跟随对标视频';
        if (warn) warn.textContent = '没读到视频时长，请在下方“对标视频时长（秒）”里手动填写';
      }
      applyR11LongRule();
      renderR11Settings();
    });
    /* v7.10：商品/角色/场景图都可多选追加（三类合计 ≤9 张配额，
       同路径去重），逐张删除见缩略图小 ×。 */
    function r11AddImgs(key, files) {
      var bad = 0, over = 0, dup = 0;
      files.forEach(function (f) {
        if (!isImageFile(f)) { bad++; return; }
        if (r11UpList(key).some(function (x) { return x.path === f.path; })) { dup++; return; }
        if (r11TotalUpImgs() >= 9) { over++; return; }
        r11.ups[key].push(f);
      });
      if (bad) toast('请选择图片文件（jpg / png / webp 等），已跳过 ' + bad + ' 个');
      if (dup) toast('已跳过 ' + dup + ' 张重复图片');
      if (over) toast('替换图配额共 9 张（商品+角色+场景），已跳过 ' + over + ' 张');
      renderR11Settings();
    }
    bindPick('r11Img-product', 'images', { title: '选择商品图（可多选）' }, function (files) { r11AddImgs('product', files); });
    bindPick('r11Img-person', 'images', { title: '选择角色图（可多选）' }, function (files) { r11AddImgs('person', files); });
    bindPick('r11Img-scene', 'images', { title: '选择场景图（可多选）' }, function (files) { r11AddImgs('scene', files); });
    bindPick('enhInput', 'videos', { title: '选择要提升画质的视频（可多选）' }, async function (files) {
      /* A-26：超限文件列入列表并红字警告（>128MB / >300 秒 / <1 秒），不直接丢弃；
         提交时只提交合规视频（见 submitEnhance）。限额保持 128MB/300 秒
         （A-23 已跳过：网页版 inspect 证实也是 128MB/300 秒）。 */
      for (var i = 0; i < files.length; i++) {
        if (enhState.files.length >= 10) { toast('一次最多 10 个'); break; }
        var f = files[i];
        if (!isVideoFile(f)) { toast('请选择视频文件（mp4 / mov / mkv / webm），已跳过 ' + (f.name || '该文件')); continue; }
        var info = null;
        try { info = await window.api.probeVideo(f.path); } catch (e) { info = { ok: false }; }
        var over = null;
        if (f.size && f.size > 128 * 1024 * 1024) over = '超过 128MB 上限';
        else if (info.ok && info.duration && info.duration > 300) over = '超过 300 秒上限';
        else if (info.ok && info.duration && info.duration < 1) over = '短于 1 秒';
        /* A-25：新上传视频的目标分辨率/帧率初始值由顶部 enhResSeg/enhFps 决定；
           原视频分辨率存宽高，行内显示 */
        var topResBtn = document.querySelector('#enhResSeg button.active');
        var topRes = (topResBtn && topResBtn.getAttribute('data-enh-res')) || '1080P';
        var topFps = parseInt(($('enhFps') || {}).value, 10) || 30;
        enhState.files.push({ path: f.path, name: f.name, sizeMB: f.size ? f.size / 1024 / 1024 : null, duration: info.ok ? info.duration : null, width: info.ok ? info.width : null, height: info.ok ? info.height : null, status: 'waiting', targetRes: topRes, fps: topFps, overLimit: over });
      }
      renderEnhList();
    });
    bindPick('revInput', 'video', null, async function (files) {
      var f = files[0];
      if (!f || !f.path) { toast('没读到视频文件，请重新上传'); return; }
      if (!isVideoFile(f)) { toast('请选择视频文件（mp4 / mov / mkv / webm）'); return; }
      var info = await window.api.probeVideo(f.path);
      if (info.ok && info.size && info.size > 150 * 1024 * 1024) { toast('视频超过 150MB 上限'); return; }
      if (info.ok && info.duration && (info.duration < 1 || info.duration > 180)) { toast('反推视频时长需在 1–180 秒之间（最多60镜），超限请先切段'); return; }
      clearRevSelection(); /* 新视频解绑历史结果，防串旧任务 */
      revState.video = f.path;
      revState.videoName = f.name;
      revState.duration = info.ok ? info.duration : null; revState.sourceDuration = revState.duration;
      revState.sizeMB = info.ok && info.size ? info.size / 1024 / 1024 : null;
      var chip = $('revChip');
      if (chip) chip.textContent = f.name + (info.ok ? ' · ' + fmtDur(info.duration) : '');
      var warn = $('revWarn');
      if (warn) warn.textContent = info.ok ? ('已上传：' + f.name + ' · ' + fmtDur(info.duration) + ' · ' + revState.sizeMB.toFixed(1) + 'MB') : '';
      renderRevStart();
    });
    function onRevProdImgs(files) {
      /* A-34：上限由 5 改为 9（与标签一致），超限 toast */
      var over = 0;
      files.forEach(function (x) { if (revState.imgs.length < 9) revState.imgs.push(x); else over++; });
      if (over) toast('商品素材最多 9 张，已跳过 ' + over + ' 张');
      var chips = $('revProdImgChips');
      if (chips) chips.innerHTML = revState.imgs.map(function (x) { return '<span class="chip"><img src="' + esc(fileUrl(x.path)) + '" alt="">' + esc(x.name) + '</span>'; }).join('');
      /* 上传了商品图即视为开启商品带入，展开区块并同步段按钮 */
      revState.useProd = true;
      var blk = $('revProdBlock'); if (blk) { blk.classList.remove('hidden'); blk.style.display = ''; }
      var seg = $('revProdSeg');
      if (seg) seg.querySelectorAll('button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-rev-prod') === 'on'); });
    }
    /* v7.15.36：大上传区此前是 label for=另一个 label，点它不触发选文件
       （用户报没有上传按钮）；标题小字/大上传区/常驻按钮三处都绑。 */
    bindPick('revProdImg', 'images', { title: '选择商品图片（可多选）' }, onRevProdImgs);
    bindPick('revProdDrop', 'images', { title: '选择商品图片（可多选）' }, onRevProdImgs);
    bindPick('revProdUploadBtn', 'images', { title: '选择商品图片（可多选）' }, onRevProdImgs);
    /* v7.15.36 视频编辑/延长：上传+真提交（带参考视频走1:1流水线） */
    function bindRefVideo(dropId, chipId, state, maxDur, after) {
      bindPick(dropId, 'video', null, async function (files) {
        var f = files[0]; if (!f || !f.path) return;
        if (!isVideoFile(f)) { toast('请选择视频文件（mp4 / mov / mkv / webm）'); return; }
        var info = await window.api.probeVideo(f.path);
        if (!info.ok || !info.duration) { toast('读不到视频时长，请换一个文件'); return; }
        if (info.duration < 5 || info.duration > maxDur) { toast('视频时长需在 5–' + maxDur + ' 秒之间'); return; }
        state.video = f.path; state.videoName = f.name; state.duration = info.duration;
        var chip = $(chipId); if (chip) chip.textContent = f.name + ' · ' + fmtDur(info.duration);
        if (after) after();
      });
    }
    function bindRefImgs(dropId, chipId, state) {
      bindPick(dropId, 'images', { title: '选择素材图片（可多选，最多9张）' }, function (files) {
        files.forEach(function (x) { if (state.imgs.length < 9) state.imgs.push(x); });
        var chips = $(chipId);
        if (chips) chips.innerHTML = state.imgs.map(function (x) { return '<span class="chip"><img src="' + esc(fileUrl(x.path)) + '" alt="">' + esc(x.name) + '</span>'; }).join('');
      });
    }
    bindRefVideo('editVidDrop', 'editVidChip', editState, 300, renderEditFee);
    bindRefImgs('editImgDrop', 'editImgChips', editState);
    bindRefVideo('extVidDrop', 'extVidChip', extState, 180, renderExtFee);
    bindRefImgs('extImgDrop', 'extImgChips', extState);
    onChange('editLine', renderEditFee);
    onChange('extLine', renderExtFee);
    var extDurEl = $('extDur'); if (extDurEl) extDurEl.addEventListener('input', renderExtFee);
    var extIdeaEl = $('extIdea');
    if (extIdeaEl) extIdeaEl.addEventListener('input', function () { var c = $('extIdeaCount'); if (c) c.textContent = extIdeaEl.value.length + ' / 4500'; });
    on('editSubmitBtn', async function () {
      if (!editState.video) { toast('请先添加对标视频'); return; }
      var prompt = (($('editPrompt') || {}).value || '').trim();
      if (!prompt) { toast('请填写编辑提示词'); return; }
      var mk = ($('editLine') || {}).value || 'cangyuan-muse2';
      if (!lockBtn('editSubmitBtn')) return;
      try {
        var r = await window.api.createTasks({ clientRequestId: newClientRequestId(),
          name: '视频编辑 · ' + (editState.videoName || ''),
          videos: [{ path: editState.video, name: editState.videoName || editState.video, duration: editState.duration }],
          refs: { role: null, scene: null, prod: editState.imgs[0] || null, prodList: editState.imgs },
          mode: editState.duration >= 60 ? 'long' : 'short', modelKey: mk,
          quality: lineQuality(mk), ratio: '9:16', kind: 'r11',
          kindData: { prompt: prompt, editMode: true },
          estCost: lineCostYuan(mk, editState.duration), confirmed: true });
        if (!r.ok) { toast(r.error || '建任务失败'); return; }
        toast('已加入队列：视频编辑任务，预计 ' + money(lineCostYuan(mk, editState.duration)));
        enqueueAutoStart((r.tasks || []).map(function (t) { return t.id; }));
      } finally { unlockBtn('editSubmitBtn'); }
    });
    on('extSubmitBtn', async function () {
      if (!extState.video) { toast('请先上传原视频'); return; }
      var idea = (($('extIdea') || {}).value || '').trim();
      if (!idea) { toast('请填写续写想法'); return; }
      var d = parseInt(($('extDur') || {}).value, 10) || 40;
      var mk = ($('extLine') || {}).value || 'cangyuan-muse2';
      var prompt = '严格参考@视频1的人物、场景、服装、音色与镜头风格，自然承接原视频结尾续写 ' + d + ' 秒：' + idea + '。保持人物与产品一致，不出现与原片无关的人物场景。';
      if (!lockBtn('extSubmitBtn')) return;
      try {
        var r = await window.api.createTasks({ clientRequestId: newClientRequestId(),
          name: '视频延长 · ' + d + '秒 · ' + (extState.videoName || ''),
          videos: [{ path: extState.video, name: extState.videoName || extState.video, duration: d }],
          refs: { role: null, scene: null, prod: extState.imgs[0] || null, prodList: extState.imgs },
          mode: d >= 60 ? 'long' : 'short', modelKey: mk,
          quality: lineQuality(mk), ratio: '9:16', kind: 'r11',
          kindData: { prompt: prompt, extendMode: true, extendSeconds: d, sourceSeconds: extState.duration },
          estCost: lineCostYuan(mk, d), confirmed: true });
        if (!r.ok) { toast(r.error || '建任务失败'); return; }
        toast('已加入队列：视频延长 ' + d + ' 秒，预计 ' + money(lineCostYuan(mk, d)));
        enqueueAutoStart((r.tasks || []).map(function (t) { return t.id; }));
      } finally { unlockBtn('extSubmitBtn'); }
    });
    bindPick('tdProdMedia', 'images', { title: '上传产品素材（图）' }, function (files) {
      files.forEach(function (f) { if (tdRefs.media.length < 9) tdRefs.media.push(f); });
      renderTdMedia();
      /* v7.3：上传完把表单滚回产品素材区，避免用户滚到底部后看不见缩略图 */
      var plus = $('tdProdMedia');
      if (plus) plus.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
    bindPick('tdPersonImg', 'image', { title: '选择人物设定图' }, function (files) { tdRefs.person = files[0]; var c = $('tdPersonImgChip'); if (c) c.innerHTML = '<span class="chip"><img src="' + esc(fileUrl(files[0].path)) + '" alt="">' + esc(files[0].name) + '</span>'; });
    bindPick('tdSceneImg', 'image', { title: '选择场景设定图' }, function (files) { tdRefs.scene = files[0]; var c = $('tdSceneImgChip'); if (c) c.innerHTML = '<span class="chip"><img src="' + esc(fileUrl(files[0].path)) + '" alt="">' + esc(files[0].name) + '</span>'; });
    bindPick('pubCover', 'image', { title: '选择模板封面' }, function (files) { pubCoverFile = files[0] || null; var c = $('pubCoverChip'); if (c) c.textContent = files[0].name; });

    /* 输入框联动 */
    function onInput(id, fn) { var el = $(id); if (el) el.addEventListener('input', fn); }
    onChange('genDur', renderGenFee);
    onInput('genCount', renderGenFee);
    onInput('sdName', function () {
      var el = $('sdName'), cc = $('sdNameCount');
      if (el && cc) cc.textContent = el.value.length + '/100';
    });
    onInput('sdPlain', function () {
      var el = $('sdPlain'), cc = $('sdPlainCount');
      if (el && cc) cc.textContent = el.value.length + ' / 4500';
    });
    onInput('swapPrompt', function () { renderToolState('swap'); });
    onChange('swapLine', function () { renderToolState('swap'); });
    onInput('genPrompt', function () {
      var el = $('genPrompt'), cc = $('genCharCount');
      if (el && cc) cc.textContent = el.value.length + ' / 4950 字';
      var warn = $('genCharWarn');
      if (warn) warn.textContent = el && el.value.length > 4950 ? '提示词超过 4950 字，请删减' : '';
      var gsb = $('genSubmitBtn');
      if (gsb) gsb.disabled = !!submitLocks['genSubmitBtn'] || !(el && el.value.trim());
    });
    onInput('prodCount', renderProdFee);
    onInput('prodName', renderProdFee); /* 商品名是提交按钮禁用态的条件之一，边输边更新 */
    onInput('frameCount', renderFrameFee);
    onInput('tdCount', renderTdFee);
    onChange('tdTargetDur', renderTdFee);
    onInput('r11DurInput', function () {
      var inp = $('r11DurInput');
      if (inp && inp.readOnly) return; // A-05：已锁定时不接受手动改（浏览器本身也不会触发）
      var v = parseFloat((inp || {}).value);
      if (isFinite(v) && v > 0) {
        r11.duration = v;
        /* 手动填上时长后，之前“没读到时长”的红字提示就没用了，清掉 */
        var warn = $('r11VideoWarn');
        if (warn && (warn.textContent || '').indexOf('没读到视频时长') >= 0) warn.textContent = '';
        var follow = $('r11DurFollow');
        if (follow) follow.value = fmtDurBilled(v);
        applyR11LongRule();
        renderR11Settings();
      }
    });
    /* 1:1 参数：画面比例是下拉框（原站 el-select 同款；之前是分段按钮且
       r11.ratio 从不更新——点 16:9 也不生效，等于死按钮，这里修掉）；改
       比例会重算预估（缓存 key 含比例）。 */
    onChange('r11RatioSel', function () {
      r11.ratio = ($('r11RatioSel') || {}).value || '9:16';
      renderR11Cost();
    });
    /* 1:1 生成数量固定 1 条禁用（原站同款；R-04，2026-12-09）：步进器已在
       index.html 里 disabled，这里兜底，任何调用都只能是 1。 */
    function r11SetCount(n) {
      n = 1;
      r11.count = n;
      var inp = $('r11Count');
      if (inp) inp.value = n;
      renderR11Cost();
    }
    on('r11CountMinus', function () { r11SetCount((r11.count || 1) - 1); });
    on('r11CountPlus', function () { r11SetCount((r11.count || 1) + 1); });
    onInput('r11Count', function () { r11SetCount(($('r11Count') || {}).value); });
    /* 提示词富文本框：手动改动后标记已编辑（切换设置不再自动覆盖），输入
       @ 时弹出 @ 素材菜单（原站输入@挂载素材同款）。 */
    (function () {
      var pe = $('r11Prompt');
      if (!pe) return;
      pe.addEventListener('input', function () {
        r11PromptEdited = true;
        var menu = $('r11AtMenu');
        if (!menu) return;
        var sel = window.getSelection();
        var show = false;
        if (sel && sel.rangeCount > 0) {
          var range = sel.getRangeAt(0);
          var pre = range.cloneRange();
          pre.selectNodeContents(pe);
          pre.setEnd(range.endContainer, range.endOffset);
          var txt = pre.toString();
          var m = txt.match(/@([\u4e00-\u9fa5a-zA-Z0-9]*)$/);
          if (m) {
            var q = m[1];
            var items = ['@商品图', '@角色图', '@场景图', '@对标视频'].filter(function (x) { return !q || x.indexOf(q) >= 0; });
            if (items.length) {
              menu.innerHTML = items.map(function (x) { return '<button type="button" class="at-item" data-at="' + x + '">' + x + '</button>'; }).join('');
              show = true;
            }
          }
        }
        menu.classList.toggle('hidden', !show);
      });
    })();
    /* 框架页时长也可手动填（probe 读不到时长时就靠这一栏提交） */
    onInput('frameDurInput', function () {
      var inp = $('frameDurInput');
      if (inp && inp.readOnly) return; // A-05：已锁定时不接受手动改
      var v = parseFloat((inp || {}).value);
      if (isFinite(v) && v > 0) {
        frameState.duration = v;
        var fwarn = $('frameVideoWarn');
        if (fwarn && (fwarn.textContent || '').indexOf('没读到视频时长') >= 0) fwarn.textContent = '';
        /* A-20：手动改时长后当前模型做不了就自动换 */
        autoFitFrameModel();
        renderFrameFee();
      }
    });
    onInput('revProdName', function () { });

    /* A-25：画质提升每行下拉（动态渲染，用委托）：值存进 enhState.files[i] */
    document.addEventListener('change', function (e) {
      var rs = e.target && e.target.closest ? e.target.closest('[data-enh-res]') : null;
      if (rs) {
        var ri = parseInt(rs.getAttribute('data-enh-res'), 10);
        if (enhState.files[ri]) enhState.files[ri].targetRes = rs.value;
        return;
      }
      var fs = e.target && e.target.closest ? e.target.closest('[data-enh-fps]') : null;
      if (fs) {
        var fi = parseInt(fs.getAttribute('data-enh-fps'), 10);
        if (enhState.files[fi]) enhState.files[fi].fps = parseInt(fs.value, 10) || 30;
        return;
      }
    });

    /* 下拉联动 */
    function onChange(id, fn) { var el = $(id); if (el) el.addEventListener('change', fn); }
    onChange('genResSel', function () { modRes.gen = ($('genResSel') || {}).value || '720P'; renderGenFee(); });
    onChange('prodResSel', function () { modRes.prod = ($('prodResSel') || {}).value || '720P'; renderProdFee(); });
    /* 商品生视频改版：配方/自由搭配/时长/数量（与网页版一致） */
    (function bindProdNew() {
      var seg = $('prodModeSeg');
      if (seg) seg.addEventListener('click', function (e) { var b = e.target.closest('[data-prod-mode]'); if (!b) return; prodState.mode = b.getAttribute('data-prod-mode'); renderProdStructs(); });
      function recipeClick(e) { var b = e.target.closest('[data-prod-recipe]'); if (!b) return; var d = $('prodRecipeDialog'); if (d && d.open) d.close(); applyProdRecipe(parseInt(b.getAttribute('data-prod-recipe'), 10) || 0); }
      var inline = $('prodRecipeGridInline'); if (inline) inline.addEventListener('click', recipeClick);
      var grid = $('prodRecipeGrid'); if (grid) grid.addEventListener('click', recipeClick);
      on('prodRecipeBrowseBtn', function () { var g = $('prodRecipeGrid'); if (g) g.innerHTML = prodRecipeCardsHtml(); var d = $('prodRecipeDialog'); if (d && !d.open) d.showModal(); });
      on('prodRecipeDlgCloseBtn', function () { var d = $('prodRecipeDialog'); if (d) d.close(); });
      var selList = $('prodSelList');
      if (selList) selList.addEventListener('click', function (e) {
        var mv = e.target.closest('[data-prod-move]');
        if (mv && !mv.disabled) { var i = parseInt(mv.getAttribute('data-idx'), 10), j = i + parseInt(mv.getAttribute('data-prod-move'), 10); if (j < 0 || j >= prodState.structs.length) return; var t = prodState.structs[i]; prodState.structs[i] = prodState.structs[j]; prodState.structs[j] = t; prodFreeChanged(); return; }
        var rm = e.target.closest('[data-prod-remove]');
        if (rm) { prodState.structs.splice(parseInt(rm.getAttribute('data-prod-remove'), 10), 1); prodFreeChanged(); }
      });
      on('prodClearBtn', function () { if (!prodState.structs.length) return; prodState.structs = []; prodFreeChanged(); toast('已清空已选结构，请先选结构再提交'); });
      on('prodStructAddBtn', function () { prodDraft = prodState.structs.slice(); var h = $('prodDraftHint'); if (h) h.textContent = ''; renderProdDraft(); var d = $('prodStructDialog'); if (d && !d.open) d.showModal(); });
      on('prodStructDlgCloseBtn', function () { var d = $('prodStructDialog'); if (d) d.close(); });
      var sg = $('prodStructGrid');
      if (sg) sg.addEventListener('click', function (e) { var b = e.target.closest('[data-prod-addstruct]'); if (!b) return; if (prodDraft.length >= PROD_MAX_STRUCT) { var h = $('prodDraftHint'); if (h) h.textContent = '已满 12 个结构，不能再加了；先在右侧删掉一个再添加。'; toast('已选结构已满 12 个，不能再加了'); return; } var h2 = $('prodDraftHint'); if (h2) h2.textContent = ''; prodDraft.push(b.getAttribute('data-prod-addstruct')); renderProdDraft(); });
      var sl = $('prodStructSelList');
      if (sl) sl.addEventListener('click', function (e) { var b = e.target.closest('[data-prod-draft-del]'); if (!b) return; prodDraft.splice(parseInt(b.getAttribute('data-prod-draft-del'), 10), 1); var h = $('prodDraftHint'); if (h) h.textContent = ''; renderProdDraft(); });
      on('prodStructConfirmBtn', function () { var changed = prodDraft.join('|') !== prodState.structs.join('|'); prodState.structs = prodDraft.slice(); var d = $('prodStructDialog'); if (d) d.close(); if (changed) prodState.recipe = -1; renderProdStructs(); toast(prodState.structs.length ? ('已搭配 ' + prodState.structs.length + ' 个结构') : '已清空已选结构，请先选结构再提交'); });
      function setDur(d) { prodState.dur = d; prodClampDur(true); renderProdFee(); }
      onInput('prodDurRange', function (e) { setDur(parseInt(e.target.value, 10) || 5); });
      on('prodDurMinus', function () { setDur(prodState.dur - 1); });
      on('prodDurPlus', function () { setDur(prodState.dur + 1); });
      function setCount(c) { c = Math.max(1, Math.min(50, Math.round(c) || 1)); var el = $('prodCount'); if (el) el.value = String(c); renderProdFee(); }
      on('prodCountMinus', function () { setCount((parseInt(($('prodCount') || {}).value, 10) || 1) - 1); });
      on('prodCountPlus', function () { setCount((parseInt(($('prodCount') || {}).value, 10) || 1) + 1); });
      on('prodBatchBtn', function () { showView('videos'); setSideActive('videos'); renderVm(); });
    })();
    onChange('frameResSel', function () { modRes.frame = ($('frameResSel') || {}).value || '720P'; renderFrameFee(); });
    onChange('tdResSel', function () { modRes.wall = ($('tdResSel') || {}).value || '720P'; renderTdFee(); });
    onChange('sdDur', syncSdModel);
    onChange('sdRes', function () { modRes.sd = ($('sdRes') || {}).value || '720P'; syncSdModel(); });
    onChange('sdRatio', function () { modRatio.sd = ($('sdRatio') || {}).value || '9:16'; syncSdModel(); });
    onChange('r11ResSel', function () { r11.res = ($('r11ResSel') || {}).value || '720P'; renderR11Cost(); });
    onChange('enhFps', function () { });
    onChange('revProdSeg', function () {
      revState.useProd = ($('revProdSeg') || {}).value === 'yes';
      var block = $('revProdBlock');
      if (block) block.style.display = revState.useProd ? '' : 'none';
    });
    onChange('pubCat', function () { });

    /* 任务事件（主进程推送）：task:changed 带整条任务，task:progress 带进度 */
    window.api.onTaskChanged(function (t) {
      if (!t || !t.id) return;
      var i = tasks.findIndex(function (x) { return x.id === t.id; });
      if (i >= 0) tasks[i] = t; else tasks.unshift(t);
      /* A-01：有排队等自动开始的任务时，新任务到达 / 有任务跑完都要再触发 drain */
      if (autoQueue.length) drainAutoStart();
      if (t.status === 'done' || t.status === 'failed') { check429(taskProvider(t), (t.failReason || '') + ' ' + (t.stageNote || '')); refreshBalance(true); }
      refreshTaskLists();
      if (t.kind === 'rev' && t.status === 'done' && t.revResult && t.id === selectedRevTaskId && !revIsDirty()) fillRevResult(t.revResult, t);
      if (t.kind === 'enh') {
        var f = enhState.files.find(function (x) { return x.name === t.sourceName; });
        if (f) {
          f.status = t.status;
          if (t.outputPath) f.outPath = t.outputPath;
          if (t.id) f.taskId = t.id;
          renderEnhList();
        }
      }
    });
    window.api.onTaskProgress(function (ev) {
      if (!ev || !ev.id) return;
      var t = tasks.find(function (x) { return x.id === ev.id; });
      if (t) {
        /* 进度/阶段不在卡片上显示（原站占位卡无进度条）：只更新字段，
           不全量重渲染 8 个任务列表——进度事件频繁，整表 innerHTML
           重建会堵渲染线程、打断缩略图播放，是界面卡死的来源之一。
           状态变化走 onTaskChanged 才重渲染。 */
        t.progress = ev.progress;
        t.stage = ev.stage;
        t.stageNote = ev.note;
      }
    });
  }
  /* 通用段按钮：.seg/.cseg 容器里的按钮，点谁谁 active，再按容器 id 分发 */
  function handleSegButton(t) {
    var seg = t.closest('.seg') || t.closest('.cseg');
    if (!seg) return false;
    seg.querySelectorAll('button').forEach(function (b) { b.classList.remove('active'); });
    t.classList.add('active');
    var id = seg.id || '';
    /* 比例进预估 key/价格：切换后必须重算费用，否则显示价与提交参数不一致 */
    if (id === 'genRatioSeg') { renderGenFee(); return true; }
    if (id === 'prodRatioSeg') { renderProdFee(); return true; }
    if (id === 'frameRatioSeg') { renderFrameFee(); return true; }
    if (id === 'tdRatioSeg') { renderTdFee(); return true; }
    if (id === 'enhResSeg') { return true; }
    if (id === 'revProdSeg') {
      revState.useProd = t.getAttribute('data-rev-prod') === 'on';
      var block = $('revProdBlock');
      if (block) block.style.display = revState.useProd ? '' : 'none';
      return true;
    }
    return true;
  }
  function renderOutDir() {
    var els = document.querySelectorAll('.output-dir-path');
    els.forEach(function (el) { el.textContent = settings.outputDir || '（未设置）'; });
  }

  /* ================= 初始化 ================= */
  async function init() {
    /* 点击委托（含侧栏导航）必须在首个 await 之前就绑好：之前它在 init
       末尾才绑，启动期（getState / 余额接口未返回）用户点侧栏会被静默丢掉，
       视频管理页因此可能一直停留在空态、0 张卡片；绑早了处理器读到的都
       是安全默认值（tasks=[]、getModel 有兜底），init 完成会再刷新一次。 */
    bindEvents();
    var state = await window.api.getState();
    settings = state.settings || {};
    MODELS = settings.models || [];
    userTpls = settings.userTpls || [];
    tasks = state.tasks || [];
    renderZzaiState();
    refreshBalance(true); /* 总余额后台读，不阻塞首屏；读到自动刷新顶栏 */
    startTaskPolling(); /* N2 定向轮询进行中任务 */
    renderOutDir();
    sdSetMode('prod');
    syncSdModel();
    ['swap', 'wm', 'sub'].forEach(function (kind) { renderToolState(kind); });
    renderProdStructs();
    renderProdFee();
    renderFrameFee();
    /* v7.7：恢复上次的 1:1 生成方式选择（主进程 settings 记住的） */
    r11.genMode = settings.r11GenMode === 'parallel' ? 'parallel' : 'serial';
    renderR11Settings();
    renderEnhList();
    renderRevStart();
    refreshTaskLists();
    restoreLatestRevResult(); /* v7.15.37 重启回填历史反推 */
    syncModule('gen');
    syncModule('wall');
    syncModule('prod');
    syncModule('frame');
    syncModule('rev');
    syncModule('sd');
    /* 启动期用户已自己导航过就别再强行跳回首页（否则会把人从视频管理页拽走） */
    if (!userNavigated) { showView('home'); setSideActive('home'); }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

/* v7.15.21 成片放大查看：双击预览按原始尺寸播放，不拉伸不裁切 */
document.addEventListener('dblclick', function (e) {
  var v = e.target && e.target.closest && e.target.closest('video.task-thumb-video, video.vm-thumb-video');
  if (!v) return;
  var src = v.getAttribute('data-src') || v.currentSrc || v.src;
  if (!src) return;
  var old = document.getElementById('enlargePreview'); if (old) old.remove();
  var box = document.createElement('div'); box.id = 'enlargePreview';
  box.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.88);z-index:9999;display:flex;align-items:center;justify-content:center';
  box.innerHTML = '<video src="' + src + '" controls autoplay playsinline style="max-width:96vw;max-height:96vh;object-fit:contain"></video>';
  box.addEventListener('click', function (ev) { if (ev.target === box) box.remove(); });
  document.body.appendChild(box);
});

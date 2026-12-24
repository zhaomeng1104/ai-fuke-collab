const fs = require('fs');
const html = fs.readFileSync('src/renderer/index.html', 'utf8');
const app = fs.readFileSync('src/renderer/app.js', 'utf8');
let n = 0; const ok = (c, m) => { if (!c) throw new Error(m); n++; };
// 原站逐页对比后：自由结构创作标题，顺序 上传→固定人物/场景→结构搭配→参数(名称/卖点)→提交
ok(html.includes('<h2 id="prodTitle">自由结构创作</h2>'), 'title');
ok(html.includes('id="prodBadge">AI 商品生视频<'), 'badge');
const panel = html.slice(html.indexOf('id="prodPanel"'), html.indexOf('id="framePanel"'));
const order = ['prodImg"', 'prodPersonSceneFold', 'prodModeSeg', 'prodRecipeGridInline', 'prodRecipeBrowseBtn', 'prodName', 'prodInfo', 'prodDurRange', 'prodSubmitBtn', 'prodBatchBtn'].map(x => panel.indexOf(x));
ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), 'order');
ok(panel.includes('浏览全部（共 9 套）›') && panel.includes('爆款组合配方') && panel.includes('爆款 AI 带货视频') && panel.includes('批量管理'), 'right/browse');
ok(!panel.includes('prodTypeSel'), 'old 13-type dropdown gone');
ok(html.includes('id="prodRecipeDialog"') && html.includes('id="prodStructDialog"'), 'dialogs');
// 数据：9 套配方 + 60 结构，与网页版同源
ok((app.match(/\{name:'(经典痛点带货|ASMR沉浸开箱|硬核实测暴击|欧美UGC真人种草|高燃视觉卡点|口碑反转种草|外星人科普带货|古装短剧反转带货|神曲改编反差带货)'/g) || []).length === 9, '9 recipes');
ok(app.includes('var PROD_STRUCT60=[') && app.includes('var PROD_MAX_STRUCT = 12'), '60 structs/max12');
ok(app.includes("mode: 'recipe', recipe: 0") && app.includes('dur: 5'), 'state');
// 逻辑：套用/自由搭配/时长钳位/提交带配方结构
ok(app.includes('function applyProdRecipe') && app.includes('function renderProdDraft') && app.includes('function prodClampDur'), 'logic fns');
ok(app.includes('prodRecipe: rn, prodStructs: chain'), 'submit carries recipe');
ok(app.includes("'请先上传商品素材'") && app.includes("'请先选择视频结构'"), 'submit guards');
ok(!app.includes('prodState.struct =') && !app.includes("onChange('prodTypeSel'"), 'no old struct refs');
console.log('v7142-prod', n, 'pass');

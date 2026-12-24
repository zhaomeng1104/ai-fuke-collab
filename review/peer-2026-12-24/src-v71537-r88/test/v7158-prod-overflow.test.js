'use strict';
/* v7.15.8 商品生视频页右栏横向溢出回归（WorkBuddy 真机故障）：
   配方网格 1fr 列默认 min-width:auto，长结构链把卡片撑出面板被截断。
   锁住 minmax(0,1fr) + 子项 min-width:0，防回退。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '../src/renderer/styles.css'), 'utf8');
let n = 0;
function has(sub, m) { n++; assert(css.includes(sub), m + ' missing: ' + sub); }
function hasnt(sub, m) { n++; assert(!css.includes(sub), m + ' should be gone: ' + sub); }

has('.prod-recipe-inline{grid-template-columns:minmax(0,1fr) minmax(0,1fr)', 'recipe inline shrinkable cols');
hasnt('.prod-recipe-inline{grid-template-columns:1fr 1fr', 'old overflow cols gone');
has('.prod-recipe-card{', 'recipe card rule');
has('min-width:0;width:100%;overflow:hidden}', 'recipe card shrink+clip');
has('#prodPanel .r11-grid>*{min-width:0}', 'prod grid children shrink');
has('#prodPanel .grid2{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}', 'prod grid2 shrinkable');
has('#prodPanel .grid2>*{min-width:0}', 'prod grid2 children shrink');
has('#prodPanel .r11-side{min-width:0}', 'right column shrink');
has('#prodPanel .r11-card{min-width:0;overflow-wrap:break-word}', 'right card shrink+wrap');
has('minmax(min(235px,100%),1fr)', 'recipe dialog grid narrow-safe');
has('minmax(min(152px,100%),1fr)', 'struct grid narrow-safe');
has('@media(max-width:1150px){#prodPanel .r11-grid{grid-template-columns:minmax(0,1fr)}}', 'stacked layout shrinkable');
has('.pr-chain{display:block', 'chain rule');
has('white-space:nowrap;overflow:hidden;text-overflow:ellipsis}', 'chain ellipsis kept');
console.log('v7158-prod-overflow: ' + n + ' assertions passed');

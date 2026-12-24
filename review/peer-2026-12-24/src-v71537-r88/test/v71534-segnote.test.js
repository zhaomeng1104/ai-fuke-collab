// v7.15.34 segNote收窄/Mandarin/拼接护栏/segmentPrompts绑定
const assert=require('assert');const fs=require('fs');const path=require('path');
const rev=require('../src/reverse');
const pack=rev.compilePromptPack({info:{duration:20,width:720,height:1280},kd:{prodName:'鹰嘴豆'},shots:[{index:1,start:0,end:5,desc:'中景固定货架托举',dialogue:'香酥脆'},{index:2,start:5,end:10,desc:'户外近景吃豆',dialogue:'好吃'}]});
assert.ok(pack.segments[0].prompt.includes('<Subject 1>'),'Subject锁定');
assert.ok(pack.segments[0].prompt.includes('(S1)[Mandarin] "香酥脆"'),'Mandarin台词');
assert.ok(!pack.segments[0].prompt.includes('接上段'));
const main=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
assert.ok(main.includes('只锁定人物身份与产品外观'),'segNote收窄');
assert.ok(!main.includes('场景、服装、光线与参考图完全一致'),'旧segNote已删');
assert.ok(main.includes('kd.segmentPrompts[i]')&&main.includes('prompt: segPrompt'),'segmentPrompts按段绑定');
const media=fs.readFileSync(path.join(__dirname,'../src/media.js'),'utf8');
assert.ok(media.includes('guardLossless')&&media.includes('durationDev')&&media.includes("'-c','copy'"),'拼接护栏');
assert.strictEqual(JSON.parse(fs.readFileSync(path.join(__dirname,'../package.json'),'utf8')).version,'7.15.37');
console.log('v71534 segnote ok');

const assert=require('assert'),fs=require('fs'),path=require('path');
const html=fs.readFileSync(path.join(__dirname,'../src/renderer/index.html'),'utf8');
const app=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
let n=0;const ok=(c,m)=>{assert.ok(c,m);n++};
// F1: no omni 15s copy anywhere in renderer
ok(!/omni[^<]{0,20}约15秒段/.test(html),'index omni约15残留');
ok(!/omni[^']{0,20}约15秒段/.test(app),'app omni约15残留');
ok(html.includes('线路一 · 沧元 omni ¥1.00/15秒段'),'弹窗顶部15秒段');
ok(html.includes('按参考15秒一段提交（提交参数duration=10；25秒为2段 ¥2.00）'),'角色替换段数说明');
ok(html.includes('沧元 Mini ¥2.90/约15秒段'),'Mini约15保留');
// D1: 8 groups 18 switches
const groups=[...html.matchAll(/data-r11-set="([a-z]+)"/g)].map(m=>m[1]);
assert.deepStrictEqual(groups,['product','person','scene','voice','subtitle','watermark','bgm','dialogue']);n++;
const seg=html.slice(html.indexOf('id="r11Settings"'),html.indexOf('提示词编辑区'));
const switches=(seg.match(/data-val=/g)||[]).length;
assert.strictEqual(switches,18,'开关数='+switches);n++;
ok(html.includes('>对白台词</span>'),'对白台词组名');
ok(app.includes("dialogue: 'keep'")&&app.includes("dialogue: '对白台词'"),'state/label');
ok(app.includes("'bgm', 'dialogue'"),'R11_KEYS顺序');
ok(app.includes('5.完全100%保持@视频1 里的人物对白台词不变'),'提示词保持条款');
ok(html.includes('data-r11-set="dialogue"><button type="button" data-val="keep" class="active">保持不变</button><button type="button" data-val="modify">修改</button>'),'对白按钮原文');
ok(app.includes("s.dialogue === 'modify'")&&app.includes('口播台词修改为')&&app.includes('r11.dialogueNew'),'提示词修改条款原文');
ok(!html.includes('data-r11-set="dialogue"><button type="button" data-val="keep" class="active">保持不变</button><button type="button" data-val="auto">自动匹配</button>'),'对白旧自动匹配按钮残留');
ok(app.includes("'8.完全100%保持@视频1 里的背景音乐"),'条款重编号到8');
ok(app.includes("['person', 'voice'].forEach")&&!app.includes("r11.set.dialogue === 'auto'"),'长视频不隐藏对白修改');
console.log('v71511-f1-d1',n,'项全过 groups=8 switches=18');

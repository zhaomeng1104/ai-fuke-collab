// v7.15.33 反推修复：整视频分析解析/对白对齐/逐段提示词包/时长门禁（0付费mock）
const assert = require('assert');
const fs = require('fs'); const path = require('path');
const rev = require('../src/reverse');
const zzai = require('../src/zzai');

// 100.4秒23镜场景：装箱每段≤15秒≤4镜，段数>1，不再一条塞满
const shots = Array.from({ length: 23 }, (_, i) => ({ index: i + 1, start: +(i * 4.36).toFixed(1), end: +((i + 1) * 4.36).toFixed(1), desc: '货架前人物托举绿罐' + i, dialogue: '' }));
const pack = rev.compilePromptPack({ info: { duration: 100.4, width: 1080, height: 1920 }, kd: { prodName: '高蛋白香酥鹰嘴豆' }, shots });
assert.ok(pack.segments.length >= 6, '23镜拆多段');
for (const seg of pack.segments) {
  assert.ok(seg.duration <= 15 && seg.shotIndexes.length <= 4);
  assert.ok(seg.prompt.includes('高蛋白香酥鹰嘴豆') && seg.prompt.includes('不烧录字幕'), '每段自包含锁定');
}
assert.ok(pack.prompt.includes('100.4秒 9:16 1080×1920'), '首行不粘连');
assert.strictEqual(pack.segments.flatMap(s => s.shotIndexes).length, 23, '镜不丢');

// 快切15秒16镜：每段≤4镜
const fast = Array.from({ length: 16 }, (_, i) => ({ index: i + 1, start: i * 0.94, end: (i + 1) * 0.94, desc: '镜' + i, dialogue: '' }));
const fp = rev.compilePromptPack({ info: { duration: 15.08, width: 768, height: 1376 }, kd: {}, shots: fast });
assert.ok(fp.segments.every(s => s.shotIndexes.length <= 4) && fp.segments.length === 4);

// 整视频JSON解析：人物id展开、缺镜明示
const parsed = rev.parseAnalysis('```json\n{"global":{"style":"混剪"},"characters":[{"id":"P1","desc":"民族服饰女"}],"product":{"desc":"绿罐","labelText":"香酥鹰嘴豆"},"shots":[{"index":1,"shotSize":"中景","camera":"固定","scene":"货架","characters":["P1"],"action":"托举罐","productPos":"中央","screenText":""}],"structure":"钩子1镜","uncertain":[]}\n```',
  [{ index: 1, start: 0, end: 2 }, { index: 2, start: 2, end: 4 }]);
assert.strictEqual(parsed.described, 1); assert.strictEqual(parsed.missing, 1);
assert.ok(parsed.shotData[0].desc.includes('民族服饰女') && parsed.shotData[0].desc.includes('托举罐'));
assert.throws(() => rev.parseAnalysis('不是json', []), /未返回JSON/);
assert.ok(rev.buildAnalysisPrompt(shots.slice(0, 2), { prodName: '鹰嘴豆' }).includes('不许自己增删镜头'));

// 对白对齐：segments与lines两种口径
const dlg = rev.assignDialogue([{ index: 1, start: 0, end: 5, dialogue: '' }, { index: 2, start: 5, end: 10, dialogue: '' }],
  { segments: [{ start: 1, text: '第一句' }, { start: 6, text: '第二句' }] });
assert.strictEqual(dlg.shots[0].dialogue, '第一句'); assert.strictEqual(dlg.shots[1].dialogue, '第二句');
const dlg2 = rev.assignDialogue([{ index: 1, start: 0, end: 90, dialogue: '' }], { lines: '01:05"一分零五秒台词"' });
assert.ok(dlg2.shots[0].dialogue.includes('一分零五秒'));

// 旧提示词时长门禁：100秒23镜裁15秒
const legacy = '一段100.4秒9:16带货短视频。逐镜：\n' + shots.map(s => '分镜 ' + s.index + ' · ' + s.start + 's–' + s.end + 's：描述').join('\n') + '\n保持上述分镜顺序';
const cropped = rev.cropPromptForDuration(legacy, 15);
assert.ok(cropped.cropped && cropped.kept < 23 && cropped.dropped > 0 && cropped.prompt.includes('一段15秒'));

// zzai整视频mock：video_url+fps、enable_thinking先试、400去掉重试
(async () => {
  const bodies = [];
  const tmp = path.join(__dirname, 'rev-mock.mp4'); fs.writeFileSync(tmp, 'x');
  const r = await zzai.analyzeVideoWhole('https://x', 'sk-test', tmp, '分析', {
    videoUrl: 'https://x/v.mp4',
    postJson: async (b) => { bodies.push(b); if (b.enable_thinking === false) { const e = new Error('bad'); e.status = 400; throw e; }
      return { choices: [{ message: { content: '{"shots":[]}' } }], usage: { total_tokens: 10 } }; },
  });
  fs.unlinkSync(tmp);
  assert.strictEqual(bodies.length, 2);
  assert.strictEqual(bodies[0].messages[0].content[0].type, 'video_url');
  assert.strictEqual(bodies[0].messages[0].content[0].fps, 2);
  assert.ok(r.content.includes('shots'));
  // 接线
  const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  assert.ok(main.includes('analyzeVideoWhole') && main.includes('assignDialogue') && main.includes('compilePromptPack'));
  const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  assert.ok(app.includes('revSegs') && app.includes('逐段生成'));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version, '7.15.37');
  console.log('v71533 reverse ok');
})().catch((e) => { console.error(e); process.exit(1); });
// 补校准：字段对齐/换商品覆盖/对白切点边界/保留按钮
const _p = rev.parseAnalysis(JSON.stringify({shots:[{index:2,action:'第二镜'},{index:99,action:'越界'},{index:1,action:'第一镜'}]}),[{index:1,start:0,end:2},{index:2,start:2,end:4}]);
assert.ok(_p.shotData[0].desc.includes('第一镜') && _p.shotData[1].desc.includes('第二镜'));
const _pack = rev.compilePromptPack({info:{duration:10,width:720,height:1280},kd:{prodName:'新商品'},analysis:{product:{desc:'旧罐',labelText:'旧品牌'}},shots:[{index:1,start:0,end:5,desc:'托举',dialogue:''}]});
assert.ok(_pack.segments[0].prompt.includes('新商品') && !_pack.segments[0].prompt.includes('旧品牌'));
const _d = rev.assignDialogue([{index:1,start:0,end:5,dialogue:''},{index:2,start:5,end:10,dialogue:''}],{segments:[{start:5,text:'切点句'}]});
assert.strictEqual(_d.shots[1].dialogue, '切点句');
assert.ok(fs.readFileSync(path.join(__dirname,'../src/renderer/index.html'),'utf8').includes('id="revRegenBtn"'));
console.log('v71533 calibration ok');

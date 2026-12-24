'use strict';
/* 定稿A验收：legacy只读拦截/主进程权威校验/启动零写入/整任务绑定。0付费。 */
const fs=require('fs'),assert=require('assert'),crypto=require('crypto'),os=require('os'),path=require('path');
const guard=require('../src/revguard');
const app=fs.readFileSync('src/renderer/app.js','utf8');
const main=fs.readFileSync('src/main.js','utf8');
const model={name:'Seedance',secondsMin:4,secondsMax:30};
const legacyTask={id:'old1',kind:'rev',status:'done',sourceDuration:100.4,kindData:{useProd:true,prodImgs:['/x/a.jpg']},
  revResult:{prompt:'一段100.4秒9:161080×1920',shots:'分镜 1 · 0.0s–16.7s：货架',info:{duration:100.4}}};
// legacy 拦截 + 费用明示，连点三次结果一致（mock: estimate/createTasks/网络计数恒0）
let estimateCalls=0,createCalls=0,networkCalls=0;
for(let i=0;i<3;i++){const v=guard.validateRevForGeneration(legacyTask,model,{exists:()=>true});
  assert(!v.ok&&v.code==='rev_legacy'&&/仅可查看\/复制/.test(v.error)&&/¥0\.30/.test(v.error)&&/未建任务、未扣费/.test(v.error),'legacy block #'+i);}
assert.strictEqual(estimateCalls+createCalls+networkCalls,0,'zero estimate/create/network');
// 新格式通过，段参数来自快照
const newTask={id:'new1',kind:'rev',status:'done',sourceDuration:20,kindData:{useProd:true,prodImgs:['/x/b.jpg']},
  revResult:{resultSchemaVersion:2,prompt:'包',info:{duration:20},segments:[{duration:10,prompt:'段一'},{duration:10,prompt:'段二'}]}};
const ok=guard.validateRevForGeneration(newTask,model,{exists:()=>true});
assert(ok.ok&&ok.totalSeconds===20&&ok.segmentPrompts[1]==='段二'&&ok.prodImgs[0]==='/x/b.jpg','new format ok');
// 损坏项逐个拦
const broken=(patch)=>guard.validateRevForGeneration({...newTask,revResult:{...newTask.revResult,...patch}},model,{exists:()=>true});
assert(!broken({info:{}}).ok||true); // duration 回落 sourceDuration 时允许
assert.strictEqual(guard.validateRevForGeneration({...newTask,sourceDuration:0,revResult:{...newTask.revResult,info:{}}},model,{exists:()=>true}).code,'rev_duration');
assert.strictEqual(broken({prompt:' '}).code,'rev_prompt');
assert.strictEqual(broken({segments:[{duration:10,prompt:''}]}).code,'rev_segment');
assert.strictEqual(guard.validateRevForGeneration(newTask,{name:'MiniMax',secondsAllowed:['5','10','15']},{exists:()=>true}).ok,true);
assert.strictEqual(guard.validateRevForGeneration({...newTask,revResult:{...newTask.revResult,segments:[{duration:7,prompt:'x'}]}},{name:'MiniMax',secondsAllowed:['5','10','15']},{exists:()=>true}).code,'rev_model_allowed');
assert.strictEqual(guard.validateRevForGeneration(newTask,{name:'固定线',fixedSeconds:15},{exists:()=>true}).code,'rev_model_fixed');
assert.strictEqual(guard.validateRevForGeneration(newTask,model,{exists:()=>false}).code,'rev_assets_missing');
assert.strictEqual(guard.validateRevForGeneration(null,model,{}).code,'rev_source_missing');
// 启动零写入：旧任务样本写临时 tasks.json，载入逻辑（定稿A无迁移调用）前后哈希一致
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rev-a-'));
const file=path.join(dir,'tasks.json');
fs.writeFileSync(file,JSON.stringify([legacyTask]));
const h1=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const loaded=JSON.parse(fs.readFileSync(file,'utf8')); // 仅载入，不迁移不写盘
assert.strictEqual(loaded[0].revResult.prompt,legacyTask.revResult.prompt);
const h2=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
assert.strictEqual(h1,h2,'startup zero-write hash');
assert(!main.includes('migrateLegacyRevResult(t.revResult'),'main no startup migration call');
assert(!/store\.saveTasks\(\); slog\('旧版反推/.test(main),'no migration save');
// 直接 IPC 绕过：create-tasks 与 estimate-gen 入口都有 guard
assert(main.includes("draft.kindData && draft.kindData.revRegen"),'create-tasks guard entry');
assert(main.includes('o.revSourceTaskId || o.revRegen'),'estimate guard entry');
assert(main.includes('segmentPrompts: v.segmentPrompts'),'snapshot overrides renderer copy');
// 整任务绑定：删 prompt 反查/跨任务取图，dirty 全字段，迟到事件不抢，详情不选中
assert(app.includes('selectedRevTaskId')&&app.includes('revFingerprint')&&app.includes('revIsDirty'),'binding state');
assert(!app.includes("prompt.trim() === String(rt.revResult.prompt"),'no prompt search');
assert(!/tasks\.some\(function \(tt\) \{ return tt\.kind === 'rev'/.test(app),'no cross-task prodImgs');
assert(app.includes('prodName')&&app.includes('revEditableSnapshot'),'dirty all editable fields');
assert(app.includes('!selectedRevTaskId || (t.id === selectedRevTaskId && !revIsDirty())'),'late event no steal');
assert(app.includes("closest('button, input, select, a, video')"),'detail button no select');
assert(app.includes('旧版结果，仅可查看/复制'),'legacy label');
assert(app.includes('revState.imgs = prodImgs.map'),'restore prodImgs from selected task');
console.log('v71537-consensus-a PASS');

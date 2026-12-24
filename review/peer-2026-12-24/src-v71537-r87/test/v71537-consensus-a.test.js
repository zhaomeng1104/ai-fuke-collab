'use strict';
/* 定稿A行为级验收（DSH R-my1q0a0s-164c11 后重写）：
   mock 计数可递增并实际调用 main 同一守卫函数 guardRevIpc；
   启动零写入走真实 Store 载入路径；快照竞态用 rev-binding 同一实现模拟。
   依赖文件：src/revguard.js、src/renderer/rev-binding.js、src/store.js。
   0付费。 */
const fs = require('fs'), assert = require('assert'), crypto = require('crypto'),
  os = require('os'), path = require('path');
const guard = require('../src/revguard');
const RB = require('../src/renderer/rev-binding');
const { Store } = require('../src/store');
const model = { name: 'Seedance', secondsMin: 4, secondsMax: 30 };
const legacyTask = { id: 'old1', kind: 'rev', status: 'done', sourceDuration: 100.4,
  kindData: { useProd: true, prodImgs: ['/x/a.jpg'] },
  revResult: { prompt: '一段100.4秒', shots: '分镜 1 · 0.0s–16.7s：货架', info: { duration: 100.4 } } };
const newTask = { id: 'new1', kind: 'rev', status: 'done', sourceDuration: 20,
  kindData: { useProd: true, prodImgs: ['/x/b.jpg', '/x/c.jpg'] },
  revResult: { resultSchemaVersion: 2, prompt: '包', analyzedAt: 't1', info: { duration: 20 },
    segments: [{ duration: 10, prompt: '段一' }, { duration: 10, prompt: '段二' }] } };

/* 1. legacy 连点3次 + 直接IPC：estimate/create/network 计数真递增通道，恒0 */
let estimateCalls = 0, createCalls = 0, networkCalls = 0;
const mockEstimate = () => { estimateCalls++; networkCalls++; return { ok: true, cost: 1 }; };
const mockCreate = () => { createCalls++; networkCalls++; return { ok: true }; };
for (let i = 0; i < 3; i++) {
  const r1 = guard.guardRevIpc([legacyTask], 'old1', model, () => true, mockEstimate);
  const r2 = guard.guardRevIpc([legacyTask], 'old1', model, () => true, mockCreate);
  assert(!r1.ok && r1.code === 'rev_legacy' && /仅可查看\/复制/.test(r1.error) && /¥0\.30/.test(r1.error), 'legacy estimate block #' + i);
  assert(!r2.ok && r2.code === 'rev_legacy', 'legacy create block #' + i);
}
/* 绕过UI伪造 id / 无来源 */
assert.strictEqual(guard.guardRevIpc([legacyTask], 'forged', model, () => true, mockCreate).code, 'rev_source_missing');
assert.strictEqual(estimateCalls, 0); assert.strictEqual(createCalls, 0); assert.strictEqual(networkCalls, 0);
/* 新格式放行且计数递增，段参数来自快照 */
const okR = guard.guardRevIpc([newTask], 'new1', model, () => true, (v) => { createCalls++; return v; });
assert(okR.ok && okR.totalSeconds === 20 && okR.segmentPrompts[1] === '段二');
assert.strictEqual(createCalls, 1, 'proceed actually called for valid task');

/* 2. 商品图逐一校验：部分缺失拦、空图+useProd拦、useProd=false不拦 */
assert.strictEqual(guard.validateRevForGeneration(newTask, model, { exists: (p) => p === '/x/b.jpg' }).code, 'rev_assets_missing', 'partial missing blocks');
assert(/缺失 1\/2/.test(guard.validateRevForGeneration(newTask, model, { exists: (p) => p === '/x/b.jpg' }).error));
const emptyImg = { ...newTask, kindData: { useProd: true, prodImgs: [] } };
assert.strictEqual(guard.validateRevForGeneration(emptyImg, model, { exists: () => true }).code, 'rev_assets_missing', 'empty+useProd blocks');
const noProd = { ...newTask, kindData: { useProd: false, prodImgs: [] } };
assert(guard.validateRevForGeneration(noProd, model, { exists: () => false }).ok, 'useProd=false passes');

/* 3. 损坏项逐个拦（无 ||true） */
const broken = (patch, extra) => guard.validateRevForGeneration(
  { ...newTask, ...(extra || {}), revResult: { ...newTask.revResult, ...patch } }, model, { exists: () => true });
assert.strictEqual(broken({ info: {} }, { sourceDuration: 0 }).code, 'rev_duration');
assert.strictEqual(broken({ prompt: ' ' }).code, 'rev_prompt');
assert.strictEqual(broken({ segments: [{ duration: 10, prompt: '' }] }).code, 'rev_segment');
assert.strictEqual(broken({ segments: [{ duration: 7, prompt: 'x' }] }).code, 'rev_duration_deviation');
assert.strictEqual(guard.validateRevForGeneration(
  { ...newTask, revResult: { ...newTask.revResult, segments: [{ duration: 7, prompt: 'x' }] } },
  { name: 'MiniMax', secondsAllowed: ['5', '10', '15'] }, { exists: () => true }).code, 'rev_model_allowed');
assert.strictEqual(guard.validateRevForGeneration(newTask, { name: '固定线', fixedSeconds: 15 }, { exists: () => true }).code, 'rev_model_fixed');

/* 4. useProd 按保存值恢复 */
assert.strictEqual(RB.resolveUseProd({ useProd: false }, ['/x/a.jpg']), false, 'false+imgs stays false');
assert.strictEqual(RB.resolveUseProd({ useProd: true }, []), true);
assert.strictEqual(RB.resolveUseProd({}, ['/x/a.jpg']), true, 'missing field infers');
assert.strictEqual(RB.resolveUseProd({}, []), false);

/* 5. 不可变快照竞态：await 间切换/任务更新 → snapshotCurrent false */
let state = { selectedRevTaskId: 'new1', selectedRevTaskVersion: 1, selectedRevSnapshot: null };
state.selectedRevSnapshot = RB.makeSnapshot(newTask, 1);
const snap = state.selectedRevSnapshot;
assert(Object.isFrozen(snap));
assert(RB.snapshotCurrent(snap, state, [newTask]), 'current before switch');
/* 模拟 await 期间用户切卡：version++ 且 snapshot 换新 */
state = { selectedRevTaskId: 'old1', selectedRevTaskVersion: 2, selectedRevSnapshot: RB.makeSnapshot(legacyTask, 2) };
assert(!RB.snapshotCurrent(snap, state, [newTask, legacyTask]), 'switch during await aborts');
/* 任务内容被迟到事件更新（指纹变化） */
const state2 = { selectedRevTaskId: 'new1', selectedRevTaskVersion: 1, selectedRevSnapshot: snap };
const mutated = { ...newTask, revResult: { ...newTask.revResult, analyzedAt: 't2', prompt: '包改' } };
assert(!RB.snapshotCurrent(snap, state2, [mutated]), 'fingerprint change aborts');
assert(!RB.snapshotCurrent(snap, state2, []), 'task gone aborts');

/* 6. dirty 快照含视频字段：换视频即 dirty */
const base = { prompt: 'p', useProd: true, imgs: ['/x/b.jpg'], video: '/v/old.mp4',
  videoName: 'old.mp4', duration: 20, sourceDuration: 20, sizeMB: 10 };
const loaded = RB.editableSnapshot(base);
assert.strictEqual(RB.editableSnapshot({ ...base }), loaded);
assert.notStrictEqual(RB.editableSnapshot({ ...base, video: '/v/new.mp4' }), loaded, 'new video dirty');
assert.notStrictEqual(RB.editableSnapshot({ ...base, duration: 30 }), loaded, 'duration dirty');
assert.notStrictEqual(RB.editableSnapshot({ ...base, sizeMB: 11 }), loaded, 'sizeMB dirty');

/* 7. 真实启动零写入：Store 实际载入含 legacy 任务的 userData，tasks.json 哈希不变 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rev-store-'));
const tasksFile = path.join(dir, 'tasks.json');
fs.writeFileSync(tasksFile, JSON.stringify([legacyTask, newTask]));
const h1 = crypto.createHash('sha256').update(fs.readFileSync(tasksFile)).digest('hex');
const store = new Store(dir, dir);
assert.strictEqual(store.tasks.length, 2, 'store loaded tasks');
assert.strictEqual(store.tasks[0].revResult.prompt, legacyTask.revResult.prompt, 'legacy untouched in memory');
assert(!store.tasks[0].revResult.segments, 'no migration segments added');
const h2 = crypto.createHash('sha256').update(fs.readFileSync(tasksFile)).digest('hex');
assert.strictEqual(h1, h2, 'startup zero-write tasks.json hash');
fs.rmSync(dir, { recursive: true, force: true });

console.log('v71537-consensus-a PASS');

/* 8. WorkBuddy: 实际请求校验（空prompt/任意duration/任意refImages） */
const draftBase = { duration: 10, refImages: [{ path: '/evil/x.jpg' }],
  kindData: { revRegen: true, revSourceTaskId: 'new1', prompt: '改过提示词' } };
const reqOk = guard.validateRevRequest([newTask], draftBase, model, () => true);
assert(reqOk.ok && reqOk.refImages.length === 2 && reqOk.refImages[0].path === '/x/b.jpg', 'refImages forced to snapshot');
assert.strictEqual(guard.validateRevRequest([newTask],
  { ...draftBase, kindData: { ...draftBase.kindData, prompt: ' ' } }, model, () => true).code, 'rev_request_prompt');
assert.strictEqual(guard.validateRevRequest([newTask],
  { ...draftBase, duration: 999 }, model, () => true).code, 'rev_request_duration');
assert.strictEqual(guard.validateRevRequest([newTask],
  { ...draftBase, duration: 0 }, model, () => true).code, 'rev_request_duration');
/* 逐段请求以快照覆盖 duration/段参数 */
const reqSeg = guard.validateRevRequest([newTask],
  { duration: 999, kindData: { revRegen: true, revSourceTaskId: 'new1', prompt: '包', segmentPrompts: ['伪造'] } }, model, () => true);
assert(reqSeg.ok && reqSeg.duration === 20 && reqSeg.segmentPrompts[0] === '段一', 'segment snapshot override');

/* 9. WorkBuddy: 执行前复检（来源删除/legacy已创建任务） */
const regenTask = { id: 'g1', kind: 'gen', duration: 20, modelKey: 'x',
  kindData: { revRegen: true, revSourceTaskId: 'new1', prompt: '包', segmentPrompts: ['段一', '段二'] } };
assert(guard.guardRevStart([newTask, regenTask], regenTask, model, () => true).ok, 'start ok when source valid');
assert.strictEqual(guard.guardRevStart([regenTask], regenTask, model, () => true).code, 'rev_source_missing', 'source deleted blocks start');
const legacyRegen = { ...regenTask, kindData: { ...regenTask.kindData, revSourceTaskId: 'old1' } };
assert.strictEqual(guard.guardRevStart([legacyTask, legacyRegen], legacyRegen, model, () => true).code, 'rev_legacy', 'legacy regen blocks start');
assert(guard.guardRevStart([], { id: 'x', kind: 'gen', kindData: {} }, model, () => true).skipped, 'non-rev task skipped');

/* 10. WorkBuddy: schema 收紧 + 段总和偏差 */
const schema1 = { ...newTask, revResult: { ...newTask.revResult, resultSchemaVersion: 1 } };
assert.strictEqual(guard.validateRevForGeneration(schema1, model, { exists: () => true }).code, 'rev_legacy', 'declared v1 with segments blocked');
const shortTotal = { ...newTask, sourceDuration: 100.4,
  revResult: { ...newTask.revResult, info: { duration: 100.4 } } };
assert.strictEqual(guard.validateRevForGeneration(shortTotal, model, { exists: () => true }).code, 'rev_duration_deviation', '20 vs 100.4 blocked');
const nearTotal = { ...newTask, sourceDuration: 21.4, revResult: { ...newTask.revResult, info: { duration: 21.4 } } };
const nearV = guard.validateRevForGeneration(nearTotal, model, { exists: () => true });
assert(nearV.ok && nearV.deviationSeconds === 1.4, 'deviation 1.4 within tolerance disclosed');
const segMismatch = { ...newTask, revResult: { ...newTask.revResult, segmentSeconds: [10, 9] } };
assert.strictEqual(guard.validateRevForGeneration(segMismatch, model, { exists: () => true }).code, 'rev_segment_mismatch');

/* 11. dirty 含 struct/shots/lines */
assert.notStrictEqual(RB.editableSnapshot({ ...base, struct: '改' }), RB.editableSnapshot({ ...base, struct: '' }), 'struct dirty');
assert.notStrictEqual(RB.editableSnapshot({ ...base, lines: '改' }), RB.editableSnapshot({ ...base, lines: '' }), 'lines dirty');
console.log('v71537-consensus-a workbuddy-items PASS');

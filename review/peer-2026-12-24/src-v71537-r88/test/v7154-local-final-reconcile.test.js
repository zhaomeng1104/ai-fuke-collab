'use strict';
/* v7.15.4 卡死未响应+对账：成片已在输出目录但 outputPath 未落、状态
   waiting 时，重启/拉取先按任务 id 后缀认领本机成片直接 done，
   不联网不重提；联网状态查询硬超时；probe 卡住限时不堵。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cangyuan = require('../src/cangyuan');
const zzai = require('../src/zzai');
const media = require('../src/media');
const { Pipeline, findLocalFinal, adoptLocalFinal, probeVideoWithTimeout } = require('../src/pipeline');

const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
assert(main.includes('adoptLocalFinal(t, store, { listingCache })'), '重启扫描认领本机成片');
assert(main.includes("return { ok: true, started: true };"), 'start-task 立即返回不 await 整条');
assert(main.includes('await fs.promises.copyFile(t.outputPath, r.filePath)'), '下载异步拷贝不堵主进程');
assert(!main.includes('fs.copyFileSync(t.outputPath'), '下载不再同步拷贝');
assert(main.includes('err.reconcileTimeout'), '对账超时回 waiting 不标失败');

let fetchCalls = 0;
let submitCalls = 0;
cangyuan.fetchSegmentStatus = async () => { fetchCalls++; throw new Error('本机认领不应联网查状态'); };
cangyuan.submitSegment = async () => { submitCalls++; throw new Error('绝不能重提'); };
zzai.downloadFile = async () => { throw new Error('本机认领不应下载'); };
zzai.uploadFile = async () => { throw new Error('本机认领不应上传'); };
media.probeVideo = async () => ({ duration: 31.5, width: 720, height: 1280, fps: 30, hasAudio: true });
media.ffmpegExists = async () => true;

function makeStore(dir, over) {
  const store = {
    tasksDir: path.join(dir, 'tasks'),
    outputDir: path.join(dir, 'out'),
    settings: {},
    getProviderKey: () => '', // 没 key 也应能认领本机成片
    saveTasksStrict: () => {},
    saveTasks: () => {},
    ensureOutputDir: () => ({ ok: true, dir: path.join(dir, 'out'), fellBack: false }),
    ...(over || {}),
  };
  fs.mkdirSync(store.outputDir, { recursive: true });
  fs.mkdirSync(store.tasksDir, { recursive: true });
  return store;
}
function makeTask(over) {
  return {
    id: 'tabc123xyz789', kind: 'r11', name: '63_#劳保鞋', modelKey: 'cangyuan-muse2',
    status: 'waiting', ratio: '9:16', quality: '720p', sourceDuration: 30, effDuration: 30,
    segments: [30], confirmed: false, files: {}, segmentFiles: {},
    segmentTaskIds: { u01: 'task_remote_1' }, segmentRequestIds: {}, segmentSpent: {},
    attemptLedger: { u01: { slot: 'u01', state: 'submitted', remoteTaskId: 'task_remote_1', history: [] } },
    outputPath: '', needsRedo: [], ...(over || {}),
  };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-localfinal-'));
  const store = makeStore(dir);
  // 用户实测形状：成片在输出目录，名字带 # 与任务 id 后6位，outputPath 为空
  const finalPath = path.join(store.outputDir, '63_#劳保鞋_xyz789.mp4');
  fs.writeFileSync(finalPath, 'fake-mp4-content');

  // 1) findLocalFinal 按后缀找到（名字与 task.name 不完全一致也能找）
  let task = makeTask({ name: '改过名的任务' });
  let found = await findLocalFinal(task, store);
  assert.strictEqual(found.finalPath, finalPath);
  assert.strictEqual(found.duration, 31.5);

  // 2) 重启对账入口：没 key、不联网，直接 done 并落 outputPath
  task = makeTask();
  let pipe = new Pipeline(store, () => {});
  let r = await pipe.reconcileExternalReplication(task);
  assert.strictEqual(r.state, 'done');
  assert.strictEqual(r.local, true);
  assert.strictEqual(task.outputPath, finalPath);
  assert.strictEqual(task.finalDuration, 31.5);
  assert.strictEqual(fetchCalls, 0, '认领不联网');
  assert.strictEqual(submitCalls, 0, '认领不重提');

  // 3) 点拉取（runExternalReplication）：同样先认领，不查状态不提交
  task = makeTask();
  r = await new Pipeline(store, () => {}).runExternalReplication(task);
  assert.strictEqual(r.state, 'done');
  assert.strictEqual(r.local, true);
  assert.strictEqual(fetchCalls, 0);
  assert.strictEqual(submitCalls, 0);

  // 4) redo/needsRedo 不认领旧成片（用户明确要重做）
  assert.strictEqual(await adoptLocalFinal(makeTask({ status: 'redo' }), store), null);
  assert.strictEqual(await adoptLocalFinal(makeTask({ needsRedo: ['u01'] }), store), null);

  // 4b) 证据门：没跑过/改计划重置后同后缀旧成片不认领；改参数后旧片作废；
  //     段文件只剩一部分（删段重做）不认领旧装配
  assert.strictEqual(await adoptLocalFinal(makeTask({ segmentTaskIds: {}, attemptLedger: {} }), store), null, '无运行证据不认领');
  assert.strictEqual(await adoptLocalFinal(makeTask({ paramsChangedAt: Date.now() + 1000 }), store), null, '改参数后旧片不认领');
  assert.strictEqual(await adoptLocalFinal(makeTask({
    segments: [15, 15], segmentFiles: { u02: path.join(dir, 'u02.mp4') },
  }), store), null, '段文件不全不认领旧装配');

  // 5) 段文件不误认成片：只有 u01_<...后6位>.mp4 时不认领
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-localfinal2-'));
  const store2 = makeStore(dir2);
  const segDir = path.join(dir2, 'segs');
  fs.mkdirSync(segDir, { recursive: true });
  const segFile = path.join(segDir, 'u01_remote_xyz789.mp4');
  fs.writeFileSync(segFile, 'seg');
  task = makeTask({ segmentFiles: { u01: segFile } });
  assert.strictEqual(await findLocalFinal(task, store2), null, '段文件不是成片');

  // 6) probe 卡住：限时返回 null，总耗时有界，不堵调用方
  const realProbe = media.probeVideo;
  media.probeVideo = () => new Promise(() => {}); // 永不返回
  const t0 = Date.now();
  assert.strictEqual(await probeVideoWithTimeout(finalPath, 60), null);
  assert.ok(Date.now() - t0 < 2000, 'probe 超时有界');
  assert.strictEqual(await findLocalFinal(makeTask(), store, { probeMs: 60 }), null, 'probe 卡住不误标 done 也不挂死');
  media.probeVideo = realProbe;

  // 7) 联网状态查询卡住：硬超时抛 reconcileTimeout，任务号保留、不重提
  cangyuan.fetchSegmentStatus = () => new Promise(() => {});
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-localfinal3-'));
  const store3 = makeStore(dir3, { getProviderKey: () => 'sk-test' });
  task = makeTask();
  const t1 = Date.now();
  await assert.rejects(
    () => new Pipeline(store3, () => {}).reconcileExternalReplication(task, { statusTimeoutMs: 80 }),
    (e) => e.reconcileTimeout === true && /超时/.test(e.message));
  assert.ok(Date.now() - t1 < 3000, '状态查询超时有界');
  assert.strictEqual(task.segmentTaskIds.u01, 'task_remote_1', '超时保留任务号可再拉取');
  assert.strictEqual(submitCalls, 0);

  console.log('v7154 local-final reconcile ok');
})().catch((e) => { console.error(e); process.exit(1); });

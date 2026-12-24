'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cangyuan = require('../src/cangyuan');
const manxiaobai = require('../src/manxiaobai');
const zzai = require('../src/zzai');
const media = require('../src/media');
const { Pipeline } = require('../src/pipeline');

const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
assert(main.includes('reconcileExternalTasksOnStartup'), 'startup reconcile wired');
assert(main.includes('c.hasRemoteTask'), 'publicTask hasRemoteTask');
assert(app.includes('拉取成片'), 'renderer pull label');
assert(app.includes('已有平台任务号，点拉取成片对账下载，不重复提交'), 'renderer pull note');

// 成片地址字段兼容：result_url / content 嵌套不能再误报“没返回地址”
assert.strictEqual(cangyuan.parsePoll({ status: 'SUCCESS', data: { result_url: 'https://x/a.mp4' } }).url, 'https://x/a.mp4');
assert.strictEqual(cangyuan.parsePoll({ status: 'completed', data: { content: [{ video_url: 'https://x/b.mp4' }] } }).url, 'https://x/b.mp4');
assert.strictEqual(manxiaobai.parsePoll({ status: 'completed', output: { download_url: 'https://x/c.mp4' } }).url, 'https://x/c.mp4');

let fetchImpl = async () => ({ status: 'completed', result_url: 'https://cdn.example/out.mp4', progress: 100 });
let submitCalls = 0;
let downloadCalls = 0;
let uploadCalls = 0;
cangyuan.fetchSegmentStatus = async (key, taskId, opts) => {
  const data = await fetchImpl(taskId);
  const p = cangyuan.parsePoll(data);
  return { ...p, taskId, done: ['completed', 'success'].includes(p.status), failed: ['failed', 'failure'].includes(p.status), cost: opts && opts.cost };
};
cangyuan.submitSegment = async () => { submitCalls++; throw new Error('对账绝不能提交'); };
zzai.downloadFile = async (url, dest) => { downloadCalls++; fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, 'fake-mp4'); return 8; };
zzai.uploadFile = async () => { uploadCalls++; throw new Error('拉取绝不能上传参考素材'); };
media.probeVideo = async () => ({ duration: 16, width: 720, height: 1280, fps: 30, hasAudio: true });
media.ffmpegExists = async () => true;

function makePipe(dir) {
  const store = {
    tasksDir: path.join(dir, 'tasks'),
    outputDir: path.join(dir, 'out'),
    settings: {}, // 无 zzai key：拉取不应要求上传 key
    getProviderKey: () => 'sk-test-provider',
    saveTasksStrict: () => {},
    saveTasks: () => {},
    ensureOutputDir: () => ({ ok: true, dir: path.join(dir, 'out'), fellBack: false }),
  };
  fs.mkdirSync(store.outputDir, { recursive: true });
  const pipe = new Pipeline(store, () => {});
  pipe.trimAndAssemble = async (task, takes) => {
    const finalPath = path.join(store.outputDir, task.id + '-final.mp4');
    fs.copyFileSync(takes[0], finalPath);
    return { finalPath, duration: 15, fellBack: false };
  };
  return pipe;
}
function makeTask(over) {
  return {
    id: 'task-reconcile-1', kind: 'r11', name: '复刻', modelKey: 'cangyuan-muse2',
    model: '沧元 Muse Video 2.0 30秒直出主力', status: 'waiting', ratio: '9:16', quality: '720p',
    sourceDuration: 15, effDuration: 15, segments: [15], confirmed: false, files: {},
    segmentFiles: {}, segmentTaskIds: { u01: 'task_remote_1' }, segmentRequestIds: {}, segmentSpent: {},
    attemptLedger: { u01: { slot: 'u01', attempt: 1, idempotencyKey: 'k1', fingerprint: 'old-params', provider: 'cangyuan', modelKey: 'cangyuan-muse2', state: 'submitted', remoteTaskId: 'task_remote_1', history: [] } },
    outputPath: '', ...(over || {}),
  };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-reconcile-'));

  // 1) 已完成：凭任务号直接下载+装配，不提交、不上传、不要求 zzai key/原视频
  fetchImpl = async () => ({ status: 'completed', data: { result_url: 'https://cdn.example/out.mp4', progress: 100 } });
  let pipe = makePipe(dir);
  let task = makeTask();
  let r = await pipe.reconcileExternalReplication(task);
  assert.strictEqual(r.state, 'done');
  assert.ok(fs.existsSync(r.finalPath), 'final exists');
  assert.strictEqual(task.outputPath, r.finalPath);
  assert.strictEqual(task.attemptLedger.u01.state, 'succeeded');
  assert.strictEqual(submitCalls, 0, 'no resubmit');
  assert.strictEqual(uploadCalls, 0, 'no upload');
  assert.strictEqual(downloadCalls, 1);

  // 2) 生成中：只报 pending/progress，不下载不提交，台账转 polling
  fetchImpl = async () => ({ status: 'in_progress', progress: 78 });
  pipe = makePipe(dir);
  task = makeTask({ id: 'task-reconcile-2' });
  r = await pipe.reconcileExternalReplication(task);
  assert.strictEqual(r.state, 'pending');
  assert.strictEqual(r.pending[0].progress, 78);
  assert.strictEqual(task.attemptLedger.u01.state, 'polling');
  assert.strictEqual(downloadCalls, 1, 'pending no download');
  assert.strictEqual(submitCalls, 0);

  // 3) 终态失败：清旧任务号，标 terminal_failed，等用户重试才新提交
  fetchImpl = async () => ({ status: 'failed', error: { message: 'boom' } });
  pipe = makePipe(dir);
  task = makeTask({ id: 'task-reconcile-3' });
  r = await pipe.reconcileExternalReplication(task);
  assert.strictEqual(r.state, 'failed');
  assert.strictEqual(task.segmentTaskIds.u01, undefined);
  assert.strictEqual(task.attemptLedger.u01.state, 'terminal_failed');
  assert.strictEqual(submitCalls, 0);

  // 4) 缺一段任务号：已完成段先拉回，缺失段绝不自动提交
  fetchImpl = async () => ({ status: 'completed', video_url: 'https://cdn.example/out.mp4' });
  pipe = makePipe(dir);
  task = makeTask({ id: 'task-reconcile-4', segments: [15, 15], sourceDuration: 30, effDuration: 30 });
  r = await pipe.reconcileExternalReplication(task);
  assert.strictEqual(r.state, 'incomplete');
  assert.strictEqual(r.missing.length, 1);
  assert.ok(task.segmentFiles.u01 && fs.existsSync(task.segmentFiles.u01), 'done seg pulled');
  assert.strictEqual(submitCalls, 0, 'missing seg not auto-submitted');

  // 5) 手动点拉取：先对账 pending，再等同一条远程任务出片；仍不上传/不提交
  fetchImpl = async () => ({ status: 'in_progress', progress: 90 });
  cangyuan.pollSegment = async () => ({ url: 'https://cdn.example/out2.mp4', cost: 0.9 });
  pipe = makePipe(dir);
  task = makeTask({ id: 'task-reconcile-5' });
  r = await pipe.runExternalReplication(task);
  assert.strictEqual(r.state, 'done');
  assert.ok(fs.existsSync(r.finalPath));
  assert.strictEqual(submitCalls, 0);
  assert.strictEqual(uploadCalls, 0);

  // 6) 漫小白单次对账：request_id 先换 remote_id，完成无 URL 时走鉴权下载标记
  const mx = await manxiaobai.fetchSegmentStatus('sk-x', '123e4567-e89b-12d3-a456-426614174000', {
    getJson: async (p) => p.includes('/requests/')
      ? { data: { remote_id: 'remote-1' } }
      : { status: 'completed', progress: 100 },
  });
  assert.strictEqual(mx.done, true);
  assert.strictEqual(mx.remoteId, 'remote-1');
  assert.strictEqual(mx.needsAuthDownload, true);

  console.log('v7153 reconcile-pull ok');
})().catch((e) => { console.error(e); process.exit(1); });

/** v7.14.1 幂等键+任务状态机专项（结合 GitHub 幂等/队列经验）：
 * 先落意图后提交、同尝试同键、终态/被拒新尝试新键、结果未知拦截对账、
 * 指纹变化不静默清号、漫小白服务端幂等同键重发、tasks.json 原子落盘
 * + .bak 恢复、建任务生产者去重、运行中/已完成不重复启动。
 * 纯本地 mock，不付费、不发真实请求。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jobState = require('../src/job-state');
const { Store, readJson, writeJson } = require('../src/store');
const zzai = require('../src/zzai');
const { Pipeline, shouldAutoRetrySegment } = require('../src/pipeline');
const backoff = require('../src/backoff');
const cy = require('../src/cangyuan');
const mx = require('../src/manxiaobai');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
const meta = (over) => Object.assign({
  provider: 'zzai', modelKey: 'wan-3.0', seconds: 15, serverIdempotent: false,
  fingerprintPayload: { provider: 'zzai', modelKey: 'wan-3.0', seconds: 15, prompt: 'p' },
}, over || {});

(async () => {
  await ok('指纹稳定：键序不同同一指纹，参数变指纹变', () => {
    assert.strictEqual(
      jobState.fingerprint({ a: 1, b: { c: 2, d: [1, 2] } }),
      jobState.fingerprint({ b: { d: [1, 2], c: 2 }, a: 1 }));
    assert.notStrictEqual(
      jobState.fingerprint({ prompt: 'a' }), jobState.fingerprint({ prompt: 'b' }));
  });

  await ok('先落意图后提交：save 时台账已是 submitting+幂等键+指纹', () => {
    const task = {};
    let seen = null;
    const begin = jobState.beginAttempt(task, 'u01', meta(), () => {
      seen = JSON.parse(JSON.stringify(task.attemptLedger.u01));
    });
    assert.strictEqual(begin.action, 'submit');
    assert.strictEqual(seen.state, 'submitting');
    assert.ok(seen.idempotencyKey && seen.fingerprint, '意图落盘必须带幂等键与指纹');
    assert.strictEqual(seen.idempotencyKey, begin.attempt.idempotencyKey);
  });

  await ok('已提交只恢复轮询；成功后也只恢复下载，绝不重提', () => {
    const task = {};
    const b1 = jobState.beginAttempt(task, 'u01', meta(), null);
    jobState.markSubmitted(task, 'u01', 'remote-1', '', null);
    const b2 = jobState.beginAttempt(task, 'u01', meta(), null);
    assert.strictEqual(b2.action, 'resume');
    assert.strictEqual(b2.attempt.idempotencyKey, b1.attempt.idempotencyKey, '同尝试同键');
    assert.strictEqual(b2.attempt.remoteTaskId, 'remote-1');
    jobState.markDownloading(task, 'u01', null);
    jobState.markSucceeded(task, 'u01', 1.5, null);
    const b3 = jobState.beginAttempt(task, 'u01', meta(), null);
    assert.strictEqual(b3.action, 'resume', '已成功只能恢复下载');
    assert.strictEqual(b3.attempt.cost, 1.5);
  });

  await ok('终态失败/被拒清号：重试是新尝试+新幂等键，旧尝试留痕', () => {
    const task = {};
    const b1 = jobState.beginAttempt(task, 'u01', meta(), null);
    jobState.markSubmitted(task, 'u01', 'remote-1', '', null);
    jobState.markTerminalFailure(task, 'u01', new Error('failed'), null);
    assert.strictEqual(task.attemptLedger.u01.remoteTaskId, '');
    const b2 = jobState.beginAttempt(task, 'u01', meta(), null);
    assert.strictEqual(b2.action, 'submit');
    assert.strictEqual(b2.isNewAttempt, true);
    assert.strictEqual(b2.attempt.attempt, 2);
    assert.notStrictEqual(b2.attempt.idempotencyKey, b1.attempt.idempotencyKey, '新尝试必须新键');
    assert.strictEqual(b2.attempt.prevAttempts[0].state, 'terminal_failed');
    jobState.markRejected(task, 'u01', Object.assign(new Error('400'), { status: 400 }), null);
    const b3 = jobState.beginAttempt(task, 'u01', meta(), null);
    assert.strictEqual(b3.action, 'submit');
    assert.strictEqual(b3.attempt.attempt, 3);
  });

  await ok('结果未知拦截对账：不重提，确认后才新尝试；提交中崩溃同样拦截', () => {
    const task = {};
    jobState.beginAttempt(task, 'u01', meta(), null);
    jobState.markUnknown(task, 'u01', new Error('socket hang up'), null);
    const blocked = jobState.beginAttempt(task, 'u01', meta(), null);
    assert.strictEqual(blocked.action, 'blocked');
    assert.strictEqual(blocked.unknown, true);
    assert.ok(/后台核对/.test(blocked.reason));
    assert.deepStrictEqual(jobState.unknownSlots(task), ['u01']);
    const ack = jobState.acknowledgeUnknown(task, 'u01', null);
    assert.strictEqual(ack.ok, true);
    const b = jobState.beginAttempt(task, 'u01', meta(), null);
    assert.strictEqual(b.action, 'submit');
    assert.strictEqual(b.attempt.attempt, 2);
    // 提交在途进程没了：submitting 残留 → 下次 begin 转 unknown 拦截
    const crashed = {};
    jobState.beginAttempt(crashed, 'u01', meta(), null);
    const afterCrash = jobState.beginAttempt(crashed, 'u01', meta(), null);
    assert.strictEqual(afterCrash.action, 'blocked');
    assert.strictEqual(crashed.attemptLedger.u01.state, 'unknown');
  });

  await ok('漫小白服务端幂等：unknown 同键重发，不走对账拦截', () => {
    const task = {};
    const m = meta({ provider: 'manxiaobai', serverIdempotent: true });
    const b1 = jobState.beginAttempt(task, 'u01', m, null);
    jobState.markUnknown(task, 'u01', new Error('network'), null);
    const b2 = jobState.beginAttempt(task, 'u01', m, null);
    assert.strictEqual(b2.action, 'submit');
    assert.strictEqual(b2.attempt.idempotencyKey, b1.attempt.idempotencyKey, '必须同 request_id 重发');
    assert.strictEqual(jobState.hasUnknown(task), false);
  });

  await ok('指纹变化：已提交/未知不静默清号；被拦截改参数可新尝试，同参数仍拦', () => {
    const task = {};
    jobState.beginAttempt(task, 'u01', meta(), null);
    jobState.markSubmitted(task, 'u01', 'remote-1', '', null);
    const changed = meta({ fingerprintPayload: { provider: 'zzai', modelKey: 'wan-3.0', seconds: 15, prompt: '改了' } });
    const conflict = jobState.beginAttempt(task, 'u01', changed, null);
    assert.strictEqual(conflict.action, 'blocked', '参数变了也不能清掉已提交任务号重提');
    assert.strictEqual(task.attemptLedger.u01.remoteTaskId, 'remote-1');
    // 回执拦截：同参数拦、改参数放行新尝试
    const t2 = {};
    jobState.beginAttempt(t2, 'u01', meta(), null);
    jobState.markSubmitted(t2, 'u01', 'remote-2', '', null);
    jobState.markBlocked(t2, 'u01', '参考被丢弃', null);
    assert.strictEqual(jobState.beginAttempt(t2, 'u01', meta(), null).action, 'blocked');
    const retry = jobState.beginAttempt(t2, 'u01', changed, null);
    assert.strictEqual(retry.action, 'submit');
    assert.strictEqual(retry.isNewAttempt, true);
  });

  await ok('老任务认领：旧任务号恢复轮询，旧漫小白 request_id 同键重发', () => {
    const legacy = {};
    const b = jobState.beginAttempt(legacy, 'u01', meta({ existingRemoteTaskId: 'old-1' }), null);
    assert.strictEqual(b.action, 'resume');
    assert.strictEqual(b.attempt.remoteTaskId, 'old-1');
    const legacyMx = {};
    const rid = '11111111-2222-3333-4444-555555555555';
    const b2 = jobState.beginAttempt(legacyMx, 'u01',
      meta({ provider: 'manxiaobai', serverIdempotent: true, existingRequestId: rid }), null);
    assert.strictEqual(b2.action, 'submit');
    assert.strictEqual(b2.attempt.idempotencyKey, rid);
  });

  await ok('提交错误分类：4xx 拒绝 / 无状态与 5xx 未知 / 终态单独', () => {
    assert.strictEqual(jobState.classifySubmitError(Object.assign(new Error('x'), { status: 402 })), 'rejected');
    assert.strictEqual(jobState.classifySubmitError(Object.assign(new Error('x'), { status: 429 })), 'rejected');
    assert.strictEqual(jobState.classifySubmitError(new Error('fetch failed')), 'unknown');
    assert.strictEqual(jobState.classifySubmitError(Object.assign(new Error('x'), { status: 502 })), 'unknown');
    assert.strictEqual(jobState.classifySubmitError(Object.assign(new Error('x'), { status: 408 })), 'unknown');
    assert.strictEqual(jobState.classifySubmitError(zzai.terminalError('x', 't', 'FAILED')), 'terminal');
  });

  await ok('tasks.json 原子落盘：主文件损坏从 .bak 恢复，不清空任务号', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuke-jobstate-'));
    try {
      const file = path.join(dir, 'tasks.json');
      writeJson(file, [{ id: 'a', segmentTaskIds: { u01: 'remote-1' } }]);
      writeJson(file, [{ id: 'a', segmentTaskIds: { u01: 'remote-1' } }, { id: 'b' }]);
      assert.ok(fs.existsSync(file + '.bak'), '应留上一份完好备份');
      assert.ok(!fs.readdirSync(dir).some((f) => f.includes('.tmp-')), '临时文件不应残留');
      fs.writeFileSync(file, '{"截断损坏', 'utf8'); // 模拟写一半崩溃
      const recovered = readJson(file, []);
      assert.strictEqual(recovered.length, 1, '应从 .bak 恢复上一份，而不是回落空数组');
      assert.strictEqual(recovered[0].segmentTaskIds.u01, 'remote-1');
      assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).length, 1, '主文件应被修复');
      // 严格存盘失败必须抛错（意图没落盘不许提交）
      const badDir = path.join(dir, 'afile');
      fs.writeFileSync(badDir, 'x');
      const store = new Store(path.join(badDir, 'sub'), dir);
      assert.throws(() => store.saveTasksStrict());
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  await ok('流水线集成：zzai 提交未知落台账，重试拦截不重提，对账后才重提', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuke-jobstate-pipe-'));
    const pipe = new Pipeline({ tasksDir: dir, saveTasks: () => {}, saveTasksStrict: () => {} }, () => {});
    pipe.buildSegmentInputs = async () => ({ images: [], prompt: 'p', videoUrls: [] });
    const env = { base: 'https://x', key: 'sk-x', segsDir: dir, refs: {}, audioUrls: [], segments: [15], lines: [''] };
    const origSubmit = zzai.submitVideo, origPoll = zzai.pollVideo, origDl = zzai.downloadFile;
    try {
      let submits = 0;
      zzai.submitVideo = async () => { submits++; if (submits === 1) throw new Error('socket hang up'); return { taskId: 'zz-' + submits }; };
      zzai.pollVideo = async () => ({ url: 'https://x/v.mp4', cost: 1 });
      zzai.downloadFile = async (url, dest) => { fs.writeFileSync(dest, 'x'); return 1; };
      const task = { id: 'a', modelKey: 'wan-3.0', quality: '720p', ratio: '9:16' };
      await assert.rejects(pipe.generateSegment(task, env, 0, null), /结果未知/);
      assert.strictEqual(task.attemptLedger.u01.state, 'unknown');
      await assert.rejects(pipe.generateSegment(task, env, 0, null), /防重复扣费/);
      assert.strictEqual(submits, 1, '未知未对账绝不能第二次提交');
      assert.strictEqual(jobState.acknowledgeUnknown(task, 'u01', null).ok, true);
      const g = await pipe.generateSegment(task, env, 0, null);
      assert.strictEqual(submits, 2);
      assert.strictEqual(task.attemptLedger.u01.state, 'succeeded');
      assert.ok(g.outFile.includes('zz-2'));
    } finally {
      zzai.submitVideo = origSubmit; zzai.pollVideo = origPoll; zzai.downloadFile = origDl;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await ok('接线：对账 IPC/按钮、建任务去重、运行中已完成不重复启动', () => {
    const main = read('src/main.js');
    const app = read('src/renderer/app.js');
    const preload = read('src/preload.js');
    assert.ok(main.includes("ipcMain.handle('acknowledge-unknown'"), '应有对账确认 IPC');
    assert.ok(main.includes('idempotentReplay'), '建任务同 clientRequestId 应回放');
    assert.ok(main.includes("t.status === 'running'") && main.includes("t.status === 'done'"), '启动守卫');
    assert.ok(main.includes('jobState.clearLedger(t)') && main.includes('jobState.clearLedger(copy)'), '计划变更/副本清台账');
    assert.ok(preload.includes('acknowledgeUnknown'));
    assert.ok(app.includes('data-task-ack-unknown') && app.includes('已核对后台无此任务，允许重提'));
    assert.ok(app.includes('newClientRequestId()'));
    const pipe = read('src/pipeline.js');
    assert.ok(pipe.includes('jobState.beginAttempt') && pipe.includes('markUnknown'));
    assert.ok(main.includes('jobState.beginAttempt(task, slot') && main.includes("jobState.beginAttempt(task, 'direct'"));
  });

  await ok('退避：指数增长+抖动范围+封顶+Retry-After 优先', () => {
    const noJitter = () => 0.5;
    assert.strictEqual(backoff.backoffDelay(0, { baseMs: 1000, capMs: 60000 }, noJitter), 1000);
    assert.strictEqual(backoff.backoffDelay(1, { baseMs: 1000, capMs: 60000 }, noJitter), 2000);
    assert.strictEqual(backoff.backoffDelay(2, { baseMs: 1000, capMs: 60000 }, noJitter), 4000);
    assert.strictEqual(backoff.backoffDelay(10, { baseMs: 1000, capMs: 60000 }, noJitter), 60000);
    const lo = backoff.backoffDelay(0, { baseMs: 1000 }, () => 0);
    const hi = backoff.backoffDelay(0, { baseMs: 1000 }, () => 1);
    assert.ok(lo >= 700 && hi <= 1300 && lo < hi, '抖动应在 ±30% 内打散');
    assert.strictEqual(backoff.backoffDelay(0, { baseMs: 1000, retryAfterMs: 30000 }, noJitter), 30000);
    assert.strictEqual(backoff.parseRetryAfterMs('12'), 12000);
    assert.strictEqual(backoff.parseRetryAfterMs(''), 0);
    assert.strictEqual(backoff.isRetryableReadError(new Error('fetch failed')), true);
    assert.strictEqual(backoff.isRetryableReadError(Object.assign(new Error('x'), { status: 429 })), true);
    assert.strictEqual(backoff.isRetryableReadError(Object.assign(new Error('x'), { status: 503 })), true);
    assert.strictEqual(backoff.isRetryableReadError(Object.assign(new Error('x'), { status: 401 })), false);
    assert.strictEqual(backoff.isRetryableReadError(Object.assign(new Error('x'), { status: 404 })), false);
  });

  await ok('自动重试安全边界：只有台账证明不重复提交才重试', () => {
    const mk = (state) => ({ attemptLedger: { u01: { state } } });
    const transient = new Error('502 bad gateway');
    assert.strictEqual(shouldAutoRetrySegment(mk('polling'), 'u01', transient), true);
    assert.strictEqual(shouldAutoRetrySegment(mk('downloading'), 'u01', transient), true);
    assert.strictEqual(shouldAutoRetrySegment(mk('rejected'), 'u01', transient), true);
    assert.strictEqual(shouldAutoRetrySegment(mk('unknown'), 'u01', transient), false, '未知绝不自动重提');
    assert.strictEqual(shouldAutoRetrySegment(mk('terminal_failed'), 'u01', transient), false);
    assert.strictEqual(shouldAutoRetrySegment(mk('blocked'), 'u01', transient), false);
    assert.strictEqual(shouldAutoRetrySegment(mk('submitting'), 'u01', transient), false);
    assert.strictEqual(shouldAutoRetrySegment({}, 'u01', transient), false, '无台账不猜');
    const amb = new Error('network timeout'); amb.submitAmbiguous = true;
    assert.strictEqual(shouldAutoRetrySegment(mk('polling'), 'u01', amb), false);
  });

  await ok('轮询退避：zzai/沧元/漫小白读失败重试到成功，鉴权错误立即抛', async () => {
    // zzai pollVideo 注入 fetchJson/sleep
    let calls = 0; const delays = [];
    const r = await zzai.pollVideo('https://x', 'sk-x', 't1', 'seedance-2.5', null, null, 60000, {
      intervalMs: 1,
      sleepImpl: async (ms) => { delays.push(ms); },
      randomFn: () => 0.5,
      fetchJson: async () => {
        calls++;
        if (calls < 3) { const e = new Error('HTTP 503'); e.status = 503; throw e; }
        return { status: 'completed', metadata: { url: 'https://x/v.mp4' }, usage: { amount: 1 } };
      },
    });
    assert.strictEqual(r.url, 'https://x/v.mp4');
    assert.strictEqual(calls, 3, '两次 503 退避后第三次成功');
    await assert.rejects(zzai.pollVideo('https://x', 'sk-x', 't2', 'seedance-2.5', null, null, 60000, {
      intervalMs: 1, sleepImpl: async () => {},
      fetchJson: async () => { const e = new Error('HTTP 401'); e.status = 401; throw e; },
    }), /401/);
    // 沧元 pollSegment
    let cyCalls = 0;
    const cyR = await cy.pollSegment('sk-x', 't3', null, null, {
      intervalMs: 1, timeoutMs: 5000, randomFn: () => 0.5,
      fetchPoll: async () => {
        cyCalls++;
        if (cyCalls < 3) throw new Error('fetch failed');
        return { status: 'completed', video_url: 'https://x/c.mp4' };
      },
    });
    assert.strictEqual(cyR.url, 'https://x/c.mp4');
    assert.strictEqual(cyCalls, 3);
    // 漫小白 pollSegment
    let mxCalls = 0;
    const mxR = await mx.pollSegment('sk-x', 'remote-1', null, null, {
      intervalMs: 1, timeoutMs: 5000, randomFn: () => 0.5,
      fetchPoll: async () => {
        mxCalls++;
        if (mxCalls < 3) { const e = new Error('HTTP 429'); e.status = 429; throw e; }
        return { status: 'completed', video_url: 'https://x/m.mp4' };
      },
    });
    assert.strictEqual(mxR.url, 'https://x/m.mp4');
    assert.strictEqual(mxCalls, 3);
  });

  await ok('下载退避重试+原子落盘：503 后成功，404 不重试，无半成品残留', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuke-backoff-dl-'));
    try {
      const dest = path.join(dir, 'seg.mp4');
      let calls = 0;
      const n = await zzai.downloadFile('https://x/v.mp4', dest, {
        baseMs: 1, sleepImpl: async () => {}, randomFn: () => 0.5,
        fetchImpl: async () => {
          calls++;
          if (calls < 3) return { ok: false, status: 503, headers: { get: () => null } };
          return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.from('video') };
        },
      });
      assert.strictEqual(calls, 3);
      assert.strictEqual(n, 5);
      assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'video');
      assert.ok(!fs.readdirSync(dir).some((f) => f.includes('.part-')), '半成品临时文件不应残留');
      let calls404 = 0;
      await assert.rejects(zzai.downloadFile('https://x/gone.mp4', path.join(dir, 'x.mp4'), {
        baseMs: 1, sleepImpl: async () => {},
        fetchImpl: async () => { calls404++; return { ok: false, status: 404, headers: { get: () => null } }; },
      }), /404/);
      assert.strictEqual(calls404, 1, '404 不重试');
      assert.ok(!fs.existsSync(path.join(dir, 'x.mp4')), '失败不能留半成品冒充成片');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  console.log('\n通过 ' + pass + ' 项，exit=' + (process.exitCode || 0));
})();

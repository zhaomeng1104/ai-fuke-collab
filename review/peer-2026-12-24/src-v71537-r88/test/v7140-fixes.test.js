/** v7.14.0 漏洞修复专项：外部线终态清号重提 / zzai 任务号存档防重复扣 /
 * 漫小白回执验参考+超限截断明示 / 拆解费计入总价 / 漫小白余额双域名 /
 * zzai 预估失败不永久缓存 / 极短时长最低秒计费 / 复制独立文件 /
 * 重启不自动续跑付费 / 旧线隐藏。纯本地 mock，不付费、不发真实请求。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const models = require('../src/models');
const zzai = require('../src/zzai');
const cy = require('../src/cangyuan');
const mx = require('../src/manxiaobai');
const ab = require('../src/account-balance');
const { Pipeline, isTransientError, recordSegmentSpent } = require('../src/pipeline');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}

(async () => {
  /* ---- 1 外部线终态失败标记（清号重提的前提） ---- */
  await ok('沧元/漫小白终态失败带 terminalFailure，超时不带', async () => {
    await assert.rejects(
      cy.pollSegment('sk-x', 't1', null, null, { intervalMs: 1, timeoutMs: 5000, fetchPoll: async () => ({ status: 'failed', error: { message: 'boom' } }) }),
      (e) => e.terminalFailure === true && e.taskId === 't1');
    await assert.rejects(
      mx.pollSegment('sk-x', 'r1', null, null, { intervalMs: 1, timeoutMs: 5000, fetchPoll: async () => ({ status: 'generation_failed', error: 'boom' }) }),
      (e) => e.terminalFailure === true);
    await assert.rejects(
      cy.pollSegment('sk-x', 't2', null, null, { intervalMs: 1, timeoutMs: 20, fetchPoll: async () => ({ status: 'in_progress', progress: 99 }) }),
      (e) => e.pollTimeout === true && !e.terminalFailure);
    const pipe = read('src/pipeline.js'); const main = read('src/main.js');
    assert.ok(pipe.includes('delete task.segmentTaskIds[segId]') && pipe.includes('delete task.segmentRequestIds[segId]'), '复刻外部线终态应清任务号+request_id');
    assert.ok(main.includes('task.externalTaskIds[i] = null') && main.includes('task.externalRequestIds[i] = null'), '模板外部线终态应清任务号+request_id');
  });

  /* ---- 2 zzai 任务号存档防重复扣 ---- */
  await ok('zzai 段：存档任务号恢复轮询不重提，终态清号，超时保留', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuke-v7140-'));
    let saves = 0;
    const pipe = new Pipeline({ tasksDir: dir, saveTasks: () => { saves++; } }, () => {});
    pipe.buildSegmentInputs = async () => ({ images: [], prompt: 'p', videoUrls: [] });
    const env = { base: 'https://x', key: 'sk-x', segsDir: dir, refs: {}, audioUrls: [], segments: [15], lines: [''] };
    const origSubmit = zzai.submitVideo, origPoll = zzai.pollVideo, origDl = zzai.downloadFile;
    try {
      let submits = 0;
      zzai.submitVideo = async () => { submits++; return { taskId: 'zz-new-' + submits }; };
      zzai.downloadFile = async (url, dest) => { fs.writeFileSync(dest, 'x'); return 1; };
      // 已有存档：不提交，只轮询
      zzai.pollVideo = async (b, k, id) => ({ url: 'https://x/v.mp4', cost: 1.5 });
      const t1 = { id: 'a', modelKey: 'wan-3.0', quality: '720p', ratio: '9:16', segmentTaskIds: { u01: 'zz-old' }, segmentTaskMeta: { u01: { provider: 'zzai', modelKey: 'wan-3.0', seconds: 15 } } };
      const g1 = await pipe.generateSegment(t1, env, 0, null);
      assert.strictEqual(submits, 0, '有存档任务号绝不能重新提交');
      assert.ok(g1.outFile.includes('zz-old'));
      // 新提交：轮询超时保留任务号且已存档
      let savedAtPoll = 0;
      zzai.pollVideo = async () => { savedAtPoll = saves; const e = new Error('timeout'); e.pollTimeout = true; throw e; };
      const t2 = { id: 'b', modelKey: 'wan-3.0', quality: '720p', ratio: '9:16' };
      await assert.rejects(pipe.generateSegment(t2, env, 0, null), /timeout/);
      assert.strictEqual(submits, 1);
      assert.strictEqual(t2.segmentTaskIds.u01, 'zz-new-1', '超时保留任务号');
      assert.ok(savedAtPoll >= 1, '提交后轮询前必须已存档');
      // 终态失败：清号，下次重试重新提交
      zzai.pollVideo = async () => { throw zzai.terminalError('视频生成失败（failed）：x', 'zz-new-1', 'FAILED'); };
      await assert.rejects(pipe.generateSegment(t2, env, 0, null), /生成失败/);
      assert.strictEqual(t2.segmentTaskIds.u01, undefined, '终态失败清任务号');
      assert.strictEqual(submits, 1, '终态那次仍是恢复轮询、没重提');
      // 直出任务存档（main 静态）
      const main = read('src/main.js');
      assert.ok(main.includes('task.zzaiTaskId = taskId') && main.includes('恢复轮询不重复提交'), '直出 zzai 任务号应存档');
      assert.ok(main.includes("if (e && e.terminalFailure) { task.zzaiTaskId = '';"), '直出终态应清号');
    } finally {
      zzai.submitVideo = origSubmit; zzai.pollVideo = origPoll; zzai.downloadFile = origDl;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  await ok('瞬时重试不碰终态/提交未知；段花费只记一次', () => {
    assert.strictEqual(isTransientError(zzai.terminalError('x', 't', 'FAILED')), false);
    const amb = new Error('网络错误 timeout'); amb.submitAmbiguous = true;
    assert.strictEqual(isTransientError(amb), false);
    assert.strictEqual(isTransientError(new Error('502 bad gateway')), true);
    const t = {};
    recordSegmentSpent(t, 'u01', 1.5); recordSegmentSpent(t, 'u01', 1.5);
    assert.strictEqual(t.spent, 1.5, '恢复轮询再返回 cost 不能叠加成双倍');
  });

  /* ---- 3 漫小白回执验参考 + 超限截断明示 ---- */
  await ok('漫小白回执验参考：丢弃/未确认/齐全三态', async () => {
    const base = { modelKey: 'manxiaobai-mini', prompt: 'p', seconds: 15, imageUrls: ['i1', 'i2'], videoUrls: ['v1'], requestId: '11111111-2222-3333-4444-555555555555' };
    const dropped = await mx.submitSegment('sk-x', { ...base,
      postJson: async () => ({ remote_id: 'r1', images: 2, videos: 0 }), getJson: async () => ({}) });
    assert.strictEqual(dropped.verification.dropped.length, 1);
    assert.ok(dropped.verification.note.includes('不是复刻'));
    const unconf = await mx.submitSegment('sk-x', { ...base,
      postJson: async () => ({ remote_id: 'r2' }), getJson: async () => ({}) });
    assert.strictEqual(unconf.verification.verified, false);
    assert.strictEqual(unconf.verification.dropped.length, 0);
    assert.ok(unconf.verification.note.includes('未确认'));
    const okSub = await mx.submitSegment('sk-x', { ...base,
      postJson: async () => ({ remote_id: 'r3', media: [
        { type: 'video', role: 'reference_video', url: 'v1' },
        { type: 'image', role: 'reference_image', url: 'i1' },
        { type: 'image', role: 'reference_image', url: 'i2' }] }),
      getJson: async () => ({}) });
    assert.strictEqual(okSub.verification.verified, true);
  });
  await ok('漫小白超限截断明示：图/视频/音频上限 0 就是 0', async () => {
    const tr = mx.referenceTruncation({ modelKey: 'manxiaobai-kling',
      imageUrls: Array(12).fill('i'), videoUrls: ['v'], audioUrls: ['a'] });
    assert.strictEqual(tr.truncated, true);
    assert.deepStrictEqual([tr.images.kept, tr.images.dropped, tr.videos.kept, tr.audios.kept], [9, 3, 0, 0]);
    assert.ok(tr.note.includes('超限截断') && tr.note.includes('超出 3 个不带'));
    const body = mx.buildBody({ modelKey: 'manxiaobai-kling', prompt: 'p', imageUrls: ['i'], videoUrls: ['v'], audioUrls: ['a'] });
    assert.ok(body.media.every((m) => m.role === 'reference_image' && !('type' in m)), 'Kling 不收参考视频/音频，0 上限不能被默认值顶掉');
    const sub = await mx.submitSegment('sk-x', { modelKey: 'manxiaobai-mini', prompt: 'p', seconds: 15,
      imageUrls: Array(11).fill('i'), videoUrls: ['v'], requestId: '22222222-2222-3333-4444-555555555555',
      postJson: async () => ({ remote_id: 'r9' }), getJson: async () => ({}) });
    assert.ok(sub.truncationNote.includes('超出 2 个不带'));
    assert.ok(sub.verification.note.includes('超限截断'), '截断应并入回执说明明示');
    const pipe = read('src/pipeline.js'); const main = read('src/main.js');
    assert.ok(pipe.includes('refTruncationNote'), '复刻流水线截断应明示');
    assert.ok(main.includes('refTruncationNote'), '模板直出截断应明示');
  });

  /* ---- 4 拆解费计入总价/明示 ---- */
  await ok('拆解费：模板/框架计入总价与 estCost，商品页本机拼装明示 ¥0', () => {
    const app = read('src/renderer/app.js');
    assert.ok(app.includes('var DECOMPOSE_FEE_EST = 0.20'));
    assert.ok(app.includes('totalFeeText(fest, c, decomposeFeeEst()'), '框架总价应含拆解费');
    assert.ok(app.includes('totalFeeText(est, c, decomposeFeeEst()'), '模板总价应含拆解费');
    assert.ok(app.includes('decomposeFeeEst() / c'), 'estCost 应摊入拆解费');
    assert.ok(!app.includes('¥0.00 不另收费'), '不能再标假免费');
    assert.ok(app.includes('本机拼装，不调 AI'), '商品页 ¥0 应明示原因');
    assert.ok(read('src/main.js').includes('拆解重写费约¥0.20'), '主进程拆解记录应明示费用');
  });

  /* ---- 中等：漫小白余额双域名 ---- */
  await ok('漫小白总余额双域名：主域名连不上自动试备用域名', async () => {
    assert.deepStrictEqual(ab.ACCOUNT_PROVIDERS.manxiaobai.bases,
      ['https://openpix.cc', 'https://api.manxiaobai.online']);
    const urls = [];
    const r = await ab.fetchAccountBalance('manxiaobai', 'acct-token-1234', '7', async (url) => {
      urls.push(url);
      if (url.startsWith('https://openpix.cc')) throw new Error('fetch failed');
      return { status: 200, json: async () => ({ success: true, data: { quota: 500000, used_quota: 0 } }) };
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.balance, 1);
    assert.ok(urls[1].startsWith('https://api.manxiaobai.online/api/user/self'));
  });

  /* ---- 中等：预估失败不永久缓存 ---- */
  await ok('zzai 预估失败 30 秒过期重试、配 key 立刻重试', () => {
    const app = read('src/renderer/app.js');
    assert.ok(app.includes('EST_FAIL_TTL_MS = 30000'));
    assert.ok(app.includes('hit.noKey && settings.hasKey'), '配上 key 应立刻重试预估');
    assert.ok(app.includes('r11EstFailedAt'), '1:1 预估失败应带时间戳过期');
    assert.ok(app.includes('clearEstFailures()'), 'key 状态变化应清预估失败缓存');
    assert.ok(!app.includes("if (hit && (hit.state === 'ok' || hit.state === 'failed')) return hit;"), '失败不能永久命中缓存');
  });

  /* ---- 中等：极短时长最低秒计费 ---- */
  await ok('极短时长按最低提交秒计费（Muse2 最低4秒/漫小白Mini最低5秒）', () => {
    const muse2 = models.planExternalSegments('cangyuan-muse2', 2);
    assert.strictEqual(muse2.billedSeconds, 4);
    assert.strictEqual(muse2.cost, 0.24);
    assert.strictEqual(models.planExternalSegments('cangyuan-muse2', 30).cost, 1.8, '正常时长价不变');
    const mini = models.planExternalSegments('manxiaobai-mini', 3);
    assert.strictEqual(mini.billedSeconds, 5);
    assert.strictEqual(mini.cost, 0.48);
    assert.strictEqual(models.planExternalSegments('cangyuan-omni', 2).cost, 1, '按段线不变');
    assert.ok(read('src/renderer/app.js').includes('Math.max(b, minSec)'), '渲染层外部计划同口径');
  });

  /* ---- 中等：复制独立文件 / 重启不自动续跑付费 / 旧线清理 ---- */
  await ok('复制任务独立文件、重启付费不自动续跑、旧线隐藏', () => {
    const main = read('src/main.js'); const app = read('src/renderer/app.js');
    const dup = main.slice(main.indexOf("ipcMain.handle('duplicate-task'"), main.indexOf("ipcMain.handle('clear-done'"));
    assert.ok(dup.includes('copyIntoTask(copy.id'), '副本文件应抄进副本自己的任务目录');
    assert.ok(dup.includes('源文件找不到了'), '源文件丢失应如实报错不建空壳');
    assert.ok(dup.includes('copy.zzaiTaskId = '), '副本不能带原任务平台任务号');
    const resume = main.slice(main.indexOf('重启恢复：付费任务不自动续跑'), main.indexOf("ipcMain.handle('stop-task'"));
    assert.ok(resume.includes("FREE_LOCAL_KINDS = ['enh', 'wm', 'sub']"));
    assert.ok(!resume.includes('runReverseTask'), '反推含 ASR/视觉付费，重启不自动跑');
    assert.ok(resume.includes('付费任务重启后不自动续跑'), '付费任务应明示手动继续');
    assert.ok(app.includes('!m.legacy || modSel[modelCtx] === m.key'), '旧线应从选择列表隐藏、已选仍可见');
    assert.ok(models.getModel('cangyuan-happywan').legacy === true, '旧线注册表保留供老任务');
  });

  console.log('\n通过 ' + pass + ' 项，exit=' + (process.exitCode || 0));
})();

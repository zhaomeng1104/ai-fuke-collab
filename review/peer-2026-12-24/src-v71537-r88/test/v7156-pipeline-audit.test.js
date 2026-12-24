/** v7.15.6 付费生成管线审计专项：回执验参考（zzai 补齐）/ 参考素材
 * 静默截断与缺失 / 未知模型不回落提交 / 成片地址不误认参考素材 /
 * 空下载不标完成 / 余额与剩余费用闸门 / 同步付费接口去重缓存 /
 * 拆解不丢后半条 / 判官报告不串片。纯本地 mock，不付费、不发真实请求。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const models = require('../src/models');
const planner = require('../src/planner');
const preflight = require('../src/preflight');
const cy = require('../src/cangyuan');
const mx = require('../src/manxiaobai');
const zz = require('../src/zzai');
const td = require('../src/templateDecompose');
const judge = require('../src/judge-panel');
const { Pipeline, fetchProviderBalance } = require('../src/pipeline');

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v7156-'));
const FAKE_KEY = 'sk-FAKEFAKEFAKE1234';

(async () => {
  await ok('未知模型不回落默认线提交（zzai/沧元/漫小白/preflight）', async () => {
    assert.throws(() => zz.buildVideoBody({ modelKey: 'typo', prompt: 'x', imageUrls: ['i'], seconds: 5 }),
      (e) => e.status === 400 && e.notSubmitted);
    assert.throws(() => cy.buildBody({ modelKey: 'typo', seconds: 10 }), (e) => e.status === 400);
    assert.throws(() => cy.buildBody({ modelId: 'no-such-model', seconds: 10 }), (e) => e.status === 400);
    assert.throws(() => mx.buildBody({ modelKey: 'typo', seconds: 10 }), (e) => e.status === 400);
    assert.ok(preflight.buildPreflight({ modelKey: 'typo', segments: [5], prompts: ['x'] }).blocked);
    assert.strictEqual(models.validateMaterials('typo', 1, 0, 0) !== null, true);
    assert.strictEqual(models.supportsFace('typo'), false);
    assert.strictEqual(planner.planSegments(20, 'typo'), null);
  });

  await ok('沧元参考上限对齐模型表 + 超限截断明示（omni 不收音频）', async () => {
    const body = cy.buildBody({ modelKey: 'cangyuan-omni', seconds: 10,
      imageUrls: Array(10).fill('i'), videoUrls: ['v'], audioUrls: ['a'] });
    assert.strictEqual(body.reference_image_urls.length, 5);
    assert.strictEqual(body.reference_audios, undefined);
    const tr = cy.referenceTruncation({ modelKey: 'cangyuan-omni',
      imageUrls: Array(10).fill('i'), audioUrls: ['a'] });
    assert.ok(tr.truncated && /参考图传了 10/.test(tr.note) && /参考音频传了 1/.test(tr.note));
    const sub = await cy.submitSegment(FAKE_KEY, { modelKey: 'cangyuan-omni', seconds: 10, prompt: 'x',
      imageUrls: Array(10).fill('i'), videoUrls: ['v'],
      postJson: async () => ({ task_id: 't1', images: 5, videos: 1 }) });
    assert.ok(/截断/.test(sub.verification.note), sub.verification.note);
    let posted = false;
    await assert.rejects(cy.submitSegment(FAKE_KEY, { modelKey: 'cangyuan-muse2', seconds: 60,
      postJson: async () => { posted = true; return { task_id: 'x' }; } }), /单段最长 30/);
    await assert.rejects(mx.submitSegment(FAKE_KEY, { modelKey: 'manxiaobai-mini', seconds: 60,
      postJson: async () => { posted = true; return {}; } }), /单段最长 15/);
    assert.strictEqual(posted, false);
  });

  await ok('回执验参考认 zzai 提交体，videos=0 判丢弃', async () => {
    const body = zz.buildVideoBody({ modelKey: 'wan-3.0', prompt: 'x',
      imageUrls: ['i1', 'i2'], videoUrls: ['v1'], seconds: 5 }).body;
    const v = cy.verifyReceipt(body, { images: 2, videos: 0 });
    assert.strictEqual(v.expected.videos, 1);
    assert.ok(v.dropped.length && /参考视频/.test(v.note));
    const okV = cy.verifyReceipt(body, { images: 2, videos: 1 });
    assert.strictEqual(okV.verified, true);
  });

  await ok('成片地址不误认参考素材回显', async () => {
    assert.strictEqual(cy.pickResultUrl({ status: 'completed',
      metadata: { content: [{ type: 'video', role: 'reference_video', url: 'https://ref/orig.mp4' }] } }), null);
    assert.strictEqual(cy.pickResultUrl({ status: 'completed',
      metadata: { content: [{ type: 'video', role: 'reference_video', url: 'https://ref/orig.mp4' }],
        url: 'https://cdn/out.mp4' } }), 'https://cdn/out.mp4');
    assert.strictEqual(mx.parsePoll({ status: 'completed',
      media: [{ type: 'video', role: 'reference_video', url: 'https://ref/orig.mp4' }] }).url, null);
  });

  await ok('漫小白错误回执不当已提交（不轮询到超时）', async () => {
    await assert.rejects(mx.submitSegment(FAKE_KEY, { modelKey: 'manxiaobai-mini', seconds: 15,
      prompt: 'x', imageUrls: ['i'], videoUrls: ['v'], requestId: 'r1',
      postJson: async () => ({ error: { message: 'invalid reference' } }),
      getJson: async () => ({}) }), (e) => e.status === 400 && /提交被拒/.test(e.message));
  });

  await ok('zzai 轮询认 succeeded/output_url，cost=0 不变 null', async () => {
    const r = await zz.pollVideo('https://x', FAKE_KEY, 't1', 'seedance-2.5', null, null, 5000,
      { intervalMs: 1, sleepImpl: async () => {},
        fetchJson: async () => ({ status: 'succeeded', output_url: 'https://cdn/out.mp4', usage: { amount: 0 } }) });
    assert.deepStrictEqual(r, { url: 'https://cdn/out.mp4', cost: 0, currency: null });
    await assert.rejects(zz.pollVideo('https://x', FAKE_KEY, 't2', 'wan-3.0', null, null, 5000,
      { intervalMs: 1, sleepImpl: async () => {},
        fetchJson: async () => ({ data: { status: 'REJECTED', fail_reason: 'no' } }) }),
      (e) => e.terminalFailure === true);
  });

  await ok('空下载/错误页不标成功（zzai + 漫小白）', async () => {
    const dest = path.join(tmp, 'empty.mp4');
    await assert.rejects(zz.downloadFile('https://x/y.mp4', dest, {
      maxAttempts: 1,
      fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => 'video/mp4' },
        arrayBuffer: async () => new ArrayBuffer(0) }),
    }), /空文件/);
    assert.strictEqual(fs.existsSync(dest), false);
    await assert.rejects(mx.downloadContent(FAKE_KEY, 'r1', path.join(tmp, 'mx.mp4'),
      async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' },
        arrayBuffer: async () => Buffer.from('<html>err</html>') })), /空文件\/错误页/);
  });

  await ok('pipeline zzai 段：回执丢参考停下、任务号存档、不轮询', async () => {
    const store = { settings: {}, tasksDir: tmp, saveTasksStrict() {}, saveTasks() {} };
    const pipe = new Pipeline(store, () => {});
    const task = { id: 'taskdrop1', kind: 'r11', modelKey: 'wan-3.0', quality: '720p', ratio: '9:16',
      kindData: { prompt: '换产品' }, files: {}, segmentFiles: {}, segmentTaskIds: {} };
    const env = { base: 'https://x', key: FAKE_KEY, segsDir: tmp,
      refs: { prodList: ['https://i/p.jpg'], roleList: [], sceneList: [], prod: 'https://i/p.jpg', role: null, scene: null },
      audioUrls: [], segments: [15], lines: [''], segFirstUrls: ['https://i/f.jpg'], prodUrl: null,
      refVideoUrl: 'https://v/orig.mp4', segClipUrls: ['https://v/clip.mp4'], starts: [0] };
    const origSubmit = zz.submitVideo; const origPoll = zz.pollVideo;
    let polled = false;
    zz.submitVideo = async () => ({ taskId: 'zz1', receipt: { videos: 0 },
      verification: { dropped: ['参考视频提交 1、回执只认 0'], note: '回执验参考失败：参考视频被丢弃' } });
    zz.pollVideo = async () => { polled = true; return { url: 'https://cdn/x.mp4', cost: 1 }; };
    try {
      await assert.rejects(pipe.generateSegment(task, env, 0, null), /回执验参考失败/);
    } finally { zz.submitVideo = origSubmit; zz.pollVideo = origPoll; }
    assert.strictEqual(polled, false);
    assert.strictEqual(task.segmentTaskIds.u01, 'zz1');
    assert.strictEqual(task.attemptLedger.u01.state, 'blocked');
  });

  await ok('pipeline zzai 段：下载空文件不标完成、保留任务号', async () => {
    const store = { settings: {}, tasksDir: tmp, saveTasksStrict() {}, saveTasks() {} };
    const pipe = new Pipeline(store, () => {});
    const task = { id: 'taskdl01', kind: 'r11', modelKey: 'wan-3.0', quality: '720p', ratio: '9:16',
      kindData: { prompt: '换产品' }, files: {}, segmentFiles: {}, segmentTaskIds: {} };
    const env = { base: 'https://x', key: FAKE_KEY, segsDir: tmp,
      refs: { prodList: ['https://i/p.jpg'], roleList: [], sceneList: [], prod: 'https://i/p.jpg', role: null, scene: null },
      audioUrls: [], segments: [15], lines: [''], segFirstUrls: ['https://i/f.jpg'], prodUrl: null,
      refVideoUrl: null, segClipUrls: ['https://v/clip.mp4'], starts: [0] };
    const orig = { s: zz.submitVideo, p: zz.pollVideo, d: zz.downloadFile };
    zz.submitVideo = async () => ({ taskId: 'zz2', verification: { dropped: [], note: '未确认' } });
    zz.pollVideo = async () => ({ url: 'https://cdn/x.mp4', cost: 1 });
    zz.downloadFile = async (url, dest) => { fs.writeFileSync(dest, ''); return 0; };
    try {
      await assert.rejects(pipe.generateSegment(task, env, 0, null), /空文件/);
    } finally { zz.submitVideo = orig.s; zz.pollVideo = orig.p; zz.downloadFile = orig.d; }
    assert.strictEqual(task.segmentFiles.u01, undefined);
    assert.strictEqual(task.segmentTaskIds.u01, 'zz2');
  });

  await ok('参考图缺失提交前拦下；1:1 替换图挤占编号拦下', async () => {
    const pipe = new Pipeline({ settings: {}, tasksDir: tmp }, () => {});
    await assert.rejects(pipe.uploadRequired('https://x', FAKE_KEY, path.join(tmp, 'nope.jpg'), '商品参考图'),
      /找不到了.*未提交/);
    const prod = Array.from({ length: 7 }, (_, i) => 'https://i/p' + i + '.jpg');
    const task = { id: 't', kind: 'r11', modelKey: 'wan-3.0', kindData: { prompt: 'x' }, files: {} };
    const env = { base: 'https://x', key: FAKE_KEY, segsDir: tmp,
      refs: { prodList: prod, roleList: ['https://i/r.jpg'], sceneList: [], prod: prod[0], role: 'https://i/r.jpg', scene: null },
      audioUrls: [], segments: [15, 15], lines: ['', ''],
      segFirstUrls: ['https://i/f1.jpg', 'https://i/f2.jpg'], prodUrl: null, starts: [0, 15] };
    await assert.rejects(pipe.buildSegmentInputs(task, env, 1, 'https://i/tail.png'), /超过 9 张上限/);
  });

  await ok('preflight：外部段超上限/余额不足/费用未知+上限 硬拦', async () => {
    assert.ok(preflight.buildPreflight({ modelKey: 'cangyuan-muse2', segments: [60],
      prompts: ['x'], imageCount: 1, videoCount: 1, estCost: 3.6 }).blocked);
    assert.ok(preflight.buildPreflight({ modelKey: 'cangyuan-muse2', segments: [30],
      prompts: ['x'], imageCount: 1, videoCount: 1, estCost: 1.8, balance: 1 }).blocked);
    assert.ok(preflight.buildPreflight({ modelKey: 'wan-3.0', segments: [15],
      prompts: ['x'], imageCount: 1, videoCount: 1, estCost: null, maxCost: 5,
      requireCostKnown: true }).blocked);
    const remain = preflight.buildPreflight({ modelKey: 'cangyuan-muse2', segments: [30],
      prompts: ['x'], imageCount: 1, videoCount: 1, estCost: 0.9, totalEstCost: 1.9, balance: 1 });
    assert.strictEqual(remain.ok, true);
    assert.strictEqual(remain.preview.totalEstCost, 1.9);
    assert.deepStrictEqual(await fetchProviderBalance({}, 'zzai'), { balance: null, note: '' });
  });

  await ok('费用口径：vidu 16秒一条、480P大小写、0张图费', async () => {
    const vidu = models.planExternalSegments('cangyuan-vidu', 16);
    assert.strictEqual(vidu.count, 1);
    assert.strictEqual(vidu.cost, 0.95);
    assert.strictEqual(planner.exactCost(10, '480P', 'minimax'), 0.6);
    assert.strictEqual(planner.costFor(10, '768p', 0, 'minimax'), 1);
    assert.strictEqual(models.planExternalSegments('cangyuan-muse2', 30).cost, 1.8);
    assert.strictEqual(models.planExternalSegments('manxiaobai-kling', 22).cost, 0.16);
  });

  await ok('框架拆解费并入外部线总价（剩余闸门另算）', async () => {
    const store = { settings: {}, tasksDir: tmp, saveTasksStrict() {}, saveTasks() {},
      getProviderKey: () => '' };
    const pipe = new Pipeline(store, () => {});
    const task = { id: 'frametask1', kind: 'frame', modelKey: 'cangyuan-muse2',
      effDuration: 30, sourceDuration: 30, segmentFiles: {}, segmentTaskIds: {},
      kindData: { decomposeNote: '真拆解重写：4镜', copyTotal: 2 }, files: {} };
    const ctx = pipe.externalContext(task);
    assert.strictEqual(ctx.genCost, 1.8);
    assert.strictEqual(task.decomposeFeeEst, 0.1);
    assert.strictEqual(task.estCost, 1.9);
  });

  await ok('同步付费接口去重/缓存：聊天并发一次、视觉/转写重试不重付', async () => {
    const origFetch = global.fetch;
    let chatCalls = 0;
    global.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/v1/files/upload')) {
        return { ok: true, status: 200, headers: { get: () => null },
          text: async () => JSON.stringify({ url: 'https://up/frame.jpg' }) };
      }
      if (u.includes('/v1/chat/completions')) {
        chatCalls++;
        await new Promise((r) => setTimeout(r, 20));
        return { ok: true, status: 200, headers: { get: () => null },
          text: async () => JSON.stringify({ choices: [{ message: { content: '脚本/描述' } }], usage: {} }) };
      }
      if (u.includes('/v1/audio/transcriptions')) {
        chatCalls++;
        return { ok: true, status: 200, headers: { get: () => null },
          text: async () => JSON.stringify({ text: '台词', segments: [{ start: 0, end: 2, text: '台词' }], usage: { seconds: 2 } }) };
      }
      throw new Error('unexpected ' + u);
    };
    try {
      const msgs = [{ role: 'user', content: '写脚本' }];
      const [a, b] = await Promise.all([
        zz.chatText('https://x', FAKE_KEY, msgs), zz.chatText('https://x', FAKE_KEY, msgs)]);
      assert.strictEqual(a.content, b.content);
      assert.strictEqual(chatCalls, 1);
      const img = path.join(tmp, 'frame.jpg');
      fs.writeFileSync(img, Buffer.from([0xff, 0xd8, 0xff, 0x01, 0x02]));
      const before = chatCalls;
      const d1 = await zz.describeFrame('https://x', FAKE_KEY, img);
      const d2 = await zz.describeFrame('https://x', FAKE_KEY, img);
      assert.strictEqual(d1.description, d2.description);
      assert.strictEqual(d2.cached, true);
      assert.strictEqual(chatCalls, before + 1);
      const wav = path.join(tmp, 'a.wav');
      fs.writeFileSync(wav, Buffer.from('RIFFfakeaudio'));
      const t1 = await zz.transcribeAudio('https://x', FAKE_KEY, wav, '中文');
      const t2 = await zz.transcribeAudio('https://x', FAKE_KEY, wav, '中文');
      assert.strictEqual(t1.lines, t2.lines);
      assert.strictEqual(t2.cached, true);
    } finally { global.fetch = origFetch; }
  });

  await ok('预估金额不可用不冒充 ok；余额用量缺失不虚报', async () => {
    const origFetch = global.fetch;
    global.fetch = async (url) => {
      const u = String(url);
      const body = u.includes('estimate') ? { amount: 'abc' }
        : u.includes('subscription') ? { hard_limit_usd: 10 } : {};
      return { ok: true, status: 200, headers: { get: () => null },
        text: async () => JSON.stringify(body) };
    };
    try {
      const est = await zz.estimateVideo('https://x', FAKE_KEY,
        { modelKey: 'wan-3.0', prompt: 'x', imageUrls: ['i'], seconds: 5 });
      assert.strictEqual(est.ok, false);
      const bal = await zz.readBalance('https://x', FAKE_KEY);
      assert.strictEqual(bal.ok, false);
    } finally { global.fetch = origFetch; }
  });

  await ok('错误信息不回显 key', async () => {
    await assert.rejects(cy.submitSegment(FAKE_KEY, { modelKey: 'cangyuan-omni', seconds: 10,
      prompt: 'x', videoUrls: ['v'],
      postJson: async () => { throw new Error('auth failed for ' + FAKE_KEY); } }),
      (e) => !e.message.includes(FAKE_KEY));
    assert.ok(!zz.scrub('Bearer ' + FAKE_KEY, FAKE_KEY).includes(FAKE_KEY));
  });

  await ok('并发闸门 token 防重复释放；对账查询读错误退避重试', async () => {
    const token = await cy.acquireSlot(1, null);
    cy.releaseSlot(token); cy.releaseSlot(token);
    assert.strictEqual(cy.activeCount(), 0);
    let calls = 0;
    const st = await cy.fetchSegmentStatus(FAKE_KEY, 't9', { modelKey: 'cangyuan-omni', retries: 2,
      retryBaseMs: 1, randomFn: () => 0.5,
      fetchPoll: async () => {
        calls++;
        if (calls === 1) { const e = new Error('HTTP 502'); e.status = 502; throw e; }
        return { status: 'completed', video_url: 'https://cdn/out.mp4' };
      } });
    assert.strictEqual(st.done, true);
    assert.strictEqual(calls, 2);
  });

  await ok('模板拆解不丢后半条、缓存路径防穿越、重写跳号镜不白花钱', async () => {
    const shots = td.buildShots(60, [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55], '');
    assert.strictEqual(shots.length, 8);
    assert.strictEqual(shots[shots.length - 1].end, 60);
    assert.ok(!td.cacheFile(tmp, '../../evil').includes('..'));
    const r = await td.rewriteShotsForProduct({
      shots: [
        { index: 1, start: 0, end: 5, duration: 5, beat: '', desc: '人物拿着产品展示', dialogue: '看看这个' },
        { index: 2, start: 5, end: 8, duration: 3, beat: '', desc: '', dialogue: '' },
        { index: 3, start: 8, end: 15, duration: 7, beat: '', desc: '人物使用产品', dialogue: '真的好用' },
      ],
      prodName: '劳保鞋', desc: '耐磨', base: 'https://x', key: FAKE_KEY, forbiddenWords: [],
      chatText: async () => ({ content: JSON.stringify({ shots: [
        { index: 1, desc: '模特拿着劳保鞋展示', dialogue: '看看这双劳保鞋' },
        { index: 2, desc: '模特穿着劳保鞋走动', dialogue: '耐磨又舒服' },
      ] }), usage: {} }),
    });
    assert.deepStrictEqual(r.shots.map((x) => x.index), [1, 3]);
  });

  await ok('判官报告不串任务/段长，JSON 后带废话可解析', async () => {
    const old = { taskId: 'A', segments: [{ segId: 'u01', seconds: 15, scores: { visual: 100 } }] };
    assert.strictEqual(judge.ensureJudgeReport(old, { taskId: 'B', segments: [15] }).taskId, 'B');
    assert.strictEqual(judge.ensureJudgeReport(old, { taskId: 'A', segments: [30] }).segments[0].seconds, 30);
    assert.strictEqual(judge.ensureJudgeReport(old, { taskId: 'A', segments: [15] }), old);
    const parsed = judge.parseJudgeResult(
      '{"scores":{"visual":90,"temporal":90,"script":90,"subject":90,"action":90,"continuity":90,"text":90},"defects":[]} 说明 } 完毕',
      { index: 0 });
    assert.strictEqual(parsed.verdict, 'pass');
    assert.throws(() => judge.normalizeScores({ visual: true }), /分数不对/);
  });

  console.log('\n' + pass + ' passed' + (process.exitCode ? ' (有失败)' : ''));
})();

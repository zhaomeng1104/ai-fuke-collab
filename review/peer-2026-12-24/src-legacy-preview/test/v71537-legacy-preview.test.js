'use strict';
/* 卡1 T-MY1SZ4M0-358：旧版 revResult 显式 opt-in 预览迁移行为测试。0付费。
   - 默认仍定稿A：载入旧任务不自动迁移、无新副本、文件哈希不变。
   - 预览不落盘：preview handler 后 tasks.json 哈希不变。
   - 确认才建副本：confirmed:true + 主进程按已存快照权威重算
     （不信任 renderer 伪造副本），副本标记齐、原件条目哈希不变。
   - 覆盖率不足/时间轴断裂/偏差超限/模型不适配各拦截不建副本。
   mock electron 捕获真实 ipcMain handler（同 round87 做法）。 */
const fs = require('fs'), assert = require('assert'), crypto = require('crypto'),
  os = require('os'), path = require('path'), Module = require('module');
const reverse = require('../src/reverse');
const hash = (x) => crypto.createHash('sha256')
  .update(typeof x === 'string' || Buffer.isBuffer(x) ? x : JSON.stringify(x)).digest('hex');

/* --- fixtures：100.4s/23镜旧结果（同 rev-history 真实形态） --- */
const bounds = [0, 16.7];
for (let i = 1; i < 22; i++) bounds.push(+(16.7 + i * (100.4 - 16.7) / 22).toFixed(1));
bounds.push(100.4);
const shotLines = [];
for (let i = 0; i < 23; i++) {
  shotLines.push('分镜 ' + (i + 1) + ' · ' + bounds[i].toFixed(1) + 's–' + bounds[i + 1].toFixed(1)
    + 's：第' + (i + 1) + '镜货架前展示绿色罐装产品' + (i === 0 ? ' 台词：「高蛋白香酥鹰嘴豆」' : ''));
}
const goodLegacy = {
  prompt: '一段100.4秒9:161080×1920带货短视频（有声）。逐镜：\n' + shotLines.join('\n')
    + '\n保持上述分镜顺序、动作与节奏，画面真实自然，不加多余文字。',
  structure: '旧结构', shots: shotLines.join('\n'), lines: '', frames: [],
  info: { duration: 100.4, width: 1080, height: 1920 },
};
const coverageLines = shotLines.slice(0, 22).concat(['分镜 23 损坏行没有时间区间']);
const coverageLegacy = { ...goodLegacy, shots: coverageLines.join('\n'),
  prompt: '一段100.4秒视频。\n' + coverageLines.join('\n') };
const gapLegacy = { prompt: '一段20秒视频', lines: '', frames: [], info: { duration: 20, width: 1080, height: 1920 },
  shots: '分镜 1 · 0.0s–10.0s：货架前展示\n分镜 2 · 12.0s–20.0s：拿起产品' };
const devLegacy = { prompt: '一段40秒视频', lines: '', frames: [], info: { duration: 40, width: 1080, height: 1920 },
  shots: '分镜 1 · 0.0s–10.0s：货架前展示\n分镜 2 · 10.0s–20.0s：拿起产品' };
const model = { key: 'seedance-2.5', name: 'Seedance 2.5 Standard', secondsMin: 4, secondsMax: 30 };

/* --- 1. 纯函数预览：全过 + 明细齐 + 不改原件 --- */
const goodHashBefore = hash(goodLegacy);
const pv = reverse.previewLegacyMigration(goodLegacy, {}, model);
assert(pv.ok && pv.errors.length === 0, 'good preview ok: ' + JSON.stringify(pv.errors));
assert.strictEqual(pv.coverage.parsedShots, 23);
assert.strictEqual(pv.coverage.totalShots, 23);
assert.strictEqual(pv.coverage.percent, 100);
assert(/行数\(23\)与最大镜号\(23\)取大/.test(pv.coverage.basis), 'coverage basis disclosed');
assert.strictEqual(pv.missingDialogue.count, 22, 'missing dialogue 22 disclosed');
assert.strictEqual(pv.missingDialogue.indexes[0], 2);
assert(pv.timeline.ok && pv.timeline.issues.length === 0, 'timeline continuous');
assert.strictEqual(pv.durationDeviation.segmentTotalSeconds, 99);
assert.strictEqual(pv.durationDeviation.sourceDuration, 100.4);
assert.strictEqual(pv.durationDeviation.deviationSeconds, -1.4);
assert.strictEqual(pv.durationDeviation.deviationPercent, -1.39);
assert(pv.durationDeviation.ok, 'deviation within max(2s,5%)');
assert(pv.modelFit.ok && pv.modelFit.perSegment.every((x) => x.ok), 'model fit per segment');
assert.strictEqual(pv.segments.length, pv.modelFit.perSegment.length, 'segments preview count');
assert(pv.segments.every((sg) => sg.prompt && sg.duration > 0), 'segments preview prompts');
assert.strictEqual(hash(goodLegacy), goodHashBefore, 'preview pure: original object unchanged');

/* --- 2. 纯函数四类拦截 --- */
let bad = reverse.previewLegacyMigration(coverageLegacy, {}, model);
assert(!bad.ok && !bad.coverage.ok && bad.coverage.parsedShots === 22 && bad.coverage.totalShots === 23
  && bad.coverage.missingIndexes.includes(23), 'coverage <100% blocks: ' + JSON.stringify(bad.coverage));
bad = reverse.previewLegacyMigration(gapLegacy, {}, model);
assert(!bad.ok && bad.coverage.ok && !bad.timeline.ok
  && bad.timeline.issues.some((x) => x.type === 'gap' && x.gapSeconds === 2), 'timeline gap blocks');
const overlap = reverse.previewLegacyMigration({ ...gapLegacy,
  shots: '分镜 1 · 0.0s–12.0s：a\n分镜 2 · 10.0s–20.0s：b' }, {}, model);
assert(!overlap.ok && overlap.timeline.issues.some((x) => x.type === 'overlap'), 'timeline overlap blocks');
const reversed = reverse.previewLegacyMigration({ ...gapLegacy,
  shots: '分镜 2 · 10.0s–20.0s：b\n分镜 1 · 0.0s–10.0s：a' }, {}, model);
assert(!reversed.ok && reversed.timeline.issues.some((x) => x.type === 'out_of_order'), 'timeline out-of-order blocks');
bad = reverse.previewLegacyMigration(devLegacy, {}, model);
assert(!bad.ok && bad.coverage.ok && bad.timeline.ok && !bad.durationDeviation.ok
  && bad.durationDeviation.deviationSeconds === -20, 'deviation over max(2s,5%) blocks');
bad = reverse.previewLegacyMigration(goodLegacy, {},
  { key: 'manxiaobai-kling', name: '漫小白 Kling', fixedSeconds: 11, segmentSeconds: 11, secondsMin: 11, secondsMax: 11 });
assert(!bad.ok && !bad.modelFit.ok && bad.modelFit.fixedSeconds === 11
  && bad.modelFit.perSegment.some((x) => !x.ok), 'fixedSeconds model blocks');
bad = reverse.previewLegacyMigration(devLegacy, {},
  { key: 'minimax', name: 'MiniMax', secondsAllowed: ['5', '10', '15'], secondsMin: 5, secondsMax: 15 });
assert(bad.modelFit.ok, 'secondsAllowed 10s segments fit');
bad = reverse.previewLegacyMigration(gapLegacy, {},
  { key: 'minimax', name: 'MiniMax', secondsAllowed: ['5', '10', '15'], secondsMin: 5, secondsMax: 15 });
assert(!bad.modelFit.ok, 'secondsAllowed 8s segment blocks');
bad = reverse.previewLegacyMigration(goodLegacy, {}, null);
assert(!bad.ok && !bad.modelFit.ok, 'no model blocks (fail closed)');
bad = reverse.previewLegacyMigration(
  { resultSchemaVersion: 2, prompt: '包', info: { duration: 20 },
    segments: [{ duration: 10, prompt: '段一' }, { duration: 10, prompt: '段二' }] }, {}, model);
assert(!bad.ok, 'already-new result preview blocks');

/* --- 3. 界面接线源码断言 --- */
const app = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/index.html'), 'utf8');
const preload = fs.readFileSync(path.join(__dirname, '..', 'src/preload.js'), 'utf8');
const main = fs.readFileSync(path.join(__dirname, '..', 'src/main.js'), 'utf8');
assert(html.includes('id="revLegacyMigrate"') && html.includes('id="revLegacyPreviewBtn"')
  && html.includes('id="revLegacyConfirmBtn"') && html.includes('默认不迁移'), 'html legacy migrate entry');
assert(app.includes('renderRevLegacyMigrate(res, task)') && app.includes('revIsLegacy(res)'),
  'entry only for legacy via fillRevResult');
assert(app.includes("on('revLegacyPreviewBtn', previewLegacyMigrationUI)")
  && app.includes("on('revLegacyConfirmBtn', confirmLegacyMigrationUI)"), 'buttons bound');
assert(app.includes('confirmed: true'), 'renderer explicit confirm');
assert(preload.includes('previewLegacyRevMigration') && preload.includes('confirmLegacyRevMigration'),
  'preload exposes migration APIs');
assert(main.includes("ipcMain.handle('preview-legacy-rev-migration'")
  && main.includes("ipcMain.handle('confirm-legacy-rev-migration'"), 'main handlers registered in source');
assert(!main.includes('migrateLegacyRevResult(t.revResult'), '定稿A: 启动不自动迁移');

/* --- 4. 真实 handler：默认不迁移/预览不落盘/确认建副本/各拦截 --- */
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-legacy-preview-'));
  const mkRev = (id, revResult, dur) => ({ id, kind: 'rev', status: 'done', name: '视频反推 · ' + id,
    sourceName: id + '.mp4', sourceDuration: dur, kindData: { useProd: false, prodImgs: [] },
    revResult, createdAt: '2026/12/20 10:00:00' });
  const tasks = [
    mkRev('old-good', JSON.parse(JSON.stringify(goodLegacy)), 100.4),
    mkRev('old-coverage', JSON.parse(JSON.stringify(coverageLegacy)), 100.4),
    mkRev('old-gap', JSON.parse(JSON.stringify(gapLegacy)), 20),
    mkRev('old-dev', JSON.parse(JSON.stringify(devLegacy)), 40),
    mkRev('old-v1segs', { ...JSON.parse(JSON.stringify(goodLegacy)), resultSchemaVersion: 1,
      segments: reverse.migrateLegacyRevResult(goodLegacy, {}).result.segments }, 100.4),
    { id: 'new1', kind: 'rev', status: 'done', name: '视频反推 · new1', sourceDuration: 20,
      kindData: { useProd: false, prodImgs: [] },
      revResult: { resultSchemaVersion: 2, prompt: '包', info: { duration: 20 },
        segments: [{ duration: 10, prompt: '段一' }, { duration: 10, prompt: '段二' }] } },
  ];
  const tasksFile = path.join(tmp, 'tasks.json');
  fs.writeFileSync(tasksFile, JSON.stringify(tasks));
  const fileHash0 = hash(fs.readFileSync(tasksFile));
  const origEntryHash = hash(tasks[0]);
  const handlers = {};
  class FakeWindow {
    constructor() { this.webContents = { on() {}, once() {}, send() {}, setWindowOpenHandler() {} }; }
    on() {} once() {} loadFile() { return Promise.resolve(); } isDestroyed() { return false; }
    show() {} focus() {} hide() {} close() {} isVisible() { return true; }
    isMinimized() { return false; } restore() {} setProgressBar() {}
    static getAllWindows() { return []; }
  }
  const electronMock = {
    app: { getPath: () => tmp, getVersion: () => '7.15.37', on() {}, once() {},
      whenReady: () => Promise.resolve(), isReady: () => true,
      disableHardwareAcceleration() {}, commandLine: { appendSwitch() {} },
      requestSingleInstanceLock: () => true, quit() {}, setAppUserModelId() {} },
    BrowserWindow: FakeWindow,
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on() {} },
    dialog: { showMessageBox: async () => ({}), showErrorBox() {},
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showSaveDialog: async () => ({ canceled: true }) },
    shell: { openExternal: async () => {}, openPath: async () => '', showItemInFolder() {} },
    Tray: class { on() {} setToolTip() {} setContextMenu() {} displayBalloon() {} },
    Menu: { setApplicationMenu() {}, buildFromTemplate: () => ({}) },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true, resize: () => ({}) }),
      createEmpty: () => ({}) },
    safeStorage: { isEncryptionAvailable: () => false,
      encryptString: (s) => Buffer.from(s), decryptString: (b) => String(b) },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
  };
  const origLoad = Module._load;
  Module._load = function (req, ...rest) {
    if (req === 'electron') return electronMock;
    return origLoad.call(this, req, ...rest);
  };
  try {
    delete require.cache[require.resolve('../src/main.js')];
    require('../src/main.js');
    await new Promise((r) => setTimeout(r, 300));
    const previewH = handlers['preview-legacy-rev-migration'];
    const confirmH = handlers['confirm-legacy-rev-migration'];
    assert(previewH && confirmH, 'migration handlers registered');
    /* 默认不迁移：载入后无副本、文件哈希不变 */
    assert.strictEqual(hash(fs.readFileSync(tasksFile)), fileHash0, 'load: no auto migration write');
    let saved = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
    assert.strictEqual(saved.length, tasks.length, 'load: no migrated copy created');
    assert(!saved.some((t) => t.migratedFromLegacy), 'load: no migrated marks');
    /* 预览不落盘 + 明细齐 */
    const p1 = await previewH({}, { taskId: 'old-good', modelKey: 'seedance-2.5' });
    assert(p1.ok && p1.preview.coverage.percent === 100 && p1.preview.missingDialogue.count === 22
      && p1.preview.timeline.ok && p1.preview.durationDeviation.deviationSeconds === -1.4
      && p1.preview.modelFit.ok && p1.preview.segments.length >= 7,
      'preview good detail: ' + JSON.stringify(p1).slice(0, 300));
    assert.strictEqual(hash(fs.readFileSync(tasksFile)), fileHash0, 'preview: file hash unchanged (no write)');
    /* 不信任 renderer 伪造副本：给坏任务伪造好 revResult 仍按快照拦截 */
    const pForged = await previewH({}, { taskId: 'old-coverage', modelKey: 'seedance-2.5',
      revResult: goodLegacy, segments: [{ duration: 15, prompt: '伪造' }] });
    assert(!pForged.ok && pForged.preview.coverage.parsedShots === 22,
      'forged renderer result ignored, snapshot authoritative');
    assert.strictEqual(hash(fs.readFileSync(tasksFile)), fileHash0, 'forged preview: still no write');
    /* 声明v1即使带segments也按旧版可预览（与 revguard 同口径） */
    const pV1 = await previewH({}, { taskId: 'old-v1segs', modelKey: 'seedance-2.5' });
    assert(pV1.ok, 'declared v1 with segments preview ok: ' + JSON.stringify(pV1).slice(0, 200));
    assert.strictEqual(hash(fs.readFileSync(tasksFile)), fileHash0, 'v1 preview: no write');
    /* 未显式确认不建副本 */
    const noConfirm = await confirmH({}, { taskId: 'old-good', modelKey: 'seedance-2.5' });
    assert(!noConfirm.ok && noConfirm.code === 'rev_migration_not_confirmed', 'confirm requires confirmed:true');
    assert.strictEqual(hash(fs.readFileSync(tasksFile)), fileHash0, 'no-confirm: file hash unchanged');
    /* 四类拦截确认也不建副本、不落盘 */
    for (const [taskId, modelKey, label] of [
      ['old-coverage', 'seedance-2.5', 'coverage'],
      ['old-gap', 'seedance-2.5', 'timeline gap'],
      ['old-dev', 'seedance-2.5', 'deviation'],
      ['old-good', 'manxiaobai-kling', 'model fixed'],
    ]) {
      const r = await confirmH({}, { taskId, modelKey, confirmed: true,
        revResult: goodLegacy, segments: [{ duration: 11, prompt: '伪造' }] });
      assert(!r.ok && r.preview && !r.preview.ok, label + ' confirm blocked: ' + JSON.stringify(r).slice(0, 200));
      assert.strictEqual(hash(fs.readFileSync(tasksFile)), fileHash0, label + ' blocked: file hash unchanged');
    }
    /* 非旧版/未知模型/任务不存在拦截 */
    assert.strictEqual((await previewH({}, { taskId: 'new1', modelKey: 'seedance-2.5' })).code, 'rev_not_legacy');
    assert(!(await previewH({}, { taskId: 'old-good', modelKey: 'no-such-model' })).ok, 'unknown model blocked');
    assert.strictEqual((await confirmH({}, { taskId: 'missing', modelKey: 'seedance-2.5', confirmed: true })).code,
      'rev_source_missing');
    assert.strictEqual(hash(fs.readFileSync(tasksFile)), fileHash0, 'gate blocks: file hash unchanged');
    /* 确认才建副本：标记齐、schema2、原件条目哈希不变 */
    const c1 = await confirmH({}, { taskId: 'old-good', modelKey: 'seedance-2.5', confirmed: true });
    assert(c1.ok && c1.task && c1.task.id !== 'old-good', 'confirm creates copy: ' + JSON.stringify(c1).slice(0, 300));
    saved = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
    assert.strictEqual(saved.length, tasks.length + 1, 'exactly one copy saved');
    const copy = saved.find((t) => t.id === c1.task.id);
    assert(copy && copy.kind === 'rev' && copy.status === 'done', 'copy is done rev task');
    assert.strictEqual(copy.migratedFromLegacy, true);
    assert.strictEqual(copy.migratedFromTaskId, 'old-good');
    assert(copy.migratedAt && !isNaN(Date.parse(copy.migratedAt)), 'copy migratedAt ISO');
    assert.strictEqual(copy.revResult.migratedFromLegacy, true);
    assert.strictEqual(copy.revResult.migratedFromTaskId, 'old-good');
    assert.strictEqual(copy.revResult.migratedAt, copy.migratedAt);
    assert.strictEqual(copy.revResult.resultSchemaVersion, 2, 'copy schema upgraded to 2');
    assert(Array.isArray(copy.revResult.segments) && copy.revResult.segments.length >= 7, 'copy segments');
    assert.strictEqual(copy.revResult.segmentSeconds.length, copy.revResult.segments.length,
      'copy segmentSeconds aligned');
    assert.strictEqual(copy.revResult.legacyPrompt, goodLegacy.prompt, 'copy keeps legacy prompt trace');
    const origSaved = saved.find((t) => t.id === 'old-good');
    assert.strictEqual(hash(origSaved), origEntryHash, 'original task entry hash unchanged after confirm');
    assert(!origSaved.revResult.segments && !origSaved.migratedFromLegacy, 'original untouched, no segments/marks');
    /* 重复确认不重复建副本 */
    const hashAfterCopy = hash(fs.readFileSync(tasksFile));
    const c2 = await confirmH({}, { taskId: 'old-good', modelKey: 'seedance-2.5', confirmed: true });
    assert(c2.ok && c2.alreadyMigrated && c2.task.id === copy.id, 'second confirm returns existing copy');
    assert.strictEqual(hash(fs.readFileSync(tasksFile)), hashAfterCopy, 'second confirm: no duplicate write');
    console.log('v71537-legacy-preview PASS (默认不迁移/预览不落盘/确认建副本标记齐/原件哈希不变/四类拦截)');
  } finally {
    Module._load = origLoad;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error('FAIL', e && e.stack || e); process.exit(1); });

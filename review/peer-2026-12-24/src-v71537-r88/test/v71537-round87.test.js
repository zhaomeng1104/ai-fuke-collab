'use strict';
/* round-87：DSH22+WorkBuddy23 复验修复行为测试。0付费。
   - 真实 ipcMain handler 入口：mock electron 捕获 main.js 注册的
     estimate-gen/create-tasks/start-task 回调并直接调用（绕过 UI）。
   - useProd=false 全链路 refImages=[]；true 带图。
   - 单段估价失效来源 0 网络（handler 在网络前拦截）。
   - 脚本加载顺序 + vm 模拟 window.RevBinding。
   - 迟到事件/dirty/缓存指纹：rev-binding 纯逻辑 + app 源码关键行断言
     （DOM 点击全链未测，边界明示于 round-87 报告）。 */
const fs = require('fs'), assert = require('assert'), os = require('os'),
  path = require('path'), vm = require('vm'), Module = require('module');
const guard = require('../src/revguard');
const RB = require('../src/renderer/rev-binding');

/* --- 1. useProd=false 全链路 refImages=[]，true 带图 --- */
const mkTask = (useProd) => ({ id: 'n1', kind: 'rev', status: 'done', sourceDuration: 20,
  kindData: { useProd, prodImgs: ['/x/b.jpg', '/x/c.jpg'] },
  revResult: { resultSchemaVersion: 2, prompt: '包', analyzedAt: 't1', info: { duration: 20 },
    segments: [{ duration: 10, prompt: '段一' }, { duration: 10, prompt: '段二' }] } });
const model = { name: 'Seedance', secondsMin: 4, secondsMax: 30 };
const draft = { duration: 10, revSourceTaskId: 'n1',
  kindData: { prompt: '改过', revRegen: true, revSourceTaskId: 'n1' }, refImages: [{ path: '/evil.jpg' }] };
let req = guard.validateRevRequest([mkTask(false)], draft, model, () => true);
assert(req.ok && req.refImages.length === 0, 'useProd=false+2图 → refImages=[]，实际 ' + JSON.stringify(req.refImages));
req = guard.validateRevRequest([mkTask(true)], draft, model, () => true);
assert(req.ok && req.refImages.length === 2 && req.refImages[0].path === '/x/b.jpg', 'useProd=true 带快照图');
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/app.js'), 'utf8');
assert(appSrc.includes('var revImgs2 = revState.useProd ?'), 'renderer 多段按 useProd');
assert(appSrc.includes('var revImgs = revState.useProd ?'), 'renderer 单段按 useProd');

/* --- 2. 单段估价字段 + 缓存指纹 --- */
assert(/revEst = requestUnitEst\('rev', \{ revRegen: !!snap, revSourceTaskId: snap \? snap\.id : null, revFingerprint:/.test(appSrc),
  '单段 requestUnitEst 传 revRegen/revSourceTaskId/revFingerprint');
assert(appSrc.includes("params.revFingerprint || ''"), '估价缓存键含 fingerprint');
const fp1 = RB.fingerprint(mkTask(true));
const changed = mkTask(true); changed.revResult = { ...changed.revResult, analyzedAt: 't2' };
assert.notStrictEqual(fp1, RB.fingerprint(changed), '来源变化指纹变化，不复用旧估价');

/* --- 3. 迟到事件/dirty 三场景（纯逻辑层） --- */
assert(appSrc.includes('t.id === selectedRevTaskId && !revIsDirty()) fillRevResult'),
  'onTaskChanged 仅选中且不 dirty 才回填');
assert(!appSrc.includes('(!selectedRevTaskId || (t.id === selectedRevTaskId'),
  '上传清绑定后迟到 rev done 不回填覆盖新视频');
assert(/function revIsDirty\(\) \{\s+if \(selectedRevTaskId\)/.test(appSrc) &&
  appSrc.includes('无选中态手改草稿也保护'), '无选中态草稿纳入 dirty');
assert(appSrc.includes("regenBtn.disabled = missingSrc"), 'sourceVideoMissing 禁用 revRegenBtn');

/* --- 4. 脚本加载顺序 + vm window.RevBinding --- */
const html = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/index.html'), 'utf8');
assert(html.indexOf('rev-binding.js') > -1 &&
  html.indexOf('rev-binding.js') < html.indexOf('src="app.js"'), 'index.html 先加载 rev-binding.js 再 app.js');
const sandbox = { window: {}, self: {} };
sandbox.self = sandbox.window;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/rev-binding.js'), 'utf8'), sandbox);
assert(sandbox.window.RevBinding && typeof sandbox.window.RevBinding.makeSnapshot === 'function',
  'window.RevBinding 存在');
const snap = sandbox.window.RevBinding.makeSnapshot(mkTask(true), 1);
assert(snap && snap.id === 'n1' && snap.sourceFingerprint, 'makeSnapshot 可调用不 TypeError');

/* --- 5. 真实 ipcMain handler 入口（mock electron 捕获注册回调） --- */
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-r87-'));
  const imgB = path.join(tmp, 'b.jpg'), imgC = path.join(tmp, 'c.jpg');
  fs.writeFileSync(imgB, 'x'); fs.writeFileSync(imgC, 'x');
  const legacy = { id: 'old1', kind: 'rev', status: 'done', sourceDuration: 100.4,
    kindData: { useProd: true, prodImgs: [imgB] },
    revResult: { prompt: '一段100.4秒', info: { duration: 100.4 } } };
  const fresh = { id: 'new1', kind: 'rev', status: 'done', sourceDuration: 20,
    kindData: { useProd: false, prodImgs: [imgB, imgC] },
    revResult: { resultSchemaVersion: 2, prompt: '包', analyzedAt: 't1', info: { duration: 20 },
      segments: [{ duration: 10, prompt: '段一' }, { duration: 10, prompt: '段二' }] } };
  /* round-88：g1 用真实 createGenerationTasks 落盘结构——sourceDuration
     + segments，无 duration 字段（旧 fixture 手写 duration:10 漏了回归） */
  const genTask = { id: 'g1', kind: 'gen', status: 'waiting', modelKey: 'wan-3.0',
    sourceDuration: 10, segments: [10], files: { video: '', refList: ['/stale.jpg'] },
    kindData: { revRegen: true, revSourceTaskId: 'new1', prompt: '改过' } };
  const fresh2 = { id: 'new2', kind: 'rev', status: 'done', sourceDuration: 20,
    kindData: { useProd: true, prodImgs: [imgB, imgC] },
    revResult: { resultSchemaVersion: 2, prompt: '包', analyzedAt: 't1', info: { duration: 20 },
      segments: [{ duration: 10, prompt: '段一' }, { duration: 10, prompt: '段二' }] } };
  const genTask2 = { id: 'g2', kind: 'gen', status: 'waiting', modelKey: 'wan-3.0',
    sourceDuration: 10, segments: [10], files: { video: '', refList: [imgB] },
    kindData: { revRegen: true, revSourceTaskId: 'new2', prompt: '改过' } };
  fs.writeFileSync(path.join(tmp, 'tasks.json'), JSON.stringify([legacy, fresh, fresh2, genTask, genTask2]));
  const handlers = {};
  class FakeWindow {
    constructor() { this.webContents = { on() {}, once() {}, send() {}, setWindowOpenHandler() {} }; }
    on() {} once() {} loadFile() {} isDestroyed() { return false; } show() {} focus() {}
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
    await new Promise((r) => setTimeout(r, 300)); /* whenReady 初始化 store */
    assert(handlers['estimate-gen'] && handlers['create-tasks'] && handlers['start-task'],
      '真实 handler 已注册');
    /* 单段估价失效来源：handler 网络前拦截（无 key 也先报 legacy 而非无 key） */
    const est = await handlers['estimate-gen']({}, { modelKey: 'seedance-2.5', seconds: 10,
      prompt: '改过', revRegen: true, revSourceTaskId: 'old1' });
    assert(!est.ok && est.code === 'rev_legacy', '单段估价 legacy 拦截: ' + JSON.stringify(est));
    const est2 = await handlers['estimate-gen']({}, { modelKey: 'seedance-2.5', seconds: 10,
      prompt: '改过', revRegen: true, revSourceTaskId: 'missing' });
    assert(!est2.ok && est2.code === 'rev_source_missing', '失效来源估价拦截 0 网络');
    /* create-tasks useProd=false：建任务后 refList 为空（不强制写回商品图） */
    const created = await handlers['create-tasks']({}, { kind: 'gen', modelKey: 'wan-3.0',
      duration: 10, count: 1, ratio: '9:16', quality: '720p', confirmed: true,
      refImages: [{ path: imgB }], revSourceTaskId: 'new1',
      kindData: { prompt: '改过', revRegen: true, revSourceTaskId: 'new1' } });
    assert(created.ok, 'create-tasks 放行: ' + JSON.stringify(created).slice(0, 300));
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'tasks.json'), 'utf8'));
    const gen = saved.find((t) => t.kind === 'gen' && t.id !== 'g1');
    assert(gen, '新 gen 任务已落盘');
    assert(!gen.files || !gen.files.refList || gen.files.refList.length === 0,
      'useProd=false 落盘 refList 空，实际 ' + JSON.stringify(gen.files));
    /* start-task 写回：g1 旧 refList 被 guard refImages=[] 覆盖后才执行/排队 */
    const started = await handlers['start-task']({}, 'g1');
    const saved2 = JSON.parse(fs.readFileSync(path.join(tmp, 'tasks.json'), 'utf8'));
    const g1 = saved2.find((t) => t.id === 'g1');
    assert(g1.files && Array.isArray(g1.files.refList) && g1.files.refList.length === 0,
      'start-task guard refImages 写回 refList=[]，实际 ' + JSON.stringify(g1.files) +
      ' started=' + JSON.stringify(started).slice(0, 200));
    /* round-88 单段创建→start-task：真实落盘结构无 duration 不被拦死 */
    assert(!('duration' in gen) && gen.sourceDuration === 10, '真实落盘 sourceDuration 无 duration');
    const startedGen = await handlers['start-task']({}, gen.id);
    assert(startedGen.ok, '单段 revRegen start-task 成功: ' + JSON.stringify(startedGen).slice(0, 200));
    /* g2 refList 原为外部源路径且数量不符 → 按快照重抄到任务目录副本 */
    const started2 = await handlers['start-task']({}, 'g2');
    assert(started2.ok, 'g2 start-task 成功: ' + JSON.stringify(started2).slice(0, 200));
    const saved3 = JSON.parse(fs.readFileSync(path.join(tmp, 'tasks.json'), 'utf8'));
    const g2 = saved3.find((t) => t.id === 'g2');
    assert(g2.files.refList.length === 2 && g2.files.refList.every((pp) =>
      pp.includes(path.join('tasks', 'g2')) && fs.existsSync(pp)),
      'refList 为任务目录副本而非源绝对路径: ' + JSON.stringify(g2.files.refList));
    assert(!g2.files.refList.includes(imgB), 'refList 不含原始源路径');
    /* 重启 runTaskById 路径：guardRevStart 纯函数对真实结构放行不 failed */
    const { guardRevStart } = require('../src/revguard');
    const restart = guardRevStart(saved3, g2, { name: 'Wan', secondsMin: 4, secondsMax: 30 },
      (pp) => fs.existsSync(pp));
    assert(restart.ok, '重启 guardRevStart 真实结构放行: ' + JSON.stringify(restart).slice(0, 200));
    console.log('v71537-round87 PASS (handler入口/useProd全链/单段估价/迟到dirty/缓存指纹/脚本顺序)');
  } finally {
    Module._load = origLoad;
  }
})().catch((e) => { console.error('FAIL', e && e.stack || e); process.exit(1); });

/**
 * AI 批量复刻 v1.0.0 — 桌面客户端主进程
 * Electron + 原生 HTML/CSS/JS；无账号、无卡密、无登录，打开即用。
 * 不调用 vip.huuyu.cn，不复制三聚代码。生成只走用户自己的 zzai.app key，
 * 在本机直接调所选模型（默认 Wan 3.0；另有 Seedance 2.5 / 2.0 / 2.0 Fast /
 * MiniMax-H3，见 src/models.js、src/zzai.js、src/pipeline.js）。
 * API key 只存在本机 userData/settings.json，绝不打印到日志、绝不外发。
 */
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, safeStorage, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const startupGuard = require('./startup-guard');
const autoReconcile = require('./auto-reconcile');

/* ---------- v7.15.19 软件渲染兜底（必须在 app ready 前、其它模块加载前） ----------
 * round24 实锤：Electron45/37 在 RX 560 XT 老驱动上 GPU 进程 exit5 反复崩，
 * 达阈值触发 Chromium 内置 FATAL 杀全进程，应用层监听拦不住。
 * 本版每次启动默认纯软件渲染：disableHardwareAcceleration + 全套开关
 * （v7.15.18：移除 disable-software-rasterizer 白屏元凶与
 * disable-gpu-process-crash-limit 空转元凶，加 disable-gpu-sandbox）。
 * 开关清单与依据见 startup-guard.js SOFTWARE_RENDER_SWITCHES。
 * process.env 注入不能给 Chromium 加开关，故用 appendSwitch（ready 前
 * 官方注入点）。显式 --enable-gpu 可恢复硬件加速。 */
const userDataDirEarly = (() => { try { return app.getPath('userData'); } catch { return ''; } })();
function slog(msg) { if (userDataDirEarly) startupGuard.appendStartupLog(userDataDirEarly, msg); console.log('[startup] ' + msg); }
const softwareRender = startupGuard.shouldUseSoftwareRender(process.argv);
if (softwareRender) {
  try {
    app.disableHardwareAcceleration();
    for (const [sw, val] of startupGuard.SOFTWARE_RENDER_SWITCHES) {
      try { if (val === undefined) app.commandLine.appendSwitch(sw); else app.commandLine.appendSwitch(sw, val); } catch {}
    }
    slog('v' + require('../package.json').version + ' 纯软件渲染启动 switches=' + startupGuard.SOFTWARE_RENDER_SWITCHES.map((s) => '--' + s.join('=')).join(' '));
  } catch (e) { slog('纯软件渲染开关注入失败: ' + e.message); }
} else {
  slog('显式 --enable-gpu：恢复硬件加速启动（启动期 GPU 崩将自动回落软件渲染）');
}
if (startupGuard.hasArg(process.argv, '--gpu-auto-fallback')) {
  slog('GPU 自动回落：硬件加速启动失败，本进程已切换纯软件渲染');
}
slog('argv=' + JSON.stringify(process.argv));

const { Store } = require('./store');
const zzai = require('./zzai');
const models = require('./models');
const media = require('./media');
const reverse = require('./reverse');
const revguard = require('./revguard');
const douyinParse = require('./douyin-parse');
const { planSegments, planLongSegments, planSegmentsForVideo, resolveMode, splitScriptLong, splitScript, exactCost, segSum, fmtDur } = require('./planner');
const { Pipeline, adoptLocalFinal, probeVideoWithTimeout } = require('./pipeline');
const cangyuan = require('./cangyuan');
const manxiaobai = require('./manxiaobai');
const tplDecompose = require('./templateDecompose');
const accountBalance = require('./account-balance');
const jobState = require('./job-state');
const updater = require('./updater');
const localAsr = require('./local-asr');
const qualityCheck = require('./quality-check');

const APP_VERSION = require('../package.json').version;
let mainWindow = null;
let store = null;
const runningTasks = new Map(); // taskId -> pipeline/claim：多任务并行注册表
const runningCangyuan = runningTasks; // 旧名别名（同表，兼容既有引用）
const taskQueue = []; // 超并发上限的排队任务 id（有空位自动启动，不用手动点）
function taskConcurrencyLimit() { const n = parseInt(store && store.settings.taskConcurrency, 10); return isFinite(n) ? Math.min(30, Math.max(1, n)) : 20; }
function drainTaskQueue() {
  while (taskQueue.length && runningTasks.size < taskConcurrencyLimit()) {
    const id = taskQueue.shift();
    const t = store.tasks.find((x) => x.id === id);
    if (!t || t.status === 'running' || t.status === 'done') continue;
    /* 按 kind 分发：排队反推走 runReverseTask、画质提升走
       runEnhanceQueue，绝不能都塞给 runTaskById——rev/enh 会误入
       复刻流水线（反推任务被当复刻提交扣费）。 */
    if (t.kind === 'rev') {
      runReverseTask(id).catch((e) => slog('runReverseTask 异常: ' + (e && e.stack || e))).finally(() => drainTaskQueue());
    } else if (t.kind === 'enh') {
      runEnhanceQueue().catch((e) => slog('runEnhanceQueue 异常: ' + (e && e.stack || e))).finally(() => drainTaskQueue());
    } else {
      runTaskById(id).catch((e) => slog('runTaskById 异常: ' + (e && e.stack || e))).finally(() => drainTaskQueue());
    }
  }
}
function enqueueTask(id) {
  if (!taskQueue.includes(id)) taskQueue.push(id);
  const t = store.tasks.find((x) => x.id === id);
  if (t && t.status !== 'running' && t.status !== 'done') {
    t.stage = '排队中'; t.stageNote = '同时生成上限 ' + taskConcurrencyLimit() + ' 条，排队第 ' + (taskQueue.indexOf(id) + 1) + ' 位，有空位自动开始，不用手动点';
    store.saveTasks(); send('task:changed', publicTask(t));
  }
  drainTaskQueue();
}
let tray = null; // N-05：系统托盘（关窗口不退出，主进程继续跑）
let isQuitting = false; // 点托盘“退出”或 Cmd+Q 时才真正退出
let trayBalloonShown = false;
let trayState = 'idle'; // idle | running | done
let trayStatusLine = '空闲';

/* ---------- 启动自愈（修“点了没反应”） ----------
 * v7.15.18 起软件渲染开关已在文件顶部无条件注入（见上），此处只保留
 * flag 记录与崩溃降级：GPU 进程理论上不再启动；若仍崩，写 flag、
 * 不重启不退出，有限重启恢复 FATAL 刹车，崩溃日志限流防空转。 */
const gpuFlagFile = userDataDirEarly ? path.join(userDataDirEarly, 'disable-gpu.flag') : '';
const gpuFlagExists = !!(gpuFlagFile && fs.existsSync(gpuFlagFile));
let gpuCrashCount = 0;
let gpuSafeModePrompted = false;
const processStartedAt = Date.now();
let mainWindowShown = false;
let gpuFallbackStarted = false;
process.on('uncaughtException', (e) => { slog('uncaughtException: ' + (e && e.stack || e)); });
process.on('unhandledRejection', (e) => { slog('unhandledRejection: ' + (e && e.stack || e)); });
app.on('child-process-gone', (_e, details) => {
  if (!(details && details.type === 'GPU' && gpuCrashCount >= 3 && (gpuCrashCount + 1) % 100 !== 0)) {
    slog('child-process-gone: ' + JSON.stringify(details));
  }
  // v7.15.14：GPU 崩溃只降级、绝不 relaunch/exit（旧逻辑在必崩驱动上
  // 形成启动死循环）。写 flag 让下次启动直接软件渲染；本进程继续活，
  // 窗口/托盘照常，渲染失败由 did-fail-load 有限重试兜底。
  // v7.15.19（round34）：显式 --enable-gpu 且启动期 GPU 第一次崩，一次性
  // relaunch 成软件模式。默认启动/已回落/稳定期崩不走这里（见
  // startup-guard.gpuFallbackDecision），绝不重演 v7.15.14 死循环。
  if (!gpuFallbackStarted && startupGuard.gpuFallbackDecision(details, process.argv, Date.now() - processStartedAt, mainWindowShown) === 'relaunch-fallback') {
    gpuFallbackStarted = true;
    gpuCrashCount++;
    try { if (gpuFlagFile) fs.writeFileSync(gpuFlagFile, String(Date.now())); } catch {}
    const fallbackArgs = startupGuard.buildFallbackArgs(process.argv);
    slog('GPU 启动期崩溃（--enable-gpu）：自动回落软件渲染，relaunch args=' + JSON.stringify(fallbackArgs));
    try { app.relaunch({ args: fallbackArgs }); } catch (e) { slog('GPU 回落 relaunch 失败: ' + e.message); }
    // 先释放单实例锁再退出，否则新进程可能因旧锁未释放被判第二实例退出。
    try { app.releaseSingleInstanceLock(); } catch {}
    app.exit(0);
    return;
  }
  if (startupGuard.gpuCrashAction(details, process.argv, gpuFlagExists) === 'degrade') {
    gpuCrashCount++;
    const logAction = startupGuard.gpuCrashLogAction(gpuCrashCount);
    if (logAction === 'log') {
      try { if (gpuFlagFile) fs.writeFileSync(gpuFlagFile, String(Date.now())); } catch {}
      slog('GPU 进程异常第 ' + gpuCrashCount + ' 次：已写禁用标记，本进程降级继续运行，不重启不退出');
    } else if (logAction === 'summary') {
      slog('GPU 进程异常累计 ' + gpuCrashCount + ' 次（日志限流：仅前3次与每100次记录，不再逐次写flag/日志防空转）');
    }
    // 中级修复（round22b 代码审）：必崩机器首启无 flag，降级标记本进程
    // 不生效，窗口可能白屏，用户只能猜着重启。首次降级弹一次明确提示。
    if (startupGuard.shouldPromptGpuSafeModeRestart(gpuFlagExists, gpuSafeModePrompted)) {
      gpuSafeModePrompted = true;
      const showSafeModePrompt = () => {
        dialog.showMessageBox({
          type: 'warning',
          title: 'AI 批量复刻',
          message: '已切换安全模式，请重启生效',
          detail: '检测到显卡进程异常，已切换为软件渲染安全模式。本次窗口可能白屏或卡顿，请关闭软件后重新打开，重新打开后即按安全模式正常运行。',
          buttons: ['知道了', '现在关闭软件'],
          defaultId: 0,
          cancelId: 0,
        }).then((r) => { if (r && r.response === 1) app.quit(); }).catch(() => {});
      };
      if (app.isReady()) showSafeModePrompt();
      else app.once('ready', showSafeModePrompt);
    }
  }
});
const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) { slog('已有实例在运行，本次启动退出并唤起旧窗口'); app.quit(); }
app.on('second-instance', () => { slog('收到第二次启动，唤起窗口'); if (app.isReady()) showMainWindow(); });

function send(channel, data) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
}

/* ---------- IPC 入参校验工具（渲染层入参一律不可信） ---------- */
function isPlainObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
/* 未知 modelKey 拦截：getModel 对未知 key 回落默认 Wan 只适合展示，
   建任务/改任务/反推先 isKnownModel 把关，写错线路绝不静默按 Wan
   建任务扣费。没传 modelKey 的老草稿保留默认（渲染层现都显式传）。 */
function unknownModelError(modelKey) {
  if (modelKey === undefined || modelKey === null || modelKey === '') return '';
  return models.isKnownModel(modelKey) ? ''
    : '模型不对：' + modelKey + ' 不在模型表里，已拦下未建任务、未扣费（不回落 Wan 3.0）';
}
/* estCost/maxCost 负数/NaN 拦截：NaN 落盘会污染费用显示与闸门比较
   （NaN 比较恒 false，超限闸门失效），负数同理。estCost 须有限≥0，
   maxCost 须有限>0；没传/null/空串 = 未设，不拦。 */
function costFieldsError(o) {
  const src = o || {};
  if (src.estCost !== undefined && src.estCost !== null && src.estCost !== '') {
    const n = Number(src.estCost);
    if (!isFinite(n) || n < 0) return '预计费用不对（' + src.estCost + '），已拦下未建任务、未扣费';
  }
  if (src.maxCost !== undefined && src.maxCost !== null && src.maxCost !== '') {
    const n = Number(src.maxCost);
    if (!isFinite(n) || n <= 0) return '费用上限不对（' + src.maxCost + '，须大于 0），已拦下未建任务、未扣费';
  }
  return '';
}

/* ---------- 付费管线残留修复的纯函数（v7.15.7，专项测试直接抽取真跑） ---------- */
/* 段文件完成判定：存在且非空才算完成。旧版 fs.existsSync 把下载中断
   留下的 0 字节段文件当完成，拼接时才爆/出坏片，还不再重下载。 */
function segFileReady(p) {
  try { return fs.statSync(p).size > 0; } catch { return false; }
}
function roundCent(n) { return Math.round((Number(n) || 0) * 100) / 100; }
/* 附加费（拆解费/编导费）：渲染层建任务时 estCost 已是总价
   （模板 = plan.cost + 约¥0.20/条数，编导 = sdPlan.cost + sdDirectorFee()），
   运行时只算得出生成费 plan.cost。附加费优先取显式字段（编导 usage
   实算落 kindData.directorFeeEst），没有就用 estCost 与生成费的差额
   反推；差额 >¥0.50 说明 estCost 是旧口径/旧参数的预估，不当附加费编造。 */
function extraFeeOf(task, genCost, explicitOnly) {
  const kd = (task && task.kindData) || {};
  const decompNotExecuted = kd.decomposeExecuted === false;
  const explicit = [kd.directorFeeEst, decompNotExecuted ? 0 : kd.decomposeFeeEst, kd.extraFeeEst,
    task && task.directorFeeEst, decompNotExecuted ? 0 : (task && task.decomposeFeeEst), task && task.extraFeeEst]
    .map(Number).find((v) => isFinite(v) && v > 0 && v <= 0.5);
  if (explicit) return roundCent(explicit);
  if (explicitOnly || decompNotExecuted) return 0; // 未执行拆解不收分解费，也不从差额反推编造
  const est = Number(task && task.estCost);
  if (!isFinite(est)) return 0;
  const diff = roundCent(est - (Number(genCost) || 0));
  return diff > 0 && diff <= 0.5 ? diff : 0;
}
/* 总价 = 生成费 + 附加费（与渲染层 sdPlan.cost + sdDirectorFee() 同口径）。
   卡片预计费用（estCost）与资金明细实扣（spent）都写这个总价，不再被
   plan.cost 覆盖少报拆解/编导费。 */
function totalWithExtraFee(task, genCost, explicitOnly) {
  const extraFee = extraFeeOf(task, genCost, explicitOnly);
  return { extraFee, total: roundCent((Number(genCost) || 0) + extraFee) };
}
/* 剩余待付生成费：已完成段、已有平台任务号的段都已付/已预扣，
   附加费（拆解/编导）在建任务前已发生——剩余费用闸门只算还没提交的
   段，不拿总价重复卡余额/上限。 */
function remainingGenCost(segmentSeconds, segCost, doneFlags, remoteIds) {
  let sum = 0;
  (segmentSeconds || []).forEach((_, i) => {
    if (!(doneFlags && doneFlags[i]) && !(remoteIds && remoteIds[i])) sum += Number(segCost(i)) || 0;
  });
  return roundCent(sum);
}
/* 反推付费封顶（v7.15.22 定稿，v7.15.35 文案与公式对齐）：ASR 封顶
   ¥0.30 + 整视频视觉封顶 ¥0.30，合计封顶 ¥0.60。视觉公式整视频
   ¥0.02+时长×¥0.007/秒（非逐镜），文案同口径。反推限
   ≤180秒/≤150MB/≤60镜（media.validateReverseInput），超封顶/用户
   maxCost 更低时不调付费部分、明示构成。 */
const REV_PAID_CAP_YUAN = 0.60;
const REV_ASR_CAP_YUAN = 0.30;
const REV_VISION_CAP_YUAN = 0.30;
const REV_VISION_YUAN_PER_SHOT = 0.005;
function estimateReverseCost(o) {
  const opts = o || {};
  const dur = Math.max(0, Number(opts.durationSec) || 0);
  const shots = Math.max(0, Math.min(60, parseInt(opts.shotCount, 10) || 0));
  const paid = !!opts.hasKey;
  const rawAsr = paid && opts.hasAudio && !opts.localAsr
    ? roundCent((dur / 60) * 0.10) : 0;
  const rawVision = paid ? roundCent(0.02 + dur * 0.007) : 0; /* v7.15.33 整视频分析：15秒约¥0.13（探针5秒¥0.019外推），非逐镜 */
  const asr = Math.min(rawAsr, REV_ASR_CAP_YUAN);
  const vision = Math.min(rawVision, REV_VISION_CAP_YUAN);
  const total = roundCent(asr + vision);
  const rawTotal = roundCent(rawAsr + rawVision);
  const cap = isFinite(Number(opts.maxCost)) && Number(opts.maxCost) > 0
    ? Number(opts.maxCost) : REV_PAID_CAP_YUAN;
  return {
    asr, vision, total, rawAsr, rawVision, rawTotal, cap,
    asrCap: REV_ASR_CAP_YUAN, visionCap: REV_VISION_CAP_YUAN,
    /* v7.15.36 误拦修复：封顶后 total 才是闸门口径。100秒本地转写
       rawVision=¥0.72 被封顶到 ¥0.30、total=¥0.30≤¥0.60 却因 rawTotal
       >0.60 被拦下（用户截图）。只按封顶后 total 与上限比。 */
    overCap: total > cap,
    durationSec: Math.round(dur), shotCount: shots,
    note: '预计费用封顶约 ¥' + total.toFixed(2) + '（ASR ¥' + asr.toFixed(2)
      + '，封顶¥0.30：约 ¥0.10/分钟 × ' + (dur / 60).toFixed(1) + ' 分钟'
      + (opts.localAsr ? '，本地转写免费' : '')
      + '；整视频视觉 ¥' + vision.toFixed(2) + '，封顶¥0.30：¥0.02 + '
      + Math.round(dur) + ' 秒 × ¥0.007/秒），闸门上限 ¥' + cap.toFixed(2)
      + '，以 zzai 账单为准',
  };
}
/* 任务目录只能是 tasksDir 下一层、名字为合法 id：delete/clear 旧版
   path.join(tasksDir, id) 直接 rmSync，id 含 ../ 能递归删任意目录。 */
function safeTaskDir(id) {
  if (!store || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) return null;
  const base = path.resolve(store.tasksDir);
  const dir = path.resolve(base, id);
  return path.dirname(dir) === base ? dir : null;
}
function removeTaskDir(id) {
  const dir = safeTaskDir(id);
  if (!dir) { slog('拒绝删除非法任务目录 id=' + String(id).slice(0, 40)); return false; }
  try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; }
}
function validTplId(tplId) {
  return /^[A-Za-z0-9_-]{1,64}$/.test(String(tplId === null || tplId === undefined ? '' : tplId));
}
/* 外链只放行 zzai 官网 https：渲染层 target=_blank / 导航一律不许把
   主窗口带到远程页（远程页会拿到 preload 暴露的 window.api）。 */
function isAllowedExternalUrl(u) {
  try {
    const url = new URL(String(u || ''));
    return url.protocol === 'https:' && (url.hostname === 'zzai.app' || url.hostname.endsWith('.zzai.app') || url.hostname === 'ai.cangyuansuanli.cn' || url.hostname === 'api.manxiaobai.online' || url.hostname === 'ckb.ai5522.com' || url.hostname.endsWith('.ai5522.com'));
  } catch { return false; }
}
/* safeStorage 注入 Store：可用才加密落盘密钥/令牌，不可用如实明文+0600 */
function makeSecretCipher() {
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return null;
    return {
      encrypt: (plain) => safeStorage.encryptString(String(plain)).toString('base64'),
      decrypt: (b64) => safeStorage.decryptString(Buffer.from(String(b64), 'base64')),
    };
  } catch { return null; }
}

/* 已删除的任务不再往界面推送，避免跑完又冒出来 */
function sendTaskChangedIfAlive(t) {
  if (store && store.tasks.some((x) => x.id === t.id)) send('task:changed', publicTask(t));
}

/* ---------- N-05 托盘后台 + 任务栏进度 ---------- */
// 任务栏进度条（Windows）：窗口关到托盘后也能从任务栏看到生成进度；
// p 为 0–100，null/undefined 清除进度条
function setTaskbarProgress(p) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setProgressBar(p === null || p === undefined ? -1 : Math.max(0, Math.min(1, p / 100)));
  } catch { /* 某些平台不支持时不影响生成 */ }
}

function trayIconPath(isRunning) {
  return path.join(__dirname, 'assets', isRunning ? 'tray-running.png' : 'tray.png');
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: 'AI 批量复刻 — ' + (trayStatusLine || '空闲'), enabled: false },
    { type: 'separator' },
    { label: '打开窗口', click: () => showMainWindow() },
    { type: 'separator' },
    { label: '退出', click: () => { isQuitting = true; app.quit(); } },
  ]);
}

// 托盘状态：running 生成中 / done 已完成 / idle 空闲；图标、悬停提示、菜单首行都跟着变
function setTrayStatus(state, line) {
  const changed = state !== trayState;
  trayState = state;
  if (line !== undefined) trayStatusLine = line;
  if (!tray) return;
  try {
    tray.setToolTip('AI 批量复刻' + (trayStatusLine ? ' — ' + trayStatusLine : ''));
    if (changed) {
      const icon = nativeImage.createFromPath(trayIconPath(state === 'running'));
      if (!icon.isEmpty()) tray.setImage(icon);
    }
    tray.setContextMenu(buildTrayMenu());
  } catch { /* 托盘在某些平台不可用时不影响生成 */ }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) { createWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  if (tray) return;
  try {
    let icon = nativeImage.createFromPath(trayIconPath(false));
    if (icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'app-icon.png'));
    tray = new Tray(icon);
    tray.setToolTip('AI 批量复刻 — 空闲');
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
    console.log('[N-05] 托盘已创建：关窗口后继续在后台生成，点托盘图标可重新打开');
  } catch (e) {
    // 没有系统托盘的环境（如无托盘的 Linux 桌面）也不影响生成，只是没有托盘图标
    console.error('[N-05] 创建托盘失败（不影响生成）:', e.message);
    tray = null;
  }
}

function defaultOutputDir() {
  try { return path.join(app.getPath('videos'), 'AI批量复刻-成片'); }
  catch { return path.join(app.getPath('downloads'), 'AI批量复刻-成片'); }
}

function publicTask(t) {
  const c = { ...t };
  delete c.files; // 内部路径不直接暴露给渲染进程以外的用途（渲染进程仍需显示文件名，用下面的字段）
  c.sourceName = t.sourceName || '';
  /* 反推源视频恢复：只暴露经存在性校验的 sourceVideo，旧任务无路径为 null 降级只读 */
  const kd0 = t.kindData || {};
  const srcV = kd0.videoPath || (t.files && t.files.video) || null;
  c.sourceVideo = (srcV && fs.existsSync(srcV)) ? srcV : null;
  c.sourceVideoMissing = !!srcV && !c.sourceVideo;
  c.voiceSample = t.voiceSample || '';
  c.refNames = t.refNames || {};
  try { c.jobUnknownSlots = jobState.unknownSlots(t); } catch { c.jobUnknownSlots = []; }
  // 成片文件是否真在本机：渲染层据此决定预览/下载按钮，文件丢了不留黑屏假卡
  // 单次 stat（原 exists+stat 两次同步系统调用，任务多/盘慢时堵主进程）
  try { c.outputExists = !!(t.outputPath && fs.statSync(t.outputPath).size > 0); }
  catch { c.outputExists = false; }
  // 已有平台任务号但本机没成片：界面按钮显示「拉取成片」，明示不重复提交
  const ledgerRemote = Object.values(t.attemptLedger || {}).some((r) => r && r.remoteTaskId && ['submitting', 'submitted', 'polling', 'downloading', 'succeeded'].includes(r.state));
  c.hasRemoteTask = !!(ledgerRemote || t.zzaiTaskId
    || Object.values(t.segmentTaskIds || {}).some(Boolean)
    || (Array.isArray(t.externalTaskIds) && t.externalTaskIds.some(Boolean)));
  return c;
}

function publicSettings() {
  return {
    obReady: store.obReady,
    obStep: store.obStep,
    outputDir: store.outputDir,
    quality: store.settings.quality || '768p',
    ratio: store.settings.ratio || '9:16',
    // v7.7：1:1 生成方式（serial 逐段 / parallel 一起），渲染层据此恢复开关
    r11GenMode: store.settings.r11GenMode === 'parallel' ? 'parallel' : 'serial',
    maskedKey: store.maskedKey(),
    hasKey: !!store.apiKey,
    // v7.8：沧元 HappyWan 线 key 状态（只给遮罩与有无，不给完整 key）
    maskedCangyuanKey: store.maskedCangyuanKey(),
    hasCangyuanKey: !!store.cangyuanApiKey,
    providerKeys: {
      cangyuanVideo: { masked: store.maskedProviderKey('cangyuan', 'video'), has: !!store.getProviderKey('cangyuan', 'video') },
      cangyuanSmart: { masked: store.maskedProviderKey('cangyuan', 'smart'), has: !!store.getProviderKey('cangyuan', 'smart') },
      manxiaobaiSeedance: { masked: store.maskedProviderKey('manxiaobai', 'seedance'), has: !!store.getProviderKey('manxiaobai', 'seedance') },
      manxiaobaiVideo: { masked: store.maskedProviderKey('manxiaobai', 'video'), has: !!store.getProviderKey('manxiaobai', 'video') },
      liangzi86318: { masked: store.maskedProviderKey('liangzi86318', 'default'), has: !!store.getProviderKey('liangzi86318', 'default') },
    },
    cangyuanConcurrency: cangyuan.clampConcurrency(store.settings.cangyuanConcurrency),
    taskConcurrency: taskConcurrencyLimit(),
    // v7.13.9 平台总余额账户令牌状态：只给 has/masked/userId，绝不回完整令牌
    accountAccess: store.publicAccountAccess(),
    // 密钥落盘方式：safeStorage=系统加密，plaintext=本机无加密能力、明文+0600（如实标）
    secretStorage: store.secretStorage || 'plaintext',
    baseUrl: store.settings.baseUrl || zzai.DEFAULT_BASE,
    userTpls: store.userTpls,
    // 模型选择（渲染进程据此画模型卡片；人脸一栏写 2026-12-06 真 key 实测结论）
    models: Object.values(models.MODELS).sort((a, b) => a.rank - b.rank).map((m) => ({
      key: m.key, name: m.name, modelId: m.modelId, api: m.api, rank: m.rank, rankLabel: m.rankLabel,
      secondsMin: m.secondsMin, secondsMax: m.secondsMax, secondsOptions: m.secondsOptions,
      secondsAllowed: m.secondsAllowed || null, // MiniMax 系只收 5/10/15 三档，其他模型为 null
      fixedSeconds: m.fixedSeconds || null, // v7.9 沧元 kl4 固定 11 秒，界面明示且不按模板时长过滤
      resolutions: m.resolutions, billing: m.billing, priceRange: m.priceRange, face: m.face,
      supportsFace: models.supportsFace(m.key),
      isDefault11: !!m.isDefault11,
      provider: m.provider || 'zzai', group: m.group || 'zzai', groupLabel: m.groupLabel || 'zzai',
      purposes: m.purposes || ['replication', 'template', 'generation', 'product'],
      segmentSeconds: m.segmentSeconds || null, unitPrice: m.unitPrice !== undefined ? m.unitPrice : null,
      pricePerSecond: m.pricePerSecond !== undefined ? m.pricePerSecond : null,
      billingType: m.billingType || null, maxImages: m.maxImages !== undefined ? m.maxImages : null,
      maxVideos: m.maxVideos !== undefined ? m.maxVideos : null, maxAudios: m.maxAudios !== undefined ? m.maxAudios : null,
      legacy: !!m.legacy, altModelId: m.altModelId || null, altGroup: m.altGroup || null,
    })),
    defaultModelKey: models.DEFAULT_MODEL_KEY,
  };
}

function createWindow() {
  Menu.setApplicationMenu(null); // v7.15.20: 隐藏Electron默认英文菜单栏(Alt不弹英文菜单)
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1080,
    minHeight: 640,
    title: 'AI 批量复刻',
    show: false,
    backgroundColor: '#f4f5f3',
    icon: path.join(__dirname, 'assets', 'app-icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // preload 只用 contextBridge/ipcRenderer，沙箱可开；webSecurity 明示打开
      //（成片预览走 file:// 本地文件，同源策略下本机页面可加载）
      sandbox: !softwareRender, // v7.15.18: 软件模式关 renderer 沙盒（Job/LPAC 下 renderer exit5 白屏）；contextIsolation 仍开、只载本机页
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  /* 导航守卫：主窗口只许停在本机 renderer 页。拖拽链接/脚本跳转到远程
     页会让远程页拿到 preload 的 window.api（删任务/下更新包全开），
     一律拦下；zzai 官网链接改走系统浏览器打开。 */
  mainWindow.webContents.on('will-navigate', (e, url) => {
    let ok = false;
    try {
      const u = new URL(url);
      ok = u.protocol === 'file:' && decodeURIComponent(u.pathname).replace(/\//g, path.sep).endsWith(path.sep + path.join('renderer', 'index.html'));
    } catch { ok = false; }
    if (!ok) {
      e.preventDefault();
      slog('拦截主窗口导航到非本机页面: ' + String(url).slice(0, 120));
      if (isAllowedExternalUrl(url)) shell.openExternal(url).catch(() => {});
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) shell.openExternal(url).catch(() => {});
    else slog('拦截新窗口打开: ' + String(url).slice(0, 120));
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-attach-webview', (e) => { e.preventDefault(); });
  mainWindow.once('ready-to-show', () => { mainWindowShown = true; mainWindow.show(); mainWindow.focus(); slog('窗口已显示'); });
  // ready-to-show 万一不触发，3 秒后强制显示，绝不留“进程在、窗口不见”
  setTimeout(() => { if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) { mainWindowShown = true; mainWindow.show(); mainWindow.focus(); slog('窗口超时强制显示'); } }, 3000);
  let loadFailRetries = 0;
  mainWindow.webContents.on('did-finish-load', () => { loadFailRetries = 0; });
  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    slog('页面加载失败 ' + code + ' ' + desc);
    // GPU 崩溃可让首帧 loadFile ERR_FAILED；有限延迟重试，不无限刷。
    if (code !== -3 && loadFailRetries < 3 && mainWindow && !mainWindow.isDestroyed()) {
      loadFailRetries++;
      const wait = 1200 * loadFailRetries;
      slog('页面加载失败后第 ' + loadFailRetries + ' 次重试，' + wait + 'ms 后重载');
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html')).catch((e) => slog('loadFile 重试失败: ' + e.message));
        }
      }, wait);
    }
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    slog('渲染进程异常: ' + JSON.stringify(details));
    if (details.reason !== 'clean-exit' && loadFailRetries < 3 && mainWindow && !mainWindow.isDestroyed()) {
      loadFailRetries++;
      setTimeout(() => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload(); }, 1200 * loadFailRetries);
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html')).catch((e) => slog('loadFile 失败: ' + e.message));
  // N-05：点窗口 × 不退出，只藏到托盘继续跑；真正退出走托盘右键“退出”或 Cmd+Q
  mainWindow.on('close', (e) => {
    // 托盘没建起来时不许藏窗口：否则进程还在、窗口找不回，就是“点了没反应”
    if (!isQuitting && tray) {
      e.preventDefault();
      mainWindow.hide();
      if (tray && !trayBalloonShown) {
        trayBalloonShown = true;
        try { tray.displayBalloon({ title: 'AI 批量复刻已最小化到托盘', content: '关闭窗口后仍在后台继续生成，点托盘图标可重新打开；只有电脑关机/断电才会停。' }); } catch { /* 某些平台不支持气泡提示 */ }
      }
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(() => {
  slog('app ready, version=' + app.getVersion() + ', userData=' + app.getPath('userData'));
  // 权限最小化：本机界面只需要剪贴板写入（复制提示词），摄像头/麦克风/
  // 定位/通知一律拒绝，不给渲染层多余能力面。
  try {
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
      cb(permission === 'clipboard-sanitized-write');
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  } catch (e) { slog('权限处理器设置失败: ' + e.message); }
  try {
  store = new Store(app.getPath('userData'), defaultOutputDir(), { secretCipher: makeSecretCipher() });
  /* v7.15.37 定稿A：旧版反推结果只读/只拦截，启动不迁移、不写盘，
     原 revResult 永不改写；生成拦截走 revguard 主进程权威校验。 */
  slog('密钥落盘方式: ' + store.secretStorage);
  fs.mkdirSync(store.tasksDir, { recursive: true });
  // 成片文件夹：不存在就创建，不可写就回落到默认文件夹，启动时绝不崩溃
  try { store.ensureOutputDir(); } catch (e) { console.error('[output-dir] ensure failed:', e.message); }
  createWindow();
  createTray(); // N-05：托盘常驻，关窗口不退出
  // v7.15.19 回落告知：只弹一次，不做永久封禁（手动 --enable-gpu 可再试）
  if (startupGuard.hasArg(process.argv, '--gpu-auto-fallback')) {
    dialog.showMessageBox({
      type: 'warning', title: 'AI 批量复刻',
      message: '硬件加速启动失败，已自动切换软件渲染',
      detail: '检测到显卡进程在启动时异常，软件已自动重启并切换为软件渲染，功能不受影响。',
      buttons: ['知道了'], defaultId: 0, cancelId: 0,
    }).catch(() => {});
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  // N-05：窗口加载完再恢复未完成任务（渲染进程要收到 task:changed 才能刷新列表）
  mainWindow.webContents.once('did-finish-load', () => { setTimeout(() => { resumeUnfinishedTasks().catch((e) => slog('恢复任务失败: ' + e.message)); }, 800); });
  } catch (e) {
    slog('启动失败: ' + (e && e.stack || e));
    try { dialog.showErrorBox('AI 批量复刻启动失败', '启动时出错：' + e.message + '\n日志在：' + path.join(app.getPath('userData'), 'startup.log') + '\n把这个日志发给开发者定位。'); } catch {}
    // 兜底：换恢复目录重建 store 再开窗，避免点了完全没反应（原设置/密钥文件不动）
    try {
      if (!store) store = new Store(path.join(app.getPath('userData'), 'recovery'), defaultOutputDir(), { secretCipher: makeSecretCipher() });
      if (!mainWindow || mainWindow.isDestroyed()) createWindow();
      createTray();
    } catch (e2) { slog('兜底启动也失败: ' + e2.message); }
  }
});

// N-05：关窗口不再退出（托盘常驻，主进程继续生成）；真正退出只走托盘右键“退出”或 Cmd+Q
app.on('window-all-closed', () => { /* 不再 app.quit() */ });
app.on('before-quit', () => { isQuitting = true; });

// ---------- 状态 ----------
ipcMain.handle('get-state', () => ({
  settings: publicSettings(),
  tasks: store.tasks.map(publicTask),
  ffmpegOk: undefined, // 渲染进程按需查询
}));

ipcMain.handle('check-ffmpeg', async () => ({ ok: await media.ffmpegExists(), ffmpeg: media.resolveFfmpeg() }));
/* 更新资产白名单：download-update 只认主进程最近一次 check-update 查到
   的清单资产（名字+地址+校验值全对上且确有新版）。渲染层传任意
   {name,url} 旧版照单全收下载到 updates 并打开文件夹，等于任意文件
   下载器；降级包（旧版本资产）同样不在白名单内。 */
let lastUpdateCheck = null; // { at, result }
ipcMain.handle('check-update', async () => {
  const result = await updater.checkUpdate(app.getVersion());
  if (result && result.ok) lastUpdateCheck = { at: Date.now(), result };
  return result;
});
ipcMain.handle('download-update', async (_e, asset) => {
  try {
    const fresh = lastUpdateCheck && (Date.now() - lastUpdateCheck.at < 30 * 60 * 1000);
    const checked = fresh ? lastUpdateCheck.result : null;
    if (!checked || !checked.hasUpdate) return { ok: false, error: '请先点「检查更新」，确认有新版后再下载' };
    const match = (checked.assets || []).find((a) => asset && a.name === asset.name && a.url === asset.url);
    if (!match) return { ok: false, error: '这个更新包不在刚查到的新版清单里，已拒绝下载，请重新检查更新' };
    const dest = await updater.downloadAsset(match, path.join(app.getPath('userData'), 'updates'));
    /* v7.15.25：校验通过直接打开安装程序覆盖安装（安装脚本先关旧进程；
       配置密钥在 userData，覆盖安装不动）。打开失败回落打开文件夹手动装。 */
    const openErr = await shell.openPath(dest);
    if (openErr) shell.showItemInFolder(dest);
    return { ok: true, path: dest, launched: !openErr, note: '更新包已下载并通过 SHA256 校验，安装程序已打开，覆盖安装即可，配置密钥保留' }; }
  catch (e) { return { ok: false, error: String(e.message || e) }; }
});

// ---------- 引导 / key ----------
ipcMain.handle('save-key', (_e, key) => {
  const k = String(key || '').trim();
  if (!k.startsWith('sk-') || k.length < 12) return { ok: false, error: 'key 不对：要粘贴 sk- 开头的完整 key' };
  store.apiKey = k;
  return { ok: true, maskedKey: store.maskedKey() };
});
ipcMain.handle('clear-key', () => { store.apiKey = ''; store.obReady = false; store.obStep = 1; return { ok: true }; });
ipcMain.handle('set-ob', (_e, patch) => {
  const p = isPlainObj(patch) ? patch : {};
  if (p.obReady !== undefined) store.obReady = !!p.obReady;
  if (p.obStep !== undefined) store.obStep = Math.min(5, Math.max(1, parseInt(p.obStep, 10) || 1));
  return { ok: true, settings: publicSettings() };
});
ipcMain.handle('save-user-tpls', (_e, list) => {
  if (!Array.isArray(list)) return { ok: false, error: '模板列表格式不对' };
  // 上限防 settings.json 被撑爆（每次保存全量同步写盘）
  if (list.length > 500 || JSON.stringify(list).length > 2 * 1024 * 1024) {
    return { ok: false, error: '自建模板太多或太大（上限 500 条 / 2MB），请删掉一些再保存' };
  }
  store.userTpls = list;
  return { ok: true };
});
// v7.7：记住 1:1 生成方式（逐段/一起），重启保留；只收两个合法值
ipcMain.handle('set-r11-gen-mode', (_e, mode) => {
  store.settings.r11GenMode = mode === 'parallel' ? 'parallel' : 'serial';
  store.saveSettings();
  return { ok: true, r11GenMode: store.settings.r11GenMode };
});
// v7.8：沧元算力 key（HappyWan 复刻线，用户自己填、本地保存）
ipcMain.handle('save-cangyuan-key', (_e, key) => {
  const k = String(key || '').trim();
  if (!k.startsWith('sk-') || k.length < 12) return { ok: false, error: 'key 不对：要粘贴 sk- 开头的完整 key' };
  store.cangyuanApiKey = k;
  return { ok: true, maskedCangyuanKey: store.maskedCangyuanKey() };
});
ipcMain.handle('clear-cangyuan-key', () => { store.cangyuanApiKey = ''; return { ok: true }; });
ipcMain.handle('save-provider-key', (_e, provider, group, key) => {
  const k = String(key || '').trim();
  if (!k.startsWith('sk-') || k.length < 12) return { ok: false, error: 'key 不对：要粘贴 sk- 开头的完整 key' };
  if (!store.providerKeyField(provider, group)) return { ok: false, error: '未知平台或分组' };
  store.setProviderKey(provider, group, k);
  return { ok: true, masked: store.maskedProviderKey(provider, group), settings: publicSettings() };
});
ipcMain.handle('clear-provider-key', (_e, provider, group) => {
  if (!store.providerKeyField(provider, group)) return { ok: false, error: '未知平台或分组' };
  store.setProviderKey(provider, group, '');
  return { ok: true, settings: publicSettings() };
});
ipcMain.handle('set-cangyuan-concurrency', (_e, n) => {
  store.settings.cangyuanConcurrency = cangyuan.clampConcurrency(n);
  store.saveSettings();
  return { ok: true, cangyuanConcurrency: store.settings.cangyuanConcurrency };
});
ipcMain.handle('set-task-concurrency', (_e, n) => {
  const v = parseInt(n, 10);
  store.settings.taskConcurrency = isFinite(v) ? Math.min(30, Math.max(1, v)) : 20;
  store.saveSettings();
  drainTaskQueue(); // 调大上限立刻放行排队任务
  return { ok: true, taskConcurrency: store.settings.taskConcurrency };
});
ipcMain.handle('self-check', async () => {
  const base = (store.settings.baseUrl || zzai.DEFAULT_BASE).replace(/\/$/, '');
  try {
    const r = await zzai.selfCheck(base, store.apiKey);
    return { ok: r.ok, results: r.results };
  } catch (e) {
    return { ok: false, results: [{ name: '自检', ok: false, note: e.message }] };
  }
});
ipcMain.handle('open-zzai', async () => { await shell.openExternal('https://www.zzai.app/?s=Bcab'); return { ok: true }; });

// ---------- 模板真逐镜头拆解（N-T1/N-T3）：缓存 + 懒加载 ----------
// 缓存：userData/tpl-decompose/tpl-<id>.json，一次拆解永久复用；
// 懒加载：渲染层第一次用某模板时才调 run-tpl-decompose，拆完缓存；
// 失败（下载/场景检测/ASR/视觉任一环节）一律返回 ok:false，渲染层
// 回落到 R-T2 逐拍写，不拦生成。
const tplDecRunning = new Map(); // tplId -> Promise，同一模板并发提交只拆一次
ipcMain.handle('get-tpl-decompose', (_e, tplId) => {
  if (!validTplId(tplId)) return { ok: true, cached: null };
  const d = tplDecompose.loadCached(store.dir, tplId);
  return d ? { ok: true, cached: d,
    fee: tplDecompose.decomposeFeeBreakdown({ executed: false, reason: '缓存复用' }) }
    : { ok: true, cached: null };
});
ipcMain.handle('run-tpl-decompose', async (_e, payload) => {
  const tplId = payload && payload.tplId;
  const videoUrl = payload && payload.videoUrl;
  const structText = String((payload && payload.structText) || '').slice(0, 20000);
  if (!tplId || !videoUrl) return { ok: false, error: '缺少模板 ID 或演示视频地址' };
  // tplId 拼进临时目录名并在 finally 递归删除，含 ../ 能删任意目录
  if (!validTplId(tplId)) return { ok: false, error: '模板 ID 不合法' };
  let videoUrlOk = false;
  try { videoUrlOk = new URL(String(videoUrl)).protocol === 'https:'; } catch { videoUrlOk = false; }
  if (!videoUrlOk) return { ok: false, error: '演示视频地址不是 https，已拒绝下载' };
  if (tplDecRunning.has(tplId)) { try { return await tplDecRunning.get(tplId); } catch (e) { return { ok: false, error: e.message }; } }
  const job = (async () => {
    if (!store.apiKey) throw new Error('还没有配置 API key');
    const base = (store.settings.baseUrl || zzai.DEFAULT_BASE).replace(/\/$/, '');
    const dir = path.join(app.getPath('temp'), 'aifuke-tpldec-' + tplId + '-' + Date.now());
    fs.mkdirSync(dir, { recursive: true });
    try {
      const videoPath = path.join(dir, 'demo.mp4');
      await zzai.downloadFile(videoUrl, videoPath);
      const data = await tplDecompose.decomposeTemplate({ videoPath, tplId, structText, base, key: store.apiKey, workDir: dir });
      tplDecompose.saveCached(store.dir, tplId, data);
      return { ok: true, data, fee: data.fee || tplDecompose.decomposeFeeBreakdown({ executed: true }) };
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时目录清不掉不影响 */ }
    }
  })();
  tplDecRunning.set(tplId, job);
  try { return await job; }
  catch (e) { return { ok: false, error: e.message }; }
  finally { tplDecRunning.delete(tplId); }
});

// ---------- 模板按产品重写（2026-12-10，修 05:09 模板任务根本问题） ----------
// 拆解的原始 desc/dialogue 是模板原产品内容，绝不能直接进生成提示词；
// 先调一次聊天模型按用户产品把每镜整个重写（见 templateDecompose.js
// rewriteShotsForProduct），重写后才拼提示词。重写结果按（模板 id +
// 产品名 + 产品描述 hash）缓存，同一模板+同一产品重复提交不再重复花钱。
// 重写失败（接口报错/校验不过）一律返回 ok:false，渲染层回落到 R-T2
// 节拍版（只用节拍名+产品名+卖点写每镜），不拦生成。
const tplRewriteRunning = new Map(); // keyHash -> Promise，同一模板+产品并发提交只重写一次
ipcMain.handle('get-tpl-rewrite', (_e, payload) => {
  const tplId = payload && payload.tplId;
  const keyHash = payload && payload.keyHash;
  // tplId/keyHash 拼进缓存文件名，含 ../ 能读任意 .json
  if (!validTplId(tplId) || !/^[0-9a-f]{8,64}$/i.test(String(keyHash || ''))) return { ok: true, cached: null };
  const d = tplDecompose.loadRewriteCached(store.dir, tplId, keyHash);
  return d ? { ok: true, cached: d } : { ok: true, cached: null };
});
ipcMain.handle('run-tpl-rewrite', async (_e, payload) => {
  const tplId = payload && payload.tplId;
  const shots = payload && payload.shots;
  if (!tplId || !Array.isArray(shots) || !shots.length) return { ok: false, error: '缺少模板 ID 或原始镜头' };
  if (!validTplId(tplId)) return { ok: false, error: '模板 ID 不合法' };
  if (shots.length > 200) return { ok: false, error: '原始镜头太多（上限 200 镜）' };
  const keyHash = tplDecompose.rewriteKeyHash({
    tplId, prodName: (payload && payload.prodName) || '', desc: (payload && payload.desc) || '',
    country: (payload && payload.country) || '', lang: (payload && payload.lang) || '',
  });
  const cached = tplDecompose.loadRewriteCached(store.dir, tplId, keyHash);
  if (cached) return { ok: true, data: cached, cached: true };
  if (tplRewriteRunning.has(keyHash)) { try { return await tplRewriteRunning.get(keyHash); } catch (e) { return { ok: false, error: e.message }; } }
  const job = (async () => {
    if (!store.apiKey) throw new Error('还没有配置 API key');
    const base = (store.settings.baseUrl || zzai.DEFAULT_BASE).replace(/\/$/, '');
    const r = await tplDecompose.rewriteShotsForProduct({
      shots, tplName: (payload && payload.tplName) || '', structText: (payload && payload.structText) || '',
      tplId, prodName: (payload && payload.prodName) || '', desc: (payload && payload.desc) || '',
      country: (payload && payload.country) || '中国', lang: (payload && payload.lang) || '普通话',
      base, key: store.apiKey,
    });
    const data = { v: tplDecompose.REWRITE_CACHE_VERSION, tplId, keyHash,
      prodName: (payload && payload.prodName) || '', desc: (payload && payload.desc) || '',
      country: (payload && payload.country) || '', lang: (payload && payload.lang) || '',
      shots: r.shots, usage: r.usage || null, forbiddenWords: r.forbiddenWords || [],
      createdAt: new Date().toISOString() };
    tplDecompose.saveRewriteCached(store.dir, tplId, keyHash, data);
    return { ok: true, data, cached: false };
  })();
  tplRewriteRunning.set(keyHash, job);
  try { return await job; }
  catch (e) { return { ok: false, error: e.message }; }
  finally { tplRewriteRunning.delete(keyHash); }
});

// ---------- 超级编导 AI 扩写（真调 AI + 真看图，v7.13.5） ----------
// 用已存的 zzai key（store.apiKey，与 run-tpl-rewrite 同一取法）调
// zzai.chatText（qwen/qwen3.8-omni-flash）把大白话扩写成可直接喂视频
// 模型的提示词。素材图/固定人物/固定场景先经 zzai 上传换公网 URL，再以
// image_url 随消息发给视觉模型真看图（旧版只在文字里报张数，模型没看过
// 图却冒充看图写脚本）。上传或接口失败返回 ok:false（reason:'ai-error'），
// 渲染层明示并回落本机模板拼接，不冒充 AI 看图；无 key 同理。
/* 编导去重（主进程再加一层）：渲染层指纹只活在页面里，刷新/重启后
   同素材同参数顺序重点击会再付一次编导费。主进程按完整参数 + 素材
   完整路径/大小/mtimeMs 指纹缓存成功脚本（落盘 userData，重启仍命中），
   命中直接复用不上传不调 AI；参数或文件变了指纹变、才重调。
   并发同指纹共用在途 Promise，只付一次。缓存不含任何密钥。 */
const sdDirectorCache = new Map(); // fingerprint -> { ok, prompt, model, usage, imgUsed }
const sdDirectorInFlight = new Map(); // fingerprint -> Promise<result>
let sdDirectorCacheLoaded = false;
function sdDirectorCacheFile() {
  return store && store.dir ? path.join(store.dir, 'sd-director-cache.json') : '';
}
function sdDirectorCacheLoad() {
  if (sdDirectorCacheLoaded) return;
  sdDirectorCacheLoaded = true;
  const file = sdDirectorCacheFile();
  if (!file) return;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [fp, v] of Object.entries(data || {})) {
      if (v && typeof v.prompt === 'string' && v.prompt.trim()) {
        sdDirectorCache.set(fp, { ok: true, prompt: v.prompt, model: v.model || zzai.VISION_MODEL, usage: v.usage || null, imgUsed: v.imgUsed || 0 });
      }
    }
  } catch { /* 缓存损坏当无缓存，不拦编导 */ }
}
function sdDirectorCacheGet(fp) {
  sdDirectorCacheLoad();
  return sdDirectorCache.get(fp) || null;
}
function sdDirectorCacheSet(fp, result) {
  sdDirectorCacheLoad();
  sdDirectorCache.set(fp, result);
  while (sdDirectorCache.size > 20) sdDirectorCache.delete(sdDirectorCache.keys().next().value);
  const file = sdDirectorCacheFile();
  if (!file) return;
  try {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(sdDirectorCache)), 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* 落盘失败只丢重启复用，本次内存缓存仍有效 */ }
}
function sdDirectorFingerprint(parts) {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
/* 编导费按 usage 实算（与渲染层 sdCostFromUsage 同口径：输入
   ¥0.941/百万、输出 ¥3.176/百万 token）；无 usage 按约 ¥0.01。 */
function directorFeeFromUsage(usage) {
  const pin = usage ? Number(usage.prompt_tokens) : NaN;
  const pout = usage ? Number(usage.completion_tokens) : NaN;
  if (!isFinite(pin) && !isFinite(pout)) return 0.01;
  return Math.round((((isFinite(pin) ? pin : 0) * 0.941
    + (isFinite(pout) ? pout : 0) * 3.176) / 1000000) * 10000) / 10000;
}
ipcMain.handle('run-sd-director', async (_e, payload) => {
  const p = payload || {};
  const name = String(p.name || '').trim().slice(0, 100);
  const plain = String(p.plain || '').trim().slice(0, 4500);
  if (!name || !plain) return { ok: false, reason: 'invalid', error: '缺少名称或大白话需求描述' };
  // 无 key 检查放到缓存命中之后：同指纹已有脚本时复用不花钱，不需要 key
  const mode = p.mode === 'factory' ? 'factory' : 'prod';
  const dur = Math.max(5, Math.min(120, parseInt(p.dur, 10) || 30));
  const ratio = String(p.ratio || '9:16').slice(0, 10);
  const res = String(p.res || '720P').slice(0, 10);
  const country = String(p.country || '中国').slice(0, 30);
  const lang = String(p.lang || '普通话').slice(0, 30);
  const modelName = String(p.modelName || '').slice(0, 80);
  const imgCount = Math.max(0, Math.min(20, parseInt(p.imgCount, 10) || 0));
  const draft = String(p.draft || '').trim().slice(0, 6000);
  const base = (store.settings.baseUrl || zzai.DEFAULT_BASE).replace(/\/$/, '');
  const system = '你是短视频超级编导。把用户的大白话需求扩写成一条可直接喂给视频生成模型的完整提示词。'
    + '要求：按时间段分镜写清每段画面、人物动作与表情、镜头运动、光线与场景；口播台词用指定语言写出原文，'
    + '声音保留真实人声和轻微环境音；主体外观、包装、标签与参考图完全一致，不许改样；'
    + '不编造用户没给的价格、规格、功效、赠品；不要烧录字幕、文字贴纸和水印；真实接地气、节奏紧凑。'
    + '随消息附了素材图（image_url），先看清图中主体外观、颜色、包装与标签再写，脚本里写明的产品细节必须与图一致，看不清的不要编。'
    + '只输出提示词正文，不要解释、不要标题、不要 markdown 代码块。';
  const user = [
    '推广类型：' + (mode === 'factory' ? '工厂/门店探访' : '商品推广'),
    (mode === 'factory' ? '工厂 / 门店名称：' : '商品名称：') + name,
    '时长：' + dur + ' 秒；比例：' + ratio + '；画质：' + res,
    '目标国家：' + country + '；配音语言：' + lang,
    modelName ? '目标视频模型：' + modelName : '',
    imgCount ? '参考素材：' + imgCount + ' 张图片，主体外观、包装、标签与参考图完全一致。' : '',
    p.hasPerson ? '固定人物：出镜人物全程使用参考的固定人物图，同一个人、同一服装。' : '',
    p.hasScene ? '固定场景：全程使用参考的固定场景图，环境保持一致。' : '',
    p.audioName ? '参考音频：' + String(p.audioName).slice(0, 120) : '',
    '大白话需求：' + plain,
    draft ? '本机模板草稿（约束以此为准，扩写时保留其中的硬约束）：\n' + draft : '',
  ].filter(Boolean).join('\n');
  // 真看图：渲染层传本机路径（imgPaths/personPath/scenePath），逐张上传换
  // URL 后以 image_url 发送；路径不存在/上传失败直接报错回落模板，不静默
  // 退回"只报张数"的假看图。素材最多 9 张 + 人物 + 场景。
  const matLabel = mode === 'factory' ? '工厂/门店实拍素材' : '商品素材';
  const imgPaths = (Array.isArray(p.imgPaths) ? p.imgPaths : []).map((x) => String(x || '')).filter(Boolean).slice(0, 9);
  const labeled = imgPaths.map((fp, i) => ({ label: matLabel + (imgPaths.length > 1 ? ' ' + (i + 1) : ''), path: fp }));
  if (p.personPath) labeled.push({ label: '固定人物', path: String(p.personPath) });
  if (p.scenePath) labeled.push({ label: '固定场景', path: String(p.scenePath) });
  if (!labeled.length) return { ok: false, reason: 'no-image', error: '没有收到素材图路径，AI 无法看图' };
  for (const it of labeled) {
    if (!fs.existsSync(it.path)) return { ok: false, reason: 'ai-error', error: '素材图文件找不到了：' + path.basename(it.path) + '，请重新添加' };
    // 素材图会上传到 zzai 换公网链接：只收图片文件，防任意本机文件
    //（如 settings.json）被当素材图传出去；单张上限 30MB。
    const ext = path.extname(it.path).toLowerCase();
    if (!['.jpg', '.jpeg', '.jfif', '.png', '.webp', '.gif', '.bmp', '.avif', '.heic', '.heif', '.tif', '.tiff'].includes(ext)) {
      return { ok: false, reason: 'ai-error', error: '素材不是图片文件：' + path.basename(it.path) + '，请重新添加图片' };
    }
    try {
      const st = fs.statSync(it.path);
      if (!st.isFile() || st.size > 30 * 1024 * 1024) return { ok: false, reason: 'ai-error', error: '素材图太大或不是文件：' + path.basename(it.path) + '（单张上限 30MB）' };
      it.size = st.size; it.mtimeMs = Math.round(st.mtimeMs);
    } catch { return { ok: false, reason: 'ai-error', error: '素材图读不到：' + path.basename(it.path) }; }
  }
  const fingerprint = sdDirectorFingerprint({
    mode, name, plain, dur, ratio, res, country, lang, modelName, imgCount, draft,
    hasPerson: !!p.hasPerson, hasScene: !!p.hasScene,
    audioName: String(p.audioName || ''),
    files: labeled.map((it) => ({ label: it.label, path: it.path, size: it.size, mtimeMs: it.mtimeMs })),
  });
  const cached = sdDirectorCacheGet(fingerprint);
  if (cached) return { ...cached, cached: true };
  if (sdDirectorInFlight.has(fingerprint)) {
    const r = await sdDirectorInFlight.get(fingerprint);
    return r && r.ok ? { ...r, cached: true } : r;
  }
  if (!store.apiKey) return { ok: false, reason: 'no-key', error: '还没有配置 zzai API key' };
  const job = (async () => {
    try {
      const labeledUrls = [];
      for (const it of labeled) labeledUrls.push({ label: it.label, url: await zzai.uploadFile(base, store.apiKey, it.path) });
      const r = await zzai.chatText(base, store.apiKey,
        zzai.buildDirectorMessages(system, user, labeledUrls),
        { maxTokens: 2000, temperature: 0.6 });
      const prompt = String(r.content || '').trim();
      if (!prompt) return { ok: false, reason: 'ai-error', error: 'AI 没有返回提示词' };
      const result = { ok: true, prompt, model: zzai.VISION_MODEL, usage: r.usage || null, imgUsed: labeledUrls.length };
      sdDirectorCacheSet(fingerprint, result); // 只缓存成功脚本，失败不缓存、允许重试
      return result;
    } catch (e) {
      return { ok: false, reason: 'ai-error', error: e.message };
    }
  })();
  sdDirectorInFlight.set(fingerprint, job);
  try { return await job; }
  finally { sdDirectorInFlight.delete(fingerprint); }
});

// ---------- 平台总余额 / 预估 / 探查（新界面用） ----------
// v7.13.9：顶栏/资金页/配置弹窗一律显示平台总余额（账户 quota 换算）。
// sk- 生成 key 的 billing 接口只给 key 额度、无限额度时不返账户金额，
// 旧 get-balance / get-cangyuan-balance / get-provider-balance 已摘除，
// 不再拿 key 额度冒充总余额、不再显示“无限”。总余额用系统访问令牌 +
// 用户ID 调各平台 GET /api/user/self（见 src/account-balance.js）。

/* 保存账户令牌：先真调 /api/user/self 验证，成功才保存并回总余额；
   失败不保存（已有旧令牌也不动），报真实原因。 */
ipcMain.handle('save-account-access', async (_e, provider, token, userId) => {
  const v = accountBalance.validateAccountAccess(provider, token, userId);
  if (!v.ok) return { ok: false, provider, reason: v.reason, error: v.error, settings: publicSettings() };
  const r = await accountBalance.fetchAccountBalance(provider, v.token, v.userId);
  if (!r.ok) return { ok: false, provider, reason: r.reason, error: r.error, settings: publicSettings() };
  store.setAccountAccess(provider, v.token, v.userId);
  return { ok: true, provider, balance: r.balance, used: r.used, source: r.source, settings: publicSettings() };
});
/* 清除只清该家，不动另外两家，也不影响生成 key。 */
ipcMain.handle('clear-account-access', (_e, provider) => {
  if (!accountBalance.isAccountProvider(provider)) return { ok: false, error: '未知平台' };
  store.clearAccountAccess(provider);
  return { ok: true, provider, settings: publicSettings() };
});
ipcMain.handle('get-account-balance', async (_e, provider) => {
  if (!accountBalance.isAccountProvider(provider)) return { ok: false, provider, reason: 'invalid-input', error: '未知平台' };
  const access = store.getAccountAccess(provider);
  if (!access.token || !access.userId) {
    return { ok: false, provider, reason: 'no-token', error: '未填' + accountBalance.providerLabel(provider) + '系统访问令牌+用户ID，填好后这里显示平台总余额' };
  }
  return accountBalance.fetchAccountBalance(provider, access.token, access.userId);
});
/* 刷新：三家并行重读总余额；没填令牌的家回 no-token，不发请求。 */
ipcMain.handle('get-account-balances', async () => {
  const balances = {};
  await Promise.all(accountBalance.ACCOUNT_PROVIDER_KEYS.map(async (provider) => {
    const access = store.getAccountAccess(provider);
    if (!access.token || !access.userId) {
      balances[provider] = { ok: false, provider, reason: 'no-token', error: '未填令牌' };
      return;
    }
    balances[provider] = await accountBalance.fetchAccountBalance(provider, access.token, access.userId);
  }));
  return { ok: true, balances };
});

// 预估：不创建任务、不预扣、不收费；只对 MiniMax 之外的模型有意义
// （MiniMax 有固定单价，渲染层直接算）。opts 与 buildVideoBody 同形。
ipcMain.handle('estimate-gen', async (_e, opts) => {
  const o = isPlainObj(opts) ? opts : {};
  /* 定稿A：反推重新生成估价前主进程权威校验，legacy 在估价/网络前拦截 */
  if (o.revSourceTaskId || o.revRegen) {
    const blocked = revguard.guardRevIpc(store.tasks, o.revSourceTaskId, models.getModel(o.modelKey),
      (pp) => fs.existsSync(pp), () => null);
    if (blocked) return blocked;
  }
  if (o.modelKey && models.isExternalModel(o.modelKey)) {
    const quote = models.quoteExternal(o.modelKey, o.seconds || o.duration || o.targetSeconds || 15);
    return quote ? { ok: true, cost: quote.cost, amount: quote.cost, segments: quote.segmentSeconds, count: quote.segmentCount, quote, local: true } : { ok: false, error: '读不到时长' };
  }
  const base = (store.settings.baseUrl || zzai.DEFAULT_BASE).replace(/\/$/, '');
  if (!store.apiKey) return { ok: false, error: '还没有配置 API key' };
  try {
    const r = await zzai.estimateVideo(base, store.apiKey, o);
    return { ok: true, ...r };
  } catch (e) { return { ok: false, error: e.message }; }
});

/* omni/外部线报价同源 IPC：渲染层只调这里，不自写分段报价公式 */
ipcMain.handle('quote-external', (_e, opts) => {
  const o = isPlainObj(opts) ? opts : {};
  const quote = models.quoteExternal(o.modelKey || 'cangyuan-omni',
    o.seconds || o.duration || o.targetSeconds || o.durationSec);
  return quote ? { ok: true, quote, cost: quote.cost } : { ok: false, error: '读不到时长或线路不对' };
});

// 探查单个视频：时长 + 分辨率 + 大小 + 有无音频
ipcMain.handle('probe-video', async (_e, filePath) => {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: '文件找不到了' };
  try {
    // probe 限时：ffmpeg 卡住也不能让界面无限等（超时按读不到处理）
    const info = await probeVideoWithTimeout(filePath);
    if (!info) return { ok: false, error: '读不到视频信息（文件可能损坏或探查超时）：' + path.basename(filePath) };
    const stat = fs.statSync(filePath);
    return { ok: true, path: filePath, name: path.basename(filePath), size: stat.size, duration: info.duration, width: info.width, height: info.height, hasAudio: info.hasAudio };
  } catch (e) { return { ok: false, error: e.message }; }
});

// ---------- 抖音链接解析（F-01 1:1 / F-04 反推；框架页同款入口） ----------
// 解析通道与小五小六一致：公开解析服务 api.bugpk.com（原软件三聚的第三方
// 兜底），不调用 vip.huuyu.cn，不绕过登录/验证码，不盗用 Cookie。
// 解析到原视频地址后下载到本机 userData/link-parse/，ffprobe 实测时长，
// 再把本地路径交给渲染层——后续提交走与“上传本地视频”完全相同的链路
// （create-tasks 时 copyIntoTask 抄进任务目录，上传 zzai 时也只读本地文件）。
ipcMain.handle('parse-douyin-link', async (_e, rawInput, opts) => {
  const o = isPlainObj(opts) ? opts : {};
  // 上限钳制：maxMB 传天文数字会把磁盘下满
  const maxMB = Math.min(1024, (o.maxMB && o.maxMB > 0) ? Number(o.maxMB) : 200);
  const maxSeconds = Math.min(86400, (o.maxSeconds && o.maxSeconds > 0) ? Number(o.maxSeconds) : 0);
  const parsed = await douyinParse.parseDouyinVideo(rawInput);
  if (!parsed.ok) {
    // 部分解析（只有标题/封面）也如实返回，供渲染层展示，绝不编造下载地址
    return { ok: false, partial: !!parsed.partial, title: parsed.title || '', author_name: parsed.author_name || '', cover_url: parsed.cover_url || '', error: parsed.error || '解析失败', retryable: !!parsed.retryable };
  }
  if (!parsed.resolved_url) {
    return { ok: false, partial: true, title: parsed.title || '', author_name: parsed.author_name || '', cover_url: parsed.cover_url || '', error: parsed.error || '只拿到了标题和封面，未能解析出原视频下载地址。' };
  }
  const dir = path.join(app.getPath('userData'), 'link-parse');
  fs.mkdirSync(dir, { recursive: true });
  const safeId = (parsed.aweme_id || 'video').replace(/[^0-9A-Za-z_-]/g, '');
  const fileName = `douyin_${safeId || 'video'}_${Date.now()}.mp4`;
  const dest = path.join(dir, fileName);
  // 主地址失败时试一次备用地址（Bugpk 经常同时给 video_backup）
  const urls = [parsed.resolved_url, parsed.backup_url].filter(Boolean);
  let dlErr = '';
  let downloaded = false;
  for (const u of urls) {
    try {
      await douyinParse.downloadVideo(u, dest, maxMB * 1024 * 1024);
      downloaded = true;
      break;
    } catch (e) { dlErr = (e && e.message) || String(e); try { fs.unlinkSync(dest); } catch { /* ignore */ } }
  }
  if (!downloaded) {
    return { ok: false, title: parsed.title || '', author_name: parsed.author_name || '', cover_url: parsed.cover_url || '', error: '解析到了视频地址，但下载失败：' + (dlErr || '网络错误') + '。请检查网络后重试，或直接下载视频文件再上传。', retryable: true };
  }
  let sizeMB = null;
  try { sizeMB = fs.statSync(dest).size / 1024 / 1024; } catch { /* ignore */ }
  // 时长以本机 ffprobe 实测为准；探不到才用 Bugpk 返回的时长兜底
  let duration = null;
  try {
    const info = await media.probeVideo(dest);
    if (info && isFinite(info.duration) && info.duration > 0) duration = info.duration;
  } catch { /* ignore：用 Bugpk 的时长兜底 */ }
  if (duration === null && parsed.duration && parsed.duration > 0) duration = parsed.duration;
  if (maxSeconds && duration && duration > maxSeconds) {
    try { fs.unlinkSync(dest); } catch { /* ignore */ }
    return { ok: false, title: parsed.title || '', author_name: parsed.author_name || '', cover_url: parsed.cover_url || '', error: '这条视频 ' + Math.round(duration) + ' 秒，超过本页 ' + maxSeconds + ' 秒上限，请换一条更短的视频或直接上传本地视频。' };
  }
  return { ok: true, path: dest, name: fileName, sizeMB, duration, title: parsed.title || '', author_name: parsed.author_name || '', cover_url: parsed.cover_url || '', aweme_id: parsed.aweme_id || '', sourceUrl: parsed.final_url || '' };
});

// 通用多选文件（画质提升 / 视频反推 / 商品素材等）
ipcMain.handle('pick-files', async (_e, opts) => {
  const o = isPlainObj(opts) ? opts : {};
  // filters 消毒：只收 {name, extensions:[字母数字]} 形状，防畸形入参让对话框抛错
  const filters = (Array.isArray(o.filters) ? o.filters : [])
    .filter((f) => isPlainObj(f) && Array.isArray(f.extensions))
    .map((f) => ({
      name: String(f.name || '文件').slice(0, 40),
      extensions: f.extensions.map((x) => String(x).replace(/^\./, '')).filter((x) => /^[A-Za-z0-9]{1,10}$/.test(x)).slice(0, 30),
    }))
    .filter((f) => f.extensions.length)
    .slice(0, 10);
  const r = await dialog.showOpenDialog(mainWindow, {
    title: String(o.title || '选择文件（可多选）').slice(0, 80),
    properties: o.multi === false ? ['openFile'] : ['openFile', 'multiSelections'],
    filters: filters.length ? filters : VIDEO_FILTER,
  });
  if (r.canceled) return { ok: false };
  const files = [];
  for (const fp of r.filePaths) {
    const info = { path: fp, name: path.basename(fp), type: mimeOf(fp), size: 0, duration: 0 };
    try { info.size = fs.statSync(fp).size; } catch { /* ignore */ }
    if (o.probe) { try { info.duration = await media.probeDuration(fp); } catch (e) { info.error = e.message; } }
    files.push(info);
  }
  return { ok: true, files };
});

// 单张图片（参考图 / 产品图 / 场景图）
ipcMain.handle('pick-image', async (_e, title) => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: String(title || '选择图片').slice(0, 80),
    properties: ['openFile'],
    filters: IMAGE_FILTER,
  });
  if (r.canceled) return { ok: false };
  return { ok: true, file: { path: r.filePaths[0], name: path.basename(r.filePaths[0]), type: mimeOf(r.filePaths[0]) } };
});

// ---------- 文件选择 ----------
// MIME 映射（v7.3）：原生对话框只返回路径不返回 MIME，渲染层按 MIME 判断
// 图片/视频/音频（与网页版 f.type.indexOf('image/') 口径一致）。扩展名表要够宽，
// 否则 iPhone 的 .heic、.jfif、.tif 会被误判成音频（v7.2 模板页 tdMediaKind 只认
// 6 种图片扩展名，.heic/.jfif 显示成 ♪）。
const MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png',
  webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif',
  heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff',
  svg: 'image/svg+xml',
  mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg',
};
function mimeOf(filePath) {
  const ext = String(filePath || '').split('.').pop().toLowerCase();
  return MIME_BY_EXT[ext] || 'application/octet-stream';
}
const IMAGE_FILTER = [{ name: '图片', extensions: ['jpg', 'jpeg', 'jfif', 'png', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif', 'tif', 'tiff'] }];
const VIDEO_FILTER = [{ name: '视频', extensions: ['mp4', 'mov', 'mkv', 'webm'] }];

ipcMain.handle('pick-video', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择原视频（可多选）',
    properties: ['openFile', 'multiSelections'],
    filters: VIDEO_FILTER,
  });
  if (r.canceled) return { ok: false };
  const files = [];
  for (const p of r.filePaths) {
    // size 一并返回：1:1 页的 200MB / 框架页的 50MB 上限检查要用它同步判断
    let size = 0;
    try { size = fs.statSync(p).size; } catch { /* ignore */ }
    try { files.push({ path: p, name: path.basename(p), type: mimeOf(p), size, duration: await media.probeDuration(p) }); }
    catch (e) { files.push({ path: p, name: path.basename(p), type: mimeOf(p), size, duration: 0, error: e.message }); }
  }
  return { ok: true, files };
});
ipcMain.handle('pick-voice', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择声音样本',
    properties: ['openFile'],
    filters: [{ name: '音频', extensions: ['mp3', 'wav', 'm4a', 'aac'] }],
  });
  if (r.canceled) return { ok: false };
  return { ok: true, file: { path: r.filePaths[0], name: path.basename(r.filePaths[0]), type: mimeOf(r.filePaths[0]) } };
});
ipcMain.handle('pick-ref', async (_e, label) => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择' + String(label || '参考图').slice(0, 40),
    properties: ['openFile'],
    filters: IMAGE_FILTER,
  });
  if (r.canceled) return { ok: false };
  return { ok: true, file: { path: r.filePaths[0], name: path.basename(r.filePaths[0]), type: mimeOf(r.filePaths[0]) } };
});
ipcMain.handle('pick-output-dir', async () => {
  const r = await dialog.showOpenDialog(mainWindow, { title: '选择成片保存文件夹', properties: ['openDirectory'] });
  if (r.canceled) return { ok: false };
  const chosen = r.filePaths[0];
  store.outputDir = chosen;
  const chk = store.ensureOutputDir();
  if (!chk.ok) {
    return { ok: false, error: '这个文件夹用不了（建不出来或没有写权限），已恢复到默认文件夹，请重新选一个文件夹再试', outputDir: store.outputDir };
  }
  if (chk.fellBack) {
    return { ok: false, error: '你选的文件夹写不进去（' + chosen + '），已恢复到默认文件夹：' + chk.dir + '，请重新选一个能写入的文件夹', outputDir: chk.dir };
  }
  return { ok: true, outputDir: store.outputDir };
});
ipcMain.handle('reset-output-dir', async () => {
  store.outputDir = defaultOutputDir();
  const chk = store.ensureOutputDir();
  if (!chk.ok) return { ok: false, error: '恢复默认文件夹失败：' + (chk.error || '不可写'), outputDir: store.outputDir };
  return { ok: true, outputDir: chk.dir };
});

// ---------- 任务 ----------
/* 异步拷贝：同步 copyFileSync 拷 200MB 原视频会堵死主进程到“未响应”。
   subName 只留安全字符（复制任务时来自 files 键名，盘上数据不可信，
   含 ../ 会把文件写到任务目录外）。 */
async function copyIntoTask(taskId, srcPath, subName) {
  const dir = safeTaskDir(taskId);
  if (!dir) throw new Error('任务目录不合法');
  await fs.promises.mkdir(dir, { recursive: true });
  const safeSub = String(subName || 'file').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60) || 'file';
  const dest = path.join(dir, safeSub + path.extname(String(srcPath || '')));
  await fs.promises.copyFile(srcPath, dest);
  return dest;
}

// 生成类任务（视频生成 / 模板生视频 / 商品生视频）：没有原视频，按数量直接建 N 条
// 任务，每条 = 一次直出生成（submitVideo → pollVideo → 下载成片），不走复刻流水线。
async function createGenerationTasks(draft) {
  const kind = draft.kind;
  const mkErr = unknownModelError(draft.modelKey);
  if (mkErr) return { ok: false, error: mkErr };
  const costErr = costFieldsError(draft);
  if (costErr) return { ok: false, error: costErr };
  const modelKey = models.getModel(draft.modelKey).key;
  const model = models.getModel(modelKey);
  let duration = Number(draft.duration) || 0;
  const count = Math.min(50, Math.max(1, parseInt(draft.count, 10) || 1));
  /* v7.15.35 反推逐段绑定：kindData.segmentPrompts 与 segmentSeconds
     必须同长、每段落在模型可提交范围，总时长=各段和（可超单段上限，
     运行时逐段生成拼接）；对不上建任务前拦截明示，绝不让段提示词错位。
     外部线只接 template 用途模型（muse2/kling等走多段plan+assemble），
     复刻专用线（omni等）不接生成类任务。 */
  const segPrompts = draft.kindData && Array.isArray(draft.kindData.segmentPrompts)
    ? draft.kindData.segmentPrompts.map((x) => String(x || '')) : null;
  let segPlan = null;
  if (segPrompts && segPrompts.length) {
    if (segPrompts.some((x) => !x.trim())) return { ok: false, error: '反推逐段提示词有空段，已拦下未建任务、未扣费' };
    const segSecs = draft.kindData.segmentSeconds;
    if (!Array.isArray(segSecs) || segSecs.length !== segPrompts.length) {
      return { ok: false, error: '反推段提示词 ' + segPrompts.length + ' 段与段时长 ' + (Array.isArray(segSecs) ? segSecs.length : 0) + ' 段对不上，已拦下未建任务、未扣费（防段提示词错位）' };
    }
    if (models.isExternalModel(modelKey) && !models.modelSupportsPurpose(modelKey, 'template')) {
      return { ok: false, error: model.name + ' 是复刻专用线，不能接反推重新生成；请换 Muse Video 2.0 / Seedance / Wan 等生成模型。已拦下未建任务、未扣费' };
    }
    segPlan = models.planSegmentPrompts(modelKey, segSecs);
    if (segPlan.error) return { ok: false, error: segPlan.error };
    duration = segPlan.target;
    draft.kindData = { ...draft.kindData, segmentSeconds: segPlan.segmentSeconds, targetSeconds: segPlan.target };
  } else {
    const secErr = models.validateSeconds(modelKey, duration, false);
    if (secErr) return { ok: false, error: secErr };
  }
  const refImages = (Array.isArray(draft.refImages) ? draft.refImages : []).filter((r) => r && r.path).slice(0, 9);
  const matErr = models.validateMaterials(modelKey, refImages.length, 0, 0);
  if (matErr) return { ok: false, error: matErr };
  /* 编导费落任务：提示词与主进程编导缓存的脚本一致时，按 usage 实算
     编导费记进 kindData.directorFeeEst，运行时总价 = 生成费 + 编导费，
     不被 plan.cost/result.cost 覆盖少报（estCost 本已含编导费）。 */
  let directorFeeEst = 0;
  const draftPrompt = String((draft.kindData && draft.kindData.prompt) || '').trim();
  if (draftPrompt) {
    sdDirectorCacheLoad();
    for (const v of sdDirectorCache.values()) {
      if (String(v.prompt || '').trim() === draftPrompt) { directorFeeEst = directorFeeFromUsage(v.usage); break; }
    }
  }
  const created = [];
  const createdRaw = [];
  for (let i = 0; i < count; i++) {
    const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + i;
    const files = { video: '', refList: [] };
    let copyErr = '';
    for (let j = 0; j < refImages.length; j++) {
      try { files.refList.push(await copyIntoTask(id, refImages[j].path, 'ref_' + (j + 1))); } catch (e) { copyErr = (e && e.message) || String(e); /* 单张失败继续抄其余张 */ }
    }
    // 传了参考图却一张都没抄进来（源文件读不到/被删/路径不对）：不要建一个
    // 注定 400 的任务，直接报错让用户重传。之前这里静默忽略，任务建出来
    // 跑到提交时才被平台 400（2026-12-07 用户实测：模板 Seedance 2.0 传了
    // 产品图，请求里却没有参考素材）。
    if (refImages.length > 0 && files.refList.length === 0) {
      // 原子性：整批没建成就不留半批任务/目录（旧版先建的已进列表，
      // 界面报失败、列表里却冒出任务，幂等重试还会回放半批）
      removeTaskDir(id);
      createdRaw.forEach((t) => removeTaskDir(t.id));
      return { ok: false, error: '参考图复制失败' + (copyErr ? '（' + copyErr + '）' : '') + '：请重新上传产品图再提交' };
    }
    const task = {
      id,
      createRequestId: draft.clientRequestId || '',
      name: draft.name || (kind === 'tpl' ? '模板生视频' : kind === 'prod' ? '商品生视频' : '视频生成'),
      sourceName: '',
      sourceDuration: duration,
      mode: 'short',
      kind,
      kindData: directorFeeEst
        ? { ...(draft.kindData || {}), directorFeeEst }
        : (draft.kindData || {}),
      extraFeeEst: directorFeeEst || undefined,
      segments: segPlan ? segPlan.segmentSeconds.slice() : [duration],
      segLines: segPlan ? segPlan.segmentSeconds.map(() => '') : [''],
      model: model.name,
      modelKey,
      maxCost: draft.maxCost !== undefined && draft.maxCost !== null && draft.maxCost !== '' ? Number(draft.maxCost) : null,
      voice: '',
      voiceSample: '',
      script: (draft.kindData && draft.kindData.prompt) || '',
      ratio: draft.ratio || '9:16',
      quality: draft.quality || '768p',
      changes: {},
      keepTexts: [],
      refs: {},
      refNames: { list: refImages.map((r) => r.name) },
      confirmed: true,
      overrides: {},
      estCost: draft.estCost !== undefined && draft.estCost !== null ? Number(draft.estCost) : (segPlan && segPlan.cost !== null ? segPlan.cost : (models.isExternalModel(modelKey) ? models.planExternalSegments(modelKey, duration).cost : null)),
      spent: null,
      status: 'waiting',
      progress: 0,
      failReason: '',
      segmentFiles: {},
      needsRedo: [],
      outputPath: '',
      finalDuration: null,
      createdAt: new Date().toLocaleString('zh-CN'),
    };
    task.files = files;
    createdRaw.push(task);
    created.push(publicTask(task));
  }
  for (let i = createdRaw.length - 1; i >= 0; i--) store.tasks.unshift(createdRaw[i]);
  store.saveTasks();
  // 新建任务要立刻推给界面，否则任务列表里看不见（onTaskChanged 会把它合并进本地列表并重画）
  created.forEach(function (t) { send('task:changed', t); });
  return { ok: true, tasks: created };
}

/* v7.4 缺口 3：建任务/预览的分段要与运行时一致。pipeline.run 里 1:1 任务
   会按镜头切点重切（N-01，planSegmentsForVideo），但 create-tasks 与
   preview-segments 之前一直用 planSegments 按时间均匀切——15.09 秒靴子
   原片建任务时显示 [16]、运行时却是 [3,2,7,4]，用户看到的分段与实际
   跑的不一样，费用口径也跟着错（[16] 段超 15 秒上限不带视频参考）。
   这里与 pipeline.run 同口径：只有 kind==='r11' 才按镜头切（其他 kind
   运行时不重切，保持均匀切）；检测不到切点/失败时 planSegmentsForVideo
   自动回落均匀切，不拦建任务。返回 { segments, starts, sceneSplit }，
   starts 是整数切点累计值（按镜头切时）或 segOrigStarts 比例映射值（回落时）。 */
async function planTaskSegments(videoPath, duration, modelKey, mode, segLen) {
  const { segOrigStarts } = require('./planner');
  const isLong = mode === 'long';
  const m = models.getModel(modelKey);
  // v7.8 沧元线：按条计费，绝不按镜头切（切一段多扣 ¥2.50）；
  // ≤45 秒一条直出，>45 秒均匀切 ≤45 秒段，与 pipeline.runCangyuan 同口径
  if (models.isExternalModel(modelKey)) {
    const plan = models.planExternalSegments(modelKey, duration);
    const segments = plan ? plan.segmentSeconds : null;
    return { segments, starts: segments ? segOrigStarts(duration, segments) : [], sceneSplit: false };
  }
  const cap = m.secondsMaxWithRefVideo || m.secondsMax;
  const maxSeg = isLong && segLen ? Math.min(segLen, cap) : cap;
  const plan = await planSegmentsForVideo(videoPath, duration, modelKey, { long: isLong, segLen, maxSeg });
  return plan;
}


async function createToolTasks(draft) {
  const kind = draft.kind;
  const videos = (Array.isArray(draft.videos) ? draft.videos : []).filter((v) => v && v.path);
  if (!videos.length) return { ok: false, error: '先上传视频或解析抖音链接' };
  if (videos.length > 50) return { ok: false, error: '一次最多 50 条视频' };
  const created = [];
  const createdRaw = [];
  const fail = (error, curId) => {
    if (curId) removeTaskDir(curId);
    createdRaw.forEach((t) => removeTaskDir(t.id));
    return { ok: false, error };
  };
  for (const v of videos) {
    /* 时长/大小传 0/NaN/缺失不能绕过范围校验：先按真实文件实测
       （stat 大小 + probe 时长），仍读不到直接拦下未建任务。 */
    let duration = Number(v.duration) || 0;
    let sizeMB = v.size ? Number(v.size) / 1024 / 1024 : (Number(v.sizeMB) || 0);
    if (!(sizeMB > 0)) { try { sizeMB = fs.statSync(v.path).size / 1024 / 1024; } catch { sizeMB = 0; } }
    if (!(duration > 0)) {
      const info = await probeVideoWithTimeout(v.path).catch(() => null);
      duration = (info && Number(info.duration)) || 0;
    }
    if (!(duration > 0) || !(sizeMB > 0)) {
      return fail('读不到视频时长/大小（文件可能损坏或不存在），已拦下未建任务、未扣费，请换一条视频');
    }
    if (kind === 'swap') {
      if (duration < 5 || duration > 300) return fail('角色替换视频须 5–300 秒（15秒一段分段拼接），当前约 ' + duration.toFixed(1) + ' 秒');
      if (sizeMB > 150) return fail('角色替换视频不能超过 150MB');
      if (!draft.refs || (!draft.refs.role && !(draft.refs.roleList||[]).length)) return fail('角色替换必须上传人物图片');
    } else {
      if (duration < 3 || duration > 3600) return fail('视频须 3–3600 秒，当前约 ' + duration.toFixed(1) + ' 秒');
      if (sizeMB > 255) return fail('视频不能超过 255MB');
    }
    const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + created.length;
    const files = { video: '' };
    try { files.video = await copyIntoTask(id, v.path, 'source'); } catch (e) { return fail('复制原视频失败：' + e.message, id); }
    if (kind === 'swap' && draft.refs && (draft.refs.role || (draft.refs.roleList||[]).length)) {
      try {
        const list = (draft.refs.roleList && draft.refs.roleList.length ? draft.refs.roleList : [draft.refs.role]).slice(0,9);
        files.refRoleList = [];
        const roleImgs = list.filter((x) => x && x.path);
        for (let i = 0; i < roleImgs.length; i++) files.refRoleList.push(await copyIntoTask(id, roleImgs[i].path, 'ref_role_' + (i + 1)));
        files.refRole = files.refRoleList[0];
        if (!files.refRole) return fail('复制人物图片失败：请重新上传', id);
      } catch (e) { return fail('复制人物图片失败：' + e.message, id); }
    }
    const modelKey = kind === 'swap' ? (draft.modelKey === 'zzai-charswap' ? 'zzai-charswap' : 'cangyuan-omni') : '';
    const plan = kind === 'swap' ? models.planExternalSegments(modelKey, duration || 15) : null;
    const kd = { ...(draft.kindData || {}) };
    if (kind === 'swap' && !kd.prompt) kd.prompt = '仅替换视频中的主体人物，严格保持原视频的动作姿态、表情、光线和背景环境完全不变';
    const task = {
      id,
      createRequestId: draft.clientRequestId || '',
      name: draft.name || (kind === 'swap' ? '角色替换' : kind === 'wm' ? '去水印' : '去字幕') + ' · ' + String(v.name || '').replace(/\.[^.]+$/, ''),
      sourceName: v.name || '', sourceDuration: duration, mode: 'short', kind, kindData: kd,
      segments: plan ? plan.segmentSeconds : null, segLines: [],
      model: kind === 'swap' ? models.getModel(modelKey).name : '本机处理', modelKey,
      maxCost: null, voice: '', voiceSample: '', script: kd.prompt || '',
      ratio: draft.ratio || kd.ratio || '9:16', quality: draft.quality || kd.quality || (kind === 'swap' ? (modelKey === 'zzai-charswap' ? '768p' : '720p') : '原画质'),
      changes: {}, keepTexts: [], refs: {}, refNames: { role: draft.refs && draft.refs.role ? draft.refs.role.name + ((draft.refs.roleList||[]).length>1?' 等 '+draft.refs.roleList.length+' 张':'') : '' },
      confirmed: true, overrides: {}, estCost: plan ? plan.cost : 0, spent: null,
      status: 'waiting', progress: 0, failReason: '', segmentFiles: {}, segmentTaskIds: {}, segmentRequestIds: {},
      needsRedo: [], outputPath: '', finalDuration: null, createdAt: new Date().toLocaleString('zh-CN'),
    };
    task.files = files;
    createdRaw.push(task);
    created.push(publicTask(task));
  }
  for (let i = createdRaw.length - 1; i >= 0; i--) store.tasks.unshift(createdRaw[i]);
  store.saveTasks();
  created.forEach(function (t) { send('task:changed', t); });
  return { ok: true, tasks: created };
}

ipcMain.handle('create-tasks', async (_e, rawDraft) => {
  if (!isPlainObj(rawDraft)) return { ok: false, error: '任务参数格式不对' };
  const draft = rawDraft;
  /* 建任务入口先拦未知 modelKey 与负数/NaN 费用：必须在框架真拆解
     （付费）与抄文件之前，写错线路不回落 Wan、不先花拆解费。
     swap 只认极速版/omni 两条线，传别的已知模型也不静默改 omni；
     wm/sub 本机处理无模型，不查。 */
  const costErr0 = costFieldsError(draft);
  if (costErr0) return { ok: false, error: costErr0 };
  if (draft.kind === 'swap') {
    if (draft.modelKey && draft.modelKey !== 'zzai-charswap' && draft.modelKey !== 'cangyuan-omni') {
      return { ok: false, error: '角色替换只支持 zzai 角色替换极速版 / 沧元 omni，收到 ' + draft.modelKey + '，已拦下未建任务、未扣费' };
    }
  } else if (draft.kind !== 'wm' && draft.kind !== 'sub') {
    const mkErr0 = unknownModelError(draft.modelKey);
    if (mkErr0) return { ok: false, error: mkErr0 };
  }
  /* 定稿A 主进程权威校验：反推重新生成只认已存任务快照，不信任
     renderer 的 confirmed/selectedRevTaskId/segments 副本；绕过 UI
     直接 IPC 同样拦截，legacy 在建任务/自动开始前拦下。 */
  const revSrcId = draft.revSourceTaskId || (draft.kindData && draft.kindData.revSourceTaskId);
  if (revSrcId || (draft.kindData && draft.kindData.revRegen)) {
    const req = revguard.validateRevRequest(store.tasks, draft, models.getModel(draft.modelKey),
      (pp) => fs.existsSync(pp));
    if (!req.ok) return { ok: false, error: req.error, code: req.code };
    const src = req.source, v = req.validation;
    draft.duration = req.duration;
    draft.refImages = req.refImages; /* 强制快照商品图，不信任 renderer refImages */
    /* 逐段生成时段提示词/段时长以已存快照为准覆盖 renderer 副本，
       防错位串段；用户改过提示词的单段生成不覆盖（legacy 已在上面拦） */
    if (draft.kindData && Array.isArray(draft.kindData.segmentPrompts) && draft.kindData.segmentPrompts.length) {
      draft.kindData = { ...draft.kindData, revRegen: true, revSourceTaskId: src.id,
        segmentPrompts: v.segmentPrompts, segmentSeconds: v.segmentSeconds, targetSeconds: v.totalSeconds };
      draft.duration = v.totalSeconds;
    }
  }
  /* 生产者幂等（BullMQ jobId 式去重）：同一次提交意图带同一个
     clientRequestId，重复调用（连点/重试）直接回放已建任务，
     不再建第二个任务、更不会重复走框架拆解等付费步骤。 */
  if (draft && draft.clientRequestId) {
    const existing = store.tasks.filter((t) => t.createRequestId === draft.clientRequestId);
    if (existing.length) return { ok: true, tasks: existing.map(publicTask), idempotentReplay: true };
  }
  // draft: { videos:[{path,name,duration}], voice:{path,name}|null, refs:{role,scene,prod}, ...表单字段 }
  // 生成类（gen/tpl/prod）没有原视频，走直出建任务；其余（short/long/frame/r11）走复刻建任务
  if (draft.kind === 'gen' || draft.kind === 'tpl' || draft.kind === 'prod') return createGenerationTasks(draft);
  if (draft.kind === 'swap' || draft.kind === 'wm' || draft.kind === 'sub') return createToolTasks(draft);
  const videos = (Array.isArray(draft.videos) ? draft.videos : []).filter((v) => v && v.path);
  if (!videos.length) return { ok: false, error: '先上传视频或解析抖音链接' };
  if (videos.length > 50) return { ok: false, error: '一次最多 50 条视频' };
  const created = [];
  const createdRaw = [];
  const frameTotal = draft.kind === 'frame' ? Math.min(50, Math.max(1, parseInt((draft.kindData||{}).count,10)||1)) : 1;
  // 框架真拆解：有zzai key时逐镜视觉描述+ASR，再按产品重写；失败回落本地提示词并明示
  let frameDecomp = null, frameDecompNote = '', frameDecompExecuted = false, frameDecompFee = null;
  if (draft.kind === 'frame' && videos[0]) {
    if (store.apiKey) {
      try {
        const base0=(store.settings.baseUrl||zzai.DEFAULT_BASE).replace(/\/$/,'');
        const dec = await tplDecompose.decomposeTemplate({ videoPath:videos[0].path, tplId:'frame-'+Date.now(), structText:'', base:base0, key:store.apiKey, workDir:path.join(store.tasksDir,'frame-decomp-'+Date.now()) });
        frameDecompExecuted = true;
        frameDecompFee = tplDecompose.decomposeFeeBreakdown({ executed: true, shots: dec.shots.length, asrSeconds: dec.asrSeconds || dec.duration, copies: frameTotal });
        const shotText = dec.shots.map(s=>'镜头'+s.index+'（'+s.start+'-'+s.end+'秒）：'+(s.desc||'')+(s.dialogue?' 台词：'+s.dialogue:'')).join('\n');
        const rw = await zzai.chatText(base0, store.apiKey, [
          {role:'system',content:'你是带货短视频编导。按对标分镜结构为用户产品重写逐镜画面与台词，只保留镜头顺序/节奏/运镜，人物场景商品全部换成用户产品，禁止出现对标原产品。输出逐镜文本。'},
          {role:'user',content:'用户产品提示词：\n'+((draft.kindData||{}).prompt||'')+'\n\n对标逐镜拆解：\n'+shotText}],{});
        const txt = String((rw&&(rw.text||rw.content))||'').trim();
        if (txt) { frameDecomp = txt; frameDecompNote='真拆解重写：'+dec.shots.length+'镜视觉描述+ASR后AI重写（'+frameDecompFee.note+'，已计入预计费用）'; }
        else frameDecompNote='拆解完成但重写为空，已回落本地提示词（拆解已执行，'+frameDecompFee.note+'）';
      } catch(e){ frameDecompNote='真拆解失败（'+String(e.message||e).slice(0,80)+'），已回落本地提示词，分解费¥0不收（已发生的平台费用以账单为准）'; }
    } else frameDecompNote='未配zzai key，框架提示词为本地组装，未执行拆解、分解费¥0不收';
  }
  for (const v of videos) {
   for (let copyIdx = 0; copyIdx < frameTotal; copyIdx++) {
    const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + copyIdx;
    const files = { video: '' };
    try { files.video = await copyIntoTask(id, v.path, 'source'); } catch (e) {
      removeTaskDir(id);
      createdRaw.forEach((t) => removeTaskDir(t.id));
      return { ok: false, error: '复制原视频失败：' + e.message };
    }
    if (draft.voice && draft.voice.path) { try { files.voice = await copyIntoTask(id, draft.voice.path, 'voice'); } catch { /* 忽略 */ } }
    for (const k of ['role', 'scene', 'prod']) {
      if (draft.refs && draft.refs[k] && draft.refs[k].path) { try { files['ref' + k[0].toUpperCase() + k.slice(1)] = await copyIntoTask(id, draft.refs[k].path, 'ref_' + k); } catch { /* 忽略 */ } }
    }
    // v7.10：1:1 商品/角色多图（refs.prodList/roleList，含首图）：全部抄进
    // 任务目录，流水线按 商品图在前、角色图在后 顺序上传带图；首图与上面
    // refProd/refRole 同一张（旧字段保留，老任务/其他页不受影响）。
    for (const [listKey, fileKey, prefix] of [['prodList', 'refProdList', 'ref_prod_'], ['roleList', 'refRoleList', 'ref_role_'], ['sceneList', 'refSceneList', 'ref_scene_']]) {
      const list = (draft.refs && Array.isArray(draft.refs[listKey])) ? draft.refs[listKey].slice(0, 9) : [];
      if (!list.length) continue;
      files[fileKey] = [];
      for (const img of list) {
        if (!img || !img.path) continue;
        try { files[fileKey].push(await copyIntoTask(id, img.path, prefix + (files[fileKey].length + 1))); } catch { /* 单张失败继续抄其余张 */ }
      }
      if (!files[fileKey].length) delete files[fileKey];
    }
    // F-05：框架页第 2 张起的商品图之前只进 kindData.refImages“留档”，主进程
    // 没抄进任务目录、流水线也没消费，只有第 1 张起作用。这里按生成类任务
    // 同款（files.refList）抄进任务目录，流水线 prepareRefs 统一上传。
    if (draft.kind === 'frame' && draft.kindData && Array.isArray(draft.kindData.refImages)) {
      files.refList = [];
      for (const img of draft.kindData.refImages.slice(0, 8)) {
        if (!img || !img.path) continue;
        try { files.refList.push(await copyIntoTask(id, img.path, 'ref_prod_extra_' + (files.refList.length + 1))); } catch { /* 单张失败继续抄其余张 */ }
      }
    }
    const duration = v.duration || 0;
    // 模式：长视频只接 1 分钟以上的视频。没传就按时长自动判（>=60 秒 = 长视频，
    // 总长不限；否则短视频），和网页版同口径；旧草稿/异常路径把不足 60 秒的视频
    // 标成长视频时，这里按视频逐个纠回短视频（渲染层只在长视频页提交）。
    const mode = resolveMode(draft.mode, duration);
    const segLen = [5, 10, 15, 20, 25, 30].includes(draft.segLen) ? draft.segLen : 15;
    // 模型：新任务默认 Wan 3.0（1:1 复刻首选）；老任务沿用 MiniMax-H3
    const modelKey = models.getModel(draft.modelKey).key;
    const model = models.getModel(modelKey);
    // 种类：short/long（向导）或 frame/r11（新界面）；kindData 存各页自己的字段
    // （1:1 线路与 7 项替换、框架的模板/商品信息等）。框架复刻：超过 30 秒按
    // 比例压缩到 30 秒（网页版 frameEffDur 同口径）；分段按压缩后的时长切，
    // 参考帧仍按原片时间轴比例映射（pipeline 的 segOrigStarts）。
    const kind = draft.kind || (mode === 'long' ? 'long' : 'short');
    const kindData = { ...(draft.kindData || {}) };
    const frameCount = frameTotal;
    if (kind === 'frame') {
      kindData.copyIndex = copyIdx + 1; kindData.copyTotal = frameCount;
      kindData.decomposeNote = frameDecompNote;
      kindData.decomposeExecuted = frameDecompExecuted;
      kindData.decomposeFeeEst = frameDecompExecuted && frameDecompFee ? frameDecompFee.perCopy : 0;
      kindData.decomposeFeeBreakdown = frameDecompExecuted ? frameDecompFee
        : tplDecompose.decomposeFeeBreakdown({ executed: false, copies: frameTotal });
      const basePrompt = frameDecomp || kindData.prompt || '';
      kindData.prompt = basePrompt + (frameCount>1 ? '\n（这是第 '+(copyIdx+1)+'/'+frameCount+' 条：同一框架重新生成，人物动作、镜头细节与其它条互不相同，不要复制其它条画面。）' : '');
    }
    const effDuration = kind === 'frame' ? Math.min(30, Math.max(1, Math.round(duration))) : null;
    // v7.4 缺口 3：1:1 按镜头切（planTaskSegments，与 pipeline.run 同口径），
    // 其余 kind 运行时不重切，保持均匀切。
    let segments, sceneSplit = false;
    if (models.isExternalModel(modelKey)) {
      const plan = models.planExternalSegments(modelKey, effDuration || duration);
      segments = plan ? plan.segmentSeconds : null;
    } else if (kind === 'r11') {
      const plan = await planTaskSegments(files.video, duration, modelKey, mode, segLen);
      segments = plan.segments;
      sceneSplit = !!plan.sceneSplit;
    } else {
      segments = mode === 'long' ? planLongSegments(duration, segLen, modelKey) : planSegments(effDuration || duration, modelKey);
    }
    const segLines = (draft.segLines && draft.segLines.length === (segments || []).length)
      ? draft.segLines.slice()
      : (mode === 'long' ? splitScriptLong(draft.script || '', segments, duration) : splitScript(draft.script || '', segments));
    const task = {
      id,
      createRequestId: draft.clientRequestId || '',
      // A-18：框架复刻数量 N 写进任务名（登记 1 条任务，N 只写进任务名与提示词）
      name: (draft.name || String(v.name || path.basename(String(v.path))).replace(/\.[^.]+$/, '')) + (kind === 'frame' && frameCount > 1 ? ' 第' + (copyIdx+1) + '/' + frameCount + '条' : ''),
      sourceName: v.name || path.basename(String(v.path)),
      sourceDuration: duration,
      mode,
      kind,
      kindData,
      // v7.7：生成方式（1:1 页开关；serial 逐段默认 / parallel 一起生成），
      // 写进任务记录，任务卡能看出用了哪种方式，流水线据此走并行或逐段
      genMode: draft.genMode === 'parallel' ? 'parallel' : 'serial',
      effDuration,
      segLen,
      segments,
      segLines,
      posA: draft.posA || '左侧',
      outfitA: draft.outfitA || '',
      model: model.name,
      modelKey,
      maxCost: draft.maxCost !== undefined && draft.maxCost !== null && draft.maxCost !== '' ? Number(draft.maxCost) : null,
      voice: draft.voiceMode || '用声音样本克隆原声',
      voiceSample: draft.voice ? draft.voice.name : '',
      script: draft.script || '',
      ratio: draft.ratio || '9:16',
      quality: draft.quality || '768p',
      changes: draft.changes || {},
      keepTexts: draft.keepTexts || [],
      productLock: draft.productLock || null,
      subtitleMode: draft.subtitleMode || null,
      refs: {},
      refNames: {
        role: draft.refs && draft.refs.role ? draft.refs.role.name + ((draft.refs.roleList || []).length > 1 ? ' 等 ' + draft.refs.roleList.length + ' 张' : '') : '',
        scene: draft.refs && draft.refs.scene ? draft.refs.scene.name + ((draft.refs.sceneList||[]).length>1?' 等 '+draft.refs.sceneList.length+' 张':'') : '',
        prod: draft.refs && draft.refs.prod ? draft.refs.prod.name + ((draft.refs.prodList || []).length > 1 ? ' 等 ' + draft.refs.prodList.length + ' 张' : '') : '',
      },
      confirmed: !!draft.confirmed,
      overrides: {},
      // 费用预估：渲染层已按各页口径算好的预计费用（1:1 是 Wan 3.0 预估接口
      // 返回的总价）优先用它；没传就按 MiniMax 固定单价算（按实际提交段总长
      // segSum(segments)，不是原片时长：16.4 秒原片实际提交 17 秒，MiniMax
      // 是 15+5=20 秒；非 MiniMax 为 null，开始生成时先调 /estimate 预估，
      // 见 pipeline.run）
      estCost: draft.estCost !== undefined && draft.estCost !== null ? Number(draft.estCost)
        : (models.isExternalModel(modelKey) && segments ? models.planExternalSegments(modelKey, effDuration || duration).cost
        : (segments ? exactCost(segSum(segments), draft.quality || '768p', modelKey) : null)),
      spent: null,
      status: 'waiting',
      progress: 0,
      failReason: '',
      segmentFiles: {},
      needsRedo: [],
      outputPath: '',
      finalDuration: null,
      createdAt: new Date().toLocaleString('zh-CN'),
    };
    if (sceneSplit) { task.sceneSplit = true; task.segmentsFromScenes = true; }
    task.files = files;
    createdRaw.push(task);
    created.push(publicTask(task));
   }
  }
  for (let i = createdRaw.length - 1; i >= 0; i--) store.tasks.unshift(createdRaw[i]);
  store.saveTasks();
  // 新建任务要立刻推给界面，否则任务列表里看不见（onTaskChanged 会把它合并进本地列表并重画）
  created.forEach(function (t) { send('task:changed', t); });
  return { ok: true, tasks: created };
});

ipcMain.handle('update-task', async (_e, id, rawPatch) => {
  const t = store.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: '任务不存在' };
  if (t.status === 'running') return { ok: false, error: '生成中的任务不能编辑，请先取消' };
  if (!isPlainObj(rawPatch)) return { ok: false, error: '修改参数格式不对' };
  const patch = rawPatch;
  // 上限防 tasks.json 被撑爆（每次保存全量同步写盘，主进程卡死）
  try {
    if (JSON.stringify(patch).length > 4 * 1024 * 1024) return { ok: false, error: '修改内容太大，已拒绝保存' };
  } catch { return { ok: false, error: '修改参数格式不对' }; }
  /* 改模型/费用先校验再落任务：未知 modelKey 不回落 Wan，
     estCost/maxCost 负数/NaN 不落盘污染闸门。 */
  if (patch.modelKey !== undefined) {
    const mkErr = unknownModelError(patch.modelKey);
    if (mkErr) return { ok: false, error: mkErr };
    if (!patch.modelKey) return { ok: false, error: '模型不能为空，已拦下未保存' };
  }
  const patchCostErr = costFieldsError(patch);
  if (patchCostErr) return { ok: false, error: patchCostErr };
  const allowed = ['name', 'script', 'ratio', 'quality', 'posA', 'outfitA', 'voice', 'changes', 'keepTexts', 'confirmed', 'overrides', 'productLock', 'subtitleMode', 'segLines', 'mode', 'segLen', 'modelKey', 'maxCost', 'kind', 'kindData', 'estCost', 'effDuration', 'revResult', 'enhItems'];
  for (const k of allowed) if (patch[k] !== undefined) t[k] = patch[k];
  // 改生成参数后输出目录里的旧成片作废：认领时按此时间戳拦截旧片顶替新片
  if (['script', 'ratio', 'quality', 'changes', 'overrides', 'subtitleMode', 'segLines', 'mode', 'segLen', 'modelKey', 'kindData', 'effDuration'].some((k) => patch[k] !== undefined)) {
    t.paramsChangedAt = Date.now();
  }
  if (patch.modelKey !== undefined) {
    // 模型换了：显示名跟着换；段长上限可能变（MiniMax 5/10/15，Seedance 2.5/Wan 可到 30 秒）
    t.modelKey = models.getModel(patch.modelKey).key;
    t.model = models.getModel(t.modelKey).name;
  }
  // 改模式、段长或模型会重算分段：旧段的已生成文件/质检对不上新段，必须清空，
  // 否则断点续跑会把旧段当成新段复用（和网页版“改计划会重置段状态”同口径，
  // 只是这里是执行层清空，不是丢台词——台词会按新分段从口播文案重切）。
  if (patch.mode !== undefined || patch.segLen !== undefined || patch.modelKey !== undefined) {
    const m = t.mode === 'long' ? 'long' : 'short';
    const len = [5, 10, 15, 20, 25, 30].includes(t.segLen) ? t.segLen : 15;
    const mk = models.getModel(t.modelKey).key;
    // 框架复刻按压缩后的时长切分段
    const dur = t.effDuration || t.sourceDuration;
    // v7.4 缺口 3：1:1 改模型/段长后重算分段也要按镜头切（与建任务/运行时同口径）
    if (models.isExternalModel(mk)) {
      const plan = models.planExternalSegments(mk, dur);
      t.segments = plan ? plan.segmentSeconds : null;
      t.sceneSplit = false;
    } else if (t.kind === 'r11' && t.files && t.files.video) {
      const plan = await planTaskSegments(t.files.video, t.sourceDuration, mk, m, len);
      t.segments = plan.segments;
      t.sceneSplit = !!plan.sceneSplit;
    } else {
      t.segments = m === 'long' ? planLongSegments(t.sourceDuration, len, mk) : planSegments(dur, mk);
    }
    t.segLines = m === 'long' ? splitScriptLong(t.script || '', t.segments, t.sourceDuration) : splitScript(t.script || '', t.segments);
    /* 计划变了：旧段文件与旧平台任务号（zzai/沧元/漫小白）一并作废，
       否则恢复轮询会拿旧模型/旧段长的任务号冒充新段。 */
    t.segmentFiles = {}; t.segmentTaskIds = {}; t.segmentTaskMeta = {}; t.segmentRequestIds = {};
    t.segmentSpent = {}; t.segmentReceipts = {}; t.segmentRefChecks = {}; t.segmentRefDropped = {};
    t.externalTaskIds = []; t.externalRequestIds = []; t.externalReceipts = {}; t.externalRefChecks = {}; t.externalRefDropped = {};
    t.zzaiTaskId = ''; t.zzaiTaskMeta = null; delete t.zzaiReceipt; delete t.zzaiRefCheck; delete t.zzaiRefDropped;
    jobState.clearLedger(t); // 计划变更：幂等台账与旧任务号一并作废
    t.needsRedo = []; t.outputPath = ''; t.finalDuration = null;
    if (t.status === 'failed' || t.status === 'redo') { t.status = 'waiting'; t.progress = 0; t.failReason = ''; }
  } else if (patch.script !== undefined && t.segLines && patch.segLines === undefined) {
    // 只改口播文案、没带逐段台词：按新文案重切每段台词；带了 segLines 就以逐段改好的为准
    t.segLines = t.mode === 'long' ? splitScriptLong(t.script || '', t.segments, t.sourceDuration) : splitScript(t.script || '', t.segments);
  }
  // 渲染层传了 estCost 就以它为准（1:1 按线路单价算，非 MiniMax 也可能有值）；
  // 没传才按 MiniMax 固定单价重算（按实际提交段总长 segSum(t.segments)，
  // 不是原片时长）
  if ((patch.quality || patch.mode !== undefined || patch.segLen !== undefined || patch.modelKey !== undefined) && patch.estCost === undefined) {
    const mk = models.getModel(t.modelKey).key;
    t.estCost = models.isExternalModel(mk)
      ? models.planExternalSegments(mk, t.effDuration || t.sourceDuration).cost
      : (t.segments ? exactCost(segSum(t.segments), t.quality, mk) : null);
  }
  store.saveTasks();
  return { ok: true, task: publicTask(t) };
});

ipcMain.handle('delete-tasks', (_e, rawIds) => {
  if (!Array.isArray(rawIds)) return { ok: false, error: '删除参数格式不对' };
  // 只删任务列表里真有的 id，目录删除走 safeTaskDir 防路径穿越；
  // 成片在输出文件夹里，不随任务删除（用户要留成片删记录是常事）。
  const known = new Set(store.tasks.map((t) => t.id));
  const ids = [...new Set(rawIds.filter((id) => typeof id === 'string' && known.has(id)))].slice(0, 1000);
  /* 正在生成的任务要先取消，否则跑完还会把卡片推回界面 */
  for (const id of ids) { const p = runningCangyuan.get(id); if (p) { try { p.cancel(); } catch { /* 忽略 */ } } }
  for (let i = taskQueue.length - 1; i >= 0; i--) if (ids.includes(taskQueue[i])) taskQueue.splice(i, 1);
  store.tasks = store.tasks.filter((t) => !ids.includes(t.id));
  for (const id of ids) removeTaskDir(id);
  store.saveTasks();
  return { ok: true, removed: ids.length };
});

ipcMain.handle('duplicate-task', async (_e, id) => {
  const t = store.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: '任务不存在' };
  const copy = JSON.parse(JSON.stringify(t));
  copy.id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  copy.name = t.name + '（副本）';
  copy.status = 'waiting'; copy.progress = 0; copy.failReason = ''; copy.needsRedo = []; copy.outputPath = ''; copy.segmentFiles = {}; copy.segmentTaskIds = {}; copy.segmentTaskMeta = {}; copy.segmentRequestIds = {}; copy.segmentSpent = {}; copy.segmentReceipts = {}; copy.segmentRefChecks = {}; copy.segmentRefDropped = {}; copy.cangyuanTaskIds = []; copy.externalTaskIds = []; copy.externalRequestIds = []; copy.externalReceipts = {}; copy.externalRefChecks = {}; copy.externalRefDropped = {}; copy.zzaiTaskId = ''; copy.zzaiTaskMeta = null; delete copy.zzaiReceipt; delete copy.zzaiRefCheck; delete copy.zzaiRefDropped; copy.spent = null; jobState.clearLedger(copy); copy.createRequestId = ''; // 副本新台账，不带原任务幂等键/远程号
  copy.stage = ''; copy.stageNote = '副本：文件已独立复制，点开始生成（不会自动续跑付费）';
  /* 独立文件：原任务的 files 全部抄进副本自己的任务目录。以前副本与原任务
     共用同一批路径，删原任务（rmSync 任务目录）副本就成空壳；画质提升/
     反推任务的 files.video 还是用户原文件路径，副本也不该跟着原文件走。
     源文件已丢失时如实报错、不建空壳副本。 */
  const copiedFrom = new Map(); // 同一源文件只抄一份（如 refProd 与 refProdList 首图）
  const copyOne = async (srcPath, subName) => {
    if (!srcPath || typeof srcPath !== 'string') return srcPath;
    if (/^https?:\/\//.test(srcPath)) return srcPath;
    if (copiedFrom.has(srcPath)) return copiedFrom.get(srcPath);
    if (!fs.existsSync(srcPath)) throw new Error('源文件找不到了：' + path.basename(srcPath) + '，副本没建，请先确认原任务文件还在');
    const dest = await copyIntoTask(copy.id, srcPath, subName);
    copiedFrom.set(srcPath, dest);
    return dest;
  };
  try {
    const files = copy.files || {};
    for (const k of Object.keys(files)) {
      if (Array.isArray(files[k])) {
        const arr = [];
        for (let i = 0; i < files[k].length; i++) arr.push(await copyOne(files[k][i], k + '_' + (i + 1)));
        files[k] = arr;
      } else if (typeof files[k] === 'string' && files[k]) files[k] = await copyOne(files[k], k);
    }
    copy.files = files;
    // kindData 里留档的素材路径同样独立（框架 refImages / 反推 prodImgs）
    const kd = copy.kindData || {};
    if (Array.isArray(kd.refImages)) {
      const arr = [];
      for (let i = 0; i < kd.refImages.length; i++) {
        const img = kd.refImages[i];
        arr.push(img && img.path ? { ...img, path: await copyOne(img.path, 'kd_ref_' + (i + 1)) } : img);
      }
      kd.refImages = arr;
    }
    if (Array.isArray(kd.prodImgs)) {
      const arr = [];
      for (let i = 0; i < kd.prodImgs.length; i++) arr.push(await copyOne(kd.prodImgs[i], 'kd_prod_' + (i + 1)));
      kd.prodImgs = arr;
    }
    if (kd.prodImg) kd.prodImg = await copyOne(kd.prodImg, 'kd_prod_1');
    copy.kindData = kd;
    // 指向原任务目录的中间产物记录清掉，副本运行时自己重建
    delete copy.segFirstFramePaths; delete copy.segClipPaths; delete copy.segGenFirstFrames;
    delete copy.currentTaskId; delete copy.revResult;
  } catch (e) {
    removeTaskDir(copy.id);
    return { ok: false, error: '复制任务失败：' + e.message };
  }
  store.tasks.unshift(copy);
  store.saveTasks();
  return { ok: true, task: publicTask(copy) };
});

ipcMain.handle('clear-done', () => {
  const done = store.tasks.filter((t) => t.status === 'done' || t.status === 'failed');
  store.tasks = store.tasks.filter((t) => t.status !== 'done' && t.status !== 'failed');
  for (const t of done) removeTaskDir(t.id); // 成片在输出文件夹，不随清理删除
  store.saveTasks();
  return { ok: true, removed: done.length };
});

ipcMain.handle('export-csv', async () => {
  const r = await dialog.showSaveDialog(mainWindow, {
    title: '导出任务 CSV', defaultPath: 'AI批量复刻-任务队列.csv',
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (r.canceled) return { ok: false };
  // 公式注入防护：任务名/文案以 = + - @ 开头时 Excel 会当公式执行，前置单引号
  const cell = (v) => {
    let t = String(v === null || v === undefined ? '' : v);
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
    return '"' + t.replace(/"/g, '""') + '"';
  };
  const rows = [[
    '任务ID', '任务名称', '原视频', '复刻模式', '人物设定图', '生成模型', '克隆声音',
    '口播文案', '画面比例', '输出清晰度', '复刻时长', '分段计划', '接缝', '预估成本(元)',
    '改动清单', '状态', '失败原因', '成片路径', '成片时长(秒)', '创建时间',
  ].map(cell).join(',')];
  for (const t of store.tasks) {
    rows.push([
      t.id, t.name, t.sourceName || '', t.mode === 'long' ? '长视频' : '短视频',
      (t.refNames && t.refNames.role) || '按对标视频',
      t.model, t.voice, t.script || '',
      t.ratio, t.quality,
      t.sourceDuration ? fmtDur(t.sourceDuration) : '与原视频一致，不限时长',
      t.segments ? t.segments.join('+') + ' 秒' : '', '0.12秒交叉溶解',
      t.estCost !== null && t.estCost !== undefined ? t.estCost.toFixed(2) : '',
      t.changes ? Object.entries(t.changes).map(([k, v]) => k + ':' + v).join(' / ') : '',
      { waiting: '等待中', running: '生成中', done: '已完成', failed: '失败', redo: '待重做' }[t.status] || t.status,
      t.failReason || '',
      t.outputPath || '', t.finalDuration || '', t.createdAt,
    ].map(cell).join(','));
  }
  try {
    await fs.promises.writeFile(r.filePath, '\ufeff' + rows.join('\r\n'), 'utf8');
  } catch (e) { return { ok: false, error: '导出失败：' + e.message }; }
  return { ok: true, path: r.filePath };
});

ipcMain.handle('open-output', (_e, id) => {
  const t = store.tasks.find((x) => x.id === id);
  if (t && t.outputPath && fs.existsSync(t.outputPath)) { shell.showItemInFolder(t.outputPath); return { ok: true }; }
  const chk = store.ensureOutputDir();
  if (!chk.ok) return { ok: false, error: '成片文件夹打不开，请在配置弹窗点「换成品文件夹」重新选一个文件夹' };
  shell.openPath(chk.dir);
  return { ok: true };
});
// ---------- 生成类直出（视频生成 / 模板生视频 / 商品生视频）：无原视频 ----------
// 一条任务 = 一次 submitVideo → pollVideo → 下载成片；参考图先上传成 URL。
async function runGenerationTask(task, isCancelled) {
  const settings = store.settings;
  const base = (settings.baseUrl || zzai.DEFAULT_BASE).replace(/\/$/, '');
  const key = settings.apiKey || '';
  if (!(await media.ffmpegExists())) throw new Error('本机 ffmpeg 不可用：客户端自带的 ffmpeg.exe 缺失，请重新下载安装客户端');
  const kd = task.kindData || {};
  const modelKey = models.getModel(task.modelKey).key;
  const report = (progress, stage, note) => {
    task.progress = progress; task.stage = stage; task.stageNote = note;
    setTaskbarProgress(progress); // N-05：任务栏进度条
    setTrayStatus('running', '生成中 ' + progress + '%'); // N-05：托盘显示生成状态
    send('task:progress', { id: task.id, progress, stage, note });
  };
  // 外部主力线：漫小白 Kling ¥0.08/11秒段、沧元 Muse Video 2.0 ¥1.80/30秒直出（旧 Muse 线已下线）
  // （旧 vidu/kl4 兼容）。目标时长自动分段并行提交、ffmpeg 拼接裁尾。
  const model = models.getModel(modelKey);
  if (models.isExternalModel(modelKey) && models.modelSupportsPurpose(modelKey, 'template')) {
    const provider = model.provider;
    const providerName = provider === 'manxiaobai' ? '漫小白' : '沧元';
    const providerModule = provider === 'manxiaobai' ? manxiaobai : cangyuan;
    let group = model.group;
    let submitModelId = model.modelId;
    let providerKey = store.getProviderKey(provider, group);
    if (!providerKey && model.altGroup && model.altModelId) {
      const altKey = store.getProviderKey(provider, model.altGroup);
      if (altKey) { providerKey = altKey; group = model.altGroup; submitModelId = model.altModelId; }
    }
    if (!providerKey) throw new Error('还没有配置' + providerName + model.groupLabel + ' key：请点顶栏 API 弹窗，在「' + providerName + '」一栏粘贴对应分组的 sk- key');
    const concurrency = providerModule.clampConcurrency(settings.cangyuanConcurrency);
    /* v7.15.35 反推逐段绑定：有 segmentPrompts 时 plan 尊重反推段时长
       （段数/段长与提示词一一对应），绝不按模型上限均匀重切错位；
       段时长缺失/段数对不上/超模型上限，提交前拦截明示未扣费。 */
    let plan;
    if (Array.isArray(kd.segmentPrompts) && kd.segmentPrompts.length) {
      if (!Array.isArray(kd.segmentSeconds) || kd.segmentSeconds.length !== kd.segmentPrompts.length) {
        throw new Error('反推段提示词 ' + kd.segmentPrompts.length + ' 段与段时长 ' + (Array.isArray(kd.segmentSeconds) ? kd.segmentSeconds.length : 0) + ' 段对不上，已停下未提交、未扣费（防段提示词错位）');
      }
      plan = models.planSegmentPrompts(modelKey, kd.segmentSeconds);
      if (plan.error) throw new Error(plan.error);
    } else {
      plan = models.planExternalSegments(modelKey, kd.targetSeconds || task.sourceDuration);
    }
    if (!plan) throw new Error('读不到目标时长，无法分段');
    const chk = store.ensureOutputDir();
    if (!chk.ok) throw new Error('成片文件夹不可用（' + (chk.error || '不可写') + '），请重新选一个文件夹');
    const safeName = (task.name || '模板视频').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '模板视频';
    const finalPath = path.join(chk.dir, `${safeName}_${task.id.slice(-6)}.mp4`);
    const segDir = path.join(store.tasksDir, task.id, 'extsegs');
    fs.mkdirSync(segDir, { recursive: true });
    if (!Array.isArray(task.externalTaskIds)) task.externalTaskIds = Array.isArray(task.cangyuanTaskIds) ? task.cangyuanTaskIds.slice() : (task.cangyuanTaskId ? [task.cangyuanTaskId] : []);
    if (!Array.isArray(task.externalRequestIds)) task.externalRequestIds = [];
    const segPathOf = (i) => path.join(segDir, 'seg' + i + '.mp4');
    /* 空段文件（下载中断的 0 字节）不算完成：无任务号要重提交，
       有任务号走对账重下载，绝不当已完成段拼进去。 */
    const needsSubmit = plan.segmentSeconds.some((_, i) => !task.externalTaskIds[i] && !segFileReady(segPathOf(i)));
    const segCost = (i) => model.billingType === 'perSecond'
      ? Math.round(Math.max(plan.segmentSeconds[i], model.secondsMin || 1) * model.pricePerSecond * 100) / 100
      : Number(model.unitPrice || 0);
    /* 总价含拆解/编导费：fee.total 写 estCost（卡片/资金明细同口径），
       剩余闸门只算未提交段的生成费，已付附加费与已提交段不重复算。 */
    const fee = totalWithExtraFee(task, plan.cost);
    task.extraFeeEst = fee.extraFee || undefined;
    task.genCostEst = plan.cost;
    task.estCost = fee.total;
    const remainingCost = remainingGenCost(plan.segmentSeconds, segCost,
      plan.segmentSeconds.map((_, i) => segFileReady(segPathOf(i))), task.externalTaskIds);
    task.remainingCostEst = remainingCost;
    if (task.maxCost !== null && task.maxCost !== undefined && isFinite(Number(task.maxCost)) && Number(task.maxCost) > 0) {
      const paidSoFar = roundCent(fee.total - remainingCost);
      if (remainingCost > Math.max(0, roundCent(Number(task.maxCost) - paidSoFar))) {
        throw new Error('剩余待付生成费约 ¥' + remainingCost.toFixed(2) + '，加上已付约 ¥' + paidSoFar.toFixed(2)
          + '（含拆解/编导费约 ¥' + fee.extraFee.toFixed(2) + '）超过你设的上限 ¥' + Number(task.maxCost).toFixed(2)
          + '，已停下未提交、未扣费。请调高上限或换更便宜的模型再试');
      }
    }
    const allRefPaths = (task.files && task.files.refList) || [];
    const refPaths = allRefPaths.slice(0, model.maxImages || 9);
    if (allRefPaths.length > refPaths.length) {
      // 超限截断明示，不静默丢图
      task.refTruncationNote = '参考图传了 ' + allRefPaths.length + ' 张、' + model.name + '最多带 ' + refPaths.length + ' 张，已截取前 ' + refPaths.length + ' 张，超出 ' + (allRefPaths.length - refPaths.length) + ' 张不带';
      report(8, '参考素材超限截断', task.refTruncationNote + '…');
    }
    const imageUrls = [];
    if (needsSubmit) {
      if (!refPaths.length) throw new Error(model.name + ' 必须带产品参考图，请先上传产品图');
      if (!key || !key.startsWith('sk-')) throw new Error(model.name + '需要先配置 zzai key：产品图要先经 zzai 上传换成公网链接，平台才能读取（上传不扣生成费）');
      report(10, '上传参考图', '正在上传 ' + refPaths.length + ' 张产品图换公网链接…');
      for (const fp of refPaths) {
        if (isCancelled && isCancelled()) throw new Error('已取消');
        imageUrls.push(await zzai.uploadFile(base, key, fp));
      }
    }
    let doneSegs = plan.segmentSeconds.filter((_, i) => segFileReady(segPathOf(i))).length;
    const saveStrict = () => store.saveTasksStrict();
    const runSeg = async (i) => {
      const segPath = segPathOf(i);
      if (segFileReady(segPath)) return segPath;
      await providerModule.acquireSlot(concurrency, isCancelled);
      const slot = 'ext' + i;
      try {
        // 已有平台任务号：只对账轮询+下载，不走参数指纹/提交分支，防重复扣费
        const existingId = task.externalTaskIds[i] || (task.attemptLedger && task.attemptLedger[slot] && task.attemptLedger[slot].remoteTaskId) || '';
        const existingRec = task.attemptLedger && task.attemptLedger[slot];
        if (existingId && !(existingRec && existingRec.state === 'blocked')) {
          report(20, '对账拉取', model.name + ' 第 ' + (i + 1) + '/' + plan.count + ' 段已有任务号，凭号拉取不重复提交…');
          let recovered;
          try {
            recovered = await providerModule.pollSegment(providerKey, existingId, (st, prog) => {
              report(20 + Math.round((doneSegs / plan.count) * 65), '对账拉取', model.name + ' 第 ' + (i + 1) + '/' + plan.count + ' 段 ' + st + (prog !== undefined && prog !== null ? ' ' + prog + '%' : '') + '…');
            }, isCancelled, { modelKey, cost: segCost(i) });
          } catch (e) {
            if (e && e.terminalFailure) {
              task.externalTaskIds[i] = null; task.externalRequestIds[i] = null;
              try { jobState.markTerminalFailure(task, slot, e, saveStrict); } catch { saveStrict(); }
            }
            throw e;
          }
          try { jobState.markDownloading(task, slot, saveStrict); } catch { /* 台账异常不拦拉取 */ }
          const dlInfo = {};
          if (recovered.needsAuthDownload && provider === 'manxiaobai') await manxiaobai.downloadContent(providerKey, recovered.remoteId || existingId, segPath, null, { downloadInfo: dlInfo, expectedDuration: plan.segmentSeconds[i] });
          else if (recovered.url) await zzai.downloadFile(recovered.url, segPath, { downloadInfo: dlInfo, expectedDuration: plan.segmentSeconds[i] });
          else throw new Error(providerName + '任务已完成但没返回成片地址，任务号已保留');
          task.segmentDownloads = task.segmentDownloads || {}; task.segmentDownloads[slot] = dlInfo;
          const segInfo = await media.probeVideo(segPath);
          if (!segInfo || !(segInfo.duration > 0)) throw new Error(providerName + '成片下载下来但文件不可用，任务号已保留，客户端会自动对账重新下载');
          task.externalTaskIds[i] = existingId;
          try { jobState.markSucceeded(task, slot, segCost(i), saveStrict); } catch { saveStrict(); }
          doneSegs++;
          return segPath;
        }
        /* v7.15.34 segNote收窄：只锁人物身份与产品外观，场景/动作/台词
           以本段提示词为准（逐段不同场景时旧文案与段提示词冲突）。 */
        const segPrompt = (Array.isArray(kd.segmentPrompts) && kd.segmentPrompts[i])
          ? String(kd.segmentPrompts[i]) : (kd.prompt || task.script || '');
        const segNote = plan.count > 1
          ? '这是整条视频的第 ' + (i + 1) + '/' + plan.count + ' 段：只锁定人物身份与产品外观与参考图一致；场景、动作、台词以本段提示词为准，不要重复开头，不要出现片头片尾字幕。'
          : '只锁定人物身份与产品外观与参考图一致；场景、动作、台词以本段提示词为准。';
        /* 状态机+幂等台账：提交前落意图；漫小白台账键当 request_id
           服务端去重，沧元结果未知拦截对账，终态失败清号新尝试。 */
        const begin = jobState.beginAttempt(task, slot, {
          provider, modelKey, seconds: plan.segmentSeconds[i],
          serverIdempotent: provider === 'manxiaobai',
          existingRemoteTaskId: task.externalTaskIds[i] || '',
          existingRequestId: task.externalRequestIds[i] || '',
          fingerprintPayload: {
            provider, modelKey, modelId: submitModelId, seconds: plan.segmentSeconds[i],
            ratio: task.ratio || '9:16', quality: task.quality || '',
            prompt: segPrompt, segNote, refPaths,
          },
        }, saveStrict);
        if (begin.action === 'blocked') {
          const e = new Error('第 ' + (i + 1) + ' 段已停下防重复扣费：' + begin.reason);
          e.submitAmbiguous = !!begin.unknown;
          e.jobBlocked = true;
          throw e;
        }
        if (begin.isNewAttempt) {
          task.externalTaskIds[i] = null;
          task.externalRequestIds[i] = null;
          if (task.externalReceipts) delete task.externalReceipts[i];
          if (task.externalRefChecks) delete task.externalRefChecks[i];
          if (task.externalRefDropped) delete task.externalRefDropped[i];
        }
        let taskId = begin.attempt.remoteTaskId || task.externalTaskIds[i] || null;
        if (begin.action === 'submit') {
          report(15, '提交生成', '正在向' + providerName + '提交 ' + model.name + ' 第 ' + (i + 1) + '/' + plan.count + ' 段（预估 ¥' + segCost(i).toFixed(2) + '，失败退款以平台账单为准）…');
          const requestId = provider === 'manxiaobai' ? begin.attempt.idempotencyKey : null;
          if (requestId) { task.externalRequestIds[i] = requestId; saveStrict(); }
          let sub;
          try {
            sub = await providerModule.submitSegment(providerKey, {
              modelKey, modelId: submitModelId, requestId, mode: 'template',
              prompt: segPrompt,
              segmentNote: segNote,
              seconds: plan.segmentSeconds[i], ratio: task.ratio || '9:16', imageUrls,
              resolution: models.resolutionFor(modelKey, task.quality || '720p'),
            });
          } catch (e) {
            const cls = jobState.classifySubmitError(e);
            if (cls === 'rejected') {
              jobState.markRejected(task, slot, e, saveStrict);
              task.externalRequestIds[i] = null;
            } else {
              jobState.markUnknown(task, slot, e, saveStrict);
              e.submitAmbiguous = true;
              if (provider !== 'manxiaobai') {
                e.message = String(e.message || e) + '（提交结果未知：请求可能已到' + providerName + '建了任务并扣费，已记入台账。先去' + providerName + '后台核对，确认没有后在任务详情点「已核对后台无此任务，允许重提」再重试）';
              }
            }
            throw e;
          }
          taskId = sub.taskId;
          task.externalTaskIds[i] = taskId;
          if (sub.requestId) task.externalRequestIds[i] = sub.requestId;
          if (sub.receipt) { task.externalReceipts = task.externalReceipts || {}; task.externalReceipts[i] = sub.receipt; }
          if (sub.verification) {
            task.externalRefChecks = task.externalRefChecks || {};
            task.externalRefChecks[i] = sub.verification;
            if (sub.verification.dropped && sub.verification.dropped.length) {
              task.externalRefDropped = task.externalRefDropped || {};
              task.externalRefDropped[i] = sub.verification.note;
            } else {
              report(18, '回执验参考', model.name + ' 第 ' + (i + 1) + '/' + plan.count + ' 段：' + sub.verification.note);
            }
          }
          jobState.markSubmitted(task, slot, taskId, sub.requestId || requestId || '', saveStrict);
          if (task.externalRefDropped && task.externalRefDropped[i]) {
            jobState.markBlocked(task, slot, task.externalRefDropped[i], saveStrict);
            throw new Error('第 ' + (i + 1) + ' 段' + task.externalRefDropped[i]);
          }
        } else {
          task.externalTaskIds[i] = taskId;
          report(20, '恢复轮询', model.name + ' 第 ' + (i + 1) + '/' + plan.count + ' 段已有任务号，恢复轮询不重复提交…');
        }
        let result;
        try {
          result = await providerModule.pollSegment(providerKey, taskId, (st, prog) => {
            report(20 + Math.round((doneSegs / plan.count) * 65), '生成中', model.name + ' 第 ' + (i + 1) + '/' + plan.count + ' 段 ' + st + (prog !== undefined && prog !== null ? ' ' + prog + '%' : '') + '（已完成 ' + doneSegs + '/' + plan.count + ' 段）…');
          }, isCancelled, { modelKey, cost: segCost(i) });
        } catch (e) {
          if (!(e && e.terminalFailure)) jobState.markPolling(task, slot, saveStrict);
          throw e;
        }
        jobState.markDownloading(task, slot, saveStrict);
        const dlInfo = {};
        if (result.needsAuthDownload && provider === 'manxiaobai') {
          await manxiaobai.downloadContent(providerKey, result.remoteId || taskId, segPath, null, { downloadInfo: dlInfo, expectedDuration: plan.segmentSeconds[i] });
        } else if (result.url) {
          await zzai.downloadFile(result.url, segPath, { downloadInfo: dlInfo, expectedDuration: plan.segmentSeconds[i] });
        } else {
          throw new Error(providerName + '任务已完成但没返回成片地址');
        }
        if (!segFileReady(segPath)) {
          try { fs.unlinkSync(segPath); } catch { /* ignore */ }
          throw new Error(providerName + '第 ' + (i + 1) + ' 段下载下来是空文件，任务号已保留，点重试只重新下载、不重新生成');
        }
        task.segmentDownloads = task.segmentDownloads || {}; task.segmentDownloads[slot] = dlInfo;
        jobState.markSucceeded(task, slot, segCost(i), saveStrict);
        doneSegs++;
        report(20 + Math.round((doneSegs / plan.count) * 65), '生成中', model.name + ' 已完成 ' + doneSegs + '/' + plan.count + ' 段…');
        return segPath;
      } catch (e) {
        if (e && e.terminalFailure) {
          /* 终态失败段清任务号+request_id，台账转 terminal_failed，
             点重试新尝试新幂等键；超时/下载失败保留存档恢复轮询。 */
          task.externalTaskIds[i] = null;
          task.externalRequestIds[i] = null;
          if (task.externalReceipts) delete task.externalReceipts[i];
          if (task.externalRefChecks) delete task.externalRefChecks[i];
          jobState.markTerminalFailure(task, slot, e, saveStrict);
        }
        throw e;
      } finally {
        providerModule.releaseSlot();
      }
    };
    report(12, '排队', model.name + ' 共 ' + plan.count + ' 段（目标 ' + plan.target + ' 秒，总价 ¥' + fee.total.toFixed(2)
      + (fee.extraFee ? '，含拆解/编导费约 ¥' + fee.extraFee.toFixed(2) + '（已付不重复算）' : '')
      + '，剩余待付生成费 ¥' + remainingCost.toFixed(2) + '），并发 ' + concurrency + ' 条，排队不预扣…');
    const segPaths = await Promise.all(plan.segmentSeconds.map((_, i) => runSeg(i)));
    let outPath = finalPath;
    // 拼接+裁尾+烧字幕合并至多一次编码、保原分辨率原帧率；单段无处理
    // 直接复制官网原文件。旧链 assemble→trimToDuration→burnSubtitleText
    // 最多三次重编码，是成片糊的主因之一。
    const burnFilter = (kd.burnSubtitle && kd.dialogue)
      ? media.buildBurnFilter(kd.dialogue, plan.target) : '';
    if (plan.count > 1) report(90, '拼接', '正在拼接 ' + plan.count + ' 段（一次编码）…');
    if (burnFilter) report(95, '烧字幕', '烧字幕与拼接合并同一次编码…');
    try {
      await media.assemblePlanned(segPaths, segPaths.map(() => null), finalPath,
        { targetDuration: plan.target, extraVideoFilter: burnFilter || undefined });
    } catch (e) {
      if (!burnFilter) throw e;
      report(95, '烧字幕', '字幕没烧上（' + String(e.message || e).slice(0, 60) + '），保留无字幕成片');
      await media.assemblePlanned(segPaths, segPaths.map(() => null), finalPath,
        { targetDuration: plan.target });
    }
    const info = await media.probeVideo(outPath);
    /* 实扣/预计都写总价（含拆解/编导费），与任务卡、资金明细一致；
       生成费单列 genCostEst 对账，不再用 plan.cost 覆盖总价。 */
    task.spent = fee.total;
    task.estCost = fee.total;
    task.remainingCostEst = 0;
    return { finalPath: outPath, duration: info.duration, fellBack: !!chk.fellBack };
  }
  if (!key || !key.startsWith('sk-')) throw new Error('还没有配置 API key：请先点顶栏「zzai API」登录，粘贴 sk- 开头的 key');
  /* v7.15.35 zzai 线反推逐段生成：segmentPrompts[i] 与 segmentSeconds[i]
     一一绑定逐段提交（每段独立台账槽 revseg{i}，已有任务号只恢复轮询
     不重提），全部段下载后 assemblePlanned 拼接（同规格 concat copy
     零编码，规格不一至多一次 crf14 编码并在结果明示 encodes）。
     段数对不上/任一段超模型范围，提交前整单拦截未扣费。 */
  if (Array.isArray(kd.segmentPrompts) && kd.segmentPrompts.length) {
    if (!Array.isArray(kd.segmentSeconds) || kd.segmentSeconds.length !== kd.segmentPrompts.length) {
      throw new Error('反推段提示词 ' + kd.segmentPrompts.length + ' 段与段时长 ' + (Array.isArray(kd.segmentSeconds) ? kd.segmentSeconds.length : 0) + ' 段对不上，已停下未提交、未扣费（防段提示词错位）');
    }
    const segPlan = models.planSegmentPrompts(modelKey, kd.segmentSeconds);
    if (segPlan.error) throw new Error(segPlan.error);
    const saveStrictSeg = () => store.saveTasksStrict();
    const refPathsSeg = (task.files && task.files.refList) || [];
    const segDir = path.join(store.tasksDir, task.id, 'revsegs');
    fs.mkdirSync(segDir, { recursive: true });
    if (!Array.isArray(task.segmentTaskIds)) task.segmentTaskIds = [];
    const chkSeg = store.ensureOutputDir();
    if (!chkSeg.ok) throw new Error('成片文件夹不可用（' + (chkSeg.error || '不可写') + '），请重新选一个文件夹');
    let imageUrlsSeg = null;
    let spentSeg = 0, spentKnownSeg = true;
    const segPaths = [];
    for (let i = 0; i < segPlan.count; i++) {
      const segPath = path.join(segDir, 'seg' + i + '.mp4');
      segPaths.push(segPath);
      if (segFileReady(segPath)) continue; // 已下载段不重生成
      const slot = 'revseg' + i;
      const segPrompt = String(kd.segmentPrompts[i]);
      const beginSeg = jobState.beginAttempt(task, slot, {
        provider: 'zzai', modelKey, seconds: segPlan.segmentSeconds[i], serverIdempotent: false,
        existingRemoteTaskId: task.segmentTaskIds[i] || '',
        fingerprintPayload: { provider: 'zzai', modelKey, seconds: segPlan.segmentSeconds[i],
          quality: task.quality || '', ratio: task.ratio || '9:16', prompt: segPrompt, refPaths: refPathsSeg },
      }, saveStrictSeg);
      if (beginSeg.action === 'blocked') {
        const e = new Error('第 ' + (i + 1) + ' 段已停下防重复扣费：' + beginSeg.reason);
        e.submitAmbiguous = !!beginSeg.unknown; e.jobBlocked = true; throw e;
      }
      if (beginSeg.isNewAttempt) task.segmentTaskIds[i] = null;
      let segTaskId = beginSeg.attempt.remoteTaskId || task.segmentTaskIds[i] || null;
      if (beginSeg.action !== 'resume' || !segTaskId) {
        if (imageUrlsSeg === null) {
          imageUrlsSeg = [];
          try {
            if (refPathsSeg.length) {
              report(5, '上传参考图', '正在上传 ' + refPathsSeg.length + ' 张参考图…');
              for (const fp of refPathsSeg) {
                if (isCancelled && isCancelled()) throw new Error('已取消');
                imageUrlsSeg.push(await zzai.uploadFile(base, key, fp));
              }
            }
          } catch (e) { jobState.markNotSubmitted(task, slot, e, saveStrictSeg); throw e; }
        }
        report(10 + Math.round((i / segPlan.count) * 70), '提交生成',
          '正在向 zzai 提交第 ' + (i + 1) + '/' + segPlan.count + ' 段（' + segPlan.segmentSeconds[i] + ' 秒，逐段提示词绑定）…');
        let subSeg;
        try {
          subSeg = await zzai.submitVideo(base, key, {
            modelKey, prompt: segPrompt, imageUrls: imageUrlsSeg,
            seconds: segPlan.segmentSeconds[i], resolution: task.quality,
            ratio: task.ratio || '9:16', maxCost: task.maxCost,
          });
          segTaskId = subSeg.taskId;
        } catch (e) {
          const cls = jobState.classifySubmitError(e);
          if (cls === 'rejected') jobState.markRejected(task, slot, e, saveStrictSeg);
          else {
            jobState.markUnknown(task, slot, e, saveStrictSeg);
            e.submitAmbiguous = true;
            e.message = String(e.message || e) + '（第 ' + (i + 1) + ' 段提交结果未知：可能已建任务扣费，已记入台账。先去 zzai 后台核对，确认没有后再重试）';
          }
          throw e;
        }
        task.segmentTaskIds[i] = segTaskId;
        if (subSeg && subSeg.verification && subSeg.verification.dropped && subSeg.verification.dropped.length) {
          jobState.markSubmitted(task, slot, segTaskId, '', saveStrictSeg);
          jobState.markBlocked(task, slot, subSeg.verification.note, saveStrictSeg);
          const e = new Error('第 ' + (i + 1) + ' 段' + subSeg.verification.note);
          e.jobBlocked = true; throw e;
        }
        jobState.markSubmitted(task, slot, segTaskId, '', saveStrictSeg);
      } else {
        task.segmentTaskIds[i] = segTaskId;
        report(20, '恢复轮询', '第 ' + (i + 1) + '/' + segPlan.count + ' 段已有任务号，恢复轮询不重复提交…');
      }
      let resultSeg;
      try {
        resultSeg = await zzai.pollVideo(base, key, segTaskId, modelKey, (status, prog) => {
          report(10 + Math.round(((i + (prog || 0) / 100) / segPlan.count) * 75), '生成中',
            '第 ' + (i + 1) + '/' + segPlan.count + ' 段 ' + status + (prog !== undefined && prog !== null ? ' ' + prog + '%' : '') + '…');
        }, isCancelled, 3600000);
      } catch (e) {
        if (e && e.terminalFailure) { task.segmentTaskIds[i] = null; jobState.markTerminalFailure(task, slot, e, saveStrictSeg); }
        else jobState.markPolling(task, slot, saveStrictSeg);
        throw e;
      }
      jobState.markDownloading(task, slot, saveStrictSeg);
      await zzai.downloadFile(resultSeg.url, segPath, {});
      if (!segFileReady(segPath)) {
        try { fs.unlinkSync(segPath); } catch { /* ignore */ }
        throw new Error('第 ' + (i + 1) + ' 段下载下来是空文件，任务号已保留，点重试只重新下载、不重新生成');
      }
      if (resultSeg.cost !== null && resultSeg.cost !== undefined) spentSeg += Number(resultSeg.cost) || 0;
      else spentKnownSeg = false;
      jobState.markSucceeded(task, slot, resultSeg.cost, saveStrictSeg);
    }
    const safeNameSeg = (task.name || '反推重新生成').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '反推重新生成';
    const finalPathSeg = path.join(chkSeg.dir, `${safeNameSeg}_${task.id.slice(-6)}.mp4`);
    report(90, '拼接', '正在拼接 ' + segPlan.count + ' 段（同规格零编码 concat copy）…');
    const asm = await media.assemblePlanned(segPaths, segPaths.map(() => null), finalPathSeg,
      { targetDuration: segPlan.target });
    task.assembleInfo = { encodes: asm.encodes, concatCopy: !!asm.concatCopy, copied: !!asm.copied };
    media.applyPostProcessState(task, { rawSaved: true, skipped: true, reason: 'raw-saved' });
    const infoSeg = await media.probeVideo(finalPathSeg);
    if (spentKnownSeg && spentSeg > 0) {
      const feeSeg = totalWithExtraFee(task, roundCent(spentSeg), true);
      task.genSpent = roundCent(spentSeg);
      task.extraFeeEst = feeSeg.extraFee || undefined;
      task.spent = feeSeg.total;
      if (task.estCost === null || task.estCost === undefined) task.estCost = feeSeg.total;
    } else task.spent = null;
    return { finalPath: finalPathSeg, duration: infoSeg.duration, fellBack: !!chkSeg.fellBack };
  }
  /* 状态机+幂等台账（job-state.js）：提交前先落意图（submitting+幂等键
     +参数指纹），已有 zzai 任务号恢复轮询不重复提交，终态失败清号后
     新尝试，提交结果未知拦截待对账。zzai 未核实支持服务端幂等键，
     不假装服务端去重，靠台账状态拦截重复提交。 */
  const saveStrict = () => store.saveTasksStrict();
  const refPathsDirect = (task.files && task.files.refList) || [];
  const begin = jobState.beginAttempt(task, 'direct', {
    provider: 'zzai', modelKey, seconds: task.sourceDuration, serverIdempotent: false,
    existingRemoteTaskId: task.zzaiTaskId || '',
    fingerprintPayload: {
      provider: 'zzai', modelKey, seconds: task.sourceDuration,
      quality: task.quality || '', ratio: task.ratio || '9:16',
      prompt: kd.prompt || task.script || '', refPaths: refPathsDirect,
      maxCost: task.maxCost || null,
    },
  }, saveStrict);
  if (begin.action === 'blocked') {
    const e = new Error('已停下防重复扣费：' + begin.reason);
    e.submitAmbiguous = !!begin.unknown;
    e.jobBlocked = true;
    throw e;
  }
  if (begin.isNewAttempt) {
    task.zzaiTaskId = ''; task.zzaiTaskMeta = null;
    delete task.zzaiReceipt; delete task.zzaiRefCheck; delete task.zzaiRefDropped;
  }
  let taskId = begin.attempt.remoteTaskId || task.zzaiTaskId || null;
  if (task.zzaiRefDropped && begin.action === 'resume') {
    // 上次回执已确认参考被丢弃（或崩溃在标 blocked 之前）：停下不轮询
    jobState.markBlocked(task, 'direct', task.zzaiRefDropped, saveStrict);
    const e = new Error(task.zzaiRefDropped);
    e.jobBlocked = true;
    throw e;
  }
  if (begin.action === 'resume' && taskId) {
    task.zzaiTaskId = taskId;
    task.zzaiTaskMeta = { modelKey, seconds: task.sourceDuration };
    report(30, '恢复轮询', '已有 zzai 任务号，恢复轮询不重复提交、不重复扣费（task_id：' + taskId + '）…');
  } else {
    // ① 参考图上传（本地路径 → 签名 URL）；上传失败还没提交，不算结果未知
    const imageUrls = [];
    try {
      if (refPathsDirect.length) {
        report(5, '上传参考图', `正在上传 ${refPathsDirect.length} 张参考图…`);
        for (const fp of refPathsDirect) {
          if (isCancelled && isCancelled()) throw new Error('已取消');
          imageUrls.push(await zzai.uploadFile(base, key, fp));
        }
      }
    } catch (e) {
      jobState.markNotSubmitted(task, 'direct', e, saveStrict);
      throw e;
    }
    // ② 提交（buildVideoBody 会按模型校验时长/素材/分辨率映射，不合格直接拦截）
    report(15, '提交生成', `正在向 zzai 提交（${task.model} · ${task.sourceDuration} 秒 · ${task.quality}）…`);
    let sub;
    try {
      sub = await zzai.submitVideo(base, key, {
        modelKey,
        prompt: kd.prompt || task.script || '',
        imageUrls,
        seconds: task.sourceDuration,
        resolution: task.quality,
        ratio: task.ratio || '9:16',
        maxCost: task.maxCost,
      });
      taskId = sub.taskId;
    } catch (e) {
      const cls = jobState.classifySubmitError(e);
      if (cls === 'rejected') {
        jobState.markRejected(task, 'direct', e, saveStrict);
      } else {
        jobState.markUnknown(task, 'direct', e, saveStrict);
        e.submitAmbiguous = true;
        e.message = String(e.message || e) + '（提交结果未知：请求可能已到 zzai 建了任务并扣费，已记入台账。先去 zzai 后台核对，确认没有后在任务详情点「已核对后台无此任务，允许重提」再重试）';
      }
      throw e;
    }
    task.zzaiTaskId = taskId;
    task.zzaiTaskMeta = { modelKey, seconds: task.sourceDuration };
    /* 回执验参考（与 pipeline 同口径）：submitVideo 新返回的
       receipt/verification 必须消费——参考被平台丢弃时先存档任务号
       再停下标 blocked，同参数不重提、不轮询出片冒充复刻；
       改参数后指纹变化，台账才允许新尝试。 */
    if (sub && sub.receipt) task.zzaiReceipt = sub.receipt;
    if (sub && sub.verification) {
      task.zzaiRefCheck = sub.verification;
      if (sub.verification.dropped && sub.verification.dropped.length) {
        task.zzaiRefDropped = sub.verification.note;
      }
    }
    jobState.markSubmitted(task, 'direct', taskId, '', saveStrict); // 提交后立刻存档
    if (task.zzaiRefDropped) {
      jobState.markBlocked(task, 'direct', task.zzaiRefDropped, saveStrict);
      const e = new Error(task.zzaiRefDropped);
      e.jobBlocked = true;
      throw e;
    }
    report(30, '等待生成', '已提交，平台正在生成（task_id：' + taskId + '）'
      + (sub && sub.verification ? '；' + sub.verification.note : '') + '…');
  }
  // ③ 轮询（Seedance 新接口认 completed，Wan/MiniMax 旧接口认 SUCCESS）
  let result;
  try {
    result = await zzai.pollVideo(base, key, taskId, modelKey, (status, prog) => {
      report(30 + Math.round((prog || 0) * 0.6), '生成中', '平台状态：' + status + (prog !== undefined && prog !== null ? '（' + prog + '%）' : ''));
    }, isCancelled, 3600000);
  } catch (e) {
    if (e && e.terminalFailure) { task.zzaiTaskId = ''; task.zzaiTaskMeta = null;
      delete task.zzaiReceipt; delete task.zzaiRefCheck; delete task.zzaiRefDropped;
      jobState.markTerminalFailure(task, 'direct', e, saveStrict);
    }
    else jobState.markPolling(task, 'direct', saveStrict);
    throw e; // 超时/网络：保留任务号恢复轮询
  }
  jobState.markDownloading(task, 'direct', saveStrict);
  // ④ 下载成片到输出文件夹
  report(92, '下载成片', '生成完成，正在下载成片…');
  const chk = store.ensureOutputDir();
  if (!chk.ok) throw new Error('成片文件夹不可用（' + (chk.error || '不可写') + '），请重新选一个文件夹');
  const safeName = (task.name || '生成视频').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '生成视频';
  const finalPath = path.join(chk.dir, `${safeName}_${task.id.slice(-6)}.mp4`);
  const dlInfo = {};
  await zzai.downloadFile(result.url, finalPath, { downloadInfo: dlInfo });
  task.downloadInfo = dlInfo;
  media.applyPostProcessState(task, { rawSaved: true, skipped: true, reason: 'raw-saved' });
  if (!segFileReady(finalPath)) {
    try { fs.unlinkSync(finalPath); } catch { /* ignore */ }
    throw new Error('成片下载下来是空文件，任务号已保留，点重试只重新下载、不重新生成');
  }
  const info = await media.probeVideo(finalPath);
  /* 实扣写总价：生成实扣 + 编导费（显式字段），与 estCost/资金明细
     同口径；生成实扣单列 genSpent。无实扣金额时不编造 spent。 */
  if (result.cost !== null && result.cost !== undefined) {
    const fee = totalWithExtraFee(task, Number(result.cost), true);
    task.genSpent = Number(result.cost);
    task.extraFeeEst = fee.extraFee || undefined;
    task.spent = fee.total;
    if (task.estCost === null || task.estCost === undefined) task.estCost = fee.total;
  } else {
    task.spent = null;
  }
  jobState.markSucceeded(task, 'direct', result.cost, saveStrict);
  return { finalPath, duration: info.duration, fellBack: !!chk.fellBack };
}


// ---------- 去水印 / 去字幕：本机逐帧检测文字区域并邻域修复（不模糊、不裁切） ----------
async function runLocalToolTask(task, isCancelled) {
  if (!(await media.ffmpegExists())) throw new Error('本机 ffmpeg 不可用：客户端自带的 ffmpeg.exe 缺失，请重新下载安装客户端');
  const mode = task.kind === 'wm' ? 'watermark' : 'subtitle';
  const label = task.kind === 'wm' ? '去水印' : '去字幕';
  const report = (progress, stage, note) => {
    task.progress = progress; task.stage = stage; task.stageNote = note;
    setTaskbarProgress(progress);
    setTrayStatus('running', label + '中 ' + progress + '%');
    send('task:progress', { id: task.id, progress, stage, note });
  };
  const chk = store.ensureOutputDir();
  if (!chk.ok) throw new Error('成片文件夹不可用（' + (chk.error || '不可写') + '），请重新选一个文件夹');
  const safeName = (task.sourceName || label).replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || label;
  const finalPath = path.join(chk.dir, safeName + '_' + label + '_' + task.id.slice(-6) + '.mp4');
  report(5, label + '中', '正在逐帧检测' + (mode === 'watermark' ? '角标水印' : '字幕文字') + '并修复背景（本机处理，不花钱；复杂纹理可能有轻微涂抹）…');
  const r = await media.removeTextInpaint(task.files.video, finalPath, {
    mode,
    isCancelled,
    onProgress: (p) => report(5 + Math.round(p * 0.9), label + '中', '本机修复中 ' + Math.round(p) + '%（不模糊遮盖、不裁切画面）…'),
  });
  if (isCancelled && isCancelled()) throw new Error('已取消');
  if (r && r.skipped) {
    // 没检测到/无引擎：原文件另存真无损，状态 skipped 明示，
    // 绝不把复制原文件标成 postProcessed（M6）
    await fs.promises.copyFile(task.files.video, finalPath);
    media.applyPostProcessState(task, { rawSaved: true, skipped: true, reason: r.reason || 'skipped' });
    task.stageNote = label + (r.reason === 'no-detector'
      ? '未处理（本机无文字检测/修复引擎），已保留原文件原画质（skipped，未冒充后处理完成）'
      : '未检测到' + (mode === 'watermark' ? '水印' : '字幕') + '，已保留原文件原画质不重编码（skipped）');
  } else {
    const qc = await qualityCheck.compareQuality(task.files.video, finalPath, { excludeTextBands: true });
    task.qualityCheck = qc;
    if (qc.level === 'bad') {
      await fs.promises.copyFile(task.files.video, finalPath); // QC回滚原文件，状态 skipped
      media.applyPostProcessState(task, { rawSaved: true, skipped: true, reason: 'qc-rollback' });
      task.stageNote = qc.note;
    } else {
      media.applyPostProcessState(task, { rawSaved: true, postProcessed: true, skipped: false, reason: 'manual-post-processed' });
      task.stageNote = label + '完成（本机修复）。全图 SSIM 对局部文字残留不敏感，请放大检查原文字位置有无涂抹痕/残边，复杂纹理可能不无痕。';
      task.postProcessedPath = finalPath;
    }
  }
  const info = await media.probeVideo(finalPath);
  task.spent = 0;
  task.estCost = 0;
  return { finalPath, duration: info.duration, fellBack: !!chk.fellBack, note: task.stageNote || '' };
}

// ---------- 画质提升：本机 ffmpeg 依次执行（一次只跑一个任务） ----------
let enhQueueRunning = false;
let enhCancel = false;
async function runEnhanceQueue() {
  if (enhQueueRunning) return;
  enhQueueRunning = true; enhCancel = false;
  try {
    for (;;) {
      const t = store.tasks.find((x) => x.kind === 'enh' && x.status === 'waiting');
      if (!t || enhCancel) break;
      if (runningTasks.size >= taskConcurrencyLimit()) {
        /* 满并发入队等空位：只 break 会成孤儿 waiting（没人再调
           runEnhanceQueue），入 taskQueue 后任一任务完成 drain
           按 kind 分发回 runEnhanceQueue。 */
        enqueueTask(t.id);
        break;
      }
      t.status = 'running'; t.progress = 1; t.failReason = ''; t.startedAt = Date.now();
      store.saveTasks(); send('task:changed', publicTask(t));
      let cancelled = false;
      runningTasks.set(t.id, { cancel() { cancelled = true; enhCancel = true; } });
      try {
        const kd = t.kindData || {};
        const chk = store.ensureOutputDir();
        if (!chk.ok) throw new Error('成片文件夹不可用：' + (chk.error || '不可写'));
        const safeName = (t.sourceName || '提升').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '提升';
        const outPath = path.join(chk.dir, safeName + '_' + (kd.targetRes || '1080P') + '_' + t.id.slice(-6) + '.mp4');
        const aiMode = kd.mode === 'ai';
        t.progress = 5; t.stage = '提升中';
        t.stageNote = (aiMode ? '本地AI超分 Real-ESRGAN（免费，需独显）到 ' : '本机快速放大（降噪+锐化）到 ') + (kd.targetRes || '1080P') + ' · ' + (kd.fps || 30) + 'fps…';
        setTaskbarProgress(5); // N-05
        setTrayStatus('running', '画质提升中'); // N-05
        send('task:progress', { id: t.id, progress: 5, stage: t.stage, note: t.stageNote });
        if (aiMode) {
          await media.enhanceVideoAI(t.files.video, outPath, kd.targetRes || '1080P', kd.fps || 30, {
            isCancelled: () => cancelled,
            onProgress: (p, note) => { t.progress = p; t.stageNote = note; setTaskbarProgress(p); send('task:progress', { id: t.id, progress: p, stage: t.stage, note }); },
          });
        } else {
          await media.enhanceVideo(t.files.video, outPath, kd.targetRes || '1080P', kd.fps || 30);
        }
        if (cancelled) throw new Error('已取消');
        const info = await media.probeVideo(outPath);
        t.outputPath = outPath; t.finalDuration = +info.duration.toFixed(1);
        t.status = 'done'; t.progress = 100; t.stage = '已完成';
        t.stageNote = ((kd.mode === 'ai' ? '本地AI超分 Real-ESRGAN（免费）' : '本机快速放大') + '（不降档）到 ') + info.width + '×' + info.height + '，保存到 ' + outPath;
        setTaskbarProgress(null); // N-05：完成，清除任务栏进度
        setTrayStatus('done', '已完成'); // N-05
      } catch (err) {
        t.status = 'failed'; t.failReason = err.message || String(err); t.stage = '失败';
        setTaskbarProgress(null); // N-05
        setTrayStatus('idle', '空闲'); // N-05
      } finally { runningTasks.delete(t.id); drainTaskQueue(); }
      store.saveTasks(); sendTaskChangedIfAlive(t);
    }
  } finally { enhQueueRunning = false; drainTaskQueue(); } // 完成/退出时重调：放行排队任务（含排队画质提升）
}

ipcMain.handle('submit-enhance', async (_e, items) => {
  // 画质提升是本机 ffmpeg 免费做的，不调 zzai、不花钱，不用配 key
  if (!(await media.ffmpegExists())) return { ok: false, error: '本机 ffmpeg 不可用：客户端自带的 ffmpeg.exe 缺失，请重新下载安装客户端' };
  const valid = (Array.isArray(items) ? items : []).filter((it) => it && it.path && fs.existsSync(it.path)).slice(0, 50);
  if (!valid.length) return { ok: false, error: '没有可提升的视频' };
  const created = [];
  for (const it of valid) {
    const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const task = {
      id, name: '画质提升 · ' + it.name, sourceName: it.name, sourceDuration: it.duration || 0,
      mode: 'short', kind: 'enh', kindData: { targetRes: it.targetRes || '1080P', fps: it.fps || 30, mode: it.mode === 'ai' ? 'ai' : 'fast' },
      model: '', modelKey: '', segments: null, segLines: [],
      ratio: '9:16', quality: it.targetRes || '1080P', changes: {}, keepTexts: [], refs: {}, refNames: {},
      confirmed: true, overrides: {}, estCost: null, spent: null, status: 'waiting', progress: 0,
      failReason: '', segmentFiles: {}, needsRedo: [], outputPath: '', finalDuration: null,
      createdAt: new Date().toLocaleString('zh-CN'),
    };
    task.files = { video: it.path };
    store.tasks.unshift(task);
    created.push(publicTask(task));
  }
  store.saveTasks();
  /* 满并发入队等空位（完成时 drain 分发回 runEnhanceQueue），
     不满直接跑队列；不等跑完，进度走事件。 */
  if (runningTasks.size >= taskConcurrencyLimit()) created.forEach((t) => enqueueTask(t.id));
  else runEnhanceQueue();
  return { ok: true, tasks: created };
});

// ---------- 视频反推：本机实测（读信息 + 抽帧）+ ASR 转写对白 ----------
// 反推结果四块内容按实测值拼：提示词（时长/比例/分辨率/产品）、内容架构、
// 分镜（每帧的真实时间点）、对白（有声且已配 key 时调 mai-transcribe-2.5
// 转写，时间轴用接口返回的段 start；无声/无 key/转写失败时 lines 留空，
// linesNote 如实写原因，绝不编台词）。
function buildRevResult(info, frames, kd, asr, shotData, analysis) {
  const dur = info.duration || 0;
  const prodImgs = (kd && Array.isArray(kd.prodImgs) && kd.prodImgs.length ? kd.prodImgs : (kd && kd.prodImg ? [kd.prodImg] : [])).filter(function (p) { return typeof p === 'string' && !!p; }).slice(0, 9);
  const sd = Array.isArray(shotData) && shotData.length ? shotData : frames.map((f,i)=>({index:i+1,start:f.at,end:i+1<frames.length?frames[i+1].at:dur,desc:'',dialogue:''}));
  const described = sd.filter(s=>s.desc).length;
  const shotLines = sd.map(s=>'分镜 '+s.index+' · '+Number(s.start).toFixed(1)+'s–'+Number(s.end).toFixed(1)+'s'+(s.desc?'：'+s.desc:'（未描述：配zzai key后整视频分析）')+(s.dialogue?' 台词：「'+s.dialogue+'」':''));
  /* v7.15.33：提示词=逐段提示词包（每段≤15秒≤4镜自包含），不再把
     全片镜表拼成一条塞进单次生成（100秒23镜塞15秒坏片根因）。 */
  const pack = reverse.compilePromptPack({ info, kd: kd || {}, shots: sd, analysis: analysis || null });
  const warning = described ? '' : '未做视觉分析（没配zzai key或分析失败）：只有切镜时间表，提示词不可直接生成，请配key重新反推。';
  const structure = ((analysis && analysis.structure) ? String(analysis.structure) + '；' : '')
    + '共 ' + dur.toFixed(1) + ' 秒，' + sd.length + ' 镜（' + described + ' 镜已描述），拆 ' + pack.segments.length + ' 段逐段生成。' + warning;
  return { resultSchemaVersion: revguard.RESULT_SCHEMA_VERSION, prompt: pack.prompt, segments: pack.segments, segmentSeconds: pack.segments.map(sg => sg.duration), lock: pack.lock, structure,
    shots: shotLines.join('\n'), lines: (asr && asr.lines) || '', linesNote: (asr && asr.note) || '',
    frames, prodImgs, warning,
    info: { duration: info.duration, width: info.width, height: info.height, hasAudio: info.hasAudio },
    analyzedAt: new Date().toLocaleString('zh-CN') };
}

async function runReverseTask(id) {
  const t = store.tasks.find((x) => x.id === id);
  if (!t || t.status !== 'waiting') return;
  if (runningTasks.size >= taskConcurrencyLimit()) { enqueueTask(id); return; }
  t.status = 'running'; t.progress = 5; t.failReason = '';
  store.saveTasks(); send('task:changed', publicTask(t));
  setTaskbarProgress(5); // N-05
  setTrayStatus('running', '视频反推中 5%'); // N-05
  let cancelled = false;
  runningTasks.set(t.id, { cancel() { cancelled = true; } });
  try {
    const dir = path.join(store.tasksDir, t.id, 'rev');
    fs.mkdirSync(dir, { recursive: true });
    t.progress = 20; send('task:progress', { id: t.id, progress: 20, stage: '反推中', note: '正在读视频信息、抽帧…' });
    setTaskbarProgress(20); // N-05
    setTrayStatus('running', '视频反推中 20%'); // N-05
    // 反推后端硬校验：≤150MB/≤180秒，超限不调付费部分、提示切段
    media.assertReverseInput({ sizeBytes: fs.statSync(t.files.video).size });
    const preInfo = await media.probeVideo(t.files.video);
    media.assertReverseInput({ durationSec: preInfo && preInfo.duration });
    const { info, frames, shots: revShots, originalShotCount } = await media.reverseAnalyze(t.files.video, dir);
    if (originalShotCount > media.REVERSE_MAX_SHOTS) {
      media.assertReverseInput({ shotCount: originalShotCount });
    }
    if (cancelled) throw new Error('已取消');
    if (!info.duration || info.duration <= 0) throw new Error('读不到视频时长（文件可能损坏或不是视频）');
    const frameShots = frames.map((f) => ({ at: f.at, dataUrl: 'data:image/jpeg;base64,' + fs.readFileSync(f.path).toString('base64') }));
    /* 总费用闸门：付费 ASR+整视频视觉调用前按真实时长估算上限，
       明示在任务（estCost/revCostEstimate/进度）上；超限且未确认
       （kindData.confirmCost）跳过付费部分、只做本机反推，不弹窗
       打断正常流程（180 秒/60 镜封顶 ASR¥0.30+视觉¥0.30=¥0.60）。 */
    const hasLocalAsr = !!localAsr.findLocalAsr();
    const revEst = estimateReverseCost({
      durationSec: info.duration, shotCount: (revShots || []).length,
      hasAudio: info.hasAudio, hasKey: !!store.apiKey, localAsr: hasLocalAsr,
      maxCost: (t.kindData && t.kindData.maxCost) || t.maxCost,
    });
    t.revCostEstimate = revEst;
    t.estCost = revEst.total;
    const paidAllowed = !revEst.overCap || !!(t.kindData && t.kindData.confirmCost);
    t.progress = 35;
    send('task:progress', { id: t.id, progress: 35, stage: '反推中',
      note: revEst.note + (paidAllowed ? '，开始转写/整视频分析…' : '，已超限：跳过付费转写与整视频视觉，只做本机反推') });
    store.saveTasks();
    // F-02 对白转写：只在有声时做；无 key / 无声 / 转写失败都不编台词，
    // linesNote 如实写原因。转写按音频时长计费（约 ¥0.10/分钟，见 zzai.js
    // ASR_YUAN_PER_MIN），失败不影响反推其余三块内容。
    let asr = null;
    if (!info.hasAudio) {
      asr = { lines: '', note: '视频无声，无对白可转写。' };
    } else if (hasLocalAsr) {
      /* v7.15.35 本地 ASR 按镜对齐：按分镜切音频逐镜转写（切点前重叠
         0.25秒抓开口台词，切点重复归后镜去重），台词带镜起始时间进
         assignDialogue 分配到分镜/逐段提示词；旧整段转写无时间戳，
         台词进不了分镜。逐镜失败计数明示，不静默丢镜。 */
      try {
        const windows = reverse.planShotAudio(revShots || [], info.duration, 0.25);
        if (!windows.length) throw new Error('没有分镜时间表，无法按镜转写');
        const texts = [];
        let shotFail = 0;
        for (const w of windows) {
          if (cancelled) throw new Error('已取消');
          t.progress = 40 + Math.round((texts.length / windows.length) * 15);
          send('task:progress', { id: t.id, progress: t.progress, stage: '反推中',
            note: '本地按镜转写对白 ' + (texts.length + 1) + '/' + windows.length + ' 镜（免费）…' });
          try {
            const segAudio = path.join(dir, 'rev-asr-shot' + w.index + '.wav');
            await media.extractAudioSegment(t.files.video, segAudio, w.cutStart, w.cutEnd);
            const r = await localAsr.transcribeLocal(segAudio);
            texts.push(r && r.lines ? String(r.lines).trim() : '');
          } catch (e) { shotFail++; texts.push(''); }
        }
        const deduped = reverse.dedupeShotDialogue(texts);
        const segs = windows.map((w, i) => ({ start: w.shotStart, text: deduped[i] })).filter((x) => x.text);
        const mmss = (sec) => String(Math.floor(sec / 60)).padStart(2, '0') + ':' + String(Math.floor(sec % 60)).padStart(2, '0');
        asr = segs.length
          ? { lines: segs.map((x) => mmss(x.start) + '"' + x.text + '"').join('\n'), segments: segs,
              note: '已本地按镜转写（SenseVoiceSmall，免费不用key）：' + windows.length + ' 镜中 ' + segs.length + ' 镜有台词，已按镜分配进逐段提示词'
                + (shotFail ? '；' + shotFail + ' 镜转写失败已明示、该镜台词留空' : '') + '。' }
          : { lines: '', note: '本地按镜转写返回空：未识别到对白' + (shotFail ? '（' + shotFail + '/' + windows.length + ' 镜转写失败）' : '') + '，请自行填写。' };
      } catch (e) { asr = { lines: '', note: '本地按镜转写失败（' + (e.message || String(e)) + '），对白未分配，请自行填写。' }; }
    } else if (!store.apiKey) {
      asr = { lines: '', note: '本地转写模型未随包且未配置 API key，对白未转写。配 zzai key 可付费转写（约 ¥0.10/分钟），或自行填写。' };
    } else if (!paidAllowed) {
      asr = { lines: '', note: '付费转写已跳过：' + revEst.note + '，超过闸门未确认，未调用未扣费。请自行填写对白，或缩短视频后重新反推。' };
    } else {
      try {
        t.progress = 55; send('task:progress', { id: t.id, progress: 55, stage: '反推中', note: '正在抽音频、转写对白…' });
        setTaskbarProgress(55); // N-05
        setTrayStatus('running', '视频反推中 55%'); // N-05
        const audioPath = path.join(dir, 'rev-audio.wav');
        await media.extractAudio(t.files.video, audioPath);
        if (cancelled) throw new Error('已取消');
        const base = (store.settings.baseUrl || zzai.DEFAULT_BASE).replace(/\/$/, '');
        const r = await zzai.transcribeAudio(base, store.apiKey, audioPath, (t.kindData && t.kindData.lang) || '中文');
        if (r.lines) {
          const cost = r.billedSeconds != null ? '约 ¥' + ((r.billedSeconds / 60) * zzai.ASR_YUAN_PER_MIN).toFixed(2) : '费用以账单为准';
          asr = { lines: r.lines, segments: r.segments || [], note: '已转写（' + r.model + '，计费时长 ' + (r.billedSeconds != null ? r.billedSeconds + ' 秒' : '未知') + '，' + cost + '）。' };
        } else {
          asr = { lines: '', note: '转写返回空：未识别到对白（视频可能只有音乐或无说话声），请自行填写。' };
        }
      } catch (e) {
        asr = { lines: '', note: '语音转写失败（' + (e.message || String(e)) + '），请自行填写。' };
      }
    }
    let shotData = (revShots||[]).map(s=>({...s,desc:'',dialogue:''}));
    let analysis = null;
    if (store.apiKey && shotData.length && paidAllowed) {
      const base1=(store.settings.baseUrl||zzai.DEFAULT_BASE).replace(/\/$/,'');
      try {
        /* v7.15.33 整视频理解（探针实测通）：代理视频+本机切点表锚定，
           一次结构化JSON；失败才回落逐帧结构化描述，不静默空壳。 */
        t.progress = 70; send('task:progress', { id: t.id, progress: 70, stage: '反推中', note: '整视频分析中（约1-2分钟）…' });
        const proxyPath = path.join(dir, 'rev-proxy.mp4');
        await media.makeAnalysisProxy(t.files.video, proxyPath);
        const r = await zzai.analyzeVideoWhole(base1, store.apiKey, proxyPath,
          reverse.buildAnalysisPrompt(shotData, t.kindData || {}));
        const parsed = reverse.parseAnalysis(r.content, shotData);
        shotData = parsed.shotData; analysis = parsed.data;
        if (parsed.missing) slog('反推整视频分析缺' + parsed.missing + '镜描述');
      } catch (e) {
        slog('整视频分析失败回落逐帧：' + (e.message || e));
        for (const sh of shotData) {
          try { const fr=frames.find(f=>f.shot===sh.index); if(fr){ const r=await zzai.describeFrame(base1,store.apiKey,fr.path); sh.desc=String((r&&r.description)||'').trim(); } } catch { /* 单镜失败留空明示 */ }
        }
      }
    }
    /* 对白对齐分镜（旧版dialogue恒空）：ASR segments/lines时间轴分配 */
    const dlg = reverse.assignDialogue(shotData, asr);
    shotData = dlg.shots;
    if (dlg.unassigned) {
      asr = { ...asr, note: ((asr && asr.note) || '') + '对白未按镜分配（转写无时间戳）：台词保留在对白栏，未进逐段提示词，请手动核对台词落点。' };
    }
    t.revResult = buildRevResult(info, frameShots, t.kindData || {}, asr, shotData, analysis);
    t.revResult.dialogueAssigned = dlg.assigned;
    t.revResult.dialogueUnassigned = !!dlg.unassigned;
    t.revResult.costEstimate = revEst;
    t.sourceDuration = info.duration;
    t.status = 'done'; t.progress = 100; t.stage = '已完成';
    t.stageNote = `反推完成：${info.duration.toFixed(1)} 秒 · ${info.width}×${info.height} · ${frameShots.length} 帧${asr && asr.lines ? ' · 对白已转写' : ' · 对白未转写'}；${revEst.note}${paidAllowed ? '' : '；超限已跳过付费 ASR/整视频视觉，未扣费'}`;
    setTaskbarProgress(null); // N-05：完成，清除任务栏进度
    setTrayStatus('done', '已完成'); // N-05
  } catch (err) {
    t.status = 'failed'; t.failReason = err.message || String(err); t.stage = '失败';
    setTaskbarProgress(null); // N-05
    setTrayStatus('idle', '空闲'); // N-05
  } finally { runningTasks.delete(t.id); drainTaskQueue(); }
  store.saveTasks(); sendTaskChangedIfAlive(t);
}

ipcMain.handle('submit-reverse', async (_e, payload) => {
  // 视频反推：本机读信息 + 抽帧；有声且已配 key 时调 ASR 转写对白
  // （约 ¥0.10/分钟音频），无声/无 key 时不调、不花钱
  if (!isPlainObj(payload)) return { ok: false, error: '反推参数格式不对' };
  const revMkErr = unknownModelError(payload.modelKey);
  if (revMkErr) return { ok: false, error: revMkErr };
  const revCostErr = costFieldsError({ maxCost: payload.maxCost !== undefined ? payload.maxCost
    : (isPlainObj(payload.kindData) ? payload.kindData.maxCost : undefined) });
  if (revCostErr) return { ok: false, error: revCostErr };
  if (!(await media.ffmpegExists())) return { ok: false, error: '本机 ffmpeg 不可用：客户端自带的 ffmpeg.exe 缺失，请重新下载安装客户端' };
  const v = isPlainObj(payload) ? payload.video : null;
  if (!v || !v.path || !fs.existsSync(v.path)) return { ok: false, error: '先上传要反推的视频' };
  // 反推后端硬校验：≤150MB/≤180秒/≤60镜，超限提示切段、不建任务不扣费
  let revSize = 0, revDur = Number(v.duration) || 0;
  try { revSize = fs.statSync(v.path).size; } catch { /* 下方校验兜底 */ }
  if (!(revDur > 0)) { try { revDur = (await media.probeVideo(v.path)).duration || 0; } catch { revDur = 0; } }
  const revValid = media.validateReverseInput({ sizeBytes: revSize, durationSec: revDur,
    shotCount: payload.shotCount || (payload.kindData && payload.kindData.shotCount) });
  if (!revValid.ok) return { ok: false, error: revValid.errors.join('；'), reverseValidation: revValid };
  v.duration = revDur || v.duration;
  const kd = isPlainObj(payload.kindData) ? payload.kindData : {};
  /* F-03：商品素材上限 9 张：收齐 prodImgs 数组存进任务（只传第 1 张的
     老 payload 只有 prodImg 时兜底成 1 张数组；超 9 张截断，非字符串过滤掉）。 */
  /* F-03-NORM-START */
  const prodImgs = (Array.isArray(kd.prodImgs) ? kd.prodImgs : (kd.prodImg ? [kd.prodImg] : []))
    .filter(function (p) { return typeof p === 'string' && !!p; }).slice(0, 9);
  kd.prodImgs = prodImgs;
  kd.prodImg = prodImgs[0] || null;
  kd.videoPath = v.path; kd.videoName = v.name || ''; /* 历史回填恢复源视频 */
  /* F-03-NORM-END */
  /* 提交前费用闸门：按时长估算 ASR（约 ¥0.10/分钟，长视频随分钟涨）
     + 整视频视觉上限，明示预计上限；超限且未确认
     （confirmCost）拦下不建任务不付费。时长未知时运行时按真实
     时长/镜数再闸门（runReverseTask）。 */
  if (payload.confirmCost) kd.confirmCost = true;
  const revMaxCost = payload.maxCost !== undefined && payload.maxCost !== null && payload.maxCost !== ''
    ? Number(payload.maxCost) : (kd.maxCost || null);
  const revEst = estimateReverseCost({
    durationSec: Number(v.duration) || 0, shotCount: 60,
    hasAudio: true, hasKey: !!store.apiKey, localAsr: !!localAsr.findLocalAsr(),
    maxCost: revMaxCost,
  });
  if ((Number(v.duration) || 0) > 0 && revEst.overCap && !kd.confirmCost) {
    return { ok: false, costEstimate: revEst,
      error: '反推预计费用超限，已拦下未建任务、未扣费：' + revEst.note
        + '。请缩短视频，或确认接受该预计上限后再提交。' };
  }
  const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const task = {
    id, name: '视频反推 · ' + v.name, sourceName: v.name, sourceDuration: v.duration || 0, sourceSizeMB: revSize ? revSize / 1024 / 1024 : null,
    mode: 'short', kind: 'rev', kindData: kd,
    model: models.getModel(payload.modelKey).name, modelKey: models.getModel(payload.modelKey).key,
    segments: null, segLines: [],
    ratio: '9:16', quality: '768p', changes: {}, keepTexts: [], refs: {}, refNames: {},
    confirmed: true, overrides: {}, estCost: revEst.total, spent: null, status: 'waiting', progress: 0,
    maxCost: revMaxCost, revCostEstimate: revEst,
    stageNote: revEst.note,
    failReason: '', segmentFiles: {}, needsRedo: [], outputPath: '', finalDuration: null,
    revResult: null,
    createdAt: new Date().toLocaleString('zh-CN'),
  };
  task.files = { video: v.path };
  store.tasks.unshift(task);
  store.saveTasks();
  runReverseTask(id); // 不等它跑完：结果走 task:changed 事件
  return { ok: true, task: publicTask(task), costEstimate: revEst };
});

/* v7.15.37 卡1 旧版 revResult 显式 opt-in 预览迁移：
   默认仍定稿A只读拦截、不自动迁移、不覆盖原件。预览 handler 只按
   已存任务快照重算 reverse.previewLegacyMigration、不落盘；确认
   handler 必须带 confirmed:true，再按快照权威重算（不信任
   renderer 传来的 revResult/segments 副本），全过才建新任务副本
   并落盘，原件任务对象永不改写。 */
const legacyMigrationInFlight = new Set();
function legacyMigrationGate(payload) {
  const p = isPlainObj(payload) ? payload : {};
  const taskId = typeof p.taskId === 'string' ? p.taskId : '';
  const mkErr = unknownModelError(p.modelKey);
  if (mkErr) return { ok: false, code: 'rev_migration_model', error: mkErr };
  const task = store.tasks.find((x) => x && x.id === taskId);
  if (!task || task.kind !== 'rev' || !task.revResult || typeof task.revResult !== 'object') {
    return { ok: false, code: 'rev_source_missing', error: '旧版反推任务不存在，已拦下未迁移、未落盘' };
  }
  if (revguard.schemaVersionOf(task.revResult) !== 1) {
    return { ok: false, code: 'rev_not_legacy', error: '这条不是可迁移的旧版结果（已是新版逐段结果或结果损坏），未建副本；损坏请重新反推' };
  }
  const model = models.getModel(p.modelKey);
  const preview = reverse.previewLegacyMigration(task.revResult,
    { ...(task.kindData || {}), sourceDuration: task.sourceDuration }, model);
  return { ok: true, task, model, preview };
}
ipcMain.handle('preview-legacy-rev-migration', (_e, payload) => {
  const g = legacyMigrationGate(payload);
  if (!g.ok) return g;
  /* 预览不落盘：不 saveTasks、不改原件，只回预览明细 */
  return { ok: g.preview.ok, code: g.preview.ok ? undefined : 'rev_legacy_preview_failed',
    error: g.preview.ok ? undefined : g.preview.errors.join('；'),
    taskId: g.task.id, modelKey: g.model.key, preview: g.preview };
});
ipcMain.handle('confirm-legacy-rev-migration', async (_e, payload) => {
  const p = isPlainObj(payload) ? payload : {};
  if (p.confirmed !== true) {
    return { ok: false, code: 'rev_migration_not_confirmed',
      error: '未显式确认迁移，已拦下未建副本、未落盘；请先预览再点确认生成迁移副本' };
  }
  const g = legacyMigrationGate(p);
  if (!g.ok) return g;
  if (!g.preview.ok) {
    return { ok: false, code: 'rev_legacy_preview_failed', preview: g.preview,
      error: '迁移预览未通过，已拦下未建副本、未落盘：' + g.preview.errors.join('；') };
  }
  const existing = store.tasks.find((x) => x && x.migratedFromTaskId === g.task.id
    && x.revResult && x.revResult.migratedFromLegacy);
  if (existing) {
    return { ok: true, alreadyMigrated: true, task: publicTask(existing), preview: g.preview,
      note: '这条旧版结果已有迁移副本，未重复建副本' };
  }
  if (legacyMigrationInFlight.has(g.task.id)) {
    return { ok: false, code: 'rev_migration_in_flight', error: '迁移副本正在生成，请稍等，不要重复点确认' };
  }
  legacyMigrationInFlight.add(g.task.id);
  try {
    const mig = reverse.migrateLegacyRevResult(g.task.revResult, g.task.kindData || {});
    if (!mig.ok) return { ok: false, code: 'rev_legacy_preview_failed', preview: g.preview, error: mig.error };
    const migratedAt = new Date().toISOString();
    const copy = JSON.parse(JSON.stringify(g.task));
    copy.id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    copy.name = String(g.task.name || '视频反推') + '（旧版迁移副本）';
    copy.status = 'done'; copy.progress = 100; copy.failReason = ''; copy.needsRedo = [];
    copy.stage = '已完成';
    copy.stageNote = '由旧版反推结果显式预览迁移生成的新副本（原件保留未改）；逐段结构已生成，可用反推结果重新生成';
    copy.outputPath = ''; copy.segmentFiles = {}; copy.segmentTaskIds = {}; copy.segmentTaskMeta = {};
    copy.segmentRequestIds = {}; copy.segmentSpent = {}; copy.segmentReceipts = {};
    copy.segmentRefChecks = {}; copy.segmentRefDropped = {}; copy.cangyuanTaskIds = [];
    copy.externalTaskIds = []; copy.externalRequestIds = []; copy.externalReceipts = {};
    copy.externalRefChecks = {}; copy.externalRefDropped = {}; copy.zzaiTaskId = ''; copy.zzaiTaskMeta = null;
    delete copy.zzaiReceipt; delete copy.zzaiRefCheck; delete copy.zzaiRefDropped;
    delete copy.currentTaskId; delete copy.segFirstFramePaths; delete copy.segClipPaths; delete copy.segGenFirstFrames;
    copy.spent = null; copy.createRequestId = '';
    try { jobState.clearLedger(copy); } catch { /* 无台账字段时忽略 */ }
    copy.createdAt = new Date().toLocaleString('zh-CN');
    copy.migratedFromLegacy = true;
    copy.migratedFromTaskId = g.task.id;
    copy.migratedAt = migratedAt;
    /* 深拷贝迁移结果与原件彻底隔离；schema 升 2 才能走生成校验 */
    copy.revResult = JSON.parse(JSON.stringify(mig.result));
    copy.revResult.resultSchemaVersion = revguard.RESULT_SCHEMA_VERSION;
    copy.revResult.migratedFromLegacy = true;
    copy.revResult.migratedFromTaskId = g.task.id;
    copy.revResult.migratedAt = migratedAt;
    /* 文件独立性：只把位于原件任务目录内的素材抄进副本目录（删原件
       不连带副本）；用户原文件路径保持不变；源文件已丢失不拦迁移，
       保留原路径如实呈失效态。 */
    const origDir = safeTaskDir(g.task.id);
    const copiedFrom = new Map();
    const copyIfInOrigDir = async (srcPath, subName) => {
      if (!srcPath || typeof srcPath !== 'string' || /^https?:\/\//.test(srcPath)) return srcPath;
      if (copiedFrom.has(srcPath)) return copiedFrom.get(srcPath);
      let dest = srcPath;
      try {
        const resolved = path.resolve(srcPath);
        if (origDir && resolved.startsWith(origDir + path.sep) && fs.existsSync(resolved)) {
          dest = await copyIntoTask(copy.id, resolved, subName);
        }
      } catch { dest = srcPath; /* 抄失败保留原路径，不因素材独立化失败丢副本 */ }
      copiedFrom.set(srcPath, dest);
      return dest;
    };
    const files = copy.files || {};
    for (const k of Object.keys(files)) {
      if (Array.isArray(files[k])) {
        const arr = [];
        for (let i = 0; i < files[k].length; i++) arr.push(await copyIfInOrigDir(files[k][i], k + '_' + (i + 1)));
        files[k] = arr;
      } else if (typeof files[k] === 'string' && files[k]) files[k] = await copyIfInOrigDir(files[k], k);
    }
    copy.files = files;
    const kd = copy.kindData || {};
    if (Array.isArray(kd.prodImgs)) {
      const arr = [];
      for (let i = 0; i < kd.prodImgs.length; i++) arr.push(await copyIfInOrigDir(kd.prodImgs[i], 'kd_prod_' + (i + 1)));
      kd.prodImgs = arr;
    }
    if (kd.prodImg) kd.prodImg = await copyIfInOrigDir(kd.prodImg, 'kd_prod_1');
    if (kd.videoPath) kd.videoPath = await copyIfInOrigDir(kd.videoPath, 'kd_video');
    copy.kindData = kd;
    if (Array.isArray(copy.revResult.prodImgs)) {
      const arr = [];
      for (let i = 0; i < copy.revResult.prodImgs.length; i++) {
        arr.push(await copyIfInOrigDir(copy.revResult.prodImgs[i], 'rev_prod_' + (i + 1)));
      }
      copy.revResult.prodImgs = arr;
    }
    if (Array.isArray(copy.revResult.frames)) {
      for (let i = 0; i < copy.revResult.frames.length; i++) {
        const fr = copy.revResult.frames[i];
        if (fr && fr.path) fr.path = await copyIfInOrigDir(fr.path, 'rev_frame_' + (i + 1));
      }
    }
    store.tasks.unshift(copy);
    store.saveTasks();
    sendTaskChangedIfAlive(copy);
    return { ok: true, task: publicTask(copy), preview: g.preview };
  } finally {
    legacyMigrationInFlight.delete(g.task.id);
  }
});

// 下载成片（视频管理页的“下载”按钮）：直接另存为本地 mp4
ipcMain.handle('download-task', async (_e, id) => {
  const t = store.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: '任务不存在' };
  // outputPath 没落但成片已在输出目录：先认领再下载，不联网不重提
  if ((!t.outputPath || !fs.existsSync(t.outputPath)) && t.status !== 'running') {
    const local = await adoptLocalFinal(t, store).catch(() => null);
    if (local) {
      t.status = 'done'; t.progress = 100; t.stage = '已完成'; t.failReason = '';
      t.stageNote = `成片已在本机（${local.duration.toFixed(1)} 秒），直接认领可预览/下载：${local.finalPath}（未联网、未重复提交）`;
      store.saveTasks(); sendTaskChangedIfAlive(t);
    }
  }
  if (!t.outputPath || !fs.existsSync(t.outputPath)) return { ok: false, error: '这条任务还没有成片可下载' };
  const r = await dialog.showSaveDialog(mainWindow, {
    title: '保存成片', defaultPath: path.basename(t.outputPath),
    filters: [{ name: '视频', extensions: ['mp4'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false };
  // 选到成片本身：同路径拷贝在部分平台会截断源文件，直接算已保存
  if (path.resolve(r.filePath) === path.resolve(t.outputPath)) {
    return { ok: true, path: r.filePath, note: '成片已在这个位置，未重复拷贝' };
  }
  try {
    // 异步拷贝：同步 copyFileSync 拷大文件会堵主进程到“未响应”
    await fs.promises.copyFile(t.outputPath, r.filePath);
  } catch (e) {
    return { ok: false, error: '保存成片失败：' + e.message + '（成片还在原位置：' + t.outputPath + '）' };
  }
  return { ok: true, path: r.filePath };
});

ipcMain.handle('download-tasks-batch', async (_e, ids) => {
  /* 空数组/非数组 = 没选中，绝不回落下载全部成片 */
  const wanted = new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === 'string' && x));
  if (!wanted.size) return { ok: false, error: '没有选中要下载的成片' };
  const list = store.tasks.filter((t) => wanted.has(t.id))
    .filter((t) => t.outputPath && fs.existsSync(t.outputPath));
  if (!list.length) return { ok: false, error: '没有可下载的成片' };
  const r = await dialog.showOpenDialog(mainWindow, { title: '选择批量下载文件夹', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  const dir = r.filePaths[0];
  let n = 0;
  const failed = [];
  const usedNames = new Set();
  for (const t of list) {
    // 重名不覆盖：同名成片（或目标文件夹已有同名文件）自动加 (1)(2)，
    // 旧版直接覆盖，用户原有文件和先拷的成片都会被冲掉还报成功。
    const base = path.basename(t.outputPath);
    const ext = path.extname(base);
    const stem = ext ? base.slice(0, -ext.length) : base;
    let name = base;
    for (let i = 1; usedNames.has(name.toLowerCase()) || (fs.existsSync(path.join(dir, name)) && path.resolve(path.join(dir, name)) !== path.resolve(t.outputPath)); i++) {
      name = stem + ' (' + i + ')' + ext;
    }
    usedNames.add(name.toLowerCase());
    const dest = path.join(dir, name);
    if (path.resolve(dest) === path.resolve(t.outputPath)) { n++; continue; } // 已在目标文件夹
    try {
      await fs.promises.copyFile(t.outputPath, dest);
      n++;
    } catch (e) {
      failed.push(base + '：' + e.message);
    }
  }
  if (!n) return { ok: false, error: '批量下载全失败：' + failed.join('；'), count: 0, dir };
  return { ok: true, count: n, dir, failed: failed.length ? failed : undefined,
    note: failed.length ? ('有 ' + failed.length + ' 条没拷成：' + failed.join('；')) : undefined };
});
ipcMain.handle('open-output-dir', () => {
  const chk = store.ensureOutputDir();
  if (!chk.ok) return { ok: false, error: '成片文件夹打不开：' + (chk.error || '不可写') + '，请在配置弹窗点「换成品文件夹」重新选一个文件夹' };
  shell.openPath(chk.dir);
  return { ok: true };
});



// ---------- 分段预览：1:1 按镜头切分（与建任务/运行时同口径，见 planTaskSegments），
// 其他 kind 按 5/10/15 均匀切；返回每段首帧缩略图（base64）+ 起始秒 + 时长
ipcMain.handle('preview-segments', async (_e, videoPath, rawDuration, rawOpts) => {
  if (!videoPath || typeof videoPath !== 'string' || !fs.existsSync(videoPath)) return { ok: false, error: '原视频文件找不到了' };
  const duration = Number(rawDuration);
  if (!isFinite(duration) || duration <= 0 || duration > 86400) return { ok: false, error: '读不到原视频时长' };
  const opts = isPlainObj(rawOpts) ? rawOpts : {};
  const { planSegments, planLongSegments } = require('./planner');
  let segments, starts;
  if (opts && opts.kind === 'r11') {
    // v7.4 缺口 3：1:1 预览用按镜头切分，失败自动回落均匀切
    const plan = await planTaskSegments(videoPath, duration, opts.modelKey, (opts && opts.mode) || 'short', (opts && opts.segLen) || 15);
    segments = plan.segments;
    starts = plan.starts;
  } else {
    const { segOrigStarts } = require('./planner');
    segments = (opts && opts.mode === 'long')
      ? planLongSegments(duration, (opts && opts.segLen) || 15, opts && opts.modelKey)
      : planSegments(duration, opts && opts.modelKey);
    if (!segments) return { ok: false, error: '读不到原视频时长' };
    starts = segOrigStarts(duration, segments);
  }
  if (!segments || !segments.length) return { ok: false, error: '读不到原视频时长' };
  if (segments.length > 200) return { ok: false, error: '分段太多，无法预览' };
  const dir = path.join(app.getPath('temp'), 'aifuke-preview-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
  fs.mkdirSync(dir, { recursive: true });
  const items = [];
  try {
    for (let i = 0; i < segments.length; i++) {
      const at = Math.min(Math.max(0, starts[i] + 0.05), Math.max(0, duration - 0.1));
      const out = path.join(dir, `seg${i + 1}.jpg`);
      try {
        await media.extractFrame(videoPath, out, at);
        const buf = await fs.promises.readFile(out);
        items.push({ index: i + 1, segId: 'u' + String(i + 1).padStart(2, '0'), seconds: segments[i], startSec: +starts[i].toFixed(1), dataUrl: 'data:image/jpeg;base64,' + buf.toString('base64') });
      } catch (err) { items.push({ index: i + 1, segId: 'u' + String(i + 1).padStart(2, '0'), seconds: segments[i], startSec: +starts[i].toFixed(1), error: err.message }); }
    }
  } finally {
    // 缩略图已转 base64 给界面，临时目录用完即删（旧版每次预览都留一份）
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return { ok: true, segments, items };
});

// ---------- 预处理 / 混剪（第 1 步，本机 ffmpeg 真实执行） ----------
ipcMain.handle('preprocess-video', async (_e, videoPath, opts) => {
  if (!videoPath || typeof videoPath !== 'string' || !fs.existsSync(videoPath)) return { ok: false, error: '原视频文件找不到了' };
  if (!(await media.ffmpegExists())) return { ok: false, error: '本机 ffmpeg 不可用' };
  // 输出不覆盖已有文件：同名 _prep.mp4 已存在就加序号
  const stem = path.basename(videoPath, path.extname(videoPath));
  let outPath = path.join(path.dirname(videoPath), stem + '_prep.mp4');
  for (let i = 1; fs.existsSync(outPath); i++) outPath = path.join(path.dirname(videoPath), stem + '_prep (' + i + ').mp4');
  try {
    await media.preprocessVideo(videoPath, outPath, isPlainObj(opts) ? opts : {});
    const info = await media.probeVideo(outPath);
    return { ok: true, path: outPath, name: path.basename(outPath), duration: info.duration };
  } catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('mix-videos', async (_e, rawInputs, opts) => {
  const inputs = (Array.isArray(rawInputs) ? rawInputs : []).filter((x) => typeof x === 'string' && x);
  if (inputs.length < 2) return { ok: false, error: '混剪至少要选 2 条素材' };
  if (inputs.length > 50) return { ok: false, error: '混剪一次最多 50 条素材' };
  for (const p of inputs) if (!fs.existsSync(p)) return { ok: false, error: '有素材文件找不到了：' + path.basename(p) };
  if (!(await media.ffmpegExists())) return { ok: false, error: '本机 ffmpeg 不可用' };
  const dir = path.join(app.getPath('temp'), 'aifuke-mix-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
  fs.mkdirSync(dir, { recursive: true });
  const outPath = path.join(dir, 'mix.mp4');
  try {
    const r = await media.mixVideos(inputs, outPath, isPlainObj(opts) ? opts : {});
    return { ok: true, path: r.outPath, name: '混剪素材.mp4', duration: r.duration };
  } catch (e) { return { ok: false, error: e.message }; }
});


/* round-88：执行前复检后 refList 对账。guard.refImages 是源快照绝对路径，
   不能直接覆盖 files.refList（会丢 create-tasks 时 copyIntoTask 的任务目录
   副本，源文件被删/移动后任务就断图）。只在缺失/数量不符/副本不在任务
   目录/副本不存在时，按快照重新 copyIntoTask；副本齐全则原样保留。 */
async function reconcileRevRefList(t, guard) {
  if (!guard || !guard.refImages) return;
  const desired = guard.refImages.map((x) => x.path);
  t.files = t.files || {};
  const cur = Array.isArray(t.files.refList) ? t.files.refList : [];
  if (desired.length === 0) {
    if (cur.length) { t.files.refList = []; store.saveTasks(); }
    return;
  }
  const dir = safeTaskDir(t.id);
  const copiesOk = dir && cur.length === desired.length && cur.every((pp) => {
    const rp = path.resolve(String(pp || ''));
    return path.dirname(rp) === dir && fs.existsSync(rp);
  });
  if (copiesOk) return;
  const next = [];
  for (let j = 0; j < desired.length; j++) {
    next.push(await copyIntoTask(t.id, desired[j], 'ref_' + (j + 1)));
  }
  t.files.refList = next;
  store.saveTasks();
}

// ---------- 生成 ----------
ipcMain.handle('start-task', async (_e, id) => {
  const t = store.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: '任务不存在' };
  // 状态机守卫：运行中/已完成绝不重复启动（连点重试也不能重复提交扣费）
  if (t.status === 'running' || runningCangyuan.has(id) || runningTasks.has(id)) {
    return { ok: false, error: t.stage === '对账拉取' ? '正在凭任务号对账拉取成片，不重复启动' : '这条任务已在生成中，不重复启动' };
  }
  if (t.status === 'done') return { ok: false, error: '这条任务已完成；要再生成一条请复制任务，避免重复扣费' };
  /* 执行前复检：旧版已创建 revRegen 任务/来源删除损坏，开始前拦下不进付费流水线 */
  const startGuard = revguard.guardRevStart(store.tasks, t, models.getModel(t.modelKey), (pp) => fs.existsSync(pp));
  if (!startGuard.ok) return { ok: false, error: startGuard.error, code: startGuard.code };
  try { await reconcileRevRefList(t, startGuard); } catch (e) { return { ok: false, error: '参考图副本恢复失败：' + ((e && e.message) || e) }; }
  // 冲突预检同步做完，启动后立即返回（所有线路统一）：进度/结果走
  // task:progress/task:changed 推送，渲染层不再 await 整条生成/对账，
  // 点「拉取成片」不会把界面拖到未响应。
  if (runningTasks.size >= taskConcurrencyLimit()) { enqueueTask(id); return { ok: true, queued: true, position: taskQueue.indexOf(id) + 1 }; }
  /* 反推/画质提升手动开始也按 kind 分发，不进复刻流水线 */
  if (t.kind === 'rev') {
    runReverseTask(id).catch((e) => slog('runReverseTask 异常: ' + (e && e.stack || e))).finally(() => drainTaskQueue());
  } else if (t.kind === 'enh') {
    runEnhanceQueue().catch((e) => slog('runEnhanceQueue 异常: ' + (e && e.stack || e))).finally(() => drainTaskQueue());
  } else {
    runTaskById(id).catch((e) => slog('runTaskById 异常: ' + (e && e.stack || e))).finally(() => drainTaskQueue());
  }
  return { ok: true, started: true };
});

/* 提交结果未知对账确认：用户已去平台后台核对、确认无此任务/未扣费后，
   才把台账 unknown → reconciled 允许新尝试。没这一步，重试永远拦截，
   这正是防重复扣费的最后一道闸（GitHub 幂等模式的对账环节）。 */
ipcMain.handle('acknowledge-unknown', (_e, id) => {
  const t = store.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: '任务不存在' };
  if (t.status === 'running' || runningCangyuan.has(id) || runningTasks.has(id)) {
    return { ok: false, error: '任务生成中，不能对账确认' };
  }
  const slots = jobState.unknownSlots(t);
  if (!slots.length) return { ok: false, error: '这条任务没有结果未知的提交，无需对账确认' };
  for (const slot of slots) {
    const r = jobState.acknowledgeUnknown(t, slot, null);
    if (!r.ok) return { ok: false, error: r.error };
    // 同步清旧字段，避免旧任务号被认领恢复
    if (slot === 'direct') { t.zzaiTaskId = ''; t.zzaiTaskMeta = null; delete t.zzaiReceipt; delete t.zzaiRefCheck; delete t.zzaiRefDropped; }
    else if (/^ext\d+$/.test(slot)) {
      const idx = Number(slot.slice(3));
      if (Array.isArray(t.externalTaskIds)) t.externalTaskIds[idx] = null;
      if (Array.isArray(t.externalRequestIds)) t.externalRequestIds[idx] = null;
    } else {
      if (t.segmentTaskIds) delete t.segmentTaskIds[slot];
      if (t.segmentRequestIds) delete t.segmentRequestIds[slot];
      if (t.segmentTaskMeta) delete t.segmentTaskMeta[slot];
    }
  }
  if (t.status === 'failed') { t.status = 'waiting'; t.progress = 0; }
  t.stageNote = '已核对后台无此任务，允许重新提交（新尝试、新幂等键）';
  store.saveTasksStrict();
  send('task:changed', publicTask(t));
  return { ok: true, slots, task: publicTask(t) };
});

// N-05：启动恢复复用同一入口（runTaskById 与 start-task 同逻辑：一次只跑一个任务，
// 生成类直出 / 复刻流水线两条路；断点续跑靠 pipeline 的 segmentFiles + doneSeg）
async function runTaskById(id) {
  const t = store.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: '任务不存在' };
  /* 兜底分发：任何路径把 rev/enh 塞进来都转各自队列，绝不进复刻流水线 */
  if (t.kind === 'rev') { await runReverseTask(id); return { ok: true }; }
  if (t.kind === 'enh') { await runEnhanceQueue(); return { ok: true }; }
  if (t.status === 'running') return { ok: false, error: '这条任务已在生成中，不重复启动' };
  if (t.status === 'done') return { ok: false, error: '这条任务已完成；要再生成一条请复制任务，避免重复扣费' };
  const runGuard = revguard.guardRevStart(store.tasks, t, models.getModel(t.modelKey), (pp) => fs.existsSync(pp));
  if (runGuard.ok) { try { await reconcileRevRefList(t, runGuard); } catch (e) { t.status = 'failed'; t.failReason = '参考图副本恢复失败：' + ((e && e.message) || e); store.saveTasks(); send('task:changed', publicTask(t)); return { ok: false, error: t.failReason }; } }
  if (!runGuard.ok) {
    t.status = 'failed'; t.failReason = runGuard.error; t.stageNote = runGuard.error;
    store.saveTasks(); send('task:changed', publicTask(t));
    return { ok: false, error: runGuard.error, code: runGuard.code };
  }
  const isCangyuan = models.isExternalModel(models.resolveModelKey(t)) || t.kind === 'swap';
  if (runningTasks.has(id)) return { ok: false, error: '这条任务已在生成中' };
  if (runningTasks.size >= taskConcurrencyLimit()) { enqueueTask(id); return { ok: true, queued: true }; }
  /* 同步占位再异步认领本机成片：认领要扫输出目录+probe（全异步限时），
     若不先占位，连点「拉取成片」会并发启动两次、可能重复提交扣费。 */
  const prevStatus = t.status;
  let cancelled = false;
  const claim = { cancel() { cancelled = true; } };
  runningTasks.set(id, claim);
  t.status = 'running'; t.failReason = ''; t.progress = 1;
  t.stage = '检查本机成片';
  t.stageNote = '先在本机输出目录找已有成片（不联网、不重复提交）…';
  store.saveTasks();
  send('task:changed', publicTask(t));
  let local = null;
  try { local = prevStatus === 'redo' ? null : await adoptLocalFinal(t, store); }
  catch { local = null; /* 认领扫描失败不拦正常生成/对账 */ }
  if (local || cancelled) {
    runningTasks.delete(id);
    if (local && !cancelled) {
      t.status = 'done'; t.progress = 100; t.stage = '已完成'; t.failReason = '';
      t.outputPath = local.finalPath; t.finalDuration = +local.duration.toFixed(1);
      t.stageNote = `成片已在本机（${local.duration.toFixed(1)} 秒），直接认领可预览/下载：${local.finalPath}（未联网、未重复提交）`;
      setTaskbarProgress(null); setTrayStatus('done', '已完成');
      store.saveTasks(); sendTaskChangedIfAlive(t);
      return { ok: true, finalPath: local.finalPath, local: true };
    }
    t.status = 'waiting'; t.progress = 0; t.stage = '';
    t.stageNote = '已取消，未提交任何生成';
    store.saveTasks(); sendTaskChangedIfAlive(t);
    return { ok: false, error: '已取消' };
  }
  t.startedAt = Date.now();
  // 生成类（视频生成 / 模板生视频 / 商品生视频）：没有原视频，走直出路径
  if (t.kind === 'gen' || t.kind === 'tpl' || t.kind === 'prod' || t.kind === 'wm' || t.kind === 'sub') {
    runningTasks.set(id, { cancel() { cancelled = true; } });
    try {
      const result = (t.kind === 'wm' || t.kind === 'sub') ? await runLocalToolTask(t, () => cancelled) : await runGenerationTask(t, () => cancelled);
      t.status = 'done'; t.progress = 100; t.stage = '已完成';
      t.stageNote = `成片 ${result.duration.toFixed(1)} 秒，已保存到 ${result.finalPath || ''}` + (result.note ? '；' + result.note : '') + (result.fellBack ? '（你选的文件夹写不进去，已改存到默认文件夹）' : '');
      t.outputPath = result.finalPath; t.finalDuration = +result.duration.toFixed(1);
      setTaskbarProgress(null); // N-05：完成，清除任务栏进度
      setTrayStatus('done', '已完成'); // N-05
      store.saveTasks();
      sendTaskChangedIfAlive(t);
      return { ok: true, finalPath: result.finalPath };
    } catch (err) {
      // 对账查询超时不是生成失败：回 waiting，任务号保留，点拉取再试
      if (err && err.reconcileTimeout) {
        t.status = 'waiting'; t.stage = '对账拉取'; t.failReason = '';
        t.stageNote = (err.message || '对账超时') + '；任务号已保留，客户端会自动对账重试，不会重复提交';
      } else {
        t.status = 'failed';
        t.failReason = err.message || String(err);
        t.stage = '失败';
      }
      setTaskbarProgress(null); // N-05
      setTrayStatus('idle', '空闲'); // N-05
      store.saveTasks();
      sendTaskChangedIfAlive(t);
      return { ok: false, error: t.failReason };
    } finally {
      runningTasks.delete(id);
    }
  }
  const pipeline = new Pipeline(store, (ev) => {
    const task = store.tasks.find((x) => x.id === ev.taskId);
    if (task) {
      task.progress = ev.progress;
      task.stage = ev.stage;
      task.stageNote = ev.note;
      setTaskbarProgress(ev.progress); // N-05：任务栏进度条
      setTrayStatus('running', '生成中 ' + ev.progress + '%'); // N-05：托盘显示生成状态
      send('task:progress', { id: task.id, progress: ev.progress, stage: ev.stage, note: ev.note });
    }
  });
  runningTasks.set(id, pipeline);
  try {
    const result = await pipeline.run(t, { skipLocalAdopt: true }); // 本机成片已在上面认领检查过
    t.status = 'done';
    t.progress = 100;
    t.stage = '已完成';
    t.stageNote = `成片 ${result.duration.toFixed(1)} 秒，已保存到 ${result.finalPath || ''}` + (result.fellBack ? '（你选的文件夹写不进去，已改存到默认文件夹）' : '');
    if (result.finalPath) { t.outputPath = result.finalPath; t.finalDuration = +result.duration.toFixed(1); }
    setTaskbarProgress(null); // N-05：完成，清除任务栏进度
    setTrayStatus('done', '已完成'); // N-05
    store.saveTasks();
    sendTaskChangedIfAlive(t);
    return { ok: true, finalPath: result.finalPath };
  } catch (err) {
    if (err && err.reconcileTimeout) {
      t.status = 'waiting'; t.stage = '对账拉取'; t.failReason = '';
      t.stageNote = (err.message || '对账超时') + '；任务号已保留，客户端会自动对账重试，不会重复提交';
    } else {
      t.status = 'failed';
      t.failReason = err.message || String(err);
      t.stage = '失败';
    }
    setTaskbarProgress(null); // N-05
    setTrayStatus('idle', '空闲'); // N-05
    store.saveTasks();
    sendTaskChangedIfAlive(t);
    return { ok: false, error: t.failReason };
  } finally {
    runningTasks.delete(id);
  }
}



/* 重启对账拉成片：已有平台任务号的外部复刻任务只查状态+下载+装配，
   绝不提交缺失段、绝不重复扣费。未完成保持 waiting 明示进度，
   用户点「拉取成片」才继续等同一条；终态失败才标 failed 供重试新尝试。 */
async function reconcileExternalTasksOnStartup() {
  const candidates = store.tasks.filter((t) => {
    let outputExists = false;
    try { outputExists = !!(t.outputPath && fs.statSync(t.outputPath).size > 0); } catch { /* 继续对账 */ }
    return autoReconcile.isAutoReconcileCandidate(t, {
      isExternal: models.isExternalModel(models.resolveModelKey(t)) || t.kind === 'swap',
      outputExists, running: runningCangyuan.has(t.id),
    });
  });
  for (const t of candidates) {
    if (!store.tasks.some((x) => x.id === t.id) || runningCangyuan.has(t.id)) continue;
    const pipeline = new Pipeline(store, (ev) => {
      const task = store.tasks.find((x) => x.id === ev.taskId);
      if (!task) return;
      task.progress = ev.progress; task.stage = ev.stage; task.stageNote = ev.note;
      send('task:progress', { id: task.id, progress: ev.progress, stage: ev.stage, note: ev.note });
    });
    runningCangyuan.set(t.id, pipeline);
    try {
      const r = await pipeline.reconcileExternalReplication(t);
      if (!store.tasks.some((x) => x.id === t.id)) continue;
      if (r.state === 'done') {
        t.status = 'done'; t.progress = 100; t.stage = '已完成'; t.failReason = '';
        t.outputPath = r.finalPath; t.finalDuration = +r.duration.toFixed(1);
        t.stageNote = r.local ? '成片已在本机（重启认领，未联网、未重复提交），可直接预览/下载：' + r.finalPath : '重启对账已凭任务号拉回成片（未重复提交），已保存到 ' + r.finalPath;
      } else if (r.state === 'pending') {
        const prog = Math.max(...r.pending.map((x) => Number(x.progress) || 0), 0);
        t.status = 'waiting'; t.progress = prog; t.stage = '对账拉取'; t.failReason = '';
        t.stageNote = '已凭任务号对账：平台还在生成' + (prog ? '（' + prog + '%）' : '') + '，未重复提交；客户端会自动对账拉取，不用手动点';
      } else if (r.state === 'failed') {
        t.status = 'failed'; t.progress = 0; t.stage = '失败'; t.failReason = r.error || '平台生成失败';
        t.stageNote = '重启对账确认平台终态失败，旧任务号已清；点重试才会重新提交';
      } else {
        // incomplete/no-key/blocked：不自动提交，保留等待并明示原因
        if (t.status !== 'failed') t.status = 'waiting';
        t.stage = '对账拉取';
        t.stageNote = (r.error || '对账未拉齐成片') + '；未自动提交、未重复扣费';
      }
    } catch (e) {
      if (store.tasks.some((x) => x.id === t.id)) {
        if (t.status !== 'failed') t.status = 'waiting';
        t.stage = '对账拉取';
        t.stageNote = '对账拉取没成功（' + String(e.message || e).slice(0, 160) + '）；任务号已保留，客户端会自动对账重试，不会重复提交';
      }
    } finally {
      runningCangyuan.delete(t.id);
      if (store.tasks.some((x) => x.id === t.id)) { store.saveTasks(); sendTaskChangedIfAlive(t); }
    }
    // 逐条让出事件循环：联网对账全程异步限时，不堵界面操作
    await new Promise((r) => setImmediate(r));
  }
}

/* v7.15.20 第6项：自动对账调度。有平台任务号的外部复刻任务每60秒
   自动对账轮询，生成完自动拉取装配到任务卡片（预览+下载/画质提升/删除），
   不用手动点拉取；只对账已有任务号，绝不重复提交。无候选不排程。 */
let autoReconcileTimer = null;
function scheduleAutoReconcile(delayMs) {
  if (autoReconcileTimer) return;
  autoReconcileTimer = setTimeout(async () => {
    autoReconcileTimer = null;
    try { await reconcileExternalTasksOnStartup(); } catch (e) { slog('自动对账失败: ' + e.message); }
    const remain = store.tasks.some((t) => {
      let outputExists = false;
      try { outputExists = !!(t.outputPath && fs.statSync(t.outputPath).size > 0); } catch { /* 继续 */ }
      return autoReconcile.isAutoReconcileCandidate(t, {
        isExternal: models.isExternalModel(models.resolveModelKey(t)) || t.kind === 'swap',
        outputExists, running: runningCangyuan.has(t.id),
      });
    });
    if (remain) scheduleAutoReconcile(autoReconcile.nextDelayMs('pending'));
  }, delayMs || autoReconcile.nextDelayMs('pending'));
  if (autoReconcileTimer.unref) autoReconcileTimer.unref();
}

// ---------- 重启恢复：付费任务不自动续跑 ----------
// 上次关闭/重启时正在跑的任务（status=running）落回 waiting。
// 付费任务（zzai/沧元/漫小白生成、角色替换、视频反推的 ASR+视觉）重启后
// 绝不自动续跑：自动重提可能重复扣费，用户没在场也无法确认费用。
// 保持 waiting 并明示，点开始/重试手动继续——已提交段凭存档任务号
// （segmentTaskIds / externalTaskIds / zzaiTaskId）恢复轮询，不重复提交。
// 只有免费本机任务（画质提升 enh、去水印 wm、去字幕 sub）自动续跑。
// redo/failed 需要用户点重试，不自动跑；done 不动。
const FREE_LOCAL_KINDS = ['enh', 'wm', 'sub'];
let resumedOnce = false;
async function resumeUnfinishedTasks() {
  if (resumedOnce || !store) return;
  resumedOnce = true;
  const interrupted = store.tasks.filter((t) => t.status === 'running');
  for (const t of interrupted) {
    t.status = 'waiting'; t.progress = 0; t.failReason = ''; t.stage = '';
    const unknown = jobState.unknownSlots(t);
    t.stageNote = FREE_LOCAL_KINDS.includes(t.kind)
      ? '上次关闭时中断，免费本机任务已自动恢复排队'
      : (unknown.length
        ? '上次关闭时有提交结果未知（' + unknown.join('、') + '）：先去平台后台核对有没有任务/扣费，确认没有后在任务详情点「已核对后台无此任务，允许重提」，不要直接重试防重复扣费'
        : '上次关闭时中断：付费任务重启后不自动续跑（防重复扣费），点开始/重试手动继续，已提交段凭任务号恢复轮询不重复提交');
  }
  /* 本机成片认领（2026-12-19 用户实测：成片已在 F:\桌面\五哥 输出目录，
     但 outputPath 没落、状态 waiting，视频管理黑屏无下载，点拉取又联网
     对账/重装配像卡死）：联网对账之前，先扫本机输出目录按任务 id 后缀
     *_<id后6位>.mp4 找已有成片（outputPath 本身也算），probe 限时能读
     到时长就直接标 done 给预览/下载，不联网、不重提。扫描全异步限时，
     多任务共用目录清单缓存，每条之间让出事件循环，界面不堵。 */
  const listingCache = new Map();
  const adopted = [];
  for (const t of store.tasks) {
    if (!['waiting', 'failed'].includes(t.status)) continue;
    if (Array.isArray(t.needsRedo) && t.needsRedo.length) continue;
    const local = await adoptLocalFinal(t, store, { listingCache }).catch(() => null);
    // 扫描期间用户可能已点开始（状态变 running）：不抢，交给那条流程认领
    if (local && ['waiting', 'failed'].includes(t.status) && store.tasks.some((x) => x.id === t.id)) {
      t.status = 'done'; t.progress = 100; t.stage = '已完成'; t.failReason = '';
      t.outputPath = local.finalPath; t.finalDuration = +local.duration.toFixed(1);
      t.stageNote = `成片已在本机（${local.duration.toFixed(1)} 秒，重启认领），可直接预览/下载：${local.finalPath}（未联网、未重复提交）`;
      adopted.push(t);
    }
    await new Promise((r) => setImmediate(r));
  }
  if (adopted.length) {
    store.saveTasks();
    adopted.forEach((t) => send('task:changed', publicTask(t)));
    console.log('[resume] 本机成片认领 ' + adopted.length + ' 条（未联网、未重复提交）');
  }
  // 原本就 waiting 的付费任务同样明示不自动跑（不改状态、不动费用记录）
  let paidWaiting = 0;
  for (const t of store.tasks) {
    if (t.status === 'waiting' && !FREE_LOCAL_KINDS.includes(t.kind) && !interrupted.includes(t)) {
      paidWaiting++;
      if (!t.stageNote) t.stageNote = '付费任务重启后不自动续跑（防重复扣费），点开始手动继续';
    }
  }
  if (interrupted.length || paidWaiting) {
    store.saveTasks();
    store.tasks.filter((t) => t.status === 'waiting').forEach((t) => send('task:changed', publicTask(t)));
  }
  await reconcileExternalTasksOnStartup();
  scheduleAutoReconcile();
  const queue = store.tasks.filter((t) => t.status === 'waiting' && FREE_LOCAL_KINDS.includes(t.kind)).reverse();
  if (paidWaiting || interrupted.some((t) => !FREE_LOCAL_KINDS.includes(t.kind))) {
    console.log('[resume] 付费任务保持等待、未自动续跑（防重复扣费），等用户手动开始');
  }
  if (!queue.length) return;
  console.log('[resume] 自动续跑免费本机任务 ' + queue.length + ' 条');
  for (const t of queue) {
    const cur = store.tasks.find((x) => x.id === t.id);
    if (!cur || cur.status !== 'waiting') continue;
    if (cur.kind === 'enh') { await runEnhanceQueue(); continue; }
    await runTaskById(cur.id); // wm/sub 本机免费处理
  }
  setTaskbarProgress(null);
  setTrayStatus('idle', '空闲');
}

ipcMain.handle('stop-task', (_e, id) => {
  const qi = taskQueue.indexOf(id); if (qi >= 0) { taskQueue.splice(qi, 1); const qt = store.tasks.find((x) => x.id === id); if (qt && qt.status !== 'running') { qt.stage = ''; qt.stageNote = '已取消排队'; store.saveTasks(); send('task:changed', publicTask(qt)); } return { ok: true, message: '已取消排队' }; }
  const cyPipe = runningCangyuan.get(id);
  if (cyPipe) { cyPipe.cancel(); return { ok: true, message: '已发送取消，排队段不再提交，已提交段跑完后停下（已预扣段失败才退款）' }; }
  const t = store.tasks.find((x) => x.id === id);
  if (t && t.status === 'running') { t.status = 'waiting'; t.progress = 0; store.saveTasks(); send('task:changed', publicTask(t)); }
  return { ok: true };
});

ipcMain.handle('get-task-detail', (_e, id) => {
  const t = store.tasks.find((x) => x.id === id);
  if (!t) return { ok: false, error: '任务不存在' };
  return { ok: true, task: { ...publicTask(t), stage: t.stage || '', stageNote: t.stageNote || '' } };
});

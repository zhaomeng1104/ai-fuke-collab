/**
 * AI 批量复刻 — 生成流水线（主进程）
 * 流程按 skill（SKILL.md §1 七步）：
 *  ① 解析原片（时长/分段）→ ② 改动清单已确认（UI  gate）→ ③ 参考图体系
 *  → ④ 六段式提示词 → ⑤ 批量生成（逐段，后段用前段末帧当首帧）
 *  → ⑥ 能量谷裁切 → ⑦ 0.12s 交叉溶解装配
 * 失败时如实记录原因，不伪造输出；余额不足（402）会直接停下并提示充值。
 */
const fs = require('fs');
const path = require('path');
const { planSegments, planLongSegments, planSegmentsForVideo, SCENE_LOCK_SENTENCE, splitScriptLong, segOrigStarts, splitScript, buildPrompt, exactCost, segSum } = require('./planner');
const models = require('./models');
const zzai = require('./zzai');
const cangyuan = require('./cangyuan');
const manxiaobai = require('./manxiaobai');
const zzaiCharswap = require('./zzai-charswap');
const liangzi86318 = require('./liangzi86318');
const crypto = require('crypto');
const media = require('./media');
const qualityCheck = require('./quality-check');
const judgePanel = require('./judge-panel');
const preflight = require('./preflight');
const jobState = require('./job-state');
const backoff = require('./backoff');
const accountBalance = require('./account-balance');
const tplDecompose = require('./templateDecompose');

/* v7.5：单段瞬时失败只重试一次。瞬时 = Wan 1011 模型繁忙、网络抖动、
   网关 502/503/429；确定性错误（402 余额不足、400/401/403 参数与鉴权、
   提示词/文件问题）绝不重试——重试也只会重复扣费或重复失败。 */
function isTransientError(e) {
  // 终态失败（平台已判失败、退款）与提交结果未知（请求可能已到平台、
  // 只是回执丢了）绝不自动重试：前者重试只会再失败，后者可能重复扣费。
  // 终态失败清任务号后由用户点重试重新提交；提交未知先去后台核对。
  if (e && (e.terminalFailure || e.submitAmbiguous)) return false;
  const msg = String((e && e.message) || e || '').toLowerCase();
  if (/402|余额不足|401|403|400|invalid|参数/.test(msg)) return false;
  return /1011|model busy|模型繁忙|fetch failed|econn|etimedout|enotfound|eai_again|socket hang up|network|timeout|timed out|502|503|429|econnreset|econnaborted/.test(msg);
}
/* v7.15.20: zzai上传通道鉴权失败(401/403)必须fail-fast,不得软降级继续生成
   (否则无参考出片冒充复刻,还误导用户换生成平台密钥)。 */
function isAuthUploadError(e) {
  if (!e) return false;
  if (e.status === 401 || e.status === 403) return true;
  return /HTTP 40[13]\b/.test(String(e.message || e));
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
/* 自动退避重试的安全边界：只有台账证明「不会重复提交」时才自动重试——
   已提交/轮询/下载中（重试=恢复轮询/下载）、明确被拒/本地未提交
   （重试=新尝试，未建任务）。结果未知/终态/被拦截绝不自动重试：
   未知先对账，终态等用户点重试新尝试。 */
function shouldAutoRetrySegment(task, segId, e) {
  if (!e || e.terminalFailure || e.submitAmbiguous || e.jobBlocked) return false;
  if (!isTransientError(e)) return false;
  const rec = task && task.attemptLedger && task.attemptLedger[segId];
  if (!rec) return false;
  return ['submitted', 'polling', 'downloading', 'rejected'].includes(rec.state);
}
const SEGMENT_MAX_ATTEMPTS = 3; // 首次 + 2 次退避重试
/* 段花费只记一次：恢复轮询/重新下载同一段时 cost 会再返回一遍，
   不能把实扣显示叠加成双倍。 */
function recordSegmentSpent(task, segId, cost) {
  if (cost === null || cost === undefined || !isFinite(Number(cost))) return;
  task.segmentSpent = task.segmentSpent || {};
  if (task.segmentSpent[segId] !== undefined && task.segmentSpent[segId] !== null) return;
  task.segmentSpent[segId] = Number(cost);
  task.spent = +(((task.spent || 0) + Number(cost)).toFixed(2));
}

/* N5 下载记录：SHA/probe/host 落任务，标成功前已有落盘 probe 把关 */
function recordSegmentDownload(task, segId, info) {
  if (!info || !info.sha256) return;
  task.segmentDownloads = task.segmentDownloads || {};
  task.segmentDownloads[segId] = info;
}
/* 提交前查平台总余额（用户已填系统访问令牌+用户ID时）：余额已知且
   不够本次剩余费用就由 preflight 拦下；没填令牌/查不到不拦生成
   （平台提交时还会按余额拒绝），只在进度里如实说明未核余额。
   令牌只从 store 读、只发给对应平台余额接口，不进日志/任务记录。 */
async function fetchProviderBalance(store, provider) {
  try {
    if (!store || !store.getAccountAccess) return { balance: null, note: '' };
    const access = store.getAccountAccess(provider);
    if (!access || !access.token || !access.userId) return { balance: null, note: '' };
    const r = await withTimeout(
      () => accountBalance.fetchAccountBalance(provider, access.token, access.userId),
      8000, '查平台总余额');
    if (r && r.ok && r.balance !== null && r.balance !== undefined && isFinite(Number(r.balance))) {
      return { balance: Number(r.balance), note: '' };
    }
    return { balance: null, note: '平台总余额没查到（' + String((r && r.error) || '接口未返回金额').slice(0, 60) + '），提交前未核余额，以平台提交结果为准' };
  } catch (e) {
    return { balance: null, note: '平台总余额没查到（' + String((e && e.message) || e).slice(0, 60) + '），提交前未核余额，以平台提交结果为准' };
  }
}
/* 参考片段缓存指纹：旧版 ext_clip_1.mp4 / seg01_clip_0_15.mp4 只按
   段号/起止命名，换了原视频或改了计划后旧片段还在就直接复用，
   模型看的是上一条原片。文件名带源文件大小+修改时间指纹。 */
function sourceFingerprint(filePath) {
  try {
    const st = fs.statSync(filePath);
    return crypto.createHash('sha256')
      .update(String(filePath) + '|' + st.size + '|' + Math.round(st.mtimeMs), 'utf8')
      .digest('hex').slice(0, 10);
  } catch { return 'nosrc'; }
}

/* ---------- 本机成片认领 + 不阻塞对账（2026-12-19 用户实测卡死未响应） ----------
   根因链：成片已装配落到输出目录（如 F:\桌面\五哥\63_#劳保鞋…_<id后6位>.mp4），
   但落 outputPath/done 前被关/崩，重启后状态 waiting、outputPath 为空；
   点「拉取成片」又走联网对账/重新装配（trim+assemble+后处理），慢且无
   心跳，看起来像卡死。修法：重启/拉取/开始前先在本机输出目录按任务
   id 后缀找已有成片，probe 能读到时长就直接认领标 done（预览/下载
   立即可用），不联网、不重提、不重新装配。所有等待都加超时+心跳，
   主进程事件循环不被同步 fs / 无限 probe / 无限网络请求堵住。 */
const LOCAL_PROBE_TIMEOUT_MS = 8000; // probe 单文件上限，超时当探不到、不堵 UI
const RECONCILE_STATUS_TIMEOUT_MS = 20000; // 单次对账状态查询上限（只读 GET，可安全放弃等待）
const LOCAL_SCAN_TIMEOUT_MS = 5000; // 单目录 readdir 上限（死盘/网络盘不拖住恢复流程）

/** 给任意 Promise 加硬超时。超时只放弃等待（底层只读请求/子进程可能
 *  还在跑，但不再堵调用方）；底层迟到的 rejection 被吞掉防 unhandled。
 *  只用于只读/可放弃的操作，绝不用于下载写文件（并发写同文件会损坏）。 */
function withTimeout(promiseOrFn, ms, label) {
  const p = typeof promiseOrFn === 'function' ? Promise.resolve().then(promiseOrFn) : Promise.resolve(promiseOrFn);
  p.catch(() => {});
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error((label || '操作') + '超时（已等 ' + Math.round(ms / 1000) + ' 秒）');
      e.reconcileTimeout = true;
      reject(e);
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/** 长等待心跳：每 intervalMs 回调一次已等秒数，让界面进度一直动、
 *  用户知道没卡死。回调抛错不影响主流程。 */
function withHeartbeat(promiseOrFn, intervalMs, fn) {
  const p = typeof promiseOrFn === 'function' ? Promise.resolve().then(promiseOrFn) : Promise.resolve(promiseOrFn);
  const start = Date.now();
  const timer = setInterval(() => {
    try { fn(Math.round((Date.now() - start) / 1000)); } catch { /* 心跳失败不影响等待 */ }
  }, intervalMs || 10000);
  if (timer.unref) timer.unref();
  return p.finally(() => clearInterval(timer));
}

/** probe 限时版：超时/报错/读不到时长一律返回 null，绝不无限等 ffmpeg。 */
async function probeVideoWithTimeout(filePath, ms) {
  try {
    const info = await withTimeout(() => media.probeVideo(filePath), ms || LOCAL_PROBE_TIMEOUT_MS, '读取成片信息');
    return info && info.duration > 0 ? info : null;
  } catch { return null; }
}

function localFinalCandidateDirs(task, store) {
  const dirs = [];
  const push = (d) => { if (d && typeof d === 'string' && !dirs.includes(d)) dirs.push(d); };
  push(task && task.outputDirUsed); // 上次装配实际用的目录（回落目录也算）
  if (task && task.outputPath) push(path.dirname(task.outputPath));
  if (store) {
    push(store.outputDir);
    push(store.settings && store.settings.outputDir);
    push(store.defaultOutputDir);
  }
  // segmentFiles 所在目录也扫一遍：成片偶尔与段文件同目录时能认领；
  // 段文件本身（u01_*.mp4 / seg0.mp4）靠后缀+排除规则不会被误认。
  for (const f of Object.values((task && task.segmentFiles) || {})) {
    if (f && typeof f === 'string') push(path.dirname(f));
  }
  return dirs;
}

/** 在本机找这条任务已有的成片：outputPath 本身，或候选目录里
 *  *_<任务id后6位>.mp4（装配/生成/去字幕/画质提升的统一命名）。
 *  全异步（readdir/stat/probe 都限时），不堵主进程。只认 probe 能
 *  读到时长的完整文件，半截文件不误标 done。找不到返回 null。 */
async function findLocalFinal(task, store, opts) {
  const o = opts || {};
  if (!task || !task.id) return null;
  const suffix = String(task.id).slice(-6);
  const tail = '_' + suffix + '.mp4';
  const probeMs = o.probeMs || LOCAL_PROBE_TIMEOUT_MS;
  const candidates = [];
  const seen = new Set();
  const consider = async (filePath, exact) => {
    if (!filePath || seen.has(filePath)) return;
    seen.add(filePath);
    try {
      const st = await withTimeout(() => fs.promises.stat(filePath), LOCAL_SCAN_TIMEOUT_MS, '检查成片文件');
      if (st.isFile() && st.size > 0) candidates.push({ finalPath: filePath, size: st.size, mtimeMs: st.mtimeMs, exact: !!exact });
    } catch { /* 不存在/超时就跳过，不拦其他候选 */ }
  };
  if (task.outputPath) await consider(task.outputPath, true);
  const safeName = (task.name || '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  for (const dir of localFinalCandidateDirs(task, store)) {
    if (safeName) await consider(path.join(dir, safeName + tail), true);
    let names = null;
    try {
      // listingCache: 重启扫描多条任务共用同一输出目录清单，只读一次盘
      if (o.listingCache && o.listingCache.has(dir)) names = await o.listingCache.get(dir);
      else {
        const listing = withTimeout(() => fs.promises.readdir(dir), o.scanMs || LOCAL_SCAN_TIMEOUT_MS, '扫描成片文件夹')
          .catch(() => []);
        if (o.listingCache) o.listingCache.set(dir, listing);
        names = await listing;
      }
    } catch { names = []; }
    for (const name of names || []) {
      if (!name.endsWith(tail)) continue;
      if (/^u\d+_/i.test(name) || /^seg\d+\.mp4$/i.test(name)) continue; // 段文件不是成片
      await consider(path.join(dir, name), false);
    }
  }
  // 精确命名优先，其余按修改时间新→旧；最多 probe 3 个候选防慢盘拖延
  candidates.sort((a, b) => (b.exact - a.exact) || (b.mtimeMs - a.mtimeMs));
  for (const c of candidates.slice(0, 3)) {
    const info = await probeVideoWithTimeout(c.finalPath, probeMs);
    if (info) return { ...c, duration: info.duration, local: true };
  }
  return null;
}

/** 认领本机已有成片：写回 outputPath/finalDuration 并返回 done 形状。
 *  redo/已标 needsRedo 的任务不认领（用户明确要重做旧成片不能顶替）。 */
async function adoptLocalFinal(task, store, opts) {
  if (!task || task.status === 'redo' || (opts && opts.skipLocalAdopt)) return null;
  if (Array.isArray(task.needsRedo) && task.needsRedo.length) return null;
  /* 证据门：从没跑过/改计划已重置（段文件+任务号+outputPath 全清）的
     任务，输出目录里同后缀旧成片是上一版残留，认领会把旧片当新片。
     必须有本次运行证据（outputPath/段文件/平台任务号/startedAt）才认领。 */
  const segFileCount = Object.values(task.segmentFiles || {}).filter(Boolean).length;
  const hasEvidence = !!(task.outputPath || segFileCount
    || Object.values(task.segmentTaskIds || {}).some(Boolean)
    || (Array.isArray(task.externalTaskIds) && task.externalTaskIds.some(Boolean))
    || task.zzaiTaskId || task.startedAt
    || Object.values(task.attemptLedger || {}).some((r) => r && r.remoteTaskId));
  if (!hasEvidence) return null;
  const found = await findLocalFinal(task, store, opts);
  if (!found) return null;
  // 改过生成参数后旧成片作废（update-task 落 paramsChangedAt）：不认领
  if (task.paramsChangedAt && found.mtimeMs <= task.paramsChangedAt) return null;
  // 成片早于本次运行开始 = 上一版残留，不认领（5 秒容差防时钟粒度）
  if (task.startedAt && found.mtimeMs < task.startedAt - 5000) return null;
  /* 段文件只剩一部分（删段重做信号）时已有成片是旧装配，不认领，
     走正常流程只补缺段；段记录真丢了也只是凭任务号重下载+重装配，
     不重复提交。 */
  if (Array.isArray(task.segments)
    && task.segments.length > 1 && segFileCount > 0 && segFileCount < task.segments.length) return null;
  task.outputPath = found.finalPath;
  task.finalDuration = +found.duration.toFixed(1);
  task.outputDirUsed = path.dirname(found.finalPath);
  task.progress = 100;
  task.needsRedo = [];
  return {
    state: 'done', local: true, finalPath: found.finalPath,
    duration: found.duration, segments: task.segments || [],
    estCost: task.estCost !== undefined ? task.estCost : null, fellBack: false,
  };
}

/* v7.7 一起生成（并行分段）：task.genMode==='parallel' 时所有段同时提交
   生成再拼接，不依赖上一段尾帧。并发上限 4 段（防 zzai 限流），超出的
   排队等空位。一致性靠每段同一套参考图同顺序 + 人物/产品锁定句逐段
   原文一致加强（buildSegmentInputs 里拼），不保证与逐段尾帧衔接完全
   相同。逐段模式（默认）行为完全不变。 */
const PARALLEL_CONCURRENCY = 4;
function isParallelTask(task) { return !!(task && task.genMode === 'parallel'); }
/* 一起生成的人物/产品锁定句：@图片N 编号在并行模式下逐段固定（参考图
   集合与顺序完全一致），所以这三句逐段原文相同。没上传替换图时锁回
   @视频1 原片人物/商品，同样逐段一致。 */
function personLockSentence(roleIndex) {
  return roleIndex
    ? '人物锁定：全片出镜人物统一为@图片' + roleIndex + ' 中的人物，长相、五官、发型、服装、配饰、肤色全程与@图片' + roleIndex + ' 完全一致，各段是同一个人、同一套衣服，不得换脸、不得换装、不得变成其他人。'
    : '人物锁定：全片出镜人物保持@视频1 原片人物不变，长相、发型、服装各段一致，不得换成其他人。';
}
function productLockSentence(prodIndex) {
  return prodIndex
    ? '产品锁定：全片商品统一为@图片' + prodIndex + ' 中的商品，外观、颜色、形状、包装与@图片' + prodIndex + ' 完全一致，各段是同一件商品，不得变形、不得换色、不得换成其他商品。'
    : '产品锁定：全片商品保持@视频1 原片商品不变，外观、颜色、形状各段一致，不得换成其他商品。';
}


class Pipeline {
  constructor(store, emit) {
    this.store = store;
    this.emit = emit || (() => {});
    this.cancelled = false;
  }
  cancel() { this.cancelled = true; }
  isCancelled() { return this.cancelled; }
  progress(task, stage, pct, note) {
    this.emit({ taskId: task.id, stage, progress: pct, note: note || '' });
  }

  async uploadIfLocal(base, key, p) {
    if (!p) return null;
    if (/^https?:\/\//.test(p)) return p;
    if (!fs.existsSync(p)) return null;
    return zzai.uploadFile(base, key, p);
  }
  /* 用户明确上传的参考素材必须带上：文件找不到了旧版静默丢图照样
     提交扣费，提示词 @图片N 编号还整体错位。提交前拦下未扣费。 */
  /* 素材链接上游可抓取验证（2026-12-20 参考失效教训）：拿到 URL
     不等于沧元/漫小白上游能无登录抓到。付费提交前无鉴权 Range
     抓首字节，抓不到/抓到网页就停下未扣费，不让参考静默失效。 */
  async verifyMaterialUrl(url, label) {
    if (!/^https?:\/\//.test(String(url || ''))) {
      throw new Error((label || '参考素材') + '链接不是公网地址，已停下未提交、未扣费');
    }
    const fetchFn = this._fetchMaterial || fetch;
    let res;
    try {
      res = await fetchFn(url, { method: 'GET', headers: { Range: 'bytes=0-0' }, redirect: 'follow' });
    } catch (e) {
      throw new Error((label || '参考素材') + '链接外部抓不到（' + String((e && e.message) || e).slice(0, 80) + '），已停下未提交、未扣费，请重试上传');
    }
    const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();
    try { if (res.body && res.body.cancel) await res.body.cancel(); } catch { /* ignore */ }
    if (!res.ok && res.status !== 206) {
      throw new Error((label || '参考素材') + '链接外部抓取返回 HTTP ' + res.status + '，已停下未提交、未扣费，请重试上传');
    }
    if (ct.includes('text/html')) {
      throw new Error((label || '参考素材') + '链接抓到的是网页不是素材文件，已停下未提交、未扣费，请重试上传');
    }
    return url;
  }
  async uploadRequired(base, key, p, label) {
    if (!p) return null;
    const u = await this.uploadIfLocal(base, key, p);
    if (!u) throw new Error((label || '参考素材') + '文件找不到了（' + path.basename(String(p)) + '），已停下未提交、未扣费，请重新上传');
    return u;
  }

  /** ③ 参考图体系：只用用户上传的参考图。
   * 硬规则（汤圆翻车教训）：人物设定图只定“出镜人物是谁”，挂载为 @角色图；
   * 它绝不当首帧、绝不当场景参考——拿肖像当首帧会让模型把每一段都拍成
   * 灰色影棚 talking head，丢掉原片场景/人物/衣服。场景参考永远是原片
   * 本段第一帧（prepareSegmentRefs 里按段抽）。
   * 场景图没传：用原片抽帧（prepareSegmentRefs 里按段抽）；产品图没传：
   * 用原片产品裁剪（同上）。用户自己上传的角色/场景/产品图照常用。 */
  async prepareRefs(task, dir, base, key, duration) {
    const refs = {};
    refs.role = await this.uploadRequired(base, key, task.files.refRole, '角色参考图');
    refs.scene = await this.uploadRequired(base, key, task.files.refScene, '场景参考图');
    refs.prod = await this.uploadRequired(base, key, task.files.refProd, '商品参考图');
    // F-05：框架页第 2 张起的商品图（main.js 抄进 files.refList）：和首图
    // 一起上传，一次上传供全段复用，不逐段重复传。其他复刻任务没有 refList，
    // 这里不影响它们。
    // v7.10：1:1 商品/角色多图全部上传（files.refProdList/refRoleList，
    // 含首图）；没多图的老任务回落单图数组，顺序恒 商品→角色。
    refs.prodList = [];
    for (const p of ((task.files && Array.isArray(task.files.refProdList)) ? task.files.refProdList : [])) {
      refs.prodList.push(await this.uploadRequired(base, key, p, '商品参考图'));
    }
    if (!refs.prodList.length && refs.prod) refs.prodList = [refs.prod];
    refs.roleList = [];
    for (const p of ((task.files && Array.isArray(task.files.refRoleList)) ? task.files.refRoleList : [])) {
      refs.roleList.push(await this.uploadRequired(base, key, p, '角色参考图'));
    }
    if (!refs.roleList.length && refs.role) refs.roleList = [refs.role];
    refs.sceneList = [];
    for (const p of ((task.files && Array.isArray(task.files.refSceneList)) ? task.files.refSceneList : [])) {
      refs.sceneList.push(await this.uploadRequired(base, key, p, '场景参考图'));
    }
    if (!refs.sceneList.length && refs.scene) refs.sceneList = [refs.scene];
    refs.prodExtra = [];
    const extraPaths = (task.files && Array.isArray(task.files.refList)) ? task.files.refList : [];
    for (const p of extraPaths) {
      refs.prodExtra.push(await this.uploadRequired(base, key, p, '商品参考图'));
    }
    let audioUrls = [];
    if (task.files.voice) {
      audioUrls = [await this.uploadRequired(base, key, task.files.voice, '参考音频')];
    }
    task.refs = { role: !!refs.role, scene: !!refs.scene, prod: !!refs.prod, prodExtra: (refs.prodExtra || []).length, prodCount: refs.prodList.length, roleCount: refs.roleList.length, sceneCount: (refs.sceneList||[]).length };
    return { refs, audioUrls };
  }

  /** ③.5 每段首帧锁定：每段用原片本段第一帧（ffmpeg 实抽 + 压高光）当 <Picture 1>，
   * 产品用原片产品裁剪当产品参考。返回 {segFirstUrls, segFirstPaths, prodUrl, productLock}。
   * 首帧时间按原片时间轴映射（生成段按 5/10/15 补齐后按比例映射回原片时长）。
   * startsOverride（N-01）：按镜头切分时传整数切点累计值，不用比例映射。 */
  async prepareSegmentRefs(task, dir, base, key, duration, segments, startsOverride) {
    const starts = startsOverride || segOrigStarts(duration, segments);
    const segFirstUrls = [];
    const segFirstPaths = [];
    for (let i = 0; i < segments.length; i++) {
      const at = Math.min(Math.max(0, starts[i] + 0.05), Math.max(0, duration - 0.1));
      const raw = path.join(dir, `seg${String(i + 1).padStart(2, '0')}_first_raw.jpg`);
      const pressed = path.join(dir, `seg${String(i + 1).padStart(2, '0')}_first.jpg`);
      await media.extractFrame(task.files.video, raw, at);
      await media.pressHighlights(raw, pressed);
      try { fs.unlinkSync(raw); } catch { /* ignore */ }
      segFirstPaths.push(pressed);
      segFirstUrls.push(await this.uploadRequired(base, key, pressed, '本段首帧图'));
    }
    let prodUrl = null;
    const refs = task.refs || {};
    if (refs.prod) {
      // 用户传了产品图：prepareRefs 已上传，这里不再重复传
      prodUrl = null;
    } else {
      const cropRaw = path.join(dir, 'product_crop.jpg');
      await media.extractProductCrop(task.files.video, cropRaw, Math.min(duration * 0.3, duration - 0.1));
      const cropPressed = path.join(dir, 'product_crop_pressed.jpg');
      await media.pressHighlights(cropRaw, cropPressed);
      try { fs.unlinkSync(cropRaw); } catch { /* ignore */ }
      prodUrl = await this.uploadRequired(base, key, cropPressed, '原片产品裁剪图');
    }
    const productLock = task.productLock || {};
    return { segFirstUrls, segFirstPaths, prodUrl, productLock, starts };
  }

  /** 一段的输入：参考图列表 + 六段式提示词（抽出来给预估接口复用）。
   *  <Picture 1> = 原片本段第一帧（场景锁定）；<Picture 2> = 上一段末帧（动作接续，
   *  只管接续不管场景）；用户上传的人物设定图（@角色图，只定人物身份）/产品图在后；
   *  人物设定图绝不当场景参考。 */
  async buildSegmentInputs(task, env, i, prevLastFrame) {
    const { base, key, segsDir, refs, audioUrls, segments, lines } = env;
    const sec = segments[i];
    const segFirstUrl = (env.segFirstUrls && env.segFirstUrls[i]) || refs.scene;
    const images = [segFirstUrl];
    /* 尾帧接力（逐段模式）：上一段尾帧 PNG 作为本段首帧锚点参考。
       一起生成（parallel）绝不带尾帧——各段参考图集合必须逐段一致，
       即使调用方误传 prevLastFrame 也在这里挡掉，不破坏一起生成。 */
    const parallelMode = isParallelTask(task);
    let continuityUrl = null;
    if (prevLastFrame && !parallelMode) {
      continuityUrl = await this.uploadIfLocal(base, key, prevLastFrame);
      if (continuityUrl) images.push(continuityUrl);
    }
    if (task.kind === 'r11') {
      /* 1:1 @图片N 编号修法（2026-12-09 真生成实测，见
         ~/workspace/r11-boot-replace/numbering-test/NUMBERING-RESULT.md）：
         模型按 images 数组位置认 @图片N，提示词只按上传图编号（商品→角色
         →场景，见 app.js buildR11Prompt）。旧顺序 [首帧, 连续帧, 商品,
         角色] 让第 1 段角色变成苹果（数组第 2 张）、第 2 段替换全失效。
         新顺序：上传的替换图放最前面（与提示词编号一一对应），本段首帧
         和连续帧放后面（仍供模型看场景/动作接续，只是不占编号）。
         注意：env.prodUrl 是原片产品裁剪（商品=保持时才有），不是用户
         上传的替换图，不占 @图片N 编号，放最后；商品上传了它就是 null，
         不影响编号。 */
      /* v7.10：全部商品图+全部角色图+场景图按序放最前面（编号与提示词
         一致）；渲染层已按线路上限截取（其他线 ≤6），这里再兜底 cap 6，
         给首帧/连续帧/锚点留位（数组上限 9）。 */
      const repl = orderRefImages(refs.prodList && refs.prodList.length ? refs.prodList : (refs.prod ? [refs.prod] : []),
        refs.roleList && refs.roleList.length ? refs.roleList : (refs.role ? [refs.role] : []),
        ((refs.sceneList && refs.sceneList.length) ? refs.sceneList.filter((u)=>u!==segFirstUrl) : ((refs.scene && refs.scene !== segFirstUrl) ? [refs.scene] : [])), 9);
      /* 替换图+本段首帧(+尾帧)超过 9 张时旧版 slice 静默丢首帧、
         尾帧保位又顶掉最后一张替换图，@图片N 编号与提示词错位
         还照样提交扣费。宁可提交前拦下让用户减图。场景锚点可丢
         （提示词自动不引用），不占保留位。 */
      const reserved = 1 + (continuityUrl ? 1 : 0);
      if (repl.length + reserved > 9) {
        throw new Error('替换参考图 ' + repl.length + ' 张加上本段首帧' + (continuityUrl ? '和上一段尾帧' : '')
          + '超过 9 张上限，@图片编号会对不上，已停下未提交、未扣费。请减少商品/角色/场景图后重试');
      }
      images.unshift(...repl);
      if (!refs.prod && env.prodUrl) images.push(env.prodUrl);
    } else {
      if (refs.roleList && refs.roleList.length) images.push(...refs.roleList);
      else if (refs.role) images.push(refs.role);
      if (env.prodUrl) images.push(env.prodUrl);
      else if (refs.prodList && refs.prodList.length) images.push(...refs.prodList);
      else if (refs.prod) images.push(refs.prod);
      if (refs.sceneList && refs.sceneList.length) images.push(...refs.sceneList.filter((u)=>!images.includes(u)));
      // F-05：框架第 2 张起的商品图（prepareRefs 已上传）：紧跟首图之后一起
      // 发给模型。r11 分支不加（1:1 每类只一张，@图片1/2/3 编号不能乱）。
      if (refs.prodExtra && refs.prodExtra.length) images.push(...refs.prodExtra);
    }
    // N-02 第二层：每段都带同一张场景锚点图。用户上传了场景图，它就是锚点
    // （r11 里已在替换图里，非 r11 在这里补进）；没上传就用第 1 段首帧当
    // 全片场景锚点。锚点只追加在替换图之后，不占 @图片N 编号、不动 r11
    // 的替换图顺序（编号修复的核心，别动上面的 unshift 分支）。第 1 段
    // 的首帧就是锚点本身，不重复加。只在多段任务做（单段不需要锚点）。
    const parallel = isParallelTask(task);
    let anchorUrl = null;
    if (segments.length > 1) {
      anchorUrl = refs.scene || (env.segFirstUrls && env.segFirstUrls[0]) || null;
      if (parallel && task.kind === 'r11') {
        /* v7.7 一起生成：每段参考图集合与顺序完全一致。场景锚点无条件
           追加在数组最后一位（第 1 段的锚点就是它自己的首帧，也照样在
           末尾再挂一次；上传了场景图时锚点已在替换图里，也在末尾再挂
           一次），这样每段图片张数、各位位置、@图片N 编号逐段相同，
           人物/产品/场景锁定句才能逐段原文一致。逐段模式保持旧行为
           （第 1 段不重复挂）。 */
        if (anchorUrl) images.push(anchorUrl);
      } else if (anchorUrl && task.kind !== 'r11' && refs.scene && !images.includes(refs.scene)) images.push(refs.scene);
      else if (anchorUrl && i > 0 && anchorUrl !== segFirstUrl && !images.includes(anchorUrl)) images.push(anchorUrl);
    }
    const allImages = images.filter(Boolean);
    const finalImages = allImages.slice(0, 9);
    if (allImages.length > finalImages.length && task.kind !== 'r11') {
      task.refTruncationNote = '参考图共 ' + allImages.length + ' 张、单段最多带 9 张，已截取前 9 张，超出 '
        + (allImages.length - finalImages.length) + ' 张不带';
    }
    /* 尾帧锚点保位：参考图再多也不能把上一段尾帧挤出 9 张上限
       （挤掉=接力静默失效、段间跳切）。不在数组里就占最后一个位置，
       替换图 @图片N 编号区（前面）不动；被占掉的通常是场景锚点，
       下面 anchorIndex 会算成 0、场景锁定句自动不引用它。 */
    if (continuityUrl && !finalImages.includes(continuityUrl)) {
      if (finalImages.length < 9) finalImages.push(continuityUrl);
      else finalImages[finalImages.length - 1] = continuityUrl;
    }
    const continuityIndex = continuityUrl ? finalImages.indexOf(continuityUrl) + 1 : 0;
    // 锚点在最终数组里的 @图片N 位置（r11 提示词引用它时用；slice 之后再算，
    // 超上限被截掉时 anchorIndex=0，提示词就不引用它）。一起生成时锚点在
    // 末尾（可能与前面某张重复），取最后一次出现的位置，逐段一致：
    const anchorIndex = anchorUrl
      ? ((parallel && task.kind === 'r11') ? finalImages.lastIndexOf(anchorUrl) : finalImages.indexOf(anchorUrl)) + 1
      : 0;
    // N-01 第一层：每段发该段的完整视频片段（refVideoUrlsFor 按段取片段 URL，
    // 不再全段共用整条原片）；连续帧（prevLastFrame）降级为辅助，只当
    // “动作接续参考”，不指望它锁场景和人物。
    const videoUrls = this.refVideoUrlsFor(task, env, sec, i);
    const subMode = task.subtitleMode || (task.changes && task.changes.subtitle === '烧录字幕' ? 'keep' : task.changes && task.changes.subtitle === '重新排版' ? 'keep' : 'remove');
    // 新界面各页（1:1 / 框架）自带完整提示词（kindData.prompt，1:1 是原站
    // 7 条自动组合的替换条款，框架是“结构 + 产品 + 国家/语言”拼好的），直接用它，
    // 不再套向导的六段式锁定提示词（那是给“原片复刻”用的）。
    const multiSeg = segments.length > 1;
    let prompt = (task.kindData && task.kindData.prompt) || buildPrompt({
      segmentIndex: i, segmentSeconds: sec, scriptLine: lines[i] || '',
      ratio: task.ratio, hasRoleRef: !!refs.role,
      posA: task.posA, outfitA: task.outfitA, changes: task.changes,
      keepTexts: task.keepTexts || [],
      productLock: env.productLock || task.productLock || null,
      subtitleMode: subMode,
      segStartSec: env.starts ? env.starts[i] : null,
      totalSegments: segments.length,
      continuity: !!continuityUrl,
      sceneLock: multiSeg, // N-02 第三层：六段式提示词开头加场景锁定句
    });
    // N-02 第三层（1:1 / 框架自带提示词）：每段开头加全片统一的场景锁定句。
    // 场景=上传替换时，锚点就是替换图本身，句子写“全片统一用这张场景”；
    // 场景=保持时，句子写“以原片为准，场景不变”并引用锚点 @图片N。
    // 只写统一口径，不写具体场景描述，防锁错。
    if (multiSeg && task.kindData && task.kindData.prompt) {
      if (task.kind === 'r11') {
        const lock = refs.scene
          ? '场景锁定：全片背景场景统一为' + (anchorIndex > 0 ? '@图片' + anchorIndex : '上传的场景图') + '中的空间背景场景，各段保持同一场景，不得漂移、不得换回原片场景或换成影棚、纯色背景。'
          : '场景锁定：本段以@视频1 本段原片为准，场景、地点、光线全程不变，不得换成影棚、纯色背景或其他地点。' + (anchorIndex > 0 ? '全片场景锚点见@图片' + anchorIndex + '（第 1 段首帧），各段场景以它为准，不得漂移。' : '');
        /* v7.7 一起生成一致性加强：场景锁定句之后追加人物锁定句 + 产品
           锁定句。并行模式下参考图顺序逐段固定，@图片N 编号逐段相同，
           三句锁定句逐段原文一致；7 个替换开关的原有条款不动，只在
           开头追加。逐段模式不加（尾帧衔接本身就是锚点，保持旧行为）。 */
        let locks = lock;
        /* 尾帧接力锚点句（逐段模式第 2 段起）：明说哪张是上一段尾帧、
           本段首帧须与它无缝衔接。一起生成没有尾帧、不加这句，
           逐段锁定句口径不变。 */
        if (!parallel && continuityIndex > 0) {
          locks += '\n首帧锚点：@图片' + continuityIndex + ' 是上一段成片的最后一帧，本段第一帧必须与它在人物位置、姿势、构图、光线和场景上无缝衔接，从该画面继续动作，不得跳切、不得换场景、不得换装；人物/商品替换仍以替换图为准。';
        }
        if (parallel) {
          const roleIndex = refs.role ? finalImages.indexOf(refs.role) + 1 : 0;
          const prodIndex = refs.prod ? finalImages.indexOf(refs.prod) + 1
            : (env.prodUrl ? finalImages.indexOf(env.prodUrl) + 1 : 0);
          locks = lock + '\n' + personLockSentence(roleIndex) + '\n' + productLockSentence(prodIndex);
        }
        prompt = locks + '\n' + prompt;
      } else {
        prompt = SCENE_LOCK_SENTENCE + '\n' + prompt;
      }
    }
    return { sec, images: finalImages, prompt, audioUrls, videoUrls, continuityUrl, continuityIndex };
  }

  /** 1:1 参考视频（@视频1）能不能发给模型（任务 2 附带发现 + N-01 第一层）：
   *  流水线以前 videoUrls 永远传 []，模型只看到首帧图。zzai 层只有
   *  content / content+images 模型能带视频（Wan 经 metadata.content
   *  实测可行，realkey-tests p6-wan-video；Seedance 同理）；MiniMax 系
   *  2026-12-09 真生成探测确认也能带视频（metadata.content 里的 video_url，
   *  fast/std 各 5 秒实测都真用视频换对靴子，见
   *  r11-boot-replace/numbering-test/minimax-probe/PROBE-RESULT.md），
   *  v7.4 起 MiniMax 线路也发视频（守门条件与 Wan 对齐：段 ≤15 秒、
   *  只收 5/10/15 秒、每段最多 1 个视频）。
   *  N-01 改成按段传片段：每段发该段的完整视频片段（env.segClipUrls[i]，
   *  prepareSegmentClips 切好并上传），不再全段共用整条原片。
   *  Seedance 2.5 edit 模式必须按段发片段：duration=-1 时输出长度 =
   *  片段长度，发整条原片会让每段都输出整条长度；没有片段就不发、
   *  不回落整条。Wan 没有片段时回落到整条原片（旧行为）。
   *  Wan/MiniMax 带视频时段长上限 15 秒（secondsMaxWithRefVideo），超长段不发
   *  （旧行为），不让校验抛错。只对 1:1（kind==='r11'，提示词引用 @视频1）发；
   *  其他 kind 的提示词不引用视频，不发。
   *  segIndex 不传时（老调用）按旧口径回落到整条原片；edit 模式不传
   *  segIndex 时不发。 */
  refVideoUrlsFor(task, env, sec, segIndex) {
    if (!task || task.kind !== 'r11' || !env) return [];
    const m = models.getModel(models.resolveModelKey(task));
    // v7.4：MiniMax 系（materials 'images'）也能带视频（zzai.buildVideoBody
    // 的 MiniMax 分支已接 metadata.content video_url，真生成验证过），
    // 不再拦在门外；守门条件与 Wan 对齐（段 ≤15 秒等，见下）。
    const videoCapable = m.materials === 'content' || m.materials === 'content+images'
      || m.key === 'minimax' || m.key === 'minimax-std';
    if (!videoCapable) return [];
    if (sec > (m.secondsMaxWithRefVideo || m.secondsMax)) return [];
    const clip = (env.segClipUrls && segIndex !== undefined && segIndex !== null)
      ? env.segClipUrls[segIndex] : null;
    if (clip) return [clip];
    if (m.editMode) return [];
    return env.refVideoUrl ? [env.refVideoUrl] : [];
  }

  /** N-01 第一层：把每段的完整视频片段切出来并上传，模型直接看该段原片
   *  视频，不再只发首帧图。片段按段边界切（sceneSplit 时是整数镜头切点
   *  累计值，否则是 segOrigStarts 的比例映射边界）。文件名带起止秒，
   *  段边界变了不会复用旧片段；已切好的片段不再重切，但每次运行都重新
   *  上传（签名 URL 约 24 小时过期）。切/传失败的段记 null，由
   *  refVideoUrlsFor 回落（Wan 回落整条原片，Seedance edit 不发视频）。
   *  返回 { segClipUrls, segClipPaths }（与 segments 等长）。 */
  async prepareSegmentClips(task, dir, base, key, duration, segments, starts) {
    const clipsDir = path.join(dir, 'segclips');
    const segClipUrls = [];
    const segClipPaths = [];
    for (let i = 0; i < segments.length; i++) {
      const start = starts ? starts[i] : 0;
      const len = segments[i];
      const clipPath = path.join(clipsDir, `seg${String(i + 1).padStart(2, '0')}_clip_${Math.round(start)}_${Math.round(start + len)}_${sourceFingerprint(task.files.video)}.mp4`);
      try {
        if (!fs.existsSync(clipPath)) {
          fs.mkdirSync(clipsDir, { recursive: true });
          await media.cutClip(task.files.video, clipPath, start, len);
        }
        segClipUrls.push(await this.uploadIfLocal(base, key, clipPath));
        segClipPaths.push(clipPath);
      } catch (e) {
        if (isAuthUploadError(e)) throw e; // 鉴权失败fail-fast
        segClipUrls.push(null);
        segClipPaths.push(fs.existsSync(clipPath) ? clipPath : null);
        this.progress(task, '准备参考图', 10, `第 ${i + 1} 段视频片段准备失败（${String((e && e.message) || e).slice(0, 60)}），该段按无片段视频生成…`);
      }
    }
    return { segClipUrls, segClipPaths };
  }

  /** ⑤ 生成一段（后段用前段末帧当首帧）。返回 { segId, outFile, cost }，
   *  cost 是该段终态 usage.amount（最终实扣，失败为 0/不计）。 */
  /** 尾帧接力：取一段的真最后一帧（PNG 无损）给下一段当首帧锚点。
   *  任务 57 的教训：这一步抛错不能崩掉整单。取不到时返回 null，
   *  下一段不用尾帧锚点继续生成（失败不阻断），只在进度里说明一句。
   *  成功时登记 task.segTailFrames[segId]，供质检连续性维度对照。 */
  async takeLastFrame(task, segsDir, segId, outFile, i, total, pct) {
    const framePath = path.join(segsDir, `${segId}_tail.png`);
    try {
      const tailPath = await media.extractTailFrame(outFile, framePath);
      task.segTailFrames = task.segTailFrames || {};
      task.segTailFrames[segId] = tailPath;
      return tailPath;
    } catch (e) {
      this.progress(task, '批量生成', pct, `第 ${i + 1}/${total} 段尾帧没取到（${String(e && e.message || e).slice(0, 60)}），下一段不用尾帧锚点继续，不影响生成…`);
      return null;
    }
  }

  async generateSegment(task, env, i, prevLastFrame) {
    const { base, key, segsDir, refs, audioUrls, segments, lines } = env;
    const modelKey = models.resolveModelKey(task);
    const model = models.getModel(modelKey);
    const sec = segments[i];
    const segId = `u${String(i + 1).padStart(2, '0')}`;
    const pctOf = () => (env.progressPct ? env.progressPct(i) : 12 + Math.round((i / segments.length) * 68));
    // 幂等台账存盘必须严格：意图/任务号没落盘就提交，崩溃后无从对账
    const save = () => {
      if (!this.store) return;
      if (this.store.saveTasksStrict) this.store.saveTasksStrict();
      else if (this.store.saveTasks) this.store.saveTasks();
    };
    task.segmentTaskIds = task.segmentTaskIds || {};
    task.segmentTaskMeta = task.segmentTaskMeta || {};
    /* 状态机 + 幂等台账（job-state.js）：提交前先落意图（submitting +
       幂等键 + 参数指纹），已有远程任务号只恢复轮询，终态失败清号后
       新尝试，提交结果未知拦截待对账——都不靠散落字段猜状态。
       指纹只用稳定参数（不含每次上传变的签名 URL/上一段末帧）。 */
    const begin = jobState.beginAttempt(task, segId, {
      provider: 'zzai', modelKey, seconds: sec, serverIdempotent: false,
      existingRemoteTaskId: task.segmentTaskIds[segId] || '',
      fingerprintPayload: {
        provider: 'zzai', modelKey, seconds: sec, quality: task.quality || '',
        ratio: task.ratio || '', line: (lines && lines[i]) || '',
        script: task.script || '', kindPrompt: (task.kindData && task.kindData.prompt) || '',
        files: task.files || {}, overrides: task.overrides || {},
        changes: task.changes || null, genMode: task.genMode || '',
      },
    }, save);
    if (begin.action === 'blocked') {
      const e = new Error('第 ' + (i + 1) + ' 段已停下防重复扣费：' + begin.reason);
      e.submitAmbiguous = !!begin.unknown;
      e.jobBlocked = true;
      throw e;
    }
    let taskId = begin.attempt.remoteTaskId || task.segmentTaskIds[segId] || null;
    if (begin.action === 'resume' && taskId) {
      task.segmentTaskIds[segId] = taskId;
      task.segmentTaskMeta[segId] = { provider: 'zzai', modelKey, seconds: sec };
      this.progress(task, '批量生成', pctOf(), `第 ${i + 1}/${segments.length} 段已有 zzai 任务号，恢复轮询不重复提交、不重复扣费…`);
    } else {
      if (begin.isNewAttempt) {
        if (task.segmentReceipts) delete task.segmentReceipts[segId];
        if (task.segmentRefChecks) delete task.segmentRefChecks[segId];
        if (task.segmentRefDropped) delete task.segmentRefDropped[segId];
      }
      this.progress(task, '批量生成', pctOf(), `第 ${i + 1}/${segments.length} 段（${sec} 秒 · ${model.name}）生成中…`);
      let images, prompt, videoUrls;
      try {
        ({ images, prompt, videoUrls } = await this.buildSegmentInputs(task, env, i, prevLastFrame));
        fs.writeFileSync(path.join(segsDir, `${segId}_prompt.txt`), prompt, 'utf8');
      } catch (e) {
        jobState.markNotSubmitted(task, segId, e, save); // 还没发请求，不算结果未知
        throw e;
      }
      let submit;
      try {
        submit = await zzai.submitVideo(base, key, {
          modelKey, prompt, imageUrls: images, videoUrls: videoUrls || [], audioUrls,
          seconds: sec, resolution: task.quality, ratio: task.ratio,
          maxCost: task.maxCost || null,
          roleImageCount: Math.min(9, ((env.refs && env.refs.roleList) || []).length, images.length),
        });
      } catch (e) {
        const cls = jobState.classifySubmitError(e);
        if (cls === 'rejected') {
          jobState.markRejected(task, segId, e, save);
          if (e.status === 402) throw new Error('余额不足（平台返回 402）：请先到 zzai.app 充值 10–20 元再重试本段，失败不扣费');
        } else {
          // 无响应/5xx：请求可能已到平台建了任务。台账落 unknown，
          // 不自动重试、手动重试也先拦截对账，绝不盲目重提重复扣费。
          jobState.markUnknown(task, segId, e, save);
          e.submitAmbiguous = true;
          e.message = String(e.message || e) + '（提交结果未知：请求可能已到 zzai 建了任务并扣费，已记入台账。先去 zzai 后台核对，确认没有后在任务详情点「已核对后台无此任务，允许重提」再重试）';
        }
        throw e;
      }
      taskId = submit.taskId;
      task.currentTaskId = taskId;
      task.segmentTaskIds[segId] = taskId;
      task.segmentTaskMeta[segId] = { provider: 'zzai', modelKey, seconds: sec };
      if (submit.receipt) {
        task.segmentReceipts = task.segmentReceipts || {};
        task.segmentReceipts[segId] = submit.receipt;
      }
      if (submit.verification) {
        task.segmentRefChecks = task.segmentRefChecks || {};
        task.segmentRefChecks[segId] = submit.verification;
        if (submit.verification.dropped && submit.verification.dropped.length) {
          task.segmentRefDropped = task.segmentRefDropped || {};
          task.segmentRefDropped[segId] = submit.verification.note;
        }
      }
      jobState.markSubmitted(task, segId, taskId, '', save); // 提交后立刻存档
      /* 回执验参考：参考被平台丢弃先存档任务号再停下，同参数不
         重复提交；改参数后指纹变化台账允许新尝试。 */
      if (task.segmentRefDropped && task.segmentRefDropped[segId]) {
        jobState.markBlocked(task, segId, task.segmentRefDropped[segId], save);
        const e = new Error('第 ' + (i + 1) + ' 段' + task.segmentRefDropped[segId]);
        e.jobBlocked = true;
        throw e;
      }
      if (submit.verification) {
        this.progress(task, '批量生成', pctOf(), `第 ${i + 1}/${segments.length} 段已提交 zzai；${submit.verification.note}…`);
      }
    }
    const outFile = path.join(segsDir, `${segId}_${String(taskId).replace(/[^0-9A-Za-z_-]/g, '')}.mp4`);
    let polled;
    try {
      polled = await zzai.pollVideo(base, key, taskId, modelKey,
        (st) => this.progress(task, '批量生成', pctOf(), `第 ${i + 1}/${segments.length} 段：平台状态 ${st}…`),
        () => this.isCancelled());
    } catch (e) {
      if (e && e.terminalFailure) {
        // 终态失败：清存档任务号+台账转 terminal_failed，点重试新尝试
        delete task.segmentTaskIds[segId]; delete task.segmentTaskMeta[segId];
        if (task.segmentReceipts) delete task.segmentReceipts[segId];
        if (task.segmentRefChecks) delete task.segmentRefChecks[segId];
        if (task.segmentRefDropped) delete task.segmentRefDropped[segId];
        if (task.currentTaskId === taskId) task.currentTaskId = '';
        jobState.markTerminalFailure(task, segId, e, save);
      } else {
        jobState.markPolling(task, segId, save);
      }
      throw e; // 超时/网络/取消：保留任务号，恢复轮询
    }
    // 下载失败保留任务号：重试只重新轮询+下载，不重新生成不重复扣
    jobState.markDownloading(task, segId, save);
    const dlInfo = {};
    await zzai.downloadFile(polled.url, outFile,
      { downloadInfo: dlInfo, expectedDuration: sec });
    recordSegmentDownload(task, segId, dlInfo);
    if (!fs.existsSync(outFile) || fs.statSync(outFile).size <= 0) {
      try { fs.unlinkSync(outFile); } catch { /* ignore */ }
      throw new Error('第 ' + (i + 1) + ' 段成片下载下来是空文件，任务号已保留，点重试只重新下载、不重新生成');
    }
    task.segmentFiles = task.segmentFiles || {};
    task.segmentFiles[segId] = outFile;
    jobState.markSucceeded(task, segId, polled.cost, save);
    return { segId, outFile, cost: polled.cost !== null && polled.cost !== undefined ? Number(polled.cost) : null };
  }

  /** v7.7 一起生成的一致性核对帧：每段生成完抽它的首帧存进任务目录
   *  （segments/uXX_gen_first.jpg），用户打开任务文件夹就能逐段比对
   *  人物/产品有没有漂移。只抽帧、不调接口、不花钱；抽不到不拦成片。
   *  不做自动重跑（费用敏感，未经用户确认不自动多花钱）。 */
  async snapshotSegmentFirstFrame(task, segsDir, segId, outFile) {
    const framePath = path.join(segsDir, `${segId}_gen_first.jpg`);
    try {
      await media.extractFrame(outFile, framePath, 0.05);
      task.segGenFirstFrames = task.segGenFirstFrames || {};
      task.segGenFirstFrames[segId] = framePath;
    } catch (e) { /* 核对帧抽不到不拦成片 */ }
  }

  /** v7.7 一起生成：所有段同时提交生成（并发上限 PARALLEL_CONCURRENCY，
   *  超出的排队），不依赖上一段尾帧。每段参考图与锁定句在
   *  buildSegmentInputs 里已做成逐段一致。失败口径与逐段相同：瞬时
   *  失败重试一次、确定性错误不重试；某段最终失败时等其余在跑的段
   *  跑完（已提交的段取消也退不了费），然后如实抛错指出哪几段失败，
   *  绝不静默拼接缺段成片。已成功的段写入 segmentFiles，点重试时
   *  断点续跑只补失败段、不重复计费。返回按原片顺序的 takes。 */
  async runSegmentsParallel(task, env, doneSeg, segIdOf) {
    const { segments, segsDir } = env;
    const total = segments.length;
    const takes = new Array(total).fill(null);
    const failures = [];
    let completed = 0;
    const overallPct = () => 12 + Math.round((completed / total) * 68);
    env.progressPct = overallPct;
    const pending = [];
    for (let i = 0; i < total; i++) {
      if (doneSeg(i)) {
        takes[i] = task.segmentFiles[segIdOf(i)];
        completed++;
        this.progress(task, '批量生成', overallPct(), `第 ${i + 1}/${total} 段已完成，断点续跑跳过，不重复生成、不重复计费…`);
        if (!(task.segGenFirstFrames && task.segGenFirstFrames[segIdOf(i)])) {
          await this.snapshotSegmentFirstFrame(task, segsDir, segIdOf(i), takes[i]);
        }
      } else {
        pending.push(i);
      }
    }
    task.progress = overallPct();
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        if (this.isCancelled()) return;
        const i = pending[cursor++];
        const segId = segIdOf(i);
        let gen = null, lastErr = null;
        for (let attempt = 0; attempt < SEGMENT_MAX_ATTEMPTS; attempt++) {
          try { gen = await this.generateSegment(task, env, i, null); break; }
          catch (e) {
            lastErr = e;
            if (attempt + 1 < SEGMENT_MAX_ATTEMPTS && shouldAutoRetrySegment(task, segId, e) && !this.isCancelled()) {
              const delay = backoff.backoffDelay(attempt, { baseMs: 10000, capMs: 60000, retryAfterMs: e.retryAfterMs || 0 });
              this.progress(task, '批量生成', overallPct(), `第 ${i + 1}/${total} 段遇到瞬时失败（${String((e && e.message) || e).slice(0, 50)}），${Math.round(delay / 1000)} 秒后退避重试（第 ${attempt + 1} 次，不重复提交）…`);
              await sleep(delay);
              continue;
            }
            break;
          }
        }
        completed++;
        task.progress = overallPct();
        if (!gen) {
          failures.push({ i, error: lastErr });
          this.progress(task, '批量生成', overallPct(), `第 ${i + 1}/${total} 段生成失败：${String((lastErr && lastErr.message) || lastErr).slice(0, 80)}`);
          continue;
        }
        const { outFile, cost } = gen;
        recordSegmentSpent(task, segId, cost);
        takes[i] = outFile;
        task.segmentFiles[segId] = outFile;
        this.progress(task, '批量生成', overallPct(), `第 ${i + 1}/${total} 段已完成（一起生成，已完成 ${completed}/${total} 段）…`);
        await this.snapshotSegmentFirstFrame(task, segsDir, segId, outFile);
      }
    };
    const workers = [];
    for (let w = 0; w < Math.min(PARALLEL_CONCURRENCY, pending.length); w++) workers.push(worker());
    await Promise.all(workers);
    if (this.isCancelled()) throw new Error('已取消');
    if (failures.length) {
      failures.sort((a, b) => a.i - b.i);
      const list = failures.map((f) => '第 ' + (f.i + 1) + ' 段（' + String((f.error && f.error.message) || f.error).slice(0, 80) + '）').join('、');
      throw new Error('一起生成有 ' + failures.length + ' 段失败：' + list + '。已成功的段已保存，点重试只补失败段、不重复计费。');
    }
    return takes;
  }


  /** ⑦⑧ 裁切 + 装配。takes 按段顺序，targetDuration = 原片时长（秒）。
   *  MiniMax 分段只能是 5/10/15 秒，末段补齐后生成总长可能比原片多不到 5 秒：
   *  装配后成品如果比原片长，就把尾部多余部分剪掉（media.trimToDuration），
   *  让成品总时长等于原片时长；短了不补（静音裁切吃掉的部分不拉长）。
   *  返回 { finalPath, duration, trimmed, cutSec } */
  /** 1:1开关真处理：字幕/水印去除走本机逐帧补画；音色+音乐保持回贴原声。
   * 音色自动匹配/去音乐靠模型生成（提示词+参考音频），本机不做假分离。 */
  async postProcessSwitches(task, finalPath) {
    const set = (task.kindData && task.kindData.r11Set) || null;
    if (!set || task.kind !== 'r11') {
      media.applyPostProcessState(task, { rawSaved: task.rawSaved !== false, skipped: true, reason: 'no-r11-switches' });
      return finalPath;
    }
    // v7.15.21 无损拉片：字幕/水印开关是生成提示词指令（原站默认AI去除），
    // 本机后处理不再自动跑；仅用户手动触发（manualPostProcess）才处理并另存。
    if (!task.manualPostProcess) {
      const st = media.applyPostProcessState(task, { rawSaved: true, skipped: true, reason: 'not-triggered' });
      task.switchPostProcessed = { subtitle: set.subtitle, watermark: set.watermark, voice: set.voice, bgm: set.bgm,
        rawSaved: st.rawSaved, postProcessed: false, skipped: true,
        note: '拉片无损直存平台原片（rawSaved 合法完成）；字幕/水印为生成时AI去除指令，本机后处理 skipped，未复制原文件冒充后处理完成' };
      return finalPath;
    }
    const modes = [];
    if (set.subtitle === 'remove') modes.push('subtitle');
    if (set.watermark === 'remove') modes.push('watermark');
    const wantOrigAudio = set.voice === 'keep' && set.bgm === 'keep' && task.files && task.files.video;
    if (!modes.length && !wantOrigAudio) {
      media.applyPostProcessState(task, { rawSaved: true, skipped: true, reason: 'nothing-to-process' });
      return finalPath; // 无后处理：原文件真无损，不复制不检测、不冒充 postProcessed
    }
    /* 手动后处理另存：处理件写 -postprocessed 文件，平台原片直存件
       原样保留；跳过/QC回滚删处理件、回直存件，状态 skipped。 */
    const postPath = finalPath.replace(/\.mp4$/i, '') + '-postprocessed.mp4';
    let cur = postPath;
    const notes = [];
    let modified = false;
    const prePost = finalPath;
    try { await fs.promises.copyFile(finalPath, postPath); } catch {}
    const swapIn = async (fn, suffix, label) => {
      const out = cur.replace(/\.mp4$/i, '') + suffix + '.mp4';
      try { fs.unlinkSync(out); } catch {} // 清残留，防把旧文件当本次输出换入
      try {
        const r = await fn(out);
        if (r && r.skipped) {
          notes.push(label + (r.reason === 'no-detector'
            ? '未处理（本机无文字检测/修复引擎），已保留原画质不重编码'
            : '未检测到，已保留原画质不重编码'));
          try { fs.unlinkSync(out); } catch {}
        } else if (fs.existsSync(out) && fs.statSync(out).size > 0) {
          try { fs.unlinkSync(cur); } catch {}
          fs.renameSync(out, cur);
          modified = true;
          if (r && r.engine) notes.push(label + '引擎 ' + r.engine + '（一次编码 crf14）');
        } else notes.push(label + '未处理（无输出）');
      } catch (e) {
        notes.push(label + '后处理失败已保留成片：' + String(e.message || e).slice(0, 80));
        try { fs.unlinkSync(out); } catch {}
      }
    };
    if (modes.length) {
      const label = modes.length > 1 ? '去字幕+去水印' : (modes[0] === 'subtitle' ? '去字幕' : '去水印');
      this.progress(task, label, 95, '本机检测文字区域，检测到才修复（双开关合并一次编码）…');
      // 双开关一次 removeTextInpaintMulti：旧版去字幕、去水印各整片重编
      // 一次（默认双开=两次编码），是官网清晰、客户端糊的主因。
      await swapIn((out) => media.removeTextInpaintMulti(cur, out, { modes }), '-notext', label);
    }
    if (wantOrigAudio) {
      this.progress(task, '回贴原声', 97, '音色与背景音乐保持：回贴原片音轨（画面 copy 不重编码）…');
      await swapIn((out) => media.muxOriginalAudio(cur, task.files.video, out), '-origaudio', '回贴原声');
    }
    let qcBad = false;
    if (modified && fs.existsSync(prePost)) {
      try {
        const qc = await qualityCheck.compareAligned(prePost, cur); // 对齐全帧+时长/帧数门
        task.qualityCheck = qc; notes.push(qc.note);
        if (qc.level === 'bad') qcBad = true;
      } catch {}
    } else if (!modified) {
      notes.push('后处理未改动文件，保留官网原画质');
    }
    const done = modified && !qcBad;
    if (!done) { try { fs.unlinkSync(postPath); } catch {} }
    const st = media.applyPostProcessState(task, done
      ? { rawSaved: true, postProcessed: true, skipped: false, reason: 'manual-post-processed' }
      : { rawSaved: true, skipped: true, reason: qcBad ? 'qc-rollback' : 'skipped-no-change' });
    if (done) task.postProcessedPath = postPath;
    task.switchPostProcessed = { subtitle: set.subtitle, watermark: set.watermark, voice: set.voice, bgm: set.bgm,
      rawSaved: st.rawSaved, postProcessed: st.postProcessed, skipped: st.skipped,
      note: [(set.bgm === 'remove' ? '去背景音乐靠模型生成，本机无音源分离' : ''), ...notes].filter(Boolean).join('；') };
    return done ? postPath : finalPath;
  }
  async trimAndAssemble(task, takes, qcDir, targetDuration) {
    jobState.assertNoUnknownForAssemble(task); // B1 结果未知不拼接
    // 成片文件夹：不存在就创建，不可写就回落到默认文件夹，成片不丢
    const chk = this.store.ensureOutputDir ? this.store.ensureOutputDir() : { ok: true, dir: this.store.outputDir, fellBack: false };
    if (!chk.ok) throw new Error('成片文件夹不可用（' + (chk.error || '不可写') + '）：请在配置弹窗点「换成品文件夹」重新选一个能写入的文件夹再生成');
    const outDir = chk.dir;
    const fellBack = !!chk.fellBack;
    const isR11 = task.kind === 'r11'; // v7.15.21 1:1复刻线无损：不裁头尾/不变速/不重编码
    this.progress(task, isR11 ? '无损拉片' : '能量谷裁切', 84, isR11
      ? '1:1复刻无损直存平台原片，不裁头尾、不重编码…'
      : '按 -28dBFS 能量谷分析静音头尾（只分析不编码）…');
    const plans = [];
    for (let i = 0; i < takes.length; i++) {
      if (this.isCancelled()) throw new Error('已取消');
      const segId = `u${String(i + 1).padStart(2, '0')}`;
      fs.mkdirSync(path.join(qcDir, segId), { recursive: true });
      if (isR11) { plans.push(null); continue; }
      const override = task.overrides && task.overrides[segId] !== undefined ? task.overrides[segId] : null;
      plans.push(await media.planTrim(takes[i], override));
    }
    this.progress(task, '装配成片', 92, takes.length > 1
      ? '接缝 0.12 秒交叉溶解，裁切+拼接合并一次编码、保原分辨率原帧率…'
      : '单段成片：无需处理时直接保存官网原文件（真无损）…');
    const safeName = (task.name || '复刻成片').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '复刻成片';
    let finalPath = path.join(outDir, `${safeName}_${task.id.slice(-6)}.mp4`);
    // 裁切+装配+裁尾至多一次编码；单段无处理零编码复制原文件。
    // 旧链 trimTake 编码→assemble 降档编码→trimToDuration 再编码，
    // 单段 Muse Video 2.0 也被重编多次，是成片糊的主因。
    const assembled = await media.assemblePlanned(takes, plans, finalPath, { targetDuration: isR11 ? 0 : targetDuration });
    task.assembleEncodes = assembled.encodes;
    task.assembleCopiedOriginal = !!assembled.copied;
    // v7.15.21 单段零后处理逐字节SHA门：不一致回滚直拷原片
    if (takes.length === 1 && assembled.copied) {
      const crypto = require('crypto');
      const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
      try {
        task.losslessSha = sha(finalPath);
        task.losslessVerified = task.losslessSha === sha(takes[0]);
        if (!task.losslessVerified) { fs.copyFileSync(takes[0], finalPath); task.losslessSha = sha(finalPath); task.losslessVerified = true; }
      } catch { task.losslessVerified = false; }
    }
    // 成片一落盘先记 outputPath/outputDirUsed 并存档：后面 probe/后处理
    // 就算被关/崩，重启也能凭 outputPath 或 id 后缀直接认领，不再 waiting
    // 无预览无下载、点拉取又联网重装配（2026-12-19 卡死根因）。
    task.outputPath = finalPath;
    task.outputDirUsed = outDir;
    try { if (this.store.saveTasks) this.store.saveTasks(); } catch { /* 存档失败不拦成片，重启靠后缀扫描认领 */ }
    const fallbackDur = targetDuration || (Array.isArray(task.segments) ? task.segments.reduce((a, n) => a + (Number(n) || 0), 0) : 0);
    let finalInfo = (await probeVideoWithTimeout(finalPath)) || { duration: fallbackDur };
    /* M3/A2 两档质检门：单段直存 SHA+时长/帧数/码率对齐；多段
       各段原片 SHA 记录+总时长/总帧数对齐、不设码率相等硬门。
       错位/裁帧样本在此拦下不标成功（段文件保留，可重装配）。 */
    {
      const segInfos = [];
      for (const t of takes) segInfos.push((await probeVideoWithTimeout(t)) || {});
      const segShas = takes.map((t) => { try { return media.sha256File(t); } catch { return ''; } });
      task.segmentShas = segShas;
      const plannedDur = takes.map((_, i) => {
        const pl = plans && plans[i];
        return pl && pl.needsTrim ? Math.max(0.1, pl.end - pl.head) : (segInfos[i].duration || 0);
      });
      let expectedDuration = plannedDur.reduce((a, b) => a + b, 0);
      if (assembled.encodes > 0 && takes.length > 1) expectedDuration -= 0.12 * (takes.length - 1);
      if (assembled.trimmed && targetDuration) expectedDuration = Number(targetDuration);
      const fps0 = (segInfos[0] && segInfos[0].fps) || finalInfo.fps || 24;
      const expectedFrameCount = Math.round(expectedDuration * fps0);
      let gate;
      if (takes.length === 1 && assembled.copied) {
        let outSha = '';
        try { outSha = media.sha256File(finalPath); } catch { /* gate 判缺失 */ }
        gate = qualityCheck.singleSegmentGate({ ref: segInfos[0], out: finalInfo, refSha: segShas[0], outSha });
      } else if (takes.length > 1) {
        gate = qualityCheck.multiSegmentGate({
          segments: segInfos.map((info, i) => ({ ...info, sha256: segShas[i],
            duration: plannedDur[i], frameCount: Math.round(plannedDur[i] * (info.fps || fps0)) })),
          out: finalInfo, expectedDuration, expectedFrameCount,
          durationTolerance: Math.max(0.5, takes.length * 0.2),
          frameTolerance: Math.max(4, takes.length * 3),
        });
      } else {
        gate = qualityCheck.assemblyGate(segInfos[0] || {}, finalInfo,
          { expectedDuration, expectedFrameCount });
      }
      task.qualityGate = gate;
      task.assemblyGate = gate;
      if (gate.level === 'bad') {
        throw new Error(gate.note + '。段文件已保留，未标成功；请检查段文件后重新装配，不重复生成、不重复扣费');
      }
      const rawSaved = !!assembled.copied;
      media.applyPostProcessState(task, { rawSaved, skipped: true,
        reason: rawSaved ? 'raw-saved' : 'assembled-encoded' });
      task.rawOutputPath = finalPath;
    }
    const trimmed = !!assembled.trimmed, cutSec = assembled.cutSec || 0;
    if (trimmed) this.progress(task, '装配成片', 94, `生成总长多出 ${cutSec} 秒，已在同一次编码内按原片 ${Number(targetDuration).toFixed(1)} 秒裁切，成品与原片等长…`);
    finalPath = await this.postProcessSwitches(task, finalPath);
    task.outputPath = finalPath;
    /* 判官团七维质检骨架：成片后挂空报告（七维未评），逐段看片填分
       后 summarizeReport 汇总只重做坏段。已有报告且段数一致不覆盖
       已填分数。未评不伪造通过，needsRedo 仍以人工/判官结论为准。 */
    task.judgeReport = judgePanel.ensureJudgeReport(task.judgeReport, {
      taskId: task.id, segments: (task.segments && task.segments.length === takes.length) ? task.segments : takes.map(() => null),
    });
    finalInfo = (await probeVideoWithTimeout(finalPath)) || finalInfo;
    task.outputDirFellBack = fellBack;
    task.outputDirUsed = outDir;
    task.trimmedToOriginal = trimmed;
    task.trimCutSec = cutSec;
    return { finalPath, duration: finalInfo.duration, fellBack, outputDir: outDir, trimmed, cutSec };
  }

  /** 外部复刻上下文：分段/任务号/段文件口径统一。已有远程任务号或段文件时
   * 保留提交当时的分段，绝不因重启后时长口径变化把任务号对错段。 */
  externalContext(task) {
    const settings = (this.store && this.store.settings) || {};
    const modelKey = task.kind === 'swap' && !task.modelKey ? 'cangyuan-omni' : models.resolveModelKey(task);
    const model = models.getModel(modelKey);
    const provider = model.provider;
    const providerName = provider === 'manxiaobai' ? '漫小白' : provider === 'zzai' ? 'zzai' : provider === 'liangzi86318' ? '86318量子跃迁' : '沧元';
    const providerModule = provider === 'manxiaobai' ? manxiaobai : provider === 'zzai' ? zzaiCharswap : provider === 'liangzi86318' ? liangzi86318 : cangyuan;
    const providerKey = this.store && this.store.getProviderKey
      ? this.store.getProviderKey(provider, model.group)
      : (provider === 'cangyuan' && model.group === 'video' ? (settings.cangyuanVideoApiKey || settings.cangyuanApiKey || '') : '');
    task.segmentFiles = task.segmentFiles || {};
    task.segmentTaskIds = task.segmentTaskIds || {};
    task.segmentRequestIds = task.segmentRequestIds || {};
    task.segmentSpent = task.segmentSpent || {};
    const stored = Array.isArray(task.segments) && task.segments.length && task.segments.every((n) => Number(n) > 0)
      ? task.segments.map(Number) : null;
    const hasProgress = Object.values(task.segmentFiles).some(Boolean)
      || Object.values(task.segmentTaskIds).some(Boolean)
      || Object.values(task.attemptLedger || {}).some((r) => r && r.remoteTaskId);
    const duration = Number(task.effDuration || task.sourceDuration || (stored ? stored.reduce((a, b) => a + b, 0) : 0)) || 0;
    const plan = duration ? models.planExternalSegments(modelKey, duration) : null;
    const segments = (stored && hasProgress) ? stored : ((plan && plan.segmentSeconds) || stored || []);
    const dir = path.join(this.store.tasksDir, task.id);
    const segsDir = path.join(dir, 'segments');
    const qcDir = path.join(dir, 'qc');
    fs.mkdirSync(segsDir, { recursive: true });
    fs.mkdirSync(qcDir, { recursive: true });
    const segIdOf = (i) => `u${String(i + 1).padStart(2, '0')}`;
    const segCost = (i) => model.billingType === 'perSecond'
      ? Math.round(Math.max(segments[i] || 0, model.secondsMin || 1) * model.pricePerSecond * 100) / 100
      : Number(model.unitPrice || 0);
    const ctx = {
      settings, modelKey, model, provider, providerName, providerModule, providerKey,
      duration, plan, segments, dir, segsDir, qcDir, segIdOf, segCost,
      saveStrict: () => {
        if (this.store.saveTasksStrict) this.store.saveTasksStrict();
        else if (this.store.saveTasks) this.store.saveTasks();
      },
    };
    ctx.doneSeg = (i) => {
      const f = task.segmentFiles[segIdOf(i)];
      try { return !!(f && fs.existsSync(f) && fs.statSync(f).size > 0); } catch { return false; }
    };
    ctx.remoteIdOf = (i) => {
      const segId = segIdOf(i);
      const rec = task.attemptLedger && task.attemptLedger[segId];
      if (rec && rec.state === 'blocked') return '';
      return task.segmentTaskIds[segId] || (rec && rec.remoteTaskId) || '';
    };
    if (segments.length) {
      task.segments = segments;
      task.modelKey = modelKey;
      task.model = model.name;
      const planMatches = plan && plan.segmentSeconds.length === segments.length
        && plan.segmentSeconds.every((n, i) => n === segments[i]);
      const genCost = planMatches ? plan.cost
        : Math.round(segments.reduce((a, _s, i) => a + segCost(i), 0) * 100) / 100;
      /* 框架拆解费并入总价：拆解在建任务时已发生（约 ¥0.20 一次
         共用），旧版这里把 estCost 覆盖成纯生成费，总价少报。
         剩余费用闸门只算生成费（拆解费已付），见 runExternal。 */
      const kd = task.kindData || {};
      const decompExecuted = task.kind === 'frame'
        && (kd.decomposeExecuted === true || String(kd.decomposeNote || '').includes('真拆解'));
      const feeBd = tplDecompose.decomposeFeeBreakdown({
        executed: decompExecuted, copies: kd.copyTotal || kd.count || 1 });
      const frameFee = feeBd.perCopy;
      task.decomposeFeeEst = frameFee;
      task.decomposeFeeBreakdown = feeBd;
      ctx.genCost = genCost;
      task.estCost = Math.round((genCost + frameFee) * 100) / 100;
    }
    return ctx;
  }

  /** 凭已存远程任务号对账一段：完成就下载落盘，未完成只报状态。
   * 这是只读查询+下载，绝不提交新任务；参数/提示词后来改过也不拦截，
   * 因为平台上那条已经提交并可能已扣费，拉回来才是防重复扣费。 */
  async recoverExternalSegment(task, ctx, i, opts) {
    const o = opts || {};
    const segId = ctx.segIdOf(i);
    if (ctx.doneSeg(i)) return { state: 'done', i, file: task.segmentFiles[segId], already: true };
    const remoteId = ctx.remoteIdOf(i);
    if (!remoteId) return { state: 'missing', i };
    const rec = task.attemptLedger && task.attemptLedger[segId];
    if (rec && rec.state === 'blocked') return { state: 'blocked', i, error: rec.lastError || '该段已被本地拦截' };
    const safeLedger = (fn) => { try { fn(); } catch { /* 成片文件事实优先，台账异常不拦拉取 */ } };
    this.progress(task, '对账拉取', 20 + Math.round((i / Math.max(1, ctx.segments.length)) * 60),
      `第 ${i + 1}/${ctx.segments.length} 段已有${ctx.providerName}任务号，正在对账查状态（不重复提交、不重复扣费）…`);
    // 状态查询是只读 GET：硬超时放弃等待（底层请求迟到也不改状态），
    // 绝不让一次慢网络把对账/界面拖到“未响应”；任务号保留可再点拉取。
    let st = await withTimeout(
      () => ctx.providerModule.fetchSegmentStatus(ctx.providerKey, remoteId, { modelKey: ctx.modelKey, cost: ctx.segCost(i) }),
      o.statusTimeoutMs || RECONCILE_STATUS_TIMEOUT_MS,
      ctx.providerName + '对账查状态');
    if (!st.done && !st.failed && o.poll) {
      // 用户手动点拉取/开始：继续等同一条远程任务，不上传参考素材、不重提。
      // 轮询本身有总超时（平台模块内），这里再加心跳进度防“像卡死”。
      try {
        const polled = await withHeartbeat(() => ctx.providerModule.pollSegment(ctx.providerKey, remoteId,
          (status, prog) => this.progress(task, '对账拉取', 30, `第 ${i + 1}/${ctx.segments.length} 段：${ctx.providerName}状态 ${status}${prog !== undefined && prog !== null ? ' ' + prog + '%' : ''}，等同一条任务出片…`),
          () => this.isCancelled(), { modelKey: ctx.modelKey, cost: ctx.segCost(i) }),
          o.heartbeatMs || 15000,
          (sec) => this.progress(task, '对账拉取', 30, `第 ${i + 1}/${ctx.segments.length} 段：等同一条${ctx.providerName}任务出片中（已等 ${sec} 秒，未重复提交，可切到其他页面）…`));
        st = { ...st, ...polled, done: true, failed: false, status: 'completed' };
      } catch (e) {
        if (e && e.terminalFailure) st = { ...st, failed: true, status: e.statusText || 'failed', error: e.message };
        else throw e;
      }
    }
    if (st.failed) {
      const msg = st.error ? (typeof st.error === 'string' ? st.error : (st.error.message || JSON.stringify(st.error).slice(0, 200))) : '平台返回失败';
      const err = new Error(ctx.providerName + '第 ' + (i + 1) + ' 段生成失败（失败退款以平台账单为准）：' + msg);
      err.terminalFailure = true; err.taskId = remoteId; err.statusText = st.status;
      delete task.segmentTaskIds[segId];
      delete task.segmentRequestIds[segId];
      if (task.segmentReceipts) delete task.segmentReceipts[segId];
      if (task.segmentRefChecks) delete task.segmentRefChecks[segId];
      if (task.currentTaskId === remoteId) task.currentTaskId = '';
      safeLedger(() => jobState.markTerminalFailure(task, segId, err, ctx.saveStrict));
      ctx.saveStrict();
      return { state: 'failed', i, status: st.status, progress: st.progress, error: err.message, terminalError: err };
    }
    if (!st.done) {
      safeLedger(() => {
        if (rec && rec.state === 'submitting') jobState.markSubmitted(task, segId, remoteId, '', null);
        jobState.markPolling(task, segId, ctx.saveStrict);
      });
      return { state: 'pending', i, status: st.status || 'pending', progress: st.progress };
    }
    if (!st.url && !st.needsAuthDownload) {
      throw new Error(ctx.providerName + '第 ' + (i + 1) + ' 段已完成但接口没返回成片地址，任务号已保留，稍后点拉取成片再试（不重复提交）');
    }
    const outFile = path.join(ctx.segsDir, `${segId}_${String(remoteId).replace(/[^0-9A-Za-z_-]/g, '')}.mp4`);
    safeLedger(() => {
      if (rec && rec.state === 'submitting') jobState.markSubmitted(task, segId, remoteId, '', null);
      jobState.markDownloading(task, segId, ctx.saveStrict);
    });
    this.progress(task, '对账拉取', 80, `第 ${i + 1}/${ctx.segments.length} 段已完成，正在下载成片到本机…`);
    // 下载写文件不能用 race 超时放弃（后台还会继续写、重试并发写会损坏），
    // 靠下载模块自身超时 + 这里的心跳进度让界面一直有反馈。
    const dlInfo = {};
    await withHeartbeat(
      () => (st.needsAuthDownload && ctx.provider === 'manxiaobai'
        ? manxiaobai.downloadContent(ctx.providerKey, st.remoteId || remoteId, outFile, null,
            { downloadInfo: dlInfo, expectedDuration: ctx.segments[i] })
        : zzai.downloadFile(st.url, outFile,
            { downloadInfo: dlInfo, expectedDuration: ctx.segments[i] })),
      o.heartbeatMs || 10000,
      (sec) => this.progress(task, '对账拉取', 80, `第 ${i + 1}/${ctx.segments.length} 段下载成片中（已等 ${sec} 秒，未重复提交）…`));
    const info = await probeVideoWithTimeout(outFile, o.probeMs);
    if (!fs.existsSync(outFile) || fs.statSync(outFile).size <= 0 || !info || !(info.duration > 0)) {
      try { fs.unlinkSync(outFile); } catch { /* ignore */ }
      throw new Error(ctx.providerName + '第 ' + (i + 1) + ' 段成片下载下来但文件不可用，任务号已保留，点拉取成片重新下载（不重复提交）');
    }
    recordSegmentDownload(task, segId, dlInfo);
    task.segmentFiles[segId] = outFile;
    task.segmentTaskIds[segId] = remoteId;
    recordSegmentSpent(task, segId, ctx.segCost(i));
    safeLedger(() => jobState.markSucceeded(task, segId, ctx.segCost(i), ctx.saveStrict));
    ctx.saveStrict();
    return { state: 'done', i, file: outFile, status: st.status, progress: 100 };
  }

  /** 对账全部已提交段（只读+下载）。返回 pending/failed/incomplete/done，
   * 调用方据此决定等待、报错或装配；这里绝不提交缺失段。 */
  async reconcileExternalSegments(task, ctx, opts) {
    const results = [];
    for (let i = 0; i < ctx.segments.length; i++) {
      results.push(await this.recoverExternalSegment(task, ctx, i, opts || {}));
    }
    return {
      results,
      done: results.filter((r) => r.state === 'done'),
      pending: results.filter((r) => r.state === 'pending'),
      failed: results.filter((r) => r.state === 'failed'),
      missing: results.filter((r) => r.state === 'missing'),
      blocked: results.filter((r) => r.state === 'blocked'),
      allDone: ctx.segments.length > 0 && results.every((r) => r.state === 'done'),
    };
  }

  /** 本机已有成片直接认领（不联网/不重提/不重新装配），见 adoptLocalFinal。 */
  async adoptLocalFinal(task, opts) {
    const r = await adoptLocalFinal(task, this.store, opts);
    if (r) this.progress(task, '已完成', 100, `成片已在本机（${r.duration.toFixed(1)} 秒），直接认领可预览/下载：${r.finalPath}（未联网、未重复提交）`);
    return r;
  }

  async finishExternalReplication(task, ctx) {
    const ffmpegOk = await withTimeout(() => media.ffmpegExists(), 10000, '检查本机 ffmpeg').catch(() => false);
    if (!ffmpegOk) throw new Error('本机 ffmpeg 不可用：成片段已拉回本机，但无法装配，请重新下载安装客户端后再点拉取成片（不重复提交）');
    const takes = ctx.segments.map((_, i) => task.segmentFiles[ctx.segIdOf(i)]);
    const r = await this.trimAndAssemble(task, takes, ctx.qcDir, ctx.duration);
    task.outputPath = r.finalPath;
    task.finalDuration = +r.duration.toFixed(1);
    task.progress = 100;
    task.needsRedo = [];
    this.progress(task, '已完成', 100, `成片 ${r.duration.toFixed(1)} 秒，已保存到 ${r.finalPath}`);
    return { state: 'done', finalPath: r.finalPath, duration: r.duration, segments: ctx.segments, estCost: task.estCost, fellBack: r.fellBack };
  }

  /** 重启/手动对账入口：先认领本机已有成片（不联网、没 key 也行），
   *  没有才凭任务号拉已完成成片，不提交新任务。 */
  async reconcileExternalReplication(task, opts) {
    const local = await this.adoptLocalFinal(task, opts);
    if (local) return local;
    const ctx = this.externalContext(task);
    if (!ctx.providerKey) return { state: 'no-key', error: '还没有配置' + ctx.providerName + ctx.model.groupLabel + ' key，无法凭任务号对账拉取' };
    if (!ctx.segments.length) return { state: 'incomplete', error: '读不到原任务分段，无法对账拉取' };
    const rec = await this.reconcileExternalSegments(task, ctx, { poll: false, ...(opts || {}) });
    if (rec.failed.length) return { state: 'failed', ...rec, error: rec.failed.map((r) => r.error).join('；') };
    if (rec.blocked.length) return { state: 'blocked', ...rec, error: rec.blocked.map((r) => r.error).join('；') };
    if (rec.missing.length) return { state: 'incomplete', ...rec, error: '还有 ' + rec.missing.length + ' 段没有平台任务号，对账不会自动提交' };
    if (rec.pending.length) return { state: 'pending', ...rec };
    if (rec.allDone) return this.finishExternalReplication(task, ctx);
    return { state: 'incomplete', ...rec, error: '对账未拉齐成片' };
  }

  /** 外部复刻主力线：沧元 omni/Mini、漫小白 Mini（旧 HappyWan 兼容）。
   * 按模型段长自动分段并行提交再拼接；参考素材须公网 URL，本地文件先经
   * zzai 上传换 URL，所以同时需要对应平台分组 key（生成）和 zzai key（上传）。
   * 每段平台任务号/漫小白 request_id 存档，轮询超时/中断后恢复，不重复提交。 */
  async runExternalReplication(task, opts) {
    // 本机成片优先：输出目录已有 *_<id后6位>.mp4 直接认领，不联网不重提
    const local = await this.adoptLocalFinal(task, opts);
    if (local) return local;
    const ctx = this.externalContext(task);
    const { settings, modelKey, model, provider, providerName, providerModule, providerKey, segments, segsDir, qcDir, segIdOf } = ctx;
    const doneSeg = ctx.doneSeg;
    if (!providerKey) throw new Error('还没有配置' + providerName + model.groupLabel + ' key：请点顶栏 API 弹窗，在「' + providerName + '」一栏粘贴对应分组的 sk- key');
    if (!segments.length) throw new Error('读不到原视频时长，无法分段');
    const unitText = model.billingType === 'perSecond'
      ? '¥' + model.pricePerSecond.toFixed(3) + '/秒'
      : '¥' + Number(model.unitPrice || 0).toFixed(2) + '/段';
    this.progress(task, '解析原片', 2, `${model.name} 共 ${segments.join('+')} 秒 ${segments.length} 段，预估 ¥${task.estCost.toFixed(2)}（${unitText}，提交预扣、失败退款以平台账单为准）`);
    /* 对账优先（2026-12-19 用户实测）：已有平台任务号的段先凭号查状态，
       完成直接下载、未完成等同一条，绝不先重复上传参考素材、绝不因
       参数指纹变化拦截拉取、绝不重新提交。只有真正缺任务号的段才走
       下面的上传+付费提交流程。 */
    const hasRemote = segments.some((_, i) => !doneSeg(i) && ctx.remoteIdOf(i));
    if (hasRemote) {
      const rec = await this.reconcileExternalSegments(task, ctx, { poll: false });
      if (rec.failed.length) throw rec.failed[0].terminalError || new Error(rec.failed.map((r) => r.error).join('；'));
      if (rec.blocked.length) throw new Error(rec.blocked.map((r) => r.error).join('；'));
      if (rec.allDone) return this.finishExternalReplication(task, ctx);
      if (!rec.missing.length && rec.pending.length) {
        this.progress(task, '对账拉取', 25, '平台任务还在生成，继续等同一条任务出片，不重复提交…');
        const waited = await Promise.all(rec.pending.map((r) => this.recoverExternalSegment(task, ctx, r.i, { poll: true })));
        const failed = waited.find((r) => r.state === 'failed');
        if (failed) throw failed.terminalError || new Error(failed.error);
        return this.finishExternalReplication(task, ctx);
      }
    }
    if (segments.every((_, i) => doneSeg(i))) {
      this.progress(task, '断点续跑', 84, '全部段之前都已生成，直接装配成片，不重复生成、不重复计费…');
      return this.finishExternalReplication(task, ctx);
    }
    const base = (settings.baseUrl || zzai.DEFAULT_BASE).replace(/\/$/, '');
    const zzKey = settings.apiKey || '';
    if (!zzKey) throw new Error(model.name + '需要先配置 zzai key：参考视频和替换图要先经 zzai 上传换成公网链接，平台才能读取（上传不扣生成费）');
    if (!task.confirmed) throw new Error('请先确认改动清单，确认后才能开始生成');
    if (!(await media.ffmpegExists())) throw new Error('本机 ffmpeg 不可用：客户端自带的 ffmpeg.exe 缺失，请重新下载安装客户端');
    const srcVideo = task.files && task.files.video;
    if (!srcVideo || !fs.existsSync(srcVideo)) throw new Error('原视频文件找不到了（' + (task.sourceName || '未知文件') + '），请重新上传');
    const info = await media.probeVideo(srcVideo);
    const sourceDuration = info.duration || task.sourceDuration || ctx.duration;
    const duration = task.effDuration || task.sourceDuration || sourceDuration;
    ctx.duration = duration;
    this.progress(task, '准备参考图', 6, '上传参考图与参考视频换公网链接（经 zzai 上传，不扣生成费）…');
    const prodPaths = [...((Array.isArray(task.files.refProdList) && task.files.refProdList.length) ? task.files.refProdList : (task.files.refProd ? [task.files.refProd] : [])),
      ...((Array.isArray(task.files.refList)) ? task.files.refList : [])];
    const rolePaths = (Array.isArray(task.files.refRoleList) && task.files.refRoleList.length) ? task.files.refRoleList : (task.files.refRole ? [task.files.refRole] : []);
    const scenePaths = (Array.isArray(task.files.refSceneList) && task.files.refSceneList.length) ? task.files.refSceneList : (task.files.refScene ? [task.files.refScene] : []);
    const prodUrls = [], roleUrls = [], sceneUrls = [];
    for (const pth of prodPaths) { const u = await this.uploadRequired(base, zzKey, pth, '商品参考图'); if (!prodUrls.includes(u)) prodUrls.push(u); }
    for (const pth of rolePaths) { roleUrls.push(await this.uploadRequired(base, zzKey, pth, '角色参考图')); }
    for (const pth of scenePaths) { sceneUrls.push(await this.uploadRequired(base, zzKey, pth, '场景参考图')); }
    const sceneUrl = sceneUrls[0] || null;
    // 角色替换极速版只带 1 张人物图（只换人不换产品），商品/场景图不带、明示
    const imageUrls = model.charswap ? roleUrls.slice(0, 1) : orderRefImages(prodUrls, roleUrls, sceneUrls, model.maxImages || 9);
    for (const u of imageUrls) await this.verifyMaterialUrl(u, '参考图');
    let audioUrls = [];
    if (task.files.voice) {
      audioUrls = [await this.uploadRequired(base, zzKey, task.files.voice, '参考音频')];
      await this.verifyMaterialUrl(audioUrls[0], '参考音频');
    }
    const hasProduct = prodUrls.length > 0, hasPerson = roleUrls.length > 0;
    /* 超限截断明示：参考图总数超过线路上限时 orderRefImages 会按
       商品→角色→场景截取，绝不静默丢图；截了多少写进进度与任务记录。 */
    const totalRefImgs = prodUrls.length + roleUrls.length + sceneUrls.length;
    const imgCap = model.maxImages || 9;
    const truncNotes = [];
    if (totalRefImgs > imgCap) truncNotes.push('参考图传了 ' + totalRefImgs + ' 张、' + model.name + '最多带 ' + imgCap + ' 张，已按商品→角色→场景顺序截取前 ' + imageUrls.length + ' 张，超出 ' + (totalRefImgs - imageUrls.length) + ' 张不带');
    const audioCap = (model.maxAudios === null || model.maxAudios === undefined) ? 3 : model.maxAudios;
    if (audioUrls.length > audioCap) {
      truncNotes.push('参考音频传了 ' + audioUrls.length + ' 条、' + model.name + '最多带 ' + audioCap + ' 条，超出部分不带');
      audioUrls = audioUrls.slice(0, audioCap);
    }
    if (truncNotes.length) {
      task.refTruncationNote = truncNotes.join('；');
      this.progress(task, '准备参考图', 8, '参考素材超限截断：' + task.refTruncationNote + '…');
    }
    if (imageUrls.length) this.progress(task, '准备参考图', 8, `已带 ${imageUrls.length} 张参考图（商品 ${prodUrls.length} 张 + 角色 ${roleUrls.length} 张 + 场景 ${sceneUrls.length} 张），商品图在前、角色图在后…`);
    if (task.kind === 'swap' && !hasPerson) throw new Error('角色替换必须上传人物图片，已停下（未提交、未扣费）');
    // 每段参考视频片段；框架复刻压缩时长时按原片比例映射并变速到段长
    const starts = []; { let acc = 0; for (const sec of segments) { starts.push(acc); acc += sec; } }
    const ratio = sourceDuration && duration ? sourceDuration / duration : 1;
    const clipUrls = [];
    for (let i = 0; i < segments.length; i++) {
      if (doneSeg(i) || ctx.remoteIdOf(i)) { clipUrls.push(null); continue; } // 已提交段不重复上传参考视频
      if (segments.length === 1 && Math.abs(ratio - 1) < 0.01) {
        clipUrls.push(await this.uploadIfLocal(base, zzKey, srcVideo));
      } else {
        const clipPath = path.join(segsDir, `ext_clip_${i + 1}_${starts[i]}_${segments[i]}_${sourceFingerprint(srcVideo)}.mp4`);
        if (!fs.existsSync(clipPath)) {
          if (Math.abs(ratio - 1) < 0.01) await media.cutClip(srcVideo, clipPath, starts[i], segments[i]);
          else await media.speedClip(srcVideo, clipPath, starts[i] * ratio, segments[i] * ratio, segments[i]);
        }
        clipUrls.push(await this.uploadIfLocal(base, zzKey, clipPath));
      }
      if (!clipUrls[i]) throw new Error('参考视频文件找不到或上传未返回链接，已停下（未提交、未扣费），请确认原片文件还在后重试');
      await this.verifyMaterialUrl(clipUrls[i], '第 ' + (i + 1) + ' 段参考视频');
    }
    const hard = model.charswap ? '' : cangyuan.hardCommandPrompt({ hasProduct, hasPerson });
    const basePrompt = (task.kindData && task.kindData.prompt) || task.script
      || (task.kind === 'swap' ? '仅替换视频中的主体人物，严格保持原视频的动作姿态、表情、光线和背景环境完全不变' : '');
    if (!model.charswap && !String(basePrompt || '').trim()) {
      throw new Error('生成提示词为空，已停下未提交、未扣费。请先填写脚本/替换说明再生成');
    }
    const prompt = hard ? basePrompt + '\n' + hard : basePrompt;
    const resolution = models.resolutionFor(modelKey, task.quality || '720p');
    {
      const warns = [];
      if (String(resolution).toLowerCase().includes('720') && info.height > 720) {
        warns.push('本线路输出 720P，原片 ' + info.width + 'x' + info.height + ' 会降档，大字边缘会发虚');
      }
      warns.push('大字/对联/海报类产品模型逐帧重画汉字，错字漏字风险高，首段先验字再继续；台词若念旧产品名，换产品后声音字幕会对不上');
      task.replicationWarnings = warns;
      this.progress(task, '付费前校验', 10, '注意：' + warns.join('；') + '…');
    }
    const concurrency = providerModule.clampConcurrency(settings.cangyuanConcurrency);
    /* 付费前预览硬校验（dryRun）：外部线提交前同样核提示词全文/段数/
       参考素材数/费用/配额上限，超限阻断中文报错，未提交未扣费。
       参考图已按线路上限截取（截断说明进警告明示，不静默丢图）。 */
    {
      /* 剩余费用口径：已生成/已提交段已付，不重复拿全任务总价卡
         余额与配额（旧版续跑时总价>余额就误拦，或拆解费重复算）。 */
      const remainingCost = Math.round(segments.reduce((a, _s, i) =>
        a + ((!doneSeg(i) && !ctx.remoteIdOf(i)) ? ctx.segCost(i) : 0), 0) * 100) / 100;
      const spentSoFar = Math.round(Object.values(task.segmentSpent || {})
        .reduce((a, n) => a + (Number(n) || 0), 0) * 100) / 100;
      const bal = await fetchProviderBalance(this.store, provider);
      if (bal.note) this.progress(task, '付费前校验', 11, bal.note + '…');
      const pf = preflight.assertPreflight({
        modelKey, segments, provider, group: model.group, purpose: 'replication',
        resolution: task.quality || '720p', ratio: task.ratio || '9:16',
        roleImageCount: roleUrls.length, productImageCount: prodUrls.length,
        sceneImageCount: sceneUrls.length,
        r11Set: (task.kindData && task.kindData.r11Set) || undefined,
        editMode: !!((task.kindData || {}).editMode), extendMode: !!((task.kindData || {}).extendMode),
        hasChange: prodUrls.length > 0 || roleUrls.length > 0 || sceneUrls.length > 0
          || !!((task.kindData || {}).editMode || (task.kindData || {}).extendMode)
          || !!((task.kindData || {}).dialogue_new || (task.kindData || {}).dialogueNew),
        dialogue_new: (task.kindData || {}).dialogue_new,
        dialogueNew: (task.kindData || {}).dialogueNew,
        lines: (Array.isArray(task.segLines) && task.segLines.length === segments.length) ? task.segLines : [],
        prompts: segments.map((_, i) => (segments.length > 1
          ? '本段是全片第 ' + (i + 1) + '/' + segments.length + ' 段，只编辑本段参考视频。\n' + prompt
          : prompt)),
        shotCount: segments.length,
        imageCount: imageUrls.length, videoCount: 1, audioCount: audioUrls.length,
        estCost: remainingCost, totalEstCost: task.estCost,
        maxCost: task.maxCost ? Math.max(0, Math.round((task.maxCost - spentSoFar) * 100) / 100) : null,
        balance: bal.balance, requirePrompt: !model.charswap,
        genMode: task.genMode === 'parallel' ? 'parallel' : 'serial', refTruncationNote: task.refTruncationNote || '',
      });
      task.preflight = pf.preview;
      this.progress(task, '付费前校验', 11, preflight.formatPreflightSummary(pf) + '…');
    }
    const pendingCount = segments.filter((_, i) => !doneSeg(i)).length;
    const parallelMode = task.genMode === 'parallel';
    this.progress(task, '批量生成', 12, parallelMode
      ? `${providerName}一起生成：首段先单独提交验参考，确认后再并行其余段（总预估 ¥${task.estCost.toFixed(2)}，失败退款以平台账单为准）…`
      : `${providerName}逐段生成：一段出片确认后再提交下一段（总预估 ¥${task.estCost.toFixed(2)}，失败退款以平台账单为准）…`);
    const takes = new Array(segments.length).fill(null);
    let completedSegs = 0;
    const failures = [];
    const segCost = ctx.segCost;
    const saveStrict = ctx.saveStrict;
    const runOne = async (i) => {
      const segId = segIdOf(i);
      if (doneSeg(i)) { takes[i] = task.segmentFiles[segId]; completedSegs++; return; }
      const slotToken = await providerModule.acquireSlot(concurrency, () => this.isCancelled());
      try {
        if (ctx.remoteIdOf(i)) {
          // 混合段：这一段已提交，只对账拉取；不走指纹/上传/提交分支。
          const recovered = await this.recoverExternalSegment(task, ctx, i, { poll: true });
          if (recovered.state === 'failed') throw recovered.terminalError || new Error(recovered.error);
          if (recovered.state !== 'done') throw new Error('第 ' + (i + 1) + ' 段对账未完成（' + recovered.state + '），任务号已保留');
          takes[i] = recovered.file;
        } else {
        const segPrompt = segments.length > 1
          ? '本段是全片第 ' + (i + 1) + '/' + segments.length + ' 段，只编辑本段参考视频。\n' + prompt
          : prompt;
        /* 状态机+幂等台账：提交前落意图。漫小白台账键直接当 request_id
           （服务端幂等，同键重发不新建任务）；沧元未核实服务端幂等，
           结果未知拦截对账。指纹用稳定参数（本地路径/提示词），不用
           每次上传都变的签名 URL。 */
        const begin = jobState.beginAttempt(task, segId, {
          provider, modelKey, seconds: segments[i],
          serverIdempotent: provider === 'manxiaobai',
          existingRemoteTaskId: task.segmentTaskIds[segId] || '',
          existingRequestId: task.segmentRequestIds[segId] || '',
          fingerprintPayload: {
            provider, modelKey, modelId: model.modelId, seconds: segments[i],
            resolution, ratio: task.ratio || '9:16', prompt: segPrompt,
            srcVideo, segStart: starts[i], prodPaths, rolePaths, scenePaths,
            voice: (task.files && task.files.voice) || '',
          },
        }, saveStrict);
        if (begin.action === 'blocked') {
          const e = new Error('第 ' + (i + 1) + ' 段已停下防重复扣费：' + begin.reason);
          e.submitAmbiguous = !!begin.unknown;
          e.jobBlocked = true;
          throw e;
        }
        if (begin.isNewAttempt) {
          // 新尝试：清上一尝试的回执/拦截记录（台账 history 留痕）
          if (task.segmentReceipts) delete task.segmentReceipts[segId];
          if (task.segmentRefChecks) delete task.segmentRefChecks[segId];
          if (task.segmentRefDropped) delete task.segmentRefDropped[segId];
          delete task.segmentTaskIds[segId];
          delete task.segmentRequestIds[segId];
        }
        if (begin.action === 'submit') {
          try { fs.writeFileSync(path.join(segsDir, `${segId}_prompt.txt`), prompt, 'utf8'); }
          catch (e) { jobState.markNotSubmitted(task, segId, e, saveStrict); throw e; }
          const requestId = provider === 'manxiaobai' ? begin.attempt.idempotencyKey : null;
          if (requestId) { task.segmentRequestIds[segId] = requestId; saveStrict(); }
          let sub;
          try {
            sub = await providerModule.submitSegment(providerKey, {
              modelKey, modelId: model.modelId, requestId, mode: 'replication',
              prompt: segPrompt, seconds: segments[i], refVideoSeconds: segments[i],
              resolution, ratio: task.ratio || '9:16', imageUrls, videoUrls: [clipUrls[i]], audioUrls,
              roleImageCount: model.charswap ? Math.min(1, roleUrls.length) : Math.max(0, Math.min(9, roleUrls.length, imgCap - prodUrls.length)),
            });
          } catch (e) {
            const cls = jobState.classifySubmitError(e);
            if (cls === 'rejected') {
              jobState.markRejected(task, segId, e, saveStrict);
              delete task.segmentRequestIds[segId];
            } else {
              jobState.markUnknown(task, segId, e, saveStrict);
              e.submitAmbiguous = true;
              if (provider !== 'manxiaobai') {
                e.message = String(e.message || e) + '（提交结果未知：请求可能已到' + providerName + '建了任务并扣费，已记入台账。先去' + providerName + '后台核对，确认没有后在任务详情点「已核对后台无此任务，允许重提」再重试）';
              }
            }
            throw e;
          }
          task.segmentTaskIds[segId] = sub.taskId;
          if (sub.requestId) task.segmentRequestIds[segId] = sub.requestId;
          if (sub.receipt) {
            task.segmentReceipts = task.segmentReceipts || {};
            task.segmentReceipts[segId] = sub.receipt;
          }
          if (sub.verification) {
            task.segmentRefChecks = task.segmentRefChecks || {};
            task.segmentRefChecks[segId] = sub.verification;
            if (sub.verification.dropped && sub.verification.dropped.length) {
              task.segmentRefDropped = task.segmentRefDropped || {};
              task.segmentRefDropped[segId] = sub.verification.note;
            }
          }
          task.currentTaskId = sub.taskId;
          jobState.markSubmitted(task, segId, sub.taskId, sub.requestId || requestId || '', saveStrict);
          // 回执验参考：参考被丢弃先存档任务号再停下，同参数不重复提交；
          // 改参数后指纹变化，台账允许新尝试（blocked → 新键重提）
          if (task.segmentRefDropped && task.segmentRefDropped[segId]) {
            jobState.markBlocked(task, segId, task.segmentRefDropped[segId], saveStrict);
            throw new Error('第 ' + (i + 1) + ' 段' + task.segmentRefDropped[segId]);
          }
          this.progress(task, '批量生成', 12 + Math.round((completedSegs / segments.length) * 68), `第 ${i + 1}/${segments.length} 段已提交${providerName}（预估 ¥${segCost(i).toFixed(2)}）${sub.verification ? '；' + sub.verification.note : ''}，生成中…`);
        } else {
          task.segmentTaskIds[segId] = begin.attempt.remoteTaskId;
          this.progress(task, '批量生成', 12 + Math.round((completedSegs / segments.length) * 68), `第 ${i + 1}/${segments.length} 段已有${providerName}任务号，恢复轮询不重复提交…`);
        }
        const taskId = task.segmentTaskIds[segId];
        let result;
        try {
          result = await providerModule.pollSegment(providerKey, taskId,
            (st, prog) => this.progress(task, '批量生成', 12 + Math.round((completedSegs / segments.length) * 68), `第 ${i + 1}/${segments.length} 段：${providerName}状态 ${st}${prog !== undefined && prog !== null ? ' ' + prog + '%' : ''}…`),
            () => this.isCancelled(), { modelKey, cost: segCost(i) });
        } catch (e) {
          if (!(e && e.terminalFailure)) jobState.markPolling(task, segId, saveStrict);
          throw e;
        }
        const outFile = path.join(segsDir, `${segId}_${String(taskId).replace(/[^0-9A-Za-z_-]/g, '')}.mp4`);
        jobState.markDownloading(task, segId, saveStrict);
        const dlInfo = {};
        if (result.needsAuthDownload && provider === 'manxiaobai') {
          await manxiaobai.downloadContent(providerKey, result.remoteId || taskId, outFile, null,
            { downloadInfo: dlInfo, expectedDuration: segments[i] });
        } else if (result.url) {
          await zzai.downloadFile(result.url, outFile,
            { downloadInfo: dlInfo, expectedDuration: segments[i] });
        } else {
          throw new Error(providerName + '任务已完成但没返回成片地址');
        }
        const probeInfo = await probeVideoWithTimeout(outFile);
        if (!fs.existsSync(outFile) || fs.statSync(outFile).size <= 0 || !probeInfo || !(probeInfo.duration > 0)) {
          try { fs.unlinkSync(outFile); } catch { /* ignore */ }
          throw new Error(providerName + '第 ' + (i + 1) + ' 段成片下载下来但文件不可用，任务号已保留，点重试只重新下载、不重新生成');
        }
        recordSegmentDownload(task, segId, dlInfo);
        task.segmentFiles[segId] = outFile;
        recordSegmentSpent(task, segId, segCost(i));
        jobState.markSucceeded(task, segId, segCost(i), saveStrict);
        takes[i] = outFile;
        }
      } catch (e) {
        if (e && e.terminalFailure) {
          /* 终态失败段：清任务号+request_id+回执，台账转 terminal_failed，
             点重试新尝试新幂等键重新提交；超时/网络/下载失败保留存档
             恢复轮询防重复扣。 */
          delete task.segmentTaskIds[segId];
          delete task.segmentRequestIds[segId];
          if (task.segmentReceipts) delete task.segmentReceipts[segId];
          if (task.segmentRefChecks) delete task.segmentRefChecks[segId];
          if (task.currentTaskId && e.taskId && task.currentTaskId === e.taskId) task.currentTaskId = '';
          jobState.markTerminalFailure(task, segId, e, saveStrict);
        }
        throw e;
      } finally {
        providerModule.releaseSlot(slotToken);
      }
      completedSegs++;
      this.progress(task, '批量生成', 12 + Math.round((completedSegs / segments.length) * 68), `第 ${i + 1}/${segments.length} 段已完成（${completedSegs}/${segments.length}）…`);
    };
    /* 费用闸门（2026-12-20 对联第二段整段变面霜）：多段外部线先单独
       跑首个未完成段。回执未确认参考被接收时暂停后续段，段成片已
       保存，用户逐段对比原片确认后再点重试继续（已完成段不重提、
       不重复扣费）；逐段模式严格串行，任一段失败不提交后续段；
       一起生成模式首段过闸后其余段才并行。 */
    const pendingIdx = segments.map((_, i) => i).filter((i) => !doneSeg(i));
    const unconfirmedOf = (i) => {
      const chk = task.segmentRefChecks && task.segmentRefChecks[segIdOf(i)];
      return !!(chk && Array.isArray(chk.unconfirmed) && chk.unconfirmed.length);
    };
    const gatePause = (i) => new Error('第 ' + (i + 1) + '/' + segments.length
      + ' 段已出片保存，但回执未确认参考素材被' + providerName
      + '接收，已暂停后续段防整条烧钱。请先逐段对比原片确认人物/产品/场景对不对，对了再点重试继续剩余段（已完成段不重复提交、不重复扣费）；不对就停下换线，不要整条重跑。');
    if (pendingIdx.length > 1) {
      const first = pendingIdx[0];
      try { await runOne(first); } catch (e) { failures.push({ i: first, error: e }); }
      if (!failures.length && unconfirmedOf(first)) throw gatePause(first);
      const rest = pendingIdx.slice(1);
      if (!failures.length && rest.length) {
        if (parallelMode) {
          await Promise.all(rest.map((i) => runOne(i).catch((e) => { failures.push({ i, error: e }); })));
        } else {
          for (const i of rest) {
            try { await runOne(i); } catch (e) { failures.push({ i, error: e }); break; }
            if (unconfirmedOf(i) && i !== rest[rest.length - 1]) throw gatePause(i);
          }
        }
      }
    } else {
      await Promise.all(segments.map((_, i) => runOne(i).catch((e) => { failures.push({ i, error: e }); })));
    }
    if (this.isCancelled()) throw new Error('已取消');
    if (failures.length) {
      failures.sort((a, b) => a.i - b.i);
      throw new Error(providerName + '有 ' + failures.length + ' 段失败：' + failures.map((f) => '第 ' + (f.i + 1) + ' 段（' + String((f.error && f.error.message) || f.error).slice(0, 260) + '）').join('、') + '。已成功的段已保存，点重试只补失败段。');
    }
    return this.finishExternalReplication(task, ctx);
  }
  async runCangyuan(task) { return this.runExternalReplication(task); }

  async run(task, opts) {
    // 本机成片优先（zzai 线同理）：已有成片直接认领，不要求 key/确认、不重提
    const local = await this.adoptLocalFinal(task, opts);
    if (local) return local;
    // 外部复刻主力线走专用路径（自己的分组 key/接口/分段/轮询）
    if (models.isExternalModel(models.resolveModelKey(task)) || task.kind === 'swap') {
      return this.runExternalReplication(task, opts);
    }
    const settings = this.store.settings;
    const base = (settings.baseUrl || zzai.DEFAULT_BASE).replace(/\/$/, '');
    const key = settings.apiKey || '';
    if (!key || !key.startsWith('sk-')) {
      throw new Error('还没有配置 API key：请先点顶栏「zzai API」登录，粘贴 sk- 开头的 key');
    }
    if (!task.confirmed) {
      throw new Error('请先确认改动清单（场景文字 / 产品 / 人物 / 构图 / 字幕 / 新增元素），确认后才能开始生成');
    }
    if (!(await media.ffmpegExists())) {
      throw new Error('本机 ffmpeg 不可用：客户端自带的 ffmpeg.exe 缺失，请重新下载安装客户端');
    }
    const dir = path.join(this.store.tasksDir, task.id);
    const segsDir = path.join(dir, 'segments');
    const qcDir = path.join(dir, 'qc');
    fs.mkdirSync(segsDir, { recursive: true });
    fs.mkdirSync(qcDir, { recursive: true });

    const srcVideo = task.files.video;
    if (!srcVideo || !fs.existsSync(srcVideo)) throw new Error('原视频文件找不到了（' + (task.sourceName || '未知文件') + '），请重新上传');
    const info = await media.probeVideo(srcVideo);
    const duration = task.sourceDuration || info.duration;
    // 框架复刻：超过 30 秒按比例压缩到 30 秒（task.effDuration），计费与成片
    // 都按压缩后的时长；参考帧仍按原片时间轴比例映射（prepareSegmentRefs）。
    const billDuration = task.effDuration || duration;
    const isLong = task.mode === 'long';
    // 模型：新任务默认 Wan 3.0（1:1 复刻首选）；老任务没有 modelKey 时按显示名映射回 MiniMax
    const modelKey = models.resolveModelKey(task);
    const model = models.getModel(modelKey);
    task.modelKey = modelKey;
    task.model = model.name;
    let segments = task.segments || (isLong ? planLongSegments(duration, task.segLen || 15, modelKey) : planSegments(duration, modelKey));
    if (!segments) throw new Error('读不到原视频时长，无法分段');
    // N-01：1:1 任务改成按镜头切点切分（能带视频参考的模型才切：Wan /
    // Seedance；MiniMax 只收 5/10/15 秒、按镜头切没有意义（planSegmentsForVideo
    // 会回落均匀切），且 MiniMax 每段视频片段在 prepareSegmentClips 里另切，
    // 这里不切场景）。
    // 检测不到切点/检测失败时 planSegmentsForVideo 自动回落到原分段，
    // 不拦生成。切点取整到秒，每段不超过该模型带参考视频的上限
    // （Wan 15 秒、Seedance 2.5 edit 30 秒；长视频模式再受 segLen 限）。
    // 注意：这里会覆盖建任务时按时间均匀切的 task.segments，segLines
    // 长度对不上时下面按新分段重切（用户逐段改过的台词以新分段为准重切）。
    let scenePlan = null;
    let segStarts = segOrigStarts(duration, segments);
    if (task.kind === 'r11') {
      const m0 = models.getModel(modelKey);
      const videoCapable = (m0.materials === 'content' || m0.materials === 'content+images');
      if (videoCapable) {
        const maxSeg = isLong && task.segLen
          ? Math.min(task.segLen, m0.secondsMaxWithRefVideo || m0.secondsMax)
          : (m0.secondsMaxWithRefVideo || m0.secondsMax);
        scenePlan = await planSegmentsForVideo(srcVideo, duration, modelKey, { long: isLong, segLen: task.segLen, maxSeg });
        if (scenePlan.sceneSplit) {
          segments = scenePlan.segments;
          segStarts = scenePlan.starts;
          task.sceneSplit = true;
          task.sceneCuts = scenePlan.cuts;
          task.sceneThreshold = scenePlan.threshold;
        }
      }
    }
    // 每段台词：优先用建任务/编辑时逐段改好的 segLines；没有就按模式自动切分
    // （长视频按时长占比 + 标点吸附，短视频按 5.5 字/秒）。留空的段 = 用原片该段台词逐字复刻。
    const lines = (task.segLines && task.segLines.length === segments.length)
      ? task.segLines.slice()
      : (isLong ? splitScriptLong(task.script, segments, duration) : splitScript(task.script, segments));
    task.segLines = lines;
    // 费用预估：MiniMax 有固定单价可直接算（按实际提交段总长 × 费率，
    // 即 segSum(segments)，不是原片精确时长：16.4 秒原片实际提交 17 秒，
    // MiniMax 是 15+5=20 秒，按原片时长算会低估实扣；和建任务时登记的
    // estCost 同一口径）；其他模型没有固定单价，建任务时 estCost 可能已
    // 由渲染层按 /estimate 登记（1:1 页提交时传的预计总价），跑到这里
    // 先调一次 /estimate 预估（不扣费），再开始生成
    const estCost = exactCost(segSum(segments), task.quality, modelKey);
    task.segments = segments;
    // v7.4：非 MiniMax 不在这里把提交时登记的预估清掉——1:1 提交时已按
    // /estimate 总价登记了 estCost（如 ¥1.82），清成 null 会让任务在生成
    // 开始的瞬间“预计费用”变空（S4 读到 null；用户在任务列表里也会看到
    // 费用消失）。运行时 /estimate 算出合计后（下面）再用更准的值覆盖；
    // 没登记过的任务这里本来就是 null，不受影响。
    task.estCost = (modelKey === 'minimax' && estCost !== null && estCost !== undefined)
      ? estCost
      : (task.estCost !== null && task.estCost !== undefined ? task.estCost : null);
    task.progress = 2;
    this.progress(task, '解析原片', 2, `原片 ${duration.toFixed(1)} 秒，用 ${model.name} 切成 ${segments.join('+')} 秒共 ${segments.length} 段${scenePlan && scenePlan.sceneSplit ? '（按镜头切点切分，阈值 ' + scenePlan.threshold + '，切点 ' + scenePlan.cuts.map((c) => c.toFixed(1)).join(' / ') + ' 秒）' : ''}${task.estCost !== null ? '，预估 ¥' + task.estCost.toFixed(2) : '，费用以预估接口为准（见下）'}${isLong ? '（长视频模式）' : ''}`);

    task.segmentFiles = task.segmentFiles || {};
    const segIdOf = (i) => `u${String(i + 1).padStart(2, '0')}`;
    // 断点续跑：已生成的段不再重跑。先判断是不是全部段都已完成，
    // 是就直接装配，连参考图上传都不用做（不用 key 也能走完这条路）。
    const doneSeg = (i) => {
      const segId = segIdOf(i);
      const f = task.segmentFiles[segId];
      try { return !!(f && fs.existsSync(f) && fs.statSync(f).size > 0); } catch { return false; }
    };
    const allDone = segments.every((_, i) => doneSeg(i));
    if (allDone) {
      this.progress(task, '断点续跑', 84, `全部 ${segments.length} 段之前都已生成，直接装配成片，不重复生成、不重复计费…`);
      const takes = segments.map((_, i) => task.segmentFiles[segIdOf(i)]);
      const { finalPath, duration: finalDuration, fellBack } = await this.trimAndAssemble(task, takes, qcDir, billDuration);
      task.outputPath = finalPath;
      task.finalDuration = +finalDuration.toFixed(1);
      task.progress = 100;
      task.needsRedo = [];
      return { finalPath, duration: finalDuration, segments, estCost, fellBack };
    }

    this.progress(task, '准备参考图', 6, '上传参考图到 zzai（有效期约 24 小时）…');
    const { refs, audioUrls } = await this.prepareRefs(task, dir, base, key, duration);
    task.refs = task.refs || { role: !!refs.role, scene: !!refs.scene, prod: !!refs.prod };
    this.progress(task, '场景锁定', 8, '按段抽原片首帧当 <Picture 1>（场景/人物/产品锁定，人物设定图只定人物、不当场景参考）…');
    const segRefs = await this.prepareSegmentRefs(task, dir, base, key, duration, segments, segStarts);
    task.segFirstFramePaths = segRefs.segFirstPaths;
    // 任务 2：1:1 参考视频（@视频1）以前从没发给模型。能带视频的模型
    // （Wan / Seedance 2.0 系 + MiniMax 系，见 refVideoUrlsFor 的守门条件）才上传，
    // 整段原片只上传一次、各段复用同一个 URL；上传失败不拦生成，按旧
    // 行为（无视频参考）继续，并在进度里如实说明。
    // N-01：整条原片现在只当回落（某段片段失败时 Wan/MiniMax 回落到它；Seedance
    // edit 没有片段就不发视频，不回落整条）。主力是下面的按段视频片段。
    let refVideoUrl = null;
    if (task.kind === 'r11') {
      const m0 = models.getModel(modelKey);
      const videoCapable = !m0.editMode && (m0.materials === 'content' || m0.materials === 'content+images' || m0.key === 'minimax' || m0.key === 'minimax-std');
      if (videoCapable) {
        try {
          refVideoUrl = await this.uploadIfLocal(base, key, task.files.video);
          // v7.4 诚实性：这里只说“已上传”，不承诺“会发给模型”——某段超
          // 15 秒上限时 refVideoUrlsFor 不发视频（见下面按段就绪后的如实提示）。
          if (refVideoUrl) this.progress(task, '准备参考图', 10, '参考视频已上传，正在按段准备视频片段…');
        } catch (e) {
          if (isAuthUploadError(e)) throw e; // 鉴权失败fail-fast,透传zzai点名,不软降级
          this.progress(task, '准备参考图', 10, '参考视频上传失败（' + String((e && e.message) || e).slice(0, 60) + '），本次按无视频参考生成…');
        }
      }
    }
    // N-01 第一层：每段的完整视频片段（能带视频参考的模型才切：Wan /
    // Seedance；MiniMax v7.4 起也切（每段 5/10/15 秒，都在 15 秒上限内）。
    // 片段先切好、上传好，后面的费用预估和逐段生成都用它。
    let segClipUrls = null;
    if (task.kind === 'r11') {
      const m0 = models.getModel(modelKey);
      const videoCapable = m0.materials === 'content' || m0.materials === 'content+images' || m0.key === 'minimax' || m0.key === 'minimax-std';
      if (videoCapable) {
        const clips = await this.prepareSegmentClips(task, dir, base, key, duration, segments, segStarts);
        segClipUrls = clips.segClipUrls;
        task.segClipPaths = clips.segClipPaths;
        const okClips = segClipUrls.filter(Boolean).length;
        if (okClips) this.progress(task, '准备参考图', 10, `每段视频片段已就绪 ${okClips}/${segments.length} 段，生成时整段发给模型…`);
        /* Seedance edit 模式没片段就不是 edit：旧版静默降级普通
           multi 照样提交扣费，提示词还引用不存在的 @视频1。 */
        if (m0.editMode && okClips < segments.length) {
          throw new Error('Seedance 2.5 edit 模式有 ' + (segments.length - okClips)
            + ' 段参考视频片段没准备好，已停下未提交、未扣费。检查网络/原视频后重试，或换 Wan 3.0 线路');
        }
        // v7.4 诚实性：如实说清哪些段真带视频、哪些段没带。某段没片段
        // 但段长 ≤15 秒时 refVideoUrlsFor 会回落到整条原片，仍算带视频；
        // 只有段长超 15 秒上限的段才真没视频（模型只看首帧图+替换图）。
        const cap = m0.secondsMaxWithRefVideo || m0.secondsMax;
        const noVideoSegs = segments.map((s, i) => (s > cap ? i + 1 : null)).filter((x) => x !== null);
        const coveredSegs = segments.length - noVideoSegs.length;
        if (noVideoSegs.length) {
          this.progress(task, '准备参考图', 10, `注意：第 ${noVideoSegs.join('、')} 段超过 ${cap} 秒（带视频参考的上限），这 ${noVideoSegs.length} 段发不出去参考视频，只按首帧图+替换图生成；其余 ${coveredSegs} 段正常带视频参考。`);
        } else if (!okClips && !refVideoUrl) {
          this.progress(task, '准备参考图', 10, '参考视频没能上传（片段与整条都失败），本次全部按无视频参考生成…');
        }
      }
    }
    const parallelMode = isParallelTask(task) && segments.length > 1;
    this.progress(task, '准备参考图', 10, parallelMode
      ? '参考图已就绪，开始一起生成（几段同时提交，每段同一套参考图 + 人物/产品锁定句）…'
      : '参考图已就绪，开始逐段生成…');

    const env = { base, key, segsDir, refs, audioUrls, segments, lines,
      segFirstUrls: segRefs.segFirstUrls, prodUrl: segRefs.prodUrl,
      productLock: segRefs.productLock, starts: segRefs.starts, refVideoUrl, segClipUrls,
      sceneSplit: !!(scenePlan && scenePlan.sceneSplit) };
    /* 每段真实输入先建好，预估与付费前校验共用同一口径（逐段模式
       第 2 段起占位尾帧模拟锚点图数）。旧版预估按段长分组取首段
       输入，同段长但图数/视频数不同的段价格被首段代表，低估。 */
    const segInputs = [];
    for (let i = 0; i < segments.length; i++) {
      const dummyTail = (!parallelMode && i > 0) ? 'https://preflight.invalid/tail-anchor.png' : null;
      segInputs.push(await this.buildSegmentInputs(task, env, i, dummyTail));
    }
    const pendingIdx = segments.map((_, i) => i)
      .filter((i) => !doneSeg(i) && !(task.segmentTaskIds && task.segmentTaskIds[segIdOf(i)]));
    let remainingCost = null;
    if (modelKey === 'minimax') {
      remainingCost = exactCost(pendingIdx.reduce((a, i) => a + segments[i], 0), task.quality, modelKey);
      if (!pendingIdx.length) remainingCost = 0;
    }
    // 非 MiniMax 模型没有固定单价：正式提交前先调一次 /estimate 预估
    // （不创建任务、不预扣、不收费），预估失败也不拦生成，只如实记录，
    // 费用以每段终态 usage.amount 实扣为准。段长不同价不同：按不同段长
    // 各估一次再按段数加总（同段长同价，只调一次），不用“首段价 × 段数”
    // 糊弄不等长的段。
    if (modelKey !== 'minimax') {
      try {
        // 按不同段长各估一次再按段数加总（同段长同价，只调一次），不用
        // “首段价 × 段数”糊弄不等长的段。每种段长用该段长第一段的真实输入
        // （本段首帧 + 本段视频片段 + 替换图 + 场景锚点）问价，和提交同口径。
        const bySig = {};
        segments.forEach((sec, idx) => {
          const inp = segInputs[idx];
          const sig = [sec, inp.images.length, (inp.videoUrls || []).length, audioUrls.length].join('|');
          (bySig[sig] = bySig[sig] || []).push(idx);
        });
        let total = 0, remaining = 0, approx = false, estOk = true, estNote = '';
        for (const idxs of Object.values(bySig)) {
          const oneInput = segInputs[idxs[0]];
          const one = await zzai.estimateVideo(base, key, {
            modelKey, prompt: oneInput.prompt, imageUrls: oneInput.images,
            // 预估要和提交同口径：带视频参考时 Wan 价翻倍，不带视频估会低估
            videoUrls: oneInput.videoUrls, audioUrls,
            seconds: segments[idxs[0]], resolution: task.quality, ratio: task.ratio,
          });
          if (one.ok && one.amount !== null && one.amount !== undefined && isFinite(Number(one.amount))) {
            total += Number(one.amount) * idxs.length;
            remaining += Number(one.amount) * idxs.filter((i) => pendingIdx.includes(i)).length;
            if (one.approximate) approx = true;
          } else { estOk = false; estNote = one.note || ''; break; }
        }
        if (estOk) {
          task.estimate = { ok: true, amount: +(total / segments.length).toFixed(4), approximate: approx };
          remainingCost = Math.round(remaining * 100) / 100;
          task.estCost = +total.toFixed(2);
          this.progress(task, '费用预估', 11, `${model.name} 预估：合计约 ¥${task.estCost.toFixed(2)}（${segments.length} 段${approx ? '，约数' : ''}），失败不扣费，成功按实际扣费结算…`);
        } else {
          task.estimate = { ok: false, note: estNote || ('以区间价为准：' + model.priceRange) };
          this.progress(task, '费用预估', 11, `${model.name} 预估接口未返回金额（${task.estimate.note}），继续生成，费用以实际扣费为准…`);
        }
      } catch (e) {
        task.estimate = { ok: false, note: '预估接口调用失败：' + (e.message || String(e)) };
        this.progress(task, '费用预估', 11, `${model.name} 预估接口调不通（${(e.message || String(e)).slice(0, 80)}），继续生成，费用以实际扣费为准…`);
      }
    }
    /* 框架拆解费并入总价展示（已在建任务时发生，剩余闸门不重复算） */
    {
      const kd = task.kindData || {};
      const decompExecuted = task.kind === 'frame'
        && (kd.decomposeExecuted === true || String(kd.decomposeNote || '').includes('真拆解'));
      const feeBd = tplDecompose.decomposeFeeBreakdown({
        executed: decompExecuted, copies: kd.copyTotal || kd.count || 1 });
      task.decomposeFeeBreakdown = feeBd;
      if (decompExecuted && task.estCost !== null && task.estCost !== undefined
        && !task.decomposeFeeEst) {
        task.decomposeFeeEst = feeBd.perCopy;
        task.estCost = Math.round((task.estCost + feeBd.perCopy) * 100) / 100;
      } else if (!decompExecuted) task.decomposeFeeEst = 0;
    }
    /* 付费前预览硬校验（dryRun）：正式提交前把每段提示词全文、镜数、
       参考图/视频/音频数、费用与配额上限核一遍，超限阻断中文报错，
       未提交未扣费。逐段模式第 2 段起用占位尾帧 URL 模拟尾帧锚点
       （https 直通不上传），预览的提示词/图片数与真提交同口径；
       一起生成不带尾帧。校验结果存 task.preflight 供核对。 */
    {
      const bal = await fetchProviderBalance(this.store, 'zzai');
      if (bal.note) this.progress(task, '付费前校验', 11, bal.note + '…');
      const spentSoFar = Math.round(Object.values(task.segmentSpent || {})
        .reduce((a, n) => a + (Number(n) || 0), 0) * 100) / 100;
      const pf = preflight.assertPreflight({
        modelKey, segments, lines, provider: 'zzai', group: model.group,
        resolution: task.quality, ratio: task.ratio,
        roleImageCount: ((refs && refs.roleList) || []).length,
        productImageCount: ((refs && refs.prodList) || []).length,
        sceneImageCount: ((refs && refs.sceneList) || []).length,
        r11Set: task.kind === 'r11' ? ((task.kindData || {}).r11Set || undefined) : undefined,
        editMode: !!((task.kindData || {}).editMode), extendMode: !!((task.kindData || {}).extendMode),
        hasChange: task.kind !== 'r11' ? undefined
          : (((refs && refs.roleList) || []).length > 0 || ((refs && refs.prodList) || []).length > 0
            || !!((task.kindData || {}).editMode || (task.kindData || {}).extendMode)
            || !!((task.kindData || {}).dialogue_new || (task.kindData || {}).dialogueNew)),
        dialogue_new: (task.kindData || {}).dialogue_new,
        dialogueNew: (task.kindData || {}).dialogueNew,
        prompts: segInputs.map((s) => s.prompt),
        shotCount: (scenePlan && scenePlan.sceneSplit && Array.isArray(scenePlan.cuts)) ? scenePlan.cuts.length + 1 : segments.length,
        countsPerSegment: segInputs.map((s) => ({
          images: s.images.length, videos: (s.videoUrls || []).length, audios: (audioUrls || []).length,
        })),
        estCost: remainingCost,
        totalEstCost: (task.estCost !== null && task.estCost !== undefined) ? task.estCost : null,
        maxCost: task.maxCost ? Math.max(0, Math.round((task.maxCost - spentSoFar) * 100) / 100) : null,
        balance: bal.balance,
        requireCostKnown: !!task.maxCost,
        refTruncationNote: task.refTruncationNote || '',
        genMode: parallelMode ? 'parallel' : 'serial',
      });
      task.preflight = pf.preview;
      this.progress(task, '付费前校验', 11, preflight.formatPreflightSummary(pf) + '…');
    }
    /* v7.7 生成方式：一起生成（parallel）几段同时提交、并发上限 4 段，
       不等上一段尾帧；逐段生成（默认）保持原有尾帧衔接顺序，行为不变。
       单段任务两种方式一样，走逐段路径。费用口径不变（段数单价相同）。 */
    let takes;
    if (parallelMode) {
      takes = await this.runSegmentsParallel(task, env, doneSeg, segIdOf);
    } else {
    takes = [];
    let prevLastFrame = null;
    for (let i = 0; i < segments.length; i++) {
      if (this.isCancelled()) throw new Error('已取消');
      const sec = segments[i];
      const segId = segIdOf(i);
      const pct = 12 + Math.round((i / segments.length) * 68);
      // 断点续跑：这段之前已生成 → 跳过生成，只复用成片，
      // 并从它身上抽末帧给下一段当衔接帧。失败/没跑过的段照常生成。
      if (doneSeg(i)) {
        const outFile = task.segmentFiles[segId];
        takes.push(outFile);
        this.progress(task, '批量生成', pct, `第 ${i + 1}/${segments.length} 段已完成，断点续跑跳过，不重复生成、不重复计费…`);
        prevLastFrame = await this.takeLastFrame(task, segsDir, segId, outFile, i, segments.length, pct);
        task.progress = pct + 2;
        continue;
      }
      /* 单段瞬时失败退避重试（指数退避+抖动，最多 2 次）：只有台账
         证明不会重复提交时才自动重试（shouldAutoRetrySegment），
         结果未知/终态/确定性错误不重试。 */
      let gen = null, lastErr = null;
      for (let attempt = 0; attempt < SEGMENT_MAX_ATTEMPTS; attempt++) {
        try { gen = await this.generateSegment(task, env, i, prevLastFrame); break; }
        catch (e) {
          lastErr = e;
          if (attempt + 1 < SEGMENT_MAX_ATTEMPTS && shouldAutoRetrySegment(task, segId, e) && !this.isCancelled()) {
            const delay = backoff.backoffDelay(attempt, { baseMs: 10000, capMs: 60000, retryAfterMs: e.retryAfterMs || 0 });
            this.progress(task, '批量生成', pct, `第 ${i + 1}/${segments.length} 段遇到瞬时失败（${String(e && e.message || e).slice(0, 50)}），${Math.round(delay / 1000)} 秒后退避重试（第 ${attempt + 1} 次，不重复提交）…`);
            await sleep(delay);
            continue;
          }
          throw e;
        }
      }
      if (!gen) throw lastErr;
      const { outFile, cost } = gen;
      recordSegmentSpent(task, segId, cost);
      takes.push(outFile);
      task.segmentFiles[segId] = outFile;
      prevLastFrame = await this.takeLastFrame(task, segsDir, segId, outFile, i, segments.length, pct);
      task.progress = pct + 2;
    }
    }

    const { finalPath, duration: finalDuration, fellBack } = await this.trimAndAssemble(task, takes, qcDir, billDuration);
    task.outputPath = finalPath;
    task.finalDuration = +finalDuration.toFixed(1);
    task.progress = 100;
    task.needsRedo = [];
    const fbNote = fellBack ? `（你选的文件夹写不进去，成片已改存到默认文件夹 ${task.outputDirUsed}）` : '';
    this.progress(task, '已完成', 100, `成片 ${finalDuration.toFixed(1)} 秒，已保存到 ${finalPath}${fbNote}`);
    return { finalPath, duration: finalDuration, segments, estCost, fellBack };
  }

}

/* v7.10 多图顺序（纯函数，单测覆盖）：替换图顺序恒为 商品图（全部）→
   角色图（全部）→ 场景图，与渲染层提示词 @图片N 编号一致；cap 为当前
   线路实际带图上限（沧元 9 全带，其他线 6，见 app.js r11ImgCap），
   超出按序截取。lists 缺失时回落单图（老任务）。 */
function orderRefImages(prodList, roleList, scene, cap) {
  const prod = (Array.isArray(prodList) && prodList.length) ? prodList.filter(Boolean) : [];
  const role = (Array.isArray(roleList) && roleList.length) ? roleList.filter(Boolean) : [];
  const scenes = Array.isArray(scene) ? scene.filter(Boolean) : (scene ? [scene] : []);
  const all = [...prod, ...role, ...scenes];
  return cap ? all.slice(0, cap) : all;
}
module.exports = { Pipeline, recordSegmentDownload, isAuthUploadError, fetchProviderBalance, sourceFingerprint, isTransientError, shouldAutoRetrySegment, recordSegmentSpent, isParallelTask, PARALLEL_CONCURRENCY, personLockSentence, productLockSentence, orderRefImages, withTimeout, withHeartbeat, probeVideoWithTimeout, findLocalFinal, adoptLocalFinal, localFinalCandidateDirs, RECONCILE_STATUS_TIMEOUT_MS, LOCAL_PROBE_TIMEOUT_MS };

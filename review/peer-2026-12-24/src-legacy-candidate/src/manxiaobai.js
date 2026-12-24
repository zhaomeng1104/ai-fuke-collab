/**
 * AI 批量复刻 — 漫小白主力线（2026-12-17 同步）
 * - Seedance 分组：seedance-2.0-mini 复刻补段，720P ¥0.096/秒（15 秒 ¥1.44）
 * - 视频分组：kling-v4.0-flash 模板主力，固定 11 秒 ¥0.08/段
 * 一把 key 只能选一个分组，客户端分别保存两把 key（见 store.js）。
 * 接口：POST /v1/videos/requests/{request_id} 提交，GET 同路径取回执/remote_id，
 * GET /v1/videos/{remote_id} 轮询，GET /v1/videos/{remote_id}/content 下载。
 * 参考素材须公网 URL，本地文件先经 zzai 上传换 URL。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const models = require('./models');
const { verifyReceipt, pickResultUrl, redactKey } = require('./cangyuan');
const backoff = require('./backoff');
const { proxyAwareFetch } = require('./net-fetch'); // 系统代理感知：境外域名直连超时修复 // 回执验参考与沧元同口径（含 media[] 提交体）

const BASE = 'https://openpix.cc';
// 备用域名：api.manxiaobai.online 实测同接口（2026-12-18 /v1/models、/api/pricing 同响应）。
// 用户本机直连 openpix.cc 出现裸 fetch failed（网络/代理/杀软拦截）时自动切备用域名重试。
const BASES = [BASE, 'https://api.manxiaobai.online'];
let preferredBase = BASE;
const POLL_TIMEOUT_MS = 150 * 60 * 1000;
const POLL_INTERVAL_MS = 10000;

function lineConfig(modelKey) {
  const m = models.getModel(modelKey);
  if (!m || m.provider !== 'manxiaobai') return null;
  return {
    modelKey: m.key, modelId: m.modelId, label: m.name, group: m.group,
    price: m.unitPrice, pricePerSecond: m.pricePerSecond || null,
    resolution: String((m.resolutions || ['720P'])[0]).toLowerCase(),
    minSeconds: m.secondsMin, maxSeconds: m.secondsMax, fixedSeconds: m.fixedSeconds || null,
    segmentSeconds: m.segmentSeconds, maxImages: m.maxImages, maxVideos: m.maxVideos, maxAudios: m.maxAudios,
    etaNote: m.key === 'manxiaobai-kling' ? '约数分钟' : '约数分钟',
  };
}
function templateLine(modelKey) {
  const line = lineConfig(modelKey);
  return line && models.modelSupportsPurpose(modelKey, 'template') ? line : null;
}
function replicationLine(modelKey) {
  const line = lineConfig(modelKey);
  return line && models.modelSupportsPurpose(modelKey, 'replication') ? line : null;
}
function planTemplateSegments(modelKey, targetSeconds) {
  return templateLine(modelKey) ? models.planExternalSegments(modelKey, targetSeconds) : null;
}
function planReplicationSegments(modelKey, durationSec) {
  return replicationLine(modelKey) ? models.planExternalSegments(modelKey, durationSec) : null;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function buildBody(opts) {
  const o = opts || {};
  const line = lineConfig(o.modelKey) || Object.values(models.MODELS).map((m) => lineConfig(m.key)).find((l) => l && l.modelId === o.modelId);
  if (!line) {
    const e = new Error('漫小白模型不对：' + (o.modelKey || o.modelId || '未指定') + '，已拦下未提交、未扣费');
    e.status = 400; e.notSubmitted = true;
    throw e;
  }
  const isTemplate = models.modelSupportsPurpose(line.modelKey, 'template');
  let prompt = String(o.prompt || '');
  if (o.segmentNote) prompt += '\n' + o.segmentNote;
  if (isTemplate) prompt += '\n画面不要烧录任何字幕、文字贴纸和水印，只保留口播声音（字幕后期再加）。产品外观、包装、标签与参考图完全一致。';
  const seconds = line.fixedSeconds || Math.min(line.maxSeconds, Math.max(line.minSeconds, Math.ceil(Number(o.seconds) || line.segmentSeconds || 15)));
  const media = [];
  /* 真机实证（2026-12-19 网关 Kling/Mini）：media[] 只认 {role,url}，
     多传 type 字段上游直接 HTTP 400 Expected a media role and URL。
     客户端此前一直带 type，模板 Kling 15 秒任务即因此被拒。禁止加 type。 */
  // 上限 0 就是 0（如 Kling 不收参考视频/音频），不能用 || 把 0 变成默认值
  const lim = (v, dflt) => (v === null || v === undefined ? dflt : v);
  for (const url of (o.videoUrls || []).filter(Boolean).slice(0, lim(line.maxVideos, 0))) {
    media.push({ role: 'reference_video', url });
  }
  for (const url of (o.imageUrls || []).filter(Boolean).slice(0, lim(line.maxImages, 9))) {
    media.push({ role: 'reference_image', url });
  }
  for (const url of (o.audioUrls || []).filter(Boolean).slice(0, lim(line.maxAudios, 3))) {
    media.push({ role: 'reference_audio', url });
  }
  const body = {
    model: line.modelId,
    prompt,
    duration: seconds,
    resolution: o.resolution || line.resolution,
    aspect_ratio: o.ratio || '9:16',
  };
  if (media.length) body.media = media;
  return body;
}

/** 超限截断明示（纯函数）：提交前算清每类参考素材传了多少、线路上限多少、
 * 实际带多少、截掉多少。以前 buildBody 静默 slice，用户传 12 张图只带 9 张
 * 还以为全带了。note 为空 = 没截断；非空时调用方必须在进度/任务里明示。 */
function referenceTruncation(opts) {
  const o = opts || {};
  const line = lineConfig(o.modelKey) || Object.values(models.MODELS).map((m) => lineConfig(m.key)).find((l) => l && l.modelId === o.modelId);
  if (!line) return null;
  const lim = (v, dflt) => (v === null || v === undefined ? dflt : v);
  const kinds = [
    ['images', '参考图', (o.imageUrls || []).filter(Boolean).length, lim(line.maxImages, 9)],
    ['videos', '参考视频', (o.videoUrls || []).filter(Boolean).length, lim(line.maxVideos, 0)],
    ['audios', '参考音频', (o.audioUrls || []).filter(Boolean).length, lim(line.maxAudios, 3)],
  ];
  const out = {}; const notes = [];
  for (const [kind, label, submitted, limit] of kinds) {
    const kept = Math.min(submitted, limit);
    out[kind] = { submitted, limit, kept, dropped: submitted - kept };
    if (submitted > limit) notes.push(label + '传了 ' + submitted + ' 个、' + line.label + '最多带 ' + limit + ' 个，已截取前 ' + kept + ' 个，超出 ' + (submitted - kept) + ' 个不带');
  }
  out.truncated = notes.length > 0;
  out.note = notes.length ? '参考素材超限截断：' + notes.join('；') : '';
  return out;
}

function netCause(e) {
  const c = e && e.cause;
  return (c && (c.code || c.message)) || (e && e.message) || String(e);
}
async function apiJsonOnce(key, base, urlPath, method, body, timeoutMs, fetchImpl) {
  const doFetch = fetchImpl || proxyAwareFetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 60000);
  try {
    const res = await doFetch(base + urlPath, {
      method: method || 'GET',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* ignore */ }
    if (!res.ok) {
      const msg = redactKey((data && ((data.error && (data.error.message || data.error.code)) || data.message)) || text.slice(0, 200), key);
      const e = new Error('漫小白接口 HTTP ' + res.status + '：' + msg);
      e.status = res.status;
      e.retryAfterMs = backoff.parseRetryAfterMs(res.headers && res.headers.get && res.headers.get('retry-after'));
      throw e;
    }
    preferredBase = base;
    return data;
  } finally { clearTimeout(timer); }
}
/** 双域名 + 网络失败重试：提交走 /v1/videos/requests/{request_id}，同一 request_id
 * 重发是取回执/恢复，不会新建第二个任务；GET 轮询/回执天然可重试。 */
async function apiJson(key, urlPath, method, body, timeoutMs, fetchImpl) {
  const bases = [preferredBase, ...BASES.filter((b) => b !== preferredBase)];
  let lastErr = null;
  for (let round = 0; round < 3; round++) {
    for (const base of bases) {
      try {
        return await apiJsonOnce(key, base, urlPath, method, body, timeoutMs, fetchImpl);
      } catch (e) {
        lastErr = e;
        // 业务错误（401/403/400 等）换域名也没用，直接抛；网络/408/429/5xx
        // 才切备用域名+退避重试（提交同 request_id 重发服务端去重，安全）
        if (!backoff.isRetryableReadError(e)) throw e;
      }
    }
    if (round < 2) {
      await sleep(backoff.backoffDelay(round, {
        baseMs: 1500, capMs: 15000, retryAfterMs: (lastErr && lastErr.retryAfterMs) || 0,
      }));
    }
  }
  const err = new Error('漫小白网络连不上（openpix.cc 和 api.manxiaobai.online 都失败：' + netCause(lastErr)
    + '）：请检查本机网络、代理或杀软拦截后点重试；提交已存档 request_id，重试恢复回执、不重复提交，扣费以平台账单为准');
  err.network = true;
  err.cause = lastErr;
  throw err;
}

function pickRemoteId(data) {
  if (!data || typeof data !== 'object') return null;
  return data.remote_id || data.remoteId || data.task_id || data.taskId
    || (data.data && (data.data.remote_id || data.data.remoteId || data.data.task_id || data.data.taskId || data.data.id))
    || null;
}
function pickRequestId(data) {
  if (!data || typeof data !== 'object') return null;
  return data.request_id || data.requestId || (data.data && (data.data.request_id || data.data.requestId)) || null;
}

/** 提交一段。requestId 由调用方预先存档，崩溃/重启后凭它取回执，不重复提交。 */
async function submitSegment(key, opts) {
  const o = opts || {};
  {
    const line = lineConfig(o.modelKey)
      || Object.values(models.MODELS).map((m) => lineConfig(m.key)).find((l) => l && l.modelId === o.modelId);
    if (line && !line.fixedSeconds && Math.ceil(Number(o.seconds) || 0) > line.maxSeconds) {
      const e = new Error(line.label + ' 单段最长 ' + line.maxSeconds + ' 秒，收到 '
        + Math.ceil(Number(o.seconds)) + ' 秒，已拦下未提交、未扣费（静默钳短会少生成）');
      e.status = 400; e.notSubmitted = true;
      throw e;
    }
  }
  const requestId = o.requestId || crypto.randomUUID();
  const body = buildBody(o);
  const post = o.postJson || ((urlPath, payload) => apiJson(key, urlPath, 'POST', payload, 120000));
  const get = o.getJson || ((urlPath) => apiJson(key, urlPath, 'GET', null, 60000));
  const data = await post('/v1/videos/requests/' + encodeURIComponent(requestId), body);
  /* 200 回执里带 error/failed 状态是明确被拒：旧版当已提交存档，
     轮询 resolve 不到 remote_id 一直等到 2.5 小时超时。 */
  const receiptError = (d) => {
    if (!d || typeof d !== 'object') return null;
    const st = String(d.status || (d.data && d.data.status) || '').toLowerCase();
    const err = d.error || (d.data && d.data.error) || null;
    if (err || ['failed', 'failure', 'rejected', 'denied', 'invalid', 'error'].includes(st)) {
      return redactKey(typeof err === 'string' ? err : ((err && (err.message || err.code)) || d.message || st || '平台拒绝提交'), key);
    }
    return null;
  };
  const postErr = receiptError(data);
  if (postErr && !pickRemoteId(data)) {
    const e = new Error('漫小白提交被拒（未建任务、未扣费）：' + postErr);
    e.status = 400;
    throw e;
  }
  let remoteId = pickRemoteId(data);
  let receipt = data;
  if (!remoteId) {
    try {
      receipt = await get('/v1/videos/requests/' + encodeURIComponent(requestId));
      remoteId = pickRemoteId(receipt);
      const getErr = receiptError(receipt);
      if (getErr && !remoteId) {
        const e = new Error('漫小白提交被拒（未建任务、未扣费）：' + getErr);
        e.status = 400;
        throw e;
      }
    } catch (e) {
      if (e && e.status === 400) throw e;
      /* 回执稍后轮询时再取，requestId 已足够恢复 */
    }
  }
  /* 回执验参考（与沧元同口径）：回执明确回显少于提交数 = 参考被丢弃，
     调用方存档任务号后停下、不冒充复刻；未回显 = 未确认、如实标注。
     超限截断一并带回，调用方明示，不静默丢素材。 */
  const truncation = referenceTruncation(o);
  let verification = verifyReceipt(body, receipt, { roleImageCount: o.roleImageCount });
  if (!verification.dropped.length && verification.unconfirmed.length && remoteId) {
    /* POST 回执没回显参考数量时再取一次 GET 回执核对：能确认/能发现
       丢弃就以它为准，取不到保持“未确认”如实标注，不冒充已接收。 */
    try {
      const receipt2 = await get('/v1/videos/requests/' + encodeURIComponent(requestId));
      const v2 = verifyReceipt(body, receipt2, { roleImageCount: o.roleImageCount });
      if (v2.verified || v2.dropped.length) { verification = v2; receipt = receipt2; }
    } catch { /* 保持未确认 */ }
  }
  verification.truncation = truncation;
  if (truncation && truncation.note) verification.note += '；' + truncation.note;
  return { taskId: remoteId || requestId, requestId, remoteId: remoteId || null, body, receipt, verification, truncation, truncationNote: truncation ? truncation.note : '' };
}

function parsePoll(data) {
  const d = (data && data.data && typeof data.data === 'object' && !Array.isArray(data.data)) ? data.data : (data || {});
  const status = String(d.status || d.state || d.task_status || (data && (data.status || data.state || data.task_status)) || '').toLowerCase();
  // 与沧元共用成片地址兼容解析（result_url/output_url/content 等嵌套字段）
  const url = pickResultUrl(data);
  let progress = d.progress !== undefined ? d.progress : (data && data.progress);
  if (progress === undefined) progress = d.percent !== undefined ? d.percent : (data && data.percent);
  const error = d.error || d.fail_reason || (data && (data.error || data.fail_reason)) || null;
  return { status, url, progress, error, remoteId: pickRemoteId(data), refundEvidence: data || null };
}
const DONE = ['completed', 'complete', 'succeeded', 'success', 'done', 'finished', 'finish'];
const FAILED = ['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired', 'generation_failed', 'rejected', 'denied', 'invalid', 'timeout', 'timed_out', 'aborted'];

async function resolveRemoteId(key, taskId, getJson) {
  if (!taskId) return null;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(taskId))) return taskId;
  const get = getJson || ((urlPath) => apiJson(key, urlPath, 'GET', null, 60000));
  const receipt = await get('/v1/videos/requests/' + encodeURIComponent(taskId));
  const remoteId = pickRemoteId(receipt);
  if (!remoteId && receipt && (receipt.error || ['failed', 'rejected', 'denied', 'invalid', 'error']
    .includes(String(receipt.status || '').toLowerCase()))) {
    const err = receipt.error;
    const e = new Error('漫小白回执显示提交被拒（未建任务）：'
      + redactKey(typeof err === 'string' ? err : ((err && (err.message || err.code)) || receipt.message || receipt.status), key));
    e.status = 400;
    throw e;
  }
  return remoteId || null;
}

/** 单次对账查询（不轮询、不提交）：凭 request_id/remote_id 查一次状态。 */
async function fetchSegmentStatus(key, taskId, opts) {
  const o = opts || {};
  const get = o.getJson || ((urlPath) => apiJson(key, urlPath, 'GET', null, 60000));
  const fetchPoll = o.fetchPoll || ((remoteId) => get('/v1/videos/' + encodeURIComponent(remoteId)));
  const remoteId = o.remoteId || await resolveRemoteId(key, taskId, get);
  if (!remoteId) return { status: 'pending', progress: null, url: null, error: null, taskId, remoteId: null, done: false, failed: false, cost: o.cost !== undefined ? o.cost : null };
  const data = await fetchPoll(remoteId);
  const p = parsePoll(data);
  const done = DONE.includes(p.status);
  return {
    ...p,
    taskId,
    remoteId: p.remoteId || remoteId,
    done,
    failed: FAILED.includes(p.status),
    needsAuthDownload: done && !p.url,
    contentUrl: preferredBase + '/v1/videos/' + encodeURIComponent(p.remoteId || remoteId) + '/content',
    cost: o.cost !== undefined ? o.cost : null,
  };
}

async function pollSegment(key, taskId, onStatus, isCancelled, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs || POLL_TIMEOUT_MS;
  const intervalMs = o.intervalMs || POLL_INTERVAL_MS;
  const get = o.getJson || ((urlPath) => apiJson(key, urlPath, 'GET', null, 60000));
  const fetchPoll = o.fetchPoll || ((remoteId) => get('/v1/videos/' + encodeURIComponent(remoteId)));
  const start = Date.now();
  let remoteId = o.remoteId || null;
  let lastStatus = '';
  let pollFailures = 0;
  for (;;) {
    if (isCancelled && isCancelled()) throw new Error('已取消');
    let delayMs = intervalMs;
    try {
      if (!remoteId) remoteId = await resolveRemoteId(key, taskId, get);
      if (!remoteId) throw new Error('漫小白回执还没返回 remote_id');
      const data = await fetchPoll(remoteId);
      pollFailures = 0;
      const p = parsePoll(data);
      if (p.status && p.status !== lastStatus) {
        lastStatus = p.status;
        if (onStatus) onStatus(p.status, p.progress);
      } else if (onStatus && p.progress !== undefined) onStatus(p.status || lastStatus, p.progress);
      if (DONE.includes(p.status)) {
        return {
          url: p.url || null,
          contentUrl: preferredBase + '/v1/videos/' + encodeURIComponent(remoteId) + '/content',
          needsAuthDownload: !p.url,
          remoteId,
          cost: o.cost !== undefined ? o.cost : null,
        };
      }
      if (FAILED.includes(p.status)) {
        const msg = p.error ? (typeof p.error === 'string' ? p.error : (p.error.message || JSON.stringify(p.error).slice(0, 200))) : '平台返回失败';
        /* 终态失败标记：调用方清任务号+request_id，点重试重新提交；
           超时/网络/下载失败不带此标记，保留存档恢复轮询防重复扣。 */
        const err = new Error('漫小白生成失败（退费以回执明确字段/平台账单为准，未确认不标已退款）：' + msg);
        err.terminalFailure = true; err.taskId = taskId; err.statusText = p.status;
        err.refundEvidence = p.refundEvidence || data;
        throw err;
      }
    } catch (e) {
      if ((e && e.terminalFailure) || /生成失败|已取消/.test(String(e && e.message))) throw e;
      if (!backoff.isRetryableReadError(e) && !/remote_id/.test(String(e && e.message))) throw e;
      if (Date.now() - start > timeoutMs) {
        const err = new Error('漫小白任务 ' + taskId + ' 轮询超时（已等 ' + Math.round(timeoutMs / 60000) + ' 分钟，任务可能还在生成，点重试可恢复轮询、不重复扣费）');
        err.taskId = taskId; err.pollTimeout = true;
        throw err;
      }
      // 轮询读操作失败：指数退避+抖动，不固定间隔猛敲接口
      delayMs = backoff.backoffDelay(pollFailures++, {
        baseMs: intervalMs, capMs: Math.max(intervalMs * 8, 60000), retryAfterMs: e.retryAfterMs || 0,
      }, o.randomFn);
    }
    if (Date.now() - start > timeoutMs) {
      const err = new Error('漫小白任务 ' + taskId + ' 轮询超时（已等 ' + Math.round(timeoutMs / 60000) + ' 分钟，任务可能还在生成，点重试可恢复轮询、不重复扣费）');
      err.taskId = taskId; err.pollTimeout = true;
      throw err;
    }
    await sleep(delayMs);
  }
}

async function downloadContent(key, remoteId, destPath, fetchImpl, opts) {
  const o = opts || {};
  const { downloadToFile } = require('./net-fetch');
  const bases = [preferredBase, ...BASES.filter((b) => b !== preferredBase)];
  let lastErr = null;
  /* 双域名各试一轮（每轮 downloadToFile 内重试上限 2），总尝试有界；
     白名单/跳转复查/probe/SHA 同 N5。fetchImpl 注入时默认不强制
     白名单（测试缝），opts.enforceWhitelist 可强制。 */
  for (const base of bases) {
    try {
      const n = await downloadToFile(
        base + '/v1/videos/' + encodeURIComponent(remoteId) + '/content', destPath, {
          ...o, fetchImpl: fetchImpl || proxyAwareFetch,
          enforceWhitelist: o.enforceWhitelist !== undefined ? o.enforceWhitelist : !fetchImpl,
          headers: { Authorization: 'Bearer ' + key },
          maxAttempts: o.maxAttempts || 2,
        });
      preferredBase = base;
      return n;
    } catch (e) {
      lastErr = e;
      if (e && e.downloadBlocked) throw e;
      if (!backoff.isRetryableReadError(e)) throw e;
    }
  }
  const err = new Error('漫小白成片下载网络失败（两个域名都连不上：' + netCause(lastErr)
    + '）：成片已生成、不用重新生成，检查网络后点重试只重新下载');
  err.network = true; err.cause = lastErr;
  throw err;
}

/* 全局并发闸门：与沧元共用客户端并发设置，但两平台分别计数。 */
let activeSlots = 0;
function clampConcurrency(n) {
  const v = parseInt(n, 10);
  if (!isFinite(v)) return 10;
  return Math.min(30, Math.max(1, v));
}
async function acquireSlot(limit, isCancelled) {
  const lim = clampConcurrency(limit);
  for (;;) {
    if (isCancelled && isCancelled()) throw new Error('已取消');
    if (activeSlots < lim) { activeSlots++; return { released: false }; }
    await sleep(250);
  }
}
function releaseSlot(token) {
  if (token) {
    if (token.released) return;
    token.released = true;
  }
  activeSlots = Math.max(0, activeSlots - 1);
}
function activeCount() { return activeSlots; }

async function readBalance(key, fetchJson) {
  const get = fetchJson || ((p) => apiJson(key, p, 'GET', null, 30000));
  const sub = await get('/v1/dashboard/billing/subscription');
  const usage = await get('/v1/dashboard/billing/usage');
  const hard = Number(sub && sub.hard_limit_usd);
  const used = Number(usage && usage.total_usage);
  if (!isFinite(hard) || !isFinite(used)) throw new Error('漫小白余额接口未返回金额');
  if (hard >= 1000000) return { ok: true, balance: null, unlimited: true, error: '无限额度key，接口不返账户金额，去漫小白后台看余额' };
  return { ok: true, balance: Math.max(0, Math.round((hard - used / 100) * 100) / 100), used: used / 100, total: hard };
}

module.exports = {
  BASE, BASES, apiJson, POLL_TIMEOUT_MS, POLL_INTERVAL_MS,
  lineConfig, templateLine, replicationLine, planTemplateSegments, planReplicationSegments,
  buildBody, referenceTruncation, verifyReceipt, submitSegment, pollSegment, fetchSegmentStatus, parsePoll, pickRemoteId, pickRequestId,
  downloadContent, readBalance, clampConcurrency, acquireSlot, releaseSlot, activeCount,
};

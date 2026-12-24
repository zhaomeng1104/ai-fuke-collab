/** 86318 量子跃迁 HappyWan 适配器（v7.15.31，用户 2026-12-24 批准接入）。
 * 模型 cc-happywan-t-480-720：¥3.25/条，480P 4–40 秒一段（720P 只到
 * 20 秒，本线固定 480P 走 40 秒长段），图50/视10/音10，收参考视频。
 * 2026-12-24 实测：40 秒参考+人物图+产品图一次提交成功，约 25 分钟
 * 出片 40.04 秒 480×854，实扣 ¥3.25 与标价一致，人物产品全换、
 * 字幕逐字正确；缺陷：480P 低清、顶部标题未换、前 8 秒果子漏换。
 * 接口：POST /v1/videos 提交、GET /v1/videos/<id> 轮询，Bearer sk- key。
 * 提交体字段按实测成功的那一份原样（多字段冗余是平台实测通路，不删）。 */
const cangyuan = require('./cangyuan');
const backoff = require('./backoff');
const BASE = 'https://api.86318.cn';
const MODEL_ID = 'cc-happywan-t-480-720';
const PRICE_PER_SEGMENT = 3.25;
const MAX_SECONDS = 40;
const MIN_SECONDS = 4;
const POLL_TIMEOUT_MS = 150 * 60 * 1000; // 实测约25分钟，给足2.5小时
const POLL_INTERVAL_MS = 10000;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function redactKey(text, key) {
  let out = String(text || '');
  if (key) out = out.split(String(key)).join('••••');
  return out.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-••••').replace(/Bearer\s+[^\s"']+/gi, 'Bearer ••••');
}
function localValidationError(message) {
  const e = new Error(message);
  e.status = 400; e.notSubmitted = true;
  return e;
}
/** 提示词引用适配：实测成功提示词用 @Video1/@Image1 英文绑定，
 * 界面中文 @视频1/@图片1 提交前转换，编号与素材顺序不变。 */
function adaptPrompt(prompt) {
  return String(prompt || '')
    .replace(/@视频\s*(\d+)/g, '@Video$1')
    .replace(/@图片\s*(\d+)/g, '@Image$1')
    .replace(/@音频\s*(\d+)/g, '@Audio$1');
}
function buildBody(opts) {
  const o = opts || {};
  if (o.modelKey && o.modelKey !== 'liangzi-happywan') {
    throw localValidationError('86318 模型不对：' + o.modelKey + ' 不在 86318 线路表里，已拦下未提交、未扣费');
  }
  const seconds = Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Math.ceil(Number(o.seconds) || 0)));
  const ratio = o.ratio || '9:16';
  const imgs = (o.imageUrls || []).filter(Boolean).slice(0, 50);
  const vids = (o.videoUrls || []).filter(Boolean).slice(0, 10);
  const auds = (o.audioUrls || []).filter(Boolean).slice(0, 10);
  const content = [
    ...imgs.map((url) => ({ type: 'image_url', image_url: { url } })),
    ...vids.map((url) => ({ type: 'video_url', video_url: { url } })),
    ...auds.map((url) => ({ type: 'audio_url', audio_url: { url } })),
  ];
  const body = {
    model: MODEL_ID,
    prompt: adaptPrompt(o.prompt),
    seconds, duration: seconds,
    size: ratio, ratio, aspect_ratio: ratio,
    resolution: '480P',
    images: imgs, videos: vids,
    reference_image_urls: imgs,
    reference_videos: vids, reference_video: vids,
    input_images: imgs, input_videos: vids,
    metadata: {
      resolution: '480P', ratio, duration: seconds, content,
      reference_image_urls: imgs, reference_videos: vids,
    },
  };
  if (auds.length) { body.audios = auds; body.reference_audios = auds; body.input_audios = auds; }
  return body;
}
async function apiJson(key, urlPath, method, body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 60000);
  try {
    const res = await fetch(BASE + urlPath, {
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
      const e = new Error('86318 接口 HTTP ' + res.status + '：' + msg);
      e.status = res.status;
      e.retryAfterMs = backoff.parseRetryAfterMs(res.headers && res.headers.get && res.headers.get('retry-after'));
      throw e;
    }
    return data;
  } finally { clearTimeout(timer); }
}
async function submitSegment(key, opts) {
  const o = opts || {};
  const want = Math.max(Math.ceil(Number(o.seconds) || 0),
    o.refVideoSeconds ? Math.ceil(o.refVideoSeconds) : 0);
  if (want > MAX_SECONDS) {
    throw localValidationError('86318 HappyWan 单段最长 ' + MAX_SECONDS + ' 秒（480P），收到 ' + want
      + ' 秒，已拦下未提交、未扣费（长视频按 40 秒一段分段）');
  }
  if (!(o.videoUrls || []).filter(Boolean).length) {
    throw localValidationError('86318 HappyWan 复刻必须带参考视频，已停下未提交、未扣费');
  }
  const body = buildBody(o);
  const post = o.postJson || ((b) => apiJson(key, '/v1/videos', 'POST', b, 120000));
  let data;
  try { data = await post(body); }
  catch (e) { if (e && e.message) e.message = redactKey(e.message, key); throw e; }
  const taskId = data && (data.id || data.task_id || (data.data && (data.data.id || data.data.task_id)));
  if (!taskId) throw new Error('86318 提交未返回任务号：' + redactKey(JSON.stringify(data).slice(0, 200), key));
  const verification = cangyuan.verifyReceipt(body, data, { roleImageCount: o.roleImageCount });
  return { taskId, body, receipt: data, verification };
}
const DONE = ['completed', 'complete', 'succeeded', 'success', 'done', 'finished'];
const FAILED = ['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired', 'generation_failed', 'rejected', 'denied', 'invalid', 'timeout', 'timed_out', 'aborted'];
function parsePoll(data) {
  const d = (data && data.data && typeof data.data === 'object' && !Array.isArray(data.data)) ? data.data : (data || {});
  const status = String(d.status || d.state || d.task_status || '').toLowerCase();
  /* 实测回执：完成时 video_url/url 是成片地址，object 也是地址；
     排队时 object="video" 不是地址，只认 http(s)。 */
  let url = null;
  for (const k of ['video_url', 'url', 'result_url', 'output_url', 'download_url', 'object']) {
    const v = d[k];
    if (typeof v === 'string' && /^https?:\/\//i.test(v)) { url = v; break; }
  }
  const progress = d.progress !== undefined ? d.progress : d.percent;
  const error = d.error || d.fail_reason || null;
  return { status, url, progress, error, refundEvidence: data || null };
}
async function fetchSegmentStatus(key, taskId, opts) {
  const o = opts || {};
  const fetchPoll = o.fetchPoll || ((id) => apiJson(key, '/v1/videos/' + encodeURIComponent(id), 'GET', null, 60000));
  let data = null;
  const retries = o.retries === undefined ? 2 : Math.max(0, o.retries);
  for (let attempt = 0; ; attempt++) {
    try { data = await fetchPoll(taskId); break; }
    catch (e) {
      if (attempt >= retries || !backoff.isRetryableReadError(e)) throw e;
      await sleep(backoff.backoffDelay(attempt, {
        baseMs: o.retryBaseMs || 1500, capMs: 15000, retryAfterMs: e.retryAfterMs || 0,
      }, o.randomFn));
    }
  }
  const p = parsePoll(data);
  return { ...p, taskId, done: DONE.includes(p.status), failed: FAILED.includes(p.status),
    cost: o.cost !== undefined ? o.cost : PRICE_PER_SEGMENT };
}
async function pollSegment(key, taskId, onStatus, isCancelled, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs || POLL_TIMEOUT_MS;
  const intervalMs = o.intervalMs || POLL_INTERVAL_MS;
  const fetchPoll = o.fetchPoll || ((id) => apiJson(key, '/v1/videos/' + encodeURIComponent(id), 'GET', null, 60000));
  const start = Date.now();
  let lastStatus = '';
  let pollFailures = 0;
  for (;;) {
    if (isCancelled && isCancelled()) throw new Error('已取消');
    let data = null;
    try { data = await fetchPoll(taskId); pollFailures = 0; }
    catch (e) {
      if (!backoff.isRetryableReadError(e)) throw e;
      if (Date.now() - start > timeoutMs) {
        const err = new Error('86318 任务 ' + taskId + ' 轮询超时（已等 ' + Math.round(timeoutMs / 60000) + ' 分钟，任务可能还在生成，点重试可恢复轮询、不重复扣费）');
        err.taskId = taskId; err.pollTimeout = true;
        throw err;
      }
      await sleep(backoff.backoffDelay(pollFailures++, {
        baseMs: intervalMs, capMs: Math.max(intervalMs * 8, 60000), retryAfterMs: e.retryAfterMs || 0,
      }, o.randomFn));
      continue;
    }
    const p = parsePoll(data);
    if (p.status && p.status !== lastStatus) {
      lastStatus = p.status;
      if (onStatus) onStatus(p.status, p.progress);
    } else if (onStatus && p.progress !== undefined) onStatus(p.status || lastStatus, p.progress);
    if (DONE.includes(p.status)) {
      if (!p.url) throw new Error('86318 任务 ' + taskId + ' 已完成但没返回成片地址');
      return { url: p.url, cost: o.cost !== undefined ? o.cost : PRICE_PER_SEGMENT };
    }
    if (FAILED.includes(p.status)) {
      const msg = p.error ? (typeof p.error === 'string' ? p.error : (p.error.message || JSON.stringify(p.error).slice(0, 200))) : '平台返回失败';
      const err = new Error('86318 生成失败（退费以平台账单为准，未确认不标已退款）：' + msg);
      err.terminalFailure = true; err.taskId = taskId; err.statusText = p.status;
      err.refundEvidence = p.refundEvidence || data;
      throw err;
    }
    if (Date.now() - start > timeoutMs) {
      const err = new Error('86318 任务 ' + taskId + ' 轮询超时（已等 ' + Math.round(timeoutMs / 60000) + ' 分钟，任务可能还在生成，点重试可恢复轮询、不重复扣费）');
      err.taskId = taskId; err.pollTimeout = true;
      throw err;
    }
    await sleep(intervalMs);
  }
}
/* 并发闸门（与沧元同口径）：分段+多任务合计不超过设置值。 */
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
  if (token) { if (token.released) return; token.released = true; }
  activeSlots = Math.max(0, activeSlots - 1);
}
function activeCount() { return activeSlots; }
/* 余额：GET /api/usage/token/ 的 user_quota.total_available，
 * 500000 额度 = ¥1（2026-12-24 实扣 ¥3.25=1625000 额度核实）。 */
async function readBalance(key, fetchJson) {
  const get = fetchJson || ((p) => apiJson(key, p, 'GET', null, 30000));
  const data = await get('/api/usage/token/');
  const q = (data && data.data && data.data.user_quota) || (data && data.user_quota) || {};
  const avail = Number(q.total_available);
  if (!isFinite(avail)) throw new Error('86318 余额接口未返回金额');
  return { ok: true, balance: Math.round(avail / 500000 * 100) / 100 };
}
module.exports = {
  BASE, MODEL_ID, PRICE_PER_SEGMENT, MAX_SECONDS, MIN_SECONDS,
  POLL_TIMEOUT_MS, POLL_INTERVAL_MS,
  adaptPrompt, buildBody, submitSegment, pollSegment, fetchSegmentStatus,
  parsePoll, readBalance, clampConcurrency, acquireSlot, releaseSlot, activeCount,
};

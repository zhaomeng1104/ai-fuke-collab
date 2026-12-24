/**
 * 退避重试（指数退避 + 抖动 + Retry-After），只用于安全可重试的操作：
 * 轮询 GET、下载成片、漫小白同 request_id 重发、明确被拒（未建任务）
 * 后的新尝试。提交结果未知/终态失败绝不靠退避自动重提——那是重复
 * 扣费，不是重试（见 job-state.js 状态机）。
 *
 * GitHub 队列/支付经验：固定间隔重试会在平台抖动时形成重试风暴，
 * 多段并发同时重试更甚；指数退避拉开间隔、随机抖动打散同步重试、
 * 服务端给了 Retry-After 就听服务端的。
 */
function sleep(ms) {
  const n = Number(ms);
  return new Promise((r) => setTimeout(r, isFinite(n) && n > 0 ? Math.min(n, 3600000) : 0));
}

/** 解析 Retry-After 头（秒数或 HTTP 日期），返回毫秒；解析不了返回 0。 */
function parseRetryAfterMs(value, nowMs) {
  if (value === null || value === undefined || value === '') return 0;
  const secs = Number(value);
  if (isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const at = Date.parse(String(value));
  if (isFinite(at)) return Math.max(0, at - (nowMs || Date.now()));
  return 0;
}

/**
 * 第 attempt 次重试（0 起）等多久：
 * delay = min(cap, base * 2^attempt)，再加 ±jitterRatio 抖动；
 * 服务端 Retry-After 更长时以它为准（同样封顶 cap 的 2 倍防假死）。
 */
function backoffDelay(attempt, opts, randomFn) {
  const o = opts || {};
  // 入参钳制：NaN/负数/超大抖动会算出 NaN 或 0 延迟，退避退化成重试风暴
  const base = isFinite(Number(o.baseMs)) && Number(o.baseMs) > 0 ? Number(o.baseMs) : 5000;
  const cap = isFinite(Number(o.capMs)) && Number(o.capMs) > 0 ? Number(o.capMs) : 60000;
  const jr = Number(o.jitterRatio === undefined ? 0.3 : o.jitterRatio);
  const jitterRatio = isFinite(jr) ? Math.min(1, Math.max(0, jr)) : 0.3;
  const att = isFinite(Number(attempt)) ? Math.min(30, Math.max(0, Number(attempt))) : 0;
  const exp = Math.min(cap, base * Math.pow(2, att));
  let rand = typeof randomFn === 'function' ? Number(randomFn()) : Math.random();
  if (!isFinite(rand)) rand = 0.5;
  rand = Math.min(1, Math.max(0, rand));
  const jittered = exp * (1 - jitterRatio + rand * jitterRatio * 2);
  const ra = Number(o.retryAfterMs);
  const retryAfter = isFinite(ra) && ra > 0 ? ra : 0;
  const delay = Math.max(jittered, Math.min(retryAfter, cap * 2));
  return Math.max(0, Math.round(delay));
}

/** 读操作（轮询/下载）是否值得退避重试：网络层、408、429、5xx 是；
 *  其余 4xx（鉴权/参数/不存在）重试也没用，立即抛。 */
function isRetryableReadError(e) {
  if (!e || e.terminalFailure) return false;
  const status = Number(e.status) || 0;
  if (!status) return true; // 网络层/超时，无 HTTP 状态
  return status === 408 || status === 429 || status >= 500;
}

module.exports = { sleep, parseRetryAfterMs, backoffDelay, isRetryableReadError };

/**
 * AI 批量复刻 — 付费生成任务状态机 + 幂等台账（本地 outbox 式意图记录）
 *
 * 借鉴 GitHub 上成熟的幂等/任务队列做法（Stripe 式 Idempotency-Key、
 * BullMQ/Sidekiq 式 job 状态与去重、outbox 先落意图再发请求）：
 *
 * 1. 先落盘、后提交：每次付费提交前，先把「意图」写进任务台账并存盘
 *    （state=submitting + 本次尝试的幂等键 + 请求指纹），再发网络请求。
 *    进程在提交途中崩溃/断电，重启后也能看到这次尝试，不会当没发生过
 *    直接重提一遍重复扣费。
 * 2. 幂等键按「尝试」生成、重试复用：同一次尝试的网络重试/恢复轮询
 *    永远用同一个键。漫小白接口本身以 request_id 为幂等键（路径里），
 *    台账键直接当 request_id 用，服务端去重；zzai/沧元未核实支持
 *    Idempotency-Key 头，不假装服务端幂等，键只作本地台账标识，
 *    靠状态机拦截重复提交。
 * 3. 请求指纹：同键不同参数是事故（Stripe 会直接报错）。参数指纹变了
 *    而旧尝试已提交/结果未知时，绝不静默清掉旧任务号重提（那正是重复
 *    扣费的来源），而是拦截并说明；只有旧尝试明确终态失败/被拒/被
 *    拦截时，改参数才开启新尝试。
 * 4. 失败分三类，清状态口径不同：
 *    - terminal_failed（平台明确判失败、退款）：清远程任务号，
 *      用户点重试 = 新尝试（新幂等键）重新提交；
 *    - rejected（4xx 明确拒绝、未建任务）：同上，可新尝试；
 *    - unknown（无响应/5xx，请求可能已到平台）：不清、不自动重提，
 *      必须先去平台后台对账，确认无此任务/未扣费后经显式确认
 *      （acknowledgeUnknown）才允许新尝试。漫小白有服务端幂等键，
 *      unknown 时同键重发由服务端去重，不走对账拦截。
 *    - 轮询超时/下载失败：状态停在 polling/downloading，保留任务号
 *      恢复轮询，绝不重新提交。
 * 5. 状态机转移有白名单，非法转移直接抛错，避免各处随手改状态把
 *    台账改烂。每次转移记 history（上限 20 条），方便对账排查。
 */
const crypto = require('crypto');

const STATES = [
  'pending',          // 已建意图、未提交（对账确认后回到这里等新尝试）
  'submitting',       // 意图已落盘、提交请求在途
  'submitted',        // 已拿到远程任务号
  'polling',          // 轮询中（含轮询超时后等待恢复）
  'downloading',      // 平台已完成、下载成片中
  'succeeded',        // 成片已落盘
  'terminal_failed',  // 平台明确终态失败（退款口径以平台账单为准）
  'rejected',         // 明确 4xx 拒绝、未建任务
  'unknown',          // 提交结果未知，可能已建任务/已扣费，待对账
  'blocked',          // 本地拦截（如回执显示参考素材被丢弃），同参数不重提
  'reconciled',       // 用户已对账确认后台无此任务，允许新尝试
];

const TRANSITIONS = {
  pending: ['submitting'],
  submitting: ['submitted', 'rejected', 'unknown', 'blocked', 'terminal_failed'],
  submitted: ['polling', 'downloading', 'succeeded', 'terminal_failed', 'blocked'],
  polling: ['polling', 'downloading', 'succeeded', 'terminal_failed', 'blocked'],
  downloading: ['downloading', 'polling', 'succeeded', 'terminal_failed'],
  succeeded: [],
  terminal_failed: ['submitting'],   // 新尝试
  rejected: ['submitting'],          // 新尝试
  unknown: ['submitting', 'reconciled', 'terminal_failed'], // submitting 仅限服务端幂等键同键重发；terminal_failed 仅限对账轮询拿到平台终态失败
  blocked: ['submitting', 'terminal_failed'], // submitting 仅限参数指纹已变的新尝试（beginAttempt 把关）
  reconciled: ['submitting'],        // 新尝试
};

/* 稳定序列化：对象键排序、undefined 丢弃，保证同一参数永远同一指纹。 */
function stableStringify(value, seen) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'object') {
    const s = seen || new Set();
    if (s.has(value)) return '"[circular]"'; // 循环引用不爆栈，指纹仍稳定
    s.add(value);
    try {
      if (Array.isArray(value)) return '[' + value.map((v) => stableStringify(v, s)).join(',') + ']';
      const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
      return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k], s)).join(',') + '}';
    } finally { s.delete(value); }
  }
  return JSON.stringify(value);
}
function fingerprint(payload) {
  return crypto.createHash('sha256').update(stableStringify(payload || {})).digest('hex').slice(0, 32);
}

/* ---- v7.15.22 B1 退费状态机 ----
   refundState: refunding/refunded/not_refunded/unknown + refundBasis 依据。
   铁律：502/504/超时/终态失败文案本身不证明退款，一律 unknown；
   只有回执/账单明确字段（refunded=true、refund_status=refunded、
   refund_amount>0、usage.amount=0 于终态失败等）才标 refunded。 */
const REFUND_STATES = ['refunding', 'refunded', 'not_refunded', 'unknown'];
function classifyRefund(evidence) {
  const e = evidence || {};
  const http = Number(e.status || e.httpStatus) || 0;
  if (e.pollTimeout || e.submitAmbiguous || http === 502 || http === 504 || http === 408) {
    return { refundState: 'unknown', refundBasis: http ? 'http-' + http + '-no-refund-field' : 'timeout-no-refund-field', refundAmount: null };
  }
  const data = (e.receipt && typeof e.receipt === 'object') ? e.receipt
    : ((e.data && typeof e.data === 'object') ? e.data : e);
  const rows = [data, data && data.data, data && data.billing, data && data.usage].filter((x) => x && typeof x === 'object');
  for (const row of rows) {
    const rs = String(row.refund_status || row.refund_state || row.refundStatus || '').toLowerCase();
    const amt = [row.refund_amount, row.refunded_amount, row.refundAmount].map(Number).find((n) => isFinite(n));
    if (row.refunded === true || row.is_refunded === true || row.refund_completed === true
        || ['refunded', 'refund_completed', 'refund_success', 'completed_refund'].includes(rs)
        || (amt !== undefined && amt > 0)) {
      return { refundState: 'refunded', refundBasis: rs ? 'refund_status=' + rs : (amt > 0 ? 'refund_amount>0' : 'refunded=true'),
        refundAmount: amt !== undefined && amt > 0 ? amt : null };
    }
    if (row.refund_pending === true || ['refunding', 'refund_processing', 'pending_refund', 'refund_pending'].includes(rs)) {
      return { refundState: 'refunding', refundBasis: 'refund_status=' + (rs || 'pending'), refundAmount: amt !== undefined ? amt : null };
    }
    if (row.refunded === false || row.is_refunded === false
        || ['not_refunded', 'no_refund', 'refund_rejected', 'refund_denied', 'none'].includes(rs)) {
      return { refundState: 'not_refunded', refundBasis: rs ? 'refund_status=' + rs : 'refunded=false', refundAmount: 0 };
    }
  }
  /* zzai 终态失败 usage.amount=0 是明确未扣/已退的账单字段依据 */
  const usageAmt = data && data.usage && Number(data.usage.amount);
  if (e.terminalFailure && isFinite(usageAmt) && usageAmt === 0) {
    return { refundState: 'refunded', refundBasis: 'terminal-failure-usage.amount=0', refundAmount: null };
  }
  if (e.notSubmitted || e.rejectedNoTask) {
    return { refundState: 'not_refunded', refundBasis: 'rejected-no-task-created', refundAmount: 0 };
  }
  if (e.succeeded) return { refundState: 'not_refunded', refundBasis: 'succeeded-charged', refundAmount: 0 };
  return { refundState: 'unknown',
    refundBasis: e.terminalFailure ? 'terminal-failure-no-refund-field' : 'no-refund-field',
    refundAmount: null };
}
function applyRefund(rec, evidence) {
  if (!rec) return null;
  const r = classifyRefund(evidence);
  /* 已确认 refunded 不被后续无字段证据降级回 unknown */
  if (rec.refundState === 'refunded' && r.refundState === 'unknown') return rec;
  rec.refundState = r.refundState; rec.refundBasis = r.refundBasis;
  rec.refundAmount = r.refundAmount; rec.refundCheckedAt = new Date().toISOString();
  return rec;
}
function markRefundState(task, slot, evidence, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return null;
  applyRefund(rec, evidence);
  if (save) save();
  return rec;
}

function ensureLedger(task) {
  if (!task.attemptLedger || typeof task.attemptLedger !== 'object' || Array.isArray(task.attemptLedger)) {
    task.attemptLedger = {};
  }
  return task.attemptLedger;
}
function getAttempt(task, slot) {
  const rec = ensureLedger(task)[slot];
  // 台账条目损坏（非对象）按无记录处理，不让 mark* 在字符串/数字上改状态
  return rec && typeof rec === 'object' && !Array.isArray(rec) ? rec : null;
}

function pushHistory(rec, from, to, note) {
  rec.history = Array.isArray(rec.history) ? rec.history : [];
  rec.history.push({ from, to, at: new Date().toISOString(), note: note || '' });
  if (rec.history.length > 20) rec.history = rec.history.slice(-20);
}

function transition(rec, to, note) {
  const from = rec.state;
  if (from === to) { rec.updatedAt = new Date().toISOString(); return rec; }
  const allowed = TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw new Error('任务状态机非法转移：' + from + ' → ' + to + '（槽位 ' + (rec.slot || '?') + '），已停下防重复扣费');
  }
  rec.state = to;
  rec.updatedAt = new Date().toISOString();
  pushHistory(rec, from, to, note);
  return rec;
}

function newRecord(slot, meta, fp, attemptNo, key) {
  const now = new Date().toISOString();
  return {
    slot,
    attempt: attemptNo,
    idempotencyKey: key,
    fingerprint: fp,
    provider: meta.provider || '',
    modelKey: meta.modelKey || '',
    seconds: meta.seconds === undefined ? null : meta.seconds,
    serverIdempotent: !!meta.serverIdempotent,
    state: 'pending',
    refundState: 'unknown', refundBasis: 'not-submitted', refundAmount: null, refundCheckedAt: null,
    remoteTaskId: '',
    requestId: '',
    cost: null,
    lastError: '',
    createdAt: now,
    updatedAt: now,
    history: [],
  };
}

/**
 * 提交前登记意图并决定动作。调用方必须在真正发请求前调用，且 save
 * 必须把任务落盘（严格存盘，失败抛错就不能提交）。
 * meta: { provider, modelKey, seconds, fingerprintPayload, serverIdempotent,
 *         existingRemoteTaskId, existingRequestId }
 * 返回 { action: 'submit'|'resume'|'blocked'|'done', attempt, isNewAttempt, reason }
 * - submit：可以发请求，幂等键 = attempt.idempotencyKey（漫小白当 request_id）
 * - resume：已有远程任务号，只恢复轮询/下载，绝不重提
 * - blocked：结果未知待对账 / 参数已变但旧尝试未终结 / 同参数被拦截
 */
function beginAttempt(task, slot, meta, save) {
  const m = meta || {};
  const ledger = ensureLedger(task);
  const fp = fingerprint(m.fingerprintPayload || {
    provider: m.provider, modelKey: m.modelKey, seconds: m.seconds,
  });
  let rec = ledger[slot] || null;
  if (rec && (typeof rec !== 'object' || Array.isArray(rec))) {
    // 台账条目损坏：看不出上次提交到哪一步，按结果未知拦截，绝不重提
    return {
      action: 'blocked', attempt: null, isNewAttempt: false, unknown: true,
      reason: '任务台账记录损坏，看不出上次提交结果，为防重复扣费已停下：请先去平台后台核对有没有这条任务/扣费。',
    };
  }

  const startNewAttempt = (prev, note) => {
    const attemptNo = prev ? (prev.attempt || 1) + 1 : 1;
    const key = crypto.randomUUID();
    const fresh = newRecord(slot, m, fp, attemptNo, key);
    if (prev) {
      fresh.history = (prev.history || []).slice(-10);
      fresh.prevAttempts = (prev.prevAttempts || []).concat([{
        attempt: prev.attempt, idempotencyKey: prev.idempotencyKey,
        state: prev.state, remoteTaskId: prev.remoteTaskId || '',
        refundState: prev.refundState || 'unknown', refundBasis: prev.refundBasis || '',
        lastError: prev.lastError || '', endedAt: prev.updatedAt || '',
      }]).slice(-5);
    }
    ledger[slot] = fresh;
    transition(fresh, 'submitting', note || '新尝试，意图已落盘');
    if (save) save();
    return { action: 'submit', attempt: fresh, isNewAttempt: true, reason: '' };
  };

  if (!rec) {
    // 老任务迁移：台账里没有、但旧字段里有远程任务号 → 认领为已提交，
    // 恢复轮询，绝不因为台账缺失就重新提交重复扣费。
    if (m.existingRemoteTaskId) {
      rec = newRecord(slot, m, fp, 1, m.existingRequestId || crypto.randomUUID());
      rec.remoteTaskId = String(m.existingRemoteTaskId);
      rec.requestId = m.existingRequestId || '';
      ledger[slot] = rec;
      transition(rec, 'submitting', '认领旧任务号');
      transition(rec, 'submitted', '旧字段已有远程任务号，恢复轮询');
      if (save) save();
      return { action: 'resume', attempt: rec, isNewAttempt: false, reason: '' };
    }
    if (m.existingRequestId && m.serverIdempotent) {
      // 漫小白老任务：request_id 已落盘但还没拿到远程号，同键重发服务端去重
      rec = newRecord(slot, m, fp, 1, m.existingRequestId);
      rec.requestId = m.existingRequestId;
      ledger[slot] = rec;
      transition(rec, 'submitting', '认领旧 request_id，同键重发');
      if (save) save();
      return { action: 'submit', attempt: rec, isNewAttempt: false, reason: '' };
    }
    return startNewAttempt(null, '首次提交，意图已落盘');
  }

  const sameParams = rec.fingerprint === fp;
  if (!sameParams) {
    // 参数变了：旧尝试已终结（终态失败/被拒/被拦截/已对账）才允许新尝试；
    // 已提交/轮询中/结果未知时清号重提就是重复扣费，必须拦截说明。
    if (['terminal_failed', 'rejected', 'blocked', 'reconciled'].includes(rec.state)) {
      return startNewAttempt(rec, '参数已变且旧尝试已终结，新尝试');
    }
    return {
      action: 'blocked', attempt: rec, isNewAttempt: false,
      reason: '参数已修改，但上一尝试状态为「' + rec.state + '」'
        + (rec.remoteTaskId ? '（远程任务号 ' + rec.remoteTaskId + '）' : '')
        + '，为防重复扣费不自动清号重提。请改回原参数恢复轮询，或复制成新任务再改参数生成。',
    };
  }

  switch (rec.state) {
    case 'succeeded':
      // 已成功绝不重提；成片文件丢了也只凭远程号重新轮询/下载
      if (rec.remoteTaskId) return { action: 'resume', attempt: rec, isNewAttempt: false, reason: '已成功，恢复下载不重复提交' };
      return { action: 'blocked', attempt: rec, isNewAttempt: false, reason: '台账显示已成功但缺远程任务号，已停下防重复扣费。' };
    case 'submitted':
    case 'polling':
    case 'downloading':
      if (rec.remoteTaskId) {
        if (rec.state !== 'polling') transition(rec, 'polling', '恢复轮询');
        if (save) save();
        return { action: 'resume', attempt: rec, isNewAttempt: false, reason: '' };
      }
      // 状态说已提交却没任务号 = 台账损坏，按未知处理，绝不重提
      rec.state = 'unknown';
      pushHistory(rec, 'submitted', 'unknown', '台账缺远程任务号，按结果未知处理');
      if (save) save();
      return unknownBlocked(rec);
    case 'submitting':
    case 'unknown':
      if (rec.serverIdempotent || m.serverIdempotent) {
        // 服务端以幂等键去重：同键重发安全（漫小白 request_id）
        if (rec.state === 'unknown') transition(rec, 'submitting', '同幂等键重发，服务端去重');
        rec.serverIdempotent = true;
        if (save) save();
        return { action: 'submit', attempt: rec, isNewAttempt: false, reason: '' };
      }
      if (rec.state === 'submitting') {
        // 上次提交在途时进程没了：结果未知，先对账
        transition(rec, 'unknown', '上次提交结果未知（进程中断），待对账');
        if (save) save();
      }
      return unknownBlocked(rec);
    case 'terminal_failed':
    case 'rejected':
    case 'reconciled':
      return startNewAttempt(rec, '旧尝试已终结（' + rec.state + '），新尝试');
    case 'blocked':
      return {
        action: 'blocked', attempt: rec, isNewAttempt: false,
        reason: rec.lastError || '该段已被拦截，同参数不重复提交；改参数后再重试。',
      };
    case 'pending':
      transition(rec, 'submitting', '提交意图已落盘');
      if (save) save();
      return { action: 'submit', attempt: rec, isNewAttempt: false, reason: '' };
    default:
      return {
        action: 'blocked', attempt: rec, isNewAttempt: false,
        reason: '台账状态异常（' + rec.state + '），已停下防重复扣费，请先核对平台后台。',
      };
  }
}

function unknownBlocked(rec) {
  return {
    action: 'blocked', attempt: rec, isNewAttempt: false, unknown: true,
    reason: '上次提交结果未知（请求可能已到平台建了任务并扣费，幂等键 '
      + rec.idempotencyKey + '）。为防重复扣费已停下：请先去平台后台核对'
      + '有没有这条任务/扣费，确认没有后在任务详情点「已核对后台无此任务，允许重提」再重试。',
  };
}

function markSubmitted(task, slot, remoteTaskId, requestId, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return null;
  rec.remoteTaskId = remoteTaskId ? String(remoteTaskId) : rec.remoteTaskId;
  if (requestId) rec.requestId = String(requestId);
  if (rec.state === 'submitting') transition(rec, 'submitted', '已拿到远程任务号');
  if (save) save();
  return rec;
}
function markPolling(task, slot, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return null;
  if (['submitted', 'downloading'].includes(rec.state)) transition(rec, 'polling', '轮询中');
  if (save) save();
  return rec;
}
function markDownloading(task, slot, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return null;
  if (['submitted', 'polling'].includes(rec.state)) transition(rec, 'downloading', '平台已完成，下载中');
  if (save) save();
  return rec;
}
function markSucceeded(task, slot, cost, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return null;
  applyRefund(rec, { succeeded: true });
  if (cost !== null && cost !== undefined && isFinite(Number(cost))) rec.cost = Number(cost);
  // 只有已提交/轮询/下载中能转成功；pending/submitting 说明台账与流程
  // 对不上（还没拿到任务号就报成功），停下报错而不是硬转掩盖问题。
  if (rec.state !== 'succeeded') transition(rec, 'succeeded', '成片已落盘');
  if (save) save();
  return rec;
}
/** 平台明确终态失败：清远程任务号（台账留痕），重试走新尝试新键。
 *  先校验转移合法再清号：旧版先清号后 transition，已成功记录被误标
 *  终态失败时 transition 抛错、任务号却已清掉，台账自相矛盾。 */
function markTerminalFailure(task, slot, err, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return null;
  if (rec.state === 'succeeded') return rec; // 已成功绝不回退成失败、不清号
  if (rec.state !== 'terminal_failed' && !(TRANSITIONS[rec.state] || []).includes('terminal_failed')) {
    return rec; // pending/rejected/unknown/blocked/reconciled：不适用终态失败标记
  }
  rec.lastError = String((err && err.message) || err || '').slice(0, 300);
  applyRefund(rec, { terminalFailure: true, status: err && err.status,
    receipt: (err && (err.refundEvidence || err.receipt)) || null,
    pollTimeout: !!(err && err.pollTimeout) });
  rec.remoteTaskId = '';
  rec.requestId = '';
  if (rec.state !== 'terminal_failed') transition(rec, 'terminal_failed', '平台终态失败，清任务号');
  if (save) save();
  return rec;
}
/** 明确拒绝（4xx 未建任务）：可新尝试。 */
/* 本地准备阶段失败（上传参考图/组提示词），请求根本没发出去：
   与平台拒绝同口径转 rejected，允许新尝试，绝不误判成结果未知。 */
function markNotSubmitted(task, slot, err, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return null;
  rec.lastError = String((err && err.message) || err || '').slice(0, 300);
  applyRefund(rec, { notSubmitted: true });
  if (rec.state === 'submitting') transition(rec, 'rejected', '本地准备失败，未提交未扣费');
  if (save) save();
  return rec;
}
function markRejected(task, slot, err, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return null;
  // 只有 submitting（请求在途被明确拒绝）才清号转 rejected；已提交/
  // 轮询中误标拒绝会清掉真任务号、恢复轮询无从对账，绝不照做。
  if (rec.state !== 'submitting') return rec;
  rec.lastError = String((err && err.message) || err || '').slice(0, 300);
  applyRefund(rec, { rejectedNoTask: true, status: err && err.status });
  rec.remoteTaskId = '';
  rec.requestId = '';
  transition(rec, 'rejected', '平台明确拒绝，未建任务');
  if (save) save();
  return rec;
}
/** 提交结果未知：保留幂等键与台账，不清、不自动重提，待对账。 */
function markUnknown(task, slot, err, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return null;
  if (rec.state !== 'submitting') return rec; // 已有任务号的状态不回退成未知
  rec.lastError = String((err && err.message) || err || '').slice(0, 300);
  applyRefund(rec, { status: err && err.status, submitAmbiguous: true,
    pollTimeout: !!(err && err.pollTimeout) });
  transition(rec, 'unknown', '提交结果未知，待对账');
  if (save) save();
  return rec;
}
/** 本地拦截（如参考被丢弃）：同参数不重提，改参数才新尝试。 */
function markBlocked(task, slot, reason, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return null;
  if (!['submitting', 'submitted', 'polling'].includes(rec.state)) return rec;
  rec.lastError = String(reason || '').slice(0, 300);
  transition(rec, 'blocked', '本地拦截，同参数不重提');
  if (save) save();
  return rec;
}
/** 用户对账确认后台无此任务：unknown → reconciled，允许新尝试。 */
function acknowledgeUnknown(task, slot, save) {
  const rec = getAttempt(task, slot);
  if (!rec) return { ok: false, error: '没有台账记录' };
  if (rec.state === 'submitting' && !rec.serverIdempotent) {
    transition(rec, 'unknown', '对账前先落未知状态');
  }
  if (rec.state !== 'unknown') return { ok: false, error: '当前状态不是结果未知（' + rec.state + '），无需对账确认' };
  transition(rec, 'reconciled', '用户已核对后台无此任务，允许重提');
  rec.remoteTaskId = '';
  rec.requestId = '';
  if (save) save();
  return { ok: true, attempt: rec };
}

/* B1：有结果未知段时禁止拼接（缺段成片冒充完整）与自动重提，
   调用方装配前先过此门。 */
function assertNoUnknownForAssemble(task) {
  const slots = unknownSlots(task);
  if (slots.length) {
    const e = new Error('有 ' + slots.length + ' 段提交结果未知（' + slots.join('、')
      + '，可能已扣费、退费状态 unknown），已停下不拼接、不自动重提。请先去平台后台对账');
    e.submitAmbiguous = true; e.unknownSlots = slots;
    throw e;
  }
  return true;
}
function unknownSlots(task) {
  const ledger = ensureLedger(task);
  return Object.keys(ledger).filter((slot) => {
    const rec = ledger[slot];
    return rec && (rec.state === 'unknown' || (rec.state === 'submitting' && !rec.serverIdempotent && !rec.remoteTaskId));
  });
}
function hasUnknown(task) { return unknownSlots(task).length > 0; }

/** 计划变更/复制任务：台账整体作废（调用方同时清旧任务号字段）。 */
function clearLedger(task) { task.attemptLedger = {}; }

/**
 * 提交错误分类：决定清状态口径。
 * - terminal：平台终态失败（轮询判失败）
 * - rejected：4xx 明确拒绝，未建任务（408/409 除外）
 * - unknown：无 HTTP 状态（网络层）/408/409/5xx，请求可能已生效
 */
function classifySubmitError(e) {
  if (e && e.terminalFailure) return 'terminal';
  const status = e && Number(e.status);
  if (status && status >= 400 && status < 500 && status !== 408 && status !== 409) return 'rejected';
  return 'unknown';
}

module.exports = {
  STATES, TRANSITIONS,
  stableStringify, fingerprint,
  ensureLedger, getAttempt, beginAttempt,
  markSubmitted, markPolling, markDownloading, markSucceeded,
  markTerminalFailure, markRejected, markNotSubmitted, markUnknown, markBlocked,
  acknowledgeUnknown, unknownSlots, hasUnknown, clearLedger,
  classifySubmitError, REFUND_STATES, classifyRefund, markRefundState,
  assertNoUnknownForAssemble,
};

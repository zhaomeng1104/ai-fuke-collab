/** zzai 角色替换极速版适配器：把 zzai 旧接口包成外部线 providerModule 口径
 * （submitSegment/pollSegment/fetchSegmentStatus/并发槽），流水线分段/台账/
 * 对账/拼接与沧元 omni 同一套。模型 minimax-h3-comfyui-charswap-fast-token，
 * ¥0.03/秒，1 张人物图 + 1 段源视频，5–15 秒一段，只换人不换产品，
 * 保留动作/镜头/音轨（2026-12-23 实测 ¥0.45/15秒）。 */
const zzai = require('./zzai');
const models = require('./models');

function clampConcurrency(n) {
  const v = parseInt(n, 10);
  if (!isFinite(v) || v < 1) return 10;
  return Math.min(30, v);
}
let active = 0;
const waiters = [];
async function acquireSlot(limit, isCancelled) {
  const lim = clampConcurrency(limit);
  while (active >= lim) {
    if (isCancelled && isCancelled()) throw new Error('已取消');
    await new Promise((r) => { waiters.push(r); setTimeout(r, 500); });
  }
  active++;
  return { ok: true };
}
function releaseSlot() {
  active = Math.max(0, active - 1);
  const w = waiters.shift();
  if (w) w();
}
function activeCount() { return active; }

/** 提交一段：只带 1 张人物图 + 本段源视频；费用上限按段价防超扣。 */
async function submitSegment(key, opts) {
  const o = opts || {};
  const imageUrls = (o.imageUrls || []).filter(Boolean).slice(0, 1);
  const videoUrls = (o.videoUrls || []).filter(Boolean).slice(0, 1);
  if (!imageUrls.length) { const e = new Error('角色替换极速版必须带 1 张人物图，已停下未提交、未扣费'); e.notSubmitted = true; throw e; }
  if (!videoUrls.length) { const e = new Error('角色替换极速版必须带源视频，已停下未提交、未扣费'); e.notSubmitted = true; throw e; }
  const seconds = Math.max(5, Math.min(15, Math.round(Number(o.seconds) || 15)));
  const sub = await zzai.submitVideo(zzai.DEFAULT_BASE, key, {
    modelKey: 'zzai-charswap', seconds, imageUrls, videoUrls,
    resolution: '768p', ratio: 'auto', maxCost: Math.round(seconds * 0.03 * 100) / 100,
    roleImageCount: 1,
  });
  return { taskId: sub.taskId, receipt: sub.receipt, verification: sub.verification };
}
async function pollSegment(key, taskId, onStatus, isCancelled, opts) {
  const r = await zzai.pollVideo(zzai.DEFAULT_BASE, key, taskId, 'zzai-charswap', onStatus, isCancelled, 3600000, opts || {});
  return { url: r.url, cost: r.cost, status: 'completed' };
}
async function fetchSegmentStatus(key, taskId) {
  return zzai.fetchVideoStatus(zzai.DEFAULT_BASE, key, taskId, 'zzai-charswap');
}
module.exports = { clampConcurrency, acquireSlot, releaseSlot, activeCount, submitSegment, pollSegment, fetchSegmentStatus,
  modelId: models.getModel('zzai-charswap').modelId };

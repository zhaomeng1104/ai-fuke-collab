'use strict';
/* v7.15.20 第6项：已有平台任务号自动对账拉片。
   只对已有任务号的外部复刻任务自动轮询对账+下载装配到任务卡片，
   绝不提交新任务、绝不重复扣费；无任务号不触发；终态失败清号后
   不再自动触发（点重试才新提交）。成片保存到文件夹仍由用户点「下载」。 */
function hasRemoteTaskId(t) {
  if (!t) return false;
  if (Object.values(t.segmentTaskIds || {}).some(Boolean)) return true;
  if (Array.isArray(t.externalTaskIds) && t.externalTaskIds.some(Boolean)) return true;
  return Object.values(t.attemptLedger || {}).some(
    (r) => r && r.remoteTaskId && r.state !== 'blocked' && r.state !== 'terminal_failed');
}
function isAutoReconcileCandidate(t, opts) {
  const o = opts || {};
  if (!t) return false;
  if (!['waiting', 'failed'].includes(t.status)) return false;
  if (['gen', 'tpl', 'prod', 'enh', 'wm', 'sub'].includes(t.kind)) return false;
  if (!o.isExternal) return false;
  if (o.outputExists) return false;
  if (o.running) return false;
  return hasRemoteTaskId(t);
}
/* 退避：pending 60秒再对账；incomplete/error 5分钟，避免无密钥时刷接口。 */
function nextDelayMs(state) {
  return state === 'pending' ? 60 * 1000 : 5 * 60 * 1000;
}
/* 第7项卡片完成口径：平台完成(status=done)且本地成片实存(outputExists===true)
   才显示下载；执行中/有任务号未完成/状态未知一律不显示下载。
   本机认领成片(waiting+无任务号+文件实存)仍可下载。 */
function isCardComplete(t) {
  if (!t) return false;
  return !!(t.outputPath && t.outputExists === true && t.status !== 'running'
    && !(t.hasRemoteTask && t.status !== 'done'));
}
module.exports = { hasRemoteTaskId, isAutoReconcileCandidate, nextDelayMs, isCardComplete };

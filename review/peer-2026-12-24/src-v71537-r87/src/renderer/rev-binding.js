'use strict';
/* v7.15.37 定稿A整任务绑定纯逻辑：渲染层与行为测试共用同一实现。
   不可变快照 {id,taskVersion,sourceFingerprint,revResultIdentity}；
   点击捕获、每次 await 后比较，不一致中止。 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RevBinding = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function fingerprint(task) {
    const r = (task && task.revResult) || {};
    return [task && task.id, task && task.status, r.analyzedAt || '',
      String(r.prompt || '').length,
      Array.isArray(r.segments) ? r.segments.length : 0,
      Array.isArray(r.segments) ? r.segments.map((s) => s && s.duration).join(',') : ''].join('|');
  }
  function revResultIdentity(task) {
    const r = (task && task.revResult) || {};
    return [r.analyzedAt || '', r.resultSchemaVersion || '', String(r.prompt || '').length].join('|');
  }
  function makeSnapshot(task, taskVersion) {
    if (!task) return null;
    return Object.freeze({ id: task.id, taskVersion: taskVersion,
      sourceFingerprint: fingerprint(task), revResultIdentity: revResultIdentity(task) });
  }
  /* state={selectedRevTaskId,selectedRevTaskVersion,selectedRevSnapshot} */
  function snapshotCurrent(snap, state, tasks) {
    if (!snap || !state || state.selectedRevSnapshot !== snap) return false;
    if (state.selectedRevTaskId !== snap.id) return false;
    if (state.selectedRevTaskVersion !== snap.taskVersion) return false;
    const cur = (tasks || []).find((t) => t && t.id === snap.id);
    if (!cur) return false;
    return fingerprint(cur) === snap.sourceFingerprint &&
      revResultIdentity(cur) === snap.revResultIdentity;
  }
  function editableSnapshot(f) {
    f = f || {};
    return JSON.stringify({ prompt: f.prompt || '', prodName: f.prodName || '',
      prodInfo: f.prodInfo || '', country: f.country || '', lang: f.lang || '',
      useProd: !!f.useProd, imgs: (f.imgs || []).slice(),
      struct: f.struct || '', shots: f.shots || '', lines: f.lines || '',
      video: f.video || null, videoName: f.videoName || '',
      duration: f.duration == null ? null : f.duration,
      sourceDuration: f.sourceDuration == null ? null : f.sourceDuration,
      sizeMB: f.sizeMB == null ? null : f.sizeMB });
  }
  function resolveUseProd(kd, prodImgs) {
    kd = kd || {};
    if (kd.useProd !== undefined) return !!kd.useProd;
    return !!(prodImgs && prodImgs.length);
  }
  return { fingerprint, revResultIdentity, makeSnapshot, snapshotCurrent,
    editableSnapshot, resolveUseProd };
});

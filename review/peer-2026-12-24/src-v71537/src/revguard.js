'use strict';
/* v7.15.37 三方定稿 A：旧版反推结果只读/只拦截，主进程权威校验。
   resultSchemaVersion：1=旧版（无 segments，仅查看/复制，禁止生成）；
   2=新版（segments+segmentSeconds 逐段包）。校验只认已存任务快照，
   不信任 renderer 传来的 confirmed/segments 副本。纯函数可测。 */
const RESULT_SCHEMA_VERSION = 2;
function schemaVersionOf(res) {
  if (!res || typeof res !== 'object') return 0;
  if (Number(res.resultSchemaVersion) >= 2) return 2;
  if (Array.isArray(res.segments) && res.segments.length) return 2;
  return 1;
}
function legacyFeeNote(task) {
  const dur = Number(task && (task.sourceDuration || (task.revResult && task.revResult.info && task.revResult.info.duration))) || 0;
  const fee = Math.min(0.30, 0.02 + dur * 0.007);
  return '重新反推预计整视频视觉约 ¥' + fee.toFixed(2) + '（¥0.02+时长×¥0.007/秒，封顶 ¥0.30，另加 ASR 约 ¥0.10/分钟，以账单为准）';
}
/* task=已存任务快照；model=models.getModel 结果；assets={prodImgs:[path],exists:fn} */
function validateRevForGeneration(task, model, assets) {
  const fail = (error, code) => ({ ok: false, error, code: code || 'rev_invalid' });
  if (!task || task.kind !== 'rev') return fail('反推来源任务不存在或不是反推任务，已拦下未建任务、未扣费', 'rev_source_missing');
  const res = task.revResult;
  if (!res || typeof res !== 'object') return fail('反推结果不存在，已拦下未建任务、未扣费', 'rev_result_missing');
  if (schemaVersionOf(res) < 2 || !Array.isArray(res.segments) || !res.segments.length) {
    return fail('旧版反推结果仅可查看/复制，不含逐段结构，已拦下未建任务、未扣费。请重新反推后再生成（' + legacyFeeNote(task) + '）', 'rev_legacy');
  }
  const dur = Number(res.info && res.info.duration) || Number(task.sourceDuration) || 0;
  if (!(dur > 0) || !isFinite(dur)) return fail('反推结果时长缺失/损坏，已拦下未建任务、未扣费，请重新反推', 'rev_duration');
  if (!String(res.prompt || '').trim()) return fail('反推提示词为空/损坏，已拦下未建任务、未扣费，请重新反推', 'rev_prompt');
  const m = model || {};
  const segSeconds = [];
  for (let i = 0; i < res.segments.length; i++) {
    const sg = res.segments[i] || {};
    const d = Math.round(Number(sg.duration) || 0);
    if (!(d > 0) || !String(sg.prompt || '').trim()) return fail('反推第 ' + (i + 1) + ' 段时长/提示词损坏，已拦下未建任务、未扣费，请重新反推', 'rev_segment');
    if (m.fixedSeconds && d !== m.fixedSeconds) return fail((m.name || '所选模型') + ' 是固定 ' + m.fixedSeconds + ' 秒/段，反推第 ' + (i + 1) + ' 段是 ' + d + ' 秒，对不上已拦下未建任务、未扣费。请换可变段长模型', 'rev_model_fixed');
    if (Array.isArray(m.secondsAllowed) && m.secondsAllowed.length && m.secondsAllowed.map(String).indexOf(String(d)) === -1) {
      return fail((m.name || '所选模型') + ' 只收 ' + m.secondsAllowed.join(' / ') + ' 秒，反推第 ' + (i + 1) + ' 段是 ' + d + ' 秒，已拦下未建任务、未扣费。请换模型', 'rev_model_allowed');
    }
    const cap = m.segmentSeconds || m.secondsMax || 30;
    if (d > cap) return fail((m.name || '所选模型') + ' 单段最长 ' + cap + ' 秒，反推第 ' + (i + 1) + ' 段是 ' + d + ' 秒，已拦下未建任务、未扣费。请换模型', 'rev_model_cap');
    if (m.secondsMin && d < m.secondsMin) return fail((m.name || '所选模型') + ' 单段最短 ' + m.secondsMin + ' 秒，反推第 ' + (i + 1) + ' 段是 ' + d + ' 秒，已拦下未建任务、未扣费。请换模型', 'rev_model_min');
    segSeconds.push(d);
  }
  const kd = task.kindData || {};
  const prodImgs = (assets && Array.isArray(assets.prodImgs)) ? assets.prodImgs
    : (Array.isArray(kd.prodImgs) && kd.prodImgs.length ? kd.prodImgs : (kd.prodImg ? [kd.prodImg] : []));
  if (kd.useProd && prodImgs.length && assets && typeof assets.exists === 'function') {
    const missing = prodImgs.filter((p) => !assets.exists(p));
    if (missing.length === prodImgs.length) return fail('反推任务的商品图文件已全部丢失，已拦下未建任务、未扣费。请重新上传商品图后再生成', 'rev_assets_missing');
  }
  return { ok: true, resultSchemaVersion: 2, segmentSeconds: segSeconds,
    segmentPrompts: res.segments.map((sg) => String(sg.prompt)),
    totalSeconds: segSeconds.reduce((a, b) => a + b, 0), prodImgs: prodImgs.slice(0, 9) };
}
module.exports = { RESULT_SCHEMA_VERSION, schemaVersionOf, validateRevForGeneration, legacyFeeNote };

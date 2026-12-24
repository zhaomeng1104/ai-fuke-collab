'use strict';
/* v7.15.37 三方定稿 A：旧版反推结果只读/只拦截，主进程权威校验。
   resultSchemaVersion：1=旧版（无 segments，仅查看/复制，禁止生成）；
   2=新版（segments+segmentSeconds 逐段包）。校验只认已存任务快照，
   不信任 renderer 传来的 confirmed/segments 副本。纯函数可测。 */
const RESULT_SCHEMA_VERSION = 2;
function schemaVersionOf(res) {
  if (!res || typeof res !== 'object') return 0;
  const declared = Number(res.resultSchemaVersion);
  const hasSegs = Array.isArray(res.segments) && res.segments.length > 0;
  if (declared >= 2) return hasSegs ? 2 : 0; /* 声明新版却无 segments=损坏 */
  if (declared >= 1) return 1; /* 声明旧版即使带 segments 也按旧版拦截 */
  return hasSegs ? 2 : 1; /* 无声明的老新格式按 segments 推断 */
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
  /* 必要商品图逐一校验：useProd 时空图拦截，缺任一张拦截并列缺失，
     不再「全部丢失才拦」。exists 未注入时按存在处理（纯函数单测）。 */
  if (kd.useProd) {
    if (!prodImgs.length) return fail('反推任务开启了商品带入但没有商品图，已拦下未建任务、未扣费。请重新上传商品图后再生成', 'rev_assets_missing');
    if (assets && typeof assets.exists === 'function') {
      const missing = prodImgs.filter((p) => !p || !assets.exists(p));
      if (missing.length) return fail('反推任务的商品图缺失 ' + missing.length + '/' + prodImgs.length + ' 张（' + missing.join('、') + '），已拦下未建任务、未扣费。请重新上传缺失商品图后再生成', 'rev_assets_missing');
    }
  }
  if (Array.isArray(res.segmentSeconds) && res.segmentSeconds.length) {
    const declared = res.segmentSeconds.map((d) => Math.round(Number(d) || 0));
    if (declared.length !== segSeconds.length || declared.some((d, i) => d !== segSeconds[i])) {
      return fail('反推 segmentSeconds 与 segments 不一致，已拦下未建任务、未扣费，请重新反推', 'rev_segment_mismatch');
    }
  }
  const totalSeconds = segSeconds.reduce((a, b) => a + b, 0);
  /* 段总和与源时长偏差：容差 max(2秒, 源时长5%)，超差拦截；
     容差内明示 deviationSeconds（如 99 vs 100.4 缺口1.4秒） */
  const deviation = Math.round((dur - totalSeconds) * 10) / 10;
  const tolerance = Math.max(2, dur * 0.05);
  if (Math.abs(deviation) > tolerance) {
    return fail('反推段总时长 ' + totalSeconds + ' 秒与源视频 ' + dur + ' 秒偏差 ' + deviation + ' 秒（超容差 ' + tolerance.toFixed(1) + ' 秒），已拦下未建任务、未扣费，请重新反推', 'rev_duration_deviation');
  }
  return { ok: true, resultSchemaVersion: 2, segmentSeconds: segSeconds,
    segmentPrompts: res.segments.map((sg) => String(sg.prompt)),
    totalSeconds, deviationSeconds: deviation, sourceDuration: dur,
    prodImgs: kd.useProd ? prodImgs.slice(0, 9) : [], useProd: !!kd.useProd };
}
/* IPC 入口守卫（main 的 estimate-gen/create-tasks 实际调用同一函数）：
   校验不过直接返回拦截结果，绝不调用 estimate/create 回调；
   校验通过才把快照段参数交给回调。行为测试用可递增 mock 计数验证。 */
function guardRevIpc(tasks, revSourceTaskId, model, exists, proceed) {
  const src = (tasks || []).find((t) => t && t.id === revSourceTaskId);
  const v = validateRevForGeneration(src, model, { exists });
  if (!v.ok) return { ok: false, error: v.error, code: v.code, blocked: true };
  return proceed(v, src);
}
/* 实际请求校验：合法来源也不能带空 prompt/任意 duration/任意 refImages。
   返回规范化请求：refImages 强制用快照 prodImgs，逐段 prompt/时长用快照。 */
function validateRevRequest(tasks, draft, model, exists) {
  const kd = (draft && draft.kindData) || {};
  const revId = (draft && draft.revSourceTaskId) || kd.revSourceTaskId;
  const src = (tasks || []).find((t) => t && t.id === revId);
  const v = validateRevForGeneration(src, model, { exists });
  if (!v.ok) return v;
  const prompt = String(kd.prompt || (draft && draft.prompt) || '');
  if (!prompt.trim()) return { ok: false, code: 'rev_request_prompt', error: '反推重新生成提示词为空，已拦下未建任务、未扣费' };
  const m = model || {};
  const hasSegs = Array.isArray(kd.segmentPrompts) && kd.segmentPrompts.length > 0;
  let duration = Math.round(Number(draft && draft.duration) || 0);
  if (hasSegs) {
    duration = v.totalSeconds; /* 逐段以快照为准覆盖 */
  } else {
    const cap = m.segmentSeconds || m.secondsMax || 30;
    if (!(duration > 0) || duration > Math.min(v.totalSeconds, cap)) {
      return { ok: false, code: 'rev_request_duration', error: '反推单段时长 ' + duration + ' 秒不合法（须 1–' + Math.min(v.totalSeconds, cap) + ' 秒），已拦下未建任务、未扣费' };
    }
    if (m.fixedSeconds && duration !== m.fixedSeconds) return { ok: false, code: 'rev_request_duration', error: '反推单段时长与模型固定秒数不一致，已拦下未建任务、未扣费' };
    if (Array.isArray(m.secondsAllowed) && m.secondsAllowed.length && m.secondsAllowed.map(String).indexOf(String(duration)) === -1) {
      return { ok: false, code: 'rev_request_duration', error: '反推单段时长不在模型允许秒数内，已拦下未建任务、未扣费' };
    }
    if (m.secondsMin && duration < m.secondsMin) return { ok: false, code: 'rev_request_duration', error: '反推单段时长低于模型最短秒数，已拦下未建任务、未扣费' };
  }
  return { ok: true, source: src, validation: v, prompt, duration,
    refImages: v.prodImgs.map((pp) => ({ path: pp })),
    segmentPrompts: hasSegs ? v.segmentPrompts : null,
    segmentSeconds: hasSegs ? v.segmentSeconds : null };
}
/* 执行前复检：已创建 revRegen 任务在 start/drain/run 前再验来源快照 */
function guardRevStart(tasks, task, model, exists) {
  const kd = (task && task.kindData) || {};
  if (!kd.revRegen && !kd.revSourceTaskId) return { ok: true, skipped: true };
  const draft = { duration: task.duration || task.sourceDuration || (Array.isArray(task.segments) ? task.segments[0] : 0) || 0, revSourceTaskId: kd.revSourceTaskId,
    kindData: { prompt: kd.prompt, segmentPrompts: kd.segmentPrompts, revSourceTaskId: kd.revSourceTaskId } };
  return validateRevRequest(tasks, draft, model, exists);
}
module.exports = { RESULT_SCHEMA_VERSION, schemaVersionOf, validateRevForGeneration, legacyFeeNote, guardRevIpc, validateRevRequest, guardRevStart };

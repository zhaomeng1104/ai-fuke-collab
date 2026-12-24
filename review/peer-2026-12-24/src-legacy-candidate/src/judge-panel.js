'use strict';
/**
 * AI 批量复刻 — 判官团七维质检（结构层，不调接口、不花钱）
 *
 * 经验落地（2026-12-18 GitHub 学习）：成片质检按七维逐段打分，
 * 缺陷分三级（硬伤/应改/品味），只重做坏段、不整条重跑；
 * 挑刺必须引用原句（原片台词/字幕/提示词原文），不许空口说"不好"。
 *
 * 本模块只做结构、校验、汇总与判官提示词生成；真正看片打分由
 * 调用方（AI 看图/人工）填入分数与缺陷后用 evaluatePanel 汇总。
 * 没填分 = 未评，绝不伪造分数、绝不把未评说成通过。
 */

/* 七维：key 稳定标识（存档/接口用），label 给用户看，weight 合计 1。
   人物商品权重最高（换人换产品是复刻的命），文字次之（字幕乱码是
   历史翻车重灾区），品味类维度权重低。 */
const DIMENSIONS = [
  { key: 'visual', label: '画面', weight: 0.14, desc: '清晰度、曝光、色彩、构图与原片是否一致，有无糊帧/黑帧/变形' },
  { key: 'temporal', label: '时序', weight: 0.12, desc: '镜头顺序、节奏卡点、字幕/动作出现时机与原片时间轴是否对齐' },
  { key: 'script', label: '脚本遵循', weight: 0.16, desc: '台词逐字、卖点、替换条款是否按脚本/提示词执行，有无漏句改句' },
  { key: 'subject', label: '人物商品', weight: 0.20, desc: '人物是否换对且全程同一人，商品是否换对、包装标签是否走样，有无漏换' },
  { key: 'action', label: '动作', weight: 0.12, desc: '动作姿态、运镜路径、口型与原片是否一致，有无多余/缺失动作' },
  { key: 'continuity', label: '连续性', weight: 0.12, desc: '段与段衔接（人物位置/场景/光线/服装）、段内场景是否漂移跳变' },
  { key: 'text', label: '文字', weight: 0.14, desc: '字幕逐字是否正确、有无乱码错字、花字/水印/Logo 是否按要求清除或保留' },
];
const DIMENSION_KEYS = DIMENSIONS.map((d) => d.key);
const DIMENSION_BY_KEY = {};
for (const d of DIMENSIONS) DIMENSION_BY_KEY[d.key] = d;

/* 缺陷分级：硬伤=必须重做本段；应改=建议只重做本段；品味=可接受不重做。
   rank 越小越严重，排序与汇总都按它。 */
const SEVERITIES = {
  hard: { key: 'hard', label: '硬伤', rank: 0, action: '必须重做本段' },
  shouldFix: { key: 'shouldFix', label: '应改', rank: 1, action: '建议只重做本段' },
  taste: { key: 'taste', label: '品味', rank: 2, action: '可接受，不重做' },
};
/* 中文分级名也认（AI 判官常直接输出中文），统一归一到 key。 */
const SEVERITY_ALIASES = { '硬伤': 'hard', '应改': 'shouldFix', '品味': 'taste', hard: 'hard', shouldFix: 'shouldFix', should_fix: 'shouldFix', taste: 'taste' };
const DIMENSION_ALIASES = {};
for (const d of DIMENSIONS) { DIMENSION_ALIASES[d.key] = d.key; DIMENSION_ALIASES[d.label] = d.key; }

const PASS_SCORE = 85;   // 无硬伤/应改且总分达到此线 = 本段可交付
const REDO_SCORE = 70;   // 低于此线即使没挑出硬伤也建议重做本段

function segIdOf(index) { return 'u' + String(index + 1).padStart(2, '0'); }

function normalizeDimension(v) {
  const k = DIMENSION_ALIASES[String(v || '').trim()];
  return k || null;
}
function normalizeSeverity(v) {
  return SEVERITY_ALIASES[String(v || '').trim()] || null;
}

/**
 * 归一一条缺陷。挑刺引用原句是硬要求：硬伤/应改必须带 quote
 * （原片台词/字幕/提示词原文），没有原句的挑刺不成立——抛错，
 * 不让无依据的缺陷混进报告导致白重做烧钱。品味级可不带原句。
 * 返回 { segId, dimension, dimensionLabel, severity, severityLabel,
 *        quote, evidence, suggestion, timeRange }
 */
function normalizeDefect(raw, segId) {
  if (!raw || typeof raw !== 'object') throw new Error('判官团缺陷格式不对：每条缺陷必须是对象');
  const dimension = normalizeDimension(raw.dimension);
  if (!dimension) throw new Error('判官团缺陷维度不对：「' + (raw.dimension || '') + '」，只能是 ' + DIMENSIONS.map((d) => d.label).join('/'));
  const severity = normalizeSeverity(raw.severity);
  if (!severity) throw new Error('判官团缺陷分级不对：「' + (raw.severity || '') + '」，只能是 硬伤/应改/品味');
  const quote = String(raw.quote || raw.originalQuote || raw.sourceQuote || '').trim();
  if (severity !== 'taste' && !quote) {
    throw new Error('判官团挑刺必须引用原句：' + SEVERITIES[severity].label + '缺陷（' + DIMENSION_BY_KEY[dimension].label + '）没带 quote（原片台词/字幕/提示词原文），不成立');
  }
  return {
    segId: raw.segId || segId || null,
    dimension,
    dimensionLabel: DIMENSION_BY_KEY[dimension].label,
    severity,
    severityLabel: SEVERITIES[severity].label,
    quote,
    evidence: String(raw.evidence || raw.actual || raw.found || '').trim(),
    suggestion: String(raw.suggestion || raw.fix || '').trim(),
    timeRange: String(raw.timeRange || raw.at || '').trim(),
  };
}

/** 归一七维分数：只收 0–100 数字，缺的维度记 null（未评），不补假分。 */
function normalizeScores(raw) {
  const scores = {};
  for (const d of DIMENSIONS) {
    const v = raw ? raw[d.key] : undefined;
    if (v === null || v === undefined || v === '') { scores[d.key] = null; continue; }
    if (typeof v === 'boolean' || (typeof v !== 'number' && typeof v !== 'string')) {
      throw new Error('判官团分数不对：' + d.label + ' 收到 ' + v + '，只能是 0–100');
    }
    const n = Number(v);
    if (!isFinite(n) || n < 0 || n > 100) throw new Error('判官团分数不对：' + d.label + ' 收到 ' + v + '，只能是 0–100');
    scores[d.key] = Math.round(n * 10) / 10;
  }
  return scores;
}

/**
 * 评一段：输入 { segId, index, seconds, scores:{七维}, defects:[...] }
 * 输出段结论：verdict = pass（可交付）/ fix（只重做本段）/
 * redo（必须重做本段）/ unrated（未评完，不下结论）。
 * 判定顺序：有硬伤→redo；未评完→unrated；有应改或总分<85→fix；
 * 总分<70→redo。硬伤优先于未评：已确认坏了就不等打分打完。
 */
function evaluateSegment(input) {
  const seg = input || {};
  const segId = seg.segId || (seg.index !== undefined && seg.index !== null ? segIdOf(seg.index) : null);
  const scores = normalizeScores(seg.scores);
  const defects = (Array.isArray(seg.defects) ? seg.defects : []).map((d) => normalizeDefect(d, segId));
  defects.sort((a, b) => SEVERITIES[a.severity].rank - SEVERITIES[b.severity].rank);
  const rated = DIMENSIONS.filter((d) => scores[d.key] !== null);
  const missing = DIMENSIONS.filter((d) => scores[d.key] === null).map((d) => d.key);
  let total = null;
  if (rated.length) {
    const wSum = rated.reduce((a, d) => a + d.weight, 0);
    total = Math.round((rated.reduce((a, d) => a + scores[d.key] * d.weight, 0) / wSum) * 10) / 10;
  }
  const counts = { hard: 0, shouldFix: 0, taste: 0 };
  for (const d of defects) counts[d.severity]++;
  let verdict, verdictLabel;
  if (counts.hard > 0) { verdict = 'redo'; verdictLabel = '必须重做本段（有硬伤）'; }
  else if (missing.length) { verdict = 'unrated'; verdictLabel = '未评完（缺 ' + missing.map((k) => DIMENSION_BY_KEY[k].label).join('/') + '），不下结论'; }
  else if (total !== null && total < REDO_SCORE) { verdict = 'redo'; verdictLabel = '必须重做本段（总分 ' + total + ' 低于 ' + REDO_SCORE + '）'; }
  else if (counts.shouldFix > 0 || (total !== null && total < PASS_SCORE)) { verdict = 'fix'; verdictLabel = '只重做本段（有应改或总分未达 ' + PASS_SCORE + '）'; }
  else { verdict = 'pass'; verdictLabel = '本段可交付'; }
  return {
    segId, index: (seg.index !== undefined && seg.index !== null) ? seg.index : null,
    seconds: (seg.seconds !== undefined && seg.seconds !== null) ? Number(seg.seconds) : null,
    scores, total, complete: missing.length === 0, missingDimensions: missing,
    defects, defectCounts: counts, verdict, verdictLabel,
    needsRedo: verdict === 'redo' || verdict === 'fix',
  };
}

/**
 * 判官团汇总：输入段数组（每段同 evaluateSegment 输入）。
 * 输出整片结论 + 只重做坏段建议：redoSegments 只列坏段（含原因与
 * 原句引用），keepSegments 列保留段——重做只花坏段的钱，
 * 好段不重跑、不重复扣费。未评段单列，绝不混进通过。
 */
function evaluatePanel(segments) {
  const list = (Array.isArray(segments) ? segments : []).map((s, i) =>
    evaluateSegment({ index: i, ...(s || {}) }));
  const dimensionAverages = {};
  for (const d of DIMENSIONS) {
    const vals = list.map((s) => s.scores[d.key]).filter((v) => v !== null);
    dimensionAverages[d.key] = vals.length
      ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
  }
  const totals = list.map((s) => s.total).filter((v) => v !== null);
  const overall = totals.length
    ? Math.round((totals.reduce((a, b) => a + b, 0) / totals.length) * 10) / 10 : null;
  const defectCounts = { hard: 0, shouldFix: 0, taste: 0 };
  for (const s of list) for (const k of Object.keys(defectCounts)) defectCounts[k] += s.defectCounts[k];
  const redoSegments = list.filter((s) => s.needsRedo).map((s) => ({
    segId: s.segId, index: s.index, verdict: s.verdict, total: s.total,
    reasons: s.defects.filter((d) => d.severity !== 'taste').map((d) => ({
      dimensionLabel: d.dimensionLabel, severityLabel: d.severityLabel,
      quote: d.quote, evidence: d.evidence, suggestion: d.suggestion, timeRange: d.timeRange,
    })),
    note: s.verdictLabel,
  }));
  const keepSegments = list.filter((s) => s.verdict === 'pass').map((s) => s.segId);
  const unratedSegments = list.filter((s) => s.verdict === 'unrated').map((s) => s.segId);
  let verdict, suggestion;
  if (!list.length) { verdict = 'unrated'; suggestion = '没有可评的段，先生成再质检。'; }
  else if (redoSegments.length === list.length) {
    verdict = 'redo-all';
    suggestion = '全部 ' + list.length + ' 段都要重做，先看硬伤原句改提示词/参考图再重跑，别原样整条重抽。';
  } else if (redoSegments.length) {
    verdict = 'partial-redo';
    suggestion = '只重做坏段 ' + redoSegments.map((s) => s.segId).join('、')
      + '，其余 ' + (list.length - redoSegments.length) + ' 段保留不重跑、不重复扣费'
      + (unratedSegments.length ? '；未评段 ' + unratedSegments.join('、') + ' 评完再定' : '') + '。';
  } else if (unratedSegments.length) {
    verdict = 'unrated';
    suggestion = '还有未评段 ' + unratedSegments.join('、') + '，评完七维再下交付结论，不能先报效果好。';
  } else {
    verdict = 'pass';
    suggestion = '七维质检通过（整片 ' + overall + ' 分，无硬伤/应改），可交付。';
  }
  return {
    segments: list, overall, dimensionAverages, defectCounts,
    redoSegments, keepSegments, unratedSegments, verdict, suggestion,
  };
}

/** 建一份空判官报告骨架存进任务：七维全未评、缺陷空，等看片填。 */
function createJudgeReport(opts) {
  const o = opts || {};
  const segs = Array.isArray(o.segments) ? o.segments : [];
  return {
    version: 1,
    taskId: o.taskId || null,
    createdAt: new Date().toISOString(),
    dimensions: DIMENSIONS.map((d) => ({ key: d.key, label: d.label, weight: d.weight })),
    segments: segs.map((sec, i) => ({
      segId: segIdOf(i), index: i,
      seconds: (sec !== null && typeof sec === 'object') ? Number(sec.seconds) : Number(sec),
      scores: normalizeScores(null), defects: [], verdict: 'unrated',
    })),
    verdict: 'unrated',
    suggestion: '判官团未评：逐段看片填七维分数与缺陷（挑刺引用原句）后再汇总。',
  };
}

/** 已有报告且段数一致就保留（不覆盖已填的分数），否则新建骨架。 */
function ensureJudgeReport(existing, opts) {
  const segs = (opts && Array.isArray(opts.segments)) ? opts.segments : [];
  if (existing && Array.isArray(existing.segments) && existing.segments.length === segs.length && segs.length) {
    /* 段数相同不等于同一条片：换任务/改分段后旧分数不能顶替新片
       质检（旧版只比段数，上一版 pass 分数会带到重做版）。 */
    if (opts && opts.taskId && existing.taskId && String(existing.taskId) !== String(opts.taskId)) {
      return createJudgeReport(opts);
    }
    const sameSeconds = existing.segments.every((seg, i) => {
      const want = (segs[i] !== null && typeof segs[i] === 'object') ? Number(segs[i].seconds) : Number(segs[i]);
      const have = Number(seg && seg.seconds);
      return !isFinite(want) || !isFinite(have) || Math.abs(want - have) < 0.01;
    });
    if (sameSeconds) return existing;
  }
  return createJudgeReport(opts);
}

/** 把填好的报告汇总回写：段结论/整片结论/只重做坏段建议一起落盘。 */
function summarizeReport(report) {
  const panel = evaluatePanel((report && report.segments) || []);
  return {
    ...(report || {}),
    segments: panel.segments,
    overall: panel.overall,
    dimensionAverages: panel.dimensionAverages,
    defectCounts: panel.defectCounts,
    redoSegments: panel.redoSegments,
    keepSegments: panel.keepSegments,
    unratedSegments: panel.unratedSegments,
    verdict: panel.verdict,
    suggestion: panel.suggestion,
    summarizedAt: new Date().toISOString(),
  };
}

/**
 * 判官提示词：给 AI 看片判官的逐段指令。要求只输出 JSON，
 * 七维 0–100 分 + 缺陷分级，硬伤/应改必须引用原句（quote），
 * 拿不准的维度宁可低分说明，不许编造没看到的细节。
 */
function buildJudgePrompt(ctx) {
  const c = ctx || {};
  const lines = [];
  lines.push('你是视频复刻判官团，只挑刺、不夸奖。对比原片与成片本段，逐维打分并列缺陷。');
  if (c.segId || c.index !== undefined) lines.push('本段：' + (c.segId || segIdOf(c.index || 0)) + (c.seconds ? '（' + c.seconds + ' 秒）' : ''));
  if (c.scriptLine) lines.push('本段原台词/脚本原文：「' + c.scriptLine + '」');
  if (c.prompt) lines.push('本段生成提示词原文：\n' + c.prompt);
  lines.push('七维（每维 0–100 分）：');
  for (const d of DIMENSIONS) lines.push('- ' + d.key + '（' + d.label + '）：' + d.desc);
  lines.push('缺陷分级：hard=硬伤（漏换/乱码/换错人等，必须重做本段）；shouldFix=应改（明显瑕疵，建议只重做本段）；taste=品味（可接受，不重做）。');
  lines.push('挑刺必须引用原句：hard/shouldFix 缺陷的 quote 字段必填原片台词、原字幕或提示词原文，evidence 写成片实际看到的样子，suggestion 写怎么改；没有原句依据的挑刺不要写。');
  lines.push('只输出 JSON，不要解释：{"scores":{"visual":0,"temporal":0,"script":0,"subject":0,"action":0,"continuity":0,"text":0},"defects":[{"dimension":"subject","severity":"hard","quote":"原句原文","evidence":"成片实际","suggestion":"改法","timeRange":"0:03-0:05"}]}');
  return lines.join('\n');
}

/** 解析判官 JSON（容忍代码围栏/前后废话），归一成段结论；解析不了抛中文错。 */
function parseJudgeResult(text, segCtx) {
  let obj = text;
  if (typeof text === 'string') {
    const start = text.indexOf('{');
    if (start < 0) throw new Error('判官团结果解析失败：没找到 JSON');
    /* 从第一个 { 起逐个试右括号位置：旧版贪婪匹配到最后一个 }，
       JSON 后带一句含 } 的废话就整段解析失败。 */
    let parsed = null; let lastErr = null;
    for (let end = text.indexOf('}', start); end >= 0; end = text.indexOf('}', end + 1)) {
      try { parsed = JSON.parse(text.slice(start, end + 1)); break; }
      catch (e) { lastErr = e; }
    }
    if (!parsed) throw new Error('判官团结果解析失败：JSON 不合法（' + ((lastErr && lastErr.message) || '无完整对象') + '）');
    obj = parsed;
  }
  if (!obj || typeof obj !== 'object') throw new Error('判官团结果解析失败：结果不是对象');
  return evaluateSegment({ ...(segCtx || {}), scores: obj.scores, defects: obj.defects });
}

module.exports = {
  DIMENSIONS, DIMENSION_KEYS, SEVERITIES, PASS_SCORE, REDO_SCORE,
  normalizeDimension, normalizeSeverity, normalizeDefect, normalizeScores,
  evaluateSegment, evaluatePanel, createJudgeReport, ensureJudgeReport,
  summarizeReport, buildJudgePrompt, parseJudgeResult, segIdOf,
};

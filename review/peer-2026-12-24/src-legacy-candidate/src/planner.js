/**
 * AI 批量复刻 — 分段规划 / 成本估算 / 六段式提示词
 * 规则全部来自短视频复刻 skill（SKILL.md）+ MODEL_PORTS.md 多模型调查：
 *  - 每段时长按所选模型来：MiniMax-H3 只收 5 / 10 / 15 秒；
 *    Seedance 2.5 / Wan 3.0 支持 4–30 / 2–30 秒任意整数秒，可放宽到 30 秒
 *  - 总时长 = 原视频时长，不限总长，靠多段拼接
 *  - 接缝 0.12 秒交叉溶解，不超过 0.25 秒
 *  - 单价：图片 ¥0.044/张；视频固定单价只对 MiniMax-H3 OW 大致成立，
 *    其他模型走 /estimate 预估接口（见 zzai.estimateVideo）
 *  - 中文口播约 5.5–6 字/秒
 *
 * 场景锁定（2026-12-03 汤圆复刻翻车教训）：
 *  市面做法（MiniMax-H3 first-frame / reference-to-video）把身份和构图分开：
 *  首帧是视觉 ground truth，决定脸、衣服、光线、镜头视角；人物设定图只能当
 *  身份锚点，绝不能当首帧——拿肖像当首帧，每切一段都会像“选角
 *  画面”，场景被换成灰色影棚背景。所以本文件硬规则：
 *   1. <Picture 1> 永远是原片本段的第一帧（ffmpeg 实抽），不是人物设定图；
 *   2. 出镜人物按用户上传的人物设定图（@角色图）来，没上传就按原片人物；
 *   3. 产品颜色/形状/馅料逐字锁死，禁止改色、禁止加字；
 *   4. 字幕按用户选择：保留就逐字写清位置和原文，去除就禁“底部字幕条”
 *      等具体位置，绝不编新屏上文字。
 */
const models = require('./models');
const media = require('./media');
// 全片统一场景锁定句（N-02 第三层）：只写“以原片为准，场景不变”，不写
// 具体场景描述——写具体描述会锁错（原片中途换场景时，第 1 段的场景句会
// 变成错的）。buildPrompt（六段式）与 pipeline（1:1 kindData.prompt）
// 共用这一句；1:1 的版本在 pipeline 里另拼 @视频1 / @图片N 引用。
const SCENE_LOCK_SENTENCE = '场景锁定：本段以原片该段视频为准，场景、地点、光线全程不变，不得换成影棚、纯色背景或其他地点。';
// 场景检测默认阈值（media.detectScenes 实测：0.3 误切、0.4/0.5 都准，默认 0.4）
const SCENE_THRESHOLD_DEFAULT = 0.4;
// 固定每秒单价只对 MiniMax-H3 OW 大致成立（MODEL_PORTS.md §3.4）：
// Seedance 按上游 Token 结算、Wan 3.0 按次区间价，固定单价完全不适用，
// 费用预估改走 /estimate 接口（zzai.estimateVideo）；segCost/costFor 对
// 非 MiniMax 模型返回 null，表示“以预估接口为准”，调用方不得编一个数。
const RATES = { '480p': 0.06, '768p': 0.10, '1080p': 0.15 };
const IMG_PRICE = 0.044;
const CHARS_PER_SEC = 5.5;

/** 短视频分段：按所选模型的最大段长切分。
 *  非整数秒向上补齐（Math.ceil，不是 Math.round）：平台只收整数秒，
 *  16.4 秒按 round 会切成一段 16 秒提交，成片短 0.4 秒（v6 已知 bug，
 *  v7.1/v7.2 没重测，2026-12-09 复现仍在）；ceil 切成 17 秒提交，
 *  装配时按原片时长裁回 16.4 秒（pipeline.trimAndAssemble），成片与原片等长。
 *  费用按实际提交段总长算（见 exactCost 调用处），不按原片时长算。
 *  MiniMax-H3 只收 5/10/15 三档，沿用旧规则（末段不足 5 秒按 5 秒补齐）；
 *  补齐后生成总长可能比原片多不到 5 秒——多出的部分在装配时按原片时长裁掉
 *  （pipeline.trimAndAssemble → media.trimToDuration），成片与原片等长。
 *  Seedance 2.5 / Wan 3.0 支持任意整数秒（分别最长 30 秒），按最大段长
 *  均匀切分，每段都在 [最短，最长] 内；Seedance 2.0 / Fast 最长 15 秒。 */
function planSegments(durationSec, modelKey) {
  if (!durationSec || !isFinite(durationSec) || durationSec <= 0) return null;
  if (modelKey && !models.isKnownModel(modelKey)) return null; // 未知模型不按默认 Wan 切段提交
  const m = models.getModel(modelKey);
  const total = Math.ceil(durationSec);
  // 有 secondsAllowed 的模型（MiniMax 系）只收 5/10/15 三档
  if (m.secondsAllowed) {
    const segs = [];
    let rem = total;
    while (rem > 15) { segs.push(15); rem -= 15; }
    if (rem > 0) {
      if (rem <= 5) segs.push(5);
      else if (rem <= 10) segs.push(10);
      else segs.push(15);
    }
    return segs;
  }
  // 任意整数秒模型：均匀切成 n 段，每段 ≤ maxSeg、≥ minSeg
  const maxSeg = m.secondsMax;
  const minSeg = m.secondsMin;
  if (total <= minSeg) return [Math.max(total, minSeg)];
  const n = Math.ceil(total / maxSeg);
  const base = Math.floor(total / n);
  const extra = total - base * n;
  const segs = [];
  for (let i = 0; i < n; i++) segs.push(base + (i < extra ? 1 : 0));
  return segs;
}

function segSum(segs) {
  return segs ? segs.reduce((a, b) => a + b, 0) : 0;
}

/** 整数段长表的累计起始秒（按镜头切分专用）：切点已取整到秒，起始秒就是
 *  前面段长的累加，不用 segOrigStarts 的按比例映射（比例映射会把整数切点
 *  再漂移回小数）。 */
function segIntStarts(segments) {
  const starts = [];
  let acc = 0;
  for (const s of segments || []) { starts.push(acc); acc += s; }
  return starts;
}

/**
 * v7.6 尾段根治（N-01 短尾段缺陷）：末段实际内容短于最短段长时并入前一段；
 * 并入后超上限则把切点往前移、将合并跨度重新均分成两段。
 * segs 是整数段长数组（名义总和 = ceil(durationSec)），末段实际内容 =
 * durationSec - 前面段长之和（ceil 补齐的水分全在末段）。
 * 比如 15.09 秒片子切成 [5,6,3,2]，末段名义 2 秒、实际只有 1.09 秒，
 * 低于 Wan 2 秒下限，模型稳不住镜头就瞎编画面（2026-12-10 用户 04:32
 * 任务结尾：靴子悬浮被编成男人拿靴子）。
 * secondsAllowed 模型（MiniMax 只收 5/10/15）不适用——并段会造出
 * 5/10/15 之外的段长，调用方不得对这类模型调本函数（planSceneSegments
 * 已提前 return null，planSegmentsForVideo 回落处同样守门）。
 * 返回处理后的段长数组（不改原数组）。 */
function fixShortTail(segs, durationSec, minSeg, maxSeg) {
  if (!segs || !segs.length) return segs;
  const out = segs.slice();
  if (out.length < 2) return out;
  const total = out.reduce((a, b) => a + b, 0);
  const actualLast = durationSec - (total - out[out.length - 1]);
  if (actualLast >= minSeg) return out;
  const tail = out.pop();
  const prev = out.pop();
  const merged = prev + tail;
  if (merged <= maxSeg) { out.push(merged); return out; }
  // 并入超上限：切点前移重均分。跨度 > maxSeg ≥ 2*minSeg（Wan 15/2、
  // Seedance 15/4、30/4），均分后每段名义 ≥ minSeg 且 ≤ maxSeg；
  // 末段实际 = 后段名义 - ceil 水分（<1 秒），仍 ≥ minSeg；万一仍不足
  // （极端浮点），宁可留一个超上限段也不要留短尾（与上面兜底同哲学）。
  const base = Math.floor(merged / 2);
  const extra = merged - base * 2;
  const a = base + (extra > 0 ? 1 : 0);
  const b = merged - a;
  const actualB = durationSec - (total - merged + a);
  if (actualB >= minSeg) { out.push(a, b); return out; }
  out.push(merged);
  return out;
}

/**
 * 按镜头切点切分（N-01，纯函数）：durationSec 原片时长（秒），cuts 是
 * media.detectScenes 返回的切点秒数，opts.maxSeg 是本任务的段长上限
 * （Wan 带参考视频 15 秒、Seedance 2.5 edit 30 秒；长视频模式再受 segLen 限）。
 * 规则：
 *  - 切点取整到秒（模型只收整数秒；取整最多偏 0.5 秒，仍在原镜头切换处附近）；
 *  - 切点两侧都必须留够最短段长（minSeg），否则丢弃该切点（比如 20 秒片
 *    19.13 秒的切点只剩 0.87 秒尾巴，并回上一段——尾巴里那次切镜仍在段内，
 *    模型看整段视频时照样能看到）；
 *  - 单镜头超过上限时，在该镜头中间按时间均匀切（退回现在的均匀切分，
 *    只在这种极少数情况下才有段内接缝）；
 *  - 有 secondsAllowed 的模型（MiniMax 只收 5/10/15）不能按镜头切，
 *    返回 null，调用方回落到 planSegments/planLongSegments；
 *  - 没有可用切点也返回 null（调用方回落到按时间均匀切）。
 * 返回整数段长数组，或 null。 */
function planSceneSegments(durationSec, cuts, modelKey, opts) {
  if (!durationSec || !isFinite(durationSec) || durationSec <= 0) return null;
  const m = models.getModel(modelKey);
  if (m.secondsAllowed) return null;
  const total = Math.ceil(durationSec);
  const maxSeg = Math.max(m.secondsMin, Math.min((opts && opts.maxSeg) || m.secondsMax, m.secondsMax));
  const minSeg = m.secondsMin;
  if (total <= minSeg) return [Math.max(total, minSeg)];
  const snapped = Array.from(new Set((cuts || []).map((c) => Math.round(Number(c))))).sort((a, b) => a - b)
    .filter((c) => c > 0 && c < total);
  const bounds = [0];
  for (const c of snapped) {
    const last = bounds[bounds.length - 1];
    // v7.6：尾侧用实际时长算（durationSec），不用 ceil 后的 total——
    // total 是向上取整的，15.09 秒片子 total=16，13.875 秒切点取整 14，
    // 旧条件 total-c=2 刚好过关，末段名义 2 秒、实际只有 1.09 秒，低于
    // Wan 2 秒下限，模型稳不住就瞎编画面（2026-12-10 用户 04:32 任务结尾）。
    if (c - last >= minSeg && durationSec - c >= minSeg) bounds.push(c);
  }
  bounds.push(total);
  if (bounds.length <= 2) return null;
  const segs = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const len = bounds[i + 1] - bounds[i];
    if (len <= maxSeg) { segs.push(len); continue; }
    // 超长单镜头：在镜头中间按时间均匀切
    const n = Math.ceil(len / maxSeg);
    const base = Math.floor(len / n);
    const extra = len - base * n;
    for (let j = 0; j < n; j++) segs.push(base + (j < extra ? 1 : 0));
  }
  // 兜底：取整/切分后万一出现短于最短段长的段，并入邻段（优先并入上一段，
  // 上一段会超上限时改并入下一段；首段只能并入下一段。两边都并入会超上限时
  // 仍并入下一段（宁可超上限一段，也不要留一个短于最短段长的段导致整单校验失败））
  for (let i = 0; i < segs.length; i++) {
    if (segs[i] >= minSeg) continue;
    if (i > 0 && segs[i - 1] + segs[i] <= maxSeg) { segs[i - 1] += segs[i]; segs.splice(i, 1); i--; }
    else if (i < segs.length - 1 && segs[i + 1] + segs[i] <= maxSeg) { segs[i + 1] += segs[i]; segs.splice(i, 1); i--; }
    else if (i < segs.length - 1) { segs[i + 1] += segs[i]; segs.splice(i, 1); i--; }
    else if (i > 0) { segs[i - 1] += segs[i]; segs.splice(i, 1); i--; }
  }
  // v7.6 根治：末段实际内容（不是名义长度）不足 minSeg 时并入前一段，
  // 并入超上限则切点前移重均分（见 fixShortTail）。
  const fixed = fixShortTail(segs, durationSec, minSeg, maxSeg);
  return fixed.length ? fixed : null;
}

/**
 * 按镜头切分的异步入口（N-01）：先调 media.detectScenes 找真实切点，
 * 有切点就按镜头切，没切点/检测失败/模型不支持就回落到按时间均匀切。
 * opts: { threshold（默认 0.4）, maxSeg, long（长视频模式）, segLen }。
 * 返回 { segments, starts, cuts, threshold, sceneSplit }：
 * sceneSplit=true 表示真的按镜头切了，starts 是整数切点累计值；
 * false 表示回落到均匀切，starts 是 segOrigStarts 的比例映射值。
 * 绝不抛错：检测失败 = 回落，不拦生成。 */
async function planSegmentsForVideo(videoPath, durationSec, modelKey, opts) {
  const o = opts || {};
  const m = models.getModel(modelKey);
  const fallback = () => {
    let segments = o.long ? planLongSegments(durationSec, o.segLen || 15, modelKey) : planSegments(durationSec, modelKey);
    /* 任务 57 的教训：回落路径必须同样遵守 maxSeg（1:1 Wan 是 15 秒）。
       零切点视频直接调 planSegments 会按 secondsMax=30 回落成单个 18 秒段，
       随后 refVideoUrlsFor(18) 因 18 > 15 返回 []，视频被静默丢弃。
       超限的段在这里再均匀拆开（[18] → [9,9]），绝不返回超限段。 */
    const maxSeg = o.maxSeg || (o.long && o.segLen ? Math.min(o.segLen, m.secondsMax) : m.secondsMax);
    if (maxSeg && segments && segments.length) {
      const out = [];
      for (const s of segments) {
        if (s <= maxSeg) { out.push(s); continue; }
        const n = Math.ceil(s / maxSeg);
        const base = Math.floor(s / n), extra = s - base * n;
        for (let j = 0; j < n; j++) out.push(base + (j < extra ? 1 : 0));
      }
      segments = out;
      // v7.6：回落路径同样守尾段下限（MiniMax 三档模型除外：并段会造出
      // 5/10/15 之外的段长，MiniMax 末段按 5 秒补齐是既定行为，不动）。
      if (!m.secondsAllowed) segments = fixShortTail(segments, durationSec, m.secondsMin, maxSeg);
    }
    return { segments, starts: segOrigStarts(durationSec, segments), cuts: [], threshold: null, sceneSplit: false };
  };
  if (!videoPath || m.secondsAllowed) return fallback();
  try {
    const threshold = (o.threshold !== undefined && o.threshold !== null) ? Number(o.threshold) : SCENE_THRESHOLD_DEFAULT;
    const cuts = await media.detectScenes(videoPath, threshold);
    const maxSeg = o.maxSeg || (o.long && o.segLen ? Math.min(o.segLen, m.secondsMax) : m.secondsMax);
    const segs = planSceneSegments(durationSec, cuts, modelKey, { maxSeg });
    if (!segs) return fallback();
    return { segments: segs, starts: segIntStarts(segs), cuts, threshold, sceneSplit: true };
  } catch (e) {
    return fallback();
  }
}

/** 长视频模式只接 1 分钟以上的视频：请求 long 但视频不足 60 秒时纠回 short；
 *  不传模式时按时长自动判（>=60 秒 = long，否则 short）。返回 'long' | 'short'。
 *  主进程 create-tasks / update-task 的兜底用同一口径；渲染层长视频页只在
 *  1–300 秒内提交（>300 秒在 longDurInput / longDurWarn 处拦截）。 */
function resolveMode(requested, durationSec) {
  const dur = Number(durationSec) || 0;
  if (requested === 'long') return dur >= 60 ? 'long' : 'short';
  if (requested === 'short') return 'short';
  return dur >= 60 ? 'long' : 'short';
}

/**
 * 长视频分段（与网页版 ai-pi-liang-fu-ke 的 planLongSegments 同口径，段长可选）。
 * 段长选项按所选模型来：MiniMax / Seedance 2.0 / Fast 是 5/10/15，
 * Seedance 2.5 / Wan 3.0 还可以选 20/25/30（见 models.js secondsOptions）。
 * 非整数秒向上补齐（Math.ceil）：16.4 秒按 round 会少 0.4 秒提交，
 * 成片短 0.4 秒；ceil 按 17 秒切，装配时裁回原片时长。
 * MiniMax 段一律钳在 5/10/15：末段不足 5 秒按 5 秒补齐（和短视频
 * planSegments 同规则），生成总长最多比原片多不到 5 秒，装配时按原片时长
 * 裁切，成品与原片等长；分段表里显示的就是可执行的段，不会给用户看一个
 * 跑不起来的 17 秒段。
 * 任意整数秒模型：按目标段长均匀切分，末段不足最短秒数时并入上一段
 * （并入后仍不超过最长秒数，否则重新均匀分配）。
 */
function planLongSegments(durationSec, segLen, modelKey) {
  if (!durationSec || !isFinite(durationSec) || durationSec <= 0) return null;
  if (modelKey && !models.isKnownModel(modelKey)) return null;
  const m = models.getModel(modelKey);
  const allowed = m.secondsOptions || [5, 10, 15];
  const len = allowed.includes(segLen) ? segLen : 15;
  const total = Math.ceil(durationSec);
  // 有 secondsAllowed 的模型（MiniMax 系）只收 5/10/15 三档
  if (m.secondsAllowed) {
    const segs = [];
    let rem = total;
    while (rem > len) { segs.push(len); rem -= len; }
    if (rem > 0) {
      if (rem <= 5) segs.push(5);
      else if (rem <= 10) segs.push(10);
      else segs.push(15);
    }
    return segs;
  }
  if (total <= m.secondsMin) return [Math.max(total, m.secondsMin)];
  const n = Math.ceil(total / len);
  const base = Math.floor(total / n);
  const extra = total - base * n;
  const segs = [];
  for (let i = 0; i < n; i++) segs.push(base + (i < extra ? 1 : 0));
  return segs;
}

/** 长视频每段费用（与网页版同口径）：段时长 × 费率，不含参考图费。
 *  只对 MiniMax 有固定费率；其他模型返回 null（以 /estimate 预估为准）。 */
/* 分辨率档位大小写都认（'480P' 与 '480p' 同价）：旧版大写查不到费率
   回落 ¥0.10/秒，480P 费用直接翻倍虚报。720p 是 MiniMax 768P 的
   纠档前写法，按 768P 费率。 */
function rateFor(quality) {
  const q = String(quality || '').toLowerCase();
  return RATES[q] !== undefined ? RATES[q] : 0.10;
}
function segCost(sec, quality, modelKey) {
  if (modelKey && models.getModel(modelKey).key !== 'minimax') return null;
  return Math.round(Number(sec) * rateFor(quality) * 100) / 100;
}

/** 长视频每段台词分配（与网页版同口径）：按段时长占总时长比例取字符，
 * 向后最多 12 个字符吸附到标点，末段取剩余全部；留空则每段都为空，
 * 表示用原片该段台词逐字复刻，不编台词。 */
function splitScriptLong(script, segments, durationSec) {
  const text = (script || '').replace(/\s+/g, '');
  if (!segments) return [];
  if (!text) return segments.map(() => '');
  const total = durationSec || segSum(segments);
  const punct = /[。！？!?；;，、]/;
  const out = [];
  let pos = 0;
  for (let i = 0; i < segments.length; i++) {
    if (i === segments.length - 1) { out.push(text.slice(pos)); break; }
    let n = Math.round((segments[i] / total) * text.length);
    let end = Math.min(text.length, pos + n);
    // 标点吸附：先在段内后半段找最后一个标点切断（不超预算，末段不会没词）；
    // 段内后半段没有标点，才向后最多看 12 个字符吸附到标点
    let cut = -1;
    for (let j = end - 1; j >= pos + Math.floor(n / 2) && j > pos; j--) {
      if (punct.test(text[j])) { cut = j + 1; break; }
    }
    if (cut > 0) end = cut;
    else {
      for (let j = end; j < Math.min(text.length, end + 12); j++) {
        if (punct.test(text[j])) { end = j + 1; break; }
      }
    }
    out.push(text.slice(pos, end));
    pos = end;
  }
  return out;
}

/** 每段在原片时间轴上的起始秒（生成段按 5/10/15 补齐后，按比例映射回原片时长） */
function segOrigStarts(durationSec, segments) {
  const total = segSum(segments);
  const starts = [];
  let acc = 0;
  for (const s of segments) {
    starts.push(total ? (acc / total) * durationSec : 0);
    acc += s;
  }
  return starts;
}

function costFor(genSec, quality, imgCount, modelKey) {
  if (modelKey && models.getModel(modelKey).key !== 'minimax') return null;
  const rate = rateFor(quality);
  /* imgCount=0 就是 0 张：旧版 (imgCount || 3) 把 0 张算成 3 张图费。 */
  const imgs = (imgCount === undefined || imgCount === null) ? 3 : Number(imgCount) || 0;
  return genSec * rate + imgs * IMG_PRICE;
}

/** 精确时长计费（与网页版 1:1 长视频同口径）：按实际提交段总长 × 费率。
 *  调用方必须传 segSum(segments)（实际提交的秒数），不要传原片精确时长：
 *  16.4 秒的原片实际提交 17 秒（MiniMax 是 15+5=20 秒），按 16.4 秒算
 *  会低估实扣费用。只对 MiniMax 有固定费率；其他模型返回 null
 *  （以 /estimate 预估接口为准，预估本身按提交段逐段问价）。
 *  注意：提交段按 5/10/15 补齐（MiniMax 只收这三个秒数），装配时按原片
 *  裁切；计费按提交段总和，成片按原片时长。
 *  金额用整数分计算（时长先取到 0.1 秒），避免 63.7×0.15 这类浮点误差
 *  （直接 toFixed(2) 会把 ¥9.56 算成 ¥9.55）。 */
function exactCost(durationSec, quality, modelKey) {
  if (!durationSec || !isFinite(durationSec) || durationSec <= 0) return null;
  if (modelKey && models.getModel(modelKey).key !== 'minimax') return null;
  const rateCents = Math.round(rateFor(quality) * 100); // 每秒多少分
  const tenths = Math.round(durationSec * 10); // 时长取到 0.1 秒
  return Math.round(tenths * rateCents / 10) / 100;
}

/** 把口播文案按每段时长切成每段的台词（按字数折算，5.5 字/秒） */
function splitScript(script, segments) {
  const text = (script || '').replace(/\s+/g, '');
  if (!text || !segments) return segments ? segments.map(() => '') : [];
  const out = [];
  let pos = 0;
  for (const dur of segments) {
    const n = Math.round(dur * CHARS_PER_SEC);
    out.push(text.slice(pos, pos + n));
    pos += n;
  }
  if (pos < text.length && out.length) out[out.length - 1] += text.slice(pos);
  return out;
}

function fmtDur(sec) {
  if (sec === null || sec === undefined || !isFinite(sec)) return '';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const pp = (n) => (n < 10 ? '0' : '') + n;
  if (h > 0) return h + '小时' + pp(m) + '分' + pp(s) + '秒';
  if (m > 0) return m + '分' + pp(s) + '秒';
  return s + '秒';
}

function fmtTime(sec) {
  const m = Math.floor(sec / 60), s = sec - m * 60;
  return String(m).padStart(2, '0') + ':' + s.toFixed(1).padStart(4, '0');
}

/**
 * 六段式提示词（Ref2VA 模板，见 skill templates/ref2va_prompt_template.txt）
 * 人像真实感硬规则：matte 肤质、正面漫射光、无顶光/侧光；禁用 dewy / glossy /
 * rosy-red lipstick / defined brows / golden bokeh 等词；服装状态显式锁死。
 * 新增 opts：
 *  productLock {name, colour, shape, filling} — 产品逐字锁死（默认“按 <Picture 1> 原样”）
 *  subtitleMode 'keep' | 'remove' | 'none' — 字幕处理（默认 remove：不要字幕）
 *  segStartSec — 本段在原片时间轴上的起始秒；totalSegments — 全片段数
 *  continuity — 是否有上一段末帧作接续帧（true 时 <Picture 2> 只管动作接续，不管场景）
 *  sceneLock — 多段连续性第三层（N-02）：在提示词开头加全片统一的场景锁定句
 *    （SCENE_LOCK_SENTENCE，只写“以原片为准，场景不变”，不写具体场景描述） */
function buildPrompt(opts) {
  const {
    segmentIndex, segmentSeconds, scriptLine, ratio, hasRoleRef,
    posA, outfitA, changes, keepTexts,
    productLock, subtitleMode, watermarkMode, bgmMode, segStartSec, totalSegments, continuity,
    sceneLock,
  } = opts;
  const dur = segmentSeconds;
  const segNo = segmentIndex + 1;
  const total = totalSegments || 1;
  const startLabel = segStartSec !== undefined && segStartSec !== null ? fmtTime(segStartSec) : '';
  const keep = changes && changes.sceneText === '保留';
  const subMode = subtitleMode || (changes && changes.subtitle === '烧录字幕' ? 'keep' : changes && changes.subtitle === '重新排版' ? 'keep' : 'remove');
  const subtitleRule = subMode === 'keep'
    ? 'Burned-in subtitles are kept exactly as in the original video: same wording, same position at the bottom of the frame, same colour and size. The subtitle text is the dialogue itself, word for word, and no other on-screen text is added.'
    : 'No subtitles, no captions, no subtitle bar, no caption text near the bottom of the frame, and no added on-screen lettering of any kind appear at any time. Do NOT invent any new text, slogan, price tag or selling-point card.';
  // 水印 / 背景音乐：按改动清单的开关写（默认 AI 去除 / 去除；老任务没有这两项时也默认去除，和原来行为一致）
  const wmMode = watermarkMode || (changes && changes.watermark === '保留原水印' ? 'keep' : 'remove');
  const bgMode = bgmMode || (changes && changes.bgm === '保留原 BGM' ? 'keep' : 'remove');
  const watermarkRule = wmMode === 'keep'
    ? 'Any watermark or logo present in the original video is kept exactly as in the original: same position, same size, same opacity.'
    : 'No watermark, no logo and no platform mark appear anywhere in the frame at any time.';
  const musicLine = bgMode === 'keep'
    ? 'The original background music is kept: the same track, same volume balance under the voice, continuous through the segment.'
    : 'No background music at any time.';
  const soundscapeLine = bgMode === 'keep'
    ? 'quiet ambience of the location shown in <Picture 1> plus the original background music kept at its original level under the voice; the newly generated voice is the only speech and is mixed as the target video\'s final audio track.'
    : 'quiet ambience of the location shown in <Picture 1>; the newly generated voice is the only speech and is mixed as the target video\'s final audio track. No music, no BGM and no soundtrack of any kind are present at any moment.';
  const nonDiegeticLine = bgMode === 'keep'
    ? 'The original background music from the source video is kept as the only music, at the same level as in the original; no other music, jingle or soundtrack is added.'
    : 'There is absolutely NO music in this video: no background music, no BGM, no underscore, no instrumental bed, no soundtrack, no jingle, no singing, no humming, no percussion and no beat of any kind, at any moment. The audio track carries only the presenter\'s dry close-miked voice plus the quiet natural ambience of the location; nothing is mixed underneath it.';
  const sceneTextRule = keep
    ? `Its front label is printed text that must be kept exactly as shown in <Picture 1> and readable at all times: ${(keepTexts || []).map((t) => `"${t}"`).join(', ') || '"as printed"'}. Every character stays in place, in the same typeface, orientation and colour, whenever the product is visible.`
    : `The only text anywhere in the frame is the product's own printed label described below; ${subtitleRule}`;
  const lock = productLock || {};
  const productLine = `<Subject 2> is THE PRODUCT OR KEY PROP exactly as shown in <Picture 1>${lock.name ? `, a ${lock.name}` : ''}${lock.colour ? `, colour ${lock.colour}` : ''}${lock.shape ? `, shape ${lock.shape}` : ''}${lock.filling ? `, filling ${lock.filling}` : ''}. Its colour, shape, size and packaging must NEVER change: do not recolour it, do not reshape it, do not swap it for a different-coloured version of the same food. ${sceneTextRule}`;
  const personLine = hasRoleRef
    ? `<Subject 1> is the person defined by the uploaded role reference image (@角色图): the SAME face as the role image, wearing ${outfitA || 'exactly the clothes shown in <Picture 1>, fully buttoned up to the collar, chest completely covered'}, standing and moving exactly as the person in <Picture 1>. The role image only defines WHO the on-camera person is; it does NOT define the scene, the clothes or the location — <Picture 1> does.`
    : `<Subject 1> is the person IN <Picture 1>: the SAME face, SAME hairstyle and SAME clothes as <Picture 1>, wearing ${outfitA || 'exactly the clothes shown in <Picture 1>, fully buttoned up to the collar, chest completely covered'}. No role reference image was uploaded, so the person follows the original video exactly.`;
  const realism = `Skin is matte with visible natural texture and pores, no shine, no oily highlights. Lighting is diffuse light from the camera direction, straight on, no top light, no side light, no studio spotlight, no grey studio backdrop, no plain background. The background is exactly the location shown in <Picture 1> — the same street, shop, stall, crowd and signs — never a studio, never a plain wall, never a grey backdrop. The presenter looks clean, bright and even-toned, healthy and rested, with clear bright eyes. Lips are matte and natural, eyebrows are soft and natural.`;

  const body = [
    'subject_definitions:',
    `<Picture 1> is the exact opening frame of the target video, extracted from the ORIGINAL video at ${startLabel || 'the start of this segment'} (segment ${segNo} of ${total}). It is the visual ground truth for this segment: face, clothing, location, camera framing, lighting and product are all taken from it.`,
    continuity ? '<Picture 2> is the last frame of the previous GENERATED segment, included ONLY so the motion continues smoothly from the previous segment. It does not define the scene, the person or the product — <Picture 1> does.' : '',
    personLine,
    productLine,
    '<Audio 1> is a voice reference only: it carries the vocal timbre, pitch range, accent, speaking pace and delivery manner of the speaker. It is not the target video\'s audio track -- the target video\'s speech is newly spoken by the speaker from the dialogue text given below, in that same voice.',
    '',
    'summary:',
    `[keyframe completion + reference generation + newly generated voice] The target video is a ${dur}-second vertical ${ratio} e-commerce video (segment ${segNo} of ${total} of the full film). It begins exactly from <Picture 1> and holds that exact opening composition: the same person, the same location, the same camera framing as <Picture 1>. The action continues from where <Picture 1> left off — the person keeps doing what they were doing in the original video at this moment (eating, talking, serving), in the same place, with the same product. <Subject 2> is the product featured. <Subject 1> speaks the copy below on camera. ${keep ? 'Product label text is kept exactly as printed.' : subtitleRule}`,
    '',
    'retention_analysis:',
    `<Picture 1> (first frame, original video ${startLabel || ''}): fully_preserved - the target video opens on this exact frame, same composition, same person, same location, same lighting, same product; every subsequent frame is newly generated from it and no source video pixels exist in the output. The location is NEVER replaced by a studio, a grey backdrop or a plain wall.`,
    '<Subject 1>: fully_preserved - facial identity, hairstyle, and clothing remain identical to <Picture 1> in every shot' + (hasRoleRef ? ' (face as in the uploaded role reference image @角色图)' : '') + '. The role image only defines who the person is, never the scene or the clothes.',
    '<Subject 2>: fully_preserved - the shape, colour, and packaging are retained, and the complete printed label text stays correct, sharp and legible in every frame that shows it; the label is never blanked, rewritten or distorted; the product is never recoloured or reshaped.',
    '<Audio 1>: reference - only the vocal timbre, pitch range, accent and delivery style are borrowed. No waveform, no source wording, no source timing and no source audio content is carried into the target video.',
    '',
    'detailed_description:',
    `The target video is a realistic vertical ${ratio} e-commerce video filmed in the exact location shown in <Picture 1>, with the same camera framing as <Picture 1>, purely photographic imagery and stable camera work. ${realism} ${subtitleRule} ${watermarkRule}`,
    `The segment begins exactly from <Picture 1>: the person is in the same position, doing the same action as in the original video at this moment, in the same location, with the same product in hand or on the table. The camera does not cut to a studio talking head, does not move the person against a plain background, and does not change the location. Camera movement is the same as the original shot — handheld and natural, following the action.`,
    `The presenter says, in clear natural Chinese, exactly these lines and nothing more:`,
    `<d>[Chinese] ${scriptLine || '（按原片台词）'}</d> Each phrase is uttered exactly once: no repeated words, no paraphrase, no extra syllables, no filler, no second voice. The presenter begins speaking on the first frame with no silent lead-in and keeps an even natural pace. ${musicLine}`,
    '',
    'overall_soundscape:',
    soundscapeLine,
    '',
    'non_diegetic_music:',
    nonDiegeticLine,
  ].filter((l) => l !== '').join('\n');
  // N-02 第三层：多段任务每段提示词开头加全片统一的场景锁定句（只写
  // “以原片为准，场景不变”，不写具体场景描述，防锁错）
  return sceneLock ? SCENE_LOCK_SENTENCE + '\n' + body : body;
}

module.exports = { RATES, IMG_PRICE, rateFor, planSegments, planLongSegments, resolveMode, segCost, splitScriptLong, segSum, segOrigStarts, segIntStarts, planSceneSegments, planSegmentsForVideo, fixShortTail, SCENE_LOCK_SENTENCE, SCENE_THRESHOLD_DEFAULT, costFor, exactCost, splitScript, fmtDur, fmtTime, buildPrompt };

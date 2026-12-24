'use strict';
/* 视频反推纯逻辑（v7.15.33）：整视频结构化分析提示词/解析、对白对齐、
   逐段提示词包编译、旧提示词时长裁剪。全部纯函数可测，0付费。
   背景：旧版每镜1帧+一句话描述、dialogue恒空、buildRevResult机械拼接，
   且重新生成把100.4秒23镜提示词整段塞进15秒任务（实测坏片根因）。 */

function buildAnalysisPrompt(shots, kd) {
  const table = (shots || []).map((s) => '分镜' + s.index + ' ' + Number(s.start).toFixed(1) + 's-' + Number(s.end).toFixed(1) + 's').join('；');
  const prod = kd && kd.prodName ? '用户提供的产品名是「' + kd.prodName + '」，产品身份以此为准，不要自己猜品牌名。' : '不要猜品牌名，看不清的文字写 unknown。';
  return '分析这条带货短视频。已知本机切镜切点（必须按此逐镜分析，不许自己增删镜头）：' + table + '。' + prod
    + '只输出JSON，不要解释，格式：{"global":{"style":"实拍/棚拍/混剪","light":"光线","subtitle":"字幕样式或无","audio":"人声/音乐/环境音构成"},'
    + '"characters":[{"id":"P1","desc":"年龄段性别发型肤色、服装逐件、配饰"}],'
    + '"product":{"desc":"包装形态主色","labelText":"标签文字逐字抄录，看不清写unknown"},'
    + '"shots":[{"index":1,"shotSize":"景别","camera":"机位角度与运镜方向速度","scene":"地点背景陈设光线","characters":["P1"],"action":"动作起止、手里拿什么、表情","productPos":"产品位置与占比","screenText":"画面文字逐字抄录或空"}],'
    + '"structure":"营销节拍：钩子/痛点/演示/对比/促单各占哪几镜，一句话",'
    + '"uncertain":["看不清的项逐条列出，不许想象补齐"]}。'
    + '同一人物跨镜复用同一id，不同人物绝不合并。不要转写对白（对白另行处理）。';
}

function parseAnalysis(content, shots) {
  let txt = String(content || '').trim();
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('整视频分析未返回JSON');
  let data;
  try { data = JSON.parse(m[0]); } catch (e) { throw new Error('整视频分析JSON解析失败'); }
  const byIndex = new Map();
  for (const s of (Array.isArray(data.shots) ? data.shots : [])) {
    if (s && isFinite(Number(s.index))) byIndex.set(Number(s.index), s);
  }
  const chars = new Map((Array.isArray(data.characters) ? data.characters : []).filter(c => c && c.id).map(c => [String(c.id), String(c.desc || '')]));
  let described = 0;
  const shotData = (shots || []).map((sh) => {
    const a = byIndex.get(sh.index);
    if (!a) return { ...sh, desc: '', dialogue: sh.dialogue || '' };
    described++;
    const who = (Array.isArray(a.characters) ? a.characters : []).map(id => chars.get(String(id)) || String(id)).filter(Boolean).join('；');
    const parts = [a.shotSize, a.camera, a.scene, who ? '人物：' + who : '', a.action,
      a.productPos ? '产品：' + a.productPos : '', a.screenText ? '画面文字「' + a.screenText + '」' : '']
      .map(x => String(x || '').trim()).filter(Boolean);
    return { ...sh, desc: parts.join('，'), dialogue: sh.dialogue || '', analysis: a };
  });
  return { data, shotData, described, missing: (shots || []).length - described };
}

/* 对白对齐：segments=[{start,end,text}] 或 lines 文本（mm:ss"台词" 每行）。
   按台词起始秒落入的分镜分配；无时间轴的整段文本不硬分，返回 unassigned。 */
function assignDialogue(shots, asr) {
  let segs = [];
  if (asr && Array.isArray(asr.segments) && asr.segments.length) {
    segs = asr.segments.map(s => ({ start: Number(s.start) || 0, text: String(s.text || '').trim() })).filter(s => s.text);
  } else if (asr && asr.lines) {
    for (const line of String(asr.lines).split(/\n+/)) {
      const m = line.match(/^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*"?(.+?)"?\s*$/);
      if (m && /:/.test(line)) segs.push({ start: (Number(m[1]) || 0) * 60 + Number(m[2]), text: m[3].trim() });
    }
  }
  const out = (shots || []).map(s => ({ ...s, dialogue: s.dialogue || '' }));
  /* 无时间戳整段文本（本地整段转写旧口径）：不硬分到镜，明示未分配，
     台词保留在结果对白栏，不静默丢弃、也不冒充已进逐段提示词。 */
  const plainText = (!segs.length && asr && asr.lines) ? String(asr.lines).trim() : '';
  let assigned = 0;
  for (const seg of segs) {
    const sh = out.find(s => seg.start >= s.start && seg.start < s.end) || (seg.start >= (out.length ? out[out.length - 1].end : 0) ? out[out.length - 1] : null);
    if (sh) { sh.dialogue = sh.dialogue ? sh.dialogue + ' ' + seg.text : seg.text; assigned++; }
  }
  return { shots: out, assigned, total: segs.length, unassignedText: plainText, unassigned: !!plainText };
}

/* 逐段提示词包：每段≤15秒且≤4镜（快切主动切细），长镜单独成段并标注
   只生成前段时长；每段自包含重述锁定段，独立生成不依赖上下文。 */
function compilePromptPack(opts) {
  const o = opts || {};
  const info = o.info || {}; const kd = o.kd || {}; const shots = o.shots || [];
  const dur = Number(info.duration) || 0;
  const ratio = info.width && info.height ? (info.width > info.height ? '16:9' : '9:16') : '9:16';
  const g = (o.analysis && o.analysis.global) || {};
  const prodDesc = o.analysis && o.analysis.product ? String(o.analysis.product.desc || '') : '';
  const lockParts = [
    ratio + '竖屏带货短视频，画面真实自然' + (g.style ? '，' + g.style + '风格' : '') + (g.light ? '，' + g.light : ''),
    kd.prodName ? '产品是「' + kd.prodName + '」' + (kd.prodInfo ? '（' + kd.prodInfo + '）' : '') + (prodDesc ? '，外观：' + prodDesc : '') + '，全程同一产品、包装文字不变' : (prodDesc ? '产品外观：' + prodDesc + '，全程不变' : ''),
    '<Subject 1> 为参考图人物/主体，人物身份与产品外观全程不变；场景、动作、台词以本段逐镜描述为准，不新增人物，不烧录字幕，不加水印，不加多余文字，禁止换装、禁止多余肢体',
  ].filter(Boolean);
  const lock = lockParts.join('；') + '。';
  /* v7.15.35 长镜>15秒拆成多个≤15秒续段（同镜描述+续段标注），尾部
     全部带入，不再 duration 封顶15 静默丢尾；台词只放首续段（无逐句
     时间轴，不编造台词落点），续段明示画面延续同一镜头。 */
  const expanded = [];
  let longShotsSplit = 0;
  for (const sh of shots) {
    const len = Number(sh.end) - Number(sh.start);
    if (len > 15) {
      longShotsSplit++;
      const parts = Math.ceil(len / 15);
      for (let k = 0; k < parts; k++) {
        expanded.push({ ...sh,
          start: +(Number(sh.start) + k * 15).toFixed(1),
          end: +Math.min(Number(sh.end), Number(sh.start) + (k + 1) * 15).toFixed(1),
          desc: (sh.desc || '') + '（长镜第' + (k + 1) + '/' + parts + '续段，画面延续同一镜头不切镜）',
          dialogue: k === 0 ? (sh.dialogue || '') : '',
          longShotPart: (k + 1) + '/' + parts });
      }
    } else expanded.push(sh);
  }
  const groups = [];
  let cur = [];
  for (const sh of expanded) {
    const curDur = cur.length ? cur[cur.length - 1].end - cur[0].start : 0;
    if (cur.length && (cur.length >= 4 || (sh.end - cur[0].start) > 15)) { groups.push(cur); cur = []; }
    cur.push(sh);
    if (sh.end - sh.start > 15) { groups.push(cur); cur = []; }
  }
  if (cur.length) groups.push(cur);
  const segments = groups.map((grp, gi) => {
    const start = grp[0].start, end = grp[grp.length - 1].end;
    const segDur = Math.min(15, Math.max(1, Math.round(end - start)));
    const lines = grp.map((s) => {
      const rel = Math.max(0, s.start - start).toFixed(1) + '-' + Math.min(segDur, s.end - start).toFixed(1) + '秒';
      return rel + '：' + (s.desc || '（该镜未描述）') + (s.dialogue ? '。(S1)[Mandarin] "' + s.dialogue + '"' : '');
    });
    return {
      index: gi + 1, start, end, duration: segDur,
      shotIndexes: grp.map(s => s.index),
      prompt: '生成一段' + segDur + '秒视频。' + lock + '本段共' + grp.length + '个镜头，严格按时间顺序切镜：\n' + lines.join('\n'),
    };
  });
  const prompt = '反推提示词包（原片' + dur.toFixed(1) + '秒 ' + ratio + ' ' + (info.width || '') + '×' + (info.height || '')
    + '，共' + shots.length + '镜，拆' + segments.length + '段逐段生成再拼接'
    + (longShotsSplit ? '；其中 ' + longShotsSplit + ' 个长镜（>15秒）已拆续段、尾部全部带入' : '')
    + '；不要把全部段塞进一次生成）：\n'
    + segments.map(s => '【第' + s.index + '段 · ' + s.duration + '秒 · 原片' + Number(s.start).toFixed(1) + '-' + Number(s.end).toFixed(1) + '秒】\n' + s.prompt).join('\n\n');
  return { lock, segments, prompt, ratio, longShotsSplit };
}

/* 旧提示词时长门禁：解析「分镜 N · a s–b s：…」行，只保留起始<目标
   时长的镜并重映射首行时长；解析不了原样返回并标 cropped=false。 */
function cropPromptForDuration(prompt, targetSec) {
  const text = String(prompt || '');
  const d = Math.max(1, Math.round(Number(targetSec) || 0));
  const lines = text.split(/\n/);
  const shotRe = /^分镜\s*(\d+)\s*·\s*([\d.]+)s[–-]([\d.]+)s/;
  let total = 0, kept = 0, dropped = 0;
  const out = [];
  for (const line of lines) {
    const m = line.match(shotRe);
    if (m) {
      total++;
      if (Number(m[2]) < d) { kept++; out.push(line); } else dropped++;
    } else if (!/保持上述分镜/.test(line)) out.push(line);
  }
  if (!total || !dropped) return { prompt: text, cropped: false, kept: total, dropped: 0, total };
  let head = out.join('\n').replace(/一段[\d.]+秒/, '一段' + d + '秒');
  head += '\n保持上述分镜顺序、动作与节奏，画面真实自然，不加多余文字。';
  return { prompt: head, cropped: true, kept, dropped, total };
}

/** 本地 ASR 按镜切音频计划：每镜窗口向切点前重叠 overlap 秒（默认
   0.25，抓切点处刚开口的台词），窗口尾到本镜结束；首镜不向前越界。
   切点台词归后镜：见 dedupeShotDialogue 把前镜尾部与后镜开头重复的
   片段从前镜删掉。 */
function planShotAudio(shots, durationSec, overlapSec) {
  const overlap = overlapSec === undefined ? 0.25 : Math.max(0, Number(overlapSec) || 0);
  const dur = Number(durationSec) || 0;
  return (shots || []).map((sh, i) => {
    const start = Number(sh.start) || 0, end = Number(sh.end) || start;
    return { index: sh.index || (i + 1), shotStart: start, shotEnd: end,
      cutStart: +Math.max(0, i === 0 ? start : start - overlap).toFixed(3),
      cutEnd: +(dur > 0 ? Math.min(end, dur) : end).toFixed(3) };
  }).filter((w) => w.cutEnd > w.cutStart);
}
/** 切点去重：前镜文本尾部若是后镜文本开头的前缀（重叠窗重复识别），
   从前镜删掉、归后镜；只删≥2字重叠，整句相同也只留后镜一份。 */
function dedupeShotDialogue(texts) {
  const out = (texts || []).map((t) => String(t || '').trim());
  for (let i = 0; i + 1 < out.length; i++) {
    const prev = out[i], next = out[i + 1];
    if (!prev || !next) continue;
    if (prev === next) { out[i] = ''; continue; }
    let cut = 0;
    const maxK = Math.min(prev.length, next.length);
    for (let k = maxK; k >= 2; k--) {
      if (prev.endsWith(next.slice(0, k))) { cut = k; break; }
    }
    if (cut) out[i] = prev.slice(0, prev.length - cut).trim();
  }
  return out;
}

/* v7.15.37 旧版 revResult 迁移：旧结果只有 prompt/structure/shots/lines，
   没有 segments/segmentSeconds。解析 shots 文本（或 prompt 里的分镜行）
   的时间区间+描述，复用 compilePromptPack 重新编译逐段包：修
   9:161080×1920 粘连、时间轴按段重映射、每段≤15秒自包含。
   缺失对白留空不编造；解析不出有效分镜返回 ok:false，调用方必须
   明确拦截提示重新反推，禁止静默走旧裁剪兜底送单。 */
function parseLegacyShots(res) {
  const r = res || {};
  if (Array.isArray(r.shots) && r.shots.length && typeof r.shots[0] === 'object') {
    return r.shots.map((sh, i) => ({ index: Number(sh.index) || i + 1,
      start: Number(sh.start), end: Number(sh.end),
      desc: String(sh.desc || sh.content || '').trim(), dialogue: String(sh.dialogue || '').trim() }))
      .filter(sh => isFinite(sh.start) && isFinite(sh.end) && sh.end > sh.start);
  }
  const texts = [typeof r.shots === 'string' ? r.shots : '', String(r.prompt || '')];
  for (const text of texts) {
    const out = [];
    for (const line of text.split(/\n+/)) {
      const m = line.match(/^分镜\s*(\d+)\s*·\s*([\d.]+)s\s*[–—-]\s*([\d.]+)s\s*[：:]?\s*(.*)$/);
      if (!m) continue;
      let desc = (m[4] || '').trim();
      let dialogue = '';
      const dm = desc.match(/台词[：:]\s*[「"]([^」"]*)[」"]\s*$/);
      if (dm) { dialogue = dm[1].trim(); desc = desc.slice(0, dm.index).trim(); }
      out.push({ index: Number(m[1]), start: Number(m[2]), end: Number(m[3]), desc, dialogue });
    }
    if (out.length) return out.filter(sh => sh.end > sh.start);
  }
  return [];
}
function migrateLegacyRevResult(res, kd) {
  const r = res || {};
  if (Array.isArray(r.segments) && r.segments.length) {
    const segmentSeconds = r.segments.map(sg => Math.round(Number(sg.duration) || 0));
    if (segmentSeconds.every(d => d > 0 && d <= 15)) {
      return { ok: true, migrated: false, result: { ...r, segmentSeconds } };
    }
  }
  const shots = parseLegacyShots(r);
  if (!shots.length || !shots.some(sh => sh.desc)) {
    return { ok: false, migrated: false, error: '旧版反推结果无法迁移（解析不出分镜时间轴），请重新反推后再生成' };
  }
  shots.sort((a, b) => a.start - b.start);
  shots.forEach((sh, i) => { sh.index = i + 1; });
  const info = { ...(r.info || {}) };
  if (!info.duration) info.duration = shots[shots.length - 1].end;
  if (!info.width || !info.height) {
    const wm = String(r.prompt || '').match(/(\d{3,4})\s*[×x]\s*(\d{3,4})/);
    if (wm) { info.width = Number(wm[1]); info.height = Number(wm[2]); }
    else { info.width = 1080; info.height = 1920; }
  }
  const pack = compilePromptPack({ info, kd: kd || {}, shots, analysis: null });
  if (!pack.segments.length) return { ok: false, migrated: false, error: '旧版反推结果迁移后无可用分段，请重新反推后再生成' };
  const shotLines = shots.map(sh => '分镜 ' + sh.index + ' · ' + sh.start.toFixed(1) + 's–' + sh.end.toFixed(1) + 's' + (sh.desc ? '：' + sh.desc : '') + (sh.dialogue ? ' 台词：「' + sh.dialogue + '」' : ''));
  return { ok: true, migrated: true, result: { ...r,
    prompt: pack.prompt, segments: pack.segments,
    segmentSeconds: pack.segments.map(sg => sg.duration), lock: pack.lock,
    shots: shotLines.join('\n'), info, migratedFromLegacy: true,
    legacyPrompt: r.prompt || '' } };
}

module.exports = { buildAnalysisPrompt, parseAnalysis, assignDialogue, compilePromptPack, cropPromptForDuration, planShotAudio, dedupeShotDialogue, parseLegacyShots, migrateLegacyRevResult };

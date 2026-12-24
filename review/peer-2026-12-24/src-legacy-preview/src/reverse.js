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

/* v7.15.37 卡1 旧版显式 opt-in 迁移预览（纯函数，不落盘、不改原件）：
   默认仍定稿A只读拦截；只有用户点「预览迁移」才算这份预览，确认后
   主进程按已存快照重算本函数、全过才建新副本。任一硬校验失败
   ok=false 不得生成：解析覆盖率<100%、时间轴不连续（缺口/重叠/
   倒序/镜号缺失重复/首镜不从0起）、段总时长与源时长偏差超
   max(2秒,源时长5%)（与 revguard 同口径）、目标模型逐段不适配
   （fixedSeconds/secondsAllowed/segmentSeconds上限/secondsMin，
   与 revguard.validateRevForGeneration 同口径）。缺失台词只披露
   镜号列表、不编造、不单独拦截（旧结果台词常为空，迁移留空）。 */
function previewLegacyMigration(res, kd, model) {
  const r = res || {};
  const errors = [];
  const round1 = (n) => Math.round(Number(n) * 10) / 10;
  /* --- 总镜数推断口径：与 parseLegacyShots 同源选择 ---
     shots 数组→数组长度；shots 文本有可解析分镜行→该文本；否则
     prompt 分镜行。文本总镜数=「分镜 N」行数与最大镜号取大（行
     损坏/镜号跳号都进分母）。两处都解析不出时取两处分镜行数大者。 */
  let source = 'none', totalShots = 0, basis = '';
  const shotLineIdx = (text) => {
    const idx = [];
    for (const line of String(text || '').split(/\n+/)) {
      const m = line.match(/^\s*分镜\s*(\d+)/);
      if (m) idx.push(Number(m[1]));
    }
    return idx;
  };
  const timedLineCount = (text) => String(text || '').split(/\n+/)
    .filter((line) => /^分镜\s*(\d+)\s*·\s*([\d.]+)s\s*[–—-]\s*([\d.]+)s/.test(line)).length;
  if (Array.isArray(r.shots) && r.shots.length && typeof r.shots[0] === 'object') {
    source = 'shots-array'; totalShots = r.shots.length;
    basis = '总镜数=旧 shots 数组长度 ' + totalShots + '；解析镜数=时间区间有效且有描述/台词的唯一镜号数';
  } else {
    const shotsText = typeof r.shots === 'string' ? r.shots : '';
    const promptText = String(r.prompt || '');
    let chosen = null;
    if (timedLineCount(shotsText) > 0) { chosen = shotsText; source = 'shots'; }
    else if (timedLineCount(promptText) > 0) { chosen = promptText; source = 'prompt'; }
    if (chosen !== null) {
      const idx = shotLineIdx(chosen);
      totalShots = Math.max(idx.length, idx.length ? Math.max.apply(null, idx) : 0);
      basis = '总镜数=旧 ' + source + ' 文本「分镜 N」行数(' + idx.length + ')与最大镜号('
        + (idx.length ? Math.max.apply(null, idx) : 0) + ')取大=' + totalShots
        + '；解析镜数=时间区间有效且有描述/台词的唯一镜号数';
    } else {
      totalShots = Math.max(shotLineIdx(shotsText).length, shotLineIdx(promptText).length);
      basis = '旧 shots/prompt 都解析不出带时间区间的分镜行；总镜数=两处「分镜 N」行数大者=' + totalShots;
    }
  }
  const shots = parseLegacyShots(r);
  const timeValidIdx = new Set(shots.map((sh) => sh.index));
  const fullyIdx = new Set(shots.filter((sh) => sh.desc || sh.dialogue).map((sh) => sh.index));
  const undescribedIndexes = shots.filter((sh) => !sh.desc && !sh.dialogue).map((sh) => sh.index);
  const seenOnce = new Set(), duplicateIndexes = [];
  for (const sh of shots) {
    if (seenOnce.has(sh.index) && duplicateIndexes.indexOf(sh.index) === -1) duplicateIndexes.push(sh.index);
    seenOnce.add(sh.index);
  }
  const missingIndexes = [];
  for (let i = 1; i <= totalShots; i++) if (!timeValidIdx.has(i)) missingIndexes.push(i);
  const parsedShots = fullyIdx.size;
  const coverage = {
    ok: totalShots > 0 && parsedShots >= totalShots && !duplicateIndexes.length,
    parsedShots, timeParsedShots: timeValidIdx.size, totalShots,
    ratio: totalShots > 0 ? parsedShots / totalShots : 0,
    percent: totalShots > 0 ? Math.round(parsedShots / totalShots * 1000) / 10 : 0,
    source, basis, missingIndexes, undescribedIndexes, duplicateIndexes,
  };
  if (!coverage.ok) {
    errors.push('解析覆盖率 ' + parsedShots + '/' + totalShots + '（' + coverage.percent + '%）未达 100%'
      + (missingIndexes.length ? '，缺失/损坏镜号 ' + missingIndexes.join('、') : '')
      + (undescribedIndexes.length ? '，无描述镜号 ' + undescribedIndexes.join('、') : '')
      + (duplicateIndexes.length ? '，重复镜号 ' + duplicateIndexes.join('、') : '')
      + '，不得迁移生成，请重新反推');
  }
  /* --- 缺失台词：披露不拦截 --- */
  const missingList = shots.filter((sh) => !sh.dialogue)
    .map((sh) => ({ index: sh.index, start: sh.start, end: sh.end }));
  const linesPresent = !!String(r.lines || '').trim();
  const missingDialogue = {
    count: missingList.length, totalShots: shots.length, list: missingList,
    indexes: missingList.map((x) => x.index), linesPresent,
    note: missingList.length
      ? '缺失台词 ' + missingList.length + ' 镜（镜号 ' + missingList.map((x) => x.index).join('、')
        + '），迁移不编造台词、该镜提示词无台词' + (linesPresent ? '；旧对白栏有文本但未按镜分配，不硬分落点' : '')
      : '每镜都有台词',
  };
  /* --- 时间轴连续性（按旧结果原始顺序查，容差0.15秒吸收0.1秒取整） --- */
  const EPS = 0.15;
  const issues = [];
  if (!shots.length) issues.push({ type: 'empty', message: '解析不出任何分镜时间轴' });
  if (shots.length && shots[0].start > EPS) {
    issues.push({ type: 'start_gap', index: shots[0].index, gapSeconds: round1(shots[0].start),
      message: '首镜从 ' + round1(shots[0].start) + 's 开始，0–' + round1(shots[0].start) + 's 无分镜覆盖' });
  }
  if (shots.length && shots[0].start < -EPS) {
    issues.push({ type: 'negative_start', index: shots[0].index,
      message: '首镜起始为负数 ' + round1(shots[0].start) + 's' });
  }
  for (let i = 1; i < shots.length; i++) {
    const prev = shots[i - 1], cur = shots[i];
    if (cur.index === prev.index) {
      issues.push({ type: 'duplicate_index', index: cur.index, message: '镜号 ' + cur.index + ' 重复出现' });
    } else if (cur.index < prev.index || cur.start < prev.start - EPS) {
      issues.push({ type: 'out_of_order', index: cur.index, prevIndex: prev.index,
        message: '分镜 ' + cur.index + '（' + round1(cur.start) + 's）排在分镜 ' + prev.index
          + '（' + round1(prev.start) + 's）之后，顺序倒置' });
    } else {
      if (cur.index > prev.index + 1) {
        issues.push({ type: 'index_gap', index: cur.index, prevIndex: prev.index,
          message: '镜号从 ' + prev.index + ' 跳到 ' + cur.index + '，中间镜缺失' });
      }
      const gap = cur.start - prev.end;
      if (gap > EPS) {
        issues.push({ type: 'gap', index: cur.index, prevIndex: prev.index, gapSeconds: round1(gap),
          message: '分镜 ' + prev.index + ' 结束 ' + round1(prev.end) + 's 与分镜 ' + cur.index
            + ' 开始 ' + round1(cur.start) + 's 之间缺口 ' + round1(gap) + 's' });
      } else if (gap < -EPS) {
        issues.push({ type: 'overlap', index: cur.index, prevIndex: prev.index, overlapSeconds: round1(-gap),
          message: '分镜 ' + cur.index + ' 开始 ' + round1(cur.start) + 's 早于分镜 ' + prev.index
            + ' 结束 ' + round1(prev.end) + 's，重叠 ' + round1(-gap) + 's' });
      }
    }
  }
  const timeline = {
    ok: issues.length === 0, issues, toleranceSeconds: EPS,
    firstStart: shots.length ? shots[0].start : null,
    lastEnd: shots.length ? shots[shots.length - 1].end : null,
    shotCount: shots.length,
  };
  if (!timeline.ok) errors.push('时间轴不连续：' + issues.map((x) => x.message).join('；') + '，不得迁移生成，请重新反推');
  /* --- 迁移段预览（复用 migrateLegacyRevResult，不改原件） --- */
  const alreadyNew = Number(r.resultSchemaVersion) >= 2
    && Array.isArray(r.segments) && r.segments.length > 0;
  let segments = [];
  if (alreadyNew) {
    errors.push('已是新版逐段结果，无需旧版迁移');
  } else {
    const mig = migrateLegacyRevResult(r, kd || {});
    if (!mig.ok) errors.push(mig.error || '旧版反推结果无法迁移，请重新反推后再生成');
    else segments = (mig.result.segments || []).map((sg, i) => ({
      index: sg.index || i + 1, start: sg.start, end: sg.end,
      duration: Math.round(Number(sg.duration) || 0),
      shotIndexes: Array.isArray(sg.shotIndexes) ? sg.shotIndexes.slice() : [],
      prompt: String(sg.prompt || ''),
    }));
  }
  /* --- 总时长偏差：段和 vs 源时长，容差 max(2s,5%) 同 revguard --- */
  const segmentTotalSeconds = segments.reduce((a, sg) => a + sg.duration, 0);
  let sourceDuration = Number(r.info && r.info.duration) || Number(kd && kd.sourceDuration)
    || Number(kd && kd.duration) || 0;
  let sourceDurationBasis = sourceDuration > 0 ? '旧结果 info.duration/任务 sourceDuration' : '';
  if (!(sourceDuration > 0) && shots.length) {
    sourceDuration = shots[shots.length - 1].end;
    sourceDurationBasis = '旧结果无源时长，按末镜结束秒推断（口径较弱）';
  }
  const deviationSeconds = round1(segmentTotalSeconds - sourceDuration);
  const toleranceSeconds = Math.max(2, sourceDuration * 0.05);
  const durationDeviation = {
    ok: sourceDuration > 0 && segments.length > 0 && Math.abs(deviationSeconds) <= toleranceSeconds,
    segmentTotalSeconds, sourceDuration: round1(sourceDuration), sourceDurationBasis,
    deviationSeconds, absDeviationSeconds: Math.abs(deviationSeconds),
    deviationPercent: sourceDuration > 0 ? Math.round(deviationSeconds / sourceDuration * 10000) / 100 : null,
    absPercent: sourceDuration > 0 ? Math.round(Math.abs(deviationSeconds) / sourceDuration * 10000) / 100 : null,
    toleranceSeconds: round1(toleranceSeconds), toleranceNote: '容差 max(2秒, 源时长5%)',
  };
  if (!durationDeviation.ok) {
    errors.push('总时长偏差超限：迁移段和 ' + segmentTotalSeconds + 's vs 源时长 '
      + durationDeviation.sourceDuration + 's，偏差 ' + deviationSeconds + 's（'
      + (durationDeviation.deviationPercent === null ? '—' : durationDeviation.deviationPercent + '%')
      + '），超容差 ' + durationDeviation.toleranceSeconds + 's，不得迁移生成，请重新反推');
  }
  /* --- 目标模型逐段适配（口径同 revguard） --- */
  const m = model || null;
  const cap = m ? (m.segmentSeconds || m.secondsMax || 30) : null;
  const perSegment = segments.map((sg) => {
    const reasons = [];
    if (!m) reasons.push('未选目标模型');
    else {
      if (!(sg.duration > 0) || !sg.prompt.trim()) reasons.push('段时长/提示词损坏');
      if (m.fixedSeconds && sg.duration !== m.fixedSeconds) reasons.push('模型固定 ' + m.fixedSeconds + ' 秒/段，本段 ' + sg.duration + ' 秒');
      if (Array.isArray(m.secondsAllowed) && m.secondsAllowed.length
        && m.secondsAllowed.map(String).indexOf(String(sg.duration)) === -1) {
        reasons.push('模型只收 ' + m.secondsAllowed.join(' / ') + ' 秒，本段 ' + sg.duration + ' 秒');
      }
      if (sg.duration > cap) reasons.push('模型单段最长 ' + cap + ' 秒，本段 ' + sg.duration + ' 秒');
      if (m.secondsMin && sg.duration < m.secondsMin) reasons.push('模型单段最短 ' + m.secondsMin + ' 秒，本段 ' + sg.duration + ' 秒');
    }
    return { index: sg.index, duration: sg.duration, ok: reasons.length === 0, reasons };
  });
  const modelFit = {
    ok: !!m && segments.length > 0 && perSegment.every((x) => x.ok),
    modelKey: m ? (m.key || null) : null, modelName: m ? (m.name || m.key || '') : '',
    fixedSeconds: m && m.fixedSeconds ? m.fixedSeconds : null,
    secondsAllowed: m && Array.isArray(m.secondsAllowed) && m.secondsAllowed.length ? m.secondsAllowed.slice() : null,
    segmentSecondsCap: cap, secondsMin: m && m.secondsMin ? m.secondsMin : null,
    perSegment,
  };
  if (!modelFit.ok) {
    errors.push(!m ? '未选目标模型，无法判定模型适配，不得迁移生成'
      : '目标模型「' + modelFit.modelName + '」逐段不适配：'
        + perSegment.filter((x) => !x.ok).map((x) => '第' + x.index + '段 ' + x.reasons.join('、')).join('；')
        + '，请换可变段长模型后重新预览');
  }
  return { ok: errors.length === 0, errors, coverage, missingDialogue, timeline,
    durationDeviation, modelFit, segments };
}

module.exports = { buildAnalysisPrompt, parseAnalysis, assignDialogue, compilePromptPack, cropPromptForDuration, planShotAudio, dedupeShotDialogue, parseLegacyShots, migrateLegacyRevResult, previewLegacyMigration };

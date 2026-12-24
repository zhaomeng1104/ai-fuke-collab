'use strict';
/**
 * AI 批量复刻 — 付费前预览硬校验（dryRun，不提交、不扣费）
 *
 * 经验落地（2026-12-18 GitHub 学习）：提交付费生成前先 dryRun 预览
 * 并硬校验——提示词全文、镜数/段数、参考图/视频/音频数、费用、
 * 配额上限、台词密度。超限直接阻断并中文报错，绝不先提交再发现
 * 超限/超支（提交了就可能扣费，拦在提交前才不花钱）。
 *
 * 口径：errors = 硬伤，阻断提交；warnings = 提醒，不阻断
 * （台词过密、费用未知无法核配额等）。费用/配额只认调用方给的
 * 已核实数字（预估接口/本地精确价），本模块不编价格。
 */
const models = require('./models');

/* 中文口播正常约 5.5–6 字/秒（planner 同口径）；>6 偏快警告，
   >7.5 过密强警告（口型/时长大概率对不上）。只警告不阻断：
   原片本身语速快时台词密是原片事实，不能拦生成。 */
const DENSITY_WARN = 6;
const DENSITY_STRONG = 7.5;

function countChars(s) {
  return String(s || '').replace(/\s/g, '').length;
}
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
}
function money(v) { return '¥' + Number(v).toFixed(2); }

/**
 * dryRun 预览 + 硬校验。
 * input: {
 *   modelKey, modelName?,
 *   segments: [秒,...]（必填）,
 *   prompts: [每段提示词全文,...] 或 prompt: 全片共用提示词,
 *   lines: [每段台词,...]（台词密度用，可缺）,
 *   shotCount: 镜数（反推切镜数，可缺，缺省=段数）,
 *   imageCount/videoCount/audioCount: 每段参考素材数（或 countsPerSegment 数组）,
 *   estCost: 本次还要付的预估费用（元，可为 null=未知；断点续跑只算
 *     未提交段，已付段不重复拿来卡余额/配额）,
 *   totalEstCost: 全任务预估总价（含已付段/拆解费，只进 preview 展示）,
 *   maxCost / quotaLimit: 本次剩余配额上限（元，可缺）,
 *   balance: 平台余额（元，可缺，给了就硬校验够不够）,
 *   requireCostKnown: true 时费用未知直接阻断（设了配额上限还问不到价，
 *     不能先提交再发现超支）,
 *   genMode: 'parallel'|'serial', requirePrompt: bool,
 *   refTruncationNote: 参考素材截断说明（有就进警告，明示不静默）
 * }
 * 返回 { ok, blocked, errors:[中文], warnings:[中文], preview:{...} }
 * preview 含提示词全文，调用方存任务记录/展示给用户核对。
 */
function buildPreflight(input) {
  const inp = input || {};
  const errors = [];
  const warnings = [];
  const modelKey = inp.modelKey || models.DEFAULT_MODEL_KEY;
  const model = models.getModel(modelKey);
  const modelName = inp.modelName || model.name;
  const segments = (Array.isArray(inp.segments) ? inp.segments : []).map(Number);
  const prompts = Array.isArray(inp.prompts)
    ? inp.prompts.map((p) => String(p || ''))
    : segments.map(() => String(inp.prompt || ''));
  const lines = Array.isArray(inp.lines) ? inp.lines.map((l) => String(l || '')) : [];
  const shotCount = num(inp.shotCount) !== null ? num(inp.shotCount) : segments.length;
  /* v7.15.22 N4：线路/分辨率/比例/变更/对白等 dry-run 校验入参 */
  const provider = inp.provider || model.provider || '';
  const group = inp.group || model.group || '';
  const resolutionRaw = inp.resolution || inp.quality || '';
  const resolution = resolutionRaw ? models.resolutionFor(modelKey, resolutionRaw) : '';
  const ratio = inp.ratio || inp.aspectRatio || '';
  const dialogueNew = inp.dialogue_new !== undefined ? inp.dialogue_new
    : (inp.dialogueNew !== undefined ? inp.dialogueNew : null);
  let estCost = num(inp.estCost);
  // 外部线未传预估时按 models.quoteExternal 同源报价补齐，费用上限才能真拦
  if (estCost === null && models.isExternalModel(modelKey)) {
    const totalSec = segments.reduce((a, b) => a + (Number(b) || 0), 0);
    const q = totalSec > 0 ? models.quoteExternal(modelKey, totalSec) : null;
    if (q) estCost = q.cost;
  }
  const totalEstCost = num(inp.totalEstCost) !== null ? num(inp.totalEstCost) : estCost;
  const quotaLimit = num(inp.maxCost) !== null ? num(inp.maxCost)
    : (num(inp.quotaLimit) !== null ? num(inp.quotaLimit) : num(inp.feeCap));
  const totalFeeCap = num(inp.totalFeeCap) !== null ? num(inp.totalFeeCap) : num(inp.totalMaxCost);
  const balance = num(inp.balance);
  if (inp.modelKey && !models.isKnownModel(inp.modelKey)) {
    errors.push('付费前校验拦下：模型不对（' + inp.modelKey + ' 不在模型表里），未提交、未扣费');
  }
  /* 线路：provider/group 与模型表不一致=填错分组 key/线路，提交必失败或串线扣费 */
  if (models.isKnownModel(modelKey)) {
    if (inp.provider && String(inp.provider) !== String(model.provider || 'zzai')) {
      errors.push('付费前校验拦下：线路不对（选的是 ' + modelName + '，属 ' + (model.provider || 'zzai') + '，收到 provider=' + inp.provider + '），未提交、未扣费');
    }
    if (inp.group && String(inp.group) !== String(model.group || 'zzai')) {
      errors.push('付费前校验拦下：线路分组不对（' + modelName + ' 须用 ' + (model.groupLabel || model.group) + ' key，收到 group=' + inp.group + '），未提交、未扣费');
    }
    if (inp.purpose && !models.modelSupportsPurpose(modelKey, inp.purpose)) {
      errors.push('付费前校验拦下：' + modelName + ' 不支持 ' + inp.purpose + ' 用途，未提交、未扣费');
    }
  }
  /* 分辨率：显式 resolution 必须在模型档位内；quality 别名经
     resolutionFor 映射后核对（如 MiniMax 720p→768P 合法，omni 1080p 不合法） */
  if (resolutionRaw && models.isKnownModel(modelKey)) {
    const avail = (model.resolutions || []).map((r) => String(r).toLowerCase());
    const wanted = String(resolutionRaw).toLowerCase();
    const mapped = String(resolution).toLowerCase();
    const wantedH = parseInt(wanted, 10) || 0;
    const maxH = Math.max(0, ...avail.map((r) => parseInt(r, 10) || 0));
    if ((!avail.includes(wanted) && !avail.includes(mapped)) || wantedH > maxH + 48) {
      errors.push('付费前校验拦下：分辨率 ' + resolutionRaw + ' 不在 ' + modelName + ' 档位（' + (model.resolutions || []).join('/') + '）内，未提交、未扣费');
    } else if (!avail.includes(wanted) && avail.includes(mapped)) {
      warnings.push('分辨率 ' + resolutionRaw + ' 将按 ' + modelName + ' 档位映射为 ' + resolution + ' 提交');
    }
  }
  /* 比例：只认常用画幅，写错比例平台会静默改画幅 */
  if (ratio && !['9:16', '16:9', '1:1', '3:4', '4:3', '21:9', '2:3', '3:2'].includes(String(ratio))) {
    errors.push('付费前校验拦下：比例 ' + ratio + ' 不对（只认 9:16/16:9/1:1/3:4/4:3/21:9），未提交、未扣费');
  }
  /* 总时长：sourceDuration/totalDuration 与分段合计明显对不上=分段口径错 */
  const declaredTotal = num(inp.totalDuration) !== null ? num(inp.totalDuration) : num(inp.sourceDuration);
  if (declaredTotal !== null && declaredTotal <= 0) {
    errors.push('付费前校验拦下：总时长不对（' + declaredTotal + ' 秒），未提交、未扣费');
  }
  if (shotCount < 0) errors.push('付费前校验拦下：镜数不对（' + shotCount + '），未提交、未扣费');
  if (Array.isArray(inp.prompts) && segments.length && inp.prompts.length !== segments.length) {
    errors.push('付费前校验拦下：提示词 ' + inp.prompts.length + ' 段与生成段数 ' + segments.length + ' 对不上，未提交、未扣费');
  }

  /* ---- 段数/段长硬校验 ---- */
  if (!segments.length) errors.push('付费前校验拦下：没有可生成的段（段数为 0），未提交、未扣费');
  segments.forEach((sec, i) => {
    if (!isFinite(sec) || sec <= 0) {
      errors.push('付费前校验拦下：第 ' + (i + 1) + ' 段时长不对（' + sec + ' 秒），未提交、未扣费');
      return;
    }
    const hasRefVideo = (Array.isArray(inp.countsPerSegment)
      ? ((inp.countsPerSegment[i] || {}).videos || 0)
      : (inp.videoCount || 0)) > 0;
    const secErr = models.isKnownModel(modelKey) ? models.validateSeconds(modelKey, sec, hasRefVideo) : null;
    if (secErr) errors.push('付费前校验拦下：第 ' + (i + 1) + ' 段 ' + secErr + '，未提交、未扣费');
    /* 外部线 validateSeconds 对总时长放行（自动分段），但单段不能超
       模型上限：存档段长 60 秒的 Muse Video 2.0 旧版能过校验，
       buildBody 静默钳到 30 秒、参考片段后半截白生成。 */
    if (models.isExternalModel(modelKey) && model.secondsMax && sec > model.secondsMax) {
      errors.push('付费前校验拦下：第 ' + (i + 1) + ' 段 ' + sec + ' 秒超过 ' + modelName + ' 单段上限 '
        + model.secondsMax + ' 秒，未提交、未扣费。请按线路段长重新分段');
    }
  });

  /* ---- 参考素材数硬校验（逐段，超模型上限阻断） ---- */
  const countsPerSegment = segments.map((_, i) => {
    const c = (Array.isArray(inp.countsPerSegment) && inp.countsPerSegment[i]) || {};
    return {
      images: num(c.images) !== null ? num(c.images) : (num(inp.imageCount) || 0),
      videos: num(c.videos) !== null ? num(c.videos) : (num(inp.videoCount) || 0),
      audios: num(c.audios) !== null ? num(c.audios) : (num(inp.audioCount) || 0),
    };
  });
  countsPerSegment.forEach((c, i) => {
    for (const [label, n] of [['参考图', c.images], ['参考视频', c.videos], ['参考音频', c.audios]]) {
      if (!isFinite(n) || n < 0 || !Number.isInteger(n)) {
        errors.push('付费前校验拦下：第 ' + (i + 1) + ' 段' + label + '数量不对（' + n + '），未提交、未扣费');
      }
    }
    const matErr = models.isKnownModel(modelKey) ? models.validateMaterials(modelKey, c.images, c.videos, c.audios) : null;
    if (matErr) errors.push('付费前校验拦下：第 ' + (i + 1) + ' 段 ' + matErr + '，未提交、未扣费');
  });
  /* 素材配额分项：角色图≤9（M5）、场景图≤9，超了明示拦下，不靠下游
     slice 静默丢图。商品图上限与流水线一致：流水线按模型 maxImages
     总量截取并明示（orderRefImages 商品优先），商品图可带满模型
     上限（如 Muse Video 2.0 maxImages=20，17 张商品图合法），
     不能硬卡 9 张误拦；下限保留 9（maxImages 更小的线靠总量截取
     明示，不在此新增硬拦）。roleImageCount 等为提交前原始张数。 */
  const productCap = Math.max(9, model.maxImages || 9);
  for (const [label, v, cap] of [
    ['角色参考图', inp.roleImageCount, 9],
    ['商品参考图', inp.productImageCount, productCap],
    ['场景参考图', inp.sceneImageCount, 9],
  ]) {
    const n = num(v);
    if (n !== null && (!Number.isInteger(n) || n < 0 || n > cap)) {
      errors.push('付费前校验拦下：' + label + ' ' + v + ' 张超过上限 ' + cap + ' 张，未提交、未扣费');
    }
  }
  if (inp.refTruncationNote) warnings.push('参考素材截断明示：' + inp.refTruncationNote);

  /* ---- 提示词预览（全文进 preview；空提示词默认警告，
         requirePrompt 时硬拦） ---- */
  prompts.forEach((p, i) => {
    if (!p.trim()) {
      const msg = '第 ' + (i + 1) + ' 段提示词为空，模型只看参考素材生成，效果不可控';
      if (inp.requirePrompt) errors.push('付费前校验拦下：' + msg + '，未提交、未扣费');
      else warnings.push(msg);
    }
  });

  /* 至少一项变更：changes/switches 全 keep/全关 = 白生成一条原片。
     只在调用方给了变更信息或 requireChange 时硬拦（模板/生成类无此概念）。 */
  const changeEntries = [];
  const collectChanges = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      const active = v === true || (typeof v === 'string' && !['keep', 'none', 'off', 'false', ''].includes(v.toLowerCase()))
        || (typeof v === 'number' && v !== 0);
      changeEntries.push({ key: k, active });
    }
  };
  collectChanges(inp.changes); collectChanges(inp.switches); collectChanges(inp.r11Set);
  const hasChangeInfo = changeEntries.length > 0 || inp.hasChange !== undefined || inp.requireChange;
  const activeChanges = changeEntries.filter((c) => c.active).map((c) => c.key);
  /* 视频编辑/延长纯文字提示词就是变更本身（无替换图也合法）：
     editMode/extendMode 明示时不被 hasChange 硬拦。 */
  if ((inp.editMode || inp.extendMode) && !activeChanges.length) {
    activeChanges.push(inp.editMode ? 'edit' : 'extend');
  }
  if (inp.hasChange === true && !activeChanges.length) activeChanges.push('declared');
  if (hasChangeInfo && !activeChanges.length && inp.hasChange !== true) {
    errors.push('付费前校验拦下：没有勾选任何一项变更（人物/产品/场景/字幕/对白至少改一项），未提交、未扣费');
  }
  /* 对白：dialogue_new（新对白全文）≤500字；单段台词>500字同样拦。
     dialogueMode='new' 时 dialogue_new 必填。 */
  const dialogueNewChars = dialogueNew === null ? null : countChars(dialogueNew);
  if (dialogueNewChars !== null && dialogueNewChars > 500) {
    errors.push('付费前校验拦下：新对白 dialogue_new 共 ' + dialogueNewChars + ' 字，超过 500 字上限，未提交、未扣费。请删减到 500 字以内');
  }
  if ((inp.dialogueMode === 'new' || inp.dialogue_mode === 'new') && !dialogueNewChars) {
    errors.push('付费前校验拦下：对白模式选了新对白，但 dialogue_new 为空，未提交、未扣费');
  }
  lines.forEach((line, i) => {
    const c = countChars(line);
    if (c > 500) errors.push('付费前校验拦下：第 ' + (i + 1) + ' 段对白 ' + c + ' 字，超过单段 500 字上限，未提交、未扣费');
  });

  /* ---- 费用/配额硬校验 ---- */
  if (estCost !== null && estCost < 0) errors.push('付费前校验拦下：预估费用为负数（' + money(estCost) + '），口径不对，未提交、未扣费');
  if (quotaLimit !== null && quotaLimit <= 0) errors.push('付费前校验拦下：配额上限设成了 ' + money(quotaLimit) + '，请改成大于 0 的金额，未提交、未扣费');
  if (estCost !== null && quotaLimit !== null && estCost > quotaLimit) {
    errors.push('付费前校验拦下：预估费用 ' + money(estCost) + ' 超过配额上限 ' + money(quotaLimit)
      + '，未提交、未扣费。请调高上限、换便宜线路或缩短时长再提交');
  }
  if (totalFeeCap !== null && totalFeeCap <= 0) errors.push('付费前校验拦下：费用上限设成了 ' + money(totalFeeCap) + '，请改成大于 0 的金额，未提交、未扣费');
  if (totalEstCost !== null && totalFeeCap !== null && totalEstCost > totalFeeCap) {
    errors.push('付费前校验拦下：预计总费用 ' + money(totalEstCost) + ' 超过费用上限 ' + money(totalFeeCap) + '，未提交、未扣费');
  }
  if (estCost !== null && balance !== null && estCost > balance) {
    errors.push('付费前校验拦下：预估费用 ' + money(estCost) + ' 超过平台余额 ' + money(balance)
      + '，未提交、未扣费。请先充值或换便宜线路');
  }
  if (balance !== null && balance < 0) errors.push('付费前校验拦下：平台余额为负数（' + money(balance) + '），请先充值，未提交、未扣费');
  if (estCost === null && inp.requireCostKnown) {
    errors.push('付费前校验拦下：费用预估未知（预估接口未返回金额），已设配额/余额上限时不能先提交再发现超支，未提交、未扣费。请稍后重试预估或取消上限');
  } else if (estCost === null && (quotaLimit !== null || balance !== null)) {
    warnings.push('费用预估未知，无法在提交前核对' + (quotaLimit !== null ? '配额上限 ' + money(quotaLimit) : '余额')
      + '；提交后以平台实扣为准，超限风险自担');
  }
  if (estCost === null) warnings.push('费用预估未知（预估接口未返回金额），提交前无法确认总价，以平台实扣为准');

  /* ---- 台词密度警告（不阻断） ---- */
  const dialogueDensity = segments.map((sec, i) => {
    const line = lines[i] || '';
    const chars = countChars(line);
    const cps = (sec > 0 && chars > 0) ? Math.round((chars / sec) * 10) / 10 : 0;
    let level = 'ok';
    if (cps > DENSITY_STRONG) level = 'strong';
    else if (cps > DENSITY_WARN) level = 'warn';
    if (level === 'strong') {
      warnings.push('台词密度过高：第 ' + (i + 1) + ' 段 ' + chars + ' 字 / ' + sec + ' 秒 = ' + cps
        + ' 字/秒（正常约 5.5–6 字/秒），口型和时长大概率对不上，建议删减台词或加长本段');
    } else if (level === 'warn') {
      warnings.push('台词密度偏高：第 ' + (i + 1) + ' 段 ' + cps + ' 字/秒，语速偏快，注意口型');
    }
    return { seg: i + 1, chars, seconds: sec, charsPerSec: cps, level };
  });

  if (shotCount > 60) warnings.push('镜数 ' + shotCount + ' 超过反推切镜上限 60 镜，超出部分可能被合并，逐镜效果会打折');

  const totalSeconds = segments.reduce((a, b) => a + (isFinite(b) ? b : 0), 0);
  const preview = {
    dryRun: true, submitted: false, charged: false,
    modelKey, modelName, provider, group, groupLabel: model.groupLabel || '',
    resolution: resolution || null, ratio: ratio || null,
    activeChanges, dialogueNewChars,
    roleImageCount: num(inp.roleImageCount), productImageCount: num(inp.productImageCount),
    sceneImageCount: num(inp.sceneImageCount),
    genMode: inp.genMode || 'serial',
    segmentCount: segments.length,
    shotCount,
    segments: segments.slice(),
    totalSeconds,
    prompts: prompts.slice(),
    promptChars: prompts.map((p) => p.length),
    countsPerSegment,
    refCaps: { images: model.maxImages, videos: model.maxVideos, audios: model.maxAudios },
    estCost, totalEstCost, quotaLimit, feeCap: quotaLimit, totalFeeCap, balance,
    dialogueDensity,
    checkedAt: new Date().toISOString(),
  };
  return { ok: errors.length === 0, blocked: errors.length > 0, errors, warnings, preview };
}

/** 硬校验入口：通过返回结果，超限抛中文错（带 code 与 preview 供存档）。 */
function assertPreflight(input) {
  const r = buildPreflight(input);
  if (r.blocked) {
    const e = new Error(r.errors.join('；'));
    e.code = 'PREFLIGHT_BLOCKED';
    e.preflight = r;
    throw e;
  }
  return r;
}

/** 预览一句话摘要（进度条/日志用，不含提示词全文，全文在 preview.prompts）。 */
function formatPreflightSummary(result) {
  const p = (result && result.preview) || {};
  const c0 = (p.countsPerSegment && p.countsPerSegment[0]) || { images: 0, videos: 0, audios: 0 };
  let s = '付费前预览硬校验' + (result && result.blocked ? '未通过' : '通过')
    + '：' + (p.modelName || '') + ' ' + p.segmentCount + ' 段/' + p.shotCount + ' 镜共 ' + p.totalSeconds + ' 秒'
    + '，每段参考图 ' + c0.images + ' 张/视频 ' + c0.videos + ' 个/音频 ' + c0.audios + ' 条'
    + '，预估 ' + (p.estCost !== null && p.estCost !== undefined ? money(p.estCost) : '未知')
    + (p.quotaLimit !== null && p.quotaLimit !== undefined ? '（配额上限 ' + money(p.quotaLimit) + '）' : '');
  if (result && result.warnings && result.warnings.length) s += '；警告：' + result.warnings.join('；');
  return s;
}

module.exports = { buildPreflight, dryRunPreview: buildPreflight, assertPreflight, formatPreflightSummary, countChars, DENSITY_WARN, DENSITY_STRONG };

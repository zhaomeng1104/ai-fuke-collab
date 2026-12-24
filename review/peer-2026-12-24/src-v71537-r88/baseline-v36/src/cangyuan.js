/**
 * AI 批量复刻 — 沧元算力 HappyWan 复刻线（v7.8，用户 2026-12-12 批准接入）
 * 实测结论（2026-12-12 两条 33 秒 1080P 真生成）：
 *  - 模型名 happywan-TE（文档固定传此名；happywan 报 Model is closed，
 *    2026-12-12 真机实测），¥2.50/条，3–45 秒一条直出，
 *    480P/720P/1080P 同价；提交预扣、失败退款。
 *  - 输出时长必须 ≥ 参考视频时长（向上取整），否则被拒（不扣费）。
 *  - 99% 停滞可达约 55 分钟，单条总耗时 48–76 分钟：轮询超时给足 2.5 小时，
 *    超时/中断后凭已存的平台任务号可恢复轮询，不重复提交、不重复扣费。
 *  - 参考素材必须是公网 HTTPS URL：客户端本地文件先经 zzai 上传接口换 URL
 *    再提交沧元（沧元无自带上传接口，2026-12-12 文档核查）。
 *  - 产品正面镜头能换全，俯拍露一小条标签的镜头仍可能漏原品牌（抽奖），
 *    提示词自动带死命令加强，不保证全换。
 */
const models = require('./models');
const backoff = require('./backoff');
const BASE = 'https://direct-api.cangyuansuanli.cn';
const MODEL_ID = 'happywan-TE';
const MODEL_ID_ALT = 'happywan'; // 备选名：主名报 closed/not found 时自动试一次
const PRICE_PER_SEGMENT = 2.5; // ¥/条，2026-12-12 两条实扣确认
const VIDU_MODEL_ID = 'vd1-vidu-q4';
const VIDU_PRICE = 0.95; // ¥/条 1080p，2026-12-12 实测（64 分钟出片）
const KL4_MODEL_ID = 'kl4-kling-4.0-flash';
const KL4_PRICE = 0.49; // ¥/条，2026-12-12 实测实扣
const KL4_SECONDS = 11; // 带参考图固定 11 秒 720p，实测约 3 分钟出片
/* 沧元模板线配置（client modelKey -> 线路参数）：共用沧元 key/并发闸门/
   预扣提示/后期烧字幕。fixedSeconds = 输出时长固定，不随模板时长变。 */
const TEMPLATE_LINES = {
  'cangyuan-vidu': { modelId: VIDU_MODEL_ID, price: VIDU_PRICE, label: '沧元 vidu', resolution: '1080p', minSeconds: 2, maxSeconds: 16, fixedSeconds: null, etaNote: '约 1 小时，99% 停滞是常态', segmentSeconds: 15, group: 'video', maxImages: 10, maxVideos: 0, maxAudios: 3 },
  'cangyuan-muse2': { modelId: 'muse-video-2.0', price: 1.8, label: '沧元 Muse Video 2.0 30秒直出主力', resolution: '720p', minSeconds: 4, maxSeconds: 30, fixedSeconds: null, etaNote: '约数分钟', segmentSeconds: 30, group: 'video', maxImages: 20, maxVideos: 5, maxAudios: 5 },
  'cangyuan-kl4': { modelId: KL4_MODEL_ID, price: KL4_PRICE, label: '沧元 kl4', resolution: '720p', minSeconds: KL4_SECONDS, maxSeconds: KL4_SECONDS, fixedSeconds: KL4_SECONDS, etaNote: '约 3 分钟', segmentSeconds: KL4_SECONDS, group: 'video', maxImages: 10, maxVideos: 0, maxAudios: 3 },
};
const REPLICATION_LINES = {
  'cangyuan-omni': { modelId: 'omni-v2v-no-water', price: 1, label: '沧元 omni 复刻主力', resolution: '720p', minSeconds: 4, maxSeconds: 15, submitDuration: 10, fixedSeconds: null, etaNote: '约数分钟', segmentSeconds: 15, group: 'video', maxImages: 5, maxVideos: 2, maxAudios: 0 },
  'cangyuan-muse2': { modelId: 'muse-video-2.0', price: 1.8, label: '沧元 Muse Video 2.0 30秒直出主力', resolution: '720p', minSeconds: 4, maxSeconds: 30, fixedSeconds: null, etaNote: '约数分钟', segmentSeconds: 30, group: 'video', maxImages: 20, maxVideos: 5, maxAudios: 5 },
  'cangyuan-mini': { modelId: 'seedance-2.0-mini', price: 2.9, label: '沧元 Mini 补段', resolution: '720p', minSeconds: 4, maxSeconds: 15, fixedSeconds: null, etaNote: '约数分钟', segmentSeconds: 15, group: 'video', maxImages: 9, maxVideos: 3, maxAudios: 3 },
  'cangyuan-happywan': { modelId: MODEL_ID, altModelId: MODEL_ID_ALT, price: PRICE_PER_SEGMENT, label: '沧元 HappyWan', resolution: '1080P', minSeconds: 3, maxSeconds: 45, fixedSeconds: null, etaNote: '约 1 小时，99% 停滞是常态', segmentSeconds: 45, group: 'smart', maxImages: 50, maxVideos: 10, maxAudios: 10 },
};
function lineConfig(modelKey) {
  if (!modelKey) return null;
  const line = TEMPLATE_LINES[modelKey] || REPLICATION_LINES[modelKey] || null;
  return line ? { modelKey, ...line } : null;
}
function lineByModelId(modelId) {
  if (!modelId) return null;
  for (const [modelKey, line] of Object.entries({ ...TEMPLATE_LINES, ...REPLICATION_LINES })) {
    if (line.modelId === modelId || line.altModelId === modelId) return { modelKey, ...line };
  }
  return null;
}
function templateLine(modelKey) { return TEMPLATE_LINES[modelKey] ? { modelKey, ...TEMPLATE_LINES[modelKey] } : null; }
function replicationLine(modelKey) { return REPLICATION_LINES[modelKey] ? { modelKey, ...REPLICATION_LINES[modelKey] } : null; }

/* 模板自动拼接分段：目标时长按段长向上取整分段，固定段长拼完裁尾；
   返回 { target, count, segmentSeconds[], cost }。 */
function planTemplateSegments(modelKey, targetSeconds) {
  if (!templateLine(modelKey)) return null;
  return models.planExternalSegments(modelKey, targetSeconds);
}
function planReplicationSegments(modelKey, durationSec) {
  if (!replicationLine(modelKey)) return null;
  return models.planExternalSegments(modelKey, durationSec);
}
const MAX_SECONDS = 45;
const MIN_SECONDS = 3;
const POLL_TIMEOUT_MS = 150 * 60 * 1000; // 2.5 小时 ≥ 99% 停滞 55 分钟 + 生成
const POLL_INTERVAL_MS = 10000;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
/** 错误信息脱敏：平台报错若原样回显 key，绝不带进界面/任务记录。 */
function redactKey(text, key) {
  let out = String(text || '');
  if (key) out = out.split(String(key)).join('••••');
  return out.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-••••').replace(/Bearer\s+[^\s"']+/gi, 'Bearer ••••');
}
function localValidationError(message) {
  const e = new Error(message);
  e.status = 400; // 本地校验未发请求：台账按明确被拒处理，不误判结果未知
  e.notSubmitted = true;
  return e;
}

/** 分段：默认旧 HappyWan ≤45 秒；传 modelKey 时按主力线段长分段
 *  （omni 15 秒一段、提交 duration 仍填 10，15 秒参考实测完整输出 15.04 秒含尾段；Mini 约 15 秒一段）。返回整数段长数组。 */
function planCangyuanSegments(durationSec, modelKey) {
  if (modelKey && replicationLine(modelKey)) {
    const plan = planReplicationSegments(modelKey, durationSec);
    return plan ? plan.segmentSeconds : null;
  }
  if (!durationSec || !isFinite(durationSec) || durationSec <= 0) return null;
  const total = Math.max(MIN_SECONDS, Math.ceil(durationSec));
  if (total <= MAX_SECONDS) return [total];
  const n = Math.ceil(total / MAX_SECONDS);
  const base = Math.floor(total / n);
  const extra = total - base * n;
  const segs = [];
  for (let i = 0; i < n; i++) segs.push(base + (i < extra ? 1 : 0));
  return segs;
}

/** 总价：默认旧 HappyWan ¥2.50×段数；传 modelKey 时按该线单价精确到分。 */
function costForDuration(durationSec, modelKey) {
  if (modelKey && lineConfig(modelKey)) return models.externalCostForDuration(modelKey, durationSec);
  const segs = planCangyuanSegments(durationSec);
  if (!segs) return null;
  return Math.round(segs.length * PRICE_PER_SEGMENT * 100) / 100;
}

/** 死命令提示词（按用户上传的替换图自动生成，不写死品牌名）：
 *  有产品替换图才加产品死命令，有人物替换图才加人物锁定。 */
function hardCommandPrompt(opts) {
  const o = opts || {};
  const lines = [];
  if (o.hasProduct) {
    lines.push('死命令（产品）：所有出现产品的镜头——包括正面、手持、特写、远景、只露出一部分的镜头——产品必须全部换成参考图中的产品，包装、标签、品牌字样与参考图完全一致，产品上的文字逐字照参考图写、不得改字漏字增字；禁止出现原视频里的品牌、标签和字样，禁止出现其他品牌，无一例外。');
  }
  if (o.hasPerson) {
    lines.push('死命令（人物）：所有出镜人物必须全部换成参考图中的人物，长相、发型、服装全程同一个人；禁止出现原视频里的人物。');
  }
  return lines.join('\n');
}

/** 供应商提示词适配：界面/原站用中文引用 @视频1/@图片1/@音频1，
 * 沧元 Muse Video 2.0 官方绑定格式是 @Video1/@Image1/@Audio1。
 * 2026-12-20 对联复刻第二段整段变面霜：中文标签原样直发沧元，
 * 参考绑定疑似失效。提交前在此转换，编号与素材数组顺序不变；
 * 其他线路未核实英文格式，不乱改。 */
function adaptPromptForLine(prompt, line) {
  const text = String(prompt || '');
  if (!line || line.modelId !== 'muse-video-2.0') return text;
  return text
    .replace(/@视频\s*(\d+)/g, '@Video$1')
    .replace(/@图片\s*(\d+)/g, '@Image$1')
    .replace(/@音频\s*(\d+)/g, '@Audio$1');
}

/** 构造提交体。复刻线 duration 与本段参考视频同长（向上取整并钳制到模型范围）。 */
function buildBody(opts) {
  const o = opts || {};
  /* 写错 modelKey/modelId 绝不静默回落旧 HappyWan 线提交扣费；
     只有两者都没传的老调用才默认 HappyWan。 */
  if ((o.modelKey && !lineConfig(o.modelKey)) || (o.modelId && !lineByModelId(o.modelId))) {
    throw localValidationError('沧元模型不对：' + (o.modelKey || o.modelId) + ' 不在沧元线路表里，已拦下未提交、未扣费');
  }
  const line = lineConfig(o.modelKey) || lineByModelId(o.modelId) || replicationLine('cangyuan-happywan');
  const isTemplate = o.mode ? o.mode === 'template' : (!!TEMPLATE_LINES[line.modelKey] && !REPLICATION_LINES[line.modelKey]);
  if (isTemplate) {
    const body = {
      model: o.modelId || line.modelId,
      prompt: adaptPromptForLine(String(o.prompt || ''), line) + (o.segmentNote ? '\n' + o.segmentNote : '') + '\n画面不要烧录任何字幕、文字贴纸和水印，只保留口播声音（字幕后期再加）。产品外观、包装、标签与参考图完全一致。',
      duration: line.fixedSeconds || Math.min(line.maxSeconds, Math.max(line.minSeconds, Math.ceil(Number(o.seconds) || line.segmentSeconds || 15))),
      resolution: o.resolution || line.resolution,
      aspect_ratio: o.ratio || '9:16',
    };
    const imgs = (o.imageUrls || []).filter(Boolean).slice(0, line.maxImages || 10);
    if (imgs.length) body.reference_image_urls = imgs;
    const vids = (o.videoUrls || []).filter(Boolean).slice(0, line.maxVideos || 0);
    if (vids.length) body.reference_videos = vids;
    const auds = (o.audioUrls || []).filter(Boolean).slice(0, line.maxAudios === undefined ? 5 : line.maxAudios);
    if (auds.length) body.reference_audios = auds;
    return body;
  }
  const refSec = o.refVideoSeconds ? Math.ceil(o.refVideoSeconds) : 0;
  let duration = Math.ceil(Number(o.seconds) || 0);
  if (duration < refSec) duration = refSec;
  duration = Math.min(line.maxSeconds, Math.max(line.minSeconds, duration));
  /* omni 口径（2026-12-23 实测）：15 秒参考视频一段，提交 duration
     仍填 10，完整输出 15.04 秒含尾段。submitDuration 与段长上限
     分开，绝不能把 duration 改成 15（上游按 10 才是实测通路）。 */
  if (line.submitDuration) duration = line.submitDuration;
  const body = {
    model: o.modelId || line.modelId,
    prompt: adaptPromptForLine(String(o.prompt || ''), line),
    duration,
    resolution: o.resolution || line.resolution,
    aspect_ratio: o.ratio || '9:16',
  };
  const imgs = (o.imageUrls || []).filter(Boolean).slice(0, line.maxImages || 50);
  if (imgs.length) body.reference_image_urls = imgs;
  const vids = (o.videoUrls || []).filter(Boolean).slice(0, line.maxVideos || 10);
  if (vids.length) body.reference_videos = vids;
  const auds = (o.audioUrls || []).filter(Boolean).slice(0, line.maxAudios === undefined ? 5 : line.maxAudios);
  if (auds.length) body.reference_audios = auds;
  return body;
}

/** 超限截断明示（与漫小白同口径）：buildBody 会按线路段上限 slice，
 * 以前沧元静默丢图/丢音频，用户传 10 张 omni 只带 5 张还以为全带了，
 * 回执验参考也只核截断后的数量。note 非空时调用方必须明示。 */
function referenceTruncation(opts) {
  const o = opts || {};
  const line = lineConfig(o.modelKey) || lineByModelId(o.modelId);
  if (!line) return null;
  const lim = (v, dflt) => (v === null || v === undefined ? dflt : v);
  const kinds = [
    ['images', '参考图', (o.imageUrls || []).filter(Boolean).length, lim(line.maxImages, 9)],
    ['videos', '参考视频', (o.videoUrls || []).filter(Boolean).length, lim(line.maxVideos, 0)],
    ['audios', '参考音频', (o.audioUrls || []).filter(Boolean).length, lim(line.maxAudios, 5)],
  ];
  const out = {}; const notes = [];
  for (const [kind, label, submitted, limit] of kinds) {
    const kept = Math.min(submitted, limit);
    out[kind] = { submitted, limit, kept, dropped: submitted - kept };
    if (submitted > limit) notes.push(label + '传了 ' + submitted + ' 个、' + line.label + '最多带 ' + limit + ' 个，已截取前 ' + kept + ' 个，超出 ' + (submitted - kept) + ' 个不带');
  }
  out.truncated = notes.length > 0;
  out.note = notes.length ? '参考素材超限截断：' + notes.join('；') : '';
  return out;
}

/** 回执验参考（v7.13.5，888 ¥0.80 教训：广场标收参考、接口实际丢弃，
 * 回执 videos=0 才暴露）：提交后核对回执里回显的参考图/视频/音频数量
 * 与提交体是否一致。回执明确回显少于提交数 = 参考被平台丢弃（dropped，
 * 调用方停下、不轮询出片、不冒充复刻）；回执没回显数量 = unverified，
 * 如实标注"未确认"，不冒充已接收（沧元主力线实测能复刻，不因此误拦）。
 * 纯函数可测。 */
function receiptRefCounts(data) {
  const found = { images: null, videos: null, audios: null };
  const keyKind = (k) => {
    const key = String(k).toLowerCase();
    if (/^(reference_image_urls|reference_images|image_urls|images|image_count|images_count|reference_image_count)$/.test(key)) return 'images';
    if (/^(reference_videos|reference_video_urls|video_urls|videos|video_count|videos_count|reference_video_count)$/.test(key)) return 'videos';
    if (/^(reference_audios|reference_audio_urls|audio_urls|audios|audio_count|audios_count|reference_audio_count)$/.test(key)) return 'audios';
    return null;
  };
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    if (Array.isArray(node)) {
      // media/content 数组：按 type/role 数参考素材
      let img = 0, vid = 0, aud = 0, seen = false;
      for (const it of node) {
        if (!it || typeof it !== 'object') continue;
        const role = String(it.role || '').toLowerCase();
        if (/output|result|generated/.test(role)) continue; // 成片素材不是参考接收回执
        const t = String(it.type || it.role || '').toLowerCase();
        if (/image/.test(t)) { img++; seen = true; }
        else if (/video/.test(t)) { vid++; seen = true; }
        else if (/audio/.test(t)) { aud++; seen = true; }
      }
      if (seen) {
        if (found.images === null) found.images = img;
        if (found.videos === null) found.videos = vid;
        if (found.audios === null) found.audios = aud;
      }
      for (const it of node) walk(it, depth + 1);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const kind = keyKind(k);
      if (kind && found[kind] === null) {
        if (Array.isArray(v)) found[kind] = v.filter(Boolean).length;
        else if (typeof v === 'number' && isFinite(v)) found[kind] = v;
        else if (typeof v === 'string' && v) found[kind] = 1;
      }
      walk(v, depth + 1);
    }
  };
  walk(data, 0);
  return found;
}
function verifyReceipt(body, data, opts) {
  const vo = opts || {};
  const b = body || {};
  /* 两种提交体都认：沧元 reference_* 数组、漫小白 media[]（type/role）。
     漫小白此前根本不验回执，参考被丢弃也照样轮询出片冒充复刻。 */
  const mediaCount = (arr, kind) => (Array.isArray(arr) ? arr : [])
    .filter((it) => it && new RegExp(kind).test(String(it.type || it.role || '').toLowerCase())).length;
  /* zzai 提交体也认：metadata.content（image_url/video_url/audio_url）
     + 顶层 images 兜底 + metadata.audio_urls。顶层与 content 是同一批
     素材的两种放法，取最大值不重复计数。旧版 zzai 期望数恒为 0，
     回执 videos=0 也判不出参考被丢弃。 */
  const content = b.metadata && Array.isArray(b.metadata.content) ? b.metadata.content : [];
  const expected = {
    images: Math.max((b.reference_image_urls || []).length, mediaCount(b.media, 'image'),
      mediaCount(content, 'image'), (b.images || []).filter(Boolean).length),
    videos: Math.max((b.reference_videos || []).length, mediaCount(b.media, 'video'),
      mediaCount(content, 'video')),
    audios: Math.max((b.reference_audios || []).length, mediaCount(b.media, 'audio'),
      mediaCount(content, 'audio'),
      ((b.metadata && b.metadata.audio_urls) || []).filter(Boolean).length),
  };
  const received = receiptRefCounts(data);
  /* M5 角色图回执核接收：调用方报实际带上的角色图张数（≤9），
     回执图片总数必须覆盖全部参考图（含角色图）；角色图被截断时
     expected 按实际带上数核、截断另行明示，不冒充 9 张全收。 */
  const roleExpected = Math.max(0, Math.min(9, Number(vo.roleImageCount) || 0));
  if (roleExpected > expected.images) expected.images = roleExpected;
  const label = { images: '参考图', videos: '参考视频', audios: '参考音频' };
  const dropped = [];
  const unconfirmed = [];
  for (const kind of ['images', 'videos', 'audios']) {
    if (!expected[kind]) continue;
    if (received[kind] === null) unconfirmed.push(label[kind]);
    else if (received[kind] < expected[kind]) dropped.push(label[kind] + '提交 ' + expected[kind] + '、回执只认 ' + received[kind]);
  }
  const verified = !dropped.length && !unconfirmed.length
    && (expected.images + expected.videos + expected.audios) > 0;
  const note = dropped.length
    ? '回执验参考失败：' + dropped.join('；') + '——参考素材被平台丢弃，这条不是复刻，已停下不轮询出片（预扣是否退回以平台账单为准）'
    : (verified
      ? '回执已确认接收参考素材（图 ' + expected.images + ' / 视频 ' + expected.videos + ' / 音频 ' + expected.audios + '）'
      : '回执未回显' + (unconfirmed.join('、') || '参考素材') + '数量，平台是否接收参考未确认（不冒充已确认，成片须逐段对比原片）');
  return { expected, received, verified, dropped, unconfirmed, note,
    roleImages: { expected: roleExpected,
      received: received.images === null ? null : Math.min(received.images, Math.max(roleExpected, expected.images)),
      verified: roleExpected > 0 && received.images !== null && received.images >= expected.images } };
}

async function apiJson(key, urlPath, method, body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 60000);
  try {
    const res = await fetch(BASE + urlPath, {
      method: method || 'GET',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* ignore */ }
    if (!res.ok) {
      const msg = redactKey((data && ((data.error && (data.error.message || data.error.code)) || data.message)) || text.slice(0, 200), key);
      const e = new Error('沧元接口 HTTP ' + res.status + '：' + msg);
      e.status = res.status;
      e.retryAfterMs = backoff.parseRetryAfterMs(res.headers && res.headers.get && res.headers.get('retry-after'));
      throw e;
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

function isModelNameError(e) {
  const msg = String((e && e.message) || '');
  return /model[^。]*?(is closed|not found|not_found)|无可用渠道|模型不存在/i.test(msg);
}

/** 提交一段，返回平台任务号。提交即预扣，失败退款。
 *  HappyWan 线模型名报 closed/not found 时自动换备选名重试一次
 *  （失败不扣费，不会重复扣）。opts.postJson 可注入 mock。 */
async function submitSegment(key, opts) {
  const o = opts || {};
  /* 真付费入口硬拦超段长：buildBody 纯函数保持钳制契约，但提交
     时段长/参考时长超单段上限绝不静默钳短照样扣费。 */
  {
    const line = lineConfig(o.modelKey) || lineByModelId(o.modelId) || replicationLine('cangyuan-happywan');
    const want = Math.max(Math.ceil(Number(o.seconds) || 0),
      o.refVideoSeconds ? Math.ceil(o.refVideoSeconds) : 0);
    if (line && !line.fixedSeconds && want > line.maxSeconds) {
      throw localValidationError(line.label + ' 单段最长 ' + line.maxSeconds + ' 秒，收到 ' + want
        + ' 秒，已拦下未提交、未扣费（静默钳短会让参考后半截白生成）');
    }
  }
  const post = o.postJson || ((body) => apiJson(key, '/v1/videos', 'POST', body, 120000));
  const isHappyWan = (!o.modelKey && !o.modelId) || o.modelKey === 'cangyuan-happywan' || o.modelId === MODEL_ID || o.modelId === MODEL_ID_ALT;
  const names = isHappyWan ? [o.modelId || MODEL_ID, (o.modelId === MODEL_ID_ALT ? MODEL_ID : MODEL_ID_ALT)] : [o.modelId];
  let lastErr = null;
  for (let i = 0; i < names.length; i++) {
    const body = buildBody({ ...o, modelId: names[i] });
    try {
      const data = await post(body);
      const taskId = data && (data.task_id || data.id || (data.data && (data.data.task_id || data.data.id)));
      if (!taskId) throw new Error('沧元提交未返回任务号：' + redactKey(JSON.stringify(data).slice(0, 200), key));
      // 回执验参考：dropped 由调用方存档任务号后停下（防重试重复提交扣费）
      const truncation = referenceTruncation({ ...o, modelKey: lineConfig(o.modelKey) ? o.modelKey : (lineByModelId(names[i]) || {}).modelKey });
      const verification = verifyReceipt(body, data, { roleImageCount: o.roleImageCount });
      verification.truncation = truncation;
      if (truncation && truncation.note) verification.note += '；' + truncation.note;
      return { taskId, body, receipt: data, verification, truncation, truncationNote: truncation ? truncation.note : '' };
    } catch (e) {
      if (e && e.message) e.message = redactKey(e.message, key);
      lastErr = e;
      if (i + 1 < names.length && isModelNameError(e)) continue;
      throw e;
    }
  }
  throw lastErr;
}

/** 从轮询响应里读状态与成片 URL。各线路回执字段不完全一致，成片地址
 * 兼容 video_url/result_url/output_url/download_url、metadata/content/
 * output/results 嵌套；只认 http(s) 地址，避免把参考素材字段误当成片。 */
function pickResultUrl(data) {
  const seen = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 6 || seen.has(node)) return null;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) {
        /* 参考素材回显不是成片：旧版把 metadata.content 里
           role=reference_video 的原片地址当成片下载，probe 还能过，
           原片冒充生成成片标完成。 */
        if (item && typeof item === 'object'
          && /reference|input|source|original/.test(String(item.role || item.type || '').toLowerCase())
          && !/output|result/.test(String(item.role || '').toLowerCase())) continue;
        const u = walk(item, depth + 1); if (u) return u;
      }
      return null;
    }
    for (const key of ['video_url', 'result_url', 'output_url', 'download_url', 'videoUrl', 'resultUrl', 'outputUrl', 'url']) {
      const v = node[key];
      if (typeof v === 'string' && /^https?:\/\//i.test(v)) return v;
      if (v && typeof v === 'object') { const u = walk(v, depth + 1); if (u) return u; }
    }
    for (const key of ['data', 'metadata', 'content', 'output', 'result', 'results', 'video']) {
      const u = walk(node[key], depth + 1);
      if (u) return u;
    }
    return null;
  };
  return walk(data, 0);
}
function parsePoll(data) {
  const d = (data && data.data && typeof data.data === 'object' && !Array.isArray(data.data)) ? data.data : (data || {});
  const status = String(d.status || d.state || d.task_status || (data && (data.status || data.state || data.task_status)) || '').toLowerCase();
  const url = pickResultUrl(data);
  let progress = d.progress !== undefined ? d.progress : (data && data.progress);
  if (progress === undefined) progress = d.percent !== undefined ? d.percent : (data && data.percent);
  const error = d.error || d.fail_reason || (data && (data.error || data.fail_reason)) || null;
  return { status, url, progress, error, refundEvidence: data || null };
}

const DONE = ['completed', 'complete', 'succeeded', 'success', 'done', 'finished', 'finish'];
const FAILED = ['failed', 'failure', 'error', 'cancelled', 'canceled', 'expired', 'generation_failed', 'rejected', 'denied', 'invalid', 'timeout', 'timed_out', 'aborted'];

/** 单次对账查询（不轮询、不提交）：重启恢复时凭已存任务号查一次，
 * 完成就拉成片，未完成就如实报进度，绝不因对账重复提交扣费。 */
async function fetchSegmentStatus(key, taskId, opts) {
  const o = opts || {};
  const fetchPoll = o.fetchPoll || ((id) => apiJson(key, '/v1/videos/' + encodeURIComponent(id), 'GET', null, 60000));
  let data = null;
  const retries = o.retries === undefined ? 2 : Math.max(0, o.retries);
  for (let attempt = 0; ; attempt++) {
    try { data = await fetchPoll(taskId); break; }
    catch (e) {
      if (attempt >= retries || !backoff.isRetryableReadError(e)) throw e;
      await sleep(backoff.backoffDelay(attempt, {
        baseMs: o.retryBaseMs || 1500, capMs: 15000, retryAfterMs: e.retryAfterMs || 0,
      }, o.randomFn));
    }
  }
  const p = parsePoll(data);
  return {
    ...p,
    taskId,
    done: DONE.includes(p.status),
    failed: FAILED.includes(p.status),
    cost: o.cost !== undefined ? o.cost : ((lineConfig(o.modelKey) || {}).price !== undefined ? lineConfig(o.modelKey).price : PRICE_PER_SEGMENT),
  };
}

/** 轮询到终态。超时不等于失败：抛错带 taskId，调用方存档后可恢复轮询。 */
async function pollSegment(key, taskId, onStatus, isCancelled, opts) {
  const o = opts || {};
  const timeoutMs = o.timeoutMs || POLL_TIMEOUT_MS;
  const intervalMs = o.intervalMs || POLL_INTERVAL_MS;
  const fetchPoll = o.fetchPoll || ((id) => apiJson(key, '/v1/videos/' + encodeURIComponent(id), 'GET', null, 60000));
  const start = Date.now();
  let lastStatus = '';
  let pollFailures = 0;
  for (;;) {
    if (isCancelled && isCancelled()) throw new Error('已取消');
    let data = null;
    try {
      data = await fetchPoll(taskId);
      pollFailures = 0;
    } catch (e) {
      // 轮询读操作：网络/429/5xx 指数退避重试到超时；鉴权类立即抛
      if (!backoff.isRetryableReadError(e)) throw e;
      if (Date.now() - start > timeoutMs) {
        const err = new Error('沧元任务 ' + taskId + ' 轮询超时（已等 ' + Math.round(timeoutMs / 60000) + ' 分钟，任务可能还在生成，点重试可恢复轮询、不重复扣费）');
        err.taskId = taskId; err.pollTimeout = true;
        throw err;
      }
      await sleep(backoff.backoffDelay(pollFailures++, {
        baseMs: intervalMs, capMs: Math.max(intervalMs * 8, 60000), retryAfterMs: e.retryAfterMs || 0,
      }, o.randomFn));
      continue;
    }
    const p = parsePoll(data);
    if (p.status && p.status !== lastStatus) {
      lastStatus = p.status;
      if (onStatus) onStatus(p.status, p.progress);
    } else if (onStatus && p.progress !== undefined) {
      onStatus(p.status || lastStatus, p.progress);
    }
    if (DONE.includes(p.status)) {
      if (!p.url) throw new Error('沧元任务 ' + taskId + ' 已完成但没返回成片地址');
      return { url: p.url, cost: o.cost !== undefined ? o.cost : ((lineConfig(o.modelKey) || {}).price !== undefined ? lineConfig(o.modelKey).price : PRICE_PER_SEGMENT) };
    }
    if (FAILED.includes(p.status)) {
      const msg = p.error ? (typeof p.error === 'string' ? p.error : (p.error.message || JSON.stringify(p.error).slice(0, 200))) : '平台返回失败';
      /* 终态失败标记：调用方据此清掉已存档任务号，点重试重新提交；
         轮询超时/网络/下载失败不带此标记，保留任务号恢复轮询防重复扣。 */
      const err = new Error('沧元生成失败（退费以回执明确字段/平台账单为准，未确认不标已退款）：' + msg);
      err.terminalFailure = true; err.taskId = taskId; err.statusText = p.status;
      err.refundEvidence = p.refundEvidence || data;
      throw err;
    }
    if (Date.now() - start > timeoutMs) {
      const err = new Error('沧元任务 ' + taskId + ' 轮询超时（已等 ' + Math.round(timeoutMs / 60000) + ' 分钟，任务可能还在生成，点重试可恢复轮询、不重复扣费）');
      err.taskId = taskId; err.pollTimeout = true;
      throw err;
    }
    await sleep(intervalMs);
  }
}

/* 全局并发闸门：分段 + 多任务合计同时在跑的沧元段数不超过设置值
   （默认 10，可调 1–30，用户 2026-12-12 确认）。每段提交前占位、
   下载完释放；排队段不提交、不预扣。 */
let activeSlots = 0;
function clampConcurrency(n) {
  const v = parseInt(n, 10);
  if (!isFinite(v)) return 10;
  return Math.min(30, Math.max(1, v));
}
/* 旧版 waiter 超时后仍留在队列，release 唤醒的是过期 waiter，
   长排队时队列无界增长。改轮询占位；返回 token，带 token 释放
   防重复 release 偷走别人的槽位（不带 token 的老调用照常）。 */
async function acquireSlot(limit, isCancelled) {
  const lim = clampConcurrency(limit);
  for (;;) {
    if (isCancelled && isCancelled()) throw new Error('已取消');
    if (activeSlots < lim) { activeSlots++; return { released: false }; }
    await sleep(250);
  }
}
function releaseSlot(token) {
  if (token) {
    if (token.released) return;
    token.released = true;
  }
  activeSlots = Math.max(0, activeSlots - 1);
}
function activeCount() { return activeSlots; }

/* 沧元余额（2026-12-12 实测核实）：/api/user/self 要登录态用不了；
   billing/subscription 的 hard_limit_usd 实为充值总额（元），
   billing/usage 的 total_usage 单位为分，余额 = 充值 − 用量/100
   （充值 ¥10、用量 644 分 → 余额 ¥3.56 与后台一致）。拿不到抛错，
   调用方显示「—」不报错。 */
async function readBalance(key, fetchJson) {
  const get = fetchJson || ((p) => apiJson(key, p, 'GET', null, 30000));
  const sub = await get('/v1/dashboard/billing/subscription');
  const usage = await get('/v1/dashboard/billing/usage');
  const hard = Number(sub && sub.hard_limit_usd);
  const used = Number(usage && usage.total_usage);
  if (!isFinite(hard) || !isFinite(used)) throw new Error('沧元余额接口未返回金额');
  if (hard >= 1000000) return { ok: true, balance: null, unlimited: true, error: '无限额度key，接口不返账户金额，去沧元后台看余额' };
  return { ok: true, balance: Math.max(0, Math.round((hard - used / 100) * 100) / 100), used: used / 100, total: hard };
}

module.exports = {
  clampConcurrency, acquireSlot, releaseSlot, activeCount,
  BASE, MODEL_ID, MODEL_ID_ALT, PRICE_PER_SEGMENT, VIDU_MODEL_ID, VIDU_PRICE, KL4_MODEL_ID, KL4_PRICE, KL4_SECONDS, TEMPLATE_LINES, REPLICATION_LINES, lineConfig, lineByModelId, templateLine, replicationLine, planTemplateSegments, planReplicationSegments, MAX_SECONDS, MIN_SECONDS,
  POLL_TIMEOUT_MS, POLL_INTERVAL_MS,
  planCangyuanSegments, costForDuration, hardCommandPrompt, adaptPromptForLine, buildBody,
  submitSegment, pollSegment, fetchSegmentStatus, parsePoll, pickResultUrl, readBalance, verifyReceipt, receiptRefCounts, referenceTruncation, redactKey,
};

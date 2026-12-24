/**
 * AI 批量复刻 — zzai.app API 客户端（主进程）
 * 多模型版：5 个模型全部走用户自己的同一个 zzai key
 * （Authorization: Bearer sk-，域名 www.zzai.app / api.seedance.nz 同一服务）。
 *
 * 两套接口，按模型分流，绝不能只换 model 字段（见 MODEL_PORTS.md §2）：
 *  - 新接口 POST /v1/videos：Seedance 2.5 / Seedance 2.0 / Seedance 2.0 Fast
 *    状态 queued / in_progress（带 progress 0–100）/ completed / failed，
 *    成功结果在 metadata.url，失败在 error.code / error.message，
 *    提交成功返回的 task id 在字段 id。
 *  - 旧接口 POST /v1/video/generations：Wan 3.0 / MiniMax-H3 OW
 *    状态 SUCCESS / FAILURE（另有排队/进行中状态），成功结果在 data.result_url，
 *    失败在 fail_reason，提交成功返回的 task id 在字段 task_id。
 *  - 轮询 pollVideo 只认 SUCCESS 是旧 bug：Seedance 的 completed 会永远轮询
 *    不到，这里按模型分开解析。
 *
 * 素材传参（见 MODEL_PORTS.md §1.3 / §4.2）：
 *  - Seedance -multi：素材放 metadata.content 数组
 *    [{type:'image_url',image_url:{url}}, {type:'video_url',...}, {type:'audio_url',...}]，
 *    提示词里用 @Image 1 / @Video 1 指代；一旦传 content 会整体覆盖顶层 images，
 *    所以 Seedance 不再传顶层 images。
 *  - MiniMax-H3 OW：顶层 images 数组 + metadata.audio_urls；有参考视频时
 *    再加 metadata.content（图在前、视频在后）——2026-12-09 真生成探测确认
 *    content 里的 video_url 元素网关认且模型真用视频（见 buildVideoBody）。
 *  - Wan 3.0 r2v：文档没写清素材结构（MODEL_PORTS.md §5.2 第 2 项，需真实 key
 *    实测）。这里先按 Seedance 的 content 结构发，同时保留顶层 images 兜底：
 *    若 Wan 只认其中一种，另一种会被忽略；若两种都认，内容一致不会冲突。
 *
 * 费用：失败全额退款、成功按终态 usage.amount 实扣（文档确认）。提交前可用
 * estimateVideo 调 /estimate 预估（不创建任务、不预扣、不收费）；提交时可带
 * X-Max-Cost 请求头，预估超上限时网关在预扣前拒绝（HTTP 400
 * estimate_exceeds_max_cost），不创建任务。
 * 安全：key 只放在 Authorization 请求头里；错误信息里绝不回显 key。
 */
const fs = require('fs');
const path = require('path');
const models = require('./models');
const backoff = require('./backoff');
const media = require('./media'); // v7.10 上传前自动压缩（>45MB 转 720p 限码率）
const crypto = require('crypto');
const { verifyReceipt, redactKey } = require('./cangyuan'); // 回执验参考与外部线同口径

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const IMAGE_MODEL = 'zhenzhen-image-g-v2.6-lowprice';
const DEFAULT_BASE = 'https://www.zzai.app';
// 语音转写（视频反推对白用）：POST /v1/audio/transcriptions，同步返回，
// multipart 字段 model + file（+ 可选 language、response_format=verbose_json）。
// 模型只用 mai-transcribe-2.5：2026-12-09 真 key 实测——两段不同中文音频，
// whisper-1 都返回同一条“请不吝点赞订阅转发打赏支持明镜与点点栏目”
// canned 文本（no_speech_prob 高达 0.68），属于幻觉，不可用；
// mai-transcribe-2.5 两段都返回与画面内容相符的真实中文台词 + 分段时间轴。
// 费用：按音频时长计费，1 分钟 = 1000 tokens；2026-12-09 实测单次 MAI 调用
// 12 计费秒扣 0.2916 美分 → 约 $0.0146/分钟 ≈ ¥0.10/分钟音频，
// 300 秒视频约 ¥0.50；以账单为准，ASR_YUAN_PER_MIN 只用于界面约数展示。
const ASR_MODEL = 'mai-transcribe-2.5';
const ASR_YUAN_PER_MIN = 0.10;

/**
 * 视觉描述模型（N-T1/N-T3 模板真逐镜头拆解用）：zzai 模型列表里的
 * qwen/qwen3.8-omni-flash，走 OpenAI 兼容 /v1/chat/completions，消息里带
 * image_url。2026-12-09 实测 1 帧：返回中文镜头描述（场景、人物动作、
 * 产品、镜头角度）准确；但产品名认不准（同一帧两次调用分别认成
 * “雪莲果/土豆状产品”和“人参果”，4 镜分别认成土豆/白萝卜/长条农产品/
 * 黄心土豆）——描述只用于提示词里的镜头动作/场景，产品身份仍以用户
 * 产品图 + 产品名为准，不以视觉模型的描述为准。
 * 帧图先缩到 360 宽再上传（实测 360 宽约 297 prompt tokens，720 宽约
 * 957 tokens，描述质量无差别），省约 2/3 的 token。
 */
const VISION_MODEL = 'qwen/qwen3.8-omni-flash';
const VISION_PROMPT = '结构化描述这帧画面：景别、机位角度、场景陈设、人物外貌服装与动作、产品外观与位置、画面文字逐字抄录（看不清写unknown，不要猜品牌名）。';
// 旧常量保留给老代码兼容：默认模型现在是 Wan 3.0（1:1 复刻首选），见 models.js
const VIDEO_MODEL = models.getModel(models.DEFAULT_MODEL_KEY).modelId;

function maskKey(key) {
  if (!key) return '(无 key)';
  return key.length > 10 ? key.slice(0, 6) + '••••' + key.slice(-4) : 'sk-••••';
}

function scrub(text, key) {
  // 防止 key 意外出现在错误文本里：旧版原样返回，平台报错若回显
  // Authorization/key 会直接进界面与任务记录。
  return redactKey(String(text || ''), key);
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status || 0;
  }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 终态失败错误：平台已明确判失败（失败退款），调用方应清掉存档任务号，
 * 点重试重新提交。轮询超时/网络/下载失败不是终态，不带此标记，
 * 保留任务号恢复轮询，绝不重复提交重复扣费。 */
function terminalError(message, taskId, statusText) {
  const e = new ApiError(message);
  e.terminalFailure = true; e.taskId = taskId; e.statusText = statusText || '';
  return e;
}

async function apiJson(base, key, urlPath, method, body, timeoutMs, extraHeaders) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 120000);
  try {
    const res = await fetch(base + urlPath, {
      method: method || 'GET',
      headers: {
        'User-Agent': CHROME_UA,
        Accept: 'application/json',
        Authorization: 'Bearer ' + key,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(extraHeaders || {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
    if (!res.ok) {
      const detail = (data && (data.message || data.error || data.msg)) || text || res.statusText;
      const err = new ApiError(`HTTP ${res.status}（${urlPath}）：${scrub(String(detail).slice(0, 300), key)}`, res.status);
      err.retryAfterMs = backoff.parseRetryAfterMs(res.headers && res.headers.get && res.headers.get('retry-after'));
      throw err;
    }
    return data || {};
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e.name === 'AbortError') throw new ApiError(`请求超时（${urlPath}，已超过 ${(timeoutMs || 120000) / 1000} 秒）`);
    throw new ApiError(`网络错误（${urlPath}）：${scrub(e.message, key)}`);
  } finally {
    clearTimeout(timer);
  }
}

/** 自检：鉴权 + 全部 5 个模型是否可见 + 两套提交路由探测，零成本，不提交任何生成 */
async function selfCheck(base, key) {
  const results = [];
  const push = (name, ok, note) => results.push({ name, ok: !!ok, note: note || '' });
  if (!key || !key.startsWith('sk-') || key.length < 12) {
    push('API key 格式正确（sk- 开头）', false, 'key 为空或格式不对，请重新创建并粘贴完整 key');
    return { ok: false, results };
  }
  push('API key 格式正确（sk- 开头）', true, '已保存到本机（' + maskKey(key) + '）');
  // 1. 鉴权：GET /v1/models
  try {
    const data = await apiJson(base, key, '/v1/models', 'GET', null, 30000);
    const ids = Array.isArray(data.data) ? data.data.map((r) => r.id).filter(Boolean) : [];
    push('账号鉴权通过（GET /v1/models）', true, ids.length ? `可见 ${ids.length} 个模型` : 'key 有效');
    // 只核 zzai 自家模型：沧元/漫小白外部线不在 zzai 列表里，拿来核对必然
    // 误报不可用（外部线可用性看各自平台 key/余额，v7.13.5 修）
    for (const m of Object.values(models.MODELS).filter((x) => !x.provider || x.provider === 'zzai').sort((a, b) => a.rank - b.rank)) {
      push('视频模型可用：' + m.name, ids.includes(m.modelId) || ids.length === 0,
        ids.includes(m.modelId) ? '已在模型列表中看到 ' + m.modelId : '模型列表未返回该名称（中转可能不列出，提交时以实际返回为准）');
    }
    push('图片模型可用', ids.includes(IMAGE_MODEL) || ids.length === 0,
      ids.includes(IMAGE_MODEL) ? '已看到 zhenzhen-image-g-v2.6-lowprice' : '模型列表未返回该名称（中转可能不列出）');
  } catch (e) {
    const s = e.status;
    if (s === 401 || s === 403) {
      push('账号鉴权通过（GET /v1/models）', false, 'key 无效或已被禁用（HTTP ' + s + '），请回第 3 步重新创建 key');
    } else if (s === 402) {
      push('账号鉴权通过（GET /v1/models）', false, '账号余额不足（HTTP 402），请先充值 10–20 元');
    } else {
      push('账号鉴权通过（GET /v1/models）', false, '连接失败：' + scrub(e.message, key) + '（请检查网络，zzai.app 在国内直连）');
    }
    return { ok: false, results };
  }
  // 2. 路由探测：用空体 POST 探路，404 = 路由缺失，400/422 = 路由存在（参数不对，符合预期）
  for (const [name, urlPath] of [
    ['视频提交路由（新接口 POST /v1/videos，Seedance 用）', '/v1/videos'],
    ['视频提交路由（旧接口 POST /v1/video/generations，Wan / MiniMax 用）', '/v1/video/generations'],
    ['图片生成路由（POST /v1/image/generations）', '/v1/image/generations'],
  ]) {
    try {
      await apiJson(base, key, urlPath, 'POST', {}, 30000);
      push(name, true, '路由通畅');
    } catch (e) {
      if (e.status === 404) push(name, false, '该中转上没有这个路由（HTTP 404），请换渠道或联系平台');
      else push(name, true, '路由存在（探测返回 HTTP ' + (e.status || '未知') + '，属于预期：空参数被拒绝）');
    }
  }
  const ok = results.every((r) => r.ok);
  return { ok, results };
}

/** 读余额：GET /v1/dashboard/billing/subscription + /v1/dashboard/billing/usage
 * （网页版 2026-12-06 已验证的口径）。余额 = 这个 key 的总额度 − 已用额度；
 * 接口有明确 balance 字段时优先用它；hard_limit_usd ≥ 1000000 判为无限额度
 * （接口不返回具体金额）。只读，不扣费。 */
async function readBalance(base, key) {
  if (!key || !key.startsWith('sk-')) return { ok: false, error: '还没有配置 API key' };
  let sub = null, usage = null, lastErr = '';
  try { sub = await apiJson(base, key, '/v1/dashboard/billing/subscription', 'GET', null, 15000); } catch (e) { lastErr = e.message; }
  try { usage = await apiJson(base, key, '/v1/dashboard/billing/usage', 'GET', null, 15000); } catch (e) { lastErr = e.message; }
  if (!sub && !usage) return { ok: false, error: '读不到余额：' + lastErr };
  const bal = sub && (sub.balance !== undefined ? sub.balance : (sub.data && sub.data.balance));
  /* 接口明确返回无限哨兵值（balance 字段本身就是 unlimited/infinite）时才判无限 */
  if (typeof bal === 'string' && /unlimited|infinite/i.test(bal)) {
    return { ok: true, balance: null, unlimited: true };
  }
  if (bal !== undefined && bal !== null && isFinite(Number(bal))) {
    return { ok: true, balance: Number(bal), unlimited: false };
  }
  const hard = sub && (sub.hard_limit_usd !== undefined ? sub.hard_limit_usd : (sub.data && sub.data.hard_limit_usd));
  const used = usage && (usage.total_usage !== undefined ? usage.total_usage : (usage.data && usage.data.total_usage));
  if (hard !== undefined && hard !== null && isFinite(Number(hard))) {
    /* 只有接口真返回无限哨兵值（总额度 ≥ 1000000）才判无限；有限额度一律按
       总额度 − 已用额度算出真实剩余金额，绝不能因为没 balance 字段就判无限 */
    if (Number(hard) >= 1000000) return { ok: true, balance: null, unlimited: true };
    /* 用量接口没返回时旧版按已用 0 算，余额=总额度虚报，余额不足
       还会放行提交。读不到用量就如实报读不到。 */
    if (used === undefined || used === null || !isFinite(Number(used))) {
      return { ok: false, error: '计费接口只返回总额度、没返回已用量，读不到准确余额，请到 zzai 官网账户里看' };
    }
    return { ok: true, balance: Math.max(0, Math.round((Number(hard) - Number(used) / 100) * 100) / 100), unlimited: false };
  }
  return { ok: false, error: '计费接口没有返回余额字段，请到 zzai 官网账户里看准确余额' };
}

/** 上传报错必须点名 zzai：沧元/漫小白线也借 zzai 上传通道换参考素材链接，
 * 只报“上传失败 HTTP 401”会让用户误换生成平台的密钥（2026-12-22 实测）。 */
function uploadErrorMessage(status, name, detail, key) {
  const tail = scrub(String(detail || '').slice(0, 200), key);
  if (status === 401 || status === 403) {
    return `zzai 上传通道拒绝（${name}）：HTTP ${status}，zzai 的 sk- 密钥无效、被禁用或填错了`
      + `（不是沧元/漫小白密钥，也不是看总余额的系统访问令牌）。请到 zzai 官网后台确认/新建密钥，`
      + `填回客户端配置上方 zzai 密钥框保存后重试。${tail ? '平台原文：' + tail : ''}`;
  }
  return `zzai 上传失败（${name}）：HTTP ${status}${tail ? ' ' + tail : ''}`;
}

/** 上传本地文件 → 签名 URL（multipart，字段 file） */
async function uploadFile(base, key, filePath) {
  // v7.10：>45MB 先自动压缩到 <45MB 再传（服务端上限 50MB，413 教训）；
  // 压缩失败抛中文提示，不再把 413 英文错误甩给用户。
  filePath = await media.compressForUpload(filePath);
  const buf = fs.readFileSync(filePath);
  const boundary = '----fuke' + Date.now().toString(16) + Math.random().toString(16).slice(2);
  const name = path.basename(filePath).replace(/["\r\n]/g, '_'); // 文件名带引号会撑破 multipart 头
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
    : ext === '.webp' ? 'image/webp' : ext === '.mp4' ? 'video/mp4' : ext === '.mov' ? 'video/quicktime'
    : ext === '.mp3' ? 'audio/mpeg'
    : ext === '.wav' ? 'audio/wav' : ext === '.m4a' ? 'audio/mp4' : 'application/octet-stream';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${mime}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 300000);
  try {
    const res = await fetch(base + '/v1/files/upload', {
      method: 'POST',
      headers: { 'User-Agent': CHROME_UA, Authorization: 'Bearer ' + key, 'Content-Type': 'multipart/form-data; boundary=' + boundary },
      body: Buffer.concat([head, buf, tail]),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* ignore */ }
    if (!res.ok) throw new ApiError(uploadErrorMessage(res.status, name, (data && (data.message || data.error)) || text || '', key), res.status);
    const url = (data && (data.url || (data.data && data.data.url))) || null;
    if (!url || !/^https?:\/\//i.test(url)) throw new ApiError(`zzai 上传未返回可用 URL（${name}）：${scrub(JSON.stringify(data).slice(0, 200), key)}`);
    return url;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(`zzai 上传失败（${name}）：${scrub(e.message, key)}`);
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- 语音转写（视频反推对白字幕） ---------- */

/** 反推页的语言下拉文案 → ASR language 参数（ISO-639-1）；不认识的返回 ''，由模型自动识别 */
const ASR_LANG_MAP = {
  '中文': 'zh', '普通话': 'zh', '东北话': 'zh', '四川话': 'zh', '上海话': 'zh',
  '粤语': 'zh', '客家话': 'zh', '湖南话': 'zh', '江西话': 'zh', '河南话': 'zh', '山东话': 'zh',
  '英语': 'en', '日语': 'ja', '马来语': 'ms', '泰语': 'th', '越南语': 'vi',
  '印尼语': 'id', '西班牙语': 'es', '德语': 'de', '葡萄牙语': 'pt',
  '意大利语': 'it', '法语': 'fr', '俄语': 'ru', '韩语': 'ko', '哈萨克语': 'kk',
};
function asrLangCode(label) {
  return ASR_LANG_MAP[String(label || '').trim()] || '';
}

function fmtTs(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

/**
 * 把转写响应拼成原站对白格式：每段一行 `MM:SS"台词"`。
 * 时间轴只用接口返回的段 start，不编造；段内不切分（接口不给词级时间轴时，
 * 按时间切文本等于编造时间点）。没有 segments 时回退到顶层 text（只有一段，
 * 时间轴写 00:00）；全文为空则 lines 为 ''，由调用方如实说明原因。
 * 返回 { lines, billedSeconds }（billedSeconds 为接口 usage.seconds，向上取整的计费秒）。
 */
function formatAsrLines(data) {
  const segs = Array.isArray(data && data.segments) ? data.segments : [];
  const lines = [];
  for (const sg of segs) {
    const text = String((sg && sg.text) || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    lines.push(fmtTs(sg.start) + '"' + text + '"');
  }
  if (!lines.length) {
    const text = String((data && data.text) || '').replace(/\s+/g, ' ').trim();
    if (text) lines.push('00:00"' + text + '"');
  }
  const billed = (data && data.usage && Number(data.usage.seconds)) || null;
  return { lines: lines.join('\n'), billedSeconds: Number.isFinite(billed) && billed > 0 ? billed : null };
}

/* 同步付费接口防重复扣：聊天/视觉/转写没有服务端幂等键，连点或
   并发同参数调用会各扣一次。聊天做在途去重（同参数并发共用一次
   调用）；视觉描述/转写结果按文件内容 hash 缓存（进程内），反推
   重试不重复付费。缓存键只存 key 的 hash，不存 key 本身。 */
const chatInFlight = new Map();
const paidResultCache = new Map();
function paidCacheKey(kind, key, payload) {
  return kind + ':' + crypto.createHash('sha256')
    .update(String(key || '') + '|' + payload, 'utf8').digest('hex');
}
function paidCacheGet(k) { return paidResultCache.has(k) ? paidResultCache.get(k) : null; }
function paidCacheSet(k, v) {
  if (paidResultCache.size >= 200) paidResultCache.delete(paidResultCache.keys().next().value);
  paidResultCache.set(k, v);
  return v;
}

/**
 * 转写一段本地音频文件 → { lines, billedSeconds, model, language }。
 * key 只放 Authorization 请求头；错误信息里绝不回显 key 与音频内容。
 */
async function transcribeAudio(base, key, audioPath, langLabel) {
  if (!key || !key.startsWith('sk-')) throw new ApiError('语音转写需要先登录 zzai key');
  const buf = fs.readFileSync(audioPath);
  const cacheKey = paidCacheKey('asr', key,
    crypto.createHash('sha256').update(buf).digest('hex') + '|' + (langLabel || ''));
  const cached = paidCacheGet(cacheKey);
  if (cached) return { ...cached, cached: true };
  const boundary = '----fukeasr' + Date.now().toString(16) + Math.random().toString(16).slice(2);
  const field = (name, val) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${val}\r\n`);
  const parts = [field('model', ASR_MODEL)];
  const lc = asrLangCode(langLabel);
  if (lc) parts.push(field('language', lc));
  parts.push(field('response_format', 'verbose_json'));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\nContent-Type: audio/wav\r\n\r\n`));
  parts.push(buf);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 180000);
  try {
    const res = await fetch(base + '/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        'User-Agent': CHROME_UA,
        Authorization: 'Bearer ' + key,
        'Content-Type': 'multipart/form-data; boundary=' + boundary,
      },
      body: Buffer.concat(parts),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON 响应 */ }
    if (!res.ok) {
      const detail = (data && (data.message || (data.error && (data.error.message || data.error)) || data.msg)) || text || res.statusText;
      throw new ApiError(`语音转写失败：HTTP ${res.status} ${scrub(String(detail).slice(0, 200), key)}`, res.status);
    }
    const f = formatAsrLines(data || {});
    return paidCacheSet(cacheKey, {
      lines: f.lines,
      billedSeconds: f.billedSeconds,
      model: ASR_MODEL,
      language: (data && data.language) || lc || '',
      /* N-T1：同时返回结构化分段（start/end/text），供模板拆解按时间轴把
         对白分到各镜头；反推页只用 lines，不受影响。 */
      segments: Array.isArray(data && data.segments)
        ? data.segments.map((sg) => ({ start: Number(sg.start) || 0, end: Number(sg.end) || 0, text: String(sg.text || '').trim() })).filter((sg) => sg.text)
        : [],
    });
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e.name === 'AbortError') throw new ApiError('语音转写超时（180 秒），请重试');
    throw new ApiError(`语音转写失败：${scrub(e.message, key)}`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 纯文本聊天（模板按产品重写用）：POST /v1/chat/completions
 * （qwen/qwen3.8-omni-flash，与 describeFrame 同模型同接口，只是不带图）。
 * messages 为 OpenAI 格式 [{role, content}]；返回 { content, usage }。
 * usage 只有 token 数，接口不返回金额，费用以账单为准（重写一次约
 * 1500–2500 tokens，远低于 ¥0.10）。
 */
async function chatText(base, key, messages, opts) {
  if (!key || !key.startsWith('sk-')) throw new ApiError('聊天需要先登录 zzai key');
  const o = opts || {};
  const body = {
    model: VISION_MODEL,
    messages,
    max_tokens: o.maxTokens || 1500,
    temperature: o.temperature === undefined ? 0.3 : o.temperature,
  };
  /* 在途去重：编导/重写连点或并发同参数只调一次、只扣一次；
     完成后的再次调用仍是新调用（用户改需求重新写不受影响）。 */
  const flightKey = paidCacheKey('chat', key, JSON.stringify(body));
  if (chatInFlight.has(flightKey)) return chatInFlight.get(flightKey);
  const job = (async () => {
    const data = await apiJson(base, key, '/v1/chat/completions', 'POST', body, o.timeoutMs || 120000);
    const content = String((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '').trim();
    if (!content) throw new ApiError('聊天模型没有返回内容：' + scrub(JSON.stringify(data).slice(0, 200), key));
    return { content, usage: data.usage || null };
  })();
  chatInFlight.set(flightKey, job);
  try { return await job; } finally { chatInFlight.delete(flightKey); }
}

 /**
 * 视觉描述一帧（N-T1/N-T3）：先上传帧图拿签名 URL，再调
 * POST /v1/chat/completions（qwen/qwen3.8-omni-flash，OpenAI 兼容），
 * 消息里带 image_url。返回 { description, usage }；usage 只有 token 数，
 * 接口不返回金额，费用以账单为准（实测每镜约 1100–1600 tokens）。
 * 失败时抛 ApiError，由调用方按镜留空、不断整条拆解。
 */
async function describeFrame(base, key, imagePath, prompt) {
  if (!key || !key.startsWith('sk-')) throw new ApiError('视觉描述需要先登录 zzai key');
  const fileHash = crypto.createHash('sha256').update(fs.readFileSync(imagePath)).digest('hex');
  const cacheKey = paidCacheKey('vision', key, fileHash + '|' + (prompt || VISION_PROMPT));
  const cached = paidCacheGet(cacheKey);
  if (cached) return { ...cached, cached: true };
  const url = await uploadFile(base, key, imagePath);
  const data = await apiJson(base, key, '/v1/chat/completions', 'POST', {
    model: VISION_MODEL,
    messages: [{ role: 'user', content: [
      { type: 'text', text: prompt || VISION_PROMPT },
      { type: 'image_url', image_url: { url } },
    ] }],
    max_tokens: 200,
  }, 120000);
  const content = String((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '').trim();
  if (!content) throw new ApiError('视觉模型没有返回描述：' + scrub(JSON.stringify(data).slice(0, 200), key));
  return paidCacheSet(cacheKey, { description: content, usage: data.usage || null });
}


/* 整视频理解（v7.15.33，2026-12-24探针实测通：video_url透传、5秒约¥0.019）：
   上传降采样代理视频，content带video_url+fps:2，一次出结构化JSON。
   对白模型听不准（探针幻听），提示词已要求不转写，对白走本地/ASR。
   enable_thinking:false 先试，网关400拒该参数时去掉重试一次（400未建任务不扣费口径）。 */
async function analyzeVideoWhole(base, key, videoPath, promptText, opts) {
  if (!key || !key.startsWith('sk-')) throw new ApiError('整视频分析需要先登录 zzai key');
  const o = opts || {};
  const fileHash = crypto.createHash('sha256').update(fs.readFileSync(videoPath)).digest('hex');
  const cacheKey = paidCacheKey('revvideo', key, fileHash + '|' + String(promptText || ''));
  const cached = paidCacheGet(cacheKey);
  if (cached) return { ...cached, cached: true };
  const url = o.videoUrl || await (o.uploadImpl || uploadFile)(base, key, videoPath);
  const mkBody = (thinking) => Object.assign({
    model: VISION_MODEL,
    messages: [{ role: 'user', content: [
      { type: 'video_url', video_url: { url }, fps: 2 },
      { type: 'text', text: String(promptText || '') },
    ] }],
    max_tokens: o.maxTokens || 6000, temperature: 0.1,
  }, thinking ? { enable_thinking: false } : {});
  const post = o.postJson || ((b) => apiJson(base, key, '/v1/chat/completions', 'POST', b, o.timeoutMs || 300000));
  let data;
  try { data = await post(mkBody(true)); }
  catch (e) {
    if (e && e.status === 400) data = await post(mkBody(false)); else throw e;
  }
  const content = String((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '').trim();
  if (!content) throw new ApiError('整视频分析没有返回内容：' + scrub(JSON.stringify(data).slice(0, 200), key));
  return paidCacheSet(cacheKey, { content, usage: data.usage || null });
}

/** 图片重绘（异步）：返回本地保存的图片路径 */
async function genImage(base, key, prompt, refPaths, size, outPath, onStatus, opts) {
  const o = opts || {};
  const refs = [];
  for (const p of refPaths || []) {
    if (p.startsWith('http://') || p.startsWith('https://') || p.startsWith('data:')) refs.push(p);
    else refs.push(await uploadFile(base, key, p));
  }
  const body = { model: IMAGE_MODEL, prompt, size: size || '9:16', n: 1 };
  if (refs.length) body.images = refs;
  const postJson = o.postJson || ((p2, b2) => apiJson(base, key, p2, 'POST', b2, 120000));
  const fetchJson = o.fetchJson || ((p2) => apiJson(base, key, p2, 'GET', null, 60000));
  const sleepImpl = o.sleepImpl || sleep;
  const created = await postJson('/v1/image/generations', body);
  const taskId = created.task_id || created.id || (created.data && (created.data.task_id || created.data.id));
  if (!taskId) throw new ApiError('图片任务未返回 task_id：' + scrub(JSON.stringify(created).slice(0, 300), key));
  const deadline = Date.now() + (o.timeoutMs || 600000);
  let pollFailures = 0;
  while (Date.now() < deadline) {
    await sleepImpl(o.intervalMs || 5000);
    let reply;
    try {
      reply = await fetchJson('/v1/image/generations/' + encodeURIComponent(taskId));
      pollFailures = 0;
    } catch (e) {
      /* 轮询是读操作：一次网络抖动旧版整单失败，用户重试会重新
         提交一张新图重复扣费。退避重试到超时，任务号不丢。 */
      if (!backoff.isRetryableReadError(e)) throw e;
      await sleepImpl(backoff.backoffDelay(pollFailures++, {
        baseMs: o.intervalMs || 5000, capMs: 60000, retryAfterMs: e.retryAfterMs || 0,
      }, o.randomFn));
      continue;
    }
    const row = reply.data || reply;
    const status = String(row.status || '').toUpperCase();
    if (onStatus) onStatus(status);
    if (['SUCCESS', 'SUCCEEDED', 'COMPLETED', 'COMPLETE', 'DONE', 'FINISHED'].includes(status)) {
      const url = row.result_url || row.output_url || row.url
        || (row.metadata && row.metadata.url)
        || (Array.isArray(row.data) && row.data[0] && (row.data[0].url || row.data[0].result_url));
      if (!url) throw new ApiError('图片生成成功但未返回结果地址（task_id：' + taskId + '）');
      await downloadFile(url, outPath, { expectVideo: false, ...(o.downloadOpts || {}) });
      const amt = row.usage && row.usage.amount;
      return { outPath, taskId, cost: (amt !== undefined && amt !== null && isFinite(Number(amt))) ? Number(amt) : null };
    }
    if (['FAILED', 'FAILURE', 'CANCELLED', 'CANCELED', 'EXPIRED', 'REJECTED', 'ERROR'].includes(status)) {
      throw terminalError('图片生成失败：' + scrub(row.fail_reason || (row.error && (row.error.message || row.error)) || status, key), taskId, status);
    }
  }
  const timeoutErr = new ApiError('图片生成超时（task_id：' + taskId + '），任务可能还在生成，不要重新提交新图');
  timeoutErr.pollTimeout = true; timeoutErr.taskId = taskId;
  throw timeoutErr;
}

/**
 * 按模型组装视频提交请求体（纯函数，方便 dry-run 测试）。
 * opts: { modelKey, prompt, imageUrls, videoUrls, audioUrls, seconds, resolution, ratio, maxCost }
 *  - imageUrls: 参考图 URL（本段首帧、上一段末帧、角色图、产品图）
 *  - videoUrls: 参考视频 URL（本流水线一般为空；Wan 3.0 带参考视频时最长 15 秒）
 *  - audioUrls: 参考音频 URL（声音样本）
 *  - resolution: 客户端档位 '480p' | '768p' | '1080p'，这里按模型映射
 *    （768P 只有 MiniMax 有，Seedance/Wan 映射到 720p/720P）
 *  - maxCost: 单次提交费用上限（元），可选；提交时走 X-Max-Cost 请求头，
 *    预估超上限时网关在预扣前拒绝，不创建任务、不扣费
 * 返回 { model, path, body, headers }；校验不通过直接抛 ApiError（提交前拦截，
 * 绝不把非法参数发出去等平台静默改档）。
 */
function buildVideoBody(opts) {
  if (!opts || !models.isKnownModel(opts.modelKey)) {
    const e = new ApiError('模型不对：' + ((opts && opts.modelKey) || '未指定') + ' 不在模型表里，已拦下未提交、未扣费', 400);
    e.notSubmitted = true;
    throw e;
  }
  const m = models.getModel(opts.modelKey);
  const imageUrls = (opts.imageUrls || []).filter(Boolean);
  const videoUrls = (opts.videoUrls || []).filter(Boolean);
  const audioUrls = (opts.audioUrls || []).filter(Boolean);
  const seconds = Number(opts.seconds);

  // N-01 Seedance 2.5 edit 模式（P8 三次 400 探明的完整条件）：必须带参考
  // 视频 + ratio=adaptive + duration=-1（输出保持该段原片长度）。段长校验
  // 在这里放开：duration=-1 时不按固定秒数校验（planner 的段长只用来
  // 切片段、算预估，不再当提交秒数）。预估（forEstimate）时仍用真实段长
  // 问价：预估接口要按秒数计价，-1 问不出价；真正提交才发 -1。
  const isEditMode = !!(m.editMode && videoUrls.length > 0);
  if (!isEditMode) {
    const secErr = models.validateSeconds(m.key, seconds, videoUrls.length > 0);
    if (secErr) { const e = new ApiError(secErr, 400); e.notSubmitted = true; throw e; }
  }
  const matErr = models.validateMaterials(m.key, imageUrls.length, videoUrls.length, audioUrls.length, opts.forEstimate ? { skipMin: true } : null);
  if (matErr) { const e = new ApiError(matErr, 400); e.notSubmitted = true; throw e; }

  const resolution = models.resolutionFor(m.key, opts.resolution);
  const metadata = { resolution, ratio: m.charswap ? 'auto' : (isEditMode ? 'adaptive' : (opts.ratio || '9:16')) }; // 角色替换极速版比例跟随源视频（实测 ratio=auto）

  // 素材结构按模型分流（见文件头注释）
  let topImages = null;
  if (m.materials === 'content' || m.materials === 'content+images') {
    const content = [];
    imageUrls.forEach((u, i) => content.push({ type: 'image_url', image_url: { url: u } }));
    videoUrls.forEach((u) => content.push({ type: 'video_url', video_url: { url: u } }));
    audioUrls.forEach((u) => content.push({ type: 'audio_url', audio_url: { url: u } }));
    metadata.content = content;
    if (m.materials === 'content+images') {
      // Wan 3.0：结构待实测，顶层 images 兜底
      topImages = imageUrls;
    }
    if (m.editMode && videoUrls.length > 0) {
      // Seedance 2.5 multi：只改一处，保留动作、节奏和镜头（1:1 复刻要的就是这个）。
      // 真 key 实测（2026-12-06）：edit 模式必须带参考视频，光有图片会 400
      // "edit requires a reference video"；没视频时不加这个字段，走普通 multi。
      metadata.omni_reference_task_type = 'edit';
    }
  } else {
    // MiniMax-H3 OW：2026-12-09 真生成探测确认（见
    // r11-boot-replace/numbering-test/minimax-probe/）：视频参考走
    // metadata.content 里的 video_url 元素（与 Seedance 同结构），网关认且
    // 模型真用视频——fast 版 5 秒 480P ¥0.45、std 版 ¥0.20，换靴子 1/2/4 秒
    // 三帧场景/动作/字幕全保留、靴子全换对。有 videoUrls 时把图 + 视频都放进
    // metadata.content（图在前、视频在后，与提示词 @图片N / @视频1 的编号口径
    // 一致），顶层 images 保留作兜底（Wan 的 content+images 同款做法）；没视频
    // 时保持原样（顶层 images + metadata.audio_urls）。
    // 注意：pipeline.refVideoUrlsFor v7.4 起也给 MiniMax 发视频（materials
    // 'images'，守门条件与 Wan 对齐）；这里只负责提交体认视频。
    topImages = imageUrls;
    if (audioUrls.length) metadata.audio_urls = audioUrls.slice(0, 3);
    if (videoUrls.length) {
      const content = [];
      imageUrls.forEach((u) => content.push({ type: 'image_url', image_url: { url: u } }));
      videoUrls.forEach((u) => content.push({ type: 'video_url', video_url: { url: u } }));
      metadata.content = content;
    }
  }

  const body = {
    model: m.modelId,
    // 角色替换极速版无需提示词（实测无 prompt 出片），不发空提示词字段
    ...(m.charswap ? {} : { prompt: opts.prompt }),
    // edit 模式发 -1（输出保持该段原片长度）；预估时发真实段长（见上）
    seconds: isEditMode && !opts.forEstimate ? '-1' : String(seconds),
    metadata,
  };
  if (topImages && topImages.length) body.images = topImages;

  const headers = {};
  if (opts.maxCost !== null && opts.maxCost !== undefined && opts.maxCost !== '') {
    const cap = Number(opts.maxCost);
    if (isFinite(cap) && cap > 0) headers['X-Max-Cost'] = String(cap);
  }
  return { model: m, path: models.submitPath(m.key), body, headers };
}

/** 提交一段视频生成，返回 { taskId, modelKey }。
 *  新参数 opts 对象（见 buildVideoBody）；老的位置参数调用已全部改掉，
 *  这里只收对象，收到字符串直接报错，避免静默走错模型。 */
async function submitVideo(base, key, opts) {
  if (!opts || typeof opts !== 'object') { const e = new ApiError('submitVideo 参数不对：请传 { modelKey, prompt, imageUrls, seconds, resolution, ratio }', 400); e.notSubmitted = true; throw e; }
  const built = buildVideoBody(opts);
  let created;
  try {
    created = await apiJson(base, key, built.path, 'POST', built.body, 120000, built.headers);
  } catch (e) {
    // 预估超上限：网关在预扣前拒绝，不创建任务、不扣费
    if (e.status === 400 && /estimate_exceeds_max_cost|max.?cost/i.test(e.message)) {
      throw new ApiError('本次提交的预估费用超过了你设的单段上限（¥' + opts.maxCost + '），已拒绝提交，没有扣费。请调高上限或换更便宜的模型/分辨率再试。', 400);
    }
    throw e;
  }
  const taskId = created.task_id || created.taskId || created.id
    || (created.data && (created.data.task_id || created.data.taskId || created.data.id));
  if (!taskId) throw new ApiError('视频任务未返回 task_id：' + scrub(JSON.stringify(created).slice(0, 300), key));
  /* 回执验参考（与沧元/漫小白同口径）：旧版 zzai 根本不验，回执
     videos=0 参考被丢弃也照样轮询出片冒充复刻。dropped 由调用方
     存档任务号后停下，同参数不重复提交。 */
  return {
    taskId, modelKey: built.model.key, modelName: built.model.name,
    receipt: created, verification: verifyReceipt(built.body, created, { roleImageCount: opts.roleImageCount }),
  };
}

/** 轮询视频任务。modelKey 决定走哪套接口、认哪种状态词：
 *  - 新接口（Seedance）：completed 成功（结果 metadata.url）、failed 失败，
 *    queued / in_progress 进行中（带 progress 0–100）
 *  - 旧接口（Wan / MiniMax）：SUCCESS / SUCCEEDED 成功（结果 data.result_url），
 *    FAILED / FAILURE / CANCELLED / EXPIRED 失败
 *  成功返回 { url, cost, currency }：cost 是终态 usage.amount（最终实扣），
 *  失败全额退款（usage.amount 为 0）。onStatus(status, progress) 供进度显示。 */
async function pollVideo(base, key, taskId, modelKey, onStatus, isCancelled, timeoutMs, opts) {
  const o = opts || {};
  const m = models.getModel(modelKey);
  const path = models.pollPath(m.key, taskId);
  const isNew = m.api === 'new';
  const intervalMs = o.intervalMs || 10000;
  const fetchJson = o.fetchJson || ((p) => apiJson(base, key, p, 'GET', null, 60000));
  const sleepImpl = o.sleepImpl || sleep;
  const deadline = Date.now() + (timeoutMs || 3600000);
  let pollFailures = 0;
  while (Date.now() < deadline) {
    if (isCancelled && isCancelled()) throw new ApiError('已取消');
    await sleepImpl(intervalMs);
    if (isCancelled && isCancelled()) throw new ApiError('已取消');
    let reply;
    try {
      reply = await fetchJson(path);
      pollFailures = 0;
    } catch (e) {
      /* 轮询是读操作：网络抖动/429/5xx 退避重试到截止时间，
         不因一次抖动就整段失败（任务号已存档，重试不重复扣费）。
         鉴权/参数类 4xx 立即抛。 */
      if (!backoff.isRetryableReadError(e)) throw e;
      const delay = backoff.backoffDelay(pollFailures++, {
        baseMs: intervalMs, capMs: 60000, retryAfterMs: e.retryAfterMs || 0,
      }, o.randomFn);
      if (Date.now() + delay >= deadline) break;
      if (onStatus) onStatus('轮询重试', undefined);
      await sleepImpl(delay);
      continue;
    }
    const row = reply.data || reply;
    const rawStatus = String(row.status || '');
    const status = rawStatus.toUpperCase();
    if (onStatus) onStatus(status, row.progress);
    const DONE = ['COMPLETED', 'COMPLETE', 'SUCCEEDED', 'SUCCESS', 'DONE', 'FINISHED', 'FINISH'];
    const FAILED = ['FAILED', 'FAILURE', 'CANCELLED', 'CANCELED', 'EXPIRED', 'REJECTED', 'DENIED', 'ERROR', 'GENERATION_FAILED', 'TIMEOUT', 'TIMED_OUT', 'ABORTED'];
    const pickUrl = () => {
      const candidates = [
        row.metadata && row.metadata.url, row.result_url, row.output_url, row.download_url, row.video_url, row.url,
        row.data && row.data.result_url, row.data && row.data.output_url,
        row.data && row.data.content && row.data.content.video_url,
        row.content && row.content.video_url, row.output && row.output.url,
        Array.isArray(row.results) && row.results[0] && (row.results[0].url || row.results[0].result_url),
      ];
      return candidates.find((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) || null;
    };
    const amt = row.usage && row.usage.amount;
    const cost = (amt !== undefined && amt !== null && isFinite(Number(amt))) ? Number(amt) : null;
    if (DONE.includes(status)) {
      const url = pickUrl();
      if (!url) throw new ApiError('视频生成成功但未返回结果地址（' + (isNew ? '新接口 metadata.url' : 'result_url') + ' 为空，任务号已保留）');
      return { url, cost, currency: (row.usage && row.usage.currency) || null };
    }
    if (FAILED.includes(status)) {
      const err = row.error || {};
      const te = terminalError(scrub('视频生成失败（' + status.toLowerCase() + '，退费以回执明确字段/账单为准）：'
        + (err.message || err.code || row.fail_reason || '平台未给出原因，可能是余额不足或参考图不合规，请检查余额后重试该段'), key), taskId, status);
      te.refundEvidence = reply;
      throw te;
    }
    // QUEUED / IN_PROGRESS / 排队等进行中状态：继续等到截止
  }
  const timeoutErr = new ApiError('视频生成超时（task_id：' + taskId + '），任务可能还在生成，点重试恢复轮询、不重复提交不重复扣费');
  timeoutErr.pollTimeout = true; timeoutErr.taskId = taskId;
  throw timeoutErr;
}

/** 单次查状态（对账用，只读 GET，不轮询）：返回 {done,failed,status,progress,url,cost}。 */
async function fetchVideoStatus(base, key, taskId, modelKey) {
  const m = models.getModel(modelKey);
  const reply = await apiJson(base, key, models.pollPath(m.key, taskId), 'GET', null, 60000);
  const row = reply.data || reply;
  const status = String(row.status || '').toUpperCase();
  const DONE = ['COMPLETED','COMPLETE','SUCCEEDED','SUCCESS','DONE','FINISHED','FINISH'];
  const FAILED = ['FAILED','FAILURE','CANCELLED','CANCELED','EXPIRED','REJECTED','DENIED','ERROR','GENERATION_FAILED','TIMEOUT','TIMED_OUT','ABORTED'];
  const url = [row.metadata && row.metadata.url, row.result_url, row.output_url, row.download_url, row.video_url, row.url]
    .find((u) => typeof u === 'string' && /^https?:\/\//i.test(u)) || null;
  const amt = row.usage && row.usage.amount;
  return { done: DONE.includes(status), failed: FAILED.includes(status), status: status || 'PENDING',
    progress: row.progress, url, cost: (amt !== undefined && amt !== null && isFinite(Number(amt))) ? Number(amt) : null,
    error: FAILED.includes(status) ? ((row.error && (row.error.message || row.error.code)) || row.fail_reason || status) : null };
}

/** 费用预估：调 /estimate（提交路径 + /estimate），请求体与提交完全相同；
 *  预估不创建任务、不预扣余额、不收费；每账户每分钟最多 120 次。
 *  返回 { ok, amount, currency, range, basis, confidence, approximate, note }。
 *  注意：新接口 /v1/videos/estimate 在文档总表里没有列出，可能 404——
 *  404 时返回 ok:false（调用方回退到区间价展示），不抛错、不影响生成。
 *  其他错误（如 401/402）照常抛出，让调用方如实提示。 */
async function estimateVideo(base, key, opts) {
  // 预估只是问价：buildVideoBody 的素材下限检查要跳过（forEstimate），否则
  // 1:1 预估传空 imageUrls 会被拦住。真正提交走 submitVideo，不带这标志。
  const built = buildVideoBody({ ...(opts || {}), forEstimate: true });
  const estPath = models.estimatePath(built.model.key);
  let data;
  try {
    data = await apiJson(base, key, estPath, 'POST', built.body, 60000);
  } catch (e) {
    if (e.status === 404) {
      // 新接口 /v1/videos/estimate 在文档总表里没有、真实接口返回 404
      // "Invalid URL"，Seedance 三模型走新接口提交、却没有新接口预估。
      // 2026-12-07 预估接口实测：老接口 /v1/video/generations/estimate 能给
      // Seedance 模型报价（5 秒 480P ¥2.87，与同日真 key 实扣 ¥2.88 基本一致），
      // 所以新接口 404 时改走老接口重试一次；老接口也 404/报错时再回退到区间价。
      if (estPath === '/v1/videos/estimate') {
        try {
          data = await apiJson(base, key, '/v1/video/generations/estimate', 'POST', built.body, 60000);
        } catch (e2) {
          if (e2.status === 404) {
            return { ok: false, note: built.model.name + ' 的预估接口暂不可用（新老接口均返回 404），以模型页区间价为准：' + built.model.priceRange };
          }
          throw e2;
        }
      } else {
        return { ok: false, note: built.model.name + ' 的预估接口暂不可用（' + estPath + ' 返回 404），以模型页区间价为准：' + built.model.priceRange };
      }
    } else {
      throw e;
    }
  }
  if (!data || data.estimate_available === false) {
    return { ok: false, note: built.model.name + ' 的预估接口未返回金额，以区间价为准：' + built.model.priceRange };
  }
  const amount = data.amount !== undefined && data.amount !== null ? Number(data.amount) : null;
  if (amount === null || !isFinite(amount) || amount < 0) {
    return { ok: false, note: built.model.name + ' 的预估接口未返回可用金额，以区间价为准：' + built.model.priceRange };
  }
  return {
    ok: true,
    modelKey: built.model.key,
    modelName: built.model.name,
    amount,
    currency: data.currency || 'CNY',
    range: data.range || null,
    basis: data.basis || null,
    confidence: data.confidence || null,
    approximate: !!data.approximate,
    note: '',
  };
}

/** 下载结果文件，必须带 Chrome UA（否则 Cloudflare Error 1010）。
 * v7.15.22 N5：走 net-fetch.downloadToFile——域名白名单+跳转复查+
 * HTML冒充/截断拦截+重试上限+原子落盘+probe+SHA。图片下载传
 * opts.expectVideo=false 跳过视频 probe。返回字节数，详情回填
 * opts.downloadInfo。 */
async function downloadFile(url, destPath, opts) {
  const o = opts || {};
  const { downloadToFile } = require('./net-fetch');
  try {
    return await downloadToFile(url, destPath, {
      ...o,
      fetchImpl: o.fetchImpl || fetch,
      enforceWhitelist: o.enforceWhitelist !== undefined ? o.enforceWhitelist : !o.fetchImpl,
      headers: { 'User-Agent': CHROME_UA, ...(o.headers || {}) },
    });
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const err = new ApiError(e && e.message ? e.message : '下载结果失败', (e && e.status) || 0);
    err.retryAfterMs = e && e.retryAfterMs; err.downloadBlocked = !!(e && e.downloadBlocked);
    err.truncated = !!(e && e.truncated); err.probeFailed = !!(e && e.probeFailed);
    throw err;
  }
}

/** 超级编导真看图消息（v7.13.5）：素材图以 image_url 随消息发给视觉模型，
 * 不是只在文字里报张数。labeledUrls=[{label,url}]，每张图前带一句标签
 * （商品素材/固定人物/固定场景），模型据此认主体外观。纯函数可测。 */
function buildDirectorMessages(system, userText, labeledUrls) {
  const content = [{ type: 'text', text: String(userText || '') }];
  for (const it of labeledUrls || []) {
    if (!it || !it.url) continue;
    if (it.label) content.push({ type: 'text', text: '【' + it.label + '】见下图：' });
    content.push({ type: 'image_url', image_url: { url: it.url } });
  }
  return [
    { role: 'system', content: String(system || '') },
    { role: 'user', content },
  ];
}

module.exports = {
  CHROME_UA, VIDEO_MODEL, IMAGE_MODEL, DEFAULT_BASE,
  ApiError, terminalError, selfCheck, uploadFile, uploadErrorMessage, genImage, submitVideo, pollVideo, estimateVideo,
  downloadFile, maskKey, scrub, buildVideoBody, readBalance, fetchVideoStatus,
  ASR_MODEL, ASR_YUAN_PER_MIN, asrLangCode, formatAsrLines, transcribeAudio,
  VISION_MODEL, VISION_PROMPT, describeFrame, chatText, buildDirectorMessages, analyzeVideoWhole,
};

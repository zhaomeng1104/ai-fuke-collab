/**
 * AI 批量复刻 — 模板真逐镜头拆解（N-T1 / N-T3 本地反推管线）
 *
 * 拆解重写 = 视频反推的“提示词 + 分镜 + 对白”三块，客户端反推已经会做
 * 其中两块半。本模块把反推积木拼成模板拆解：
 *   演示视频（WALL_VIDEOS 公开地址）→ ffmpeg 场景检测切镜头
 *   → 每镜抽 1 帧（缩到 360 宽）→ 视觉模型逐镜描述（qwen3.8-omni-flash）
 *   → ASR 转写对白（mai-transcribe-2.5，带分段时间轴）
 *   → 按时间轴把对白分到各镜头 → 拼成逐镜头数据（desc + 对白 + 时长）
 *
 * 2026-12-09 模板 23（零食大礼包开箱，15 秒）实测结论，写死在实现里：
 *  1. select='gt(scene,0.4)' 在该模板上检出 0 个切点——15 秒一镜到底，
 *     4 个节拍全在一个连续镜头里。所以切点不够时不硬切，改按 struct
 *     节拍均分（兜底），拆出来的仍是 4 镜真实描述 + 对白。
 *  2. ASR 只返回 1 个 0–15.07 秒整段（无逐句时间轴），对白按内容顺序
 *     切分到各镜（先按句号切，不够再按逗号切最长的句），绝不编造时间点。
 *  3. 视觉模型场景/动作/镜头角度准，产品名不可靠（4 镜认成土豆/白萝卜/
 *     长条农产品/黄心土豆，实际是雪莲果）——描述只定镜头动作/场景，
 *     产品身份仍以用户产品图 + 产品名为准。
 *
 * 场景检测实现在本模块内（detectScenes），不碰 media.js——另一路
 * （N-01/N-02）也在 media.js 加 detectScenes/splitByScenes，两路各写
 * 各的，互不抢同一块地方；等那路落定后再合并不迟。
 *
 * 费用（实测）：ASR 15 秒约 ¥0.03（usage.seconds=16，¥0.10/分钟）；
 * 视觉每镜约 1100–1600 tokens（360 宽帧），接口不返回金额，4 镜合计
 * 约 ¥0.10–0.20；每模板一次拆解约 ¥0.20，缓存后永久复用。
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const media = require('./media');
const zzai = require('./zzai');

const CACHE_VERSION = 1;
/* v7.15.22 模板分解费单一来源：全仓只认这里的金额/构成。
   不执行拆解（无 key/失败回落/缓存复用）分解费 ¥0，不收；
   执行了才按构成明示：ASR + 逐镜视觉 + 重写，预计合计封顶
   DECOMPOSE_FEE_YUAN，以 zzai 账单为准。main/pipeline 禁止再写死 0.20。 */
const DECOMPOSE_FEE_YUAN = 0.20;
const DECOMPOSE_ASR_YUAN_PER_MIN = 0.10;
const DECOMPOSE_VISION_YUAN_PER_SHOT = 0.005;
function decomposeFeeBreakdown(o) {
  const x = o || {};
  const executed = !!x.executed;
  const copies = Math.max(1, parseInt(x.copies, 10) || 1);
  if (!executed) {
    return { executed: false, total: 0, perCopy: 0, copies,
      components: { asr: 0, vision: 0, rewrite: 0 },
      note: '未执行模板拆解（' + (x.reason || '未触发/缓存复用/失败回落') + '），分解费 ¥0，不收' };
  }
  const shots = Math.max(0, parseInt(x.shots, 10) || 0);
  const asrSec = Math.max(0, Number(x.asrSeconds) || Number(x.durationSec) || 0);
  const asr = Math.round((asrSec / 60) * DECOMPOSE_ASR_YUAN_PER_MIN * 100) / 100;
  const vision = Math.round(shots * DECOMPOSE_VISION_YUAN_PER_SHOT * 100) / 100;
  const rewrite = Math.max(0, Math.round((DECOMPOSE_FEE_YUAN - asr - vision) * 100) / 100);
  const total = Math.round((asr + vision + rewrite) * 100) / 100;
  return { executed: true, total, perCopy: Math.round((total / copies) * 100) / 100, copies,
    components: { asr, vision, rewrite },
    note: '模板拆解费构成：ASR 约¥' + asr.toFixed(2) + ' + 逐镜视觉约¥' + vision.toFixed(2)
      + ' + 重写约¥' + rewrite.toFixed(2) + ' = 预计¥' + total.toFixed(2)
      + (copies > 1 ? '（' + copies + ' 条分摊，每条¥' + (Math.round((total / copies) * 100) / 100).toFixed(2) + '）' : '')
      + '，以 zzai 账单为准' };
}
const SCENE_THRESHOLD = 0.4;
const MAX_SHOTS = 8;
const FRAME_WIDTH = 360; // 视觉帧宽：360 宽约 297 prompt tokens，720 宽约 957，描述质量无差别

function cacheDir(userDataDir) { return path.join(userDataDir, 'tpl-decompose'); }
/* tplId 来自渲染层 payload：带 ../ 时旧版能把缓存写到目录外。 */
function safeTplId(tplId) { return String(tplId || 'unknown').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'unknown'; }
function cacheFile(userDataDir, tplId) { return path.join(cacheDir(userDataDir), 'tpl-' + safeTplId(tplId) + '.json'); }
function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** 读缓存：版本不对或文件坏了都返回 null（当作没拆过，重新拆）。 */
function loadCached(userDataDir, tplId) {
  try {
    const file = cacheFile(userDataDir, tplId);
    if (!fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || data.v !== CACHE_VERSION || !Array.isArray(data.shots) || !data.shots.length) return null;
    return data;
  } catch { return null; }
}

function saveCached(userDataDir, tplId, data) {
  /* 原子落盘：写一半崩溃旧版留坏缓存，下次当没拆过重新付费拆解。 */
  writeJsonAtomic(cacheFile(userDataDir, tplId), data);
  return data;
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    execFile(media.resolveFfmpeg(), args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 180000, killSignal: 'SIGKILL' }, (err, stdout, stderr) => {
      if (err) reject(new Error('ffmpeg 执行失败：' + (stderr || err.message).slice(0, 300)));
      else resolve({ stdout, stderr });
    });
  });
}

/**
 * ffmpeg 场景检测：select='gt(scene,0.4)' + showinfo，解析切点时间。
 * 注意 select 的 scene 分数与 scdet 不是同一量纲（硬切在 scdet 上约 15，
 * 在 select 上约 0.5），阈值 0.4 只认硬切；首帧（对黑场）恒触发，
 * t <= 0.5 的直接丢掉；同一秒内多次触发只留第一个。
 * 失败时抛错，由调用方兜底（不拦拆解）。
 */
async function detectScenes(videoPath, threshold) {
  const th = threshold === undefined || threshold === null ? SCENE_THRESHOLD : threshold;
  const { stderr } = await runFfmpeg(['-v', 'info', '-i', videoPath, '-vf', "select='gt(scene," + th + ")',showinfo", '-f', 'null', '-']);
  const cuts = [];
  const re = /pts_time:([0-9.]+)/g;
  let m;
  while ((m = re.exec(stderr))) {
    const t = parseFloat(m[1]);
    if (t > 0.5) cuts.push(+t.toFixed(1));
  }
  return cuts.filter((t, i) => i === 0 || t - cuts[i - 1] > 0.5);
}

function splitBeats(structText) {
  return String(structText || '').split('→').map((s) => s.trim()).filter(Boolean);
}

/**
 * 按切点 / 节拍建镜头边界。
 * 有切点：按切点切（切点数 +1 = 镜头数）；节拍名只有在镜头数与节拍数
 * 相等时才按序贴上去，不相等时不贴（贴错比不贴更糟）。
 * 无切点：按 struct 节拍均分；连节拍都没有时按每 4 秒一段均分。
 */
function buildShots(duration, cuts, structText) {
  const dur = Math.max(0.1, Number(duration) || 0);
  const beats = splitBeats(structText);
  let bounds = [0];
  if (cuts && cuts.length) {
    const usable = [...new Set(cuts.filter((t) => t > 0.5 && t < dur - 0.5).map((t) => +Number(t).toFixed(1)))]
      .sort((a, b) => a - b);
    /* 切点超过 MAX_SHOTS-1 时均匀挑切点合并短镜：旧版直接截断到
       8 镜、最后一镜停在半路，后半条视频静默丢弃还照样付费拆解。 */
    let picked = usable;
    if (usable.length > MAX_SHOTS - 1) {
      picked = [];
      for (let i = 0; i < MAX_SHOTS - 1; i++) {
        picked.push(usable[Math.round((i * (usable.length - 1)) / (MAX_SHOTS - 2))]);
      }
      picked = [...new Set(picked)];
    }
    bounds.push(...picked, +dur.toFixed(1));
  } else {
    const n = beats.length > 1 ? beats.length : Math.min(4, Math.max(1, Math.ceil(dur / 4)));
    for (let i = 1; i < n; i++) bounds.push(+(dur * i / n).toFixed(1));
    bounds.push(+dur.toFixed(1));
  }
  const beatAligned = cuts && cuts.length ? (bounds.length - 1 === beats.length) : true;
  const shots = [];
  for (let i = 0; i < bounds.length - 1 && shots.length < MAX_SHOTS; i++) {
    shots.push({
      index: i + 1,
      start: bounds[i],
      end: bounds[i + 1],
      duration: +(bounds[i + 1] - bounds[i]).toFixed(1),
      beat: beatAligned ? (beats[i] || '') : '',
      desc: '',
      dialogue: '',
    });
  }
  return shots;
}

/**
 * 对白按内容顺序切到各镜（无时间轴时的兜底）：
 * 先按句号切；句数比镜数少时，把最前面含逗号的句按逗号再切（保持内容
 * 顺序，一句一切一段），直到够数或切不动；句数比镜数多时，多余的并到
 * 最后一镜。顺序不变，不编时间点。
 */
function splitDialogue(text, nShots) {
  let parts = (String(text || '').match(/[^。！？；]+[。！？；]?/g) || [])
    .map((s) => s.trim()).filter(Boolean);
  while (parts.length < nShots) {
    // 切最前面含逗号/顿号的那句，在最接近句中的逗号处一分为二（模板 23：
    // 第一句“嗯，这就是你们爱吃的雪莲果，又脆又甜，汁水特别足。”在
    // “雪莲果，”后切开，正好对上开箱/试吃两镜；按第一个逗号切会把
    // “嗯，”单独切出来，对白就错位了）
    const idx = parts.findIndex((p) => /[，、]/.test(p));
    if (idx < 0) break;
    const s = parts[idx];
    const commas = [];
    for (let i = 0; i < s.length; i++) if (s[i] === '，' || s[i] === '、') commas.push(i);
    if (!commas.length) break;
    const mid = s.length / 2;
    let best = commas[0];
    for (const c of commas) if (Math.abs(c - mid) < Math.abs(best - mid)) best = c;
    const sub = [s.slice(0, best + 1).trim(), s.slice(best + 1).trim()].filter(Boolean);
    if (sub.length < 2) break;
    parts.splice(idx, 1, ...sub);
  }
  const out = parts.slice(0, nShots);
  if (parts.length > nShots) out[nShots - 1] = parts.slice(nShots - 1).join('');
  while (out.length < nShots) out.push('');
  return out;
}

/**
 * 按 ASR 分段时间轴把对白分到各镜。
 * 只有分段真正带时间信息时才按时间分：分段数 >= 2，或单段覆盖 < 80%
 * 总时长。否则（模板 23 实测：1 段覆盖全片）回落到 splitDialogue 按
 * 内容顺序切，不编造时间点。
 * 返回每镜的对白字符串数组（与 shots 等长）。
 */
function assignDialogue(shots, segments, duration) {
  const n = shots.length;
  const segs = (segments || []).filter((s) => s && s.text);
  const timed = segs.length >= 2 || (segs.length === 1 && duration > 0 && (segs[0].end - segs[0].start) < duration * 0.8);
  if (timed) {
    const out = shots.map(() => []);
    for (const sg of segs) {
      const mid = (sg.start + sg.end) / 2;
      const i = shots.findIndex((sh) => mid >= sh.start && mid < sh.end);
      out[i < 0 ? n - 1 : i].push(sg.text);
    }
    return out.map((a) => a.join(''));
  }
  const full = segs.map((s) => s.text).join('');
  return splitDialogue(full, n);
}

/** 抽一帧并缩到 FRAME_WIDTH 宽（省视觉 token），返回帧图路径。 */
async function extractSmallFrame(videoPath, outPath, atSec) {
  await runFfmpeg(['-v', 'error', '-y', '-ss', String(atSec), '-i', videoPath,
    '-frames:v', '1', '-vf', 'scale=' + FRAME_WIDTH + ':-1', outPath]);
  return outPath;
}

/**
 * 拆解一个模板演示视频。opts：
 *   videoPath（本地已下载的演示视频）、tplId、structText、
 *   base、key（zzai）、workDir（临时目录）、onStatus（可选进度回调）、
 *   describeFrame / transcribeAudio（可选注入，mock 测试用；默认走 zzai）
 * 返回 { v, tplId, duration, structText, shots, asrText, asrSeconds,
 *         visionCalls, createdAt }；shots 每项 { index, start, end,
 *         duration, beat, desc, dialogue }。
 * 单镜描述 / ASR 失败时该项留空、整条拆解继续，不抛错；只有视频本身
 * 读不到时长、或全部镜头都失败时才抛错（由调用方回落到 R-T2 逐拍写）。
 */
async function decomposeTemplate(opts) {
  const o = opts || {};
  if (!o.videoPath || !fs.existsSync(o.videoPath)) throw new Error('演示视频找不到了：' + (o.videoPath || ''));
  if (!o.base || !o.key) throw new Error('拆解需要先登录 zzai key');
  const describe = o.describeFrame || zzai.describeFrame;
  const transcribe = o.transcribeAudio || zzai.transcribeAudio;
  const workDir = o.workDir || path.join(path.dirname(o.videoPath), 'tpldec');
  fs.mkdirSync(workDir, { recursive: true });
  const status = (s) => { if (typeof o.onStatus === 'function') { try { o.onStatus(s); } catch { /* ignore */ } } };

  const info = await media.probeVideo(o.videoPath);
  const duration = info.duration || 0;
  if (!duration) throw new Error('读不到演示视频时长');

  let cuts = [];
  try { cuts = await detectScenes(o.videoPath); } catch { cuts = []; /* 场景检测失败 → 节拍兜底 */ }
  const shots = buildShots(duration, cuts, o.structText || '');
  status('已切出 ' + shots.length + ' 个镜头，正在转写对白…');

  // ASR 对白（失败不拦拆解）
  let asrText = '';
  let asrSeconds = null;
  let segments = [];
  try {
    const audioPath = path.join(workDir, 'asr.wav');
    await media.extractAudio(o.videoPath, audioPath);
    asrAttempted = true;
    const r = await transcribe(o.base, o.key, audioPath, '中文');
    segments = (r && r.segments) || [];
    if (segments.length) asrText = segments.map((s) => s.text).join('');
    else if (r && r.lines) {
      // lines 是 MM:SS"台词" 格式，逐行去时间戳拼成全文
      asrText = String(r.lines).split('\n').map((ln) => ln.replace(/^\d\d:\d\d"/, '').replace(/"$/, '')).join('');
    }
    asrSeconds = (r && r.billedSeconds) || null;
  } catch (e) { status('对白转写失败（继续拆解画面）：' + e.message); }

  const dialogues = assignDialogue(shots, segments, duration);
  shots.forEach((sh, i) => { sh.dialogue = dialogues[i] || ''; });

  // 逐镜视觉描述（单镜失败留空，不拦整条）
  let visionCalls = 0;
  let visionAttempts = 0;
  let asrAttempted = false;
  for (const sh of shots) {
    const mid = +((sh.start + sh.end) / 2).toFixed(1);
    const framePath = path.join(workDir, 'shot' + sh.index + '.jpg');
    try {
      status('正在描述第 ' + sh.index + '/' + shots.length + ' 镜…');
      await extractSmallFrame(o.videoPath, framePath, mid);
      visionAttempts++;
      const r = await describe(o.base, o.key, framePath);
      sh.desc = String((r && r.description) || '').trim();
      visionCalls++;
    } catch (e) { sh.desc = ''; status('第 ' + sh.index + ' 镜描述失败（留空）：' + e.message); }
  }
  if (!shots.some((s) => s.desc)) throw new Error('全部镜头描述都失败了，拆解结果不可用');

  return {
    v: CACHE_VERSION,
    fee: decomposeFeeBreakdown({ executed: true, shots: shots.length,
      asrSeconds: asrSeconds || duration, durationSec: duration }),
    tplId: o.tplId,
    duration: +duration.toFixed(1),
    structText: o.structText || '',
    shots,
    asrText,
    asrSeconds,
    asrAttempted,
    visionCalls,
    visionAttempts,
    sceneCuts: cuts,
    createdAt: new Date().toISOString(),
  };
}

/**
 * ============ 模板按产品重写（2026-12-10，修 05:09 模板任务根本问题） ============
 * 根因：buildRewritePrompt 有拆解数据时，直接把原始 desc/dialogue（模板演示
 * 视频的真实内容，全是模板原产品）原样拼进生成提示词，每镜只追加一句
 * “本镜只拍我的产品——劳保鞋”。提示词里原产品是具体详细的场景+对白，
 * 用户产品只是一句追加要求，MiniMax 顺着具体的原产品描述走，只把靴子穿
 * 在脚上，整条片还是讲衬衫。原站 ckb 的“拆解重写”（10 算力）是拆解后按
 * 产品把每镜的场景和旁白整个重写一遍，模型收到的提示词里完全没有模板
 * 原产品——模板只贡献镜头数、每镜时长、节奏、运镜方式。
 * 本模块做法与原站一致：调一次聊天模型（qwen 聊天接口，见 zzai.chatText），
 * 把每镜的 desc/dialogue 按产品整个重写；原始 desc/dialogue 绝不进生成
 * 提示词。重写失败（接口报错、返回为空/解析失败、校验不过）时调用方回落
 * 到 R-T2 节拍版（只用节拍名+产品名+卖点写每镜），绝不把原始 desc/
 * dialogue 直接拼进去。
 */

// 重写缓存：与拆解缓存同目录，按（模板 id + 产品名 + 产品描述 hash）缓存，
// 同一模板+同一产品重复提交不再重复花钱。缓存键里也混入国家/语言，因为
// 对白语言和场景本地化与它们有关。
const REWRITE_CACHE_VERSION = 1;
const crypto = require('crypto');

function rewriteKeyHash(o) {
  const raw = [o.tplId, o.prodName || '', o.desc || '', o.country || '', o.lang || ''].join('|');
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16);
}
function rewriteCacheFile(userDataDir, tplId, keyHash) {
  return path.join(cacheDir(userDataDir), 'tpl-' + safeTplId(tplId) + '-rw-' + safeTplId(keyHash) + '.json');
}
function loadRewriteCached(userDataDir, tplId, keyHash) {
  try {
    const file = rewriteCacheFile(userDataDir, tplId, keyHash);
    if (!fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || data.v !== REWRITE_CACHE_VERSION || !Array.isArray(data.shots) || !data.shots.length) return null;
    return data;
  } catch { return null; }
}
function saveRewriteCached(userDataDir, tplId, keyHash, data) {
  writeJsonAtomic(rewriteCacheFile(userDataDir, tplId, keyHash), data);
  return data;
}

/**
 * 通用词：镜头/运镜/节奏类描述词，即使出现在模板名、节拍名或原始描述里，
 * 也不算模板原产品词，不进禁用词表。产品名/产品描述里的词也不进（那是
 * 用户自己的产品，要保留）。
 */
const GENERIC_WORDS = new Set([
  '模特', '亮相', '全身', '展示', '特写', '卖点', '引导', '镜头', '画面',
  '视频', '产品', '拍摄', '运镜', '节奏', '场景', '人物', '出镜',
  '近景', '远景', '中景', '推镜', '拉镜', '平移', '环绕', '推近', '拉远', '推进',
  '跟拍', '摇镜', '移镜', '俯拍', '仰拍', '航拍', '升格', '降格', '平视', '俯视', '仰视',
  '切换', '转场', '慢动作', '定格', '背景', '灯光', '音乐', '旁白', '口播', '对白',
  '介绍', '演示', '使用', '效果', '细节', '整体', '局部', '角度', '视角', '走动',
  '行走', '站立', '坐下', '手持', '拿起', '放下', '旋转', '摆动', '微笑', '说话',
  '讲解', '推荐', '种草', '带货', '短视频',
  // 人物称谓是通用词：重写后的视频也可以是男模特/女模特出镜（原站成品
  // 就是男模特），“男士/女士”本身不代表模板原产品。
  '男士', '女士', '男人', '女人', '男子', '女子', '男孩', '女孩',
  '青年', '中年', '老年', '老人', '小孩', '儿童', '年轻人', '中年人',
  // 常见姿态/动作动词是通用词：重写后的视频也可以“站在雪地里”“穿着靴子”。
  '站在', '坐着', '走着', '拿着', '看着', '笑着', '穿着', '戴着', '抱着',
  '举着', '指着', '整理', '转身', '对着', '向着', '朝着', '轻轻', '慢慢',
  '正在', '已经', '开始',
  // 身体部位与触摸动作是通用词：重写后的视频也可以“手指轻按鞋头”。
  '手指', '手掌', '手臂', '双手', '双脚', '脚步', '面部', '头部', '身体',
  '肩膀', '背部', '腰部', '腿部', '身上', '轻抚', '轻按', '轻触', '抚摸', '按压',
  '触摸', '指向', '打招', '招呼',
  // 通用搭配/购买词：重写后的视频也可以“搭配工装裤”“赶紧下单”。
  '下单', '购买', '搭配', '自然', '垂落', '下摆',
]);

/** 从一段中文文本里抽词：2 字分段（不取重叠滑窗，避免“全身展示”里
 * “身展”这种假词进禁用表导致误判；4 字片段只取两半，不取整词，避免
 * “镜头推近”这种含通用词的短语进禁用表）。“花纹衬衫”→“花纹”“衬衫”；
 * “连衣裙上身展示”→“连衣”“裙上”“上身”“展示”；奇数长片段再补最后
 * 2 字（“雪纺连衣裙”→“雪纺”“连衣”“衣裙”）。 */
function extractWords(text) {
  const out = new Set();
  String(text || '').split(/[^一-鿿]+/).forEach((seg) => {
    if (seg.length === 2) out.add(seg);
    else if (seg.length === 3) { out.add(seg); out.add(seg.slice(0, 2)); }
    else if (seg.length === 4) { out.add(seg.slice(0, 2)); out.add(seg.slice(2, 4)); }
    else if (seg.length > 4) {
      for (let i = 0; i + 2 <= seg.length; i += 2) out.add(seg.slice(i, i + 2));
      if (seg.length % 2 === 1) out.add(seg.slice(-2));
    }
  });
  return out;
}

/**
 * 停用词：口语填充词、时间词、程度词、通用属性词——即使出现在原始对白/
 * 描述里也不算模板原产品词，不进禁用词表（例如“今天”只是时间词，重写
 * 后的旁白也可以说“今天”；“舒服/透气”是通用属性，靴子也可以穿着舒服）。
 */
const STOPWORDS = new Set([
  '今天', '明天', '昨天', '大家', '我们', '你们', '他们', '她们', '这个', '那个',
  '这里', '那里', '这件', '那件', '就是', '真的', '特别', '非常', '十分', '赶紧',
  '快来', '看看', '喜欢', '介绍', '一下', '一点', '一起', '这么', '那么', '怎么',
  '什么', '可以', '不要', '还有', '然后', '接着', '现在', '各位', '朋友', '宝宝',
  '家人', '亲们', '姐妹', '兄弟', '大家好', '你们好', '欢迎', '来到', '舒服', '透气',
  '柔软', '轻盈', '好看', '漂亮', '显瘦', '修身', '给大', '大家介绍', '这件',
  // 通用产品属性词：靴子也可以耐穿/防滑/防水，不算模板原产品词。
  '不闷', '耐穿', '耐磨', '防滑', '防水', '防风', '纹理', '质感',
  // 量词：重写后的视频也可以说“一双劳保鞋”。
  '一件', '一双', '一条', '一个', '一只', '一副', '一顶', '一名',
]);

/**
 * 算禁用词表：模板原产品词 = 模板名 + 节拍名 + 原始 desc/dialogue 里反复
 * 出现的词。规则：
 *  - 模板名、节拍名里的词一律进表（模板名就是原产品身份，节拍名里的
 *    非通用词就是原产品属性，如“面料”“版型”）；
 *  - desc/dialogue 里的词，只在 ≥2 个镜头文档（每镜 desc、对白各算一篇）
 *    里出现才进表——原产品名/特征词会在多镜反复出现（衬衫出现 4 镜），
 *    而一次性提到的场景词（街头、咖啡、逛街、周末）和分段产生的假词
 *    （在明、亮的、家介）只出现 1 次，不进表。单镜模板（只有 1 篇文档）
 *    时 desc/dialogue 词不进表，只靠模板名/节拍名 + 模型自判 + 原文照搬
 *    检查兜底。
 * 再减去通用词、停用词、产品名/产品描述里的词、纯数字。
 * 调用方（主进程）把 tplName/structText/原始 shots 传进来，返回数组。
 */
function computeForbiddenWords(o) {
  const prodWords = new Set();
  extractWords(o.prodName || '').forEach((w) => prodWords.add(w));
  extractWords(o.desc || '').forEach((w) => prodWords.add(w));
  const keep = (w) => w && !GENERIC_WORDS.has(w) && !STOPWORDS.has(w) && !prodWords.has(w) && !/^\d+$/.test(w);
  const out = new Set();
  // 模板名、节拍名：一律进表
  extractWords(o.tplName || '').forEach((w) => { if (keep(w)) out.add(w); });
  (String(o.structText || '').split('→').map((s) => s.trim()).filter(Boolean)).forEach((b) => extractWords(b).forEach((w) => { if (keep(w)) out.add(w); }));
  // desc/dialogue：先收集候选词，再按子串统计它在几篇镜头文档里出现，
  // ≥2 篇才进表（用子串统计而不用分段取词，避免“花纹”在对白里因分段
  // 错位而漏计；候选词本身仍来自取词，子串只用于计数）。
  const docTexts = [];
  (o.shots || []).forEach((sh) => {
    [sh.desc, sh.dialogue].forEach((text) => { if (String(text || '').trim()) docTexts.push(String(text)); });
  });
  const candidates = new Set();
  docTexts.forEach((t) => extractWords(t).forEach((w) => candidates.add(w)));
  candidates.forEach((w) => {
    if (!keep(w)) return;
    let n = 0;
    for (const t of docTexts) if (t.includes(w)) n++;
    if (n >= 2) out.add(w);
  });
  return [...out];
}

/** 从聊天模型返回里抠 JSON（兼容 ```json 代码块包裹）。 */
function parseRewriteJson(text) {
  let t = String(text || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('重写返回里没有找到 JSON');
  return JSON.parse(t.slice(start, end + 1));
}

/**
 * 去掉文本里的通用词（先去长词再去短词）：校验禁词前先清掉通用词，避免
 * 禁用词只以“跨词边界”的形式出现而误判——例如禁用表里的“身展”只是
 * 模板名分段的假词，而重写文本里的“全身展示”由通用词“全身”+“展示”
 * 组成，去掉通用词后“身展”就不存在了。注意：通用词本身含禁用词时不
 * 去（通用词表是人工维护的镜头/动作词，与产品词基本不重叠）。
 */
function stripGenericWords(text) {
  let t = String(text || '');
  const words = [...GENERIC_WORDS, ...STOPWORDS].sort((a, b) => b.length - a.length);
  for (const g of words) {
    if (g && g.length >= 2) t = t.split(g).join('');
  }
  return t;
}

/**
 * 校验重写结果（纯函数，可单测）：
 *  - 镜头数与原始一致，index 顺序一致；
 *  - 每镜 desc/dialogue 至少一个非空；
 *  - 重写文本（先去掉通用词）里没有禁用词；
 *  - 重写文本里没有原始 desc/dialogue 的 12 字以上原文照搬。
 * 不过返回 { ok:false, reason }，调用方回落到 R-T2 节拍版。
 */
function validateRewrittenShots(rewritten, origShots, forbiddenWords) {
  if (!Array.isArray(rewritten) || !rewritten.length) return { ok: false, reason: '重写返回的镜头为空' };
  if (rewritten.length !== origShots.length) return { ok: false, reason: '重写镜头数 ' + rewritten.length + ' 与原始 ' + origShots.length + ' 不一致' };
  for (let i = 0; i < rewritten.length; i++) {
    const r = rewritten[i];
    if (!r || Number(r.index) !== i + 1) return { ok: false, reason: '第 ' + (i + 1) + ' 镜 index 不对' };
    const d = String(r.desc || '').trim();
    const g = String(r.dialogue || '').trim();
    if (!d && !g) return { ok: false, reason: '第 ' + (i + 1) + ' 镜描述和对白都为空' };
    const text = stripGenericWords(d + ' ' + g);
    for (const w of forbiddenWords || []) {
      if (w && text.includes(w)) return { ok: false, reason: '第 ' + (i + 1) + ' 镜仍含模板原产品词“' + w + '”' };
    }
  }
  // 原文照搬检查：原始每镜 desc/dialogue 里任意连续 12 字出现在重写文本里即判不过
  const newText = rewritten.map((r) => String(r.desc || '') + ' ' + String(r.dialogue || '')).join(' ');
  for (const sh of origShots) {
    for (const src of [sh.desc, sh.dialogue]) {
      const s = String(src || '').replace(/\s+/g, '');
      for (let i = 0; i + 12 <= s.length; i++) {
        if (newText.replace(/\s+/g, '').includes(s.slice(i, i + 12))) {
          return { ok: false, reason: '重写文本照搬了原始描述片段“' + s.slice(i, i + 12) + '……”' };
        }
      }
    }
  }
  return { ok: true };
}

/**
 * 节拍名消毒：节拍名是镜头类型标签，但模板的节拍名里可能含原产品词
 * （“面料特写”“版型卖点引导”），直接进提示词会把原产品词带进去。
 * 把禁用词从节拍名里去掉（“面料特写”→“特写”，“版型卖点引导”→
 * “卖点引导”）；去完为空就不要节拍名。注意：R-T2 回落路径不走这里，
 * 它直接用 struct 节拍名（结构标签，原有行为，不动）。
 */
function sanitizeBeat(beat, forbiddenWords) {
  let b = String(beat || '');
  for (const w of forbiddenWords || []) {
    if (w) b = b.split(w).join('');
  }
  return b.trim();
}

/**
 * 按产品重写逐镜头拆解。opts：
 *   shots（原始拆解，{index,start,end,duration,beat,desc,dialogue}[]）、
 *   tplName、structText、tplId、prodName、desc（产品描述/卖点）、
 *   country、lang、base、key、forbiddenWords（可选，不传则自动算）、
 *   chatText（可选注入，默认走 zzai.chatText；mock 测试用）。
 * 返回 { shots（重写后，同结构，start/end/duration/beat 沿用原始）,
 *         usage（聊天 token 用量）, forbiddenWords }。
 * 失败时抛错（接口报错、返回为空/解析失败、校验不过），调用方回落 R-T2。
 * 只调一次聊天接口，不逐镜调。
 */
async function rewriteShotsForProduct(opts) {
  const o = opts || {};
  const rawShots = (o.shots || []).filter((s) => s && (s.desc || s.dialogue));
  if (!rawShots.length) throw new Error('没有可重写的镜头（原始拆解为空）');
  /* 空镜被过滤后 index 会跳号（1,3,4）：旧版提示词/校验仍按原
     index，校验要求 1..N 连续必失败，聊天费白花还回落。内部
     重新编号，输出再映射回原 index/起止时间。 */
  const shots = rawShots.map((sh, i) => ({ ...sh, index: i + 1, origIndex: sh.index }));
  if (!o.base || !o.key) throw new Error('重写需要先登录 zzai key');
  const chat = o.chatText || zzai.chatText;
  const forbiddenWords = o.forbiddenWords || computeForbiddenWords({
    tplName: o.tplName || '', structText: o.structText || '', shots,
    prodName: o.prodName || '', desc: o.desc || '',
  });
  const shotLines = shots.map((sh) =>
    '第' + sh.index + '镜' + (sh.beat ? '（' + sh.beat + '）' : '') + '（' + sh.start + '–' + sh.end + '秒）：' +
    '画面：' + (sh.desc || '（无）') + '；对白：“' + (sh.dialogue || '') + '”').join('\n');
  const prompt = [
    '你是一名带货短视频编导。下面是一个模板视频的逐镜头拆解（每镜有起止时间、节拍名、原始画面描述、原始对白）。请按新产品把每一镜的画面描述和对白整个重写一遍。',
    '',
    '新产品：' + (o.prodName || '随附产品图中的产品'),
    '产品描述/卖点：' + (o.desc || '（未填，按产品名写）'),
    '目标国家：' + (o.country || '中国') + '，视频语言：' + (o.lang || '普通话'),
    '',
    '原始逐镜头拆解：',
    shotLines,
    '',
    '重写规则（必须严格遵守）：',
    '1. 只保留每镜的起止时间、节拍名、运镜方式和节奏；场景、人物、服装、旁白全部换成符合新产品的内容。',
    '2. 原文里的模板原产品、原场景、原旁白一个字都不能留；不要出现模板原产品的名字和特征词。',
    '3. 每镜的画面都要出现新产品，产品清晰可辨认；旁白按产品描述里的卖点写，不要编造产品描述里没有的卖点。',
    '4. 场景要符合新产品的使用场景，不要沿用模板原来的场景。',
    '5. 对白用' + (o.lang || '普通话') + '口语，像真人带货口播，不要书面语。' +
    '\n6. 产品外观（颜色、款式、材质）以随附产品图为准；产品描述里没写的外观细节不要自己编（例如不要凭空写“黑色/白色/红色”）。' +
    (forbiddenWords.length ? '\n7. 以下词一个都不能出现（模板原产品词）：' + forbiddenWords.join('、') + '。' : ''),
    '',
    '只输出 JSON，不要输出任何其他文字。格式：',
    '{"shots":[{"index":1,"desc":"……","dialogue":"……"}]}',
    '镜头数必须与输入一致（共 ' + shots.length + ' 镜），index 从 1 开始按顺序。',
  ].join('\n');
  const r = await chat(o.base, o.key, [{ role: 'user', content: prompt }], { maxTokens: Math.max(1500, shots.length * 500), temperature: 0.3, timeoutMs: 300000 });
  if (!r || !r.content) throw new Error('重写没有返回内容');
  let parsed;
  try { parsed = parseRewriteJson(r.content); } catch (e) { throw new Error('重写返回解析失败：' + e.message); }
  const rewritten = (parsed && parsed.shots) || [];
  const check = validateRewrittenShots(rewritten, shots, forbiddenWords);
  if (!check.ok) throw new Error('重写校验不过：' + check.reason);
  const out = shots.map((sh, i) => ({
    index: sh.origIndex !== undefined ? sh.origIndex : sh.index, start: sh.start, end: sh.end, duration: sh.duration,
    beat: sanitizeBeat(sh.beat || '', forbiddenWords),
    desc: String(rewritten[i].desc || '').trim(),
    dialogue: String(rewritten[i].dialogue || '').trim(),
  }));
  return { shots: out, usage: r.usage || null, forbiddenWords };
}

module.exports = {
  CACHE_VERSION, SCENE_THRESHOLD, MAX_SHOTS, FRAME_WIDTH,
  DECOMPOSE_FEE_YUAN, decomposeFeeBreakdown,
  cacheDir, cacheFile, safeTplId, loadCached, saveCached,
  detectScenes, splitBeats, buildShots, splitDialogue, assignDialogue,
  extractSmallFrame, decomposeTemplate,
  REWRITE_CACHE_VERSION, rewriteKeyHash, rewriteCacheFile, loadRewriteCached, saveRewriteCached,
  GENERIC_WORDS, STOPWORDS, extractWords, computeForbiddenWords, parseRewriteJson,
  validateRewrittenShots, stripGenericWords, sanitizeBeat, rewriteShotsForProduct,
};

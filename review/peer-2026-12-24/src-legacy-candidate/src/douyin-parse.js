/**
 * AI 批量复刻 — 抖音原视频解析模块（主进程，Node 原生 fetch）
 *
 * 解析通道与小五小六一致（改编自 ~/workspace/meinanzi-client/src/parser.js，
 * 同一作者的另一客户端已实测过的通道）：
 *   1. 还原短链（v.douyin.com / 分享口令里的链接），用手机 UA 跟随跳转，拿到视频 ID；
 *   2. 调用公开解析服务 api.bugpk.com（原软件三聚自己的第三方兜底）拿无水印原视频地址；
 *   3. 兜底：读 iesdouyin 分享页的 og meta，只拿标题/封面（标记为部分解析）。
 * 解析到地址后由 downloadVideo 流式下载到本机（带大小上限），再交给
 * 1:1 / 框架 / 反推页按“已上传本地视频”的同款流程登记。
 *
 * 合规红线（本模块绝不做）：
 *   - 不调用原厂商后端 vip.huuyu.cn 的任何业务接口；
 *   - 不绕过抖音/千川的登录与验证码，不盗用任何 Cookie；
 *   - 千川/云图/抖店后台链接（需要登录态）直接返回诚实失败，绝不编造数据；
 *   - 已删除/私密视频返回解析服务给出的真实原因。
 */

const fs = require('fs');
const path = require('path');

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const LOGIN_GATED_HOSTS = [
  'qianchuan.jinritemai.com',
  'compass.jinritemai.com',
  'fxg.jinritemai.com',
  'buyin.jinritemai.com',
  'haohuo.jinritemai.com',
];

const LOGIN_GATED_HINT =
  '该链接是千川 / 云图 / 抖店后台页面，需要在平台登录后才能定位到素材，公开解析通道无法打开它。' +
  '请在抖音 App 里找到这条素材的原始视频（分享 → 复制链接），再把抖音链接粘贴进来解析。';

function extractAwemeId(text) {
  if (!text) return '';
  const patterns = [
    /(?:share\/)?video\/(\d{10,25})/,
    /[?&](?:modal_id|item_id|item_ids|aweme_id|id)=(\d{10,25})/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) return m[1];
  }
  return '';
}

/** 从一整段分享口令/文本里挑出第一个 URL；没有 URL 时原样返回。 */
function extractFirstUrl(text) {
  const m = text.match(/https?:\/\/[^\s"'<>，。、；]+/);
  return m ? m[0].replace(/[),.。]+$/, '') : text.trim();
}

function isLoginGatedUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return LOGIN_GATED_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  } catch {
    return false;
  }
}

const FETCH_TEXT_MAX_BYTES = 8 * 1024 * 1024;
async function fetchText(url, ms = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': MOBILE_UA,
        Accept: 'text/html,application/json,*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    // 响应体限大小流式读：异常/恶意大响应不把整块读进内存
    let text = '';
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > FETCH_TEXT_MAX_BYTES) {
          ctrl.abort();
          throw new Error('响应过大（超过 8MB），已停止读取');
        }
        chunks.push(Buffer.from(value));
      }
      text = Buffer.concat(chunks).toString('utf8');
    } else {
      text = await res.text();
      if (text.length > FETCH_TEXT_MAX_BYTES) throw new Error('响应过大（超过 8MB），已停止读取');
    }
    return { text, finalUrl: res.url || url, status: res.status };
  } finally {
    clearTimeout(timer);
  }
}

function isHttpUrl(u) {
  try {
    const parsed = new URL(u);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch { return false; }
}

function scrapeMeta(html, name) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']*)["']`, 'i');
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${name}["']`, 'i');
  const m = html.match(re) || html.match(re2);
  return m && m[1] ? m[1].replace(/&amp;/g, '&') : '';
}

async function tryBugpk(targetUrl) {
  try {
    const api = `https://api.bugpk.com/api/douyin?url=${encodeURIComponent(targetUrl)}`;
    const { text } = await fetchText(api, 30000);
    const json = JSON.parse(text);
    if (json.code === 200 && json.data && !Array.isArray(json.data) && json.data.url) {
      return { data: json.data, msg: '', retryable: false };
    }
    const msg = typeof json.msg === 'string' && json.msg ? json.msg : `解析服务返回 code=${json.code ?? '?'}`;
    // 500 / 上游无数据 = 临时问题，可重试；已删除等明确原因不重试。
    const retryable = !isDefinitiveFailure(msg) && (json.code === 500 || /未返回有效数据|失败/.test(msg));
    return { data: null, msg, retryable };
  } catch (e) {
    return { data: null, msg: e instanceof Error ? `解析服务请求失败：${e.message}` : '解析服务请求失败', retryable: true };
  }
}

function emptyResult() {
  return {
    ok: false, partial: false, error: '', retryable: false, final_url: '', aweme_id: '',
    title: '', author_name: '', author_uid: '', cover_url: '',
    resolved_url: '', backup_url: '', duration: 0, width: 0, height: 0,
    size_label: '', quality: '', publish_time: '',
  };
}

/** 哪些失败值得重试：网络超时/解析服务 500 等临时问题；已删除、私密、失效链接不重试。 */
function isDefinitiveFailure(msg) {
  return /已删除|不存在|已下架|私密|权限|失效|已被删除/.test(msg || '');
}

/**
 * 解析一条输入（抖音视频链接 / 短链 / 视频 ID / 整段分享口令 / 千川素材链接）。
 * 返回 ok=false 时 error 里是诚实的原因，绝不编造标题/地址。
 */
async function parseDouyinVideo(rawInput) {
  const result = emptyResult();
  const raw = (rawInput || '').trim();
  if (!raw) {
    result.error = '输入为空。';
    return result;
  }

  const inputUrl = extractFirstUrl(raw);

  // 不是链接也不是纯视频 ID：直接诚实失败。绝不能把用户粘贴的任意
  // 文本（可能含本机路径等隐私）发给第三方解析服务。
  if (!/^\d{10,25}$/.test(raw) && !isHttpUrl(inputUrl)) {
    result.error = '没有识别到抖音链接：请粘贴抖音分享链接、视频链接或视频 ID。';
    return result;
  }

  // 千川/云图/抖店后台链接：需要登录态，公开通道打不开，直接诚实失败。
  if (isLoginGatedUrl(inputUrl)) {
    result.error = LOGIN_GATED_HINT;
    return result;
  }

  let targetUrl = inputUrl;

  // 纯数字：当作抖音视频 ID / 千川素材 ID。
  if (/^\d{10,25}$/.test(raw)) {
    result.aweme_id = raw;
    targetUrl = `https://www.douyin.com/video/${raw}`;
  } else {
    // 还原短链，跟随跳转找规范视频地址。
    let redirectFailed = false;
    try {
      const { finalUrl } = await fetchText(inputUrl, 20000);
      result.final_url = finalUrl;
      const id = extractAwemeId(finalUrl) || extractAwemeId(inputUrl);
      if (id) {
        result.aweme_id = id;
        targetUrl = `https://www.douyin.com/video/${id}`;
      } else {
        targetUrl = finalUrl || inputUrl;
      }
      // 跳到抖音首页 = 短链已失效 / 作品已不在。
      try {
        const u = new URL(targetUrl);
        if ((u.hostname.includes('douyin.com')) && (u.pathname === '/' || u.pathname === '')) {
          result.error = '解析失败：该分享链接已失效（跳转到了抖音首页），视频可能已被删除或设为私密，请在抖音 App 里确认后重新复制链接。';
          result.retryable = false;
          return result;
        }
      } catch { /* ignore */ }
    } catch {
      redirectFailed = true;
      const id = extractAwemeId(inputUrl);
      if (id) {
        result.aweme_id = id;
        targetUrl = `https://www.douyin.com/video/${id}`;
      }
    }
    // 短链还原本身网络失败且拿不到视频 ID：把可重试标记带给调用方。
    if (redirectFailed && !result.aweme_id) result.retryable = true;
  }

  // 主通道：公开解析服务（原软件的第三方兜底）。
  const bugpk = await tryBugpk(targetUrl);
  if (bugpk.data) {
    const d = bugpk.data;
    result.ok = true;
    result.title = d.title || d.desc || '';
    result.author_name = (d.author && d.author.name) || '';
    result.author_uid = d.author && d.author.id != null ? String(d.author.id) : '';
    result.cover_url = d.cover || '';
    result.resolved_url = d.url || '';
    result.backup_url = (d.video_backup && d.video_backup[0] && d.video_backup[0].url) || '';
    result.duration = typeof d.duration === 'number' ? d.duration : 0;
    result.width = d.width || 0;
    result.height = d.height || 0;
    result.size_label = d.size_label || '';
    result.quality = d.quality || '';
    result.publish_time = d.publish_time || '';
    if (d.extra && d.extra.aweme_id) result.aweme_id = d.extra.aweme_id;
    if (!result.final_url) result.final_url = targetUrl;
    return result;
  }

  // 兜底：分享页 og meta，只拿标题/封面（部分解析，无下载地址）。
  if (result.aweme_id) {
    try {
      const share = await fetchText(`https://www.iesdouyin.com/share/video/${result.aweme_id}/`, 20000);
      const title = scrapeMeta(share.text, 'og:title') || scrapeMeta(share.text, 'twitter:title');
      const cover = scrapeMeta(share.text, 'og:image') || scrapeMeta(share.text, 'twitter:image');
      if (title || cover) {
        result.ok = true;
        result.partial = true;
        result.title = title;
        result.cover_url = cover;
        result.error = '只拿到了标题和封面：该视频的播放地址被抖音拦截，未能解析出原视频下载地址。';
        return result;
      }
    } catch { /* fall through */ }
  }

  result.ok = false;
  result.retryable = result.retryable || bugpk.retryable;
  result.error = bugpk.msg
    ? `解析失败：${bugpk.msg}。千川/云图后台链接通常需要登录态才能定位素材，公开解析支持抖音短链、抖音视频链接和视频 ID。`
    : '解析失败：未能从该链接定位到抖音视频。千川/云图后台链接通常需要登录态，公开解析支持抖音短链、抖音视频链接和视频 ID。';
  return result;
}

/**
 * 流式下载视频到 destPath（不整块读进内存）。
 * maxBytes > 0 时超限即中止并抛错（调用方负责删残留文件）。
 * 返回下载字节数。15 分钟超时。
 */
async function downloadVideo(url, destPath, maxBytes) {
  if (!isHttpUrl(url)) throw new Error('下载地址不合法（不是 http/https 链接）');
  const cap = (typeof maxBytes === 'number' && isFinite(maxBytes) && maxBytes > 0) ? maxBytes : 0;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 900000);
  let startedWriting = false;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': CHROME_UA, Accept: 'video/*,*/*' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`下载失败：HTTP ${res.status}`);
    const ctype = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();
    if (ctype.includes('text/html') || ctype.includes('application/json')) {
      throw new Error('下载失败：服务器返回的不是视频（' + ctype.split(';')[0] + '），链接可能已失效');
    }
    const total = Number(res.headers.get('content-length'));
    if (cap > 0 && total > 0 && total > cap) {
      throw new Error(`视频约 ${(total / 1024 / 1024).toFixed(1)}MB，超过 ${(cap / 1024 / 1024).toFixed(0)}MB 上限`);
    }
    if (!res.body) throw new Error('下载失败：服务器没有返回视频流');
    fs.mkdirSync(path.dirname(path.resolve(destPath)), { recursive: true });
    startedWriting = true;
    const out = fs.createWriteStream(destPath);
    // 写流错误（目录不可写/磁盘满）必须变成可捕获的失败：
    // 无 error 监听时是 unhandled 'error' 事件，直接崩整个客户端进程
    let streamErr = null;
    out.on('error', (e) => { streamErr = e; });
    let written = 0;
    try {
      for await (const chunk of res.body) {
        if (streamErr) throw new Error('保存视频失败：' + streamErr.message);
        written += chunk.length;
        if (cap > 0 && written > cap) {
          ctrl.abort();
          throw new Error(`视频超过 ${(cap / 1024 / 1024).toFixed(0)}MB 上限，已停止下载`);
        }
        if (!out.write(chunk)) {
          await new Promise((resolve, reject) => {
            const onDrain = () => { cleanup(); resolve(); };
            const onErr = (e) => { cleanup(); reject(new Error('保存视频失败：' + e.message)); };
            const cleanup = () => { out.off('drain', onDrain); out.off('error', onErr); };
            out.once('drain', onDrain);
            out.once('error', onErr);
          });
        }
      }
      if (streamErr) throw new Error('保存视频失败：' + streamErr.message);
    } finally {
      await new Promise((resolve) => { out.end(() => resolve()); });
    }
    if (streamErr) throw new Error('保存视频失败：' + streamErr.message);
    if (written === 0) throw new Error('下载失败：只拿到 0 字节');
    return written;
  } catch (e) {
    // 失败删残留：半截文件不能留在磁盘上被当成已下载视频
    if (startedWriting) { try { fs.unlinkSync(destPath); } catch { /* ignore */ } }
    if (e && e.name === 'AbortError') throw new Error('下载超时或被中止（15 分钟），请检查网络后重试');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { parseDouyinVideo, downloadVideo, extractAwemeId, extractFirstUrl, isLoginGatedUrl };

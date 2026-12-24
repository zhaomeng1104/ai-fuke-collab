'use strict';
/**
 * 系统代理感知 fetch（2026-12-18 漫小白双域名超时修复）。
 * 根因：Node 全局 fetch（undici）不读 Windows 系统代理，openpix.cc /
 * api.manxiaobai.online 同为境外 IP（167.114.156.60），用户本机直连
 * 连接超时（UND_ERR_CONNECT_TIMEOUT），浏览器能开、客户端连不上。
 * Electron net.fetch 走 Chromium 网络栈，自动用系统代理/VPN 设置。
 * net.fetch 网络失败时再回退全局 fetch 直连一次（两条路都试）。
 * 只用于 JSON/下载类请求；FormData 上传仍走全局 fetch。
 */
let electronNet = null;
try {
  const electron = require('electron');
  if (electron && electron.net && typeof electron.net.fetch === 'function') electronNet = electron.net;
} catch { /* 非 Electron 环境（测试）走全局 fetch */ }

function isNetworkError(e) {
  const code = (e && e.cause && e.cause.code) || (e && e.code) || '';
  const msg = String((e && e.message) || e || '');
  return /UND_ERR|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|fetch failed|network|ERR_/i.test(code + ' ' + msg)
    && !/abort/i.test(msg);
}

/* init.timeoutMs（本模块私有字段，不透传给 fetch）：给没有自带超时的
   调用方（查更新/下载更新包）兜底，网络黑洞时不无限挂起。已有
   init.signal 时两者任一触发即中止；超时按 AbortError 抛出，
   isNetworkError 不认 abort，不会再走直连重试把等待翻倍。 */
function withTimeout(init) {
  const o = init || {};
  const timeoutMs = Number(o.timeoutMs);
  if (!isFinite(timeoutMs) || timeoutMs <= 0) return { init: o, done: () => {} };
  const { timeoutMs: _drop, ...rest } = o;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  // fetch 只等到响应头就返回，响应体（下载更新包）还在流：定时器不能在
  // 返回时清掉，否则慢速/停滞的 body 无限挂。unref 后不拖住进程退出，
  // 进程活着时到点照样中止 body 流。
  if (typeof timer.unref === 'function') timer.unref();
  const outer = o.signal;
  const onOuterAbort = () => ctrl.abort();
  if (outer) {
    if (outer.aborted) ctrl.abort();
    else if (typeof outer.addEventListener === 'function') outer.addEventListener('abort', onOuterAbort, { once: true });
  }
  return {
    init: { ...rest, signal: ctrl.signal },
    done: () => {
      // 不 clearTimeout：见上，body 流也要受超时约束（定时器已 unref）
      if (outer && typeof outer.removeEventListener === 'function') outer.removeEventListener('abort', onOuterAbort);
    },
  };
}

async function proxyAwareFetch(url, init) {
  const t = withTimeout(init);
  try {
    if (electronNet) {
      try {
        return await electronNet.fetch(url, t.init);
      } catch (e) {
        if (!isNetworkError(e)) throw e;
        // 系统代理路不通再试直连；调用方同 request_id 重试，提交不重复
        return await fetch(url, t.init);
      }
    }
    return await fetch(url, t.init);
  } finally {
    t.done();
  }
}


/* ---- v7.15.22 N5 下载域名白名单 + 落盘 probe ----
   只放行平台域名与已登记 CDN 后缀，跳转逐跳复查（manual redirect
   读 Location 再验；Electron net 的 opaqueredirect 读不到 Location 时
   回落 follow 并验最终 res.url）。假域名/HTML冒充/截断一律拦下，
   重试有上限，落盘 probe（时长/分辨率/帧数）通过才算成功并记 SHA。
   fetchImpl 注入是测试缝：默认不强制白名单（旧 mock 用假域名），
   传 enforceWhitelist:true 时 mock 也强制；生产调用无 fetchImpl 必强制。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const backoff = require('./backoff');
const DOWNLOAD_PLATFORM_HOSTS = [
  'zzai.app', 'www.zzai.app', 'api.seedance.nz', 'seedance.nz',
  'direct-api.cangyuansuanli.cn', 'ai.cangyuansuanli.cn', 'cangyuansuanli.cn',
  'openpix.cc', 'api.manxiaobai.online', 'manxiaobai.online',
  'ckb.ai5522.com', 'ai5522.com',
];
/* v7.15.25：zzai MiniMax H3 成片走 rh-hk-images.xiaoyaoyou.com，
   此前不在白名单被拦（成片已生成拉不下来）。加 .xiaoyaoyou.com
   后缀。后缀一律以点开头做 endsWith：evilxiaoyaoyou.com 不匹配
   （缺前导点），xiaoyaoyou.com.evil.com 不匹配（后缀不在末尾），
   防仿冒。平台域名同理。 */
const DOWNLOAD_CDN_SUFFIXES = [
  '.zzai.app', '.seedance.nz', '.cangyuansuanli.cn', '.openpix.cc',
  '.manxiaobai.online', '.ai5522.com', '.xiaoyaoyou.com', '.meaicc.com',
  '.aliyuncs.com', '.myqcloud.com', '.cloudfront.net', '.amazonaws.com',
  '.tos-cn-beijing.volces.com', '.volces.com', '.bcebos.com',
];
function isAllowedDownloadUrl(url, opts) {
  const o = opts || {};
  let u;
  try { u = new URL(String(url || '')); } catch { return false; }
  if (u.protocol !== 'https:' && !(o.allowHttp && u.protocol === 'http:')) return false;
  const host = u.hostname.toLowerCase();
  const hosts = DOWNLOAD_PLATFORM_HOSTS.concat(o.allowedHosts || []).map((h) => String(h).toLowerCase());
  const suffixes = DOWNLOAD_CDN_SUFFIXES.concat(o.allowedSuffixes || []).map((h) => String(h).toLowerCase());
  return hosts.includes(host) || suffixes.some((suf) => host.endsWith(suf));
}
function downloadBlockedError(url) {
  let host = '';
  try { host = new URL(String(url || '')).hostname; } catch { host = String(url || '').slice(0, 60); }
  const e = new Error('下载地址域名不在白名单（' + host + '），已拦下不下载。成片已生成不用重新生成，请核对平台返回地址后点重试只重新下载');
  e.status = 403; e.downloadBlocked = true;
  return e;
}
function headerGet(res, name) {
  try { return res && res.headers && res.headers.get ? res.headers.get(name) : null; } catch { return null; }
}
function looksLikeHtml(buf, ctype) {
  if (/text\/html|application\/json|text\/plain/.test(String(ctype || '').toLowerCase())) return true;
  const head = buf.slice(0, 512).toString('utf8').trim().toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('{"error');
}
async function fetchWithRedirectCheck(doFetch, url, init, opts) {
  const o = opts || {};
  const enforce = o.enforceWhitelist !== false;
  const maxRedirects = Math.min(5, Math.max(0, o.maxRedirects === undefined ? 5 : o.maxRedirects));
  let cur = String(url);
  let headers = { ...((init && init.headers) || {}) };
  for (let hop = 0; ; hop++) {
    if (enforce && !isAllowedDownloadUrl(cur, o)) throw downloadBlockedError(cur);
    const res = await doFetch(cur, { ...(init || {}), headers, redirect: 'manual' });
    if (res && res.url && res.url !== cur && enforce && !isAllowedDownloadUrl(res.url, o)) {
      throw downloadBlockedError(res.url);
    }
    const status = Number(res && res.status) || 0;
    const isRedirect = [301, 302, 303, 307, 308].includes(status);
    const opaque = res && (res.type === 'opaqueredirect' || status === 0);
    if (opaque && hop <= maxRedirects) {
      /* Electron net manual 跳转读不到 Location：follow 一次验最终 URL */
      const followed = await doFetch(cur, { ...(init || {}), headers, redirect: 'follow' });
      if (followed && followed.url && enforce && !isAllowedDownloadUrl(followed.url, o)) {
        throw downloadBlockedError(followed.url);
      }
      return followed;
    }
    if (!isRedirect) return res;
    if (hop >= maxRedirects) {
      const e = new Error('下载跳转次数超过上限 ' + maxRedirects + ' 次，已拦下');
      e.status = 502; throw e;
    }
    const loc = headerGet(res, 'location');
    if (!loc) { const e = new Error('下载跳转无 Location，已拦下'); e.status = 502; throw e; }
    const next = new URL(loc, cur).toString();
    if (enforce && !isAllowedDownloadUrl(next, o)) throw downloadBlockedError(next);
    try { if (new URL(next).hostname !== new URL(cur).hostname) {
      headers = { ...headers }; delete headers.Authorization; delete headers.authorization;
    } } catch { /* ignore */ }
    cur = next;
  }
}
/* 下载到文件：白名单/跳转复查/HTML冒充/截断（content-length）/
   重试上限/原子落盘/probe/SHA。opts: fetchImpl, headers, maxAttempts,
   sleepImpl, baseMs, randomFn, probeFn(file)->info, expectVideo,
   expectedDuration, expectedWidth/Height, downloadInfo(回填对象),
   enforceWhitelist, allowedHosts/Suffixes, timeoutMs。
   返回字节数（兼容旧调用），详情回填 opts.downloadInfo。 */
async function downloadToFile(url, destPath, opts) {
  const o = opts || {};
  const doFetch = o.fetchImpl || proxyAwareFetch;
  const sleepImpl = o.sleepImpl || backoff.sleep;
  const maxAttempts = Math.min(4, Math.max(1, o.maxAttempts || 4));
  const enforceWhitelist = o.enforceWhitelist !== undefined
    ? !!o.enforceWhitelist : !o.fetchImpl;
  const expectVideo = o.expectVideo !== undefined ? !!o.expectVideo
    : /\.mp4$/i.test(String(destPath || ''));
  const probeFn = o.probeFn || (expectVideo && enforceWhitelist
    ? (f) => require('./media').probeVideo(f) : null);
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), o.timeoutMs || 900000);
    if (typeof timer.unref === 'function') timer.unref();
    let tmp = null;
    try {
      const res = await fetchWithRedirectCheck(doFetch, url, {
        headers: o.headers || {}, signal: ctrl.signal,
      }, { ...o, enforceWhitelist });
      if (!res.ok) {
        const err = new Error('下载结果失败：HTTP ' + res.status);
        err.status = res.status;
        err.retryAfterMs = backoff.parseRetryAfterMs(headerGet(res, 'retry-after'));
        throw err;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const ctype = String(headerGet(res, 'content-type') || '').toLowerCase();
      const declared = Number(headerGet(res, 'content-length'));
      if (!buf.length || looksLikeHtml(buf, ctype)) {
        const err = new Error('下载结果是空文件/错误页（' + buf.length + ' 字节'
          + (ctype ? '，' + ctype : '') + '），成片已生成不用重新生成，点重试只重新下载');
        err.status = 502; throw err;
      }
      if (isFinite(declared) && declared > 0 && buf.length < declared) {
        const err = new Error('下载文件被截断（收到 ' + buf.length + ' / 应到 ' + declared
          + ' 字节），成片已生成不用重新生成，点重试只重新下载');
        err.status = 502; err.truncated = true; throw err;
      }
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      tmp = destPath + '.part-' + process.pid + '-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex');
      fs.writeFileSync(tmp, buf);
      let probe = null;
      if (probeFn) {
        probe = await probeFn(tmp);
        const badProbe = !probe || !(probe.duration > 0) || !(probe.width > 0) || !(probe.height > 0)
          || (o.expectedDuration > 0 && Math.abs(probe.duration - o.expectedDuration)
              > Math.max(1.5, o.expectedDuration * 0.25))
          || (o.expectedWidth > 0 && probe.width < o.expectedWidth)
          || (o.expectedHeight > 0 && probe.height < o.expectedHeight);
        if (badProbe) {
          const err = new Error('下载落盘 probe 不合格（时长 ' + (probe && probe.duration)
            + 's、分辨率 ' + (probe && probe.width) + 'x' + (probe && probe.height)
            + '、帧数 ' + (probe && probe.frameCount) + '），文件可能截断/冒充，已拦下不标成功，点重试只重新下载');
          err.status = 502; err.probeFailed = true; throw err;
        }
      }
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      fs.renameSync(tmp, destPath); tmp = null;
      const info = {
        bytes: buf.length, sha256, host: (() => { try { return new URL(String(url)).hostname; } catch { return ''; } })(),
        probe: probe ? { duration: probe.duration, width: probe.width, height: probe.height,
          fps: probe.fps || 0, frameCount: probe.frameCount || 0, bitrateKbps: probe.bitrateKbps || 0 } : null,
        attempts: attempt + 1,
      };
      if (o.downloadInfo && typeof o.downloadInfo === 'object') Object.assign(o.downloadInfo, info);
      if (typeof o.onDownloaded === 'function') { try { o.onDownloaded(info); } catch { /* ignore */ } }
      return buf.length;
    } catch (e) {
      lastErr = e;
      if (tmp) { try { fs.unlinkSync(tmp); } catch { /* ignore */ } }
      if ((e && e.downloadBlocked) || attempt + 1 >= maxAttempts
          || !backoff.isRetryableReadError(e)) throw e;
      await sleepImpl(backoff.backoffDelay(attempt, {
        baseMs: o.baseMs || 3000, capMs: 30000, retryAfterMs: e.retryAfterMs || 0,
      }, o.randomFn));
    } finally { clearTimeout(timer); }
  }
  throw lastErr;
}
module.exports = {
  proxyAwareFetch, isNetworkError, hasElectronNet: () => !!electronNet,
  DOWNLOAD_PLATFORM_HOSTS, DOWNLOAD_CDN_SUFFIXES,
  isAllowedDownloadUrl, downloadBlockedError, fetchWithRedirectCheck, downloadToFile,
};

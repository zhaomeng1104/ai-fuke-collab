'use strict';
/* 自动更新：查 GitHub Release（可配国内镜像 manifest），有新版下载整包并校验 SHA256。
   安装版：下载 setup 安装包并校验后打开所在文件夹，由用户双击覆盖安装；失败不影响旧版。
   安全口径（v7.15.6 审计）：
   - 清单与安装包只走 https，http 明文一律拒绝（防中间人换包）；
   - 下载必须带 SHA256 且校验通过才落盘改名，无校验值的包拒绝下载
     （GitHub Release 资产用 API 返回的 digest 字段；镜像清单须自带 sha256）；
   - 文件名只取 basename 且限安装包/压缩包扩展名，路径穿越与任意文件写入拒绝；
   - 流式落盘+增量哈希，大小超上限中止，不把整包读进内存；
   - 查清单/下载都有超时，网络黑洞不无限挂。 */
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const { proxyAwareFetch } = require('./net-fetch');

const MAX_ASSET_BYTES = 1536 * 1024 * 1024; // 安装包上限 1.5GB，超了必是异常清单
const ASSET_EXTS = ['.exe', '.msi', '.zip', '.7z'];

/* 版本比较：每段取开头数字（7.16.0-beta 按 7.16.0 算，旧版 Number('0-beta')
   =NaN 被当 0，新版预发布会被误判成比当前旧）；段数不限于 3。 */
function parseVer(v) {
  return String(v || '').trim().replace(/^v/i, '').split('.').map((p) => {
    const m = /^(\d+)/.exec(p.trim());
    return m ? parseInt(m[1], 10) : 0;
  });
}
function cmpVer(a, b) {
  const pa = parseVer(a), pb = parseVer(b);
  const n = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < n; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); }
  return 0;
}
function isValidVersion(v) {
  return /^v?\d+(\.\d+){1,3}([-+][0-9A-Za-z.-]+)?$/.test(String(v || '').trim());
}
function httpsUrl(u) {
  try {
    const url = new URL(String(u || ''));
    return url.protocol === 'https:' ? url : null;
  } catch { return null; }
}
/* GitHub 资产 digest 形如 "sha256:<hex>"，镜像清单直接给 sha256 字段。 */
function assetSha256(a) {
  const raw = String((a && (a.sha256 || a.digest)) || '').trim().toLowerCase().replace(/^sha256:/, '');
  return /^[0-9a-f]{64}$/.test(raw) ? raw : null;
}
/* v7.15.25 自动更新接通公开仓 Release；v7.15.26 双源：GitHub 主源，
   失败/超时自动切 Gitee 国内源（查版+下载），SHA256 校验不变，
   两源都失败给手动链接。Gitee 未配置时只走 GitHub，不报错。
   用户需注册 Gitee 建仓后把下面两个常量填上（或设环境变量），
   发布时 Gitee Release 说明里须写一行 SHA256: <64位校验值>，
   否则资产无校验值会被拒绝下载（防换包口径不放松）。 */
const MANUAL_DOWNLOAD_URL = 'https://github.com/zhangyuliang1026/ai-fuke-release/releases/latest';
const GITHUB_RELEASE_API = 'https://api.github.com/repos/zhangyuliang1026/ai-fuke-release/releases/latest';
const GITEE_OWNER = 'handsome-yout'; // 2026-12-23 用户已建仓
const GITEE_REPO = 'handsome-man';
function giteeConfig(opts) {
  const o = opts || {};
  const owner = String(o.giteeOwner || process.env.AI_FUKE_GITEE_OWNER || GITEE_OWNER || '').trim();
  const repo = String(o.giteeRepo || process.env.AI_FUKE_GITEE_REPO || GITEE_REPO || '').trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) return null;
  return { owner, repo,
    api: 'https://gitee.com/api/v5/repos/' + owner + '/' + repo + '/releases/latest',
    manualUrl: 'https://gitee.com/' + owner + '/' + repo + '/releases/latest' };
}
function parseRelease(j, sourceName, sourceUrl) {
  const version = String((j && (j.version || j.tag_name)) || '').replace(/^v/, '');
  if (!isValidVersion(version)) throw new Error('更新清单版本号不合法');
  const body = String((j && (j.notes || j.body)) || '');
  const bodySha = (body.match(/sha256[:\s]*([0-9a-fA-F]{64})/i) || [])[1];
  const assets = (Array.isArray(j.assets) ? j.assets : []).map((a) => ({
    name: a && a.name,
    url: a && (a.browser_download_url || a.url),
    sha256: assetSha256(a) || (bodySha ? bodySha.toLowerCase() : null),
    size: a && isFinite(Number(a.size)) && Number(a.size) > 0 ? Number(a.size) : null,
    source: sourceName,
  })).filter((a) => a.name && httpsUrl(a.url));
  /* v7.15.27 Gitee 分卷：单附件≤100M、每仓总附件1G，430MB 整包传不了。
     Gitee Release 放 <setup>.part000..NNN（每卷≤90MB）+ <setup>.manifest.json
     （总大小/整包SHA256/各卷SHA）；这里把分卷组装成一个合成资产，
     下载时逐卷拉、合并、整包校验。GitHub 主源仍整包资产不变。 */
  const partsByBase = new Map(); const manifests = new Map(); const whole = [];
  for (const a of assets) {
    const pm = /^(.+\.exe)\.part(\d{3})$/.exec(a.name);
    const mm = /^(.+\.exe)\.manifest\.json$/.exec(a.name);
    if (pm) { if (!partsByBase.has(pm[1])) partsByBase.set(pm[1], []); partsByBase.get(pm[1]).push(Object.assign({}, a, { index: Number(pm[2]) })); }
    else if (mm) manifests.set(mm[1], a);
    else whole.push(a);
  }
  for (const [base, parts] of partsByBase) {
    parts.sort((x, y) => x.index - y.index);
    const man = manifests.get(base);
    if (!man || parts.some((x, i) => x.index !== i)) continue; // 缺清单/缺卷不组装
    whole.push({ name: base, url: man.url, manifestUrl: man.url,
      parts: parts.map((x) => ({ name: x.name, url: x.url, size: x.size, index: x.index })),
      sha256: bodySha ? bodySha.toLowerCase() : null, size: null, source: sourceName, split: true });
  }
  return { version, assets: whole, notes: body, source: sourceUrl, sourceName };
}
async function fetchRelease(doFetch, url, sourceName, timeoutMs) {
  if (!httpsUrl(url)) throw new Error('更新清单地址不是 https，已拒绝：' + String(url).slice(0, 80));
  const r = await doFetch(url, { headers: { 'User-Agent': 'ai-fuke-client' }, timeoutMs: timeoutMs || 20000 });
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return parseRelease(await r.json(), sourceName, url);
}
/* v7.15.37 错误分类：404=仓库/Release不存在（发布侧问题），与
   网络超时/连不上分开说，不再统称「网络不通」。 */
function classifyUpdateError(msg) {
  const m = String(msg || '');
  if (/HTTP 404/.test(m)) return 'HTTP 404（更新仓库或 Release 不存在，属发布侧未就绪，不是你的网络问题）';
  if (/HTTP \d+/.test(m)) return m + '（服务器返回错误）';
  if (/timed? ?out|timeout|超时|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|network/i.test(m)) return '网络超时或连不上（' + m.slice(0, 60) + '）';
  return m;
}
async function checkUpdate(currentVersion, opts) {
  const o = opts || {};
  const doFetch = o.fetchImpl || proxyAwareFetch;
  const gitee = giteeConfig(o);
  const manualUrls = [MANUAL_DOWNLOAD_URL].concat(gitee ? [gitee.manualUrl] : []);
  const errors = [];
  let primary = null;
  // 自定义清单（测试/镜像 manifest）优先，口径同前
  const custom = o.manifestUrl || process.env.AI_FUKE_UPDATE_MANIFEST;
  if (custom) {
    try { primary = await fetchRelease(doFetch, custom, 'manifest', 20000); }
    catch (e) { errors.push('manifest: ' + String(e && e.message || e)); }
  }
  if (!primary) {
    try { primary = await fetchRelease(doFetch, GITHUB_RELEASE_API, 'github', o.githubTimeoutMs || 8000); }
    catch (e) { errors.push('github: ' + String(e && e.message || e)); }
  }
  let mirror = null;
  if (gitee) {
    try { mirror = await fetchRelease(doFetch, gitee.api, 'gitee', o.giteeTimeoutMs || 8000); }
    catch (e) { errors.push('gitee: ' + String(e && e.message || e)); }
  }
  const chosen = primary || mirror;
  if (!chosen) {
    const classified = errors.map((e) => { const i = e.indexOf(': '); const nm = { github: 'GitHub', gitee: 'Gitee', manifest: '镜像清单' }[e.slice(0, i)] || e.slice(0, i); return i > 0 ? nm + '：' + classifyUpdateError(e.slice(i + 2)) : classifyUpdateError(e); });
    const all404 = errors.length && errors.every((e) => /HTTP 404/.test(e));
    return { ok: false, manualUrl: MANUAL_DOWNLOAD_URL, manualUrls, notFound: !!all404,
      error: '查更新失败：' + classified.join('；').slice(0, 260)
        + (all404 ? '。当前版本可正常使用，更新源发布后即可检查' : '。请检查网络后重试') };
  }
  // 双源同版时把另一源同名资产挂为 altUrls，下载失败自动切源
  const other = chosen === primary ? mirror : primary;
  if (other && other.version === chosen.version) {
    for (const a of chosen.assets) {
      const alt = other.assets.find((x) => x.name === a.name && x.url !== a.url);
      if (alt) { a.altUrls = [alt.url]; a.altAssets = [alt]; if (!a.sha256 && alt.sha256) a.sha256 = alt.sha256; if (!a.size && alt.size) a.size = alt.size; }
    }
  }
  return { ok: true, manualUrl: MANUAL_DOWNLOAD_URL, manualUrls, current: currentVersion,
    latest: chosen.version, hasUpdate: cmpVer(chosen.version, currentVersion) > 0,
    assets: chosen.assets, notes: chosen.notes, source: chosen.source, sourceName: chosen.sourceName,
    mirrorConfigured: !!gitee, errors };
}

const MAX_PART_BYTES = 100 * 1024 * 1024; // Gitee 单附件上限 100M
async function fetchBytes(fetchImpl, url, timeoutMs) {
  const r = await fetchImpl(url, { headers: { 'User-Agent': 'ai-fuke-client' }, timeoutMs: timeoutMs || 900000 });
  if (!r.ok) throw new Error('下载更新失败 HTTP ' + r.status);
  if (r.body && typeof r.body.getReader === 'function') {
    const reader = r.body.getReader(); const chunks = []; let total = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break;
      if (value && value.length) { total += value.length; if (total > MAX_PART_BYTES) throw new Error('分卷大小异常（超100M），已中止'); chunks.push(Buffer.from(value)); } }
    return Buffer.concat(chunks);
  }
  if (typeof r.arrayBuffer === 'function') { const b = Buffer.from(await r.arrayBuffer());
    if (b.length > MAX_PART_BYTES) throw new Error('分卷大小异常（超100M），已中止'); return b; }
  throw new Error('下载更新失败：响应无内容');
}
/* 分卷下载：先拉清单（整包SHA须与 Release 说明一致），逐卷下载+卷SHA校验，
   断卷只重试该卷（每卷最多3次），合并后整包SHA校验通过才落盘。 */
async function downloadSplitAsset(asset, destDir, opts) {
  const o = opts || {}; const fetchImpl = o.fetchImpl || proxyAwareFetch;
  const name = path.basename(String(asset.name || '').replace(/\\/g, '/'));
  if (!name || path.extname(name).toLowerCase() !== '.exe') throw new Error('更新包文件名不合法，已拒绝下载');
  if (!httpsUrl(asset.manifestUrl || asset.url)) throw new Error('分卷清单地址不是 https，已拒绝下载');
  const mr = await fetchImpl(asset.manifestUrl || asset.url, { headers: { 'User-Agent': 'ai-fuke-client' }, timeoutMs: o.timeoutMs || 60000 });
  if (!mr.ok) throw new Error('下载分卷清单失败 HTTP ' + mr.status);
  const man = await mr.json();
  const totalSize = Number(man && man.totalSize); const wholeSha = assetSha256({ sha256: man && man.sha256 });
  if (!isFinite(totalSize) || totalSize <= 0 || totalSize > MAX_ASSET_BYTES) throw new Error('分卷清单总大小异常，已拒绝下载');
  if (!wholeSha) throw new Error('分卷清单没有整包 SHA256，已拒绝下载');
  if (asset.sha256 && asset.sha256 !== wholeSha) throw new Error('分卷清单整包校验与 Release 说明不一致，已拒绝下载');
  const manParts = Array.isArray(man.parts) ? man.parts : [];
  if (!manParts.length || manParts.length > 20 || manParts.length !== asset.parts.length) throw new Error('分卷清单卷数异常，已拒绝下载');
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, name);
  if (path.dirname(path.resolve(dest)) !== path.resolve(destDir)) throw new Error('更新包保存路径不合法，已拒绝');
  const tmp = dest + '.tmp-' + process.pid + '-' + Date.now();
  const wholeHash = crypto.createHash('sha256'); let total = 0;
  const fd = fs.openSync(tmp, 'w');
  try {
    for (let i = 0; i < manParts.length; i++) {
      const mp = manParts[i]; const ap = asset.parts[i];
      if (!mp || mp.name !== ap.name || !httpsUrl(ap.url)) throw new Error('分卷清单与资产不一致：' + String(mp && mp.name));
      const partSha = assetSha256({ sha256: mp.sha256 }); const partSize = Number(mp.size);
      if (!partSha || !isFinite(partSize) || partSize <= 0 || partSize > MAX_PART_BYTES) throw new Error('分卷清单单卷信息异常：' + mp.name);
      let buf = null; let lastErr = null;
      for (let attempt = 0; attempt < 3 && !buf; attempt++) {
        try { const b = await fetchBytes(fetchImpl, ap.url, o.timeoutMs);
          if (b.length !== partSize) throw new Error('分卷大小不一致 ' + mp.name);
          if (crypto.createHash('sha256').update(b).digest('hex') !== partSha) throw new Error('分卷校验失败 ' + mp.name);
          buf = b;
        } catch (e) { lastErr = e; }
      }
      if (!buf) throw lastErr || new Error('分卷下载失败 ' + mp.name);
      wholeHash.update(buf); fs.writeSync(fd, buf); total += buf.length;
      if (typeof o.onProgress === 'function') o.onProgress({ part: i + 1, parts: manParts.length, bytes: total, totalSize });
    }
    fs.fsyncSync(fd);
  } catch (e) { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(tmp); } catch {} throw e; }
  fs.closeSync(fd);
  if (total !== totalSize || wholeHash.digest('hex') !== wholeSha) {
    try { fs.unlinkSync(tmp); } catch {}
    throw new Error('整包校验失败，已丢弃');
  }
  fs.renameSync(tmp, dest);
  return dest;
}
async function downloadAssetOnce(asset, destDir, opts) {
  if (asset && asset.split && Array.isArray(asset.parts)) return downloadSplitAsset(asset, destDir, opts);
  const o = opts || {};
  const fetchImpl = o.fetchImpl || proxyAwareFetch;
  if (!asset || typeof asset !== 'object') throw new Error('更新包信息缺失');
  if (!httpsUrl(asset.url)) throw new Error('更新包下载地址不是 https，已拒绝下载');
  const sha = assetSha256(asset);
  if (!sha) throw new Error('更新包没有 SHA256 校验值，已拒绝下载（无法确认包没被换过）');
  // 文件名：只取 basename，拒绝 .. / 空名 / 非安装包扩展名
  const name = path.basename(String(asset.name || '').replace(/\\/g, '/'));
  if (!name || name === '.' || name === '..' || !ASSET_EXTS.includes(path.extname(name).toLowerCase())) {
    throw new Error('更新包文件名不合法，已拒绝下载：' + String(asset.name || '').slice(0, 80));
  }
  const expectedSize = isFinite(Number(asset.size)) && Number(asset.size) > 0 ? Number(asset.size) : null;
  if (expectedSize && expectedSize > MAX_ASSET_BYTES) throw new Error('更新包大小异常（超上限），已拒绝下载');
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, name);
  // 落盘路径必须仍在 destDir 内（basename 已挡穿越，这里再验一道）
  if (path.dirname(path.resolve(dest)) !== path.resolve(destDir)) throw new Error('更新包保存路径不合法，已拒绝');
  const r = await fetchImpl(asset.url, { headers: { 'User-Agent': 'ai-fuke-client' }, timeoutMs: o.timeoutMs || 900000 });
  if (!r.ok) throw new Error('下载更新失败 HTTP ' + r.status);
  const tmp = dest + '.tmp-' + process.pid + '-' + Date.now();
  const hash = crypto.createHash('sha256');
  let total = 0;
  const fd = fs.openSync(tmp, 'w');
  try {
    const writeChunk = (buf) => {
      total += buf.length;
      if (total > MAX_ASSET_BYTES) throw new Error('更新包大小异常（超上限），已中止下载');
      hash.update(buf);
      fs.writeSync(fd, buf);
    };
    if (r.body && typeof r.body.getReader === 'function') {
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length) writeChunk(Buffer.from(value));
      }
    } else if (typeof r.arrayBuffer === 'function') {
      writeChunk(Buffer.from(await r.arrayBuffer()));
    } else {
      throw new Error('下载更新失败：响应无内容');
    }
    fs.fsyncSync(fd);
  } catch (e) {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
  fs.closeSync(fd);
  if (expectedSize && total !== expectedSize) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw new Error('更新包大小与清单不一致，已丢弃（清单 ' + expectedSize + ' 字节，实际 ' + total + ' 字节）');
  }
  if (hash.digest('hex') !== sha) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw new Error('更新包校验失败，已丢弃');
  }
  fs.renameSync(tmp, dest);
  return dest;
}
/* 下载双源：主地址失败/超时自动切 altUrls（另一源同名资产），
   每源都做 SHA256 校验，校验不过不落盘。 */
async function downloadAsset(asset, destDir, opts) {
  const candidates = [asset].concat((asset && Array.isArray(asset.altAssets)) ? asset.altAssets : []);
  if (candidates.length === 1 && asset && Array.isArray(asset.altUrls)) {
    for (const url of asset.altUrls) candidates.push(Object.assign({}, asset, { url, split: false, parts: null }));
  }
  let lastErr = null;
  for (const cand of candidates) {
    if (!cand) continue;
    try { return await downloadAssetOnce(cand, destDir, opts); }
    catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('下载更新失败');
}
module.exports = { classifyUpdateError, MANUAL_DOWNLOAD_URL, GITHUB_RELEASE_API, GITEE_OWNER, GITEE_REPO, giteeConfig, cmpVer, parseVer, isValidVersion, assetSha256, checkUpdate, downloadAsset, MAX_ASSET_BYTES, MAX_PART_BYTES };

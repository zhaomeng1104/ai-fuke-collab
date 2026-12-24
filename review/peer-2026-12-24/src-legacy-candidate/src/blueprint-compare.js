'use strict';
/**
 * 软件复刻量蓝图工具：蓝图四轴打分 + 像素门对拍 + 冻结时间 + 视觉回归基准。
 *
 * 经验来源（复刻对拍通则）：
 *  - 先量蓝图再动手：元素盒子/样式令牌/文字/动效抽成 JSON，两份蓝图机器打分，
 *    不靠人眼说"差不多"。
 *  - 像素门：同尺寸才比，单通道噪声阈值内不算差异，差异像素占比 >0.5% 判失败。
 *  - 截图前冻结时间/随机/动画/视频首帧，动态区遮罩，否则每次截图都不一样、没法回归。
 *  - 视觉回归：基准图按 页/主题/视口 分目录，阈值分档，浅深色×多视口生成清单逐项过。
 *
 * 纯 JS、零新依赖：PNG 解码用 node:zlib inflate + 反滤波（支持 8/16bit、
 * 灰度/RGB/调色板/灰+透明/RGBA、非交错；Adam7 交错图明确报错，不假装比过）。
 * 本模块不打包进渲染逻辑也无妨，它是开发/自检工具；不改版本号、不自动提交任何生成。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

/* ============================ 通用小工具 ============================ */
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round2 = (v) => Math.round(v * 100) / 100;
function normText(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
function normColor(v) {
  let s = String(v == null ? '' : v).trim().toLowerCase();
  const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (rgb) {
    const hex = [rgb[1], rgb[2], rgb[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
    return (rgb[4] === undefined || Number(rgb[4]) === 1) ? '#' + hex : '#' + hex + '@' + rgb[4];
  }
  const short = s.match(/^#([0-9a-f]{3})$/);
  if (short) return '#' + short[1].split('').map((c) => c + c).join('');
  return s.replace(/\s+/g, ' ');
}
function normStyleValue(v) {
  const s = String(v == null ? '' : v).trim();
  if (/^(#|rgba?\()/i.test(s)) return normColor(s);
  return s.toLowerCase().replace(/\s+/g, ' ').replace(/(\d+)\.0+(px|em|rem|%|s|ms)?\b/g, '$1$2');
}

/* ============================ 1) 蓝图提取 ============================ */
/**
 * 蓝图 JSON 结构（两份对比的输入/输出统一口径）：
 * {
 *   version:1, name, viewport:{width,height,theme},
 *   elements:[{key,tag,id,selector,text,box:{x,y,width,height}|null,styles:{prop:val}}],
 *   tokens:{'--brand':'#123456', ...},          // CSS 变量/设计令牌
 *   texts:['页面可见文字', ...],
 *   motion:{animations:[{selector,name,durationMs,easing,iterations}],
 *           transitions:[{selector,property,durationMs,easing}]},
 *   screenshot:{width,height,hash},              // 可选
 *   pixel:{diffRatio}                            // 可选，像素门结果回填后参与打分
 * }
 */
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
function parseAttrs(s) {
  const attrs = {};
  const re = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m; while ((m = re.exec(s || ''))) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return attrs;
}
function parseInlineStyle(s) {
  const out = {};
  for (const part of String(s || '').split(';')) {
    const i = part.indexOf(':'); if (i < 0) continue;
    const k = part.slice(0, i).trim().toLowerCase(); const v = part.slice(i + 1).trim();
    if (k && v) out[k] = v;
  }
  return out;
}
function parseCssRules(css) {
  const rules = []; const tokens = {};
  const clean = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g; let m;
  while ((m = re.exec(clean))) {
    const selector = normText(m[1]); const decls = parseInlineStyle(m[2]);
    for (const [k, v] of Object.entries(decls)) if (k.startsWith('--')) tokens[k] = v;
    if (selector) rules.push({ selector, styles: decls });
  }
  return { rules, tokens };
}
function boxFromAttrsStyles(attrs, styles) {
  // 优先显式 data-box="x,y,w,h"（截图元数据/标注导出常用），其次 inline 定位尺寸
  const db = String(attrs['data-box'] || '').split(',').map((n) => parseFloat(n));
  if (db.length === 4 && db.every(isFinite)) return { x: db[0], y: db[1], width: db[2], height: db[3] };
  const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; };
  const x = num(styles.left ?? attrs['data-x']); const y = num(styles.top ?? attrs['data-y']);
  const width = num(styles.width ?? attrs.width); const height = num(styles.height ?? attrs.height);
  if (x === null && y === null && width === null && height === null) return null;
  return { x: x || 0, y: y || 0, width: width || 0, height: height || 0 };
}
function elementKey(el, index) {
  if (el.id) return '#' + el.id;
  if (el.selector) return el.selector;
  if (el.text) return el.tag + ':' + normText(el.text).slice(0, 40);
  return el.tag + '[' + index + ']';
}
/** 从 HTML 字符串提取蓝图（静态：标签/文字/inline 样式/CSS 变量与规则；盒子只认显式标注）。 */
function extractBlueprintFromHtml(html, opts) {
  const o = opts || {}; const src = String(html || '');
  const tokens = {}; const cssRules = [];
  for (const m of src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    const r = parseCssRules(m[1]); Object.assign(tokens, r.tokens); cssRules.push(...r.rules);
  }
  if (o.css) { // 外部样式表内容（如 styles.css 全文），否则令牌/动效抽不到
    const r = parseCssRules(o.css); Object.assign(tokens, r.tokens); cssRules.push(...r.rules);
  }
  const elements = []; const texts = []; const stack = [];
  const tokenRe = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(src))) {
    if (m[5] !== undefined) { // 文本节点
      const text = normText(m[5]);
      if (text && stack.length && !['script', 'style'].includes(stack[stack.length - 1].tag)) {
        texts.push(text);
        const top = stack[stack.length - 1];
        if (!top.text) top.text = text;
      }
      continue;
    }
    if (!m[2]) continue; // 注释/DOCTYPE 等非标签匹配
    const closing = m[1] === '/'; const tag = m[2].toLowerCase();
    if (tag === 'script' || tag === 'style') {
      if (!closing) { // 跳过脚本/样式正文，避免把代码当文字
        const end = src.toLowerCase().indexOf('</' + tag + '>', tokenRe.lastIndex);
        if (end >= 0) tokenRe.lastIndex = end;
      }
      continue;
    }
    if (closing) { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].tag === tag) { stack.length = i; break; } continue; }
    const attrs = parseAttrs(m[3] || '');
    const styles = parseInlineStyle(attrs.style);
    for (const [k, v] of Object.entries(styles)) if (k.startsWith('--')) tokens[k] = v;
    const classes = normText(attrs.class).split(' ').filter(Boolean);
    const selector = attrs.id ? '#' + attrs.id : tag + (classes.length ? '.' + classes.join('.') : '');
    const el = {
      key: '', tag, id: attrs.id || '', selector, text: '',
      box: boxFromAttrsStyles(attrs, styles), styles,
    };
    elements.push(el);
    if (!VOID_TAGS.has(tag) && m[4] !== '/') stack.push(el);
  }
  elements.forEach((el, i) => { el.key = elementKey(el, i); });
  // 动效：从 CSS 规则里抽 animation/transition 声明（静态蓝图口径）
  const animations = []; const transitions = [];
  for (const r of cssRules) {
    if (r.styles.animation) animations.push({ selector: r.selector, name: normText(r.styles.animation).split(' ')[0], raw: r.styles.animation, durationMs: parseDurationMs(r.styles.animation) });
    if (r.styles.transition) transitions.push({ selector: r.selector, property: normText(r.styles.transition).split(' ')[0], raw: r.styles.transition, durationMs: parseDurationMs(r.styles.transition) });
  }
  return {
    version: 1, name: o.name || '', source: 'html',
    viewport: o.viewport || null, elements, tokens, texts,
    motion: { animations, transitions }, cssRules,
  };
}
function parseDurationMs(s) {
  const m = String(s || '').match(/([\d.]+)\s*(ms|s)\b/);
  return m ? Math.round(parseFloat(m[1]) * (m[2] === 's' ? 1000 : 1)) : null;
}
/** 从截图元数据（标注工具/OCR/人工量测导出）规范化成蓝图。 */
function extractBlueprintFromScreenshotMeta(meta, opts) {
  const o = opts || {}; const m = meta || {};
  const elements = (m.elements || m.boxes || []).map((e, i) => {
    const el = {
      key: '', tag: e.tag || 'div', id: e.id || '', selector: e.selector || '',
      text: normText(e.text || ''),
      box: e.box ? { x: +e.box.x || 0, y: +e.box.y || 0, width: +e.box.width || 0, height: +e.box.height || 0 }
        : (e.x !== undefined ? { x: +e.x || 0, y: +e.y || 0, width: +e.width || 0, height: +e.height || 0 } : null),
      styles: e.styles || {},
    };
    el.key = e.key || elementKey(el, i); return el;
  });
  return {
    version: 1, name: o.name || m.name || '', source: 'screenshot-meta',
    viewport: m.viewport || (m.width ? { width: m.width, height: m.height, theme: m.theme || '' } : null),
    elements, tokens: m.tokens || {},
    texts: (m.texts || elements.map((e) => e.text).filter(Boolean)).map(normText).filter(Boolean),
    motion: m.motion || { animations: [], transitions: [] },
    screenshot: m.screenshot || (m.width ? { width: m.width, height: m.height, hash: m.hash || '' } : null),
  };
}
/**
 * 浏览器/Electron 渲染进程内采集蓝图的注入脚本（字符串）。
 * 用法：webContents.executeJavaScript(collectBlueprintScript()) 或页面控制台粘贴，返回蓝图 JSON。
 */
function collectBlueprintScript(opts) {
  const o = opts || {};
  const styleProps = o.styleProps || ['display', 'position', 'color', 'background-color', 'font-size', 'font-weight',
    'font-family', 'line-height', 'border-radius', 'padding', 'margin', 'opacity', 'z-index'];
  return `(() => {
  const props = ${JSON.stringify(styleProps)};
  const els = Array.from(document.querySelectorAll('body *')).filter((el) => {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
  });
  const elements = els.map((el, i) => {
    const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
    const styles = {}; for (const p of props) styles[p] = cs.getPropertyValue(p);
    const ownText = Array.from(el.childNodes).filter((n) => n.nodeType === 3)
      .map((n) => n.textContent.trim()).filter(Boolean).join(' ');
    const selector = el.id ? '#' + el.id
      : el.tagName.toLowerCase() + (el.className && typeof el.className === 'string'
        ? '.' + el.className.trim().split(/\\s+/).filter(Boolean).join('.') : '');
    return { key: el.id ? '#' + el.id : selector + '[' + i + ']', tag: el.tagName.toLowerCase(),
      id: el.id || '', selector, text: ownText,
      box: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
      styles };
  });
  const tokens = {}; const rootCs = getComputedStyle(document.documentElement);
  for (const name of rootCs) if (name.startsWith('--')) tokens[name] = rootCs.getPropertyValue(name).trim();
  const animations = (document.getAnimations ? document.getAnimations() : []).map((a) => ({
    selector: a.effect && a.effect.target ? (a.effect.target.id ? '#' + a.effect.target.id
      : a.effect.target.tagName.toLowerCase()) : '',
    name: a.animationName || (a.effect && a.effect.getKeyframes ? 'waapi' : ''),
    durationMs: a.effect && a.effect.getTiming ? Number(a.effect.getTiming().duration) || null : null,
    easing: a.effect && a.effect.getTiming ? a.effect.getTiming().easing || '' : '',
    iterations: a.effect && a.effect.getTiming ? String(a.effect.getTiming().iterations) : '',
  }));
  return { version: 1, name: document.title || '', source: 'in-page',
    viewport: { width: innerWidth, height: innerHeight,
      theme: document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') },
    elements, tokens,
    texts: elements.map((e) => e.text).filter(Boolean),
    motion: { animations, transitions: [] } };
})()`;
}

/* ============================ 四轴打分 ============================ */
function boxIoU(a, b) {
  if (!a || !b) return null;
  const x1 = Math.max(a.x, b.x); const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width); const y2 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : (a.width === b.width && a.height === b.height ? 1 : 0);
}
function indexElements(bp) {
  const map = new Map();
  (bp.elements || []).forEach((el, i) => { const k = el.key || elementKey(el, i); if (!map.has(k)) map.set(k, el); });
  return map;
}
function scoreLayout(ref, act, diffs) {
  const a = indexElements(ref); const b = indexElements(act);
  if (!a.size && !b.size) return null;
  let iouSum = 0; let iouN = 0; let matched = 0;
  for (const [key, el] of a) {
    const other = b.get(key);
    if (!other) { diffs.push({ axis: 'layout', type: 'missing-element', selector: key, expected: el.text || el.tag, actual: null, severity: 'high' }); continue; }
    matched++;
    const iou = boxIoU(el.box, other.box);
    if (iou !== null) {
      iouSum += iou; iouN++;
      if (iou < 0.9) diffs.push({ axis: 'layout', type: 'box-moved', selector: key, expected: el.box, actual: other.box, detail: 'IoU ' + round2(iou), severity: iou < 0.5 ? 'high' : 'medium' });
    } else if (el.box || other.box) {
      diffs.push({ axis: 'layout', type: 'box-missing-one-side', selector: key, expected: el.box, actual: other.box, severity: 'medium' });
    }
  }
  for (const key of b.keys()) if (!a.has(key)) diffs.push({ axis: 'layout', type: 'extra-element', selector: key, expected: null, actual: b.get(key).text || b.get(key).tag, severity: 'medium' });
  const presence = matched / Math.max(a.size, b.size, 1);
  // 有盒子按 IoU 为主、无盒子只看元素齐不齐（并在差异里已标明盒子缺失）
  return round2(100 * (iouN ? 0.75 * (iouSum / iouN) + 0.25 * presence : presence));
}
function scoreStyle(ref, act, diffs) {
  let total = 0; let same = 0;
  const cmpMap = (ra, rb, kind, selector) => {
    const keys = new Set([...Object.keys(ra || {}), ...Object.keys(rb || {})]);
    for (const k of keys) {
      total++;
      const va = normStyleValue((ra || {})[k]); const vb = normStyleValue((rb || {})[k]);
      if (va === vb) same++;
      else diffs.push({ axis: 'style', type: kind, selector: selector || k, property: k, expected: (ra || {})[k] ?? null, actual: (rb || {})[k] ?? null, severity: 'medium' });
    }
  };
  cmpMap(ref.tokens, act.tokens, 'token-diff', ':root');
  const a = indexElements(ref); const b = indexElements(act);
  for (const [key, el] of a) if (b.has(key)) cmpMap(el.styles, b.get(key).styles, 'style-diff', key);
  return total ? round2(100 * same / total) : null;
}
function scorePixel(ref, act, opts, diffs) {
  const ratio = opts && opts.pixel && typeof opts.pixel.diffRatio === 'number' && isFinite(opts.pixel.diffRatio) ? opts.pixel.diffRatio
    : (act.pixel && typeof act.pixel.diffRatio === 'number' && isFinite(act.pixel.diffRatio) ? act.pixel.diffRatio : null);
  if (ratio !== null) {
    if (ratio > 0.005) diffs.push({ axis: 'pixel', type: 'diff-ratio-over-gate', expected: '<=0.5%', actual: round2(ratio * 100) + '%', severity: 'high' });
    return round2(clamp(100 - (ratio / 0.005) * 20, 0, 100)); // 0%→100，0.5%→80，2.5%→0
  }
  const ha = ref.screenshot && ref.screenshot.hash; const hb = act.screenshot && act.screenshot.hash;
  if (ha && hb) {
    if (ha === hb) return 100;
    diffs.push({ axis: 'pixel', type: 'screenshot-hash-diff', detail: '哈希不同但无差异占比，像素轴未量化', severity: 'medium' });
    return null;
  }
  return null; // 没给像素数据就不打分，不拿满分糊弄
}
function motionList(bp) {
  if (!bp.motion) return null;
  const anims = (bp.motion.animations || []).map((x) => ({ kind: 'animation', ...x }));
  const trans = (bp.motion.transitions || []).map((x) => ({ kind: 'transition', name: x.property || '', ...x }));
  return [...anims, ...trans];
}
function scoreMotion(ref, act, diffs) {
  const a = motionList(ref); const b = motionList(act);
  if (a === null && b === null) return null;
  const la = a || []; const lb = b || [];
  if (!la.length && !lb.length) return 100;
  const keyOf = (x) => x.kind + '|' + (x.selector || '') + '|' + (x.name || '');
  const mb = new Map(lb.map((x) => [keyOf(x), x]));
  let points = 0;
  for (const x of la) {
    const y = mb.get(keyOf(x));
    if (!y) { diffs.push({ axis: 'motion', type: 'missing-motion', selector: x.selector, expected: x.name, actual: null, severity: 'medium' }); continue; }
    let p = 0.6; // 存在且同名
    if (x.durationMs == null || y.durationMs == null || Math.abs(x.durationMs - y.durationMs) <= Math.max(50, x.durationMs * 0.1)) p += 0.25;
    else diffs.push({ axis: 'motion', type: 'duration-diff', selector: x.selector, expected: x.durationMs + 'ms', actual: y.durationMs + 'ms', severity: 'low' });
    if (!x.easing || !y.easing || normText(x.easing) === normText(y.easing)) p += 0.15;
    else diffs.push({ axis: 'motion', type: 'easing-diff', selector: x.selector, expected: x.easing, actual: y.easing, severity: 'low' });
    points += p;
  }
  for (const y of lb) if (!la.some((x) => keyOf(x) === keyOf(y))) diffs.push({ axis: 'motion', type: 'extra-motion', selector: y.selector, expected: null, actual: y.name, severity: 'low' });
  return round2(100 * points / Math.max(la.length, lb.length, 1));
}
/**
 * 两份蓝图四轴打分。opts.pixel 可传像素门结果 {diffRatio} 回填像素轴；
 * opts.weights 可覆盖权重 {layout:.35,style:.25,pixel:.30,motion:.10}。
 * 某轴无数据 score=null，总分按有数据的轴重新归一，并在 notes 里明说没测哪轴。
 */
function compareBlueprints(ref, act, opts) {
  const o = opts || {}; const diffs = [];
  const scores = {
    layout: scoreLayout(ref || {}, act || {}, diffs),
    style: scoreStyle(ref || {}, act || {}, diffs),
    pixel: scorePixel(ref || {}, act || {}, o, diffs),
    motion: scoreMotion(ref || {}, act || {}, diffs),
  };
  const weights = { layout: 0.35, style: 0.25, pixel: 0.30, motion: 0.10, ...(o.weights || {}) };
  let wSum = 0; let acc = 0; const unmeasured = [];
  for (const axis of Object.keys(scores)) {
    if (scores[axis] === null) { unmeasured.push(axis); continue; }
    wSum += weights[axis]; acc += weights[axis] * scores[axis];
  }
  const total = wSum ? round2(acc / wSum) : null;
  const verdict = total === null ? 'unknown' : total >= 95 ? 'pass' : total >= 85 ? 'warn' : 'fail';
  const notes = [];
  if (unmeasured.length) notes.push('未测轴（无数据，不计入总分）：' + unmeasured.join('/'));
  if (verdict === 'pass' && unmeasured.length) notes.push('注意：有轴未测，pass 只代表已测轴达标');
  return { scores, total, verdict, weights, unmeasured, diffs, notes };
}

/* ============================ 2) 像素门（纯 JS PNG） ============================ */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function decodePng(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (b.length < 8 || sig.some((v, i) => b[i] !== v)) throw new Error('不是 PNG 文件');
  let off = 8; let ihdr = null; let palette = null; const idat = [];
  while (off + 8 <= b.length) {
    const len = b.readUInt32BE(off); const type = b.toString('ascii', off + 4, off + 8);
    const data = b.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') ihdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), bitDepth: data[8], colorType: data[9], interlace: data[12] };
    else if (type === 'PLTE') palette = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (!ihdr) throw new Error('PNG 缺 IHDR');
  if (ihdr.interlace) throw new Error('不支持 Adam7 交错 PNG，请先转非交错再对拍');
  if (![8, 16].includes(ihdr.bitDepth)) throw new Error('不支持的 PNG 位深 ' + ihdr.bitDepth + '（只支持 8/16）');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ihdr.colorType];
  if (!channels) throw new Error('不支持的 PNG 颜色类型 ' + ihdr.colorType);
  const bytesPerSample = ihdr.bitDepth / 8;
  const bpp = channels * bytesPerSample;
  const stride = ihdr.width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < (stride + 1) * ihdr.height) throw new Error('PNG 像素数据不完整');
  const px = Buffer.alloc(stride * ihdr.height);
  for (let y = 0; y < ihdr.height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = px.subarray(y * stride, (y + 1) * stride);
    const prev = y ? px.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? out[i - bpp] : 0; const bb = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0; let v = row[i];
      if (filter === 1) v += a; else if (filter === 2) v += bb;
      else if (filter === 3) v += (a + bb) >> 1;
      else if (filter === 4) { const p = a + bb - c; const pa = Math.abs(p - a); const pb = Math.abs(p - bb); const pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? bb : c; }
      else if (filter !== 0) throw new Error('未知 PNG 滤波器 ' + filter);
      out[i] = v & 0xFF;
    }
  }
  // 统一转 RGBA8
  const rgba = Buffer.alloc(ihdr.width * ihdr.height * 4);
  const sample = (i) => bytesPerSample === 2 ? px[i * 2] : px[i]; // 16bit 取高字节
  for (let i = 0; i < ihdr.width * ihdr.height; i++) {
    const s = i * channels; const d = i * 4;
    if (ihdr.colorType === 0) { const g = sample(s); rgba[d] = rgba[d + 1] = rgba[d + 2] = g; rgba[d + 3] = 255; }
    else if (ihdr.colorType === 2) { rgba[d] = sample(s); rgba[d + 1] = sample(s + 1); rgba[d + 2] = sample(s + 2); rgba[d + 3] = 255; }
    else if (ihdr.colorType === 3) {
      const idx = px[s] * 3;
      if (!palette || idx + 2 >= palette.length) throw new Error('调色板 PNG 缺 PLTE 或索引越界');
      rgba[d] = palette[idx]; rgba[d + 1] = palette[idx + 1]; rgba[d + 2] = palette[idx + 2]; rgba[d + 3] = 255;
    } else if (ihdr.colorType === 4) { const g = sample(s); rgba[d] = rgba[d + 1] = rgba[d + 2] = g; rgba[d + 3] = sample(s + 1); }
    else { rgba[d] = sample(s); rgba[d + 1] = sample(s + 1); rgba[d + 2] = sample(s + 2); rgba[d + 3] = sample(s + 3); }
  }
  return { width: ihdr.width, height: ihdr.height, rgba };
}
function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (type, data) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function normalizeMasks(masks) {
  return (masks || []).filter((m) => m && typeof m.x === 'number' && isFinite(m.x) && typeof m.y === 'number' && isFinite(m.y))
    .map((m) => ({ x: Math.floor(m.x), y: Math.floor(m.y), width: Math.ceil(m.width || 0), height: Math.ceil(m.height || 0), label: m.label || m.selector || '' }));
}
function inMask(x, y, masks) { return masks.some((m) => x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height); }
/**
 * 像素门：同尺寸校验 → 逐像素比（任一通道差 > noiseThreshold 算差异像素，
 * 默认阈值 16 抗抗锯齿/压缩噪声）→ 差异占比 > maxDiffRatio（默认 0.5%）判失败。
 * opts.masks: [{x,y,width,height}] 动态区遮罩，不计入分母。opts.diffImage:true 附差异图 PNG Buffer。
 */
function comparePngBuffers(bufA, bufB, opts) {
  const o = opts || {};
  const noise = o.noiseThreshold === undefined ? 16 : o.noiseThreshold;
  const maxRatio = o.maxDiffRatio === undefined ? 0.005 : o.maxDiffRatio;
  const masks = normalizeMasks(o.masks);
  const a = decodePng(bufA); const b = decodePng(bufB);
  if (a.width !== b.width || a.height !== b.height) {
    return { ok: false, sameSize: false, reason: 'size-mismatch',
      expected: { width: a.width, height: a.height }, actual: { width: b.width, height: b.height },
      diffRatio: null, note: '尺寸不一致不比像素：基准 ' + a.width + 'x' + a.height + ' vs 实际 ' + b.width + 'x' + b.height };
  }
  let diff = 0; let masked = 0; let maxDelta = 0; let deltaSum = 0;
  const diffRgba = o.diffImage ? Buffer.alloc(a.width * a.height * 4) : null;
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
    const i = (y * a.width + x) * 4;
    if (masks.length && inMask(x, y, masks)) {
      masked++;
      if (diffRgba) { diffRgba[i] = diffRgba[i + 1] = diffRgba[i + 2] = 128; diffRgba[i + 3] = 255; }
      continue;
    }
    let d = 0;
    for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs(a.rgba[i + c] - b.rgba[i + c]));
    maxDelta = Math.max(maxDelta, d); deltaSum += d;
    if (d > noise) {
      diff++;
      if (diffRgba) { diffRgba[i] = 255; diffRgba[i + 3] = 255; }
    } else if (diffRgba) {
      const g = Math.round((a.rgba[i] + a.rgba[i + 1] + a.rgba[i + 2]) / 3 * 0.4);
      diffRgba[i] = diffRgba[i + 1] = diffRgba[i + 2] = g; diffRgba[i + 3] = 255;
    }
  }
  const compared = a.width * a.height - masked;
  const diffRatio = compared ? diff / compared : 0;
  const ok = diffRatio <= maxRatio;
  const out = {
    ok, sameSize: true, width: a.width, height: a.height,
    totalPixels: a.width * a.height, comparedPixels: compared, maskedPixels: masked,
    diffPixels: diff, diffRatio, diffPercent: round2(diffRatio * 100),
    noiseThreshold: noise, maxDiffRatio: maxRatio, maxChannelDelta: maxDelta,
    meanMaxDelta: compared ? round2(deltaSum / compared) : 0,
    verdict: ok ? 'pass' : 'fail',
    note: ok ? '像素门通过：差异 ' + round2(diffRatio * 100) + '% ≤ ' + round2(maxRatio * 100) + '%'
      : '像素门失败：差异 ' + round2(diffRatio * 100) + '% > ' + round2(maxRatio * 100) + '%（' + diff + ' 像素）',
  };
  if (diffRgba) out.diffPng = encodePng(a.width, a.height, diffRgba);
  return out;
}
function comparePngFiles(pathA, pathB, opts) {
  return comparePngBuffers(fs.readFileSync(pathA), fs.readFileSync(pathB), opts);
}
/** 文字一致检查（蓝图 texts / OCR 结果共用）：缺字、多字、顺序都报。 */
function checkTextConsistency(expected, actual) {
  const exp = (expected || []).map(normText).filter(Boolean);
  const act = (actual || []).map(normText).filter(Boolean);
  const count = (arr) => { const m = new Map(); arr.forEach((s) => m.set(s, (m.get(s) || 0) + 1)); return m; };
  const ce = count(exp); const ca = count(act);
  const missing = []; const extra = [];
  for (const [s, n] of ce) for (let i = 0; i < n - (ca.get(s) || 0); i++) missing.push(s);
  for (const [s, n] of ca) for (let i = 0; i < n - (ce.get(s) || 0); i++) extra.push(s);
  const sameOrder = exp.length === act.length && exp.every((s, i) => s === act[i]);
  return { ok: !missing.length && !extra.length, missing, extra, sameOrder,
    expectedCount: exp.length, actualCount: act.length,
    note: !missing.length && !extra.length ? (sameOrder ? '文字一致' : '文字齐全但顺序不同') : '文字不一致：缺 ' + missing.length + ' 处、多 ' + extra.length + ' 处' };
}
/**
 * 文字一致检查接口（OCR 版）：调用方注入 ocrFn(pngPath)->Promise<string[]>，
 * 本模块不内置 OCR 引擎；没注入就如实返回 ok:null（未测），不假装查过。
 */
async function checkTextWithOcr(pngPath, expectedTexts, ocrFn) {
  if (typeof ocrFn !== 'function') return { ok: null, note: '未提供 OCR 函数，文字未测（可接本机 ASR/OCR 或蓝图 texts 对比）' };
  const actual = await ocrFn(pngPath);
  return checkTextConsistency(expectedTexts, Array.isArray(actual) ? actual : String(actual || '').split(/\n+/));
}

/* ============================ 3) 冻结时间注入 ============================ */
/**
 * 生成注入页面/Electron 渲染进程的冻结脚本（字符串，截图前 executeJavaScript）：
 * 固定 Date 与 performance.now、种子化 Math.random、暂停 CSS 动画/过渡与 WAAPI、
 * 视频暂停并定格首帧（currentTime=0）、遮罩动态区（时钟/余额/头像等选择器）。
 * opts: {fixedTime: ISO字符串|毫秒, seed, maskSelectors:[], freezeAnimations:true,
 *        videoFirstFrame:true, maskColor}
 */
function freezeTimeScript(opts) {
  const o = opts || {};
  const fixedMs = o.fixedTime === undefined ? Date.parse('2026-01-01T00:00:00+08:00')
    : typeof o.fixedTime === 'number' ? o.fixedTime : Date.parse(o.fixedTime);
  if (!isFinite(fixedMs)) throw new Error('fixedTime 解析不了：' + o.fixedTime);
  const seed = (o.seed === undefined ? 42 : o.seed) >>> 0;
  const masks = o.maskSelectors || [];
  return `(() => {
  const FIXED_MS = ${fixedMs};
  const RealDate = Date;
  class FrozenDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [FIXED_MS])); }
    static now() { return FIXED_MS; }
  }
  window.Date = FrozenDate;
  if (window.performance) { try { performance.now = () => 0; } catch (e) {} }
  let seed = ${seed} >>> 0;
  Math.random = () => { // mulberry32，同种子同序列
    seed = (seed + 0x6D2B79F5) >>> 0;
    let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  ${o.freezeAnimations === false ? '' : `
  const style = document.createElement('style');
  style.id = '__freeze_time_style';
  style.textContent = '*,*::before,*::after{animation-play-state:paused!important;'
    + 'transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}';
  document.head.appendChild(style);
  if (document.getAnimations) document.getAnimations().forEach((a) => { try { a.pause(); a.currentTime = 0; } catch (e) {} });`}
  ${o.videoFirstFrame === false ? '' : `
  document.querySelectorAll('video').forEach((v) => {
    try { v.pause(); v.currentTime = 0; v.muted = true; } catch (e) {}
  });`}
  const maskSelectors = ${JSON.stringify(masks)};
  let masked = 0;
  for (const sel of maskSelectors) {
    document.querySelectorAll(sel).forEach((el) => {
      el.style.setProperty('visibility', 'hidden', 'important');
      el.dataset.frozenMasked = '1'; masked++;
    });
  }
  window.__frozenForScreenshot = { fixedMs: FIXED_MS, seed: ${seed}, masked };
  return window.__frozenForScreenshot;
})()`;
}

/* ============================ 4) 视觉回归基准 ============================ */
const DEFAULT_VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'laptop', width: 1280, height: 800 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 },
];
/** 阈值分档：strict 品牌/首屏页，standard 默认 0.5% 门，loose 数据密集/图表页。 */
const THRESHOLD_TIERS = {
  strict: { maxDiffRatio: 0.001, noiseThreshold: 8, note: '严格档：差异>0.1% 失败' },
  standard: { maxDiffRatio: 0.005, noiseThreshold: 16, note: '标准档：差异>0.5% 失败' },
  loose: { maxDiffRatio: 0.02, noiseThreshold: 24, note: '宽松档：差异>2% 失败' },
};
function classifyDiffRatio(diffRatio, tier) {
  const t = THRESHOLD_TIERS[tier] || THRESHOLD_TIERS.standard;
  if (typeof diffRatio !== 'number' || !isFinite(diffRatio)) return { verdict: 'unknown', tier: tier || 'standard', ...t };
  return { verdict: diffRatio <= t.maxDiffRatio ? 'pass' : diffRatio <= t.maxDiffRatio * 2 ? 'warn' : 'fail', tier: tier || 'standard', ...t };
}
/**
 * 基准图目录约定：
 *   <root>/baselines/<page>/<theme>-<viewport>.png      已确认的基准（进版本库）
 *   <root>/actual/<page>/<theme>-<viewport>.png         本次截图
 *   <root>/diff/<page>/<theme>-<viewport>.diff.png      失败时的差异图
 *   <root>/blueprints/<page>/<theme>-<viewport>.json    对应蓝图
 */
function baselinePaths(root, page, theme, viewportName) {
  const base = theme + '-' + viewportName;
  return {
    baseline: path.join(root, 'baselines', page, base + '.png'),
    actual: path.join(root, 'actual', page, base + '.png'),
    diff: path.join(root, 'diff', page, base + '.diff.png'),
    blueprint: path.join(root, 'blueprints', page, base + '.json'),
  };
}
/**
 * 生成浅/深色 × 多视口回归清单。
 * opts: {root, pages:['home',...] 或 [{name,tier,maskSelectors}], themes:['light','dark'],
 *        viewports:[{name,width,height}], tier:'standard', maskSelectors:[]}
 */
function planVisualRegression(opts) {
  const o = opts || {};
  const root = o.root || 'visual-regression';
  const themes = o.themes || ['light', 'dark'];
  const viewports = o.viewports || DEFAULT_VIEWPORTS;
  const pages = (o.pages || []).map((p) => typeof p === 'string' ? { name: p } : p);
  if (!pages.length) throw new Error('planVisualRegression 需要 pages');
  const checklist = [];
  for (const page of pages) for (const theme of themes) for (const vp of viewports) {
    const tier = page.tier || o.tier || 'standard';
    if (!THRESHOLD_TIERS[tier]) throw new Error('未知阈值档：' + tier);
    checklist.push({
      id: page.name + '/' + theme + '-' + vp.name,
      page: page.name, theme, viewport: { ...vp }, tier,
      threshold: { ...THRESHOLD_TIERS[tier] },
      maskSelectors: [...(o.maskSelectors || []), ...(page.maskSelectors || [])],
      paths: baselinePaths(root, page.name, theme, vp.name),
    });
  }
  return { root, generatedAt: new Date().toISOString(), count: checklist.length, checklist };
}
/** 按清单建目录（只建目录不写基准图；基准图须人工确认后放入，防把坏图当基准）。 */
function ensureBaselineDirs(plan) {
  const dirs = new Set();
  for (const item of plan.checklist) for (const p of Object.values(item.paths)) dirs.add(path.dirname(p));
  for (const d of dirs) fs.mkdirSync(d, { recursive: true });
  return [...dirs];
}
/** 从蓝图按选择器取遮罩盒子（动态区在蓝图里的位置 → 像素门 masks）。 */
function masksFromBlueprint(bp, selectors) {
  const wanted = new Set(selectors || []);
  return (bp.elements || []).filter((e) => e.box && (wanted.has(e.selector) || wanted.has(e.key) || wanted.has('#' + e.id)))
    .map((e) => ({ ...e.box, label: e.selector || e.key }));
}
/**
 * 汇总一轮回归：results 为 {id: 像素门结果} 或 [{id,...}]。
 * 缺基准/没跑的项单列 missing，不算通过。
 */
function evaluateVisualRegression(plan, results) {
  const byId = Array.isArray(results)
    ? Object.fromEntries(results.map((r) => [r.id, r])) : (results || {});
  const items = plan.checklist.map((item) => {
    const r = byId[item.id];
    if (!r) return { id: item.id, verdict: 'missing', note: '未跑或缺基准图' };
    if (r.sameSize === false) return { id: item.id, verdict: 'fail', note: r.note || '尺寸不一致' };
    const c = classifyDiffRatio(r.diffRatio, item.tier);
    return { id: item.id, verdict: c.verdict, diffPercent: r.diffPercent, tier: item.tier,
      note: c.verdict === 'pass' ? '通过' : '差异 ' + r.diffPercent + '%（' + item.tier + ' 档门 ' + round2(c.maxDiffRatio * 100) + '%）' };
  });
  const count = (v) => items.filter((i) => i.verdict === v).length;
  return {
    total: items.length, pass: count('pass'), warn: count('warn'),
    fail: count('fail'), missing: count('missing'),
    ok: count('fail') === 0 && count('missing') === 0,
    items,
  };
}

module.exports = {
  // 蓝图
  extractBlueprintFromHtml, extractBlueprintFromScreenshotMeta, collectBlueprintScript,
  compareBlueprints, boxIoU, normColor, normText,
  // 像素门
  decodePng, encodePng, comparePngBuffers, comparePngFiles,
  checkTextConsistency, checkTextWithOcr, normalizeMasks,
  // 冻结时间
  freezeTimeScript,
  // 视觉回归
  DEFAULT_VIEWPORTS, THRESHOLD_TIERS, classifyDiffRatio,
  baselinePaths, planVisualRegression, ensureBaselineDirs,
  masksFromBlueprint, evaluateVisualRegression,
};

'use strict';
/* v7.15.1 蓝图四轴/像素门/冻结时间/视觉回归自检（不打包、不改版本号的工具落地验证） */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const vm = require('vm');
const bc = require('../src/blueprint-compare');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

const HTML = `<!doctype html><html><head><style>
:root{--brand:#0A84FF;--pad:16px}
.btn{animation:fade 300ms ease;transition:opacity 200ms}
</style></head><body>
<header id="top" data-box="0,0,1440,64" style="background:#fff;color:rgb(0,0,0)">标题栏</header>
<button class="btn primary" data-box="16,80,120,40" style="--brand:#0a84ff">开始复刻</button>
<span class="clock">12:00</span>
<script>var x="不应进文字";</script>
</body></html>`;

t('html抽蓝图:元素盒子/令牌/文字/动效', () => {
  const bp = bc.extractBlueprintFromHtml(HTML);
  const top = bp.elements.find((e) => e.id === 'top');
  assert.deepStrictEqual(top.box, { x: 0, y: 0, width: 1440, height: 64 });
  assert.strictEqual(bc.normColor(bp.tokens['--brand']), '#0a84ff');
  assert.strictEqual(bp.tokens['--pad'], '16px');
  assert.ok(bp.texts.includes('开始复刻') && !bp.texts.some((s) => s.includes('不应进文字')));
  assert.strictEqual(bp.motion.animations[0].durationMs, 300);
  assert.strictEqual(bp.motion.transitions[0].durationMs, 200);
});
t('html抽蓝图:注释/DOCTYPE不崩(真实index.html回归)', () => {
  const bp = bc.extractBlueprintFromHtml('<!DOCTYPE html><!-- 注释 <div>假标签</div> --><html><body><p>你好</p></body></html>');
  assert.ok(bp.texts.includes('你好') && !bp.elements.some((e) => e.text === '假标签'));
});
t('截图元数据规范化', () => {
  const bp = bc.extractBlueprintFromScreenshotMeta({
    width: 390, height: 844, theme: 'dark',
    boxes: [{ selector: '.btn', x: 16, y: 80, width: 120, height: 40, text: '开始复刻' }],
  });
  assert.strictEqual(bp.viewport.theme, 'dark');
  assert.deepStrictEqual(bp.elements[0].box, { x: 16, y: 80, width: 120, height: 40 });
  assert.deepStrictEqual(bp.texts, ['开始复刻']);
});
t('页内采集脚本语法有效且含盒子/令牌/动画', () => {
  const s = bc.collectBlueprintScript();
  new Function('return ' + s); // 只验语法，不执行
  assert.ok(s.includes('getBoundingClientRect') && s.includes('getAnimations') && s.includes("startsWith('--')"));
});
t('四轴打分:同蓝图满分pass', () => {
  const bp = bc.extractBlueprintFromHtml(HTML);
  const r = bc.compareBlueprints(bp, JSON.parse(JSON.stringify(bp)), { pixel: { diffRatio: 0 } });
  assert.deepStrictEqual(r.scores, { layout: 100, style: 100, pixel: 100, motion: 100 });
  assert.strictEqual(r.total, 100); assert.strictEqual(r.verdict, 'pass'); assert.strictEqual(r.diffs.length, 0);
});
t('四轴打分:挪位+改色+缺元素被抓且分数下降', () => {
  const ref = bc.extractBlueprintFromHtml(HTML);
  const act = JSON.parse(JSON.stringify(ref));
  act.elements.find((e) => e.id === 'top').box.x += 200;
  act.tokens['--brand'] = '#ff0000';
  act.elements = act.elements.filter((e) => e.selector !== 'span.clock');
  const r = bc.compareBlueprints(ref, act, { pixel: { diffRatio: 0.02 } });
  assert.ok(r.scores.layout < 100 && r.scores.style < 100 && r.scores.pixel === 20);
  assert.ok(r.diffs.some((d) => d.type === 'box-moved'));
  assert.ok(r.diffs.some((d) => d.type === 'token-diff'));
  assert.ok(r.diffs.some((d) => d.type === 'missing-element'));
  assert.ok(r.diffs.some((d) => d.type === 'diff-ratio-over-gate'));
  assert.strictEqual(r.verdict, 'fail');
});
t('四轴打分:无像素数据不打分不糊弄满分', () => {
  const bp = bc.extractBlueprintFromHtml(HTML);
  const r = bc.compareBlueprints(bp, bp);
  assert.strictEqual(r.scores.pixel, null);
  assert.ok(r.unmeasured.includes('pixel') && r.notes.join('').includes('未测'));
});
t('IoU与颜色归一', () => {
  assert.strictEqual(bc.boxIoU({ x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0, width: 10, height: 10 }), 1);
  assert.strictEqual(bc.boxIoU({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 0, width: 10, height: 10 }), 0);
  assert.strictEqual(bc.normColor('rgb(10,132,255)'), '#0a84ff');
  assert.strictEqual(bc.normColor('#fff'), '#ffffff');
});

/* ---- 像素门：用模块自带编码器造 PNG 夹具 ---- */
function solidPng(w, h, rgba, patches) {
  const px = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set(rgba, i * 4);
  for (const p of patches || []) for (let y = p.y; y < p.y + p.height; y++) for (let x = p.x; x < p.x + p.width; x++) px.set(p.rgba, (y * w + x) * 4);
  return bc.encodePng(w, h, px);
}
t('像素门:同图0差异pass,编码解码往返', () => {
  const a = solidPng(100, 100, [255, 255, 255, 255]);
  const dec = bc.decodePng(a);
  assert.strictEqual(dec.width, 100); assert.strictEqual(dec.rgba[0], 255);
  const r = bc.comparePngBuffers(a, a);
  assert.ok(r.ok && r.diffPixels === 0 && r.diffRatio === 0);
});
t('像素门:噪声阈值内不算差异', () => {
  const a = solidPng(100, 100, [100, 100, 100, 255]);
  const b = solidPng(100, 100, [110, 108, 100, 255]); // 每通道差<=16
  const r = bc.comparePngBuffers(a, b);
  assert.ok(r.ok && r.diffPixels === 0 && r.maxChannelDelta === 10);
});
t('像素门:差异>0.5%判失败,<=0.5%通过', () => {
  const a = solidPng(100, 100, [255, 255, 255, 255]);
  const small = solidPng(100, 100, [255, 255, 255, 255], [{ x: 0, y: 0, width: 5, height: 10, rgba: [0, 0, 0, 255] }]); // 50px=0.5%
  const big = solidPng(100, 100, [255, 255, 255, 255], [{ x: 0, y: 0, width: 10, height: 10, rgba: [0, 0, 0, 255] }]); // 100px=1%
  assert.ok(bc.comparePngBuffers(a, small).ok);
  const r = bc.comparePngBuffers(a, big);
  assert.ok(!r.ok && r.verdict === 'fail' && r.diffPixels === 100 && Math.abs(r.diffRatio - 0.01) < 1e-9);
});
t('像素门:尺寸不一致直接失败不硬比', () => {
  const r = bc.comparePngBuffers(solidPng(10, 10, [0, 0, 0, 255]), solidPng(10, 11, [0, 0, 0, 255]));
  assert.ok(!r.ok && r.sameSize === false && r.reason === 'size-mismatch');
});
t('像素门:遮罩动态区不计差异', () => {
  const a = solidPng(100, 100, [255, 255, 255, 255]);
  const b = solidPng(100, 100, [255, 255, 255, 255], [{ x: 80, y: 0, width: 20, height: 20, rgba: [0, 0, 0, 255] }]);
  assert.ok(!bc.comparePngBuffers(a, b).ok);
  const r = bc.comparePngBuffers(a, b, { masks: [{ x: 80, y: 0, width: 20, height: 20, label: '.clock' }] });
  assert.ok(r.ok && r.maskedPixels === 400 && r.diffPixels === 0);
});
t('像素门:差异图可生成且是PNG', () => {
  const a = solidPng(20, 20, [255, 255, 255, 255]);
  const b = solidPng(20, 20, [0, 0, 0, 255]);
  const r = bc.comparePngBuffers(a, b, { diffImage: true });
  assert.strictEqual(bc.decodePng(r.diffPng).width, 20);
});
t('文字一致:缺/多/顺序', () => {
  assert.ok(bc.checkTextConsistency(['开始', '复刻'], ['开始', '复刻']).ok);
  const r = bc.checkTextConsistency(['开始', '复刻'], ['复刻', '多余']);
  assert.ok(!r.ok && r.missing.includes('开始') && r.extra.includes('多余'));
  assert.strictEqual(bc.checkTextConsistency(['a', 'b'], ['b', 'a']).sameOrder, false);
});

/* ---- 冻结时间：在 vm 沙箱里真跑注入脚本 ---- */
t('冻结脚本:Date/random/动画/视频/遮罩真生效', () => {
  const script = bc.freezeTimeScript({ fixedTime: '2026-01-01T00:00:00+08:00', seed: 7, maskSelectors: ['.clock'] });
  new Function('return ' + script);
  const clockEl = { style: { setProperty() { this.hidden = true; } }, dataset: {} };
  const video = { pause() { this.paused = true; }, currentTime: 9 };
  const sandbox = {
    Date, Math: Object.create(Math), performance: { now: () => 12345 },
    document: {
      createElement: () => ({}), head: { appendChild() {} },
      getAnimations: () => [{ pause() { this.p = 1; }, currentTime: 5 }],
      querySelectorAll: (sel) => sel === 'video' ? [video] : sel === '.clock' ? [clockEl] : [],
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const info = vm.runInContext(script, sandbox);
  assert.strictEqual(sandbox.Date.now(), Date.parse('2026-01-01T00:00:00+08:00'));
  assert.strictEqual(new sandbox.Date().getTime(), Date.parse('2026-01-01T00:00:00+08:00'));
  assert.strictEqual(sandbox.performance.now(), 0);
  const r1 = [sandbox.Math.random(), sandbox.Math.random()];
  assert.ok(r1.every((v) => v >= 0 && v < 1) && r1[0] !== r1[1]);
  assert.ok(video.paused && video.currentTime === 0);
  assert.ok(clockEl.style.hidden && info.masked === 1);
  // 同种子重跑序列一致
  const s2 = { Date, Math: Object.create(Math), performance: {}, document: sandbox.document };
  s2.window = s2; vm.createContext(s2); vm.runInContext(script, s2);
  assert.strictEqual(s2.Math.random(), r1[0]);
});
t('冻结脚本:坏时间报错', () => assert.throws(() => bc.freezeTimeScript({ fixedTime: '不是时间' })));

/* ---- 视觉回归 ---- */
t('回归清单:浅深色×多视口全组合+目录约定', () => {
  const plan = bc.planVisualRegression({ root: '/tmp/vr', pages: ['home', { name: 'templates', tier: 'strict', maskSelectors: ['.balance'] }] });
  assert.strictEqual(plan.count, 2 * 2 * 4);
  const item = plan.checklist.find((i) => i.id === 'templates/dark-mobile');
  assert.ok(item.paths.baseline.endsWith(path.join('baselines', 'templates', 'dark-mobile.png')));
  assert.ok(item.paths.diff.endsWith('dark-mobile.diff.png'));
  assert.strictEqual(item.tier, 'strict');
  assert.deepStrictEqual(item.maskSelectors, ['.balance']);
  assert.strictEqual(item.viewport.width, 390);
});
t('阈值分档判定', () => {
  assert.strictEqual(bc.classifyDiffRatio(0.0005, 'strict').verdict, 'pass');
  assert.strictEqual(bc.classifyDiffRatio(0.003, 'standard').verdict, 'pass');
  assert.strictEqual(bc.classifyDiffRatio(0.008, 'standard').verdict, 'warn');
  assert.strictEqual(bc.classifyDiffRatio(0.03, 'standard').verdict, 'fail');
  assert.strictEqual(bc.classifyDiffRatio(null).verdict, 'unknown');
});
t('回归汇总:缺基准不算通过', () => {
  const plan = bc.planVisualRegression({ root: '/tmp/vr', pages: ['home'], themes: ['light'], viewports: [bc.DEFAULT_VIEWPORTS[0]] });
  const id = plan.checklist[0].id;
  assert.strictEqual(bc.evaluateVisualRegression(plan, {}).ok, false);
  assert.strictEqual(bc.evaluateVisualRegression(plan, {}).missing, 1);
  const good = bc.evaluateVisualRegression(plan, { [id]: { sameSize: true, diffRatio: 0.001, diffPercent: 0.1 } });
  assert.ok(good.ok && good.pass === 1);
  const bad = bc.evaluateVisualRegression(plan, { [id]: { sameSize: false, note: '尺寸不一致' } });
  assert.ok(!bad.ok && bad.fail === 1);
});
t('蓝图取遮罩盒子+建目录', () => {
  const bp = bc.extractBlueprintFromScreenshotMeta({ boxes: [{ selector: '.clock', x: 1, y: 2, width: 30, height: 10 }] });
  assert.deepStrictEqual(bc.masksFromBlueprint(bp, ['.clock']), [{ x: 1, y: 2, width: 30, height: 10, label: '.clock' }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-'));
  const plan = bc.planVisualRegression({ root: dir, pages: ['home'], themes: ['light'], viewports: [bc.DEFAULT_VIEWPORTS[3]] });
  bc.ensureBaselineDirs(plan);
  assert.ok(fs.existsSync(path.join(dir, 'baselines', 'home')));
  fs.rmSync(dir, { recursive: true, force: true });
});

(async () => {
  const noOcr = await bc.checkTextWithOcr('/x.png', ['开始'], null);
  assert.strictEqual(noOcr.ok, null); n++; console.log('ok 文字OCR接口:无引擎如实未测');
  const withOcr = await bc.checkTextWithOcr('/x.png', ['开始'], async () => ['开始']);
  assert.ok(withOcr.ok); n++; console.log('ok 文字OCR接口:注入引擎可查');
  console.log('v7151-blueprint', n, 'passed');
})().catch((e) => { console.error(e); process.exit(1); });

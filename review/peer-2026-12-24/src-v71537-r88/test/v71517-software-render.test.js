'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const g = require('../src/startup-guard');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// v7.15.19: default software render every launch, --enable-gpu opt-out only
ok(g.shouldUseSoftwareRender([]) === true, 'default software render');
ok(g.shouldUseSoftwareRender(['--disable-gpu']) === true, 'disable-gpu argv software');
ok(g.shouldUseSoftwareRender(['--enable-gpu']) === false, 'explicit enable-gpu opt-out');

const names = g.SOFTWARE_RENDER_SWITCHES.map((s) => s[0]);
for (const sw of ['disable-gpu', 'disable-gpu-compositing', 'disable-gpu-shader-disk-cache',
  'disable-gpu-sandbox', 'disable-gpu-watchdog',
  'disable-gpu-rasterization', 'disable-accelerated-2d-canvas', 'disable-accelerated-video-decode']) {
  ok(names.includes(sw), 'switch present: ' + sw);
}
const feat = g.SOFTWARE_RENDER_SWITCHES.find((s) => s[0] === 'disable-features');
ok(feat && feat[1].includes('Vulkan') && !feat[1].includes('UseSkiaRenderer'), 'disable-features Vulkan only');
ok(!names.includes('use-angle'), 'no use-angle=swiftshader (keeps GPU process, contradicts full disable)');
ok(new Set(names).size === names.length, 'no duplicate switches');

const main = fs.readFileSync(path.join(__dirname, '..', 'src/main.js'), 'utf8');
// switches injected at top: before other module requires and before APP_VERSION
const idxSwitch = main.indexOf('SOFTWARE_RENDER_SWITCHES');
const idxStore = main.indexOf("require('./store')");
ok(idxSwitch > 0 && idxStore > idxSwitch, 'switch injection before other module loads');
ok(main.includes('app.disableHardwareAcceleration()'), 'disableHardwareAcceleration called');
ok(main.includes('appendSwitch(sw, val)') || main.includes('appendSwitch(sw)'), 'appendSwitch injection');
ok((main.match(/app\.relaunch/g)||[]).length===1, 'relaunch only fallback');
ok(main.includes("slog('argv='"), 'argv logged for evidence (round24 medium)');
ok(main.includes('writeFileSync(gpuFlagFile'), 'gpu flag write guard retained');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
ok(pkg.version === '7.15.19' && main.includes("APP_VERSION = '7.15.19'"), 'version 7.15.19');
ok(pkg.devDependencies.electron === '37.10.3', 'electron stays 37.10.3 (single variable: software switches only)');
console.log('v71517-software-render: ' + n + ' assertions passed');

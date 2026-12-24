'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const g = require('../src/startup-guard');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
// round22 F1: flag exists / fallback / plain crash all degrade, never relaunch
for (const [argv, flag] of [[[], false], [[], true], [['--disable-gpu'], true], [['--gpu-fallback'], true]]) {
  ok(g.gpuCrashAction({ type: 'GPU', reason: 'crashed', exitCode: 5 }, argv, flag) === 'degrade', 'degrade ' + argv + flag);
  ok(g.shouldRelaunchForGpu({ type: 'GPU', reason: 'crashed' }, argv, flag) === false, 'never relaunch');
}
ok(g.shouldDisableGpu(['--gpu-fallback'], false), 'fallback disables gpu');
ok(g.shouldDisableGpu([], true), 'flag disables gpu');
const main = fs.readFileSync(path.join(__dirname, '..', 'src/main.js'), 'utf8');
ok((main.match(/app\.relaunch/g)||[]).length===1 && main.includes('gpuFallbackDecision'), 'relaunch only in v19 fallback branch');
ok(main.includes("gpuCrashAction(details"), 'main uses degrade action');
const guardSrc = fs.readFileSync(path.join(__dirname, '..', 'src/startup-guard.js'), 'utf8');
ok(guardSrc.includes('disable-gpu-compositing') && guardSrc.includes('disable-gpu-shader-disk-cache') && main.includes('SOFTWARE_RENDER_SWITCHES'), 'software render switches (v7.15.19 list in startup-guard, applied in main)');
ok(main.includes('loadFailRetries < 3'), 'finite load retry');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
ok(pkg.version === '7.15.19' && main.includes("APP_VERSION = '7.15.19'"), 'version 7.15.19');
ok(pkg.devDependencies.electron === '37.10.3', 'electron pinned 37.10.3 (round23 FATAL contrast, do not bump silently)');
ok(main.includes('writeFileSync(gpuFlagFile'), 'main writes gpu flag file (round22b medium-1 guard)');
ok(main.includes('shouldPromptGpuSafeModeRestart(gpuFlagExists, gpuSafeModePrompted)'), 'main prompts on first degrade');
ok(main.includes('已切换安全模式，请重启生效'), 'safe-mode restart dialog text');
ok(g.shouldPromptGpuSafeModeRestart(false, false) === true, 'first degrade prompts');
ok(g.shouldPromptGpuSafeModeRestart(false, true) === false, 'prompt only once');
ok(g.shouldPromptGpuSafeModeRestart(true, false) === false, 'flag at start: already safe mode, no prompt');
console.log('v71514-gpu-startup: ' + n + ' assertions passed');
// mock: simulate 10 consecutive GPU crashes with flag already present;
// handler logic must degrade every time and never request relaunch/exit.
let relaunches = 0, exits = 0, degrades = 0;
for (let i = 0; i < 10; i++) {
  const act = g.gpuCrashAction({ type: 'GPU', reason: 'crashed', exitCode: 5 }, [], true);
  if (act === 'degrade') degrades++;
  if (g.shouldRelaunchForGpu({ type: 'GPU', reason: 'crashed', exitCode: 5 }, [], true)) relaunches++;
}
ok(degrades === 10 && relaunches === 0 && exits === 0, 'mock 10 crashes: degrade only');
ok(g.gpuCrashAction({ type: 'GPU', reason: 'clean-exit' }, [], true) === 'ignore', 'clean exit ignored');
ok(g.gpuCrashAction({ type: 'Utility', reason: 'crashed' }, [], true) === 'ignore', 'non-GPU ignored');
console.log('v71514-gpu mock sequence passed');

'use strict';
/* 启动自愈工具：纯函数，便于单测。
   背景：v7.15.0 用户首次能开、关闭后再点没反应且无报错。
   主进程此前无单实例锁、无启动日志、关窗无条件藏托盘，
   任一环节（托盘不可见/GPU缓存损坏/设置类型损坏）都会变成“点了没反应”。 */
const fs = require('fs');
const path = require('path');

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** settings.json 合法 JSON 但类型不对（数组/字符串/null）时回落空对象，不让启动崩。
 *  __proto__/constructor/prototype 键剔除：Object.assign 合并默认值时
 *  __proto__ 会改掉 settings 对象的原型，后续字段读写全乱。 */
function sanitizeSettings(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const k of Object.keys(raw)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = raw[k];
  }
  return out;
}

/** tasks.json 只保留对象条目；坏条目丢弃并计数，绝不让 publicTask/resume 崩启动。
 *  无 id / id 非字符串 / 重复 id 的条目同样丢弃：id 是删除/启动/下载的
 *  唯一键，重复或缺失会让操作打到错的任务上（删一条连带删另一条目录）。 */
function sanitizeTasks(raw) {
  if (!Array.isArray(raw)) return { tasks: [], dropped: 0 };
  const seen = new Set();
  const tasks = [];
  for (const t of raw) {
    if (!isPlainObject(t)) continue;
    // 数字 id 归一成字符串（老数据/手改文件），缺失/空/其他类型丢弃
    const id = typeof t.id === 'string' ? t.id
      : (typeof t.id === 'number' && isFinite(t.id) ? String(t.id) : '');
    if (!id) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    tasks.push(id === t.id ? t : { ...t, id });
  }
  return { tasks, dropped: raw.length - tasks.length };
}

/** 是否应禁用硬件加速：命令行 --disable-gpu，或上次 GPU 崩溃留下的标记文件。 */
function shouldDisableGpu(argv, flagExists) {
  const a = Array.isArray(argv) ? argv : [];
  return a.includes('--disable-gpu') || a.includes('--gpu-fallback') || !!flagExists;
}

/** GPU 子进程崩溃处置（v7.15.14，round22 阻断 F1）：
 * 旧逻辑崩溃就 relaunch+exit(0)，且只认 --gpu-fallback、不认 flag 文件；
 * flag 已存在时每次普通启动都再重启一轮，RX 560 XT 老驱动上 GPU 必崩
 * 便成启动死循环、全组死。新逻辑永不因 GPU 崩溃重启/退出：写 flag，
 * 本进程带病降级（软件渲染），下次启动按 flag 禁用硬件加速。 */
function gpuCrashAction(details, argv, flagExists) {
  if (!details || details.type !== 'GPU') return 'ignore';
  if (details.reason === 'clean-exit') return 'ignore';
  return 'degrade';
}
function shouldRelaunchForGpu(details, argv, flagExists) {
  return gpuCrashAction(details, argv, flagExists) === 'relaunch';
}
/** 首启无 flag 时 GPU 崩溃：flag 本进程不生效，渲染可能仍白窗。
 * 只在第一次降级弹一次提示请重启；flag 启动时已存在说明已是安全模式，不弹。 */
function shouldPromptGpuSafeModeRestart(flagExistsAtStart, alreadyPrompted) {
  return !flagExistsAtStart && !alreadyPrompted;
}

/** v7.15.18 白屏/空转修复（承 v7.15.17 软件层兜底）（round24：Electron37 同样 FATAL，版本回退判负）：
 * 不再等 flag/崩溃才降级，每次启动默认纯软件渲染。理由：
 * 1) --disable-gpu 单独不够：Chromium 会以 SwiftShader 模式重生 GPU 进程
 *    （加载 vk_swiftshader.dll），老驱动/沙盒环境下该进程 exit5 反复崩，
 *    达阈值触发内置 FATAL「GPU process isn't usable. Goodbye.」杀全进程，
 *    应用层 child-process-gone 监听拦不住。v7.15.17 实测叠加 --disable-software-rasterizer 后 GPU 仍崩 1652 次且白屏：
 *    无软件光栅器则无像素可呈现，故 v7.15.18 移除它，保留 SwiftShader 软件光栅。
 * 2) 因此不用 --use-angle=swiftshader：它强制 SwiftShader GL、保留 GPU
 *    进程，与"彻底禁用 GPU 进程"矛盾。
 * 3) --disable-gpu-process-crash-limit 是 v7.15.17 空转元凶（取消重启上限=
 *    无限重启 1652 次），v7.15.18 移除，恢复 Chromium 有限重启+FATAL 刹车；
 *    改加 --disable-gpu-sandbox 针对 LPAC/JobObject 沙盒握手失败（exit5/0x80000003、
 *    故障模块 exe 自身、驱动更新无效均指向沙盒层而非驱动）。--disable-gpu-watchdog 关掉
 *    无响应就杀 GPU 进程的看门狗线程。
 * 4) process.env 注入不能给 Chromium 加开关（无此机制），开关只能经
 *    argv 或 app.commandLine.appendSwitch 在 app ready 前注入。
 * 代价：所有机器都走 CPU 渲染，界面动画/视频预览更吃 CPU；显式
 * --enable-gpu 启动可恢复硬件加速（健康机器逃生口）。 */
const SOFTWARE_RENDER_SWITCHES = [
  ['disable-gpu'],
  ['disable-gpu-compositing'],
  ['disable-gpu-shader-disk-cache'],
  ['disable-gpu-sandbox'],
  ['disable-gpu-watchdog'],
  ['disable-gpu-rasterization'],
  ['disable-accelerated-2d-canvas'],
  ['disable-accelerated-video-decode'],
  ['disable-features', 'Vulkan,WebGPU'],
];
function hasArg(argv, name) {
  const a = Array.isArray(argv) ? argv : [];
  return a.some((x) => x === name || (typeof x === 'string' && x.startsWith(name + '=')));
}
function shouldUseSoftwareRender(argv) {
  // --gpu-auto-fallback 优先于 --enable-gpu：回落进程即使残留 enable 参数
  // 也必须软件渲染，否则回落等于没回落、再次必崩。
  if (hasArg(argv, '--gpu-auto-fallback')) return true;
  return !hasArg(argv, '--enable-gpu');
}

/** v7.15.19 --enable-gpu 崩后自动回落判定（round34，本轮闭环）：
 * 仅显式 --enable-gpu、未回落过、且启动期（窗口未显示或启动<=30s）
 * GPU 第一次崩才 relaunch 成软件模式。默认启动永不 relaunch（v7.15.14
 * 死循环教训）；已带 --gpu-auto-fallback 永不再次 relaunch，一次封顶；
 * 稳定期（窗口已显示且>30s）崩只 degrade 写flag弹提示，不打断使用。 */
function gpuFallbackDecision(details, argv, elapsedMs, windowShown) {
  if (!details || details.type !== 'GPU' || details.reason === 'clean-exit') return 'ignore';
  if (!hasArg(argv, '--enable-gpu') || hasArg(argv, '--gpu-auto-fallback')) return 'degrade';
  const elapsed = Number(elapsedMs);
  const inStartup = !windowShown || !(elapsed > 30000);
  return inStartup ? 'relaunch-fallback' : 'degrade';
}
/** 回落 relaunch 参数：去掉 --enable-gpu（含 =value 形式），保留其它
 * 参数（如 --user-data-dir/--remote-debugging-port），追加回落标记。
 * argv[0] 是 exe（打包）/electron（开发，argv[1] 为应用路径须保留），
 * 故统一 slice(1)。 */
function buildFallbackArgs(argv) {
  const a = Array.isArray(argv) ? argv.slice(1) : [];
  const out = a.filter((x) => !(x === '--enable-gpu' || (typeof x === 'string' && x.startsWith('--enable-gpu='))));
  if (!hasArg(out, '--gpu-auto-fallback')) out.push('--gpu-auto-fallback');
  return out;
}

const STARTUP_LOG_MAX = 512 * 1024;
function appendStartupLog(userDataDir, message) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    const file = path.join(userDataDir, 'startup.log');
    /* 日志轮转：uncaughtException 反复触发时旧版无限追加，startup.log
       能涨到 GB 级把盘写满。超上限先改名 .old（只留一份）再写新文件。 */
    try {
      if (fs.statSync(file).size > STARTUP_LOG_MAX) fs.renameSync(file, file + '.old');
    } catch { /* 文件不存在/改名失败不拦写日志 */ }
    const line = '[' + new Date().toISOString() + '] ' + String(message).slice(0, 4000) + '\n';
    fs.appendFileSync(file, line, 'utf8');
    return true;
  } catch { return false; }
}

module.exports = { isPlainObject, sanitizeSettings, sanitizeTasks, shouldDisableGpu, shouldRelaunchForGpu, gpuCrashAction, shouldPromptGpuSafeModeRestart, SOFTWARE_RENDER_SWITCHES, shouldUseSoftwareRender, appendStartupLog, gpuCrashLogAction, hasArg, gpuFallbackDecision, buildFallbackArgs };

/** v7.15.18: throttle crash handling. Chromium restarts GPU internally;
 * JS cannot stop it, but logging+flag-writing on every one of 1652 crashes
 * feeds the spin. Log/write only first 3, then one summary per 100. */
function gpuCrashLogAction(count) {
  if (count <= 3) return 'log';
  if (count % 100 === 0) return 'summary';
  return 'silent';
}

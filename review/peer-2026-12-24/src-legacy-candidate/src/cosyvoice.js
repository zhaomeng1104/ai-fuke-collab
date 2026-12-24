'use strict';
/* 储备工具：CosyVoice 克隆音色配音（Apache-2.0），用途：原声里品牌词要改时，
   只用克隆音色重配品牌词短句再拼回原声（拼接由调用方做，此方案尚未实测，不声称已验证）。
   仿 sttn.js / local-asr.js 适配层模式：引擎在包内
   （cosyvoice-bin/win/python.exe + run_cosyvoice.py + 模型目录含 cosyvoice.yaml，或 cosyvoice.exe + 模型目录）
   才真合成；引擎未随包/不完整时明示不可用并返回 ok:false，不生成文件、不拿别的声音冒充克隆音色。
   当前状态：引擎未随包（cosyvoice-bin 只有 README），放法见 cosyvoice-bin/README.txt。
   克隆音色只能用本人或已授权的声音。环境变量 AI_FUKE_COSYVOICE_BIN 可指向单独下载的引擎根目录。 */
const fs = require('fs'); const path = require('path'); const os = require('os');
const { execFile } = require('child_process');

const LICENSE = 'Apache-2.0';
const NOT_BUNDLED_NOTE = 'CosyVoice 克隆配音引擎未随包（cosyvoice-bin 只有 README），克隆音色改品牌词当前不可用，未生成任何音频；'
  + '把引擎和模型放进 cosyvoice-bin/win 后重启即可用。在此之前只能保留原声，或走付费配音（改品牌词拼接方案尚未实测）';

function candidateRoots(opts) {
  opts = opts || {};
  const sub = process.platform === 'win32' ? 'win' : 'linux';
  const roots = [];
  const push = (r) => { if (r && !roots.includes(r)) roots.push(r); };
  if (opts.engineRoot) { push(path.join(opts.engineRoot, sub)); push(opts.engineRoot); }
  if (process.env.AI_FUKE_COSYVOICE_BIN) { push(path.join(process.env.AI_FUKE_COSYVOICE_BIN, sub)); push(process.env.AI_FUKE_COSYVOICE_BIN); }
  if (process.resourcesPath) {
    push(path.join(process.resourcesPath, 'cosyvoice-bin', sub));
    push(path.join(process.resourcesPath, 'app.asar.unpacked', 'cosyvoice-bin', sub));
  }
  push(path.join(__dirname, '..', 'cosyvoice-bin', sub));
  return roots;
}
function findModelDir(root) {
  // 模型目录标志：cosyvoice.yaml。常见放法 model/、pretrained_models/CosyVoice2-0.5B/、root 本身
  const dirs = [path.join(root, 'model'), root];
  const pre = path.join(root, 'pretrained_models');
  try {
    for (const n of fs.readdirSync(pre)) {
      const p = path.join(pre, n);
      try { if (fs.statSync(p).isDirectory()) dirs.push(p); } catch { /* ignore */ }
    }
  } catch { /* 无 pretrained_models */ }
  try {
    for (const n of fs.readdirSync(root)) {
      const p = path.join(root, n);
      try { if (fs.statSync(p).isDirectory()) dirs.push(p); } catch { /* ignore */ }
    }
  } catch { /* root 不存在 */ }
  for (const d of dirs) {
    if (fs.existsSync(path.join(d, 'cosyvoice.yaml'))) return d;
  }
  return null;
}
function locateCosyVoice(opts) {
  const pyName = process.platform === 'win32' ? 'python.exe' : 'python3';
  const exeName = process.platform === 'win32' ? 'cosyvoice.exe' : 'cosyvoice';
  let partial = null;
  for (const root of candidateRoots(opts)) {
    const py = path.join(root, pyName), runner = path.join(root, 'run_cosyvoice.py'), exe = path.join(root, exeName);
    const modelDir = findModelDir(root);
    if (fs.existsSync(py) && fs.existsSync(runner)) {
      if (modelDir) return { kind: 'python', exe: py, runner, modelDir, root, missing: [] };
      if (!partial) partial = { kind: 'python', exe: py, runner, modelDir: null, root, missing: ['模型目录（含 cosyvoice.yaml，如 pretrained_models/CosyVoice2-0.5B/）'] };
    } else if (fs.existsSync(exe)) {
      if (modelDir) return { kind: 'exe', exe, runner: null, modelDir, root, missing: [] };
      if (!partial) partial = { kind: 'exe', exe, runner: null, modelDir: null, root, missing: ['模型目录（含 cosyvoice.yaml，如 pretrained_models/CosyVoice2-0.5B/）'] };
    } else if (fs.existsSync(runner) && !partial) {
      partial = { kind: 'python', exe: null, runner, modelDir, root, missing: ['嵌入式 ' + pyName] };
    }
  }
  return partial;
}
function findCosyVoice(opts) {
  const loc = locateCosyVoice(opts);
  return loc && !loc.missing.length ? loc : null;
}
function statusCosyVoice(opts) {
  const loc = locateCosyVoice(opts);
  if (loc && !loc.missing.length) {
    return { available: true, engine: 'CosyVoice', license: LICENSE, bundled: true, root: loc.root, modelDir: loc.modelDir,
      note: 'CosyVoice 引擎已就位（' + loc.root + '），可克隆音色配音（只能用本人/已授权声音）' };
  }
  if (loc) {
    return { available: false, engine: null, license: LICENSE, bundled: false,
      note: 'CosyVoice 引擎不完整：缺' + loc.missing.join('、') + '，克隆配音不可用，未生成音频' };
  }
  return { available: false, engine: null, license: LICENSE, bundled: false, note: NOT_BUNDLED_NOTE };
}
/** 台词里把旧品牌词换成新品牌词。找不到直接抛错明示，绝不假装已改。 */
function replaceBrandInText(text, oldBrand, newBrand) {
  const src = String(text || '');
  if (!oldBrand) throw new Error('旧品牌词为空，无法替换');
  const count = src.split(oldBrand).length - 1;
  if (!count) throw new Error('台词里没找到品牌词「' + oldBrand + '」，未做任何替换');
  return { text: src.split(oldBrand).join(String(newBrand || '')), count };
}
function runEngine(found, args, opts) {
  const timeoutMs = (opts && opts.timeoutMs > 0) ? opts.timeoutMs : 30 * 60 * 1000;
  return new Promise((resolve, reject) => {
    const full = (found.kind === 'python' ? [found.runner] : []).concat(args);
    const env = { ...process.env, PYTHONUTF8: '1' };
    execFile(found.exe, full,
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true, cwd: found.root, env, timeout: timeoutMs, killSignal: 'SIGKILL' },
      (err, stdout, stderr) => {
        if (err) reject(new Error(err.killed
          ? 'CosyVoice 执行超时（超过 ' + Math.round(timeoutMs / 60000) + ' 分钟已强制结束）'
          : 'CosyVoice 执行失败：' + String(stderr || stdout || err.message).slice(-300)));
        else resolve({ stdout, stderr });
      });
  });
}
/**
 * 克隆音色合成一句（改品牌词时只合成含新品牌词的短句，拼回原声由调用方做）。
 * 入参 { refAudio, refText, text, outPath }；引擎缺失返回 { ok:false, available:false, note }
 * 且不生成 outPath。opts: { engineRoot }
 */
async function synthesizeClone(req, opts) {
  req = req || {}; opts = opts || {};
  const text = String(req.text || '').trim();
  if (!text) throw new Error('克隆配音文本为空');
  if (!req.refAudio || !fs.existsSync(req.refAudio)) throw new Error('克隆参考音频不存在：' + (req.refAudio || '(空)'));
  if (!req.outPath) throw new Error('克隆配音输出路径为空');
  if (path.resolve(req.refAudio) === path.resolve(req.outPath)) {
    throw new Error('克隆配音输出路径与参考音频相同，已停止以免覆盖参考音频');
  }
  // 文本走命令行参数，Windows 命令行长度有限；克隆配音本就是短句用途
  if (text.length > 2000) throw new Error('克隆配音文本过长（' + text.length + ' 字，上限 2000），请拆成短句分段合成');
  const found = findCosyVoice(opts);
  if (!found) {
    return { ok: false, available: false, engine: null, fallback: false, path: null, note: statusCosyVoice(opts).note };
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-cosyvoice-'));
  const tmpWav = path.join(work, 'out.wav');
  try {
    // runner 契约见 cosyvoice-bin/README.txt：参考音频+参考文本+目标文本 -> wav
    await runEngine(found, ['--model-dir', found.modelDir, '--ref-audio', req.refAudio,
      '--ref-text', String(req.refText || ''), '--text', text, '--output', tmpWav], opts);
    if (!fs.existsSync(tmpWav) || !fs.statSync(tmpWav).size) {
      throw new Error('CosyVoice 无输出音频，未生成配音');
    }
    fs.mkdirSync(path.dirname(path.resolve(req.outPath)), { recursive: true });
    fs.copyFileSync(tmpWav, req.outPath);
    return { ok: true, available: true, engine: 'CosyVoice', fallback: false, path: req.outPath,
      note: '真 CosyVoice 克隆音色合成完成；拼回原声的接缝效果需人工听检（该方案尚未实测）' };
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
module.exports = { findCosyVoice, statusCosyVoice, synthesizeClone, tryCosyVoice: synthesizeClone, replaceBrandInText, LICENSE, NOT_BUNDLED_NOTE };

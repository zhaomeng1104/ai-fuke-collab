'use strict';
/* 本地反推转写：SenseVoiceSmall int8 + sherpa-onnx-offline，CPU 免费不用 key。
   引擎/模型不在包内（asr-bin/win + asr-bin/model.int8.onnx + tokens.txt）时返回 null，
   调用方回落 zzai 付费转写并明示费用，不假装本地。模型约228MB，首次随包或单独下载。 */
const fs = require('fs'); const path = require('path'); const { execFile } = require('child_process');

function findLocalAsr() {
  const sub = process.platform === 'win32' ? 'win' : 'linux';
  const exeName = process.platform === 'win32' ? 'sherpa-onnx-offline.exe' : 'sherpa-onnx-offline';
  const roots = [];
  if (process.resourcesPath) { roots.push(path.join(process.resourcesPath, 'asr-bin')); roots.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'asr-bin')); }
  roots.push(path.join(__dirname, '..', 'asr-bin'));
  for (const root of roots) {
    const exe = path.join(root, sub, exeName), model = path.join(root, 'model.int8.onnx'), tokens = path.join(root, 'tokens.txt');
    if (fs.existsSync(exe) && fs.existsSync(model) && fs.existsSync(tokens)) return { exe, model, tokens };
  }
  return null;
}
function parseSherpaOutput(stdout) {
  // sherpa-onnx-offline 每行 JSON 或纯文本，取 text 字段拼接。
  // 有 JSON 结果时忽略非 JSON 行（日志/横幅混进 stdout 会污染台词）；
  // 完全没有 JSON 时才把纯文本行当结果。
  const jsonTexts = [], plain = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const s = line.trim(); if (!s) continue;
    try { const j = JSON.parse(s); if (j.text) jsonTexts.push(j.text); }
    catch { if (!s.startsWith('{')) plain.push(s); }
  }
  const texts = jsonTexts.length ? jsonTexts : plain;
  return texts.join('').replace(/<\|[^|]*\|>/g, '').trim();
}
async function transcribeLocal(wavPath, opts) {
  const found = findLocalAsr();
  if (!found) return null;
  if (!wavPath || !fs.existsSync(wavPath)) throw new Error('本地转写音频不存在：' + (wavPath || '(空)'));
  const timeoutMs = (opts && opts.timeoutMs > 0) ? opts.timeoutMs : 30 * 60 * 1000;
  const stdout = await new Promise((resolve, reject) => {
    execFile(found.exe, ['--sense-voice-model=' + found.model, '--tokens=' + found.tokens,
      '--sense-voice-use-itn=true', '--num-threads=4', wavPath],
      { maxBuffer: 32 * 1024 * 1024, windowsHide: true, timeout: timeoutMs, killSignal: 'SIGKILL' }, (err, out, stderr) => {
        if (err) reject(new Error(err.killed
          ? '本地转写超时（超过 ' + Math.round(timeoutMs / 60000) + ' 分钟已强制结束）'
          : '本地转写失败：' + String(stderr || err.message).slice(-200)));
        else resolve(out);
      });
  });
  const lines = parseSherpaOutput(stdout);
  return { lines, model: 'SenseVoiceSmall本地', costYuan: 0 };
}
module.exports = { findLocalAsr, parseSherpaOutput, transcribeLocal };

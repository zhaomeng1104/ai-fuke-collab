/**
 * AI 批量复刻 — 视频反推 ASR 转写测试（F-02）
 * 用法：node test/asr.test.js
 * 不用真实 key、不登录、不付费、不调真实接口：global.fetch 全部 mock，
 * 只验证：转写请求体组装（模型/语言/文件字段）、原站对白格式拼装、
 * 语言映射、失败与空结果处理、本地抽音频。失败时进程退出码非 0。
 * 真实接口行为见 MODEL_PORTS.md §9（2026-12-09 真 key 实测）。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

let pass = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
async function okAsync(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}

/* ---------- mock fetch ---------- */
const calls = [];
function jsonResp(status, data) {
  return {
    ok: status >= 200 && status < 300, status, statusText: status === 200 ? 'OK' : 'Error',
    text: async () => JSON.stringify(data),
  };
}
const MAI_OK = {
  text: '妈，这家店再给我买一条。这件穿着可舒服了。',
  language: 'zh', duration: 11.9,
  segments: [
    { id: 0, start: 0, end: 5.4, text: '妈，这家店再给我买一条。' },
    { id: 1, start: 6.1, end: 11.9, text: '这件穿着可舒服了。' },
  ],
  usage: { seconds: 12 },
};
global.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const key = (init.method || 'GET').toUpperCase() + ' ' + u.pathname;
  calls.push({ key, headers: init.headers || {}, body: init.body });
  if (key === 'POST /v1/audio/transcriptions') return jsonResp(200, MAI_OK);
  return jsonResp(404, { message: 'not found' });
};

const zzai = require('../src/zzai');
const media = require('../src/media');

(async () => {
  ok('ASR 模型是 mai-transcribe-2.5（whisper-1 实测幻觉，不用）', () => {
    assert.strictEqual(zzai.ASR_MODEL, 'mai-transcribe-2.5');
  });

  ok('语言映射：普通话/粤语→zh，英语→en，不认识的→空（自动识别）', () => {
    assert.strictEqual(zzai.asrLangCode('普通话'), 'zh');
    assert.strictEqual(zzai.asrLangCode('粤语'), 'zh');
    assert.strictEqual(zzai.asrLangCode('东北话'), 'zh');
    assert.strictEqual(zzai.asrLangCode('英语'), 'en');
    assert.strictEqual(zzai.asrLangCode('日语'), 'ja');
    assert.strictEqual(zzai.asrLangCode('不存在的语言'), '');
    assert.strictEqual(zzai.asrLangCode(''), '');
  });

  ok('formatAsrLines：多段拼成原站格式 MM:SS"台词"', () => {
    const r = zzai.formatAsrLines(MAI_OK);
    assert.strictEqual(r.lines, '00:00"妈，这家店再给我买一条。"\n00:06"这件穿着可舒服了。"');
    assert.strictEqual(r.billedSeconds, 12);
  });

  ok('formatAsrLines：无 segments 时回退顶层 text，时间轴 00:00', () => {
    const r = zzai.formatAsrLines({ text: '只有一句话。', usage: { seconds: 6 } });
    assert.strictEqual(r.lines, '00:00"只有一句话。"');
    assert.strictEqual(r.billedSeconds, 6);
  });

  ok('formatAsrLines：空转写（只有音乐）返回空行，不编台词', () => {
    const r = zzai.formatAsrLines({ text: '', segments: [{ id: 0, start: 0, end: 15.07, text: '' }], usage: { seconds: 16 } });
    assert.strictEqual(r.lines, '');
    assert.strictEqual(r.billedSeconds, 16);
  });

  ok('formatAsrLines：分段空白、首尾空格被清理，不留空行', () => {
    const r = zzai.formatAsrLines({ segments: [
      { start: 0, end: 2, text: '  第一句  ' },
      { start: 2, end: 4, text: '   ' },
      { start: 65, end: 70, text: '一分钟后的台词' },
    ] });
    assert.strictEqual(r.lines, '00:00"第一句"\n01:05"一分钟后的台词"');
  });

  await okAsync('transcribeAudio：multipart 带 model/language/file 字段，返回 lines + 计费秒', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-test-'));
    const wav = path.join(dir, 'a.wav');
    fs.writeFileSync(wav, Buffer.alloc(16000 * 2)); // 1 秒静音假音频，只测组装
    const before = calls.length;
    const r = await zzai.transcribeAudio('https://www.zzai.app', 'sk-testkey1234567890', wav, '普通话');
    assert.strictEqual(calls.length, before + 1);
    const c = calls[calls.length - 1];
    assert.strictEqual(c.key, 'POST /v1/audio/transcriptions');
    assert.strictEqual(c.headers.Authorization, 'Bearer sk-testkey1234567890');
    const body = Buffer.isBuffer(c.body) ? c.body.toString('latin1') : String(c.body);
    assert.ok(body.includes('name="model"'), '缺 model 字段');
    assert.ok(body.includes('mai-transcribe-2.5'), '模型名不对');
    assert.ok(body.includes('name="language"'), '缺 language 字段');
    assert.ok(body.includes('name="response_format"'), '缺 response_format 字段');
    assert.ok(body.includes('verbose_json'), 'response_format 不是 verbose_json');
    assert.ok(body.includes('name="file"'), '缺 file 字段');
    assert.ok(!body.includes('sk-testkey1234567890'), '请求体里泄露了 key');
    assert.strictEqual(r.lines, '00:00"妈，这家店再给我买一条。"\n00:06"这件穿着可舒服了。"');
    assert.strictEqual(r.billedSeconds, 12);
    assert.strictEqual(r.model, 'mai-transcribe-2.5');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await okAsync('transcribeAudio：无 key 时直接报错，不发请求', async () => {
    const before = calls.length;
    await assert.rejects(zzai.transcribeAudio('https://www.zzai.app', '', '/tmp/nope.wav', '中文'), /需要先登录/);
    assert.strictEqual(calls.length, before);
  });

  await okAsync('transcribeAudio：接口 400 时抛错，错误里不带 key', async () => {
    const realFetch = global.fetch;
    global.fetch = async () => jsonResp(400, { message: 'invalid file' });
    try {
      await assert.rejects(
        zzai.transcribeAudio('https://www.zzai.app', 'sk-testkey1234567890', __filename, '中文'),
        (e) => /HTTP 400/.test(e.message) && !e.message.includes('sk-testkey'),
      );
    } finally { global.fetch = realFetch; }
  });

  await okAsync('extractAudio：本地 ffmpeg 从视频抽出 16k 单声道 wav', async () => {
    const src = path.join(__dirname, '..', 'realkey-tests', 'p1-minimax.mp4');
    if (!fs.existsSync(src)) { console.log('SKIP  extractAudio：无实测视频文件'); return; }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asr-ext-'));
    const out = path.join(dir, 'a.wav');
    await media.extractAudio(src, out);
    const st = fs.statSync(out);
    assert.ok(st.size > 1000, '抽出的 wav 太小：' + st.size);
    const info = await media.probeVideo(src);
    assert.ok(info.hasAudio, '测试视频应有音轨');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  console.log('\n共 ' + pass + ' 项通过');
})();

// v7.15.29 漫小白 media[] 只传 {role,url}：多传 type 上游 HTTP400
// Expected a media role and URL（2026-12-19 网关真机实证，2026-12-23 模板 Kling 复现）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const mx = require('../src/manxiaobai');

const kling = mx.buildBody({ modelKey: 'manxiaobai-kling', prompt: 'p', seconds: 15, imageUrls: ['https://x/a.jpg', 'https://x/b.jpg'], videoUrls: ['https://x/v.mp4'], audioUrls: ['https://x/a.mp3'] });
assert.strictEqual(kling.model, 'kling-v4.0-flash');
assert.strictEqual(kling.duration, 11);
assert.deepStrictEqual(kling.media, [
  { role: 'reference_image', url: 'https://x/a.jpg' },
  { role: 'reference_image', url: 'https://x/b.jpg' },
]);
assert.ok(kling.media.every((m) => !('type' in m)), 'media 禁止带 type 字段');

const mini = mx.buildBody({ modelKey: 'manxiaobai-mini', prompt: 'p', seconds: 15, imageUrls: ['https://x/i.jpg'], videoUrls: ['https://x/v.mp4'], audioUrls: ['https://x/a.mp3'] });
assert.deepStrictEqual(mini.media, [
  { role: 'reference_video', url: 'https://x/v.mp4' },
  { role: 'reference_image', url: 'https://x/i.jpg' },
  { role: 'reference_audio', url: 'https://x/a.mp3' },
]);

// 回执验参考仍能按 role 计数（无 type 不影响）
const v = mx.verifyReceipt(mini, { media: mini.media });
assert.strictEqual(v.verified, true, v.note);

assert.strictEqual(JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version, '7.15.35');
console.log('v71529 manxiaobai media ok');

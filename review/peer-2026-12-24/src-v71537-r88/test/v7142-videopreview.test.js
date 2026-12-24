'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');

// fileUrl 逐段编码：中文/空格/#/% 不截断成片路径
const m = app.match(/function fileUrl\(p\) \{[\s\S]*?\n  \}/);
assert(m, 'fileUrl found');
const fileUrl = eval('(' + m[0].replace('function fileUrl', 'function') + ')');
assert.strictEqual(
  fileUrl('C:\\Users\\美男子\\Videos\\AI批量复刻-成片\\夏威夷果 #1 100%_abc123.mp4'),
  'file:///C:/Users/%E7%BE%8E%E7%94%B7%E5%AD%90/Videos/AI%E6%89%B9%E9%87%8F%E5%A4%8D%E5%88%BB-%E6%88%90%E7%89%87/%E5%A4%8F%E5%A8%81%E5%A4%B7%E6%9E%9C%20%231%20100%25_abc123.mp4'
);
assert(!app.includes('encodeURI(fileUrl('), 'no double encode');

// 视频管理卡：懒加载自动播放，不再 preload=metadata 黑屏
assert(app.includes('class="vm-thumb-video"'), 'vm lazy video class');
assert(app.includes("querySelectorAll('video.task-thumb-video, video.vm-thumb-video')"), 'observer covers vm');
assert(!app.includes('data-vm-play="\' + esc(t.id) + \'" src='), 'vm no direct src metadata');
console.log('v7142 videopreview ok');

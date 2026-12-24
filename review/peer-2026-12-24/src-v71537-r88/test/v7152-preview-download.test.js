'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');

// 主进程：publicTask 带 outputExists；重启认领 waiting/failed+本机成片
// （outputPath 在或输出目录 *_<id后6位>.mp4）-> done，见 v7154 测试
assert(main.includes('c.outputExists'), 'publicTask outputExists');
assert(main.includes('本机成片认领'), 'resume local-final adopt');
assert(main.includes("if (!['waiting', 'failed'].includes(t.status)) continue;"), 'adopt guard');

// 抽 vmCardHtml 真跑（桩掉依赖）
const m = app.match(/function vmCardHtml\(t\) \{[\s\S]*?\n  \}\n  \/\* 视频管理页画质提升/);
assert(m, 'vmCardHtml found');
const esc = (s) => String(s ?? '').replace(/[&<>\"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fileUrl = (p) => 'file:///' + String(p).replace(/\\/g, '/');
const taskDur = () => 15;
const fmtDateTime = () => '2026-12-19 01:36';
const selected = {};
const svgSpeakerMuted = '';
const vmCardHtml = eval('(' + m[0].replace(/\n  \/\* 视频管理页画质提升$/, '').replace('function vmCardHtml', 'function') + ')');
const base = { id: 't1', kind: 'r11', model: '沧元 Muse Video 2.0 30秒直出主力', ratio: '9:16', createdAt: 1, genMode: 'serial' };

// 原站完成卡口径（2026-12-19 修）：成片文件在本机就不看 status，
// waiting/running/failed/done 一律预览 + 下载蓝实心/画质提升绿描边/删除红描边，
// 不显示拉取成片/开始生成/说明文字（旧版 waiting+成片黑屏+拉取+无下载）
let html;
for (const st of ['waiting', 'running', 'failed', 'done']) {
  html = vmCardHtml({ ...base, status: st, hasRemoteTask: true, failReason: 'x', outputPath: 'F:\\aifuke\\out.mp4', outputExists: true });
  assert(html.includes('vm-thumb-video'), st + '+output preview');
  assert(html.includes('class="btn small primary" type="button" data-task-download="t1">下载</button>'), st + '+output blue download');
  assert(html.includes('class="btn small btn-green-line" type="button" data-task-enhance="t1">画质提升</button>'), st + '+output green enhance');
  assert(html.includes('class="btn small btn-red-line" type="button" data-task-del="t1">删除</button>'), st + '+output red delete');
  assert(!html.includes('data-task-start') && !html.includes('data-task-retry'), st + '+output no start/retry');
  assert(!html.includes('拉取成片') && !html.includes('开始生成') && !html.includes('data-vm-note'), st + '+output no pull/start/note');
  assert(html.includes('15s') && html.includes('9:16') && html.includes('2026-12-19'), st + '+output meta 15s/9:16/date');
  assert((html.match(/<button/g) || []).length === 4, st + '+output only mute+3 buttons'); // 静音 + 三按钮
}

// done + 成片在 -> 下载+预览（原行为不退化）
html = vmCardHtml({ ...base, status: 'done', outputPath: 'F:\\aifuke\\out.mp4', outputExists: true });
assert(html.includes('data-task-download="t1"') && html.includes('vm-thumb-video'), 'done ok');

// 成片路径在但文件丢了 -> 不留黑屏、不给假下载，明示找不到了
html = vmCardHtml({ ...base, status: 'done', outputPath: 'F:\\aifuke\\out.mp4', outputExists: false });
assert(!html.includes('vm-thumb-video'), 'missing file no black video');
assert(!html.includes('data-task-download'), 'missing file no fake download');
assert(html.includes('成片文件找不到了'), 'missing file note');

// 生成中无成片 -> 蓝绿占位，仅删除
html = vmCardHtml({ ...base, status: 'running', outputPath: '', outputExists: false });
assert(html.includes('vm-gen-ph') && html.includes('生成中...'), 'running placeholder');
assert(!html.includes('data-task-download') && !html.includes('data-task-enhance') && !html.includes('data-task-start'), 'running only delete');
assert(html.includes('btn-red-line') && html.includes('data-task-del="t1"'), 'running red delete');

// 等待无成片 -> 才拉取/开始，无下载
html = vmCardHtml({ ...base, status: 'waiting', hasRemoteTask: true, outputPath: '', outputExists: false });
assert(html.includes('data-task-start="t1"') && html.includes('拉取成片') && !html.includes('data-task-download'), 'waiting no output pull');
html = vmCardHtml({ ...base, status: 'waiting', hasRemoteTask: false, outputPath: '', outputExists: false });
assert(html.includes('data-task-start="t1"') && html.includes('开始生成') && !html.includes('data-task-download'), 'waiting no output start');

// 失败无成片 -> 失败说明 + 拉取/重试，无下载
html = vmCardHtml({ ...base, status: 'failed', hasRemoteTask: true, failReason: 'boom', outputPath: '', outputExists: false });
assert(html.includes('生成失败：boom') && html.includes('data-task-retry="t1"') && !html.includes('data-task-download'), 'failed no output retry');

// 各页任务列表卡同口径：waiting+成片预览+三按钮，无开始
const m2 = app.match(/function taskItemHtml\(t\) \{[\s\S]*?\n  \}\n  \/\* 完成态缩略图懒加载/);
assert(m2, 'taskItemHtml found');
const fmtDur = (d) => d + 's';
const statusLabel = (x) => x;
const taskItemHtml = eval('(' + m2[0].replace(/\n  \/\* 完成态缩略图懒加载$/, '').replace('function taskItemHtml', 'function') + ')');
html = taskItemHtml({ ...base, name: '劳保鞋', status: 'waiting', hasRemoteTask: true, outputPath: 'F:\\aifuke\\out.mp4', outputExists: true });
assert(html.includes('task-thumb-video') && html.includes('data-task-download="t1"'), 'task waiting+output preview+download');
assert(!html.includes('data-task-start') && !html.includes('拉取成片') && !html.includes('开始生成'), 'task waiting+output no start');
html = taskItemHtml({ ...base, name: '劳保鞋', status: 'waiting', hasRemoteTask: true, outputPath: '', outputExists: false });
assert(html.includes('data-task-start="t1"') && html.includes('拉取成片'), 'task waiting no output pull');

// 样式：vm 三按钮蓝实心/绿描边/红描边等高
const css = fs.readFileSync(path.join(__dirname, '../src/renderer/styles.css'), 'utf8');
assert(css.includes('.vm-actions .btn.primary{background:var(--blue)'), 'css blue download');
assert(css.includes('.vm-actions .btn-green-line{border-color:var(--green)'), 'css green enhance');
assert(css.includes('.vm-actions .btn-red-line{border-color:var(--red)'), 'css red delete');
assert(app.includes('observeThumbVideos(grid)'), 'renderVm observes previews');

// 预览失败兜底 + 自动播放被拦定格首帧
assert(app.includes('预览加载失败'), 'preview error fallback');
assert(app.includes('v.currentTime = 0.1'), 'first frame paint');
console.log('v7152 preview-download ok');

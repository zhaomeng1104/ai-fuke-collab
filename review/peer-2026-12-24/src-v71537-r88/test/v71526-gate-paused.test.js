const fs=require('fs'),assert=require('assert');
const app=fs.readFileSync('src/renderer/app.js','utf8');
const pipe=fs.readFileSync('src/pipeline.js','utf8');
assert(app.includes('function isGatePaused'));
assert(app.includes('重试继续剩余段')&&app.includes('停下换线'));
assert((app.match(/gatePausedActions\(t\)/g)||[]).length>=2,'两处卡片都用暂停按钮组');
assert(!app.includes('整条未完成，暂不可下载')); assert(app.includes('未完成不显示下载')) ;
assert(app.includes("data-task-stop-line"));
/* 续段不重提已完成段：pendingIdx 只含未完成段 */
assert(pipe.includes('const pendingIdx = segments.map((_, i) => i).filter((i) => !doneSeg(i))'));
assert.strictEqual(JSON.parse(fs.readFileSync('package.json','utf8')).version,'7.15.35');
console.log('v71526 gate-paused ok');

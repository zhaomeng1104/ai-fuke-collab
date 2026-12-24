const assert=require('assert'),fs=require('fs'),path=require('path');
const app=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
const upd=require('../src/updater.js');
assert.strictEqual(upd.GITEE_OWNER,'handsome-yout'); assert.strictEqual(upd.GITEE_REPO,'handsome-man');
assert.strictEqual((app.match(/var hasOutput = !isGatePaused\(t\)/g)||[]).length,2,'暂停优先两处');
// 暂停动作顺序在 hasOutput 之前（两处）
for(const m of app.matchAll(/if \(isGatePaused\(t\)\) \{\s*actions = gatePausedActions/g)) assert.ok(m);
assert.strictEqual((app.match(/actions = gatePausedActions/g)||[]).length,2);
// 等待卡删除：任务卡+vm
assert.ok(app.includes("等待卡保留删除")); assert.ok(app.includes("t.status === 'waiting'; /* 等待坏卡也能删 */"));
assert.ok(app.includes("等待/失败保留删除"));
// 停下换线不删卡、文案明示删卡连段文件
assert.ok(app.includes('卡片未删')); assert.ok(app.includes('点「删除」会连段文件一起删'));
const stop=app.slice(app.indexOf('data-task-stop-line'),app.indexOf('data-task-ack-unknown'));
assert.ok(!stop.includes('deleteTasks'),'停下换线不得删卡');
console.log('v71526-final ok');

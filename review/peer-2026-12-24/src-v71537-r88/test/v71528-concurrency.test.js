// v7.15.29 任务级并发：默认20条、1-30可调记住、超限自动排队、去拦截
const assert = require('assert');
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
const store = fs.readFileSync(path.join(root, 'src/store.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
assert(!main.includes('已有其他线路'), '拦截提示已去掉');
assert(store.includes('taskConcurrency: 20'), '默认20条');
assert(store.includes('Math.min(30, Math.max(1, tc)) : 20'), '范围1-30');
assert(main.includes("ipcMain.handle('set-task-concurrency'"), '设置IPC');
assert(main.includes('drainTaskQueue()'), '排队自动启动');
assert(main.includes('enqueueTask(id)'), '超限入队');
assert(main.includes('runningTasks.size >= taskConcurrencyLimit()'), '按上限拦截入队而非报错');
assert(html.includes('taskConcurrencyInput') && html.includes('默认 20'), '设置UI');
assert(app.includes('setTaskConcurrency'), 'UI保存');
assert.strictEqual(require(path.join(root, 'package.json')).version, '7.15.35');
// 队列逻辑模拟：上限2，4任务，完成自动放行
let limit = 2; const running = new Set(); const queue = []; const started = [];
function drain(){ while(queue.length && running.size<limit){ const id=queue.shift(); running.add(id); started.push(id);} }
function start(id){ if(running.size>=limit){ queue.push(id); return 'queued'; } running.add(id); started.push(id); return 'started'; }
assert.strictEqual(start('a'),'started'); assert.strictEqual(start('b'),'started');
assert.strictEqual(start('c'),'queued'); assert.strictEqual(start('d'),'queued');
running.delete('a'); drain(); assert.deepStrictEqual(started,['a','b','c']);
running.delete('b'); drain(); assert.deepStrictEqual(started,['a','b','c','d']);
console.log('v71528-concurrency OK');

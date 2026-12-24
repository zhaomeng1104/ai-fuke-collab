/** v7.15.6 主进程/IPC/存储/更新审计专项：
 * 路径穿越、更新校验、密钥加密落盘、余额超时、状态机守卫、窗口守卫。
 * 纯本地 mock，不发真实请求、不付费、不含任何真实密钥。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const updater = require('../src/updater');
const ab = require('../src/account-balance');
const bo = require('../src/backoff');
const js = require('../src/job-state');
const sg = require('../src/startup-guard');
const { Store } = require('../src/store');

let pass = 0;
async function ok(name, fn) {
  try { await fn(); pass++; console.log('PASS  ' + name); }
  catch (e) { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
}
function tmpDir(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), tag)); }
const fakeCipher = {
  encrypt: (s) => Buffer.from('X' + s, 'utf8').toString('base64'),
  decrypt: (b) => Buffer.from(b, 'base64').toString('utf8').slice(1),
};

(async () => {
  await ok('updater 版本比较：预发布后缀/四段/非法', () => {
    assert.ok(updater.cmpVer('7.16.0-beta', '7.15.5') > 0);
    assert.ok(updater.cmpVer('7.15.5.1', '7.15.5') > 0);
    assert.strictEqual(updater.cmpVer('v7.15.5', '7.15.5'), 0);
    assert.ok(updater.cmpVer('7.15.4', '7.15.5') < 0); // 降级不算更新
    assert.ok(!updater.isValidVersion('abc'));
    assert.ok(updater.isValidVersion('7.16.0'));
  });

  await ok('updater 下载拒绝：http / 无SHA / 穿越名 / 非安装包', async () => {
    const dir = tmpDir('upd-');
    const sha = crypto.createHash('sha256').update('x').digest('hex');
    await assert.rejects(() => updater.downloadAsset({ name: 'a.exe', url: 'http://example.com/a.exe', sha256: sha }, dir), /https/);
    await assert.rejects(() => updater.downloadAsset({ name: 'a.exe', url: 'https://example.com/a.exe' }, dir), /SHA256/);
    // 穿越名只取 basename 落在 destDir 内：用真 mock 验证落点
    const body = Buffer.from('MZ-fake');
    const goodSha = crypto.createHash('sha256').update(body).digest('hex');
    const dest = await updater.downloadAsset(
      { name: '../../evil.exe', url: 'https://example.com/evil.exe', sha256: goodSha, size: body.length },
      dir,
      { fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => body }) }
    );
    assert.strictEqual(path.dirname(dest), dir);
    assert.strictEqual(path.basename(dest), 'evil.exe');
    await assert.rejects(() => updater.downloadAsset({ name: 'a.bat', url: 'https://example.com/a.bat', sha256: sha }, dir), /文件名不合法/);
  });

  await ok('updater 下载校验：SHA 不符/大小不符丢弃且不留文件', async () => {
    const dir = tmpDir('upd2-');
    const body = Buffer.from('real-bytes');
    const wrongSha = crypto.createHash('sha256').update('other').digest('hex');
    await assert.rejects(() => updater.downloadAsset(
      { name: 'setup.exe', url: 'https://example.com/setup.exe', sha256: wrongSha },
      dir, { fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => body }) }
    ), /校验失败/);
    assert.ok(!fs.existsSync(path.join(dir, 'setup.exe')));
    const goodSha = crypto.createHash('sha256').update(body).digest('hex');
    await assert.rejects(() => updater.downloadAsset(
      { name: 'setup.exe', url: 'https://example.com/setup.exe', sha256: goodSha, size: 999 },
      dir, { fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => body }) }
    ), /大小与清单不一致/);
    assert.ok(!fs.existsSync(path.join(dir, 'setup.exe')));
    assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp')), []);
  });

  await ok('updater 中文/#/%/空格路径与文件名可落盘', async () => {
    const dir = path.join(tmpDir('upd3-'), '中文 目录#1%2');
    const body = Buffer.from('pkg');
    const sha = crypto.createHash('sha256').update(body).digest('hex');
    const dest = await updater.downloadAsset(
      { name: 'AI批量复刻 7.16 安装包.exe', url: 'https://example.com/x.exe', sha256: sha },
      dir, { fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => body }) }
    );
    assert.ok(fs.existsSync(dest));
  });

  await ok('checkUpdate：GitHub digest 映射 + browser_download_url 优先 + http 清单拒绝', async () => {
    const origFetch = global.fetch;
    global.fetch = async () => ({
      ok: true, status: 200,
      json: async () => ({
        tag_name: 'v7.16.0',
        assets: [{ name: 'setup.exe', url: 'https://api.github.com/x', browser_download_url: 'https://github.com/x/setup.exe', digest: 'sha256:' + 'a'.repeat(64), size: 123 }],
      }),
    });
    try {
      const r = await updater.checkUpdate('7.15.5');
      assert.strictEqual(r.hasUpdate, true);
      assert.strictEqual(r.assets[0].url, 'https://github.com/x/setup.exe');
      assert.strictEqual(r.assets[0].sha256, 'a'.repeat(64));
      const bad = await updater.checkUpdate('7.15.5', { manifestUrl: 'http://example.com/manifest.json' });
      // http 清单被拒后回落 GitHub（mock 仍返回新版），source 不是 http 地址
      assert.ok(!String(bad.source || '').startsWith('http://'));
    } finally { global.fetch = origFetch; }
  });

  await ok('store safeStorage：密文落盘、重开读回、.bak 无明文', () => {
    const dir = tmpDir('store-enc-');
    const st = new Store(dir, path.join(dir, 'out'), { secretCipher: fakeCipher });
    assert.strictEqual(st.secretStorage, 'safeStorage');
    st.apiKey = 'sk-FAKEFAKEFAKE1';
    st.setAccountAccess('zzai', 'token-fake-123456', '42');
    const onDisk = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8');
    assert.ok(!onDisk.includes('sk-FAKE'), 'settings.json 不应有明文 key');
    assert.ok(!onDisk.includes('token-fake'), 'settings.json 不应有明文令牌');
    assert.ok(onDisk.includes('enc:v1:'));
    const bak = path.join(dir, 'settings.json.bak');
    if (fs.existsSync(bak)) assert.ok(!fs.readFileSync(bak, 'utf8').includes('sk-FAKE'), '.bak 不应有明文');
    const st2 = new Store(dir, path.join(dir, 'out'), { secretCipher: fakeCipher });
    assert.strictEqual(st2.apiKey, 'sk-FAKEFAKEFAKE1');
    assert.strictEqual(st2.getAccountAccess('zzai').token, 'token-fake-123456');
    if (process.platform !== 'win32') {
      assert.strictEqual(fs.statSync(path.join(dir, 'settings.json')).mode & 0o777, 0o600);
    }
  });

  await ok('store 明文迁移：旧明文 settings 加密重写且 .bak 不留明文', () => {
    const dir = tmpDir('store-mig-');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ apiKey: 'sk-OLDPLAIN12345' }));
    fs.writeFileSync(path.join(dir, 'settings.json.bak'), JSON.stringify({ apiKey: 'sk-OLDPLAIN12345' }));
    const st = new Store(dir, path.join(dir, 'out'), { secretCipher: fakeCipher });
    assert.strictEqual(st.apiKey, 'sk-OLDPLAIN12345');
    assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('sk-OLDPLAIN'));
    assert.ok(!fs.readFileSync(path.join(dir, 'settings.json.bak'), 'utf8').includes('sk-OLDPLAIN'));
  });

  await ok('store 解不开的密文：不用作 key、原文保留回写', () => {
    const dir = tmpDir('store-bad-');
    const badCipher = { encrypt: fakeCipher.encrypt, decrypt: () => { throw new Error('dpapi fail'); } };
    const st = new Store(dir, path.join(dir, 'out'), { secretCipher: fakeCipher });
    st.apiKey = 'sk-FAKEFAKEFAKE2';
    const st2 = new Store(dir, path.join(dir, 'out'), { secretCipher: badCipher });
    assert.strictEqual(st2.apiKey, '');
    st2.saveSettings();
    assert.ok(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('enc:v1:'), '密文原文应保留');
    const st3 = new Store(dir, path.join(dir, 'out'), { secretCipher: fakeCipher });
    assert.strictEqual(st3.apiKey, 'sk-FAKEFAKEFAKE2');
  });

  await ok('store 无 cipher 如实标 plaintext；baseUrl 非 zzai 域名恢复默认', () => {
    const dir = tmpDir('store-plain-');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ baseUrl: 'https://evil.example.com', outputDir: 123 }));
    const st = new Store(dir, path.join(dir, 'out'));
    assert.strictEqual(st.secretStorage, 'plaintext');
    assert.strictEqual(st.settings.baseUrl, 'https://www.zzai.app');
    assert.strictEqual(st.settings.outputDir, path.join(dir, 'out'));
  });

  await ok('store 中文/#/%/空格目录读写', () => {
    const dir = path.join(tmpDir('store-cn-'), '用户 数据#% 目录');
    const st = new Store(dir, path.join(dir, '成片 目录'));
    st.apiKey = 'sk-FAKEFAKEFAKE3';
    st.tasks = [{ id: 't1', name: '中文任务' }];
    st.saveTasks();
    const st2 = new Store(dir, path.join(dir, '成片 目录'));
    assert.strictEqual(st2.apiKey, 'sk-FAKEFAKEFAKE3');
    assert.strictEqual(st2.tasks[0].name, '中文任务');
    const chk = st2.ensureOutputDir();
    assert.ok(chk.ok);
  });

  await ok('余额：响应体停滞也超时；错误不回显令牌', async () => {
    const hang = async () => ({ status: 200, json: () => new Promise(() => {}) });
    const t0 = Date.now();
    const r = await ab.fetchAccountBalance('zzai', 'token-abcdef', '123', hang, 150);
    assert.strictEqual(r.ok, false);
    assert.ok(Date.now() - t0 < 3000, '应在超时内返回');
    const echo = async () => ({ status: 401, json: async () => ({ success: false, message: 'bad token-abcdef' }) });
    const e = await ab.fetchAccountBalance('zzai', 'token-abcdef', '123', echo, 1000);
    assert.ok(!e.error.includes('token-abcdef'));
  });

  await ok('backoff 入参钳制不产 NaN/负延迟', () => {
    assert.ok(isFinite(bo.backoffDelay(0, { jitterRatio: NaN })));
    assert.ok(bo.backoffDelay(-5, { baseMs: -1, capMs: NaN }) >= 0);
    assert.ok(bo.backoffDelay(100, {}) <= 60000 * 1.3 + 1);
  });

  await ok('job-state：已成功不被终态失败清号；轮询中不被拒绝清号', () => {
    const t1 = { attemptLedger: { s: { slot: 's', state: 'succeeded', remoteTaskId: 'R1', history: [] } } };
    js.markTerminalFailure(t1, 's', new Error('x'));
    assert.strictEqual(t1.attemptLedger.s.state, 'succeeded');
    assert.strictEqual(t1.attemptLedger.s.remoteTaskId, 'R1');
    const t2 = { attemptLedger: { s: { slot: 's', state: 'polling', remoteTaskId: 'R2', history: [] } } };
    js.markRejected(t2, 's', new Error('x'));
    assert.strictEqual(t2.attemptLedger.s.state, 'polling');
    assert.strictEqual(t2.attemptLedger.s.remoteTaskId, 'R2');
    const t3 = { attemptLedger: { s: '损坏' } };
    const begin = js.beginAttempt(t3, 's', { provider: 'zzai' }, null);
    assert.strictEqual(begin.action, 'blocked');
    const circ = {}; circ.self = circ;
    assert.ok(js.fingerprint({ a: circ }).length > 0);
  });

  await ok('startup-guard：重复/无 id 任务丢弃、危险键剔除、日志轮转', () => {
    const r = sg.sanitizeTasks([{ id: 'a' }, { id: 'a' }, { name: 'x' }, null, { id: 7 }]);
    assert.deepStrictEqual(r.tasks.map((t) => t.id), ['a', '7']);
    assert.strictEqual(r.dropped, 3);
    const s = sg.sanitizeSettings(JSON.parse('{"__proto__":{"polluted":1},"a":2}'));
    assert.deepStrictEqual(Object.keys(s), ['a']);
    assert.strictEqual({}.polluted, undefined);
    const dir = tmpDir('log-');
    fs.writeFileSync(path.join(dir, 'startup.log'), 'x'.repeat(600 * 1024));
    assert.ok(sg.appendStartupLog(dir, 'hello'));
    assert.ok(fs.existsSync(path.join(dir, 'startup.log.old')));
    assert.ok(fs.statSync(path.join(dir, 'startup.log')).size < 10000);
  });

  await ok('net-fetch timeoutMs 不透传且带 signal', async () => {
    const origFetch = global.fetch;
    let seen = null;
    global.fetch = async (url, init) => { seen = init; return { ok: true }; };
    try {
      delete require.cache[require.resolve('../src/net-fetch')];
      const nf = require('../src/net-fetch');
      await nf.proxyAwareFetch('https://example.com', { timeoutMs: 5000, headers: {} });
      assert.ok(seen && seen.signal, '应带 AbortSignal');
      assert.strictEqual(seen.timeoutMs, undefined);
    } finally { global.fetch = origFetch; }
  });

  await ok('main/preload 接线：窗口守卫、删除防穿越、更新白名单、异步拷贝', () => {
    const m = read('src/main.js');
    for (const k of ['sandbox: true', 'webSecurity: true', 'will-navigate', 'setWindowOpenHandler',
      'will-attach-webview', 'setPermissionRequestHandler', 'safeTaskDir', 'removeTaskDir(id)',
      'lastUpdateCheck', 'makeSecretCipher', 'secretStorage']) {
      assert.ok(m.includes(k), 'main 缺 ' + k);
    }
    assert.ok(!/sandbox:\s*false/.test(m));
    assert.ok(!m.includes('fs.rmSync(path.join(store.tasksDir'), '删除任务目录不应再裸拼路径');
    assert.ok(!/fs\.copyFileSync\(/.test(m), '主进程不应再同步拷贝大文件');
    assert.ok(m.includes('async function copyIntoTask'));
    const pre = read('src/preload.js');
    assert.ok(pre.includes('removeListener'), 'preload 事件应可退订');
    // openExternal 只出现在白名单判断后与固定 zzai 地址
    const opens = m.match(/shell\.openExternal\([^)]*\)/g) || [];
    assert.ok(opens.every((o) => o.includes('url') || o.includes('zzai.app')), JSON.stringify(opens));
  });

  console.log('\n通过 ' + pass + ' 项' + (process.exitCode ? '，有失败' : ''));
})();

/** v7.13.9 平台总余额（账户令牌）专项：
 * 解析 quota/balance_cny、未填令牌、失效、存储遮罩、IPC 对齐。
 * 纯本地 mock，不发真实请求、不付费、不含任何真实令牌。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ab = require('../src/account-balance');
const { Store, normalizeAccountAccess } = require('../src/store');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let pass = 0;
function ok(name, fn) {
  return Promise.resolve().then(fn).then(
    () => { pass++; console.log('PASS  ' + name); },
    (e) => { console.error('FAIL  ' + name + ' —— ' + e.message); process.exitCode = 1; }
  );
}
function jsonRes(status, body) {
  return { status, json: async () => body };
}

(async () => {
  await ok('解析 quota：¥=quota/500000，used_quota 同口径', () => {
    const r = ab.parseAccountSelf('cangyuan', { success: true, data: { quota: 1780000, used_quota: 3220000 } }, 200);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.balance, 3.56);
    assert.strictEqual(r.used, 6.44);
    assert.strictEqual(r.source, 'quota');
    assert.strictEqual(ab.QUOTA_PER_UNIT, 500000);
  });

  await ok('解析 balance_cny：有则优先于 quota', () => {
    const r = ab.parseAccountSelf('zzai', { success: true, data: { quota: 500000, used_quota: 0, balance_cny: 12.34 } }, 200);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.balance, 12.34);
    assert.strictEqual(r.source, 'balance_cny');
    // balance_cny 为 0 也是有效余额，不能回落 quota
    const z = ab.parseAccountSelf('zzai', { success: true, data: { quota: 500000, balance_cny: 0 } }, 200);
    assert.strictEqual(z.balance, 0);
  });

  await ok('未填令牌 / sk-key / 用户ID非数字：保存前拦下且说清', async () => {
    assert.strictEqual(ab.validateAccountAccess('zzai', '', '123').reason, 'no-token');
    const sk = ab.validateAccountAccess('zzai', 'sk-abcdefghijklmnop', '123');
    assert.strictEqual(sk.ok, false);
    assert.ok(sk.error.includes('不是系统访问令牌'));
    assert.ok(ab.validateAccountAccess('manxiaobai', 'token-abcdef', 'abc').error.includes('纯数字'));
    assert.ok(ab.validateAccountAccess('manxiaobai', 'token-abcdef', '').error.includes('用户ID'));
    // 未填令牌时 fetch 不发请求
    let called = 0;
    const r = await ab.fetchAccountBalance('zzai', '', '', async () => { called++; return jsonRes(200, {}); });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'no-token');
    assert.strictEqual(called, 0);
  });

  await ok('真调 /api/user/self：头带令牌+用户ID，只发对应平台域名', async () => {
    const seen = [];
    const mock = async (url, opts) => {
      seen.push({ url, headers: opts.headers });
      return jsonRes(200, { success: true, data: { quota: 2500000, used_quota: 500000 } });
    };
    const zz = await ab.fetchAccountBalance('zzai', 'acct-token-zzai-1234', '42', mock);
    assert.strictEqual(zz.balance, 5);
    assert.strictEqual(seen[0].url, 'https://www.zzai.app/api/user/self');
    assert.strictEqual(seen[0].headers.Authorization, 'Bearer acct-token-zzai-1234');
    assert.strictEqual(seen[0].headers['New-Api-User'], '42');
    const mx = await ab.fetchAccountBalance('manxiaobai', 'acct-token-mx-1234', '7', mock);
    assert.strictEqual(mx.ok, true);
    assert.strictEqual(seen[1].url, 'https://openpix.cc/api/user/self');
  });

  await ok('沧元主域名失败试 direct-api；两边都失败报真实原因', async () => {
    const urls = [];
    const flaky = async (url) => {
      urls.push(url);
      if (url.startsWith('https://ai.cangyuansuanli.cn')) throw new Error('fetch failed');
      return jsonRes(200, { success: true, data: { quota: 1000000 } });
    };
    const r = await ab.fetchAccountBalance('cangyuan', 'acct-token-cy-1234', '9', flaky);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.balance, 2);
    assert.deepStrictEqual(urls, [
      'https://ai.cangyuansuanli.cn/api/user/self',
      'https://direct-api.cangyuansuanli.cn/api/user/self',
    ]);
  });

  await ok('失效：401 invalid access token 标 auth 并提示核对令牌/用户ID', async () => {
    const r = await ab.fetchAccountBalance('zzai', 'acct-token-dead-1234', '42',
      async () => jsonRes(401, { success: false, message: 'Unauthorized, invalid access token' }));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'auth');
    assert.ok(r.error.includes('令牌失效或用户ID不对'));
    assert.ok(!r.error.includes('acct-token-dead-1234'), '错误信息不得回显令牌');
  });

  await ok('连不上：网络错误标 network 如实报', async () => {
    const r = await ab.fetchAccountBalance('manxiaobai', 'acct-token-mx-1234', '7',
      async () => { throw new Error('getaddrinfo ENOTFOUND'); });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.reason, 'network');
    assert.ok(r.error.includes('连不上漫小白'));
  });

  await ok('存储遮罩：publicAccountAccess 只回 has/masked/userId，无完整令牌', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aifuke-acct-'));
    try {
      const store = new Store(dir, path.join(dir, 'out'));
      // 旧 settings 无 accountAccess 时三家默认未填
      assert.deepStrictEqual(store.publicAccountAccess(), {
        zzai: { has: false, masked: '', userId: '' },
        cangyuan: { has: false, masked: '', userId: '' },
        manxiaobai: { has: false, masked: '', userId: '' },
      });
      store.setAccountAccess('zzai', 'acct-token-secret-9876', '42');
      store.setAccountAccess('cangyuan', 'acct-token-cy-5555', '9');
      const pub = store.publicAccountAccess();
      assert.deepStrictEqual(Object.keys(pub.zzai).sort(), ['has', 'masked', 'userId']);
      assert.strictEqual(pub.zzai.has, true);
      assert.strictEqual(pub.zzai.userId, '42');
      assert.ok(pub.zzai.masked.endsWith('9876'));
      assert.ok(!JSON.stringify(pub).includes('acct-token-secret-9876'), '对外不得含完整令牌');
      // 本机 settings.json 存完整令牌（只存本机），重开 Store 能读回
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
      assert.strictEqual(saved.accountAccess.zzai.token, 'acct-token-secret-9876');
      const reopened = new Store(dir, path.join(dir, 'out'));
      assert.strictEqual(reopened.getAccountAccess('zzai').token, 'acct-token-secret-9876');
      // 清除只清该家
      reopened.clearAccountAccess('zzai');
      assert.strictEqual(reopened.publicAccountAccess().zzai.has, false);
      assert.strictEqual(reopened.publicAccountAccess().cangyuan.has, true);
      assert.strictEqual(reopened.publicAccountAccess().manxiaobai.has, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // 损坏字段归一化不崩
    assert.deepStrictEqual(normalizeAccountAccess('junk').zzai, { token: '', userId: '' });
    assert.deepStrictEqual(normalizeAccountAccess({ zzai: { token: 123, userId: 42 } }).zzai, { token: '', userId: '42' });
  });

  await ok('IPC 对齐：preload/main/渲染三方通道一致，旧 key 额度通道已摘', () => {
    const main = read('src/main.js');
    const preload = read('src/preload.js');
    const app = read('src/renderer/app.js');
    const html = read('src/renderer/index.html');
    for (const ch of ['save-account-access', 'clear-account-access', 'get-account-balance', 'get-account-balances']) {
      assert.ok(main.includes("ipcMain.handle('" + ch + "'"), 'main 缺 ' + ch);
      assert.ok(preload.includes("'" + ch + "'"), 'preload 缺 ' + ch);
    }
    for (const fn of ['saveAccountAccess', 'clearAccountAccess', 'getAccountBalances']) {
      assert.ok(preload.includes(fn), 'preload 缺 ' + fn);
      assert.ok(app.includes('window.api.' + fn), '渲染未用 ' + fn);
    }
    // 旧 key 额度显示链路不得残留
    assert.ok(!main.includes("ipcMain.handle('get-balance'"));
    assert.ok(!main.includes("ipcMain.handle('get-provider-balance'"));
    assert.ok(!preload.includes('getProviderBalance'));
    assert.ok(!app.includes('getProviderBalance') && !app.includes('window.api.getBalance'));
    assert.ok(!app.includes("val = '无限'") && !html.includes('>无限<'), '余额不得再显示无限');
    // get-state 只回遮罩版
    assert.ok(main.includes('accountAccess: store.publicAccountAccess()'));
    // 保存先验证成功才存：fetch 在 setAccountAccess 之前
    const saveBlock = main.slice(main.indexOf("ipcMain.handle('save-account-access'"), main.indexOf("ipcMain.handle('clear-account-access'"));
    assert.ok(saveBlock.indexOf('fetchAccountBalance') < saveBlock.indexOf('setAccountAccess'), '须先验证后保存');
    assert.ok(saveBlock.includes('if (!r.ok) return'), '验证失败不保存');
  });

  await ok('界面：填令牌引导/上次明示/失效/三家配置框齐全', () => {
    const app = read('src/renderer/app.js');
    const html = read('src/renderer/index.html');
    assert.ok(app.includes("val = '填令牌'"), '未填令牌顶栏显示填令牌');
    assert.ok(app.includes('上次成功读到的'), '保留上次数字须明示');
    assert.ok(app.includes("val = '失效'"), '失效须明示');
    assert.ok(html.includes('平台总余额（账户令牌）'));
    assert.ok(html.includes('个人设置/个人资料') && html.includes('不是 sk- 开头的生成 key'));
    assert.ok(html.includes('只保存在本机') && html.includes('只发给对应平台'));
    for (const id of ['zzaiAccountTokenInput', 'zzaiAccountUserIdInput', 'cangyuanAccountTokenInput',
      'cangyuanAccountUserIdInput', 'manxiaobaiAccountTokenInput', 'manxiaobaiAccountUserIdInput',
      'zzaiAccountSaveBtn', 'cangyuanAccountSaveBtn', 'manxiaobaiAccountSaveBtn',
      'zzaiAccountClearBtn', 'cangyuanAccountClearBtn', 'manxiaobaiAccountClearBtn', 'fundsAccountBtn']) {
      assert.ok(html.includes('id="' + id + '"'), 'html 缺 #' + id);
    }
    assert.ok(app.includes('renderFundsBalances'), '资金页显示总余额');
    assert.ok(/^7\.\d+\.\d+$/.test(JSON.parse(read('package.json')).version), 'version semver');
  });

  console.log('\n通过 ' + pass + ' 项' + (process.exitCode ? '，有失败' : ''));
})();

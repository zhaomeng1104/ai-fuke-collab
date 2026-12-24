/**
 * AI 批量复刻 — 平台总余额（账户令牌，v7.13.9）
 *
 * 背景（2026-12-18 核实）：zzai / 沧元 / 漫小白都是 New API 系。
 * sk- 生成 key 的 /v1/dashboard/billing/*、/api/usage/token/ 只给 key
 * 本身的额度；key 设无限额度时接口不返回账户金额，拿它冒充总余额会
 * 显示“无限”。平台总余额只能用各平台后台“系统访问令牌”（不是
 * sk- 生成 key）+ 用户 ID 调 GET /api/user/self：
 *   Authorization: Bearer <系统访问令牌>
 *   New-Api-User: <用户ID>
 * 返回 data.quota（原始额度）/ data.used_quota；三家 /api/status 实测
 * quota_per_unit 均为 500000、人民币，即 ¥ = quota / 500000。
 * 若返回里有 data.balance_cny，优先用它。
 *
 * 安全：令牌只由主进程持有，只发往对应平台自己的域名（沧元主域名
 * 失败时试其 direct-api 域名，同属沧元）；错误信息绝不回显令牌。
 */
'use strict';

const { proxyAwareFetch } = require('./net-fetch'); // 系统代理感知，漫小白境外域名直连超时修复
const QUOTA_PER_UNIT = 500000;

const ACCOUNT_PROVIDERS = {
  zzai: { label: 'zzai', bases: ['https://www.zzai.app'] },
  cangyuan: { label: '沧元', bases: ['https://ai.cangyuansuanli.cn', 'https://direct-api.cangyuansuanli.cn'] },
  // 漫小白双域名（与 manxiaobai.js 提交/轮询同口径）：openpix.cc 本机直连
  // 出现 fetch failed 时自动试 api.manxiaobai.online（同属漫小白、同接口），
  // 余额不能只认一个域名、生成能通余额却读不到。
  manxiaobai: { label: '漫小白', bases: ['https://openpix.cc', 'https://api.manxiaobai.online'] },
};
const ACCOUNT_PROVIDER_KEYS = Object.keys(ACCOUNT_PROVIDERS);

function isAccountProvider(provider) {
  return Object.prototype.hasOwnProperty.call(ACCOUNT_PROVIDERS, String(provider || ''));
}
function providerLabel(provider) {
  return isAccountProvider(provider) ? ACCOUNT_PROVIDERS[provider].label : String(provider || '平台');
}

/** 令牌遮罩：只露末 4 位，绝不把完整令牌交给渲染进程。 */
function maskAccountToken(token) {
  const t = String(token || '');
  if (!t) return '';
  if (t.length <= 4) return '••••';
  return '••••••••' + t.slice(-4);
}

/**
 * 保存前校验（主进程与界面同口径）：令牌必填、不能是 sk- 生成 key；
 * 用户 ID 必须是数字。返回 { ok } 或 { ok:false, reason, error }。
 */
function validateAccountAccess(provider, token, userId) {
  const label = providerLabel(provider);
  if (!isAccountProvider(provider)) return { ok: false, reason: 'invalid-input', error: '未知平台' };
  const t = String(token || '').trim();
  const uid = String(userId === null || userId === undefined ? '' : userId).trim();
  if (!t) return { ok: false, reason: 'no-token', error: '还没填' + label + '系统访问令牌：去' + label + '后台个人设置/个人资料里生成后粘贴（不是 sk- 开头的生成 key）' };
  if (/^sk-/i.test(t)) return { ok: false, reason: 'invalid-input', error: '这串是 sk- 开头的生成 key，不是系统访问令牌：生成 key 只管生成、读不到平台总余额。请去' + label + '后台个人设置/个人资料里生成“系统访问令牌”再粘贴' };
  if (t.length < 6) return { ok: false, reason: 'invalid-input', error: label + '系统访问令牌太短，像是没复制全，请重新复制完整令牌' };
  if (t.length > 512) return { ok: false, reason: 'invalid-input', error: label + '系统访问令牌太长，像是粘贴了整段文字，请只复制令牌本身' };
  if (!uid) return { ok: false, reason: 'invalid-input', error: '还没填' + label + '用户ID：登录' + label + '后台，在个人资料里看用户ID（数字）' };
  if (!/^\d+$/.test(uid)) return { ok: false, reason: 'invalid-input', error: label + '用户ID应该是纯数字（个人资料里看），现在填的不是数字，请核对' };
  return { ok: true, token: t, userId: uid };
}

function roundYuan(n) {
  return Math.round(Number(n) * 10000) / 10000;
}

/**
 * 解析 GET /api/user/self 的返回。
 * 成功：{ ok:true, provider, balance, used, quota, usedQuota, source }
 *   balance/used 为人民币元；source 为 'balance_cny' 或 'quota'。
 * 失败：{ ok:false, provider, reason, error }，reason 见 fetchAccountBalance。
 */
function parseAccountSelf(provider, payload, httpStatus) {
  const label = providerLabel(provider);
  const p = payload && typeof payload === 'object' ? payload : null;
  const data = p && p.data && typeof p.data === 'object' ? p.data : null;
  const rawMsg = p && (p.message || p.error) ? String((p.message && p.message.message) || p.message || p.error) : '';

  if (p && p.success !== false && data) {
    const balanceCny = data.balance_cny;
    const quota = Number(data.quota);
    const usedQuota = Number(data.used_quota);
    let balance = null;
    let source = '';
    if (balanceCny !== undefined && balanceCny !== null && balanceCny !== '' && isFinite(Number(balanceCny))) {
      balance = roundYuan(Number(balanceCny));
      source = 'balance_cny';
    } else if (isFinite(quota)) {
      balance = roundYuan(quota / QUOTA_PER_UNIT);
      source = 'quota';
    }
    if (balance !== null) {
      return {
        ok: true,
        provider,
        balance,
        used: isFinite(usedQuota) ? roundYuan(usedQuota / QUOTA_PER_UNIT) : null,
        quota: isFinite(quota) ? quota : null,
        usedQuota: isFinite(usedQuota) ? usedQuota : null,
        source,
      };
    }
    return { ok: false, provider, reason: 'parse', error: label + '接口没有返回账户额度（quota/balance_cny 都没有），读不到平台总余额' };
  }

  // 鉴权失败：令牌失效、用户 ID 与令牌对不上，平台都可能回 Unauthorized，
  // 如实并列两种可能，不瞎猜是哪一种。
  if (httpStatus === 401 || httpStatus === 403 || /unauthorized|invalid access token|access token/i.test(rawMsg)) {
    return {
      ok: false, provider, reason: 'auth',
      error: label + '令牌失效或用户ID不对' + (rawMsg ? '（平台返回：' + rawMsg + '）' : '')
        + '：请核对用户ID是不是这个账号的，令牌是不是在' + label + '后台个人设置/个人资料里生成的系统访问令牌（不是 sk- 生成 key）；不行就重新生成一个再填',
    };
  }
  if (/new-api-user|user.*(not found|invalid|mismatch)|用户.*(不存在|不对|不匹配)/i.test(rawMsg)) {
    return {
      ok: false, provider, reason: 'auth',
      error: label + '用户ID不对（平台返回：' + rawMsg + '）：用户ID在' + label + '后台个人资料里看，是纯数字，且要和生成令牌的账号一致',
    };
  }
  if (httpStatus && httpStatus >= 500) {
    return { ok: false, provider, reason: 'platform', error: label + '平台暂时出错（HTTP ' + httpStatus + (rawMsg ? '：' + rawMsg : '') + '），稍后再刷新' };
  }
  return {
    ok: false, provider, reason: 'platform',
    error: label + '读不到平台总余额' + (httpStatus ? '（HTTP ' + httpStatus + '）' : '') + (rawMsg ? '：' + rawMsg : '，平台没有给出原因'),
  };
}

/* 错误信息绝不回显令牌：平台 message 里若原样带回令牌，抹掉再给界面。 */
function redactToken(text, token) {
  const s = String(text || '');
  return token ? s.split(token).join('••••') : s;
}

async function fetchOnce(base, provider, token, userId, fetchImpl, timeoutMs) {
  const label = providerLabel(provider);
  const limit = isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 15000;
  let res;
  let payload = null;
  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), limit) : null;
    try {
      /* 超时覆盖响应头 + 响应体两段：旧版拿到响应头就清定时器，
         body 停滞（res.json() 永不返回）会让余额刷新无限挂。
         再加一层 Promise.race 兜底不理 signal 的 fetch 实现。 */
      const work = (async () => {
        res = await fetchImpl(base + '/api/user/self', {
          method: 'GET',
          headers: {
            Authorization: 'Bearer ' + token,
            'New-Api-User': String(userId),
            Accept: 'application/json',
          },
          signal: ctrl ? ctrl.signal : undefined,
        });
        try {
          payload = typeof res.json === 'function' ? await res.json() : null;
        } catch (e) {
          if (e && e.name === 'AbortError') throw e;
          payload = null;
        }
      })();
      let raceTimer = null;
      const deadline = new Promise((_resolve, reject) => {
        raceTimer = setTimeout(() => {
          const e = new Error('请求超时');
          e.name = 'AbortError';
          reject(e);
        }, limit);
      });
      try {
        await Promise.race([work, deadline]);
      } finally {
        if (raceTimer) clearTimeout(raceTimer);
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (e) {
    const msg = (e && e.name === 'AbortError')
      ? '请求超时'
      : redactToken(String((e && e.message) || e || '网络错误'), token);
    return { ok: false, provider, reason: 'network', error: '连不上' + label + '（' + msg + '），检查网络后点刷新重试' };
  }
  if (!payload) {
    const status = Number(res && res.status) || 0;
    if (status === 401 || status === 403) return parseAccountSelf(provider, null, status);
    return {
      ok: false, provider, reason: status >= 500 ? 'platform' : 'parse',
      error: label + '接口返回的不是可读数据' + (status ? '（HTTP ' + status + '）' : '') + '，读不到平台总余额，稍后再刷新',
    };
  }
  const parsed = parseAccountSelf(provider, payload, Number(res && res.status) || 0);
  if (parsed.ok) parsed.base = base;
  if (!parsed.ok && parsed.error) parsed.error = redactToken(parsed.error, token);
  return parsed;
}

/**
 * 真调 GET /api/user/self 读一家平台总余额。
 * fetchImpl 可注入（测试 mock）；默认用全局 fetch。
 * 沧元主域名失败时再试 direct-api 域名（同属沧元）；两边都失败时
 * 优先报鉴权类错误（最能指导用户改），否则报最后一次的真实原因。
 */
async function fetchAccountBalance(provider, token, userId, fetchImpl, timeoutMs) {
  const v = validateAccountAccess(provider, token, userId);
  if (!v.ok) return { ok: false, provider, reason: v.reason, error: v.error };
  const doFetch = fetchImpl || proxyAwareFetch;
  if (!doFetch) return { ok: false, provider, reason: 'network', error: '本机没有可用的网络请求能力，读不到' + providerLabel(provider) + '平台总余额' };
  const bases = ACCOUNT_PROVIDERS[provider].bases;
  let firstError = null;
  let lastError = null;
  for (const base of bases) {
    const r = await fetchOnce(base, provider, v.token, v.userId, doFetch, timeoutMs || 15000);
    if (r.ok) return r;
    if (!firstError) firstError = r;
    lastError = r;
    if (r.reason === 'auth' && bases.length === 1) return r;
  }
  if (firstError && firstError.reason === 'auth') return firstError;
  if (lastError && lastError.reason === 'auth') return lastError;
  return lastError;
}

module.exports = {
  QUOTA_PER_UNIT,
  ACCOUNT_PROVIDERS,
  ACCOUNT_PROVIDER_KEYS,
  isAccountProvider,
  providerLabel,
  maskAccountToken,
  validateAccountAccess,
  parseAccountSelf,
  fetchAccountBalance,
};

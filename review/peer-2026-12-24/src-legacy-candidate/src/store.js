/**
 * AI 批量复刻 — 本地数据存储（全部存在本机 userData，不上传任何服务器）
 * settings.json：API key、平台总余额账户令牌、引导状态、输出目录等
 * tasks.json：复刻任务队列
 * 注意：settings.json 里存有用户的 API key 和系统访问令牌，绝不要把它发到
 * 聊天、日志或任何网络请求（只在调用对应平台 API 时作为 Authorization
 * 请求头使用；账户令牌只发对应平台查总余额）。
 */
const fs = require('fs');
const path = require('path');
const { ACCOUNT_PROVIDER_KEYS, isAccountProvider, maskAccountToken } = require('./account-balance');
const { sanitizeSettings, sanitizeTasks } = require('./startup-guard');

/* 原子落盘（防重复扣费的地基）：tasks.json 里存着远程任务号与幂等台账，
   写一半崩溃/断电把文件写坏，旧逻辑 readJson 直接回落空数组 = 全部任务号
   丢失，重提必然重复扣费。现在：先写临时文件 + fsync，再 rename 覆盖
   （同目录 rename 原子），覆盖前把上一份完好文件留作 .bak；读时主文件
   损坏自动回落 .bak 并修复主文件，绝不静默清空。 */
function readJson(file, fallback, opts) {
  const tryRead = (f) => {
    if (!fs.existsSync(f)) return { ok: false };
    try { return { ok: true, value: JSON.parse(fs.readFileSync(f, 'utf8')) }; }
    catch { return { ok: false }; }
  };
  const main = tryRead(file);
  if (main.ok) return main.value;
  const bak = tryRead(file + '.bak');
  if (bak.ok) {
    console.error('[store] ' + path.basename(file) + ' 损坏，已从 .bak 恢复（任务号/台账不丢）');
    try {
      fs.copyFileSync(file + '.bak', file);
      if (opts && opts.mode) { try { fs.chmodSync(file, opts.mode); } catch { /* Windows 忽略 */ } }
    } catch { /* 修复失败不拦启动 */ }
    return bak.value;
  }
  return fallback;
}

function writeJson(file, data, opts) {
  const o = opts || {};
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const text = JSON.stringify(data, null, 2);
  // 上一份完好文件留作 .bak（写坏/被截断时靠它恢复）；
  // o.backup===false 时跳过（明文密钥迁移：旧文件含明文，绝不抄进 .bak）
  if (o.backup !== false) {
    try {
      if (fs.existsSync(file)) {
        JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.copyFileSync(file, file + '.bak');
        if (o.mode) { try { fs.chmodSync(file + '.bak', o.mode); } catch { /* Windows 忽略 */ } }
      }
    } catch { /* 现有文件已损坏：保留旧 .bak 不覆盖 */ }
  }
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const fd = fs.openSync(tmp, 'w', o.mode || 0o666);
  try {
    fs.writeSync(fd, text, null, 'utf8');
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  if (o.mode) { try { fs.chmodSync(tmp, o.mode); } catch { /* Windows 忽略 */ } }
  fs.renameSync(tmp, file);
  // 目录 fsync 让 rename 本身落盘（Windows 上可能不支持，失败忽略）
  try {
    const dfd = fs.openSync(dir, 'r');
    try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
  } catch { /* ignore */ }
  return true;
}

/** accountAccess 归一化：旧 settings 没有该字段、或字段损坏时，一律补成
 *  三家 { token:'', userId:'' } 结构；已有值只做字符串化，不改内容。 */
function normalizeAccountAccess(raw) {
  const out = {};
  for (const provider of ACCOUNT_PROVIDER_KEYS) {
    const item = raw && typeof raw === 'object' && raw[provider] && typeof raw[provider] === 'object' ? raw[provider] : {};
    out[provider] = {
      token: typeof item.token === 'string' ? item.token : '',
      userId: item.userId === null || item.userId === undefined ? '' : String(item.userId),
    };
  }
  return out;
}

/* 密钥/令牌加密落盘：主进程注入 Electron safeStorage（Windows DPAPI /
   macOS Keychain）时，settings.json 里只存 enc:v1:<base64> 密文，内存里
   仍是明文供调用平台 API。无 safeStorage（测试/无钥匙串的 Linux）时
   如实回落明文 + 文件权限 0600，secretStorage 字段标明，不假装加密。
   解不开的密文（换机/换用户）保留原样回写、不当 key 用、不静默丢弃。 */
const SECRET_FIELDS = ['apiKey', 'cangyuanApiKey', 'cangyuanVideoApiKey', 'cangyuanSmartApiKey',
  'manxiaobaiSeedanceApiKey', 'manxiaobaiVideoApiKey', 'liangzi86318ApiKey'];
const ENC_PREFIX = 'enc:v1:';

class Store {
  constructor(userDataDir, defaultOutputDir, opts) {
    this.dir = userDataDir;
    this.defaultOutputDir = defaultOutputDir || '';
    this.tasksDir = path.join(userDataDir, 'tasks');
    this.settingsFile = path.join(userDataDir, 'settings.json');
    this.tasksFile = path.join(userDataDir, 'tasks.json');
    const cipher = opts && opts.secretCipher;
    this._cipher = cipher && typeof cipher.encrypt === 'function' && typeof cipher.decrypt === 'function' ? cipher : null;
    this.secretStorage = this._cipher ? 'safeStorage' : 'plaintext';
    this._undecryptable = {}; // field -> enc:v1:... 原文（解不开时保留）
    this._diskHasPlaintextSecrets = false;
    this.settings = Object.assign(
      {
        apiKey: '',
        baseUrl: 'https://www.zzai.app',
        obReady: false,
        obStep: 1,
        outputDir: defaultOutputDir,
        quality: '768p',
        ratio: '9:16',
        // v7.7：1:1 生成方式（serial 逐段生成默认 / parallel 一起生成），
        // 用户在 1:1 页切换后记住，重启保留；与网页版开关文案/默认值一致
        r11GenMode: 'serial',
        // 旧版单沧元 key：保留兼容，启动时迁移到传统 VIDEO 分组
        cangyuanApiKey: '',
        // 2026-12-17：沧元两分组、漫小白两分组分别保存（一把 key 只能选一个分组）
        cangyuanVideoApiKey: '',
        cangyuanSmartApiKey: '',
        manxiaobaiSeedanceApiKey: '',
        manxiaobaiVideoApiKey: '',
        liangzi86318ApiKey: '',
        // 外部线并发（分段+多任务合计，默认 10，可调 1–30；沿用旧设置名兼容）
        cangyuanConcurrency: 10,
        // 任务级并发：同时生成几条任务（默认20，可调1-30，记住）
        taskConcurrency: 20,
        // v7.13.9 平台总余额：三家系统访问令牌（不是 sk- 生成 key）+ 用户ID，
        // 只存本机 settings.json，只发对应平台查 /api/user/self。
        accountAccess: {
          zzai: { token: '', userId: '' },
          cangyuan: { token: '', userId: '' },
          manxiaobai: { token: '', userId: '' },
        },
      },
      sanitizeSettings(readJson(this.settingsFile, {}, { mode: 0o600 }))
    );
    this.settings.accountAccess = normalizeAccountAccess(this.settings.accountAccess);
    this._decryptSecretsInPlace();
    this._normalizeSettingTypes();
    // 明文密钥迁移：有 safeStorage 且盘上还是明文，立刻加密重写并
    // 用加密版覆盖 .bak，不留明文副本（saveSettings 内处理 .bak）。
    if (this._cipher && this._diskHasPlaintextSecrets) this.saveSettings();
    else if (this._cipher) this._scrubPlaintextBackup();
    const sanitized = sanitizeTasks(readJson(this.tasksFile, []));
    this.tasks = sanitized.tasks;
    if (sanitized.dropped) console.error('[store] tasks.json 有 ' + sanitized.dropped + ' 条坏记录已丢弃，启动不中断');
    // 旧单 key 迁移：此前客户端沧元 key 按 VIDEO 分组使用；只迁移不删除旧字段，
    // 避免旧版本回退时丢 key。新分组字段已有值时不覆盖。
    if (!this.settings.cangyuanVideoApiKey && this.settings.cangyuanApiKey) {
      this.settings.cangyuanVideoApiKey = this.settings.cangyuanApiKey;
      this.saveSettings();
    }
  }

  /* 盘上密文 -> 内存明文；盘上明文只标记待迁移。解不开保留原文待回写。 */
  _decryptOne(field, value) {
    const v = typeof value === 'string' ? value : '';
    if (!v) return '';
    if (!v.startsWith(ENC_PREFIX)) {
      if (this._cipher) this._diskHasPlaintextSecrets = true;
      return v;
    }
    if (!this._cipher) {
      this._undecryptable[field] = v;
      console.error('[store] ' + field + ' 是加密存储但本机无 safeStorage，暂不可用（原文保留未丢）');
      return '';
    }
    try {
      return String(this._cipher.decrypt(v.slice(ENC_PREFIX.length)) || '');
    } catch {
      this._undecryptable[field] = v;
      console.error('[store] ' + field + ' 解密失败（可能换了机器/用户），暂不可用，请重新填 key（原文保留未丢）');
      return '';
    }
  }
  _decryptSecretsInPlace() {
    for (const f of SECRET_FIELDS) this.settings[f] = this._decryptOne(f, this.settings[f]);
    for (const provider of ACCOUNT_PROVIDER_KEYS) {
      const item = this.settings.accountAccess[provider];
      item.token = this._decryptOne('accountAccess.' + provider + '.token', item.token);
    }
  }
  _encryptOne(field, value) {
    const v = typeof value === 'string' ? value : '';
    if (!v) {
      // 解不开的旧密文：内存为空时原样回写，不静默丢弃
      return this._undecryptable[field] || '';
    }
    delete this._undecryptable[field];
    if (!this._cipher) return v;
    try {
      return ENC_PREFIX + this._cipher.encrypt(v);
    } catch (e) {
      console.error('[store] ' + field + ' 加密失败，本次按明文保存:', e.message);
      return v;
    }
  }
  _serializeSettings() {
    const out = { ...this.settings };
    for (const f of SECRET_FIELDS) out[f] = this._encryptOne(f, this.settings[f]);
    const access = normalizeAccountAccess(this.settings.accountAccess);
    for (const provider of ACCOUNT_PROVIDER_KEYS) {
      access[provider] = {
        token: this._encryptOne('accountAccess.' + provider + '.token', access[provider].token),
        userId: access[provider].userId,
      };
    }
    out.accountAccess = access;
    return out;
  }
  /* 主文件已加密但旧版 .bak 可能还留着明文密钥：检出就用当前加密版覆盖。 */
  _scrubPlaintextBackup() {
    try {
      const bak = JSON.parse(fs.readFileSync(this.settingsFile + '.bak', 'utf8'));
      if (!bak || typeof bak !== 'object') return;
      const hasPlain = SECRET_FIELDS.some((f) => typeof bak[f] === 'string' && bak[f] && !bak[f].startsWith(ENC_PREFIX))
        || ACCOUNT_PROVIDER_KEYS.some((p) => {
          const t = bak.accountAccess && bak.accountAccess[p] && bak.accountAccess[p].token;
          return typeof t === 'string' && t && !t.startsWith(ENC_PREFIX);
        });
      if (!hasPlain) return;
      fs.copyFileSync(this.settingsFile, this.settingsFile + '.bak');
      try { fs.chmodSync(this.settingsFile + '.bak', 0o600); } catch { /* Windows 忽略 */ }
      console.error('[store] settings.json.bak 含旧明文密钥，已用加密版覆盖');
    } catch { /* 无 .bak/损坏不拦启动 */ }
  }
  /* settings 类型归一化：手改/损坏的字段不让启动与生成崩。
     baseUrl 只认 https 的 zzai 域名——key 会发往这个地址，盘上被改成
     别的域名等于把 key 送给第三方，必须拦。 */
  _normalizeSettingTypes() {
    const s = this.settings;
    if (typeof s.outputDir !== 'string' || !s.outputDir) s.outputDir = this.defaultOutputDir;
    let baseOk = false;
    try {
      const u = new URL(String(s.baseUrl || ''));
      baseOk = u.protocol === 'https:' && (u.hostname === 'zzai.app' || u.hostname.endsWith('.zzai.app'));
    } catch { baseOk = false; }
    if (!baseOk) {
      if (s.baseUrl && s.baseUrl !== 'https://www.zzai.app') console.error('[store] baseUrl 不是 zzai https 域名，已恢复默认（防 key 发往第三方）');
      s.baseUrl = 'https://www.zzai.app';
    }
    if (typeof s.quality !== 'string' || !s.quality) s.quality = '768p';
    if (typeof s.ratio !== 'string' || !s.ratio) s.ratio = '9:16';
    s.r11GenMode = s.r11GenMode === 'parallel' ? 'parallel' : 'serial';
    const conc = parseInt(s.cangyuanConcurrency, 10);
    s.cangyuanConcurrency = isFinite(conc) ? Math.min(30, Math.max(1, conc)) : 10;
    const tc = parseInt(s.taskConcurrency, 10);
    s.taskConcurrency = isFinite(tc) ? Math.min(30, Math.max(1, tc)) : 20;
    const step = parseInt(s.obStep, 10);
    s.obStep = isFinite(step) ? Math.min(5, Math.max(1, step)) : 1;
    s.obReady = !!s.obReady;
    if (!Array.isArray(s.userTpls)) s.userTpls = [];
  }

  saveSettings() {
    try {
      const migrating = !!(this._cipher && this._diskHasPlaintextSecrets);
      writeJson(this.settingsFile, this._serializeSettings(), { mode: 0o600, backup: !migrating });
      if (migrating) {
        // .bak 换成加密版，不留明文副本
        try {
          fs.copyFileSync(this.settingsFile, this.settingsFile + '.bak');
          try { fs.chmodSync(this.settingsFile + '.bak', 0o600); } catch { /* Windows 忽略 */ }
        } catch { /* ignore */ }
        this._diskHasPlaintextSecrets = false;
      }
    } catch (e) { console.error('[store] settings write failed:', e.message); }
  }
  /** 只写 this.tasks；任何入参都会被忽略（round33 hasMock 测法陷阱）。
   *  要存新任务先改 this.tasks 再无参调用，不要 saveTasks(tasks)。 */
  saveTasks() { try { writeJson(this.tasksFile, this.tasks); } catch (e) { console.error('[store] tasks write failed:', e.message); } }
  /* 严格存盘：付费提交前登记幂等意图、提交后存远程任务号时用。
     存不下去就抛错停下——意图没落盘就提交，崩溃后无从对账、必重复扣。 */
  /** 同 saveTasks：只写 this.tasks，入参被忽略。 */
  saveTasksStrict() { writeJson(this.tasksFile, this.tasks); }

  get apiKey() { return this.settings.apiKey || ''; }
  set apiKey(v) { this.settings.apiKey = v || ''; this.saveSettings(); }

  get cangyuanApiKey() { return this.settings.cangyuanVideoApiKey || this.settings.cangyuanApiKey || ''; }
  set cangyuanApiKey(v) { this.settings.cangyuanVideoApiKey = v || ''; this.settings.cangyuanApiKey = v || ''; this.saveSettings(); }

  providerKeyField(provider, group) {
    const map = {
      'cangyuan:video': 'cangyuanVideoApiKey',
      'cangyuan:smart': 'cangyuanSmartApiKey',
      'manxiaobai:seedance': 'manxiaobaiSeedanceApiKey',
      'manxiaobai:video': 'manxiaobaiVideoApiKey',
      'liangzi86318:default': 'liangzi86318ApiKey',
    };
    return map[String(provider) + ':' + String(group)] || '';
  }
  getProviderKey(provider, group) {
    const field = this.providerKeyField(provider, group);
    if (field && this.settings[field]) return this.settings[field];
    if (provider === 'cangyuan' && group === 'video') return this.settings.cangyuanApiKey || '';
    if (provider === 'zzai') return this.settings.apiKey || '';
    return '';
  }
  setProviderKey(provider, group, value) {
    const field = this.providerKeyField(provider, group);
    if (!field) return false;
    this.settings[field] = value || '';
    if (provider === 'cangyuan' && group === 'video') this.settings.cangyuanApiKey = value || '';
    this.saveSettings();
    return true;
  }
  maskedProviderKey(provider, group) {
    const k = this.getProviderKey(provider, group);
    if (!k) return '';
    if (k.length <= 10) return 'sk-••••';
    return k.slice(0, 6) + '••••••••' + k.slice(-4);
  }

  /* ---- 平台总余额账户令牌（v7.13.9）：完整令牌只留在主进程/本机文件 ---- */
  getAccountAccess(provider) {
    if (!isAccountProvider(provider)) return { token: '', userId: '' };
    const item = normalizeAccountAccess(this.settings.accountAccess)[provider];
    return { token: item.token, userId: item.userId };
  }
  setAccountAccess(provider, token, userId) {
    if (!isAccountProvider(provider)) return false;
    this.settings.accountAccess = normalizeAccountAccess(this.settings.accountAccess);
    this.settings.accountAccess[provider] = {
      token: String(token || '').trim(),
      userId: String(userId === null || userId === undefined ? '' : userId).trim(),
    };
    this.saveSettings();
    return true;
  }
  clearAccountAccess(provider) {
    return this.setAccountAccess(provider, '', '');
  }
  /** 给渲染进程的版本：只有 has / masked / userId，绝不含完整令牌。 */
  publicAccountAccess() {
    const out = {};
    for (const provider of ACCOUNT_PROVIDER_KEYS) {
      const item = this.getAccountAccess(provider);
      out[provider] = {
        has: !!(item.token && item.userId),
        masked: maskAccountToken(item.token),
        userId: item.userId || '',
      };
    }
    return out;
  }

  get obReady() { return !!this.settings.obReady; }
  set obReady(v) { this.settings.obReady = !!v; this.saveSettings(); }

  get obStep() { return this.settings.obStep || 1; }
  set obStep(v) { this.settings.obStep = v; this.saveSettings(); }

  get userTpls() { return Array.isArray(this.settings.userTpls) ? this.settings.userTpls : []; }
  set userTpls(v) { this.settings.userTpls = Array.isArray(v) ? v : []; this.saveSettings(); }

  get outputDir() { return this.settings.outputDir; }
  set outputDir(v) { this.settings.outputDir = v; this.saveSettings(); }

  /**
   * 确保成片文件夹可用：不存在就创建，再写一个临时文件测可写性。
   * 选中的文件夹不可用（不存在且建不出来 / 没写权限）时，自动回落到默认
   * 文件夹并把设置改回默认，绝不让生成中途丢成片。
   * 返回 { ok, dir, fellBack, error }。
   */
  ensureOutputDir() {
    const candidates = [];
    if (this.settings.outputDir) candidates.push(this.settings.outputDir);
    if (this.defaultOutputDir && !candidates.includes(this.defaultOutputDir)) candidates.push(this.defaultOutputDir);
    let lastError = '';
    for (const dir of candidates) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        // 探针用唯一名：固定名会覆盖并删掉用户文件夹里恰好同名的文件
        const probe = path.join(dir, '.aifuke-write-test-' + process.pid + '-' + Math.random().toString(36).slice(2, 8));
        fs.writeFileSync(probe, 'ok', { encoding: 'utf8', flag: 'wx' });
        fs.unlinkSync(probe);
        const fellBack = dir !== candidates[0];
        if (fellBack) { this.settings.outputDir = dir; this.saveSettings(); }
        return { ok: true, dir, fellBack };
      } catch (e) { lastError = e.message || String(e); }
    }
    return { ok: false, dir: candidates[0] || '', fellBack: false, error: lastError };
  }

  /** 只返回 key 的遮罩形式，绝不把完整 key 交给渲染进程以外的任何地方 */
  maskedCangyuanKey() {
    const k = this.getProviderKey('cangyuan', 'video');
    if (!k) return '';
    if (k.length <= 10) return 'sk-••••';
    return k.slice(0, 6) + '••••••••' + k.slice(-4);
  }
  maskedKey() {
    const k = this.apiKey;
    if (!k) return '';
    if (k.length <= 10) return 'sk-••••';
    return k.slice(0, 6) + '••••••••' + k.slice(-4);
  }
}

module.exports = { Store, readJson, writeJson, normalizeAccountAccess };

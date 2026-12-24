const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('get-state'),
  checkFfmpeg: () => ipcRenderer.invoke('check-ffmpeg'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  downloadUpdate: (asset) => ipcRenderer.invoke('download-update', asset),
  saveKey: (key) => ipcRenderer.invoke('save-key', key),
  clearKey: () => ipcRenderer.invoke('clear-key'),
  setOb: (patch) => ipcRenderer.invoke('set-ob', patch),
  selfCheck: () => ipcRenderer.invoke('self-check'),
  openZzai: () => ipcRenderer.invoke('open-zzai'),
  pickVideo: () => ipcRenderer.invoke('pick-video'),
  pickVoice: () => ipcRenderer.invoke('pick-voice'),
  pickRef: (label) => ipcRenderer.invoke('pick-ref', label),
  pickOutputDir: () => ipcRenderer.invoke('pick-output-dir'),
  resetOutputDir: () => ipcRenderer.invoke('reset-output-dir'),
  createTasks: (draft) => ipcRenderer.invoke('create-tasks', draft),
  updateTask: (id, patch) => ipcRenderer.invoke('update-task', id, patch),
  deleteTasks: (ids) => ipcRenderer.invoke('delete-tasks', ids),
  duplicateTask: (id) => ipcRenderer.invoke('duplicate-task', id),
  clearDone: () => ipcRenderer.invoke('clear-done'),
  exportCsv: () => ipcRenderer.invoke('export-csv'),
  openOutput: (id) => ipcRenderer.invoke('open-output', id),
  openOutputDir: () => ipcRenderer.invoke('open-output-dir'),
  startTask: (id) => ipcRenderer.invoke('start-task', id),
  acknowledgeUnknown: (id) => ipcRenderer.invoke('acknowledge-unknown', id),
  stopTask: (id) => ipcRenderer.invoke('stop-task', id),
  getTaskDetail: (id) => ipcRenderer.invoke('get-task-detail', id),
  previewSegments: (videoPath, duration, opts) => ipcRenderer.invoke('preview-segments', videoPath, duration, opts),
  // 新界面用：平台总余额（账户令牌）/ 预估 / 探查 / 文件选择 / 画质提升 / 视频反推 / 下载成片
  saveAccountAccess: (provider, token, userId) => ipcRenderer.invoke('save-account-access', provider, token, userId),
  clearAccountAccess: (provider) => ipcRenderer.invoke('clear-account-access', provider),
  getAccountBalance: (provider) => ipcRenderer.invoke('get-account-balance', provider),
  getAccountBalances: () => ipcRenderer.invoke('get-account-balances'),
  estimateGen: (opts) => ipcRenderer.invoke('estimate-gen', opts),
  quoteExternal: (opts) => ipcRenderer.invoke('quote-external', opts), // omni/外部线报价同源（models.quoteExternal）
  probeVideo: (filePath) => ipcRenderer.invoke('probe-video', filePath),
  parseDouyinLink: (input, opts) => ipcRenderer.invoke('parse-douyin-link', input, opts),
  pickFiles: (opts) => ipcRenderer.invoke('pick-files', opts),
  pickImage: (title) => ipcRenderer.invoke('pick-image', title),
  submitEnhance: (items) => ipcRenderer.invoke('submit-enhance', items),
  submitReverse: (payload) => ipcRenderer.invoke('submit-reverse', payload),
  previewLegacyRevMigration: (payload) => ipcRenderer.invoke('preview-legacy-rev-migration', payload),
  confirmLegacyRevMigration: (payload) => ipcRenderer.invoke('confirm-legacy-rev-migration', payload),
  getTplDecompose: (tplId) => ipcRenderer.invoke('get-tpl-decompose', tplId),
  runTplDecompose: (payload) => ipcRenderer.invoke('run-tpl-decompose', payload),
  getTplRewrite: (payload) => ipcRenderer.invoke('get-tpl-rewrite', payload),
  runTplRewrite: (payload) => ipcRenderer.invoke('run-tpl-rewrite', payload),
  runSdDirector: (payload) => ipcRenderer.invoke('run-sd-director', payload),
  downloadTask: (id) => ipcRenderer.invoke('download-task', id),
  downloadTasksBatch: (ids) => ipcRenderer.invoke('download-tasks-batch', ids),
  preprocessVideo: (videoPath, opts) => ipcRenderer.invoke('preprocess-video', videoPath, opts),
  mixVideos: (inputs, opts) => ipcRenderer.invoke('mix-videos', inputs, opts),
  saveUserTpls: (list) => ipcRenderer.invoke('save-user-tpls', list),
  setR11GenMode: (mode) => ipcRenderer.invoke('set-r11-gen-mode', mode),
  saveCangyuanKey: (key) => ipcRenderer.invoke('save-cangyuan-key', key),
  saveProviderKey: (provider, group, key) => ipcRenderer.invoke('save-provider-key', provider, group, key),
  clearProviderKey: (provider, group) => ipcRenderer.invoke('clear-provider-key', provider, group),
  clearCangyuanKey: () => ipcRenderer.invoke('clear-cangyuan-key'),
  setCangyuanConcurrency: (n) => ipcRenderer.invoke('set-cangyuan-concurrency', n),
  setTaskConcurrency: (n) => ipcRenderer.invoke('set-task-concurrency', n),
  // 事件订阅返回退订函数：重复绑定不堆积监听（旧版无退订，界面重绑会多份回调）
  onTaskProgress: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const fn = (_e, d) => cb(d);
    ipcRenderer.on('task:progress', fn);
    return () => ipcRenderer.removeListener('task:progress', fn);
  },
  onTaskChanged: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const fn = (_e, d) => cb(d);
    ipcRenderer.on('task:changed', fn);
    return () => ipcRenderer.removeListener('task:changed', fn);
  },
});

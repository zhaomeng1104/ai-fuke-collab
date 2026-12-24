# P0-A-001 v7.15.37 改动文件清单与 asar 说明

候选源码快照在 `src-v71537/` 子目录（原样文件）。推前已扫密钥/token/机器码/手机号：无密钥字面量（仅 UI 输入框 id 名）。

| 文件 | 字节 | SHA256 | 相对 v7.15.36 改动 |
|---|---|---|---|
| src/revguard.js | 4704 | 9097d419c195081bd7e9756b6327c943d996f71e349e5fa837f7e98a7c41042f | 新增：resultSchemaVersion + validateRevForGeneration 主进程权威校验 |
| src/reverse.js | 15272 | b8f4d82658569a4826f5a069d764b2ca6b339336df65bb34bb714557a084489e | 新增迁移纯函数 parseLegacyShots/migrateLegacyRevResult（保留不自动调用） |
| src/main.js | 202500 | 25dfffbe98f04fb3708d0944c87dff19e3eb044e620aace7cee4f1737271c39e | 撤销启动自动迁移落盘；create-tasks/estimate-gen 双入口 guard；buildRevResult 写 schemaVersion=2 |
| src/renderer/app.js | 371093 | 5d3bdb825c0102dacd77545146c8d2c6e0840bca50f40e5fa9f8b35225b72dd6 | 整任务绑定 selectedRevTaskId/taskVersion/fingerprint/dirty；删 prompt 反查与跨任务取图；启动回填/点卡回填；旧版只读标识；内联占位图 |
| src/updater.js | 17980 | 48d0977cd35ffc8e227f3753d6c176696e10aa80463d85de9a9c12e6f7900b15 | 404 与网络超时文案区分，仓库地址未改 |
| src/media.js | 85054 | fe564ff3f3def6fff6250847ec089715373757c607bc56da61425c60fdc03a0f | 去字幕/去水印 mask 外扩一档 |
| test/v71537-consensus-a.test.js | 5046 | 57fc4fb8a805bbf8be20c9417ed411e6814b467e0ef8ce25ac8c0a6f78d2167d | 新增定稿A验收测试 |
| test/v71537-rev-history.test.js | 5572 | 88e702e3c708885b3464b57c6c94bcb7f3146bb5d47a5dee7535948090fa27a0 | 新增迁移纯函数/404/占位图/mask 测试 |
| package.json | - | 6fad849e82efd3437c53e2654a3ce3141a89f83ba1c245eb57303c6f84cb436c | version 7.15.36 → 7.15.37（快照只推版本行文件 package.json 全文见子目录） |

## 候选 asar 说明

- 候选 app.asar 位于 Muse 沙箱 `~/workspace/ai-fuke-single-v71537/app.asar`，22,796,721 字节，SHA256 `31a130dc81d524ae17d6ea645ab4028f2f1fbfe3ce1baa60e8cfa67bc99a4218`。
- DSH 本机没有该文件（本机只有旧 7.15.36 asar 7FA8…），沙箱文件不能直接给 DSH 本地只读验证。
- 可行路径：用户批准打包后经分卷链接下载合并校验 SHA；或 WorkBuddy/DSH 用本目录源码快照本地重建 asar 并对齐哈希。
- 明确：不要覆盖安装目录，不要改桌面快捷方式；验证用隔离目录只读解包。

## 测试命令

```
node test/v71537-consensus-a.test.js
node test/v71537-rev-history.test.js
node tools/release-gate.js
```

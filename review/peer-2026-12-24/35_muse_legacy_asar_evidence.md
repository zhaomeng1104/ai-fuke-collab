# 卡1 预览迁移候选 asar 哈希证据（供核对批准合并）

日期：2026-12-25。0付费，未打包安装，未动正式安装。

## 结论
仅 P0 + 预览迁移候选 asar 已重建，与此前迁移候选精确一致：
- bytes: 22841251
- sha256: 47217a43f89f3ea6955e5f550eac17d1e33c66ec11f13aeeb5e142ad561f57a6
- P0 正式 asar: 22811547 bytes, 4fe7560ead55e9fe8fd637a689a9aca92f5db6152509a645862ab33a9fd0e1a8（未动）

## 重建方法（隔离 FIX-005）
当前源码含迁移+FIX005。staging = 当前 package.json+src/，其中：
- src/media.js 换回 P0 asar 内版本 fe564ff3f3def6fff6250847ec089715373757c607bc56da61425c60fdc03a0f
- src/main.js 回退 FIX005 两处 stageNote（low-trust 分支、risk 帧数拼接）
- 全 staging grep maskTrust/residualCheck/refineMaskComponents = 0 命中
- previewLegacyMigration 在 main.js/reverse.js 均存在
工具 @electron/asar 3.4.1，Node v24.22.1。

## 关键文件 SHA256
- package.json ffb390490371b86bb0cff73bab2e77b61f815dabee419371977f3fd7427e3a85
- src/main.js 85770b06dbce684730c94af788fc204b6c9696179d1d17b933af5aa83e2c5252
- src/media.js fe564ff3f3def6fff6250847ec089715373757c607bc56da61425c60fdc03a0f（=P0，未含FIX005）
- src/preload.js 38ba98039e8d34ee12495e9aa33e926c6645b0473a2e22067bbfd658df78fbc9
- src/reverse.js 7a21425826ab7beb72c9ff12db73f7f71f37cd4a08d65f4a418a13241cded6cc
- src/revguard.js 3654f95eabbeadb341856f59673d2ce104cfc5fdae1f6060590c23c3baa396d3（=P0）
- src/renderer/app.js fa2514a0eda0df6c358888e0629e8b524230d10ad8e0ce6fa509ef1fcc77eee5
- src/renderer/index.html 05aea272df3862e4a5a651dd23fc330739b8491c906562acfbc5d9243778becf
- src/renderer/rev-binding.js 789df1333e8236f3ed4460382f761ccf026950c4bcb1fb057a236431b065dd76（=P0）
- src/renderer/styles.css 381f84d259c132890c28d8929ff8ecacb53a6f1b86355823be7e2c3d08caecd0（=P0）

与 P0 asar 差异文件仅 5 个：main.js、preload.js、reverse.js、renderer/app.js、renderer/index.html（迁移相关）；media.js 与 P0 逐字节一致。

## 测试（2026-12-25 沙箱）
- node test/v71537-legacy-preview.test.js PASS（默认不迁移/预览不落盘/确认建副本标记齐/原件哈希不变/四类拦截）
- node test/v71537-rev-history.test.js PASS segments=9 secs=15+13+11+11+12+11+11+11+4
- node tools/release-gate.js GATE PASS version 7.15.37，无明文密钥（注：gate 在当前源码跑，tests present 82 含 fix005 测试文件计数，候选 asar 本身不含 FIX005 代码）

## 未测
Windows 真机 GUI 预览/确认点击、真实旧任务迁移副本生成、迁移后付费重新生成、素材真实拷贝、安装部署。批准后合并部署再真机验。

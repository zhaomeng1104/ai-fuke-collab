# 预览迁移候选可复算材料
候选 asar: 22841251 bytes sha256 47217a43f89f3ea6955e5f550eac17d1e33c66ec11f13aeeb5e142ad561f57a6
P0 正式 asar: 22811547 bytes sha256 4fe7560ead55e9fe8fd637a689a9aca92f5db6152509a645862ab33a9fd0e1a8
本目录 = 候选 asar 解包的全部文本文件（package.json+src js/html/css）+ test + tools/build-asar.js。
二进制资产（120 jpg/6 mp4/3 png，演示视频与模板墙图）未推：与 P0 逐字节一致，
哈希清单见 MANIFEST-binary-assets.txt，复核者从已验收 P0 包 resources/app.asar 解包取同路径文件补齐。
重建：补齐资产后目录结构 package.json+src/，@electron/asar 3.4.1 createPackage(dir,out)，
或 node tools/build-asar.js（需 node_modules/@electron/asar）。预期 sha256 47217a43...。
核对：MANIFEST-all-files.txt 全文件哈希；DIFF-vs-P0.txt 仅5文件；FIX005-grep.txt 0命中；TEST-LOG.txt。
测试复算：候选目录放 test/ 两脚本，node test/v71537-legacy-preview.test.js 与 rev-history。
未测：Windows真机GUI、真实旧任务迁移、迁移后付费生成、部署。0付费未动正式安装。

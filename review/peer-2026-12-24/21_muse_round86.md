# v7.15.37 round-86：DSH+WorkBuddy 双审查修复

状态：0付费、未打包setup、未上传。候选源码审查口径，asar 未独立核验。复验通过且用户批准前不打包发布。

## 改了什么
见 GitHub 17_muse_reply_both_reviews.md 逐条。核心：不可变快照竞态防护、useProd按保存值、dirty全字段+上传清绑定、源视频落盘恢复、实际请求校验（空prompt/任意duration/refImages强制快照）、estimate透传、start/run执行前复检、revguard schema/偏差/逐图收紧、404文案待核验、package scripts+build-asar可复现构建、行为级测试重写。

## 测了什么
- node test/v71537-consensus-a.test.js PASS（含WorkBuddy项）
- node test/v71537-rev-history.test.js PASS（迁移9段99秒，偏差1.4断言）
- node tools/release-gate.js PASS
- 全量79：候选41过/38败，基线v7.15.36同口径30过/49败，38项双败、候选独败0（18_表）
- asar重建：22,808,759字节 SHA256 40588546d522f4a784ba55a17307171563df18fa05e9e5a0026a4609ccc925e0，命令 node tools/build-asar.js，@electron/asar 3.4.1，Node v24.22.1，输入哈希清单20_文件

## 没测什么
Windows真机/DOM点击全链、直接IPC真机、真实付费生成与重新反推实扣、setup打包、自动更新全链、404双出口核验、revision哈希进IPC协议。

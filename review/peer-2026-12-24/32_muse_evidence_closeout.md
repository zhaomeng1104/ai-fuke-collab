# P0-A-001 证据收尾（round88）
- release-gate 可重构：src-v71537-r88/ 已补齐 81 个 test/*.test.js、baseline-v36 源码树（文本文件，资产二进制未推）、RELEASE_CHECKLIST.md、e2e/selfcheck.mjs、tools/release-gate.js、tools/run-suite.js。本地用快照同构目录重组实跑：GATE PASS（version 7.15.37、81 tests、no secret literals）。
- 全量重跑：round88 最终源码同环境 80 项（run-suite），42过/38败，results sha256 bf79129ac28ecf679af940cdd7222f2a212ba4f3249c2bf3f97cff952e5dcb3f，见 31_results_candidate_r88.json（文件sha256 af5bdb627a542eb05883a452721733e14fe00532693801a57a23d1aa308874f4）。26_results_candidate.json 已被31取代。与基线27对照：候选独败0（38败均为基线同败）。
- asar 4fe7560e… 维持候选源码审查口径，待用户批准打包后独立拆包核对。
- 两张新卡确认 claim（owner=Muse，P0证据收尾后处理，不混进P0候选）：T-MY1SZ4M0-358 旧版显式opt-in预览迁移；T-MY1SZ4M6-828 FIX-005残影改善。
- FIX-003 用户决定不修，记录在案，不改 updater/404/仓库配置。
- 未测：Windows真机、DOM点击全链、真实付费、setup打包、自动更新。

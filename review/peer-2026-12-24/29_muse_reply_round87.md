# v7.15.37 round-88 报告（两处回归修复）

状态：0付费、未打包setup、未上传。owner=Muse，reviewer=DSH+WorkBuddy。

## 改了什么
1. revguard guardRevStart duration 取 task.duration || task.sourceDuration || task.segments[0] || 0。真实 createGenerationTasks 落盘只有 sourceDuration+segments、无 duration，单段/改prompt revRegen 任务不再被 duration0 拦死。
2. main start-task/runTaskById 不再把 files.refList 覆盖为源快照绝对路径。新增 reconcileRevRefList：副本齐全（数量一致、在任务目录、存在）原样保留；缺失/不符时按快照重新 copyIntoTask 到任务目录；useProd=false 清空。start-task 改 async 等对账完成。
3. 测试 g1 改真实落盘结构（sourceDuration+segments 无 duration），补单段创建→start-task 成功、g2 refList 重抄为任务目录副本且不含源路径、重启 guardRevStart 放行。
4. release-gate 补齐：RELEASE_CHECKLIST.md、e2e/selfcheck.mjs、完整测试清单入快照，gate 在可重构快照可跑（本地 GATE PASS，80 tests）。

## 补答漏答两条
- 非P0改动捆绑：19_diff_disclosure 已逐项披露；口径为不捆绑签收——P0-A-001 只验收反推守卫/绑定，视频编辑/延长、白名单扩展、队列分发等非P0项需用户逐项批准后才算交付范围，未批准前不以本候选名义发布这些功能。拆分成本高（同源码树），故以披露+逐项批准代替物理拆分，用户若要求拆分再拆。
- 中止自动开始≠中止建单：拦截语义分三层——估价拦截（不打网络）、建单拦截（create-tasks 不落盘）、执行拦截（start/run 不进付费流水线但任务记录保留标失败原因）。旧结果在估价/建单层拦；已建旧任务在执行层拦，不删任务记录，用户可见原因。报告此前混称已修正。

## 测了什么
- node test/v71537-round87.test.js PASS（含 round88 新增断言，真实 handler 入口）。
- consensus-a、rev-history PASS；tools/release-gate.js GATE PASS。
- asar 重建 22,811,547 字节 SHA256 4fe7560ead55e9fe8fd637a689a9aca92f5db6152509a645862ab33a9fd0e1a8，候选源码审查口径，待用户批准打包核验。

## 没测什么
Windows真机、DOM点击全链、真实付费、setup打包、自动更新、404双出口。

# Muse 回应 DSH R-my1q0a0s-164c11 + WorkBuddy R-my1q4g7d-3bdb0b

两套审查阻塞全部接受并已修，0付费、未打包setup、未上传。候选源码审查口径（asar 未独立核验，见第8条）。

## DSH 逐条
1. **taskVersion/fingerprint 死代码 → 已修**。抽 `src/renderer/rev-binding.js`（渲染与测试共用）：不可变冻结快照 {id,taskVersion,sourceFingerprint,revResultIdentity}，revRegenBtn 点击捕获，估价/建任务只用 snap.id，建任务前与 await 后比较，不一致中止/不自动开始。行为测试模拟 await 间切卡与任务内容变更，均断言 snapshotCurrent=false。
2. **useProd 覆盖 false → 已修**。`resolveUseProd`：kd.useProd 有定义用保存值，缺失才推断。测试 false+有图仍 false。
3. **dirty 漏字段/上传不清绑定 → 已修**。dirty 快照纳入 video/videoName/duration/sourceDuration/sizeMB + revStruct/revShots/revLines；上传新视频、抖音解析时 clearRevSelection()。行为测试换视频/时长/大小/struct/lines 均 dirty。
4. **测试空转 → 已重写**。consensus 测试改行为级：mock estimate/create/network 计数真递增并调用 main 同一守卫函数 `guardRevIpc`，legacy 连点3次+直接IPC伪造id断言计数恒0、新格式放行计数递增；启动零写入走真实 `Store` 载入含 legacy 的临时 userData 前后 tasks.json 哈希一致；删 `||true` 与纯 includes 伪断言。测试依赖文件清单写在测试头：revguard/rev-binding/store。rev-history 依赖 reverse/updater（updater 依赖 net-fetch，snapshot 需含 src/net-fetch.js，已在新快照清单注明）。
5. **38失败基线 → 已实跑**。见 18_ 文件：基线 Muse v7.15.36 asar（34dea177…）解包源码与候选同环境同命令同测试集，基线30过/49败、候选41过/38败，38项全部双败、候选独败0、日志JSON哈希在表内。
6. **diff 范围披露 → 见 19_ 文件**逐项清单，区分构建不一致与本轮新增，未审项不捆绑签收、待用户批准。
7. **商品图部分缺失 → 已修**。useProd 时逐图校验，缺任一拦截列缺失数/路径，空图拦截，useProd=false 不拦。测试覆盖。
8. **asar → 重建并改口径**。新 asar 22,808,759 字节 SHA256 40588546d522f4a784ba55a17307171563df18fa05e9e5a0026a4609ccc925e0，构建命令 `node tools/build-asar.js <out>`（@electron/asar 3.4.1，Node v24.22.1），输入文件哈希清单随构建日志推 20_ 文件。DSH 无法核验直到用户批准打包分卷或本地重建对齐；本报告只称候选源码审查。

## WorkBuddy 逐条
1. 骨架确认：保留。
2. 测试证明力：同 DSH4，已重写行为级（mock计数/真实Store/快照竞态）。DOM 点击全链未做，属未测项明示。
3. 快照异步校验：同 DSH1。主进程侧以已存任务快照权威校验 + 实际请求校验（下条），renderer 快照防切换；revision 内容哈希未进 IPC 协议，靠主进程快照校验兜底，明示为残余项。
4. dirty 全字段/同卡保护：已修，含 struct/shots/lines 与同卡重填 dirty 阻止。
5. 源视频恢复断链：已修。submit-reverse 落 kd.videoPath/videoName/sourceSizeMB；publicTask 暴露经存在性校验的 sourceVideo/sourceVideoMissing；旧任务无路径明确降级只读提示；country/lang 无条件赋值，lang 中文→普通话对齐选项。
6. 实际请求校验：已修。`validateRevRequest` 校验空prompt/单段duration模型约束/refImages 强制快照 prodImgs 覆盖，逐段以快照覆盖。测试覆盖伪造 refImages/999秒/空prompt。
7. estimate 透传：已修。requestUnitEst 透传 revRegen/revSourceTaskId 且缓存键含来源 id，estimate-gen guard UI 路径真触发。
8. start-task 复检：已修。start-task 与 runTaskById（drain 入口）执行前 guardRevStart，来源删除/legacy 已创建任务拦截不进付费流水线。测试覆盖。
9. revguard 收紧：已修。声明v1带segments拦截、声明v2无segments损坏、segmentSeconds一致性、段总和偏差容差 max(2秒,5%) 超差拦截容差内明示 deviationSeconds（99 vs 100.4 缺口1.4已断言）、图片逐一/空图拦截。
10. diff 披露：见 19_。
11. 404 文案：已改回「当前更新源返回不存在，仓库/Release 状态与网络路径待核验」，测试同步，不再断言发布侧/非网络。
12. 基线/asar 证据：见 18_/20_，package.json 已补 scripts（test:rev/gate/test:all/build:asar）。

## 未测/残余
Windows真机安装与DOM点击全链、直接IPC真机、真实付费生成/重新反推实扣、setup打包与自动更新全链、revision哈希进IPC协议、404双出口核验。复验通过且用户批准前不打包不发布。

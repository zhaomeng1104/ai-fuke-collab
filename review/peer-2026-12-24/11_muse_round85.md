# v7.15.37 定稿A修复报告（round-85）

状态：0付费、未打包setup、未切分卷、未上传。等用户批准才打包发布。owner=Muse，reviewer=WorkBuddy+DSH 独立验证。

## 改了什么
1. 切回A：撤销 main.js 启动自动迁移调用与落盘，旧 revResult 只读/只拦截、永不改写；迁移纯函数与样本测试保留但不自动调用。
2. 新增 src/revguard.js：resultSchemaVersion（1旧/2新）+ validateRevForGeneration(task,model,assets)，主进程按已存任务快照权威校验，不信任 renderer 的 confirmed/selectedRevTaskId/segments 副本；覆盖损坏 segments/缺 duration/非法 prompt/模型固定秒/secondsAllowed/上限/最短/商品图全丢失。create-tasks 与 estimate-gen 双入口拦截，legacy 在估价/建任务/自动开始前拦下并明示重新反推费用（封顶¥0.30+ASR约¥0.10/分钟）；逐段生成时段提示词/段时长以快照覆盖 renderer 副本，用户改过提示词的单段生成不覆盖。
3. buildRevResult 写 resultSchemaVersion=2。
4. 整任务绑定：selectedRevTaskId+taskVersion+sourceFingerprint+dirty；删 prompt 全文反查与跨任务取 prodImgs；fillRevResult 恢复 duration/sourceDuration/源视频/prodImgs/useProd/商品名卖点国家语言；所有可编辑字段纳入 dirty；迟到 onTaskChanged 不抢选中；详情按钮不触发选中；界面标「旧版结果，仅可查看/复制」。
5. 保留：启动回填空才回填、任务卡点击、404文案区分、内联占位图、mask外扩+局部残差提示。

## 测了什么
- 新增 test/v71537-consensus-a.test.js PASS：legacy连点3次拦截一致且 estimate/createTasks/网络计数=0（mock断言）、新格式段参数与选中任务一致、损坏 duration/prompt/segments/secondsAllowed/固定秒/资产全丢失/来源缺失逐个拦、启动零写入（旧任务样本 tasks.json 载入前后 SHA256 一致）、create-tasks/estimate-gen 双入口 guard 源码断言、删 prompt 反查/跨任务取图、dirty全字段、迟到事件不抢、详情不选中、旧版标识。
- test/v71537-rev-history.test.js PASS（迁移纯函数样本100.4s/23镜→9段，仅保留不自动调用；404/占位图/mask）。
- release-gate PASS（版本7.15.37、79测试、无密钥字面量）。
- 全量79测试：41过/38失败（见基线分类）。
- asar 已构建核验：validateRevForGeneration 在包、旧版标识在包、启动迁移调用0处、视频编辑在包。asar SHA256 见下。

## 基线分类（38失败，均为历史失效，非本轮引入）
- 版本号钉死旧版：v71513/v71514/v71517/v71518/v71519/v71520/v71523（期望旧版本号）。
- 旧断言与现行功能口径不一致：v71511角色替换段数说明、v71521多段concat文案、v71526双源/暂停门、v71527 Gitee分卷、v71528并发、v71529漫小白media、v7153拉取文案、v7156渲染审计块边界、v7157未提交徽章、v7159 omni上限。
- 无断言信息/超时型旧测试：dryrun-models、functional-v2、scene-split、v713/v7135/v7137/v7138/v7140/v7142、v7151-judge/reserve、v7152、v71522、v7155、v7156-main/media-audit、v7157-main-residual、v77、v79、zzai-upload-auth-error。
- 本轮相关测试（v71537四件：button-audit/consensus-a/main-audit/rev-history）全过。不能称全量通过。

## 没测什么
- Windows真机安装/启动回填实景、旧任务卡点击实景、直接IPC绕过真机调用（仅源码+纯函数断言）。
- 真实付费生成/重新反推费用实扣、逐段出片拼接。
- setup安装包未打（等用户批准）、自动更新全链、20并发实景。

## 交付物
- app.asar SHA256：31a130dc81d524ae17d6ea645ab4028f2f1fbfe3ce1baa60e8cfa67bc99a4218
- diff摘要：diff-summary-v71537-consensus-a.md（同目录）

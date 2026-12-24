# AI批量复刻 v7.15.36 故障排查与零付费验收报告

- **排查日期**：2026-12-24
- **被测软件**：AI批量复刻 7.15.36（`<install-dir>/AI批量复刻.exe`）
- **安装包**：`<install-dir>/resources\app.asar`
- **app.asar SHA-256**：`7FA8B32568ABA5AA5D5B335170A0892951CBB2D931209EA930B73887FF4E3AB5`
- **运行环境**：Windows，Electron 45.6.0 / Chrome 156
- **排查方式**：读取真实任务数据定位问题；用独立测试配置启动同一安装包复现；零付费界面/弹窗/校验扫描；3 条本机免费任务实跑
- **数据安全**：没有改动真实设置、真实 `tasks.json` 或输出成片；测试配置、测试任务副本均已删除。报告中的截图来自隔离实例。

---

## 一、结论摘要

| 优先级 | 问题 | 状态 |
|---|---|---|
| P0 必修 | 「视频反推」历史结果重启后不回填，点任务卡也没反应，重新生成入口因此不可用 | 已复现，待修 |
| P0 必修 | 旧版反推结果没有 `segments` 字段，不兼容新版逐段生成；走入旧兜底逻辑后裁出的提示词仍错误 | 已用旧数据模拟证实，待修 |
| P1 必修 | 「检查更新」实测 GitHub、Gitee 均返回 HTTP 404，取不到版本信息 | 已复现，待核查地址/仓库 |
| P2 视觉修复 | 任务卡占位缩略图 `assets/thumb-placeholder.jpg` 不在安装包内，显示裂图 | 已确认，待修 |
| 质量改进 | 本机去水印/去字幕完成后，高对比合成样本中仍有肉眼可见修补痕；自动质检仍报告 SSIM 0.998 / ok | 实测观察，非崩溃故障 |

已排除、不需要再修：旧版模板生视频的漫小白 `HTTP 400：Expected a media role and URL`（v7.15.27 的旧问题，当前 7.15.36 已修）；去水印、去字幕、角色替换三页的演示视频（隔离实例中正常自动静音循环播放）。

> **互评后的范围勘误（2026-12-24 23:10）**：本报告的全部结论只对应安装目录 `<install-dir>/resources\app.asar`，SHA-256 `7FA8B32568ABA5AA5D5B335170A0892951CBB2D931209EA930B73887FF4E3AB5`。Muse 发出的同名 7.15.36 包 asar 哈希不同（其矩阵还含视频编辑、视频延长、上传商品图等本报告未测功能）；跨哈希只可参考线索，**不得互引通过结论**。对齐 asar SHA 是验收的必要条件，不是充分条件。三方互评记录与最终 P0 定稿见 `ai-office/decisions/2026-12-24-P0-consensus.md`。FIX-006（交付物必须标 asar SHA）已追加。

---

## 二、P0：视频反推历史结果重启后不回填

### 2.1 现象

真实任务数据里有一条已完成的反推任务：

| 字段 | 值 |
|---|---|
| 任务 ID | `tmy19z84cr5jdnz` |
| 名称 | 视频反推 · 微信视频2026-12-24_160334_925.mp4 |
| 完成时间 | 2026-12-24 16:03 |
| 源视频时长 | 100.38 秒（100.4 秒） |
| 状态 | done |
| 保存的提示词 | 约 2004 字符，`revResult.prompt / structure / shots / lines / frames` 均在 |

但软件在 20:00 重启后（使用隔离配置加载 `tasks.json` 的副本）：

1. 进入「视频反推」页：提示词、内容架构、分镜语言、对白字幕全为空；
2. 「我的反推任务」里能看到这张已完成任务卡，但点击卡片没有反应；
3. 点「详情」只显示标题、状态、模型、时长、预计费用，没有反推内容；
4. 点「用反推结果重新生成」，提示：**“提示词为空：请先在上方填好反推提示词再重新生成”**。

![重启后视频反推页为空并提示提示词为空](qa-rev-empty-toast.png)

### 2.2 根因定位

- `fillRevResult()` 定义在 `cur/src/renderer/app.js:2739`，负责把 `revResult` 填进页面；
- 全文件唯一的调用在 `app.js:5028` 的 `window.api.onTaskChanged` 回调里，即**只有反推任务在本次运行中刚刚完成时**才会触发；
- 启动时从 `tasks.json` 载入已有任务之后，没有调用 `fillRevResult`；
- 任务卡模板发出的是 `<div class="task-item" data-task="...">`（`app.js:2551`），但全局点击委托选择器（`app.js:3587`）没有 `[data-task]`，也没有其它针对 `.task-item` 的点击监听。因此点击卡片不会回填或选中结果；
- 多页预览框文案写着“在下方任务列表里点一张卡片，这里会显示任务信息”，但对应逻辑没有接线。

### 2.3 影响

- 已付费/已生成的反推结果在重启或升级后无法从界面继续查看、复制或用于重新生成；
- 数据没有丢，仍完整躺在 `%APPDATA%\ai-fuke\tasks.json` 的 `revResult` 里，但界面读不出来；
- 用户只能重新跑一次反推（产生费用），属于阻断使用的问题。

### 2.4 建议修法

1. 启动加载任务完成后，自动回填最近一条已完成的反推结果；
2. 给反推任务卡补点击处理：点击已完成的 rev 任务时调用 `fillRevResult(t.revResult)`，并同步恢复该任务的时长等状态；
3. 注意不要覆盖用户正在编辑的提示词（例如先判断 `revPrompt` 为空或用户确认切换）；
4. 验收：重启后进「视频反推」能看到原结果；点击历史反推任务可切换显示；「用反推结果重新生成」不再报“提示词为空”。

---

## 三、P0：旧版反推结果不兼容新版逐段生成

### 3.1 现象

新版「用反推结果重新生成」的逐段模式要求：

```js
rt.kind === 'rev' && rt.revResult && rt.revResult.segments && rt.revResult.segments.length
```

对应 `cur/src/renderer/app.js:4192-4194`。

但 16:03 这条真实旧任务的 `revResult` 属性只有：

```
prompt, structure, shots, lines, linesNote, frames, prodImgs, info, analyzedAt, costEstimate
```

**没有 `segments`、也没有 `segmentSeconds`。** 新版 `buildRevResult()` 会调用 `reverse.compilePromptPack()` 生产 `segments`（`cur/src/main.js:2461-2467`），但那只对升级后新跑出的反推结果有效；没有发现对已存旧结果的迁移逻辑，`reverse.cropPromptForDuration()` 也没有任何调用点。

### 3.2 模拟结果

拿真实旧提示词按当前兜底分支（`app.js:4256-4270`）以 15 秒目标实算，裁完只剩 133 字：

```text
一段15秒9:161080×1920带货短视频（有声）。逐镜：
分镜 1 · 0.0s–16.7s：在堆满绿色罐装产品的货架前，一对身着新疆民族服饰的男女于平视中景镜头下共同托举展示一大罐高蛋白香酥鹰嘴豆。
保持上述分镜顺序、动作与节奏，画面真实自然，不加多余文字。
```

问题仍在：

- 比例/分辨率仍然粘连成 `9:161080×1920`；
- 15 秒任务里仍保留 `0.0–16.7s` 的分镜，结束时间没有重映射；
- 23 镜只剩 1 镜，但只做了文本裁剪，没有新版要求的逐段自包含提示词包与正确时间轴；
- 旧结果的台词没有按镜归位带入。

### 3.3 建议修法

二选一，不能静默走旧裁剪：

- **迁移**：解析旧 `revResult.shots` 的时间区间和描述，重新生成 `segments / segmentSeconds / lock`（建议复用 `reverse.compilePromptPack`，缺失的对白如实留空、不编造）；
- 或**明确拦截**：识别到没有 `segments` 的旧结果时，提示“此结果来自旧版，请先重新反推”，禁用旧兜底生成。

同时应保证 `segments` 各段时长符合所选模型限制；若用户改过提示词，也不要绕过时长/分段校验。

---

## 四、P1：「检查更新」返回 HTTP 404

在隔离实例点击「检查更新」，弹出：

> 查更新失败：查更新失败（GitHub 与 Gitee 国内源都网络不通或访问慢）：github: HTTP 404；gitee: HTTP 404  
> 可手动下载最新版：https://github.com/zhangyuliang1026/ai-fuke-release/releases/latest

相关配置在 `cur/src/updater.js:51-62`：

- GitHub Release API：`https://api.github.com/repos/zhangyuliang1026/ai-fuke-release/releases/latest`
- Gitee：owner `handsome-yout`，repo `handsome-man`

**建议**：核对仓库是否公开、Release 是否已发布、接口/路径是否改名；错误提示区分 HTTP 404（地址或仓库不存在）与网络超时。当前环境下检查更新完全不可用，下载安装链路本身未测。

---

## 五、P2：任务卡占位缩略图缺失

- `cur/src/renderer/app.js:2524`、`2820` 引用 `assets/thumb-placeholder.jpg`；
- 安装包 `src/renderer/assets/` 只有 `demo/` 与 `wall/` 两个目录，没有该文件；v7.15.35 备份里同样没有；
- 隔离实例中反推任务卡的图片 `complete=true, naturalWidth=0, naturalHeight=0`，屏幕上是黑色裂图（见上面的截图）。

**建议**：把占位图补回安装包，或改为内联 SVG/CSS 占位；图片加载失败时隐藏 `<img>`。

---

## 六、本机免费处理实跑结果

用 ffmpeg 生成了 4 秒 / 360×640 / 15fps 的合成测试视频，通过隔离实例实际提交本机任务，而非只点空按钮。输出文件夹重定向到工作区 `aifuke-audit/local-out`，未写用户目录。

| 功能 | 结果 | 输出 |
|---|---|---|
| 画质提升·快速放大（720P/30fps） | 完成，`spent=null`（免费） | 4.0 秒，406×720，30fps，H.264；源 360×640 按高 720 等比放大，宽取偶到 406 |
| 去水印（本机） | 完成，`spent=0`，`postProcessed=true`，质检 `ok / SSIM 0.998` | 4.0 秒，360×640，15fps，H.264 |
| 去字幕（本机） | 完成，`spent=0`，`postProcessed=true`，质检 `ok / SSIM 0.998` | 4.0 秒，360×640，15fps，H.264 |

测试视频：测试画面 `testsrc2`，去水印样本在左上角烧了白色 `LOGO`，去字幕样本在底部居中烧了 `Hello world subtitle`，均带黑色描边。三条任务都出现在对应任务卡和「视频管理」中，`getTaskDetail` 可读，主进程日志和渲染层运行期间均无异常。

### 质量观察（非崩溃故障）

- 去水印后左上角 LOGO 字样被清除，但原位置留有明显**暗色涂抹块**和白色残边弧线；
- 去字幕后底部文字被清除，但原位置仍有**修补涂抹痕迹**；
- 自动质检仍是 `ok / SSIM 0.998`。软件本身已声明“不保证无痕、复杂纹理可能涂抹”，所以这属于需改进的效果边界，但说明全图 SSIM 对局部文字修补的残留不敏感。

对比图片（测试前 → 测试后）：

| 去水印（测试后） | 去字幕（测试后） |
|---|---|
| ![去水印后](local-out/wm-after-frame.png) | ![去字幕后](local-out/sub-after-frame.png) |

原始抽帧见 `fixtures/wm-frame.png`、`fixtures/sub-frame.png`，成片在 `local-out/`。

**建议**：文字边缘 mask 适当外扩覆盖抗锯齿边；增加局部区域的残差质检，不只依赖全图 SSIM；用真实视频复核效果。

---

## 七、已排除的问题

1. **模板生视频 · 漫小白 Kling · HTTP 400 `Expected a media role and URL`**  
   记录：`tasks.json` 任务 `tmy0610h3ljngh80`，2026-12-23 21:25，v7.15.27，两个参考段均被拒。旧版 `manxiaobai.js` 的 `media[]` 额外传了 `type` 字段；当前 7.15.36 的 `buildBody()`（`cur/src/manxiaobai.js:67-90`）只发送 `{ role: 'reference_image', url }`。已用 Node 实调用 `buildBody({modelKey:'manxiaobai-kling', imageUrls:[...]})` 验证没有 `type`，媒体项为 `role/url`。此问题已修，不需要再动。
2. **三页演示视频（角色替换 / 去水印 / 去字幕）**  
   在隔离实例中 `Emulation.setFocusEmulationEnabled` 后视频 `readyState=4`、无 error，`paused=false`，currentTime 持续前进，到末尾 loop。7.15.36 改成的自动静音循环播放正常。

---

## 八、零付费验收覆盖情况

隔离实例使用全新空配置（未配置 API Key、无任务），避免触发任何付费接口。共三批扫描 + 本机任务：

### 8.1 逐页控件扫描 `sweep_generic.json`

- 遍历全部 **16 个导航页**：home / gen / tpl / prod / r11 / frame / rev / enh / swap / wm / sub / videos / pubtpl / tplmgr / funds / power；
- 150 条记录，包括：导航切换（19 次）、可识别的启用按钮点击、模型选择弹窗、每个页面的下拉切换、分段切换、主题切换、公告关闭、令牌入口、只读 IPC 探测；
- **未捕获异常 0、console error 0、水平溢出 0**；
- `frame` 模型字段在没读对标视频时长时 `disabled=true`（文本“待匹配 读到对标视频时长后自动匹配模型”），所以点它不弹模型选择是正确拦截，不计故障；
- 可读 IPC：`getState / checkFfmpeg / selfCheck / getAccountBalances / estimateGen / quoteExternal / getTplDecompose` 均按预期返回（缺 Key/令牌时给明确 error/no-token，不崩）。

### 8.2 校验、弹窗、模型费用扫描 `sweep_targeted.json`

- 171 条记录，0 运行错误、0 溢出；
- **18 个提交/解析入口**空态防护：9 个直接禁用（gen/prod/r11/frame/revStart/enh/swap/wm/sub 提交），其余给出对应明确提示（例如“模板名称必填”“请先上传至少 1 张商品图片”“请先粘贴抖音链接（或分享口令）”“提示词为空…”）；测试前后任务数 **0 → 0**，零付费；
- 模板管理 3 个标签页、画质提升分辨率/模式切换、r11 线路弹窗（6 条线路逐条选择、取消、确认）、API 配置弹窗 23 个空态按钮、模板详情弹窗、固定人物/场景说明、商品 9 套配方/60 种结构、模型切换与费用重算均正常；
- 模型切换：sd/gen/prod 三个页面费用文案随模型改变而变化；rev 页按钮只显示反推费用说明，不随生成模型变，这是页面本身信息展示，不算错误；
- API 配置弹窗空态按钮会给出“key 应以 sk- 开头”“已清除”“请粘贴令牌”等预期提示；未写入任何真实密钥。

### 8.3 补充弹窗验证 `sweep_supp.json`

前一轮脚本里有两个按钮的选择器较宽，实际没点到正确 opener，这轮已单独补验 13 项：

- 首页「如何使用？」(`#sdFixHowBtn`) 确实打开 `sdFixDialog`，知道了/右上角关闭均正常；`#sdFixBtn` 是显示/隐藏固定人物/场景输入区，不是弹窗 opener；
- 商品页 `#prodStructAddBtn` 打开 `prodStructDialog`（60 个结构），确认后提示“已搭配 4 个结构”；
- 商品页 `#prodRecipeBrowseBtn` 打开配方弹窗（9 套），选择后提示“已套用《经典痛点带货》”。

### 8.4 本机免费任务

3 条真实本机任务（快速放大/去水印/去字幕）全部完成，详见第六节；`local_test_results.json` 为原始结果。

### 8.5 本轮没有覆盖、不能写成通过的部分

- 所有真实**付费/联网生成**：视频生成、模板生视频、商品生视频、复刻 1:1、框架复刻、角色替换实际扣费处理、真实反推及新版逐段重新生成的真实出片效果；
- 真实 API Key / 平台令牌 / 余额查询与真实失败退款对账；
- 系统原生文件选择对话框（上传入口通过 `bindPick`/IPC 绑定，本次只做了 DOM 与静态核对，没有实际选取文件验证回填）；
- 「换成品文件夹」「打开成品文件夹」「下载演示视频」等系统级操作；
- 本地 AI 超分（Real-ESRGAN，需独显 Vulkan）；本次只跑了「快速放大」；
- 批量并发、删除/重试/批量下载/任务恢复等写操作；
- 更新包的实际下载与安装（当前连版本信息都取不到）。

---

## 九、建议修复顺序

1. **先修视频反推历史结果回填**：启动回填 + 任务卡点击 → `fillRevResult`；
2. **再修旧反推结果兼容**：迁移 `segments`，或明确拦截旧格式禁止旧兜底生成；
3. 核对并修复「检查更新」的 GitHub/Gitee 地址、仓库公开性和错误提示；
4. 补占位缩略图/改用内联占位；
5. 改进本机去水印/去字幕的 mask 边缘与局部质检。

修复后至少加三条回归：重启后能看到历史反推；旧结果目标 15 秒不会产出错位提示词；同一旧结果用新版规则能得到正确的逐段 `segmentPrompts/segmentSeconds`（或在界面被明确拦截而非静默送单）。

---

## 十、证据文件索引（本目录内）

| 文件 | 内容 |
|---|---|
| `cur/` | 当前安装 `app.asar` 解包源码（SHA-256 与安装包一致，167 个文件） |
| `prev/` | 上一版 7.15.35 源码，用于比对 7.15.36 的改动 |
| `sweep_generic.mjs` / `sweep_generic.json` | 逐页控件扫描脚本与 150 条原始记录 |
| `sweep_targeted.mjs` / `sweep_targeted.json` | 校验/弹窗/模型费用扫描脚本与 171 条原始记录 |
| `sweep_supp.mjs` / `sweep_supp.json` | 13 条补充弹窗验证 |
| `local_test.mjs` / `local_test_results.json` | 本机任务实跑脚本与结果 |
| `qa-rev-empty-toast.png` | 重启后反推页为空/提示词为空提示截图 |
| `qa-rev-page.png`、`qa-rev-loaded.png`、`qa-rev-detail.png` | 反推页初始/详情复现截图 |
| `fixtures/` | 4 秒合成测试视频及测试前抽帧 |
| `local-out/` | 三条本机任务成片与处理后抽帧 |

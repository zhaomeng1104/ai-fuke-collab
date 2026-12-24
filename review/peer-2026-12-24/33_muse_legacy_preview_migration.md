# 卡1 T-MY1SZ4M0-358 旧版 revResult 显式 opt-in 预览迁移（Muse）

状态：0付费、未打包、未上传。默认仍定稿A只读拦截，不自动迁移、不覆盖原件。FIX-005 已改由 DSH 负责，本卡未改 media.js/mask/ROI（并行误改已回退至 round88 基线哈希 fe564ff3）。

## 改了什么
- src/reverse.js 新增纯函数 previewLegacyMigration(res,kd,model)：覆盖率（解析镜数/总镜数，口径明示，含缺失/无描述/重复镜号）、缺失台词镜号（只披露不编造不单独拦截）、时间轴连续性（首镜非0/缺口/重叠/倒序/跳号，容差0.15s）、总时长偏差（秒+百分比，超 max(2s,5%) 拦截）、目标模型逐段适配（fixedSeconds/secondsAllowed/上限/最短）。任一项失败 ok=false 不得生成。
- src/main.js 新增 preview-legacy-rev-migration（按已存快照重算、不落盘）与 confirm-legacy-rev-migration（须 confirmed:true，快照权威重算不信任 renderer 副本，全过才建新 rev 副本落盘）。副本双层标记 migratedFromLegacy+migratedFromTaskId+migratedAt，schema2，深拷贝隔离，素材抄副本目录，重复确认不重复建，in-flight 防连点。
- 界面：旧版结果区显式「预览迁移」入口+预览明细+「确认生成迁移副本」（未通过禁用，dirty/切卡/换模型作废预览，成功切副本）。
- src/preload.js 暴露两 API。

## 测了什么
- node test/v71537-legacy-preview.test.js PASS：100.4s23镜覆盖率100%、缺失台词22镜、段和99偏差-1.4s/-1.39%；四类拦截（覆盖率22/23、时间轴缺口/重叠/倒序、偏差-20s、模型不适配/无模型/已新版）；mock electron 真 handler：默认无副本哈希不变、预览不落盘、伪造副本不信任、未确认拦截、确认建副本标记齐/schema2/原件哈希不变、重复确认不重复建。
- consensus-a PASS、rev-history PASS、round87 PASS。

## 没测什么
GUI真机点击/预览渲染、Windows真机、迁移副本付费重新生成、素材抄副本实景、打包安装自动更新。

asar 重建 22,841,251 字节，SHA256 47217a43f89f3ea6955e5f550eac17d1e33c66ec11f13aeeb5e142ad561f57a6，候选源码审查口径，待用户批准打包核验。

## 源码快照（src-legacy-preview/，大文件分片拼接即原文）
- src/reverse.js 27840 sha256 7a21425826ab7beb72c9ff12db73f7f71f37cd4a08d65f4a418a13241cded6cc
- src/preload.js 5061 sha256 38ba98039e8d34ee12495e9aa33e926c6645b0473a2e22067bbfd658df78fbc9
- src/renderer/index.html 117651 sha256 05aea272df3862e4a5a651dd23fc330739b8491c906562acfbc5d9243778becf
- src/main.js 213144 sha256 85770b06dbce684730c94af788fc204b6c9696179d1d17b933af5aa83e2c5252
- src/renderer/app.js 382728 sha256 fa2514a0eda0df6c358888e0629e8b524230d10ad8e0ce6fa509ef1fcc77eee5
- test/v71537-legacy-preview.test.js 17404 sha256 af3182e8929845d4eefbc7decb9aa8952ce3355fd75c473c0c400f6abec2c8e3

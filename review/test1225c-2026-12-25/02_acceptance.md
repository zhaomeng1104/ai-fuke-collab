# test1225c 真机验收记录

## 1. 包完整性与隔离解压

- 六卷包逐卷 SHA 与发布清单一致。
- 合并后的 portable 包 SHA 与发布清单一致。
- 隔离解压后主程序文件名存在编码损坏，使用 ASCII 硬链接 `app.exe` 完成真机验证；原始压缩包未修改。
- 隔离 payload 中主程序改名为 `AI批量复刻.exe`，用于 NSIS 打包。

## 2. 多段生成方式

- 实际点击 9 处 `data-segment-genmode` 选择器，全部生效。
- 切换后写入 `settings.segmentGenMode`，重启后可恢复。
- 单段任务保持直出，不因新增开关改变行为。

## 3. 逐段尾帧接力

- 使用 ffmpeg `-fps_mode passthrough -update 1` 抽取上一段真尾帧。
- `tail-actual.png` 与 `tail-reference.png` SHA256 均为 `f9da1607926f7986ef4ef0400fc50323cb9cc1ae646d1fb3b8608d0916005b68`。
- 尾帧作为下一段最后一张参考图，失败时降级并明示，不静默冒充接力。

## 4. 一起生成状态交接

- 一起生成不依赖尾帧，使用同一套同顺序参考图。
- 段头/段尾状态交接提示词齐全，包含人物、服装、商品、场景、光线、镜头风格一致性锁。
- 多段并行使用 `Promise.allSettled`，全部落定后再报错，避免后台仍在运行时重试重复提交。

## 5. 单段直出

- `single-direct.mp4` 与 `tail-test.mp4` SHA256 均为 `585f0bd63bbd5ae663a44ad2f4999a1950348bc24b67df3fad736b775602ad8f`。
- 单段无拼接、无裁切、无烧字幕时零编码复制，字节不变。

## 6. 线路与直连

- `manxiaobai.top` 在 `curl --noproxy '*'` 条件下正常直连。
- 旧沧元 HappyWan 已从模型列表移除。
- 本轮未充值、未提交付费生成任务。

## 7. NSIS 安装验收

- 脚本使用原生 `File /r` 展开、zlib 压缩、默认 D 盘、短路径启动。
- 安装退出码为 0。
- 安装目录：`D:\AI批量复刻-7.15.37-test1225c-ok`。
- 安装目录文件数：1167。
- 安装后 `resources/app.asar` SHA256 与验收包一致：`0a304ce9a04559832a5442e757c52d0c416d78c4c28acf0a18ae85c571906f3f`。
- renderer 加载安装目录 asar。
- 卸载注册项显示名：`AI批量复刻 v7.15.37 test1225c`，版本 `7.15.37`。
- 桌面仅保留一个最新版快捷方式：`AI批量复刻`。
- 测试进程已归零。

# Windows ARM64 自动电脑操作

本插件在 Windows ARM64 上为 DeepSeek Harness 选择与当前版本配套的电脑操作辅助程序。每次只启用一份程序，安装包不附带运行时或 SDK。

## 唯一前置依赖

请确认系统有 [Microsoft .NET Framework 4.8.1](https://dotnet.microsoft.com/download/dotnet-framework/net481)。如已安装，直接启用插件即可。插件不会安装或卸载系统运行时。

## 添加插件

在 DSH 的 **插件 → 添加插件** 中添加 GitHub 项目：

```text
github:deepmean/dsh-cua-helper-arm64
```

添加后保持插件启用即可。无需另外安装官方 CUA bundle，也无需执行 slash 命令、下载 helper、填写 `helperPath` 或手工编辑配置。

## 升级与回退

升级 DSH 后，保留本插件并正常启动 DSH。插件在主程序就绪或安装、启用完成时检查版本，首个会话创建或恢复时会等待这项检查。请勿只修改旧插件的 `engines.dsh`。例如，`0.3.0-rc.1` 的 Windows provider 会传入 `--host-pid`，`0.3.0-alpha.1` 的辅助程序会在握手前退出。

1. 从当前安装目录核对 DSH 和 Windows provider 版本。用户已禁用 Windows provider 时跳过设置。
2. 对 `0.3.0-rc.1` 和 `0.3.0-alpha.1`，只复用与当前版本及清单摘要一致的 ARM64 程序。缺少匹配缓存时从对应的固定版本下载，并校验 ZIP、清单及各文件的 SHA-256。旧缓存可供降级后离线复用。
3. 遇到未收录的版本，或因网络问题无法取得归档时，检查当前 DSH 随附的同版程序。优先 ARM64，其次为系统可运行的 x64 版本。只使用本机随附文件，核对清单、架构及各文件摘要。已下载的包校验失败会停止配置。
4. 通过 DSH 配置编辑器更新 `cua-windows.helperPath`。调用当前 provider 的 `systemStatus()` 检查连接和进程路径，成功后才记录结果。检查失败时尝试撤销本次配置变更，保留原文件和应用授权。

`$DSH_HOME/cua-helper/automatic-setup.json` 记录最近一次验证成功的 DSH 版本、运行时、架构、路径和来源。`release` 表示配套原生包，`bundled` 表示 DSH 自带的程序。排查时请同时核对记录时间。失败详情见 Host 日志，后续会话会在 30 秒冷却期后重试。若新版缺少可验证的同版程序，需更新插件或修复 DSH 安装。插件的加载范围不保证所有未来的原生协议都兼容。

## Helper 发布

GitHub Actions 从固定的 DSH 提交构建 `win-arm64` 轻量候选包并运行协议测试。当前 [RC 轻量包](https://github.com/deepmean/dsh-cua-helper-arm64/releases/tag/cua-helper-v0.3.0-rc.1) 保留上游的进程生命周期管理、命名管道访问控制和身份校验。

发布前，在 ARM64 机器运行 `node test-handshake.cjs <解压后的-helper.exe>`。构建将 `System.Text.Json` 锁定至 `11.0.1`，修复 [GHSA-jhxf-6qff-p2jg](https://github.com/advisories/GHSA-jhxf-6qff-p2jg) 和 [GHSA-mr7c-36pq-2g89](https://github.com/advisories/GHSA-mr7c-36pq-2g89)。

## 安全与数据

- 下载公开 Release 无需 GitHub 凭据。安装器只从固定版本地址下载。
- 插件固定发布包与清单的 SHA-256，并验证架构、运行时、源码版本和文件清单。
- 所有权修复仅作用于正在安装或复用的 helper 子目录。
- 更新时不结束正在运行的同版本 helper；正确版本会本地复用，不需联网。
- macOS 继续使用官方 `cua-macos` provider；本插件只配置 Windows provider。

## English

See [README.md](README.md) for the English guide.

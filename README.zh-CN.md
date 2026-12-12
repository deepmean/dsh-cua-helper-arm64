# Windows ARM64 自动电脑操作

本项目为 DeepSeek Harness 提供原生 Windows ARM64 Computer Use helper，只提供一个轻量版，不附带运行时或 SDK。

## 唯一前置依赖

本版与 DSH **0.3.0-alpha.1** 配套，需要 Windows ARM64 上的 [Microsoft .NET Framework 4.8.1](https://dotnet.microsoft.com/download/dotnet-framework/net481)。已安装 4.8.1 则无需另装；.NET 10 Desktop Runtime 不是本版的依赖。本插件不会自动安装运行时。

## 添加插件

在 DSH 的 **插件 → 添加插件** 中添加 GitHub 项目：

```text
github:deepmean/dsh-cua-helper-arm64
```

添加后保持插件启用即可。无需另外安装官方 CUA bundle，也无需执行 slash 命令、下载 helper、填写 `helperPath` 或手工编辑配置。

## 自动完成内容

插件会在安装或启用完成后自动开始配置；Host 启动后也会在首个 Agent 创建或恢复时补跑。它会：

1. 检查 Windows ARM64 和 .NET Framework 4.8.1。
2. 优先验证并复用已安装的 helper；若缺少或版本不匹配，则从不可变的公开 GitHub Release 下载。
3. 校验归档 SHA-256、helper manifest、完整文件清单及逐文件 SHA-256。
4. 将新 helper 发布到 `$DSH_HOME/cua-helper/win-arm64-framework-<release摘要>-<实例ID>/` 并设置该子树所有者。使用带摘要的独立目录发布，不重命名正在运行的 helper 目录，因此更新时可保留当前进程。旧实例会保留，供仍在运行的 provider 使用。
5. 通过 DSH 配置编辑器按需添加 Windows CUA 组件，并设置 `cua-windows.helperPath`。

成功配置会在本机写入诊断记录 `$DSH_HOME/cua-helper/automatic-setup.json`。插件加载期间只需成功配置一次，并发触发会合并。失败原因写入 DSH Host 日志，后续会话启动会自动重试，最短间隔 30 秒。GitHub 下载超时会明确提示超时。校验或安装失败时保留原有 helper。

## Helper 发布

GitHub Actions 从配套的 DSH 提交构建 `win-arm64` 轻量候选包并运行协议测试。候选包须在 ARM64 真机通过握手和只读能力查询后才发布；安装器固定使用 [正式 Release](https://github.com/deepmean/dsh-cua-helper-arm64/releases/tag/cua-helper-v0.3.0-alpha.1) 的归档与清单摘要。不修改上游命名管道的访问控制或进程身份校验。

发布前，在 ARM64 机器运行 `node test-handshake.cjs <解压后的-helper.exe>`。构建将 `System.Text.Json` 锁定至 `11.0.1`，修复 [GHSA-jhxf-6qff-p2jg](https://github.com/advisories/GHSA-jhxf-6qff-p2jg) 和 [GHSA-mr7c-36pq-2g89](https://github.com/advisories/GHSA-mr7c-36pq-2g89)。

## 安全与数据

- helper 来自公开 Release，无需 GitHub 凭据。
- 插件固定发布包与清单的 SHA-256，并验证架构、运行时、源码版本和文件清单。
- 所有权修复仅作用于正在安装或复用的 helper 子目录。
- 更新时不结束正在运行的同版本 helper；正确版本会本地复用，不需联网。
- macOS 继续使用官方 `cua-macos` provider；本插件只配置 Windows provider。

## English

See [README.md](README.md) for the English guide.

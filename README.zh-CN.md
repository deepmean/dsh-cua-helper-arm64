# Windows ARM64 自动电脑操作

本项目为 DeepSeek Harness 提供轻量级 Windows ARM64 Computer Use helper。helper 采用 framework-dependent 发布，不包含 .NET Runtime；本机不需要安装 .NET SDK。

## 唯一前置依赖

请先安装 [Microsoft Windows Desktop Runtime 10.x ARM64](https://dotnet.microsoft.com/en-us/download/dotnet/10.0/thank-you/runtime-desktop-10.0.15-windows-arm64-installer)。需要的是 **Windows Desktop Runtime**，普通 .NET Runtime 不能替代。本插件不会静默安装 Runtime。

## 添加插件

在 DSH 的 **插件 → 添加插件** 中添加 GitHub 项目：

```text
github:deepmean/dsh-cua-helper-arm64
```

添加后保持插件启用即可。无需另外安装官方 CUA bundle，也无需执行 slash 命令、下载 helper、填写 `helperPath` 或手工编辑配置。

## 自动完成内容

插件会在安装或启用完成后自动开始配置；Host 启动后也会在首个 Agent 创建或恢复时补跑。它会：

1. 检查 Windows ARM64 和 Windows Desktop Runtime 10.x。
2. 优先验证并复用已安装的 helper；若缺少或版本不匹配，则从不可变的公开 GitHub Release 下载。
3. 校验归档 SHA-256、helper manifest、完整文件清单及逐文件 SHA-256。
4. 将新 helper 发布到 `$DSH_HOME/cua-helper/win-arm64-framework-<release摘要>-<实例ID>/` 并设置该子树所有者。使用带摘要的独立目录发布，不重命名正在运行的 helper 目录，因此更新时可保留当前进程。旧实例会保留，供仍在运行的 provider 使用。
5. 通过 DSH 配置编辑器按需添加 Windows CUA 组件，并设置 `cua-windows.helperPath`。

成功配置会在本机写入诊断记录 `$DSH_HOME/cua-helper/automatic-setup.json`。插件加载期间只需成功配置一次，并发触发会合并。失败原因写入 DSH Host 日志，后续会话启动会自动重试，最短间隔 30 秒。GitHub 下载超时会明确提示超时。校验或安装失败时保留原有 helper。

## Helper 发布

GitHub Actions 在 Windows runner 上构建 helper 并运行协议测试。每次构建使用独立、不可变的 Release tag，产物为 `win-arm64` 且使用 `--self-contained false`。用户机器仅下载 helper，不下载 SDK，也不附带 Runtime。

helper 要求 `Microsoft.WindowsDesktop.App 10.*`。如果 Runtime 未安装，Host 日志会记录 Microsoft 官方安装页面；安装 Runtime 后，下一次 Agent 启动会自动继续配置。

## 安全与数据

- helper 来自公开 Release，无需 GitHub 凭据。
- 插件固定发布包与清单的 SHA-256，并验证架构、运行时、源码版本和文件清单。
- 所有权修复仅作用于正在安装或复用的 helper 子目录。
- 更新时不结束正在运行的同版本 helper；正确版本会本地复用，不需联网。
- macOS 继续使用官方 `cua-macos` provider；本插件只配置 Windows provider。

## English

See [README.md](README.md) for the English guide.

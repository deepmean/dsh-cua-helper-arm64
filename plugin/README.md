# Windows ARM64 自动电脑操作配置

适用于 DSH 0.3.0-alpha.1 和 Windows ARM64，要求系统已有 [Microsoft .NET Framework 4.8.1](https://dotnet.microsoft.com/download/dotnet-framework/net481)。本插件不附带或静默安装运行时。

在 DSH 插件管理中添加并启用本 bundle 后，其余步骤自动完成：加载 Windows CUA 组件、检测 Runtime、下载并校验轻量 helper、修正 helper 子树所有者、通过 DSH 配置编辑器写入 `cua-windows.helperPath`。无需执行 slash 命令、手工下载 helper 或编辑配置文件。

安装或启用完成后自动开始；Host 启动后在首个 Agent 创建或恢复时自动补跑。失败会把具体原因和 Runtime 下载链接写入 Host 日志，并在后续会话启动时重试，最短间隔 30 秒。成功记录写在 `%USERPROFILE%\.dsh\cua-helper\automatic-setup.json`。同版 helper 会先本地校验复用，不会为已安装文件联网。

新 helper 发布到带摘要的独立目录 `win-arm64-framework-<摘要>-<实例ID>`，不会重命名或覆盖被 Windows 锁定的运行目录；`helperPath` 会切换到新实例。升级会保留旧实例，供仍在运行的 provider 使用。

Requires DSH 0.3.0-alpha.1 and .NET Framework 4.8.1 on Windows ARM64. After enabling this bundle, helper download, verification, ownership repair, and configuration are automatic.

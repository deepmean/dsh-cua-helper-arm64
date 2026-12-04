# Windows ARM64 自动电脑操作配置

唯一前置依赖：请先安装 [Microsoft .NET Windows Desktop Runtime 10.x ARM64](https://dotnet.microsoft.com/en-us/download/dotnet/10.0/thank-you/runtime-desktop-10.0.15-windows-arm64-installer)。普通 .NET Runtime 不能替代 Desktop Runtime；本插件不会携带或静默安装 Runtime。

在 DSH 插件管理中添加并启用本 bundle 后，其余步骤自动完成：加载 Windows CUA 组件、检测 Runtime、下载并校验轻量 helper、修正 helper 子树所有者、通过 DSH 配置编辑器写入 `cua-windows.helperPath`。无需执行 slash 命令、手工下载 helper 或编辑配置文件。

安装或启用完成后自动开始；Host 启动后在首个 Agent 创建或恢复时自动补跑。失败会把具体原因和 Runtime 下载链接写入 Host 日志，并在后续会话启动时重试，最短间隔 30 秒。成功记录写在 `%USERPROFILE%\.dsh\cua-helper\automatic-setup.json`。同版 helper 会先本地校验复用，不会为已安装文件联网。

新 helper 发布到带摘要的独立目录（例如 `win-arm64-framework-43fbbf2c8c2e-<实例ID>`），不会重命名或覆盖被 Windows 锁定的运行目录；`helperPath` 会切换到新实例。升级会保留旧实例，供仍在运行的 provider 使用。

The only prerequisite is Microsoft .NET Windows Desktop Runtime 10.x ARM64. After adding and enabling this bundle, helper download, verification, ownership repair, and `cua-windows.helperPath` configuration are automatic.

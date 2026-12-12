# Windows ARM64 自动电脑操作配置

适用于 Windows ARM64，要求系统已有 [Microsoft .NET Framework 4.8.1](https://dotnet.microsoft.com/download/dotnet-framework/net481)。本插件不附带或静默安装运行时。

在 DSH 插件管理中添加并启用本 bundle 后，其余步骤自动完成：加载 Windows CUA 组件、检测 Runtime、下载并校验轻量 helper、修正 helper 子树所有者、通过 DSH 配置编辑器写入 `cua-windows.helperPath`。无需执行 slash 命令、手工下载 helper 或编辑配置文件。

安装、启用或主程序就绪后自动检查，首个会话会等待检查结果。DSH `0.3.0-rc.1` 与 `0.3.0-alpha.1` 分别使用配套的轻量 ARM64 包。遇到其他版本或网络故障时，检查 DSH 自带的同版程序，优先 ARM64，其次 x64。校验失败时停止切换。

插件通过当前 provider 验证连接及进程路径后才记录成功。检查失败时尝试恢复原有设置。`%USERPROFILE%\.dsh\cua-helper\automatic-setup.json` 记录最近一次成功时间、DSH 版本、架构、路径和来源。失败原因见 Host 日志，后续会话启动时重试，最短间隔 30 秒。

新 helper 发布到带摘要的独立目录 `win-arm64-framework-<摘要>-<实例ID>`，不会重命名或覆盖被 Windows 锁定的运行目录；`helperPath` 会切换到新实例。升级会保留旧实例，供仍在运行的 provider 使用。

Requires .NET Framework 4.8.1 on Windows ARM64. Setup selects the matching ARM64 release or the verified same-version helper shipped with DSH, then checks the live provider before recording success.

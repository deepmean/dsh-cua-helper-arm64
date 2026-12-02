# Windows ARM64 自动电脑操作配置

本插件仅支持 Windows ARM64。它不携带 .NET Runtime；首次配置前需要安装 Microsoft Windows Desktop Runtime 10.x ARM64。

添加本 bundle 后，在会话中执行 `/cua-helper-setup` 一次即可启动自动配置，无需手工编辑配置文件。

配置命令校验固定 SHA-256 和文件清单，在 `$DSH_HOME/cua-helper/win-arm64-framework` 暂存安装，并仅将该 helper 子树所有者设为当前用户。校验、下载或切换失败时保留旧 helper；下载有超时限制。

macOS 使用官方 `cua-macos` provider，Windows 使用 `cua-windows` provider；本插件不会启用 macOS provider。

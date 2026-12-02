# Windows ARM64 自动电脑操作配置

本插件仅支持 Windows ARM64。它不携带 .NET Runtime；首次配置前需要安装 Microsoft Windows Desktop Runtime 10.x ARM64。

插件从公开 GitHub Release 下载 framework-dependent helper，校验 SHA-256 后放入 `~/.dsh/cua-helper/win-arm64-framework`。在 `cua-windows` 已激活后执行配置动作，插件通过 DSH 配置编辑器设置 `cua-windows.helperPath`。该目录与已有 self-contained helper 并存，因此更新时无需终止正在运行的 helper。缺少 Runtime 时只显示微软官方下载链接，不会静默安装。

macOS 使用官方 `cua-macos` provider，Windows 使用 `cua-windows` provider；本插件不会启用 macOS provider。

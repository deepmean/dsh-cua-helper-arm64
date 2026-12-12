# Windows ARM64 Computer Use helper cloud build

简体中文文档：[README.zh-CN.md](README.zh-CN.md)

This public repository builds the lightweight framework-dependent Windows ARM64
Computer Use helper on GitHub-hosted Windows runners. It does not install the
.NET SDK on the local computer or package the .NET Runtime.

## Build

Open **Actions → Build Windows ARM64 CUA helper → Run workflow**. The workflow
checks out the upstream DSH source at a pinned commit, runs the helper protocol
tests, publishes `win-arm64` with `--self-contained false`, and creates an
Actions artifact for native ARM64 verification. Promote only an artifact that
passes the ARM64 handshake and read-only capability check to a versioned Release.
On the ARM64 machine, run `node test-handshake.cjs <extracted-helper.exe>` before promotion.
The build pins `System.Text.Json` 11.0.1 to address
[GHSA-jhxf-6qff-p2jg](https://github.com/advisories/GHSA-jhxf-6qff-p2jg) and
[GHSA-mr7c-36pq-2g89](https://github.com/advisories/GHSA-mr7c-36pq-2g89).

## Version selection and upgrades

The current [ARM64 build for DSH 0.3.0-rc.1](https://github.com/deepmean/dsh-cua-helper-arm64/releases/tag/cua-helper-v0.3.0-rc.1) supports the Windows provider's `--host-pid` launch argument. The earlier alpha helper exits before the handshake when it receives that argument. Updating the plugin's version requirement alone cannot update the executable.

Setup resolves the Host and Windows provider from the running installation and requires matching versions. For `0.3.0-rc.1` and `0.3.0-alpha.1`, it checks the cache for the exact ARM64 release before downloading its pinned archive. It checks the archive, manifest and each payload file against SHA-256 digests. Downgrades can reuse the matching cached release offline.

For other releases or a network failure, the plugin looks for an exact-version helper supplied with the installed Windows provider. It checks the architecture and file inventory, preferring ARM64 over x64 under emulation. Download integrity failures stop setup. If no verified program matches, update the plugin or repair the DSH installation. The plugin's load range does not guarantee compatibility with future native protocols.

After selecting the helper the plugin checks `cuaAccess.systemStatus()` and the running executable path. A failed check triggers rollback of the plugin's edits. `$DSH_HOME/cua-helper/automatic-setup.json` records the last verified DSH version, architecture, helper path and source (`release` or `bundled`).

If the required .NET Framework is missing, the Host log records the official download
URL and setup leaves the existing provider configuration unchanged.

## One-click DSH bundle

Prerequisite: [Microsoft .NET Framework 4.8.1](https://dotnet.microsoft.com/download/dotnet-framework/net481) on Windows ARM64.

Add `github:deepmean/dsh-cua-helper-arm64` through DSH **Plugins → Add plugin**
and leave it enabled. Everything else is automatic: the plugin loads the Windows
Computer Use components, downloads and verifies the helper, fixes ownership only
inside its helper folder, and sets `cua-windows.helperPath` through DSH's editor.
No slash command, manual helper download, GitHub credential, or configuration edit
is required. The .NET Runtime is not included or silently installed.

Setup starts after installation or activation completes and at Host readiness.
The first Agent creation or resume waits for pending setup.
Successful setup is shared across sessions; failed setup is reported in the Host
log and retried on a later session start (with a 30-second cooldown).

A helper update is installed in a sibling directory named with the release digest.
The provider then switches to the verified instance. The old directory stays
available to any helper process still using it.

## Windows named-pipe security

The build uses the pinned upstream pipe ACL and user/process identity checks unchanged.

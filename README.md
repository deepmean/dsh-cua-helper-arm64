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

## Install the artifact

The immutable lightweight release is available without GitHub credentials:

<https://github.com/deepmean/dsh-cua-helper-arm64/releases/download/cua-helper-v0.3.0-alpha.1/cua-helper-win-arm64-framework.zip>

The helper targets DSH 0.3.0-alpha.1 and uses .NET Framework 4.8.1 on Windows ARM64.
The .NET 10 Desktop Runtime is not required. The plugin
automatically detects that prerequisite, downloads the pinned immutable Release
under a bounded timeout, verifies the archive and exact manifest file inventory,
and configures the provider.

Manual extraction, when needed, uses a separate stable local folder:

```text
%USERPROFILE%\.dsh\cua-helper\win-arm64-framework\
```

That folder is the legacy location. The setup bundle reuses it when it matches
the pinned release. New installations use the digest-named directory described
below. The bundle writes the chosen path through the DSH configuration editor.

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

Setup starts after installation or activation completes. After a Host startup,
the first Agent creation or resume automatically completes any pending setup.
Successful setup is shared across sessions; failed setup is reported in the Host
log and retried on a later session start (with a 30-second cooldown).

A helper update is installed in a sibling directory named with the release digest.
The provider then switches to the verified instance. The old directory stays
available to any helper process still using it.

## Windows named-pipe security

The build uses the pinned upstream pipe ACL and user/process identity checks unchanged.

# Windows ARM64 Computer Use helper cloud build

简体中文文档：[README.zh-CN.md](README.zh-CN.md)

This public repository builds the lightweight framework-dependent Windows ARM64
Computer Use helper on GitHub-hosted Windows runners. It does not install the
.NET SDK on the local computer or package the .NET Runtime.

## Build

Open **Actions → Build Windows ARM64 CUA helper → Run workflow**. The workflow
checks out the upstream DSH source at a pinned commit, runs the helper protocol
tests, publishes `win-arm64` with `--self-contained false`, and creates an
immutable Release tag unique to that workflow run and attempt.

## Install the artifact

The immutable lightweight release is available without GitHub credentials:

<https://github.com/deepmean/dsh-cua-helper-arm64/releases/download/cua-helper-build-46812970377-1/cua-helper-win-arm64-framework.zip>

The helper requires the Microsoft Windows Desktop Runtime 10.x ARM64. The plugin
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

The helper is framework-dependent. Install the official Microsoft ARM64 Desktop
Runtime before setup. If it is missing, the Host log records the official download
URL and setup leaves the existing provider configuration unchanged.

## One-click DSH bundle

Prerequisite: install [Microsoft Windows Desktop Runtime 10.x ARM64](https://dotnet.microsoft.com/en-us/download/dotnet/10.0/thank-you/runtime-desktop-10.0.15-windows-arm64-installer).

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

## ARM64 elevation fix

The workflow removes `PipeOptions.CurrentUserOnly` only from the helper's two
client-side named-pipe connections. The server keeps its current-user ACL. This
avoids the .NET Windows check comparing an elevated token's `Owner` group with
the actual user SID, while retaining the server-side user boundary.

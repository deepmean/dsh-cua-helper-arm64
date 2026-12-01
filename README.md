# Windows ARM64 Computer Use helper cloud build

This repository builds the Windows ARM64 Computer Use helper on GitHub-hosted
Windows runners. It does not install the .NET SDK on the local computer.

## Build

After creating this repository on GitHub and pushing these files, open
**Actions → Build Windows ARM64 CUA helper → Run workflow**. The workflow
checks out the upstream DSH source at a pinned commit, runs the helper protocol
tests, cross-publishes `win-arm64`, and uploads `cua-helper-win-arm64` as an
Actions artifact.

## Install the artifact

Download and extract the artifact to a stable local folder, for example:

```text
%USERPROFILE%\.dsh\cua-helper\win-arm64\
```

Set the `helperPath` property on the profile's `include:cua-windows` entry to
the absolute path of `dsh-cua-windows.exe`, then reload the `cua-windows`
plugin. The helper path should remain outside the DSH installation directory
so it survives DSH upgrades.

The helper executable and runtime files are produced by the upstream
self-contained publish. The local machine only downloads the resulting helper
artifact; it does not need the .NET SDK.

## ARM64 elevation fix

The workflow removes `PipeOptions.CurrentUserOnly` only from the helper's two
client-side named-pipe connections. The server keeps its current-user ACL. This
avoids the .NET Windows check comparing an elevated token's `Owner` group with
the actual user SID, while retaining the server-side user boundary.

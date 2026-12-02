# Windows ARM64 Computer Use helper cloud build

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

The helper requires the Microsoft Windows Desktop Runtime 10.x ARM64. The DSH
setup command detects that prerequisite, downloads the pinned immutable Release
under a bounded timeout, verifies the archive and exact manifest file inventory,
and configures the provider.

Manual extraction, when needed, uses a separate stable local folder:

```text
%USERPROFILE%\.dsh\cua-helper\win-arm64-framework\
```

The helper path is `%USERPROFILE%\\.dsh\\cua-helper\\win-arm64-framework\\dsh-cua-windows.exe`.
The setup bundle writes this path through the DSH configuration editor; users
do not need to edit `cordis.patch.yml`.

The helper is framework-dependent. Install the official Microsoft ARM64 Desktop
Runtime before setup; the bundle shows the download page and stops when it is
missing.

## One-click DSH bundle

Add `github:deepmean/dsh-cua-helper-arm64` through DSH **Plugins → Add plugin**,
then run `/cua-helper-setup` once. On Windows ARM64 the command checks `Microsoft.WindowsDesktop.App 10.*`,
downloads the public Release, verifies the manifest, installs the helper below
`%USERPROFILE%\\.dsh`, and updates `cua-windows.helperPath` through the DSH
configuration editor. It makes no GitHub credential request and does not
package the .NET Runtime.

## ARM64 elevation fix

The workflow removes `PipeOptions.CurrentUserOnly` only from the helper's two
client-side named-pipe connections. The server keeps its current-user ACL. This
avoids the .NET Windows check comparing an elevated token's `Owner` group with
the actual user SID, while retaining the server-side user boundary.

# Install or run the workbench without changing the system Node or user profile.
$ErrorActionPreference = 'Stop'
$workbenchArgs = @($args)
$version = '6.9.10'
$nodeVersion = '24.24.0'
$node = Get-Command node.exe -ErrorAction SilentlyContinue
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
$savedPath = $env:Path
$savedPortable = $env:AITW_PORTABLE_NODE
try {
    $ready = $false
    if ($node -and $npm) {
        & $node.Source -e 'const [a,b]=process.versions.node.split(/\./).map(Number);process.exit(+(a<22 || a===22 && b<12))'
        if ($LASTEXITCODE -eq 0) {
            & $npm.Source --version | Out-Null
            $ready = $LASTEXITCODE -eq 0
        }
    }
    $dataDir = if ($env:AITEST_DATA_DIR) { $env:AITEST_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'aitw' }
    if (!$ready) {
        $arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
        $checksums = @{
            x64 = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
            arm64 = 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f'
        }
        if (!$checksums.ContainsKey($arch)) { throw "No pinned Node distribution for Windows $arch." }
        $base = [IO.Directory]::CreateDirectory((Join-Path $dataDir 'node')).FullName
        $name = "node-v$nodeVersion-win-$arch"
        $runtime = Join-Path $base $name
        if (!(Test-Path -LiteralPath $runtime -PathType Container)) {
            $stage = [IO.Directory]::CreateDirectory((Join-Path $base ('.install-' + [Guid]::NewGuid()))).FullName
            try {
                $archive = Join-Path $stage "$name.zip"
                if ($env:AITW_NODE_ARCHIVE) {
                    Copy-Item -LiteralPath $env:AITW_NODE_ARCHIVE -Destination $archive
                } else {
                    $mirror = if ($env:AITW_NODE_MIRROR) { $env:AITW_NODE_MIRROR.TrimEnd('/') } else { 'https://nodejs.org/dist' }
                    & curl.exe -q --proto '=https' --proto-redir '=https' --fail --silent --show-error --location --connect-timeout 20 --max-time 300 --retry 2 --retry-all-errors --output $archive "$mirror/v$nodeVersion/$name.zip"
                    if ($LASTEXITCODE -ne 0) { throw 'Node download failed. Check the proxy or use AITW_NODE_ARCHIVE and retry.' }
                }
                $sha = [Security.Cryptography.SHA256]::Create()
                $stream = [IO.File]::OpenRead($archive)
                try { $digest = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
                finally { $stream.Dispose(); $sha.Dispose() }
                if ($digest -ne $checksums[$arch]) { throw 'Node archive SHA-256 mismatch.' }
                & tar.exe -xf $archive -C $stage
                if ($LASTEXITCODE -ne 0) { throw 'Verified Node archive could not be extracted.' }
                try { [IO.Directory]::Move((Join-Path $stage $name), $runtime) }
                catch [IO.IOException] { if (!(Test-Path -LiteralPath $runtime -PathType Container)) { throw } }
            } finally {
                Remove-Item -LiteralPath $stage -Recurse -Force
            }
        }
        $exe = Join-Path $runtime 'node.exe'
        if ((& $exe --version) -ne "v$nodeVersion") { throw "Invalid cached Node in $runtime" }
        $env:Path = "$runtime;$env:Path"
        $env:AITW_PORTABLE_NODE = '1'
        $npm = Get-Command (Join-Path $runtime 'npm.cmd')
        $node = Get-Command $exe
    }
    if (!$workbenchArgs.Count) { $workbenchArgs = @('setup', '--target', '.') }
    $spec = if ($env:AITW_PACKAGE_TGZ) { $env:AITW_PACKAGE_TGZ } else { "ai-test-workbench@$version" }
    $base = [IO.Directory]::CreateDirectory((Join-Path $dataDir 'releases')).FullName
    $release = Join-Path $base $version
    if (!(Test-Path -LiteralPath $release -PathType Container)) {
        $stage = [IO.Directory]::CreateDirectory((Join-Path $base ('.install-' + [Guid]::NewGuid()))).FullName
        try {
            $npmCli = Join-Path (Split-Path $npm.Source) 'node_modules/npm/bin/npm-cli.js'
            if (Test-Path -LiteralPath $npmCli) {
                & $node.Source $npmCli install --prefix $stage --ignore-scripts --no-audit --no-fund --no-package-lock --no-save -- $spec | ForEach-Object { [Console]::Error.WriteLine($_) }
            } else {
                & $npm.Source install --prefix $stage --ignore-scripts --no-audit --no-fund --no-package-lock --no-save -- $spec | ForEach-Object { [Console]::Error.WriteLine($_) }
            }
            if ($LASTEXITCODE -ne 0) { throw 'Workbench installation failed. Check npm connectivity and retry.' }
            $manifest = Join-Path $stage 'node_modules/ai-test-workbench/package.json'
            $pkgName = & $node.Source -p 'require(process.argv[1]).name' $manifest
            $pkgVersion = & $node.Source -p 'require(process.argv[1]).version' $manifest
            if ($pkgName -ne 'ai-test-workbench' -or $pkgVersion -ne $version) { throw 'Unexpected workbench package.' }
            try { [IO.Directory]::Move($stage, $release) }
            catch [IO.IOException] { if (!(Test-Path -LiteralPath $release -PathType Container)) { throw } }
        } finally {
            if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
        }
    }
    & $node.Source (Join-Path $release 'node_modules/ai-test-workbench/tools/aitest.mjs') @workbenchArgs
    $exitCode = $LASTEXITCODE
} finally {
    $env:Path = $savedPath
    $env:AITW_PORTABLE_NODE = $savedPortable
}
exit $exitCode

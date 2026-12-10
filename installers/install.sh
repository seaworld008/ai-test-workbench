#!/bin/sh
# Install or run the workbench without changing the system Node or shell profile.
set -eu
version=6.9.11
node_version=24.24.0
data_dir=${AITEST_DATA_DIR:-${XDG_DATA_HOME:-"$HOME/.local/share"}/ai-test-workbench}

if ! (command -v node >/dev/null && command -v npm >/dev/null &&
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(+(a<22 || a===22 && b<12))' &&
  npm --version >/dev/null); then
  case "$(uname -s):$(uname -m)" in
    Darwin:arm64) platform=darwin-arm64; ext=tar.gz; sum=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
    Darwin:x86_64) platform=darwin-x64; ext=tar.gz; sum=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
    Linux:aarch64|Linux:arm64) platform=linux-arm64; ext=tar.xz; sum=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
    Linux:x86_64) platform=linux-x64; ext=tar.xz; sum=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
    *) echo 'No pinned Node distribution for this OS/architecture.' >&2; exit 2 ;;
  esac
  base=$data_dir/node
  mkdir -p "$base"
  base=$(cd "$base" && pwd -P)
  name=node-v$node_version-$platform
  runtime=$base/$name
  if [ ! -d "$runtime" ]; then
    staging=$(mktemp -d "$base/.install.XXXXXXXX")
    trap 'rm -rf "$staging"' 0
    trap 'exit 130' INT
    trap 'exit 143' TERM
    archive=$staging/$name.$ext
    if [ -n "${AITW_NODE_ARCHIVE:-}" ]; then
      cp "$AITW_NODE_ARCHIVE" "$archive"
    else
      url=${AITW_NODE_MIRROR:-https://nodejs.org/dist}/v$node_version/$name.$ext
      curl -q --proto '=https' --proto-redir '=https' --fail --silent --show-error --location --connect-timeout 20 --max-time 300 --retry 2 --retry-all-errors --output "$archive" "$url"
    fi
    if command -v sha256sum >/dev/null; then digest=$(sha256sum "$archive"); else digest=$(shasum -a 256 "$archive"); fi
    [ "${digest%% *}" = "$sum" ] || { echo 'Node archive SHA-256 mismatch.' >&2; exit 2; }
    tar -xf "$archive" -C "$staging"
    # Only a complete verified directory is published, even with concurrent first runs.
    "$staging/$name/bin/node" -e 'const fs=require("fs");try{fs.renameSync(process.argv[1],process.argv[2])}catch(e){if(!["EEXIST","ENOTEMPTY"].includes(e.code))throw e}' "$staging/$name" "$runtime"
    rm -rf "$staging"
    trap - 0 INT TERM
  fi
  [ "$("$runtime/bin/node" --version)" = "v$node_version" ] || { echo "Invalid cached Node in $runtime" >&2; exit 2; }
  PATH=$runtime/bin:$PATH
  export PATH AITW_PORTABLE_NODE=1
fi
[ "$#" -gt 0 ] || set -- setup --target .
spec=${AITW_PACKAGE_TGZ:-ai-test-workbench@$version}
base=$data_dir/releases
mkdir -p "$base"
base=$(cd "$base" && pwd -P)
release=$base/$version
if [ ! -d "$release" ]; then
  staging=$(mktemp -d "$base/.install.XXXXXXXX")
  trap 'rm -rf "$staging"' 0
  trap 'exit 130' INT
  trap 'exit 143' TERM
  npm install --prefix "$staging" --ignore-scripts --no-audit --no-fund --no-package-lock --no-save -- "$spec" >&2
  node -e 'const p=require(process.argv[1]);if(p.name!=="ai-test-workbench" || p.version!==process.argv[2])process.exit(2)' "$staging/node_modules/ai-test-workbench/package.json" "$version"
  node -e 'const fs=require("fs");try{fs.renameSync(process.argv[1],process.argv[2])}catch(e){if(!["EEXIST","ENOTEMPTY"].includes(e.code))throw e}' "$staging" "$release"
  rm -rf "$staging"
  trap - 0 INT TERM
fi
exec node "$release/node_modules/ai-test-workbench/tools/aitest.mjs" "$@"

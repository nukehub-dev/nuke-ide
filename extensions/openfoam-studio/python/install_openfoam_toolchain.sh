#!/usr/bin/env bash
# *****************************************************************************
# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
# *****************************************************************************
#
# Install the managed OpenFOAM Studio toolchain under NukeIDE's machine-local
# toolchain root:
#
#   <root>/src/OpenFOAM-v2606   ESI OpenFOAM source and build
#   <root>/src/foamForNuclear   foamForNuclear source, Python API, and apps
#
# Linux, macOS, and WSL are supported. Windows native is not: OpenFOAM source
# trees require a POSIX shell, so run NukeIDE inside WSL or a Linux container.

set -euo pipefail

on_error() {
    local code=$?
    printf 'Installer failed at line %s (exit %s). Review the last command output above.\n' "$1" "$code" >&2
}
trap 'on_error "$LINENO"' ERR

SCRIPT_NAME="$(basename "$0")"
OPENFOAM_VERSION="v2606"
OPENFOAM_ARCHIVE="OpenFOAM-${OPENFOAM_VERSION}.tgz"
OPENFOAM_URL="https://dl.openfoam.com/source/${OPENFOAM_VERSION}/${OPENFOAM_ARCHIVE}"
FFN_URL="https://gitlab.com/foamForNuclear/foamForNuclear.git"
FFN_VERSION="v2512"
# foamForNuclear publishes no Git tags; v2512 is the pythonapi distribution
# version (pythonapi/pyproject.toml) at this commit, which heads the upstream
# master branch. The environment probe rejects any other version, so the
# installer always checks out this ref instead of drifting with HEAD.
# Override with FFN_REF (a branch, tag, or commit); an empty value fails fast.
FFN_REF="${FFN_REF-e8808664bf226a9f18c7ac3d437d5a3be13af9cb}"
# SHA-256 of OpenFOAM-v2606.tgz. Upstream publishes no .sha256 sidecar; this
# value was computed from the dl.openfoam.com archive and cross-checked
# against the SHA-1/MD5 SourceForge publishes for the same file
# (b750bea07b67049fccf811679d4f20671b0b0b00 / 35cbe9bc512fe087e4a472b1cb610063).
# Keep in step with OPENFOAM_VERSION. Override with OPENFOAM_SHA256; setting
# it empty skips verification with a loud warning.
OPENFOAM_SHA256="${OPENFOAM_SHA256-2a1310e3ed192cc4c521e1d22dcc176f57bec61160c878dc4348f21d6672294d}"
TOOLCHAIN_ROOT="${NUKE_OPENFOAM_TOOLCHAIN_ROOT:-$HOME/.nuke-ide/toolchains/openfoam-studio}"
OPENFOAM_ROOT="${OPENFOAM_ROOT:-}"
FFN_ROOT="${FFN_ROOT:-}"
PYTHON="${PYTHON:-}"
JOBS="${JOBS:-}"
SKIP_OPENFOAM_BUILD=0
SKIP_FFN_BUILD=0
ALLOW_MACOS=0

usage() {
    cat <<EOF
Usage: $SCRIPT_NAME [options]

Installs ESI OpenFOAM ${OPENFOAM_VERSION} and foamForNuclear under
$TOOLCHAIN_ROOT. Nothing is installed in the workspace or the home root.

Options:
  --python PATH        Python interpreter for the foamForNuclear API (default: python3)
  --root PATH          NukeIDE toolchain root (default: \$NUKE_OPENFOAM_TOOLCHAIN_ROOT
                       or \$HOME/.nuke-ide/toolchains/openfoam-studio)
  --openfoam-root PATH Existing OpenFOAM tree to use instead of the managed download
  --ffn-root PATH      foamForNuclear source directory
  --jobs N             Build parallelism (default: detected CPU count)
  --skip-openfoam-build Do not build OpenFOAM (download/extract only)
  --skip-ffn-build      Install the Python API but do not build FFN apps
  --allow-macos         Continue on macOS after the qualification warning
  -h, --help            Show this help

Environment:
  FFN_REF               foamForNuclear branch, tag, or commit to check out
                        (default: pinned v2512 commit e8808664...)
  OPENFOAM_SHA256       Expected SHA-256 of the OpenFOAM archive (default:
                        pinned v2606 checksum; empty skips verification)
EOF
}

log() {
    printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*" >&2
}

die() {
    printf 'Error: %s\n' "$*" >&2
    exit 1
}

require_command() {
    command -v "$1" >/dev/null 2>&1 || die "Required command '$1' was not found. $2"
}

# True when the value looks like a full 40-hex-digit commit SHA.
is_commit_sha() {
    case "$1" in
        *[!0-9a-f]*|'') return 1 ;;
        *) [ "${#1}" -eq 40 ] ;;
    esac
}

verify_openfoam_archive() {
    local archive="$1"
    if [ -z "$OPENFOAM_SHA256" ]; then
        log "Warning: OPENFOAM_SHA256 is unset, so the OpenFOAM archive integrity cannot be verified. Continuing without a checksum check."
        return 0
    fi
    local expected actual
    expected="$(printf '%s' "$OPENFOAM_SHA256" | tr '[:upper:]' '[:lower:]')"
    if command -v sha256sum >/dev/null 2>&1; then
        actual="$(sha256sum "$archive" | cut -d' ' -f1)"
    elif command -v shasum >/dev/null 2>&1; then
        actual="$(shasum -a 256 "$archive" | cut -d' ' -f1)"
    else
        die "Neither sha256sum nor shasum was found, so the OpenFOAM archive cannot be verified. Install coreutils (sha256sum) or Perl (shasum), or set OPENFOAM_SHA256 to empty to skip verification."
    fi
    [ "$actual" = "$expected" ] || die "SHA-256 mismatch for $(basename "$archive"): expected ${expected}, got ${actual}. Refusing to extract a corrupted or changed archive. If upstream re-published it, update OPENFOAM_SHA256 and retry."
    log "Verified SHA-256 checksum of $(basename "$archive")"
}

# Fetch and check out the pinned foamForNuclear ref so both fresh installs
# and repairs converge on it instead of drifting with the default branch.
# Refuses to touch a tree with local changes; setting FFN_REF to the current
# HEAD commit keeps such a tree as the documented opt-out.
pin_ffn_checkout() {
    [ -n "$FFN_REF" ] || die "FFN_REF is empty. Set FFN_REF to the foamForNuclear branch, tag, or commit to install (default: the pinned v2512 commit)."
    if [ -n "$(git -C "$FFN_ROOT" status --porcelain)" ]; then
        die "$FFN_ROOT has local changes, so checking out '$FFN_REF' would be unsafe. Commit or stash them, move the tree aside, or set FFN_REF to the current HEAD ($(git -C "$FFN_ROOT" rev-parse HEAD)) to keep the local tree."
    fi
    if is_commit_sha "$FFN_REF"; then
        if ! git -C "$FFN_ROOT" rev-parse --verify --quiet "$FFN_REF^{commit}" >/dev/null 2>&1; then
            log "Fetching foamForNuclear commit $FFN_REF"
            if ! GIT_TERMINAL_PROMPT=0 git -C "$FFN_ROOT" fetch origin "$FFN_REF"; then
                log "Direct commit fetch failed; fetching all foamForNuclear refs as a fallback."
                GIT_TERMINAL_PROMPT=0 git -C "$FFN_ROOT" fetch origin || \
                    die "Could not fetch foamForNuclear from $FFN_URL. Check the network, or set FFN_REF to a reachable branch, tag, or commit."
            fi
        fi
        git -C "$FFN_ROOT" rev-parse --verify --quiet "$FFN_REF^{commit}" >/dev/null 2>&1 || \
            die "foamForNuclear commit '$FFN_REF' is not available from $FFN_URL after fetching. Set FFN_REF to a reachable branch, tag, or commit and retry."
        GIT_TERMINAL_PROMPT=0 git -C "$FFN_ROOT" checkout --quiet "$FFN_REF" || \
            die "Could not check out pinned foamForNuclear commit '$FFN_REF' in $FFN_ROOT."
    else
        log "Fetching foamForNuclear ref $FFN_REF"
        GIT_TERMINAL_PROMPT=0 git -C "$FFN_ROOT" fetch --tags origin "$FFN_REF" || \
            die "Could not fetch foamForNuclear ref '$FFN_REF' from $FFN_URL. Check the network, or set FFN_REF to an existing branch, tag, or commit (the pinned default is a v2512 commit)."
        GIT_TERMINAL_PROMPT=0 git -C "$FFN_ROOT" checkout --quiet FETCH_HEAD || \
            die "Could not check out foamForNuclear ref '$FFN_REF' (FETCH_HEAD) in $FFN_ROOT."
    fi
    GIT_TERMINAL_PROMPT=0 git -C "$FFN_ROOT" submodule update --init --recursive || \
        die "Could not update foamForNuclear submodules at '$FFN_REF' in $FFN_ROOT."
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --python)
            PYTHON="${2:-}"
            shift 2
            ;;
        --root)
            TOOLCHAIN_ROOT="${2:-}"
            shift 2
            ;;
        --openfoam-root)
            OPENFOAM_ROOT="${2:-}"
            shift 2
            ;;
        --ffn-root)
            FFN_ROOT="${2:-}"
            shift 2
            ;;
        --jobs)
            JOBS="${2:-}"
            shift 2
            ;;
        --skip-openfoam-build)
            SKIP_OPENFOAM_BUILD=1
            shift
            ;;
        --skip-ffn-build)
            SKIP_FFN_BUILD=1
            shift
            ;;
        --allow-macos)
            ALLOW_MACOS=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            usage >&2
            die "Unknown option: $1"
            ;;
    esac
done

case "$(uname -s)" in
    Linux)
        ;;
    Darwin)
        if [ "$ALLOW_MACOS" -ne 1 ]; then
            log "macOS OpenFOAM/FFN builds are not qualified yet; rerun with --allow-macos to continue."
            exit 1
        fi
        ;;
    MINGW*|MSYS*|CYGWIN*)
        die "Windows native is not supported. Run NukeIDE and this script inside WSL or a Linux container."
        ;;
    *)
        die "Unsupported platform: $(uname -s). Use Linux, macOS, or WSL."
        ;;
esac

[ -n "$FFN_REF" ] || die "FFN_REF is empty. Set FFN_REF to the foamForNuclear branch, tag, or commit to install (default: the pinned v2512 commit)."

require_command git "Install Git and retry."
require_command curl "Install curl and retry."
require_command tar "Install tar and retry."
require_command make "Install build tools (make) and retry."
require_command flex "Install flex (for example: sudo apt install flex) and retry."
require_command bison "Install bison (for example: sudo apt install bison) and retry."
command -v c++ >/dev/null 2>&1 || command -v g++ >/dev/null 2>&1 || command -v clang++ >/dev/null 2>&1 || \
    die "A C++ compiler was not found. Install g++ or clang++ and retry."
command -v mpirun >/dev/null 2>&1 || log "Warning: mpirun was not found; parallel OpenFOAM/FFN targets may not build."

if [ -z "$PYTHON" ]; then
    PYTHON="$(command -v python3 || true)"
fi
[ -n "$PYTHON" ] || die "Python was not found. Pass --python /path/to/python."
PYTHON="$("$PYTHON" -c 'import sys; print(sys.executable)')" || die "The selected Python interpreter is not runnable: $PYTHON"

if [ -z "$JOBS" ]; then
    JOBS="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 1)"
fi
case "$JOBS" in
    ''|*[!0-9]*) die "--jobs must be a positive integer." ;;
esac
[ "$JOBS" -ge 1 ] || die "--jobs must be a positive integer."

mkdir -p "$TOOLCHAIN_ROOT"
TOOLCHAIN_ROOT="$(cd "$TOOLCHAIN_ROOT" && pwd)"
if [ -z "$TOOLCHAIN_ROOT" ] || [ "$TOOLCHAIN_ROOT" = "/" ]; then
    die "Refusing an empty or root toolchain path."
fi
[ -z "$OPENFOAM_ROOT" ] && OPENFOAM_ROOT="$TOOLCHAIN_ROOT/src/OpenFOAM-${OPENFOAM_VERSION}"
[ -z "$FFN_ROOT" ] && FFN_ROOT="$TOOLCHAIN_ROOT/src/foamForNuclear"

mkdir -p "$TOOLCHAIN_ROOT/src"

archive_path=""
cleanup() {
    if [ -n "$archive_path" ] && [ -f "$archive_path" ]; then
        rm -f "$archive_path"
    fi
}
trap cleanup EXIT

if [ ! -f "$OPENFOAM_ROOT/etc/bashrc" ]; then
    if [ -e "$OPENFOAM_ROOT" ]; then
        die "$OPENFOAM_ROOT exists but is not an OpenFOAM tree; move it aside or pass --openfoam-root."
    fi
    archive_path="$TOOLCHAIN_ROOT/src/${OPENFOAM_ARCHIVE}"
    log "Downloading ESI OpenFOAM ${OPENFOAM_VERSION} from ${OPENFOAM_URL}"
    curl -fL --retry 3 --connect-timeout 30 "${OPENFOAM_URL}" -o "$archive_path"
    verify_openfoam_archive "$archive_path"
    log "Extracting ${OPENFOAM_ARCHIVE}"
    tar -xzf "$archive_path" -C "$TOOLCHAIN_ROOT/src"
    rm -f "$archive_path"
    archive_path=""
    [ -f "$OPENFOAM_ROOT/etc/bashrc" ] || die "The archive did not contain OpenFOAM-${OPENFOAM_VERSION}/etc/bashrc."
fi

# OpenFOAM's bashrc reads WM_PROJECT_DIR before defining it and contains
# internal probes that return non-zero, so it is not compatible with `set -eu`.
# Source it with both disabled and without the ERR trap, then restore them.
trap - ERR
set +eu
# shellcheck disable=SC1091
source "$OPENFOAM_ROOT/etc/bashrc"
source_status=$?
set -eu
trap 'on_error "$LINENO"' ERR
[ "$source_status" -eq 0 ] || die "Failed to source ${OPENFOAM_ROOT}/etc/bashrc (exit ${source_status})."

if [ "$SKIP_OPENFOAM_BUILD" -ne 1 ] && ! command -v blockMesh >/dev/null 2>&1; then
    log "Building ESI OpenFOAM ${OPENFOAM_VERSION} with ${JOBS} job(s)"
    (cd "$OPENFOAM_ROOT" && ./Allwmake -j"$JOBS")
fi

if [ ! -d "$FFN_ROOT/.git" ]; then
    if [ -e "$FFN_ROOT" ]; then
        die "$FFN_ROOT exists but is not a Git clone; move it aside or pass --ffn-root."
    fi
    if is_commit_sha "$FFN_REF"; then
        # git clone --branch only accepts branch/tag names, so clone fully
        # here and let pin_ffn_checkout check out the pinned commit.
        log "Cloning foamForNuclear"
        GIT_TERMINAL_PROMPT=0 git clone --recursive "$FFN_URL" "$FFN_ROOT" || \
            die "Failed to clone foamForNuclear from $FFN_URL. Check the network and retry."
    else
        log "Cloning foamForNuclear at $FFN_REF"
        GIT_TERMINAL_PROMPT=0 git clone --depth 1 --branch "$FFN_REF" --recursive "$FFN_URL" "$FFN_ROOT" || \
            die "Failed to clone foamForNuclear ref '$FFN_REF' from $FFN_URL. Set FFN_REF to an existing branch, tag, or commit and retry."
    fi
fi

# Converge fresh clones and repairs on the pinned ref; never silently keep
# whatever HEAD happened to be there.
pin_ffn_checkout
FFN_COMMIT="$(git -C "$FFN_ROOT" rev-parse HEAD)" || \
    die "Could not resolve the foamForNuclear HEAD in $FFN_ROOT after checkout."

if [ -f "$FFN_ROOT/pythonapi/pyproject.toml" ]; then
    ffn_reported="$(sed -n 's/^version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$FFN_ROOT/pythonapi/pyproject.toml" | head -n 1)"
    ffn_normalized="$(printf '%s' "$ffn_reported" | tr '[:upper:]' '[:lower:]')"
    ffn_normalized="${ffn_normalized#v}"
    if [ -n "$ffn_reported" ] && [ "$ffn_normalized" != "${FFN_VERSION#v}" ]; then
        die "foamForNuclear at $FFN_COMMIT reports version '$ffn_reported', but OpenFOAM Studio requires $FFN_VERSION and its environment probe rejects other versions. Set FFN_REF to a $FFN_VERSION commit (default: e8808664bf226a9f18c7ac3d437d5a3be13af9cb) and retry."
    fi
    [ -n "$ffn_reported" ] || log "Warning: could not read the foamForNuclear version from pythonapi/pyproject.toml; continuing without the version check."
else
    log "Warning: $FFN_ROOT/pythonapi/pyproject.toml not found; cannot confirm the foamForNuclear version before installing the Python API."
fi

toolchain_info="$TOOLCHAIN_ROOT/toolchain-info.txt"
{
    printf 'openfoam_version=%s\n' "$OPENFOAM_VERSION"
    printf 'openfoam_root=%s\n' "$OPENFOAM_ROOT"
    printf 'openfoam_archive_sha256=%s\n' "${OPENFOAM_SHA256:-unset}"
    printf 'ffn_version=%s\n' "$FFN_VERSION"
    printf 'ffn_ref=%s\n' "$FFN_REF"
    printf 'ffn_commit=%s\n' "$FFN_COMMIT"
    printf 'ffn_root=%s\n' "$FFN_ROOT"
} > "$toolchain_info" || die "Could not write $toolchain_info."
log "Pinned foamForNuclear to commit $FFN_COMMIT; recorded in $toolchain_info"

log "Installing the foamForNuclear Python API into ${PYTHON}"
"$PYTHON" -m pip install "$FFN_ROOT/pythonapi"
"$PYTHON" -c "import foamForNuclear; print('foamForNuclear import OK')"

if [ "$SKIP_FFN_BUILD" -ne 1 ]; then
    log "Building foamForNuclear applications with ${JOBS} job(s)"
    (cd "$FFN_ROOT" && ./Allwmake -j"$JOBS" --apps all)
fi

cat <<EOF

Managed OpenFOAM Studio toolchain installed under:
  ${TOOLCHAIN_ROOT}

OpenFOAM source:
  ${OPENFOAM_ROOT}

foamForNuclear source:
  ${FFN_ROOT}

Next:
  1. Open OpenFOAM Studio -> Environment -> OpenFOAM toolchains
     (or Nuke Tools -> Environment -> OpenFOAM Toolchains).
  2. Register ${OPENFOAM_ROOT}/etc/bashrc, then Validate.
  3. Choose Use for this project or Use globally.
  4. Select ${PYTHON} as the project Python and choose Check again.

To remove the managed sources later:
  rm -rf "${TOOLCHAIN_ROOT}"
Remove the Python environment separately if you also want to remove the FFN packages.
EOF

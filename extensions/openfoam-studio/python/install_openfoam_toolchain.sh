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
    log "Cloning foamForNuclear"
    git clone --recursive "$FFN_URL" "$FFN_ROOT"
fi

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

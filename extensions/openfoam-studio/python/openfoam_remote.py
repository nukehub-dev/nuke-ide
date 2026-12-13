# *****************************************************************************
# Copyright (C) 2024 NukeHub and others.
#
# Redistribution and use in source and binary forms, with or without
# modification, are permitted provided that the following conditions are met:
#
# 1. Redistributions of source code must retain the above copyright notice,
#    this list of conditions and the following disclaimer.
#
# 2. Redistributions in binary form must reproduce the above copyright notice,
#    this list of conditions and the following disclaimer in the documentation
#    and/or other materials provided with the distribution.
#
# THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
# AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
# IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
# ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
# LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
# CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
# SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
# INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
# CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
# ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
# POSSIBILITY OF SUCH DAMAGE.
# SPDX-License-Identifier: BSD-2-Clause
# *****************************************************************************
"""Run generated OpenFOAM cases through a configured SSH host or Slurm."""

from __future__ import annotations

import gzip
import hashlib
import io
import os
import re
import shlex
import subprocess
import tarfile
import tempfile
import zlib
from datetime import UTC, datetime
from pathlib import Path

from ffn_fields import (
    _field_path,
    _owned_directory,
    _region_path,
    _time,
    discover_field,
    written_times,
)

_SOLVERS = {"icoFoam", "buoyantPimpleFoam", "chtMultiRegionFoam"}
_RUN_ID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
_HOST = re.compile(r"(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9_.-]{0,252}")
_PARTITION = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
_ARCHIVE_LIMIT = 2 * 1024**3
# Whole-transfer budget for staging/fetching multi-GB writes when a saved
# profile omits transferTimeoutSeconds; the SSH connect timeout stays 10s.
_DEFAULT_TRANSFER_TIMEOUT_SECONDS = 1800
_MANIFEST_NAME = "nuke-fetch-manifest.tsv"
_MANIFEST_LIMIT = 4 * 1024 * 1024
_MANIFEST_ENTRIES = 10_000
_MANIFEST_LINE = re.compile(r"([0-9a-f]{64})\t([0-9]{1,19})\t([^\t\r\n]+)")
_LOGS = ("solver.log", "decompose.log", "reconstruct.log", "scheduler.log", "checkpoint.log")
_RUNTIME_VERSION = re.compile(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,63}")


class RemotePreparationError(ValueError):
    """The local case failed to build before contacting the host."""


_WORKER = r"""#!/bin/bash
set -eu
solver=$1
ranks=$2
mode=$3
setup=$4
job_dir=$PWD

complete() {
    code=$?
    trap - EXIT
    if [ "$code" -eq 0 ]; then result=succeeded
    elif [ "$code" -eq 143 ] || [ "$code" -eq 130 ]; then result=cancelled
    else result=failed
    fi
    printf '%s\n' "$result" > "$job_dir/status.tmp"
    mv "$job_dir/status.tmp" "$job_dir/status"
    exit "$code"
}
trap complete EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
exec >> "$job_dir/solver.log" 2>&1
if [ "$mode" = ssh ]; then
    birth=$(awk '{print $22}' "/proc/$$/stat")
    printf '%s %s\n' "$$" "$birth" > "$job_dir/identity.tmp"
    mv "$job_dir/identity.tmp" "$job_dir/identity"
fi
printf 'running\n' > "$job_dir/status.tmp"
mv "$job_dir/status.tmp" "$job_dir/status"
cd "$job_dir/case"
if [ -n "$setup" ]; then
    set --
    set +u
    source "$setup"
    set -eu
fi
runtime_version="${WM_PROJECT_VERSION:-}"
if [[ ! "$runtime_version" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$ ]]; then
    runtime_version=''
fi
if [ -n "$runtime_version" ]; then
    case "$runtime_version" in
    v*|V*) runtime_distribution=esi ;;
    *) runtime_distribution=foundation ;;
    esac
else
    runtime_distribution=''
fi
printf '%s\n%s\n' "$runtime_version" "$runtime_distribution" > "$job_dir/runtime.tmp"
mv "$job_dir/runtime.tmp" "$job_dir/runtime"
tools=("$solver")
launcher=()
if [ "$ranks" -gt 1 ]; then
    if [ "$mode" = slurm ]; then
        launcher=(srun "--ntasks=$ranks")
    else
        launcher=(mpirun -np "$ranks")
    fi
    tools+=(decomposePar reconstructPar "${launcher[0]}")
fi
for tool in "${tools[@]}"; do
    if ! command -v "$tool" >/dev/null; then
        printf '%s is missing from the remote OpenFOAM runtime. Check the remote setup script.\n' "$tool" >&2
        exit 127
    fi
done
if [ "$ranks" -gt 1 ]; then
    flags=()
    if [ "$solver" = chtMultiRegionFoam ]; then flags=(-allRegions); fi
    decomposePar -time 0 "${flags[@]}" > "$job_dir/decompose.log" 2>&1
    "${launcher[@]}" "$solver" -parallel
    reconstructPar -newTimes "${flags[@]}" > "$job_dir/reconstruct.log" 2>&1
else
    "$solver"
fi
"""

_REMOTE = r"""
set -eu -o pipefail
umask 077
action=$1
id=$2
shift 2
base="$HOME/.cache/nuke-openfoam"
directory="$base/$id"
if ! [[ $id =~ ^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ ]]; then
    printf '%s\n' 'Invalid remote attempt identifier.' >&2
    exit 2
fi
if [ "$action" = stage ]; then
    mkdir -p "$base"
    mkdir "$directory"
    cd "$directory"
    tar -xzf -
    test -f worker.bash
    printf 'staged\n' > status
    exit
fi
if [ "$action" = cleanup ]; then
    if [ ! -e "$directory" ] && [ ! -L "$directory" ]; then
        printf 'missing\nabsent\n'
        exit
    fi
    if [ ! -d "$directory" ] || [ -L "$directory" ]; then
        printf '%s\n' 'Refusing to remove a remote job whose directory is not a plain directory.' >&2
        exit 9
    fi
elif [ ! -d "$directory" ]; then
    if [ "$action" = status ]; then printf 'missing\n\n---\n'; exit; fi
    exit 3
fi
cd "$directory"
job_state() {
    local mode=$1 scheduler pid birth current unused
    if [ -s status ]; then state=$(cat status); else state=unknown; fi
    job=''
    if [ "$mode" = slurm ]; then
        if [ -s job ]; then
            IFS=';' read -r job unused < job
        elif [ -d submitted ]; then
            job=$(squeue --noheader --name "nuke-$id" --format '%i' | awk 'NR == 1 {print}') || job=''
        fi
        case "$job" in ''|*[!0-9]*) job='';; esac
        if [ -n "$job" ]; then
            case "$state" in
            staged|running)
                scheduler=$(squeue --noheader --jobs "$job" --format '%T' | awk 'NR == 1 {print}') || scheduler=''
                if [ -z "$scheduler" ]; then
                    scheduler=$(sacct -nX -P --jobs "$job" --format State | awk 'NR == 1 {print}') || scheduler=''
                fi
                case "$scheduler" in
                    PENDING*|CONFIGURING*|REQUEUED*) state=queued;;
                    RUNNING*|COMPLETING*|SUSPENDED*) state=running;;
                    CANCELLED*) state=cancelled;;
                    FAILED*|TIMEOUT*|NODE_FAIL*|OUT_OF_MEMORY*|PREEMPTED*|BOOT_FAIL*|DEADLINE*) state=failed;;
                    COMPLETED*)
                        state=$(cat status)
                        case "$state" in staged|running) state=unknown;; esac
                        ;;
                    *) state=unknown;;
                esac
                ;;
            esac
        elif [ -d submitted ]; then state=unknown
        fi
    elif [ "$state" = running ]; then
        if [ -s identity ]; then
            read -r pid birth < identity
            current=$(awk '{print $22}' "/proc/$pid/stat" 2>/dev/null || true)
            if [ "$birth" != "$current" ]; then state=unknown; fi
        fi
    elif [ "$state" = staged ] && [ -d submitted ]; then state=queued
    fi
}
case "$action" in
launch)
    mode=$1
    solver=$2
    ranks=$3
    minutes=$4
    partition=$5
    setup=$6
    mkdir submitted
    printf '%s\n' "$setup" > submitted/setup
    printf '%s\n' "$solver" > submitted/solver
    if [ "$mode" = slurm ]; then
        args=(--parsable "--job-name=nuke-$id" "--ntasks=$ranks" "--time=$minutes" --output=scheduler.log)
        if [ -n "$partition" ]; then args+=("--partition=$partition"); fi
        if ! job=$(sbatch "${args[@]}" worker.bash "$solver" "$ranks" "$mode" "$setup" 2>submission.log); then
            printf 'failed\n' > status
            cat submission.log >&2
            exit 8
        fi
        printf '%s\n' "$job" > job.tmp
        mv job.tmp job
    else
        if ! command -v setsid >/dev/null || [ ! -r /proc/self/stat ]; then
            printf '%s\n' 'The direct SSH launcher needs Linux process information and setsid.' > submission.log
            printf 'failed\n' > status
            cat submission.log >&2
            exit 8
        fi
        nohup setsid bash worker.bash "$solver" "$ranks" "$mode" "$setup" </dev/null >/dev/null 2>&1 &
    fi
    ;;
status)
    job_state "$1"
    printf '%s\n%s\n' "$state" "$job"
    for entry in case/*; do
        if [ -d "$entry" ]; then printf '%s\n' "$(basename "$entry")"; fi
    done
    case "$state" in
    failed|cancelled)
        for entry in case/processor0/*; do
            if [ -d "$entry" ]; then printf '%s\n' "$(basename "$entry")"; fi
        done
        ;;
    esac
    if [ -s runtime ]; then
        runtime_version=$(sed -n '1p' runtime)
        runtime_distribution=$(sed -n '2p' runtime)
        printf 'runtime-version %s\n' "$runtime_version"
        printf 'runtime-distribution %s\n' "$runtime_distribution"
    fi
    printf '%s\n' '---'
    for file in solver.log reconstruct.log decompose.log scheduler.log submission.log; do
        if [ -s "$file" ]; then
            tail -c 8000 "$file"
            break
        fi
    done
    ;;
cancel)
    mode=$1
    job_state "$mode"
    case "$state" in queued|running) ;; *) exit 5;; esac
    if [ "$mode" = slurm ]; then
        test -n "$job"
        scancel "$job"
    else
        read -r pid birth < identity
        case "$pid" in ''|*[!0-9]*) exit 5;; esac
        if [ "$pid" -lt 2 ]; then exit 5; fi
        current=$(awk '{print $22}' "/proc/$pid/stat")
        if [ "$birth" != "$current" ]; then exit 5; fi
        kill -TERM -- "-$pid"
    fi
    ;;
cleanup)
    mode=$1
    job_state "$mode"
    case "$state" in
    staged|succeeded|failed|cancelled) ;;
    *)
        printf 'Refusing to remove a remote job that is not stopped (state %s).\n' "$state" >&2
        exit 9
        ;;
    esac
    if [ -L "$base" ] || [ ! -d "$base" ] || [ -L "$directory" ] || [ ! -d "$directory" ]; then
        printf '%s\n' 'Refusing to remove a remote job whose directory is not a plain directory.' >&2
        exit 9
    fi
    resolved_base=$(cd "$base" && pwd -P)
    resolved_directory=$(cd "$directory" && pwd -P)
    if [ "$resolved_directory" != "$resolved_base/$id" ]; then
        printf '%s\n' 'Refusing to remove a remote job outside its attempt directory.' >&2
        exit 9
    fi
    job_state "$mode"
    case "$state" in
    staged|succeeded|failed|cancelled) ;;
    *)
        printf 'Refusing to remove a remote job that is not stopped (state %s).\n' "$state" >&2
        exit 9
        ;;
    esac
    rm -rf -- "$resolved_directory"
    if [ -e "$directory" ] || [ -L "$directory" ]; then
        printf '%s\n' 'Removing the remote attempt directory failed.' >&2
        exit 9
    fi
    printf '%s\nremoved\n' "$state"
    ;;
fetch)
    mode=$1
    selected=$2
    job_state "$mode"
    case "$state" in succeeded|failed|cancelled) ;; *) exit 6;; esac
    if [ "$state" != succeeded ] && [ -d "case/processor0/$selected" ]; then
        exec 8>recovery.lock
        flock -x 8
        setup=$(cat submitted/setup)
        solver=$(cat submitted/solver)
        (
            cd case
            flags=()
            if [ "$solver" = chtMultiRegionFoam ]; then flags=(-allRegions); fi
            if [ -n "$setup" ]; then
                set --
                set +u
                source "$setup"
                set -eu
            fi
            reconstructPar -time "$selected" "${flags[@]}"
        ) > checkpoint.log 2>&1 || { tail -c 6000 checkpoint.log >&2; exit 7; }
    fi
    test -d "case/$selected"
    args=("case/$selected")
    for file in solver.log decompose.log reconstruct.log scheduler.log checkpoint.log; do
        if [ -f "$file" ]; then args+=("$file"); fi
    done
    if [ -d case/postProcessing ]; then args+=(case/postProcessing); fi
    manifest='nuke-fetch-manifest.tsv'
    manifest_tmp='fetch-manifest.tmp'
    if command -v sha256sum >/dev/null; then
        hash_tool=(sha256sum)
    elif command -v shasum >/dev/null; then
        hash_tool=(shasum -a 256)
    else
        printf '%s\n' 'No SHA-256 tool is available on the remote host to checksum the download.' >&2
        exit 9
    fi
    : > "$manifest_tmp"
    manifest_count=0
    manifest_file() {
        file=$1
        digest=$("${hash_tool[@]}" "$file" | awk '{print $1}')
        if [ ${#digest} -ne 64 ]; then
            printf '%s\n' 'Checksum generation failed for a downloaded file.' >&2
            exit 9
        fi
        case "$digest" in
        ''|*[!0-9a-f]*)
            printf '%s\n' 'Checksum generation failed for a downloaded file.' >&2
            exit 9
            ;;
        esac
        size=$(stat -c '%s' "$file" 2>/dev/null || stat -f '%z' "$file" 2>/dev/null || printf '')
        case "$size" in
        ''|*[!0-9]*)
            printf '%s\n' 'Checksum generation failed for a downloaded file.' >&2
            exit 9
            ;;
        esac
        printf '%s\t%s\t%s\n' "$digest" "$size" "$file" >> "$manifest_tmp"
        manifest_count=$((manifest_count + 1))
        if [ "$manifest_count" -gt 10000 ]; then
            printf '%s\n' 'Too many files to checksum for download.' >&2
            exit 9
        fi
    }
    for root in "${args[@]}"; do
        if [ -f "$root" ]; then
            manifest_file "$root"
        else
            while IFS= read -r -d '' file; do
                manifest_file "$file"
            done < <(find "$root" -type f -print0)
        fi
    done
    if [ "$manifest_count" -eq 0 ]; then
        printf '%s\n' 'No files were available to checksum for download.' >&2
        exit 9
    fi
    manifest_bytes=$(wc -c < "$manifest_tmp" | tr -d '[:space:]')
    if [ "$manifest_bytes" -gt 4194304 ]; then
        printf '%s\n' 'The download checksum manifest is too large.' >&2
        exit 9
    fi
    mv "$manifest_tmp" "$manifest"
    if tar -czf - "$manifest" "${args[@]}"; then
        rm -f -- "$manifest" || true
    else
        code=$?
        rm -f -- "$manifest" || true
        exit "$code"
    fi
    ;;
*) exit 2;;
esac
"""


_PROBE = r"""
set -eu
setup=$1
shift
tools=("$@")
if [ -n "$setup" ]; then
    set --
    set +u
    if ! source "$setup" >/dev/null 2>&1; then exit 21; fi
    set -eu
fi
printf 'nuke-openfoam-runtime\n'
printf 'version %s\n' "${WM_PROJECT_VERSION:-}"
for tool in "${tools[@]}"; do
    if [ "$tool" = /proc/self/stat ]; then
        test -r "$tool" && printf 'available %s\n' "$tool"
    elif command -v "$tool" >/dev/null; then
        printf 'available %s\n' "$tool"
    fi
done
exit 0
"""


def validate_profile(profile):
    if not isinstance(profile, dict):
        raise ValueError("Configure an SSH or Slurm runtime for the saved project.")
    host, mode = profile.get("host"), profile.get("mode")
    if not isinstance(host, str) or not _HOST.fullmatch(host) or mode not in ("ssh", "slurm"):
        raise ValueError("Enter a configured SSH alias or user@host and choose SSH or Slurm.")
    setup = profile.get("bashrc", "")
    if (
        not isinstance(setup, str)
        or len(setup) > 1024
        or (setup and (not setup.startswith("/") or any(ord(char) < 32 for char in setup)))
    ):
        raise ValueError("Enter an absolute remote OpenFOAM setup script path.")
    minutes = profile.get("minutes", 60)
    partition = profile.get("partition", "")
    if type(minutes) is not int or not 1 <= minutes <= 10080:
        raise ValueError("Enter a whole-number Slurm time limit of 1 to 10,080 minutes.")
    if not isinstance(partition, str) or (partition and not _PARTITION.fullmatch(partition)):
        raise ValueError("Enter one Slurm partition name.")
    transfer_timeout = profile.get("transferTimeoutSeconds", _DEFAULT_TRANSFER_TIMEOUT_SECONDS)
    if type(transfer_timeout) is not int or not 60 <= transfer_timeout <= 86_400:
        raise ValueError("Enter a whole-number transfer timeout of 60 to 86,400 seconds.")
    return host, mode, setup, minutes, partition, transfer_timeout


def _connect(host, command, *, source=None, sink=subprocess.PIPE, timeout=120):
    return subprocess.run(
        [
            "ssh",
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            "ConnectTimeout=10",
            "--",
            host,
            command,
        ],
        stdin=source if source is not None else subprocess.DEVNULL,
        stdout=sink,
        stderr=subprocess.PIPE,
        timeout=timeout,
        check=False,
    )


def _ssh(profile, attempt, action, *args, source=None, sink=subprocess.PIPE, timeout=None):
    host, _, _, _, _, _ = validate_profile(profile)
    if not isinstance(attempt, str) or not _RUN_ID.fullmatch(attempt):
        raise ValueError("Expected a saved remote attempt identifier.")
    command = shlex.join(("bash", "-c", _REMOTE, "nuke-openfoam", action, attempt, *args))
    try:
        # timeout budgets the whole operation; the SSH connect timeout in
        # _connect stays a separate 10s. Stage/fetch pass the profile's
        # transfer timeout; every other action keeps the 120s default.
        result = _connect(
            host, command, source=source, sink=sink, timeout=120 if timeout is None else timeout
        )
    except subprocess.TimeoutExpired as error:
        raise ValueError(
            "The remote request timed out. Refresh this attempt before submitting again."
        ) from error
    if result.returncode:
        detail = result.stderr.decode(errors="replace").strip()[-2400:]
        raise ValueError(
            detail or f"The remote {action} request failed (exit {result.returncode})."
        )
    return result.stdout


def _probe_finding(code, message, suggestion, *, severity="error"):
    return {
        "code": f"openfoam.{code}",
        "severity": severity,
        "message": message,
        "suggestion": suggestion,
    }


def _probe_failed(result, host):
    detail = result.stderr.decode(errors="replace").lower()
    if result.returncode == 21:
        return _probe_finding(
            "remote-setup",
            "The remote OpenFOAM setup script could not be sourced.",
            "Check its path and readability on the selected host.",
        )
    if "host key" in detail or "host identification has changed" in detail:
        return _probe_finding(
            "remote-host-key",
            f"The SSH host key for {host} could not be verified.",
            "Verify the host key in your OpenSSH client.",
        )
    if "permission denied" in detail:
        return _probe_finding(
            "remote-auth",
            f"SSH could not authenticate to {host}.",
            "Check the SSH alias and key-based login on the IDE backend.",
        )
    return _probe_finding(
        "remote-unreachable",
        f"The connection check could not reach a usable shell on {host}.",
        "Check the SSH alias, network access, and Bash on the remote host.",
    )


def probe_connection(profile, solver, ranks):
    """Read a remote runtime's available commands without staging or starting a case."""
    host, mode, setup, _, _, _ = validate_profile(profile)
    if (
        not isinstance(solver, str)
        or solver not in _SOLVERS
        or type(ranks) is not int
        or not 1 <= ranks <= 64
    ):
        raise ValueError("Choose a supported solver and a process count from 1 to 64.")
    tools = [solver, "tar", "awk"]
    if mode == "slurm":
        tools.extend(("sbatch", "squeue", "sacct", "scancel"))
    else:
        tools.extend(("nohup", "setsid", "/proc/self/stat"))
    if ranks > 1:
        tools.extend(("decomposePar", "reconstructPar", "srun" if mode == "slurm" else "mpirun"))
    optional = {"sacct", "scancel"}
    command = shlex.join(("bash", "-c", _PROBE, "nuke-openfoam-probe", setup, *tools))
    try:
        result = _connect(host, command, timeout=20)
    except subprocess.TimeoutExpired:
        return {
            "success": False,
            "findings": [
                _probe_finding(
                    "remote-timeout",
                    f"The connection check to {host} timed out.",
                    "Check network access and the remote setup script.",
                )
            ],
        }
    except FileNotFoundError:
        return {
            "success": False,
            "findings": [
                _probe_finding(
                    "remote-ssh-missing",
                    "The IDE backend could not start the OpenSSH client.",
                    "Make ssh available on the backend PATH.",
                )
            ],
        }
    if result.returncode:
        return {"success": False, "findings": [_probe_failed(result, host)]}
    _, marker, output = result.stdout.decode(errors="replace").partition("nuke-openfoam-runtime\n")
    if not marker:
        return {
            "success": False,
            "findings": [
                _probe_finding(
                    "remote-probe-output",
                    "The remote host returned no runtime report.",
                    "Check the remote setup script and Bash login configuration.",
                )
            ],
        }
    rows = output.splitlines()
    version = next((row[8:].strip() for row in rows if row.startswith("version ")), None)
    version = version if version and re.fullmatch(r"[A-Za-z0-9._+-]{1,64}", version) else None
    available = [tool for tool in tools if f"available {tool}" in rows]
    missing = [tool for tool in tools if tool not in available and tool not in optional]
    missing_optional = [tool for tool in tools if tool in optional and tool not in available]
    findings = []
    if missing:
        findings.append(
            _probe_finding(
                "remote-tools",
                "Missing on the remote host: " + ", ".join(missing),
                "Check the setup script, solver installation, and launcher commands.",
            )
        )
    if missing_optional:
        findings.append(
            _probe_finding(
                "remote-optional-tools",
                "Optional Slurm commands are unavailable: " + ", ".join(missing_optional),
                "These commands provide accounting fallback and cancellation from Studio.",
                severity="warning",
            )
        )
    if not version:
        findings.append(
            _probe_finding(
                "remote-version",
                "The remote shell did not report an OpenFOAM version.",
                "Check WM_PROJECT_VERSION on the selected host.",
                severity="warning",
            )
        )
    return {
        "success": not missing,
        "connection": {"openfoamVersion": version, "tools": available},
        "findings": findings,
    }


def submit(snapshot, profile):
    from ffn_service import _load_project
    from openfoam_custom import build_custom_case, write_decomposition

    _, mode, setup, minutes, partition, transfer_timeout = validate_profile(profile)
    state = _load_project(snapshot)
    solver = state.get("solver")
    ranks = state.get("processes", 1)
    if (
        state.get("kind") != "custom"
        or solver not in _SOLVERS
        or type(ranks) is not int
        or not 1 <= ranks <= 64
    ):
        raise ValueError("Save a supported authored OpenFOAM case first.")
    case = snapshot.parent / "case"
    try:
        build_custom_case(state, case, snapshot.parent)
        if ranks > 1:
            write_decomposition(case, solver, ranks)
    except (OSError, ValueError, TypeError, KeyError) as error:
        raise RemotePreparationError(str(error)) from error
    with tempfile.TemporaryFile() as archive:
        with tarfile.open(fileobj=archive, mode="w:gz") as bundle:
            bundle.add(case, arcname="case")
            worker = _WORKER.encode()
            member = tarfile.TarInfo("worker.bash")
            member.size = len(worker)
            member.mode = 0o700
            bundle.addfile(member, io.BytesIO(worker))
        archive.seek(0)
        _ssh(profile, snapshot.parent.name, "stage", source=archive, timeout=transfer_timeout)
    _ssh(
        profile,
        snapshot.parent.name,
        "launch",
        mode,
        solver,
        str(ranks),
        str(minutes),
        partition,
        setup,
    )
    return status(snapshot, profile)


def _runtime_observation(version, distribution):
    """Bounded runtime evidence written by the worker that ran the job."""
    observed_version = (
        version if isinstance(version, str) and _RUNTIME_VERSION.fullmatch(version) else None
    )
    observed_distribution = distribution if distribution in ("esi", "foundation") else None
    return {
        "version": 1,
        "source": "remote-job",
        "capturedAt": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        "solverDistribution": (
            {"status": "observed", "value": observed_distribution}
            if observed_distribution is not None
            else {"status": "unavailable", "reason": "not-collected"}
        ),
        "solverVersion": (
            {"status": "observed", "value": observed_version}
            if observed_version is not None
            else {"status": "unavailable", "reason": "not-collected"}
        ),
        "pythonBridge": {
            "pythonVersion": {"status": "unavailable", "reason": "not-collected"},
            "ffnVersion": {"status": "unavailable", "reason": "not-collected"},
        },
    }


def status(snapshot, profile):
    _, mode, _, _, _, _ = validate_profile(profile)
    output = _ssh(profile, snapshot.parent.name, "status", mode).decode(errors="replace")
    head, separator, log = output.partition("\n---\n")
    if not separator:
        raise ValueError("The remote status reply was incomplete.")
    lines = head.split("\n")
    state = lines[0]
    if state not in (
        "missing",
        "staged",
        "queued",
        "running",
        "succeeded",
        "failed",
        "cancelled",
        "unknown",
    ):
        raise ValueError("The remote executor returned an unsupported job state.")
    times = sorted({line for line in lines[2:] if _time(line) is not None}, key=float)
    runtime_version = next(
        (
            line[len("runtime-version ") :]
            for line in lines[2:]
            if line.startswith("runtime-version ")
        ),
        None,
    )
    runtime_distribution = next(
        (
            line[len("runtime-distribution ") :]
            for line in lines[2:]
            if line.startswith("runtime-distribution ")
        ),
        None,
    )
    return {
        "state": state,
        "jobId": lines[1] or None,
        "times": times[-200:],
        "logTail": log[-8000:],
        "runtime": _runtime_observation(runtime_version, runtime_distribution),
    }


def cancel(snapshot, profile):
    _, mode, _, _, _, _ = validate_profile(profile)
    _ssh(profile, snapshot.parent.name, "cancel", mode)
    return status(snapshot, profile)


def cleanup(snapshot, profile):
    """Remove one stopped remote attempt directory; refuse any live job."""
    _, mode, _, _, _, _ = validate_profile(profile)
    output = _ssh(profile, snapshot.parent.name, "cleanup", mode).decode(errors="replace")
    lines = output.splitlines()
    if len(lines) < 2 or lines[0] not in (
        "missing",
        "staged",
        "succeeded",
        "failed",
        "cancelled",
    ):
        raise ValueError("The remote cleanup reply was incomplete.")
    if lines[1] == "removed":
        removed = True
    elif lines[1] == "absent" and lines[0] == "missing":
        removed = False
    else:
        raise ValueError("The remote cleanup reply was incomplete.")
    return {"state": lines[0], "removed": removed}


def _archive_path_allowed(parts, time_id):
    return (len(parts) == 1 and parts[0] in _LOGS) or (
        len(parts) >= 2 and parts[:2] in (("case", time_id), ("case", "postProcessing"))
    )


def _parse_manifest(data, time_id):
    """Parse the bounded TSV manifest: sha256, size, archive-relative path."""
    if len(data) > _MANIFEST_LIMIT:
        raise ValueError("The remote download checksum manifest is too large.")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ValueError("The remote download checksum manifest is malformed.") from error
    lines = text.splitlines()
    if not lines or len(lines) > _MANIFEST_ENTRIES:
        raise ValueError("The remote download checksum manifest is empty or too large.")
    manifest = {}
    total = 0
    for line in lines:
        match = _MANIFEST_LINE.fullmatch(line)
        if match is None:
            raise ValueError("The remote download checksum manifest is malformed.")
        digest, size_text, path = match.groups()
        parts = path.split("/")
        if (
            path in manifest
            or path.startswith("/")
            or "\\" in path
            or any(part in ("", ".", "..") for part in parts)
            or not _archive_path_allowed(tuple(parts), time_id)
        ):
            raise ValueError("The remote download checksum manifest is malformed.")
        size = int(size_text)
        total += size
        if total > _ARCHIVE_LIMIT:
            raise ValueError("The remote download checksum manifest is too large.")
        manifest[path] = (size, digest)
    return manifest


def _unpack(archive, staging, time_id):
    """Extract a fetched archive after verifying its checksum manifest first.

    The manifest member is located and parsed (bounded by size and entry
    count) before any data member is extracted; the returned manifest maps
    each archive path to its expected size and SHA-256 for verification
    before anything is published to the local case.
    """
    staging = Path(staging)
    archive.seek(0)
    manifest_found = False
    with tarfile.open(fileobj=archive, mode="r:gz") as bundle:
        for index, member in enumerate(bundle):
            if member.name == _MANIFEST_NAME:
                if manifest_found or not member.isfile() or member.size > _MANIFEST_LIMIT:
                    raise ValueError("The remote download checksum manifest is unsupported.")
                bundle.extract(member, staging, filter="data")
                manifest_found = True
                break
            root = Path(member.name).parts
            if (
                not _archive_path_allowed(root, time_id)
                or ".." in root
                or index > 10_000
                or not (member.isfile() or member.isdir())
            ):
                raise ValueError("The remote archive has an unsupported file, path, or size.")
    if not manifest_found:
        raise ValueError("The remote download is missing its checksum manifest.")
    try:
        manifest_data = (staging / _MANIFEST_NAME).read_bytes()
    except OSError as error:
        raise ValueError("The remote download is missing its checksum manifest.") from error
    manifest = _parse_manifest(manifest_data, time_id)
    archive.seek(0)
    total = 0
    with tarfile.open(fileobj=archive, mode="r:gz") as bundle:
        for index, member in enumerate(bundle):
            if member.name == _MANIFEST_NAME:
                if not member.isfile() or member.size > _MANIFEST_LIMIT:
                    raise ValueError("The remote download checksum manifest is unsupported.")
                total += member.size
                if index > 10_000 or total > _ARCHIVE_LIMIT:
                    raise ValueError("The remote archive has an unsupported file, path, or size.")
                continue
            root = Path(member.name).parts
            allowed = _archive_path_allowed(root, time_id)
            total += member.size
            if (
                not allowed
                or ".." in root
                or index > 10_000
                or total > _ARCHIVE_LIMIT
                or not (member.isfile() or member.isdir())
            ):
                raise ValueError("The remote archive has an unsupported file, path, or size.")
            bundle.extract(member, staging, filter="data")
    return manifest


def _sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _verify_manifest(staging, manifest):
    """Require the extracted files to match the manifest exactly, by hash."""
    staging = Path(staging)
    actual = set()
    for entry in staging.rglob("*"):
        if entry.is_symlink():
            raise ValueError("The downloaded file failed checksum verification.")
        if entry.is_file():
            relative = entry.relative_to(staging).as_posix()
            if relative != _MANIFEST_NAME:
                actual.add(relative)
    if actual != set(manifest):
        differing = sorted(actual.symmetric_difference(manifest))[0]
        raise ValueError(f"The downloaded file failed checksum verification ({differing}).")
    for path, (size, digest) in manifest.items():
        file = staging.joinpath(*path.split("/"))
        if file.stat().st_size != size or _sha256(file) != digest:
            raise ValueError(f"The downloaded file failed checksum verification ({path}).")


def _complete_field(case, region, time_id, name):
    try:
        if discover_field(case, region, time_id, name) is None:
            return False
        path = _field_path(_region_path(case / time_id, region), name)
        if path is None:
            return False
        if path.suffix == ".gz":
            tail = b""
            with gzip.open(path, "rb") as field:
                for chunk in iter(lambda: field.read(1024 * 1024), b""):
                    tail = (tail + chunk)[-512:]
        else:
            with path.open("rb") as field:
                field.seek(max(0, os.fstat(field.fileno()).st_size - 512))
                tail = field.read(512)
    except (OSError, EOFError, zlib.error):
        return False
    return tail.rstrip().endswith(
        b"// ************************************************************************* //"
    )


def _required_checkpoint_fields(solver):
    from openfoam_thermal import THERMAL_FIELDS

    if solver == "chtMultiRegionFoam":
        return {"fluid": THERMAL_FIELDS, "solid": ("p", "T")}
    if solver == "buoyantPimpleFoam":
        return {"default": THERMAL_FIELDS}
    if solver == "icoFoam":
        return {"default": ("U", "p")}
    raise ValueError("The saved solver is unsupported.")


def _complete_checkpoint(case, time_id, required):
    return all(
        _complete_field(case, region, time_id, name)
        for region, fields in required.items()
        for name in fields
    )


def local_checkpoints(snapshot, include_decomposed=False):
    """Inventory fully received writes, including a successful empty inventory."""
    from ffn_service import _load_project

    state = _load_project(snapshot)
    required = _required_checkpoint_fields(state.get("solver"))
    case = snapshot.parent / "case"
    if not _owned_directory(case):
        if case.exists() or case.is_symlink():
            raise ValueError("The local case must be an owned directory.")
        return []
    complete = [
        (time, time_id)
        for time, time_id in written_times(case)
        if time > 0 and _complete_checkpoint(case, time_id, required)
    ]
    processes = state.get("processes", 1)
    if include_decomposed and isinstance(processes, int) and 1 < processes <= 64:
        folders = [case / f"processor{rank}" for rank in range(processes)]
        if all(_owned_directory(folder) for folder in folders):
            complete.extend(
                (time, time_id)
                for time, time_id in written_times(folders[0])
                if time > 0
                and not (case / time_id).exists()
                and all(_complete_checkpoint(folder, time_id, required) for folder in folders)
            )
    return [time_id for _, time_id in sorted(set(complete))]


def fetch(snapshot, profile, time_id):
    from ffn_service import _load_project, _log_tail

    time = _time(time_id)
    if time is None or time <= 0:
        raise ValueError("Choose an exact written solver time to download.")
    _, mode, _, _, _, transfer_timeout = validate_profile(profile)
    job = status(snapshot, profile)
    if job["state"] not in ("succeeded", "failed", "cancelled") or time_id not in job["times"]:
        raise ValueError("Choose a written time from a stopped remote job.")
    solver = _load_project(snapshot).get("solver")
    required = _required_checkpoint_fields(solver)
    case = snapshot.parent / "case"
    if not case.is_dir() or case.is_symlink():
        raise ValueError("The original locally built case is unavailable.")

    def check_destination():
        destination = case / time_id
        if destination.is_symlink() or (
            destination.exists() and not _complete_checkpoint(case, time_id, required)
        ):
            raise ValueError(
                "The selected time conflicts with an incomplete local checkpoint. Move it aside and retry."
            )
        return destination

    def result():
        log = case / f"log.{solver}"
        return {
            "logFile": str(log),
            "logTail": _log_tail(log),
            "artifacts": [str(log)] if log.is_file() else [],
            "downloadedTime": time_id,
            "job": job,
        }

    if check_destination().exists():
        return result()
    with (
        tempfile.TemporaryDirectory(prefix=".remote-", dir=snapshot.parent) as folder,
        tempfile.TemporaryFile() as archive,
    ):
        staging = Path(folder)
        _ssh(
            profile,
            snapshot.parent.name,
            "fetch",
            mode,
            time_id,
            sink=archive,
            timeout=transfer_timeout,
        )
        if archive.tell() > _ARCHIVE_LIMIT:
            raise ValueError("The selected remote output exceeds the download limit.")
        archive.seek(0)
        manifest = _unpack(archive, staging, time_id)
        _verify_manifest(staging, manifest)
        field = staging / "case" / time_id
        if not _complete_checkpoint(staging / "case", time_id, required):
            raise ValueError(
                "The downloaded time is missing required restart fields. Choose an earlier complete write."
            )
        destination = check_destination()
        if not destination.exists():
            try:
                os.rename(field, destination)
            except OSError:
                if not check_destination().exists():
                    raise
        reports = staging / "case/postProcessing"
        if reports.is_dir() and not (case / "postProcessing").exists():
            os.rename(reports, case / "postProcessing")
        for name in _LOGS:
            file = staging / name
            if file.is_file():
                os.replace(file, case / f"log.{solver if name == 'solver.log' else file.stem}")
    return result()

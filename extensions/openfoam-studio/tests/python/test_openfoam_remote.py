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
"""Exercise the SSH transport and scheduler commands without contacting a host."""

from __future__ import annotations

import gzip
import io
import json
import os
import shlex
import shutil
import subprocess
import tarfile
import time
from uuid import uuid4

import pytest
from ffn_service import dispatch
from openfoam_remote import _unpack, cancel, fetch, status, submit
from test_openfoam_custom import channel_state


@pytest.fixture
def remote(tmp_path, monkeypatch):
    tools = tmp_path / "bin"
    tools.mkdir()
    home = tmp_path / "remote"
    home.mkdir()
    monkeypatch.setenv("PATH", f"{tools}:{os.environ['PATH']}")

    def executable(name, body):
        file = tools / name
        file.write_text("#!/bin/bash\nset -eu\n" + body)
        file.chmod(0o700)

    executable(
        "ssh",
        """
test "${@: -2:1}" = fixture-host
test "$2" = BatchMode=yes
test "$4" = StrictHostKeyChecking=yes
export HOME=REMOTE_HOME
exec bash -c "${@: -1}"
""".replace("REMOTE_HOME", shlex.quote(str(home))),
    )
    executable(
        "icoFoam",
        """
cp -R 0 0.05
printf 'Time = 0.05\n'
if [ "${NUKE_REMOTE_TEST_HOLD:-}" = 1 ]; then sleep 45; fi
cp -R 0 0.1
printf 'Time = 0.1\n'
""",
    )
    executable(
        "sbatch",
        """
printf '%s\n' "$@" > submission
printf 'PENDING\n' > scheduler-state
printf '42;fixture-cluster\n'
""",
    )
    executable(
        "squeue",
        """
if grep -Eq 'PENDING|RUNNING' scheduler-state; then
    if [[ " $* " == *" --name "* ]]; then printf '42\n'; else cat scheduler-state; fi
else
    printf 'Job left the active queue\n' >&2
    exit 1
fi
""",
    )

    executable(
        "reconstructPar",
        """
test "$1" = -time
test -d "processor1/$2"
cp -R "processor0/$2" "$2"
printf 'Reconstructed %s\n' "$2"
""",
    )
    executable("sacct", "cat scheduler-state")
    executable("scancel", 'test "$1" = 42\nprintf "CANCELLED by 1000\\n" > scheduler-state')

    def build(_state, case, _folder):
        initial = case / "0"
        initial.mkdir(parents=True)
        for name, class_name, dims in (
            ("p", "volScalarField", "0 2 -2 0 0 0 0"),
            ("U", "volVectorField", "0 1 -1 0 0 0 0"),
        ):
            (initial / name).write_text(
                f"FoamFile\n{{\n    class {class_name};\n    object {name};\n}}\n"
                f"dimensions [{dims}];\n"
                "// ************************************************************************* //\n"
            )

    monkeypatch.setattr("openfoam_custom.build_custom_case", build)
    attempt = tmp_path / str(uuid4())
    attempt.mkdir()
    snapshot = attempt / "input.json"
    snapshot.write_text(json.dumps({"state": channel_state()}))
    directory = home / ".cache/nuke-openfoam" / attempt.name
    return snapshot, directory


def wait_for(snapshot, profile, expected, *, written=False):
    for _ in range(160):
        job = status(snapshot, profile)
        if job["state"] == expected and (not written or "0.05" in job["times"]):
            return job
        time.sleep(0.05)
    pytest.fail(f"Remote attempt did not reach {expected}: {job}")


def test_explicit_remote_check_does_not_stage_or_submit(remote, monkeypatch):
    snapshot, directory = remote
    monkeypatch.setenv("WM_PROJECT_VERSION", "v2606")
    request = {
        "operation": "remoteJob",
        "action": "check",
        "solver": "icoFoam",
        "processes": 1,
        "remoteProfile": {"host": "fixture-host", "mode": "slurm"},
    }
    before = snapshot.read_bytes()
    result = dispatch(request)
    assert result["success"], result
    assert result["connection"]["openfoamVersion"] == "v2606"
    assert {"icoFoam", "sbatch", "squeue", "sacct", "scancel"} <= set(result["connection"]["tools"])
    assert not directory.parent.exists()
    assert snapshot.read_bytes() == before
    request["remoteProfile"]["bashrc"] = "/nonexistent/openfoam-test-script"
    result = dispatch(request)
    assert not result["success"]
    assert result["findings"][0]["code"] == "openfoam.remote-setup"
    assert not directory.parent.exists()


def test_parallel_remote_check_names_missing_tools_and_hides_ssh_output(remote, monkeypatch):
    _, directory = remote
    import openfoam_remote

    connect = openfoam_remote._connect

    def missing(host, command, **kwargs):
        result = connect(host, command, **kwargs)
        result.stdout = result.stdout.replace(b"available srun\n", b"")
        return result

    monkeypatch.setattr(openfoam_remote, "_connect", missing)
    profile = {"host": "fixture-host", "mode": "slurm"}
    result = openfoam_remote.probe_connection(profile, "icoFoam", 2)
    assert not result["success"]
    assert "srun" in result["findings"][0]["message"]
    assert not directory.parent.exists()

    def no_accounting(host, command, **kwargs):
        result = connect(host, command, **kwargs)
        result.stdout = result.stdout.replace(b"available sacct\n", b"")
        return result

    monkeypatch.setattr(openfoam_remote, "_connect", no_accounting)
    result = openfoam_remote.probe_connection(profile, "icoFoam", 1)
    assert result["success"]
    assert any(
        finding["code"] == "openfoam.remote-optional-tools" and finding["severity"] == "warning"
        for finding in result["findings"]
    )

    def denied(host, command, **kwargs):
        return subprocess.CompletedProcess(
            command, 255, b"", b"Permission denied with private config output"
        )

    monkeypatch.setattr(openfoam_remote, "_connect", denied)
    result = openfoam_remote.probe_connection(profile, "icoFoam", 1)
    assert result["findings"][0]["code"] == "openfoam.remote-auth"
    assert "private config output" not in str(result)


def test_ssh_launch_reconnect_and_download_exact_write(remote):
    snapshot, directory = remote
    profile = {"host": "fixture-host", "mode": "ssh"}
    missing = status(snapshot, profile)
    assert missing["state"] == "missing"
    assert missing["runtime"] == {
        "version": 1,
        "source": "remote-job",
        "capturedAt": missing["runtime"]["capturedAt"],
        "solverDistribution": {"status": "unavailable", "reason": "not-collected"},
        "solverVersion": {"status": "unavailable", "reason": "not-collected"},
        "pythonBridge": {
            "pythonVersion": {"status": "unavailable", "reason": "not-collected"},
            "ffnVersion": {"status": "unavailable", "reason": "not-collected"},
        },
    }
    assert submit(snapshot, profile)["state"] in ("queued", "running", "succeeded")
    job = wait_for(snapshot, profile, "succeeded")
    assert job["times"] == ["0.05", "0.1"]
    assert "Time = 0.1" in job["logTail"]
    assert (directory / "case/0.1/U").is_file()
    result = fetch(snapshot, profile, "0.05")
    assert result["downloadedTime"] == "0.05"
    assert (snapshot.parent / "case/0.05/U").is_file()
    assert not (snapshot.parent / "case/0.1").exists()


def test_remote_job_reports_bounded_launch_runtime(remote, monkeypatch):
    snapshot, directory = remote
    monkeypatch.setenv("WM_PROJECT_VERSION", "v2606")
    profile = {"host": "fixture-host", "mode": "ssh"}
    submit(snapshot, profile)
    job = wait_for(snapshot, profile, "succeeded")
    assert job["runtime"]["solverDistribution"] == {"status": "observed", "value": "esi"}
    assert job["runtime"]["solverVersion"] == {"status": "observed", "value": "v2606"}
    assert job["runtime"]["pythonBridge"]["pythonVersion"] == {
        "status": "unavailable",
        "reason": "not-collected",
    }
    serialized = json.dumps(job["runtime"])
    assert "fixture-host" not in serialized
    assert str(directory) not in serialized
    assert str(snapshot.parent) not in serialized


def test_inventory_distinguishes_empty_complete_and_partial_local_writes(remote):
    snapshot, directory = remote
    profile = {"host": "fixture-host", "mode": "ssh"}
    submit(snapshot, profile)
    wait_for(snapshot, profile, "succeeded")
    request = {"operation": "listRemoteCheckpoints", "projectFile": str(snapshot)}
    assert dispatch(request) == {"success": True, "times": [], "findings": []}

    shutil.copytree(directory / "case/0.1", directory / "case/0.15")
    velocity = directory / "case/0.15/U"
    velocity.with_suffix(".gz").write_bytes(gzip.compress(velocity.read_bytes()))
    velocity.unlink()
    fetch(snapshot, profile, "0.05")
    local = snapshot.parent / "case"
    (local / "0.1").mkdir()
    shutil.copyfile(directory / "case/0.1/p", local / "0.1/p")
    assert dispatch(request)["times"] == ["0.05"]
    with pytest.raises(ValueError, match="conflicts with an incomplete local checkpoint"):
        fetch(snapshot, profile, "0.1")
    assert not (local / "0.1/U").exists()
    shutil.move(local / "0.1", snapshot.parent / "partial")
    for time_id in ("0.1", "0.15"):
        assert fetch(snapshot, profile, time_id)["downloadedTime"] == time_id
    assert set(dispatch(request)["times"]) == {"0.05", "0.1", "0.15"}
    compressed = local / "0.15/U.gz"
    compressed.write_bytes(compressed.read_bytes()[:-4])
    assert set(dispatch(request)["times"]) == {"0.05", "0.1"}


def test_ssh_cancel_and_recover_previous_write(remote, monkeypatch):
    snapshot, directory = remote
    monkeypatch.setenv("NUKE_REMOTE_TEST_HOLD", "1")
    profile = {"host": "fixture-host", "mode": "ssh"}
    submit(snapshot, profile)
    try:
        wait_for(snapshot, profile, "running", written=True)
        with pytest.raises(ValueError, match="stopped remote job"):
            fetch(snapshot, profile, "0.05")
    finally:
        cancel(snapshot, profile)
    wait_for(snapshot, profile, "cancelled")
    (directory / "case/0.05/p").write_text("incomplete field")
    with pytest.raises(ValueError, match="missing required restart fields"):
        fetch(snapshot, profile, "0.05")
    assert not (snapshot.parent / "case/0.05").exists()
    (directory / "case/0.05/p").write_bytes((directory / "case/0/p").read_bytes())
    result = fetch(snapshot, profile, "0.05")
    assert result["job"]["state"] == "cancelled"
    assert (snapshot.parent / "case/0.05/p").is_file()


def test_slurm_queue_accounting_and_download(remote):
    snapshot, directory = remote
    profile = {"host": "fixture-host", "mode": "slurm", "partition": "compute", "minutes": 12}
    queued = submit(snapshot, profile)
    assert queued["state"] == "queued" and queued["jobId"] == "42"
    argv = (directory / "submission").read_text().splitlines()
    assert set(argv[:6]) == {
        "--parsable",
        f"--job-name=nuke-{snapshot.parent.name}",
        "--ntasks=1",
        "--time=12",
        "--output=scheduler.log",
        "--partition=compute",
    }
    (directory / "scheduler-state").write_text("RUNNING\n")
    assert status(snapshot, profile)["state"] == "running"
    subprocess.run(["bash", *argv[6:]], cwd=directory, check=True)
    assert status(snapshot, profile)["state"] == "succeeded"
    assert fetch(snapshot, profile, "0.1")["downloadedTime"] == "0.1"


def test_slurm_cancel_uses_saved_job_id(remote):
    snapshot, _ = remote
    profile = {"host": "fixture-host", "mode": "slurm"}
    assert submit(snapshot, profile)["jobId"] == "42"
    assert cancel(snapshot, profile)["state"] == "cancelled"


def test_slurm_recovers_only_the_selected_parallel_checkpoint(remote):
    snapshot, directory = remote
    state = {**channel_state(), "processes": 2}
    snapshot.write_text(json.dumps({"state": state}))
    profile = {"host": "fixture-host", "mode": "slurm"}
    submit(snapshot, profile)
    for rank in (0, 1):
        for written in ("0.05", "0.1"):
            shard = directory / "case" / f"processor{rank}" / written
            shard.mkdir(parents=True)
            for field in ("U", "p"):
                (shard / field).write_bytes((directory / "case/0" / field).read_bytes())
    (directory / "scheduler-state").write_text("TIMEOUT\n")
    job = status(snapshot, profile)
    assert job["state"] == "failed" and job["times"] == ["0.05", "0.1"]
    assert fetch(snapshot, profile, "0.05")["job"]["state"] == "failed"
    assert (snapshot.parent / "case/0.05/U").is_file()
    assert not (snapshot.parent / "case/0.1").exists()
    assert (snapshot.parent / "case/log.checkpoint").read_text().strip() == "Reconstructed 0.05"


@pytest.mark.parametrize(
    "name, link", [("case/0.1/../../../stray", None), ("case/0.1/U", "/etc/passwd")]
)
def test_remote_archive_rejects_escapes(tmp_path, name, link):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:gz") as archive:
        member = tarfile.TarInfo(name)
        if link:
            member.type = tarfile.SYMTYPE
            member.linkname = link
        archive.addfile(member)
    data.seek(0)
    with pytest.raises(ValueError, match="unsupported"):
        _unpack(data, tmp_path, "0.1")
    assert not list(tmp_path.iterdir())

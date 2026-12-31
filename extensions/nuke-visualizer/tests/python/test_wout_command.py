# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""CLI contract tests for ``base.wout``.

Pure error/discovery tests run in the minimal environment; the end-to-end
success payload test requires netCDF4 and vtk and skips cleanly otherwise.
"""

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import pytest

pytest.importorskip("numpy")

from nuke_viz.plugin import get_commands, setup_parser_for_handler  # noqa: E402
from plugins.base.commands import wout as wout_cmds  # noqa: E402
from plugins.base.lib import wout  # noqa: E402

_PYTHON_DIR = Path(__file__).resolve().parents[2] / "python"
_SERVER_PY = _PYTHON_DIR / "server.py"
_ROOT = Path(__file__).resolve().parents[4]
_FIXTURES = _ROOT / "tests" / "ui" / "fixtures"


def _parse(argv):
    parser = argparse.ArgumentParser()
    setup_parser_for_handler(wout_cmds.cmd_wout, parser)
    return parser.parse_args(argv)


def _stderr_error(capsys):
    captured = capsys.readouterr()
    assert captured.out == ""
    stderr = captured.err.strip()
    payload = json.loads(stderr)
    assert isinstance(payload, dict) and isinstance(payload.get("error"), str)
    assert payload["error"]
    assert "Traceback" not in captured.err
    return payload["error"]


def test_command_is_registered_and_help_works():
    from nuke_viz.registry import discover_plugins

    discover_plugins()
    assert "base.wout" in get_commands()
    assert "base.probe" in get_commands()

    proc = subprocess.run(
        [sys.executable, str(_SERVER_PY), "base.wout", "--help"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert proc.returncode == 0
    assert "usage:" in proc.stdout
    assert "Traceback" not in proc.stderr


def test_missing_file_reports_single_json_error(capsys):
    args = _parse(["--file", "/no/such/wout.nc"])
    rc = wout_cmds.cmd_wout(args)
    assert rc == 1
    error = _stderr_error(capsys)
    assert "not found" in error.lower()


def test_missing_netcdf4_dependency_stub_reports_json_error(tmp_path, monkeypatch, capsys):
    fake_file = tmp_path / "wout.nc"
    fake_file.write_bytes(b"fake")
    monkeypatch.setitem(sys.modules, "netCDF4", None)
    monkeypatch.setattr(wout, "HAS_NETCDF4", False)
    args = _parse(["--file", str(fake_file)])
    rc = wout_cmds.cmd_wout(args)
    assert rc == 1
    error = _stderr_error(capsys)
    assert "netCDF4" in error


def test_missing_vtk_dependency_stub_reports_json_error(tmp_path, monkeypatch, capsys):
    fake_file = tmp_path / "wout.nc"
    fake_file.write_bytes(b"fake")
    monkeypatch.setitem(sys.modules, "netCDF4", ModuleType("netCDF4"))
    monkeypatch.setattr(wout, "HAS_NETCDF4", True)
    monkeypatch.setitem(sys.modules, "vtk", None)
    monkeypatch.setattr(wout, "HAS_VTK", False)
    args = _parse(["--file", str(fake_file)])
    rc = wout_cmds.cmd_wout(args)
    assert rc == 1
    error = _stderr_error(capsys)
    assert "vtk" in error.lower()


def test_command_success_payload_and_failure_contract(tmp_path):
    pytest.importorskip("netCDF4")
    pytest.importorskip("vtk")
    env = dict(os.environ)
    env["TMPDIR"] = str(tmp_path / "tmp")
    (tmp_path / "tmp").mkdir()
    fixture = _FIXTURES / "wout_circle.nc"
    assert fixture.is_file()
    proc = subprocess.run(
        [sys.executable, str(_SERVER_PY), "base.wout", "--file", str(fixture)],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    assert proc.returncode == 0, proc.stderr
    assert proc.stderr == ""
    lines = [line for line in proc.stdout.splitlines() if line]
    assert len(lines) == 1
    payload = json.loads(lines[0])
    assert payload["version"] == 1
    assert payload["nfp"] == 1
    assert payload["levels"][-1]["index"] == 8
    assert len(payload["warnings"]) == 2
    assert len(lines[0].encode("utf-8")) <= 4 * 1024 * 1024
    vtk_path = Path(payload["vtkPath"])
    assert vtk_path.is_absolute()
    assert vtk_path.is_file()
    assert vtk_path.parent == (tmp_path / "tmp" / "nuke-visualizer" / "wout").resolve()
    assert fixture.parent == _FIXTURES  # source directory has no sidecars
    assert not list(_FIXTURES.glob("wout_*.vtp"))

    # Separate arguments support paths containing spaces.
    spaced_dir = tmp_path / "dir with spaces"
    spaced_dir.mkdir()
    spaced = spaced_dir / "wout file.nc"
    spaced.write_bytes(fixture.read_bytes())
    proc_spaced = subprocess.run(
        [sys.executable, str(_SERVER_PY), "base.wout", "--file", str(spaced)],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    assert proc_spaced.returncode == 0, proc_spaced.stderr
    spaced_payload = json.loads(proc_spaced.stdout.strip())
    assert Path(spaced_payload["vtkPath"]).is_file()
    assert spaced_payload["nfp"] == 1

    # Malformed file: one JSON error on stderr, exit 1, no stdout, no traceback.
    garbage = tmp_path / "bad.nc"
    garbage.write_bytes(b"not a netcdf file")
    bad = subprocess.run(
        [sys.executable, str(_SERVER_PY), "base.wout", "--file", str(garbage)],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    assert bad.returncode == 1
    assert bad.stdout == ""
    assert "Traceback" not in bad.stderr
    bad_lines = [line for line in bad.stderr.splitlines() if line]
    assert len(bad_lines) == 1
    bad_payload = json.loads(bad_lines[0])
    assert isinstance(bad_payload.get("error"), str) and bad_payload["error"]


def test_invalid_wout_fixture_cli_refuses_with_json_error_and_no_artifact(tmp_path):
    pytest.importorskip("netCDF4")
    pytest.importorskip("vtk")
    env = dict(os.environ)
    env["TMPDIR"] = str(tmp_path / "tmp")
    (tmp_path / "tmp").mkdir()
    fixture = _FIXTURES / "wout_invalid.nc"
    before = fixture.read_bytes()
    proc = subprocess.run(
        [sys.executable, str(_SERVER_PY), "base.wout", "--file", str(fixture)],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    assert proc.returncode == 1
    assert proc.stdout == ""
    assert "Traceback" not in proc.stderr
    lines = [line for line in proc.stderr.splitlines() if line]
    assert len(lines) == 1
    payload = json.loads(lines[0])
    error = payload["error"].lower()
    assert "vmec" in error
    assert "ns" in error
    assert fixture.read_bytes() == before
    assert not list((tmp_path / "tmp").rglob("*.vtp"))
    assert not list((tmp_path / "tmp").rglob("*.tmp"))


def test_asymmetric_fixture_cli_refuses_with_json_error_and_no_artifact(tmp_path):
    pytest.importorskip("netCDF4")
    pytest.importorskip("vtk")
    env = dict(os.environ)
    env["TMPDIR"] = str(tmp_path / "tmp")
    (tmp_path / "tmp").mkdir()
    fixture = _FIXTURES / "wout_asymmetric.nc"
    before = fixture.read_bytes()
    proc = subprocess.run(
        [sys.executable, str(_SERVER_PY), "base.wout", "--file", str(fixture)],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    assert proc.returncode == 1
    assert proc.stdout == ""
    assert "Traceback" not in proc.stderr
    lines = [line for line in proc.stderr.splitlines() if line]
    assert len(lines) == 1
    payload = json.loads(lines[0])
    error = payload["error"].lower()
    assert "asymmetric" in error
    assert "lasym" in error
    assert "symmetric" in error
    assert fixture.read_bytes() == before
    assert not list((tmp_path / "tmp").rglob("*.vtp"))
    assert not list((tmp_path / "tmp").rglob("*.tmp"))


def test_nonconverged_fixture_cli_succeeds_with_diagnostic_warning(tmp_path):
    pytest.importorskip("netCDF4")
    pytest.importorskip("vtk")
    env = dict(os.environ)
    env["TMPDIR"] = str(tmp_path / "tmp")
    (tmp_path / "tmp").mkdir()
    fixture = _FIXTURES / "wout_nonconverged.nc"
    before = fixture.read_bytes()
    proc = subprocess.run(
        [sys.executable, str(_SERVER_PY), "base.wout", "--file", str(fixture)],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    assert proc.returncode == 0, proc.stderr
    assert proc.stderr == ""
    lines = [line for line in proc.stdout.splitlines() if line]
    assert len(lines) == 1
    payload = json.loads(lines[0])
    assert payload["ierFlag"] == 1
    assert payload["nfp"] == 3
    assert len(payload["warnings"]) == 1
    warning = payload["warnings"][0].lower()
    assert "ier_flag" in warning
    assert "diagnostic" in warning
    vtk_path = Path(payload["vtkPath"])
    assert vtk_path.is_absolute()
    assert vtk_path.is_file()
    assert vtk_path.stat().st_size <= 32 * 1024 * 1024
    assert len(lines[0].encode("utf-8")) < 4 * 1024 * 1024
    assert fixture.read_bytes() == before

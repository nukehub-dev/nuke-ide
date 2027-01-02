# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Scientific reader tests for bounded VMEC interior magnetic-field magnitudes.

Requires netCDF4 and numpy; skipped cleanly in the minimal profile. VTK is not
required by the field reader or command.
"""

import hashlib
import json
import os
import subprocess
import sys
import warnings
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
pytest.importorskip("netCDF4")

from netCDF4 import Dataset  # noqa: E402
from plugins.base.lib import wout, wout_field  # noqa: E402
from plugins.base.lib.wout import WoutError  # noqa: E402
from wout_fixture_builder import build_circle  # noqa: E402

_UNSET = object()
_ROOT = Path(__file__).resolve().parents[4]
_FIXTURES = _ROOT / "tests" / "ui" / "fixtures"
_PYTHON_DIR = Path(__file__).resolve().parents[2] / "python"
_SERVER_PY = _PYTHON_DIR / "server.py"


def _expected_basename(path):
    digest = hashlib.sha256(Path(path).read_bytes()).hexdigest()
    return wout.artifact_file_name(digest)


def _write_field_wout(
    path,
    *,
    ns=9,
    nfp=3,
    xm_nyq=(0.0, 1.0, 1.0),
    xn_nyq=_UNSET,
    bmnc=_UNSET,
    phi=_UNSET,
    omit=(),
    lasym=0,
):
    s = np.arange(ns, dtype=np.float64) / (ns - 1)
    m_values = np.asarray(xm_nyq, dtype=np.float64)
    n_values = (
        np.asarray((0.0, -float(nfp), 0.0), dtype=np.float64)
        if xn_nyq is _UNSET
        else np.asarray(xn_nyq, dtype=np.float64)
    )
    mode_count = len(m_values)
    if bmnc is _UNSET:
        coefficients = np.zeros((ns, mode_count), dtype=np.float64)
        for row in range(1, ns):
            root = float(np.sqrt(s[row]))
            coefficients[row, 0] = 2.0 + 0.05 * root
            if mode_count > 1:
                coefficients[row, 1] = 0.07 * root
            if mode_count > 2:
                coefficients[row, 2] = 0.03 * root
    else:
        coefficients = np.asarray(bmnc, dtype=np.float64)
    phi_values = s if phi is _UNSET else np.asarray(phi, dtype=np.float64)
    with Dataset(str(path), "w", format="NETCDF4") as ds:
        ds.createDimension("radius", ns)
        ds.createDimension("mn_mode", 4)
        ds.createDimension("mn_mode_nyq", mode_count)
        ds.createVariable("ns", "i4", ())[()] = ns
        ds.createVariable("nfp", "i4", ())[()] = nfp
        ds.createVariable("lasym__logical__", "i4", ())[()] = lasym
        ds.createVariable("ier_flag", "i4", ())[()] = 0
        ds.createVariable("phi", "f8", ("radius",))[:] = phi_values
        ds.createVariable("xm", "f8", ("mn_mode",))[:] = np.asarray((0.0, 1.0, 1.0, 2.0))
        ds.createVariable("xn", "f8", ("mn_mode",))[:] = np.asarray(
            (0.0, 0.0, float(nfp), -float(nfp))
        )
        root_s = np.sqrt(s)
        rmnc = np.stack(
            [np.full(ns, 5.0), 0.5 * root_s, 0.1 * root_s, 0.02 * root_s * (1 - s)], axis=1
        )
        zmns = np.stack([np.zeros(ns), 0.5 * root_s, 0.1 * root_s, 0.02 * root_s * (1 - s)], axis=1)
        ds.createVariable("rmnc", "f8", ("radius", "mn_mode"))[:] = rmnc
        ds.createVariable("zmns", "f8", ("radius", "mn_mode"))[:] = zmns
        if "xm_nyq" not in omit:
            ds.createVariable("xm_nyq", "f8", ("mn_mode_nyq",))[:] = m_values
        if "xn_nyq" not in omit:
            ds.createVariable("xn_nyq", "f8", ("mn_mode_nyq",))[:] = n_values
        if "bmnc" not in omit:
            ds.createVariable("bmnc", "f8", ("radius", "mn_mode_nyq"))[:] = coefficients


def test_circle_fixture_matches_analytic_half_grid_interpolation():
    source = _FIXTURES / "wout_circle.nc"
    field = wout_field.read_wout_field(source, _expected_basename(source))
    assert field["version"] == 1
    assert field["digest"] == hashlib.sha256(source.read_bytes()).hexdigest()
    assert field["ns"] == 9 and field["nfp"] == 1
    assert field["samples"] == {"angles": 72, "theta": 120}
    assert field["rows"] == [1, 2, 4]
    assert field["interpolation"] == "linear-half-grid"
    assert field["unit"] == "T"
    magnitudes = np.asarray(field["magnitudes"], dtype=np.float64)
    assert magnitudes.shape == (72, 120, 3)
    assert np.all(np.isfinite(magnitudes)) and np.all(magnitudes >= 0.0)
    s = np.arange(9, dtype=np.float64) / 8.0
    theta = np.arange(120) * (2.0 * np.pi / 120)
    for index, row in enumerate((1, 2, 4)):
        c0 = 0.5 * ((2.0 + 0.05 * np.sqrt(s[row])) + (2.0 + 0.05 * np.sqrt(s[row + 1])))
        c1 = 0.07 * 0.5 * (np.sqrt(s[row]) + np.sqrt(s[row + 1]))
        c2 = 0.03 * 0.5 * (np.sqrt(s[row]) + np.sqrt(s[row + 1]))
        for angle_index in (0, 37):
            phi = 2.0 * np.pi * angle_index / 72
            analytic = c0 + c1 * np.cos(theta + phi) + c2 * np.cos(theta)
            assert np.max(np.abs(magnitudes[angle_index, :, index] - analytic)) < 1e-12


def test_three_period_fixture_is_nonaxisymmetric_and_matches_formula():
    source = _FIXTURES / "wout_three_period.nc"
    field = wout_field.read_wout_field(source, _expected_basename(source))
    assert field["nfp"] == 3
    magnitudes = np.asarray(field["magnitudes"], dtype=np.float64)
    assert magnitudes.shape == (72, 120, 3)
    assert np.max(np.abs(magnitudes[0] - magnitudes[18])) > 1e-3
    s = np.arange(9, dtype=np.float64) / 8.0
    root_s = np.sqrt(s)
    theta = np.arange(120) * (2.0 * np.pi / 120)
    for row in (1, 2, 4):
        coeff = 0.5 * (
            np.asarray(
                (2.0 + 0.05 * root_s[row], 0.07 * root_s[row], 0.03 * root_s[row]), dtype=np.float64
            )
            + np.asarray(
                (2.0 + 0.05 * root_s[row + 1], 0.07 * root_s[row + 1], 0.03 * root_s[row + 1]),
                dtype=np.float64,
            )
        )
        column = field["rows"].index(row)
        for angle_index in (0, 18, 71):
            phi = 2.0 * np.pi * angle_index / (72 * 3)
            expected = coeff[0] + coeff[1] * np.cos(theta + 3.0 * phi) + coeff[2] * np.cos(theta)
            assert np.max(np.abs(magnitudes[angle_index, :, column] - expected)) < 1e-12


def test_evaluate_field_magnitudes_single_harmonic_signed_mode_and_period():
    m = np.asarray((0.0, 1.0, 1.0))
    n = np.asarray((0.0, 0.0, -3.0))
    coefficients = np.asarray(((1.5, 0.2, 0.05),))
    values = wout_field.evaluate_field_magnitudes(coefficients, m, n, 3, angles=6, theta_count=8)
    theta = np.arange(8) * (2.0 * np.pi / 8)
    assert values.shape == (6, 8, 1)
    for angle_index in range(6):
        phi = 2.0 * np.pi * angle_index / (6 * 3)
        expected = 1.5 + 0.2 * np.cos(theta) + 0.05 * np.cos(theta + 3.0 * phi)
        assert np.max(np.abs(values[angle_index, :, 0] - expected)) < 1e-14
    # One full field period at phi=2*pi/nfp equals phi=0 for stored xn=-3*nfp.
    phi_period = 2.0 * np.pi / 3
    endpoint = 1.5 + 0.2 * np.cos(theta) + 0.05 * np.cos(theta + 3.0 * phi_period)
    start = 1.5 + 0.2 * np.cos(theta) + 0.05 * np.cos(theta)
    assert np.max(np.abs(endpoint - start)) < 1e-14
    assert np.allclose(np.max(values[0], axis=0), values[0].max())


def test_constant_and_zero_magnitudes():
    m = np.asarray((0.0,))
    n = np.asarray((0.0,))
    constant = wout_field.evaluate_field_magnitudes(
        np.asarray(((2.25,),)), m, n, 5, angles=4, theta_count=5
    )
    assert np.allclose(constant, 2.25)
    assert (
        wout_field.evaluate_field_magnitudes(
            np.zeros((1, 1)), m, n, 5, angles=4, theta_count=5
        ).max()
        == 0.0
    )


def test_wrong_artifact_basename_is_rejected(tmp_path):
    source = tmp_path / "wout.nc"
    build_circle(source)
    wrong = wout.artifact_file_name("0" * 64)
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(source, wrong)
    assert "stale geometry artifact" in str(excinfo.value).lower()
    for bad in ("", "../wout.nc", "/tmp/x.vtp", "wout_x.vtp", "wout_" + "0" * 64 + ".vtp\0"):
        with pytest.raises(WoutError):
            wout_field.read_wout_field(source, bad)


def test_missing_field_variables_fail_cleanly(tmp_path):
    source = tmp_path / "wout_nofield.nc"
    _write_field_wout(source, omit=("bmnc",))
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(source, _expected_basename(source))
    assert "bmnc" in str(excinfo.value)
    assert "geometry remains usable" in str(excinfo.value)


def test_bad_padding_wrong_order_and_nonfinite_are_rejected(tmp_path):
    bad_padding = tmp_path / "wout_pad.nc"
    _write_field_wout(bad_padding)
    with Dataset(str(bad_padding), "r+") as ds:
        ds.variables["bmnc"][0, 0] = 1e-9
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(bad_padding, _expected_basename(bad_padding))
    assert "padding" in str(excinfo.value).lower()

    wrong_order = tmp_path / "wout_order.nc"
    with Dataset(str(wrong_order), "w", format="NETCDF4") as ds:
        ds.createDimension("radius", 9)
        ds.createDimension("mn_mode_nyq", 3)
        ds.createDimension("mn_mode", 4)
        ds.createVariable("ns", "i4", ())[()] = 9
        ds.createVariable("nfp", "i4", ())[()] = 3
        ds.createVariable("lasym__logical__", "i4", ())[()] = 0
        s = np.arange(9) / 8.0
        ds.createVariable("phi", "f8", ("radius",))[:] = s
        ds.createVariable("xm", "f8", ("mn_mode",))[:] = np.asarray((0.0, 1.0, 1.0, 2.0))
        ds.createVariable("xn", "f8", ("mn_mode",))[:] = np.asarray((0.0, 0.0, 3.0, -3.0))
        ds.createVariable("rmnc", "f8", ("radius", "mn_mode"))[:] = np.zeros((9, 4))
        ds.createVariable("zmns", "f8", ("radius", "mn_mode"))[:] = np.zeros((9, 4))
        ds.createVariable("xm_nyq", "f8", ("mn_mode_nyq",))[:] = np.asarray((0.0, 1.0, 1.0))
        ds.createVariable("xn_nyq", "f8", ("mn_mode_nyq",))[:] = np.asarray((0.0, 0.0, -3.0))
        ds.createVariable("bmnc", "f8", ("mn_mode_nyq", "radius"))[:] = np.zeros((3, 9))
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(wrong_order, _expected_basename(wrong_order))
    assert "layout" in str(excinfo.value).lower()

    nonfinite = tmp_path / "wout_nan.nc"
    _write_field_wout(nonfinite)
    with Dataset(str(nonfinite), "r+") as ds:
        ds.variables["bmnc"][2, 0] = np.nan
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(nonfinite, _expected_basename(nonfinite))
    assert "non-finite" in str(excinfo.value).lower()


def test_negative_magnitude_and_unresolved_nyquist_modes_are_rejected(tmp_path):
    negative = tmp_path / "wout_negative.nc"
    coefficients = np.zeros((9, 3))
    coefficients[1:, 1] = -0.25
    _write_field_wout(negative, bmnc=coefficients)
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(negative, _expected_basename(negative))
    assert "negative" in str(excinfo.value).lower()

    nyquist = tmp_path / "wout_nyquist.nc"
    _write_field_wout(nyquist, xm_nyq=(0.0, 1.0, 1.0), xn_nyq=(0.0, -36.0 * 3.0, 0.0))
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(nyquist, _expected_basename(nyquist))
    lowered = str(excinfo.value).lower()
    assert "nyquist" in lowered or "mode" in lowered
    assert "RuntimeWarning" not in str(excinfo.value)

    huge = tmp_path / "wout_huge_modes.nc"
    _write_field_wout(
        huge,
        xm_nyq=(0.0, 1e300, 1.0),
        xn_nyq=(0.0, 0.0, 0.0),
        nfp=3,
    )
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        with pytest.raises(WoutError) as excinfo:
            wout_field.read_wout_field(huge, _expected_basename(huge))
        assert "mode" in str(excinfo.value).lower()
        assert not [entry for entry in caught if issubclass(entry.category, RuntimeWarning)]

    huge_n = tmp_path / "wout_huge_n.nc"
    _write_field_wout(
        huge_n,
        xm_nyq=(0.0, 1.0, 1.0),
        xn_nyq=(0.0, 1e300, 0.0),
        nfp=1,
    )
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        with pytest.raises(WoutError) as excinfo:
            wout_field.read_wout_field(huge_n, _expected_basename(huge_n))
        assert "mode" in str(excinfo.value).lower()
        assert not [entry for entry in caught if issubclass(entry.category, RuntimeWarning)]


def test_canonical_unique_mode_order_is_enforced(tmp_path):
    unsorted = tmp_path / "wout_unsorted_modes.nc"
    _write_field_wout(
        unsorted,
        xm_nyq=(0.0, 1.0, 0.0),
        xn_nyq=(0.0, 0.0, 0.0),
    )
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(unsorted, _expected_basename(unsorted))
    assert "canonical" in str(excinfo.value).lower()

    duplicate = tmp_path / "wout_duplicate_modes.nc"
    _write_field_wout(
        duplicate,
        xm_nyq=(0.0, 1.0, 1.0),
        xn_nyq=(0.0, 0.0, 0.0),
    )
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(duplicate, _expected_basename(duplicate))
    assert "canonical" in str(excinfo.value).lower() or "unique" in str(excinfo.value).lower()


def test_field_artifact_key_helpers_are_strict():
    digest = "a" * 64
    key = wout_field.field_artifact_key(digest)
    assert len(key) == 64 and set(key) <= set("0123456789abcdef")
    assert wout_field.field_artifact_file_name(digest) == f"wout_field_{key}.json"
    for bad in ("A" * 64, "a" * 63, "a" * 65, "+" + "a" * 63, "-" + "a" * 63, "g" * 64, 123):
        with pytest.raises(WoutError):
            wout_field.field_artifact_key(bad)


def test_source_change_during_field_read_is_detected(tmp_path, monkeypatch):
    source = tmp_path / "wout.nc"
    build_circle(source)
    original = wout_field._extract_field_dataset

    def mutate(dataset):
        result = original(dataset)
        with open(source, "r+b") as handle:
            handle.seek(0)
            handle.write(b"mutated")
            handle.flush()
        os.utime(source, ns=(source.stat().st_atime_ns, source.stat().st_mtime_ns + 1))
        return result

    monkeypatch.setattr(wout_field, "_extract_field_dataset", mutate)
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(source, _expected_basename(source))
    assert "changed" in str(excinfo.value).lower()


def test_json_size_limit_is_enforced(tmp_path, monkeypatch):
    source = _FIXTURES / "wout_circle.nc"
    monkeypatch.setattr(wout_field, "FIELD_MAX_JSON_BYTES", 128)
    with pytest.raises(WoutError) as excinfo:
        wout_field.read_wout_field(source, _expected_basename(source))
    assert "limit" in str(excinfo.value).lower()


def test_command_help_missing_and_success_contract(tmp_path):
    env = dict(os.environ)
    env["TMPDIR"] = str(tmp_path / "tmp")
    (tmp_path / "tmp").mkdir()
    help_proc = subprocess.run(
        [sys.executable, str(_SERVER_PY), "base.wout-field", "--help"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert help_proc.returncode == 0
    assert "usage:" in help_proc.stdout
    assert "Traceback" not in help_proc.stderr

    missing = subprocess.run(
        [
            sys.executable,
            str(_SERVER_PY),
            "base.wout-field",
            "--file",
            "/no/such/wout.nc",
            "--artifact-basename",
            "wout_" + "0" * 64 + ".vtp",
        ],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert missing.returncode == 1
    assert missing.stdout == ""
    assert "Traceback" not in missing.stderr
    error_payload = json.loads(missing.stderr.strip())
    assert isinstance(error_payload.get("error"), str) and error_payload["error"]

    fixture = _FIXTURES / "wout_circle.nc"
    before = fixture.read_bytes()
    proc = subprocess.run(
        [
            sys.executable,
            str(_SERVER_PY),
            "base.wout-field",
            "--file",
            str(fixture),
            "--artifact-basename",
            _expected_basename(fixture),
        ],
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    assert proc.returncode == 0, proc.stderr
    assert proc.stderr == ""
    payload = json.loads(proc.stdout.strip())
    assert payload["version"] == 1
    assert payload["rows"] == [1, 2, 4]
    assert len(proc.stdout.strip().encode("utf-8")) <= 1024 * 1024
    assert fixture.read_bytes() == before
    assert not list(fixture.parent.glob("wout_field_*"))

# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Scientific reader tests for symmetric VMEC wout files.

These tests require netCDF4 and vtk (the full scientific environment) and are
skipped cleanly in the minimal pytest + numpy environment. They cover the
committed analytic fixtures, full schema/clamping/profiles/warnings, VTP
counts/coordinates/neutral arrays, bounds, malformed inputs and artifact
ownership/cleanup/source-change detection.
"""

import hashlib
import json
import os
import stat
from pathlib import Path

import pytest

np = pytest.importorskip("numpy")
pytest.importorskip("netCDF4")
pytest.importorskip("vtk")

from netCDF4 import Dataset  # noqa: E402
from plugins.base.lib import wout  # noqa: E402
from wout_fixture_builder import build_all, build_circle, build_three_period  # noqa: E402

_UNSET = object()
_ROOT = Path(__file__).resolve().parents[4]
_FIXTURES = _ROOT / "tests" / "ui" / "fixtures"


# ---------------------------------------------------------------------------
# Synthetic NetCDF helpers
# ---------------------------------------------------------------------------


def _defaults(ns, nfp, kind):
    s = np.arange(ns, dtype=float) / (ns - 1)
    root = np.sqrt(s)
    xm = np.array([0.0, 1.0, 1.0, 2.0])
    xn = np.array([0.0, 0.0, float(nfp), float(-nfp)])
    if kind == "three":
        inner = 0.04 * root * (1.0 - s)
        rmnc = np.stack([np.full(ns, 5.0), 0.5 * root, 0.1 * root, inner], axis=1)
        zmns = np.stack([np.zeros(ns), 0.5 * root, 0.1 * root, inner], axis=1)
        phi = -s
    else:
        rmnc = np.stack([np.full(ns, 5.0), 0.5 * root, np.zeros(ns), np.zeros(ns)], axis=1)
        zmns = np.stack([np.zeros(ns), 0.5 * root, np.zeros(ns), np.zeros(ns)], axis=1)
        phi = s
    return s, phi, xm, xn, rmnc, zmns


def _write_wout(
    path,
    *,
    fmt="NETCDF3_CLASSIC",
    ns=9,
    nfp=1,
    kind="circle",
    phi=_UNSET,
    xm=_UNSET,
    xn=_UNSET,
    rmnc=_UNSET,
    zmns=_UNSET,
    lasym=_UNSET,
    ier=_UNSET,
    iotaf=_UNSET,
    presf=_UNSET,
    extra_scalars=None,
    extra_vars=None,
    omit=(),
    dimension_lengths=None,
    var_dims=None,
    var_dtypes=None,
    scalar_dtypes=None,
    fill_value=None,
    var_attrs=None,
):
    """Write a small VMEC-like NetCDF file with optional overrides."""
    s, d_phi, d_xm, d_xn, d_rmnc, d_zmns = _defaults(ns, nfp, kind)
    phi = d_phi if phi is _UNSET else phi
    xm = d_xm if xm is _UNSET else xm
    xn = d_xn if xn is _UNSET else xn
    rmnc = d_rmnc if rmnc is _UNSET else rmnc
    zmns = d_zmns if zmns is _UNSET else zmns

    dims = {"radius": len(phi), "mn_mode": len(xm)}
    if dimension_lengths:
        dims.update(dimension_lengths)
    scalars = {
        "ns": (ns, "i4"),
        "nfp": (nfp, "i4"),
        "lasym__logical__": (0 if lasym is _UNSET else lasym, "i4"),
        "ier_flag": (0 if ier is _UNSET else ier, "i4"),
    }
    if lasym is None:
        scalars.pop("lasym__logical__")
    if ier is None:
        scalars.pop("ier_flag")
    if extra_scalars:
        for name, value in extra_scalars.items():
            if isinstance(value, tuple):
                scalars[name] = value
            else:
                scalars[name] = (value, "f8")
    if scalar_dtypes:
        for name, dtype in scalar_dtypes.items():
            if name in scalars:
                scalars[name] = (scalars[name][0], dtype)

    variables = {
        "phi": ("f8", ("radius",), phi),
        "xm": ("f8", ("mn_mode",), xm),
        "xn": ("f8", ("mn_mode",), xn),
        "rmnc": ("f8", ("radius", "mn_mode"), rmnc),
        "zmns": ("f8", ("radius", "mn_mode"), zmns),
    }
    if iotaf is not _UNSET:
        variables["iotaf"] = ("f8", ("radius",), iotaf)
    if presf is not _UNSET:
        variables["presf"] = ("f8", ("radius",), presf)
    if extra_vars:
        variables.update(extra_vars)
    for name in omit:
        scalars.pop(name, None)
        variables.pop(name, None)
    if var_dims:
        for name, new_dims in var_dims.items():
            if name in variables:
                dtype, _old_dims, data = variables[name]
                variables[name] = (dtype, new_dims, data)
    if var_dtypes:
        for name, new_dtype in var_dtypes.items():
            if name in variables:
                _dtype, dims_name, data = variables[name]
                variables[name] = (new_dtype, dims_name, data)

    with Dataset(str(path), "w", format=fmt) as ds:
        for name, length in dims.items():
            ds.createDimension(name, length)
        for name, (value, dtype) in scalars.items():
            var = ds.createVariable(name, dtype, ())
            var[()] = value
        for name, (dtype, dims_name, data) in variables.items():
            kwargs = {}
            if fill_value is not None and name == "rmnc":
                kwargs["fill_value"] = fill_value
            if var_attrs and name in var_attrs:
                kwargs.update(var_attrs[name])
            var = ds.createVariable(name, dtype, dims_name, **kwargs)
            var[...] = data
    return {
        "s": s,
        "phi": np.asarray(phi),
        "xm": np.asarray(xm),
        "xn": np.asarray(xn),
        "rmnc": np.asarray(rmnc),
        "zmns": np.asarray(zmns),
    }


def _read_vtp(path):
    """Reopen a VTP with VTK and return points, triangles and array counts."""
    import vtk
    from vtk.util import numpy_support

    reader = vtk.vtkXMLPolyDataReader()
    reader.SetFileName(str(path))
    reader.Update()
    polydata = reader.GetOutput()
    points = numpy_support.vtk_to_numpy(polydata.GetPoints().GetData()).astype(float)
    polys = polydata.GetPolys()
    connectivity = numpy_support.vtk_to_numpy(polys.GetConnectivityArray())
    triangles = np.asarray(connectivity, dtype=np.int64).reshape(-1, 3)
    return {
        "points": points,
        "triangles": triangles,
        "point_arrays": polydata.GetPointData().GetNumberOfArrays(),
        "cell_arrays": polydata.GetCellData().GetNumberOfArrays(),
        "xml": Path(path).read_text(encoding="utf-8", errors="replace"),
    }


def _expected_vtp_boundary(snapshot, vtp_path):
    """Check VTP counts, neutral arrays, coordinates and orientation."""
    assert os.path.isabs(snapshot["vtkPath"])
    assert snapshot["vtkPath"] == str(vtp_path)
    assert os.path.getsize(vtp_path) <= wout.MAX_VTP_BYTES
    parsed = _read_vtp(vtp_path)
    points = parsed["points"]
    triangles = parsed["triangles"]
    nfp = snapshot["nfp"]
    levels = snapshot["levels"]
    rz = np.asarray(snapshot["rz"], dtype=float).reshape(72, 120, len(levels), 2)
    expected_points = 72 * nfp * 120
    assert points.shape == (expected_points, 3)
    assert triangles.shape == (2 * 72 * nfp * 120, 3)
    assert parsed["point_arrays"] == 0
    assert parsed["cell_arrays"] == 0
    assert "Normals" not in parsed["xml"]
    # Empty PointData/CellData sections carry no DataArray children.
    for tag in ("PointData", "CellData"):
        start = parsed["xml"].find(f"<{tag}>")
        end = parsed["xml"].find(f"</{tag}>", start)
        assert start >= 0 and end > start
        assert "<DataArray" not in parsed["xml"][start:end]

    boundary_index = len(levels) - 1
    max_delta = 0.0
    for t in range(expected_points // 120):
        angle_index = t % 72
        physical_angle = 2.0 * np.pi * t / (72.0 * nfp)
        r_values = rz[angle_index, :, boundary_index, 0]
        z_values = rz[angle_index, :, boundary_index, 1]
        expected = np.stack(
            [
                r_values * np.cos(physical_angle),
                r_values * np.sin(physical_angle),
                z_values,
            ],
            axis=1,
        )
        actual = points[t * 120 : (t + 1) * 120]
        max_delta = max(max_delta, float(np.max(np.abs(actual - expected))))
    assert max_delta < 1e-6
    tri_pts = points[triangles]
    volume = (
        np.einsum("ij,ij->i", tri_pts[:, 0], np.cross(tri_pts[:, 1], tri_pts[:, 2])).sum() / 6.0
    )
    assert volume > 0.0
    return parsed


# ---------------------------------------------------------------------------
# Committed fixtures and analytic payload
# ---------------------------------------------------------------------------


def test_committed_fixture_files_exist_and_are_small():
    names = (
        "wout_circle.nc",
        "wout_three_period.nc",
        "not_wout.nc",
        "wout_asymmetric.nc",
        "wout_nonconverged.nc",
        "wout_invalid.nc",
    )
    for name in names:
        fixture = _FIXTURES / name
        assert fixture.is_file(), name
        assert fixture.stat().st_size < 64 * 1024, name


def test_builder_is_deterministic_in_this_environment(tmp_path):
    first = tmp_path / "first"
    second = tmp_path / "second"
    first.mkdir()
    second.mkdir()
    build_all(first)
    build_all(second)
    for name in (
        "wout_circle.nc",
        "wout_three_period.nc",
        "not_wout.nc",
        "wout_asymmetric.nc",
        "wout_nonconverged.nc",
        "wout_invalid.nc",
    ):
        assert (first / name).read_bytes() == (second / name).read_bytes()


def test_circle_fixture_snapshot_and_vtp(tmp_path):
    source = _FIXTURES / "wout_circle.nc"
    before = source.read_bytes()
    snapshot = wout.read_wout_snapshot(str(source), cache_dir=tmp_path / "cache")
    assert before == source.read_bytes()
    assert set(snapshot) == {
        "version",
        "vtkPath",
        "nfp",
        "ns",
        "periodDeg",
        "ierFlag",
        "levels",
        "anglesPerPeriod",
        "thetaCount",
        "rz",
        "profiles",
        "warnings",
    }
    assert snapshot["version"] == 1
    assert snapshot["nfp"] == 1
    assert snapshot["ns"] == 9
    assert snapshot["periodDeg"] == 360.0
    assert snapshot["ierFlag"] == 0
    assert snapshot["anglesPerPeriod"] == 72
    assert snapshot["thetaCount"] == 120
    assert snapshot["levels"] == [
        {"index": 1, "s": pytest.approx(0.125)},
        {"index": 2, "s": pytest.approx(0.25)},
        {"index": 4, "s": pytest.approx(0.5)},
        {"index": 8, "s": pytest.approx(1.0)},
    ]
    assert len(snapshot["rz"]) == 72 * 120 * 4 * 2
    assert len(snapshot["rz"]) == 69120
    assert set(snapshot["profiles"]) == {"s"}
    assert np.allclose(snapshot["profiles"]["s"], np.arange(9) / 8.0)
    assert len(snapshot["warnings"]) == 2
    assert any("iotaf" in warning for warning in snapshot["warnings"])
    assert any("presf" in warning for warning in snapshot["warnings"])

    rz = np.asarray(snapshot["rz"], dtype=float).reshape(72, 120, 4, 2)
    theta = np.arange(120, dtype=float) * 2.0 * np.pi / 120.0
    for level, row in enumerate([1, 2, 4, 8]):
        value = row / 8.0
        expected_r = 5.0 + 0.5 * np.sqrt(value) * np.cos(theta)
        expected_z = 0.5 * np.sqrt(value) * np.sin(theta)
        assert np.allclose(rz[:, :, level, 0], expected_r[None, :], atol=1e-12)
        assert np.allclose(rz[:, :, level, 1], expected_z[None, :], atol=1e-12)
    # Fixed in R-Z: every angle slice agrees.
    assert np.allclose(rz, rz[0:1], atol=1e-12)
    # Flat offset layout: R then Z.
    flat = snapshot["rz"]
    offset = 2 * ((17 * 120 + 31) * 4 + 2)
    assert flat[offset] == float(rz[17, 31, 2, 0])
    assert flat[offset + 1] == float(rz[17, 31, 2, 1])
    parsed = _expected_vtp_boundary(snapshot, snapshot["vtkPath"])
    assert parsed["points"].shape == (8640, 3)
    assert parsed["triangles"].shape == (17280, 3)
    assert len(json.dumps(snapshot, separators=(",", ":"), allow_nan=False)) <= 4 * 1024 * 1024


def test_three_period_fixture_snapshot_and_vtp(tmp_path):
    source = _FIXTURES / "wout_three_period.nc"
    snapshot = wout.read_wout_snapshot(str(source), cache_dir=tmp_path / "cache")
    assert snapshot["nfp"] == 3
    assert snapshot["ns"] == 9
    assert snapshot["periodDeg"] == 120.0
    assert snapshot["ierFlag"] == 0
    assert [item["index"] for item in snapshot["levels"]] == [1, 2, 4, 8]
    assert snapshot["warnings"] == []
    assert set(snapshot["profiles"]) == {"s", "iotaf", "presf"}
    assert np.allclose(snapshot["profiles"]["s"], np.arange(9) / 8.0)
    assert np.allclose(snapshot["profiles"]["iotaf"], 0.7 + 0.1 * np.arange(9) / 8.0)
    assert np.allclose(snapshot["profiles"]["presf"], 1e5 * (1.0 - np.arange(9) / 8.0))

    rz = np.asarray(snapshot["rz"], dtype=float).reshape(72, 120, 4, 2)
    # Edge at theta=0, zeta=30 degrees -> angle index 18.
    assert rz[18, 0, -1, 0] == pytest.approx(5.5, abs=1e-12)
    assert rz[18, 0, -1, 1] == pytest.approx(-0.1, abs=1e-12)
    # Signed (m=2, n=-3) mode is zero on the boundary and nonzero inside.
    theta = np.arange(120, dtype=float) * 2.0 * np.pi / 120.0
    zeta = np.arange(72, dtype=float) * 2.0 * np.pi / (72.0 * 3.0)
    for level, value in enumerate([1 / 8, 2 / 8, 4 / 8, 8 / 8]):
        root = np.sqrt(value)
        p1 = theta[:, None] - 3.0 * zeta[None, :]
        p2 = 2.0 * theta[:, None] + 3.0 * zeta[None, :]
        amp = 0.0 if level == 3 else 0.04 * root * (1.0 - value)
        expected_r = (
            5.0 + 0.5 * root * np.cos(theta)[:, None] + 0.1 * root * np.cos(p1) + amp * np.cos(p2)
        )
        expected_z = (
            0.5 * root * np.sin(theta)[:, None] + 0.1 * root * np.sin(p1) + amp * np.sin(p2)
        )
        assert np.allclose(rz[:, :, level, 0].T, expected_r, atol=1e-12)
        assert np.allclose(rz[:, :, level, 1].T, expected_z, atol=1e-12)
    parsed = _expected_vtp_boundary(snapshot, snapshot["vtkPath"])
    assert parsed["points"].shape == (72 * 3 * 120, 3)
    assert parsed["triangles"].shape == (2 * 72 * 3 * 120, 3)
    assert len(json.dumps(snapshot, separators=(",", ":"), allow_nan=False)) <= 4 * 1024 * 1024


def test_unrelated_not_wout_fixture_is_valid_netcdf_without_vmec_variables(tmp_path):
    source = _FIXTURES / "not_wout.nc"
    before = source.read_bytes()
    with Dataset(str(source)) as ds:
        assert ds.file_format == "NETCDF3_CLASSIC"
        assert set(ds.dimensions) == {"n"}
        assert len(ds.dimensions["n"]) == 3
        assert set(ds.variables) == {"value"}
        assert np.asarray(ds.variables["value"][:]).tolist() == [1, 2, 3]
    with pytest.raises(wout.WoutError):
        wout.read_wout_snapshot(source, cache_dir=tmp_path / "cache")
    assert before == source.read_bytes()


def test_invalid_wout_fixture_is_refused_as_non_vmec_without_artifact(tmp_path):
    source = _FIXTURES / "wout_invalid.nc"
    before = source.read_bytes()
    with Dataset(str(source)) as ds:
        assert ds.file_format == "NETCDF3_CLASSIC"
        assert set(ds.dimensions) == {"sample"}
        assert set(ds.variables) == {"reading"}
        assert np.asarray(ds.variables["reading"][:]).tolist() == [7, 8]
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(source, cache_dir=tmp_path / "cache")
    message = str(excinfo.value).lower()
    assert "vmec" in message
    assert "ns" in message
    assert before == source.read_bytes()
    assert not list(tmp_path.rglob("*.vtp"))
    assert not list(tmp_path.rglob("*.tmp"))


def test_asymmetric_fixture_is_refused_with_guidance_and_no_artifact(tmp_path):
    source = _FIXTURES / "wout_asymmetric.nc"
    before = source.read_bytes()
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(source, cache_dir=tmp_path / "cache")
    message = str(excinfo.value)
    lowered = message.lower()
    assert "asymmetric" in lowered
    assert "lasym" in lowered
    assert "symmetric" in lowered
    assert before == source.read_bytes()
    assert not list(tmp_path.rglob("*.vtp"))
    assert not list(tmp_path.rglob("*.tmp"))


def test_nonconverged_fixture_succeeds_with_diagnostic_warning(tmp_path):
    source = _FIXTURES / "wout_nonconverged.nc"
    before = source.read_bytes()
    snapshot = wout.read_wout_snapshot(source, cache_dir=tmp_path / "cache")
    assert before == source.read_bytes()
    assert snapshot["ierFlag"] == 1
    assert snapshot["nfp"] == 3
    assert snapshot["ns"] == 9
    assert [item["index"] for item in snapshot["levels"]] == [1, 2, 4, 8]
    assert set(snapshot["profiles"]) == {"s", "iotaf", "presf"}
    assert len(snapshot["warnings"]) == 1
    warning = snapshot["warnings"][0].lower()
    assert "ier_flag" in warning
    assert "diagnostic" in warning
    parsed = _expected_vtp_boundary(snapshot, snapshot["vtkPath"])
    assert parsed["points"].shape == (72 * 3 * 120, 3)
    assert parsed["triangles"].shape == (2 * 72 * 3 * 120, 3)
    assert os.path.getsize(snapshot["vtkPath"]) <= wout.MAX_VTP_BYTES
    encoded = json.dumps(snapshot, separators=(",", ":"), allow_nan=False)
    assert len(encoded.encode("utf-8")) <= wout.MAX_JSON_BYTES
    converged = wout.read_wout_snapshot(
        _FIXTURES / "wout_three_period.nc", cache_dir=tmp_path / "cache"
    )
    assert snapshot["levels"] == converged["levels"]
    assert snapshot["profiles"] == converged["profiles"]
    assert snapshot["rz"] == converged["rz"]
    assert snapshot["vtkPath"] != converged["vtkPath"]


def test_five_period_counts_and_rotation_symmetry(tmp_path):
    path = tmp_path / "wout_five.nc"
    _write_wout(path, nfp=5, kind="circle")
    snapshot = wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert snapshot["nfp"] == 5
    assert snapshot["periodDeg"] == 72.0
    parsed = _expected_vtp_boundary(snapshot, snapshot["vtkPath"])
    assert parsed["points"].shape == (43200, 3)
    assert parsed["triangles"].shape == (86400, 3)
    points = parsed["points"]
    # Every field-period copy is a rotation about Z of the first period.
    period_points = 72 * 120
    first = points[:period_points]
    for period in range(1, 5):
        angle = period * 2.0 * np.pi / 5.0
        expected = np.column_stack(
            [
                first[:, 0] * np.cos(angle) - first[:, 1] * np.sin(angle),
                first[:, 0] * np.sin(angle) + first[:, 1] * np.cos(angle),
                first[:, 2],
            ]
        )
        assert np.allclose(points[period * period_points : (period + 1) * period_points], expected)


def test_max_nfp_twelve_is_bounded_and_valid(tmp_path):
    path = tmp_path / "wout_twelve.nc"
    _write_wout(path, nfp=12, ns=5, kind="circle")
    snapshot = wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert snapshot["nfp"] == 12
    assert snapshot["periodDeg"] == 30.0
    parsed = _read_vtp(snapshot["vtkPath"])
    assert parsed["points"].shape == (72 * 12 * 120, 3)
    assert parsed["triangles"].shape == (2 * 72 * 12 * 120, 3)
    assert os.path.getsize(snapshot["vtkPath"]) <= wout.MAX_VTP_BYTES


# ---------------------------------------------------------------------------
# Symmetry, schema, dimensions, bounds
# ---------------------------------------------------------------------------


def test_rejects_asymmetric_and_missing_lasym(tmp_path):
    path = tmp_path / "wout_asym.nc"
    _write_wout(path, lasym=1)
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    text = str(excinfo.value).lower()
    assert "lasym" in text or "asym" in text

    path2 = tmp_path / "wout_no_lasym.nc"
    _write_wout(path2, lasym=None)
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path2, cache_dir=tmp_path / "cache")
    assert "lasym" in str(excinfo.value).lower()


@pytest.mark.parametrize(
    "missing",
    ["ns", "nfp", "lasym__logical__", "phi", "xm", "xn", "rmnc", "zmns"],
)
def test_rejects_missing_required_metadata(tmp_path, missing):
    path = tmp_path / f"wout_missing_{missing}.nc"
    _write_wout(path, omit=(missing,))
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert missing in str(excinfo.value)


def test_rejects_bad_named_dimensions(tmp_path):
    # Reversed radius/harmonic orientation is not guessed from lengths.
    path2 = tmp_path / "wout_reversed.nc"
    s, phi, xm, xn, rmnc, zmns = _defaults(9, 1, "circle")
    with Dataset(str(path2), "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("radius", 9)
        ds.createDimension("mn_mode", 4)
        ds.createVariable("ns", "i4", ())[()] = 9
        ds.createVariable("nfp", "i4", ())[()] = 1
        ds.createVariable("lasym__logical__", "i4", ())[()] = 0
        ds.createVariable("phi", "f8", ("radius",))[:] = phi
        ds.createVariable("xm", "f8", ("mn_mode",))[:] = xm
        ds.createVariable("xn", "f8", ("mn_mode",))[:] = xn
        ds.createVariable("rmnc", "f8", ("mn_mode", "radius"))[:] = rmnc.T
        ds.createVariable("zmns", "f8", ("mn_mode", "radius"))[:] = zmns.T
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path2, cache_dir=tmp_path / "cache")
    assert "dimension" in str(excinfo.value).lower() or "layout" in str(excinfo.value).lower()

    path3 = tmp_path / "wout_phi_dims.nc"
    with Dataset(str(path3), "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("radius", 9)
        ds.createDimension("mn_mode", 4)
        ds.createVariable("ns", "i4", ())[()] = 9
        ds.createVariable("nfp", "i4", ())[()] = 1
        ds.createVariable("lasym__logical__", "i4", ())[()] = 0
        ds.createVariable("phi", "f8", ("mn_mode",))[:] = xm
        ds.createVariable("xm", "f8", ("mn_mode",))[:] = xm
        ds.createVariable("xn", "f8", ("mn_mode",))[:] = xn
        ds.createVariable("rmnc", "f8", ("radius", "mn_mode"))[:] = rmnc
        ds.createVariable("zmns", "f8", ("radius", "mn_mode"))[:] = zmns
    with pytest.raises(wout.WoutError):
        wout.read_wout_snapshot(path3, cache_dir=tmp_path / "cache")

    path4 = tmp_path / "wout_ns_mismatch.nc"
    s9 = np.arange(9, dtype=float) / 8.0
    r9, z9 = _defaults(9, 1, "circle")[4], _defaults(9, 1, "circle")[5]
    _write_wout(
        path4,
        ns=9,
        phi=s9,
        rmnc=r9,
        zmns=z9,
    )
    with Dataset(str(path4), "a") as ds:
        ds.variables["ns"][()] = 8
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path4, cache_dir=tmp_path / "cache")
    assert "ns" in str(excinfo.value) or "radius" in str(excinfo.value).lower()


def test_rejects_missing_named_radius_and_mode_dimensions(tmp_path):
    path = tmp_path / "wout_no_radius.nc"
    with Dataset(str(path), "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("rows", 9)
        ds.createDimension("mn_mode", 4)
        ds.createVariable("ns", "i4", ())[()] = 9
        ds.createVariable("nfp", "i4", ())[()] = 1
        ds.createVariable("lasym__logical__", "i4", ())[()] = 0
        ds.createVariable("phi", "f8", ("rows",))
        ds.createVariable("xm", "f8", ("mn_mode",))
        ds.createVariable("xn", "f8", ("mn_mode",))
        ds.createVariable("rmnc", "f8", ("rows", "mn_mode"))
        ds.createVariable("zmns", "f8", ("rows", "mn_mode"))
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert "radius" in str(excinfo.value).lower()

    path2 = tmp_path / "wout_no_mode.nc"
    with Dataset(str(path2), "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("radius", 9)
        ds.createDimension("modes", 4)
        ds.createVariable("ns", "i4", ())[()] = 9
        ds.createVariable("nfp", "i4", ())[()] = 1
        ds.createVariable("lasym__logical__", "i4", ())[()] = 0
        ds.createVariable("phi", "f8", ("radius",))
        ds.createVariable("xm", "f8", ("modes",))
        ds.createVariable("xn", "f8", ("modes",))
        ds.createVariable("rmnc", "f8", ("radius", "modes"))
        ds.createVariable("zmns", "f8", ("radius", "modes"))
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path2, cache_dir=tmp_path / "cache")
    assert "mn_mode" in str(excinfo.value)


def test_rejects_padded_extra_dimension_and_extra_radius_row(tmp_path):
    path = tmp_path / "wout_padded_var.nc"
    _write_wout(
        path,
        dimension_lengths={"pad": 1},
        var_dims={"rmnc": ("radius", "mn_mode", "pad"), "zmns": ("radius", "mn_mode", "pad")},
        rmnc=_defaults(9, 1, "circle")[4][:, :, None],
        zmns=_defaults(9, 1, "circle")[5][:, :, None],
    )
    with pytest.raises(wout.WoutError):
        wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")

    path2 = tmp_path / "wout_extra_row.nc"
    _write_wout(
        path2,
        ns=9,
        dimension_lengths={"radius": 10},
        phi=np.arange(10, dtype=float) / 9.0,
        rmnc=np.vstack([_defaults(9, 1, "circle")[4], np.zeros((1, 4))]),
        zmns=np.vstack([_defaults(9, 1, "circle")[5], np.zeros((1, 4))]),
    )
    with pytest.raises(wout.WoutError):
        wout.read_wout_snapshot(path2, cache_dir=tmp_path / "cache")


@pytest.mark.parametrize("nfp", [0, 13])
def test_rejects_nfp_out_of_range(tmp_path, nfp):
    path = tmp_path / f"wout_nfp_{nfp}.nc"
    _write_wout(path, nfp=max(nfp, 1), kind="circle")
    if nfp == 0:
        with Dataset(str(path), "a") as ds:
            ds.variables["nfp"][()] = 0
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert "nfp" in str(excinfo.value).lower()


def test_rejects_oversized_declarations_before_allocation(tmp_path):
    # ns > 4096 with tiny mode dimension.
    path = tmp_path / "wout_ns_big.nc"
    with Dataset(str(path), "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("radius", 4097)
        ds.createDimension("mn_mode", 1)
        ds.createVariable("ns", "i4", ())[()] = 4097
        ds.createVariable("nfp", "i4", ())[()] = 1
        ds.createVariable("lasym__logical__", "i4", ())[()] = 0
        ds.createVariable("phi", "f8", ("radius",))
        ds.createVariable("xm", "f8", ("mn_mode",))
        ds.createVariable("xn", "f8", ("mn_mode",))
        ds.createVariable("rmnc", "f8", ("radius", "mn_mode"))
        ds.createVariable("zmns", "f8", ("radius", "mn_mode"))
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert "ns" in str(excinfo.value).lower() or "4096" in str(excinfo.value)

    # Too many geometry modes.
    path2 = tmp_path / "wout_modes_big.nc"
    with Dataset(str(path2), "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("radius", 3)
        ds.createDimension("mn_mode", 4097)
        ds.createVariable("ns", "i4", ())[()] = 3
        ds.createVariable("nfp", "i4", ())[()] = 1
        ds.createVariable("lasym__logical__", "i4", ())[()] = 0
        ds.createVariable("phi", "f8", ("radius",))
        ds.createVariable("xm", "f8", ("mn_mode",))
        ds.createVariable("xn", "f8", ("mn_mode",))
        ds.createVariable("rmnc", "f8", ("radius", "mn_mode"))
        ds.createVariable("zmns", "f8", ("radius", "mn_mode"))
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path2, cache_dir=tmp_path / "cache")
    assert "mode" in str(excinfo.value).lower()

    # ns * modes > 2,000,000 coefficients per geometry array.
    path3 = tmp_path / "wout_coeff_big.nc"
    with Dataset(str(path3), "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("radius", 2048)
        ds.createDimension("mn_mode", 2048)
        ds.createVariable("ns", "i4", ())[()] = 2048
        ds.createVariable("nfp", "i4", ())[()] = 1
        ds.createVariable("lasym__logical__", "i4", ())[()] = 0
        ds.createVariable("phi", "f8", ("radius",))
        ds.createVariable("xm", "f8", ("mn_mode",))
        ds.createVariable("xn", "f8", ("mn_mode",))
        ds.createVariable("rmnc", "f8", ("radius", "mn_mode"))
        ds.createVariable("zmns", "f8", ("radius", "mn_mode"))
    assert path3.stat().st_size < 128 * 1024 * 1024
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path3, cache_dir=tmp_path / "cache")
    assert "2,000,000" in str(excinfo.value) or "coefficient" in str(excinfo.value).lower()


# ---------------------------------------------------------------------------
# Masked/nonfinite, malformed/truncated input, high-order boundaries
# ---------------------------------------------------------------------------


def test_rejects_masked_and_nonfinite_required_samples(tmp_path):
    path = tmp_path / "wout_nan.nc"
    data = _write_wout(path)
    bad = data["rmnc"].copy()
    bad[3, 1] = np.nan
    with Dataset(str(path), "a") as ds:
        ds.variables["rmnc"][:] = bad
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert "finite" in str(excinfo.value).lower() or "nonfinite" in str(excinfo.value).lower()

    path2 = tmp_path / "wout_inf.nc"
    data = _write_wout(path2)
    bad_phi = data["phi"].copy()
    bad_phi[4] = np.inf
    with Dataset(str(path2), "a") as ds:
        ds.variables["phi"][:] = bad_phi
    with pytest.raises(wout.WoutError):
        wout.read_wout_snapshot(path2, cache_dir=tmp_path / "cache")

    # NetCDF4 fill value read back as masked on required geometry.
    path3 = tmp_path / "wout_masked.nc"
    data = _write_wout(path3, fmt="NETCDF4", fill_value=-999.0)
    masked = data["rmnc"].copy()
    masked[2, 1] = -999.0
    with Dataset(str(path3), "a") as ds:
        ds.variables["rmnc"][:] = masked
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path3, cache_dir=tmp_path / "cache")
    text = str(excinfo.value).lower()
    assert "mask" in text or "missing" in text or "finite" in text


def test_rejects_malformed_and_truncated_files(tmp_path):
    random_bytes = tmp_path / "wout_garbage.nc"
    random_bytes.write_bytes(b"not a netcdf file at all")
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(random_bytes, cache_dir=tmp_path / "cache")
    assert "netcdf" in str(excinfo.value).lower() or "wout" in str(excinfo.value).lower()

    empty = tmp_path / "wout_empty.nc"
    empty.write_bytes(b"")
    with pytest.raises(wout.WoutError):
        wout.read_wout_snapshot(empty, cache_dir=tmp_path / "cache")

    for fixture_name in ("wout_circle.nc", "wout_three_period.nc"):
        raw = (_FIXTURES / fixture_name).read_bytes()
        truncated = tmp_path / f"truncated_{fixture_name}"
        truncated.write_bytes(raw[: max(1, len(raw) // 3)])
        with pytest.raises(wout.WoutError):
            wout.read_wout_snapshot(truncated, cache_dir=tmp_path / "cache")

    text_file = tmp_path / "wout_text.nc"
    text_file.write_text("hello")
    with pytest.raises(wout.WoutError):
        wout.read_wout_snapshot(text_file, cache_dir=tmp_path / "cache")


def test_high_order_mode_boundaries_accepted_and_rejected(tmp_path):
    ns = 5
    s = np.arange(ns, dtype=float) / (ns - 1)
    xm_ok = np.array([0.0, 59.0, -59.0, 0.0])
    xn_ok = np.array([0.0, 35.0 * 3, -35.0 * 3, 0.0])
    rmnc = np.zeros((ns, 4))
    rmnc[:, 0] = 5.0
    zmns = np.zeros((ns, 4))
    path_ok = tmp_path / "wout_order_ok.nc"
    _write_wout(
        path_ok,
        nfp=3,
        ns=ns,
        xm=xm_ok,
        xn=xn_ok,
        rmnc=rmnc,
        zmns=zmns,
        phi=s,
    )
    snapshot = wout.read_wout_snapshot(path_ok, cache_dir=tmp_path / "cache")
    assert snapshot["nfp"] == 3
    assert os.path.isfile(snapshot["vtkPath"])

    for label, xm_bad, xn_bad in [
        ("m60", [0.0, 60.0], [0.0, 0.0]),
        ("m_neg60", [0.0, -60.0], [0.0, 0.0]),
        ("n36", [0.0, 0.0], [0.0, 36.0 * 3]),
        ("n_neg36", [0.0, 0.0], [0.0, -36.0 * 3]),
        ("n_not_div", [0.0, 0.0], [0.0, 1.0]),
        ("m_noninteger", [0.0, 1.5], [0.0, 0.0]),
    ]:
        path = tmp_path / f"wout_order_{label}.nc"
        rmnc_bad = np.zeros((ns, len(xm_bad)))
        rmnc_bad[:, 0] = 5.0
        _write_wout(
            path,
            nfp=3,
            ns=ns,
            xm=np.asarray(xm_bad),
            xn=np.asarray(xn_bad),
            rmnc=rmnc_bad,
            zmns=np.zeros_like(rmnc_bad),
            phi=s,
        )
        with pytest.raises(wout.WoutError):
            wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")


def test_rejects_nonconverged_flag_with_diagnostic_warning(tmp_path):
    path = tmp_path / "wout_ier.nc"
    _write_wout(path, ier=2)
    snapshot = wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert snapshot["ierFlag"] == 2
    assert any(
        "ier_flag" in warning and "diagnostic" in warning for warning in snapshot["warnings"]
    )


def test_missing_or_malformed_ier_flag_is_null_with_warning(tmp_path):
    path = tmp_path / "wout_no_ier.nc"
    _write_wout(path, ier=None)
    snapshot = wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert snapshot["ierFlag"] is None
    assert any(
        "ier_flag" in warning and "diagnostic" in warning for warning in snapshot["warnings"]
    )

    path2 = tmp_path / "wout_bad_ier.nc"
    _write_wout(path2, ier=0.5, scalar_dtypes={"ier_flag": "f8"})
    snapshot2 = wout.read_wout_snapshot(path2, cache_dir=tmp_path / "cache")
    assert snapshot2["ierFlag"] is None
    assert any(
        "ier_flag" in warning and "diagnostic" in warning for warning in snapshot2["warnings"]
    )

    path3 = tmp_path / "wout_huge_ier.nc"
    _write_wout(path3, ier=1e30, scalar_dtypes={"ier_flag": "f8"})
    snapshot3 = wout.read_wout_snapshot(path3, cache_dir=tmp_path / "cache")
    assert snapshot3["ierFlag"] is None
    assert any(
        "ier_flag" in warning and "diagnostic" in warning for warning in snapshot3["warnings"]
    )


def test_residual_warning_only_when_inconsistent_with_tolerance(tmp_path):
    path = tmp_path / "wout_ok_residual.nc"
    _write_wout(
        path,
        extra_scalars={"fsqz": 1e-12, "fsql": 2e-12, "ftolv": 1e-8},
    )
    snapshot = wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert not any("residual" in warning.lower() for warning in snapshot["warnings"])

    path2 = tmp_path / "wout_bad_residual.nc"
    _write_wout(
        path2,
        extra_scalars={
            "fsqrt": 1.0,
            "fsqz": 1e-3,
            "ftol": 1e-8,
        },
        extra_vars={"fsqt": ("f8", ("time",), np.array([1e3, 5e-2]))},
        dimension_lengths={"time": 2},
    )
    snapshot2 = wout.read_wout_snapshot(path2, cache_dir=tmp_path / "cache")
    warnings = " ".join(snapshot2["warnings"]).lower()
    assert "residual" in warnings or "fsq" in warnings
    assert "diagnostic" in warnings


def test_profiles_absent_or_malformed_are_omitted_and_half_grid_ignored(tmp_path):
    # Half-grid iotas/pres must never substitute for iotaf/presf.
    path = tmp_path / "wout_half_only.nc"
    _write_wout(
        path,
        extra_vars={
            "iotas": ("f8", ("radius",), 0.5 + np.arange(9) / 8.0),
            "pres": ("f8", ("radius",), 1e5 * np.ones(9)),
        },
    )
    snapshot = wout.read_wout_snapshot(path, cache_dir=tmp_path / "cache")
    assert set(snapshot["profiles"]) == {"s"}
    assert any("iotaf" in warning for warning in snapshot["warnings"])
    assert any("presf" in warning for warning in snapshot["warnings"])

    # Bad length/dimension, NaN, and masked profiles are omitted independently.
    path2 = tmp_path / "wout_bad_profiles.nc"
    _write_wout(
        path2,
        dimension_lengths={"half": 5},
        iotaf=np.ones(5),
        var_dims={"iotaf": ("half",)},
        presf=np.array([0.0, 1.0, np.nan, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0]),
        fmt="NETCDF3_CLASSIC",
    )
    snapshot2 = wout.read_wout_snapshot(path2, cache_dir=tmp_path / "cache")
    assert "iotaf" not in snapshot2["profiles"]
    assert "presf" not in snapshot2["profiles"]
    assert any("iotaf" in warning for warning in snapshot2["warnings"])
    assert any("presf" in warning for warning in snapshot2["warnings"])

    # Small signed profile values stay intact; no unit inference or filtering.
    path3 = tmp_path / "wout_signed_profiles.nc"
    tiny = np.array([-1e-9, 2e-9, -3e-9, 4e-9, -5e-9, 6e-9, -7e-9, 8e-9, -9e-9])
    _write_wout(path3, iotaf=tiny, presf=-tiny * 2.0)
    snapshot3 = wout.read_wout_snapshot(path3, cache_dir=tmp_path / "cache")
    assert snapshot3["profiles"]["iotaf"] == approx_list(tiny)
    assert snapshot3["profiles"]["presf"] == approx_list(-tiny * 2.0)
    assert snapshot3["warnings"] == []


def approx_list(values):
    return pytest.approx([float(v) for v in values], rel=0.0, abs=0.0)


# ---------------------------------------------------------------------------
# Artifact ownership, collision safety, cleanup and source-change detection
# ---------------------------------------------------------------------------


def test_artifact_is_private_absolute_and_no_sidecars(tmp_path):
    source_dir = tmp_path / "source"
    source_dir.mkdir()
    source = source_dir / "wout_case.nc"
    build_circle(source)
    before = source.read_bytes()
    before_stat = source.stat()
    cache_dir = tmp_path / "cache" / "wout"
    snapshot = wout.read_wout_snapshot(source, cache_dir=cache_dir)
    assert source.read_bytes() == before
    assert source.stat().st_mtime_ns == before_stat.st_mtime_ns
    assert list(source_dir.iterdir()) == [source]
    vtk_path = Path(snapshot["vtkPath"])
    assert vtk_path.is_absolute()
    assert vtk_path.parent == cache_dir.resolve()
    assert vtk_path.is_file()
    assert stat.S_IMODE(cache_dir.stat().st_mode) == 0o700
    assert stat.S_IMODE(vtk_path.stat().st_mode) & 0o077 == 0
    assert not list(cache_dir.glob("*.tmp"))


def test_two_directories_with_same_basename_do_not_collide(tmp_path):
    dir_a = tmp_path / "a"
    dir_b = tmp_path / "b"
    dir_a.mkdir()
    dir_b.mkdir()
    file_a = dir_a / "wout.nc"
    file_b = dir_b / "wout.nc"
    build_circle(file_a)
    build_three_period(file_b)
    cache_dir = tmp_path / "cache" / "wout"
    snap_a = wout.read_wout_snapshot(file_a, cache_dir=cache_dir)
    snap_b = wout.read_wout_snapshot(file_b, cache_dir=cache_dir)
    assert snap_a["vtkPath"] != snap_b["vtkPath"]
    assert Path(snap_a["vtkPath"]).is_file()
    assert Path(snap_b["vtkPath"]).is_file()
    assert snap_a["nfp"] == 1 and snap_b["nfp"] == 3
    points_a = _read_vtp(snap_a["vtkPath"])["points"].shape[0]
    points_b = _read_vtp(snap_b["vtkPath"])["points"].shape[0]
    assert points_a == 8640 and points_b == 25920


def test_source_change_during_conversion_is_detected_and_cleaned(tmp_path, monkeypatch):
    source = tmp_path / "wout.nc"
    build_circle(source)
    cache_dir = tmp_path / "cache" / "wout"
    original = wout._write_boundary_vtp

    def mutate_source_then_write(path, points, triangles, vtk_module, numpy_support):
        original(path, points, triangles, vtk_module, numpy_support)
        with open(source, "r+b") as handle:
            handle.seek(0)
            handle.write(b"changed during conversion")
            handle.flush()
        # Ensure mtime differs even on coarse filesystems.
        os.utime(source, ns=(source.stat().st_atime_ns, source.stat().st_mtime_ns + 1))

    monkeypatch.setattr(wout, "_write_boundary_vtp", mutate_source_then_write)
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(source, cache_dir=cache_dir)
    assert "changed" in str(excinfo.value).lower()
    assert not list(cache_dir.glob("*.vtp"))
    assert not list(cache_dir.glob("*.tmp"))
    assert not list(cache_dir.glob(".wout*"))


def test_partial_vtp_failure_cleans_temp_files(tmp_path, monkeypatch):
    source = tmp_path / "wout.nc"
    build_three_period(source)
    cache_dir = tmp_path / "cache" / "wout"

    def fail_after_partial_write(path, points, triangles, vtk_module, numpy_support):
        Path(path).write_bytes(b"partial garbage")
        raise RuntimeError("synthetic vtp write failure")

    monkeypatch.setattr(wout, "_write_boundary_vtp", fail_after_partial_write)
    with pytest.raises(RuntimeError):
        wout.read_wout_snapshot(source, cache_dir=cache_dir)
    assert not list(cache_dir.glob("*.vtp"))
    assert not list(cache_dir.glob("*.tmp"))


def test_symlink_cache_dir_refused_during_conversion(tmp_path):
    source = tmp_path / "wout.nc"
    build_circle(source)
    real = tmp_path / "real_cache"
    real.mkdir()
    link = tmp_path / "cache_link"
    link.symlink_to(real)
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(source, cache_dir=link)
    assert "symlink" in str(excinfo.value).lower()
    assert not list(real.iterdir())


def test_symlink_final_artifact_path_refused(tmp_path):
    source = tmp_path / "wout.nc"
    build_circle(source)
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    cache_dir = tmp_path / "cache"
    wout.ensure_private_output_dir(cache_dir)
    final_path = cache_dir / wout.artifact_file_name(digest)
    target = tmp_path / "unrelated.txt"
    target.write_text("keep")
    final_path.symlink_to(target)
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(source, cache_dir=cache_dir)
    assert "symlink" in str(excinfo.value).lower()
    assert target.read_text() == "keep"
    assert final_path.is_symlink()

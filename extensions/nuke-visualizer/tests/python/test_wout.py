# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Pure NumPy, refusal and dependency-guard tests for the VMEC wout reader.

These tests run with only pytest + numpy (no netCDF4 or vtk): they cover the
flux/level rules, mode bounds, analytic surface math, boundary mesh topology
and orientation, path/size guards, private artifact directory checks, and
dependency-absence stubs that force the optional packages unavailable even
on full installations.
"""

import os
import stat
import sys
import tempfile
from pathlib import Path
from types import ModuleType

import pytest

np = pytest.importorskip("numpy")

from plugins.base.lib import wout  # noqa: E402


def _circle_columns(s):
    root = np.sqrt(s)
    rmnc = np.stack([np.full(len(s), 5.0), 0.5 * root, np.zeros(len(s)), np.zeros(len(s))], axis=1)
    zmns = np.stack([np.zeros(len(s)), 0.5 * root, np.zeros(len(s)), np.zeros(len(s))], axis=1)
    return rmnc, zmns


def _three_period_columns(s):
    root = np.sqrt(s)
    inner = 0.04 * root * (1.0 - s)
    rmnc = np.stack([np.full(len(s), 5.0), 0.5 * root, 0.1 * root, inner], axis=1)
    zmns = np.stack([np.zeros(len(s)), 0.5 * root, 0.1 * root, inner], axis=1)
    return rmnc, zmns


# ---------------------------------------------------------------------------
# Flux normalization and level selection
# ---------------------------------------------------------------------------


def test_normalize_flux_accepts_positive_and_negative_flux():
    s = np.arange(9, dtype=float) / 8.0
    for phi in (s, -s):
        normalized = wout.normalize_flux(phi)
        assert np.allclose(normalized, s, rtol=0.0, atol=1e-15)
        assert normalized[0] == 0.0
        assert normalized[-1] == 1.0
        assert np.all(np.diff(normalized) > 0.0)


@pytest.mark.parametrize(
    "phi",
    [
        np.array([0.1, 0.2, 0.3]),
        np.array([0.0, 0.5, 0.5, 1.0]),
        np.array([0.0, 0.6, 0.4, 1.0]),
        np.array([0.0, np.nan, 1.0]),
        np.array([0.0, np.inf, 1.0]),
        np.array([0.0, 0.0, 1.0]),
        np.array([0.0, 0.5, 0.0]),
    ],
)
def test_normalize_flux_rejects_bad_grids(phi):
    with pytest.raises(wout.WoutError):
        wout.normalize_flux(phi)


def test_select_levels_dedupes_ties_and_picks_lower_index():
    s = np.arange(9, dtype=float) / 8.0
    assert wout.select_levels(s) == [1, 2, 4, 8]


def test_select_levels_coarse_grid_dedupes_and_keeps_interior_and_boundary():
    s = np.arange(3, dtype=float) / 2.0
    assert wout.select_levels(s) == [1, 2]


def test_select_levels_requires_boundary_and_interior():
    with pytest.raises(wout.WoutError):
        wout.select_levels(np.array([0.0, 1.0]))


def test_levels_retain_true_nearest_grid_values():
    # A non-uniform supplied grid: nearest normalized rows must be chosen by
    # distance on these coordinates, not by an assumed uniform spacing.
    s = np.array([0.0, 0.02, 0.08, 0.30, 0.54, 0.59, 0.80, 1.0])
    rows = wout.select_levels(s)
    assert rows == [2, 3, 4, 7]
    for target, row in zip(wout.LEVEL_TARGETS, rows, strict=True):
        distances = [abs(s[i] - target) for i in range(1, len(s))]
        assert abs(s[row] - target) == min(distances)


# ---------------------------------------------------------------------------
# Mode bounds
# ---------------------------------------------------------------------------


def test_validate_modes_accepts_inclusive_inner_boundaries():
    nfp = 3
    xm = np.array([0.0, 59.0, -59.0, 1.0], dtype=float)
    xn = np.array([0.0, 35.0 * nfp, -35.0 * nfp, 0.0], dtype=float)
    m, n = wout.validate_mode_numbers(xm, xn, nfp)
    assert m.tolist() == [0, 59, -59, 1]
    assert n.tolist() == [0, 105, -105, 0]


@pytest.mark.parametrize(
    "xm, xn, nfp, needle",
    [
        ([60.0], [0.0], 3, "m"),
        ([-60.0], [0.0], 3, "m"),
        ([0.0], [36.0 * 3], 3, "n"),
        ([0.0], [-36.0 * 3], 3, "n"),
        ([0.0], [1.0], 3, "divisible"),
        ([1.5], [0.0], 3, "integer"),
        ([np.nan], [0.0], 3, "finite"),
        ([0.0], [np.inf], 3, "finite"),
    ],
)
def test_validate_modes_rejects_unsupported_or_invalid_numbers(xm, xn, nfp, needle):
    with pytest.raises(wout.WoutError) as excinfo:
        wout.validate_mode_numbers(np.array(xm, dtype=float), np.array(xn, dtype=float), nfp)
    assert needle in str(excinfo.value).lower()


def test_validate_modes_rejects_too_many_modes():
    count = wout.MAX_GEOMETRY_MODES + 1
    with pytest.raises(wout.WoutError) as excinfo:
        wout.validate_mode_numbers(np.zeros(count), np.zeros(count), 1)
    assert "mode" in str(excinfo.value).lower()


# ---------------------------------------------------------------------------
# Analytic surface geometry
# ---------------------------------------------------------------------------


def test_circle_cuts_are_fixed_in_rz_and_match_formula():
    s = np.arange(9, dtype=float) / 8.0
    rows = wout.select_levels(s)
    rmnc, zmns = _circle_columns(s)
    m, n = wout.validate_mode_numbers(
        np.array([0.0, 1.0, 1.0, 2.0]), np.array([0.0, 0.0, 1.0, -1.0]), 1
    )
    cuts = wout.compute_cuts(rmnc[rows], zmns[rows], m, n, nfp=1)
    assert cuts.shape == (72, 120, 4, 2)
    theta = np.arange(120, dtype=float) * 2.0 * np.pi / 120.0
    selected_s = s[rows]
    for level, value in enumerate(selected_s):
        radius = 5.0 + 0.5 * np.sqrt(value) * np.cos(theta)
        height = 0.5 * np.sqrt(value) * np.sin(theta)
        assert np.allclose(cuts[:, :, level, 0], radius[None, :], rtol=0.0, atol=1e-12)
        assert np.allclose(cuts[:, :, level, 1], height[None, :], rtol=0.0, atol=1e-12)
    # Independent of the toroidal angle: all 72 slices are identical in R-Z.
    assert np.allclose(cuts, cuts[0:1], rtol=0.0, atol=1e-12)
    # Largest level is the outer boundary.
    boundary = cuts[0, :, -1, :]
    assert np.isclose(boundary[0, 0], 5.5, atol=1e-12)
    assert np.isclose(boundary[0, 1], 0.0, atol=1e-12)
    assert np.isclose(boundary[30, 0], 5.0, atol=1e-12)
    assert np.isclose(boundary[30, 1], 0.5, atol=1e-12)


def test_three_period_cuts_match_expanded_formula_and_signed_inner_mode():
    s = np.arange(9, dtype=float) / 8.0
    rows = wout.select_levels(s)
    rmnc, zmns = _three_period_columns(s)
    m, n = wout.validate_mode_numbers(
        np.array([0.0, 1.0, 1.0, 2.0]), np.array([0.0, 0.0, 3.0, -3.0]), 3
    )
    cuts = wout.compute_cuts(rmnc[rows], zmns[rows], m, n, nfp=3)
    theta = np.arange(120, dtype=float) * 2.0 * np.pi / 120.0
    zeta = np.arange(72, dtype=float) * 2.0 * np.pi / (72.0 * 3.0)
    for level, value in enumerate(s[rows]):
        root = np.sqrt(value)
        # Expand every mode explicitly for each (angle, theta) pair.
        phase1 = theta[:, None] - 3.0 * zeta[None, :]
        phase2 = 2.0 * theta[:, None] + 3.0 * zeta[None, :]
        amp = 0.0 if level == len(rows) - 1 else 0.04 * root * (1.0 - value)
        expected_r = (
            5.0
            + 0.5 * root * np.cos(theta)[:, None]
            + 0.1 * root * np.cos(phase1)
            + amp * np.cos(phase2)
        )
        expected_z = (
            0.5 * root * np.sin(theta)[:, None] + 0.1 * root * np.sin(phase1) + amp * np.sin(phase2)
        )
        assert np.allclose(cuts[:, :, level, 0].T, expected_r, rtol=0.0, atol=1e-12)
        assert np.allclose(cuts[:, :, level, 1].T, expected_z, rtol=0.0, atol=1e-12)

    # Edge at theta=0, zeta=30 degrees (angle index 18) is (5.5, -0.1) m.
    assert np.isclose(cuts[18, 0, -1, 0], 5.5, atol=1e-12)
    assert np.isclose(cuts[18, 0, -1, 1], -0.1, atol=1e-12)

    # Signed (m=2, n=-3) mode is nonzero inside and exactly zero on the
    # boundary; flipping only that amplitude changes the interior only.
    rmnc_inner = rmnc[rows].copy()
    zmns_inner = zmns[rows].copy()
    rmnc_inner[:, 3] = 0.0
    zmns_inner[:, 3] = 0.0
    without_inner = wout.compute_cuts(rmnc_inner, zmns_inner, m, n, nfp=3)
    interior_delta = np.abs(cuts[:, :, :-1, :] - without_inner[:, :, :-1, :])
    assert np.max(interior_delta) > 1e-4
    boundary_delta = np.abs(cuts[:, :, -1, :] - without_inner[:, :, -1, :])
    assert np.max(boundary_delta) == 0.0


def test_cuts_flatten_in_c_order_with_r_then_z_offsets():
    s = np.arange(9, dtype=float) / 8.0
    rows = wout.select_levels(s)
    rmnc, zmns = _three_period_columns(s)
    m, n = wout.validate_mode_numbers(
        np.array([0.0, 1.0, 1.0, 2.0]), np.array([0.0, 0.0, 3.0, -3.0]), 3
    )
    cuts = wout.compute_cuts(rmnc[rows], zmns[rows], m, n, nfp=3)
    flat = cuts.reshape(-1).tolist()
    levels = len(rows)
    for angle, theta, level in [(0, 0, 0), (5, 17, 2), (71, 119, 3), (23, 64, 1)]:
        offset = 2 * ((angle * 120 + theta) * levels + level)
        assert flat[offset] == float(cuts[angle, theta, level, 0])
        assert flat[offset + 1] == float(cuts[angle, theta, level, 1])


def test_compute_cuts_rejects_nonfinite_amplitudes_or_nonpositive_radius():
    s = np.arange(9, dtype=float) / 8.0
    rows = wout.select_levels(s)
    rmnc, zmns = _circle_columns(s)
    m, n = wout.validate_mode_numbers(
        np.array([0.0, 1.0, 1.0, 2.0]), np.array([0.0, 0.0, 1.0, -1.0]), 1
    )
    bad = rmnc[rows].copy()
    bad[0, 0] = np.nan
    with pytest.raises(wout.WoutError):
        wout.compute_cuts(bad, zmns[rows], m, n, nfp=1)

    negative = rmnc[rows].copy()
    negative[:, 0] = -5.0
    negative[:, 1:] = 0.0
    cuts = wout.compute_cuts(negative, zmns[rows], m, n, nfp=1)
    with pytest.raises(wout.WoutError):
        wout.validate_geometry(cuts)

    zero = rmnc[rows].copy()
    zero[:, 0] = 0.0
    zero[:, 1] = 0.0
    cuts = wout.compute_cuts(zero, zmns[rows], m, n, nfp=1)
    with pytest.raises(wout.WoutError):
        wout.validate_geometry(cuts)


# ---------------------------------------------------------------------------
# Boundary mesh topology and orientation
# ---------------------------------------------------------------------------


def _boundary_cuts_for(nfp, columns):
    s = np.arange(9, dtype=float) / 8.0
    rows = wout.select_levels(s)
    rmnc, zmns = columns(s)
    if nfp == 1:
        xm = np.array([0.0, 1.0, 1.0, 2.0])
        xn = np.array([0.0, 0.0, 1.0, -1.0])
    else:
        xm = np.array([0.0, 1.0, 1.0, 2.0])
        xn = np.array([0.0, 0.0, float(nfp), float(-nfp)])
    m, n = wout.validate_mode_numbers(xm, xn, nfp)
    return wout.compute_cuts(rmnc[rows], zmns[rows], m, n, nfp=nfp)


def test_boundary_mesh_counts_for_five_periods():
    cuts = _boundary_cuts_for(1, _circle_columns)
    points, triangles = wout.build_boundary_mesh(cuts, nfp=5)
    assert points.shape == (72 * 5 * 120, 3)
    assert triangles.shape == (2 * 72 * 5 * 120, 3) == (86400, 3)
    assert points.shape[0] == 43200
    assert np.all(np.isfinite(points))
    assert int(triangles.min()) == 0
    assert int(triangles.max()) == points.shape[0] - 1
    # Every vertex is referenced and no triangle is degenerate.
    assert len(np.unique(triangles)) == points.shape[0]
    assert np.all(triangles[:, 0] != triangles[:, 1])
    assert np.all(triangles[:, 1] != triangles[:, 2])
    assert np.all(triangles[:, 0] != triangles[:, 2])


def test_boundary_mesh_has_unique_points_and_closed_seams():
    cuts = _boundary_cuts_for(3, _three_period_columns)
    points, triangles = wout.build_boundary_mesh(cuts, nfp=3)
    assert points.shape == (72 * 3 * 120, 3)
    assert triangles.shape == (2 * 72 * 3 * 120, 3)
    # No duplicate coordinate endpoints at either seam.
    assert len(np.unique(np.round(points, 12), axis=0)) == points.shape[0]

    # Closed manifold: every undirected edge is shared by exactly two
    # triangles, and each directed edge appears once with its reverse once.
    edges = {}
    directed = set()
    for tri in triangles:
        for a, b in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])):
            key = (int(a), int(b)) if a < b else (int(b), int(a))
            edges[key] = edges.get(key, 0) + 1
            directed.add((int(a), int(b)))
    assert set(edges.values()) == {2}
    for a, b in directed:
        assert (b, a) in directed
    # Toroidal seam polygon wraps last ring to ring 0; poloidal seam wraps
    # theta 119 to theta 0. Triangles are (A,B,C) and (A,C,D) with
    # A=(t,j), B=(t+1,j), C=(t+1,j+1), D=(t,j+1).
    tri_set = {tuple(int(v) for v in tri) for tri in triangles}
    last_ring = (72 * 3 - 1) * 120
    assert (last_ring, 0, 1) in tri_set
    assert (last_ring, 1, last_ring + 1) in tri_set
    assert (0, 120, 121) in tri_set
    assert (0, 121, 1) in tri_set
    assert (119, 239, 120) in tri_set
    assert (119, 120, 0) in tri_set


def test_boundary_mesh_triangles_are_oriented_outward():
    for nfp, columns in (
        (1, _circle_columns),
        (3, _three_period_columns),
        (5, _three_period_columns),
    ):
        cuts = _boundary_cuts_for(nfp, columns)
        points, triangles = wout.build_boundary_mesh(cuts, nfp=nfp)
        # Closed consistently outward orientation gives positive signed
        # volume sum(dot(v0, cross(v1, v2))) / 6.
        tri_pts = points[triangles]
        volume = (
            np.einsum("ij,ij->i", tri_pts[:, 0], np.cross(tri_pts[:, 1], tri_pts[:, 2])).sum() / 6.0
        )
        assert volume > 0.0
        # No degenerate triangle area.
        cross = np.cross(tri_pts[:, 1] - tri_pts[:, 0], tri_pts[:, 2] - tri_pts[:, 0])
        assert np.min(np.linalg.norm(cross, axis=1)) > 1e-12


def test_boundary_mesh_rotates_one_period_about_z_nfp_times():
    cuts = _boundary_cuts_for(3, _three_period_columns)
    points, _ = wout.build_boundary_mesh(cuts, nfp=3)
    period_count = 72 * 120
    first = points[:period_count]
    for period in range(1, 3):
        angle = period * 2.0 * np.pi / 3.0
        cos_a, sin_a = np.cos(angle), np.sin(angle)
        expected = first.copy()
        expected[:, 0] = first[:, 0] * cos_a - first[:, 1] * sin_a
        expected[:, 1] = first[:, 0] * sin_a + first[:, 1] * cos_a
        assert np.allclose(points[period * period_count : (period + 1) * period_count], expected)


def test_boundary_mesh_uses_bivector_formula_from_rz():
    cuts = _boundary_cuts_for(3, _three_period_columns)
    points, _ = wout.build_boundary_mesh(cuts, nfp=3)
    # First period point at toroidal index i, theta j has physical angle
    # 2*pi*i/(72*nfp) and boundary R,Z from the last level.
    for i, j in ((0, 0), (18, 0), (71, 119)):
        boundary = cuts[i, j, -1, :]
        angle = 2.0 * np.pi * i / (72.0 * 3.0)
        assert np.isclose(points[i * 120 + j, 0], boundary[0] * np.cos(angle), atol=1e-12)
        assert np.isclose(points[i * 120 + j, 1], boundary[0] * np.sin(angle), atol=1e-12)
        assert np.isclose(points[i * 120 + j, 2], boundary[1], atol=1e-12)


# ---------------------------------------------------------------------------
# Input/artifact guards and dependency absence
# ---------------------------------------------------------------------------


def test_missing_input_and_directory_rejected(tmp_path):
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot("/no/such/wout.nc")
    assert "not found" in str(excinfo.value).lower()

    with pytest.raises(wout.WoutError):
        wout.read_wout_snapshot(Path("/tmp"))

    broken = tmp_path / "broken.nc"
    broken.symlink_to(tmp_path / "does-not-exist.nc")
    with pytest.raises(wout.WoutError):
        wout.read_wout_snapshot(broken)


def test_oversized_input_rejected_before_reading(tmp_path):
    path = tmp_path / "wout_huge.nc"
    with open(path, "wb") as handle:
        handle.truncate(wout.MAX_FILE_BYTES + 1)
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path)
    assert "128" in str(excinfo.value) or "limit" in str(excinfo.value).lower()


def test_missing_netcdf4_stub_reports_dependency(tmp_path, monkeypatch):
    path = tmp_path / "wout.nc"
    path.write_bytes(b"not a real file")
    monkeypatch.setitem(sys.modules, "netCDF4", None)
    monkeypatch.setattr(wout, "HAS_NETCDF4", False)
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path)
    assert "netCDF4" in str(excinfo.value)


def test_missing_vtk_stub_reports_dependency(tmp_path, monkeypatch):
    path = tmp_path / "wout.nc"
    path.write_bytes(b"not a real file")
    fake_netcdf4 = ModuleType("netCDF4")
    monkeypatch.setitem(sys.modules, "netCDF4", fake_netcdf4)
    monkeypatch.setattr(wout, "HAS_NETCDF4", True)
    monkeypatch.setitem(sys.modules, "vtk", None)
    monkeypatch.setattr(wout, "HAS_VTK", False)
    with pytest.raises(wout.WoutError) as excinfo:
        wout.read_wout_snapshot(path)
    assert "vtk" in str(excinfo.value).lower()


def test_private_output_dir_is_created_0700(tmp_path):
    target = wout.ensure_private_output_dir(tmp_path / "cache" / "wout")
    assert target.is_dir()
    assert stat.S_IMODE(target.stat().st_mode) == 0o700


def test_private_output_dir_refuses_symlink_and_non_directory(tmp_path):
    real = tmp_path / "real"
    real.mkdir()
    link = tmp_path / "link"
    link.symlink_to(real)
    with pytest.raises(wout.WoutError) as excinfo:
        wout.ensure_private_output_dir(link)
    assert "symlink" in str(excinfo.value).lower()

    plain = tmp_path / "plain"
    plain.write_text("x")
    with pytest.raises(wout.WoutError):
        wout.ensure_private_output_dir(plain)

    child = real / "cache"
    child.symlink_to(tmp_path)
    with pytest.raises(wout.WoutError):
        wout.ensure_private_output_dir(child)


def test_private_output_dir_refuses_world_writable_target(tmp_path):
    target = tmp_path / "wout"
    target.mkdir(mode=0o777)
    os.chmod(target, 0o777)
    with pytest.raises(wout.WoutError):
        wout.ensure_private_output_dir(target)


def test_default_output_dir_is_private_and_refuses_symlinks(tmp_path, monkeypatch):
    root = tmp_path / "tmp"
    root.mkdir()
    monkeypatch.setattr(tempfile, "gettempdir", lambda: str(root))
    target = wout.ensure_private_output_dir()
    assert target == root / "nuke-visualizer" / "wout"
    assert stat.S_IMODE(target.stat().st_mode) == 0o700

    other_root = tmp_path / "other"
    other_root.mkdir()
    real = tmp_path / "real-parent"
    real.mkdir()
    (other_root / "nuke-visualizer").symlink_to(real)
    monkeypatch.setattr(tempfile, "gettempdir", lambda: str(other_root))
    with pytest.raises(wout.WoutError) as excinfo:
        wout.ensure_private_output_dir()
    assert "symlink" in str(excinfo.value).lower()


def test_artifact_key_is_converter_versioned_and_content_keyed():
    name_a = wout.artifact_file_name("a" * 64)
    name_b = wout.artifact_file_name("b" * 64)
    assert name_a != name_b
    assert name_a.startswith("wout_")
    assert name_a.endswith(".vtp")
    assert name_a == wout.artifact_file_name("a" * 64)

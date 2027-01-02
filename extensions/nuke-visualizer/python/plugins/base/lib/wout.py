# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Read-only symmetric VMEC ``wout`` equilibrium reader.

Produces the v1 equilibrium snapshot consumed by the native equilibrium
viewer: one field period of nested cross-sections, full-grid radial profiles,
status/diagnostic warnings, and a solid boundary ``.vtp`` derivative in a
private cache directory.

The numeric helpers are NumPy-only. ``netCDF4`` and ``vtk`` are imported
lazily so a missing optional reader never breaks plugin discovery; every
failure is reported as :class:`WoutError` (or propagated for unexpected
write failures) and the command handler converts it to one JSON error.
Inputs are never modified and no sidecars are written beside them.
"""

import hashlib
import json
import os
import stat
import tempfile
from pathlib import Path

import numpy as np

try:
    import importlib.util as _importlib_util

    HAS_NETCDF4 = _importlib_util.find_spec("netCDF4") is not None
    HAS_VTK = _importlib_util.find_spec("vtk") is not None
except Exception:  # pragma: no cover - importlib is always available
    HAS_NETCDF4 = False
    HAS_VTK = False

#: Version component mixed into the derivative content key. Bump when the
#: emitted VTP geometry/encoding changes.
CONVERTER_VERSION = "wout-v1"

#: Viewer sampling grid.
ANGLES_PER_PERIOD = 72
THETA_COUNT = 120
LEVEL_TARGETS = (0.0625, 0.25, 0.5625, 1.0)

#: Decoding bounds.
MAX_FILE_BYTES = 128 * 1024 * 1024
MAX_JSON_BYTES = 4 * 1024 * 1024
MAX_VTP_BYTES = 32 * 1024 * 1024
MIN_NS = 3
MAX_NS = 4096
MIN_NFP = 1
MAX_NFP = 12
MAX_GEOMETRY_MODES = 4096
MAX_GEOMETRY_COEFFICIENTS = 2_000_000
MAX_ABS_M = 59
MAX_ABS_N_OVER_NFP = 35
MAX_RESIDUAL_ITEMS = 1_000_000
MAX_WARNINGS = 16
MAX_WARNING_CHARS = 240

_HASH_CHUNK_BYTES = 1024 * 1024


class WoutError(Exception):
    """Raised for all VMEC wout reader/validation failures."""


def _load_netcdf4():
    """Lazily import ``netCDF4``; raise :class:`WoutError` when absent."""
    if not HAS_NETCDF4:
        raise WoutError(
            "netCDF4 is not installed (required to read VMEC wout files; "
            "install netCDF4 in the active environment)"
        )
    try:
        import netCDF4
    except Exception as exc:
        raise WoutError(f"netCDF4 is not installed or unavailable: {exc}") from None
    return netCDF4


def _load_vtk():
    """Lazily import ``vtk``; raise :class:`WoutError` when absent."""
    if not HAS_VTK:
        raise WoutError(
            "vtk is not installed (required to write the WOUT boundary VTP; "
            "install vtk in the active environment)"
        )
    try:
        import vtk
        from vtk.util import numpy_support
    except Exception as exc:
        raise WoutError(f"vtk is not installed or unavailable: {exc}") from None
    return vtk, numpy_support


# ---------------------------------------------------------------------------
# Pure NumPy helpers
# ---------------------------------------------------------------------------


def normalize_flux(phi):
    """Return normalized flux ``s = phi / phi[-1]`` strictly increasing 0..1.

    Accepts positive or negative stored flux. The axis sample (index 0) must
    be zero and the normalized grid must increase strictly to 1.
    """
    values = np.asarray(phi, dtype=np.float64)
    if values.ndim != 1 or values.size < MIN_NS:
        raise WoutError(f"VMEC phi must be a one-dimensional grid with at least {MIN_NS} samples")
    if values.size > MAX_NS:
        raise WoutError(f"VMEC phi grid has {values.size} samples; at most {MAX_NS} are supported")
    if not np.all(np.isfinite(values)):
        raise WoutError("VMEC phi contains non-finite samples")
    if values[0] != 0.0:
        raise WoutError(f"VMEC phi must start at 0, found {float(values[0])!r}")
    last = float(values[-1])
    if last == 0.0:
        raise WoutError("VMEC phi ends at 0; cannot normalize radial flux")
    s = values / last
    if not np.all(np.isfinite(s)):
        raise WoutError("Normalized VMEC flux contains non-finite values")
    if s[0] != 0.0:
        raise WoutError("Normalized VMEC flux must start at 0")
    if abs(s[-1] - 1.0) > 1e-12:
        raise WoutError("Normalized VMEC flux must end at 1")
    if not np.all(np.diff(s) > 0.0):
        raise WoutError(
            "VMEC phi must normalize to a strictly increasing radial flux grid from 0 to 1"
        )
    return s


def select_levels(s):
    """Choose nearest sampled radial rows for the four viewer levels.

    Distance is measured on the supplied normalized flux grid, excluding the
    magnetic axis at index 0. Exact ties choose the lower index; duplicates
    are removed. A boundary row plus at least one interior row are required.
    """
    grid = np.asarray(s, dtype=np.float64)
    if grid.ndim != 1 or grid.size < MIN_NS:
        raise WoutError(f"Normalized flux grid must have at least {MIN_NS} samples")
    if not np.all(np.isfinite(grid)) or grid[0] != 0.0 or abs(grid[-1] - 1.0) > 1e-12:
        raise WoutError("Normalized flux grid must be finite and span 0 to 1")
    if not np.all(np.diff(grid) > 0.0):
        raise WoutError("Normalized flux grid must be strictly increasing")
    indices = []
    for target in LEVEL_TARGETS:
        # np.argmin returns the first minimum -> lower index on exact ties.
        row = 1 + int(np.argmin(np.abs(grid[1:] - target)))
        if row not in indices:
            indices.append(row)
    indices.sort()
    if indices[-1] != grid.size - 1:
        raise WoutError("Selected equilibrium levels must include the plasma boundary row")
    if not any(0 < index < grid.size - 1 for index in indices):
        raise WoutError("Selected equilibrium levels must include at least one interior row")
    return indices


def validate_mode_numbers(xm, xn, nfp):
    """Validate stored Fourier mode numbers and return integer arrays.

    Stored ``xn`` is already multiplied by ``nfp`` by the VMEC writer; this
    function never multiplies it again. Only finite integer ``m`` and ``n``
    with ``n`` divisible by ``nfp``, ``|m| < 60`` and ``|n/nfp| < 36`` are
    accepted.
    """
    m_arr = np.asarray(xm, dtype=np.float64)
    n_arr = np.asarray(xn, dtype=np.float64)
    if m_arr.ndim != 1 or n_arr.ndim != 1 or m_arr.shape != n_arr.shape:
        raise WoutError("VMEC xm/xn mode arrays must be one-dimensional with equal length")
    if m_arr.size < 1:
        raise WoutError("VMEC geometry mode arrays are empty")
    if m_arr.size > MAX_GEOMETRY_MODES:
        raise WoutError(
            f"Unsupported geometry mode count {m_arr.size}: at most "
            f"{MAX_GEOMETRY_MODES} modes are supported"
        )
    if (
        isinstance(nfp, (bool, np.bool_))
        or not isinstance(nfp, (int, np.integer))
        or not (MIN_NFP <= int(nfp) <= MAX_NFP)
    ):
        raise WoutError(
            f"Unsupported VMEC nfp={nfp!r}: expected an integer in {MIN_NFP}..{MAX_NFP}"
        )
    nfp = int(nfp)
    if not np.all(np.isfinite(m_arr)) or not np.all(np.isfinite(n_arr)):
        raise WoutError("VMEC mode numbers xm/xn must be finite integers")
    # Round on the float arrays and enforce bounds BEFORE any int64 cast.
    # Finite huge values such as 1e300 would otherwise overflow the cast
    # (with a RuntimeWarning) and wrap past the |m|/|n| checks below.
    m_round = np.rint(m_arr)
    n_round = np.rint(n_arr)
    if np.any(np.abs(m_arr - m_round) > 1e-9) or np.any(np.abs(n_arr - n_round) > 1e-9):
        raise WoutError("VMEC mode numbers xm/xn must be finite integers")
    bad_m = np.abs(m_round) > MAX_ABS_M
    if np.any(bad_m):
        index = int(np.flatnonzero(bad_m)[0])
        raise WoutError(
            f"Unsupported geometry mode m={float(m_round[index]):g} at index {index}: "
            f"only |m| < 60 is supported; higher-order modes cannot be resolved"
        )
    not_divisible = np.mod(n_round, float(nfp)) != 0.0
    if np.any(not_divisible):
        index = int(np.flatnonzero(not_divisible)[0])
        raise WoutError(
            f"Unsupported geometry mode n={float(n_round[index]):g} at index {index}: "
            f"stored n must be divisible by nfp={nfp}"
        )
    n_over_float = n_round / float(nfp)
    bad_n = np.abs(n_over_float) > MAX_ABS_N_OVER_NFP
    if np.any(bad_n):
        index = int(np.flatnonzero(bad_n)[0])
        raise WoutError(
            f"Unsupported geometry mode n/nfp={float(n_over_float[index]):g} at index {index}: "
            f"only |n/nfp| < 36 is supported; higher-order modes cannot be resolved"
        )
    m_int = m_round.astype(np.int64)
    n_int = n_round.astype(np.int64)
    return m_int, n_int


def compute_cuts(
    rmnc_rows, zmns_rows, m_values, n_values, nfp, angles=ANGLES_PER_PERIOD, theta_count=THETA_COUNT
):
    """Compute one field period of sampled R/Z cross-sections.

    Returns an array shaped ``[angle][theta][level][R,Z]`` in metres, with
    ``alpha = xm * theta - xn * zeta`` and ``zeta`` the physical toroidal
    angle within one field period. ``xn`` is used as stored (already
    multiplied by ``nfp``).
    """
    rmnc = np.asarray(rmnc_rows, dtype=np.float64)
    zmns = np.asarray(zmns_rows, dtype=np.float64)
    m_int = np.asarray(m_values, dtype=np.float64)
    n_int = np.asarray(n_values, dtype=np.float64)
    if rmnc.ndim != 2 or zmns.ndim != 2 or rmnc.shape != zmns.shape:
        raise WoutError("Selected R/Z coefficient rows must be two-dimensional and equal")
    if rmnc.shape[0] < 1 or rmnc.shape[1] < 1:
        raise WoutError("Selected R/Z coefficient rows are empty")
    if m_int.shape != (rmnc.shape[1],) or n_int.shape != (rmnc.shape[1],):
        raise WoutError("Mode number arrays do not match the coefficient row width")
    if not np.all(np.isfinite(rmnc)) or not np.all(np.isfinite(zmns)):
        raise WoutError("R/Z Fourier amplitudes must be finite")
    angles = int(angles)
    theta_count = int(theta_count)
    if angles < 1 or theta_count < 1:
        raise WoutError("Angle and poloidal sample counts must be positive")
    theta = np.arange(theta_count, dtype=np.float64) * (2.0 * np.pi / theta_count)
    cuts = np.empty((angles, theta_count, rmnc.shape[0], 2), dtype=np.float64)
    for angle_index in range(angles):
        zeta = 2.0 * np.pi * angle_index / (angles * nfp)
        phase = theta[:, None] * m_int[None, :] - zeta * n_int[None, :]
        cuts[angle_index, :, :, 0] = np.cos(phase) @ rmnc.T
        cuts[angle_index, :, :, 1] = np.sin(phase) @ zmns.T
    if not np.all(np.isfinite(cuts)):
        raise WoutError("Computed equilibrium geometry contains non-finite values")
    return cuts


def validate_geometry(cuts):
    """Reject non-finite R/Z values and non-positive cylindrical radii."""
    geometry = np.asarray(cuts, dtype=np.float64)
    if geometry.ndim != 4 or geometry.shape[-1] != 2 or geometry.size == 0:
        raise WoutError("Equilibrium geometry has an invalid shape")
    if not np.all(np.isfinite(geometry)):
        raise WoutError("Computed equilibrium geometry contains non-finite R/Z values")
    radius = geometry[..., 0]
    if np.any(radius <= 0.0):
        minimum = float(np.min(radius))
        raise WoutError(
            f"Computed equilibrium geometry has non-positive cylindrical radius R "
            f"(minimum {minimum:.6g} m)"
        )


def build_boundary_mesh(cuts, nfp, angles=ANGLES_PER_PERIOD, theta_count=THETA_COUNT):
    """Build the solid boundary mesh from the largest sampled level.

    One field period is computed and rotated about Z ``nfp`` times. Points are
    unique (no duplicate terminal angle or poloidal seam) and the wrap-around
    connectivity closes both seams. Triangle winding points outward.
    """
    geometry = np.asarray(cuts, dtype=np.float64)
    if geometry.ndim != 4 or geometry.shape[-1] != 2:
        raise WoutError("Equilibrium geometry has an invalid shape")
    nfp = int(nfp)
    if nfp < MIN_NFP or nfp > MAX_NFP:
        raise WoutError(f"Unsupported VMEC nfp={nfp}: expected {MIN_NFP}..{MAX_NFP}")
    angles = int(angles)
    theta_count = int(theta_count)
    boundary = geometry[:, :, -1, :]
    if not np.all(np.isfinite(boundary)):
        raise WoutError("Boundary geometry contains non-finite values")
    phi0 = np.arange(angles, dtype=np.float64) * (2.0 * np.pi / (angles * nfp))
    radius = boundary[:, :, 0]
    height = boundary[:, :, 1]
    x0 = radius * np.cos(phi0)[:, None]
    y0 = radius * np.sin(phi0)[:, None]
    periods = []
    for period in range(nfp):
        rotation = period * 2.0 * np.pi / nfp
        cos_r = np.cos(rotation)
        sin_r = np.sin(rotation)
        periods.append(
            np.stack(
                [
                    x0 * cos_r - y0 * sin_r,
                    x0 * sin_r + y0 * cos_r,
                    height,
                ],
                axis=-1,
            )
        )
    points = np.stack(periods, axis=0).reshape(nfp * angles * theta_count, 3)

    rings = nfp * angles
    t_idx = np.arange(rings, dtype=np.int64)[:, None]
    j_idx = np.arange(theta_count, dtype=np.int64)[None, :]
    next_t = (t_idx + 1) % rings
    next_j = (j_idx + 1) % theta_count
    a = t_idx * theta_count + j_idx
    b = next_t * theta_count + j_idx
    c = next_t * theta_count + next_j
    d = t_idx * theta_count + next_j
    first = np.stack([a, b, c], axis=-1).reshape(-1, 3)
    second = np.stack([a, c, d], axis=-1).reshape(-1, 3)
    triangles = np.concatenate([first, second], axis=0).astype(np.int64)
    return points, triangles


# ---------------------------------------------------------------------------
# Artifact path, hashing and source identity
# ---------------------------------------------------------------------------


def artifact_file_name(digest):
    """Return the converter-versioned content-addressed VTP basename."""
    if not isinstance(digest, str) or len(digest) != 64:
        raise WoutError("Artifact content digest must be a 64-character SHA-256 hex string")
    try:
        int(digest, 16)
    except ValueError:
        raise WoutError("Artifact content digest must be hexadecimal") from None
    key = hashlib.sha256(f"{CONVERTER_VERSION}\0{digest}".encode("ascii")).hexdigest()
    return f"wout_{key}.vtp"


def _lstat_or_none(path):
    try:
        return os.lstat(path)
    except FileNotFoundError:
        return None


def _ensure_dir_component(path, strict_mode):
    """Create/verify one directory path component without following symlinks."""
    stat_result = _lstat_or_none(path)
    if stat_result is None:
        try:
            os.mkdir(path, 0o700)
        except FileExistsError:
            pass
        except OSError as exc:
            raise WoutError(f"Cannot create private WOUT directory '{path}': {exc}") from None
        stat_result = _lstat_or_none(path)
        if stat_result is None:
            raise WoutError(f"Cannot create private WOUT directory '{path}'")
    if stat.S_ISLNK(stat_result.st_mode):
        raise WoutError(f"Refusing symlink WOUT output directory: '{path}'")
    if not stat.S_ISDIR(stat_result.st_mode):
        raise WoutError(f"WOUT output path is not a directory: '{path}'")
    try:
        owner_ok = stat_result.st_uid == os.geteuid()
    except AttributeError:  # pragma: no cover - non-POSIX fallback
        owner_ok = True
    if not owner_ok:
        raise WoutError(f"Refusing WOUT output directory not owned by the current user: '{path}'")
    if strict_mode:
        mode = stat.S_IMODE(stat_result.st_mode)
        if mode & 0o077:
            raise WoutError(
                f"Refusing unsafe WOUT output directory permissions {mode:o} on '{path}' "
                "(expected 0700)"
            )
        if (mode & 0o700) != 0o700:
            try:
                os.chmod(path, 0o700)
            except OSError as exc:
                raise WoutError(f"Cannot secure WOUT output directory '{path}': {exc}") from None
            stat_result = _lstat_or_none(path)
            if stat_result is None or stat.S_ISLNK(stat_result.st_mode):
                raise WoutError(f"WOUT output directory changed unexpectedly: '{path}'")
            if stat.S_IMODE(stat_result.st_mode) & 0o077:
                raise WoutError(f"WOUT output directory permissions are unsafe: '{path}'")


def ensure_private_output_dir(cache_dir=None):
    """Create and validate the private WOUT artifact directory (mode 0700)."""
    if cache_dir is None:
        root = Path(tempfile.gettempdir())
        parent = root / "nuke-visualizer"
        target = parent / "wout"
        _ensure_dir_component(parent, strict_mode=False)
        _ensure_dir_component(target, strict_mode=True)
        return target
    target = Path(cache_dir)
    parent = target.parent
    if not parent.exists():
        try:
            parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        except OSError as exc:
            raise WoutError(f"Cannot create WOUT output parent '{parent}': {exc}") from None
    _ensure_dir_component(target, strict_mode=True)
    return target


def _source_identity(path):
    try:
        info = os.stat(path)
    except OSError as exc:
        raise WoutError(f"Cannot stat WOUT source file '{path}': {exc}") from None
    if not stat.S_ISREG(info.st_mode):
        raise WoutError(f"WOUT input is not a regular file: '{path}'")
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)


def _hash_file_limited(path):
    digest = hashlib.sha256()
    total = 0
    try:
        with open(path, "rb") as handle:
            while True:
                chunk = handle.read(_HASH_CHUNK_BYTES)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_FILE_BYTES:
                    raise WoutError(
                        f"WOUT input exceeds the {MAX_FILE_BYTES // (1024 * 1024)} MiB file limit"
                    )
                digest.update(chunk)
    except WoutError:
        raise
    except OSError as exc:
        raise WoutError(f"Cannot read WOUT source file '{path}': {exc}") from None
    return digest.hexdigest(), total


def _check_source_unchanged(path, stat_before, digest_before):
    try:
        stat_now = _source_identity(path)
    except WoutError as exc:
        raise WoutError(f"WOUT source file changed during conversion: {exc}") from None
    if stat_now != stat_before:
        raise WoutError("WOUT source file changed during conversion (stat mismatch)")
    digest_now, size_now = _hash_file_limited(path)
    if digest_now != digest_before or size_now != stat_before[2]:
        raise WoutError("WOUT source file changed during conversion (content mismatch)")


def _validate_input_path(file_path):
    if not file_path or not isinstance(file_path, (str, os.PathLike)):
        raise WoutError(f"Invalid WOUT file path: {file_path!r}")
    path = Path(file_path)
    info = _lstat_or_none(path)
    if info is None:
        raise WoutError(f"WOUT file not found: {path}")
    if stat.S_ISLNK(info.st_mode):
        try:
            info = os.stat(path)
        except OSError as exc:
            raise WoutError(f"WOUT file not found or unreadable: {path}: {exc}") from None
    if not stat.S_ISREG(info.st_mode):
        raise WoutError(f"WOUT input is not a regular file: {path}")
    if info.st_size > MAX_FILE_BYTES:
        raise WoutError(
            f"WOUT input size {info.st_size} bytes exceeds the "
            f"{MAX_FILE_BYTES // (1024 * 1024)} MiB file limit"
        )
    return path


# ---------------------------------------------------------------------------
# NetCDF extraction
# ---------------------------------------------------------------------------


def _read_numeric_array(variable, name):
    """Read a required numeric variable, rejecting masks and non-finite data."""
    try:
        raw = variable[...]
    except Exception as exc:
        raise WoutError(f"Could not read VMEC variable '{name}': {exc}") from None
    if np.ma.isMaskedArray(raw):
        mask = np.ma.getmaskarray(raw)
        if np.any(mask):
            raise WoutError(
                f"VMEC variable '{name}' contains masked/missing samples; "
                "required geometry samples must be present"
            )
        raw = np.ma.getdata(raw)
    else:
        raw = np.asarray(raw)
    if raw.dtype.kind not in "iuf":
        raise WoutError(f"VMEC variable '{name}' has unsupported non-numeric dtype '{raw.dtype}'")
    values = np.asarray(raw, dtype=np.float64)
    if not np.all(np.isfinite(values)):
        raise WoutError(f"VMEC variable '{name}' contains non-finite samples")
    return values


def _read_scalar_int(dataset, name):
    variable = dataset.variables[name]
    if tuple(variable.dimensions) != () or tuple(variable.shape) != ():
        raise WoutError(f"VMEC variable '{name}' must be a scalar")
    values = _read_numeric_array(variable, name)
    value = float(values.reshape(-1)[0])
    if not np.isfinite(value) or abs(value - round(value)) > 1e-9:
        raise WoutError(f"VMEC variable '{name}' must be a finite integer")
    return int(round(value))


def _read_optional_scalar(dataset, name):
    """Read a best-effort scalar numeric value; return None when malformed."""
    if name not in dataset.variables:
        return None
    variable = dataset.variables[name]
    if tuple(variable.dimensions) != () or tuple(variable.shape) != ():
        return None
    if variable.dtype.kind not in "iuf":
        return None
    try:
        values = _read_numeric_array(variable, name)
    except WoutError:
        return None
    value = float(values.reshape(-1)[0])
    return value if np.isfinite(value) else None


def _read_profile(dataset, name, ns):
    if name not in dataset.variables:
        return None, f"Optional full-grid {name} profile unavailable"
    variable = dataset.variables[name]
    if tuple(variable.dimensions) != ("radius",) or tuple(variable.shape) != (ns,):
        return None, f"Optional full-grid {name} profile is malformed and was omitted"
    try:
        values = _read_numeric_array(variable, name)
    except WoutError:
        return None, f"Optional full-grid {name} profile is malformed and was omitted"
    if values.size != ns:
        return None, f"Optional full-grid {name} profile is malformed and was omitted"
    return [float(value) for value in values.reshape(-1)], None


def _residual_final_value(dataset, name):
    """Best-effort final residual value from a scalar or bounded 1-D array."""
    if name not in dataset.variables:
        return None
    variable = dataset.variables[name]
    if tuple(variable.dimensions) == () and tuple(variable.shape) == ():
        return _read_optional_scalar(dataset, name)
    if (
        variable.ndim == 1
        and 0 < variable.size <= MAX_RESIDUAL_ITEMS
        and variable.dtype.kind in "iuf"
    ):
        try:
            values = _read_numeric_array(variable, name)
        except WoutError:
            return None
        return float(values.reshape(-1)[-1])
    return None


def _residual_warning(dataset):
    tolerance = _read_optional_scalar(dataset, "ftolv")
    tolerance_name = "ftolv"
    if tolerance is None:
        tolerance = _read_optional_scalar(dataset, "ftol")
        tolerance_name = "ftol"
    if tolerance is None or tolerance <= 0.0:
        return None
    residuals = {}
    for name in ("fsqrt", "fsqr", "fsqz", "fsql", "fsqt"):
        value = _residual_final_value(dataset, name)
        if value is not None:
            residuals[name] = value
    offenders = []
    for name in ("fsqrt", "fsqr", "fsqz", "fsql", "fsqt"):
        if name in residuals and abs(residuals[name]) > tolerance * (1.0 + 1e-6):
            offenders.append(f"{name}={residuals[name]:.3g}")
    if not offenders:
        return None
    return (
        f"Stored VMEC residuals exceed reported tolerance {tolerance_name}={tolerance:.3g} "
        f"({', '.join(offenders)}); geometry is diagnostic."
    )


def _extract_dataset(dataset):
    variables = dataset.variables
    dimensions = dataset.dimensions

    def require_variable(name):
        if name not in variables:
            raise WoutError(
                f"Missing required VMEC variable '{name}'; this file is not a supported "
                "symmetric VMEC wout output"
            )
        return variables[name]

    for name in ("ns", "nfp", "lasym__logical__"):
        require_variable(name)
    ns = _read_scalar_int(dataset, "ns")
    if not (MIN_NS <= ns <= MAX_NS):
        raise WoutError(f"Unsupported VMEC ns={ns}: expected an integer in {MIN_NS}..{MAX_NS}")
    nfp = _read_scalar_int(dataset, "nfp")
    if not (MIN_NFP <= nfp <= MAX_NFP):
        raise WoutError(f"Unsupported VMEC nfp={nfp}: expected an integer in {MIN_NFP}..{MAX_NFP}")
    try:
        lasym = _read_scalar_int(dataset, "lasym__logical__")
    except WoutError as exc:
        raise WoutError(
            f"Invalid VMEC lasym__logical__ metadata; cannot confirm symmetric equilibrium: {exc}"
        ) from None
    if lasym != 0:
        raise WoutError(
            "Asymmetric VMEC equilibria (lasym__logical__ is true/nonzero) are not supported; "
            "only symmetric R-cosine/Z-sine output can be rendered"
        )

    for dim_name in ("radius", "mn_mode"):
        if dim_name not in dimensions:
            raise WoutError(
                f"Missing required VMEC dimension '{dim_name}'; unsupported wout layout"
            )
    radius_dim = dimensions["radius"]
    mode_dim = dimensions["mn_mode"]
    if hasattr(radius_dim, "isunlimited") and radius_dim.isunlimited():
        raise WoutError("Unsupported VMEC wout layout: 'radius' dimension is unlimited")
    if hasattr(mode_dim, "isunlimited") and mode_dim.isunlimited():
        raise WoutError("Unsupported VMEC wout layout: 'mn_mode' dimension is unlimited")
    radius_count = len(radius_dim)
    mode_count = len(mode_dim)
    if radius_count != ns:
        raise WoutError(
            f"Declared VMEC ns={ns} does not match radius dimension length {radius_count}"
        )
    if not (1 <= mode_count <= MAX_GEOMETRY_MODES):
        raise WoutError(
            f"Unsupported geometry mode count {mode_count}: at most {MAX_GEOMETRY_MODES} "
            "modes are supported"
        )
    coefficients = ns * mode_count
    if coefficients > MAX_GEOMETRY_COEFFICIENTS:
        raise WoutError(
            f"Unsupported VMEC geometry array size {coefficients} coefficients "
            f"(ns x mn_mode exceeds {MAX_GEOMETRY_COEFFICIENTS:,})"
        )

    required = {
        "phi": (("radius",), (ns,)),
        "xm": (("mn_mode",), (mode_count,)),
        "xn": (("mn_mode",), (mode_count,)),
        "rmnc": (("radius", "mn_mode"), (ns, mode_count)),
        "zmns": (("radius", "mn_mode"), (ns, mode_count)),
    }
    for name, (expected_dims, expected_shape) in required.items():
        variable = require_variable(name)
        actual_dims = tuple(variable.dimensions)
        if actual_dims != expected_dims:
            raise WoutError(
                f"Unsupported layout for VMEC variable '{name}': expected named dimensions "
                f"{expected_dims}, found {actual_dims}"
            )
        actual_shape = tuple(variable.shape)
        if actual_shape != expected_shape:
            raise WoutError(
                f"VMEC variable '{name}' has shape {actual_shape}, expected {expected_shape} "
                "from its named dimensions"
            )
        if variable.dtype.kind not in "iuf":
            raise WoutError(
                f"VMEC variable '{name}' has unsupported non-numeric dtype '{variable.dtype}'"
            )

    phi = _read_numeric_array(variables["phi"], "phi")
    s = normalize_flux(phi)
    if s.size != ns:
        raise WoutError(f"VMEC phi length {s.size} does not match ns={ns}")
    levels = select_levels(s)

    xm = _read_numeric_array(variables["xm"], "xm")
    xn = _read_numeric_array(variables["xn"], "xn")
    m_int, n_int = validate_mode_numbers(xm, xn, nfp)
    if m_int.size != mode_count:
        raise WoutError("VMEC mode number arrays do not match the mn_mode dimension")

    rmnc = _read_numeric_array(variables["rmnc"], "rmnc")
    zmns = _read_numeric_array(variables["zmns"], "zmns")
    if rmnc.shape != (ns, mode_count) or zmns.shape != (ns, mode_count):
        raise WoutError("VMEC geometry coefficient arrays have unexpected shapes")

    profiles = {"s": [float(value) for value in s]}
    warnings = []
    ier_flag = None
    if "ier_flag" not in variables:
        warnings.append(
            "VMEC ier_flag is unavailable; equilibrium status is unknown and geometry is diagnostic."
        )
    else:
        ier_var = variables["ier_flag"]
        if tuple(ier_var.dimensions) != () or tuple(ier_var.shape) != ():
            warnings.append(
                "VMEC ier_flag is malformed; equilibrium status is unknown and geometry is diagnostic."
            )
        else:
            try:
                ier_value = _read_numeric_array(ier_var, "ier_flag")
                raw_value = float(ier_value.reshape(-1)[0])
                if (
                    not np.isfinite(raw_value)
                    or abs(raw_value - round(raw_value)) > 1e-9
                    or abs(raw_value) > 9_007_199_254_740_991
                ):
                    raise WoutError("non-integer ier_flag")
                ier_flag = int(round(raw_value))
            except WoutError:
                ier_flag = None
                warnings.append(
                    "VMEC ier_flag is malformed; equilibrium status is unknown and geometry is diagnostic."
                )
            if ier_flag is not None and ier_flag != 0:
                warnings.append(
                    f"VMEC equilibrium status ier_flag={ier_flag} is nonzero; "
                    "geometry is diagnostic and may not be converged."
                )

    residual_warning = _residual_warning(dataset)
    if residual_warning:
        warnings.append(residual_warning)

    for name in ("iotaf", "presf"):
        values, warning = _read_profile(dataset, name, ns)
        if values is not None:
            profiles[name] = values
        if warning:
            warnings.append(warning)

    warnings = [warning[:MAX_WARNING_CHARS] for warning in warnings[:MAX_WARNINGS]]
    return {
        "ns": ns,
        "nfp": nfp,
        "s": s,
        "levels": levels,
        "m": m_int,
        "n": n_int,
        "rmnc": rmnc,
        "zmns": zmns,
        "profiles": profiles,
        "warnings": warnings,
        "ier_flag": ier_flag,
    }


# ---------------------------------------------------------------------------
# VTP writer and public conversion entry point
# ---------------------------------------------------------------------------


def _write_boundary_vtp(path, points, triangles, vtk_module, numpy_support):
    """Write solid boundary triangles with no generated point/cell arrays."""
    mesh = vtk_module.vtkPolyData()
    vtk_points = vtk_module.vtkPoints()
    point_array = np.ascontiguousarray(points, dtype=np.float64)
    vtk_points.SetData(numpy_support.numpy_to_vtk(point_array, deep=True))
    mesh.SetPoints(vtk_points)
    cells = vtk_module.vtkCellArray()
    triangle_ids = np.ascontiguousarray(triangles.reshape(-1), dtype=np.int64)
    cells.SetData(3, numpy_support.numpy_to_vtkIdTypeArray(triangle_ids, deep=True))
    mesh.SetPolys(cells)
    mesh.GetPointData().Initialize()
    mesh.GetCellData().Initialize()
    writer = vtk_module.vtkXMLPolyDataWriter()
    writer.SetInputData(mesh)
    writer.SetFileName(str(path))
    writer.SetDataModeToAppended()
    writer.SetCompressorTypeToZLib()
    if writer.Write() != 1:
        raise WoutError(f"Failed to write WOUT boundary VTP '{path}'")


def read_wout_snapshot(file_path, cache_dir=None):
    """Read a symmetric VMEC wout file and return the v1 snapshot dict.

    The boundary VTP derivative is written atomically under the private
    artifact directory using a converter-versioned content key. The source is
    opened read-only and re-checked after conversion; any source change fails
    the request and cleans temporary artifacts.
    """
    path = _validate_input_path(file_path)
    stat_before = _source_identity(path)
    digest_before, size_before = _hash_file_limited(path)
    if size_before != stat_before[2]:
        raise WoutError("WOUT source file changed while it was being read")

    netcdf4 = _load_netcdf4()
    vtk_module, numpy_support = _load_vtk()

    try:
        dataset = netcdf4.Dataset(str(path), "r")
    except Exception as exc:
        raise WoutError(f"Not a readable VMEC wout NetCDF file '{path.name}': {exc}") from None
    try:
        extracted = _extract_dataset(dataset)
    except WoutError:
        raise
    except Exception as exc:
        raise WoutError(f"Could not read VMEC wout NetCDF file '{path.name}': {exc}") from None
    finally:
        try:
            dataset.close()
        except Exception:
            pass

    _check_source_unchanged(path, stat_before, digest_before)

    ns = extracted["ns"]
    nfp = extracted["nfp"]
    s = extracted["s"]
    levels = extracted["levels"]
    rows = np.asarray(levels, dtype=np.int64)
    cuts = compute_cuts(
        extracted["rmnc"][rows],
        extracted["zmns"][rows],
        extracted["m"],
        extracted["n"],
        nfp,
    )
    validate_geometry(cuts)
    points, triangles = build_boundary_mesh(cuts, nfp)

    out_dir = ensure_private_output_dir(cache_dir)
    out_dir = Path(os.path.abspath(str(out_dir)))
    final_path = out_dir / artifact_file_name(digest_before)
    existing = _lstat_or_none(final_path)
    if existing is not None:
        if stat.S_ISLNK(existing.st_mode):
            raise WoutError(f"Refusing symlink WOUT artifact path: '{final_path}'")
        if not stat.S_ISREG(existing.st_mode):
            raise WoutError(f"WOUT artifact path is not a regular file: '{final_path}'")

    snapshot = {
        "version": 1,
        "vtkPath": str(final_path),
        "nfp": int(nfp),
        "ns": int(ns),
        "periodDeg": 360.0 / int(nfp),
        "ierFlag": extracted["ier_flag"],
        "levels": [{"index": int(index), "s": float(s[index])} for index in levels],
        "anglesPerPeriod": ANGLES_PER_PERIOD,
        "thetaCount": THETA_COUNT,
        "rz": cuts.reshape(-1).tolist(),
        "profiles": extracted["profiles"],
        "warnings": extracted["warnings"],
    }
    try:
        encoded = json.dumps(snapshot, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise WoutError(f"WOUT snapshot is not finite JSON: {exc}") from None
    if len(encoded.encode("utf-8")) > MAX_JSON_BYTES:
        raise WoutError(
            f"WOUT snapshot JSON exceeds the {MAX_JSON_BYTES // (1024 * 1024)} MiB limit"
        )

    fd, temporary_name = tempfile.mkstemp(prefix=".wout-", suffix=".tmp", dir=str(out_dir))
    os.close(fd)
    temporary_path = Path(temporary_name)
    try:
        _write_boundary_vtp(temporary_path, points, triangles, vtk_module, numpy_support)
        temporary_stat = _lstat_or_none(temporary_path)
        if temporary_stat is None:
            raise WoutError("WOUT boundary VTP was not created")
        if stat.S_ISLNK(temporary_stat.st_mode) or not stat.S_ISREG(temporary_stat.st_mode):
            raise WoutError("WOUT boundary VTP path is not a regular file")
        if temporary_stat.st_size <= 0:
            raise WoutError("WOUT boundary VTP is empty")
        if temporary_stat.st_size > MAX_VTP_BYTES:
            raise WoutError(
                f"WOUT boundary VTP size {temporary_stat.st_size} bytes exceeds the "
                f"{MAX_VTP_BYTES // (1024 * 1024)} MiB limit"
            )
        _check_source_unchanged(path, stat_before, digest_before)
        existing = _lstat_or_none(final_path)
        if existing is not None:
            if stat.S_ISLNK(existing.st_mode):
                raise WoutError(f"Refusing symlink WOUT artifact path: '{final_path}'")
            if not stat.S_ISREG(existing.st_mode):
                raise WoutError(f"WOUT artifact path is not a regular file: '{final_path}'")
        os.replace(temporary_path, final_path)
        temporary_path = None
    finally:
        if temporary_path is not None:
            try:
                if os.path.lexists(temporary_path):
                    os.unlink(temporary_path)
            except OSError:
                pass
    return snapshot

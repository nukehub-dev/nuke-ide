# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Read-only interior magnetic-field magnitudes for symmetric VMEC files.

This module evaluates the stored ``bmnc`` Fourier coefficients at bounded
interior full-grid surfaces of a symmetric ``wout*.nc`` equilibrium. The
reader is independent of the geometry VTP artifact but is bound to its
converter-versioned content basename: the original NetCDF digest must produce
exactly the expected geometry artifact basename before any field value is
returned.

Conventions (verified against the producer and an independent reader):

- ``lasym__logical__ == 0``; angles are radians; magnitudes are in tesla.
- ``B(theta, phi) = sum_q bmnc[j, q] cos(xm_nyq[q] theta - xn_nyq[q] phi)``
  with ``xn_nyq`` used as stored (already multiplied by ``nfp``).
- Native half-grid row ``j >= 1`` sits at ``s_j = (j - 0.5) / (ns - 1)`` on
  the verified uniform full-grid flux convention. Interior full-grid row
  ``i`` is bracketed by native rows ``i`` and ``i + 1`` and evaluated with
  linear interpolation. No extrapolation to the axis or boundary is allowed.
- Row 0 of ``bmnc`` is exact zero padding.

Heavy imports stay inside the functions so the module remains importable in
the minimal pytest profile. Failures raise :class:`WoutError` from the
adjacent geometry reader so commands emit the same single JSON error shape.
"""

import hashlib
import json
import math
import re

import numpy as np

from plugins.base.lib import wout
from plugins.base.lib.wout import WoutError

FIELD_CONVERTER_VERSION = "wout-field-v1"
FIELD_ANGLES_PER_PERIOD = wout.ANGLES_PER_PERIOD
FIELD_THETA_COUNT = wout.THETA_COUNT
FIELD_MAX_INTERIOR_ROWS = 3
FIELD_MAX_MODES = wout.MAX_GEOMETRY_MODES
FIELD_MAX_COEFFICIENTS = wout.MAX_GEOMETRY_COEFFICIENTS
FIELD_MAX_ENTRIES = FIELD_ANGLES_PER_PERIOD * FIELD_THETA_COUNT * FIELD_MAX_INTERIOR_ROWS
FIELD_MAX_JSON_BYTES = 1024 * 1024
FIELD_INTERPOLATION = "linear-half-grid"
FIELD_UNIT = "T"


_DIGEST_PATTERN = re.compile(r"^[0-9a-f]{64}$")


def field_artifact_key(digest):
    """Return the converter-versioned field content key for an original digest."""
    if not isinstance(digest, str) or not _DIGEST_PATTERN.fullmatch(digest):
        raise WoutError("Field content digest must be a lowercase 64-character SHA-256 hex string")
    return hashlib.sha256(f"{FIELD_CONVERTER_VERSION}\0{digest}".encode("ascii")).hexdigest()


def field_artifact_file_name(digest):
    """Return the private field artifact basename for an original source digest."""
    return f"wout_field_{field_artifact_key(digest)}.json"


def _validate_expected_basename(expected):
    if not isinstance(expected, str) or not expected:
        raise WoutError("Expected geometry artifact basename must be a non-empty string")
    if len(expected) > 255:
        raise WoutError("Expected geometry artifact basename is too long")
    if "\0" in expected:
        raise WoutError("Expected geometry artifact basename must not contain NUL bytes")
    if "/" in expected or "\\" in expected or expected in {".", ".."}:
        raise WoutError("Expected geometry artifact basename must be a plain file basename")
    if not expected.startswith("wout_") or not expected.endswith(".vtp"):
        raise WoutError(
            "Expected geometry artifact basename must name a converter-versioned wout VTP"
        )


def _read_required_field_array(variables, name, expected_dims, expected_shape, ns, mode_count):
    if name not in variables:
        raise WoutError(
            f"Magnetic field data unavailable: missing required VMEC variable '{name}'; "
            "geometry remains usable without field values"
        )
    variable = variables[name]
    actual_dims = tuple(variable.dimensions)
    if actual_dims != expected_dims:
        raise WoutError(
            f"Unsupported layout for VMEC field variable '{name}': expected named dimensions "
            f"{expected_dims}, found {actual_dims}"
        )
    actual_shape = tuple(variable.shape)
    if actual_shape != expected_shape:
        raise WoutError(
            f"VMEC field variable '{name}' has shape {actual_shape}, expected {expected_shape}"
        )
    if variable.dtype.kind not in "iuf":
        raise WoutError(
            f"VMEC field variable '{name}' has unsupported non-numeric dtype '{variable.dtype}'"
        )
    values = wout._read_numeric_array(variable, name)
    if name == "bmnc" and values.shape != (ns, mode_count):
        raise WoutError("VMEC field coefficient array has an unexpected shape")
    return values


def _extract_field_dataset(dataset):
    """Validate one symmetric dataset and return geometry plus field inputs."""
    extracted = wout._extract_dataset(dataset)
    ns = extracted["ns"]
    nfp = extracted["nfp"]
    variables = dataset.variables
    dimensions = dataset.dimensions
    if "mn_mode_nyq" not in dimensions:
        raise WoutError(
            "Magnetic field data unavailable: missing required VMEC dimension 'mn_mode_nyq'; "
            "geometry remains usable without field values"
        )
    mode_dim = dimensions["mn_mode_nyq"]
    if hasattr(mode_dim, "isunlimited") and mode_dim.isunlimited():
        raise WoutError("Unsupported VMEC field layout: 'mn_mode_nyq' dimension is unlimited")
    mode_count = len(mode_dim)
    if not (1 <= mode_count <= FIELD_MAX_MODES):
        raise WoutError(
            f"Unsupported field mode count {mode_count}: at most {FIELD_MAX_MODES} modes are supported"
        )
    coefficients = ns * mode_count
    if coefficients > FIELD_MAX_COEFFICIENTS:
        raise WoutError(
            f"Unsupported VMEC field array size {coefficients} coefficients "
            f"(ns x mn_mode_nyq exceeds {FIELD_MAX_COEFFICIENTS:,})"
        )
    s = extracted["s"]
    if not np.allclose(s, np.linspace(0.0, 1.0, ns), rtol=0.0, atol=1e-12):
        raise WoutError(
            "Magnetic field data requires the verified uniform VMEC flux grid; "
            "geometry remains usable without field values"
        )

    bmnc = _read_required_field_array(
        variables,
        "bmnc",
        ("radius", "mn_mode_nyq"),
        (ns, mode_count),
        ns,
        mode_count,
    )
    xm_nyq = _read_required_field_array(
        variables,
        "xm_nyq",
        ("mn_mode_nyq",),
        (mode_count,),
        ns,
        mode_count,
    )
    xn_nyq = _read_required_field_array(
        variables,
        "xn_nyq",
        ("mn_mode_nyq",),
        (mode_count,),
        ns,
        mode_count,
    )
    if mode_count and xm_nyq.size != mode_count:
        raise WoutError("VMEC field mode arrays do not match the mn_mode_nyq dimension")
    m_int, n_int = wout.validate_mode_numbers(xm_nyq, xn_nyq, nfp)
    if m_int.size != mode_count:
        raise WoutError("VMEC field mode arrays do not match the mn_mode_nyq dimension")
    canonical_pairs = [(int(m_int[i]), int(n_int[i])) for i in range(mode_count)]
    for index in range(1, len(canonical_pairs)):
        if canonical_pairs[index] <= canonical_pairs[index - 1]:
            raise WoutError(
                "VMEC field mode tables must be unique and sorted in canonical (m, n) order; "
                f"found {canonical_pairs[index]} after {canonical_pairs[index - 1]} at index {index}"
            )
    max_m = int(np.max(np.abs(m_int))) if m_int.size else 0
    max_n = int(np.max(np.abs(n_int // nfp))) if n_int.size else 0
    if 2 * max_m >= FIELD_THETA_COUNT:
        raise WoutError(
            f"Unresolved poloidal mode m={max_m} reaches the {FIELD_THETA_COUNT}-sample Nyquist limit; "
            "field values cannot be represented without aliasing"
        )
    if 2 * max_n >= FIELD_ANGLES_PER_PERIOD:
        raise WoutError(
            f"Unresolved toroidal mode n/nfp={max_n} reaches the {FIELD_ANGLES_PER_PERIOD}-sample Nyquist limit; "
            "field values cannot be represented without aliasing"
        )
    if np.any(bmnc[0] != 0.0):
        raise WoutError(
            "VMEC magnetic field coefficients have invalid padding: row 0 at the axis must be zero"
        )
    levels = [int(index) for index in extracted["levels"]]
    interior = [index for index in levels if 0 < index < ns - 1]
    if not interior:
        raise WoutError("No interior full-grid surfaces are available for field evaluation")
    if len(interior) > FIELD_MAX_INTERIOR_ROWS:
        raise WoutError(
            f"Too many interior surfaces ({len(interior)}) for the bounded field response"
        )
    return {
        "ns": ns,
        "nfp": nfp,
        "bmnc": bmnc,
        "m": m_int,
        "n": n_int,
        "rows": interior,
    }


def _interpolated_coefficients(bmnc, rows, ns):
    """Return coefficients linearly interpolated to interior full-grid rows."""
    if not (3 <= ns <= wout.MAX_NS):
        raise WoutError(f"Unsupported VMEC ns={ns} for field interpolation")
    coefficients = []
    for row in rows:
        if not (1 <= row <= ns - 2):
            raise WoutError(
                f"Interior surface row {row} cannot be bracketed by native half-grid rows"
            )
        lower_s = (row - 0.5) / (ns - 1)
        upper_s = (row + 0.5) / (ns - 1)
        target_s = row / (ns - 1)
        span = upper_s - lower_s
        if not (span > 0.0) or not math.isfinite(span):
            raise WoutError("Invalid native half-grid spacing for field interpolation")
        weight_upper = (target_s - lower_s) / span
        if not (0.0 <= weight_upper <= 1.0) or not math.isfinite(weight_upper):
            raise WoutError("Field interpolation target lies outside its bracketing native rows")
        coefficients.append((1.0 - weight_upper) * bmnc[row] + weight_upper * bmnc[row + 1])
    return np.stack(coefficients, axis=0)


def evaluate_field_magnitudes(coefficients, m_values, n_values, nfp, angles=None, theta_count=None):
    """Evaluate nonnegative tesla magnitudes in ``[angle][theta][interior]`` order.

    Chunked over toroidal angles so no full angle x theta x mode array is
    allocated. ``n_values`` is used as stored (already multiplied by ``nfp``).
    """
    angles = FIELD_ANGLES_PER_PERIOD if angles is None else int(angles)
    theta_count = FIELD_THETA_COUNT if theta_count is None else int(theta_count)
    if angles < 1 or theta_count < 1:
        raise WoutError("Angle and poloidal sample counts must be positive")
    if angles > FIELD_ANGLES_PER_PERIOD or theta_count > FIELD_THETA_COUNT:
        raise WoutError("Field sample counts exceed the bounded response limits")
    coeff = np.asarray(coefficients, dtype=np.float64)
    m_int = np.asarray(m_values, dtype=np.float64)
    n_int = np.asarray(n_values, dtype=np.float64)
    if coeff.ndim != 2 or coeff.shape[0] < 1 or coeff.shape[1] < 1:
        raise WoutError("Interpolated field coefficient rows are empty or malformed")
    if m_int.shape != (coeff.shape[1],) or n_int.shape != (coeff.shape[1],):
        raise WoutError("Field mode number arrays do not match the coefficient width")
    if (
        not np.all(np.isfinite(coeff))
        or not np.all(np.isfinite(m_int))
        or not np.all(np.isfinite(n_int))
    ):
        raise WoutError("Field coefficients and mode numbers must be finite")
    nfp = int(nfp)
    if nfp < 1:
        raise WoutError("Field evaluation requires a positive nfp")
    interior = coeff.shape[0]
    if angles * theta_count * interior > FIELD_MAX_ENTRIES:
        raise WoutError("Field sample count exceeds the bounded response limits")
    theta = np.arange(theta_count, dtype=np.float64) * (2.0 * np.pi / theta_count)
    magnitudes = np.empty((angles, theta_count, interior), dtype=np.float64)
    for angle_index in range(angles):
        phi = 2.0 * np.pi * angle_index / (angles * nfp)
        phase = theta[:, None] * m_int[None, :] - phi * n_int[None, :]
        values = np.cos(phase) @ coeff.T
        if not np.all(np.isfinite(values)):
            raise WoutError("Computed magnetic field magnitudes contain non-finite values")
        minimum = float(np.min(values))
        if minimum < -1e-12:
            raise WoutError(
                f"Computed magnetic field magnitude is negative (minimum {minimum:.6g} T); "
                "the stored coefficients do not describe a nonnegative |B| field"
            )
        magnitudes[angle_index] = np.where(values < 0.0, 0.0, values)
    return magnitudes


def read_wout_field(file_path, expected_artifact_basename):
    """Read bounded interior magnetic field magnitudes for one symmetric VMEC file.

    The original source is hashed before and re-checked after reading; the
    expected geometry VTP basename must equal ``artifact_file_name(digest)``
    exactly so stale or converter-changed geometry artifacts are rejected.
    """
    _validate_expected_basename(expected_artifact_basename)
    path = wout._validate_input_path(file_path)
    stat_before = wout._source_identity(path)
    digest_before, size_before = wout._hash_file_limited(path)
    if size_before != stat_before[2]:
        raise WoutError("WOUT source file changed while it was being read")
    expected_name = wout.artifact_file_name(digest_before)
    if expected_artifact_basename != expected_name:
        raise WoutError(
            "Stale geometry artifact basename: the selected equilibrium does not match "
            "the validated geometry snapshot; reload the equilibrium"
        )
    netcdf4 = wout._load_netcdf4()
    try:
        dataset = netcdf4.Dataset(str(path), "r")
    except Exception as exc:
        raise WoutError(f"Not a readable VMEC wout NetCDF file '{path.name}': {exc}") from None
    try:
        extracted = _extract_field_dataset(dataset)
    except WoutError:
        raise
    except Exception as exc:
        raise WoutError(f"Could not read VMEC wout NetCDF file '{path.name}': {exc}") from None
    finally:
        try:
            dataset.close()
        except Exception:
            pass
    wout._check_source_unchanged(path, stat_before, digest_before)

    rows = extracted["rows"]
    coefficients = _interpolated_coefficients(extracted["bmnc"], rows, extracted["ns"])
    magnitudes = evaluate_field_magnitudes(
        coefficients,
        extracted["m"],
        extracted["n"],
        extracted["nfp"],
        FIELD_ANGLES_PER_PERIOD,
        FIELD_THETA_COUNT,
    )
    wout._check_source_unchanged(path, stat_before, digest_before)
    if not np.all(np.isfinite(magnitudes)) or np.any(magnitudes < 0.0):
        raise WoutError("Computed magnetic field magnitudes must be finite and nonnegative")
    response = {
        "version": 1,
        "digest": digest_before,
        "ns": int(extracted["ns"]),
        "nfp": int(extracted["nfp"]),
        "samples": {
            "angles": FIELD_ANGLES_PER_PERIOD,
            "theta": FIELD_THETA_COUNT,
        },
        "rows": [int(row) for row in rows],
        "interpolation": FIELD_INTERPOLATION,
        "unit": FIELD_UNIT,
        "magnitudes": magnitudes.tolist(),
    }
    try:
        encoded = json.dumps(response, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise WoutError(f"WOUT field response is not finite JSON: {exc}") from None
    if len(encoded.encode("utf-8")) > FIELD_MAX_JSON_BYTES:
        raise WoutError(
            f"WOUT field JSON exceeds the {FIELD_MAX_JSON_BYTES // (1024 * 1024)} MiB limit"
        )
    return response

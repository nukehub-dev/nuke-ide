# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Deterministic synthetic VMEC ``wout`` and unrelated NetCDF fixture builder.

Generates the tiny analytic fixtures used by the reader and viewer tests:

- ``wout_circle.nc``: one field period, NETCDF3 classic, positive normalized
  flux, a circular cross-section ``R = 5 + 0.5 sqrt(s) cos(theta)``,
  ``Z = 0.5 sqrt(s) sin(theta)`` and no optional full-grid profiles.
- ``wout_three_period.nc``: three field periods, NETCDF4, negative stored
  flux, full-grid ``iotaf``/``presf`` profiles and a signed ``(m=2, n=-3)``
  mode that vanishes at the boundary.
- ``not_wout.nc``: an ordinary unrelated NETCDF3 classic file without VMEC
  variables, used to verify basename routing leaves it to other handlers.
- ``wout_asymmetric.nc``: the three-period dataset with
  ``lasym__logical__ = 1`` so the reader refuses asymmetric equilibria.
- ``wout_nonconverged.nc``: the valid three-period dataset with
  ``ier_flag = 1`` so the snapshot carries a diagnostic nonconvergence warning.
- ``wout_invalid.nc``: a tiny valid NETCDF3 classic file with a wout-matching
  basename but no VMEC variables, so ``base.wout`` refuses it cleanly.

The builder uses no timestamps and writes variables in a fixed order so
repeated runs on one reader library produce byte-identical files. It imports
``netCDF4`` lazily so importing the schema helpers never requires the reader
package.
"""

import argparse
from pathlib import Path

import numpy as np

NS = 9
RADIUS = 9
MODE_COUNT = 4
XM = (0.0, 1.0, 1.0, 2.0)
S = np.arange(NS, dtype=np.float64) / 8.0
ROOT_S = np.sqrt(S)


def _circle_columns():
    """R/Z Fourier amplitude columns for the fixed circular cross-section."""
    rmnc = np.stack(
        [
            np.full(NS, 5.0),
            0.5 * ROOT_S,
            np.zeros(NS),
            np.zeros(NS),
        ],
        axis=1,
    )
    zmns = np.stack(
        [
            np.zeros(NS),
            0.5 * ROOT_S,
            np.zeros(NS),
            np.zeros(NS),
        ],
        axis=1,
    )
    return rmnc, zmns


def _three_period_columns():
    """R/Z Fourier amplitude columns with a signed inner mode."""
    inner = 0.04 * ROOT_S * (1.0 - S)
    rmnc = np.stack(
        [
            np.full(NS, 5.0),
            0.5 * ROOT_S,
            0.1 * ROOT_S,
            inner,
        ],
        axis=1,
    )
    zmns = np.stack(
        [
            np.zeros(NS),
            0.5 * ROOT_S,
            0.1 * ROOT_S,
            inner,
        ],
        axis=1,
    )
    return rmnc, zmns


def _write_field_variables(ds, nfp):
    """Add synthetic positive |B| coefficients (zero axis padding) to a fixture."""
    nyquist_xm = (0.0, 1.0, 1.0)
    nyquist_xn = (0.0, -float(nfp), 0.0)
    bmnc = np.zeros((NS, len(nyquist_xm)), dtype=np.float64)
    for row in range(1, NS):
        radius = ROOT_S[row]
        bmnc[row, 0] = 2.0 + 0.05 * radius
        bmnc[row, 1] = 0.07 * radius
        bmnc[row, 2] = 0.03 * radius
    ds.createDimension("mn_mode_nyq", len(nyquist_xm))
    ds.createVariable("xm_nyq", "f8", ("mn_mode_nyq",))[:] = np.asarray(nyquist_xm)
    ds.createVariable("xn_nyq", "f8", ("mn_mode_nyq",))[:] = np.asarray(nyquist_xn)
    ds.createVariable("bmnc", "f8", ("radius", "mn_mode_nyq"))[:] = bmnc


def build_circle(path):
    """Write the one-period NETCDF3 classic fixture to ``path``."""
    from netCDF4 import Dataset

    rmnc, zmns = _circle_columns()
    with Dataset(str(path), "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("radius", RADIUS)
        ds.createDimension("mn_mode", MODE_COUNT)
        ds.createVariable("ns", "i4", ())[()] = NS
        ds.createVariable("nfp", "i4", ())[()] = 1
        ds.createVariable("lasym__logical__", "i4", ())[()] = 0
        ds.createVariable("ier_flag", "i4", ())[()] = 0
        ds.createVariable("phi", "f8", ("radius",))[:] = S
        ds.createVariable("xm", "f8", ("mn_mode",))[:] = np.asarray(XM)
        ds.createVariable("xn", "f8", ("mn_mode",))[:] = np.asarray((0.0, 0.0, 1.0, -1.0))
        ds.createVariable("rmnc", "f8", ("radius", "mn_mode"))[:] = rmnc
        ds.createVariable("zmns", "f8", ("radius", "mn_mode"))[:] = zmns
        _write_field_variables(ds, 1)


def build_three_period(path):
    """Write the three-period NETCDF4 fixture to ``path``."""
    from netCDF4 import Dataset

    rmnc, zmns = _three_period_columns()
    with Dataset(str(path), "w", format="NETCDF4") as ds:
        ds.createDimension("radius", RADIUS)
        ds.createDimension("mn_mode", MODE_COUNT)
        ds.createVariable("ns", "i4", ())[()] = NS
        ds.createVariable("nfp", "i4", ())[()] = 3
        ds.createVariable("lasym__logical__", "i4", ())[()] = 0
        ds.createVariable("ier_flag", "i4", ())[()] = 0
        ds.createVariable("phi", "f8", ("radius",))[:] = -S
        ds.createVariable("xm", "f8", ("mn_mode",))[:] = np.asarray(XM)
        ds.createVariable("xn", "f8", ("mn_mode",))[:] = np.asarray((0.0, 0.0, 3.0, -3.0))
        ds.createVariable("iotaf", "f8", ("radius",))[:] = 0.7 + 0.1 * S
        ds.createVariable("presf", "f8", ("radius",))[:] = 1e5 * (1.0 - S)
        ds.createVariable("rmnc", "f8", ("radius", "mn_mode"))[:] = rmnc
        ds.createVariable("zmns", "f8", ("radius", "mn_mode"))[:] = zmns
        _write_field_variables(ds, 3)


def build_not_wout(path):
    """Write a small unrelated NETCDF3 classic file with no VMEC variables."""
    from netCDF4 import Dataset

    with Dataset(str(path), "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("n", 3)
        ds.createVariable("value", "i4", ("n",))[:] = np.asarray((1, 2, 3), dtype=np.int32)


def build_invalid(path):
    """Write a wout-named NETCDF3 classic file that is missing VMEC variables."""
    from netCDF4 import Dataset

    with Dataset(str(path), "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("sample", 2)
        ds.createVariable("reading", "i4", ("sample",))[:] = np.asarray((7, 8), dtype=np.int32)


def _build_three_period_variant(path, *, lasym, ier_flag):
    """Write the three-period dataset with explicit symmetry/status flags."""
    from netCDF4 import Dataset

    rmnc, zmns = _three_period_columns()
    with Dataset(str(path), "w", format="NETCDF4") as ds:
        ds.createDimension("radius", RADIUS)
        ds.createDimension("mn_mode", MODE_COUNT)
        ds.createVariable("ns", "i4", ())[()] = NS
        ds.createVariable("nfp", "i4", ())[()] = 3
        ds.createVariable("lasym__logical__", "i4", ())[()] = lasym
        ds.createVariable("ier_flag", "i4", ())[()] = ier_flag
        ds.createVariable("phi", "f8", ("radius",))[:] = -S
        ds.createVariable("xm", "f8", ("mn_mode",))[:] = np.asarray(XM)
        ds.createVariable("xn", "f8", ("mn_mode",))[:] = np.asarray((0.0, 0.0, 3.0, -3.0))
        ds.createVariable("iotaf", "f8", ("radius",))[:] = 0.7 + 0.1 * S
        ds.createVariable("presf", "f8", ("radius",))[:] = 1e5 * (1.0 - S)
        ds.createVariable("rmnc", "f8", ("radius", "mn_mode"))[:] = rmnc
        ds.createVariable("zmns", "f8", ("radius", "mn_mode"))[:] = zmns
        _write_field_variables(ds, 3)


def build_asymmetric(path):
    """Write the three-period dataset with ``lasym__logical__ = 1``."""
    _build_three_period_variant(path, lasym=1, ier_flag=0)


def build_nonconverged(path):
    """Write the valid three-period dataset with ``ier_flag = 1``."""
    _build_three_period_variant(path, lasym=0, ier_flag=1)


def build_all(out_dir):
    """Write every fixture into ``out_dir`` and return their paths."""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    circle = out / "wout_circle.nc"
    three = out / "wout_three_period.nc"
    not_wout = out / "not_wout.nc"
    asymmetric = out / "wout_asymmetric.nc"
    nonconverged = out / "wout_nonconverged.nc"
    invalid = out / "wout_invalid.nc"
    build_circle(circle)
    build_three_period(three)
    build_not_wout(not_wout)
    build_asymmetric(asymmetric)
    build_nonconverged(nonconverged)
    build_invalid(invalid)
    return circle, three, not_wout, asymmetric, nonconverged, invalid


def main():
    root = Path(__file__).resolve().parents[4]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out",
        default=str(root / "tests" / "ui" / "fixtures"),
        help="Output directory for the fixtures (default: tests/ui/fixtures)",
    )
    args = parser.parse_args()
    for path in build_all(args.out):
        print(path)


if __name__ == "__main__":
    main()

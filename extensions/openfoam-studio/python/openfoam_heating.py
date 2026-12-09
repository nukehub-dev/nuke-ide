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
"""Conservative transfer of fixed-source OpenMC regular mesh heating tallies."""

from __future__ import annotations

from pathlib import Path

EV_TO_J = 1.602176634e-19
SCORES = {"heating", "heating-local"}


def read_heating_tally(file: Path, tally_id: int, score: str, source_rate: float) -> dict:
    import math

    import numpy as np

    try:
        import openmc
    except ImportError as error:
        raise ValueError(
            "Select an environment with OpenMC to read the heating statepoint."
        ) from error

    if file.suffix.lower() != ".h5" or not file.is_file():
        raise ValueError("Choose an OpenMC statepoint HDF5 file.")
    if type(tally_id) is not int or tally_id < 1 or score not in SCORES:
        raise ValueError("Choose a positive tally ID and the heating or heating-local score.")
    if type(source_rate) not in (int, float) or not math.isfinite(source_rate) or source_rate <= 0:
        raise ValueError("Enter the fixed neutron source rate in particles per second.")
    with openmc.StatePoint(str(file), autolink=False) as statepoint:
        if statepoint.run_mode != "fixed source":
            raise ValueError("This normalization requires a fixed-source statepoint.")
        tally = statepoint.get_tally(id=tally_id, scores=[score])
        if (
            len(tally.filters) != 1
            or type(tally.filters[0]) is not openmc.MeshFilter
            or not isinstance(tally.filters[0].mesh, openmc.RegularMesh)
            or "total" not in tally.nuclides
        ):
            raise ValueError("The tally must have one RegularMesh filter and a total-nuclide bin.")
        mesh_filter = tally.filters[0]
        mesh = mesh_filter.mesh
        translation = mesh_filter.translation
        if translation is None:
            translation = np.zeros(3)
        shape = tuple(int(n) for n in mesh.dimension)
        if len(shape) != 3 or math.prod(shape) > 200_000:
            raise ValueError(
                "Select a three-dimensional regular tally mesh with at most 200,000 bins."
            )
        values = tally.get_values(scores=[score], nuclides=["total"]).reshape(-1)
        deviations = tally.get_values(scores=[score], nuclides=["total"], value="std_dev").reshape(
            -1
        )
        if len(values) != math.prod(shape) or not np.isfinite(values).all() or (values < 0).any():
            raise ValueError("The heating tally has invalid or missing mean values.")
        positive = values > 0
        relative = deviations[positive] / values[positive]
        return {
            "statepoint": str(file),
            "tallyId": tally_id,
            "score": score,
            "sourceRate": source_rate,
            "dimensions": list(shape),
            "lower": ((mesh.lower_left + translation) * 0.01).tolist(),
            "upper": ((mesh.upper_right + translation) * 0.01).tolist(),
            "watts": (values * (source_rate * EV_TO_J)).tolist(),
            "maxRelativeError": float(relative.max())
            if relative.size and np.isfinite(relative).all()
            else None,
        }


def map_block_heating(heating: dict, size, cells, centres=None, volumes=None):
    """Map power by exact rectangular overlap, optionally order by verified mesh cells."""
    import numpy as np

    shape = np.asarray(heating.get("dimensions"))
    target = np.asarray(cells)
    bounds = np.asarray(size, dtype=float)
    lower = np.asarray(heating.get("lower"), dtype=float)
    upper = np.asarray(heating.get("upper"), dtype=float)
    if (
        shape.shape != (3,)
        or target.shape != (3,)
        or shape.dtype.kind not in "iu"
        or target.dtype.kind not in "iu"
        or np.any(shape <= 0)
        or np.any(target <= 0)
        or np.prod(shape, dtype=float) > 200_000
        or np.prod(target, dtype=float) > 2_000_000
        or lower.shape != (3,)
        or upper.shape != (3,)
        or bounds.shape != (3,)
        or not np.isfinite(bounds).all()
        or np.any(bounds <= 0)
        or not np.allclose(lower, 0, atol=1e-9, rtol=0)
        or not np.allclose(upper, bounds, atol=1e-9, rtol=1e-8)
    ):
        raise ValueError(
            "The OpenMC mesh bounds in metres must cover the entire rectangular CFD block exactly."
        )
    watts = np.asarray(heating.get("watts"), dtype=float)
    if watts.shape != (int(np.prod(shape)),) or not np.isfinite(watts).all() or (watts < 0).any():
        raise ValueError("The heating map contains an invalid bin.")
    power = watts.reshape(tuple(shape), order="F")
    for axis, (length, n_source, n_target) in enumerate(zip(bounds, shape, target, strict=True)):
        if n_source * n_target > 4_000_000 or power.size * n_target // n_source > 4_000_000:
            raise ValueError("The selected mapping exceeds the supported regular mesh size.")
        source = np.linspace(0, length, n_source + 1)
        destination = np.linspace(0, length, n_target + 1)
        overlaps = np.maximum(
            0.0,
            np.minimum(destination[1:, None], source[None, 1:])
            - np.maximum(destination[:-1, None], source[None, :-1]),
        )
        weights = overlaps / (length / n_source)
        power = np.moveaxis(np.tensordot(weights, power, axes=(1, axis)), 0, axis)
    source_watts = float(watts.sum())
    target_watts = float(power.sum())
    if not np.isfinite(source_watts) or not np.isclose(
        target_watts, source_watts, rtol=1e-9, atol=1e-12
    ):
        raise ValueError("The mapping did not preserve the OpenMC tally power.")
    diagnostics = {
        "sourceWatts": source_watts,
        "mappedWatts": target_watts,
        "coverage": 1.0,
        "cells": power.size,
    }
    if centres is None:
        return diagnostics, None
    spacing = bounds / target
    indices = np.floor(centres / spacing).astype(int)
    volume = float(np.prod(spacing))
    if (
        len(centres) != power.size
        or np.any(indices < 0)
        or np.any(indices >= target)
        or not np.allclose(volumes, volume, rtol=1e-5, atol=volume * 1e-8)
        or not np.allclose(centres / spacing, indices + 0.5, atol=1e-5, rtol=0)
        or len(np.unique(np.ravel_multi_index(indices.T, tuple(target)))) != power.size
    ):
        raise ValueError("The generated CFD cells did not match the checked regular block grid.")
    return diagnostics, power[tuple(indices.T)] / volumes


def preview_heating(request: dict) -> dict:
    heating = read_heating_tally(
        Path(request["statepoint"]).expanduser(),
        request.get("tallyId"),
        request.get("score"),
        request.get("sourceRate"),
    )
    if request.get("meshArtifact"):
        import tempfile

        import pyvista
        from openfoam_tetra_heating import map_tetra_heating

        mesh_artifact = Path(request["meshArtifact"])
        mesh = pyvista.read(mesh_artifact)
        metrics, heat_density = map_tetra_heating(heating, mesh)
        heating["target"] = "tetrahedral"
        mesh.cell_data["OpenMC heating (W/m3)"] = heat_density
        with tempfile.NamedTemporaryFile(
            prefix="heating-", suffix=".vtk", dir=mesh_artifact.parent, delete=False
        ) as output:
            preview = Path(output.name)
        try:
            mesh.save(preview, binary=False)
            if preview.stat().st_size > 256 * 1024 * 1024:
                raise ValueError("The heating preview exceeds the native viewer's size limit.")
        except Exception:
            preview.unlink(missing_ok=True)
            raise
        return {"heating": heating, "heatMapping": metrics, "meshArtifact": str(preview)}
    else:
        metrics, _ = map_block_heating(heating, request.get("size"), request.get("cells"))
    return {"heating": heating, "heatMapping": metrics}

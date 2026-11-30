# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Tests for the 2D Voronoi microstructure generator.

The heavy geometry/meshing path is skipped when scipy, shapely, gmsh, meshio,
or h5py is unavailable, so the suite stays green in the minimal pytest profile.
The dolfinx reader smoke additionally requires the FESTIM/DOLFINx environment.
"""

from __future__ import annotations

import json
from pathlib import Path

import microstructure_service as service
import pytest
from microstructure_service import (
    DEFAULT_GRAIN_COUNT,
    DEFAULT_SEED,
    MicrostructureParameters,
    generate_microstructure,
    normalize_parameters,
    sanitize_name,
)


def _requires_geometry() -> None:
    """Skip when the polygon/scipy geometry stack is unavailable."""
    pytest.importorskip("numpy", reason="numpy not installed")
    pytest.importorskip("scipy", reason="scipy not installed")
    pytest.importorskip("shapely", reason="shapely not installed")


def _requires_meshing() -> None:
    """Skip when the full generation stack is unavailable."""
    _requires_geometry()
    pytest.importorskip("gmsh", reason="gmsh not installed")
    pytest.importorskip("meshio", reason="meshio not installed")
    pytest.importorskip("h5py", reason="h5py not installed")


def _request(tmp_path: Path, **overrides: object) -> dict[str, object]:
    request: dict[str, object] = {
        "outputDirectory": str(tmp_path / "out"),
        "name": "micro",
        "grainCount": 6,
        "seed": 7,
        "domainSize": 1.0,
        "grainBoundaryThickness": 0.01,
        "meshSize": 0.02,
    }
    request.update(overrides)
    return request


def test_normalize_parameters_defaults(tmp_path: Path) -> None:
    parameters, error = normalize_parameters({"outputDirectory": str(tmp_path)})

    assert error is None
    assert parameters is not None
    assert parameters.domain_size == 1.0
    assert parameters.grain_count == DEFAULT_GRAIN_COUNT
    assert parameters.grain_boundary_thickness == pytest.approx(0.01)
    assert parameters.mesh_size == pytest.approx(0.01)
    assert parameters.seed == DEFAULT_SEED
    assert parameters.name == f"microstructure-{DEFAULT_GRAIN_COUNT}g-seed{DEFAULT_SEED}"
    assert parameters.include_top_bottom is False


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("domainSize", 0, "domainSize"),
        ("domainSize", float("nan"), "domainSize"),
        ("grainCount", 1, "grainCount"),
        ("grainCount", 3.5, "grainCount"),
        ("grainBoundaryThickness", 0.6, "smaller than half"),
        ("meshSize", -1, "meshSize"),
        ("seed", -1, "seed"),
        ("includeTopBottom", "yes", "includeTopBottom"),
        ("name", "", "name"),
    ],
)
def test_normalize_parameters_rejects_invalid_values(
    tmp_path: Path, field: str, value: object, message: str
) -> None:
    parameters, error = normalize_parameters({"outputDirectory": str(tmp_path), field: value})

    assert parameters is None
    assert error is not None
    assert message in error


def test_normalize_parameters_requires_output_directory() -> None:
    parameters, error = normalize_parameters({})

    assert parameters is None
    assert error is not None
    assert "outputDirectory" in error


def test_sanitize_name() -> None:
    assert sanitize_name("my grain/v2") == "my-grain-v2"
    assert sanitize_name("...") == "microstructure"


def test_missing_dependencies_returns_structured_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(service, "HAS_SCIPY", False)
    monkeypatch.setattr(service, "HAS_SHAPELY", False)

    result = generate_microstructure(_request(tmp_path))

    assert result["success"] is False
    assert "scipy" in result["error"]
    assert "shapely" in result["error"]
    assert {"scipy", "shapely"} <= set(result["missingDependencies"])
    assert result["paths"] == {}


def test_missing_gmsh_returns_structured_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _requires_geometry()
    monkeypatch.setattr(service, "HAS_GMSH", False)

    result = generate_microstructure(_request(tmp_path))

    assert result["success"] is False
    assert "gmsh" in result["error"]
    assert "missingDependencies" in result


def test_geometry_is_deterministic_and_positive(tmp_path: Path) -> None:
    _requires_geometry()
    parameters, error = normalize_parameters(_request(tmp_path))
    assert error is None
    assert parameters is not None

    first, error = service.build_geometry(parameters)
    second, error = service.build_geometry(parameters)
    assert error is None
    assert first is not None and second is not None

    assert len(first.grains) == 6
    assert first.grain_boundary is not None and first.grain_boundary.area > 0
    assert [grain.seed_index for grain in first.grains] == [
        grain.seed_index for grain in second.grains
    ]
    assert [grain.polygon.area for grain in first.grains] == pytest.approx(
        [grain.polygon.area for grain in second.grains]
    )
    assert [service._ring_coordinates(grain.polygon.exterior) for grain in first.grains] == [
        service._ring_coordinates(grain.polygon.exterior) for grain in second.grains
    ]
    grain_area = sum(grain.polygon.area for grain in first.grains)
    assert grain_area == pytest.approx(1.0 - first.grain_boundary.area, abs=1e-9)
    assert all(grain.polygon.area > 0 for grain in first.grains)


def test_degenerate_grains_are_filtered_and_reported(tmp_path: Path) -> None:
    _requires_geometry()
    parameters, error = normalize_parameters(
        _request(tmp_path, grainCount=20, grainBoundaryThickness=0.2, meshSize=0.05)
    )
    assert error is None
    assert parameters is not None

    geometry, error = service.build_geometry(parameters)

    assert error is None
    assert geometry is not None
    assert len(geometry.grains) < 20
    assert len(geometry.skipped) == 20 - len(geometry.grains)
    assert all(entry["reason"] for entry in geometry.skipped)
    assert all(grain.polygon.area > 0 for grain in geometry.grains)


def test_generation_writes_report_manifest_and_handoff(tmp_path: Path) -> None:
    _requires_meshing()

    result = generate_microstructure(_request(tmp_path))

    assert result["success"] is True, result.get("error")
    paths = result["paths"]
    for key in (
        "stepPath",
        "mshPath",
        "tessPath",
        "volumeXdmfPath",
        "facetXdmfPath",
        "regionsPath",
        "reportPath",
        "handoffPath",
    ):
        assert Path(paths[key]).is_file(), key
    assert result["volumeTags"] == {"grain": 1, "grain_boundary": 2}
    assert result["facetTags"] == {"left": 1, "right": 2}
    assert result["grainCount"] == 6
    assert result["skippedGrains"] == []

    report = json.loads(Path(paths["reportPath"]).read_text(encoding="utf-8"))
    assert report["parameters"]["seed"] == 7
    assert report["parameters"]["grainCount"] == 6
    assert report["tags"]["volumes"] == {"grain": 1, "grain_boundary": 2}
    assert report["tags"]["facets"] == {"left": 1, "right": 2}
    assert len(report["grains"]) == 6
    assert all(grain["polygon"] for grain in report["grains"])
    assert report["grainBoundaryArea"] > 0

    regions = json.loads(Path(paths["regionsPath"]).read_text(encoding="utf-8"))
    assert regions["version"] == 1
    assert [entry["selector"] for entry in regions["volumes"]] == [
        "grain",
        "grain_boundary",
    ]
    assert [entry["selector"] for entry in regions["surfaces"]] == ["left", "right"]

    handoff = json.loads(Path(paths["handoffPath"]).read_text(encoding="utf-8"))
    assert handoff["version"] == 1
    assert handoff["meshDimension"] == 2
    assert handoff["meshName"] == "Grid"
    assert handoff["volumeMeshtagsName"] == "Grid"
    assert handoff["volumeTags"] == {"grain": 1, "grain_boundary": 2}
    assert handoff["facetTags"] == {"left": 1, "right": 2}
    assert handoff["regionMaterials"] == {
        "grain": "grain",
        "grain_boundary": "grain_boundary",
    }

    tess = json.loads(Path(paths["tessPath"]).read_text(encoding="utf-8"))
    assert tess["version"] == 1
    assert len(tess["solids"]) == 7  # six grains + the grain boundary
    assert tess["boundingBox"]["max"][:2] == [1.0, 1.0]


def test_top_bottom_tags_are_name_sorted(tmp_path: Path) -> None:
    _requires_meshing()

    result = generate_microstructure(
        _request(tmp_path, includeTopBottom=True, grainCount=5, meshSize=0.05)
    )

    assert result["success"] is True, result.get("error")
    assert result["facetTags"] == {"bottom": 1, "left": 2, "right": 3, "top": 4}
    regions = json.loads(Path(result["paths"]["regionsPath"]).read_text(encoding="utf-8"))
    assert [entry["selector"] for entry in regions["surfaces"]] == [
        "bottom",
        "left",
        "right",
        "top",
    ]


def test_second_seed_changes_the_grains(tmp_path: Path) -> None:
    _requires_geometry()
    first, error = service.build_geometry(
        MicrostructureParameters(
            output_directory=tmp_path,
            name="a",
            domain_size=1.0,
            grain_count=6,
            grain_boundary_thickness=0.01,
            mesh_size=0.02,
            seed=7,
        )
    )
    second, error = service.build_geometry(
        MicrostructureParameters(
            output_directory=tmp_path,
            name="b",
            domain_size=1.0,
            grain_count=6,
            grain_boundary_thickness=0.01,
            mesh_size=0.02,
            seed=8,
        )
    )
    assert error is None
    assert first is not None and second is not None
    first_areas = [grain.polygon.area for grain in first.grains]
    second_areas = [grain.polygon.area for grain in second.grains]
    assert any(
        abs(left - right) > 1e-9 for left, right in zip(first_areas, second_areas, strict=True)
    )


def test_xdmf_2d_reader_smoke(tmp_path: Path) -> None:
    """Read the generated 2D XDMF with DOLFINx (FESTIM environment only).

    The volume grid must expose `triangle` cells tagged 1/2 and the facet grid
    must expose `Polyline` cells whose tag 1/2 facets lie on x=0 / x=size.
    """
    pytest.importorskip("dolfinx", reason="dolfinx not installed (FESTIM env only)")
    _requires_meshing()
    import numpy as np
    from dolfinx import mesh as dmesh
    from dolfinx.io import XDMFFile
    from mpi4py import MPI

    result = generate_microstructure(_request(tmp_path))
    assert result["success"] is True, result.get("error")

    with XDMFFile(MPI.COMM_WORLD, result["paths"]["volumeXdmfPath"], "r") as volume_file:
        mesh = volume_file.read_mesh(name="Grid")
        volume_tags = volume_file.read_meshtags(mesh, name="Grid")
    assert mesh.topology.dim == 2
    assert mesh.geometry.dim == 2
    assert set(np.unique(volume_tags.values)) == {1, 2}

    mesh.topology.create_entities(1)
    mesh.topology.create_connectivity(1, 2)
    with XDMFFile(MPI.COMM_WORLD, result["paths"]["facetXdmfPath"], "r") as facet_file:
        facet_tags = facet_file.read_meshtags(mesh, name="Grid")
    assert set(np.unique(facet_tags.values)) == {1, 2}
    midpoints = dmesh.compute_midpoints(mesh, 1, facet_tags.indices)
    left = midpoints[facet_tags.values == 1]
    right = midpoints[facet_tags.values == 2]
    assert np.allclose(left[:, 0], 0.0)
    assert np.allclose(right[:, 0], 1.0)

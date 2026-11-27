"""End-to-end: STEP build -> mesh_service XDMF -> gmsh reload smoke.

The full DOLFINx/FESTIM round-trip lands with the FESTIM ingestion lane;
this suite only proves the nuke-cad XDMF artifacts load in gmsh/meshio.
Skips cleanly without the full-dependency Python environment.
"""

import json
import os
from pathlib import Path

import pytest

pytestmark = pytest.mark.e2e

# Env gate (repo convention: no machine-specific defaults; skip cleanly).
if not os.environ.get("NUKE_TEST_PYTHON"):
    pytest.skip(
        "NUKE_TEST_PYTHON not set — e2e requires the full-dependency Python environment",
        allow_module_level=True,
    )
pytest.importorskip("build123d", reason="e2e requires build123d")
pytest.importorskip("gmsh", reason="e2e requires gmsh")
pytest.importorskip("meshio", reason="e2e requires meshio")
pytest.importorskip("h5py", reason="e2e requires h5py")

import geometry_service  # noqa: E402
import mesh_service  # noqa: E402
from region_manifest import RegionManifest  # noqa: E402

PINCELL_SCRIPT = """\
from build123d import *

fuel = Cylinder(radius=0.40, height=1.0)
fuel.label = "fuel"
clad = Cylinder(radius=0.50, height=1.0) - Cylinder(radius=0.40, height=1.0)
clad.label = "clad"
moderator = Box(1.26, 1.26, 1.0) - Cylinder(radius=0.50, height=1.0)
moderator.label = "moderator"
model = Compound(children=[fuel, clad, moderator])
"""

REGIONS = {
    "version": 1,
    "volumes": [
        {"selector": "fuel", "name": "fuel", "material": "fuel"},
        {"selector": "clad", "name": "clad", "material": "clad"},
        {"selector": "moderator", "name": "moderator", "material": "moderator"},
    ],
}


def test_mesh_service_xdmf_gmsh_load_smoke(tmp_path: Path) -> None:
    """A pincell mesh writes volume/facet XDMF whose tags survive a reload."""
    script = tmp_path / "pincell.py"
    script.write_text(PINCELL_SCRIPT)
    (tmp_path / "pincell.regions.json").write_text(json.dumps(REGIONS))

    geometry_result = geometry_service.build_geometry(
        str(script),
        output_dir=str(tmp_path),
        export_dagmc=False,
        export_mesh=False,
        tolerance=0.01,
    )
    assert geometry_result["success"] is True, geometry_result.get("error", "")

    manifest = RegionManifest.from_dict(REGIONS)
    selector_map = geometry_result.get("selectorMap") or {}
    assert set(selector_map) == {"fuel", "clad", "moderator"}, selector_map

    mesh_result = mesh_service.mesh_step(
        geometry_result["stepPath"],
        output_dir=str(tmp_path),
        output_stem="pincell_xdmf",
        manifest=manifest,
        selector_map=selector_map,
        mesh_size=0.3,
    )
    assert mesh_result["success"] is True, mesh_result.get("error", "")

    paths = mesh_result["paths"]
    for key in ("xdmf", "h5", "facet_xdmf", "facet_h5"):
        assert Path(paths[key]).exists(), f"{key} missing: {paths[key]}"

    report = mesh_result["report"]
    assert report is not None
    assert set(report["volumeTags"]) == {"fuel", "clad", "moderator"}
    assert "xdmf" in report
    assert report["xdmf"]["meshName"] == "Grid"

    # Zero lost tags: every tag integer appears in the reloaded volume data.
    import meshio  # noqa: E402

    volume = meshio.read(paths["xdmf"])
    assert len(volume.cell_data["Grid"][0]) == report["elementCount"]
    assert set(volume.cell_data["Grid"][0].tolist()) == set(report["volumeTags"].values())

    # write_xdmf=False leaves the pair unwritten (paths still listed).
    skipped = mesh_service.mesh_step(
        geometry_result["stepPath"],
        output_dir=str(tmp_path),
        output_stem="pincell_no_xdmf",
        manifest=manifest,
        selector_map=selector_map,
        mesh_size=0.3,
        write_xdmf=False,
    )
    assert skipped["success"] is True, skipped.get("error", "")
    assert not Path(skipped["paths"]["xdmf"]).exists()
    assert "xdmf" not in skipped["report"]

"""Tests for the XDMF output path of the nuke-cad meshing service."""

import subprocess
import sys
from pathlib import Path
from typing import Any

import mesh_service
import pytest


def _synthetic_mesh() -> Any:
    """Return a small meshio mesh with two volume blocks and two sidesets."""
    np = pytest.importorskip("numpy", reason="numpy not installed")
    meshio = pytest.importorskip("meshio", reason="meshio not installed")
    points = np.array(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            [1.0, 1.0, 0.5],
        ],
        dtype=float,
    )
    tets = np.array([[0, 1, 2, 3], [1, 2, 3, 4]], dtype=np.int32)
    tris = np.array([[0, 1, 2], [1, 2, 4]], dtype=np.int32)
    empty = np.array([], dtype=int)
    cell_sets = {
        "left_block": [np.array([0]), empty],
        "right_block": [np.array([1]), empty],
        "left_face": [empty, np.array([0])],
        "right_face": [empty, np.array([1])],
    }
    return meshio.Mesh(
        points=points,
        cells=[("tetra", tets), ("triangle", tris)],
        cell_sets=cell_sets,
    )


def test_derive_xdmf_paths(tmp_path: Path) -> None:
    """XDMF paths derive the volume/facet pairs from one stem."""
    step = tmp_path / "model.step"
    step.write_text("ISO-10303-21;\n", encoding="utf-8")
    paths = mesh_service._derive_xdmf_paths(str(step), None, None)
    assert paths["xdmf"] == tmp_path / "model.xdmf"
    assert paths["h5"] == tmp_path / "model.h5"
    assert paths["facet_xdmf"] == tmp_path / "model.facet.xdmf"
    assert paths["facet_h5"] == tmp_path / "model.facet.h5"

    full = mesh_service._derive_output_paths(str(step), None, None)
    for key in ("msh", "e", "inp", "vtk", "xdmf", "h5", "facet_xdmf", "facet_h5", "report"):
        assert key in full, f"key {key} missing from _derive_output_paths"


def test_xdmf_tag_map_is_sorted_and_one_based() -> None:
    """Tag ids follow sorted names so a remesh keeps region integers."""
    np = pytest.importorskip("numpy", reason="numpy not installed")
    blocks = {
        "right_block": np.array([1], dtype=int),
        "left_block": np.array([0], dtype=int),
    }
    sidesets = {
        "right_face": [(1, 0)],
        "left_face": [(0, 3)],
    }
    volume_tags, facet_tags = mesh_service._xdmf_tag_map(blocks, sidesets)
    assert volume_tags == {"left_block": 1, "right_block": 2}
    assert facet_tags == {"left_face": 1, "right_face": 2}


def test_compute_mesh_report_includes_tag_maps() -> None:
    """The quality report carries blocks/sidesets/elementTypes plus tag maps."""
    np = pytest.importorskip("numpy", reason="numpy not installed")
    points = np.array(
        [
            [1.0, 1.0, 1.0],
            [1.0, -1.0, -1.0],
            [-1.0, 1.0, -1.0],
            [-1.0, -1.0, 1.0],
        ],
        dtype=float,
    )
    tets = np.array([[0, 1, 2, 3]], dtype=np.int32)
    blocks = {"block_1": np.array([0], dtype=int)}
    report = mesh_service._compute_mesh_report(points, tets, blocks)
    assert report["elementTypes"] == {"tetra": 1}
    assert report["blocks"][0]["name"] == "block_1"
    assert "sidesets" in report
    assert report["volumeTags"] == {"block_1": 1}
    assert report["facetTags"] == {}
    assert "quality" in report


def test_scale_mesh_points_applies_export_unit() -> None:
    """FEM exports honour length_scale without changing element topology."""
    np = pytest.importorskip("numpy", reason="numpy not installed")
    pytest.importorskip("meshio", reason="meshio not installed")
    mesh = _synthetic_mesh()
    original_points = np.asarray(mesh.points).copy()
    cell_data = [np.asarray(block.data).copy() for block in mesh.cells]
    scaled = mesh_service._scale_mesh_points(mesh, 0.01)
    np.testing.assert_allclose(scaled.points, original_points * 0.01)
    for before, block in zip(cell_data, scaled.cells, strict=True):
        np.testing.assert_array_equal(block.data, before)
    with pytest.raises(ValueError, match="positive finite"):
        mesh_service._scale_mesh_points(mesh, 0)


def test_exterior_sideset_covers_every_boundary_face() -> None:
    """A single tet contributes its four exterior faces under one sideset."""
    np = pytest.importorskip("numpy", reason="numpy not installed")
    tets = np.array([[0, 1, 2, 3]], dtype=np.int32)
    sidesets = mesh_service._exterior_sideset(tets)
    assert set(sidesets) == {"exterior"}
    assert len(sidesets["exterior"]) == 4
    assert {side for _, side in sidesets["exterior"]} == {0, 1, 2, 3}


def test_write_xdmf_builds_facet_cells_from_sidesets(tmp_path: Path) -> None:
    """A volume-only mesh still writes tagged triangle facets for FESTIM."""
    meshio = pytest.importorskip("meshio", reason="meshio not installed")
    pytest.importorskip("h5py", reason="h5py not installed")
    np = pytest.importorskip("numpy", reason="numpy not installed")

    points = np.array(
        [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        dtype=float,
    )
    tets = np.array([[0, 1, 2, 3]], dtype=np.int32)
    mesh = meshio.Mesh(points=points, cells=[("tetra", tets)])
    sidesets = mesh_service._exterior_sideset(tets)
    blocks = {"tungsten_block": np.array([0], dtype=int)}

    warnings: list[str] = []
    volume_xdmf = tmp_path / "vol.xdmf"
    facet_xdmf = tmp_path / "vol.facet.xdmf"
    tags = mesh_service._write_xdmf_volume_and_facet_files(
        mesh, tets, blocks, sidesets, volume_xdmf, facet_xdmf, warnings=warnings
    )
    assert tags["facetTags"] == {"exterior": 1}
    assert warnings == []

    facet = meshio.read(str(facet_xdmf))
    assert facet.cells[0].type == "triangle"
    assert len(facet.cells[0].data) == 4
    np.testing.assert_array_equal(facet.cell_data["Grid"][0], np.ones(4, dtype=np.int32))

    # Every triangle normal points away from the tet centroid.
    tet_center = points[tets[0]].mean(axis=0)
    for triangle in facet.cells[0].data:
        vertices = points[triangle]
        normal = np.cross(vertices[1] - vertices[0], vertices[2] - vertices[0])
        assert float(np.dot(normal, vertices.mean(axis=0) - tet_center)) > 0


def test_write_xdmf_round_trip(tmp_path: Path) -> None:
    """Volume/facet XDMF files round-trip with block names via tag maps."""
    h5py = pytest.importorskip("h5py", reason="h5py not installed")
    meshio = pytest.importorskip("meshio", reason="meshio not installed")
    np = pytest.importorskip("numpy", reason="numpy not installed")

    mesh = _synthetic_mesh()
    tets, blocks = mesh_service._extract_tetra_blocks(mesh)
    sidesets = mesh_service._extract_sidesets(mesh, tets)
    assert set(blocks) == {"left_block", "right_block"}
    assert set(sidesets) == {"left_face", "right_face"}

    warnings: list[str] = []
    volume_xdmf = tmp_path / "vol.xdmf"
    facet_xdmf = tmp_path / "vol.facet.xdmf"
    tags = mesh_service._write_xdmf_volume_and_facet_files(
        mesh, tets, blocks, sidesets, volume_xdmf, facet_xdmf, warnings=warnings
    )
    assert tags["volumeTags"] == {"left_block": 1, "right_block": 2}
    assert tags["facetTags"] == {"left_face": 1, "right_face": 2}
    assert warnings == []

    for xdmf_path in (volume_xdmf, facet_xdmf):
        assert xdmf_path.exists()
        assert xdmf_path.with_suffix(".h5").exists()
        assert xdmf_path.with_suffix(".h5").stat().st_size > 0

    volume_xml = volume_xdmf.read_text(encoding="utf-8")
    facet_xml = facet_xdmf.read_text(encoding="utf-8")
    assert '<Grid Name="Grid">' in volume_xml
    assert 'TopologyType="Tetrahedron"' in volume_xml
    assert 'TopologyType="Triangle"' in facet_xml

    volume = meshio.read(str(volume_xdmf))
    facet = meshio.read(str(facet_xdmf))
    assert volume.cells[0].type == "tetra"
    assert len(volume.cells[0].data) == 2
    np.testing.assert_array_equal(volume.cell_data["Grid"][0], np.array([1, 2], dtype=np.int32))
    assert facet.cells[0].type == "triangle"
    assert len(facet.cells[0].data) == 2
    np.testing.assert_array_equal(facet.cell_data["Grid"][0], np.array([1, 2], dtype=np.int32))

    # Block names survived: each tag integer maps back to exactly one region.
    volume_tag_values = volume.cell_data["Grid"][0]
    assert set(volume_tag_values.tolist()) == set(tags["volumeTags"].values())
    facet_tag_values = facet.cell_data["Grid"][0]
    assert set(facet_tag_values.tolist()) == set(tags["facetTags"].values())

    # HDF5 companions hold non-empty datasets.
    with h5py.File(volume_xdmf.with_suffix(".h5"), "r") as h5_file:
        assert len(list(h5_file.keys())) >= 3


def test_write_xdmf_mesh_variant(tmp_path: Path) -> None:
    """The dolfinx.io.XDMFFile mesh/mesh_tags spelling is exercised."""
    meshio = pytest.importorskip("meshio", reason="meshio not installed")
    np = pytest.importorskip("numpy", reason="numpy not installed")

    mesh = _synthetic_mesh()
    tets, blocks = mesh_service._extract_tetra_blocks(mesh)
    sidesets = mesh_service._extract_sidesets(mesh, tets)
    volume_xdmf = tmp_path / "vol.xdmf"
    facet_xdmf = tmp_path / "vol.facet.xdmf"
    mesh_service._write_xdmf_volume_and_facet_files(
        mesh,
        tets,
        blocks,
        sidesets,
        volume_xdmf,
        facet_xdmf,
        mesh_name="mesh",
        volume_tag_name="mesh_tags",
        facet_tag_name="mesh_tags",
        warnings=[],
    )
    volume_xml = volume_xdmf.read_text(encoding="utf-8")
    facet_xml = facet_xdmf.read_text(encoding="utf-8")
    assert '<Grid Name="mesh">' in volume_xml
    assert '<Attribute Name="mesh_tags"' in volume_xml
    assert '<Grid Name="mesh">' in facet_xml
    assert '<Attribute Name="mesh_tags"' in facet_xml

    # meshio ignores grid names, so the renamed files still round-trip.
    volume = meshio.read(str(volume_xdmf))
    assert len(volume.cells[0].data) == 2
    np.testing.assert_array_equal(
        volume.cell_data["mesh_tags"][0], np.array([1, 2], dtype=np.int32)
    )


def test_write_xdmf_empty_names_rejected(tmp_path: Path) -> None:
    """An empty mesh/tag name fails before any heavy-dependency check."""
    with pytest.raises(ValueError, match="non-empty"):
        mesh_service._write_xdmf_volume_and_facet_files(
            None,  # type: ignore[arg-type]  # validation raises before use
            None,  # type: ignore[arg-type]
            {},
            {},
            tmp_path / "vol.xdmf",
            tmp_path / "vol.facet.xdmf",
            mesh_name="",
            warnings=[],
        )


def test_write_xdmf_missing_h5py(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """A missing h5py install yields a clean error naming h5py (forced absence)."""
    pytest.importorskip("meshio", reason="meshio not installed")
    pytest.importorskip("numpy", reason="numpy not installed")
    mesh = _synthetic_mesh()
    tets, blocks = mesh_service._extract_tetra_blocks(mesh)
    sidesets = mesh_service._extract_sidesets(mesh, tets)
    monkeypatch.setattr(mesh_service, "HAS_H5PY", False)
    with pytest.raises(RuntimeError, match="h5py"):
        mesh_service._write_xdmf_volume_and_facet_files(
            mesh,
            tets,
            blocks,
            sidesets,
            tmp_path / "vol.xdmf",
            tmp_path / "vol.facet.xdmf",
            warnings=[],
        )


def test_module_imports_without_h5py(monkeypatch: pytest.MonkeyPatch) -> None:
    """mesh_service must stay importable when h5py is absent (forced absence)."""
    import importlib

    monkeypatch.setitem(sys.modules, "h5py", None)
    import mesh_service as fresh_mesh_service

    importlib.reload(fresh_mesh_service)
    try:
        assert fresh_mesh_service.HAS_H5PY is False
    finally:
        monkeypatch.undo()
        importlib.reload(fresh_mesh_service)


def test_mesh_step_missing_step_before_deps(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A missing STEP file reports 'not found' even with deps absent."""
    monkeypatch.setattr(mesh_service, "HAS_GMSH", False)
    monkeypatch.setattr(mesh_service, "HAS_MESHIO", False)
    monkeypatch.setattr(mesh_service, "HAS_NETCDF4", False)
    monkeypatch.setattr(mesh_service, "HAS_H5PY", False)
    missing = tmp_path / "missing.step"
    result = mesh_service.mesh_step(str(missing), output_dir=str(tmp_path))
    assert result["success"] is False
    assert "not found" in str(result["error"])


def test_mesh_step_bad_xdmf_name_before_deps(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An empty XDMF name fails before the heavy-dependency gate."""
    monkeypatch.setattr(mesh_service, "HAS_GMSH", False)
    monkeypatch.setattr(mesh_service, "HAS_MESHIO", False)
    monkeypatch.setattr(mesh_service, "HAS_NETCDF4", False)
    monkeypatch.setattr(mesh_service, "HAS_H5PY", False)
    step = tmp_path / "dummy.step"
    step.write_text("ISO-10303-21;\n", encoding="utf-8")
    result = mesh_service.mesh_step(str(step), output_dir=str(tmp_path), xdmf_mesh_name="")
    assert result["success"] is False
    assert "non-empty" in str(result["error"])


def test_mesh_step_no_xdmf_skips_h5py_gate(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """With XDMF off, a missing h5py must not be reported."""
    monkeypatch.setattr(mesh_service, "HAS_GMSH", False)
    monkeypatch.setattr(mesh_service, "HAS_MESHIO", False)
    monkeypatch.setattr(mesh_service, "HAS_NETCDF4", False)
    monkeypatch.setattr(mesh_service, "HAS_H5PY", False)
    step = tmp_path / "dummy.step"
    step.write_text("ISO-10303-21;\n", encoding="utf-8")
    result = mesh_service.mesh_step(str(step), output_dir=str(tmp_path), write_xdmf=False)
    assert result["success"] is False
    assert "h5py" not in str(result["error"]).lower()


def test_cli_help_shows_no_xdmf() -> None:
    """The meshing CLI declares --no-xdmf (minimal profile)."""
    script = Path(__file__).resolve().parents[2] / "python" / "mesh_service.py"
    proc = subprocess.run([sys.executable, str(script), "--help"], capture_output=True, text=True)
    assert proc.returncode == 0, proc.stderr
    assert "--no-xdmf" in proc.stdout


def test_planar_faces_on_side_selects_front_and_back_caps() -> None:
    """Side resolution picks the caps of a box, never its side walls."""
    # Box spanning x/y -5..5 / -3..3 and z 0..4, plus one mid-plane face.
    faces = {
        1: (-5.0, -3.0, 4.0, 5.0, 3.0, 4.0),  # +z cap
        2: (-5.0, -3.0, 0.0, 5.0, 3.0, 0.0),  # -z cap
        3: (-5.0, -3.0, 0.0, -5.0, 3.0, 4.0),  # -x wall (spans z)
        4: (-5.0, -3.0, 2.0, 5.0, 3.0, 2.0),  # internal mid-plane
    }
    assert mesh_service._planar_faces_on_side(faces, 2, 1, 1e-6) == {1}
    assert mesh_service._planar_faces_on_side(faces, 2, -1, 1e-6) == {2}
    assert mesh_service._planar_faces_on_side({}, 2, 1, 1e-6) == set()


def test_resolve_surface_face_tags_leaves_side_less_entries_alone() -> None:
    """A side-less surface entry keeps the selector's 2D tags."""
    tags = mesh_service._resolve_surface_face_tags(
        {"selector": "clad.outer", "name": "clad_outer"}, {"clad.outer": [4, 5]}, []
    )
    assert tags == [4, 5]


def test_resolve_surface_face_tags_maps_a_side_to_the_body_cap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A `side` selector binds the cap face adjacent to the named volume."""
    boxes = {
        11: (-5.0, -3.0, 4.0, 5.0, 3.0, 4.0),  # +z cap
        12: (-5.0, -3.0, 0.0, 5.0, 3.0, 0.0),  # -z cap
        13: (-5.0, -3.0, 0.0, -5.0, 3.0, 4.0),  # -x wall
    }

    class FakeGmsh:
        class model:
            @staticmethod
            def getAdjacencies(dim: int, tag: int) -> tuple[list[int], list[int]]:
                assert (dim, tag) == (3, 1)
                return [], [11, 12, 13]

            @staticmethod
            def getBoundingBox(
                dim: int, tag: int
            ) -> tuple[float, float, float, float, float, float]:
                if (dim, tag) == (-1, -1):
                    return (-5.0, -3.0, 0.0, 5.0, 3.0, 4.0)
                assert dim == 2
                return boxes[tag]

    monkeypatch.setattr(mesh_service, "gmsh", FakeGmsh)
    warnings: list[str] = []
    assert mesh_service._resolve_surface_face_tags(
        {"selector": "tile", "side": "+z", "name": "front"}, {"tile": [1]}, warnings
    ) == [11]
    assert mesh_service._resolve_surface_face_tags(
        {"selector": "tile", "side": "-z", "name": "back"}, {"tile": [1]}, warnings
    ) == [12]
    assert warnings == []


def test_write_xdmf_combines_homogeneous_triangle_blocks(tmp_path: Path) -> None:
    """Multiple triangle blocks become one Triangle topology for FESTIM."""
    meshio = pytest.importorskip("meshio", reason="meshio not installed")
    pytest.importorskip("h5py", reason="h5py not installed")
    np = pytest.importorskip("numpy", reason="numpy not installed")

    points = np.array(
        [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            [1.0, 1.0, 0.5],
        ],
        dtype=float,
    )
    tets = np.array([[0, 1, 2, 3], [1, 2, 3, 4]], dtype=np.int32)
    tris_a = np.array([[0, 1, 2], [1, 2, 4]], dtype=np.int32)
    tris_b = np.array([[0, 2, 3]], dtype=np.int32)
    empty_tet = np.array([], dtype=int)
    empty_a = np.array([], dtype=int)
    empty_b = np.array([], dtype=int)
    mesh = meshio.Mesh(
        points=points,
        cells=[("tetra", tets), ("triangle", tris_a), ("triangle", tris_b)],
        cell_sets={
            "left_block": [np.array([0]), empty_a, empty_b],
            "right_block": [np.array([1]), empty_a, empty_b],
            "left_face": [empty_tet, np.array([0]), empty_b],
            "right_face": [empty_tet, empty_a, np.array([0])],
        },
    )
    tets_out, blocks = mesh_service._extract_tetra_blocks(mesh)
    sidesets = mesh_service._extract_sidesets(mesh, tets_out)
    warnings: list[str] = []
    volume_xdmf = tmp_path / "vol.xdmf"
    facet_xdmf = tmp_path / "vol.facet.xdmf"
    tags = mesh_service._write_xdmf_volume_and_facet_files(
        mesh, tets_out, blocks, sidesets, volume_xdmf, facet_xdmf, warnings=warnings
    )
    assert tags["facetTags"] == {"left_face": 1, "right_face": 2}
    assert warnings == []
    facet_xml = facet_xdmf.read_text(encoding="utf-8")
    assert 'TopologyType="Triangle"' in facet_xml
    assert 'TopologyType="Mixed"' not in facet_xml
    facet = meshio.read(str(facet_xdmf))
    assert len(facet.cells) == 1
    assert facet.cells[0].type == "triangle"
    assert len(facet.cells[0].data) == 3
    np.testing.assert_array_equal(facet.cell_data["Grid"][0], np.array([1, 0, 2], dtype=np.int32))

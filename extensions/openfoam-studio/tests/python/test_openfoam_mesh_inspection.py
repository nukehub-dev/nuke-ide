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
"""Mesh inspection evidence regressions."""

from __future__ import annotations

import json
import math
import os
from pathlib import Path

import ffn_service
import openfoam_custom
import pytest
from openfoam_mesh_inspection import (
    CELL_ID_ARRAY,
    METRICS,
    checker_sets_for_artifact,
    count_selection,
    expected_checker_masks,
    histogram,
    input_revision,
    inspect_arrays,
    inspect_artifact,
    inspect_mesh_artifacts,
    inspect_regional_arrays,
    mesh_fingerprint,
    read_cell_sets,
    read_check_report,
    read_evidence,
    write_cell_id_field,
    write_evidence,
)


def block_state(solver: str = "icoFoam") -> dict:
    return {
        "kind": "custom",
        "solver": solver,
        "mesh": {"kind": "block", "size": [1, 0.1, 0.1], "cells": [2, 2, 1]},
        "patches": [
            {"name": "inlet", "role": "inlet"},
            {"name": "outlet", "role": "outlet"},
            {"name": "walls", "role": "wall"},
        ],
        "solidLayer": {"cells": 2},
    }


def arrays() -> dict:
    return {
        "nonOrthoAngle": [0.0, 0.0, 10.0, 10.0],
        "skewness": [0.0, 0.5, 1.0, 2.0],
        "cellVolume": [1.0e-6, 1.0e-6, 2.0e-6, 2.0e-6],
        "cellVolumeRatio": [1.0, 1.5, 2.0, 2.5],
        "nukeZone_core": [0, 1, 1, 0],
    }


def evidence_for(values: dict | None = None) -> dict:
    return inspect_arrays(
        values if values is not None else arrays(),
        4,
        build_id="case-test",
        revision="revision",
        fingerprint="fingerprint",
    )


def set_file_text(name: str, labels: list[int], set_class: str = "cellSet") -> str:
    body = f"{len(labels)}({' '.join(str(label) for label in labels)})"
    return f"""FoamFile
{{
    version     2.0;
    format      ascii;
    class       {set_class};
    location    "constant/polyMesh/sets";
    object      {name};
}}
// * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * * //

{body}

// ************************************************************************* //
"""


def write_set(
    case: Path,
    name: str,
    labels: list[int],
    set_class: str = "cellSet",
    region: str | None = None,
) -> Path:
    folder = case / "constant" / (region or "") / "polyMesh/sets"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text(set_file_text(name, labels, set_class), encoding="utf-8")
    return path


def checker_grid(pv, np, cell_ids: list[int]):
    grid = pv.ImageData(dimensions=(len(cell_ids) + 1, 2, 1))
    grid.cell_data[CELL_ID_ARRAY] = np.asarray(cell_ids, dtype=np.int64)
    for index, name in enumerate(("nonOrthoAngle", "skewness", "cellVolume", "cellVolumeRatio")):
        grid.cell_data[name] = np.arange(grid.n_cells, dtype=float) + index + 1.0
    return grid


def test_histogram_is_bounded_and_counts_every_finite_sample():
    np = pytest.importorskip("numpy")
    result = histogram(np.array([0.0, 1.0, 2.0, 3.0, np.nan]), bins=2)
    assert result["total"] == 4
    assert sum(bin["count"] for bin in result["bins"]) == 4
    assert result["bins"][0]["lower"] == 0.0
    assert result["bins"][-1]["upper"] == 3.0
    assert histogram(np.array([2.0, 2.0, 2.0])) == {
        "bins": [{"lower": 2.0, "upper": 2.0, "count": 3}],
        "total": 3,
    }
    with pytest.raises(ValueError, match="at least one finite"):
        histogram(np.array([np.nan]))
    with pytest.raises(ValueError, match="bounded histogram"):
        histogram(np.array([0.0, 1.0]), bins=0)


def test_metric_metadata_keeps_exact_finite_counts_and_missing_reasons():
    values = arrays()
    values["nonOrthoAngle"] = [0.0, math.nan, 10.0, 10.0]
    del values["cellVolumeRatio"]
    evidence = evidence_for(values)
    metrics = {metric["id"]: metric for metric in evidence["regions"][0]["metrics"]}
    assert evidence["status"] == "partial"
    assert evidence["regions"][0]["analyzedCells"] == 4
    assert metrics["nonOrthoAngle"]["finiteCount"] == 3
    assert metrics["nonOrthoAngle"]["analyzedCount"] == 4
    assert metrics["nonOrthoAngle"]["available"] is True
    assert metrics["cellVolumeRatio"]["available"] is False
    assert metrics["cellVolumeRatio"]["unavailable"]["code"] == "openfoam.mesh-metric-missing"
    assert metrics["skewness"]["bounds"] == {"min": 0.0, "max": 2.0}
    assert metrics["cellVolume"]["unit"] == "m³"
    assert set(metrics) == {spec["id"] for spec in METRICS}
    assert json.loads(json.dumps(evidence))["version"] == "1.0.0"


def test_named_sets_and_selection_counts_are_exact():
    evidence = evidence_for()
    region = evidence["regions"][0]
    assert region["sets"] == [
        {
            "id": "zone:core",
            "label": "core",
            "arrayName": "nukeZone_core",
            "association": "cell",
            "count": 2,
            "source": "gmsh-zone",
        }
    ]
    assert (
        count_selection(
            evidence,
            arrays(),
            {"kind": "set", "region": "default", "setId": "zone:core"},
        )
        == 2
    )
    assert (
        count_selection(
            evidence,
            arrays(),
            {"kind": "buckets", "region": "default", "metric": "cellVolume", "from": 0, "to": 0},
        )
        == 2
    )
    assert (
        count_selection(
            evidence,
            arrays(),
            {
                "kind": "predicate",
                "region": "default",
                "predicate": {
                    "metric": "skewness",
                    "lower": 0.5,
                    "upper": 1.0,
                    "lowerInclusive": True,
                    "upperInclusive": True,
                },
            },
        )
        == 2
    )
    assert (
        count_selection(
            evidence,
            arrays(),
            {
                "kind": "predicate",
                "region": "default",
                "predicate": {
                    "metric": "skewness",
                    "lower": 0.5,
                    "upper": 1.0,
                    "lowerInclusive": False,
                    "upperInclusive": False,
                },
            },
        )
        == 0
    )
    with pytest.raises(ValueError, match="available mesh metric"):
        count_selection(
            evidence,
            arrays(),
            {"kind": "buckets", "region": "default", "metric": "absent", "from": 0, "to": 0},
        )
    with pytest.raises(ValueError, match="supported mesh selection"):
        count_selection(evidence, arrays(), {"kind": "other", "region": "default"})


def test_regional_evidence_marks_the_solid_region_unavailable():
    evidence = inspect_regional_arrays(
        arrays(),
        4,
        block_state("chtMultiRegionFoam"),
        build_id="case-test",
        revision="revision",
        fingerprint="fingerprint",
    )
    regions = {region["id"]: region for region in evidence["regions"]}
    assert evidence["status"] == "partial"
    assert regions["fluid"]["available"] is True
    assert regions["fluid"]["metrics"][0]["available"] is True
    assert regions["solid"]["available"] is False
    assert regions["solid"]["analyzedCells"] == 8
    assert regions["solid"]["unavailable"]["code"] == "openfoam.mesh-region-not-exported"


def test_revision_changes_with_mesh_inputs():
    state = block_state()
    first = input_revision(state)
    state["mesh"]["cells"] = [3, 2, 1]
    assert input_revision(state) != first
    state["mesh"]["cells"] = [2, 2, 1]
    assert input_revision(state) == first


def test_inspect_artifact_returns_bounded_evidence_and_selection_count(tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    grid = pv.ImageData(dimensions=(3, 3, 1))
    assert grid.n_cells == 4
    grid.cell_data["nonOrthoAngle"] = np.array([0.0, 5.0, 10.0, 15.0])
    grid.cell_data["skewness"] = np.array([0.0, 0.25, 0.5, 0.75])
    grid.cell_data["cellVolume"] = np.array([1.0, 1.0, 2.0, 2.0])
    grid.cell_data["cellVolumeRatio"] = np.array([1.0, 1.0, 1.5, 1.5])
    grid.cell_data["nukeZone_fluid_core"] = np.array([0, 1, 1, 0], dtype=np.uint8)
    artifact = tmp_path / "mesh.vtk"
    grid.save(artifact)
    state = block_state()
    result = inspect_artifact(
        artifact,
        state,
        status="succeeded",
        build_id="case-owned",
        selection={"kind": "set", "region": "default", "setId": "zone:fluid_core"},
    )
    evidence = result["meshInspection"]
    assert evidence["status"] == "succeeded"
    assert evidence["buildId"] == "case-owned"
    assert evidence["artifact"] == str(artifact.resolve())
    assert evidence["artifactBytes"] == artifact.stat().st_size
    assert len(evidence["meshFingerprint"]) == 64
    assert len(evidence["inputRevision"]) == 64
    assert evidence["meshFingerprint"] == mesh_fingerprint(artifact)
    assert result["selectedCount"] == 2
    assert evidence["regions"][0]["analyzedCells"] == 4
    assert json.loads(json.dumps(evidence))["regions"][0]["metrics"][0]["finiteCount"] == 4


def test_inspect_artifact_reports_a_failed_check_without_dropping_readable_metrics(tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    grid = pv.ImageData(dimensions=(2, 2, 1))
    for name in ("nonOrthoAngle", "skewness", "cellVolume", "cellVolumeRatio"):
        grid.cell_data[name] = np.array([1.0])
    artifact = tmp_path / "mesh.vtk"
    grid.save(artifact)
    failure = {"code": "openfoam.mesh-check-failed", "message": "not OK", "stage": "check"}
    result = inspect_artifact(artifact, block_state(), status="failed", failure=failure)
    assert result["meshInspection"]["status"] == "failed"
    assert result["meshInspection"]["failure"] == failure
    assert result["meshInspection"]["regions"][0]["metrics"][0]["available"] is True
    empty = tmp_path / "empty.vtk"
    empty.touch()
    with pytest.raises(ValueError, match="256 MiB"):
        inspect_artifact(empty, block_state(), status="succeeded")


def test_build_preview_retains_failure_log_quality_and_inspection(monkeypatch, tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")

    def failing_build(state, case, project, **_kwargs):
        (case / "log.checkMesh").parent.mkdir(parents=True, exist_ok=True)
        (case / "log.checkMesh").write_text(
            "Mesh non-orthogonality Max: 89.5\nMax skewness = 7.2\n"
            "Min volume = 1e-09\nMax volume = 2e-09\nMax aspect ratio = 9\n"
            "cells: 12\nFailed 1 mesh checks.\n",
            encoding="utf-8",
        )
        raise ValueError("The mesh did not pass checkMesh. Inspect the log.")

    def fake_export(state, case):
        grid = pv.ImageData(dimensions=(13, 2, 1))
        for name, value in zip(
            ("nonOrthoAngle", "skewness", "cellVolume", "cellVolumeRatio"),
            (89.5, 7.2, 1.0e-9, 2.0),
            strict=True,
        ):
            grid.cell_data[name] = np.full(grid.n_cells, value)
        grid.cell_data[CELL_ID_ARRAY] = np.arange(grid.n_cells)
        artifact = case / "mesh.vtk"
        grid.save(artifact)
        return {"default": {"artifact": artifact, "mesh": grid, "cells": grid.n_cells}}

    monkeypatch.setattr(openfoam_custom, "build_custom_case", failing_build)
    monkeypatch.setattr(openfoam_custom, "_export_region_meshes", fake_export)
    preview = openfoam_custom.build_preview(block_state(), tmp_path / "builds", tmp_path)
    assert preview["success"] is False
    assert preview["failure"]["stage"] == "check"
    assert Path(preview["log"]).name == "log.checkMesh"
    assert preview["quality"]["maxNonOrthogonality"] == 89.5
    assert preview["quality"]["maxSkewness"] == 7.2
    assert preview["meshInspection"]["status"] == "failed"
    assert preview["meshInspection"]["artifact"] == str(preview["meshArtifact"])
    assert preview["meshInspection"]["regions"][0]["checkStatus"] == "failed"
    assert Path(preview["meshInspection"]["regions"][0]["logFile"]).name == "log.checkMesh"
    assert preview["cells"] == 12


def test_inspect_project_mesh_reuses_the_newest_owned_artifact(tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    project = tmp_path / "channel.nuke-openfoam"
    state = block_state()
    project.write_text(json.dumps({"version": "0.1.0", "state": state}), encoding="utf-8")
    builds = project.with_suffix(".builds")
    builds.mkdir()
    older = builds / "case-old" / "mesh.vtk"
    newer = builds / "case-new" / "mesh.vtk"
    for artifact in (older, newer):
        artifact.parent.mkdir()
        grid = pv.ImageData(dimensions=(2, 2, 1))
        for name in ("nonOrthoAngle", "skewness", "cellVolume", "cellVolumeRatio"):
            grid.cell_data[name] = np.array([1.0])
        grid.save(artifact)
    os.utime(older, (1, 1))
    os.utime(newer, (2, 2))
    (builds / "case-old" / "log.checkMesh").write_text("Mesh OK.\n", encoding="utf-8")
    (builds / "case-new" / "log.checkMesh").write_text("Mesh OK.\n", encoding="utf-8")
    result = openfoam_custom.inspect_project_mesh(state, project, {})
    assert result["meshArtifact"] == str(newer.resolve())
    assert result["meshInspection"]["buildId"] == "case-new"
    assert result["cells"] == 1
    assert result.get("quality", {}) == {}
    outside = tmp_path / "outside" / "mesh.vtk"
    outside.parent.mkdir()
    outside.write_text("not owned", encoding="utf-8")
    with pytest.raises(ValueError, match="exported by this project"):
        openfoam_custom.inspect_project_mesh(state, project, {"meshArtifact": str(outside)})


def test_retained_sidecar_keeps_the_original_revision(tmp_path):
    project = tmp_path / "channel.nuke-openfoam"
    state = block_state()
    project.write_text(json.dumps({"version": "0.1.0", "state": state}), encoding="utf-8")
    builds = project.with_suffix(".builds")
    case = builds / "case-cached"
    case.mkdir(parents=True)
    artifact = case / "mesh.vtk"
    artifact.write_bytes(b"retained mesh bytes")
    (case / "log.checkMesh").write_text("Mesh OK.\n", encoding="utf-8")
    evidence = inspect_arrays(
        arrays(),
        4,
        build_id="case-cached",
        revision="original-revision",
        fingerprint=mesh_fingerprint(artifact),
        artifact=str(artifact),
        artifact_bytes=artifact.stat().st_size,
    )
    write_evidence(artifact, evidence)
    assert read_evidence(artifact)["inputRevision"] == "original-revision"
    state = block_state()
    state["mesh"]["cells"] = [7, 7, 7]
    result = openfoam_custom.inspect_project_mesh(state, project, {})
    assert result["meshInspection"]["inputRevision"] == "original-revision"
    assert result["meshInspection"]["buildId"] == "case-cached"
    assert result["cells"] == 4
    artifact.write_bytes(b"changed mesh bytes")
    assert read_evidence(artifact) is None


def test_dispatch_keeps_structured_failure_evidence(monkeypatch, tmp_path):
    project = tmp_path / "channel.nuke-openfoam"
    project.write_text(json.dumps({"version": "0.1.0", "state": block_state()}), encoding="utf-8")
    evidence = evidence_for()
    failure = {"code": "openfoam.mesh-check-failed", "message": "not OK", "stage": "check"}

    def failed_preview(state, root, project_directory):
        return {
            "success": False,
            "caseDirectory": str(tmp_path / "case"),
            "log": str(tmp_path / "case" / "log.checkMesh"),
            "logs": [str(tmp_path / "case" / "log.checkMesh")],
            "quality": {"maxNonOrthogonality": 89.0},
            "meshInspection": evidence,
            "failure": failure,
        }

    monkeypatch.setattr(ffn_service, "build_preview", failed_preview)
    response = ffn_service.dispatch({"operation": "buildCustomCase", "projectFile": str(project)})
    assert response["success"] is False
    assert response["meshInspection"] == evidence
    assert response["failure"] == failure
    assert response["quality"]["maxNonOrthogonality"] == 89.0
    assert response["findings"][0]["code"] == "openfoam.custom-build-failed"
    assert response["findings"][0]["message"] == "not OK"


def test_dispatch_inspect_mesh_returns_retained_evidence(monkeypatch, tmp_path):
    project = tmp_path / "channel.nuke-openfoam"
    project.write_text(json.dumps({"version": "0.1.0", "state": block_state()}), encoding="utf-8")
    evidence = evidence_for()

    def retained(state, path, request):
        return {
            "caseDirectory": str(tmp_path / "case"),
            "meshArtifact": str(tmp_path / "case" / "mesh.vtk"),
            "meshInspection": evidence,
            "selectedCount": 2,
            "log": str(tmp_path / "case" / "log.checkMesh"),
        }

    monkeypatch.setattr(ffn_service, "inspect_project_mesh", retained)
    response = ffn_service.dispatch({"operation": "inspectMesh", "projectFile": str(project)})
    assert response["success"] is True
    assert response["meshInspection"] == evidence
    assert response["selectedCount"] == 2
    monkeypatch.setattr(
        ffn_service,
        "inspect_project_mesh",
        lambda *args: (_ for _ in ()).throw(ValueError("no retained mesh")),
    )
    failed = ffn_service.dispatch({"operation": "inspectMesh", "projectFile": str(project)})
    assert failed["success"] is False
    assert failed["findings"][0]["code"] == "openfoam.mesh-inspection-failed"


def test_cell_set_reader_accepts_cell_sets_and_rejects_face_and_point_sets(tmp_path):
    write_set(tmp_path, "zeroVolumeCells", [1, 3])
    write_set(tmp_path, "nonOrthoFaces", [2, 4], "faceSet")
    write_set(tmp_path, "unusedPoints", [0], "pointSet")
    (tmp_path / "constant/polyMesh/sets/broken").write_text("not a set file", encoding="utf-8")
    (tmp_path / "constant/polyMesh/sets/partial").write_text(
        set_file_text("partial", [1]).replace("1(1)", "3(1 2)"),
        encoding="utf-8",
    )
    cell_sets, skipped = read_cell_sets(tmp_path, "default")
    assert [(entry["name"], entry["labels"]) for entry in cell_sets] == [
        ("zeroVolumeCells", [1, 3])
    ]
    assert {entry["name"] for entry in skipped} == {
        "broken",
        "nonOrthoFaces",
        "partial",
        "unusedPoints",
    }
    assert all(
        "faceSet" in entry["reason"] or "pointSet" in entry["reason"]
        for entry in skipped
        if entry["name"] not in ("broken", "partial")
    )
    assert any(
        "partial or malformed" in entry["reason"] for entry in skipped if entry["name"] == "partial"
    )


def test_checker_masks_follow_original_labels_under_permuted_vtk_order(tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    grid = checker_grid(pv, np, [2, 0, 3, 1])
    write_set(tmp_path, "zeroVolumeCells", [0, 2])
    metas, masks, skipped, reason = expected_checker_masks(grid, tmp_path, "default")
    assert reason is None
    assert skipped == []
    assert metas == [
        {
            "id": "checker:zeroVolumeCells",
            "label": "zeroVolumeCells",
            "arrayName": "nukeCheck_zeroVolumeCells",
            "association": "cell",
            "count": 2,
            "source": "checker",
        }
    ]
    # VTK order is [label 2, label 0, label 3, label 1]; labels 0 and 2 match.
    assert masks["nukeCheck_zeroVolumeCells"].tolist() == [1, 1, 0, 0]
    for name, mask in masks.items():
        grid.cell_data[name] = mask
    accepted, unavailable = checker_sets_for_artifact(grid, tmp_path, "default")
    assert unavailable is None
    assert [entry["id"] for entry in accepted] == ["checker:zeroVolumeCells"]
    evidence = inspect_arrays(
        {"nonOrthoAngle": [1.0, 2.0, 3.0, 4.0]},
        4,
        build_id="case-test",
        revision="revision",
        fingerprint="fingerprint",
    )
    evidence["regions"][0]["checkerSets"] = accepted
    assert (
        count_selection(
            evidence,
            {"nukeCheck_zeroVolumeCells": masks["nukeCheck_zeroVolumeCells"]},
            {"kind": "set", "region": "default", "setId": "checker:zeroVolumeCells"},
        )
        == 2
    )


def test_checker_mapping_rejects_invalid_labels_and_stale_masks(tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    write_set(tmp_path, "zeroVolumeCells", [0, 2])
    for cell_ids in ([0, 0, 2, 3], [0, 1, 2, 4], [0, 1, 3, 3]):
        grid = checker_grid(pv, np, cell_ids)
        accepted, reason = checker_sets_for_artifact(grid, tmp_path, "default")
        assert accepted == []
        assert reason is not None
        assert reason["code"] in {
            "openfoam.mesh-cell-mapping-invalid",
            "openfoam.mesh-cell-mapping-unavailable",
        }
    grid = checker_grid(pv, np, [0, 1, 2, 3])
    metas, masks, _, _ = expected_checker_masks(grid, tmp_path, "default")
    grid.cell_data["nukeCheck_zeroVolumeCells"] = np.array([0, 0, 1, 1], dtype=np.uint8)
    accepted, reason = checker_sets_for_artifact(grid, tmp_path, "default")
    assert accepted == []
    assert reason["code"] == "openfoam.mesh-checker-set-unavailable"
    assert "does not match" in reason["message"]
    missing = checker_grid(pv, np, [0, 1, 2, 3])
    accepted, reason = checker_sets_for_artifact(missing, tmp_path, "default")
    assert accepted == []
    assert reason["code"] == "openfoam.mesh-checker-set-unavailable"
    assert "no mask" in reason["message"]


def test_inspect_mesh_artifacts_keeps_a_readable_region_when_another_is_unavailable(
    tmp_path,
):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    fluid = checker_grid(pv, np, [0, 1, 2, 3])
    write_set(tmp_path, "zeroVolumeCells", [1], region="fluid")
    _, masks, _, _ = expected_checker_masks(fluid, tmp_path, "fluid")
    for name, mask in masks.items():
        fluid.cell_data[name] = mask
    fluid.save(tmp_path / "mesh.vtk")
    log = tmp_path / "log.checkMesh.fluid"
    log.write_text("Mesh OK.\n", encoding="utf-8")
    result = inspect_mesh_artifacts(
        {"fluid": tmp_path / "mesh.vtk"},
        build_id="case-test",
        revision="revision",
        statuses={"fluid": "passed", "solid": None},
        logs={"fluid": str(log), "solid": str(tmp_path / "log.checkMesh.solid")},
        unavailable={
            "solid": {
                "code": "openfoam.mesh-region-unreadable",
                "message": "The solid artifact could not be read.",
            }
        },
    )
    evidence = result["meshInspection"]
    assert evidence["status"] == "partial"
    assert [region["id"] for region in evidence["regions"]] == ["fluid", "solid"]
    assert evidence["regions"][0]["available"] is True
    assert evidence["regions"][0]["checkStatus"] == "passed"
    assert evidence["regions"][0]["checkerSets"][0]["count"] == 1
    assert evidence["regions"][1]["available"] is False
    assert evidence["regions"][1]["unavailable"]["code"] == "openfoam.mesh-region-unreadable"
    assert evidence["regions"][1]["logFile"].endswith("log.checkMesh.solid")


def test_inspect_mesh_artifacts_records_both_regional_artifacts(tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    fluid = checker_grid(pv, np, [0, 1, 2, 3])
    solid = checker_grid(pv, np, [3, 2, 1, 0])
    fluid.save(tmp_path / "mesh.vtk")
    solid.save(tmp_path / "mesh.solid.vtk")
    result = inspect_mesh_artifacts(
        {
            "fluid": tmp_path / "mesh.vtk",
            "solid": tmp_path / "mesh.solid.vtk",
        },
        build_id="case-test",
        revision="revision",
        statuses={"fluid": "passed", "solid": "passed"},
    )
    evidence = result["meshInspection"]
    assert evidence["status"] == "succeeded"
    assert [region["id"] for region in evidence["regions"]] == ["fluid", "solid"]
    assert evidence["artifact"] == str((tmp_path / "mesh.vtk").resolve())
    assert evidence["regions"][1]["artifact"] == str((tmp_path / "mesh.solid.vtk").resolve())
    assert evidence["regions"][0]["meshFingerprint"] != evidence["regions"][1]["meshFingerprint"]
    assert evidence["regions"][1]["checkStatus"] == "passed"


def test_read_evidence_verifies_the_matching_region_fingerprint(tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    fluid = checker_grid(pv, np, [0, 1, 2, 3])
    solid = checker_grid(pv, np, [3, 2, 1, 0])
    fluid.save(tmp_path / "mesh.vtk")
    solid.save(tmp_path / "mesh.solid.vtk")
    evidence = inspect_mesh_artifacts(
        {
            "fluid": tmp_path / "mesh.vtk",
            "solid": tmp_path / "mesh.solid.vtk",
        },
        build_id="case-test",
        revision="revision",
        statuses={"fluid": "passed", "solid": "passed"},
    )["meshInspection"]
    write_evidence(tmp_path / "mesh.vtk", evidence)
    assert read_evidence(tmp_path / "mesh.solid.vtk") is not None
    (tmp_path / "mesh.solid.vtk").write_bytes(b"changed solid")
    assert read_evidence(tmp_path / "mesh.solid.vtk") is None


def test_check_report_reads_the_v2606_writechecks_json_shape(tmp_path):
    report = tmp_path / "checkMesh_fluid.json"
    report.write_text(
        json.dumps(
            {
                "geometry": {"cellCount": 6},
                "summary": {
                    "state": "fail",
                    "errorCounts": [["facesZeroArea", 2]],
                },
            }
        ),
        encoding="utf-8",
    )
    parsed = read_check_report(tmp_path, "fluid")
    assert parsed["path"] == str(report)
    assert parsed["cellCount"] == 6
    assert parsed["state"] == "fail"
    assert parsed["errorCounts"] == [{"label": "facesZeroArea", "count": 2}]
    assert read_check_report(tmp_path, "solid") is None


def test_write_cell_id_field_uses_the_openfoam_cell_order(tmp_path):
    target = write_cell_id_field(
        tmp_path,
        "default",
        3,
        ("inlet", "outlet"),
    )
    assert target == tmp_path / "0" / CELL_ID_ARRAY
    text = target.read_text(encoding="utf-8")
    assert "internalField   nonuniform List<scalar> 3" in text
    assert "\n0 1 2\n" in text
    assert "inlet { type calculated; value uniform 0; }" in text
    assert CELL_ID_ARRAY in target.name


def test_inspect_project_mesh_opens_both_regions_and_counts_a_solid_checker_set(tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    project = tmp_path / "channel.nuke-openfoam"
    state = block_state("chtMultiRegionFoam")
    project.write_text(json.dumps({"version": "0.1.0", "state": state}), encoding="utf-8")
    builds = project.with_suffix(".builds")
    case = builds / "case-cht"
    case.mkdir(parents=True)
    fluid = checker_grid(pv, np, [0, 1, 2, 3])
    solid = checker_grid(pv, np, [3, 2, 1, 0])
    write_set(case, "zeroVolumeCells", [3], region="solid")
    _, solid_masks, _, _ = expected_checker_masks(solid, case, "solid")
    for name, mask in solid_masks.items():
        solid.cell_data[name] = mask
    fluid.save(case / "mesh.vtk")
    solid.save(case / "mesh.solid.vtk")
    (case / "log.checkMesh.fluid").write_text(
        "Mesh OK.\nNumber of regions: 1 (OK).\n", encoding="utf-8"
    )
    (case / "log.checkMesh.solid").write_text(
        "Mesh OK.\nNumber of regions: 1 (OK).\n", encoding="utf-8"
    )
    first = openfoam_custom.inspect_project_mesh(state, project, {})
    evidence = first["meshInspection"]
    assert [region["id"] for region in evidence["regions"]] == ["fluid", "solid"]
    assert all(region["available"] for region in evidence["regions"])
    assert [region["checkStatus"] for region in evidence["regions"]] == ["passed", "passed"]
    assert Path(evidence["regions"][1]["logFile"]).name == "log.checkMesh.solid"
    assert evidence["regions"][1]["checkerSets"][0]["count"] == 1
    second = openfoam_custom.inspect_project_mesh(
        state,
        project,
        {
            "meshArtifact": str(case / "mesh.solid.vtk"),
            "selection": {
                "kind": "set",
                "region": "solid",
                "setId": "checker:zeroVolumeCells",
            },
        },
    )
    assert second["meshArtifact"] == str((case / "mesh.solid.vtk").resolve())
    assert second["selectedCount"] == 1
    assert second["meshInspection"] == evidence


def test_inspect_project_mesh_replaces_a_cached_region_when_its_artifact_disappears(tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    project = tmp_path / "channel.nuke-openfoam"
    state = block_state("chtMultiRegionFoam")
    project.write_text(json.dumps({"version": "0.1.0", "state": state}), encoding="utf-8")
    case = project.with_suffix(".builds") / "case-cht"
    case.mkdir(parents=True)
    checker_grid(pv, np, [0, 1, 2, 3]).save(case / "mesh.vtk")
    checker_grid(pv, np, [3, 2, 1, 0]).save(case / "mesh.solid.vtk")
    (case / "log.checkMesh.fluid").write_text("Mesh OK.\n", encoding="utf-8")
    (case / "log.checkMesh.solid").write_text("Mesh OK.\n", encoding="utf-8")
    first = openfoam_custom.inspect_project_mesh(state, project, {})
    assert all(region["available"] for region in first["meshInspection"]["regions"])
    (case / "mesh.solid.vtk").unlink()
    second = openfoam_custom.inspect_project_mesh(state, project, {})
    solid = second["meshInspection"]["regions"][1]
    assert solid["id"] == "solid"
    assert solid["available"] is False
    assert solid["unavailable"]["code"] == "openfoam.mesh-region-unavailable"


def test_cell_set_reader_stays_inside_one_region(tmp_path):
    write_set(tmp_path, "fluidCells", [0, 1], region="fluid")
    write_set(tmp_path, "solidCells", [2, 3], region="solid")
    fluid, fluid_skipped = read_cell_sets(tmp_path, "fluid")
    solid, solid_skipped = read_cell_sets(tmp_path, "solid")
    assert [entry["name"] for entry in fluid] == ["fluidCells"]
    assert [entry["name"] for entry in solid] == ["solidCells"]
    assert fluid_skipped == []
    assert solid_skipped == []


def test_stage_quality_fields_uses_the_default_time_0_path_for_a_single_region(tmp_path):
    (tmp_path / "constant").mkdir()
    for name in ("nonOrthoAngle", "skewness", "cellVolume", "cellVolumeRatio"):
        (tmp_path / "constant" / name).write_text(name, encoding="utf-8")
    (tmp_path / "0").mkdir()
    openfoam_custom._stage_quality_fields(tmp_path, block_state("icoFoam"), "default")
    for name in ("nonOrthoAngle", "skewness", "cellVolume", "cellVolumeRatio"):
        assert (tmp_path / "0" / name).is_file()
    assert not (tmp_path / "0" / "default").exists()


def test_inspect_project_mesh_marks_a_retained_failed_check(tmp_path):
    pv = pytest.importorskip("pyvista")
    np = pytest.importorskip("numpy")
    project = tmp_path / "channel.nuke-openfoam"
    state = block_state()
    project.write_text(json.dumps({"version": "0.1.0", "state": state}), encoding="utf-8")
    case = project.with_suffix(".builds") / "case-failed"
    case.mkdir(parents=True)
    grid = checker_grid(pv, np, [0, 1, 2, 3])
    grid.save(case / "mesh.vtk")
    (case / "log.checkMesh").write_text(
        "Mesh non-orthogonality Max: 89.5\nFailed 1 mesh checks.\n", encoding="utf-8"
    )
    result = openfoam_custom.inspect_project_mesh(state, project, {})
    evidence = result["meshInspection"]
    assert evidence["status"] == "failed"
    assert evidence["failure"]["stage"] == "check"
    region = evidence["regions"][0]
    assert region["checkStatus"] == "failed"
    assert region["checkFailure"]["code"] == "openfoam.mesh-check-failed"
    assert Path(region["logFile"]).name == "log.checkMesh"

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
import types
from pathlib import Path

import ffn_service
import openfoam_custom
import pytest
from openfoam_mesh_inspection import (
    METRICS,
    count_selection,
    histogram,
    input_revision,
    inspect_arrays,
    inspect_artifact,
    inspect_regional_arrays,
    mesh_fingerprint,
    read_evidence,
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
    def failing_build(state, case, project, **_kwargs):
        (case / "log.checkMesh").parent.mkdir(parents=True, exist_ok=True)
        (case / "log.checkMesh").write_text(
            "Mesh non-orthogonality Max: 89.5\nMax skewness = 7.2\n"
            "Min volume = 1e-09\nMax volume = 2e-09\nMax aspect ratio = 9\n"
            "Failed 1 mesh checks.\n",
            encoding="utf-8",
        )
        raise ValueError("The mesh did not pass checkMesh. Inspect the log.")

    def fake_export(state, case):
        artifact = case / "mesh.vtk"
        artifact.write_text("not read by the fake inspector", encoding="utf-8")
        return artifact, types.SimpleNamespace(n_cells=12)

    def fake_artifact(artifact, state, **kwargs):
        assert kwargs["status"] == "failed"
        assert kwargs["build_id"] == artifact.parent.name
        return {
            "meshInspection": {
                "version": "1.0.0",
                "status": "failed",
                "buildId": artifact.parent.name,
                "inputRevision": "revision",
                "meshFingerprint": "fingerprint",
                "artifact": str(artifact),
                "artifactBytes": artifact.stat().st_size,
                "regions": [
                    {
                        "id": "default",
                        "label": "Mesh",
                        "available": True,
                        "analyzedCells": 12,
                        "metrics": [],
                        "sets": [],
                    }
                ],
                "failure": kwargs["failure"],
            }
        }

    monkeypatch.setattr(openfoam_custom, "build_custom_case", failing_build)
    monkeypatch.setattr(openfoam_custom, "_export_preview_mesh", fake_export)
    monkeypatch.setattr(openfoam_custom, "inspect_artifact", fake_artifact)
    preview = openfoam_custom.build_preview(block_state(), tmp_path / "builds", tmp_path)
    assert preview["success"] is False
    assert preview["failure"]["stage"] == "check"
    assert Path(preview["log"]).name == "log.checkMesh"
    assert preview["quality"]["maxNonOrthogonality"] == 89.5
    assert preview["quality"]["maxSkewness"] == 7.2
    assert preview["meshInspection"]["status"] == "failed"
    assert preview["meshInspection"]["artifact"] == str(preview["meshArtifact"])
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

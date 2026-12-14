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
"""Discover and export selected volume fields from completed OpenFOAM cases."""

from __future__ import annotations

import gzip
import hashlib
import math
import re
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

GENERIC_CASES = ("custom", "external")
MAX_FIELD_TIMES = 200
_TIME_NAME = re.compile(r"[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?")
_PROCESSOR = re.compile(r"processor(\d+)")
_MESH_FILES = ("points", "faces", "owner", "neighbour", "boundary")
_HEADER_BYTES = 32 * 1024
_MAX_VTK_BYTES = 256 * 1024 * 1024


@dataclass(frozen=True)
class Field:
    name: str
    label: str
    unit: str
    dimensions: tuple[int, ...]
    components: int = 1

    def describe(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "label": self.label,
            "unit": self.unit,
            "association": "cell",
            "dimensions": list(self.dimensions),
            "components": self.components,
        }


_TEMPERATURE = (0, 0, 0, 1, 0, 0, 0)
_WEDGE_FIELDS = {
    "fluidRegion": (
        Field("T", "Coolant temperature", "K", _TEMPERATURE),
        Field("U", "Coolant velocity", "m/s", (0, 1, -1, 0, 0, 0, 0), 3),
    ),
    "neutroRegion": (Field("powerDensity", "Power density", "W/m³", (1, -1, -3, 0, 0, 0, 0)),),
}
_FIELDS = {
    "2d-fftf": _WEDGE_FIELDS,
    "3d-small-esfr": _WEDGE_FIELDS,
    "msr": _WEDGE_FIELDS,
    "htgr": {
        "fluidRegion": (
            *_WEDGE_FIELDS["fluidRegion"],
            Field(
                "Tfav.nuclearSteadyStatePebble",
                "Pebble fuel average temperature",
                "K",
                _TEMPERATURE,
            ),
        ),
        "neutroRegion": _WEDGE_FIELDS["neutroRegion"],
    },
    "generic-pwr": {
        "default": (
            Field("T", "Fuel rod temperature", "K", _TEMPERATURE),
            Field("D", "Displacement", "m", (0, 1, 0, 0, 0, 0, 0), 3),
        )
    },
}
_REGION_LABELS = {
    "fluidRegion": "Coolant (fluidRegion)",
    "neutroRegion": "Neutronics (neutroRegion)",
    "default": "Fuel rod",
}


class FieldError(ValueError):
    def __init__(self, code: str, message: str, suggestion: str = "") -> None:
        super().__init__(message)
        self.code = code
        self.suggestion = suggestion


def _failure(error: Exception, fallback: str) -> dict[str, Any]:
    finding = {
        "code": error.code if isinstance(error, FieldError) else fallback,
        "severity": "error",
        "message": str(error),
    }
    if isinstance(error, FieldError) and error.suggestion:
        finding["suggestion"] = error.suggestion
    return {"success": False, "findings": [finding]}


def _time(name: Any) -> float | None:
    if not isinstance(name, str) or len(name) > 64 or not _TIME_NAME.fullmatch(name):
        return None
    time = float(name)
    return time if math.isfinite(time) and time > 0 else None


def _shards(case: Path, processes: Any) -> list[Path]:
    processors = sorted(
        (int(match[1]), item)
        for item in case.iterdir()
        if (match := _PROCESSOR.fullmatch(item.name)) is not None
    )
    if processors:
        if (
            [index for index, _ in processors] != list(range(len(processors)))
            or any(not item.is_dir() or item.is_symlink() for _, item in processors)
            or (type(processes) is int and processes > 1 and len(processors) != processes)
        ):
            raise FieldError(
                "openfoam.incomplete-decomposition",
                "The saved case is missing one or more processor directories.",
            )
        return [item for _, item in processors]
    return [case]


def _owned_directory(path: Path) -> bool:
    return path.is_dir() and not path.is_symlink()


def _region_path(time_dir: Path, region: str) -> Path:
    return time_dir if region == "default" else time_dir / region


def _field_path(directory: Path, name: str) -> Path | None:
    for candidate in (directory / name, directory / f"{name}.gz"):
        if candidate.is_file() and not candidate.is_symlink():
            return candidate
    return None


def _field_header(file: Path) -> tuple[int, tuple[int, ...]] | None:
    try:
        opener = gzip.open if file.suffix == ".gz" else open
        with opener(file, "rb") as handle:
            header = handle.read(_HEADER_BYTES)
        kind = re.search(rb"(?m)^\s*class\s+(volScalarField|volVectorField)\s*;", header)
        dims = re.search(rb"(?m)^\s*dimensions\s*\[([^\]]+)\]\s*;", header)
        if kind is not None and dims is not None:
            dimensions = tuple(int(value) for value in dims[1].split())
            if len(dimensions) == 7:
                return (1 if kind[1] == b"volScalarField" else 3), dimensions
    except (ValueError, OSError, EOFError):
        pass
    return None


def _field_sources(shards: list[Path], region: str, name: str, field: Field) -> list[Path]:
    sources = []
    for shard in shards:
        time_dir = shard / name
        directory = _region_path(time_dir, region)
        if not _owned_directory(time_dir) or not _owned_directory(directory):
            return []
        file = _field_path(directory, field.name)
        if file is None or _field_header(file) != (field.components, field.dimensions):
            return []
        sources.append(file)
    return sources


_SAFE_FIELD = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,99}")
_UNITS = {
    (0, 1, -1, 0, 0, 0, 0): "m/s",
    (0, 2, -2, 0, 0, 0, 0): "m²/s²",
    (1, -1, -2, 0, 0, 0, 0): "Pa",
    (0, 0, 0, 1, 0, 0, 0): "K",
    (0, 2, -1, 0, 0, 0, 0): "m²/s",
    (1, -1, -3, 0, 0, 0, 0): "W/m³",
}


def discover_field(shard: Path, region: str, time_id: str, name: str) -> Field | None:
    if not all(isinstance(value, str) and _SAFE_FIELD.fullmatch(value) for value in (name, region)):
        return None
    folder = shard / time_id
    directory = _region_path(folder, region)
    if not _owned_directory(folder) or not _owned_directory(directory):
        return None
    file = _field_path(directory, name)
    header = _field_header(file) if file is not None else None
    if header is None:
        return None
    components, dimensions = header
    unit = _UNITS.get(dimensions, "[" + " ".join(map(str, dimensions)) + "]")
    return Field(name, name, unit, dimensions, components)


def generic_regions(shard: Path, folder: str):
    time_dir = shard / folder
    return [
        "default",
        *(
            entry.name
            for entry in time_dir.iterdir()
            if _owned_directory(entry)
            and _SAFE_FIELD.fullmatch(entry.name)
            and entry.name not in ("uniform", "polyMesh", "default")
        ),
    ]


def _generic_fields(shards, candidates):
    regions = {}
    for time, folder in candidates:
        for region in generic_regions(shards[0], folder):
            directory = _region_path(shards[0] / folder, region)
            names = sorted({entry.name.removesuffix(".gz") for entry in directory.iterdir()})
            fields = [
                field.describe()
                for name in names
                if (field := discover_field(shards[0], region, folder, name)) is not None
                and _field_sources(shards, region, folder, field)
            ]
            if fields:
                regions.setdefault(region, []).append(
                    {"id": folder, "value": time, "fields": fields}
                )
    return [
        {"id": region, "label": "Default region" if region == "default" else region, "times": times}
        for region, times in regions.items()
    ]


def written_times(folder: Path) -> list[tuple[float, str]]:
    return sorted(
        (
            (time, item.name)
            for item in folder.iterdir()
            if (time := _time(item.name)) is not None and _owned_directory(item)
        ),
        reverse=True,
    )


def field_definition(template: str, region: str, name: str) -> Field | None:
    return next(
        (field for field in _FIELDS.get(template, {}).get(region, ()) if field.name == name), None
    )


def list_run_fields(request: dict[str, Any]) -> dict[str, Any]:
    """Inventory the newest written times for each supported region and field."""
    try:
        case = Path(request["caseDirectory"]).resolve(strict=True)
        shards = _shards(case, request.get("processes"))
        candidates = written_times(shards[0])
        regions = []
        if request["templateId"] in GENERIC_CASES:
            if request["templateId"] == "external" and _owned_directory(shards[0] / "0"):
                candidates.append((0.0, "0"))
            regions = _generic_fields(shards, candidates[:MAX_FIELD_TIMES])
        for region, supported in _FIELDS.get(request["templateId"], {}).items():
            times = []
            for time, folder in candidates[:MAX_FIELD_TIMES]:
                fields = [
                    field.describe()
                    for field in supported
                    if _field_sources(shards, region, folder, field)
                ]
                if fields:
                    times.append({"id": folder, "value": time, "fields": fields})
            if times:
                regions.append({"id": region, "label": _REGION_LABELS[region], "times": times})
        if request["templateId"] != "external":
            from openfoam_custom import read_boundary

            for region in regions:
                try:
                    region["patches"] = [
                        patch["name"] for patch in read_boundary(case, region["id"])
                    ]
                except (OSError, ValueError):
                    pass  # A missing boundary inventory does not invalidate readable fields.
        findings = []
        if len(candidates) > MAX_FIELD_TIMES:
            findings.append(
                {
                    "code": "openfoam.field-times-limited",
                    "severity": "info",
                    "message": f"Showing fields from the newest {MAX_FIELD_TIMES} written times.",
                }
            )
        return {
            "success": True,
            "regions": regions,
            "findings": findings,
            "timeUnit": "h" if request["templateId"] == "generic-pwr" else "s",
        }
    except Exception as error:
        return {**_failure(error, "openfoam.field-inventory-failed"), "regions": []}


def _mesh_sources(shard: Path, region: str, time: float) -> list[Path]:
    sources = []
    remaining = list(_MESH_FILES)
    folders = sorted(
        (
            (value, item)
            for item in shard.iterdir()
            if (value := _time(item.name)) is not None and value <= time and _owned_directory(item)
        ),
        reverse=True,
    )
    folders.extend((0.0, shard / folder) for folder in ("0", "constant"))
    for _, folder in folders:
        if not _owned_directory(folder):
            continue
        directory = _region_path(folder, region)
        mesh = directory / "polyMesh"
        if not _owned_directory(directory) or not _owned_directory(mesh):
            continue
        for name in remaining.copy():
            file = _field_path(mesh, name)
            if file is not None:
                sources.append(file)
                remaining.remove(name)
        if not remaining:
            break
    return sources


def _fingerprint(case: Path, sources: list[Path]) -> str:
    digest = hashlib.sha256(str(case).encode())
    for file in sorted(sources):
        stat = file.stat()
        digest.update(
            f"{file.relative_to(case).as_posix()}\0{stat.st_size}\0{stat.st_mtime_ns}\n".encode()
        )
    return digest.hexdigest()[:24]


def _valid_cached_volume(artifact: Path) -> bool:
    if (
        not artifact.is_file()
        or artifact.is_symlink()
        or not 0 < artifact.stat().st_size <= _MAX_VTK_BYTES
    ):
        return False
    with artifact.open("rb") as handle:
        lines = handle.read(256).splitlines()
    return (
        len(lines) > 4
        and lines[0].startswith(b"# vtk DataFile Version")
        and lines[2:4] == [b"ASCII", b"DATASET UNSTRUCTURED_GRID"]
    )


@contextmanager
def _reader_marker(case: Path, read_only: bool):
    if not read_only:
        with tempfile.NamedTemporaryFile(dir=case, suffix=".foam", delete_on_close=False) as marker:
            marker.close()
            yield Path(marker.name)
        return
    for marker in case.glob("*.foam"):
        if marker.is_file() and not marker.is_symlink():
            yield marker
            return
    with tempfile.TemporaryDirectory(prefix="nuke-foam-reader-") as workspace:
        root = Path(workspace)
        for entry in case.iterdir():
            if _owned_directory(entry):
                (root / entry.name).symlink_to(entry, target_is_directory=True)
        marker = root / "case.foam"
        marker.touch()
        yield marker


def read_case_blocks(
    case: Path,
    shards: list[Path],
    time: float,
    patches: tuple[str, ...],
    arrays: tuple[str, ...],
    *,
    cell_zones: bool = False,
    read_only: bool = False,
    double_precision: bool = False,
) -> Any:
    """Open an exact written time with a bounded set of VTK patches and arrays."""
    try:
        import pyvista
    except ImportError as error:
        raise FieldError(
            "openfoam.field-reader-unavailable",
            "PyVista could not be loaded from the selected Python environment.",
            "Install PyVista with VTK in that environment to read saved fields.",
        ) from error

    # The VTK OpenFOAM reader requires an on-disk marker at the case root.
    with _reader_marker(case, read_only) as marker:
        if shards[0] != case:
            reader = pyvista.POpenFOAMReader(marker)
            reader.case_type = "decomposed"
        else:
            reader = pyvista.OpenFOAMReader(marker)
        if double_precision and hasattr(reader.reader, "SetUse64BitFloats"):
            reader.reader.SetUse64BitFloats(True)
        if time not in reader.time_values:
            raise ValueError("The field reader could not find the selected time.")
        reader.set_active_time_value(time)
        reader.disable_all_patch_arrays()
        for patch in patches:
            if patch in reader.patch_array_names:
                reader.enable_patch_array(patch)
        reader.disable_all_cell_arrays()
        for field in arrays:
            if field in reader.cell_array_names:
                reader.enable_cell_array(field)
        reader.cell_to_point_creation = False
        if cell_zones:
            for setter in ("SetReadZones", "SetCopyDataToCellZones"):
                enable = getattr(reader.reader, setter, None)
                if enable is not None:
                    enable(True)
        return reader.read()


def cell_values(grid: Any, field: Field) -> Any:
    """Reject absent, partial, or nonfinite cell samples."""
    import numpy as np

    values = grid.cell_data.get(field.name)
    shape = (grid.n_cells,) if field.components == 1 else (grid.n_cells, field.components)
    if not grid.n_cells or values is None or values.shape != shape or not np.isfinite(values).all():
        raise ValueError("The field is incomplete or has invalid cell values.")
    return values


def _read_grid_fields(
    case: Path,
    shards: list[Path],
    region: str,
    time: float,
    fields: list[Field],
    read_only: bool = False,
    *,
    double_precision: bool = False,
) -> Any:
    """Open one written region with a bounded set of compatible cell arrays."""
    names = list(dict.fromkeys(field.name for field in fields))
    patch = "internalMesh" if region == "default" else f"/{region}/internalMesh"
    blocks = read_case_blocks(
        case,
        shards,
        time,
        (patch,),
        tuple(names),
        read_only=read_only,
        double_precision=double_precision,
    )
    try:
        grid = (blocks if region == "default" else blocks[region])["internalMesh"]
    except (KeyError, TypeError) as error:
        raise ValueError("The selected region has no readable volume mesh.") from error
    if grid is None:
        raise ValueError("The selected region has no readable volume mesh.")

    for field in fields:
        cell_values(grid, field)
    grid.clear_point_data()
    for name in list(grid.cell_data):
        if name not in names:
            del grid.cell_data[name]
    return grid


def _read_grid(
    case: Path,
    shards: list[Path],
    region: str,
    time: float,
    field: Field,
    read_only: bool = False,
    *,
    double_precision: bool = False,
) -> Any:
    return _read_grid_fields(
        case,
        shards,
        region,
        time,
        [field],
        read_only=read_only,
        double_precision=double_precision,
    )


def _native_internal_field(path: Path, cell_count: int, components: int):
    """Read the solver's internal cell values before VTK rounds them to float32."""
    import numpy as np

    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rb") as handle:
        head = handle.read(_HEADER_BYTES)
        uniform = re.search(rb"(?m)^\s*internalField\s+uniform\s+([^;]+);", head)
        if uniform:
            value = np.fromstring(uniform[1].strip(b" \t\r\n()"), sep=" ", dtype=np.float64)
            if len(value) != components:
                raise ValueError("The uniform field does not match its declared components.")
            values = np.tile(value, (cell_count, 1))
        else:
            kind = b"scalar" if components == 1 else b"vector"
            listing = re.search(
                rb"(?m)^\s*internalField\s+nonuniform\s+(?:List<" + kind + rb">\s+)?(\d+)\s*\(",
                head,
            )
            if listing is None or int(listing[1]) != cell_count:
                raise ValueError("The saved field does not match the ordered mesh cells.")
            handle.seek(listing.end())
            if re.search(rb"(?m)^\s*format\s+binary\s*;", head[: listing.start()]):
                arch = re.search(
                    rb'arch\s+"(LSB|MSB);[^"]*scalar=(32|64)"', head[: listing.start()]
                )
                if arch is None:
                    raise ValueError("The binary field does not declare its scalar layout.")
                byte_order = "<" if arch[1] == b"LSB" else ">"
                size = int(arch[2]) // 8
                count = cell_count * components
                if count * size > _MAX_VTK_BYTES:
                    raise ValueError("The native field exceeds the frame size limit.")
                payload = handle.read(count * size)
                if handle.read(128).lstrip()[:1] != b")":
                    raise ValueError("The binary field list is incomplete.")
                values = np.frombuffer(payload, dtype=f"{byte_order}f{size}", count=count).astype(
                    np.float64
                )
            else:
                payload, delimiter, _ = handle.read(_MAX_VTK_BYTES + 1).partition(b";")
                if not delimiter or not payload.rstrip().endswith(b")"):
                    raise ValueError("The ASCII field list is incomplete.")
                values = np.fromstring(
                    payload.replace(b"(", b" ").replace(b")", b" "), sep=" ", dtype=np.float64
                )
    values = values.reshape((cell_count,) if components == 1 else (cell_count, components))
    if not np.isfinite(values).all():
        raise ValueError("The native field contains invalid cell values.")
    return values


def _read_native_grid(shards, region, time, field, inputs):
    import numpy as np

    grids = []
    for shard, file in zip(shards, inputs, strict=True):
        # A serial reader on each shard keeps cells in the corresponding field-list order.
        grid = _read_grid(
            shard, [shard], region, time, field, read_only=True, double_precision=True
        )
        values = _native_internal_field(file, grid.n_cells, field.components)
        if not np.allclose(values, cell_values(grid, field), rtol=1e-6, atol=1e-44):
            raise ValueError(
                "The native field and the displayed mesh cell order could not be verified."
            )
        grid.cell_data[field.name] = values
        grids.append(grid)
    return grids[0].merge(grids[1:], merge_points=True) if len(grids) > 1 else grids[0]


def export_run_field(request: dict[str, Any]) -> dict[str, Any]:
    """Write a cacheable ASCII VTK volume with the selected cell field."""
    try:
        case = Path(request["caseDirectory"]).resolve(strict=True)
        region, time_id, name = (request.get(key) for key in ("region", "timeId", "name"))
        template = request["templateId"]
        time = 0.0 if template == "external" and time_id == "0" else _time(time_id)
        shards = _shards(case, request.get("processes"))
        field = (
            discover_field(shards[0], region, time_id, name)
            if template in GENERIC_CASES and time is not None
            else field_definition(template, region, name)
        )
        if field is None or time is None:
            raise FieldError(
                "openfoam.invalid-field-selection",
                "Select a listed region, written time, and field.",
            )
        sources = _field_sources(shards, region, time_id, field)
        if not sources:
            raise FieldError(
                "openfoam.field-unavailable",
                f"{field.label} is unavailable or incomplete at {time_id} s.",
                "Select another field or written time.",
            )
        sources.extend(file for shard in shards for file in _mesh_sources(shard, region, time))
        fingerprint = _fingerprint(case, sources)
        directory = Path(request.get("fieldOutputDirectory") or (case.parent / "fields"))
        directory.mkdir(exist_ok=True)
        if not _owned_directory(directory):
            raise ValueError("The field output directory must be owned by the saved run.")
        artifact = directory / f"vtk1-{region}-{time_id}-{field.name}-{fingerprint}.vtk"
        if _valid_cached_volume(artifact):
            return {"success": True, "artifact": str(artifact), "findings": []}
        grid = (
            _read_grid(case, shards, region, time, field, read_only=True)
            if template == "external"
            else _read_grid(case, shards, region, time, field)
        )
        _write_volume(grid, artifact, case, sources, fingerprint)
        return {"success": True, "artifact": str(artifact), "findings": []}
    except Exception as error:
        return _failure(error, "openfoam.field-export-failed")


def _save_precise_volume(grid, file):
    from vtkmodules.vtkIOLegacy import vtkUnstructuredGridWriter

    writer = vtkUnstructuredGridWriter()
    precision = getattr(writer, "SetPrecision", None)
    if precision is None:
        raise ValueError("VTK cannot write an ASCII volume at full precision.")
    writer.SetFileName(str(file))
    writer.SetFileTypeToASCII()
    writer.SetInputData(grid)
    # Seventeen significant digits round-trip IEEE double values.
    precision(17)
    if not writer.Write() or writer.GetErrorCode():
        raise ValueError("The saved field could not be written at full precision.")


def _write_volume(
    grid, artifact: Path, case: Path, sources: list[Path], fingerprint: str, *, precise=False
):
    with tempfile.TemporaryDirectory(prefix=".field-", dir=artifact.parent) as staging:
        temporary = Path(staging) / artifact.name
        if precise:
            _save_precise_volume(grid, temporary)
        else:
            grid.save(temporary, binary=False)
        if temporary.stat().st_size > _MAX_VTK_BYTES:
            raise ValueError("The field export exceeds the native viewer's 256 MiB limit.")
        if fingerprint != _fingerprint(case, sources):
            raise ValueError("The saved field changed during export. Try opening it again.")
        temporary.replace(artifact)


def _prune_frames(directory: Path, current: Path) -> None:
    # Keep the active frame and recently used exports inside a per-attempt budget.
    entries = []
    for artifact in directory.glob("frame-*.vtk"):
        try:
            info = artifact.lstat()
        except FileNotFoundError:
            continue
        if artifact != current and not artifact.is_symlink() and artifact.is_file():
            entries.append((info.st_mtime_ns, artifact, info.st_size))
    total = current.stat().st_size
    for index, (_, artifact, size) in enumerate(sorted(entries, reverse=True), start=1):
        if index >= 16 or total + size > 2 * _MAX_VTK_BYTES:
            artifact.unlink(missing_ok=True)
        else:
            total += size


def _merge_frame_regions(grids):
    # Separate vertices keep both faces of a regional interface visible.
    return grids[0].merge(grids[1:], merge_points=False) if len(grids) > 1 else grids[0]


def _ordered_mesh_id(artifact: Path, points: list[Path]) -> str | None:
    """Hash native point coordinates and the ordered exported mesh topology."""
    digest = hashlib.sha256()
    for file in points:
        opener = gzip.open if file.suffix == ".gz" else open
        with opener(file, "rb") as handle:
            digest.update(hashlib.file_digest(handle, "sha256").digest())
    sections = set()
    with artifact.open("rb") as handle:
        for line in iter(lambda: handle.readline(65536), b""):
            if not line.endswith(b"\n") or line.startswith(b"POINT_DATA "):
                return None
            if line.startswith(b"CELL_DATA "):
                return digest.hexdigest() if len(sections) == 3 else None
            for name in (b"POINTS", b"CELLS", b"CELL_TYPES"):
                if line.startswith(name + b" "):
                    sections.add(name)
            if sections:
                digest.update(line)
    return None


def export_run_frame(request: dict[str, Any]) -> dict[str, Any]:
    """Render one compatible cell quantity across selected regions of a written frame."""
    try:
        case = Path(request["caseDirectory"]).resolve(strict=True)
        template = request["templateId"]
        if template == "external":
            raise ValueError("Select an owned saved attempt for run playback.")
        regions = request.get("regions")
        time_id = request.get("timeId")
        name = request.get("name")
        time = _time(time_id)
        if (
            time is None
            or not isinstance(name, str)
            or not _SAFE_FIELD.fullmatch(name)
            or not isinstance(regions, list)
            or not 1 <= len(regions) <= 32
            or not all(
                isinstance(region, str) and _SAFE_FIELD.fullmatch(region) for region in regions
            )
            or len(set(regions)) != len(regions)
        ):
            raise ValueError("Select a written time, cell field, and up to 32 listed regions.")
        shards = _shards(case, request.get("processes"))
        for shard in shards:
            matching = [folder for value, folder in written_times(shard) if value == time]
            if matching != [time_id]:
                raise ValueError(
                    f"The reader cannot resolve the exact written time {time_id} in every processor."
                )
        selected = []
        sources = []
        points = []
        for region in sorted(regions):
            field = (
                discover_field(shards[0], region, time_id, name)
                if template in GENERIC_CASES
                else field_definition(template, region, name)
            )
            if (
                field is None
                or field.components != request.get("components")
                or list(field.dimensions) != request.get("dimensions")
                or not (inputs := _field_sources(shards, region, time_id, field))
            ):
                raise ValueError(f"{name} is unavailable or has changed in {region} at {time_id}.")
            for shard in shards:
                mesh = _mesh_sources(shard, region, time)
                if len(mesh) != len(_MESH_FILES):
                    raise ValueError(f"The saved mesh is incomplete in {region} at {time_id}.")
                points.append(next(file for file in mesh if file.name in ("points", "points.gz")))
                sources.extend(mesh)
            sources.extend(inputs)
            selected.append((region, field, inputs))
        directory = case.parent / "frames"
        directory.mkdir(exist_ok=True)
        if not _owned_directory(directory):
            raise ValueError("The frame cache must be owned by the saved run.")
        fingerprint = _fingerprint(case, sources)
        precise = True
        artifact = directory / f"frame-native-{fingerprint}.vtk"
        fallback = directory / f"frame-display-{fingerprint}.vtk"
        if _valid_cached_volume(artifact):
            artifact.touch()
        elif _valid_cached_volume(fallback):
            artifact, precise = fallback, False
            artifact.touch()
        else:
            try:
                grids = [
                    _read_native_grid(shards, region, time, field, inputs)
                    for region, field, inputs in selected
                ]
                _write_volume(
                    _merge_frame_regions(grids), artifact, case, sources, fingerprint, precise=True
                )
            except (OSError, EOFError, RuntimeError, ValueError):
                artifact, precise = fallback, False
                grids = [
                    _read_grid(case, shards, region, time, field, read_only=True)
                    for region, field, _ in selected
                ]
                _write_volume(_merge_frame_regions(grids), artifact, case, sources, fingerprint)
        ordered_mesh_id = _ordered_mesh_id(artifact, points) if precise else None
        _prune_frames(directory, artifact)
        return {
            "success": True,
            "artifact": str(artifact),
            "orderedMeshId": ordered_mesh_id,
            "findings": [],
        }
    except Exception as error:
        return _failure(error, "openfoam.frame-export-failed")

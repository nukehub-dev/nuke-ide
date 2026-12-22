#!/usr/bin/env python3
"""Geometry service for nuke-cad.

Executes a user-authored build123d/CadQuery script or imports an existing STEP
file, normalizes the resulting object to an OCP B-rep, and emits canonical
artifacts:

    <stem>.step              canonical STEP export
    <stem>.tess.json         per-solid/per-face triangle stream for the viewport
    <stem>.h5m               DAGMC export with imprint/merge and named groups
    <stem>.msh / .e / .inp   FEM volume mesh (gmsh native, ExodusII, CalculiX)
    <stem>.mesh.report.json  mesh quality report

Progress and diagnostics are emitted on stderr. One final JSON object is
printed on stdout (stdout-JSON protocol used across NukeIDE backends).

Script convention
-----------------
For script sources, the file must define a top-level variable named ``model``
that holds the canonical geometry object. Supported types:

* ``build123d.Part``, ``build123d.Compound`` (primary)
* ``cadquery.Workplane``, ``cadquery.Assembly`` (compat)
* ``OCP.TopoDS.TopoDS_Shape`` (escape hatch)

Scripts execute in an isolated child process (timeout enforced, stdout/stderr
captured); the normalized shape is handed back as a BREP file. A ``sys.exit``
or crash in the user script is reported as a normal error result.
"""

import argparse
import contextlib
import hashlib
import json
import math
import signal
import sys
import traceback
from pathlib import Path
from typing import Any

# Ensure sibling modules are importable when run as a script.
_SCRIPT_DIR = Path(__file__).parent.resolve()
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

# Exchange-file reader for imported bodies (STEP/IGES/BREP inspection and the
# feature builder's `import` execution). Pure stdlib at import time; OCP is
# deferred inside its reader functions.
import exchange_reader  # noqa: E402
from ocp_compat import (  # noqa: E402
    brep_bnd_lib_add,
    brep_tool_triangulation,
    brep_tools_read,
    brep_tools_write,
    ensure_topo_ds_static_aliases,
    interface_static_set_cval,
    topods_face,
    topods_solid,
)
from region_manifest import (  # noqa: E402
    ManifestValidationError,
    RegionManifest,
    document_material_volumes,
)

# Document builder modules are optional; they guard their own build123d imports.
try:
    import feature_builder  # noqa: E402

    HAS_FEATURE_BUILDER = True
except Exception:
    feature_builder = None  # type: ignore
    HAS_FEATURE_BUILDER = False

try:
    import sketch_builder  # noqa: E402

    HAS_SKETCH_BUILDER = True
except Exception:
    sketch_builder = None  # type: ignore
    HAS_SKETCH_BUILDER = False

try:
    import curve_builder  # noqa: E402

    HAS_CURVE_BUILDER = True
except Exception:
    curve_builder = None  # type: ignore
    HAS_CURVE_BUILDER = False

# Result-cache sidecar: pure stdlib, always importable. The zip path is
# composed from the caller-provided cache dir + document stem; a missing dir
# disables caching for that build.
try:
    import doc_cache  # noqa: E402

    HAS_DOC_CACHE = True
except Exception:
    doc_cache = None  # type: ignore
    HAS_DOC_CACHE = False

# DAGMC export is optional; failure is reported but does not break STEP/tessellation.
try:
    import dagmc_export

    HAS_DAGMC_EXPORT = True
except Exception:
    dagmc_export = None  # type: ignore
    HAS_DAGMC_EXPORT = False

# Meshing export is optional; failure is reported but does not break STEP/tessellation.
try:
    import mesh_service

    HAS_MESH_SERVICE = True
except Exception:
    mesh_service = None  # type: ignore
    HAS_MESH_SERVICE = False

# Reference resolver is optional; tessellation fingerprints are omitted without OCP.
try:
    import reference_resolver

    HAS_REFERENCE_RESOLVER = True
except Exception:
    reference_resolver = None  # type: ignore
    HAS_REFERENCE_RESOLVER = False

# Assembly builder is optional; it guards its own heavy imports.
try:
    import assembly_builder

    HAS_ASSEMBLY_BUILDER = True
except Exception:
    assembly_builder = None  # type: ignore
    HAS_ASSEMBLY_BUILDER = False

# Drawing service is optional; it guards its own OCP/ezdxf imports.
try:
    import drawing_service

    HAS_DRAWING_SERVICE = True
except Exception:
    drawing_service = None  # type: ignore
    HAS_DRAWING_SERVICE = False


RESULT_MARKER = "__NUKE_RESULT__"


def _print_progress(message: str) -> None:
    """Emit a progress line on stderr."""
    print(message, file=sys.stderr, flush=True)


def _emit_result(result: dict[str, Any]) -> None:
    """Emit the stdout-JSON result line with the protocol marker."""
    print(f"{RESULT_MARKER}{json.dumps(result)}")
    sys.stdout.flush()


def _solids_in_explorer_order(shape: object) -> list[object]:
    """Return all TopoDS_Solid instances nested in ``shape`` in explorer order."""
    from OCP.TopAbs import TopAbs_SOLID
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopoDS import TopoDS

    solids: list[object] = []
    exp = TopExp_Explorer(shape, TopAbs_SOLID)
    while exp.More():
        solids.append(topods_solid(TopoDS, exp.Current()))
        exp.Next()
    return solids


def _solid_indices_of(
    sub_shape: object, final_solids: list[object], partner: bool = False
) -> list[int]:
    """Return the 1-based indices of ``sub_shape``'s solids within ``final_solids``.

    By default solids match on ``IsSame`` (same TShape and Location). With
    ``partner=True`` they match on TShape identity only (``IsPartner``), which
    is needed when the final shape relocated the solids (CadQuery assemblies).
    """
    indices: list[int] = []
    for solid in _solids_in_explorer_order(sub_shape):
        for i, final in enumerate(final_solids):
            if solid.IsPartner(final) if partner else solid.IsSame(final):
                indices.append(i + 1)
                break
    return indices


def _extract_build123d_selectors(result: object) -> dict[str, list[int]]:
    """Map build123d labels to 1-based solid indices of the final shape.

    Walks the Part/Compound children tree; every node with a non-empty
    ``label`` contributes the solids it contains. Labels are only preserved
    when the model keeps its children (e.g. ``Compound(children=[...])``);
    wrapping shapes in a plain ``Compound([...])`` list discards them inside
    build123d itself.
    """
    final_solids = _solids_in_explorer_order(result.wrapped)
    selector_map: dict[str, list[int]] = {}

    def _visit(node: object) -> None:
        label = getattr(node, "label", None)
        if isinstance(label, str) and label:
            indices = _solid_indices_of(node.wrapped, final_solids)
            if indices:
                existing = selector_map.setdefault(label, [])
                for idx in indices:
                    if idx not in existing:
                        existing.append(idx)
                        existing.sort()
        for child in getattr(node, "children", None) or []:
            _visit(child)

    _visit(result)
    return selector_map


def _is_autogenerated_cq_name(name: str) -> bool:
    """Return True for the UUID names CadQuery assigns to unnamed parts."""
    import uuid

    try:
        uuid.UUID(name)
    except ValueError:
        return False
    return True


def _extract_cadquery_selectors(
    assembly: object, final_solids: list[object]
) -> dict[str, list[int]]:
    """Map CadQuery Assembly part names to 1-based solid indices of the final shape.

    Walks the assembly tree (nested assemblies included); every node with a
    user-assigned ``name`` contributes the solids its ``obj`` contains (names
    CadQuery auto-generates for unnamed parts are skipped). CadQuery's
    ``Assembly.toCompound()`` applies each part's ``Location``, so the final
    solids share TShapes with the parts but not Locations — matching is by
    TShape identity (``IsPartner``). Duplicate names merge their indices.
    """
    selector_map: dict[str, list[int]] = {}

    def _visit(node: object) -> None:
        name = getattr(node, "name", None)
        if isinstance(name, str) and name and not _is_autogenerated_cq_name(name):
            indices: list[int] = []
            for shape in getattr(node, "shapes", None) or []:
                wrapped = getattr(shape, "wrapped", None)
                if wrapped is not None:
                    indices.extend(_solid_indices_of(wrapped, final_solids, partner=True))
            if indices:
                existing = selector_map.setdefault(name, [])
                for idx in indices:
                    if idx not in existing:
                        existing.append(idx)
                        existing.sort()
        for child in getattr(node, "children", None) or []:
            _visit(child)

    _visit(assembly)
    return selector_map


def _extract_shape(result: object) -> tuple[object | None, dict[str, list[int]]]:
    """Normalize a build123d/CadQuery/OCP result to ``(topods_shape, selector_map)``.

    The selector map associates user-assigned labels/part names with the
    1-based solid indices that carry them (build123d ``label`` on Part/Compound
    children, CadQuery Assembly child names). Type errors for recognized but
    unsupported model types are raised to the caller, not swallowed.
    """
    selector_map: dict[str, list[int]] = {}

    # OCP escape hatch.
    try:
        from OCP.TopoDS import TopoDS_Shape

        if isinstance(result, TopoDS_Shape):
            return result, selector_map
    except ImportError:
        pass

    # build123d Part / Compound (Part subclasses Compound in build123d).
    try:
        import build123d as bd
    except ImportError:
        bd = None  # type: ignore

    if bd is not None and isinstance(result, bd.Shape):
        if isinstance(result, (bd.Part, bd.Compound)):
            selector_map = _extract_build123d_selectors(result)
            return result.wrapped, selector_map
        raise TypeError(
            f"Unsupported build123d model type {type(result).__name__}. "
            "Define the model as a Part or Compound of solids."
        )

    # CadQuery Workplane / Assembly.
    try:
        import cadquery as cq
    except ImportError:
        cq = None  # type: ignore

    if cq is not None:
        workplane = getattr(cq, "Workplane", None)
        assembly_type = getattr(cq, "Assembly", None)
        if workplane is not None and isinstance(result, workplane):
            vals = [v for v in result.vals() if isinstance(v, cq.Shape)]
            if not vals:
                raise TypeError(
                    "CadQuery Workplane model holds no shapes. "
                    "Define the model as a Workplane containing solids."
                )
            shape = vals[0] if len(vals) == 1 else cq.Compound.makeCompound(vals)
            return shape.wrapped, selector_map
        if assembly_type is not None and isinstance(result, assembly_type):
            compound = result.toCompound()
            selector_map = _extract_cadquery_selectors(
                result, _solids_in_explorer_order(compound.wrapped)
            )
            return compound.wrapped, selector_map

    return None, selector_map


def _execute_script_child(script_path: str, out_dir: str) -> dict:
    """Child-process entry point: execute the user script and dump the model.

    Runs the script with ``runpy``, normalizes ``model`` to an OCP shape,
    writes it as BREP to ``out_dir``, and returns the stdout-JSON payload
    (shape + selector map). Always returns a dict so the parent never sees a
    bare process death for ordinary script failures (including ``sys.exit``).
    """
    import runpy

    # Re-attach the TopoDS <X>_s downcast aliases removed in OCP 7.9 so user
    # scripts doing ``from build123d import *`` work on both OCP flavors.
    # No-op on OCP 7.8 and when OCP is absent (the script will fail anyway).
    ensure_topo_ds_static_aliases()

    script_file = Path(script_path).resolve()
    try:
        namespace = runpy.run_path(str(script_file), run_name="__nuke_cad_model__")
    except SystemExit as exc:
        return {
            "success": False,
            "error": f"Script called sys.exit({exc.code}) during execution",
            "traceback": traceback.format_exc(),
        }
    except Exception as exc:
        return {
            "success": False,
            "error": f"Script execution failed: {exc}",
            "traceback": traceback.format_exc(),
        }

    if "model" not in namespace:
        return {
            "success": False,
            "error": (
                "Script did not define a top-level 'model' variable. "
                "Assign your build123d Part/Compound or CadQuery Workplane to 'model'."
            ),
        }

    try:
        shape, selector_map = _extract_shape(namespace["model"])
    except TypeError as exc:
        return {"success": False, "error": str(exc), "traceback": traceback.format_exc()}
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to normalize 'model': {exc}",
            "traceback": traceback.format_exc(),
        }

    if shape is None:
        return {
            "success": False,
            "error": (
                "Could not extract an OCP B-rep from 'model'. "
                "Supported types: build123d Part/Compound, CadQuery Workplane, OCP TopoDS_Shape."
            ),
        }

    brep_path = Path(out_dir) / "model.brep"
    try:
        from OCP.BRepTools import BRepTools

        if not brep_tools_write(BRepTools, shape, str(brep_path)):
            return {"success": False, "error": f"Failed to write BREP handoff: {brep_path}"}
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to serialize model shape: {exc}",
            "traceback": traceback.format_exc(),
        }

    return {"success": True, "brepPath": str(brep_path), "selectorMap": selector_map}


DEFAULT_SCRIPT_TIMEOUT = 120.0


def _format_process_termination(returncode: int | None) -> str:
    """Describe a child exit, naming signals and likely OOM kills."""
    if returncode is None:
        return "terminated without an exit code"
    if returncode < 0:
        signal_number = -returncode
        try:
            signal_name = signal.Signals(signal_number).name
        except ValueError:
            signal_name = str(signal_number)
        oom_hint = " (possibly out of memory / OOM)" if signal_name == "SIGKILL" else ""
        return f"was killed by signal {signal_name}{oom_hint}"
    return f"exited with code {returncode}"


def _execute_script_isolated(
    script_file: Path, timeout: float = DEFAULT_SCRIPT_TIMEOUT
) -> tuple[object | None, dict[str, list[int]], dict | None]:
    """Execute a user script in a child process with a timeout.

    Returns ``(shape, selector_map, error)``; ``error`` is a stdout-JSON
    result dict on failure, else None. The child writes the normalized shape
    as BREP (lossless, unlike a STEP round-trip) plus the selector map.
    """
    import subprocess
    import tempfile

    with tempfile.TemporaryDirectory(prefix="nuke_cad_exec_") as tmpdir:
        cmd = [
            sys.executable,
            str(Path(__file__).resolve()),
            "--exec-script",
            str(script_file),
            "--exec-dir",
            tmpdir,
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            return (
                None,
                {},
                {
                    "success": False,
                    "error": f"Script execution timed out after {timeout:g} seconds",
                    "scriptPath": str(script_file),
                },
            )

        # Forward child progress/diagnostics to our stderr.
        if proc.stderr:
            sys.stderr.write(proc.stderr)
            sys.stderr.flush()

        # The protocol payload is the last marked JSON line on stdout; the user
        # script may have printed arbitrary output before it.
        payload: dict | None = None
        for line in reversed(proc.stdout.splitlines()):
            line = line.strip()
            if not line.startswith(RESULT_MARKER):
                continue
            try:
                candidate = json.loads(line[len(RESULT_MARKER) :])
            except json.JSONDecodeError:
                continue
            if isinstance(candidate, dict) and "success" in candidate:
                payload = candidate
                break

        if payload is None:
            tail = (proc.stderr or "").strip().splitlines()[-5:]
            detail = "\n".join(tail) if tail else "no output"
            return (
                None,
                {},
                {
                    "success": False,
                    "error": (
                        f"Script process {_format_process_termination(proc.returncode)} "
                        f"without a result:\n{detail}"
                    ),
                    "scriptPath": str(script_file),
                },
            )

        if not payload.get("success"):
            payload.setdefault("scriptPath", str(script_file))
            return None, {}, payload

        # Read the BREP handoff back into this process.
        try:
            from OCP.BRep import BRep_Builder
            from OCP.BRepTools import BRepTools
            from OCP.TopoDS import TopoDS_Shape

            shape = TopoDS_Shape()
            builder = BRep_Builder()
            if not brep_tools_read(BRepTools, shape, builder, payload["brepPath"]):
                raise RuntimeError(f"BREP reader failed for {payload['brepPath']}")
        except Exception as exc:
            return (
                None,
                {},
                {
                    "success": False,
                    "error": f"Failed to read script result shape: {exc}",
                    "traceback": traceback.format_exc(),
                    "scriptPath": str(script_file),
                },
            )

        selector_map = payload.get("selectorMap") or {}
        return shape, selector_map, None


def _label_color(label: str) -> tuple[float, float, float]:
    """Return a deterministic, human-readable RGB triple for a solid label.

    Stable across processes (md5, not ``hash``) with channels clamped to
    [0.25, 0.95] so faces stay visible on both dark and light viewports.
    """
    import hashlib

    digest = hashlib.md5(label.encode("utf-8")).digest()
    return tuple(0.25 + (byte / 255.0) * 0.70 for byte in digest[:3])


def _solid_names_from_selector_map(
    selector_map: dict[str, list[int]], solid_count: int
) -> list[str | None]:
    """Invert ``selector_map`` to per-solid (0-based) STEP product names.

    The first selector in sorted order wins when several selectors cover the
    same solid, so the mapping is deterministic. Uncovered solids get None.
    """
    names: list[str | None] = [None] * solid_count
    for selector in sorted(selector_map):
        for index in selector_map[selector] or []:
            if isinstance(index, int) and 1 <= index <= solid_count and names[index - 1] is None:
                names[index - 1] = selector
    return names


def _write_step_ocaf(
    shape: object,
    step_path: Path,
    solid_names: list[str | None] | None,
    face_colors: list[tuple[float, float, float] | None] | None,
) -> None:
    """Write ``shape`` to STEP with per-solid product names and face colors.

    FreeCAD ExportOCAF2 pattern adapted to the OCP API already in use: one
    free product label per explorer-order solid (``merge=false`` — solids are
    never fused), each carrying its label as the STEP product name plus a
    surface color. Raises on failure so the caller can fall back to the plain
    writer.
    """
    from OCP.Quantity import Quantity_Color, Quantity_TOC_RGB
    from OCP.STEPCAFControl import STEPCAFControl_Writer
    from OCP.TCollection import TCollection_ExtendedString
    from OCP.TDataStd import TDataStd_Name
    from OCP.TDocStd import TDocStd_Document
    from OCP.XCAFDoc import XCAFDoc_ColorType, XCAFDoc_DocumentTool

    solids = _solids_in_explorer_order(shape)
    if not solids:
        raise RuntimeError("OCAF STEP export found no solids")

    doc = TDocStd_Document(TCollection_ExtendedString("nuke-cad"))
    shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    color_tool = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
    for i, solid in enumerate(solids):
        label = shape_tool.NewShape()
        shape_tool.SetShape(label, solid)
        name = solid_names[i] if solid_names is not None and i < len(solid_names) else None
        color: tuple[float, float, float] | None = None
        if face_colors is not None and i < len(face_colors):
            color = face_colors[i]
        if name:
            TDataStd_Name.Set_s(label, TCollection_ExtendedString(str(name)))
            if color is None:
                color = _label_color(str(name))
        if color is not None:
            quantity = Quantity_Color(
                float(color[0]), float(color[1]), float(color[2]), Quantity_TOC_RGB
            )
            color_tool.SetColor(label, quantity, XCAFDoc_ColorType.XCAFDoc_ColorSurf)

    writer = STEPCAFControl_Writer()
    writer.SetNameMode(True)
    writer.SetColorMode(True)
    if not writer.Transfer(doc):
        raise RuntimeError("OCAF STEP transfer failed")

    from OCP.IFSelect import IFSelect_RetDone

    if writer.Write(str(step_path)) != IFSelect_RetDone:
        raise RuntimeError(f"OCAF STEP writer failed for {step_path}")


def _write_step(
    shape: object,
    step_path: Path,
    solid_names: list[str | None] | None = None,
    face_colors: list[tuple[float, float, float] | None] | None = None,
) -> str | None:
    """Write ``shape`` to a STEP file using OCP.

    With per-solid ``solid_names``/``face_colors`` the OCAF writer is used so
    labels survive as STEP product names (plus face colors); without them the
    legacy ``STEPControl`` writer runs verbatim. Returns a warning string when
    the OCAF path fell back to the legacy writer (names dropped), else None.
    """
    wants_fidelity = bool(solid_names and any(solid_names)) or bool(
        face_colors and any(face_colors)
    )
    if wants_fidelity:
        try:
            _write_step_ocaf(shape, step_path, solid_names, face_colors)
            return None
        except Exception as exc:
            _print_progress(f"OCAF STEP export failed ({exc}); falling back to plain writer")

    from OCP.Interface import Interface_Static
    from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer

    writer = STEPControl_Writer()
    interface_static_set_cval(Interface_Static, "write.step.schema", "AP214IS")
    writer.Transfer(shape, STEPControl_AsIs)
    status = writer.Write(str(step_path))
    if status != 1:
        raise RuntimeError(f"STEP writer returned status {status}")
    if wants_fidelity:
        return "STEP product names were dropped (plain STEP writer fallback)"
    return None


def _read_step(step_path: Path) -> object:
    """Read a STEP file into an OCP ``TopoDS_Shape``."""
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.STEPControl import STEPControl_Reader

    reader = STEPControl_Reader()
    status = reader.ReadFile(str(step_path))
    if status != IFSelect_RetDone:
        raise RuntimeError(f"STEP reader returned status {status} for {step_path}")
    reader.TransferRoots()
    shape = reader.OneShape()
    if shape is None:
        raise RuntimeError(f"No shape transferred from {step_path}")
    return shape


def _read_step_names(step_path: Path, solid_count: int) -> dict[int, str]:
    """Best-effort per-solid STEP product names keyed by 1-based solid index.

    Delegates to :func:`exchange_reader.read_product_names` (the shared OCAF
    free-product walk). Returns {} whenever OCAF is unavailable, the file
    carries no names, or the label/solid counts do not line up. Never raises.
    """
    return exchange_reader.read_product_names(step_path, "step", solid_count)


# ---------------------------------------------------------------------------
# Import length units (STEP-unit import scaling)
#
# Detection mechanism (verified against the OCP 7.8 bindings in the dev env):
# STEP ``STEPControl_Reader.FileUnits`` reports the file's length-unit names
# after ``ReadFile`` (before transfer). SI units come back in lowercase
# British spelling (``millimetre``/``centimetre``/``metre``); conversion-based
# units (inch/foot/...) come back verbatim (``INCH``) — but only when the
# declaring complex entity carries dimensional exponents
# (``NAMED_UNIT(#dims)``); the ``NAMED_UNIT(*)`` shorthand yields an empty
# name and no OCCT-side scaling, so such files read as unitless here.
# OCCT's ``TransferRoots`` auto-scales recognized file units to millimetres,
# which the scaling path suppresses via ``SetSystemLengthUnit`` so the exact
# file-to-target factor is applied once, by us, in ``_scale_shape_uniform``.
# IGES has no OCP unit API, so the global-section units flag/name (IGES spec
# params 14/15, 0-based 13/14) is parsed from the file text. The flag-first
# lookup mirrors OCCT's own read scaling exactly (verified for every units
# flag and flag-3 "see name" files: recognized units arrive in millimetres),
# so the import recovers raw file numbers before the shared scaling step.
# BREP carries no unit metadata.
# ---------------------------------------------------------------------------


# The pure unit tables/parsers live in ``exchange_reader`` (shared with the
# imported-body reader) and stay aliased here so existing callers keep working.
_MM_PER_LENGTH_UNIT = exchange_reader.MM_PER_LENGTH_UNIT
_LENGTH_UNIT_ALIASES = exchange_reader.LENGTH_UNIT_ALIASES
_IGES_UNITS_FLAG_MM = exchange_reader.IGES_UNITS_FLAG_MM
_canonical_length_unit = exchange_reader.canonical_length_unit
_mm_per_length_unit = exchange_reader.mm_per_length_unit
_split_iges_global_params = exchange_reader.split_iges_global_params
_normalize_target_units = exchange_reader.normalize_target_units
_resolve_import_unit_scale = exchange_reader.resolve_import_unit_scale
_scale_shape_uniform = exchange_reader.scale_shape_uniform
_read_step_raw = exchange_reader.read_step_raw


def _ocp_step_length_names(step_path: Path) -> list[str] | None:
    """Return the STEP file's length-unit names via OCP ``FileUnits``.

    Returns None when OCP is unavailable or the file does not parse. Isolated
    from :func:`_detect_step_file_unit` so tests can inject canned names.
    """
    return exchange_reader.ocp_step_length_names(step_path)


def _detect_step_file_unit(step_path: Path) -> tuple[str | None, float | None]:
    """Detect a STEP file's length unit.

    Returns ``(canonical_name, mm_per_unit)``; ``(None, None)`` when the file
    is unitless, declares an unrecognized unit, or OCP is unavailable.
    Mixed-unit files are pathological: the first non-blank length name wins.
    """
    return exchange_reader.detect_step_unit_from_names(_ocp_step_length_names(step_path))


def _split_iges_global_params(section: str) -> list[str]:
    """Split an IGES global section into top-level params (see ``exchange_reader``)."""
    return exchange_reader.split_iges_global_params(section)


def _detect_iges_file_unit(iges_path: Path) -> tuple[str | None, float | None]:
    """Detect an IGES file's length unit from its global section.

    Delegates to :func:`exchange_reader.detect_iges_file_unit` (same parser and
    flag-first lookup as the pre-shared-helper implementation).
    """
    return exchange_reader.detect_iges_file_unit(iges_path)


def _detect_brep_file_unit(_brep_path: Path) -> tuple[str | None, float | None]:
    """BREP carries no length-unit metadata; always ``(None, None)``."""
    return exchange_reader.detect_brep_file_unit(_brep_path)


def _normalize_target_units(target_units: str | None) -> str | None:
    """Canonicalize a target document unit; None stays None (see ``exchange_reader``)."""
    return exchange_reader.normalize_target_units(target_units)


def _resolve_import_unit_scale(
    file_unit: str | None, file_mm: float | None, target_units: str | None
) -> tuple[str | None, float, bool]:
    """Resolve the effective target unit, exact scale factor, and adopt flag.

    Legacy adopt/scale/passthrough policy shared with ``exchange_reader``.
    """
    return exchange_reader.resolve_import_unit_scale(file_unit, file_mm, target_units)


def _scale_shape_uniform(shape: object, factor: float) -> object:
    """Return ``shape`` scaled uniformly about the origin.

    A factor of exactly 1.0 returns the shape unchanged (no B-rep rewrite).
    """
    return exchange_reader.scale_shape_uniform(shape, factor)


def _read_step_raw(step_path: Path, system_unit_mm: float) -> object:
    """Read a STEP file preserving raw file numbers (see ``exchange_reader``)."""
    return exchange_reader.read_step_raw(step_path, system_unit_mm)


def _apply_import_units(
    shape: object,
    file_unit: str | None,
    file_mm: float | None,
    target_units: str | None,
    kind: str,
) -> tuple[object, dict[str, object]]:
    """Scale an imported shape into the target units.

    Returns ``(shape, unit_fields)`` where ``unit_fields`` carries
    ``fileUnit``/``targetUnits``/``unitScaleFactor``/``unitsMessage`` for the
    import result.
    """
    target = _normalize_target_units(target_units)
    effective, scale, adopted = _resolve_import_unit_scale(file_unit, file_mm, target)
    if scale != 1.0:
        shape = _scale_shape_uniform(shape, scale)
    if adopted:
        message: str | None = (
            f"{kind} file unit '{file_unit}' adopted for the new document (no scaling)"
        )
    elif scale != 1.0:
        message = (
            f"{kind} file unit '{file_unit}' converted "
            f"to document units '{effective}' (scale ×{scale:g})"
        )
    elif target is not None and file_unit is None:
        message = f"{kind} file unit unknown; kept native numbers (no scaling to '{target}')"
    elif target is not None:
        message = f"{kind} file already in document units '{effective}' (no scaling)"
    else:
        message = None
    return shape, {
        "fileUnit": file_unit,
        "targetUnits": effective,
        "unitScaleFactor": scale,
        "unitsMessage": message,
    }


# ---------------------------------------------------------------------------
# CAD exchange: IGES / BREP / glTF / STL
#
# Read-write coverage with the OCP available in the dev env (OCP 7.8.1.2):
# IGES (IGESControl + IGESCAFControl, same OCAF name/color pattern as STEP),
# BREP (lossless native round-trip via BRepTools), glTF write
# (RWGltf_CafWriter over an XCAF document with precomputed triangulation),
# STL export (StlAPI_Writer over the tessellation route's BRepMesh settings).
# Partial-landing rule: whatever the binding lacks raises/returns a clear
# "not supported with this OCP build" error covered by error-path tests,
# never a silent fallback.
# Follow-up (not composed here): OBJ/PLY — this OCP exposes no OCP.RWObj /
# OCP.RWPly modules, so there is no trivially composable writer path.
# ---------------------------------------------------------------------------


def _unsupported_ocp_error(capability: str, exc: ImportError) -> str:
    """Format the partial-landing error for a missing OCP binding."""
    return f"{capability} is not supported with this OCP build ({exc})"


def _write_iges_ocaf(
    shape: object,
    iges_path: Path,
    solid_names: list[str | None] | None,
    face_colors: list[tuple[float, float, float] | None] | None,
) -> None:
    """Write ``shape`` to IGES with per-solid names and face colors.

    Same OCAF stack pattern as :func:`_write_step_ocaf`: one free product
    label per explorer-order solid (never fused), each carrying its label as
    the product name plus a surface color. Raises on failure so the caller
    can fall back to the plain writer.
    """
    try:
        from OCP.IGESCAFControl import IGESCAFControl_Writer
        from OCP.Quantity import Quantity_Color, Quantity_TOC_RGB
        from OCP.TCollection import TCollection_ExtendedString
        from OCP.TDataStd import TDataStd_Name
        from OCP.TDocStd import TDocStd_Document
        from OCP.XCAFDoc import XCAFDoc_ColorType, XCAFDoc_DocumentTool
    except ImportError as exc:
        raise RuntimeError(_unsupported_ocp_error("IGES export", exc))

    solids = _solids_in_explorer_order(shape)
    if not solids:
        raise RuntimeError("OCAF IGES export found no solids")

    doc = TDocStd_Document(TCollection_ExtendedString("nuke-cad"))
    shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    color_tool = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
    for i, solid in enumerate(solids):
        label = shape_tool.NewShape()
        shape_tool.SetShape(label, solid)
        name = solid_names[i] if solid_names is not None and i < len(solid_names) else None
        color: tuple[float, float, float] | None = None
        if face_colors is not None and i < len(face_colors):
            color = face_colors[i]
        if name:
            TDataStd_Name.Set_s(label, TCollection_ExtendedString(str(name)))
            if color is None:
                color = _label_color(str(name))
        if color is not None:
            quantity = Quantity_Color(
                float(color[0]), float(color[1]), float(color[2]), Quantity_TOC_RGB
            )
            color_tool.SetColor(label, quantity, XCAFDoc_ColorType.XCAFDoc_ColorSurf)

    writer = IGESCAFControl_Writer()
    writer.SetNameMode(True)
    writer.SetColorMode(True)
    if not writer.Transfer(doc):
        raise RuntimeError("OCAF IGES transfer failed")
    if not writer.Write(str(iges_path)):
        raise RuntimeError(f"OCAF IGES writer failed for {iges_path}")


def _write_iges(
    shape: object,
    iges_path: Path,
    solid_names: list[str | None] | None = None,
    face_colors: list[tuple[float, float, float] | None] | None = None,
) -> str | None:
    """Write ``shape`` to an IGES file using OCP.

    With per-solid ``solid_names``/``face_colors`` the OCAF writer is used so
    labels survive as product names (plus face colors); without them the
    legacy ``IGESControl`` writer runs verbatim. Returns a warning string when
    the OCAF path fell back to the legacy writer (names dropped), else None.
    """
    wants_fidelity = bool(solid_names and any(solid_names)) or bool(
        face_colors and any(face_colors)
    )
    if wants_fidelity:
        try:
            _write_iges_ocaf(shape, iges_path, solid_names, face_colors)
            return None
        except Exception as exc:
            _print_progress(f"OCAF IGES export failed ({exc}); falling back to plain writer")

    try:
        from OCP.IGESControl import IGESControl_Writer
    except ImportError as exc:
        raise RuntimeError(_unsupported_ocp_error("IGES export", exc))

    writer = IGESControl_Writer()
    if not writer.AddShape(shape):
        raise RuntimeError(f"IGES writer rejected the shape for {iges_path}")
    if not writer.Write(str(iges_path)):
        raise RuntimeError(f"IGES writer failed for {iges_path}")
    if wants_fidelity:
        return "IGES product names were dropped (plain IGES writer fallback)"
    return None


def _sew_faces_to_solids(shape: object) -> object:
    """Sew loose IGES faces into closed shells and rebuild solids from them.

    IGES is a surface format: readers deliver unsewn faces, so the exchange
    pipeline (which works per-solid) would see an empty model. Sewing plus
    one ``BRepBuilderAPI_MakeSolid`` per shell restores the solids without
    any boolean fuse. Returns a compound of the rebuilt solids, or the sewed
    shape unchanged when no closed shell is found (open sheets stay faces).
    """
    try:
        from OCP.BRep import BRep_Builder
        from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeSolid, BRepBuilderAPI_Sewing
        from OCP.TopAbs import TopAbs_SHELL
        from OCP.TopExp import TopExp_Explorer
        from OCP.TopoDS import TopoDS, TopoDS_Compound
    except ImportError as exc:
        raise RuntimeError(_unsupported_ocp_error("IGES import", exc))

    sewing = BRepBuilderAPI_Sewing()
    sewing.Add(shape)
    sewing.Perform()
    sewed = sewing.SewedShape()

    shell_downcast = getattr(TopoDS, "Shell_s", None) or TopoDS.Shell
    compound = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(compound)
    made = 0
    exp = TopExp_Explorer(sewed, TopAbs_SHELL)
    while exp.More():
        maker = BRepBuilderAPI_MakeSolid()
        maker.Add(shell_downcast(exp.Current()))
        if maker.IsDone():
            solid = maker.Solid()
            if not solid.IsNull():
                builder.Add(compound, solid)
                made += 1
        exp.Next()
    return compound if made > 0 else sewed


def _read_iges(iges_path: Path) -> object:
    """Read an IGES file into an OCP ``TopoDS_Shape``."""
    try:
        from OCP.IFSelect import IFSelect_RetDone
        from OCP.IGESControl import IGESControl_Reader
    except ImportError as exc:
        raise RuntimeError(_unsupported_ocp_error("IGES import", exc))

    reader = IGESControl_Reader()
    status = reader.ReadFile(str(iges_path))
    if status != IFSelect_RetDone:
        raise RuntimeError(f"IGES reader returned status {status} for {iges_path}")
    reader.TransferRoots()
    shape = reader.OneShape()
    if shape is None:
        raise RuntimeError(f"No shape transferred from {iges_path}")
    if not _solids_in_explorer_order(shape):
        shape = _sew_faces_to_solids(shape)
    return shape


def _xcaf_free_shape_names(doc_main: object, solid_count: int) -> dict[int, str]:
    """Map free product labels of an XCAF document onto explorer-order solids.

    Thin alias of :func:`exchange_reader.xcaf_free_shape_names` for callers
    that still import the private geometry-service helper.
    """
    return exchange_reader.xcaf_free_shape_names(doc_main, solid_count)


def _read_iges_names(iges_path: Path, solid_count: int) -> dict[int, str]:
    """Best-effort per-solid IGES product names keyed by 1-based solid index.

    Delegates to :func:`exchange_reader.read_product_names` (the shared OCAF
    free-product walk). Never raises; counts that do not line up return {}.
    """
    return exchange_reader.read_product_names(iges_path, "iges", solid_count)


def import_iges_file(
    iges_path: str,
    output_dir: str | None = None,
    tolerance: float = 0.001,
    export_dagmc: bool = False,
    add_graveyard: bool = True,
    export_mesh: bool = False,
    mesh_engine: str = "gmsh",
    mesh_size: float | None = None,
    mesh_min_size: float | None = None,
    mesh_max_size: float | None = None,
    mesh_order: int = 1,
    length_scale: float = 1.0,
    merge: bool = False,
    expand_compound: bool = True,
    one_object_per_solid: bool = True,
    target_units: str | None = None,
) -> dict:
    """Import an existing IGES file and write canonical artifacts.

    Same contract as :func:`import_step_file`: ``merge`` is False by default
    (imported solids are never fused), compounds are always expanded, and the
    pipeline always yields one object per solid for DAGMC. IGES product names
    written by :func:`_write_iges` are restored into the returned
    ``selectorMap`` (best-effort; missing names simply stay absent).

    Length units come from the IGES global-section units flag/name. OCCT
    normalizes recognized IGES units to millimetres on read; the import
    recovers raw file numbers first, so ``target_units`` (``None`` = unset)
    scales exactly like :func:`import_step_file` (adopt/scale/legacy).

    IGES imports skip DAGMC/mesh export by default (opt in explicitly).
    Returns the stdout-JSON result dict.
    """
    if not expand_compound or not one_object_per_solid:
        raise ValueError(
            "nuke-cad IGES import always expands compounds to one object per solid "
            "(required by the DAGMC pipeline); expand_compound=False / "
            "one_object_per_solid=False are not supported"
        )
    target_units = _normalize_target_units(target_units)
    iges_file = Path(iges_path).resolve()
    if not iges_file.exists():
        return {"success": False, "error": f"IGES file not found: {iges_path}"}

    if output_dir is None:
        output_dir = iges_file.parent
    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    _print_progress(f"Reading IGES: {iges_file}")
    try:
        shape = _read_iges(iges_file)
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to read IGES file: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(iges_file),
        }

    try:
        file_unit, file_mm = _detect_iges_file_unit(iges_file)
        if file_mm is not None and file_mm != 1.0:
            # OCCT normalizes recognized IGES units to millimetres on read
            # (verified for every units flag and flag-3 names); recover raw
            # file numbers so the shared file-to-target scaling applies once.
            shape = _scale_shape_uniform(shape, 1.0 / file_mm)
        shape, unit_fields = _apply_import_units(shape, file_unit, file_mm, target_units, "IGES")
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to apply IGES length units: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(iges_file),
        }

    warnings: list[str] = []
    if merge:
        try:
            shape = _fuse_solids(shape)
        except Exception as exc:
            warnings.append(f"IGES merge requested but the fuse failed; kept unfused solids: {exc}")

    selector_map: dict[str, list[int]] = {}
    try:
        solid_count = len(_solids_in_explorer_order(shape))
        for index, name in _read_iges_names(iges_file, solid_count).items():
            selector_map.setdefault(name, [])
            if index not in selector_map[name]:
                selector_map[name].append(index)
                selector_map[name].sort()
    except Exception:
        selector_map = {}

    result = _process_shape(
        shape,
        iges_file,
        out_dir,
        iges_file.stem,
        tolerance=tolerance,
        export_dagmc=export_dagmc,
        add_graveyard=add_graveyard,
        export_mesh=export_mesh,
        mesh_engine=mesh_engine,
        mesh_size=mesh_size,
        mesh_min_size=mesh_min_size,
        mesh_max_size=mesh_max_size,
        mesh_order=mesh_order,
        selector_map=selector_map,
        manifest=None,
        length_scale=length_scale,
    )
    result.update(unit_fields)
    if warnings:
        result["warnings"] = (result.get("warnings") or []) + warnings
    return result


def _write_brep(shape: object, brep_path: Path) -> None:
    """Write ``shape`` to a native BREP file (lossless round-trip)."""
    try:
        from OCP.BRepTools import BRepTools
    except ImportError as exc:
        raise RuntimeError(_unsupported_ocp_error("BREP export", exc))
    if not brep_tools_write(BRepTools, shape, str(brep_path)):
        raise RuntimeError(f"BREP writer failed for {brep_path}")


def _read_brep(brep_path: Path) -> object:
    """Read a native BREP file into an OCP ``TopoDS_Shape``."""
    try:
        from OCP.BRep import BRep_Builder
        from OCP.BRepTools import BRepTools
        from OCP.TopoDS import TopoDS_Shape
    except ImportError as exc:
        raise RuntimeError(_unsupported_ocp_error("BREP import", exc))
    shape = TopoDS_Shape()
    builder = BRep_Builder()
    if not brep_tools_read(BRepTools, shape, builder, str(brep_path)):
        raise RuntimeError(f"BREP reader failed for {brep_path}")
    return shape


def import_brep_file(
    brep_path: str,
    output_dir: str | None = None,
    tolerance: float = 0.001,
    export_dagmc: bool = False,
    add_graveyard: bool = True,
    export_mesh: bool = False,
    mesh_engine: str = "gmsh",
    mesh_size: float | None = None,
    mesh_min_size: float | None = None,
    mesh_max_size: float | None = None,
    mesh_order: int = 1,
    length_scale: float = 1.0,
    merge: bool = False,
    expand_compound: bool = True,
    one_object_per_solid: bool = True,
    target_units: str | None = None,
) -> dict:
    """Import an existing BREP file and write canonical artifacts.

    Same contract as :func:`import_step_file` except names: the native BREP
    format carries no product names, so the returned ``selectorMap`` is always
    empty. ``merge`` is False by default; compounds are always expanded to one
    object per solid for DAGMC. BREP imports skip DAGMC/mesh export by default
    (opt in explicitly). Returns the stdout-JSON result dict.

    BREP carries no length-unit metadata, so geometry is never scaled:
    ``target_units`` is accepted (and validated) for call-site uniformity and
    reported in the result, but native numbers are always kept as-is.
    """
    if not expand_compound or not one_object_per_solid:
        raise ValueError(
            "nuke-cad BREP import always expands compounds to one object per solid "
            "(required by the DAGMC pipeline); expand_compound=False / "
            "one_object_per_solid=False are not supported"
        )
    target_units = _normalize_target_units(target_units)
    brep_file = Path(brep_path).resolve()
    if not brep_file.exists():
        return {"success": False, "error": f"BREP file not found: {brep_path}"}

    if output_dir is None:
        output_dir = brep_file.parent
    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    _print_progress(f"Reading BREP: {brep_file}")
    try:
        shape = _read_brep(brep_file)
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to read BREP file: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(brep_file),
        }

    try:
        file_unit, file_mm = _detect_brep_file_unit(brep_file)
        shape, unit_fields = _apply_import_units(shape, file_unit, file_mm, target_units, "BREP")
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to apply BREP length units: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(brep_file),
        }

    warnings: list[str] = []
    if merge:
        try:
            shape = _fuse_solids(shape)
        except Exception as exc:
            warnings.append(f"BREP merge requested but the fuse failed; kept unfused solids: {exc}")

    result = _process_shape(
        shape,
        brep_file,
        out_dir,
        brep_file.stem,
        tolerance=tolerance,
        export_dagmc=export_dagmc,
        add_graveyard=add_graveyard,
        export_mesh=export_mesh,
        mesh_engine=mesh_engine,
        mesh_size=mesh_size,
        mesh_min_size=mesh_min_size,
        mesh_max_size=mesh_max_size,
        mesh_order=mesh_order,
        selector_map={},
        manifest=None,
        length_scale=length_scale,
    )
    result.update(unit_fields)
    if warnings:
        result["warnings"] = (result.get("warnings") or []) + warnings
    return result


def _write_gltf(
    shape: object,
    gltf_path: Path,
    solid_names: list[str | None] | None = None,
    face_colors: list[tuple[float, float, float] | None] | None = None,
    tolerance: float = 0.001,
    binary: bool | None = None,
) -> None:
    """Write ``shape`` to glTF (.gltf JSON or .glb binary) using OCP.

    glTF is a mesh+color exchange format: the shape is tessellated with the
    same ``BRepMesh_IncrementalMesh`` settings as :func:`_tessellate_shape`
    (no new mesher), then written from an XCAF document carrying one labeled,
    optionally named and surface-colored product per explorer-order solid.
    ``binary`` defaults to True for a ``.glb`` suffix, False otherwise.
    """
    try:
        from OCP.BRepMesh import BRepMesh_IncrementalMesh
        from OCP.Message import Message_ProgressRange
        from OCP.Quantity import Quantity_Color, Quantity_TOC_RGB
        from OCP.RWGltf import RWGltf_CafWriter
        from OCP.TCollection import TCollection_AsciiString, TCollection_ExtendedString
        from OCP.TColStd import TColStd_IndexedDataMapOfStringString
        from OCP.TDataStd import TDataStd_Name
        from OCP.TDocStd import TDocStd_Document
        from OCP.XCAFDoc import XCAFDoc_ColorType, XCAFDoc_DocumentTool
    except ImportError as exc:
        raise RuntimeError(_unsupported_ocp_error("glTF export", exc))
    if not hasattr(RWGltf_CafWriter, "Perform"):
        raise RuntimeError(_unsupported_ocp_error("glTF export", ImportError("RWGltf_CafWriter")))

    if binary is None:
        binary = gltf_path.suffix.lower() == ".glb"

    solids = _solids_in_explorer_order(shape)
    if not solids:
        raise RuntimeError("glTF export found no solids")

    # Triangulation data must be precomputed within the shapes.
    BRepMesh_IncrementalMesh(shape, tolerance, False, 0.5, True)

    doc = TDocStd_Document(TCollection_ExtendedString("nuke-cad"))
    shape_tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    color_tool = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
    for i, solid in enumerate(solids):
        label = shape_tool.NewShape()
        shape_tool.SetShape(label, solid)
        name = solid_names[i] if solid_names is not None and i < len(solid_names) else None
        color: tuple[float, float, float] | None = None
        if face_colors is not None and i < len(face_colors):
            color = face_colors[i]
        if name:
            TDataStd_Name.Set_s(label, TCollection_ExtendedString(str(name)))
            if color is None:
                color = _label_color(str(name))
        if color is not None:
            quantity = Quantity_Color(
                float(color[0]), float(color[1]), float(color[2]), Quantity_TOC_RGB
            )
            color_tool.SetColor(label, quantity, XCAFDoc_ColorType.XCAFDoc_ColorSurf)

    writer = RWGltf_CafWriter(TCollection_AsciiString(str(gltf_path)), bool(binary))
    if not writer.Perform(doc, TColStd_IndexedDataMapOfStringString(), Message_ProgressRange()):
        raise RuntimeError(f"glTF writer failed for {gltf_path}")


def _read_gltf(gltf_path: Path) -> object:
    """Read a glTF file into an OCP ``TopoDS_Shape``.

    Always raises today (partial-landing rule): the shipped OCP's
    ``RWGltf_CafReader`` exposes no document read API, so glTF is write-only
    here. The error states that plainly instead of failing silently.
    """
    try:
        from OCP.RWGltf import RWGltf_CafReader
    except ImportError as exc:
        raise RuntimeError(_unsupported_ocp_error("glTF import", exc))
    readable = any(
        hasattr(RWGltf_CafReader, name)
        for name in ("ReadFile", "ReadStream", "Perform", "Transfer", "Document")
    )
    if not readable:
        raise RuntimeError(
            "glTF import is not supported with this OCP build "
            "(RWGltf_CafReader exposes no document read API)"
        )
    raise RuntimeError(
        "glTF import is not supported with this OCP build "
        "(no reader implementation for the available RWGltf API)"
    )


def import_gltf_file(
    gltf_path: str,
    output_dir: str | None = None,
    tolerance: float = 0.001,
) -> dict:
    """Import an existing glTF file and write canonical artifacts.

    Always returns a structured not-supported error today (see
    :func:`_read_gltf`); the entry point exists so callers and error-path
    tests share one contract once an OCP reader API lands.
    """
    gltf_file = Path(gltf_path).resolve()
    if not gltf_file.exists():
        return {"success": False, "error": f"glTF file not found: {gltf_path}"}

    if output_dir is None:
        output_dir = gltf_file.parent
    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    _print_progress(f"Reading glTF: {gltf_file}")
    try:
        shape = _read_gltf(gltf_file)
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to read glTF file: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(gltf_file),
        }

    return _process_shape(
        shape,
        gltf_file,
        out_dir,
        gltf_file.stem,
        tolerance=tolerance,
        export_dagmc=False,
        export_mesh=False,
        selector_map={},
        manifest=None,
    )


def _require_stl_modules() -> tuple:
    """Import the STL writer binding pair or raise the not-supported error."""
    try:
        from OCP.BRepMesh import BRepMesh_IncrementalMesh
        from OCP.StlAPI import StlAPI_Writer
    except ImportError as exc:
        raise RuntimeError(_unsupported_ocp_error("STL export", exc))
    return BRepMesh_IncrementalMesh, StlAPI_Writer


def _write_stl(
    shape: object,
    stl_path: Path,
    tolerance: float = 0.001,
    binary: bool = True,
) -> None:
    """Write ``shape`` facets to an STL file using OCP.

    Exact-facet export through the existing tessellation route: the shape is
    meshed with the same ``BRepMesh_IncrementalMesh`` settings as
    :func:`_tessellate_shape` (no new mesher), so the STL facet count matches
    the viewport tessellation triangle count at the same tolerance.
    """
    BRepMesh_IncrementalMesh, StlAPI_Writer = _require_stl_modules()

    BRepMesh_IncrementalMesh(shape, tolerance, False, 0.5, True)
    writer = StlAPI_Writer()
    writer.ASCIIMode = not binary
    if not writer.Write(shape, str(stl_path)):
        raise RuntimeError(f"STL writer failed for {stl_path}")


def export_stl_file(
    source_path: str,
    output_path: str | None = None,
    tolerance: float = 0.001,
    binary: bool = True,
) -> dict:
    """Export the exact facets of a CAD file (STEP/IGES/BREP) to STL.

    The source format is dispatched by file extension; the facets come from
    :func:`_write_stl`, i.e. the tessellation route, not a new mesher.
    Returns the stdout-JSON result dict with ``stlPath`` on success.
    """
    source_file = Path(source_path).resolve()
    if not source_file.exists():
        return {"success": False, "error": f"CAD file not found: {source_path}"}

    stl_path = (
        Path(output_path).resolve() if output_path is not None else source_file.with_suffix(".stl")
    )
    suffix = source_file.suffix.lower()
    if suffix not in (".step", ".stp", ".iges", ".igs", ".brep"):
        return {
            "success": False,
            "error": (
                f"Unsupported exchange extension '{source_file.suffix}': "
                "STL export accepts .step/.stp, .iges/.igs, and .brep"
            ),
            "sourcePath": str(source_file),
        }
    try:
        # Capability probe before any reader so a missing binding reports the
        # not-supported error instead of a misleading reader failure.
        _require_stl_modules()
        if suffix in (".step", ".stp"):
            shape = _read_step(source_file)
        elif suffix in (".iges", ".igs"):
            shape = _read_iges(source_file)
        else:
            shape = _read_brep(source_file)
        _print_progress(f"Writing STL: {stl_path}")
        _write_stl(shape, stl_path, tolerance=tolerance, binary=binary)
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to export STL: {exc}",
            "traceback": traceback.format_exc(),
            "sourcePath": str(source_file),
        }
    return {"success": True, "sourcePath": str(source_file), "stlPath": str(stl_path)}


def _fuse_solids(shape: object) -> object:
    """Fuse every explorer-order solid of ``shape`` into one (``merge=true``).

    Raises on failure; callers fall back to the unfused shape with a warning.
    """
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Fuse

    solids = _solids_in_explorer_order(shape)
    if len(solids) < 2:
        return shape
    fused: object = solids[0]
    for other in solids[1:]:
        operation = BRepAlgoAPI_Fuse(fused, other)
        operation.Build()
        if not operation.IsDone():
            raise RuntimeError("BRepAlgoAPI_Fuse failed")
        fused = operation.Shape()
    return fused


def _solid_topological_vertices(solid: object) -> list[float]:
    """Return the solid's unique topological vertices as a flat ``[x, y, z, ...]`` list.

    Vertices come from an OCCT ``TopTools_IndexedMapOfShape`` over
    ``TopAbs_VERTEX``: the map keys shapes by TShape + Location identity (the
    same equivalence as ``IsSame``, orientation-insensitive), so a vertex
    shared by many edges appears once while coincident but topologically
    distinct vertices (different TShape or Location) stay distinct. Only
    TopoDS vertices are read — tessellation samples along curved edges (for
    example the many points of a circular edge's polyline) never become
    vertices; a full circle contributes only its seam vertex.

    ``BRep_Tool.Pnt`` applies the vertex location, so coordinates land in the
    same world frame as the face ``nodes`` emitted by
    :func:`_tessellate_shape`. The list order is the map's insertion order
    (deterministic for a given shape); the 1-based position in the list is the
    per-solid vertex id. Non-finite coordinates are dropped.
    """
    from OCP.BRep import BRep_Tool
    from OCP.TopAbs import TopAbs_VERTEX
    from OCP.TopExp import TopExp
    from OCP.TopoDS import TopoDS
    from OCP.TopTools import TopTools_IndexedMapOfShape

    vertex_map = TopTools_IndexedMapOfShape()
    map_shapes = getattr(TopExp, "MapShapes_s", None) or TopExp.MapShapes
    map_shapes(solid, TopAbs_VERTEX, vertex_map)
    vertex_cast = getattr(TopoDS, "Vertex_s", None) or TopoDS.Vertex
    brep_pnt = getattr(BRep_Tool, "Pnt_s", None) or BRep_Tool.Pnt

    flat: list[float] = []
    for index in range(1, vertex_map.Extent() + 1):
        vertex = vertex_cast(vertex_map.FindKey(index))
        pnt = brep_pnt(vertex)
        x, y, z = float(pnt.X()), float(pnt.Y()), float(pnt.Z())
        if math.isfinite(x) and math.isfinite(y) and math.isfinite(z):
            flat.extend((x, y, z))
    return flat


def _tessellate_shape(
    shape: object, tolerance: float, body_ids: list[str] | None = None
) -> list[dict]:
    """Tessellate ``shape`` and return per-solid face and edge buffers.

    Triangles are emitted outward-wound: faces the shell stores
    ``TopAbs_REVERSED`` get their index order flipped (node order, face order,
    fingerprints, hashes, and edges are untouched).

    Each face entry includes a geometric ``fingerprint`` (surface type, area,
    centroid, normal/axis/radius) when OCP is available. Each edge entry
    carries a polyline approximation and an edge fingerprint for viewport
    edge picking.

    Each solid entry also carries ``vertices``: the solid's unique
    topological vertices as a flat ``[x, y, z, ...]`` list in the same frame
    as the face nodes (see :func:`_solid_topological_vertices`). The field is
    optional for consumers — older payloads omit it.

    When ``body_ids`` is provided (document builds), each solid entry also
    carries the ``bodyId`` of the body that produced it, enabling viewport
    picking to bind face/edge picks to the owning body's current tip feature.
    """
    from OCP.BRep import BRep_Tool
    from OCP.BRepAdaptor import BRepAdaptor_Curve
    from OCP.BRepMesh import BRepMesh_IncrementalMesh
    from OCP.GCPnts import GCPnts_QuasiUniformDeflection
    from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_REVERSED, TopAbs_SOLID
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopoDS import TopoDS

    _print_progress(f"Tessellating with tolerance {tolerance}")
    BRepMesh_IncrementalMesh(shape, tolerance, False, 0.5, True)

    solids: list[dict] = []
    solid_id = 1
    solid_exp = TopExp_Explorer(shape, TopAbs_SOLID)
    while solid_exp.More():
        solid = topods_solid(TopoDS, solid_exp.Current())
        body_id = (
            body_ids[solid_id - 1]
            if body_ids is not None and solid_id - 1 < len(body_ids)
            else None
        )

        faces: list[dict] = []
        face_id = 1
        face_exp = TopExp_Explorer(solid, TopAbs_FACE)
        while face_exp.More():
            face = topods_face(TopoDS, face_exp.Current())
            loc = face.Location()
            tri = brep_tool_triangulation(BRep_Tool, face, loc)
            if tri is None or tri.NbTriangles() == 0:
                face_id += 1
                face_exp.Next()
                continue

            trsf = loc.Transformation()
            nodes: list[list[float]] = []
            for i in range(1, tri.NbNodes() + 1):
                pnt = tri.Node(i)
                pnt.Transform(trsf)
                nodes.append([pnt.X(), pnt.Y(), pnt.Z()])

            # OCCT triangulations follow the face's natural surface orientation,
            # so a shell-reversed face would otherwise emit inward-wound triangles.
            reversed_face = face.Orientation() == TopAbs_REVERSED
            triangles: list[list[int]] = []
            for i in range(1, tri.NbTriangles() + 1):
                t = tri.Triangle(i)
                a, b, c = t.Value(1) - 1, t.Value(2) - 1, t.Value(3) - 1
                triangles.append([a, c, b] if reversed_face else [a, b, c])

            face_entry: dict[str, Any] = {
                "faceId": face_id,
                "nodes": nodes,
                "triangles": triangles,
                "hash": hash(face.TShape().__hash__()),
            }
            if HAS_REFERENCE_RESOLVER and reference_resolver is not None:
                fp = reference_resolver._extract_face_fingerprint(face)
                if fp is not None:
                    face_entry["fingerprint"] = _face_fingerprint_to_json(fp)

            faces.append(face_entry)
            face_id += 1
            face_exp.Next()

        edges: list[dict] = []
        edge_id = 1
        edge_exp = TopExp_Explorer(solid, TopAbs_EDGE)
        while edge_exp.More():
            edge = TopoDS.Edge_s(edge_exp.Current())
            curve = BRepAdaptor_Curve(edge)
            try:
                qf = GCPnts_QuasiUniformDeflection(curve, tolerance)
            except Exception:
                edge_exp.Next()
                continue
            if not qf.IsDone() or qf.NbPoints() < 2:
                edge_exp.Next()
                continue
            points: list[list[float]] = []
            for i in range(1, qf.NbPoints() + 1):
                pnt = qf.Value(i)
                points.append([pnt.X(), pnt.Y(), pnt.Z()])
            if len(points) < 2:
                edge_exp.Next()
                continue
            edge_entry: dict[str, Any] = {
                "edgeId": edge_id,
                "points": points,
            }
            if body_id is not None:
                edge_entry["bodyId"] = body_id
            if HAS_REFERENCE_RESOLVER and reference_resolver is not None:
                fp = reference_resolver._extract_edge_fingerprint(edge)
                if fp is not None:
                    edge_entry["fingerprint"] = _edge_fingerprint_to_json(fp)
            edges.append(edge_entry)
            edge_id += 1
            edge_exp.Next()

        solid_entry: dict[str, Any] = {"solidId": solid_id, "faces": faces, "edges": edges}
        if body_id is not None:
            solid_entry["bodyId"] = body_id
        try:
            solid_entry["vertices"] = _solid_topological_vertices(solid)
        except Exception:
            pass
        try:
            solid_entry["properties"] = _solid_properties(solid)
        except Exception:
            pass
        solids.append(solid_entry)
        solid_id += 1
        solid_exp.Next()

    return solids


def _face_fingerprint_to_json(fp: dict[str, Any]) -> dict[str, Any]:
    """Convert a snake_case face fingerprint dict to the TS contract shape."""
    data: dict[str, Any] = {
        "surfaceType": fp["surface_type"],
        "area": fp["area"],
        "center": fp["center"],
    }
    if fp.get("normal") is not None:
        data["normal"] = fp["normal"]
    if fp.get("axis") is not None:
        data["axis"] = fp["axis"]
    if fp.get("radius") is not None:
        data["radius"] = fp["radius"]
    if fp.get("minor_radius") is not None:
        data["minorRadius"] = fp["minor_radius"]
    return data


def _edge_fingerprint_to_json(fp: dict[str, Any]) -> dict[str, Any]:
    """Convert a snake_case edge fingerprint dict to the TS contract shape."""
    data: dict[str, Any] = {
        "curveType": fp["curve_type"],
        "length": fp["length"],
        "start": fp["start"],
        "end": fp["end"],
    }
    if fp.get("center") is not None:
        data["center"] = fp["center"]
    return data


def _bounding_box(shape: object) -> dict[str, list[float]]:
    """Return the axis-aligned bounding box of ``shape`` in model units."""
    from OCP.Bnd import Bnd_Box
    from OCP.BRepBndLib import BRepBndLib

    bbox = Bnd_Box()
    brep_bnd_lib_add(BRepBndLib, shape, bbox)
    xmin, ymin, zmin, xmax, ymax, zmax = bbox.Get()
    return {"min": [xmin, ymin, zmin], "max": [xmax, ymax, zmax]}


def _scale_aware_display_tolerance(
    tolerance: float,
    bounding_box: dict[str, list[float]] | None,
    max_display_triangles: float | None,
) -> float:
    """Relax a viewport tolerance for the actual model scale.

    Mirrors ``computeDisplayTolerance`` in the browser so the first open of a
    large STEP file is bounded even before any prior bounding box is cached.
    The requested tolerance is a floor; export builds never call this.
    """
    if (
        max_display_triangles is None
        or not math.isfinite(max_display_triangles)
        or max_display_triangles <= 0
    ):
        return tolerance
    if bounding_box is None:
        return tolerance
    diagonal = math.sqrt(
        sum((bounding_box["max"][i] - bounding_box["min"][i]) ** 2 for i in range(3))
    )
    if not math.isfinite(diagonal) or diagonal <= 0:
        return tolerance
    heuristic = (diagonal / math.sqrt(max_display_triangles)) * 0.5
    return max(tolerance, heuristic)


def _solid_properties(solid: object) -> dict[str, Any]:
    """Return selection-panel mass properties (volume, area, bbox, center of mass)."""
    from OCP.Bnd import Bnd_Box
    from OCP.BRepBndLib import BRepBndLib
    from OCP.BRepGProp import BRepGProp
    from OCP.GProp import GProp_GProps

    volume_props = GProp_GProps()
    BRepGProp.VolumeProperties_s(solid, volume_props)
    surface_props = GProp_GProps()
    BRepGProp.SurfaceProperties_s(solid, surface_props)

    box = Bnd_Box()
    box.SetGap(0.0)
    brep_bnd_lib_add(BRepBndLib, solid, box)
    xmin, ymin, zmin, xmax, ymax, zmax = box.Get()

    com = volume_props.CentreOfMass()
    return {
        "volume": float(volume_props.Mass()),
        "area": float(surface_props.Mass()),
        "bbox": {
            "min": [float(xmin), float(ymin), float(zmin)],
            "max": [float(xmax), float(ymax), float(zmax)],
        },
        "centerOfMass": [float(com.X()), float(com.Y()), float(com.Z())],
    }


def _load_manifest(script_path: Path) -> tuple[RegionManifest | None, list[str]]:
    """Load and validate the sidecar region manifest if it exists."""
    manifest_path = script_path.with_suffix(".regions.json")
    if not manifest_path.exists():
        return None, []

    warnings: list[str] = []
    try:
        manifest = RegionManifest.from_file(manifest_path)
        return manifest, warnings
    except ManifestValidationError as exc:
        warnings.append(f"Invalid region manifest: {exc}")
        return None, warnings


def _artifact_paths(out_dir: Path, stem: str) -> dict[str, Path]:
    """Return canonical artifact paths for a given output directory and stem."""
    volume_xdmf = out_dir / f"{stem}.xdmf"
    facet_xdmf = out_dir / f"{stem}.facet.xdmf"
    return {
        "step": out_dir / f"{stem}.step",
        "tess": out_dir / f"{stem}.tess.json",
        "h5m": out_dir / f"{stem}.h5m",
        "msh": out_dir / f"{stem}.msh",
        "exodus": out_dir / f"{stem}.e",
        "inp": out_dir / f"{stem}.inp",
        "vtk": out_dir / f"{stem}.vtk",
        "xdmf": volume_xdmf,
        "xdmf_h5": volume_xdmf.with_suffix(".h5"),
        "facet_xdmf": facet_xdmf,
        "facet_xdmf_h5": facet_xdmf.with_suffix(".h5"),
        "mesh_report": out_dir / f"{stem}.mesh.report.json",
    }


def _curve_bounding_box(points: list[list[float]]) -> dict[str, list[float]]:
    """Return the axis-aligned bounding box of a point list."""
    if not points:
        return {"min": [0.0, 0.0, 0.0], "max": [0.0, 0.0, 0.0]}
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    zs = [p[2] for p in points]
    return {"min": [min(xs), min(ys), min(zs)], "max": [max(xs), max(ys), max(zs)]}


def _merge_bounding_boxes(
    a: dict[str, list[float]], b: dict[str, list[float]]
) -> dict[str, list[float]]:
    return {
        "min": [min(a["min"][i], b["min"][i]) for i in range(3)],
        "max": [max(a["max"][i], b["max"][i]) for i in range(3)],
    }


def _curve_tess_entry(curve_id: str, result: dict[str, Any]) -> dict[str, Any]:
    """Build the frontend tessellation entry for a single curve."""
    return {
        "id": curve_id,
        "name": result.get("name", curve_id),
        "points": result["points"],
        "closed": result["closed"],
    }


# ---------------------------------------------------------------------------
# doc-level tessellation cache.
#
# One ``__doc__.tess.json`` blob per sidecar holds the whole document
# tessellation text, keyed by ``doc_cache.compute_tess_doc_hash`` (sorted
# per-feature keys + tolerance + lengthScale). Doc-level — not per-feature —
# because per-feature facet blobs cannot survive boolean reindexing, while a
# doc-level blob skips meshing soundly. The hook engages only for document
# builds with an explicit cache dir; script/STEP/IGES/BREP/glTF paths never
# pass a cache path, and the gmsh DAGMC/mesh path is untouched (it refacets
# from the STEP file itself, never from this blob).
# ---------------------------------------------------------------------------


def _tess_cache_path_for(cache_dir: str | None, stem: str) -> str | None:
    """Resolve the tess sidecar zip from a cache dir + document stem (None = inactive)."""
    if not cache_dir or not HAS_DOC_CACHE or doc_cache is None:
        return None
    try:
        return str(Path(cache_dir) / f"{stem}.nuke-cache.zip")
    except Exception:
        return None


def _size_cap_bytes(size_cap_mb: float | None) -> int | None:
    """MiB sidecar cap → bytes for ``DocCache``; None/non-positive means the backend default."""
    try:
        cap = float(size_cap_mb) if size_cap_mb is not None else None
    except (TypeError, ValueError):
        return None
    if cap is None or not math.isfinite(cap) or cap <= 0:
        return None
    return int(cap * 1024 * 1024)


def _tess_doc_hash_for(
    document: dict[str, Any], tolerance: float, length_scale: float
) -> str | None:
    """Content hash for the doc-level tess blob; None when unhashable (miss path)."""
    if not HAS_DOC_CACHE or doc_cache is None:
        return None
    try:
        return doc_cache.compute_tess_doc_hash(
            document,
            tolerance,
            length_scale,
            ocp_version=doc_cache.current_ocp_version(),
        )
    except Exception:
        return None


#: Chunk size for the streaming hash/compare of the (large) tess stream.
_HASH_CHUNK_BYTES = 1 << 20


def _text_digest(text: str) -> tuple[int, str]:
    """Streaming ``(utf-8 size, sha256)`` of ``text``, chunked to bound memory."""
    digest = hashlib.sha256()
    size = 0
    for start in range(0, len(text), _HASH_CHUNK_BYTES):
        chunk = text[start : start + _HASH_CHUNK_BYTES].encode("utf-8")
        size += len(chunk)
        digest.update(chunk)
    return size, digest.hexdigest()


def _file_digest(path: Path) -> tuple[int, str] | None:
    """Streaming ``(size, sha256)`` of an on-disk file; ``None`` when unreadable.

    Never reads the whole file into memory: the tess stream can be ~100 MB and
    holding it (plus the new text) would double peak RSS for nothing.
    """
    digest = hashlib.sha256()
    size = 0
    try:
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(_HASH_CHUNK_BYTES), b""):
                size += len(chunk)
                digest.update(chunk)
    except OSError:
        return None
    return size, digest.hexdigest()


def _write_text_if_changed(path: Path, text: str) -> bool:
    """Write ``path`` only when its content differs from ``text``.

    Compares a streamed on-disk sha256 + size against the new text first, so a
    no-change rebuild (cache hit, or a deterministic re-mesh to the same text)
    does not rewrite a multi-hundred-MB artifact. Returns True when the file
    was written, False when it was already identical.
    """
    if _file_digest(path) == _text_digest(text):
        return False
    path.write_text(text, encoding="utf-8")
    return True


def _lookup_tess_blob(
    cache_path: str | None,
    doc_hash: str | None,
    tolerance: float,
    length_scale: float,
    size_cap_bytes: int | None = None,
    tess_cache: Any | None = None,
) -> str | None:
    """Return the cached tessellation text on an exact key match, else None.

    Caching inactive (no path/hash, no doc_cache module) is a miss. Never raises.
    ``tess_cache`` is an already-open ``DocCache``/batch handle (the partial
    build's single-load session); it wins over ``cache_path``.
    """
    if not doc_hash or not HAS_DOC_CACHE or doc_cache is None:
        return None
    try:
        if tess_cache is not None:
            return tess_cache.lookup_tess(doc_hash, tolerance, length_scale)
        if not cache_path:
            return None
        if size_cap_bytes is None:
            return doc_cache.DocCache(cache_path).lookup_tess(doc_hash, tolerance, length_scale)
        return doc_cache.DocCache(cache_path, size_cap_bytes=size_cap_bytes).lookup_tess(
            doc_hash, tolerance, length_scale
        )
    except Exception:
        return None


def _store_tess_blob(
    cache_path: str | None,
    doc_hash: str | None,
    tolerance: float,
    length_scale: float,
    tess_text: str,
    size_cap_bytes: int | None = None,
    tess_cache: Any | None = None,
) -> None:
    """Persist the just-written tessellation text; failures warn to stderr, never raise.

    ``tess_cache`` is an already-open ``DocCache``/batch handle; a batch stages
    the blob and writes it with the caller's single commit.
    """
    if not doc_hash or not HAS_DOC_CACHE or doc_cache is None:
        return
    try:
        if tess_cache is not None:
            tess_cache.store_tess(doc_hash, tolerance, length_scale, tess_text)
            return
        if not cache_path:
            return
        if size_cap_bytes is None:
            doc_cache.DocCache(cache_path).store_tess(doc_hash, tolerance, length_scale, tess_text)
        else:
            doc_cache.DocCache(cache_path, size_cap_bytes=size_cap_bytes).store_tess(
                doc_hash, tolerance, length_scale, tess_text
            )
    except Exception as exc:
        _print_progress(f"Tessellation cache store skipped: {exc}")


def _process_shape(
    shape: object | None,
    source_file: Path,
    out_dir: Path,
    stem: str,
    tolerance: float = 0.001,
    max_display_triangles: float | None = None,
    export_dagmc: bool = True,
    add_graveyard: bool = True,
    export_mesh: bool = True,
    export_xdmf: bool = True,
    mesh_engine: str = "gmsh",
    mesh_size: float | None = None,
    mesh_min_size: float | None = None,
    mesh_max_size: float | None = None,
    mesh_order: int = 1,
    selector_map: dict[str, list[int]] | None = None,
    manifest: RegionManifest | None = None,
    length_scale: float = 1.0,
    auto_adjust_tolerance: bool = True,
    body_ids: list[str] | None = None,
    curve_results: dict[str, dict[str, Any]] | None = None,
    tess_cache_path: str | None = None,
    tess_doc_hash: str | None = None,
    tess_size_cap_bytes: int | None = None,
    tess_cache: Any | None = None,
    step_names: list[str | None] | None = None,
    include_exterior_sideset: bool = False,
) -> dict:
    """Tessellate ``shape`` and write canonical artifacts.

    This is the shared backend of both script-based builds and STEP imports.
    Returns the stdout-JSON result dict. When ``shape`` is ``None`` and
    ``curve_results`` is provided, only the curve tessellation is produced.

    Document builds may pass ``tess_cache_path`` (a ``<stem>.nuke-cache.zip``
    sidecar) plus ``tess_doc_hash`` (``doc_cache.compute_tess_doc_hash`` over
    the built document, tolerance, and length scale). On an exact cache hit
    the cached tessellation text is written verbatim to the standard tess
    path and ONLY the ``_tessellate_shape`` meshing call is skipped — STEP,
    manifest, selectorMap, DAGMC, and mesh emission run normally, and the
    result reports ``tessCacheHit: True``. On a miss the shape is meshed
    normally, the fresh text is stored, and ``tessCacheHit`` is ``False``
    (also ``False`` whenever caching is inactive, with byte-identical output
    to a cache-disabled build).

    ``tess_cache`` is an already-open cache handle (the partial build's
    ``DocCache`` batch): it replaces the per-call sidecar open so the tess
    lookup/store shares the build's single load and single commit.

    An identical tess stream is never rewritten: ``tessWriteSkipped`` reports
    True when the on-disk file already held exactly these bytes (length +
    sha256 compare), in both the hit and the fresh branch.

    ``step_names`` overrides the per-solid STEP product names derived from
    ``selector_map`` (assembly builds pass ``<instanceId>:<bodyLabel>`` names
    while keeping ``<instanceId>/<bodyLabel>`` selector keys). ``None`` keeps
    the historical behavior verbatim.
    """
    selector_map = selector_map or {}
    curve_results = curve_results or {}
    paths = _artifact_paths(out_dir, stem)
    has_solids = shape is not None

    result: dict = {
        "success": False,
        "scriptPath": str(source_file),
        "outputDirectory": str(out_dir),
        "stepPath": str(paths["step"]),
        "tessPath": str(paths["tess"]),
        "dagmcPath": str(paths["h5m"]),
        "dagmcSuccess": False,
        "dagmcWarnings": [],
        "dagmcError": None,
        "meshPath": str(paths["msh"]),
        "exodusPath": str(paths["exodus"]),
        "inpPath": str(paths["inp"]),
        "vtkPath": str(paths["vtk"]),
        "xdmfPath": str(paths["xdmf"]),
        "xdmfH5Path": str(paths["xdmf_h5"]),
        "facetXdmfPath": str(paths["facet_xdmf"]),
        "facetXdmfH5Path": str(paths["facet_xdmf_h5"]),
        "meshReportPath": str(paths["mesh_report"]),
        "meshSuccess": False,
        "meshWarnings": [],
        "meshError": None,
        "meshReport": None,
        "warnings": [],
        "selectorMap": selector_map,
        "tessCacheHit": False,
        "tessWriteSkipped": False,
    }

    shape_bbox: dict[str, list[float]] | None = None
    if has_solids and max_display_triangles is not None and not export_dagmc and not export_mesh:
        shape_bbox = _bounding_box(shape)
        tolerance = _scale_aware_display_tolerance(tolerance, shape_bbox, max_display_triangles)

    # ------------------------------------------------------------------
    # 1. Look up the tessellation cache first. A content-hash hit means the
    #    canonical STEP beside it is already current; rewriting a large STEP
    #    on every cache-hit display build is pure disk churn.
    # ------------------------------------------------------------------
    solids: list[dict] = []
    cached_text: str | None = None
    if has_solids:
        cached_text = _lookup_tess_blob(
            tess_cache_path,
            tess_doc_hash,
            tolerance,
            length_scale,
            tess_size_cap_bytes,
            tess_cache=tess_cache,
        )
        if cached_text is not None:
            try:
                parsed = json.loads(cached_text)
                hit_solids = parsed.get("solids") if isinstance(parsed, dict) else None
                if not isinstance(hit_solids, list):
                    raise ValueError("cached tessellation has no solids list")
                solids = hit_solids
            except Exception as exc:
                _print_progress(f"Ignoring cached tessellation ({exc}); re-meshing")
                cached_text = None
                solids = []

    # ------------------------------------------------------------------
    # 2. Write canonical STEP (skip if it would overwrite the input STEP,
    #    if there is no solid geometry, or if a tess cache hit proves the
    #    document and its existing STEP are unchanged).
    # ------------------------------------------------------------------
    if has_solids:
        try:
            step_is_input = paths["step"].resolve() == source_file.resolve()
            step_exists = False
            try:
                step_exists = paths["step"].is_file() and paths["step"].stat().st_size > 0
            except OSError:
                step_exists = False
            step_key_path = paths["step"].with_suffix(paths["step"].suffix + ".key")
            step_key_matches = False
            if tess_doc_hash is not None and step_exists:
                try:
                    step_key_matches = (
                        step_key_path.read_text(encoding="utf-8").strip() == tess_doc_hash
                    )
                except Exception:
                    step_key_matches = False
            solid_names: list[str | None] | None = None
            try:
                solid_total = len(_solids_in_explorer_order(shape))
                if step_names is not None:
                    solid_names = list(step_names)
                else:
                    solid_names = _solid_names_from_selector_map(selector_map, solid_total)
            except Exception:
                solid_names = None
            if step_is_input:
                _print_progress(f"Reusing input STEP: {paths['step']}")
            elif cached_text is not None and step_key_matches:
                _print_progress(f"Reusing unchanged STEP: {paths['step']}")
            else:
                _print_progress(f"Writing STEP: {paths['step']}")
                step_warning = _write_step(shape, paths["step"], solid_names=solid_names)
                if step_warning:
                    result["warnings"].append(step_warning)
                if tess_doc_hash is not None:
                    try:
                        _write_text_if_changed(step_key_path, f"{tess_doc_hash}\n")
                    except Exception as exc:
                        result["warnings"].append(f"STEP key write skipped: {exc}")
            if solid_names and any(solid_names):
                result["stepNames"] = {
                    str(i + 1): name for i, name in enumerate(solid_names) if name
                }
        except Exception as exc:
            result["error"] = str(exc)
            result["traceback"] = traceback.format_exc()
            return result

    # ------------------------------------------------------------------
    # 3. Tessellate and write viewport stream (document builds may reuse
    #    the doc-level tess blob: on a content-hash hit the cached text
    #    is written verbatim and ONLY the meshing call is skipped).
    # ------------------------------------------------------------------
    if cached_text is None and has_solids:
        _print_progress("Tessellating B-rep")
        try:
            solids = _tessellate_shape(shape, tolerance, body_ids=body_ids)
        except Exception as exc:
            result["error"] = f"Tessellation failed: {exc}"
            result["traceback"] = traceback.format_exc()
            return result

    bbox: dict[str, list[float]] | None = shape_bbox
    if has_solids and bbox is None:
        bbox = _bounding_box(shape)
    for _curve_id, curve_result in curve_results.items():
        curve_bbox = _curve_bounding_box(curve_result["points"])
        bbox = curve_bbox if bbox is None else _merge_bounding_boxes(bbox, curve_bbox)
    if bbox is None:
        bbox = {"min": [0.0, 0.0, 0.0], "max": [0.0, 0.0, 0.0]}

    total_triangles = sum(len(face["triangles"]) for solid in solids for face in solid["faces"])
    total_faces = sum(len(solid["faces"]) for solid in solids)

    if cached_text is not None:
        try:
            written = _write_text_if_changed(paths["tess"], cached_text)
        except Exception as exc:
            result["error"] = f"Failed to write tessellation stream: {exc}"
            return result
        result["tessCacheHit"] = True
        result["tessWriteSkipped"] = not written
    else:
        tess_data: dict[str, Any] = {
            "version": 1,
            "tolerance": tolerance,
            "boundingBox": bbox,
            "solids": solids,
        }
        if curve_results:
            tess_data["curves"] = [
                _curve_tess_entry(curve_id, curve_result)
                for curve_id, curve_result in curve_results.items()
            ]
        try:
            tess_text = json.dumps(tess_data)
            written = _write_text_if_changed(paths["tess"], tess_text)
        except Exception as exc:
            result["error"] = f"Failed to write tessellation stream: {exc}"
            return result
        result["tessWriteSkipped"] = not written
        if has_solids:
            # Kept unconditional even when the file was identical: a fresh
            # branch means the sidecar missed this key, so skipping the store
            # would leave the cache permanently cold while the artifact on disk
            # still matches (e.g. sidecar evicted/cleared, tess file kept).
            _store_tess_blob(
                tess_cache_path,
                tess_doc_hash,
                tolerance,
                length_scale,
                tess_text,
                tess_size_cap_bytes,
                tess_cache=tess_cache,
            )

    # ------------------------------------------------------------------
    # 3. Apply region manifest (script builds only; STEP has no selectors).
    # ------------------------------------------------------------------
    if manifest is not None:
        unknown = manifest.unknown_selectors(set(selector_map.keys()))
        if unknown:
            manifest_name = source_file.with_suffix(".regions.json").name
            result["warnings"].append(
                f"Region manifest references unknown selectors: {', '.join(unknown)} "
                f"({manifest_name}; update or remove this sidecar for the current document)"
            )
        result["regionManifest"] = manifest.to_dict()
        result["selectorMap"] = selector_map

    # ------------------------------------------------------------------
    # 4. Export DAGMC .h5m.
    # ------------------------------------------------------------------
    if export_dagmc and has_solids:
        _print_progress(f"Exporting DAGMC: {paths['h5m']}")
        try:
            if HAS_DAGMC_EXPORT and dagmc_export is not None:
                dagmc_result = dagmc_export.convert_to_dagmc(
                    str(paths["step"]),
                    output_path=str(paths["h5m"]),
                    manifest=manifest,
                    selector_map=selector_map,
                    faceting_tolerance=tolerance,
                    length_scale=length_scale,
                    auto_adjust_tolerance=auto_adjust_tolerance,
                    add_graveyard=add_graveyard,
                )
                result["dagmcSuccess"] = dagmc_result.get("success", False)
                result["dagmcWarnings"] = dagmc_result.get("warnings", [])
                result["dagmcError"] = dagmc_result.get("error")
                if dagmc_result.get("warnings"):
                    result["warnings"].extend(dagmc_result["warnings"])
            else:
                result["dagmcError"] = "DAGMC export module is unavailable"
        except Exception as exc:
            result["dagmcError"] = str(exc)
            result["dagmcWarnings"].append(traceback.format_exc())
            result["warnings"].append(f"DAGMC export skipped: {exc}")

    # ------------------------------------------------------------------
    # 5. Export FEM volume mesh.
    # ------------------------------------------------------------------
    if export_mesh and has_solids:
        _print_progress(f"Exporting FEM mesh: {paths['msh']}")
        try:
            if HAS_MESH_SERVICE and mesh_service is not None:
                mesh_result = mesh_service.mesh_step(
                    str(paths["step"]),
                    output_dir=str(out_dir),
                    output_stem=stem,
                    manifest=manifest,
                    selector_map=selector_map,
                    engine=mesh_engine,
                    mesh_size=mesh_size,
                    min_size=mesh_min_size,
                    max_size=mesh_max_size,
                    order=mesh_order,
                    write_xdmf=export_xdmf,
                    include_exterior_sideset=include_exterior_sideset,
                    length_scale=length_scale,
                )
                result["meshSuccess"] = mesh_result.get("success", False)
                result["meshWarnings"] = mesh_result.get("warnings", [])
                result["meshError"] = mesh_result.get("error")
                result["meshReport"] = mesh_result.get("report")
                if mesh_result.get("warnings"):
                    result["warnings"].extend(mesh_result["warnings"])
            else:
                result["meshError"] = "Meshing service module is unavailable"
        except Exception as exc:
            result["meshError"] = str(exc)
            result["meshWarnings"].append(traceback.format_exc())
            result["warnings"].append(f"FEM mesh export skipped: {exc}")

    result.update(
        {
            "success": True,
            "solidCount": len(solids),
            "faceCount": total_faces,
            "triangleCount": total_triangles,
            "boundingBox": bbox,
        }
    )
    _print_progress(f"Done: {len(solids)} solids, {total_faces} faces, {total_triangles} triangles")
    return result


def build_geometry(
    script_path: str,
    output_dir: str | None = None,
    tolerance: float = 0.001,
    export_dagmc: bool = True,
    add_graveyard: bool = True,
    export_mesh: bool = True,
    export_xdmf: bool = True,
    mesh_engine: str = "gmsh",
    mesh_size: float | None = None,
    mesh_min_size: float | None = None,
    mesh_max_size: float | None = None,
    mesh_order: int = 1,
    script_timeout: float = DEFAULT_SCRIPT_TIMEOUT,
    length_scale: float = 1.0,
    auto_adjust_tolerance: bool = True,
    include_exterior_sideset: bool = False,
    region_mesh_sizes: dict[str, float] | None = None,
) -> dict:
    """Execute ``script_path`` and write canonical artifacts.

    The user script runs in an isolated child process (timeout enforced,
    stdout/stderr captured); ``sys.exit`` or a crash in the script is reported
    as a normal error result. Returns the stdout-JSON result dict.
    """
    script_file = Path(script_path).resolve()
    if not script_file.exists():
        return {"success": False, "error": f"Script not found: {script_path}"}

    if output_dir is None:
        output_dir = script_file.parent
    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------------
    # 1. Execute the user script in a child process and read back the model.
    # ------------------------------------------------------------------
    _print_progress(f"Executing script: {script_file}")
    shape, selector_map, error = _execute_script_isolated(script_file, timeout=script_timeout)
    if error is not None:
        return error

    # ------------------------------------------------------------------
    # 2. Load manifest and process shape.
    # ------------------------------------------------------------------
    manifest, manifest_warnings = _load_manifest(script_file)
    manifest = _apply_region_mesh_sizes(manifest, region_mesh_sizes, manifest_warnings)
    result = _process_shape(
        shape,
        script_file,
        out_dir,
        script_file.stem,
        tolerance=tolerance,
        export_dagmc=export_dagmc,
        add_graveyard=add_graveyard,
        export_mesh=export_mesh,
        export_xdmf=export_xdmf,
        mesh_engine=mesh_engine,
        mesh_size=mesh_size,
        mesh_min_size=mesh_min_size,
        mesh_max_size=mesh_max_size,
        mesh_order=mesh_order,
        selector_map=selector_map,
        manifest=manifest,
        length_scale=length_scale,
        auto_adjust_tolerance=auto_adjust_tolerance,
        include_exterior_sideset=include_exterior_sideset,
    )
    result["warnings"] = (result.get("warnings") or []) + manifest_warnings
    return result


def import_step_file(
    step_path: str,
    output_dir: str | None = None,
    tolerance: float = 0.001,
    export_dagmc: bool = False,
    add_graveyard: bool = True,
    export_mesh: bool = False,
    export_xdmf: bool = True,
    mesh_engine: str = "gmsh",
    mesh_size: float | None = None,
    mesh_min_size: float | None = None,
    mesh_max_size: float | None = None,
    mesh_order: int = 1,
    length_scale: float = 1.0,
    merge: bool = False,
    expand_compound: bool = True,
    one_object_per_solid: bool = True,
    target_units: str | None = None,
    auto_adjust_tolerance: bool = True,
    include_exterior_sideset: bool = False,
    region_mesh_sizes: dict[str, float] | None = None,
    max_display_triangles: float | None = None,
) -> dict:
    """Import an existing STEP file and write canonical artifacts.

    Import-flag parity with the FreeCAD AppImportPy pattern: ``merge`` is
    False by default (imported solids are never fused), compounds are always
    expanded, and the pipeline always yields one object per solid for DAGMC.
    STEP product names written by :func:`_write_step` are restored into the
    returned ``selectorMap`` (best-effort; missing names simply stay absent).

    Length units: the file's length unit is read via OCP ``FileUnits``
    (``fileUnit`` in the result, ``None`` when unitless/unknown). When
    ``target_units`` is unset the new document adopts the file unit (raw file
    numbers, no scaling); on mismatch the geometry is scaled by the exact
    file-to-target factor (``unitScaleFactor``) and the conversion is reported
    in ``unitsMessage``. A unitless file with an unset target takes the legacy
    path verbatim (no scaling, no unit message). BREP-style native numbers are
    unaffected: millimetre files read exactly as before.

    STEP imports skip DAGMC/mesh export by default (opt in explicitly);
    script builds keep them on by default. Returns the stdout-JSON result dict.
    """
    if not expand_compound or not one_object_per_solid:
        raise ValueError(
            "nuke-cad STEP import always expands compounds to one object per solid "
            "(required by the DAGMC pipeline); expand_compound=False / "
            "one_object_per_solid=False are not supported"
        )
    target_units = _normalize_target_units(target_units)
    step_file = Path(step_path).resolve()
    if not step_file.exists():
        return {"success": False, "error": f"STEP file not found: {step_path}"}

    if output_dir is None:
        output_dir = step_file.parent
    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    _print_progress(f"Reading STEP: {step_file}")
    file_unit, file_mm = _detect_step_file_unit(step_file)
    try:
        if file_mm is not None and file_mm != 1.0:
            shape = _read_step_raw(step_file, file_mm)
        else:
            shape = _read_step(step_file)
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to read STEP file: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(step_file),
        }

    try:
        shape, unit_fields = _apply_import_units(shape, file_unit, file_mm, target_units, "STEP")
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to apply STEP length units: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(step_file),
        }

    warnings: list[str] = []
    if merge:
        try:
            shape = _fuse_solids(shape)
        except Exception as exc:
            warnings.append(f"STEP merge requested but the fuse failed; kept unfused solids: {exc}")

    selector_map: dict[str, list[int]] = {}
    try:
        solid_count = len(_solids_in_explorer_order(shape))
        for index, name in _read_step_names(step_file, solid_count).items():
            selector_map.setdefault(name, [])
            if index not in selector_map[name]:
                selector_map[name].append(index)
                selector_map[name].sort()
    except Exception:
        selector_map = {}

    manifest: RegionManifest | None = None
    manifest_warnings: list[str] = []
    if region_mesh_sizes:
        # A STEP import has no manifest unless a sibling sidecar exists; only
        # load it when refinement was requested so plain imports stay untouched.
        manifest, manifest_warnings = _load_manifest(step_file)
        manifest = _apply_region_mesh_sizes(manifest, region_mesh_sizes, manifest_warnings)

    result = _process_shape(
        shape,
        step_file,
        out_dir,
        step_file.stem,
        tolerance=tolerance,
        max_display_triangles=max_display_triangles,
        export_dagmc=export_dagmc,
        add_graveyard=add_graveyard,
        export_mesh=export_mesh,
        export_xdmf=export_xdmf,
        mesh_engine=mesh_engine,
        mesh_size=mesh_size,
        mesh_min_size=mesh_min_size,
        mesh_max_size=mesh_max_size,
        mesh_order=mesh_order,
        selector_map=selector_map,
        manifest=manifest,
        length_scale=length_scale,
        auto_adjust_tolerance=auto_adjust_tolerance,
        include_exterior_sideset=include_exterior_sideset,
    )
    result.update(unit_fields)
    if warnings:
        result["warnings"] = (result.get("warnings") or []) + warnings
    if manifest_warnings:
        result["warnings"] = (result.get("warnings") or []) + manifest_warnings
    return result


def _migrate_v1_to_v2(document: dict[str, Any]) -> dict[str, Any]:
    """Migrate a v1 ``.nuke-cad`` document to v2 in memory.

    Mirrors the TypeScript migration: every pad/revolve becomes its own body,
    pockets/grooves target the nearest preceding additive body, and feature-level
    labels move to bodies. The original document dict is not modified.
    """
    features = [dict(f) for f in document.get("features", []) if isinstance(f, dict)]
    bodies: list[dict[str, Any]] = []
    body_id_for_feature: dict[str, str] = {}

    solid_creators = {"pad", "revolve"}
    solid_modifiers = {"pocket", "groove"}

    for feature in features:
        if feature.get("type") not in solid_creators:
            continue
        body_id = f"body-{feature['id']}"
        label = feature.pop("label", None)
        bodies.append(
            {
                "id": body_id,
                "name": feature.get("name", feature["id"]),
                "label": label if isinstance(label, str) and label else None,
            }
        )
        body_id_for_feature[feature["id"]] = body_id

    for feature in features:
        if feature.get("type") not in solid_modifiers:
            continue
        feature.pop("label", None)
        body_id: str | None = None
        for dep in feature.get("dependsOn", []):
            if dep in body_id_for_feature:
                body_id = body_id_for_feature[dep]
                break
        if body_id is None:
            index = next((i for i, f in enumerate(features) if f.get("id") == feature["id"]), -1)
            for i in range(index - 1, -1, -1):
                preceding = features[i]
                if (
                    preceding.get("type") in solid_creators
                    and preceding["id"] in body_id_for_feature
                ):
                    body_id = body_id_for_feature[preceding["id"]]
                    break
        feature["body"] = body_id or "body-default"

    for feature in features:
        if feature.get("type") in solid_creators:
            feature["body"] = body_id_for_feature[feature["id"]]
        if "body" not in feature:
            feature["body"] = "body-default"

    if any(f.get("body") == "body-default" for f in features) and not any(
        b["id"] == "body-default" for b in bodies
    ):
        bodies.append({"id": "body-default", "name": "Default Body"})

    migrated = dict(document)
    migrated["version"] = 2
    migrated["bodies"] = bodies
    migrated["features"] = features
    return migrated


def _migrate_v2_to_v3(document: dict[str, Any]) -> dict[str, Any]:
    """Migrate a v2 ``.nuke-cad` document to v3 in memory.

    Mirrors the TypeScript migration: adds an empty ``curves`` array.
    The original document dict is not modified.
    """
    migrated = dict(document)
    migrated["version"] = 3
    migrated["curves"] = []
    return migrated


def _validate_document_refs(document: dict[str, Any], source_file: Path) -> dict | None:
    """Light structural validation of a ``.nuke-cad`` document.

    The TypeScript validator is the front gate; this mirrors its supported
    feature set and required-parameter checks so the Python builder fails fast
    with a clear message instead of an unwrapped OCCT traceback.
    """
    if "overlapCheck" in document and not isinstance(document["overlapCheck"], bool):
        return {
            "success": False,
            "error": "Document field 'overlapCheck' must be a boolean when present",
            "scriptPath": str(source_file),
        }

    datum_ids = {d.get("id") for d in document.get("datums", []) if isinstance(d, dict)}
    body_ids = {b.get("id") for b in document.get("bodies", []) if isinstance(b, dict)}
    sketch_ids = {s.get("id") for s in document.get("sketches", []) if isinstance(s, dict)}
    feature_ids = {f.get("id") for f in document.get("features", []) if isinstance(f, dict)}
    curve_ids = {c.get("id") for c in document.get("curves", []) if isinstance(c, dict)}

    for i, sketch in enumerate(document.get("sketches", [])):
        if not isinstance(sketch, dict):
            continue
        datum_id = sketch.get("datumId")
        if datum_id not in datum_ids:
            return {
                "success": False,
                "error": f"Document references unknown datum '{datum_id}' at sketches[{i}].datumId",
                "scriptPath": str(source_file),
            }

    for i, feature in enumerate(document.get("features", [])):
        if not isinstance(feature, dict):
            continue
        fid = feature.get("id", f"[{i}]")
        feature_type = feature.get("type")
        if feature_type not in (
            "pad",
            "pocket",
            "revolve",
            "groove",
            "sweep",
            "pipe",
            "loft",
            "helicalSweep",
            "coilSweep",
            "fillet",
            "chamfer",
            "draft",
            "shell",
            "linearPattern",
            "circularPattern",
            "mirror",
            "hole",
            "lattice",
            "primitive",
            "import",
            "multiTransform",
            "defeature",
            "translate",
            "booleanFuse",
            "booleanCut",
            "booleanCommon",
        ):
            return {
                "success": False,
                "error": (f"Feature '{fid}' has unsupported type '{feature_type}'"),
                "scriptPath": str(source_file),
            }

        body_id = feature.get("body")
        if not isinstance(body_id, str) or not body_id:
            return {
                "success": False,
                "error": f"Feature '{fid}' requires a body",
                "scriptPath": str(source_file),
            }
        if body_id not in body_ids:
            return {
                "success": False,
                "error": f"Feature '{fid}' references unknown body '{body_id}'",
                "scriptPath": str(source_file),
            }

        if feature_type in ("booleanFuse", "booleanCut", "booleanCommon"):
            params = feature.get("params", {}) if isinstance(feature.get("params"), dict) else {}
            target_body = params.get("targetBody")
            if not isinstance(target_body, str) or not target_body or target_body not in body_ids:
                return {
                    "success": False,
                    "error": f"Feature '{fid}' ({feature_type}) requires a valid targetBody",
                    "scriptPath": str(source_file),
                }
            tool_bodies = params.get("toolBodies")
            if not isinstance(tool_bodies, list) or not tool_bodies:
                return {
                    "success": False,
                    "error": f"Feature '{fid}' ({feature_type}) requires a non-empty toolBodies list",
                    "scriptPath": str(source_file),
                }
            for j, tool in enumerate(tool_bodies):
                if not isinstance(tool, str) or tool not in body_ids:
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' references unknown tool body '{tool}' at toolBodies[{j}]",
                        "scriptPath": str(source_file),
                    }
            continue

        if feature_type == "import":
            params = feature.get("params", {}) if isinstance(feature.get("params"), dict) else {}
            import_error = exchange_reader.validate_import_params(params)
            if import_error is not None:
                return {
                    "success": False,
                    "error": f"Feature '{fid}' (import): {import_error}",
                    "scriptPath": str(source_file),
                }
            continue

        if feature_type in ("fillet", "chamfer", "draft", "shell"):
            params = feature.get("params", {}) if isinstance(feature.get("params"), dict) else {}
            if feature_type in ("fillet", "chamfer"):
                edges = params.get("edges")
                if not isinstance(edges, list) or not edges:
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' ({feature_type}) requires a non-empty edges list",
                        "scriptPath": str(source_file),
                    }
            else:
                faces = params.get("faces")
                if not isinstance(faces, list) or not faces:
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' ({feature_type}) requires a non-empty faces list",
                        "scriptPath": str(source_file),
                    }
            if feature_type == "fillet":
                radius = params.get("radius")
                if (
                    not isinstance(radius, (int, float))
                    or isinstance(radius, bool)
                    or not math.isfinite(radius)
                    or radius <= 0
                ):
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' (fillet) requires a positive radius",
                        "scriptPath": str(source_file),
                    }
            elif feature_type == "chamfer":
                distance = params.get("distance")
                distances = params.get("distances")
                angle = params.get("angle")
                has_distance = (
                    isinstance(distance, (int, float))
                    and not isinstance(distance, bool)
                    and math.isfinite(distance)
                    and distance > 0
                )
                has_distances = (
                    isinstance(distances, (list, tuple))
                    and len(distances) == 2
                    and all(
                        isinstance(d, (int, float))
                        and not isinstance(d, bool)
                        and math.isfinite(d)
                        and d > 0
                        for d in distances
                    )
                )
                has_angle = (
                    isinstance(angle, (int, float))
                    and not isinstance(angle, bool)
                    and math.isfinite(angle)
                    and 0 < angle < 90
                )
                if not (has_distance or has_distances):
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' (chamfer) requires distance or distances",
                        "scriptPath": str(source_file),
                    }
                if has_distances and (distance is not None or angle is not None):
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' (chamfer) distances is mutually exclusive with distance/angle",
                        "scriptPath": str(source_file),
                    }
                if angle is not None and not has_angle:
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' (chamfer) angle must be in (0, 90) degrees",
                        "scriptPath": str(source_file),
                    }
            elif feature_type == "draft":
                pull_direction = params.get("pullDirection")
                if (
                    not isinstance(pull_direction, (list, tuple))
                    or len(pull_direction) != 3
                    or not all(
                        isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                        for v in pull_direction
                    )
                    or (
                        pull_direction[0] == 0 and pull_direction[1] == 0 and pull_direction[2] == 0
                    )
                ):
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' (draft) requires a non-zero pullDirection [x, y, z]",
                        "scriptPath": str(source_file),
                    }
                angle = params.get("angle")
                if (
                    not isinstance(angle, (int, float))
                    or isinstance(angle, bool)
                    or not math.isfinite(angle)
                    or angle <= -90
                    or angle >= 90
                ):
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' (draft) requires angle in (-90, 90) degrees",
                        "scriptPath": str(source_file),
                    }
            elif feature_type == "shell":
                thickness = params.get("thickness")
                if (
                    not isinstance(thickness, (int, float))
                    or isinstance(thickness, bool)
                    or not math.isfinite(thickness)
                    or thickness <= 0
                ):
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' (shell) requires a positive thickness",
                        "scriptPath": str(source_file),
                    }
            continue

        if feature_type in (
            "linearPattern",
            "circularPattern",
            "mirror",
            "hole",
            "lattice",
            "primitive",
            "multiTransform",
            "defeature",
        ):
            continue

        if feature_type == "translate":
            params = feature.get("params", {}) if isinstance(feature.get("params"), dict) else {}
            vector = params.get("vector")
            if (
                not isinstance(vector, (list, tuple))
                or len(vector) != 3
                or not all(
                    isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                    for v in vector
                )
                or (vector[0] == 0 and vector[1] == 0 and vector[2] == 0)
            ):
                return {
                    "success": False,
                    "error": f"Feature '{fid}' (translate) requires a non-zero vector [dx, dy, dz]",
                    "scriptPath": str(source_file),
                }
            continue

        if feature_type == "loft":
            params = feature.get("params", {}) if isinstance(feature.get("params"), dict) else {}
            section_sketch_ids = params.get("sectionSketchIds")
            if not isinstance(section_sketch_ids, list) or len(section_sketch_ids) < 2:
                return {
                    "success": False,
                    "error": f"Feature '{fid}' (loft) requires at least 2 section sketches",
                    "scriptPath": str(source_file),
                }
            seen_sections: set[str] = set()
            for j, section_id in enumerate(section_sketch_ids):
                if not isinstance(section_id, str) or not section_id:
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' section sketch id at sectionSketchIds[{j}] must be a non-empty string",
                        "scriptPath": str(source_file),
                    }
                if section_id in seen_sections:
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' references duplicate section sketch '{section_id}'",
                        "scriptPath": str(source_file),
                    }
                seen_sections.add(section_id)
                if section_id not in sketch_ids:
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' references unknown sketch '{section_id}' at sectionSketchIds[{j}]",
                        "scriptPath": str(source_file),
                    }
            ruled = params.get("ruled", False)
            if not isinstance(ruled, bool):
                return {
                    "success": False,
                    "error": f"Feature '{fid}' (loft) requires ruled to be a boolean",
                    "scriptPath": str(source_file),
                }
            continue

        if feature_type in ("sweep", "pipe"):
            params = feature.get("params", {}) if isinstance(feature.get("params"), dict) else {}
            path_curve_id = params.get("pathCurveId")
            if not isinstance(path_curve_id, str) or not path_curve_id:
                return {
                    "success": False,
                    "error": f"Feature '{fid}' ({feature_type}) requires a pathCurveId",
                    "scriptPath": str(source_file),
                }
            if path_curve_id not in curve_ids:
                return {
                    "success": False,
                    "error": f"Feature '{fid}' references unknown curve '{path_curve_id}'",
                    "scriptPath": str(source_file),
                }
            orientation = params.get("orientation", "frenet")
            if orientation not in ("frenet", "fixedBinormal"):
                return {
                    "success": False,
                    "error": f"Feature '{fid}' ({feature_type}) requires orientation 'frenet' or 'fixedBinormal'",
                    "scriptPath": str(source_file),
                }
            if orientation == "fixedBinormal":
                binormal = params.get("binormal")
                if (
                    not isinstance(binormal, (list, tuple))
                    or len(binormal) != 3
                    or not all(
                        isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                        for v in binormal
                    )
                    or (binormal[0] == 0 and binormal[1] == 0 and binormal[2] == 0)
                ):
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' ({feature_type}) requires a non-zero binormal [x, y, z]",
                        "scriptPath": str(source_file),
                    }
            if feature_type == "pipe":
                radius = params.get("radius")
                if (
                    not isinstance(radius, (int, float))
                    or isinstance(radius, bool)
                    or not math.isfinite(radius)
                    or radius <= 0
                ):
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' (pipe) requires a positive radius",
                        "scriptPath": str(source_file),
                    }
                continue

        if feature_type == "coilSweep":
            # Coil sweeps own their rectangular section: only the path curve and
            # the section parameters are validated, and no sketch is required.
            params = feature.get("params", {}) if isinstance(feature.get("params"), dict) else {}
            path_curve_id = params.get("pathCurveId")
            if not isinstance(path_curve_id, str) or not path_curve_id:
                return {
                    "success": False,
                    "error": f"Feature '{fid}' (coilSweep) requires a pathCurveId",
                    "scriptPath": str(source_file),
                }
            if path_curve_id not in curve_ids:
                return {
                    "success": False,
                    "error": f"Feature '{fid}' references unknown curve '{path_curve_id}'",
                    "scriptPath": str(source_file),
                }
            for name in ("width", "height"):
                value = params.get(name)
                if (
                    not isinstance(value, (int, float))
                    or isinstance(value, bool)
                    or not math.isfinite(value)
                    or value <= 0
                ):
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' (coilSweep) requires a positive {name}",
                        "scriptPath": str(source_file),
                    }
            tilt = params.get("tiltDeg", 0.0)
            if (
                not isinstance(tilt, (int, float))
                or isinstance(tilt, bool)
                or not math.isfinite(tilt)
                or tilt < -89.0
                or tilt > 89.0
            ):
                return {
                    "success": False,
                    "error": f"Feature '{fid}' (coilSweep) requires tiltDeg in [-89, 89] degrees",
                    "scriptPath": str(source_file),
                }
            twist = params.get("twistDeg", 0.0)
            if (
                not isinstance(twist, (int, float))
                or isinstance(twist, bool)
                or not math.isfinite(twist)
            ):
                return {
                    "success": False,
                    "error": f"Feature '{fid}' (coilSweep) requires a finite twistDeg",
                    "scriptPath": str(source_file),
                }
            stations = params.get("stations", 60)
            if (
                not isinstance(stations, int)
                or isinstance(stations, bool)
                or stations < 8
                or stations > 720
            ):
                return {
                    "success": False,
                    "error": f"Feature '{fid}' (coilSweep) requires stations in [8, 720]",
                    "scriptPath": str(source_file),
                }
            continue

        sketch_id = feature.get("sketchId")
        if not isinstance(sketch_id, str) or not sketch_id:
            return {
                "success": False,
                "error": f"Feature '{fid}' ({feature_type}) requires a sketchId",
                "scriptPath": str(source_file),
            }
        if sketch_id not in sketch_ids:
            return {
                "success": False,
                "error": f"Feature '{fid}' references unknown sketch '{sketch_id}'",
                "scriptPath": str(source_file),
            }

        params = feature.get("params", {}) if isinstance(feature.get("params"), dict) else {}
        if feature_type in ("pad", "pocket"):
            length = params.get("length")
            if (
                not isinstance(length, (int, float))
                or isinstance(length, bool)
                or not math.isfinite(length)
                or length <= 0
            ):
                return {
                    "success": False,
                    "error": f"Feature '{fid}' ({feature_type}) requires a positive length",
                    "scriptPath": str(source_file),
                }
        elif feature_type in ("revolve", "groove"):
            axis = params.get("axis")
            if axis not in ("x", "y", "z"):
                return {
                    "success": False,
                    "error": (f"Feature '{fid}' ({feature_type}) requires axis 'x', 'y', or 'z'"),
                    "scriptPath": str(source_file),
                }
            angle = params.get("angle")
            if (
                not isinstance(angle, (int, float))
                or isinstance(angle, bool)
                or not math.isfinite(angle)
                or angle <= 0
                or angle > 360
            ):
                return {
                    "success": False,
                    "error": (f"Feature '{fid}' ({feature_type}) requires angle in (0, 360]"),
                    "scriptPath": str(source_file),
                }
        elif feature_type == "helicalSweep":
            axis = params.get("axis")
            if axis not in ("X", "Y", "Z"):
                return {
                    "success": False,
                    "error": (f"Feature '{fid}' (helicalSweep) requires axis 'X', 'Y', or 'Z'"),
                    "scriptPath": str(source_file),
                }
            for name in ("startRadius", "pitch", "turns"):
                value = params.get(name)
                if (
                    not isinstance(value, (int, float))
                    or isinstance(value, bool)
                    or not math.isfinite(value)
                    or value <= 0
                ):
                    return {
                        "success": False,
                        "error": (f"Feature '{fid}' (helicalSweep) requires a positive {name}"),
                        "scriptPath": str(source_file),
                    }
            orientation = params.get("orientation", "fixedBinormal")
            if orientation not in ("frenet", "fixedBinormal"):
                return {
                    "success": False,
                    "error": (
                        f"Feature '{fid}' (helicalSweep) requires orientation 'frenet' or 'fixedBinormal'"
                    ),
                    "scriptPath": str(source_file),
                }
            # Unlike sweep, the binormal may be omitted (it defaults to the axis
            # unit vector); when present it must be a non-zero vector.
            if orientation == "fixedBinormal" and params.get("binormal") is not None:
                binormal = params.get("binormal")
                if (
                    not isinstance(binormal, (list, tuple))
                    or len(binormal) != 3
                    or not all(
                        isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                        for v in binormal
                    )
                    or (binormal[0] == 0 and binormal[1] == 0 and binormal[2] == 0)
                ):
                    return {
                        "success": False,
                        "error": f"Feature '{fid}' (helicalSweep) requires a non-zero binormal [x, y, z]",
                        "scriptPath": str(source_file),
                    }
            left_handed = params.get("leftHanded", False)
            if not isinstance(left_handed, bool):
                return {
                    "success": False,
                    "error": f"Feature '{fid}' (helicalSweep) requires leftHanded to be a boolean",
                    "scriptPath": str(source_file),
                }

        for j, dep in enumerate(feature.get("dependsOn", [])):
            if dep not in feature_ids:
                return {
                    "success": False,
                    "error": f"Feature '{fid}' references unknown dependency '{dep}' at dependsOn[{j}]",
                    "scriptPath": str(source_file),
                }

    for i, curve in enumerate(document.get("curves", [])):
        if not isinstance(curve, dict):
            return {
                "success": False,
                "error": f"Curve[{i}] must be an object",
                "scriptPath": str(source_file),
            }
        cid = curve.get("id", f"[{i}]")
        samples = curve.get("samples", [])
        if not isinstance(samples, list) or len(samples) < 4:
            return {
                "success": False,
                "error": f"Curve '{cid}' must have at least 4 samples",
                "scriptPath": str(source_file),
            }
        for j, point in enumerate(samples):
            if not isinstance(point, (list, tuple)) or len(point) != 3:
                return {
                    "success": False,
                    "error": f"Curve '{cid}' sample[{j}] must be [x, y, z]",
                    "scriptPath": str(source_file),
                }
            if not all(
                isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                for v in point
            ):
                return {
                    "success": False,
                    "error": f"Curve '{cid}' sample[{j}] must contain finite numbers",
                    "scriptPath": str(source_file),
                }

    return None


def _manifest_with_document_materials(
    document: dict, manifest: RegionManifest | None
) -> tuple[RegionManifest | None, list[dict]]:
    """Merge in-CAD body material tags into the manifest volumes.

    Explicit sidecar entries win (see ``document_material_volumes``); a
    manifest is created when tags exist but no sidecar does. Untagged
    documents return the manifest untouched. The second tuple element is
    the derived entry list (empty when nothing merged) so callers can
    decide whether the sidecar file needs (re)writing.
    """
    derived = document_material_volumes(document.get("bodies"), manifest)
    if not derived:
        return manifest, []
    if manifest is None:
        return RegionManifest({"volumes": derived}), derived
    merged = manifest.to_dict()
    merged["volumes"] = [*manifest.volumes, *derived]
    return RegionManifest(merged), derived


def _write_merged_sidecar(document_file: Path, manifest: RegionManifest | None) -> None:
    """Persist a merged manifest beside the document for the openmc-studio hop.

    Only called when in-CAD tags contributed entries (callers check the
    derived list): the sibling ``<stem>.regions.json`` is what
    openmc-studio's import reads for ``materialLinks``. Never touches the
    filesystem for untagged documents.
    """
    if manifest is None:
        return
    sidecar = document_file.with_suffix(".regions.json")
    sidecar.write_text(json.dumps(manifest.to_dict(), indent=2) + "\n", encoding="utf-8")


def _apply_region_mesh_sizes(
    manifest: RegionManifest | None,
    region_mesh_sizes: dict[str, float] | None,
    warnings: list[str],
) -> RegionManifest | None:
    """Override volume ``meshSize`` entries for one export build.

    Keys match a manifest volume by ``name`` first, then ``selector``, so an
    export-time refinement never rewrites the authored sidecar. Unknown keys
    and invalid sizes are reported as warnings instead of silently falling
    back to the global size.
    """
    if not region_mesh_sizes:
        return manifest
    volumes = manifest.to_dict().get("volumes", []) if manifest is not None else []
    if not volumes:
        warnings.append(
            "Per-region mesh sizes were requested, but the region manifest has no volumes; "
            "the global size applies."
        )
        return manifest
    by_name = {entry.get("name"): entry for entry in volumes if entry.get("name")}
    by_selector = {entry.get("selector"): entry for entry in volumes if entry.get("selector")}
    for key in sorted(region_mesh_sizes):
        size = region_mesh_sizes[key]
        if (
            isinstance(size, bool)
            or not isinstance(size, (int, float))
            or not math.isfinite(float(size))
            or float(size) <= 0
        ):
            warnings.append(
                f"Per-region mesh size for '{key}' is not a positive number; the global size applies."
            )
            continue
        entry = by_name.get(key) or by_selector.get(key)
        if entry is None:
            warnings.append(
                f"Per-region mesh size for '{key}' does not match any region-manifest volume; "
                "the global size applies to it."
            )
            continue
        entry["meshSize"] = float(size)
    merged = manifest.to_dict()
    merged["volumes"] = volumes
    return RegionManifest(merged)


def _parse_region_mesh_sizes(value: str | None) -> dict[str, float] | None:
    """Parse the ``--region-mesh-sizes`` JSON object from the CLI."""
    if value is None:
        return None
    try:
        parsed = json.loads(value)
    except json.JSONDecodeError as exc:
        raise ValueError(f"--region-mesh-sizes is not valid JSON: {exc}") from exc
    if not isinstance(parsed, dict):
        raise ValueError("--region-mesh-sizes must be a JSON object of region name to size")
    sizes: dict[str, float] = {}
    for key, item in parsed.items():
        if not isinstance(key, str) or not key.strip():
            raise ValueError("--region-mesh-sizes keys must be non-empty region names")
        if (
            isinstance(item, bool)
            or not isinstance(item, (int, float))
            or not math.isfinite(float(item))
            or float(item) <= 0
        ):
            raise ValueError(f"--region-mesh-sizes['{key}'] must be a positive number")
        sizes[key.strip()] = float(item)
    return sizes or None


DESIGN_STUDY_EXPORT_ERROR = (
    "Design study document: simulation export is disabled. "
    "Use the valid 5-module W7-X generator for simulation-ready geometry."
)


def _design_study_export_block(
    document: dict[str, Any],
    source_file: Path,
    export_dagmc: bool,
    export_mesh: bool,
) -> dict | None:
    """Reject simulation exports from an explicitly experimental design study.

    A ``designStudy`` block marks a layout the author has declared experimental
    (W7-X coil-count studies): display builds with both export flags off still
    work, and STEP export is not blocked, but DAGMC and FEM mesh export are
    denied with a clear error. Valid documents have no such block and are
    unaffected.
    """
    if not (export_dagmc or export_mesh):
        return None
    if document.get("designStudy") is None:
        return None
    return {
        "success": False,
        "error": DESIGN_STUDY_EXPORT_ERROR,
        "scriptPath": str(source_file),
    }


def build_document(
    document_path: str,
    output_dir: str | None = None,
    tolerance: float = 0.001,
    export_dagmc: bool = True,
    add_graveyard: bool = True,
    export_mesh: bool = True,
    export_xdmf: bool = True,
    mesh_engine: str = "gmsh",
    mesh_size: float | None = None,
    mesh_min_size: float | None = None,
    mesh_max_size: float | None = None,
    mesh_order: int = 1,
    length_scale: float = 1.0,
    cache_dir: str | None = None,
    size_cap_mb: float | None = None,
    auto_adjust_tolerance: bool = True,
    include_exterior_sideset: bool = False,
    region_mesh_sizes: dict[str, float] | None = None,
) -> dict:
    """Build geometry from a ``.nuke-cad`` document and write canonical artifacts.

    Mirrors ``build_geometry`` in signature and behavior. The built shape is fed
    through ``_process_shape`` verbatim so STEP, tessellation, DAGMC, and mesh
    artifacts are identical to script builds. Per-feature status is returned in
    ``featureResults``.

    ``cache_dir`` enables the result cache (sidecar
    ``<stem>.nuke-cache.zip`` resolved inside it; ``None`` disables caching
    and the result reports ``tessCacheHit: False`` with byte-identical output
    to a cache-disabled build). A cache-enabled build primes BOTH the
    doc-level tessellation blob and every feature's B-rep blob, so the next
    edit can restore clean predecessors instead of rebuilding everything.

    A document with a grounded assembly section delegates to
    :func:`build_assembly`; absent/ungrounded assembly documents keep the
    single-part path byte-identically.
    """
    document_file = Path(document_path).resolve()
    if not document_file.exists():
        return {"success": False, "error": f"Document not found: {document_path}"}

    if (
        not HAS_FEATURE_BUILDER
        or not HAS_SKETCH_BUILDER
        or feature_builder is None
        or sketch_builder is None
    ):
        return {
            "success": False,
            "error": "Document build requires build123d, which is not available in the active Python environment",
            "scriptPath": str(document_file),
        }

    if output_dir is None:
        output_dir = document_file.parent
    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    _print_progress(f"Loading document: {document_file}")
    # build_document (--from-document) is the viewport's document build path.
    # It must honor a grounded assembly section, otherwise imported assemblies
    # would be built as empty single-part documents.
    try:
        with document_file.open("r", encoding="utf-8") as fh:
            document = json.load(fh)
    except json.JSONDecodeError as exc:
        return {
            "success": False,
            "error": f"Failed to parse .nuke-cad document: {exc}",
            "scriptPath": str(document_file),
        }
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to read document: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(document_file),
        }

    if not isinstance(document, dict):
        return {
            "success": False,
            "error": ".nuke-cad document must be a JSON object",
            "scriptPath": str(document_file),
        }

    version = document.get("version")
    if version not in (1, 2, 3):
        return {
            "success": False,
            "error": f"Unsupported .nuke-cad schema version {version!r}; expected 1, 2, or 3",
            "scriptPath": str(document_file),
        }

    if version == 1:
        document = _migrate_v1_to_v2(document)
    if document.get("version") == 2:
        document = _migrate_v2_to_v3(document)

    ref_error = _validate_document_refs(document, document_file)
    if ref_error is not None:
        return ref_error

    design_error = _design_study_export_block(document, document_file, export_dagmc, export_mesh)
    if design_error is not None:
        return design_error

    assembly = document.get("assembly")
    if isinstance(assembly, dict) and assembly.get("groundedInstanceId"):
        # Grounded assembly documents build through the instance pipeline;
        # build_assembly delegates back here for absent/ungrounded documents.
        return build_assembly(
            document_path,
            output_dir=output_dir,
            tolerance=tolerance,
            export_dagmc=export_dagmc,
            add_graveyard=add_graveyard,
            export_mesh=export_mesh,
            export_xdmf=export_xdmf,
            mesh_engine=mesh_engine,
            mesh_size=mesh_size,
            mesh_min_size=mesh_min_size,
            mesh_max_size=mesh_max_size,
            mesh_order=mesh_order,
            length_scale=length_scale,
            cache_dir=cache_dir,
            size_cap_mb=size_cap_mb,
            auto_adjust_tolerance=auto_adjust_tolerance,
            include_exterior_sideset=include_exterior_sideset,
            region_mesh_sizes=region_mesh_sizes,
        )

    curves = document.get("curves", [])
    has_curves = isinstance(curves, list) and len(curves) > 0

    # Curves are built before features so sweep/pipe features can consume the
    # fitted path wires; curves are independent of features, so the reorder is
    # safe. The tess `curves` stream is still populated when a feature build
    # fails because curve results are computed here, ahead of the feature loop.
    curve_results: dict[str, dict[str, Any]] = {}
    if has_curves:
        if not HAS_CURVE_BUILDER or curve_builder is None:
            return {
                "success": False,
                "error": "Document contains curves but the curve builder (OCP) is not available",
                "scriptPath": str(document_file),
            }
        _print_progress("Building curves")
        try:
            curve_results = curve_builder.build_curves(document)
        except curve_builder.CurveBuildError as exc:
            return {
                "success": False,
                "error": str(exc),
                "scriptPath": str(document_file),
            }
        except Exception as exc:
            return {
                "success": False,
                "error": f"Curve build failed: {exc}",
                "traceback": traceback.format_exc(),
                "scriptPath": str(document_file),
            }

    _print_progress("Building document features")
    # The result cache is a display-build optimization: export builds (DAGMC,
    # FEM mesh) would pay a large sidecar write for a cache nobody reads.
    display_build = not export_dagmc and not export_mesh
    tess_cache_path = _tess_cache_path_for(cache_dir, document_file.stem) if display_build else None
    # A cache-enabled full build runs through the partial builder with every
    # feature dirty (the equivalence-tested cold-cache path). It executes the
    # same features in the same order but writes each feature's B-rep blob
    # back, so the FIRST edit after opening can restore clean predecessors
    # instead of silently rebuilding the whole document. Without a cache path
    # this is the plain full build.
    with contextlib.ExitStack() as cache_stack:
        cache_batch: Any | None = None
        if tess_cache_path and HAS_DOC_CACHE and doc_cache is not None:
            try:
                capacity = _size_cap_bytes(size_cap_mb)
                cache_store = (
                    doc_cache.DocCache(tess_cache_path)
                    if capacity is None
                    else doc_cache.DocCache(tess_cache_path, size_cap_bytes=capacity)
                )
                cache_batch = cache_stack.enter_context(cache_store.batch(best_effort=True))
            except Exception:
                cache_batch = None
        try:
            if cache_batch is not None:
                raw_features = document.get("features", [])
                feature_ids = [
                    feature.get("id")
                    for feature in (raw_features if isinstance(raw_features, list) else [])
                    if isinstance(feature, dict) and isinstance(feature.get("id"), str)
                ]
                try:
                    build_result = feature_builder.build_document_shape_partial(
                        document,
                        feature_ids,
                        curve_results=curve_results,
                        cache_path=tess_cache_path,
                        size_cap_bytes=_size_cap_bytes(size_cap_mb),
                        cache=cache_batch,
                        document_dir=document_file.parent,
                    )
                except Exception as exc:
                    # Priming must never make a document unbuildable. Fall
                    # back to the canonical full builder without the cache and
                    # say so, instead of surfacing a partial-path-only failure.
                    print(
                        f"Warning: cache-primed build failed ({exc}); "
                        "retrying the full build without the result cache",
                        file=sys.stderr,
                    )
                    cache_batch = None
                    build_result = feature_builder.build_document_shape(
                        document,
                        curve_results=curve_results,
                        document_dir=document_file.parent,
                    )
            else:
                build_result = feature_builder.build_document_shape(
                    document,
                    curve_results=curve_results,
                    document_dir=document_file.parent,
                )
        except (feature_builder.FeatureBuilderError, sketch_builder.SketchError) as exc:
            return {
                "success": False,
                "error": str(exc),
                "scriptPath": str(document_file),
            }
        except Exception as exc:
            return {
                "success": False,
                "error": f"Document build failed: {exc}",
                "traceback": traceback.format_exc(),
                "scriptPath": str(document_file),
            }

    shape = build_result.get("shape")
    if shape is None and not has_curves:
        return {
            "success": False,
            "error": "Document produced no solids; check feature results for failures",
            "scriptPath": str(document_file),
            "featureResults": build_result.get("featureResults", []),
            "referenceResults": build_result.get("referenceResults", []),
            "consumedBodies": build_result.get("consumedBodies", []),
            "warnings": build_result.get("warnings", []),
        }

    wrapped = getattr(shape, "wrapped", None) if shape is not None else None

    manifest, manifest_warnings = _load_manifest(document_file)
    manifest, _derived_material_volumes = _manifest_with_document_materials(document, manifest)
    if _derived_material_volumes:
        _write_merged_sidecar(document_file, manifest)
    manifest = _apply_region_mesh_sizes(manifest, region_mesh_sizes, manifest_warnings)
    # tess_cache_path is resolved before the build so the feature priming batch
    # can share it; the tess blob itself is written by _process_shape below.
    tess_doc_hash = (
        _tess_doc_hash_for(document, tolerance, length_scale) if tess_cache_path else None
    )
    result = _process_shape(
        wrapped,
        document_file,
        out_dir,
        document_file.stem,
        tolerance=tolerance,
        export_dagmc=export_dagmc,
        add_graveyard=add_graveyard,
        export_mesh=export_mesh,
        export_xdmf=export_xdmf,
        mesh_engine=mesh_engine,
        mesh_size=mesh_size,
        mesh_min_size=mesh_min_size,
        mesh_max_size=mesh_max_size,
        mesh_order=mesh_order,
        selector_map=build_result.get("selectorMap", {}),
        manifest=manifest,
        length_scale=length_scale,
        auto_adjust_tolerance=auto_adjust_tolerance,
        body_ids=build_result.get("solidBodyIds"),
        curve_results=curve_results,
        tess_cache_path=tess_cache_path,
        tess_doc_hash=tess_doc_hash,
        tess_size_cap_bytes=_size_cap_bytes(size_cap_mb),
        include_exterior_sideset=include_exterior_sideset,
    )
    result["featureResults"] = build_result.get("featureResults", [])
    result["referenceResults"] = build_result.get("referenceResults", [])
    result["consumedBodies"] = build_result.get("consumedBodies", [])
    result["warnings"] = (
        (result.get("warnings") or []) + build_result.get("warnings", []) + manifest_warnings
    )
    return result


def build_assembly(
    document_path: str,
    output_dir: str | None = None,
    tolerance: float = 0.001,
    export_dagmc: bool = True,
    add_graveyard: bool = True,
    export_mesh: bool = True,
    export_xdmf: bool = True,
    mesh_engine: str = "gmsh",
    mesh_size: float | None = None,
    mesh_min_size: float | None = None,
    mesh_max_size: float | None = None,
    mesh_order: int = 1,
    length_scale: float = 1.0,
    cache_dir: str | None = None,
    size_cap_mb: float | None = None,
    auto_adjust_tolerance: bool = True,
    include_exterior_sideset: bool = False,
    region_mesh_sizes: dict[str, float] | None = None,
) -> dict:
    """Build geometry from a ``.nuke-cad`` document's assembly section.

    Documents without an assembly section (or with an empty
    ``groundedInstanceId``) are single-part documents and delegate to
    :func:`build_document` verbatim, so they build byte-identically to today.
    Assembly documents resolve every instance, solve placements closed-form,
    and feed the combined placed compound through ``_process_shape`` verbatim:
    per-instance tessellation, ``selector_map`` keys prefixed
    ``<instanceId>/<bodyLabel>``, STEP product names
    ``<instanceId>:<bodyLabel>`` (OCAF product structure with the legacy
    single-compound fallback), and the same DAGMC imprint path — where
    overlap stays a warning, since assemblies overlap intentionally.
    """
    if not HAS_ASSEMBLY_BUILDER or assembly_builder is None:
        return {
            "success": False,
            "error": "Assembly build requires the assembly builder, which is unavailable",
            "scriptPath": str(Path(document_path).resolve()),
        }

    document_file = Path(document_path).resolve()
    if not document_file.exists():
        return {"success": False, "error": f"Document not found: {document_path}"}

    try:
        with document_file.open("r", encoding="utf-8") as handle:
            document = json.load(handle)
    except json.JSONDecodeError as exc:
        return {
            "success": False,
            "error": f"Failed to parse .nuke-cad document: {exc}",
            "scriptPath": str(document_file),
        }
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to read document: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(document_file),
        }

    if not isinstance(document, dict):
        return {
            "success": False,
            "error": ".nuke-cad document must be a JSON object",
            "scriptPath": str(document_file),
        }

    version = document.get("version")
    if version not in (1, 2, 3):
        return {
            "success": False,
            "error": f"Unsupported .nuke-cad schema version {version!r}; expected 1, 2, or 3",
            "scriptPath": str(document_file),
        }

    if version == 1:
        document = _migrate_v1_to_v2(document)
    if document.get("version") == 2:
        document = _migrate_v2_to_v3(document)

    ref_error = _validate_document_refs(document, document_file)
    if ref_error is not None:
        return ref_error

    design_error = _design_study_export_block(document, document_file, export_dagmc, export_mesh)
    if design_error is not None:
        return design_error

    assembly = document.get("assembly")
    if not isinstance(assembly, dict) or not assembly.get("groundedInstanceId"):
        # Single-part document: same pipeline as --from-document, verbatim.
        return build_document(
            document_path,
            output_dir=output_dir,
            tolerance=tolerance,
            export_dagmc=export_dagmc,
            add_graveyard=add_graveyard,
            export_mesh=export_mesh,
            export_xdmf=export_xdmf,
            mesh_engine=mesh_engine,
            mesh_size=mesh_size,
            mesh_min_size=mesh_min_size,
            mesh_max_size=mesh_max_size,
            mesh_order=mesh_order,
            length_scale=length_scale,
            cache_dir=cache_dir,
            size_cap_mb=size_cap_mb,
            auto_adjust_tolerance=auto_adjust_tolerance,
            include_exterior_sideset=include_exterior_sideset,
        )

    if output_dir is None:
        output_dir = document_file.parent
    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    _print_progress("Building assembly instances")
    try:
        assembly_result = assembly_builder.build_assembly_shape(
            document, document_dir=document_file.parent
        )
    except assembly_builder.AssemblyBuildError as exc:
        return {
            "success": False,
            "error": str(exc),
            "scriptPath": str(document_file),
        }
    except Exception as exc:
        return {
            "success": False,
            "error": f"Assembly build failed: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(document_file),
        }

    shape = assembly_result.get("shape")
    if shape is None:
        return {
            "success": False,
            "error": "Assembly produced no solids; check instance sources for failures",
            "scriptPath": str(document_file),
            "placements": assembly_result.get("placements", {}),
            "warnings": assembly_result.get("warnings", []),
        }

    manifest, manifest_warnings = _load_manifest(document_file)
    manifest, _derived_material_volumes = _manifest_with_document_materials(document, manifest)
    if _derived_material_volumes:
        _write_merged_sidecar(document_file, manifest)
    manifest = _apply_region_mesh_sizes(manifest, region_mesh_sizes, manifest_warnings)
    selector_map = assembly_result.get("selectorMap", {})
    try:
        solid_total = len(_solids_in_explorer_order(shape))
        derived = _solid_names_from_selector_map(selector_map, solid_total)
        step_names: list[str | None] | None = [
            name.replace("/", ":", 1) if name else None for name in derived
        ]
    except Exception:
        step_names = None
    result = _process_shape(
        shape,
        document_file,
        out_dir,
        document_file.stem,
        tolerance=tolerance,
        export_dagmc=export_dagmc,
        add_graveyard=add_graveyard,
        export_mesh=export_mesh,
        export_xdmf=export_xdmf,
        mesh_engine=mesh_engine,
        mesh_size=mesh_size,
        mesh_min_size=mesh_min_size,
        mesh_max_size=mesh_max_size,
        mesh_order=mesh_order,
        selector_map=selector_map,
        manifest=manifest,
        length_scale=length_scale,
        auto_adjust_tolerance=auto_adjust_tolerance,
        step_names=step_names,
        include_exterior_sideset=include_exterior_sideset,
    )
    result["placements"] = assembly_result.get("placements", {})
    result["solidInstanceIds"] = assembly_result.get("solidInstanceIds", [])
    result["warnings"] = (
        (result.get("warnings") or []) + assembly_result.get("warnings", []) + manifest_warnings
    )
    return result


def build_drawing(
    script_path: str,
    sheet_id: str | None = None,
    output_dir: str | None = None,
) -> dict:
    """Build a drawing sheet for a ``.nuke-cad`` document (drawing dispatch).

    Thin wrapper over ``drawing_service.build_drawing``; the HLR projection,
    section/detail handling, dimensions, and SVG/DXF export all live there.
    """
    if not HAS_DRAWING_SERVICE or drawing_service is None:
        return {
            "success": False,
            "error": "Drawing build requires drawing_service, which could not be imported",
            "scriptPath": str(script_path),
        }
    return drawing_service.build_drawing(script_path, sheet_id, output_dir)


def build_document_partial(
    document_path: str,
    feature_ids: list[str] | None,
    cache_dir: str | None = None,
    size_cap_mb: float | None = None,
    output_dir: str | None = None,
    tolerance: float = 0.001,
    export_dagmc: bool = True,
    add_graveyard: bool = True,
    export_mesh: bool = True,
    export_xdmf: bool = True,
    mesh_engine: str = "gmsh",
    mesh_size: float | None = None,
    mesh_min_size: float | None = None,
    mesh_max_size: float | None = None,
    mesh_order: int = 1,
    length_scale: float = 1.0,
    region_mesh_sizes: dict[str, float] | None = None,
) -> dict:
    """Rebuild only ``feature_ids`` of a ``.nuke-cad`` document via the result cache.

    Mirrors :func:`build_document` in validation, migration, curve handling,
    and artifact emission; only the feature execution differs (TS-planned
    dirty closure through ``feature_builder.build_document_shape_partial``,
    clean predecessors restored from cached B-rep blobs). The zip sidecar
    resolves inside ``cache_dir`` under the document stem
    (``<stem>.nuke-cache.zip``); without a usable dir every feature executes.
    Returns the stdout-JSON result dict with the unified
    tessellation and per-feature results.

    A grounded assembly section delegates to :func:`build_assembly` (its
    placed instances are not feature-cache addressable), so opening and
    editing an assembly document still renders the assembly.
    """
    document_file = Path(document_path).resolve()
    if not document_file.exists():
        return {"success": False, "error": f"Document not found: {document_path}"}

    if (
        not HAS_FEATURE_BUILDER
        or not HAS_SKETCH_BUILDER
        or feature_builder is None
        or sketch_builder is None
    ):
        return {
            "success": False,
            "error": "Document build requires build123d, which is not available in the active Python environment",
            "scriptPath": str(document_file),
        }

    if output_dir is None:
        output_dir = document_file.parent
    out_dir = Path(output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    _print_progress(f"Loading document: {document_file}")
    try:
        with document_file.open("r", encoding="utf-8") as fh:
            document = json.load(fh)
    except json.JSONDecodeError as exc:
        return {
            "success": False,
            "error": f"Failed to parse .nuke-cad document: {exc}",
            "scriptPath": str(document_file),
        }
    except Exception as exc:
        return {
            "success": False,
            "error": f"Failed to read document: {exc}",
            "traceback": traceback.format_exc(),
            "scriptPath": str(document_file),
        }

    if not isinstance(document, dict):
        return {
            "success": False,
            "error": ".nuke-cad document must be a JSON object",
            "scriptPath": str(document_file),
        }

    version = document.get("version")
    if version not in (1, 2, 3):
        return {
            "success": False,
            "error": f"Unsupported .nuke-cad schema version {version!r}; expected 1, 2, or 3",
            "scriptPath": str(document_file),
        }

    if version == 1:
        document = _migrate_v1_to_v2(document)
    if document.get("version") == 2:
        document = _migrate_v2_to_v3(document)

    ref_error = _validate_document_refs(document, document_file)
    if ref_error is not None:
        return ref_error

    design_error = _design_study_export_block(document, document_file, export_dagmc, export_mesh)
    if design_error is not None:
        return design_error

    assembly = document.get("assembly")
    if isinstance(assembly, dict) and assembly.get("groundedInstanceId"):
        # Assembly documents cannot use per-feature cache blobs; rebuild the
        # placed instances through the assembly pipeline instead of returning
        # an empty single-part result.
        return build_assembly(
            document_path,
            output_dir=output_dir,
            tolerance=tolerance,
            export_dagmc=export_dagmc,
            add_graveyard=add_graveyard,
            export_mesh=export_mesh,
            export_xdmf=export_xdmf,
            mesh_engine=mesh_engine,
            mesh_size=mesh_size,
            mesh_min_size=mesh_min_size,
            mesh_max_size=mesh_max_size,
            mesh_order=mesh_order,
            length_scale=length_scale,
            cache_dir=cache_dir,
            size_cap_mb=size_cap_mb,
            region_mesh_sizes=region_mesh_sizes,
        )

    curves = document.get("curves", [])
    has_curves = isinstance(curves, list) and len(curves) > 0

    # Curves are built before features so sweep/pipe features can consume the
    # fitted path wires; curves are independent of features, so the reorder is
    # safe. The tess `curves` stream is still populated when a feature build
    # fails because curve results are computed here, ahead of the feature loop.
    curve_results: dict[str, dict[str, Any]] = {}
    if has_curves:
        if not HAS_CURVE_BUILDER or curve_builder is None:
            return {
                "success": False,
                "error": "Document contains curves but the curve builder (OCP) is not available",
                "scriptPath": str(document_file),
            }
        _print_progress("Building curves")
        try:
            curve_results = curve_builder.build_curves(document)
        except curve_builder.CurveBuildError as exc:
            return {
                "success": False,
                "error": str(exc),
                "scriptPath": str(document_file),
            }
        except Exception as exc:
            return {
                "success": False,
                "error": f"Curve build failed: {exc}",
                "traceback": traceback.format_exc(),
                "scriptPath": str(document_file),
            }

    # The zip sidecar lives beside the document; the TS-provided cache dir
    # selects the directory (normally the document's own). Best-effort:
    # without a usable path the partial path simply executes everything.
    cache_path: str | None = None
    if cache_dir and HAS_DOC_CACHE and doc_cache is not None:
        try:
            cache_path = str(Path(cache_dir) / f"{document_file.stem}.nuke-cache.zip")
        except Exception:
            cache_path = None
    _print_progress("Building document features (partial)")
    with contextlib.ExitStack() as stack:
        # One load + one commit for the whole partial build: feature restores,
        # feature write-backs, and the doc tess blob share a single sidecar
        # session, so k dirty features no longer cost k decompressions + k
        # recompressions of an archive that also holds the doc tess blob.
        capacity = _size_cap_bytes(size_cap_mb)
        cache_batch: Any | None = None
        if cache_path and HAS_DOC_CACHE and doc_cache is not None:
            try:
                cache_store = (
                    doc_cache.DocCache(cache_path)
                    if capacity is None
                    else doc_cache.DocCache(cache_path, size_cap_bytes=capacity)
                )
                cache_batch = stack.enter_context(cache_store.batch(best_effort=True))
            except Exception:
                cache_batch = None
        try:
            build_result = feature_builder.build_document_shape_partial(
                document,
                list(feature_ids or []),
                curve_results=curve_results,
                cache_path=cache_path,
                size_cap_bytes=capacity,
                cache=cache_batch,
                document_dir=document_file.parent,
            )
        except (feature_builder.FeatureBuilderError, sketch_builder.SketchError) as exc:
            return {
                "success": False,
                "error": str(exc),
                "scriptPath": str(document_file),
            }
        except Exception as exc:
            return {
                "success": False,
                "error": f"Document build failed: {exc}",
                "traceback": traceback.format_exc(),
                "scriptPath": str(document_file),
            }

        shape = build_result.get("shape")
        if shape is None and not has_curves:
            return {
                "success": False,
                "error": "Document produced no solids; check feature results for failures",
                "scriptPath": str(document_file),
                "featureResults": build_result.get("featureResults", []),
                "referenceResults": build_result.get("referenceResults", []),
                "consumedBodies": build_result.get("consumedBodies", []),
                "warnings": build_result.get("warnings", []),
            }

        wrapped = getattr(shape, "wrapped", None) if shape is not None else None

        manifest, manifest_warnings = _load_manifest(document_file)
        manifest, _derived_material_volumes = _manifest_with_document_materials(document, manifest)
        if _derived_material_volumes:
            _write_merged_sidecar(document_file, manifest)
        manifest = _apply_region_mesh_sizes(manifest, region_mesh_sizes, manifest_warnings)
        tess_doc_hash = (
            _tess_doc_hash_for(document, tolerance, length_scale) if cache_path else None
        )
        result = _process_shape(
            wrapped,
            document_file,
            out_dir,
            document_file.stem,
            tolerance=tolerance,
            export_dagmc=export_dagmc,
            add_graveyard=add_graveyard,
            export_mesh=export_mesh,
            export_xdmf=export_xdmf,
            mesh_engine=mesh_engine,
            mesh_size=mesh_size,
            mesh_min_size=mesh_min_size,
            mesh_max_size=mesh_max_size,
            mesh_order=mesh_order,
            selector_map=build_result.get("selectorMap", {}),
            manifest=manifest,
            length_scale=length_scale,
            body_ids=build_result.get("solidBodyIds"),
            curve_results=curve_results,
            tess_cache_path=cache_path,
            tess_doc_hash=tess_doc_hash,
            tess_size_cap_bytes=capacity,
            tess_cache=cache_batch,
        )
        result["featureResults"] = build_result.get("featureResults", [])
        result["referenceResults"] = build_result.get("referenceResults", [])
        result["consumedBodies"] = build_result.get("consumedBodies", [])
        result["warnings"] = (
            (result.get("warnings") or []) + build_result.get("warnings", []) + manifest_warnings
        )
        return result


def inspect_import_source(
    source_path: str,
    source_unit: str | None = None,
    target_units: str | None = None,
    max_solids: int | None = None,
) -> dict:
    """Inspect an exchange source without building or writing artifacts.

    Read-only metadata pass for the import dialog: streams the source SHA-256
    and size, resolves the file/target units, and reports explorer-order solids
    (index, name, face count, volume, bbox, centre of mass). Returns the
    stdout-JSON result dict; ``success`` is False for missing/unreadable sources
    and malformed unit/cap inputs.
    """
    resolved_path = Path(source_path).resolve()
    try:
        source = exchange_reader.read_import_source(
            resolved_path,
            source_unit=source_unit,
            target_unit=target_units,
            max_solids=exchange_reader.DEFAULT_MAX_SOLIDS if max_solids is None else max_solids,
        )
    except exchange_reader.ExchangeReadError as exc:
        return {"success": False, "error": str(exc), "sourcePath": str(resolved_path)}
    except ValueError as exc:
        # Unknown units / invalid maxSolids surface as clear validation errors.
        return {"success": False, "error": str(exc), "sourcePath": str(resolved_path)}
    except Exception as exc:
        return {
            "success": False,
            "error": f"Import inspection failed: {exc}",
            "traceback": traceback.format_exc(),
            "sourcePath": str(resolved_path),
        }
    result = {"success": True, **source.to_dict(), "warnings": []}
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="nuke-cad geometry service")
    parser.add_argument(
        "script",
        nargs="?",
        default=None,
        help="Path to the build123d/CadQuery script, STEP file, or .nuke-cad document",
    )
    parser.add_argument("--from-step", action="store_true", help="Treat the input as a STEP file")
    parser.add_argument(
        "--from-document", action="store_true", help="Treat the input as a .nuke-cad document"
    )
    parser.add_argument(
        "--from-assembly",
        action="store_true",
        help="Build the input .nuke-cad document's assembly section",
    )
    parser.add_argument(
        "--from-drawing",
        action="store_true",
        help="Build a drawing sheet from the input .nuke-cad document's drawings block",
    )
    parser.add_argument(
        "--sheet-id",
        default=None,
        help="Drawing sheet id for --from-drawing (defaults to the first sheet)",
    )
    parser.add_argument(
        "--inspect-import",
        action="store_true",
        help=(
            "Inspect the positional STEP/IGES/BREP source and report hash/size/units/solids; "
            "writes no artifacts"
        ),
    )
    parser.add_argument(
        "--source-unit",
        default=None,
        help="Override the source file unit for --inspect-import (mm/cm/m)",
    )
    parser.add_argument(
        "--max-solids",
        type=int,
        default=None,
        help="Safety cap for --inspect-import solid counts (default: 500)",
    )
    parser.add_argument("--output-dir", default=None, help="Directory for output artifacts")
    parser.add_argument(
        "--partial-feature-ids",
        default=None,
        help=(
            "Comma-separated feature ids for a partial --from-document rebuild; "
            "clean predecessors reuse the result cache at --cache-dir"
        ),
    )
    parser.add_argument(
        "--cache-dir",
        default=None,
        help=(
            "Result-cache directory for document rebuilds "
            "(passed through opaquely; cache policy is owned by the TS orchestrator)"
        ),
    )
    parser.add_argument(
        "--size-cap-mb",
        type=float,
        default=None,
        help="Result-cache sidecar size cap in MiB (LRU eviction; default: backend default)",
    )
    # Internal child-process entry point used by build_geometry for isolated
    # script execution; not part of the public CLI.
    parser.add_argument("--exec-script", default=None, help=argparse.SUPPRESS)
    parser.add_argument("--exec-dir", default=None, help=argparse.SUPPRESS)
    parser.add_argument(
        "--tolerance",
        type=float,
        default=0.001,
        help="BRepMesh faceting tolerance (default: 0.001)",
    )
    parser.add_argument(
        "--max-display-triangles",
        type=float,
        default=None,
        help=(
            "Viewport triangle budget for STEP imports; relax the display "
            "tolerance from the loaded shape's bounding box before tessellating"
        ),
    )
    parser.add_argument(
        "--no-auto-tolerance",
        action="store_true",
        help=(
            "Keep the requested DAGMC faceting tolerance instead of relaxing it "
            "to diagonal/200 for large models; use for thin shells"
        ),
    )
    parser.add_argument(
        "--dagmc",
        action="store_true",
        help="Enable DAGMC .h5m export for --from-step imports (off by default there)",
    )
    parser.add_argument(
        "--no-dagmc",
        action="store_true",
        help="Skip DAGMC .h5m export",
    )
    parser.add_argument(
        "--no-graveyard",
        action="store_true",
        help="Do not auto-create a mat:graveyard bounding volume",
    )
    parser.add_argument(
        "--mesh",
        action="store_true",
        help="Enable FEM volume mesh export for --from-step imports (off by default there)",
    )
    parser.add_argument(
        "--no-mesh",
        action="store_true",
        help="Skip FEM volume mesh export",
    )
    parser.add_argument(
        "--export-xdmf",
        action="store_true",
        help="Enable XDMF volume/facet export alongside the FEM mesh (default on when mesh is on)",
    )
    parser.add_argument(
        "--no-export-xdmf",
        action="store_true",
        help="Skip XDMF volume/facet export",
    )
    parser.add_argument(
        "--mesh-engine",
        default="gmsh",
        choices=["gmsh", "netgen"],
        help="Volume meshing engine (default: gmsh)",
    )
    parser.add_argument("--mesh-size", type=float, default=None, help="Global target element size")
    parser.add_argument("--mesh-min-size", type=float, default=None, help="Minimum element size")
    parser.add_argument("--mesh-max-size", type=float, default=None, help="Maximum element size")
    parser.add_argument("--mesh-order", type=int, default=1, help="Element order (1 or 2)")
    parser.add_argument(
        "--region-mesh-sizes",
        default=None,
        help=(
            "JSON object mapping a region-manifest volume name (or selector) to a target "
            "element size in model units; unmatched keys warn and use the global size"
        ),
    )
    parser.add_argument(
        "--exterior-sideset",
        action="store_true",
        help="Add an 'exterior' side set over all boundary faces when the region manifest declares none",
    )
    parser.add_argument(
        "--length-scale",
        type=float,
        default=1.0,
        help="Scale factor applied to exported mesh vertices (default: 1.0; model units are cm)",
    )
    parser.add_argument(
        "--target-units",
        default=None,
        help=(
            "Target length units for --from-step imports and --inspect-import "
            "(mm/cm/m; unset adopts the file unit)"
        ),
    )
    parser.add_argument(
        "--script-timeout",
        type=float,
        default=DEFAULT_SCRIPT_TIMEOUT,
        help=f"User script execution timeout in seconds (default: {DEFAULT_SCRIPT_TIMEOUT:g})",
    )
    args = parser.parse_args()

    try:
        region_mesh_sizes = _parse_region_mesh_sizes(args.region_mesh_sizes)
    except ValueError as exc:
        parser.error(str(exc))

    if args.exec_script is not None:
        # Child-process mode: emit the protocol payload and exit.
        result = _execute_script_child(args.exec_script, args.exec_dir or ".")
        _emit_result(result)
        sys.exit(0 if result.get("success") else 1)

    if args.script is None:
        parser.error("the following arguments are required: script")

    if args.inspect_import:
        result = inspect_import_source(
            args.script,
            source_unit=args.source_unit,
            target_units=args.target_units,
            max_solids=args.max_solids,
        )
    elif args.from_step:
        # STEP imports skip DAGMC/mesh export unless explicitly requested.
        result = import_step_file(
            args.script,
            output_dir=args.output_dir,
            tolerance=args.tolerance,
            max_display_triangles=args.max_display_triangles,
            export_dagmc=args.dagmc and not args.no_dagmc,
            add_graveyard=not args.no_graveyard,
            export_mesh=args.mesh and not args.no_mesh,
            export_xdmf=not args.no_export_xdmf,
            mesh_engine=args.mesh_engine,
            mesh_size=args.mesh_size,
            mesh_min_size=args.mesh_min_size,
            mesh_max_size=args.mesh_max_size,
            mesh_order=args.mesh_order,
            length_scale=args.length_scale,
            target_units=args.target_units,
            auto_adjust_tolerance=not args.no_auto_tolerance,
            include_exterior_sideset=args.exterior_sideset,
            region_mesh_sizes=region_mesh_sizes,
        )
    elif args.from_assembly:
        result = build_assembly(
            args.script,
            output_dir=args.output_dir,
            tolerance=args.tolerance,
            export_dagmc=not args.no_dagmc,
            add_graveyard=not args.no_graveyard,
            export_mesh=not args.no_mesh,
            export_xdmf=not args.no_export_xdmf,
            mesh_engine=args.mesh_engine,
            mesh_size=args.mesh_size,
            mesh_min_size=args.mesh_min_size,
            mesh_max_size=args.mesh_max_size,
            mesh_order=args.mesh_order,
            length_scale=args.length_scale,
            cache_dir=args.cache_dir,
            size_cap_mb=args.size_cap_mb,
            auto_adjust_tolerance=not args.no_auto_tolerance,
            include_exterior_sideset=args.exterior_sideset,
            region_mesh_sizes=region_mesh_sizes,
        )
    elif args.from_drawing:
        result = build_drawing(
            args.script,
            sheet_id=args.sheet_id,
            output_dir=args.output_dir,
        )
    elif args.from_document:
        if args.partial_feature_ids is not None:
            result = build_document_partial(
                args.script,
                [fid.strip() for fid in args.partial_feature_ids.split(",") if fid.strip()],
                cache_dir=args.cache_dir,
                size_cap_mb=args.size_cap_mb,
                output_dir=args.output_dir,
                tolerance=args.tolerance,
                export_dagmc=not args.no_dagmc,
                add_graveyard=not args.no_graveyard,
                export_mesh=not args.no_mesh,
                export_xdmf=not args.no_export_xdmf,
                mesh_engine=args.mesh_engine,
                mesh_size=args.mesh_size,
                mesh_min_size=args.mesh_min_size,
                mesh_max_size=args.mesh_max_size,
                mesh_order=args.mesh_order,
                length_scale=args.length_scale,
                region_mesh_sizes=region_mesh_sizes,
            )
        else:
            result = build_document(
                args.script,
                size_cap_mb=args.size_cap_mb,
                output_dir=args.output_dir,
                tolerance=args.tolerance,
                export_dagmc=not args.no_dagmc,
                add_graveyard=not args.no_graveyard,
                export_mesh=not args.no_mesh,
                export_xdmf=not args.no_export_xdmf,
                mesh_engine=args.mesh_engine,
                mesh_size=args.mesh_size,
                mesh_min_size=args.mesh_min_size,
                mesh_max_size=args.mesh_max_size,
                mesh_order=args.mesh_order,
                length_scale=args.length_scale,
                cache_dir=args.cache_dir,
                auto_adjust_tolerance=not args.no_auto_tolerance,
                include_exterior_sideset=args.exterior_sideset,
                region_mesh_sizes=region_mesh_sizes,
            )
    else:
        result = build_geometry(
            args.script,
            output_dir=args.output_dir,
            tolerance=args.tolerance,
            export_dagmc=not args.no_dagmc,
            add_graveyard=not args.no_graveyard,
            export_mesh=not args.no_mesh,
            export_xdmf=not args.no_export_xdmf,
            mesh_engine=args.mesh_engine,
            mesh_size=args.mesh_size,
            mesh_min_size=args.mesh_min_size,
            mesh_max_size=args.mesh_max_size,
            mesh_order=args.mesh_order,
            script_timeout=args.script_timeout,
            length_scale=args.length_scale,
            auto_adjust_tolerance=not args.no_auto_tolerance,
            include_exterior_sideset=args.exterior_sideset,
            region_mesh_sizes=region_mesh_sizes,
        )
    _emit_result(result)
    sys.exit(0 if result.get("success") else 1)


if __name__ == "__main__":
    main()

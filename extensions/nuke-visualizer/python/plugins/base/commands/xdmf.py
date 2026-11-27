# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Headless XDMF/VTKHDF/VTX conversion, series, and probe commands (no server).

Exposes ``plugins.base.lib.xdmf`` as ``base.convert-xdmf``,
``base.xdmf-series`` and ``base.xdmf-probe`` so the native viewer can open
FESTIM field exports (``.xdmf``, ``.vtkhdf``, ``.bp``) without a
visualization server. ``base.convert-xdmf`` converts temporal files at their
latest step to legacy ASCII VTK; ``base.xdmf-series`` emits the shared
time-slider payload so the same file can be stepped through every exported
time; ``base.xdmf-probe`` samples full-resolution fields at chosen points
for every step.
"""

import json
import sys

from nuke_viz.plugin import arg, command


@command("base.convert-xdmf", help="Convert an XDMF/VTKHDF/VTX file to legacy ASCII VTK")
@arg("--file", required=True, help="Path to the input .xdmf/.xmf, .vtkhdf, or .bp directory")
def cmd_convert_xdmf(args):
    """Convert an XDMF/VTKHDF/VTX file to legacy ASCII VTK."""
    try:
        from plugins.base.lib.xdmf import convert_xdmf_to_vtk_cached
    except ImportError as e:
        print(f'{{"error": "XDMF library not available: {e}"}}', file=sys.stderr)
        return 1

    try:
        result = convert_xdmf_to_vtk_cached(args.file, use_cache=True)
    except Exception as e:
        print(json.dumps({"error": str(e)}), file=sys.stderr)
        return 1

    print(json.dumps(result))
    return 0


@command(
    "base.xdmf-series",
    help="Extract an XDMF/VTKHDF/VTX time series to headless JSON (no server)",
)
@arg("--file", required=True, help="Path to the input .xdmf/.xmf, .vtkhdf, or .bp directory")
@arg("--max-steps", type=int, help="Maximum number of time steps to extract (default: all)")
@arg("--max-points", type=int, default=5000, help="Max decimated mesh nodes stored per step")
def cmd_xdmf_series(args):
    """Extract an XDMF/VTKHDF/VTX transient series as JSON on stdout."""
    try:
        from plugins.base.lib.xdmf import extract_xdmf_series, json_default
    except ImportError as e:
        print(f'{{"error": "XDMF series library not available: {e}"}}', file=sys.stderr)
        return 1

    try:
        result = extract_xdmf_series(
            args.file,
            max_steps=args.max_steps,
            max_points=args.max_points,
        )
        print(json.dumps(result, default=json_default))
        return 0
    except Exception as e:
        print(json.dumps({"error": str(e)}), file=sys.stderr)
        return 1


@command(
    "base.xdmf-probe",
    help="Sample full-resolution XDMF/VTKHDF/VTX fields at 3D points for every step",
)
@arg("--file", required=True, help="Path to the input .xdmf/.xmf, .vtkhdf, or .bp directory")
@arg(
    "--points",
    required=True,
    help="JSON array of [x, y, z] points (1-256 triples)",
)
@arg("--arrays", help="Comma-separated point-data array names (default: all point arrays)")
def cmd_xdmf_probe(args):
    """Probe full-resolution fields at points across every exported time."""
    try:
        from plugins.base.lib.xdmf import json_default, probe_xdmf_field
    except ImportError as e:
        print(f'{{"error": "XDMF probe library not available: {e}"}}', file=sys.stderr)
        return 1

    try:
        points = json.loads(args.points)
    except (TypeError, ValueError):
        print(
            json.dumps({"error": "--points must be a JSON array of [x, y, z] triples"}),
            file=sys.stderr,
        )
        return 1
    arrays = None
    if args.arrays is not None:
        arrays = [name.strip() for name in args.arrays.split(",") if name.strip()] or None

    try:
        result = probe_xdmf_field(args.file, points, arrays=arrays)
        print(json.dumps(result, default=json_default))
        return 0
    except Exception as e:
        print(json.dumps({"error": str(e)}), file=sys.stderr)
        return 1

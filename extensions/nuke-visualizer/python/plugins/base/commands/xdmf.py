# Copyright (C) 2026 NukeHub and others.
# SPDX-License-Identifier: BSD-2-Clause
"""Headless XDMF/VTKHDF/VTX conversion command (no server).

Exposes ``plugins.base.lib.xdmf`` as ``base.convert-xdmf`` so the native
viewer can open FESTIM field exports (``.xdmf``, ``.vtkhdf``, ``.bp``)
without a visualization server. Temporal files convert their latest step
to legacy ASCII VTK; the JSON series extractor
(``extract_xdmf_series``) covers the time-slider shape for the same files.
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

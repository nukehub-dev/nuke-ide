#!/usr/bin/env python3
# *****************************************************************************
# Copyright (C) 2026 NukeHub and others.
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

"""Local Jupyter kernel helper for native notebooks.

Runs under the selected target interpreter in isolated mode::

    python -I notebook_helper.py --cwd <dir> --runtime-root <private-dir>

The helper speaks length-prefixed UTF-8 JSON frames (4-byte big-endian length)
on stdin/stdout only. Kernel stdout/stderr go to ``DEVNULL`` so cell output can
never corrupt the protocol. Jupyter runtime files live inside the private
0700 runtime directory and are removed on shutdown. Pure framing and output
translation helpers are importable without ``jupyter_client``/``ipykernel`` so
the unit suite runs in the minimal pytest profile.
"""

from __future__ import annotations

import argparse
import ast
import asyncio
import base64
import importlib.metadata
import importlib.util
import json
import math
import os
import platform
import re
import signal
import struct
import subprocess
import sys
import threading
import uuid
from collections.abc import Callable
from typing import Any

PROTOCOL_VERSION = 1

# Mirrors NOTEBOOK_LIMITS in src/common/nuke-notebook-protocol.ts.
MAX_FRAME_BYTES = 16 * 1024 * 1024
MAX_RICH_ITEM_BYTES = 8 * 1024 * 1024
MAX_CELL_OUTPUT_BYTES = 16 * 1024 * 1024
MAX_SOURCE_BYTES = 1024 * 1024
MAX_INPUT_BYTES = 64 * 1024
MAX_INPUT_PROMPT_CHARS = 512
MAX_METADATA_BYTES = 64 * 1024
MAX_STREAM_BUFFER_BYTES = 4096
EVENT_FRAME_OVERHEAD = 96 * 1024

# Mirrors NOTEBOOK_VARIABLE_LIMITS in src/common/nuke-notebook-protocol.ts.
VARIABLE_INSPECT_MAX_ROWS = 100
VARIABLE_INSPECT_MAX_NAME_LENGTH = 80
VARIABLE_INSPECT_MAX_RESPONSE_BYTES = 64 * 1024
VARIABLE_INSPECT_TIMEOUT = 2.0
VARIABLE_INSPECT_TAG = "nuke-variables-v2"
VARIABLE_INSPECT_TYPES = frozenset(
    {
        "bool",
        "int",
        "float",
        "complex",
        "str",
        "bytes",
        "list",
        "tuple",
        "dict",
        "set",
        "frozenset",
        "NoneType",
        "object",
    }
)
VARIABLE_DETAIL_KINDS = frozenset({"value", "array", "table", "summary", "missing"})
VARIABLE_DETAIL_MAX_TEXT = 4000
VARIABLE_DETAIL_MAX_ARRAY_SIDE = 32
VARIABLE_DETAIL_MAX_SERIES_VALUES = 256
VARIABLE_DETAIL_MAX_TABLE_ROWS = 12
VARIABLE_DETAIL_MAX_TABLE_COLUMNS = 8


# Fixed expression evaluated through Jupyter's user_expressions channel with an
# empty silent execute request. That request adds no notebook history or
# notebook events, but registered IPython execute hooks such as post_execute
# may run. The expression reads only namespace keys and safe bounded previews:
# exact built-in primitives/containers, and exact ndarray/DataFrame/Series types
# when those libraries are already loaded. Unsupported types get a passive
# "object" label without reading custom type attributes. It never calls
# arbitrary user hooks or iterates user objects. Unsupported key names are
# filtered before sorting and slicing so they cannot crowd out valid rows.
def build_variable_inspection_expression() -> str:
    coarse = (
        "lambda v: ("
        "'NoneType' if v is None else "
        "'bool' if b.type(v) is b.bool else "
        "'int' if b.type(v) is b.int else "
        "'float' if b.type(v) is b.float else "
        "'complex' if b.type(v) is b.complex else "
        "'str' if b.type(v) is b.str else "
        "'bytes' if b.type(v) is b.bytes else "
        "'list' if b.type(v) is b.list else "
        "'tuple' if b.type(v) is b.tuple else "
        "'dict' if b.type(v) is b.dict else "
        "'set' if b.type(v) is b.set else "
        "'frozenset' if b.type(v) is b.frozenset else "
        "'object')"
    )
    type_name = (
        "lambda v: (lambda t: "
        "'NoneType' if t is b.type(None) else "
        "'bool' if t is b.bool else "
        "'int' if t is b.int else "
        "'float' if t is b.float else "
        "'complex' if t is b.complex else "
        "'str' if t is b.str else "
        "'bytes' if t is b.bytes else "
        "'list' if t is b.list else "
        "'tuple' if t is b.tuple else "
        "'dict' if t is b.dict else "
        "'set' if t is b.set else "
        "'frozenset' if t is b.frozenset else "
        "'ndarray' if np is not None and t is np.ndarray else "
        "'DataFrame' if pd is not None and t is pd.DataFrame else "
        "'Series' if pd is not None and t is pd.Series else "
        "'object')(b.type(v))"
    )
    preview = (
        "lambda v, t: ("
        "'None' if v is None else "
        "b.repr(v)[:60] if t is b.bool or t is b.int or t is b.float or t is b.complex else "
        "(b.repr(v[:40]) + ('...' if b.len(v) > 40 else '')) if t is b.str else "
        "('<%d bytes>' % b.len(v)) if t is b.bytes else "
        "('%d items' % b.len(v)) if t is b.list or t is b.tuple or t is b.set or t is b.frozenset else "
        "('%d entries' % b.len(v)) if t is b.dict else "
        "('(' + ', '.join(b.map(b.str, v.shape)) + ') ' + b.str(v.dtype)) "
        "if np is not None and t is np.ndarray else "
        "(' \u00d7 '.join(b.map(b.str, v.shape))) if pd is not None and t is pd.DataFrame else "
        "('%d values' % b.len(v)) if pd is not None and t is pd.Series else "
        "'object')"
    )
    return (
        "(lambda b, shell, sys, np, pd: (lambda coarse, tname, preview: "
        "(lambda candidates: (lambda names: ["
        "'nuke-variables-v2', b.len(candidates), "
        "b.len(names) > 100 or b.len(candidates) > b.len(names), "
        "[(name, coarse(shell.user_ns[name]), tname(shell.user_ns[name]), "
        "preview(shell.user_ns[name], b.type(shell.user_ns[name]))) "
        "for name in names[:100]]])("
        "b.sorted(name for name in candidates if b.len(name) > 0 and b.len(name) <= 80 "
        "and b.all(b.ord(c) >= 32 and b.ord(c) != 127 for c in name))"
        "))("
        "[name for name in shell.user_ns.keys() if b.type(name) is b.str "
        "and name[:1] != '_' and name not in ('In', 'Out', 'get_ipython', 'open', 'quit', 'exit')]"
        f"))({coarse}, {type_name}, {preview}))("
        "__builtins__, __builtins__.__import__('IPython').get_ipython(), "
        "__builtins__.__import__('sys'), __builtins__.__import__('sys').modules.get('numpy'), "
        "__builtins__.__import__('sys').modules.get('pandas'))"
    )


VARIABLE_INSPECTION_EXPRESSION = build_variable_inspection_expression()


# Detail expression evaluated through the same fixed silent request. Builtins are
# read only through captured `b.*` (never bare names that notebook variables can
# shadow), scalar/array values are bounded before conversion, and pandas previews
# read bounded position/value slices without container slicing that deep-copies
# attrs or materializing the full dataset.
def build_variable_detail_expression(name: str) -> str:
    """Build the fixed, bounded detail expression for one existing variable name."""
    quoted = repr(name)
    large_integer_text = (
        "Integer values exceed the JavaScript safe integer range; numeric preview disabled."
    )
    tname = (
        "lambda t: ("
        "'NoneType' if t is b.type(None) else "
        "'bool' if t is b.bool else "
        "'int' if t is b.int else "
        "'float' if t is b.float else "
        "'complex' if t is b.complex else "
        "'str' if t is b.str else "
        "'bytes' if t is b.bytes else "
        "'list' if t is b.list else "
        "'tuple' if t is b.tuple else "
        "'dict' if t is b.dict else "
        "'set' if t is b.set else "
        "'frozenset' if t is b.frozenset else "
        "'ndarray' if np is not None and t is np.ndarray else "
        "'DataFrame' if pd is not None and t is pd.DataFrame else "
        "'Series' if pd is not None and t is pd.Series else "
        "'object')"
    )
    int_unsafe = "lambda x: b.type(x) is b.int and (x < -9007199254740991 or x > 9007199254740991)"
    safe_num = (
        "lambda x: x if (b.type(x) is b.int and -9007199254740991 <= x <= 9007199254740991) "
        "or (b.type(x) is b.float and math.isfinite(x)) else None"
    )
    safe_cell = (
        "lambda x: None if x is None else (lambda x_type: "
        "x if x_type is b.bool else "
        "x if x_type is b.int and -9007199254740991 <= x <= 9007199254740991 else "
        "b.str(x)[:200] if x_type is b.int else "
        "(x if math.isfinite(x) else None) if x_type is b.float else "
        "x[:200] if x_type is b.str else "
        "b.repr(x)[:200] if x_type is b.complex else "
        "'<unsupported>')(b.type(x))"
    )
    cell_cut = (
        "lambda x: (lambda x_type: "
        "b.len(b.str(x)) > 200 if x_type is b.int "
        "and not (-9007199254740991 <= x <= 9007199254740991) else "
        "b.len(x) > 200 if x_type is b.str else "
        "b.len(b.repr(x)) > 200 if x_type is b.complex else "
        "False)(b.type(x))"
    )
    safe_label = (
        "lambda c: (lambda c_type: "
        "c[:120] if c_type is b.str else "
        "b.str(c)[:120] if c_type is b.bool or c_type is b.int "
        "or c_type is b.float or c_type is b.complex else "
        "'<column>')(b.type(c))"
    )
    label_cut = (
        "lambda c: (lambda c_type: "
        "b.len(c) > 120 if c_type is b.str else "
        "b.len(b.str(c)) > 120 if c_type is b.bool or c_type is b.int "
        "or c_type is b.float or c_type is b.complex else "
        "False)(b.type(c))"
    )
    ndarray_body = (
        "(lambda raw: "
        "json.dumps({'name': name, 'typeName': 'ndarray', 'kind': 'array', "
        "'shape': shape, 'dtype': dtype, 'values': [safe_num(x) for x in raw], "
        "'truncated': shape[0] > 256}, ensure_ascii=False, separators=(',', ':')) "
        "if not b.any(int_unsafe(x) for x in raw) else "
        "json.dumps({'name': name, 'typeName': 'ndarray', 'kind': 'summary', "
        "'shape': shape, 'dtype': dtype, 'text': '"
        + large_integer_text
        + "'}, ensure_ascii=False, separators=(',', ':'))"
        ")(v[:256].tolist()) "
        "if b.len(shape) == 1 and kind in 'iu' else "
        "(lambda raw: json.dumps({'name': name, 'typeName': 'ndarray', 'kind': 'array', "
        "'shape': shape, 'dtype': dtype, 'values': [safe_num(x) for x in raw], "
        "'truncated': shape[0] > 256}, ensure_ascii=False, separators=(',', ':'))"
        ")(v[:256].tolist()) "
        "if b.len(shape) == 1 and kind == 'f' else "
        "(lambda raw: "
        "json.dumps({'name': name, 'typeName': 'ndarray', 'kind': 'array', "
        "'shape': shape, 'dtype': dtype, "
        "'grid': [[safe_num(x) for x in row] for row in raw], "
        "'truncated': shape[0] > 32 or shape[1] > 32}, "
        "ensure_ascii=False, separators=(',', ':')) "
        "if not b.any(int_unsafe(x) for row in raw for x in row) else "
        "json.dumps({'name': name, 'typeName': 'ndarray', 'kind': 'summary', "
        "'shape': shape, 'dtype': dtype, 'text': '"
        + large_integer_text
        + "'}, ensure_ascii=False, separators=(',', ':'))"
        ")(v[:32, :32].tolist()) "
        "if b.len(shape) == 2 and kind in 'iu' else "
        "(lambda raw: json.dumps({'name': name, 'typeName': 'ndarray', 'kind': 'array', "
        "'shape': shape, 'dtype': dtype, "
        "'grid': [[safe_num(x) for x in row] for row in raw], "
        "'truncated': shape[0] > 32 or shape[1] > 32}, "
        "ensure_ascii=False, separators=(',', ':'))"
        ")(v[:32, :32].tolist()) "
        "if b.len(shape) == 2 and kind == 'f' else "
        "json.dumps({'name': name, 'typeName': 'ndarray', 'kind': 'summary', "
        "'shape': shape, 'dtype': dtype, "
        "'text': '(' + ', '.join(b.map(b.str, shape)) + ') ' + dtype}, "
        "ensure_ascii=False, separators=(',', ':'))"
    )
    ndarray_expr = (
        "(lambda shape, dtype, kind: "
        + ndarray_body
        + ")([b.int(x) for x in v.shape], b.str(v.dtype), v.dtype.kind)"
    )
    dataframe_expr = (
        "(lambda columns, shape: "
        "(lambda row_count, col_count: "
        "(lambda cols: json.dumps({"
        "'name': name, 'typeName': 'DataFrame', 'kind': 'table', "
        "'columns': [safe_label(c) for c in columns], "
        "'rows': [[safe_cell(cols[c][r]) for c in b.range(col_count)] "
        "for r in b.range(row_count)], "
        "'totalRows': shape[0], 'totalColumns': shape[1], "
        "'truncated': shape[0] > 12 or shape[1] > 8 or "
        "b.any(label_cut(c) for c in columns) or "
        "b.any(cell_cut(cols[c][r]) for c in b.range(col_count) "
        "for r in b.range(row_count))}, "
        "ensure_ascii=False, separators=(',', ':')))"
        "([v._get_column_array(j)[:row_count].tolist() for j in b.range(col_count)]))"
        "(b.min(shape[0], 12), b.min(shape[1], 8)))"
        "(b.list(v.columns[:8]), [b.int(x) for x in v.shape])"
    )
    series_int_expr = (
        "(lambda raw: "
        "json.dumps({'name': name, 'typeName': 'Series', 'kind': 'array', "
        "'shape': [b.len(v)], 'dtype': b.str(v.dtype), "
        "'values': [safe_num(x) for x in raw], 'truncated': b.len(v) > 256}, "
        "ensure_ascii=False, separators=(',', ':')) "
        "if not b.any(int_unsafe(x) for x in raw) else "
        "json.dumps({'name': name, 'typeName': 'Series', 'kind': 'summary', "
        "'shape': [b.len(v)], 'dtype': b.str(v.dtype), 'text': '"
        + large_integer_text
        + "'}, ensure_ascii=False, separators=(',', ':'))"
        ")(v._values[:256].tolist())"
    )
    series_float_expr = (
        "(lambda raw: json.dumps({'name': name, 'typeName': 'Series', 'kind': 'array', "
        "'shape': [b.len(v)], 'dtype': b.str(v.dtype), 'values': [safe_num(x) for x in raw], "
        "'truncated': b.len(v) > 256}, ensure_ascii=False, separators=(',', ':'))"
        ")(v._values[:256].tolist())"
    )
    series_summary_expr = (
        "json.dumps({'name': name, 'typeName': 'Series', 'kind': 'summary', 'shape': [b.len(v)], "
        "'dtype': b.str(v.dtype), 'text': '%d values' % b.len(v)}, "
        "ensure_ascii=False, separators=(',', ':'))"
    )
    fallback_summary_expr = (
        "json.dumps({'name': name, 'typeName': tname(t), 'kind': 'summary', "
        "'text': '<' + tname(t) + '>'}, ensure_ascii=False, separators=(',', ':'))"
    )
    return (
        "(lambda b, shell, sys, np, pd, json, math, name: "
        "(lambda safe_num, safe_cell, cell_cut, safe_label, label_cut, int_unsafe, tname: "
        "(lambda present, v: "
        "json.dumps({'name': name, 'kind': 'missing'}, ensure_ascii=False, separators=(',', ':')) "
        "if not present else "
        "(lambda t: ("
        "json.dumps({'name': name, 'typeName': 'NoneType', 'kind': 'value', 'text': 'None'}, "
        "ensure_ascii=False, separators=(',', ':')) if v is None else "
        "(lambda rep: json.dumps({'name': name, 'typeName': tname(t), 'kind': 'value', "
        "'text': rep[:4000], 'truncated': b.len(rep) > 4000}, "
        "ensure_ascii=False, separators=(',', ':')))(b.repr(v)) "
        "if t is b.bool or t is b.int or t is b.float or t is b.complex "
        "or t is b.str or t is b.bytes else "
        "(lambda is_np, is_df, is_series: ("
        + ndarray_expr
        + " if is_np else "
        + dataframe_expr
        + " if is_df else "
        + series_int_expr
        + " if is_series and v.dtype.kind in 'iu' else "
        + series_float_expr
        + " if is_series and v.dtype.kind == 'f' else "
        + series_summary_expr
        + " if is_series else "
        + fallback_summary_expr
        + "))(np is not None and t is np.ndarray, "
        "pd is not None and t is pd.DataFrame, pd is not None and t is pd.Series)"
        "))(b.type(v))"
        ")(name in shell.user_ns, shell.user_ns.get(name))"
        f")({safe_num}, {safe_cell}, {cell_cut}, {safe_label}, {label_cut}, {int_unsafe}, {tname})"
        ")(__builtins__, "
        "__builtins__.__import__('IPython').get_ipython(), __builtins__.__import__('sys'), "
        "__builtins__.__import__('sys').modules.get('numpy'), "
        "__builtins__.__import__('sys').modules.get('pandas'), "
        "__builtins__.__import__('json'), __builtins__.__import__('math'), "
        f"{quoted})"
    )


STDOUT_MIME = "application/vnd.code.notebook.stdout"
STDERR_MIME = "application/vnd.code.notebook.stderr"
ERROR_MIME = "application/vnd.code.notebook.error"
TRUNCATION_TEXT = "[Output truncated: display limit reached]\n"
BINARY_IMAGE_MIMES = frozenset(
    {
        "image/png",
        "image/jpeg",
        "image/gif",
        "image/webp",
        "image/bmp",
    }
)


class FrameError(Exception):
    """Bounded framing error; never carries payload bytes."""


class InspectVariablesError(Exception):
    """Bounded failure for explicit fixed-request variable inspection."""

    def __init__(
        self, code: str, message: str, *, retryable: bool = False, terminal: bool = False
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable
        self.terminal = terminal


def parse_variable_summary_literal(text: str) -> tuple[list[dict[str, str]], int, bool]:
    """Validate a kernel evaluation result and return bounded name/type rows."""
    if not isinstance(text, str):
        raise InspectVariablesError(
            "unsupported", "Variable inspection is not supported by this kernel."
        )
    if len(text.encode("utf-8")) > VARIABLE_INSPECT_MAX_RESPONSE_BYTES:
        raise InspectVariablesError(
            "outputLimited",
            "Variable summary exceeded the size limit.",
            retryable=True,
            terminal=False,
        )
    try:
        parsed = ast.literal_eval(text)
    except Exception:
        raise InspectVariablesError(
            "unsupported", "Variable inspection is not supported by this kernel."
        ) from None
    if not isinstance(parsed, (list, tuple)) or len(parsed) != 4:
        raise InspectVariablesError(
            "unsupported", "Variable inspection returned an invalid summary."
        )
    tag, total, truncated, rows = parsed
    if (
        tag not in ("nuke-variables-v1", VARIABLE_INSPECT_TAG)
        or type(total) is not int
        or total < 0
        or type(truncated) is not bool
        or not isinstance(rows, (list, tuple))
    ):
        raise InspectVariablesError(
            "unsupported", "Variable inspection returned an invalid summary."
        )
    row_length = 2 if tag == "nuke-variables-v1" else 4
    variables: list[dict[str, str]] = []
    skipped_unsupported_name = False
    for row in rows[:VARIABLE_INSPECT_MAX_ROWS]:
        if not isinstance(row, (list, tuple)) or len(row) != row_length:
            raise InspectVariablesError(
                "unsupported", "Variable inspection returned an invalid summary."
            )
        name, type_label = row[0], row[1]
        if (
            type(name) is not str
            or type(type_label) is not str
            or type_label not in VARIABLE_INSPECT_TYPES
        ):
            raise InspectVariablesError(
                "unsupported", "Variable inspection returned an invalid summary."
            )
        if (
            not name
            or len(name) > VARIABLE_INSPECT_MAX_NAME_LENGTH
            or any(ord(char) < 32 or ord(char) == 127 for char in name)
        ):
            skipped_unsupported_name = True
            continue
        entry: dict[str, str] = {"name": name, "type": type_label}
        if row_length == 4:
            type_name, preview = row[2], row[3]
            if (
                type(type_name) is not str
                or not type_name
                or len(type_name) > 64
                or type(preview) is not str
                or len(preview) > 160
                or any(ord(char) < 32 or ord(char) == 127 for char in type_name + preview)
            ):
                raise InspectVariablesError(
                    "unsupported", "Variable inspection returned an invalid summary."
                )
            entry["typeName"] = type_name
            entry["preview"] = preview
        variables.append(entry)
    if total < len(variables):
        raise InspectVariablesError(
            "unsupported", "Variable inspection returned an invalid summary."
        )
    truncated_flag = (
        bool(truncated)
        or skipped_unsupported_name
        or total > len(variables)
        or len(rows) > VARIABLE_INSPECT_MAX_ROWS
    )
    return variables, total, truncated_flag


def parse_variable_detail_literal(text: str) -> dict[str, Any]:
    """Validate one bounded variable detail JSON result encoded as a Python literal."""
    if not isinstance(text, str) or len(text.encode("utf-8")) > VARIABLE_INSPECT_MAX_RESPONSE_BYTES:
        raise InspectVariablesError(
            "outputLimited",
            "Variable detail exceeded the size limit.",
            retryable=True,
            terminal=False,
        )
    try:
        encoded = ast.literal_eval(text)
        parsed = json.loads(encoded) if isinstance(encoded, str) else None
    except Exception:
        parsed = None
    if not isinstance(parsed, dict):
        raise InspectVariablesError(
            "unsupported", "Variable detail is not supported by this kernel."
        )
    if parsed.get("kind") == "missing":
        return {"name": parsed.get("name", ""), "kind": "missing"}
    name = parsed.get("name")
    kind = parsed.get("kind")
    if (
        not isinstance(name, str)
        or not name
        or len(name) > VARIABLE_INSPECT_MAX_NAME_LENGTH
        or kind not in VARIABLE_DETAIL_KINDS
    ):
        raise InspectVariablesError("unsupported", "Variable detail returned an invalid summary.")
    result: dict[str, Any] = {"name": name, "kind": kind}
    type_name = parsed.get("typeName")
    if isinstance(type_name, str) and 0 < len(type_name) <= 64:
        result["typeName"] = type_name
    if kind == "value":
        text_value = parsed.get("text")
        if not isinstance(text_value, str) or len(text_value) > VARIABLE_DETAIL_MAX_TEXT:
            raise InspectVariablesError("unsupported", "Variable detail returned an invalid value.")
        result["text"] = text_value
        result["truncated"] = parsed.get("truncated") is True
        return result
    if kind == "summary":
        text_value = parsed.get("text")
        if not isinstance(text_value, str) or len(text_value) > VARIABLE_DETAIL_MAX_TEXT:
            raise InspectVariablesError(
                "unsupported", "Variable detail returned an invalid summary."
            )
        result["text"] = text_value
        shape = parsed.get("shape")
        if shape is not None:
            if (
                not isinstance(shape, list)
                or len(shape) > 8
                or any(type(dim) is not int or dim < 0 or dim > 1_000_000_000 for dim in shape)
            ):
                raise InspectVariablesError(
                    "unsupported", "Variable detail returned an invalid summary."
                )
            result["shape"] = shape
        dtype = parsed.get("dtype")
        if isinstance(dtype, str) and len(dtype) <= 64:
            result["dtype"] = dtype
        result["truncated"] = parsed.get("truncated") is True
        return result
    if kind == "array":
        shape = parsed.get("shape")
        if (
            not isinstance(shape, list)
            or not shape
            or len(shape) > 8
            or any(type(dim) is not int or dim < 0 or dim > 1_000_000_000 for dim in shape)
        ):
            raise InspectVariablesError(
                "unsupported", "Variable detail returned an invalid array shape."
            )
        result["shape"] = shape
        if isinstance(parsed.get("dtype"), str) and len(parsed["dtype"]) <= 64:
            result["dtype"] = parsed["dtype"]
        if "values" in parsed:
            values = parsed.get("values")
            if not isinstance(values, list) or len(values) > VARIABLE_DETAIL_MAX_SERIES_VALUES:
                raise InspectVariablesError(
                    "unsupported", "Variable detail returned invalid array values."
                )
            if any(
                value is not None and (type(value) not in (int, float) or not math.isfinite(value))
                for value in values
            ):
                raise InspectVariablesError(
                    "unsupported", "Variable detail returned invalid array values."
                )
            result["values"] = values
        if "grid" in parsed:
            grid = parsed.get("grid")
            if (
                not isinstance(grid, list)
                or len(grid) > VARIABLE_DETAIL_MAX_ARRAY_SIDE
                or any(
                    not isinstance(row, list)
                    or len(row) > VARIABLE_DETAIL_MAX_ARRAY_SIDE
                    or any(
                        value is not None
                        and (type(value) not in (int, float) or not math.isfinite(value))
                        for value in row
                    )
                    for row in grid
                )
            ):
                raise InspectVariablesError(
                    "unsupported", "Variable detail returned invalid array values."
                )
            result["grid"] = grid
        result["truncated"] = parsed.get("truncated") is True
        return result
    if kind == "table":
        columns = parsed.get("columns")
        rows = parsed.get("rows")
        if (
            not isinstance(columns, list)
            or len(columns) > VARIABLE_DETAIL_MAX_TABLE_COLUMNS * 2
            or not isinstance(rows, list)
            or len(rows) > VARIABLE_DETAIL_MAX_TABLE_ROWS * 2
            or any(
                not isinstance(row, list) or len(row) > VARIABLE_DETAIL_MAX_TABLE_COLUMNS * 2
                for row in rows
            )
            or any(
                cell is not None
                and (
                    type(cell) not in (str, int, float, bool)
                    or (type(cell) is str and len(cell) > 200)
                    or (type(cell) is float and not math.isfinite(cell))
                )
                for row in rows
                for cell in row
            )
        ):
            raise InspectVariablesError(
                "unsupported", "Variable detail returned an invalid table preview."
            )
        normalized_columns: list[str] = []
        for column in columns:
            if type(column) is str:
                if len(column) > 120:
                    raise InspectVariablesError(
                        "unsupported", "Variable detail returned an invalid table preview."
                    )
                normalized_columns.append(column)
            elif type(column) is int:
                converted = str(column)
                if len(converted) > 120:
                    raise InspectVariablesError(
                        "unsupported", "Variable detail returned an invalid table preview."
                    )
                normalized_columns.append(converted)
            else:
                raise InspectVariablesError(
                    "unsupported", "Variable detail returned an invalid table preview."
                )
        total_rows = parsed.get("totalRows")
        total_columns = parsed.get("totalColumns")
        if (
            type(total_rows) is not int
            or total_rows < 0
            or total_rows > 1_000_000_000
            or type(total_columns) is not int
            or total_columns < 0
            or total_columns > 1_000_000
        ):
            raise InspectVariablesError(
                "unsupported", "Variable detail returned invalid table dimensions."
            )
        result["columns"] = normalized_columns
        result["rows"] = rows
        result["totalRows"] = total_rows
        result["totalColumns"] = total_columns
        result["truncated"] = parsed.get("truncated") is True
        return result
    return result


# ---------------------------------------------------------------------------
# Framing
# ---------------------------------------------------------------------------


def _json_default(value: Any) -> Any:
    if hasattr(value, "tolist"):
        return value.tolist()
    if hasattr(value, "item"):
        try:
            return value.item()
        except Exception:
            pass
    return str(value)


def encode_frame(value: dict[str, Any]) -> bytes:
    """Encode one JSON object frame as header + UTF-8 JSON bytes."""
    if not isinstance(value, dict):
        raise FrameError("Frame must be a JSON object")
    try:
        payload = json.dumps(
            value, ensure_ascii=False, separators=(",", ":"), default=_json_default
        ).encode("utf-8")
    except Exception:
        raise FrameError("Frame is not serializable") from None
    if len(payload) > MAX_FRAME_BYTES:
        raise FrameError(f"Frame exceeds maximum size of {MAX_FRAME_BYTES} bytes")
    return struct.pack(">I", len(payload)) + payload


def decode_frame(data: bytes) -> tuple[dict[str, Any] | None, bytes]:
    """Decode the first complete frame from ``data``.

    Returns ``(frame, remaining_bytes)`` or ``(None, data)`` when more bytes
    are required. Raises :class:`FrameError` (with a bounded message) before
    allocating payload for oversized lengths, malformed JSON, or non-object
    frames.
    """
    if not isinstance(data, (bytes, bytearray)):
        raise FrameError("Frame data must be bytes")
    view = bytes(data)
    if len(view) < 4:
        return None, view
    length = struct.unpack(">I", view[:4])[0]
    if length > MAX_FRAME_BYTES:
        raise FrameError(f"Frame length exceeds maximum of {MAX_FRAME_BYTES} bytes")
    if len(view) < 4 + length:
        return None, view
    payload = view[4 : 4 + length]
    try:
        decoded = json.loads(payload.decode("utf-8"))
    except Exception:
        raise FrameError("Malformed JSON frame") from None
    if not isinstance(decoded, dict):
        raise FrameError("Frame must be a JSON object")
    return decoded, view[4 + length :]


class FrameWriter:
    """Writes protocol frames to the helper's reserved stdout stream."""

    def __init__(self, stream: Any = None) -> None:
        if stream is None:
            stdout = sys.__stdout__ if sys.__stdout__ is not None else sys.stdout
            stream = stdout.buffer
        self._stream = stream
        self._lock = threading.Lock()

    def send(self, value: dict[str, Any]) -> None:
        frame = encode_frame(value)
        with self._lock:
            self._stream.write(frame)
            self._stream.flush()


# ---------------------------------------------------------------------------
# Output normalization and limits
# ---------------------------------------------------------------------------


def _to_jsonable(value: Any) -> Any:
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, (bytes, bytearray)):
        return bytes(value).decode("utf-8", "replace")
    if hasattr(value, "tolist"):
        try:
            return _to_jsonable(value.tolist())
        except Exception:
            return str(value)
    if hasattr(value, "item") and not isinstance(value, (dict, list, tuple)):
        try:
            return value.item()
        except Exception:
            pass
    if isinstance(value, dict):
        return {str(key): _to_jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_to_jsonable(item) for item in value]
    return str(value)


def _safe_json(value: Any) -> str:
    try:
        return json.dumps(
            _to_jsonable(value), ensure_ascii=False, separators=(",", ":"), default=str
        )
    except Exception:
        return json.dumps(str(value))


def normalize_mime_value(mime: str, value: Any) -> tuple[str, str]:
    """Normalize one Jupyter MIME value to ``(data_string, encoding)``."""
    if mime in BINARY_IMAGE_MIMES:
        if isinstance(value, (bytes, bytearray)):
            return base64.b64encode(bytes(value)).decode("ascii"), "base64"
        if isinstance(value, (list, tuple)):
            return "".join("".join(str(part).split()) for part in value), "base64"
        if isinstance(value, str):
            return "".join(value.split()), "base64"
        return base64.b64encode(str(value).encode("utf-8")).decode("ascii"), "base64"
    if isinstance(value, (bytes, bytearray)):
        return bytes(value).decode("utf-8", "replace"), "utf8"
    if hasattr(value, "tolist") and not isinstance(value, (str, bytes, bytearray)):
        try:
            value = value.tolist()
        except Exception:
            value = str(value)
    if isinstance(value, str):
        return value, "utf8"
    if isinstance(value, (list, tuple)):
        if mime.startswith("text/") and all(isinstance(part, str) for part in value):
            return "".join(part for part in value if isinstance(part, str)), "utf8"
        return _safe_json(value), "utf8"
    if isinstance(value, dict):
        return _safe_json(value), "utf8"
    return str(value), "utf8"


def output_item_size(item: dict[str, Any]) -> int:
    """Approximate decoded byte size of one output item."""
    data = item.get("data", "")
    if not isinstance(data, str):
        data = str(data)
    if item.get("encoding") == "base64":
        padding = 2 if data.endswith("==") else (1 if data.endswith("=") else 0)
        return max(0, (len(data) * 3) // 4 - padding)
    return len(data.encode("utf-8"))


def output_item_wire_size(item: dict[str, Any]) -> int:
    """JSON-encoded byte size of one output item on the wire."""
    try:
        return len(
            json.dumps(
                item, ensure_ascii=False, separators=(",", ":"), default=_json_default
            ).encode("utf-8")
        )
    except Exception:
        return MAX_FRAME_BYTES + 1


def build_output_items(
    mime_data: dict[str, Any],
    *,
    max_item_bytes: int = MAX_RICH_ITEM_BYTES,
) -> tuple[list[dict[str, Any]], bool]:
    """Build bounded protocol items from a Jupyter ``data`` mapping."""
    items: list[dict[str, Any]] = []
    truncated = False
    for mime, raw in mime_data.items():
        if not isinstance(mime, str) or not mime or len(mime) > 200:
            continue
        data, encoding = normalize_mime_value(mime, raw)
        item = {"mime": mime, "data": data, "encoding": encoding}
        if output_item_size(item) > max_item_bytes:
            truncated = True
            continue
        items.append(item)
    return items, truncated


def clean_metadata(metadata: Any) -> dict[str, Any] | None:
    if not isinstance(metadata, dict):
        return None
    cleaned = _to_jsonable(metadata)
    if not isinstance(cleaned, dict):
        return None
    try:
        encoded = json.dumps(
            cleaned, ensure_ascii=False, separators=(",", ":"), default=str
        ).encode("utf-8")
    except Exception:
        return None
    if len(encoded) > MAX_METADATA_BYTES:
        return None
    return cleaned


def build_error_item(
    ename: Any,
    evalue: Any,
    traceback: Any,
    *,
    max_item_bytes: int = MAX_RICH_ITEM_BYTES,
) -> dict[str, Any]:
    """Encode a Jupyter error traceback as a bounded error output item."""
    name = str(ename) if ename else "Error"
    message = str(evalue) if evalue is not None else ""
    if isinstance(traceback, (list, tuple)):
        stack = "\n".join(str(line) for line in traceback)
    elif traceback is None:
        stack = ""
    else:
        stack = str(traceback)
    payload = {"name": name, "message": message, "stack": stack}
    data = json.dumps(payload, ensure_ascii=False, default=str)
    if len(data.encode("utf-8")) > max_item_bytes:
        suffix = "\n[truncated]"
        budget = max(1024, max_item_bytes - len(suffix.encode("utf-8")))
        stack = stack[:budget]
        message = message[: max(0, min(len(message), 16 * 1024))]
        payload = {"name": name[:200], "message": message, "stack": stack + suffix}
        data = json.dumps(payload, ensure_ascii=False, default=str)
        while len(data.encode("utf-8")) > max_item_bytes and len(stack) > 1:
            stack = stack[: max(1, len(stack) // 2)]
            payload["stack"] = stack + suffix
            data = json.dumps(payload, ensure_ascii=False, default=str)
    return {"mime": ERROR_MIME, "data": data, "encoding": "utf8"}


def _notebook_error(
    code: str,
    message: str,
    *,
    retryable: bool = False,
    terminal: bool = False,
) -> dict[str, Any]:
    compact = re.sub(r"\s+", " ", str(message)).strip()
    if len(compact) > 240:
        compact = compact[:239] + "…"
    return {
        "code": code,
        "message": compact,
        "retryable": retryable,
        "terminal": terminal,
    }


class CellOutputState:
    """Bounds, clears, and emits protocol output events for one cell."""

    def __init__(
        self,
        emit: Callable[[dict[str, Any]], None],
        run_id: str,
        cell_handle: int,
        *,
        max_cell_bytes: int = MAX_CELL_OUTPUT_BYTES,
        max_item_bytes: int = MAX_RICH_ITEM_BYTES,
    ) -> None:
        self.emit = emit
        self.run_id = run_id
        self.cell_handle = cell_handle
        self.max_cell_bytes = max_cell_bytes
        self.max_item_bytes = max_item_bytes
        self.bytes_used = 0
        self.truncated = False
        self.truncation_emitted = False
        self.pending_clear = False
        self.stream_epoch = 0
        self.stream_buffers: dict[str, str] = {}
        self.output_seq = 0
        self.execution_input_emitted = False
        self.error_emitted = False

    def new_output_id(self, tag: str = "out") -> str:
        self.output_seq += 1
        return f"{self.run_id}:{self.cell_handle}:{tag}:{self.output_seq}"

    def _emit_clear(self) -> None:
        self.emit(
            {
                "type": "outputClear",
                "runId": self.run_id,
                "cellHandle": self.cell_handle,
                "wait": False,
            }
        )

    def _resolve_pending_clear(self) -> None:
        if self.pending_clear:
            self.pending_clear = False
            self.stream_buffers.clear()
            self.stream_epoch += 1
            self._emit_clear()

    def clear_output(self, wait: bool) -> None:
        self.stream_buffers.clear()
        if wait:
            self.pending_clear = True
            return
        self.pending_clear = False
        self.stream_epoch += 1
        self._emit_clear()

    def _emit_truncation_notice(self) -> None:
        if self.truncation_emitted:
            return
        self.truncation_emitted = True
        if self.pending_clear:
            self._resolve_pending_clear()
        notice = {"mime": "text/plain", "data": TRUNCATION_TEXT, "encoding": "utf8"}
        self.emit(
            {
                "type": "output",
                "runId": self.run_id,
                "cellHandle": self.cell_handle,
                "output": {
                    "outputId": f"{self.run_id}:{self.cell_handle}:truncated",
                    "items": [notice],
                },
                "append": False,
            }
        )

    def _mark_truncated(self) -> None:
        self.truncated = True
        self._emit_truncation_notice()

    def _accept_items(self, items: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], bool]:
        if self.truncated:
            return [], True
        accepted: list[dict[str, Any]] = []
        dropped = False
        wire_used = EVENT_FRAME_OVERHEAD
        for item in items:
            size = output_item_size(item)
            wire = output_item_wire_size(item)
            if (
                size > self.max_item_bytes
                or self.bytes_used + size > self.max_cell_bytes
                or wire_used + wire > MAX_FRAME_BYTES
            ):
                dropped = True
                continue
            accepted.append(item)
            self.bytes_used += size
            wire_used += wire
        if dropped:
            self.truncated = True
        return accepted, dropped

    def stream(self, name: str, text: Any) -> None:
        if not text or self.truncated:
            return
        if not isinstance(text, str):
            text = str(text)
        if name not in ("stdout", "stderr"):
            name = "stdout"
        text_bytes = len(text.encode("utf-8"))
        existing = self.stream_buffers.get(name, "")
        existing_bytes = len(existing.encode("utf-8"))
        if (
            existing_bytes + text_bytes > self.max_item_bytes
            or self.bytes_used + existing_bytes + text_bytes > self.max_cell_bytes
        ):
            self.flush_streams()
            if (
                text_bytes > self.max_item_bytes
                or self.bytes_used + text_bytes > self.max_cell_bytes
            ):
                self._mark_truncated()
                return
            existing = ""
        self.stream_buffers[name] = existing + text

    def maybe_flush_stream(self, name: str) -> None:
        buffered = self.stream_buffers.get(name, "")
        if buffered and (
            "\n" in buffered or len(buffered.encode("utf-8")) >= MAX_STREAM_BUFFER_BYTES
        ):
            self.flush_streams()

    def flush_streams(self) -> None:
        pending = list(self.stream_buffers.items())
        self.stream_buffers.clear()
        for name, text in pending:
            if not text:
                continue
            if self.truncated:
                continue
            self._resolve_pending_clear()
            size = len(text.encode("utf-8"))
            if (
                size > self.max_item_bytes
                or self.bytes_used + size > self.max_cell_bytes
                or output_item_wire_size({"mime": STDOUT_MIME, "data": text, "encoding": "utf8"})
                > MAX_FRAME_BYTES - EVENT_FRAME_OVERHEAD
            ):
                self._mark_truncated()
                continue
            self.bytes_used += size
            mime = STDOUT_MIME if name == "stdout" else STDERR_MIME
            item = {"mime": mime, "data": text, "encoding": "utf8"}
            output_id = f"{self.run_id}:{self.cell_handle}:stream:{name}:{self.stream_epoch}"
            self.emit(
                {
                    "type": "output",
                    "runId": self.run_id,
                    "cellHandle": self.cell_handle,
                    "output": {"outputId": output_id, "items": [item]},
                    "append": True,
                }
            )

    def rich(
        self,
        data: dict[str, Any],
        metadata: dict[str, Any] | None = None,
        *,
        output_id: str | None = None,
    ) -> str:
        if output_id is None:
            output_id = self.new_output_id("out")
        if not isinstance(data, dict):
            return output_id
        self.flush_streams()
        self._resolve_pending_clear()
        items, truncated = build_output_items(data, max_item_bytes=self.max_item_bytes)
        accepted, dropped = self._accept_items(items) if not truncated else ([], True)
        if accepted:
            output: dict[str, Any] = {"outputId": output_id, "items": accepted}
            cleaned = clean_metadata(metadata)
            if cleaned is not None:
                output["metadata"] = cleaned
            self.emit(
                {
                    "type": "output",
                    "runId": self.run_id,
                    "cellHandle": self.cell_handle,
                    "output": output,
                    "append": False,
                }
            )
        if truncated or dropped:
            self._mark_truncated()
        return output_id

    def update_existing(
        self,
        target_cell_handle: int,
        output_id: str,
        data: dict[str, Any],
        metadata: dict[str, Any] | None = None,
    ) -> None:
        if not isinstance(data, dict):
            return
        self._resolve_pending_clear()
        items, truncated = build_output_items(data, max_item_bytes=self.max_item_bytes)
        accepted, dropped = self._accept_items(items) if not truncated else ([], True)
        if accepted:
            event: dict[str, Any] = {
                "type": "outputUpdate",
                "runId": self.run_id,
                "cellHandle": target_cell_handle,
                "outputId": output_id,
                "items": accepted,
            }
            cleaned = clean_metadata(metadata)
            if cleaned is not None:
                event["metadata"] = cleaned
            self.emit(event)
        if truncated or dropped:
            self._mark_truncated()

    def error(self, ename: Any, evalue: Any, traceback: Any) -> None:
        self.flush_streams()
        self._resolve_pending_clear()
        self.error_emitted = True
        item = build_error_item(ename, evalue, traceback, max_item_bytes=self.max_item_bytes)
        size = output_item_size(item)
        if (
            self.truncated
            or size > self.max_item_bytes
            or self.bytes_used + size > self.max_cell_bytes
            or output_item_wire_size(item) > MAX_FRAME_BYTES - EVENT_FRAME_OVERHEAD
        ):
            self._mark_truncated()
            return
        self.bytes_used += size
        output_id = self.new_output_id("error")
        self.emit(
            {
                "type": "output",
                "runId": self.run_id,
                "cellHandle": self.cell_handle,
                "output": {"outputId": output_id, "items": [item]},
                "append": False,
            }
        )

    def finish(self) -> None:
        self.flush_streams()


# ---------------------------------------------------------------------------
# Runtime dependency checks
# ---------------------------------------------------------------------------


def _version_tuple(value: str | None) -> tuple[int, ...]:
    if not value:
        return ()
    parts: list[int] = []
    for piece in str(value).split("."):
        match = re.match(r"^\d+", piece)
        parts.append(int(match.group(0)) if match else 0)
    return tuple(parts)


def check_runtime_dependencies() -> str | None:
    """Return a bounded setup-required message when runtime packages are unusable."""
    for module_name in ("jupyter_client", "ipykernel"):
        try:
            if importlib.util.find_spec(module_name) is None:
                return "Notebook runtime packages are missing (jupyter_client, ipykernel)."
        except Exception:
            return "Notebook runtime packages are missing (jupyter_client, ipykernel)."
    versions: dict[str, str | None] = {}
    for distribution in ("jupyter-client", "ipykernel"):
        try:
            versions[distribution] = importlib.metadata.version(distribution)
        except Exception:
            versions[distribution] = None
    jc = _version_tuple(versions.get("jupyter-client"))
    ik = _version_tuple(versions.get("ipykernel"))
    if jc and jc < (8, 0):
        return "The installed jupyter_client is older than the supported 8.x range."
    if ik and ik < (6, 29):
        return "The installed ipykernel is older than the supported 6.29 minimum."
    if jc and jc >= (9, 0):
        _log("Warning: jupyter_client is newer than the supported 8.x range.")
    if ik and ik >= (8, 0):
        _log("Warning: ipykernel is newer than the supported 7.x range.")
    return None


def _log(message: str) -> None:
    compact = re.sub(r"\s+", " ", str(message)).strip()
    if not compact:
        return
    try:
        sys.stderr.write(f"[nuke-notebook-helper] {compact[:300]}\n")
        sys.stderr.flush()
    except Exception:
        pass


def _import_jupyter() -> tuple[Any, Any, Any]:
    from jupyter_client.kernelspec import KernelSpec, KernelSpecManager
    from jupyter_client.manager import AsyncKernelManager

    return AsyncKernelManager, KernelSpec, KernelSpecManager


def _make_kernel_spec_manager(KernelSpecManager: Any, KernelSpec: Any) -> Any:
    spec = KernelSpec(
        argv=[sys.executable, "-m", "ipykernel_launcher", "-f", "{connection_file}"],
        display_name="Nuke Notebook (Python)",
        language="python",
        env={},
    )

    class _InMemoryKernelSpecManager(KernelSpecManager):
        def __init__(self) -> None:
            super().__init__()
            self._spec = spec

        def get_kernel_spec(self, kernel_name: str) -> Any:
            return self._spec

        def find_kernel_specs(self) -> dict[str, str]:
            return {"nuke-notebook": ""}

    return _InMemoryKernelSpecManager()


# ---------------------------------------------------------------------------
# Kernel runner
# ---------------------------------------------------------------------------


class KernelRunner:
    """Owns one Jupyter kernel, its channels, and one active batch task."""

    def __init__(
        self, runtime_root: str, cwd: str, generation: int, send: Callable[[dict[str, Any]], bool]
    ) -> None:
        self.runtime_root = runtime_root
        self.cwd = cwd
        self.current_generation = generation
        self._send = send
        self.km: Any = None
        self.kc: Any = None
        self.connection_file: str | None = None
        self.ipc_prefix: str | None = None
        self.display_map: dict[str, dict[str, Any]] = {}
        self._msg_queue: asyncio.Queue[tuple[str, dict[str, Any]]] = asyncio.Queue()
        self._reader_tasks: list[asyncio.Task[Any]] = []
        self._monitor_task: asyncio.Task[Any] | None = None
        self._readers_stop = True
        self.run_task: asyncio.Task[Any] | None = None
        self.active_cell: dict[str, Any] | None = None
        self.active_cell_state: CellOutputState | None = None
        self.interrupt_requested = False
        self.kernel_exited = False
        self.fatal_sent = False
        self.fatal = False
        self.shutting_down = False
        self.restarting = False
        self._shutdown_done = False
        self._flush_task: asyncio.Task[Any] | None = None
        self.pending_input: tuple[str, asyncio.Future[str | None]] | None = None

    def emit_event(self, event: dict[str, Any], generation: int | None = None) -> None:
        payload = dict(event)
        payload["generation"] = self.current_generation if generation is None else generation
        self._send(payload)

    def _signal_fatal(self, code: str, message: str) -> None:
        if self.fatal_sent:
            return
        self.fatal_sent = True
        self.fatal = True
        self.emit_event(
            {
                "type": "fatal",
                "error": _notebook_error(code, message, retryable=False, terminal=True),
            },
            self.current_generation,
        )

    async def start(self) -> None:
        if not os.path.isdir(self.cwd):
            raise RuntimeError("working directory is unavailable")
        os.makedirs(self.runtime_root, exist_ok=True)
        try:
            os.chmod(self.runtime_root, 0o700)
        except OSError:
            pass
        AsyncKernelManager, KernelSpec, KernelSpecManager = _import_jupyter()
        self.connection_file = os.path.join(
            self.runtime_root, f"connection-{uuid.uuid4().hex}.json"
        )
        km = AsyncKernelManager(kernel_name="nuke-notebook")
        km.kernel_spec_manager = _make_kernel_spec_manager(KernelSpecManager, KernelSpec)
        km.connection_file = self.connection_file
        ipc_prefix = os.path.join(self.runtime_root, "k")
        if os.name == "posix" and len(ipc_prefix) + 4 <= 90:
            km.transport = "ipc"
            km.ip = ipc_prefix
            self.ipc_prefix = ipc_prefix
        else:
            km.transport = "tcp"
            km.ip = "127.0.0.1"
            self.ipc_prefix = None
        self.km = km
        try:
            await km.start_kernel(
                cwd=self.cwd,
                env=os.environ.copy(),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            self.kc = km.client()
            self.kc.start_channels()
            await self.kc.wait_for_ready(timeout=15)
        except Exception:
            await self._cleanup_failed_start()
            raise
        self._start_readers()
        self._start_monitor()

    async def _cleanup_failed_start(self) -> None:
        self._readers_stop = True
        await self._stop_readers_and_channels()
        self._stop_monitor()
        if self.km is not None:
            try:
                if self.km.has_kernel:
                    await asyncio.wait_for(self.km.shutdown_kernel(now=True), timeout=2.0)
            except Exception:
                pass
            try:
                self.km.cleanup_connection_file()
            except Exception:
                pass
            try:
                self.km.cleanup_ipc_files()
            except Exception:
                pass
        self._cleanup_files()

    def _start_readers(self) -> None:
        self._readers_stop = False

        async def _read(channel: str, getter: Callable[..., Any]) -> None:
            while not self._readers_stop:
                try:
                    msg = await getter(timeout=0.2)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    if self._readers_stop or self.shutting_down or self.restarting:
                        break
                    await asyncio.sleep(0.02)
                    continue
                if self._readers_stop:
                    break
                self._msg_queue.put_nowait((channel, msg))

        self._reader_tasks = [
            asyncio.create_task(_read("iopub", self.kc.get_iopub_msg)),
            asyncio.create_task(_read("shell", self.kc.get_shell_msg)),
            asyncio.create_task(_read("stdin", self.kc.get_stdin_msg)),
        ]

    async def _stop_readers_and_channels(self) -> None:
        self._readers_stop = True
        tasks = self._reader_tasks
        self._reader_tasks = []
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        if self.kc is not None:
            try:
                self.kc.stop_channels()
            except Exception:
                pass

    def _start_monitor(self) -> None:
        async def _monitor() -> None:
            try:
                while not self._readers_stop and not self.shutting_down and not self.restarting:
                    await asyncio.sleep(0.5)
                    if self.restarting or self.shutting_down:
                        break
                    alive = await self.kernel_alive()
                    if not alive:
                        self.kernel_exited = True
                        if self.run_task is None or self.run_task.done():
                            self._signal_fatal(
                                "kernelExited", "Notebook kernel exited unexpectedly."
                            )
                        break
            except asyncio.CancelledError:
                pass

        self._stop_monitor()
        self._monitor_task = asyncio.create_task(_monitor())

    def _stop_monitor(self) -> None:
        task = self._monitor_task
        self._monitor_task = None
        if task is not None and not task.done():
            task.cancel()

    async def kernel_alive(self) -> bool:
        if self.km is None or not self.km.has_kernel:
            return False
        try:
            provisioner = getattr(self.km, "provisioner", None)
            process = getattr(provisioner, "process", None) if provisioner is not None else None
            if process is not None and hasattr(process, "poll"):
                return process.poll() is None
            return bool(await self.km._async_is_alive())
        except Exception:
            return False

    def _cleanup_files(self) -> None:
        if self.connection_file:
            try:
                os.unlink(self.connection_file)
            except OSError:
                pass
        if self.ipc_prefix:
            for port in range(1, 6):
                try:
                    os.unlink(f"{self.ipc_prefix}-{port}")
                except OSError:
                    pass
        # Remove any unmatched connection/socket files created inside our private runtime dir.
        try:
            for name in os.listdir(self.runtime_root):
                if name.startswith("connection-") or name.startswith("k-"):
                    try:
                        os.unlink(os.path.join(self.runtime_root, name))
                    except OSError:
                        pass
        except OSError:
            pass

    async def _force_kill_kernel(self) -> None:
        if self.km is None:
            return
        provisioner = getattr(self.km, "provisioner", None)
        pid = getattr(provisioner, "pid", None) if provisioner is not None else None
        if not isinstance(pid, int) or pid <= 0:
            return
        try:
            os.kill(pid, 0)
        except OSError:
            return
        try:
            os.kill(pid, getattr(signal, "SIGKILL", signal.SIGTERM))
        except OSError:
            pass

    async def stop_batch_for_control(self) -> None:
        task = self.run_task
        self.run_task = None
        if task is not None and not task.done():
            task.cancel()
            try:
                await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), timeout=2.0)
            except Exception:
                pass
        self.active_cell = None
        self.active_cell_state = None
        self._resolve_pending_input(None)
        if self._flush_task is not None and not self._flush_task.done():
            self._flush_task.cancel()
        self._flush_task = None
        self.interrupt_requested = False

    def start_batch(self, frame: dict[str, Any]) -> None:
        run_id = frame.get("runId")
        generation = frame.get("generation", self.current_generation)
        if not isinstance(generation, int) or isinstance(generation, bool):
            generation = self.current_generation
        if not isinstance(run_id, str) or not run_id:
            self.emit_event(
                {
                    "type": "batchFinished",
                    "runId": str(run_id or ""),
                    "status": "error",
                    "error": _notebook_error("unsupported", "Notebook batch is missing a run id."),
                },
                generation,
            )
            return
        if generation != self.current_generation:
            self.emit_event(
                {
                    "type": "batchFinished",
                    "runId": run_id,
                    "status": "error",
                    "error": _notebook_error(
                        "staleDocument", "Notebook session generation is stale."
                    ),
                },
                generation,
            )
            return
        if self.run_task is not None and not self.run_task.done():
            self.emit_event(
                {
                    "type": "batchFinished",
                    "runId": run_id,
                    "status": "error",
                    "error": _notebook_error("busy", "Notebook kernel is busy.", retryable=True),
                },
                generation,
            )
            return
        cells = frame.get("cells")
        if not isinstance(cells, list):
            self.emit_event(
                {
                    "type": "batchFinished",
                    "runId": run_id,
                    "status": "error",
                    "error": _notebook_error("unsupported", "Notebook batch cells are invalid."),
                },
                generation,
            )
            return
        stop_on_error = bool(frame.get("stopOnError", True))
        self.interrupt_requested = False
        self.run_task = asyncio.create_task(
            self.run_batch(run_id, generation, cells, stop_on_error)
        )

    def _emit_cell_finished(
        self,
        run_id: str,
        generation: int,
        cell_handle: int,
        status: str,
        execution_count: int | None = None,
        error: dict[str, Any] | None = None,
    ) -> None:
        payload: dict[str, Any] = {
            "type": "cellFinished",
            "runId": run_id,
            "cellHandle": cell_handle,
            "status": status,
        }
        if isinstance(execution_count, int):
            payload["executionCount"] = execution_count
        if error is not None:
            payload["error"] = error
        self.emit_event(payload, generation)

    def _emit_skipped(self, run_id: str, generation: int, cells: list[Any], start: int) -> None:
        for cell in cells[start:]:
            handle = cell.get("cellHandle") if isinstance(cell, dict) else None
            if isinstance(handle, int) and not isinstance(handle, bool):
                self._emit_cell_finished(run_id, generation, handle, "skipped")

    async def _flush_stream_loop(self, state: CellOutputState) -> None:
        try:
            while True:
                await asyncio.sleep(0.05)
                state.flush_streams()
        except asyncio.CancelledError:
            pass

    async def run_batch(
        self, run_id: str, generation: int, cells: list[Any], stop_on_error: bool
    ) -> None:
        any_error = False
        interrupted = False
        active_handle: int | None = None
        active_state: CellOutputState | None = None
        active_finished = False
        active_execution_count: int | None = None
        try:
            for index, raw_cell in enumerate(cells):
                if self.interrupt_requested:
                    interrupted = True
                    self._emit_skipped(run_id, generation, cells, index)
                    break
                handle = raw_cell.get("cellHandle") if isinstance(raw_cell, dict) else None
                source = raw_cell.get("source") if isinstance(raw_cell, dict) else None
                language = (
                    raw_cell.get("language", "python") if isinstance(raw_cell, dict) else None
                )
                if (
                    not isinstance(handle, int)
                    or isinstance(handle, bool)
                    or handle < 0
                    or not isinstance(source, str)
                    or (
                        isinstance(language, str)
                        and language.strip().lower() not in ("python", "py", "python3")
                    )
                ):
                    fallback_handle = (
                        handle if isinstance(handle, int) and not isinstance(handle, bool) else -1
                    )
                    self._emit_cell_finished(
                        run_id,
                        generation,
                        fallback_handle,
                        "failed",
                        error=_notebook_error("unsupported", "Only Python notebook cells can run."),
                    )
                    any_error = True
                    if stop_on_error:
                        self._emit_skipped(run_id, generation, cells, index + 1)
                        break
                    continue
                if len(source.encode("utf-8")) > MAX_SOURCE_BYTES:
                    self._emit_cell_finished(
                        run_id,
                        generation,
                        handle,
                        "failed",
                        error=_notebook_error(
                            "unsupported", "Cell source exceeds the notebook source limit."
                        ),
                    )
                    any_error = True
                    if stop_on_error:
                        self._emit_skipped(run_id, generation, cells, index + 1)
                        break
                    continue
                if self.kernel_exited or not await self.kernel_alive():
                    self.kernel_exited = True
                    self._emit_cell_finished(
                        run_id,
                        generation,
                        handle,
                        "failed",
                        error=_notebook_error(
                            "kernelExited", "Notebook kernel exited unexpectedly.", terminal=True
                        ),
                    )
                    self.emit_event(
                        {
                            "type": "batchFinished",
                            "runId": run_id,
                            "status": "error",
                            "error": _notebook_error(
                                "kernelExited",
                                "Notebook kernel exited unexpectedly.",
                                terminal=True,
                            ),
                        },
                        generation,
                    )
                    self._signal_fatal("kernelExited", "Notebook kernel exited unexpectedly.")
                    return
                state = CellOutputState(
                    lambda event: self.emit_event(event, generation), run_id, handle
                )
                active_handle = handle
                active_state = state
                active_finished = False
                active_execution_count = None
                cell_record: dict[str, Any] = {
                    "handle": handle,
                    "state": state,
                    "finished": False,
                    "executionCount": None,
                    "errorEmitted": False,
                }
                self.active_cell = cell_record
                self.active_cell_state = state
                status, error, execution_count = await self._run_cell(
                    run_id, generation, handle, source, state, cell_record
                )
                active_execution_count = execution_count
                cell_record["finished"] = True
                active_finished = True
                self.active_cell = None
                self.active_cell_state = None
                if status == "interrupted":
                    interrupted = True
                    self._emit_skipped(run_id, generation, cells, index + 1)
                    break
                if status in ("error", "failed"):
                    any_error = True
                    if (
                        status == "failed"
                        and error is not None
                        and error.get("code") == "kernelExited"
                    ):
                        self.emit_event(
                            {
                                "type": "batchFinished",
                                "runId": run_id,
                                "status": "error",
                                "error": error,
                            },
                            generation,
                        )
                        self._signal_fatal("kernelExited", "Notebook kernel exited unexpectedly.")
                        return
                    if stop_on_error:
                        self._emit_skipped(run_id, generation, cells, index + 1)
                        break
            if interrupted:
                final_status = "interrupted"
            elif any_error:
                final_status = "error"
            else:
                final_status = "ok"
            self.emit_event(
                {"type": "batchFinished", "runId": run_id, "status": final_status}, generation
            )
        except asyncio.CancelledError:
            if active_state is not None:
                active_state.finish()
            if active_handle is not None and not active_finished:
                self._emit_cell_finished(
                    run_id,
                    generation,
                    active_handle,
                    "interrupted",
                    execution_count=active_execution_count,
                )
            self.emit_event(
                {"type": "batchFinished", "runId": run_id, "status": "cancelled"}, generation
            )
            raise
        finally:
            if self.active_cell_state is not None:
                try:
                    self.active_cell_state.finish()
                except Exception:
                    pass
            self.active_cell = None
            self.active_cell_state = None
            if self._flush_task is not None and not self._flush_task.done():
                self._flush_task.cancel()
            self._flush_task = None

    async def _run_cell(
        self,
        run_id: str,
        generation: int,
        handle: int,
        source: str,
        state: CellOutputState,
        cell_record: dict[str, Any],
    ) -> tuple[str, dict[str, Any] | None, int | None]:
        def emit(event: dict[str, Any]) -> None:
            self.emit_event(event, generation)

        try:
            msg_id = self.kc.execute(
                source,
                silent=False,
                store_history=True,
                allow_stdin=True,
                stop_on_error=False,
            )
        except Exception:
            error = _notebook_error(
                "transportLost", "Notebook kernel is unavailable.", retryable=True, terminal=True
            )
            self._emit_cell_finished(run_id, generation, handle, "failed", None, error)
            return "failed", error, None

        execution_count: int | None = None
        reply: dict[str, Any] | None = None
        idle_seen = False
        input_cancelled = False
        self._flush_task = asyncio.create_task(self._flush_stream_loop(state))
        failure_reason: str | None = None
        error: dict[str, Any] | None = None
        try:
            while not (idle_seen and reply is not None):
                try:
                    channel, msg = await asyncio.wait_for(self._msg_queue.get(), timeout=0.2)
                except TimeoutError:
                    if self.kernel_exited or not await self.kernel_alive():
                        self.kernel_exited = True
                        failure_reason = "kernelExited"
                        break
                    continue
                parent = msg.get("parent_header", {}).get("msg_id")
                if parent != msg_id:
                    continue
                msg_type = msg.get("msg_type", "")
                content = msg.get("content") or {}
                if not isinstance(content, dict):
                    continue
                if channel == "shell":
                    if msg_type == "execute_reply":
                        reply = content
                        count = content.get("execution_count")
                        if isinstance(count, int) and not isinstance(count, bool):
                            execution_count = count
                            cell_record["executionCount"] = count
                    continue
                if channel == "stdin":
                    if msg_type == "input_request":
                        cancelled = await self._complete_input_request(
                            run_id, generation, handle, content, emit
                        )
                        input_cancelled = input_cancelled or cancelled
                    continue
                if msg_type == "execute_input":
                    count = content.get("execution_count")
                    if isinstance(count, int) and not isinstance(count, bool):
                        execution_count = count
                        cell_record["executionCount"] = count
                        if not state.execution_input_emitted:
                            state.execution_input_emitted = True
                            emit(
                                {
                                    "type": "executionInput",
                                    "runId": run_id,
                                    "cellHandle": handle,
                                    "executionCount": count,
                                }
                            )
                elif msg_type == "stream":
                    name = content.get("name", "stdout")
                    if name not in ("stdout", "stderr"):
                        name = "stdout"
                    text = content.get("text", "")
                    if isinstance(text, (list, tuple)):
                        text = "".join(str(part) for part in text)
                    state.stream(name, text)
                    state.maybe_flush_stream(name)
                elif msg_type == "execute_result":
                    data = content.get("data")
                    if isinstance(data, dict):
                        count = content.get("execution_count")
                        if isinstance(count, int) and not isinstance(count, bool):
                            execution_count = count
                            cell_record["executionCount"] = count
                            if not state.execution_input_emitted:
                                state.execution_input_emitted = True
                                emit(
                                    {
                                        "type": "executionInput",
                                        "runId": run_id,
                                        "cellHandle": handle,
                                        "executionCount": count,
                                    }
                                )
                        state.rich(
                            data,
                            clean_metadata(content.get("metadata")),
                            output_id=state.new_output_id("out"),
                        )
                elif msg_type == "display_data":
                    data = content.get("data")
                    if isinstance(data, dict):
                        transient = content.get("transient")
                        display_id = (
                            transient.get("display_id") if isinstance(transient, dict) else None
                        )
                        output_id = state.new_output_id("display")
                        state.rich(
                            data, clean_metadata(content.get("metadata")), output_id=output_id
                        )
                        if isinstance(display_id, str) and display_id:
                            self.display_map[display_id] = {
                                "outputId": output_id,
                                "cellHandle": handle,
                            }
                elif msg_type == "update_display_data":
                    data = content.get("data")
                    if isinstance(data, dict):
                        transient = content.get("transient")
                        display_id = (
                            transient.get("display_id") if isinstance(transient, dict) else None
                        )
                        target = (
                            self.display_map.get(display_id)
                            if isinstance(display_id, str)
                            else None
                        )
                        if target is not None:
                            state.update_existing(
                                target["cellHandle"],
                                target["outputId"],
                                data,
                                clean_metadata(content.get("metadata")),
                            )
                        else:
                            output_id = state.new_output_id("display")
                            state.rich(
                                data, clean_metadata(content.get("metadata")), output_id=output_id
                            )
                            if isinstance(display_id, str) and display_id:
                                self.display_map[display_id] = {
                                    "outputId": output_id,
                                    "cellHandle": handle,
                                }
                elif msg_type == "error":
                    state.error(
                        content.get("ename"), content.get("evalue"), content.get("traceback")
                    )
                    cell_record["errorEmitted"] = True
                elif msg_type == "clear_output":
                    state.clear_output(bool(content.get("wait", False)))
                elif msg_type == "status":
                    if content.get("execution_state") == "idle":
                        idle_seen = True
                elif msg_type == "input_request":
                    cancelled = await self._complete_input_request(
                        run_id, generation, handle, content, emit
                    )
                    input_cancelled = input_cancelled or cancelled
        finally:
            if self._flush_task is not None and not self._flush_task.done():
                self._flush_task.cancel()
                try:
                    await asyncio.gather(self._flush_task, return_exceptions=True)
                except Exception:
                    pass
            self._flush_task = None

        state.finish()
        if failure_reason == "kernelExited":
            error = _notebook_error(
                "kernelExited", "Notebook kernel exited unexpectedly.", terminal=True
            )
            if not state.execution_input_emitted and execution_count is not None:
                state.execution_input_emitted = True
                emit(
                    {
                        "type": "executionInput",
                        "runId": run_id,
                        "cellHandle": handle,
                        "executionCount": execution_count,
                    }
                )
            cell_record["finished"] = True
            self._emit_cell_finished(run_id, generation, handle, "failed", execution_count, error)
            return "failed", error, execution_count

        status = "error"
        if cell_record.get("errorEmitted") is not True:
            cell_record["errorEmitted"] = state.error_emitted
        if reply is None:
            if self.kernel_exited or not await self.kernel_alive():
                self.kernel_exited = True
                error = _notebook_error(
                    "kernelExited", "Notebook kernel exited unexpectedly.", terminal=True
                )
                status = "failed"
            else:
                error = _notebook_error(
                    "transportLost", "Notebook kernel did not reply.", retryable=True, terminal=True
                )
                status = "failed"
        else:
            reply_status = reply.get("status")
            ename = reply.get("ename")
            if reply_status == "ok":
                status = "ok"
            elif reply_status == "aborted" or ename == "KeyboardInterrupt":
                status = "interrupted"
            elif reply_status == "error":
                status = "error"
                if not state.error_emitted:
                    state.error(reply.get("ename"), reply.get("evalue"), reply.get("traceback"))
                    cell_record["errorEmitted"] = True
                if error is None:
                    ename_text = reply.get("ename")
                    evalue_text = reply.get("evalue")
                    parts = [
                        part
                        for part in (ename_text, evalue_text)
                        if isinstance(part, str) and part.strip()
                    ]
                    error = _notebook_error(
                        "unsupported",
                        ": ".join(parts) if parts else "Cell execution failed.",
                    )
            else:
                status = "error"
                if not state.error_emitted and (reply.get("ename") or reply.get("evalue")):
                    state.error(reply.get("ename"), reply.get("evalue"), reply.get("traceback"))
                    cell_record["errorEmitted"] = True
            if input_cancelled and status == "ok":
                status = "interrupted"

        if not state.execution_input_emitted and execution_count is not None:
            state.execution_input_emitted = True
            emit(
                {
                    "type": "executionInput",
                    "runId": run_id,
                    "cellHandle": handle,
                    "executionCount": execution_count,
                }
            )
        state.finish()
        cell_record["finished"] = True
        self._emit_cell_finished(run_id, generation, handle, status, execution_count, error)
        return status, error, execution_count

    def _resolve_pending_input(self, value: str | None) -> None:
        pending = self.pending_input
        self.pending_input = None
        if pending is not None:
            input_id, future = pending
            if not future.done():
                future.set_result(value)
            del input_id

    def deliver_input(
        self,
        input_id: Any,
        value: Any,
        cancelled: Any,
        generation: Any,
    ) -> bool:
        if (
            not isinstance(generation, int)
            or isinstance(generation, bool)
            or generation != self.current_generation
        ):
            return False
        if not isinstance(input_id, str) or not input_id or len(input_id) > 200:
            return False
        pending = self.pending_input
        if pending is None or pending[0] != input_id:
            return False
        if cancelled is True:
            self._resolve_pending_input(None)
            return True
        if not isinstance(value, str):
            return False
        if len(value.encode("utf-8")) > MAX_INPUT_BYTES:
            return False
        self._resolve_pending_input(value)
        return True

    async def _complete_input_request(
        self,
        run_id: str,
        generation: int,
        handle: int,
        content: dict[str, Any],
        emit: Callable[[dict[str, Any]], None],
    ) -> bool:
        prompt = content.get("prompt")
        if not isinstance(prompt, str):
            prompt = ""
        prompt = re.sub(r"[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+", " ", prompt)
        if len(prompt) > MAX_INPUT_PROMPT_CHARS:
            prompt = prompt[: MAX_INPUT_PROMPT_CHARS - 1] + "…"
        password = bool(content.get("password", False))
        input_id = uuid.uuid4().hex
        loop = asyncio.get_running_loop()
        future: asyncio.Future[str | None] = loop.create_future()
        self.pending_input = (input_id, future)
        emit(
            {
                "type": "inputRequest",
                "runId": run_id,
                "cellHandle": handle,
                "inputId": input_id,
                "prompt": prompt,
                "password": password,
            }
        )
        value: str | None
        try:
            value = await future
        finally:
            pending = self.pending_input
            if pending is not None and pending[0] == input_id:
                self.pending_input = None
        if value is None:
            # Never release input() with an empty reply before interrupting:
            # the cell could execute the next statement in that race window.
            # Interrupt the blocked kernel read directly (ipykernel catches
            # KeyboardInterrupt around the stdin poll).
            if not self.interrupt_requested:
                try:
                    await self.km.interrupt_kernel()
                except Exception:
                    pass
            return True
        try:
            self.kc.input(value)
        except Exception:
            pass
        return False

    async def _evaluate_user_expression(self, expression: str) -> str:
        if self.run_task is not None and not self.run_task.done():
            raise InspectVariablesError(
                "busy", "Notebook kernel is busy.", retryable=True, terminal=False
            )
        if self.kc is None:
            raise InspectVariablesError(
                "kernelExited", "Notebook kernel is not running.", terminal=True
            )
        try:
            msg_id = self.kc.execute(
                "",
                silent=True,
                store_history=False,
                allow_stdin=False,
                stop_on_error=False,
                user_expressions={"summary": expression},
            )
        except Exception:
            raise InspectVariablesError(
                "transportLost",
                "Notebook kernel is unavailable.",
                retryable=True,
                terminal=True,
            ) from None
        reply: dict[str, Any] | None = None
        idle_seen = False
        deadline = asyncio.get_running_loop().time() + VARIABLE_INSPECT_TIMEOUT
        while not (reply is not None and idle_seen):
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                raise InspectVariablesError(
                    "timeout",
                    "Variable inspection timed out.",
                    retryable=True,
                    terminal=False,
                )
            try:
                channel, msg = await asyncio.wait_for(
                    self._msg_queue.get(), timeout=min(0.1, remaining)
                )
            except TimeoutError:
                if self.kernel_exited or not await self.kernel_alive():
                    self.kernel_exited = True
                    raise InspectVariablesError(
                        "kernelExited", "Notebook kernel exited unexpectedly.", terminal=True
                    ) from None
                continue
            if msg.get("parent_header", {}).get("msg_id") != msg_id:
                continue
            msg_type = msg.get("msg_type", "")
            content = msg.get("content") or {}
            if not isinstance(content, dict):
                continue
            if channel == "shell" and msg_type == "execute_reply":
                reply = content
            elif (
                channel == "iopub"
                and msg_type == "status"
                and content.get("execution_state") == "idle"
            ):
                idle_seen = True
        if reply is None or reply.get("status") != "ok":
            raise InspectVariablesError(
                "unsupported", "Variable inspection is not supported by this kernel."
            )
        expressions = reply.get("user_expressions")
        summary = expressions.get("summary") if isinstance(expressions, dict) else None
        if not isinstance(summary, dict) or summary.get("status") != "ok":
            raise InspectVariablesError(
                "unsupported", "Variable inspection is not supported by this kernel."
            )
        data = summary.get("data")
        text = data.get("text/plain") if isinstance(data, dict) else None
        if not isinstance(text, str):
            raise InspectVariablesError(
                "unsupported", "Variable inspection is not supported by this kernel."
            )
        return text

    async def inspect_variables(self) -> tuple[list[dict[str, str]], int, bool]:
        """Request a bounded namespace summary through one empty silent execute.

        The request adds no notebook history or notebook events, but registered
        kernel execute hooks such as IPython post_execute may run.
        """
        text = await self._evaluate_user_expression(VARIABLE_INSPECTION_EXPRESSION)
        return parse_variable_summary_literal(text)

    async def inspect_variable_detail(self, name: str) -> dict[str, Any]:
        """Request one bounded on-demand variable detail preview."""
        if (
            not isinstance(name, str)
            or not name
            or len(name) > VARIABLE_INSPECT_MAX_NAME_LENGTH
            or any(ord(char) < 32 or ord(char) == 127 for char in name)
        ):
            raise InspectVariablesError("unsupported", "Variable detail request is invalid.")
        text = await self._evaluate_user_expression(build_variable_detail_expression(name))
        return parse_variable_detail_literal(text)

    async def interrupt(self) -> None:
        self.interrupt_requested = True
        self._resolve_pending_input(None)
        if self.km is not None and self.km.has_kernel:
            await self.km.interrupt_kernel()

    async def restart(self, new_generation: int) -> None:
        self.restarting = True
        self._stop_monitor()
        try:
            await self.stop_batch_for_control()
            await self._stop_readers_and_channels()
            self.display_map.clear()
            self.kernel_exited = False
            self.interrupt_requested = False
            if self.km is None:
                raise RuntimeError("kernel not started")
            await self.km.restart_kernel(now=True)
            self.kc = self.km.client()
            self.kc.start_channels()
            await self.kc.wait_for_ready(timeout=15)
            self.current_generation = new_generation
            self._start_readers()
            self._start_monitor()
        finally:
            self.restarting = False

    async def shutdown(self) -> None:
        if self._shutdown_done:
            return
        self._shutdown_done = True
        self.shutting_down = True
        self._readers_stop = True
        self._stop_monitor()
        await self.stop_batch_for_control()
        await self._stop_readers_and_channels()
        if self.km is not None:
            try:
                if self.km.has_kernel and await self.kernel_alive():
                    try:
                        await asyncio.wait_for(self.km.shutdown_kernel(now=True), timeout=5.0)
                    except Exception:
                        pass
            except Exception:
                pass
            await self._force_kill_kernel()
            try:
                self.km.cleanup_connection_file()
            except Exception:
                pass
            try:
                self.km.cleanup_ipc_files()
            except Exception:
                pass
        self._cleanup_files()
        self.display_map.clear()


# ---------------------------------------------------------------------------
# Helper command server
# ---------------------------------------------------------------------------


class HelperServer:
    def __init__(self, writer: FrameWriter, runtime_root: str) -> None:
        self.writer = writer
        self.runtime_root = runtime_root
        self.runner: KernelRunner | None = None
        self.current_generation = 1
        self.inspect_sequence = 0

    def send(self, frame: dict[str, Any]) -> bool:
        try:
            self.writer.send(frame)
            return True
        except Exception:
            return False

    async def start(self, frame: dict[str, Any]) -> bool:
        cwd = frame.get("cwd")
        if not isinstance(cwd, str) or not cwd or not os.path.isdir(cwd):
            self.send(
                {
                    "type": "error",
                    "error": _notebook_error(
                        "unsupported", "Notebook working directory is unavailable."
                    ),
                }
            )
            return False
        generation = frame.get("generation", 1)
        if not isinstance(generation, int) or isinstance(generation, bool) or generation < 1:
            generation = 1
        self.current_generation = generation
        runner = KernelRunner(self.runtime_root, cwd, generation, self.send)
        try:
            await runner.start()
        except asyncio.CancelledError:
            await runner.shutdown()
            raise
        except Exception as exc:
            await runner.shutdown()
            _log(f"kernel start failed: {type(exc).__name__}")
            self.send(
                {
                    "type": "error",
                    "error": _notebook_error(
                        "setupRequired",
                        "Notebook kernel failed to start. Check that jupyter_client and ipykernel are installed in the selected Python environment.",
                    ),
                }
            )
            return False
        self.runner = runner
        self.send(
            {
                "type": "ready",
                "protocol": PROTOCOL_VERSION,
                "pythonVersion": platform.python_version(),
                "generation": generation,
            }
        )
        return True

    def execute_batch(self, frame: dict[str, Any]) -> None:
        if self.runner is None:
            self.send(
                {
                    "type": "error",
                    "error": _notebook_error("kernelExited", "Notebook kernel is not running."),
                }
            )
            return
        self.runner.start_batch(frame)

    def input_reply(self, frame: dict[str, Any]) -> None:
        if self.runner is None:
            return
        self.runner.deliver_input(
            frame.get("inputId"),
            frame.get("value"),
            frame.get("cancelled"),
            frame.get("generation"),
        )

    async def inspect_variables(self, frame: dict[str, Any]) -> None:
        request_id = frame.get("requestId")
        schema_version = frame.get("schemaVersion")
        result: dict[str, Any] = {
            "type": "result",
            "command": "inspectVariables",
            "requestId": request_id,
            "schemaVersion": schema_version,
            "generation": self.current_generation,
            "ok": False,
        }
        try:
            if schema_version != 1:
                raise InspectVariablesError(
                    "unsupported", "Unsupported variable inspection protocol version."
                )
            if not isinstance(request_id, str) or not request_id or len(request_id) > 200:
                raise InspectVariablesError(
                    "unsupported", "Notebook variable inspection request is invalid."
                )
            if self.runner is None:
                raise InspectVariablesError(
                    "kernelExited", "Notebook kernel is not running.", terminal=True
                )
            variable_name = frame.get("variableName")
            if variable_name is not None:
                if (
                    not isinstance(variable_name, str)
                    or not variable_name
                    or len(variable_name) > VARIABLE_INSPECT_MAX_NAME_LENGTH
                ):
                    raise InspectVariablesError(
                        "unsupported", "Notebook variable detail request is invalid."
                    )
                detail = await self.runner.inspect_variable_detail(variable_name)
                payload: dict[str, Any] = {
                    "type": "result",
                    "command": "inspectVariables",
                    "requestId": request_id,
                    "schemaVersion": 1,
                    "generation": self.current_generation,
                    "ok": True,
                    "detail": detail,
                    "snapshotSequence": max(1, self.inspect_sequence),
                }
            else:
                variables, total, truncated = await self.runner.inspect_variables()
                self.inspect_sequence += 1
                payload = {
                    "type": "result",
                    "command": "inspectVariables",
                    "requestId": request_id,
                    "schemaVersion": 1,
                    "generation": self.current_generation,
                    "ok": True,
                    "variables": variables,
                    "totalCount": total,
                    "truncated": truncated,
                    "snapshotSequence": self.inspect_sequence,
                }
            encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
            if len(encoded.encode("utf-8")) > VARIABLE_INSPECT_MAX_RESPONSE_BYTES:
                raise InspectVariablesError(
                    "outputLimited",
                    "Variable summary exceeded the size limit.",
                    retryable=True,
                    terminal=False,
                )
            result = payload
        except InspectVariablesError as exc:
            result["schemaVersion"] = 1 if schema_version == 1 else schema_version
            result["error"] = _notebook_error(
                exc.code, exc.message, retryable=exc.retryable, terminal=exc.terminal
            )
        except Exception:
            result["error"] = _notebook_error(
                "transportLost",
                "Variable inspection failed.",
                retryable=True,
                terminal=True,
            )
        self.send(result)

    async def interrupt(self, frame: dict[str, Any]) -> None:
        request_id = frame.get("requestId")
        result: dict[str, Any] = {
            "type": "result",
            "command": "interrupt",
            "requestId": request_id,
            "ok": True,
            "generation": self.current_generation,
        }
        try:
            if self.runner is None:
                raise RuntimeError("kernel not running")
            await self.runner.interrupt()
        except Exception:
            result["ok"] = False
            result["error"] = _notebook_error(
                "transportLost", "Notebook kernel could not be interrupted.", retryable=True
            )
        self.send(result)

    async def restart(self, frame: dict[str, Any]) -> None:
        request_id = frame.get("requestId")
        generation = frame.get("generation")
        if (
            not isinstance(generation, int)
            or isinstance(generation, bool)
            or generation <= self.current_generation
        ):
            generation = self.current_generation + 1
        result: dict[str, Any] = {
            "type": "result",
            "command": "restart",
            "requestId": request_id,
            "ok": False,
            "generation": generation,
        }
        try:
            if self.runner is None:
                raise RuntimeError("kernel not running")
            await self.runner.restart(generation)
            self.current_generation = generation
            self.send(
                {
                    "type": "ready",
                    "protocol": PROTOCOL_VERSION,
                    "pythonVersion": platform.python_version(),
                    "generation": generation,
                }
            )
            result["ok"] = True
            result["generation"] = generation
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            _log(f"kernel restart failed: {type(exc).__name__}")
            result["error"] = _notebook_error("setupRequired", "Notebook kernel failed to restart.")
        self.send(result)

    async def shutdown(self, frame: dict[str, Any] | None = None) -> None:
        request_id = frame.get("requestId") if isinstance(frame, dict) else None
        if self.runner is not None:
            await self.runner.shutdown()
        if isinstance(frame, dict):
            self.send(
                {
                    "type": "result",
                    "command": "shutdown",
                    "requestId": request_id,
                    "ok": True,
                    "generation": self.current_generation,
                }
            )


# ---------------------------------------------------------------------------
# Stdin reader and main loop
# ---------------------------------------------------------------------------


def _read_exact(fd: int, size: int) -> bytes | None:
    chunks: list[bytes] = []
    remaining = size
    while remaining > 0:
        try:
            chunk = os.read(fd, remaining)
        except OSError:
            return None
        if not chunk:
            return None
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def _stdin_reader(
    fd: int, loop: asyncio.AbstractEventLoop, queue: asyncio.Queue[dict[str, Any]]
) -> None:
    def put(item: dict[str, Any]) -> None:
        try:
            loop.call_soon_threadsafe(queue.put_nowait, item)
        except RuntimeError:
            pass

    try:
        while True:
            header = _read_exact(fd, 4)
            if header is None:
                put({"type": "__eof__"})
                return
            length = struct.unpack(">I", header)[0]
            if length > MAX_FRAME_BYTES:
                put({"type": "__protocol_error__", "message": "Frame length exceeds maximum"})
                return
            payload = _read_exact(fd, length) if length else b""
            if payload is None:
                put({"type": "__eof__"})
                return
            try:
                decoded = json.loads(payload.decode("utf-8"))
            except Exception:
                put({"type": "__protocol_error__", "message": "Malformed JSON frame"})
                return
            if not isinstance(decoded, dict):
                put({"type": "__protocol_error__", "message": "Frame must be a JSON object"})
                return
            put(decoded)
    except Exception:
        put({"type": "__eof__"})


async def amain(cwd: str, runtime_root: str) -> int:
    del cwd  # cwd is requested by the start frame
    writer = FrameWriter()
    runtime_error = check_runtime_dependencies()
    if runtime_error is not None:
        try:
            writer.send({"type": "error", "error": _notebook_error("setupRequired", runtime_error)})
        except Exception:
            pass
        return 0
    try:
        os.makedirs(runtime_root, exist_ok=True)
        os.chmod(runtime_root, 0o700)
    except OSError:
        try:
            writer.send(
                {
                    "type": "error",
                    "error": _notebook_error(
                        "setupRequired", "Notebook runtime directory is unavailable."
                    ),
                }
            )
        except Exception:
            pass
        return 0

    loop = asyncio.get_running_loop()
    incoming: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    try:
        stdin_fd = sys.stdin.fileno()
    except Exception:
        writer.send(
            {
                "type": "error",
                "error": _notebook_error("setupRequired", "Notebook helper stdin is unavailable."),
            }
        )
        return 0
    reader_thread = threading.Thread(
        target=_stdin_reader,
        args=(stdin_fd, loop, incoming),
        name="nuke-notebook-stdin",
        daemon=True,
    )
    reader_thread.start()

    for signal_name in ("SIGTERM", "SIGINT"):
        sig = getattr(signal, signal_name, None)
        if sig is None:
            continue
        try:

            def _request_stop() -> None:
                try:
                    incoming.put_nowait({"type": "__signal__"})
                except Exception:
                    pass

            loop.add_signal_handler(sig, _request_stop)
        except (NotImplementedError, RuntimeError, OSError, ValueError):
            pass

    server = HelperServer(writer, runtime_root)
    try:
        started = False
        while not started:
            try:
                frame = await asyncio.wait_for(incoming.get(), timeout=0.2)
            except TimeoutError:
                continue
            frame_type = frame.get("type")
            if frame_type == "start":
                started = await server.start(frame)
                if not started:
                    return 0
            elif frame_type in ("__eof__", "__signal__"):
                return 0
            elif frame_type == "__protocol_error__":
                return 1
            elif frame_type == "shutdown":
                await server.shutdown(frame)
                return 0
            else:
                server.send(
                    {
                        "type": "error",
                        "error": _notebook_error(
                            "unsupported", "Notebook helper expects a start command."
                        ),
                    }
                )
        while True:
            if server.runner is not None and server.runner.fatal:
                break
            try:
                frame = await asyncio.wait_for(incoming.get(), timeout=0.2)
            except TimeoutError:
                continue
            frame_type = frame.get("type")
            if frame_type in ("__eof__", "__signal__"):
                break
            if frame_type == "__protocol_error__":
                return 1
            if frame_type == "executeBatch":
                server.execute_batch(frame)
            elif frame_type == "inputReply":
                server.input_reply(frame)
            elif frame_type == "inspectVariables":
                await server.inspect_variables(frame)
            elif frame_type == "interrupt":
                await server.interrupt(frame)
            elif frame_type == "restart":
                await server.restart(frame)
            elif frame_type == "shutdown":
                await server.shutdown(frame)
                break
            elif frame_type == "start":
                server.send(
                    {
                        "type": "error",
                        "error": _notebook_error(
                            "unsupported", "Notebook helper is already started."
                        ),
                    }
                )
            else:
                server.send(
                    {
                        "type": "error",
                        "error": _notebook_error("unsupported", "Unknown notebook helper command."),
                    }
                )
        return 0
    finally:
        if server.runner is not None:
            try:
                await server.runner.shutdown()
            except Exception:
                pass


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="NukeIDE local notebook kernel helper")
    parser.add_argument("--cwd", required=True, help="Notebook document working directory")
    parser.add_argument("--runtime-root", required=True, help="Private 0700 runtime directory")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    try:
        return asyncio.run(amain(args.cwd, args.runtime_root))
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())

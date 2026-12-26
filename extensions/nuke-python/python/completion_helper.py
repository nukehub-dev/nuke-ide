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

"""Target-aware Python completion, hover and definition helper.

Invoked by the Node backend with the exact selected target interpreter in
isolated mode::

    python -I -u completion_helper.py

Reads one JSON request from stdin and writes one JSON response to stdout.
Uses Jedi when it is available in the target environment (it is normally
present with IPython/ipykernel) and falls back to bounded keyword/builtin
completions when it is not. Source is parsed only; user code is never
executed.
"""

from __future__ import annotations

import builtins
import json
import os
import sys
from typing import Any

PROTOCOL_VERSION = 1
MAX_SOURCE_BYTES = 1024 * 1024
MAX_COMPLETIONS = 200
MAX_HOVER_ENTRIES = 8
MAX_HOVER_CHARS = 8192
MAX_DEFINITIONS = 20
MAX_SIGNATURES = 10
MAX_SIGNATURE_PARAMETERS = 20
MAX_DOC_CHARS = 2048


def bounded_text(value: Any, limit: int) -> str:
    try:
        text = value if isinstance(value, str) else str(value)
    except Exception:
        text = ""
    if len(text) <= limit:
        return text
    marker = "\n... [truncated]"
    return text[: max(0, limit - len(marker))] + marker


def _valid_position(line: Any, column: Any) -> tuple[int, int] | None:
    if (
        not isinstance(line, int)
        or isinstance(line, bool)
        or not isinstance(column, int)
        or isinstance(column, bool)
    ):
        return None
    if line < 1 or column < 1 or line > 1_000_000 or column > 1_000_000:
        return None
    return line, column


def _prepare_script(source: str, file_path: str | None, cwd: str | None) -> Any:
    import jedi

    if cwd:
        try:
            resolved_cwd = os.path.abspath(cwd)
            if resolved_cwd not in sys.path:
                sys.path.insert(0, resolved_cwd)
        except Exception:
            pass
    path = file_path or "stdin.py"
    try:
        project = jedi.Project(cwd) if cwd and os.path.isdir(cwd) else None
    except Exception:
        project = None
    return jedi.Script(code=source, path=path, project=project)


def _fallback_completions(source: str, line: int, column: int) -> list[dict[str, Any]]:
    lines = source.splitlines()
    prefix = ""
    if 1 <= line <= len(lines):
        current = lines[line - 1]
        prefix = (
            current[: max(0, column - 1)].split()[-1]
            if current[: max(0, column - 1)].split()
            else ""
        )
    token = prefix.split(".")[-1]
    if "." in prefix:
        # Attribute completions cannot be guessed without an engine.
        return []
    names = set(keyword_names()) | set(dir(builtins))
    items: list[dict[str, Any]] = []
    for name in sorted(names):
        if not name.startswith(token):
            continue
        items.append(
            {
                "label": name,
                "kind": "keyword" if name in keyword_names() else "builtin",
                "detail": name,
                "documentation": "",
            }
        )
        if len(items) >= MAX_COMPLETIONS:
            break
    return items


def keyword_names() -> list[str]:
    import keyword

    return list(keyword.kwlist)


def complete(request: dict[str, Any]) -> dict[str, Any]:
    source = request.get("source")
    if not isinstance(source, str) or len(source.encode("utf-8")) > MAX_SOURCE_BYTES:
        return {"ok": False, "error": "Python source is invalid or too large.", "items": []}
    position = _valid_position(request.get("line"), request.get("column"))
    if position is None:
        return {"ok": False, "error": "Completion position is invalid.", "items": []}
    line, column = position
    try:
        script = _prepare_script(source, request.get("filePath"), request.get("cwd"))
        completions = script.complete(line, column - 1)
    except ImportError:
        return {
            "ok": True,
            "items": _fallback_completions(source, line, column),
            "engine": "keywords",
        }
    except Exception:
        return {
            "ok": True,
            "items": _fallback_completions(source, line, column),
            "engine": "keywords",
        }
    items: list[dict[str, Any]] = []
    for completion in completions[:MAX_COMPLETIONS]:
        try:
            name = bounded_text(getattr(completion, "name", ""), 256)
            if not name:
                continue
            kind = bounded_text(getattr(completion, "type", ""), 64)
            description = bounded_text(getattr(completion, "description", ""), 512)
            documentation = ""
            try:
                doc = completion.docstring()
                documentation = bounded_text(doc, MAX_DOC_CHARS)
            except Exception:
                documentation = ""
            items.append(
                {
                    "label": name,
                    "kind": kind,
                    "detail": description,
                    "documentation": documentation,
                    "insertText": name,
                }
            )
        except Exception:
            continue
    return {"ok": True, "items": items, "engine": "jedi"}


def hover(request: dict[str, Any]) -> dict[str, Any]:
    source = request.get("source")
    if not isinstance(source, str) or len(source.encode("utf-8")) > MAX_SOURCE_BYTES:
        return {"ok": False, "error": "Python source is invalid or too large.", "contents": []}
    position = _valid_position(request.get("line"), request.get("column"))
    if position is None:
        return {"ok": False, "error": "Hover position is invalid.", "contents": []}
    line, column = position
    try:
        script = _prepare_script(source, request.get("filePath"), request.get("cwd"))
        names = script.infer(line, column - 1)
    except ImportError:
        return {"ok": True, "contents": [], "engine": "keywords"}
    except Exception:
        return {"ok": True, "contents": [], "engine": "jedi"}
    contents: list[str] = []
    for name in names[:MAX_HOVER_ENTRIES]:
        try:
            description = bounded_text(getattr(name, "description", ""), 512)
            doc = bounded_text(name.docstring(), MAX_DOC_CHARS)
            text = f"{description}\n\n{doc}".strip() if doc else description.strip()
            if text:
                contents.append(bounded_text(text, MAX_HOVER_CHARS))
        except Exception:
            continue
    return {"ok": True, "contents": contents, "engine": "jedi"}


def definition(request: dict[str, Any]) -> dict[str, Any]:
    source = request.get("source")
    if not isinstance(source, str) or len(source.encode("utf-8")) > MAX_SOURCE_BYTES:
        return {"ok": False, "error": "Python source is invalid or too large.", "locations": []}
    position = _valid_position(request.get("line"), request.get("column"))
    if position is None:
        return {"ok": False, "error": "Definition position is invalid.", "locations": []}
    line, column = position
    try:
        script = _prepare_script(source, request.get("filePath"), request.get("cwd"))
        definitions = script.goto(line, column - 1, follow_imports=True)
    except ImportError:
        return {"ok": True, "locations": [], "engine": "keywords"}
    except Exception:
        return {"ok": True, "locations": [], "engine": "jedi"}
    locations: list[dict[str, Any]] = []
    for definition in definitions[:MAX_DEFINITIONS]:
        try:
            module_path = getattr(definition, "module_path", None)
            if module_path is None:
                continue
            resolved_path = os.path.realpath(str(module_path))
            def_line = getattr(definition, "line", None)
            def_column = getattr(definition, "column", None)
            if not isinstance(def_line, int) or def_line < 1:
                def_line = 1
            if not isinstance(def_column, int) or def_column < 0:
                def_column = 0
            locations.append(
                {
                    "filePath": resolved_path,
                    "line": def_line,
                    "column": def_column + 1,
                    "name": bounded_text(getattr(definition, "name", ""), 256),
                }
            )
        except Exception:
            continue
    return {"ok": True, "locations": locations, "engine": "jedi"}


def signature(request: dict[str, Any]) -> dict[str, Any]:
    source = request.get("source")
    if not isinstance(source, str) or len(source.encode("utf-8")) > MAX_SOURCE_BYTES:
        return {"ok": False, "error": "Python source is invalid or too large.", "signatures": []}
    position = _valid_position(request.get("line"), request.get("column"))
    if position is None:
        return {"ok": False, "error": "Signature position is invalid.", "signatures": []}
    line, column = position
    try:
        script = _prepare_script(source, request.get("filePath"), request.get("cwd"))
        raw_signatures = script.get_signatures(line, column - 1)
    except ImportError:
        return {"ok": True, "signatures": [], "engine": "keywords"}
    except Exception:
        return {"ok": True, "signatures": [], "engine": "jedi"}
    signatures: list[dict[str, Any]] = []
    active_signature: int | None = None
    active_parameter: int | None = None
    for sig in raw_signatures[:MAX_SIGNATURES]:
        try:
            name = bounded_text(getattr(sig, "name", ""), 256)
            parameters: list[dict[str, Any]] = []
            for param in list(getattr(sig, "params", []) or [])[:MAX_SIGNATURE_PARAMETERS]:
                label = bounded_text(
                    getattr(param, "description", "") or getattr(param, "name", ""),
                    256,
                )
                if not label:
                    continue
                parameters.append({"label": label})
            if not name and not parameters:
                continue
            display = bounded_text(getattr(sig, "description", ""), 512)
            label = display or f"{name}({', '.join(param['label'] for param in parameters)})"
            doc = ""
            try:
                doc = bounded_text(sig.docstring(), MAX_DOC_CHARS)
            except Exception:
                doc = ""
            entry: dict[str, Any] = {"label": label, "parameters": parameters}
            if doc:
                entry["documentation"] = doc
            param_index = getattr(sig, "index", None)
            if (
                isinstance(param_index, int)
                and not isinstance(param_index, bool)
                and 0 <= param_index < len(parameters)
            ):
                entry["activeParameter"] = param_index
                if active_signature is None:
                    active_signature = len(signatures)
                    active_parameter = param_index
            signatures.append(entry)
        except Exception:
            continue
    result: dict[str, Any] = {
        "ok": True,
        "signatures": signatures,
        "engine": "jedi",
    }
    if active_signature is not None:
        result["activeSignature"] = active_signature
    if active_parameter is not None:
        result["activeParameter"] = active_parameter
    return result


def main() -> int:
    try:
        raw = sys.stdin.read(MAX_SOURCE_BYTES + 4096)
        request = json.loads(raw) if raw.strip() else {}
    except Exception:
        sys.stdout.write(json.dumps({"ok": False, "error": "Invalid request."}) + "\n")
        return 0
    if not isinstance(request, dict):
        sys.stdout.write(json.dumps({"ok": False, "error": "Invalid request."}) + "\n")
        return 0
    if request.get("version") != PROTOCOL_VERSION:
        sys.stdout.write(json.dumps({"ok": False, "error": "Unsupported protocol version."}) + "\n")
        return 0
    kind = request.get("kind")
    if kind == "complete":
        response = complete(request)
    elif kind == "hover":
        response = hover(request)
    elif kind == "definition":
        response = definition(request)
    elif kind == "signature":
        response = signature(request)
    else:
        response = {"ok": False, "error": "Unknown request kind."}
    response["version"] = PROTOCOL_VERSION
    sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Two-way standard ``.ipynb`` interoperability with a real JupyterLab install.

These tests run only in an environment that packages JupyterLab together with
``nbformat``, ``nbclient``, ``jupyter_client``, ``ipykernel`` and
``jupyter_server`` (for example the dedicated JupyterLab verification venv).
The minimal pytest profile skips both tests cleanly.

The headless roundtrips exercise:

* a real JupyterLab Server process with isolated config/runtime/data/home
  directories and its contents REST API for create/read/save;
* a real Python kernel launched from the JupyterLab environment through
  ``nbclient`` for JupyterLab-side execution;
* the real ``notebook_helper.py`` subprocess (the Nuke notebook runtime) for
  Nuke-side execution.

Writer-specific normalization expected between saves (and deliberately not
treated as semantic drift): nbformat/Jupyter stores multi-line ``source`` and
stream ``text`` as arrays of lines while readers rejoin them; JSON-like MIME
values may be stored as JSON objects (Jupyter kernel) or UTF-8 JSON strings
(Nuke helper); a fresh run-all resets ``execution_count`` to 1..N and replaces
cell outputs. Cell ids, attachments, metadata, MIME alternatives and source
edits must survive every handoff. Optional ``metadata["nuke-notebook"]``
provenance is dispensable: removing it preserves the standard notebook and
both JupyterLab and the Nuke helper still open, run and save it.
"""

from __future__ import annotations

import copy
import json
import os
import platform
import queue
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import notebook_helper as helper
import pytest

TINY_PNG_BASE64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII="
)
STDOUT_MIME = "application/vnd.code.notebook.stdout"
STDERR_MIME = "application/vnd.code.notebook.stderr"
ERROR_MIME = "application/vnd.code.notebook.error"
RICH_MIME = "application/vnd.example.interop-rich+json"
UNSUPPORTED_MIME = "application/vnd.example.interop-unsupported+json"


# ---------------------------------------------------------------------------
# Environment / fixture helpers
# ---------------------------------------------------------------------------


def _package_version(distribution: str) -> str:
    from importlib import metadata

    try:
        return metadata.version(distribution)
    except metadata.PackageNotFoundError:
        return "unavailable"


def _stack_versions() -> dict[str, str]:
    return {
        "python": platform.python_version(),
        "jupyterlab": _package_version("jupyterlab"),
        "jupyter_server": _package_version("jupyter-server"),
        "jupyter_client": _package_version("jupyter-client"),
        "ipykernel": _package_version("ipykernel"),
        "nbformat": _package_version("nbformat"),
        "nbclient": _package_version("nbclient"),
    }


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@dataclass(slots=True)
class InteropPaths:
    root: Path
    workspace: Path
    env: dict[str, str]
    versions: dict[str, str]


@pytest.fixture
def interop_paths(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> InteropPaths:
    for module_name in (
        "nbformat",
        "nbclient",
        "jupyter_client",
        "ipykernel",
        "jupyterlab",
        "jupyter_server",
    ):
        pytest.importorskip(module_name)

    root = tmp_path / "interop"
    workspace = root / "workspace"
    dirs = {
        "config": root / "config",
        "runtime": root / "runtime",
        "data": root / "data",
        "ipython": root / "ipython",
        "home": root / "home",
        "tmp": root / "tmp",
        "xdg_config": root / "xdg" / "config",
        "xdg_data": root / "xdg" / "data",
        "xdg_cache": root / "xdg" / "cache",
    }
    for directory in dirs.values():
        directory.mkdir(parents=True, exist_ok=True)
    workspace.mkdir(parents=True, exist_ok=True)
    dirs["runtime"].chmod(0o700)

    kernelspec_dir = dirs["data"] / "kernels" / "python3"
    kernelspec_dir.mkdir(parents=True, exist_ok=True)
    kernelspec = {
        "argv": [
            sys.executable,
            "-m",
            "ipykernel_launcher",
            "-f",
            "{connection_file}",
        ],
        "display_name": "Python 3 (ipykernel)",
        "language": "python",
    }
    (kernelspec_dir / "kernel.json").write_text(json.dumps(kernelspec), encoding="utf-8")

    updates = {
        "JUPYTER_CONFIG_DIR": str(dirs["config"]),
        "JUPYTER_RUNTIME_DIR": str(dirs["runtime"]),
        "JUPYTER_DATA_DIR": str(dirs["data"]),
        "IPYTHONDIR": str(dirs["ipython"]),
        "HOME": str(dirs["home"]),
        "USERPROFILE": str(dirs["home"]),
        "XDG_CONFIG_HOME": str(dirs["xdg_config"]),
        "XDG_DATA_HOME": str(dirs["xdg_data"]),
        "XDG_CACHE_HOME": str(dirs["xdg_cache"]),
        "TMPDIR": str(dirs["tmp"]),
        "MPLCONFIGDIR": str(dirs["xdg_config"] / "matplotlib"),
        "PYTHONDONTWRITEBYTECODE": "1",
        "PATH": f"{Path(sys.executable).parent}{os.pathsep}{os.environ.get('PATH', '')}",
    }
    env = os.environ.copy()
    env.update(updates)
    for key, value in updates.items():
        monkeypatch.setenv(key, value)

    versions = _stack_versions()
    with capsys.disabled():
        print(f"JUPYTERLAB_INTEROP_VERSIONS {json.dumps(versions, sort_keys=True)}")
    return InteropPaths(root=root, workspace=workspace, env=env, versions=versions)


def _jupyter_lab_launcher() -> str:
    candidate = Path(sys.executable).parent / "jupyter-lab"
    if candidate.is_file():
        return str(candidate)
    fallback = shutil.which("jupyter-lab")
    if fallback:
        return fallback
    pytest.skip("jupyter-lab executable is not available next to the test interpreter")


class JupyterLabServer:
    """A real isolated JupyterLab Server subprocess with contents REST access."""

    def __init__(
        self,
        *,
        process: subprocess.Popen[bytes],
        port: int,
        workspace: Path,
        log_path: Path,
    ) -> None:
        self.process = process
        self.port = port
        self.workspace = workspace
        self.log_path = log_path
        self.base_url = f"http://127.0.0.1:{port}"

    def request(
        self, method: str, api_path: str, body: dict[str, Any] | None = None
    ) -> tuple[int, Any]:
        url = f"{self.base_url}{api_path}"
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(
            url,
            data=data,
            method=method,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                payload = response.read()
                return response.status, json.loads(payload.decode("utf-8")) if payload else None
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")
            raise AssertionError(f"{method} {api_path} failed ({error.code}): {detail}") from error

    def save_notebook(self, relative_path: str, notebook: Any) -> None:
        nbformat = pytest.importorskip("nbformat")
        nbformat.validate(notebook)
        # JupyterLab saves the notebook model through the contents API; sending
        # standard nbformat JSON exercises the same server serializer.
        content = json.loads(nbformat.writes(notebook))
        quoted = urllib.parse.quote(relative_path)
        self.request(
            "PUT",
            f"/api/contents/{quoted}",
            {"type": "notebook", "format": "json", "content": content},
        )

    def read_notebook(self, relative_path: str) -> dict[str, Any]:
        quoted = urllib.parse.quote(relative_path)
        _status, payload = self.request("GET", f"/api/contents/{quoted}?content=1")
        content = payload.get("content")
        assert isinstance(content, dict), f"contents API returned no notebook for {relative_path}"
        return content

    def log_text(self) -> str:
        try:
            return self.log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""

    def stop(self) -> None:
        if self.process.poll() is None:
            try:
                os.killpg(self.process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                self.process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(self.process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                self.process.wait(timeout=5)


@pytest.fixture
def jupyterlab_server(interop_paths: InteropPaths) -> Any:
    launcher = _jupyter_lab_launcher()
    port = _free_port()
    log_path = interop_paths.root / "jupyterlab-server.log"
    log_file = log_path.open("wb")
    args = [
        launcher,
        "--no-browser",
        "--ServerApp.ip=127.0.0.1",
        f"--ServerApp.port={port}",
        "--ServerApp.port_retries=0",
        f"--ServerApp.root_dir={interop_paths.workspace}",
        "--IdentityProvider.token=",
        "--ServerApp.password=",
        "--ServerApp.disable_check_xsrf=True",
        "--ServerApp.open_browser=False",
    ]
    process = subprocess.Popen(
        args,
        env=interop_paths.env,
        stdin=subprocess.DEVNULL,
        stdout=log_file,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    server = JupyterLabServer(
        process=process,
        port=port,
        workspace=interop_paths.workspace,
        log_path=log_path,
    )
    try:
        deadline = time.monotonic() + 60
        ready = False
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise AssertionError(
                    f"JupyterLab server exited early with status {process.poll()}\n"
                    f"{server.log_text()[-4000:]}"
                )
            try:
                with urllib.request.urlopen(f"{server.base_url}/api", timeout=1) as response:
                    if response.status == 200:
                        ready = True
                        break
            except (urllib.error.URLError, TimeoutError, OSError):
                time.sleep(0.25)
        if not ready:
            raise AssertionError(
                f"JupyterLab server did not become ready at {server.base_url}\n"
                f"{server.log_text()[-4000:]}"
            )
        yield server
    finally:
        server.stop()
        log_file.close()


# ---------------------------------------------------------------------------
# Notebook building and semantic assertions
# ---------------------------------------------------------------------------


def _make_notebook(
    *,
    origin: str,
    setup_source: str,
    result_source: str,
) -> Any:
    nbformat = pytest.importorskip("nbformat")
    markdown = {
        "cell_type": "markdown",
        "id": f"{origin}-md-cell",
        "metadata": {"tags": ["interop-md"], "custom": {"origin": origin, "β": True}},
        "source": [
            f"# {origin} notebook\n",
            "\n",
            "![tiny](attachment:tiny.png)\n",
            "\n",
            "Unicode β survives interop.\n",
        ],
        "attachments": {"tiny.png": {"image/png": TINY_PNG_BASE64}},
    }
    setup = {
        "cell_type": "code",
        "id": f"{origin}-setup-cell",
        "metadata": {"tags": ["setup"], "custom": {"stage": 1}},
        "source": setup_source,
        "outputs": [],
        "execution_count": None,
    }
    result = {
        "cell_type": "code",
        "id": f"{origin}-result-cell",
        "metadata": {"tags": ["result"], "custom": {"stage": 2}},
        "source": result_source,
        "outputs": [],
        "execution_count": None,
    }
    notebook = {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": {
            "kernelspec": {
                "display_name": "Python 3 (ipykernel)",
                "language": "python",
                "name": "python3",
            },
            "language_info": {"name": "python", "version": platform.python_version()},
            "custom": {"origin": origin, "flags": [1, 2, 3]},
        },
        "cells": [markdown, setup, result],
    }
    node = nbformat.from_dict(copy.deepcopy(notebook))
    nbformat.validate(node)
    return node


def _source_text(cell: Any) -> str:
    source = cell["source"]
    if isinstance(source, list):
        return "".join(str(part) for part in source)
    return str(source)


def _text_value(value: Any) -> str:
    if isinstance(value, list):
        return "".join(str(part) for part in value)
    if isinstance(value, str):
        return value
    return json.dumps(value, sort_keys=True)


def _json_mime_value(value: Any) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return value
    return value


def _base64_value(value: Any) -> str:
    return "".join(_text_value(value).split())


def _output_summary(output: Any) -> dict[str, Any]:
    output_type = output["output_type"]
    if output_type == "stream":
        return {
            "type": "stream",
            "name": output.get("name", "stdout"),
            "text": _text_value(output.get("text", "")),
        }
    if output_type in ("display_data", "execute_result"):
        data = output.get("data", {})
        normalized_data: dict[str, Any] = {}
        for mime, value in sorted(data.items()):
            if mime.startswith("image/"):
                normalized_data[mime] = _base64_value(value)
            elif mime.endswith("+json") or mime == "application/json":
                normalized_data[mime] = _json_mime_value(value)
            else:
                normalized_data[mime] = _text_value(value)
        summary: dict[str, Any] = {
            "type": output_type,
            "data": normalized_data,
            "metadata": copy.deepcopy(output.get("metadata", {})),
        }
        if output_type == "execute_result":
            summary["execution_count"] = output.get("execution_count")
        return summary
    if output_type == "error":
        return {
            "type": "error",
            "ename": output.get("ename"),
            "evalue": output.get("evalue"),
            "traceback": [_text_value(line) for line in output.get("traceback", [])],
        }
    raise AssertionError(f"unexpected output_type {output_type!r}")


def _assert_valid_notebook(path: Path) -> Any:
    nbformat = pytest.importorskip("nbformat")
    node = nbformat.read(path, as_version=nbformat.NO_CONVERT)
    nbformat.validate(node)
    return node


def _without_writer_metadata(metadata: Any) -> dict[str, Any]:
    return {key: value for key, value in metadata.items() if key not in ("execution", "trusted")}


def _assert_preserved_identity(
    notebook: Any,
    *,
    expected_ids: list[str],
    origin: str,
    edited_source: str | None,
    expected_setup_source: str,
) -> None:
    cells = notebook["cells"]
    assert [cell.get("id") for cell in cells] == expected_ids
    assert [cell["cell_type"] for cell in cells] == ["markdown", "code", "code"]

    markdown, setup, result = cells
    markdown_source = _source_text(markdown)
    assert f"# {origin} notebook" in markdown_source
    assert "Unicode β survives interop." in markdown_source
    assert markdown["attachments"] == {"tiny.png": {"image/png": TINY_PNG_BASE64}}
    # Jupyter clients add per-cell `metadata.execution` timestamps on run and
    # the server may decorate read content with `metadata.trusted`; both are
    # writer-specific and the original metadata keys must stay intact.
    assert _without_writer_metadata(markdown.get("metadata", {})) == {
        "tags": ["interop-md"],
        "custom": {"origin": origin, "β": True},
    }

    assert _source_text(setup) == expected_setup_source
    assert _without_writer_metadata(setup.get("metadata", {})) == {
        "tags": ["setup"],
        "custom": {"stage": 1},
    }
    if edited_source is not None:
        assert _source_text(result) == edited_source
    else:
        assert "value = 40" in _source_text(result) or "base = 6" in _source_text(result)
    assert _without_writer_metadata(result.get("metadata", {})) == {
        "tags": ["result"],
        "custom": {"stage": 2},
    }

    metadata = notebook["metadata"]
    assert metadata["custom"] == {"origin": origin, "flags": [1, 2, 3]}
    assert metadata["kernelspec"]["name"] == "python3"
    assert metadata["kernelspec"]["language"] == "python"
    assert metadata["language_info"]["name"] == "python"


def _rich_outputs_for_cell(cell: Any) -> list[dict[str, Any]]:
    return [
        output
        for output in cell.get("outputs", [])
        if output.get("output_type") in ("display_data", "execute_result")
    ]


def _all_output_text(cell: Any) -> str:
    parts: list[str] = []
    for output in cell.get("outputs", []):
        summary = _output_summary(output)
        if summary["type"] == "stream":
            parts.append(summary["text"])
        elif summary["type"] in ("display_data", "execute_result"):
            for value in summary["data"].values():
                if isinstance(value, str):
                    parts.append(value)
                else:
                    parts.append(json.dumps(value, sort_keys=True))
        elif summary["type"] == "error":
            parts.append(f"{summary['ename']}: {summary['evalue']}")
    return "\n".join(parts)


# ---------------------------------------------------------------------------
# JupyterLab-side execution and Nuke helper process client
# ---------------------------------------------------------------------------


def _execute_with_jupyterlab_kernel(interop_paths: InteropPaths, path: Path) -> Any:
    nbformat = pytest.importorskip("nbformat")
    from nbclient import NotebookClient

    notebook = nbformat.read(path, as_version=nbformat.NO_CONVERT)
    client = NotebookClient(
        notebook,
        timeout=120,
        kernel_name="python3",
        allow_errors=False,
        resources={"metadata": {"path": str(interop_paths.workspace)}},
    )
    client.execute()
    nbformat.validate(notebook)
    return notebook


class NukeHelperClient:
    """Framed stdin/stdout client for the real Nuke notebook helper."""

    def __init__(self, cwd: Path, runtime_root: Path) -> None:
        self.cwd = cwd
        self.runtime_root = runtime_root
        helper_path = Path(__file__).resolve().parents[2] / "python" / "notebook_helper.py"
        self.process = subprocess.Popen(
            [
                sys.executable,
                "-I",
                str(helper_path),
                "--cwd",
                str(cwd),
                "--runtime-root",
                str(runtime_root),
            ],
            cwd=str(cwd),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=os.environ.copy(),
            start_new_session=True,
        )
        self.frames: queue.Queue[dict[str, Any]] = queue.Queue()
        self.stderr_lines: deque[str] = deque(maxlen=40)
        self._reader = threading.Thread(target=self._read_stdout, daemon=True)
        self._err_reader = threading.Thread(target=self._read_stderr, daemon=True)
        self._reader.start()
        self._err_reader.start()

    def _read_stdout(self) -> None:
        buffer = b""
        assert self.process.stdout is not None
        fd = self.process.stdout.fileno()
        while True:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            buffer += chunk
            while True:
                try:
                    frame, buffer = helper.decode_frame(buffer)
                except helper.FrameError as exc:
                    self.frames.put({"type": "__frame_error__", "message": str(exc)})
                    return
                if frame is None:
                    break
                self.frames.put(frame)

    def _read_stderr(self) -> None:
        assert self.process.stderr is not None
        for line in self.process.stderr:
            text = line.decode("utf-8", "replace").strip()
            if text:
                self.stderr_lines.append(text)

    def send(self, frame: dict[str, Any]) -> None:
        assert self.process.stdin is not None
        self.process.stdin.write(helper.encode_frame(frame))
        self.process.stdin.flush()

    def recv(self, timeout: float = 45.0) -> dict[str, Any]:
        try:
            return self.frames.get(timeout=timeout)
        except queue.Empty as exc:
            raise AssertionError(
                f"Timed out waiting for helper frame; stderr={list(self.stderr_lines)}"
            ) from exc

    def collect_until(
        self, predicate: Callable[[dict[str, Any]], bool], timeout: float = 60.0
    ) -> list[dict[str, Any]]:
        collected: list[dict[str, Any]] = []
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise AssertionError(
                    "Timed out collecting helper frames; "
                    f"got {[frame.get('type') for frame in collected]}; "
                    f"stderr={list(self.stderr_lines)}"
                )
            frame = self.recv(timeout=remaining)
            collected.append(frame)
            if predicate(frame):
                return collected

    def close(self) -> None:
        if self.process.poll() is None:
            try:
                os.killpg(self.process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        if self.process.stdin is not None:
            self.process.stdin.close()

    def __enter__(self) -> NukeHelperClient:
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()


def _join_text(value: Any) -> str:
    if isinstance(value, list):
        return "".join(str(part) for part in value)
    return str(value)


def _rich_data_from_items(items: list[dict[str, Any]]) -> dict[str, Any]:
    data: dict[str, Any] = {}
    for item in items:
        mime = item["mime"]
        value = item["data"]
        if mime in (STDOUT_MIME, STDERR_MIME, ERROR_MIME):
            continue
        data[mime] = value
    return data


class _CellOutputBuilder:
    def __init__(self) -> None:
        self.outputs: list[dict[str, Any]] = []
        self.by_id: dict[str, dict[str, Any]] = {}

    def apply_output(self, event: dict[str, Any]) -> None:
        nbformat = pytest.importorskip("nbformat")
        output = event["output"]
        output_id = str(output["outputId"])
        items = list(output.get("items", []))
        metadata = output.get("metadata")
        append = bool(event.get("append"))
        if append:
            existing = self.by_id.get(output_id)
            for item in items:
                mime = item["mime"]
                if mime not in (STDOUT_MIME, STDERR_MIME):
                    continue
                if existing is None:
                    name = "stdout" if mime == STDOUT_MIME else "stderr"
                    existing = nbformat.v4.new_output("stream", name=name, text=str(item["data"]))
                    self.outputs.append(existing)
                    self.by_id[output_id] = existing
                elif existing.get("output_type") == "stream":
                    existing["text"] = _join_text(existing.get("text", "")) + str(item["data"])
            return

        if len(items) == 1 and items[0]["mime"] == ERROR_MIME:
            payload = json.loads(items[0]["data"])
            stack = str(payload.get("stack", ""))
            traceback = stack.splitlines(keepends=True) or [stack]
            created = nbformat.v4.new_output(
                "error",
                ename=payload.get("name"),
                evalue=payload.get("message"),
                traceback=traceback,
            )
        else:
            data = _rich_data_from_items(items)
            created = {
                "output_type": "execute_result" if ":out:" in output_id else "display_data",
                "data": data,
                "metadata": dict(metadata) if isinstance(metadata, dict) else {},
            }
            if created["output_type"] == "execute_result":
                created["execution_count"] = None
        self.outputs.append(created)
        self.by_id[output_id] = created

    def apply_update(self, target: _CellOutputBuilder, event: dict[str, Any]) -> None:
        output_id = str(event["outputId"])
        existing = target.by_id.get(output_id)
        data = _rich_data_from_items(list(event.get("items", [])))
        if existing is not None and existing.get("output_type") in (
            "display_data",
            "execute_result",
        ):
            existing["data"] = data
            if isinstance(event.get("metadata"), dict):
                existing["metadata"] = dict(event["metadata"])
            return
        created = {
            "output_type": "display_data",
            "data": data,
            "metadata": dict(event["metadata"]) if isinstance(event.get("metadata"), dict) else {},
        }
        target.outputs.append(created)
        target.by_id[output_id] = created

    def clear(self) -> None:
        self.outputs.clear()
        self.by_id.clear()


def _apply_helper_frames(notebook: Any, frames: list[dict[str, Any]]) -> None:
    code_cells = [cell for cell in notebook["cells"] if cell["cell_type"] == "code"]
    builders: dict[int, _CellOutputBuilder] = {
        index + 1: _CellOutputBuilder() for index in range(len(code_cells))
    }
    execution_counts: dict[int, int | None] = {}
    statuses: dict[int, str] = {}

    for frame in frames:
        frame_type = frame.get("type")
        handle = int(frame.get("cellHandle", 0))
        if frame_type == "output":
            builders.setdefault(handle, _CellOutputBuilder()).apply_output(frame)
        elif frame_type == "outputUpdate":
            target = builders.setdefault(handle, _CellOutputBuilder())
            target.apply_update(target, frame)
        elif frame_type == "outputClear":
            builders.setdefault(handle, _CellOutputBuilder()).clear()
        elif frame_type == "cellFinished":
            execution_counts[handle] = frame.get("executionCount")
            statuses[handle] = str(frame.get("status"))
        elif frame_type == "batchFinished":
            assert frame.get("status") == "ok", f"Nuke batch finished with {frame}"

    assert statuses == {index + 1: "ok" for index in range(len(code_cells))}, statuses
    for index, cell in enumerate(code_cells):
        handle = index + 1
        builder = builders[handle]
        count = execution_counts.get(handle)
        cell["outputs"] = builder.outputs
        cell["execution_count"] = count
        for output in builder.outputs:
            if output.get("output_type") == "execute_result":
                output["execution_count"] = count


def _run_nuke_all(
    interop_paths: InteropPaths,
    notebook: Any,
    *,
    run_id: str,
    edits: dict[str, str] | None = None,
) -> Any:
    nbformat = pytest.importorskip("nbformat")
    working = copy.deepcopy(notebook)
    for cell in working["cells"]:
        if edits and cell.get("id") in edits:
            cell["source"] = edits[cell["id"]]

    runtime_root = interop_paths.root / f"nuke-runtime-{run_id}"
    runtime_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    code_cells = [cell for cell in working["cells"] if cell["cell_type"] == "code"]
    handles = {index + 1: cell for index, cell in enumerate(code_cells)}
    with NukeHelperClient(interop_paths.workspace, runtime_root) as client:
        client.send(
            {
                "type": "start",
                "cwd": str(interop_paths.workspace),
                "targetId": "interop-target",
                "targetRevision": "interop-revision",
                "generation": 1,
            }
        )
        ready = client.recv()
        assert ready["type"] == "ready", ready
        client.send(
            {
                "type": "executeBatch",
                "runId": run_id,
                "generation": 1,
                "stopOnError": True,
                "cells": [
                    {
                        "cellHandle": handle,
                        "cellId": cell.get("id"),
                        "sourceVersion": 1,
                        "source": _source_text(cell),
                        "language": "python",
                    }
                    for handle, cell in handles.items()
                ],
            }
        )
        frames = client.collect_until(
            lambda frame: frame.get("type") == "batchFinished", timeout=90
        )
        _apply_helper_frames(working, frames)
        client.send({"type": "shutdown", "requestId": f"shutdown-{run_id}", "generation": 1})
        shutdown = client.collect_until(
            lambda frame: frame.get("type") == "result" and frame.get("command") == "shutdown",
            timeout=30,
        )[-1]
        assert shutdown.get("ok") is True, shutdown
        assert client.process.wait(timeout=20) == 0
    remaining = [
        name for name in os.listdir(runtime_root) if name.startswith(("connection-", "k-"))
    ]
    assert remaining == [], f"helper left runtime files: {remaining}"
    working = nbformat.from_dict(json.loads(json.dumps(working)))
    nbformat.validate(working)
    return working


def _save_notebook(path: Path, notebook: Any) -> Any:
    nbformat = pytest.importorskip("nbformat")
    node = nbformat.from_dict(json.loads(json.dumps(notebook)))
    nbformat.validate(node)
    nbformat.write(node, path)
    return _assert_valid_notebook(path)


def _strip_optional_nuke_metadata(notebook: Any) -> Any:
    cleaned = copy.deepcopy(notebook)
    metadata = cleaned.get("metadata")
    if isinstance(metadata, dict):
        metadata.pop("nuke-notebook", None)
    return cleaned


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


def test_jupyterlab_to_nuke_to_jupyterlab_roundtrip(
    interop_paths: InteropPaths,
    jupyterlab_server: JupyterLabServer,
) -> None:
    nbformat = pytest.importorskip("nbformat")
    notebook_name = "jl-origin.ipynb"
    notebook_path = interop_paths.workspace / notebook_name

    setup_source = (
        "import platform\n"
        "value = 40\n"
        "value += 2\n"
        "print('jl setup', value, platform.python_version())\n"
    )
    result_source = (
        "from IPython.display import display\n"
        f"display({{'image/png': {TINY_PNG_BASE64!r}, "
        "'text/plain': 'display fallback', "
        f"{RICH_MIME!r}: {{'kept': True, 'origin': 'jupyterlab'}}}}, raw=True)\n"
        "print('JL dependent', value)\n"
        "value + 1\n"
    )
    notebook = _make_notebook(
        origin="jupyterlab",
        setup_source=setup_source,
        result_source=result_source,
    )

    # JupyterLab creates/saves the notebook through its server contents API.
    jupyterlab_server.save_notebook(notebook_name, notebook)
    _assert_valid_notebook(notebook_path)

    # Execute with a real kernel launched from the JupyterLab environment,
    # then save the executed notebook back through JupyterLab's serializer.
    executed = _execute_with_jupyterlab_kernel(interop_paths, notebook_path)
    jupyterlab_server.save_notebook(notebook_name, executed)
    saved_after_jupyterlab = _assert_valid_notebook(notebook_path)
    content_via_server = jupyterlab_server.read_notebook(notebook_name)
    nbformat.validate(nbformat.from_dict(content_via_server))

    _assert_preserved_identity(
        saved_after_jupyterlab,
        expected_ids=["jupyterlab-md-cell", "jupyterlab-setup-cell", "jupyterlab-result-cell"],
        origin="jupyterlab",
        edited_source=result_source,
        expected_setup_source=setup_source,
    )
    assert [cell.get("execution_count") for cell in saved_after_jupyterlab["cells"][1:]] == [1, 2]
    result_cell = saved_after_jupyterlab["cells"][2]
    rich_outputs = _rich_outputs_for_cell(result_cell)
    assert rich_outputs, "JupyterLab execution produced no rich output"
    display_output = next(
        output
        for output in rich_outputs
        if "image/png" in output.get("data", {}) and RICH_MIME in output.get("data", {})
    )
    mime_bundle = display_output["data"]
    assert "display fallback" in _text_value(mime_bundle["text/plain"])
    assert _base64_value(mime_bundle["image/png"]) == TINY_PNG_BASE64
    assert _json_mime_value(mime_bundle[RICH_MIME]) == {"kept": True, "origin": "jupyterlab"}
    assert "JL dependent 42" in _all_output_text(result_cell)
    assert any(
        output.get("output_type") == "execute_result"
        and _text_value(output["data"].get("text/plain", "")) == "43"
        for output in result_cell["outputs"]
        if isinstance(output.get("data"), dict)
    )

    # Open in the Nuke runtime, edit one input, run all cells fresh, and save.
    nuke_edit = result_source.replace("value + 1", "value + 10") + "# edited by nuke\n"
    nuke_result = _run_nuke_all(
        interop_paths,
        saved_after_jupyterlab,
        run_id="jl-to-nuke",
        edits={"jupyterlab-result-cell": nuke_edit},
    )
    saved_after_nuke = _save_notebook(notebook_path, nuke_result)
    _assert_preserved_identity(
        saved_after_nuke,
        expected_ids=["jupyterlab-md-cell", "jupyterlab-setup-cell", "jupyterlab-result-cell"],
        origin="jupyterlab",
        edited_source=nuke_edit,
        expected_setup_source=setup_source,
    )
    assert [cell.get("execution_count") for cell in saved_after_nuke["cells"][1:]] == [1, 2]
    nuke_result_cell = saved_after_nuke["cells"][2]
    assert "JL dependent 42" in _all_output_text(nuke_result_cell)
    assert "52" in _all_output_text(nuke_result_cell)
    assert "43" not in _all_output_text(nuke_result_cell)
    nuke_display_output = next(
        output
        for output in _rich_outputs_for_cell(nuke_result_cell)
        if "image/png" in output.get("data", {})
    )
    nuke_mime_bundle = nuke_display_output["data"]
    assert _text_value(nuke_mime_bundle["text/plain"]) == "display fallback"
    assert _base64_value(nuke_mime_bundle["image/png"]) == TINY_PNG_BASE64
    assert _json_mime_value(nuke_mime_bundle[RICH_MIME]) == {
        "kept": True,
        "origin": "jupyterlab",
    }

    # Reopen in the JupyterLab environment: fresh clean-kernel run and save.
    reopened = _execute_with_jupyterlab_kernel(interop_paths, notebook_path)
    jupyterlab_server.save_notebook(notebook_name, reopened)
    saved_final = _assert_valid_notebook(notebook_path)
    _assert_preserved_identity(
        saved_final,
        expected_ids=["jupyterlab-md-cell", "jupyterlab-setup-cell", "jupyterlab-result-cell"],
        origin="jupyterlab",
        edited_source=nuke_edit,
        expected_setup_source=setup_source,
    )
    assert [cell.get("execution_count") for cell in saved_final["cells"][1:]] == [1, 2]
    final_result_cell = saved_final["cells"][2]
    assert "JL dependent 42" in _all_output_text(final_result_cell)
    assert "52" in _all_output_text(final_result_cell)
    assert "43" not in _all_output_text(final_result_cell)


def test_nuke_to_jupyterlab_to_nuke_roundtrip(
    interop_paths: InteropPaths,
    jupyterlab_server: JupyterLabServer,
) -> None:
    nbformat = pytest.importorskip("nbformat")
    notebook_name = "nuke-origin.ipynb"
    notebook_path = interop_paths.workspace / notebook_name

    setup_source = (
        "import platform\n"
        "base = 6\n"
        "factor = 7\n"
        "print('nuke setup', base * factor, platform.python_version())\n"
    )
    result_source = (
        "from IPython.display import display\n"
        f"display({{'image/png': {TINY_PNG_BASE64!r}, "
        "'text/plain': 'image fallback'}, raw=True)\n"
        "display({'text/plain': 'rich display fallback', "
        f"{UNSUPPORTED_MIME!r}: {{'unknown': [1, 2]}}}}, raw=True)\n"
        "print('nuke dependent', base * factor)\n"
        "base * factor + 1\n"
    )
    notebook = _make_notebook(
        origin="nuke",
        setup_source=setup_source,
        result_source=result_source,
    )

    # Nuke creates/runs/saves the standard notebook through the real helper.
    nuke_result = _run_nuke_all(interop_paths, notebook, run_id="nuke-to-jl", edits=None)
    saved_after_nuke = _save_notebook(notebook_path, nuke_result)
    _assert_preserved_identity(
        saved_after_nuke,
        expected_ids=["nuke-md-cell", "nuke-setup-cell", "nuke-result-cell"],
        origin="nuke",
        edited_source=result_source,
        expected_setup_source=setup_source,
    )
    assert [cell.get("execution_count") for cell in saved_after_nuke["cells"][1:]] == [1, 2]
    nuke_result_cell = saved_after_nuke["cells"][2]
    assert "nuke dependent 42" in _all_output_text(nuke_result_cell)
    assert "43" in _all_output_text(nuke_result_cell)
    nuke_rich = _rich_outputs_for_cell(nuke_result_cell)
    image_output = next(output for output in nuke_rich if "image/png" in output.get("data", {}))
    assert _base64_value(image_output["data"]["image/png"]) == TINY_PNG_BASE64
    assert _text_value(image_output["data"]["text/plain"]) == "image fallback"
    fallback_output = next(
        output for output in nuke_rich if UNSUPPORTED_MIME in output.get("data", {})
    )
    assert _text_value(fallback_output["data"]["text/plain"]) == "rich display fallback"
    assert _json_mime_value(fallback_output["data"][UNSUPPORTED_MIME]) == {"unknown": [1, 2]}

    # Open in real JupyterLab: the server can read it as a standard notebook and
    # the saved outputs already contain standard fallbacks before execution.
    content_via_server = jupyterlab_server.read_notebook(notebook_name)
    jupyterlab_notebook = nbformat.from_dict(content_via_server)
    nbformat.validate(jupyterlab_notebook)
    _assert_preserved_identity(
        jupyterlab_notebook,
        expected_ids=["nuke-md-cell", "nuke-setup-cell", "nuke-result-cell"],
        origin="nuke",
        edited_source=result_source,
        expected_setup_source=setup_source,
    )
    opened_result = jupyterlab_notebook["cells"][2]
    assert "rich display fallback" in _all_output_text(opened_result)
    assert "image fallback" in _all_output_text(opened_result)
    assert "nuke dependent 42" in _all_output_text(opened_result)

    # Edit a cell inside the JupyterLab-authored notebook, execute with a fresh
    # kernel, and save through JupyterLab's contents serializer.
    jupyterlab_edit = result_source.replace("base * factor + 1", "base * factor + 5")
    edited_notebook = nbformat.read(notebook_path, as_version=nbformat.NO_CONVERT)
    for cell in edited_notebook["cells"]:
        if cell.get("id") == "nuke-result-cell":
            cell["source"] = jupyterlab_edit
    nbformat.write(edited_notebook, notebook_path)
    jupyterlab_executed = _execute_with_jupyterlab_kernel(interop_paths, notebook_path)
    jupyterlab_server.save_notebook(notebook_name, jupyterlab_executed)
    saved_after_jupyterlab = _assert_valid_notebook(notebook_path)
    _assert_preserved_identity(
        saved_after_jupyterlab,
        expected_ids=["nuke-md-cell", "nuke-setup-cell", "nuke-result-cell"],
        origin="nuke",
        edited_source=jupyterlab_edit,
        expected_setup_source=setup_source,
    )
    assert [cell.get("execution_count") for cell in saved_after_jupyterlab["cells"][1:]] == [
        1,
        2,
    ]
    jl_result_cell = saved_after_jupyterlab["cells"][2]
    assert "nuke dependent 42" in _all_output_text(jl_result_cell)
    assert "47" in _all_output_text(jl_result_cell)
    assert "43" not in _all_output_text(jl_result_cell)
    jl_rich = _rich_outputs_for_cell(jl_result_cell)
    jl_image_output = next(output for output in jl_rich if "image/png" in output.get("data", {}))
    assert _base64_value(jl_image_output["data"]["image/png"]) == TINY_PNG_BASE64
    assert _text_value(jl_image_output["data"]["text/plain"]) == "image fallback"
    jl_fallback_output = next(
        output for output in jl_rich if UNSUPPORTED_MIME in output.get("data", {})
    )
    assert _text_value(jl_fallback_output["data"]["text/plain"]) == "rich display fallback"
    assert _json_mime_value(jl_fallback_output["data"][UNSUPPORTED_MIME]) == {"unknown": [1, 2]}
    assert any(
        output.get("output_type") == "execute_result"
        and _text_value(output["data"].get("text/plain", "")) == "47"
        for output in jl_result_cell["outputs"]
        if isinstance(output.get("data"), dict)
    )

    # Reopen in the Nuke runtime and verify the edit and fresh rerun.
    nuke_final = _run_nuke_all(
        interop_paths,
        saved_after_jupyterlab,
        run_id="jl-to-nuke-final",
        edits=None,
    )
    saved_final = _save_notebook(notebook_path, nuke_final)
    _assert_preserved_identity(
        saved_final,
        expected_ids=["nuke-md-cell", "nuke-setup-cell", "nuke-result-cell"],
        origin="nuke",
        edited_source=jupyterlab_edit,
        expected_setup_source=setup_source,
    )
    assert [cell.get("execution_count") for cell in saved_final["cells"][1:]] == [1, 2]
    final_result_cell = saved_final["cells"][2]
    assert "nuke dependent 42" in _all_output_text(final_result_cell)
    assert "47" in _all_output_text(final_result_cell)
    assert "43" not in _all_output_text(final_result_cell)
    final_rich = _rich_outputs_for_cell(final_result_cell)
    final_image_output = next(
        output for output in final_rich if "image/png" in output.get("data", {})
    )
    assert _base64_value(final_image_output["data"]["image/png"]) == TINY_PNG_BASE64
    assert _text_value(final_image_output["data"]["text/plain"]) == "image fallback"
    final_fallback_output = next(
        output for output in final_rich if UNSUPPORTED_MIME in output.get("data", {})
    )
    assert _text_value(final_fallback_output["data"]["text/plain"]) == "rich display fallback"
    assert _json_mime_value(final_fallback_output["data"][UNSUPPORTED_MIME]) == {"unknown": [1, 2]}
    assert any(
        output.get("output_type") == "execute_result"
        and _text_value(output["data"].get("text/plain", "")) == "47"
        for output in final_result_cell["outputs"]
        if isinstance(output.get("data"), dict)
    )


def test_optional_nuke_metadata_removal_roundtrip(
    interop_paths: InteropPaths,
    jupyterlab_server: JupyterLabServer,
) -> None:
    nbformat = pytest.importorskip("nbformat")
    notebook_name = "nuke-provenance.ipynb"
    notebook_path = interop_paths.workspace / notebook_name

    setup_source = (
        "import platform\n"
        "base = 6\n"
        "factor = 7\n"
        "print('nuke setup', base * factor, platform.python_version())\n"
    )
    result_source = (
        "from IPython.display import display\n"
        f"display({{'image/png': {TINY_PNG_BASE64!r}, "
        "'text/plain': 'image fallback'}, raw=True)\n"
        "display({'text/plain': 'rich display fallback', "
        f"{UNSUPPORTED_MIME!r}: {{'unknown': [1, 2]}}}}, raw=True)\n"
        "print('nuke dependent', base * factor)\n"
        "base * factor + 1\n"
    )
    notebook = _make_notebook(
        origin="nuke",
        setup_source=setup_source,
        result_source=result_source,
    )
    notebook["metadata"]["nuke-notebook"] = {
        "version": 1,
        "provenance": {
            "schemaVersion": 1,
            "recipeId": "nuke-cad.document",
            "recipeVersion": "1.0.0",
            "title": "CAD model report: Provenance Probe",
            "origin": "Saved .nuke-cad document · models/provenance-probe.nuke-cad",
            "artifactKind": "nuke-cad.document",
            "artifactPath": "models/provenance-probe.nuke-cad",
            "capturedAt": "2026-01-02T03:04:05.000Z",
            "dependencies": [],
        },
    }
    nbformat.validate(notebook)

    # Nuke runs/saves the notebook and preserves the optional provenance
    # namespace verbatim.
    nuke_result = _run_nuke_all(
        interop_paths,
        notebook,
        run_id="provenance-to-jl",
        edits=None,
    )
    saved_with_provenance = _save_notebook(notebook_path, nuke_result)
    assert (
        saved_with_provenance["metadata"]["nuke-notebook"] == notebook["metadata"]["nuke-notebook"]
    )
    _assert_preserved_identity(
        saved_with_provenance,
        expected_ids=["nuke-md-cell", "nuke-setup-cell", "nuke-result-cell"],
        origin="nuke",
        edited_source=result_source,
        expected_setup_source=setup_source,
    )
    assert [cell.get("execution_count") for cell in saved_with_provenance["cells"][1:]] == [
        1,
        2,
    ]

    # JupyterLab's contents API reads the provenance-bearing file unchanged.
    content_with_provenance = jupyterlab_server.read_notebook(notebook_name)
    opened_with_provenance = nbformat.from_dict(content_with_provenance)
    nbformat.validate(opened_with_provenance)
    assert (
        opened_with_provenance["metadata"]["nuke-notebook"] == notebook["metadata"]["nuke-notebook"]
    )

    # Remove only the optional Nuke metadata namespace; every other semantic
    # field must remain identical.
    stripped = _strip_optional_nuke_metadata(saved_with_provenance)
    assert "nuke-notebook" not in stripped["metadata"]
    expected_without_namespace = copy.deepcopy(saved_with_provenance)
    del expected_without_namespace["metadata"]["nuke-notebook"]
    assert json.loads(nbformat.writes(stripped)) == json.loads(
        nbformat.writes(expected_without_namespace)
    )
    saved_stripped = _save_notebook(notebook_path, stripped)
    assert "nuke-notebook" not in saved_stripped["metadata"]
    _assert_preserved_identity(
        saved_stripped,
        expected_ids=["nuke-md-cell", "nuke-setup-cell", "nuke-result-cell"],
        origin="nuke",
        edited_source=result_source,
        expected_setup_source=setup_source,
    )

    # The stripped notebook still opens and runs in the real JupyterLab
    # environment and saves through the JupyterLab contents serializer.
    content_after_strip = jupyterlab_server.read_notebook(notebook_name)
    opened_after_strip = nbformat.from_dict(content_after_strip)
    nbformat.validate(opened_after_strip)
    assert "nuke-notebook" not in opened_after_strip["metadata"]
    _assert_preserved_identity(
        opened_after_strip,
        expected_ids=["nuke-md-cell", "nuke-setup-cell", "nuke-result-cell"],
        origin="nuke",
        edited_source=result_source,
        expected_setup_source=setup_source,
    )
    opened_result = opened_after_strip["cells"][2]
    assert "rich display fallback" in _all_output_text(opened_result)
    assert "image fallback" in _all_output_text(opened_result)
    assert "nuke dependent 42" in _all_output_text(opened_result)

    jupyterlab_executed = _execute_with_jupyterlab_kernel(interop_paths, notebook_path)
    jupyterlab_server.save_notebook(notebook_name, jupyterlab_executed)
    saved_after_jupyterlab = _assert_valid_notebook(notebook_path)
    assert "nuke-notebook" not in saved_after_jupyterlab["metadata"]
    _assert_preserved_identity(
        saved_after_jupyterlab,
        expected_ids=["nuke-md-cell", "nuke-setup-cell", "nuke-result-cell"],
        origin="nuke",
        edited_source=result_source,
        expected_setup_source=setup_source,
    )
    assert [cell.get("execution_count") for cell in saved_after_jupyterlab["cells"][1:]] == [
        1,
        2,
    ]
    jl_result_cell = saved_after_jupyterlab["cells"][2]
    assert "nuke dependent 42" in _all_output_text(jl_result_cell)
    assert "43" in _all_output_text(jl_result_cell)
    jl_rich = _rich_outputs_for_cell(jl_result_cell)
    jl_image_output = next(output for output in jl_rich if "image/png" in output.get("data", {}))
    assert _base64_value(jl_image_output["data"]["image/png"]) == TINY_PNG_BASE64
    assert _text_value(jl_image_output["data"]["text/plain"]) == "image fallback"
    jl_fallback_output = next(
        output for output in jl_rich if UNSUPPORTED_MIME in output.get("data", {})
    )
    assert _text_value(jl_fallback_output["data"]["text/plain"]) == "rich display fallback"
    assert _json_mime_value(jl_fallback_output["data"][UNSUPPORTED_MIME]) == {"unknown": [1, 2]}

    # Reopen in the Nuke runtime and confirm the no-provenance notebook still
    # runs and round-trips without restoring the optional metadata.
    nuke_final = _run_nuke_all(
        interop_paths,
        saved_after_jupyterlab,
        run_id="jl-to-nuke-provenance-final",
        edits=None,
    )
    saved_final = _save_notebook(notebook_path, nuke_final)
    assert "nuke-notebook" not in saved_final["metadata"]
    _assert_preserved_identity(
        saved_final,
        expected_ids=["nuke-md-cell", "nuke-setup-cell", "nuke-result-cell"],
        origin="nuke",
        edited_source=result_source,
        expected_setup_source=setup_source,
    )
    assert [cell.get("execution_count") for cell in saved_final["cells"][1:]] == [1, 2]
    final_result_cell = saved_final["cells"][2]
    assert "nuke dependent 42" in _all_output_text(final_result_cell)
    assert "43" in _all_output_text(final_result_cell)
    final_rich = _rich_outputs_for_cell(final_result_cell)
    final_image_output = next(
        output for output in final_rich if "image/png" in output.get("data", {})
    )
    assert _base64_value(final_image_output["data"]["image/png"]) == TINY_PNG_BASE64
    assert _text_value(final_image_output["data"]["text/plain"]) == "image fallback"
    final_fallback_output = next(
        output for output in final_rich if UNSUPPORTED_MIME in output.get("data", {})
    )
    assert _text_value(final_fallback_output["data"]["text/plain"]) == "rich display fallback"
    assert _json_mime_value(final_fallback_output["data"][UNSUPPORTED_MIME]) == {"unknown": [1, 2]}

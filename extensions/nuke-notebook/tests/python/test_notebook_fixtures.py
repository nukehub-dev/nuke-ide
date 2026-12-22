"""Fixture contracts for standard nbformat 4 notebook interoperability."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"

VALID_FIXTURES = {
    "mixed-v4.5.ipynb": (4, 5),
    "legacy-v4.2-no-ids.ipynb": (4, 2),
    "non-python-kernel.ipynb": (4, 5),
    "widget-state.ipynb": (4, 5),
    "crlf-v4.5.ipynb": (4, 5),
}


def load_fixture(name: str) -> dict[str, object]:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def test_fixture_inventory_is_present() -> None:
    for name in [*VALID_FIXTURES, "malformed-cells.ipynb", "invalid-json.ipynb"]:
        assert (FIXTURES / name).is_file(), f"missing fixture {name}"


def test_valid_fixture_structure_without_nbformat() -> None:
    mixed = load_fixture("mixed-v4.5.ipynb")
    assert mixed["nbformat"] == 4
    assert mixed["nbformat_minor"] == 5
    cells = mixed["cells"]
    assert [cell["cell_type"] for cell in cells] == ["markdown", "code", "raw"]
    assert [cell["id"] for cell in cells] == ["notes-cell", "code-cell", "raw-cell"]
    assert cells[0]["attachments"] == {"tiny.txt": {"text/plain": "attachment text"}}
    assert cells[1]["execution_count"] is None
    assert cells[1]["outputs"][0]["data"]["application/vnd.example.unknown+json"] == {
        "kept": True,
        "nested": [1, 2],
    }
    assert "β" in "".join(cells[0]["source"])

    legacy = load_fixture("legacy-v4.2-no-ids.ipynb")
    assert legacy["nbformat_minor"] == 2
    assert all("id" not in cell for cell in legacy["cells"])

    non_python = load_fixture("non-python-kernel.ipynb")
    assert non_python["metadata"]["kernelspec"]["language"] == "julia"

    widget = load_fixture("widget-state.ipynb")
    assert "widgets" in widget["metadata"]
    output_data = widget["cells"][0]["outputs"][0]["data"]
    assert "application/vnd.jupyter.widget-view+json" in output_data
    assert output_data["text/plain"] == ["interactive widget fallback"]

    malformed = load_fixture("malformed-cells.ipynb")
    assert malformed["cells"][0]["cell_type"] == "code"
    assert "source" not in malformed["cells"][0]

    with pytest.raises(json.JSONDecodeError):
        load_fixture("invalid-json.ipynb")


def test_crlf_fixture_preserves_bytes_and_parsed_values() -> None:
    raw = (FIXTURES / "crlf-v4.5.ipynb").read_bytes()
    assert b"\r\n" in raw
    assert raw.count(b"\n") == raw.count(b"\r\n")
    crlf_document = json.loads(raw.decode("utf-8"))
    mixed_document = load_fixture("mixed-v4.5.ipynb")
    assert crlf_document == mixed_document
    assert crlf_document["cells"][0]["source"] == [
        "# Round trip β\n",
        "\n",
        "[attachment](attachment:tiny.txt)",
    ]
    # Reading and parsing must never rewrite the committed fixture.
    assert (FIXTURES / "crlf-v4.5.ipynb").read_bytes() == raw


def test_valid_fixtures_validate_with_nbformat() -> None:
    nbformat = pytest.importorskip("nbformat")
    for name, expected_version in VALID_FIXTURES.items():
        notebook = nbformat.read(FIXTURES / name, as_version=nbformat.NO_CONVERT)
        assert (notebook.nbformat, notebook.nbformat_minor) == expected_version
        nbformat.validate(notebook)


def test_invalid_json_and_malformed_cells_are_rejected() -> None:
    nbformat = pytest.importorskip("nbformat")
    with pytest.raises(nbformat.reader.NotJSONError):
        nbformat.read(FIXTURES / "invalid-json.ipynb", as_version=nbformat.NO_CONVERT)

    malformed = nbformat.read(FIXTURES / "malformed-cells.ipynb", as_version=nbformat.NO_CONVERT)
    with pytest.raises(nbformat.ValidationError):
        nbformat.validate(malformed)

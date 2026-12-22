// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice,
//    this list of conditions and the following disclaimer in the documentation
//    and/or other materials provided with the distribution.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
// AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
// IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
// LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
    applySingleSourceEdit,
    cellIds,
    ensureUniqueCellIds,
    generatePortablePythonKernelMetadata,
    getNotebookLanguage,
    getPythonExecutionBlockReason,
    injectOptionalProvenance,
    isCodeCell,
    isMarkdownCell,
    isRawCell,
    isSupportedPythonKernel,
    NUKE_NOTEBOOK_METADATA_NAMESPACE,
    NUKE_NOTEBOOK_PROVENANCE_VERSION,
    parseNotebookDocument,
    sanitizeOptionalProvenance,
    serializeNotebookDocument,
    snapshotDocument,
    stripOptionalNukeMetadata,
    validateNotebookRoot
} from './notebook-file-contract';
import type { NotebookDocument } from './notebook-file-contract';

const FIXTURES_DIR = path.resolve(__dirname, '../../tests/fixtures');

function readFixture(name: string): string {
    return fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8');
}

function mixedDocument(): NotebookDocument {
    const result = parseNotebookDocument(readFixture('mixed-v4.5.ipynb'));
    if (!result.valid) {
        throw new Error(result.readOnlyReason);
    }
    return result.document;
}

function makeDocument(cellCount: number): NotebookDocument {
    const cells = Array.from({ length: cellCount }, (_value, index) => ({
        cell_type: 'code' as const,
        id: `cell-${index}`,
        execution_count: index === 0 ? null : index,
        metadata: { custom: `meta-${index}` },
        outputs:
            index % 2 === 0
                ? []
                : [
                      {
                          output_type: 'execute_result',
                          execution_count: index,
                          data: {
                              'text/plain': [`result-${index}`],
                              'application/vnd.example.unknown+json': { index, nested: [1, 2, 3] }
                          },
                          metadata: {}
                      }
                  ],
        source: [`x_${index} = ${index}\n`, `print('λ', x_${index})`]
    }));
    return {
        cells,
        metadata: {
            kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
            language_info: { name: 'python' },
            custom_root: { keep: true }
        },
        nbformat: 4,
        nbformat_minor: 5,
        custom_additive_root: { version: 2 }
    };
}

describe('fixture compatibility', () => {
    it('parses mixed nbformat 4.5 preserving attachments, unknown metadata, unknown MIME, null counts and non-ASCII', () => {
        const result = parseNotebookDocument(readFixture('mixed-v4.5.ipynb'));
        expect(result.valid).toBe(true);
        if (!result.valid) {
            return;
        }
        expect(result.warnings).toEqual([]);
        expect(result.nbformatMinor).toBe(5);
        expect(result.newline).toBe('\n');
        expect(result.document.nbformat).toBe(4);
        expect(result.document.nbformat_minor).toBe(5);
        expect(cellIds(result.document)).toEqual(['notes-cell', 'code-cell', 'raw-cell']);
        expect(result.document.cells.map((cell) => cell.cell_type)).toEqual(['markdown', 'code', 'raw']);
        expect(isMarkdownCell(result.document.cells[0])).toBe(true);
        expect(isCodeCell(result.document.cells[1])).toBe(true);
        expect(isRawCell(result.document.cells[2])).toBe(true);
        expect(isRawCell(result.document.cells[1])).toBe(false);

        const markdown = result.document.cells[0];
        expect(markdown.attachments).toEqual({ 'tiny.txt': { 'text/plain': 'attachment text' } });
        expect(markdown.metadata).toEqual({ tags: ['portable'], custom: { keep: 'exactly-this' } });
        expect(markdown.source).toEqual(['# Round trip β\n', '\n', '[attachment](attachment:tiny.txt)']);

        const code = result.document.cells[1];
        expect(code.execution_count).toBeNull();
        expect(code.metadata).toEqual({ tags: ['parameters'], unknown_flag: false });
        expect(code.outputs?.[0]).toEqual({
            output_type: 'execute_result',
            execution_count: null,
            data: {
                'text/plain': ['42'],
                'application/vnd.example.unknown+json': { kept: true, nested: [1, 2] }
            },
            metadata: {}
        });
        expect(code.source).toEqual(['x = 21 * 2\n', "print('λ', x)"]);
        expect((result.document.metadata as Record<string, unknown>).custom_doc_meta).toEqual({ version: 2 });
        expect(isSupportedPythonKernel(result.document)).toBe(true);
        expect(getNotebookLanguage(result.document)).toBe('python');
        expect(getPythonExecutionBlockReason(result.document)).toBeUndefined();
    });

    it('accepts legacy nbformat 4.2 without cell ids and never converts it implicitly', () => {
        const result = parseNotebookDocument(readFixture('legacy-v4.2-no-ids.ipynb'));
        expect(result.valid).toBe(true);
        if (!result.valid) {
            return;
        }
        expect(result.document.nbformat_minor).toBe(2);
        expect(result.document.cells.every((cell) => !('id' in cell))).toBe(true);
        expect(cellIds(result.document)).toEqual([undefined, undefined]);
        expect(result.document.cells[0].source).toEqual(["print('hello')"]);
        expect(result.document.cells[0].execution_count).toBe(2);
        expect(result.document.cells[0].outputs?.[0]).toEqual({ name: 'stdout', output_type: 'stream', text: ['hello\n'] });
        expect(result.warnings).toEqual([]);
        expect(isSupportedPythonKernel(result.document)).toBe(true);
    });

    it('marks non-Python kernels as unsupported for Python execution without modifying the document', () => {
        const result = parseNotebookDocument(readFixture('non-python-kernel.ipynb'));
        expect(result.valid).toBe(true);
        if (!result.valid) {
            return;
        }
        expect(isSupportedPythonKernel(result.document)).toBe(false);
        expect(getNotebookLanguage(result.document)).toBe('julia');
        expect(getPythonExecutionBlockReason(result.document)).toContain("language 'julia'");
        expect(result.document.cells[0].source).toEqual(['1 + 1']);
        expect(result.document.cells[0].outputs?.[0]).toEqual({
            output_type: 'execute_result',
            execution_count: 1,
            data: { 'text/plain': ['2'] },
            metadata: {}
        });
        expect((result.document.metadata as Record<string, unknown>).kernelspec).toEqual({
            display_name: 'Julia 1.10',
            language: 'julia',
            name: 'julia-1.10'
        });
        expect(getPythonExecutionBlockReason({ metadata: {} })).toContain("language 'unknown'");
    });

    it('preserves widget MIME bundles and widget state inertly across snapshots and edits', () => {
        const result = parseNotebookDocument(readFixture('widget-state.ipynb'));
        expect(result.valid).toBe(true);
        if (!result.valid) {
            return;
        }
        const widgetMetadata = (result.document.metadata as Record<string, unknown>).widgets;
        expect(widgetMetadata).toEqual({
            'application/vnd.jupyter.widget-state+json': {
                state: {
                    '01234567-89ab-cdef-0123-456789abcdef': {
                        model_name: 'IntSliderModel',
                        model_module: '@jupyter-widgets/controls',
                        state: { value: 3 }
                    }
                },
                version_major: 2,
                version_minor: 0
            }
        });
        const widgetOutput = result.document.cells[0].outputs?.[0];
        expect(widgetOutput?.data).toEqual({
            'application/vnd.jupyter.widget-view+json': {
                version_major: 2,
                version_minor: 0,
                model_id: '01234567-89ab-cdef-0123-456789abcdef'
            },
            'text/plain': ['interactive widget fallback']
        });

        const snapshot = snapshotDocument(result.document);
        expect(snapshot).toEqual(result.document);
        snapshot.cells[0].outputs![0].data = { changed: true };
        expect(result.document.cells[0].outputs?.[0].data).not.toEqual({ changed: true });

        const edited = applySingleSourceEdit(result.document, 0, 'print("widget")');
        expect(edited.cells[0].source).toBe('print("widget")');
        expect(edited.cells[0].outputs).toEqual(result.document.cells[0].outputs);
        expect(edited.metadata).toEqual(result.document.metadata);
        expect(edited.cells[0].id).toBe('widget-cell');
    });

    it('rejects malformed cells and invalid JSON with a read-only reason', () => {
        const malformed = parseNotebookDocument(readFixture('malformed-cells.ipynb'));
        expect(malformed.valid).toBe(false);
        if (!malformed.valid) {
            expect(malformed.readOnlyReason).toContain('source');
            expect(malformed.readOnlyReason).toContain('Malformed notebook');
        }
        const invalidJson = parseNotebookDocument(readFixture('invalid-json.ipynb'));
        expect(invalidJson.valid).toBe(false);
        if (!invalidJson.valid) {
            expect(invalidJson.readOnlyReason).toContain('Invalid notebook JSON');
        }
        expect(parseNotebookDocument('not json at all').valid).toBe(false);
        expect(parseNotebookDocument(undefined as unknown as string).valid).toBe(false);
        expect(validateNotebookRoot(null).valid).toBe(false);
        expect(validateNotebookRoot([]).valid).toBe(false);
        expect(validateNotebookRoot({ nbformat: 3, nbformat_minor: 0, cells: [], metadata: {} }).valid).toBe(false);
        expect(validateNotebookRoot({ nbformat: 4, nbformat_minor: '5', cells: [], metadata: {} }).valid).toBe(false);
        expect(validateNotebookRoot({ nbformat: 4, nbformat_minor: 5, cells: {}, metadata: {} }).valid).toBe(false);
        expect(validateNotebookRoot({ nbformat: 4, nbformat_minor: 5, cells: [], metadata: [] }).valid).toBe(false);
        expect(
            validateNotebookRoot({
                nbformat: 4,
                nbformat_minor: 5,
                cells: [{ cell_type: 'code', source: 'x', metadata: {}, outputs: 'bad' }],
                metadata: {}
            }).valid
        ).toBe(false);
        expect(
            validateNotebookRoot({
                nbformat: 4,
                nbformat_minor: 5,
                cells: [{ cell_type: 'code', source: 42, metadata: {}, outputs: [] }],
                metadata: {}
            }).valid
        ).toBe(false);
        expect(
            validateNotebookRoot({
                nbformat: 4,
                nbformat_minor: 5,
                cells: [{ cell_type: 'markdown', source: 'x', id: 'bad id', metadata: {} }],
                metadata: {}
            }).valid
        ).toBe(false);
        expect(
            validateNotebookRoot({
                nbformat: 4,
                nbformat_minor: 5,
                cells: [{ cell_type: 'markdown', source: 'x', metadata: {} }],
                metadata: {}
            }).valid
        ).toBe(false);
        expect(
            validateNotebookRoot({
                nbformat: 4,
                nbformat_minor: 5,
                cells: [
                    { cell_type: 'markdown', id: 'dup', source: 'a', metadata: {} },
                    { cell_type: 'markdown', id: 'dup', source: 'b', metadata: {} }
                ],
                metadata: {}
            })
        ).toMatchObject({ valid: true });
        const duplicateWarning = validateNotebookRoot({
            nbformat: 4,
            nbformat_minor: 5,
            cells: [
                { cell_type: 'markdown', id: 'dup', source: 'a', metadata: {} },
                { cell_type: 'markdown', id: 'dup', source: 'b', metadata: {} }
            ],
            metadata: {}
        });
        expect(duplicateWarning.valid && duplicateWarning.warnings.length).toBeGreaterThan(0);
    });

    it('parses CRLF notebooks without corrupting JSON values or the input file', () => {
        const rawBefore = fs.readFileSync(path.join(FIXTURES_DIR, 'crlf-v4.5.ipynb'));
        const rawText = rawBefore.toString('utf8');
        expect(rawText).toContain('\r\n');
        expect(rawText.includes('\n')).toBe(true);
        const result = parseNotebookDocument(rawText);
        expect(result.valid).toBe(true);
        if (!result.valid) {
            return;
        }
        expect(result.newline).toBe('\r\n');
        expect(result.sourceText).toBe(rawText);
        expect(result.document).toEqual(mixedDocument());
        expect(result.document.cells[0].source).toEqual(['# Round trip β\n', '\n', '[attachment](attachment:tiny.txt)']);

        const reserialized = serializeNotebookDocument(result.document, { newline: '\r\n' });
        expect(reserialized).toContain('\r\n');
        expect(reserialized.replace(/\r\n/g, '')).not.toContain('\n');
        const reparsed = parseNotebookDocument(reserialized);
        expect(reparsed.valid).toBe(true);
        if (reparsed.valid) {
            expect(reparsed.document).toEqual(result.document);
        }
        expect(fs.readFileSync(path.join(FIXTURES_DIR, 'crlf-v4.5.ipynb'))).toEqual(rawBefore);
    });

    it('preserves additive minor fields with a warning and rejects unsupported formats', () => {
        const doc = makeDocument(2);
        doc.nbformat_minor = 6;
        doc.cells[0].future_field = { keep: [1, 2] };
        doc.metadata.future_metadata = { added: true };
        const serialized = serializeNotebookDocument(doc);
        const parsed = parseNotebookDocument(serialized);
        expect(parsed.valid).toBe(true);
        if (!parsed.valid) {
            return;
        }
        expect(parsed.nbformatMinor).toBe(6);
        expect(parsed.warnings.some((warning) => warning.includes('newer nbformat 4.6'))).toBe(true);
        expect(parsed.document).toEqual(doc);
        const edited = applySingleSourceEdit(parsed.document, 0, 'new source');
        expect(edited.cells[0].future_field).toEqual({ keep: [1, 2] });
        expect(edited.metadata).toEqual(doc.metadata);
        expect(edited.nbformat_minor).toBe(6);

        const nbformat3 = { cells: [], metadata: {}, nbformat: 3, nbformat_minor: 0 };
        const unsupported = parseNotebookDocument(JSON.stringify(nbformat3));
        expect(unsupported.valid).toBe(false);
        if (!unsupported.valid) {
            expect(unsupported.readOnlyReason).toContain('Unsupported notebook nbformat');
        }
    });
});

describe('document editing helpers', () => {
    it('applies one source edit while preserving every other field and not mutating the input', () => {
        const original = mixedDocument();
        const before = JSON.parse(JSON.stringify(original));
        const edited = applySingleSourceEdit(original, 1, 'new code λ\r\nprint(1)');
        expect(original).toEqual(before);
        expect(edited).not.toBe(original);
        expect(edited.cells).not.toBe(original.cells);
        expect(edited.cells[1].source).toBe('new code λ\r\nprint(1)');
        expect(edited.cells[0]).toEqual(original.cells[0]);
        expect(edited.cells[2]).toEqual(original.cells[2]);
        expect(edited.metadata).toEqual(original.metadata);
        expect(edited.nbformat).toBe(original.nbformat);
        expect(edited.nbformat_minor).toBe(original.nbformat_minor);
        expect(edited.cells[1].id).toBe('code-cell');
        expect(edited.cells[1].execution_count).toBeNull();
        expect(edited.cells[1].metadata).toEqual(original.cells[1].metadata);
        expect(edited.cells[1].outputs).toEqual(original.cells[1].outputs);
        expect(edited.cells).toHaveLength(original.cells.length);

        const arrayEdited = applySingleSourceEdit(original, 0, ['line one\n', 'line two']);
        expect(arrayEdited.cells[0].source).toEqual(['line one\n', 'line two']);
        expect(arrayEdited.cells[0].attachments).toEqual(original.cells[0].attachments);
        expect(arrayEdited.cells[0].metadata).toEqual(original.cells[0].metadata);
        expect(arrayEdited.cells[0].id).toBe('notes-cell');
        expect(() => applySingleSourceEdit(original, 5, 'x')).toThrow(RangeError);
        expect(() => applySingleSourceEdit(original, -1, 'x')).toThrow(RangeError);
        expect(() => applySingleSourceEdit(original, 0, 42 as unknown as string)).toThrow(TypeError);
    });

    it('assigns unique ids for duplicated and missing cells while preserving all other fields', () => {
        const doc = mixedDocument();
        const duplicated = snapshotDocument(doc);
        const duplicateCell = snapshotDocument({
            cells: [duplicated.cells[1]],
            metadata: {},
            nbformat: 4,
            nbformat_minor: 5
        }).cells[0];
        duplicated.cells.push(duplicateCell);
        duplicated.cells[duplicated.cells.length - 1].source = ['duplicate source'];
        const idsBefore = cellIds(duplicated);
        const fixed = ensureUniqueCellIds(duplicated);
        expect(duplicated).not.toBe(fixed);
        expect(cellIds(duplicated)).toEqual(idsBefore);
        const ids = cellIds(fixed);
        expect(ids).toHaveLength(4);
        expect(new Set(ids).size).toBe(4);
        expect(ids[0]).toBe('notes-cell');
        expect(ids[1]).toBe('code-cell');
        expect(ids[2]).toBe('raw-cell');
        expect(ids[3]).toBeTruthy();
        expect(fixed.cells[3].source).toEqual(['duplicate source']);
        expect(fixed.cells[3].outputs).toEqual(duplicated.cells[3].outputs);
        expect(fixed.cells[3].metadata).toEqual(duplicated.cells[3].metadata);
        expect(fixed.metadata).toEqual(duplicated.metadata);

        const legacyResult = parseNotebookDocument(readFixture('legacy-v4.2-no-ids.ipynb'));
        expect(legacyResult.valid).toBe(true);
        if (!legacyResult.valid) {
            return;
        }
        const idsAssigned = ensureUniqueCellIds(legacyResult.document);
        expect(cellIds(idsAssigned).every((id) => typeof id === 'string')).toBe(true);
        expect(new Set(cellIds(idsAssigned)).size).toBe(2);
        expect(idsAssigned.cells[0].source).toEqual(legacyResult.document.cells[0].source);
        expect(idsAssigned.cells[1].metadata).toEqual(legacyResult.document.cells[1].metadata);

        const customized = ensureUniqueCellIds(duplicated, () => 'custom-id');
        expect(cellIds(customized)).toEqual(['notes-cell', 'code-cell', 'raw-cell', 'custom-id']);
        const invalidGenerated = ensureUniqueCellIds(duplicated, () => 'bad id with spaces');
        expect(cellIds(invalidGenerated).every((id) => typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id))).toBe(true);
    });

    it('generates portable Python kernel metadata with standard fields only', () => {
        const metadata = generatePortablePythonKernelMetadata();
        expect(metadata).toEqual({
            kernelspec: {
                display_name: 'Python 3 (ipykernel)',
                language: 'python',
                name: 'python3'
            },
            language_info: { name: 'python' }
        });
        expect(Object.keys(metadata)).toEqual(['kernelspec', 'language_info']);
        expect(Object.keys(metadata.kernelspec).sort()).toEqual(['display_name', 'language', 'name']);
        expect(Object.keys(metadata.language_info)).toEqual(['name']);
        expect(JSON.stringify(metadata)).not.toMatch(/\/home\/|\/Users\/|[A-Za-z]:\\|file:\/\//);
    });

    it('handles 1 and 100 cell documents and large fixture equality via runtime generation', () => {
        for (const count of [1, 100]) {
            const doc = makeDocument(count);
            const serialized = serializeNotebookDocument(doc);
            const parsed = parseNotebookDocument(serialized);
            expect(parsed.valid).toBe(true);
            if (!parsed.valid) {
                continue;
            }
            expect(parsed.document).toEqual(doc);
            expect(parsed.document.cells).toHaveLength(count);
            const snapshot = snapshotDocument(parsed.document);
            expect(snapshot).toEqual(doc);
            const edited = applySingleSourceEdit(parsed.document, count - 1, `print(${count})`);
            expect(edited.cells[count - 1].source).toBe(`print(${count})`);
            expect(edited.cells.slice(0, count - 1)).toEqual(doc.cells.slice(0, count - 1));
            expect(edited.custom_additive_root).toEqual(doc.custom_additive_root);
            expect(edited.metadata).toEqual(doc.metadata);
        }
    });
});

describe('optional provenance metadata', () => {
    it('injects namespaced versioned non-secret provenance without machine paths', () => {
        const original = mixedDocument();
        const before = JSON.parse(JSON.stringify(original));
        const provenance = {
            origin: 'Run summary',
            recipeId: 'openmc-pincell',
            recipeVersion: '1.2.0',
            relativePath: 'runs/pincell/report.json',
            absolutePath: '/home/alice/project/run.h5',
            windowsPath: 'C:\\Users\\alice\\secret.json',
            fileUri: 'file:///home/alice/notebook.ipynb',
            token: 'abc',
            nested: {
                apiKey: 'should-drop',
                password: 'secret',
                credentialUrl: 'https://alice:pass@example.com/run',
                displayName: 'Pincell β',
                counts: [1, 2, 3],
                ok: true,
                depth: { keep: 'yes' }
            },
            bearer: 'Bearer some-token',
            runCount: 4
        };
        const injected = injectOptionalProvenance(original, provenance);
        expect(original).toEqual(before);
        const namespace = injected.metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE] as Record<string, unknown>;
        expect(namespace.version).toBe(NUKE_NOTEBOOK_PROVENANCE_VERSION);
        const sanitized = namespace.provenance as Record<string, unknown>;
        expect(sanitized.origin).toBe('Run summary');
        expect(sanitized.recipeId).toBe('openmc-pincell');
        expect(sanitized.recipeVersion).toBe('1.2.0');
        expect(sanitized.relativePath).toBe('runs/pincell/report.json');
        expect(sanitized.runCount).toBe(4);
        expect(sanitized.absolutePath).toBeUndefined();
        expect(sanitized.windowsPath).toBeUndefined();
        expect(sanitized.fileUri).toBeUndefined();
        expect(sanitized.token).toBeUndefined();
        expect(sanitized.bearer).toBeUndefined();
        const nested = sanitized.nested as Record<string, unknown>;
        expect(nested.displayName).toBe('Pincell β');
        expect(nested.counts).toEqual([1, 2, 3]);
        expect(nested.ok).toBe(true);
        expect(nested.depth).toEqual({ keep: 'yes' });
        expect(nested.apiKey).toBeUndefined();
        expect(nested.password).toBeUndefined();
        expect(nested.credentialUrl).toBeUndefined();

        const serializedMetadata = JSON.stringify(injected.metadata);
        expect(serializedMetadata).not.toContain('/home/');
        expect(serializedMetadata).not.toContain('C:\\\\Users');
        expect(serializedMetadata).not.toContain('file:///');
        expect(serializedMetadata).not.toContain('should-drop');
        expect(serializedMetadata).not.toContain('pass@');
        expect(serializedMetadata).not.toContain('some-token');
        expect(injected.cells).toEqual(original.cells);
        expect(injected.custom_doc_meta).toBeUndefined();
        expect((injected.metadata as Record<string, unknown>).custom_doc_meta).toEqual({ version: 2 });
    });

    it('keeps provenance optional and removable without dropping other metadata', () => {
        const original = mixedDocument();
        const injected = injectOptionalProvenance(original, { origin: 'Run summary' });
        const stripped = stripOptionalNukeMetadata(injected);
        expect(stripped).toEqual(original);
        expect(original.metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE]).toBeUndefined();
        expect(injected.metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE]).toBeDefined();
        expect(Object.prototype.hasOwnProperty.call(stripped.metadata, NUKE_NOTEBOOK_METADATA_NAMESPACE)).toBe(false);
        const strippedTwice = stripOptionalNukeMetadata(stripped);
        expect(strippedTwice).toEqual(original);

        const noSafeValues = injectOptionalProvenance(original, { token: 'x', path: '/home/alice/x', secret: { nested: true } });
        expect(noSafeValues).toEqual(original);
        expect(sanitizeOptionalProvenance({ origin: 'ok' })).toEqual({ origin: 'ok' });
        expect(sanitizeOptionalProvenance({ origin: '/tmp/x' })).toBeUndefined();
        expect(sanitizeOptionalProvenance('not an object')).toBeUndefined();
        const deep = sanitizeOptionalProvenance({ a: { b: { c: { d: { e: { f: { g: { h: { i: { j: 'too deep' } } } } } } } } } });
        expect(deep).toBeDefined();
        expect(JSON.stringify(deep)).not.toContain('too deep');
    });
});

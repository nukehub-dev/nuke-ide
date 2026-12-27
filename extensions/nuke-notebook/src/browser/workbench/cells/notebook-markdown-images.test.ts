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

import { describe, expect, it } from 'vitest';
import { URI } from '@theia/core/lib/common/uri';
import { CellEditType, CellKind } from '@theia/notebook/lib/common';
import { collectEquations } from './notebook-markdown-math';
import type {
    CellData,
    CellOutput,
    NotebookCellCollapseState,
    NotebookCellInternalMetadata,
    NotebookCellMetadata
} from '@theia/notebook/lib/common';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookModel } from '@theia/notebook/lib/browser/view-model/notebook-model';
import {
    NOTEBOOK_MARKDOWN_IMAGE_LIMITS,
    applyMarkdownImageInsertion,
    buildWorkspaceRelativeImageLink,
    captureMarkdownImageEditTarget,
    checkAttachmentBudgets,
    classifyMarkdownImageDestination,
    createUniqueAttachmentKey,
    encodeBase64,
    evaluateWorkspaceImageLink,
    findNotebookWorkspaceRoot,
    formatMarkdownImageMarkdown,
    parseRelativeImageDestination,
    prepareEmbeddedImageMetadata,
    prepareMarkdownImages,
    resolveAttachmentImage,
    resolveDataUriImage,
    resolveMarkdownRelativeDestination,
    suggestAltTextFromFilename,
    validateBase64Raster,
    validateMarkdownImageEditTarget,
    validateRasterBytes,
    type MarkdownImageEditCapture,
    type MarkdownImageEditorControlLike,
    type MarkdownImageTextModelLike
} from './notebook-markdown-images';

function makePng(width = 2, height = 3): Uint8Array {
    const bytes = new Uint8Array(24);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    bytes[11] = 13;
    bytes.set([0x49, 0x48, 0x44, 0x52], 12);
    bytes[16] = (width >>> 24) & 255;
    bytes[17] = (width >>> 16) & 255;
    bytes[18] = (width >>> 8) & 255;
    bytes[19] = width & 255;
    bytes[20] = (height >>> 24) & 255;
    bytes[21] = (height >>> 16) & 255;
    bytes[22] = (height >>> 8) & 255;
    bytes[23] = height & 255;
    return bytes;
}

function makeJpeg(width = 4, height = 5): Uint8Array {
    const bytes = new Uint8Array(15);
    bytes[0] = 0xff;
    bytes[1] = 0xd8;
    bytes[2] = 0xff;
    bytes[3] = 0xc0;
    bytes[4] = 0;
    bytes[5] = 0x0b;
    bytes[6] = 8;
    bytes[7] = 0;
    bytes[8] = height;
    bytes[9] = 0;
    bytes[10] = width;
    return bytes;
}

function pngBase64(width = 2, height = 3): string {
    return encodeBase64(makePng(width, height));
}

function jpegBase64(width = 4, height = 5): string {
    return encodeBase64(makeJpeg(width, height));
}

class FakeCell {
    readonly handle: number;
    cellKind = CellKind.Markup;
    language = 'markdown';
    source: string;
    metadata: NotebookCellMetadata;
    outputs: CellOutput[] = [];
    internalMetadata: NotebookCellInternalMetadata = {};
    collapseState?: NotebookCellCollapseState;
    isTextModelWritable = true;
    cellDisposed = false;

    constructor(handle: number, source: string, metadata: NotebookCellMetadata = {}) {
        this.handle = handle;
        this.source = source;
        this.metadata = metadata;
    }

    get text(): string {
        return this.source;
    }

    getData(): CellData {
        return {
            cellKind: this.cellKind,
            language: this.language,
            source: this.source,
            outputs: this.outputs,
            metadata: this.metadata,
            internalMetadata: this.internalMetadata,
            ...(this.collapseState !== undefined ? { collapseState: this.collapseState } : {})
        };
    }
}

class FakeModel {
    cells: FakeCell[];
    readOnly = false;
    modelDisposed = false;
    uri = new URI('file:///workspace/notebooks/study.ipynb');
    edits: Array<{ edits: unknown[]; computeUndoRedo: boolean }> = [];

    constructor(cells: FakeCell[], uri?: URI) {
        this.cells = cells;
        if (uri) {
            this.uri = uri;
        }
    }

    applyEdits(edits: any[], computeUndoRedo: boolean): void {
        this.edits.push({ edits, computeUndoRedo });
        for (const edit of edits) {
            if (edit.editType === CellEditType.Replace) {
                const created = (edit.cells as CellData[]).map(
                    (data, index) => new FakeCell(100 + this.edits.length * 10 + index, data.source, data.metadata ?? {})
                );
                this.cells.splice(edit.index, edit.count, ...created);
            }
        }
    }
}

class FakeTextModel implements MarkdownImageTextModelLike {
    disposed = false;
    constructor(public value: string) {}
    getValue(): string {
        return this.value;
    }
    getOffsetAt(position: { readonly lineNumber: number; readonly column: number }): number {
        const lines = this.value.split('\n');
        let offset = 0;
        for (let index = 0; index < position.lineNumber - 1; index += 1) {
            offset += (lines[index]?.length ?? 0) + 1;
        }
        return offset + position.column - 1;
    }
    getPositionAt(offset: number): { readonly lineNumber: number; readonly column: number } {
        const lines = this.value.split('\n');
        let remaining = offset;
        for (let index = 0; index < lines.length; index += 1) {
            if (remaining <= lines[index].length) {
                return { lineNumber: index + 1, column: remaining + 1 };
            }
            remaining -= lines[index].length + 1;
        }
        return { lineNumber: lines.length, column: (lines[lines.length - 1]?.length ?? 0) + 1 };
    }
    isDisposed(): boolean {
        return this.disposed;
    }
}

class FakeEditor implements MarkdownImageEditorControlLike {
    disposed = false;
    selection: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
    constructor(public model: FakeTextModel) {
        this.selection = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 };
    }
    getModel(): MarkdownImageTextModelLike {
        return this.model;
    }
    getSelection() {
        return this.selection;
    }
    isDisposed(): boolean {
        return this.disposed;
    }
    selectOffsets(startOffset: number, endOffset: number): void {
        const start = this.model.getPositionAt(startOffset);
        const end = this.model.getPositionAt(endOffset);
        this.selection = {
            startLineNumber: start.lineNumber,
            startColumn: start.column,
            endLineNumber: end.lineNumber,
            endColumn: end.column
        };
    }
}

function makeCapture(model: FakeModel, cell: FakeCell, editor: FakeEditor) {
    const result = captureMarkdownImageEditTarget(model as unknown as NotebookModel, cell as unknown as NotebookCellModel, editor);
    if (!result.ok) {
        throw new Error(result.message);
    }
    return result.capture;
}

describe('Markdown image token parsing and neutralization', () => {
    it('replaces inline images with markers while preserving code fences, inline code, escapes and equations', () => {
        const source = [
            '# Heading $E=mc^2$ ![plot](img/plot.png "Energy")',
            '',
            'Inline `![not-image](code.png)` and \\![escaped](escape.png).',
            '',
            '```',
            '![fenced](fence.png)',
            '```',
            '',
            '~~~md',
            '![tilde](tilde.png)',
            '~~~',
            '',
            'Equation $a_i = b_j$ stays; ![after](img/a%20b.png)',
            '<img src="https://example.com/x.png">'
        ].join('\n');
        const prepared = prepareMarkdownImages(source);
        expect(prepared.fallback).toBe(false);
        expect(prepared.images).toHaveLength(2);
        expect(prepared.images[0]).toMatchObject({ alt: 'plot', destination: 'img/plot.png', title: 'Energy' });
        expect(prepared.images[1]).toMatchObject({ alt: 'after', destination: 'img/a%20b.png' });
        expect(prepared.markdown).toContain('```\n![fenced](fence.png)\n```');
        expect(prepared.markdown).toContain('`![not-image](code.png)`');
        expect(prepared.markdown).toContain('\\![escaped](escape.png)');
        expect(prepared.markdown).toContain('$E=mc^2$');
        expect(prepared.markdown).toContain('$a_i = b_j$');
        expect(prepared.markdown).not.toContain('<img src="https://example.com/x.png">');
        expect(prepared.markdown).toContain(`${prepared.htmlGuard.lessThanMarker}img src="https://example.com/x.png">`);
        expect(prepared.markdown).not.toContain('](img/plot.png');
        expect(prepared.markdown).not.toContain('](img/a%20b.png');
        expect(prepared.markdown).toContain(`${prepared.prefix}0End`);
        expect(prepared.markdown).toContain(`${prepared.prefix}1End`);
    });

    it('handles nested brackets, angle destinations, escaped destinations, titles and reference images', () => {
        const source = [
            "![nested [label] *em*](<path with space.png> 'Title')",
            '',
            '![escaped \\] alt](a\\.png "T")',
            '',
            '![ref][fig]',
            '',
            '[fig]: attachments:photo.png "Ref title"'
        ].join('\n');
        const prepared = prepareMarkdownImages(source);
        expect(prepared.fallback).toBe(false);
        expect(prepared.images.map((image) => ({ alt: image.alt, destination: image.destination, title: image.title }))).toEqual([
            { alt: 'nested [label] em', destination: 'path with space.png', title: 'Title' },
            { alt: 'escaped ] alt', destination: 'a.png', title: 'T' },
            { alt: 'ref', destination: 'attachments:photo.png', title: 'Ref title' }
        ]);
        expect(prepared.markdown).toContain('[fig]: attachments:photo.png');
        expect(prepared.markdown).toContain(`${prepared.prefix}2End`);
    });

    it('maps images inside blockquotes, lists, headings and tables', () => {
        const source = [
            '# H ![h](h.png)',
            '',
            '> quote ![q](q.png)',
            '> continued',
            '',
            '- item ![l](l.png)',
            '  second',
            '',
            '| a | b |',
            '|---|---|',
            '| ![t](t.png) | `x` |'
        ].join('\n');
        const prepared = prepareMarkdownImages(source);
        expect(prepared.fallback).toBe(false);
        expect(prepared.images.map((image) => image.destination)).toEqual(['h.png', 'q.png', 'l.png', 't.png']);
        expect(prepared.markdown).toContain('> quote ' + prepared.prefix + '1End');
        expect(prepared.markdown).toContain('- item ' + prepared.prefix + '2End');
        expect(prepared.markdown).toContain('| ' + prepared.prefix + '3End | `x` |');
    });

    it('preserves CRLF line endings outside rewritten image spans and picks a collision-free marker prefix', () => {
        const source = 'NukeNotebookImageToken0End\r\n\r\nText ![a](a.png)\r\nAfter';
        const prepared = prepareMarkdownImages(source);
        expect(prepared.fallback).toBe(false);
        expect(prepared.images).toHaveLength(1);
        expect(prepared.prefix).not.toBe('NukeNotebookImageToken');
        expect(prepared.markdown).toContain('NukeNotebookImageToken0End\r\n\r\nText ');
        expect(prepared.markdown).toContain('\r\nAfter');
        expect(prepared.markdown).not.toContain('](a.png)');
    });

    it('preserves multi-line image spans without corrupting following text', () => {
        const source = 'Before\n\n![multi\nline](m.png)\n\nAfter';
        const prepared = prepareMarkdownImages(source);
        expect(prepared.fallback).toBe(false);
        expect(prepared.images).toHaveLength(1);
        expect(prepared.markdown).toContain('Before');
        expect(prepared.markdown).toContain('After');
        expect(prepared.markdown).not.toContain('](m.png)');
    });

    it('keeps image-like text inside equations when math substitution runs before image parsing', () => {
        const source = 'Energy $a ![not](img.png) b$\n\n![real](r.png)';
        const math = collectEquations(source);
        expect(math).toBeDefined();
        const prepared = prepareMarkdownImages(math!.markdown);
        expect(prepared.fallback).toBe(false);
        expect(prepared.images).toHaveLength(1);
        expect(prepared.images[0].destination).toBe('r.png');
        expect(prepared.markdown).toContain('NukeNotebookMathToken0End');
    });
});

describe('Markdown image attachment and data URI validation', () => {
    it('resolves only own attachment keys, decodes exactly once and preserves unfamiliar MIME alternatives', () => {
        const png = pngBase64();
        const metadata = {
            attachments: {
                'my pic.png': { 'text/plain': 'note', 'image/png': png },
                'nested%20name.png': { 'image/png': png },
                'huge.png': { 'image/webp': 'AAAA' }
            }
        };
        expect(classifyMarkdownImageDestination('attachment:my%20pic.png')).toEqual({ kind: 'attachment', name: 'my pic.png' });
        expect(classifyMarkdownImageDestination('attachment:nested%2520name.png')).toEqual({
            kind: 'attachment',
            name: 'nested%20name.png'
        });
        expect(resolveAttachmentImage(metadata, 'my pic.png')).toMatchObject({
            ok: true,
            kind: 'attachment',
            key: 'my pic.png',
            descriptor: { mime: 'image/png', width: 2, height: 3 }
        });
        expect(resolveAttachmentImage(metadata, 'nested%20name.png')).toMatchObject({ ok: true });
        expect(resolveAttachmentImage(metadata, 'toString')).toMatchObject({ ok: false, reason: 'missingAttachment' });
        expect(resolveAttachmentImage(metadata, '__proto__')).toMatchObject({ ok: false, reason: 'missingAttachment' });
        expect(resolveAttachmentImage(metadata, 'huge.png')).toMatchObject({ ok: false, reason: 'unsupported' });
        expect(resolveAttachmentImage(metadata, 'missing.png')).toMatchObject({ ok: false, reason: 'missingAttachment' });
        expect(classifyMarkdownImageDestination('attachment:bad%zz.png')).toMatchObject({
            kind: 'invalid',
            failure: { reason: 'malformedAttachment' }
        });
        expect(classifyMarkdownImageDestination('attachment:')).toMatchObject({
            kind: 'invalid',
            failure: { reason: 'malformedAttachment' }
        });
    });

    it('rejects SVG, HTML, mismatched magic, malformed base64, oversized bytes and excess pixels', () => {
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="x"/></svg>').toString('base64');
        const html = Buffer.from('<html><img src=x></html>').toString('base64');
        const metadata = {
            attachments: {
                'fake.png': { 'image/png': svg },
                'html.png': { 'image/png': html },
                'svg.svg': { 'image/svg+xml': svg },
                'mismatch.png': { 'image/png': jpegBase64() },
                'bad.png': { 'image/png': 'not base64' }
            }
        };
        expect(resolveAttachmentImage(metadata, 'fake.png')).toMatchObject({ ok: false, reason: 'invalid' });
        expect(resolveAttachmentImage(metadata, 'html.png')).toMatchObject({ ok: false, reason: 'invalid' });
        expect(resolveAttachmentImage(metadata, 'svg.svg')).toMatchObject({ ok: false, reason: 'unsupported' });
        expect(resolveAttachmentImage(metadata, 'mismatch.png')).toMatchObject({ ok: false, reason: 'invalid' });
        expect(resolveAttachmentImage(metadata, 'bad.png')).toMatchObject({ ok: false, reason: 'invalid' });
        expect(resolveAttachmentImage({ attachments: { 'ok.jpg': { 'image/jpeg': jpegBase64() } } }, 'ok.jpg')).toMatchObject({
            ok: true,
            descriptor: { mime: 'image/jpeg', width: 4, height: 5 }
        });
        expect(validateBase64Raster('image/png', pngBase64(5000, 5000))).toMatchObject({ ok: false, reason: 'pixels' });
        expect(validateBase64Raster('image/png', 'A'.repeat(NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxBase64Characters + 4))).toMatchObject({
            ok: false,
            reason: 'oversized'
        });
        expect(validateRasterBytes(new Uint8Array([1, 2, 3]))).toMatchObject({ ok: false, reason: 'unsupported' });
        const big = new Uint8Array(NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxImageBytes + 1);
        expect(validateRasterBytes(big)).toMatchObject({ ok: false, reason: 'oversized' });
    });

    it('accepts bounded base64 PNG/JPEG data URIs and rejects HTML/SVG/non-base64/oversized data URIs', () => {
        expect(resolveDataUriImage(`data:image/png;base64,${pngBase64()}`)).toMatchObject({
            ok: true,
            kind: 'data',
            descriptor: { mime: 'image/png' }
        });
        expect(resolveDataUriImage(`DATA:IMAGE/JPEG;BASE64,${jpegBase64()}`)).toMatchObject({
            ok: true,
            descriptor: { mime: 'image/jpeg' }
        });
        const svg = Buffer.from('<svg/>').toString('base64');
        expect(resolveDataUriImage(`data:image/svg+xml;base64,${svg}`)).toMatchObject({ ok: false, reason: 'unsupported' });
        expect(resolveDataUriImage(`data:text/html;base64,${svg}`)).toMatchObject({ ok: false, reason: 'unsupported' });
        expect(resolveDataUriImage(`data:image/png,%3Csvg%3E`)).toMatchObject({ ok: false, reason: 'unsupported' });
        expect(resolveDataUriImage('data:image/png;base64,@@@@')).toMatchObject({ ok: false, reason: 'invalid' });
        expect(resolveDataUriImage(`data:image/png;base64,${Buffer.from('<html>').toString('base64')}`)).toMatchObject({
            ok: false,
            reason: 'invalid'
        });
        const huge = 'A'.repeat(NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxBase64Characters + 8);
        expect(resolveDataUriImage(`data:image/png;base64,${huge}`)).toMatchObject({ ok: false, reason: 'oversized' });
    });
});

describe('Relative workspace image path resolution', () => {
    const root = new URI('file:///workspace/project');
    const notebook = new URI('file:///workspace/project/notebooks/study.ipynb');

    it('rejects absolute, UNC, drive, external, query/fragment, malformed and decoded-separator destinations', () => {
        for (const destination of [
            '/abs.png',
            '//host/share.png',
            '\\\\host\\share.png',
            'C:\\image.png',
            'C:/image.png',
            'https://example.com/x.png',
            'file:///tmp/x.png',
            'mailto:someone@example.com',
            'img.png?version=1',
            'img.png#fragment',
            'bad%zz.png',
            'dir%2Fescape.png',
            'dir%5Cescape.png',
            '%2e%2e/escape.png',
            'a//b.png',
            'img%00.png',
            'img%3F.png'
        ]) {
            const classified = classifyMarkdownImageDestination(destination);
            expect(classified.kind, destination).not.toBe('relative');
            if (classified.kind === 'relative') {
                throw new Error(`unexpected relative: ${destination}`);
            }
        }
        expect(classifyMarkdownImageDestination('http://example.com/x.png')).toMatchObject({ kind: 'external' });
        expect(resolveMarkdownRelativeDestination(notebook, '../../outside.png', root)).toMatchObject({
            ok: false,
            failure: { reason: 'outsideWorkspace' }
        });
        expect(resolveMarkdownRelativeDestination(new URI('untitled:Untitled-1'), 'img.png', root)).toMatchObject({
            ok: false,
            failure: { reason: 'notSaved' }
        });
    });

    it('resolves parent-relative paths inside the containing workspace root and encodes links', () => {
        const resolved = resolveMarkdownRelativeDestination(notebook, '../figures/a%20b.png', root);
        expect(resolved).toMatchObject({
            ok: true,
            canonicalUri: 'file:///workspace/project/figures/a%20b.png',
            relativePath: 'figures/a b.png'
        });
        const link = buildWorkspaceRelativeImageLink(notebook, new URI('file:///workspace/project/figures/a%20b.png'), root);
        expect(link).toEqual({ ok: true, destination: '../figures/a%20b.png', relativePath: '../figures/a b.png' });
        const unicode = buildWorkspaceRelativeImageLink(notebook, new URI('file:///workspace/project/notebooks/δ (1).png'), root);
        expect(unicode.ok).toBe(true);
        if (unicode.ok) {
            const roundTrip = resolveMarkdownRelativeDestination(notebook, unicode.destination, root);
            expect(roundTrip).toMatchObject({ ok: true, relativePath: 'notebooks/δ (1).png' });
        }
        expect(buildWorkspaceRelativeImageLink(notebook, new URI('file:///other/x.png'), root)).toMatchObject({ ok: false });
    });

    it('selects the containing root in multi-root workspaces without crossing scheme or authority', () => {
        const nestedRoot = new URI('file:///workspace/project/notebooks');
        const otherScheme = new URI('vscode-remote://host/workspace/project');
        const roots = [root, nestedRoot, otherScheme];
        expect(findNotebookWorkspaceRoot(notebook, roots)?.toString()).toBe(nestedRoot.toString());
        expect(findNotebookWorkspaceRoot(new URI('untitled:x'), roots)).toBeUndefined();
        const resolved = resolveMarkdownRelativeDestination(notebook, 'figure.png', nestedRoot);
        expect(resolved).toMatchObject({ ok: true, canonicalUri: 'file:///workspace/project/notebooks/figure.png' });
        expect(resolveMarkdownRelativeDestination(notebook, '../figure.png', nestedRoot)).toMatchObject({
            ok: false,
            failure: { reason: 'outsideWorkspace' }
        });
        expect(
            evaluateWorkspaceImageLink({
                notebookUri: notebook,
                targetUri: new URI('file:///workspace/project/notebooks/plot.png'),
                roots,
                workspaceTrusted: true
            })
        ).toEqual({ canLink: true, destination: 'plot.png' });
        expect(
            evaluateWorkspaceImageLink({
                notebookUri: notebook,
                targetUri: new URI('file:///workspace/project/figures/plot.png'),
                roots,
                workspaceTrusted: true
            })
        ).toMatchObject({ canLink: false });
        expect(
            evaluateWorkspaceImageLink({
                notebookUri: new URI('untitled:Untitled-1'),
                targetUri: new URI('file:///workspace/project/figures/plot.png'),
                roots,
                workspaceTrusted: true
            })
        ).toMatchObject({ canLink: false, explanation: expect.stringContaining('untitled') });
        expect(
            evaluateWorkspaceImageLink({
                notebookUri: notebook,
                targetUri: new URI('file:///workspace/project/figures/plot.png'),
                roots,
                workspaceTrusted: false
            })
        ).toMatchObject({ canLink: false, explanation: expect.stringContaining('trusted') });
    });
});

describe('Attachment keys, metadata preservation and budgets', () => {
    it('suggests alt text, derives conservative keys, resolves collisions deterministically and reuses identical bytes', () => {
        const png = pngBase64();
        expect(suggestAltTextFromFilename('figures/My Plot.v2.png')).toBe('My Plot.v2');
        expect(suggestAltTextFromFilename('.png')).toBe('.png');
        const first = createUniqueAttachmentKey({}, 'photo.jpeg', 'image/jpeg', jpegBase64());
        expect(first).toEqual({ key: 'photo.jpg', reuse: false });
        const existing = {
            'photo.jpg': { 'image/jpeg': jpegBase64(6, 7) },
            'keep.txt': { 'text/plain': 'x' }
        };
        const collision = createUniqueAttachmentKey(existing, 'photo.jpeg', 'image/jpeg', jpegBase64());
        expect(collision).toEqual({ key: 'photo-2.jpg', reuse: false });
        const reuse = createUniqueAttachmentKey(existing, 'other-name.png', 'image/jpeg', jpegBase64(6, 7));
        expect(reuse).toEqual({ key: 'photo.jpg', reuse: true });
        expect(createUniqueAttachmentKey({ 'a.png': { 'image/png': 'x' } }, 'a.png', 'image/png', png)).toEqual({
            key: 'a-2.png',
            reuse: false
        });
    });

    it('merges attachments while preserving unknown metadata, existing attachments and MIME alternatives', () => {
        const metadata = {
            id: 'cell-1',
            tags: ['doc'],
            unknown: { nested: [1, 2] },
            attachments: { 'old.png': { 'image/png': pngBase64(), 'text/plain': 'keep me' } }
        };
        const prepared = prepareEmbeddedImageMetadata({
            metadata,
            filename: 'old.png',
            mime: 'image/png',
            base64: pngBase64(3, 4)
        });
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) {
            throw new Error('expected prepared metadata');
        }
        expect(prepared.key).toBe('old-2.png');
        expect(prepared.reusedExistingAttachment).toBe(false);
        expect(prepared.metadata).toMatchObject({
            id: 'cell-1',
            tags: ['doc'],
            unknown: { nested: [1, 2] }
        });
        expect((prepared.metadata as any).attachments['old.png']).toEqual({
            'image/png': pngBase64(),
            'text/plain': 'keep me'
        });
        expect((prepared.metadata as any).attachments['old-2.png']).toEqual({ 'image/png': pngBase64(3, 4) });
        expect((metadata as any).attachments['old-2.png']).toBeUndefined();
        expect(prepared.metadata).not.toBe(metadata);
        expect((prepared.metadata as any).attachments).not.toBe(metadata.attachments);

        const reused = prepareEmbeddedImageMetadata({
            metadata: { attachments: { 'old.png': { 'image/png': pngBase64() } } },
            filename: 'new.png',
            mime: 'image/png',
            base64: pngBase64()
        });
        expect(reused).toMatchObject({ ok: true, key: 'old.png', reusedExistingAttachment: true });
        expect(
            prepareEmbeddedImageMetadata({ metadata: { attachments: [] }, filename: 'x.png', mime: 'image/png', base64: pngBase64() })
        ).toMatchObject({
            ok: false
        });
    });

    it('enforces per-cell 16 MiB and document 64 MiB serialized attachment budgets with base64 expansion', () => {
        const limits = { maxCellAttachmentBytes: 120, maxDocumentAttachmentBytes: 200 };
        const base64 = 'A'.repeat(60);
        const cellOk = checkAttachmentBudgets({
            existingCellAttachments: {},
            newKey: 'a.png',
            mime: 'image/png',
            base64,
            otherCellAttachments: [],
            limits
        });
        expect(cellOk.ok).toBe(true);
        const cellTooLarge = checkAttachmentBudgets({
            existingCellAttachments: { 'a.png': { 'image/png': base64 } },
            newKey: 'b.png',
            mime: 'image/png',
            base64,
            otherCellAttachments: [],
            limits
        });
        expect(cellTooLarge).toMatchObject({ ok: false, reason: 'cellBudget' });
        const docTooLarge = checkAttachmentBudgets({
            existingCellAttachments: {},
            newKey: 'b.png',
            mime: 'image/png',
            base64,
            otherCellAttachments: [{ 'a.png': { 'image/png': base64 } }, { 'c.png': { 'image/png': base64 } }],
            limits
        });
        expect(docTooLarge).toMatchObject({ ok: false, reason: 'documentBudget' });
        expect(checkAttachmentBudgets({ existingCellAttachments: 'bad', newKey: 'a.png', mime: 'image/png', base64 })).toMatchObject({
            ok: false,
            reason: 'malformedAttachment'
        });
        expect(NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxImageBytes).toBe(8 * 1024 * 1024);
        expect(NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxCellAttachmentBytes).toBe(16 * 1024 * 1024);
        expect(NOTEBOOK_MARKDOWN_IMAGE_LIMITS.maxDocumentAttachmentBytes).toBe(64 * 1024 * 1024);
    });
});

describe('Markdown image edit capture, revalidation and grouped Replace edit', () => {
    function setup(source = 'Before ![alt] selected'): {
        model: FakeModel;
        cell: FakeCell;
        editor: FakeEditor;
        textModel: FakeTextModel;
        capture: MarkdownImageEditCapture;
    } {
        const metadata: NotebookCellMetadata = {
            id: 'md-1',
            attachments: { 'existing.png': { 'image/png': pngBase64(7, 8) } },
            custom: { keep: true }
        };
        const cell = new FakeCell(0, source, metadata);
        cell.internalMetadata = { executionOrder: 2 };
        cell.collapseState = { inputCollapsed: false };
        cell.outputs = [{ outputId: 'out-neighbor', outputs: [], metadata: { keep: true } }];
        const model = new FakeModel([cell]);
        const textModel = new FakeTextModel(source);
        const editor = new FakeEditor(textModel);
        const selectionStart = source.indexOf('selected');
        if (selectionStart >= 0) {
            editor.selectOffsets(selectionStart, selectionStart + 'selected'.length);
        }
        const capture = makeCapture(model, cell, editor);
        return { model, cell, editor, textModel, capture };
    }

    it('builds one grouped undoable Replace edit with a base64 attachment and preserved cell fields', () => {
        const { model, capture } = setup();
        const outcome = applyMarkdownImageInsertion(capture, {
            mode: 'embed',
            alt: 'My [plot]',
            filename: 'figure.png',
            mime: 'image/png',
            base64: pngBase64(5, 6),
            byteLength: 24
        });
        expect(outcome).toMatchObject({
            ok: true,
            mode: 'embed',
            attachmentKey: 'figure.png',
            reusedAttachment: false,
            source: 'Before ![alt] ![My \\[plot\\]](attachment:figure.png)'
        });
        expect(model.edits).toHaveLength(1);
        expect(model.edits[0].computeUndoRedo).toBe(true);
        expect(model.edits[0].edits).toHaveLength(1);
        const edit = model.edits[0].edits[0] as any;
        expect(edit).toMatchObject({ editType: CellEditType.Replace, index: 0, count: 1 });
        expect(edit.cells).toHaveLength(1);
        expect(edit.cells[0]).toMatchObject({
            cellKind: CellKind.Markup,
            language: 'markdown',
            source: 'Before ![alt] ![My \\[plot\\]](attachment:figure.png)',
            outputs: [{ outputId: 'out-neighbor' }],
            internalMetadata: { executionOrder: 2 },
            collapseState: { inputCollapsed: false }
        });
        expect(edit.cells[0].metadata).toMatchObject({
            id: 'md-1',
            custom: { keep: true },
            attachments: {
                'existing.png': { 'image/png': pngBase64(7, 8) },
                'figure.png': { 'image/png': pngBase64(5, 6) }
            }
        });
        readonlyCheckOriginalCapturedSource(capture);
    });

    it('reuses identical attachment bytes without growing metadata and supports link mode source-only edits', () => {
        const { model, capture } = setup('Cursor selected here');
        const embed = applyMarkdownImageInsertion(capture, {
            mode: 'embed',
            alt: 'copy',
            filename: 'duplicate.png',
            mime: 'image/png',
            base64: pngBase64(7, 8)
        });
        expect(embed).toMatchObject({ ok: true, attachmentKey: 'existing.png', reusedAttachment: true });
        const embedEdit = model.edits[0].edits[0] as any;
        expect(Object.keys(embedEdit.cells[0].metadata.attachments)).toEqual(['existing.png']);
        expect(embedEdit.cells[0].source).toBe('Cursor ![copy](attachment:existing.png) here');

        const second = setup('Before text after');
        const secondSource = second.capture.source;
        second.editor.selectOffsets(7, 11);
        // Capture must match the current selection; recapture for the new selection.
        const linkCapture = makeCapture(second.model, second.cell, second.editor);
        const link = applyMarkdownImageInsertion(linkCapture, {
            mode: 'link',
            alt: 'diagram',
            destination: '../figures/my%20plot.png'
        });
        expect(link).toMatchObject({ ok: true, mode: 'link', source: 'Before ![diagram](../figures/my%20plot.png) after' });
        const linkEdit = second.model.edits[0].edits[0] as any;
        expect(linkEdit.cells[0].metadata).toEqual(second.cell.metadata);
        expect(linkEdit.cells[0].metadata).not.toBe(second.cell.metadata);
        expect(linkCapture.source).toBe(secondSource);
    });

    it('rejects stale source, metadata, selection, read-only, disposed and moved cell targets without applying', () => {
        const staleSource = setup();
        staleSource.cell.source = 'changed';
        staleSource.textModel.value = 'changed';
        expect(validateMarkdownImageEditTarget(staleSource.capture)).toMatchObject({ ok: false, reason: 'stale' });
        expect(applyMarkdownImageInsertion(staleSource.capture, { mode: 'link', alt: 'x', destination: 'a.png' }).ok).toBe(false);
        expect(staleSource.model.edits).toHaveLength(0);

        const staleMetadata = setup();
        staleMetadata.cell.metadata = { id: 'md-1', changed: true };
        expect(validateMarkdownImageEditTarget(staleMetadata.capture)).toMatchObject({ ok: false, reason: 'stale' });
        expect(staleMetadata.model.edits).toHaveLength(0);

        const staleSelection = setup();
        staleSelection.editor.selectOffsets(0, 0);
        expect(validateMarkdownImageEditTarget(staleSelection.capture)).toMatchObject({ ok: false, reason: 'stale' });
        expect(staleSelection.model.edits).toHaveLength(0);

        const readOnly = setup();
        readOnly.model.readOnly = true;
        expect(validateMarkdownImageEditTarget(readOnly.capture)).toMatchObject({ ok: false, reason: 'readOnly' });
        expect(readOnly.model.edits).toHaveLength(0);

        const closed = setup();
        closed.model.modelDisposed = true;
        expect(validateMarkdownImageEditTarget(closed.capture)).toMatchObject({ ok: false, reason: 'stale' });
        expect(closed.model.edits).toHaveLength(0);

        const moved = setup();
        moved.model.cells.unshift(new FakeCell(99, 'other'));
        expect(validateMarkdownImageEditTarget(moved.capture)).toMatchObject({ ok: false, reason: 'stale' });
        expect(moved.model.edits).toHaveLength(0);

        const editorClosed = setup();
        editorClosed.editor.disposed = true;
        expect(validateMarkdownImageEditTarget(editorClosed.capture)).toMatchObject({ ok: false, reason: 'stale' });
        expect(editorClosed.model.edits).toHaveLength(0);

        expect(
            captureMarkdownImageEditTarget(
                readOnly.model as unknown as NotebookModel,
                readOnly.cell as unknown as NotebookCellModel,
                readOnly.editor
            )
        ).toMatchObject({ ok: false, reason: 'readOnly' });
    });

    it('handles CRLF sources and preserves line endings outside the inserted span', () => {
        const source = 'Line 1\r\nBefore after\r\nLine 3';
        const { model, cell, editor } = setup(source);
        editor.selectOffsets(source.indexOf('after'), source.indexOf('after') + 'after'.length);
        const capture = makeCapture(model, cell, editor);
        const outcome = applyMarkdownImageInsertion(capture, {
            mode: 'link',
            alt: 'fig',
            destination: 'img/fig.png'
        });
        expect(outcome.ok).toBe(true);
        if (outcome.ok) {
            expect(outcome.source).toBe('Line 1\r\nBefore ![fig](img/fig.png)\r\nLine 3');
        }
    });

    it('formats attachment and relative destinations without leaking spaces or parentheses', () => {
        expect(formatMarkdownImageMarkdown('A ] \\ B', 'attachment:my%20pic.png')).toBe('![A \\] \\\\ B](attachment:my%20pic.png)');
        expect(parseRelativeImageDestination('./a/../b.png')).toMatchObject({ ok: true, segments: ['.', 'a', '..', 'b.png'] });
    });

    function readonlyCheckOriginalCapturedSource(capture: MarkdownImageEditCapture): void {
        expect(capture.source).toBe('Before ![alt] selected');
    }
});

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

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    Tooltip: (props: { children?: unknown }) => props.children
}));

import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import { NotebookWorkbenchOutlinePane } from './notebook-workbench-outline-pane';

function cell(handle: number, cellKind: number, source: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { handle, cellKind, source, text: source, outputs: [], internalMetadata: {}, ...extra };
}

function makeContext(options: {
    readonly cells?: readonly Record<string, unknown>[];
    readonly metadata?: Record<string, unknown>;
    readonly selectedHandle?: number;
    readonly readOnly?: boolean;
    readonly commands?: readonly string[];
    readonly sessionState?: Record<string, unknown>;
    readonly canOpenArtifacts?: boolean;
}): NotebookWorkbenchContext {
    const model = {
        uri: { toString: () => 'file:///workspace/study.ipynb' },
        cells: options.cells ?? [],
        metadata: options.metadata ?? {},
        readOnly: options.readOnly ?? false,
        onDidDispose: () => ({ dispose: () => undefined }),
        onDidChangeContent: () => ({ dispose: () => undefined })
    };
    const commands = new Set(options.commands ?? ['notebook.add-new-code-cell', 'notebook.add-new-markdown-cell']);
    const selectedCell = options.selectedHandle !== undefined ? { handle: options.selectedHandle, cellKind: 1 } : undefined;
    return {
        model,
        editorNode: undefined,
        viewModel: { selectedCell, onDidChangeSelectedCell: () => ({ dispose: () => undefined }) },
        layout: { subscribe: () => () => undefined, getLayout: () => ({}), getState: () => ({ activeInspectorTab: 'session' }) },
        resultsService: { onDidChange: () => ({ dispose: () => undefined }) },
        sessionService: {
            getSessionState: () => options.sessionState,
            onDidChangeSessions: () => ({ dispose: () => undefined })
        },
        executionStateService: { onDidChangeExecution: () => ({ dispose: () => undefined }) },
        kernelService: { onDidChangeSelectedKernel: () => ({ dispose: () => undefined }) },
        trustService: { onDidChangeWorkspaceTrust: () => ({ dispose: () => undefined }) },
        commandRegistry: {
            getCommand: (id: string) => (commands.has(id) ? { id, label: id } : undefined),
            isEnabled: () => true,
            executeCommand: vi.fn(async () => undefined)
        },
        getDocumentKey: () => 'doc-key-1',
        onDidChangeOutputs: () => ({ dispose: () => undefined }),
        notify: vi.fn(),
        revealCell: () => true,
        canOpenNotebookArtifact: () => options.canOpenArtifacts === true,
        openNotebookArtifact: vi.fn(async () => ({ ok: true, message: 'Opened the verified workspace artifact.' }))
    } as unknown as NotebookWorkbenchContext;
}

const provenanceMetadata = {
    nbformat: 4,
    nbformat_minor: 5,
    cells: [],
    metadata: {
        'nuke-notebook': {
            version: 1,
            provenance: {
                schemaVersion: 1,
                recipeId: 'openmc-statepoint',
                recipeVersion: '1',
                title: 'Statepoint review',
                origin: 'OpenMC',
                artifactKind: 'openmc-statepoint',
                artifactPath: 'run/statepoint.h5'
            }
        }
    }
};

describe('NotebookWorkbenchOutlinePane markup', () => {
    it('renders numbered sections, suppresses the leading H1 row and shows declared inputs', () => {
        const cells = [
            cell(10, 1, '# Gamma shielding study'),
            cell(11, 1, '## Load the model'),
            cell(12, 2, 'import numpy as np'),
            cell(13, 1, '## Compare shields'),
            cell(14, 2, 'limit = 20'),
            cell(15, 1, '## Observations')
        ];
        const html = renderToStaticMarkup(
            React.createElement(NotebookWorkbenchOutlinePane, {
                context: makeContext({ cells, metadata: provenanceMetadata, selectedHandle: 13 }),
                onClose: vi.fn(),
                layoutMode: 'inline'
            })
        );
        expect(html).toContain('Notebook outline');
        expect(html).toContain('aria-label="Sections in Gamma shielding study"');
        expect(html).toContain('>01<');
        expect(html).toContain('>02<');
        expect(html).toContain('>03<');
        expect(html).toContain('Load the model');
        expect(html).toContain('Compare shields');
        expect(html).toContain('Observations');
        expect(html).toContain('aria-current="true"');
        const outlineRows = html.match(/<button[^>]*class="nuke-notebook-workbench-outline-row"[^>]*>/g) ?? [];
        expect(outlineRows.length).toBeGreaterThan(1);
        expect(outlineRows.filter((tag) => tag.includes('tabindex="0"'))).toHaveLength(1);
        expect(outlineRows.filter((tag) => tag.includes('tabindex="-1"'))).toHaveLength(outlineRows.length - 1);
        expect(html).not.toContain('limit = 20');
        expect(html).not.toContain('title=');

        const withInputs = renderToStaticMarkup(
            React.createElement(NotebookWorkbenchOutlinePane, {
                context: makeContext({ cells, metadata: provenanceMetadata, selectedHandle: 13 }),
                onClose: vi.fn(),
                layoutMode: 'inline'
            })
        );
        expect(withInputs).toContain('Notebook inputs');
        expect(withInputs).toContain('statepoint.h5');
        expect(withInputs).toContain('run/statepoint.h5');
        expect(withInputs).toContain('Copy relative path run/statepoint.h5');
        expect(withInputs).toContain('OpenMC');
        expect(withInputs).not.toContain('Open in Visualizer');

        const withVisualizer = renderToStaticMarkup(
            React.createElement(NotebookWorkbenchOutlinePane, {
                context: makeContext({ cells, metadata: provenanceMetadata, selectedHandle: 13, canOpenArtifacts: true }),
                onClose: vi.fn(),
                layoutMode: 'inline'
            })
        );
        expect(withVisualizer).toContain('Open in Visualizer');
        expect(withVisualizer).toContain('aria-label="Open in Visualizer: run/statepoint.h5"');
        expect(withVisualizer).not.toMatch(/\btitle=/);
    });

    it('defers row rendering when requested while preserving default row markup', () => {
        const cells = [cell(10, 1, '# Study'), cell(11, 1, '## Section'), cell(12, 2, 'x = 1')];
        const context = makeContext({ cells });
        const deferred = renderToStaticMarkup(
            React.createElement(NotebookWorkbenchOutlinePane, {
                context,
                onClose: vi.fn(),
                layoutMode: 'inline',
                deferRows: true
            })
        );
        expect(deferred).toContain('Notebook outline');
        expect(deferred).not.toContain('nuke-notebook-workbench-outline-row"');
        const ready = renderToStaticMarkup(
            React.createElement(NotebookWorkbenchOutlinePane, {
                context,
                onClose: vi.fn(),
                layoutMode: 'inline',
                deferRows: false
            })
        );
        expect(ready).toContain('nuke-notebook-workbench-outline-row"');
        expect(ready).toContain('Section');
    });

    it('hides the inputs block for plain notebooks with no provenance metadata', () => {
        const cells = [cell(1, 1, '## Only section')];
        const html = renderToStaticMarkup(
            React.createElement(NotebookWorkbenchOutlinePane, {
                context: makeContext({ cells, metadata: { kernelspec: { name: 'python3' } } }),
                onClose: vi.fn(),
                layoutMode: 'inline'
            })
        );
        expect(html).not.toContain('Notebook inputs');
        expect(html).toContain('Only section');
    });

    it('offers real insertion actions for an empty notebook and explains disabled Run Section states', () => {
        const emptyHtml = renderToStaticMarkup(
            React.createElement(NotebookWorkbenchOutlinePane, {
                context: makeContext({ cells: [] }),
                onClose: vi.fn(),
                layoutMode: 'sheet'
            })
        );
        expect(emptyHtml).toContain('This notebook has no cells yet.');
        expect(emptyHtml).toContain('Add Code Cell');
        expect(emptyHtml).toContain('Add Markdown Cell');
        expect(emptyHtml).not.toContain('Run Section');
        expect(emptyHtml).not.toContain('title=');

        const readOnlyHtml = renderToStaticMarkup(
            React.createElement(NotebookWorkbenchOutlinePane, {
                context: makeContext({ cells: [], readOnly: true }),
                onClose: vi.fn(),
                layoutMode: 'inline'
            })
        );
        expect(readOnlyHtml).toContain('aria-disabled="true"');
        expect(readOnlyHtml).not.toContain('title=');
    });

    it('shows code labels and a Markdown hint when a notebook has no headings, plus jump controls for execution state', () => {
        const cells = [cell(1, 2, 'a = 1'), cell(2, 2, 'b = 2', { internalMetadata: { lastRunSuccess: false } })];
        const html = renderToStaticMarkup(
            React.createElement(NotebookWorkbenchOutlinePane, {
                context: makeContext({
                    cells,
                    selectedHandle: 1,
                    sessionState: { activeCellHandles: [1], queuedCellHandles: [] }
                }),
                onClose: vi.fn(),
                layoutMode: 'inline'
            })
        );
        expect(html).toContain('a = 1');
        expect(html).toContain('No headings yet.');
        expect(html).toContain('Jump to running');
        expect(html).toContain('Jump to failure');
        expect(html).toContain('Run Section');
        expect(html).toContain('aria-label="Jump to running cell"');
        expect(html).toContain('aria-label="Jump to failure"');
        expect(html).toContain('aria-label="Close outline"');
    });

    it('hides Run Section and run-target markers when native execution is unavailable', () => {
        const cells = [cell(10, 1, '## Compare shields'), cell(11, 2, 'limit = 20')];
        const html = renderToStaticMarkup(
            React.createElement(NotebookWorkbenchOutlinePane, {
                context: makeContext({ cells, selectedHandle: 10 }),
                onClose: vi.fn(),
                layoutMode: 'inline',
                nativeExecutionEnabled: false
            })
        );
        expect(html).toContain('Compare shields');
        expect(html).not.toContain('Run Section');
        expect(html).not.toContain('nuke-notebook-workbench-outline-run-target');
        expect(html).not.toContain('nuke-notebook-workbench-outline-run-row');
    });
});

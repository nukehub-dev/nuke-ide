// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import * as React from '@theia/core/shared/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { canOpenNotebookInJupyterLab, detectNotebookCompatibilityGuidance } from './notebook-compatibility-guidance';
import { WorkbenchNotebookCompatibilityBanner } from './notebook-workbench-compatibility-banner';

const PYTHON_NOTEBOOK = {
    uri: { toString: () => 'file:///workspace/python.ipynb' },
    metadata: { kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3' } },
    cells: [{ cellKind: 2, language: 'python', outputs: [] }]
};

const JULIA_NOTEBOOK = {
    uri: { toString: () => 'file:///workspace/julia.ipynb' },
    metadata: { kernelspec: { name: 'julia-1.10', language: 'julia', display_name: 'Julia 1.10' } },
    cells: [{ cellKind: 2, language: 'julia', outputs: [] }]
};

const WIDGET_NOTEBOOK = {
    uri: { toString: () => 'file:///workspace/widgets.ipynb' },
    metadata: {
        kernelspec: { name: 'python3', language: 'python' },
        widgets: { 'application/vnd.jupyter.widget-state+json': { state: {} } }
    },
    cells: [
        {
            cellKind: 2,
            language: 'python',
            outputs: [
                {
                    outputs: [{ mime: 'application/vnd.jupyter.widget-view+json' }, { mime: 'text/plain' }]
                }
            ]
        }
    ]
};

function render(model: unknown, executeCommand = vi.fn(async () => undefined)): string {
    return renderToStaticMarkup(
        React.createElement(WorkbenchNotebookCompatibilityBanner, {
            notebookModel: model as never,
            commandRegistry: { executeCommand } as never
        })
    );
}

describe('notebook compatibility guidance', () => {
    it('stays hidden for supported Python notebooks without unsupported outputs', () => {
        expect(detectNotebookCompatibilityGuidance(PYTHON_NOTEBOOK)).toEqual([]);
        expect(render(PYTHON_NOTEBOOK)).toBe('');
    });

    it('points to the Plain Text cell and the local language picker without requiring a save', () => {
        const model = {
            ...PYTHON_NOTEBOOK,
            uri: { toString: () => 'untitled:Untitled-notebook-1.ipynb' },
            cells: [
                { cellKind: 1, language: 'markdown' },
                { cellKind: 2, language: 'plaintext' }
            ]
        };
        const html = render(model);
        expect(html).toContain('Cell 2 is set to Plain Text');
        expect(html).toContain('Cell → Change Language → Python');
        expect(html).not.toContain('JupyterLab');
        expect(render({ ...model, cells: [...model.cells, ...WIDGET_NOTEBOOK.cells] })).toContain('Save this notebook to a file');
        expect(render({ ...model, metadata: JULIA_NOTEBOOK.metadata })).toContain('Julia 1.10 notebook');
    });

    it('explains non-Python kernels and offers JupyterLab for saved files', () => {
        const guidance = detectNotebookCompatibilityGuidance(JULIA_NOTEBOOK);
        expect(guidance).toHaveLength(1);
        expect(guidance[0]).toMatchObject({
            kind: 'non-python',
            title: 'Julia 1.10 notebook',
            detail: expect.stringContaining('Open the same .ipynb file in JupyterLab')
        });
        expect(guidance[0].detail).toContain('Python');
        const html = render(JULIA_NOTEBOOK);
        expect(html).toContain('Notebook compatibility guidance');
        expect(html).toContain('Open in JupyterLab');
        expect(html).toContain('Julia 1.10 notebook');
    });

    it('explains preserved interactive widgets and asks to save untitled notebooks first', () => {
        const guidance = detectNotebookCompatibilityGuidance(WIDGET_NOTEBOOK);
        expect(guidance[0]).toMatchObject({
            kind: 'interactive-widgets',
            detail: expect.stringContaining('disconnected summary')
        });
        expect(render(WIDGET_NOTEBOOK)).toContain('Open in JupyterLab');
        const untitled = { ...WIDGET_NOTEBOOK, uri: { toString: () => 'untitled:/Untitled-notebook-1.ipynb' } };
        expect(canOpenNotebookInJupyterLab(untitled)).toBe(false);
        const html = render(untitled);
        expect(html).toContain('Save this notebook to a file to open it in JupyterLab.');
        expect(html).not.toContain('>Open in JupyterLab<');
    });

    it('detects non-Python cell languages even without notebook metadata', () => {
        const guidance = detectNotebookCompatibilityGuidance({
            uri: { toString: () => 'file:///workspace/cells.ipynb' },
            metadata: {},
            cells: [
                { cellKind: 1, language: 'markdown', outputs: [] },
                { cellKind: 2, language: 'r', outputs: [] }
            ]
        });
        expect(guidance[0]).toMatchObject({ kind: 'non-python', title: 'R notebook' });
    });

    it('reads kernelspec and widget state from the serializer nbformat metadata wrapper', () => {
        const wrappedJulia = {
            uri: { toString: () => 'file:///workspace/julia-wrapped.ipynb' },
            metadata: {
                nbformat: 4,
                metadata: { kernelspec: { name: 'julia-1.10', language: 'julia', display_name: 'Julia 1.10' } }
            },
            cells: [{ cellKind: 2, language: 'python', outputs: [] }]
        };
        expect(detectNotebookCompatibilityGuidance(wrappedJulia)[0]).toMatchObject({
            kind: 'non-python',
            title: 'Julia 1.10 notebook'
        });
        const wrappedWidgets = {
            uri: { toString: () => 'file:///workspace/widgets-wrapped.ipynb' },
            metadata: {
                nbformat: 4,
                metadata: {
                    kernelspec: { name: 'python3', language: 'python' },
                    widgets: { 'application/vnd.jupyter.widget-state+json': { state: {} } }
                }
            },
            cells: [{ cellKind: 2, language: 'python', outputs: [] }]
        };
        expect(detectNotebookCompatibilityGuidance(wrappedWidgets)[0]).toMatchObject({ kind: 'interactive-widgets' });
    });
});

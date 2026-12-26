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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { CellKind } from '@theia/notebook/lib/common';
import {
    WORKBENCH_CELL_ALREADY_CODE_REASON,
    WORKBENCH_CELL_LABELS,
    WORKBENCH_CELL_MISSING_REASON,
    WORKBENCH_CELL_OPERATION_IDS,
    WORKBENCH_CELL_READ_ONLY_REASON,
    buildCellToolbarLayout,
    buildWorkbenchCellMenu,
    buildWorkbenchInsertMenu,
    flattenCellToolbarActions,
    mapStockCellMenuEntry
} from '../notebook-workbench-cell-model';

const SCOPE = '.theia-notebook-main-container.nuke-notebook-workbench-layout';

function splitTopLevelCommas(selector: string): string[] {
    const parts: string[] = [];
    let current = '';
    let depth = 0;
    for (const char of selector) {
        if (char === '(' || char === '[') {
            depth += 1;
        } else if (char === ')' || char === ']') {
            depth = Math.max(0, depth - 1);
        }
        if (char === ',' && depth === 0) {
            parts.push(current.trim());
            current = '';
            continue;
        }
        current += char;
    }
    if (current.trim()) {
        parts.push(current.trim());
    }
    return parts;
}

function collectStyleSelectors(source: string): string[] {
    const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors: string[] = [];
    const visit = (text: string): void => {
        let index = 0;
        let header = '';
        while (index < text.length) {
            const char = text[index];
            if (char !== '{') {
                header += char;
                index += 1;
                continue;
            }
            const trimmedHeader = header.trim();
            header = '';
            let depth = 1;
            let cursor = index + 1;
            const start = cursor;
            while (cursor < text.length && depth > 0) {
                if (text[cursor] === '{') {
                    depth += 1;
                } else if (text[cursor] === '}') {
                    depth -= 1;
                }
                cursor += 1;
            }
            const body = text.slice(start, cursor - 1);
            if (trimmedHeader.startsWith('@')) {
                if (trimmedHeader.startsWith('@media') || trimmedHeader.startsWith('@container') || trimmedHeader.startsWith('@supports')) {
                    visit(body);
                }
            } else if (trimmedHeader.length > 0) {
                selectors.push(trimmedHeader);
            }
            index = cursor;
        }
    };
    visit(css);
    return selectors;
}

describe('compact cell action menu model', () => {
    it('flattens workbench submenus and overflow actions in a stable order', () => {
        const stock = (id: string) =>
            mapStockCellMenuEntry({
                id,
                label: id,
                kind: 'command',
                menuPath: ['notebook-cell-actions-menu', id],
                enabled: true
            });
        const insertMenu = buildWorkbenchInsertMenu({
            readOnly: false,
            commandIds: {
                codeAbove: 'insert.codeAbove',
                codeBelow: 'insert.codeBelow',
                markdownAbove: 'insert.mdAbove',
                markdownBelow: 'insert.mdBelow'
            },
            availability: { codeAbove: true, codeBelow: true, markdownAbove: true, markdownBelow: true }
        });
        const cellMenu = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 1,
            cellCount: 3,
            cellKind: CellKind.Code,
            canChangeLanguage: true
        });
        const layout = buildCellToolbarLayout({
            stockEntries: [stock('edit'), stock('delete')],
            insertMenu,
            cellMenu,
            inlineLimit: 2
        });
        expect(layout.inline.map((item) => item.id)).toEqual(['insert', 'cell']);
        expect(layout.overflowButton?.items?.map((item) => item.id)).toEqual(['edit', 'delete']);
        const flat = flattenCellToolbarActions(layout);
        expect(flat.map((item) => item.id)).toEqual([
            'insert.codeAbove',
            'insert.codeBelow',
            'insert.mdAbove',
            'insert.mdBelow',
            WORKBENCH_CELL_OPERATION_IDS.moveUp,
            WORKBENCH_CELL_OPERATION_IDS.moveDown,
            WORKBENCH_CELL_OPERATION_IDS.duplicate,
            WORKBENCH_CELL_OPERATION_IDS.convertToCode,
            WORKBENCH_CELL_OPERATION_IDS.convertToMarkdown,
            WORKBENCH_CELL_OPERATION_IDS.editTags,
            WORKBENCH_CELL_OPERATION_IDS.changeLanguage,
            'edit',
            'delete'
        ]);
    });

    it('exposes Change Language with the same disabled reasons for read-only or missing cells', () => {
        const writable = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 0,
            cellCount: 2,
            cellKind: CellKind.Code,
            canChangeLanguage: true
        });
        const language = writable.items?.find((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.changeLanguage);
        expect(language).toMatchObject({
            label: WORKBENCH_CELL_LABELS.changeLanguage,
            accessibleName: WORKBENCH_CELL_LABELS.changeLanguage,
            kind: 'workbench-operation',
            enabled: true
        });
        expect(
            buildWorkbenchCellMenu({
                readOnly: false,
                cellExists: true,
                cellIndex: 0,
                cellCount: 2,
                cellKind: CellKind.Code
            }).items?.some((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.changeLanguage)
        ).toBe(false);

        const readOnly = buildWorkbenchCellMenu({
            readOnly: true,
            cellExists: true,
            cellIndex: 0,
            cellCount: 2,
            cellKind: CellKind.Code,
            canChangeLanguage: true
        });
        expect(readOnly.items?.find((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.changeLanguage)).toMatchObject({
            enabled: false,
            disabledReason: WORKBENCH_CELL_READ_ONLY_REASON
        });

        const missing = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: false,
            cellIndex: -1,
            cellCount: 2,
            cellKind: CellKind.Code,
            canChangeLanguage: true
        });
        expect(missing.items?.find((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.changeLanguage)).toMatchObject({
            enabled: false,
            disabledReason: WORKBENCH_CELL_MISSING_REASON
        });
    });

    it('keeps explicit disabled reasons for existing conversion and boundary actions', () => {
        const menu = buildWorkbenchCellMenu({
            readOnly: false,
            cellExists: true,
            cellIndex: 0,
            cellCount: 2,
            cellKind: CellKind.Code,
            hasOutputs: true,
            canChangeLanguage: false
        });
        const convertCode = menu.items?.find((item) => item.id === WORKBENCH_CELL_OPERATION_IDS.convertToCode);
        expect(convertCode?.disabledReason).toBe(WORKBENCH_CELL_ALREADY_CODE_REASON);
    });
});

describe('Workbench cell stylesheet scope', () => {
    const cellsCssPath = path.resolve(__dirname, '..', 'notebook-workbench-cells.css');
    const outputsCssPath = path.resolve(__dirname, '..', 'outputs', 'notebook-workbench-outputs.css');
    const files = [
        { name: 'cells.css', css: fs.readFileSync(cellsCssPath, 'utf-8') },
        { name: 'outputs.css', css: fs.readFileSync(outputsCssPath, 'utf-8') }
    ];

    it('scopes every selector under the Workbench header container and never touches Classic', () => {
        for (const file of files) {
            expect(file.css).toContain(SCOPE);
            expect(file.css).not.toContain('@import');
            const selectors = collectStyleSelectors(file.css);
            expect(selectors.length).toBeGreaterThan(20);
            for (const selector of selectors) {
                for (const part of splitTopLevelCommas(selector)) {
                    expect(part, `${file.name}: ${part}`).toContain(SCOPE);
                }
            }
        }
    });

    it('hides the shared output webview only in Workbench scope and keeps markdown/cards aligned', () => {
        const cellsCss = files[0].css;
        expect(cellsCss).toMatch(
            /\.theia-notebook-main-container\.nuke-notebook-workbench-layout\s+\.theia-notebook-cell-output-webview\s*\{\s*display:\s*none;\s*\}/
        );
        expect(cellsCss).not.toMatch(/(^|\})\s*\.theia-notebook-cell-output-webview\s*\{/);
        expect(cellsCss).toMatch(
            /\.theia-notebook-main-container\.nuke-notebook-workbench-layout\s+\.theia-notebook-cell-sidebar\s*\{\s*display:\s*none;\s*\}/
        );
        expect(cellsCss).toContain('max-width: 950px');
        expect(cellsCss).toContain('@container nuke-workbench-cell (max-width: 520px)');
    });
});

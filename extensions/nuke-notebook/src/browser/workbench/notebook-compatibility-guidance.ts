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

/**
 * Honest, passive compatibility guidance for notebook features Nuke Notebook
 * cannot execute natively. Detection reads notebook metadata, cell languages
 * and saved output MIME identities only; it never modifies the notebook,
 * drops saved outputs or inspects output payloads.
 *
 * @module nuke-notebook/browser/workbench
 */

export interface CompatibilityGuidanceCellLike {
    readonly language?: string;
    readonly cellKind?: number;
    readonly outputs?: readonly {
        readonly outputs?: readonly { readonly mime?: string }[];
    }[];
}

export interface CompatibilityGuidanceModelLike {
    readonly metadata?: unknown;
    readonly cells?: readonly CompatibilityGuidanceCellLike[];
    readonly uri?: { toString(): string };
}

export type CompatibilityGuidanceKind = 'non-python' | 'plaintext-cell' | 'interactive-widgets';

export interface NotebookCompatibilityGuidance {
    readonly kind: CompatibilityGuidanceKind;
    readonly title: string;
    readonly detail: string;
}

const PYTHON_LANGUAGES = new Set(['python', 'py', 'python3']);
const WIDGET_MIME_PREFIX = 'application/vnd.jupyter.widget-';
const CODE_CELL_KIND = 2;

function plainObject(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function metadataHost(metadata: unknown): Record<string, unknown> | undefined {
    const direct = plainObject(metadata);
    if (!direct) {
        return undefined;
    }
    // The Theia vscode.ipynb serializer can keep the raw nbformat wrapper in metadata.
    if (typeof direct.nbformat === 'number' && plainObject(direct.metadata)) {
        return plainObject(direct.metadata);
    }
    return direct;
}

function boundedText(value: unknown, maxLength: number): string {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function displayLanguage(value: string): string {
    if (!value) {
        return 'non-Python';
    }
    return value.charAt(0).toUpperCase() + value.slice(1);
}

function nonPythonLanguage(
    model: CompatibilityGuidanceModelLike
): { language: string; displayName: string; cellNumber?: number } | undefined {
    const metadata = metadataHost(model.metadata);
    const kernelspec = plainObject(metadata?.kernelspec);
    const languageInfo = plainObject(metadata?.language_info);
    const declaredLanguage = boundedText(kernelspec?.language ?? languageInfo?.name, 40).toLowerCase();
    if (declaredLanguage && !PYTHON_LANGUAGES.has(declaredLanguage)) {
        return {
            language: declaredLanguage,
            displayName: boundedText(kernelspec?.display_name, 60) || displayLanguage(declaredLanguage)
        };
    }
    for (const [index, cell] of (model.cells ?? []).entries()) {
        if (!cell || cell.cellKind !== CODE_CELL_KIND) {
            continue;
        }
        const language = boundedText(cell.language, 40).toLowerCase();
        if (language && !PYTHON_LANGUAGES.has(language)) {
            return { language, displayName: displayLanguage(language), cellNumber: index + 1 };
        }
    }
    return undefined;
}

function hasInteractiveWidgetOutput(model: CompatibilityGuidanceModelLike): boolean {
    const metadata = metadataHost(model.metadata);
    const widgets = plainObject(metadata?.widgets);
    if (widgets && widgets['application/vnd.jupyter.widget-state+json'] !== undefined) {
        return true;
    }
    for (const cell of model.cells ?? []) {
        for (const output of cell?.outputs ?? []) {
            for (const item of output?.outputs ?? []) {
                const mime = typeof item?.mime === 'string' ? item.mime.trim().toLowerCase() : '';
                if (mime.startsWith(WIDGET_MIME_PREFIX)) {
                    return true;
                }
            }
        }
    }
    return false;
}

/** True only for saved local file notebooks that can be opened by another app. */
export function canOpenNotebookInJupyterLab(model: CompatibilityGuidanceModelLike): boolean {
    try {
        const uri = model.uri?.toString() ?? '';
        return uri.toLowerCase().startsWith('file:');
    } catch {
        return false;
    }
}

/** Detect unsupported notebook features that deserve contextual guidance. */
export function detectNotebookCompatibilityGuidance(model: CompatibilityGuidanceModelLike): NotebookCompatibilityGuidance[] {
    const guidance: NotebookCompatibilityGuidance[] = [];
    const language = nonPythonLanguage(model);
    if (language?.language === 'plaintext' && language.cellNumber !== undefined) {
        guidance.push({
            kind: 'plaintext-cell',
            title: `Cell ${language.cellNumber} is set to Plain Text`,
            detail: 'Run skips this cell. To run Python, select the cell, choose Cell → Change Language → Python, then run it again.'
        });
    } else if (language) {
        guidance.push({
            kind: 'non-python',
            title: `${language.displayName} notebook`,
            detail:
                `Nuke Notebook executes local Python only. This ${language.language} notebook stays readable and editable, ` +
                'and its saved outputs and metadata are preserved. Open the same .ipynb file in JupyterLab to run its cells.'
        });
    }
    if (hasInteractiveWidgetOutput(model)) {
        guidance.push({
            kind: 'interactive-widgets',
            title: 'Interactive widgets need JupyterLab',
            detail:
                'Saved widget output is preserved and shown as a disconnected summary when supported, or a safe text/image fallback. ' +
                'Selected live controls can be opted into in a trusted session; open the same .ipynb file in JupyterLab with ipywidgets installed to interact with unsupported widgets.'
        });
    }
    return guidance;
}

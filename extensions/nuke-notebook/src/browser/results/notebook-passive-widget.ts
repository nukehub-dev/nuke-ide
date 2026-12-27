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
 * Passive, disconnected summaries of saved ipywidgets state.
 *
 * Saved widget state is data, never executable: nothing here imports widget
 * scripts, reconstructs models from module names, exposes an enabled control
 * or contacts a kernel. Only a small closed allowlist of control models with
 * bounded scalar traits is summarized; everything else stays on the safe text
 * or image fallback path.
 *
 * @module nuke-notebook/browser/results
 */

export const WIDGET_VIEW_MIME = 'application/vnd.jupyter.widget-view+json';
export const WIDGET_STATE_MIME = 'application/vnd.jupyter.widget-state+json';

export const PASSIVE_WIDGET_LIMITS = {
    maxModels: 256,
    maxIdLength: 200,
    maxDescriptionLength: 200,
    maxOptionCount: 128,
    maxOptionLabelLength: 120,
    maxStringLength: 512
} as const;

export type PassiveWidgetModelName = 'IntSliderModel' | 'FloatSliderModel' | 'CheckboxModel' | 'DropdownModel' | 'ButtonModel';

const SUPPORTED_MODULE = '@jupyter-widgets/controls';
const SUPPORTED_MODELS = new Set<PassiveWidgetModelName>([
    'IntSliderModel',
    'FloatSliderModel',
    'CheckboxModel',
    'DropdownModel',
    'ButtonModel'
]);

export interface PassiveWidgetBase {
    readonly modelId: string;
    readonly module: string;
    readonly modelName: PassiveWidgetModelName;
    readonly moduleVersion?: string;
    readonly description: string;
    readonly disabled: boolean;
}

export interface PassiveWidgetSlider extends PassiveWidgetBase {
    readonly kind: 'slider';
    readonly numericKind: 'integer' | 'float';
    readonly value: number;
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
    readonly valueOutOfRange: boolean;
}

export interface PassiveWidgetCheckbox extends PassiveWidgetBase {
    readonly kind: 'checkbox';
    readonly value: boolean;
}

export interface PassiveWidgetOption {
    readonly label: string;
    readonly value: string | number | boolean;
}

export interface PassiveWidgetDropdown extends PassiveWidgetBase {
    readonly kind: 'dropdown';
    readonly options: readonly PassiveWidgetOption[];
    readonly value?: string | number | boolean;
    readonly selectedIndex: number;
}

export interface PassiveWidgetButton extends PassiveWidgetBase {
    readonly kind: 'button';
}

export type PassiveWidgetSummary = PassiveWidgetSlider | PassiveWidgetCheckbox | PassiveWidgetDropdown | PassiveWidgetButton;

export interface SavedWidgetState {
    readonly versionMajor: number;
    readonly versionMinor: number;
    readonly models: ReadonlyMap<string, PassiveWidgetSummary>;
    /** True when a saved model exists but is outside the recognized control allowlist. */
    readonly unsupportedModelIds: ReadonlySet<string>;
}

export interface WidgetViewReference {
    readonly modelId: string;
    readonly versionMajor: number;
    readonly versionMinor: number;
}

export type PassiveWidgetProjectionResult =
    | { readonly ok: true; readonly widget: PassiveWidgetSummary }
    | {
          readonly ok: false;
          readonly reason: 'untrusted' | 'invalidReference' | 'missingState' | 'unsupportedModel' | 'malformedState';
          readonly modelId?: string;
      };

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function ownValue(record: Record<string, unknown>, key: string): unknown {
    return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function boundedPlainText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const cleaned = value
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) {
        return undefined;
    }
    return cleaned.length > maxLength ? `${cleaned.slice(0, Math.max(0, maxLength - 1))}…` : cleaned;
}

function finiteNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function scalarOptionValue(value: unknown): string | number | boolean | undefined {
    if (typeof value === 'string') {
        return value.length <= PASSIVE_WIDGET_LIMITS.maxStringLength ? value : undefined;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : undefined;
    }
    if (typeof value === 'boolean') {
        return value;
    }
    return undefined;
}

function parseDescription(state: Record<string, unknown>, fallback: string): string {
    return boundedPlainText(ownValue(state, 'description'), PASSIVE_WIDGET_LIMITS.maxDescriptionLength) ?? fallback;
}

/** Unwrap the vscode.ipynb serializer's nbformat metadata wrapper when present. */
export function notebookMetadataRecord(metadata: unknown): Record<string, unknown> | undefined {
    const direct = isPlainObject(metadata) ? metadata : undefined;
    if (!direct) {
        return undefined;
    }
    if (typeof direct.nbformat === 'number' && isPlainObject(direct.metadata)) {
        return direct.metadata;
    }
    return direct;
}

/** Read the saved widget state record from notebook metadata in either wrapper shape. */
export function readSavedWidgetState(metadata: unknown): Record<string, unknown> | undefined {
    const host = notebookMetadataRecord(metadata);
    const widgets = host && isPlainObject(ownValue(host, 'widgets')) ? (ownValue(host, 'widgets') as Record<string, unknown>) : undefined;
    const state = widgets ? ownValue(widgets, WIDGET_STATE_MIME) : undefined;
    if (isPlainObject(state)) {
        return state;
    }
    // Some producers store the widget-state payload directly in metadata.
    const direct = host ? ownValue(host, WIDGET_STATE_MIME) : undefined;
    return isPlainObject(direct) ? direct : undefined;
}

function parsePassiveWidgetModel(
    modelId: string,
    rawModel: unknown
): { readonly summary?: PassiveWidgetSummary; readonly unsupported?: boolean } {
    if (!isPlainObject(rawModel)) {
        return {};
    }
    const module = ownValue(rawModel, 'model_module');
    const modelName = ownValue(rawModel, 'model_name');
    if (module !== SUPPORTED_MODULE || typeof modelName !== 'string' || !SUPPORTED_MODELS.has(modelName as PassiveWidgetModelName)) {
        return { unsupported: true };
    }
    const moduleVersion = boundedPlainText(ownValue(rawModel, 'model_module_version'), 40);
    if (moduleVersion !== undefined && !/^2\.\d+/.test(moduleVersion)) {
        return { unsupported: true };
    }
    const state = ownValue(rawModel, 'state');
    if (!isPlainObject(state)) {
        return { unsupported: true };
    }
    const disabled = ownValue(state, 'disabled') === true;
    const base: PassiveWidgetBase = {
        modelId,
        module: SUPPORTED_MODULE,
        modelName: modelName as PassiveWidgetModelName,
        ...(moduleVersion ? { moduleVersion } : {}),
        description: parseDescription(state, ''),
        disabled
    };
    if (modelName === 'IntSliderModel' || modelName === 'FloatSliderModel') {
        const numericKind = modelName === 'IntSliderModel' ? 'integer' : 'float';
        const value = finiteNumber(ownValue(state, 'value'));
        const min = finiteNumber(ownValue(state, 'min'));
        const max = finiteNumber(ownValue(state, 'max'));
        const step = finiteNumber(ownValue(state, 'step'));
        if (value === undefined) {
            return { unsupported: true };
        }
        if (min !== undefined && min === min && max !== undefined && min > max) {
            return { unsupported: true };
        }
        if (step !== undefined && step <= 0) {
            return { unsupported: true };
        }
        if (
            numericKind === 'integer' &&
            (!Number.isSafeInteger(value) ||
                (min !== undefined && !Number.isSafeInteger(min)) ||
                (max !== undefined && !Number.isSafeInteger(max)) ||
                (step !== undefined && !Number.isSafeInteger(step)))
        ) {
            return { unsupported: true };
        }
        return {
            summary: {
                ...base,
                kind: 'slider',
                numericKind,
                value,
                ...(min !== undefined ? { min } : {}),
                ...(max !== undefined ? { max } : {}),
                ...(step !== undefined ? { step } : {}),
                valueOutOfRange: (min !== undefined && value < min) || (max !== undefined && value > max)
            }
        };
    }
    if (modelName === 'CheckboxModel') {
        const value = ownValue(state, 'value');
        if (typeof value !== 'boolean') {
            return { unsupported: true };
        }
        return { summary: { ...base, kind: 'checkbox', value } };
    }
    if (modelName === 'DropdownModel') {
        const rawOptions = ownValue(state, 'options');
        if (!Array.isArray(rawOptions) || rawOptions.length === 0 || rawOptions.length > PASSIVE_WIDGET_LIMITS.maxOptionCount) {
            return { unsupported: true };
        }
        const options: PassiveWidgetOption[] = [];
        for (const entry of rawOptions) {
            if (Array.isArray(entry)) {
                if (entry.length < 2 || entry.length > 3) {
                    return { unsupported: true };
                }
                const label = boundedPlainText(entry[0], PASSIVE_WIDGET_LIMITS.maxOptionLabelLength);
                const value = scalarOptionValue(entry[1]);
                if (label === undefined || value === undefined) {
                    return { unsupported: true };
                }
                options.push({ label, value });
            } else {
                const value = scalarOptionValue(entry);
                if (value === undefined) {
                    return { unsupported: true };
                }
                options.push({ label: String(value).slice(0, PASSIVE_WIDGET_LIMITS.maxOptionLabelLength), value });
            }
        }
        const rawValue = ownValue(state, 'value');
        const value = scalarOptionValue(rawValue);
        const selectedIndex = value === undefined ? -1 : options.findIndex((option) => Object.is(option.value, value));
        return {
            summary: {
                ...base,
                kind: 'dropdown',
                options,
                ...(value !== undefined ? { value } : {}),
                selectedIndex
            }
        };
    }
    if (modelName === 'ButtonModel') {
        return {
            summary: {
                ...base,
                kind: 'button',
                description: parseDescription(state, 'Button')
            }
        };
    }
    return { unsupported: true };
}

/** Parse notebook-level saved widget state into a bounded passive registry. */
export function parseSavedWidgetState(metadata: unknown): SavedWidgetState | undefined {
    const raw = readSavedWidgetState(metadata);
    if (!raw) {
        return undefined;
    }
    const versionMajor = ownValue(raw, 'version_major');
    const versionMinor = ownValue(raw, 'version_minor');
    if (versionMajor !== 2 || typeof versionMinor !== 'number' || !Number.isFinite(versionMinor)) {
        return undefined;
    }
    const state = ownValue(raw, 'state');
    if (!isPlainObject(state)) {
        return undefined;
    }
    const entries = Object.entries(state).slice(0, PASSIVE_WIDGET_LIMITS.maxModels);
    const models = new Map<string, PassiveWidgetSummary>();
    const unsupportedModelIds = new Set<string>();
    for (const [modelId, model] of entries) {
        if (!modelId || modelId.length > PASSIVE_WIDGET_LIMITS.maxIdLength) {
            continue;
        }
        const parsed = parsePassiveWidgetModel(modelId, model);
        if (parsed.summary) {
            models.set(modelId, parsed.summary);
        } else if (parsed.unsupported) {
            unsupportedModelIds.add(modelId);
        }
    }
    return { versionMajor: 2, versionMinor, models, unsupportedModelIds };
}

/** Validate a saved widget-view MIME JSON payload. */
export function parseWidgetViewReference(data: unknown): WidgetViewReference | undefined {
    let parsed: unknown = data;
    if (typeof data === 'string') {
        if (data.length > 8 * 1024) {
            return undefined;
        }
        try {
            parsed = JSON.parse(data);
        } catch {
            return undefined;
        }
    }
    if (!isPlainObject(parsed)) {
        return undefined;
    }
    const versionMajor = ownValue(parsed, 'version_major');
    const versionMinor = ownValue(parsed, 'version_minor');
    const modelId = ownValue(parsed, 'model_id');
    if (
        versionMajor !== 2 ||
        typeof versionMinor !== 'number' ||
        !Number.isFinite(versionMinor) ||
        typeof modelId !== 'string' ||
        modelId.length === 0 ||
        modelId.length > PASSIVE_WIDGET_LIMITS.maxIdLength ||
        /[\u0000-\u001f\u007f]/.test(modelId)
    ) {
        return undefined;
    }
    return { modelId, versionMajor, versionMinor };
}

/**
 * Resolve a widget-view payload against saved notebook metadata. Only exact
 * saved model ids may be summarized; unknown ids and unsupported models fail
 * closed without any execution or network access.
 */
export function projectSavedWidgetReference(
    data: unknown,
    metadata: unknown,
    options: { readonly workspaceTrusted: boolean }
): PassiveWidgetProjectionResult {
    const reference = parseWidgetViewReference(data);
    if (!reference) {
        return { ok: false, reason: 'invalidReference' };
    }
    if (!options.workspaceTrusted) {
        return { ok: false, reason: 'untrusted', modelId: reference.modelId };
    }
    const state = readSavedWidgetState(metadata);
    if (!state) {
        return { ok: false, reason: 'missingState', modelId: reference.modelId };
    }
    const parsedState = parseSavedWidgetState(metadata);
    if (!parsedState) {
        return { ok: false, reason: 'malformedState', modelId: reference.modelId };
    }
    const model = parsedState.models.get(reference.modelId);
    if (model) {
        return { ok: true, widget: model };
    }
    if (parsedState.unsupportedModelIds.has(reference.modelId)) {
        return { ok: false, reason: 'unsupportedModel', modelId: reference.modelId };
    }
    return { ok: false, reason: 'missingState', modelId: reference.modelId };
}

/** Concise human-readable bounds text for passive summaries. */
export function describePassiveWidget(widget: PassiveWidgetSummary): string {
    switch (widget.kind) {
        case 'slider': {
            const parts = [`value ${widget.value}`];
            if (widget.min !== undefined || widget.max !== undefined) {
                parts.push(`range ${widget.min ?? '–'}…${widget.max ?? '–'}`);
            }
            if (widget.step !== undefined) {
                parts.push(`step ${widget.step}`);
            }
            if (widget.valueOutOfRange) {
                parts.push('saved value outside saved bounds');
            }
            return parts.join(', ');
        }
        case 'checkbox':
            return widget.value ? 'checked' : 'unchecked';
        case 'dropdown': {
            if (widget.selectedIndex >= 0) {
                const selected = widget.options[widget.selectedIndex];
                return `${selected.label} (${widget.options.length} saved options)`;
            }
            return widget.value !== undefined
                ? `value ${String(widget.value)} is not among the ${widget.options.length} saved options`
                : `${widget.options.length} saved options`;
        }
        case 'button':
            return 'saved button; clicks are never replayed';
    }
}

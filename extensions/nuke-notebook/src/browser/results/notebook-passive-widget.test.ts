// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import {
    describePassiveWidget,
    parseSavedWidgetState,
    parseWidgetViewReference,
    projectSavedWidgetReference,
    readSavedWidgetState
} from './notebook-passive-widget';

const MODEL_ID = '01234567-89ab-cdef-0123-456789abcdef';

function metadataWithState(
    models: Record<string, unknown>,
    options: { wrapped?: boolean; versionMajor?: number } = {}
): Record<string, unknown> {
    const payload = {
        version_major: options.versionMajor ?? 2,
        version_minor: 0,
        state: models
    };
    const inner = { widgets: { 'application/vnd.jupyter.widget-state+json': payload } };
    return options.wrapped ? { nbformat: 4, nbformat_minor: 5, metadata: inner } : inner;
}

function sliderState(overrides: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
    return {
        model_module: '@jupyter-widgets/controls',
        model_name: 'IntSliderModel',
        model_module_version: '2.0.0',
        state: {
            value: 3,
            min: 0,
            max: 10,
            step: 1,
            description: 'Synthetic',
            disabled: false,
            ...overrides
        },
        ...extra
    };
}

describe('passive saved widget state', () => {
    it('reads notebook metadata from direct and serializer-wrapped shapes', () => {
        const metadata = metadataWithState({ [MODEL_ID]: sliderState() });
        expect(readSavedWidgetState(metadata)).toBeDefined();
        expect(readSavedWidgetState({ nbformat: 4, metadata })).toBeDefined();
        expect(readSavedWidgetState({})).toBeUndefined();
        expect(readSavedWidgetState({ widgets: { 'application/vnd.jupyter.widget-state+json': [] } })).toBeUndefined();
    });

    it('summarizes allowlisted controls with bounded scalar traits', () => {
        const metadata = metadataWithState(
            {
                [MODEL_ID]: sliderState(),
                'float-id': {
                    model_module: '@jupyter-widgets/controls',
                    model_name: 'FloatSliderModel',
                    model_module_version: '2.0.0',
                    state: { value: 1.5, min: 0, max: 2, step: 0.1, description: 'Threshold' }
                },
                'checkbox-id': {
                    model_module: '@jupyter-widgets/controls',
                    model_name: 'CheckboxModel',
                    model_module_version: '2.0.0',
                    state: { value: true, description: 'Enable <b>flag</b>' }
                },
                'dropdown-id': {
                    model_module: '@jupyter-widgets/controls',
                    model_name: 'DropdownModel',
                    model_module_version: '2.0.0',
                    state: {
                        value: 2,
                        description: 'Choice',
                        options: [
                            ['Alpha', 1],
                            ['Beta', 2]
                        ]
                    }
                },
                'button-id': {
                    model_module: '@jupyter-widgets/controls',
                    model_name: 'ButtonModel',
                    model_module_version: '2.0.0',
                    state: { description: 'Run callback' }
                }
            },
            { wrapped: true }
        );
        const parsed = parseSavedWidgetState(metadata);
        expect(parsed).toBeDefined();
        expect(parsed!.models.get(MODEL_ID)).toMatchObject({
            kind: 'slider',
            numericKind: 'integer',
            value: 3,
            min: 0,
            max: 10,
            step: 1,
            description: 'Synthetic',
            disabled: false
        });
        expect(describePassiveWidget(parsed!.models.get(MODEL_ID)!)).toContain('value 3');
        expect(parsed!.models.get('float-id')).toMatchObject({ kind: 'slider', numericKind: 'float', value: 1.5 });
        expect(parsed!.models.get('checkbox-id')).toMatchObject({ kind: 'checkbox', value: true });
        expect(parsed!.models.get('dropdown-id')).toMatchObject({ kind: 'dropdown', selectedIndex: 1, value: 2 });
        expect(parsed!.models.get('button-id')).toMatchObject({ kind: 'button', description: 'Run callback' });
        // Plain text normalization prevents markup interpretation while keeping text readable.
        expect((parsed!.models.get('checkbox-id') as { description: string }).description).toBe('Enable <b>flag</b>');
    });

    it('refuses unsupported modules/models/versions and malformed traits', () => {
        const metadata = metadataWithState({
            'custom-id': { model_module: 'user.custom', model_name: 'IntSliderModel', state: { value: 1 } },
            'graph-id': { model_module: '@jupyter-widgets/controls', model_name: 'VBoxModel', state: {} },
            'old-version': sliderState({}, { model_module_version: '1.5.0' }),
            'bad-range': sliderState({ min: 10, max: 1 }),
            'unsafe-int': sliderState({ value: 9007199254740993 }),
            'bad-checkbox': {
                model_module: '@jupyter-widgets/controls',
                model_name: 'CheckboxModel',
                model_module_version: '2.0.0',
                state: { value: 'yes' }
            },
            'too-many-options': {
                model_module: '@jupyter-widgets/controls',
                model_name: 'DropdownModel',
                model_module_version: '2.0.0',
                state: { value: 1, options: Array.from({ length: 129 }, (_, index) => [String(index), index]) }
            },
            'valid-id': sliderState()
        });
        const parsed = parseSavedWidgetState(metadata)!;
        expect([...parsed.models.keys()]).toEqual(['valid-id']);
        expect([...parsed.unsupportedModelIds].sort()).toEqual(
            ['bad-checkbox', 'bad-range', 'custom-id', 'graph-id', 'old-version', 'too-many-options', 'unsafe-int'].sort()
        );
    });

    it('validates widget-view references and fails closed for untrusted or unknown ids', () => {
        const reference = JSON.stringify({ version_major: 2, version_minor: 0, model_id: MODEL_ID });
        expect(parseWidgetViewReference(reference)).toEqual({ modelId: MODEL_ID, versionMajor: 2, versionMinor: 0 });
        expect(parseWidgetViewReference('not json')).toBeUndefined();
        expect(parseWidgetViewReference(JSON.stringify({ version_major: 1, version_minor: 0, model_id: MODEL_ID }))).toBeUndefined();
        expect(parseWidgetViewReference(JSON.stringify({ version_major: 2, version_minor: 0, model_id: '' }))).toBeUndefined();
        expect(parseWidgetViewReference(JSON.stringify({ version_major: 2, version_minor: 0, model_id: 'a\nb' }))).toBeUndefined();
        expect(parseWidgetViewReference({ version_major: 2, version_minor: 0, model_id: MODEL_ID })).toBeDefined();

        const metadata = metadataWithState({ [MODEL_ID]: sliderState() });
        expect(projectSavedWidgetReference(reference, metadata, { workspaceTrusted: true })).toMatchObject({
            ok: true,
            widget: { kind: 'slider', modelId: MODEL_ID }
        });
        expect(projectSavedWidgetReference(reference, metadata, { workspaceTrusted: false })).toEqual({
            ok: false,
            reason: 'untrusted',
            modelId: MODEL_ID
        });
        const unknownId = JSON.stringify({ version_major: 2, version_minor: 0, model_id: 'other-id' });
        expect(projectSavedWidgetReference(unknownId, metadata, { workspaceTrusted: true })).toEqual({
            ok: false,
            reason: 'missingState',
            modelId: 'other-id'
        });
        expect(projectSavedWidgetReference(reference, undefined, { workspaceTrusted: true })).toEqual({
            ok: false,
            reason: 'missingState',
            modelId: MODEL_ID
        });
        // Prototype keys are never looked up as saved models.
        const protoId = JSON.stringify({ version_major: 2, version_minor: 0, model_id: '__proto__' });
        expect(projectSavedWidgetReference(protoId, metadata, { workspaceTrusted: true })).toMatchObject({ ok: false });
    });

    it('rejects unsupported state schema versions and bounds descriptions/options', () => {
        expect(parseSavedWidgetState(metadataWithState({ [MODEL_ID]: sliderState() }, { versionMajor: 1 }))).toBeUndefined();
        const longDescription = 'd'.repeat(500);
        const metadata = metadataWithState({
            [MODEL_ID]: sliderState({ description: longDescription, options: undefined }),
            'dropdown-long': {
                model_module: '@jupyter-widgets/controls',
                model_name: 'DropdownModel',
                model_module_version: '2.0.0',
                state: {
                    value: 1,
                    description: 'Choice',
                    options: [['l'.repeat(500), 1]]
                }
            }
        });
        const parsed = parseSavedWidgetState(metadata)!;
        const description = (parsed.models.get(MODEL_ID) as { description: string }).description;
        expect(description.length).toBeLessThanOrEqual(200);
        const dropdown = parsed.models.get('dropdown-long') as unknown as { options: Array<{ label: string }> };
        expect(dropdown.options[0].label.length).toBeLessThanOrEqual(120);
    });
});

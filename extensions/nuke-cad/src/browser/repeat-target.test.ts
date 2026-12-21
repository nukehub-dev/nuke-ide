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

import { describe, expect, it, vi } from 'vitest';
import { CAD_COMMAND_IDS, buildCadCommands, type CadCommandContext, type CadCommandHandlers } from './cad-command-registry';
import {
    CAD_REPEAT_ELIGIBLE_COMMAND_IDS,
    REPEAT_DISABLED_FALLBACK_REASON,
    REPEAT_INELIGIBLE_REASON,
    REPEAT_LAST_FEATURE_LABEL,
    REPEAT_MISSING_REASON,
    REPEAT_NOTHING_REASON,
    RepeatTargetState,
    clearRepeatTargetForEpoch,
    createRepeatTarget,
    dispatchRepeatTarget,
    isRepeatEligibleCommand,
    recordRepeatTargetForFeature,
    repeatCommandActionLabel,
    repeatCommandForFeatureType,
    resolveRepeatTarget,
    type RepeatTarget
} from './repeat-target';

const context = (overrides: Partial<CadCommandContext> = {}): CadCommandContext => ({
    hasDocument: true,
    selectedSketchId: 'sketch-1',
    hasBodies: true,
    hasCurves: true,
    hasSolidProducers: true,
    hasMultiTransformSources: true,
    sketchCount: 2,
    canUndo: true,
    canRedo: true,
    dirty: true,
    measureActive: false,
    measureListOpen: false,
    measureCount: 0,
    ...overrides
});

const handlers = (overrides: Partial<CadCommandHandlers> = {}): CadCommandHandlers => ({
    onStartSketchSetup: vi.fn(),
    onEditSketch: vi.fn(),
    onStartFeatureCreation: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onNewDocument: vi.fn(),
    onSaveDocument: vi.fn(),
    onRebuildDocument: vi.fn(),
    onExportPython: vi.fn(),
    onImportCad: vi.fn(),
    onImportCadBody: vi.fn(),
    onCreateW7xGenerator: vi.fn(),
    onCreateW7xCoilStudy: vi.fn(),
    onCreateW7xShapeStudy: vi.fn(),
    onToggleMeasure: vi.fn(),
    onToggleMeasureList: vi.fn(),
    onOpenFeatureTree: vi.fn(),
    onOpenModelOutline: vi.fn(),
    ...overrides
});

const ELIGIBLE = [
    'pad',
    'pocket',
    'revolve',
    'groove',
    'loft',
    'sweep',
    'pipe',
    'helicalSweep',
    'coilSweep',
    'primitive',
    'booleanFuse',
    'booleanCut',
    'booleanCommon',
    'fillet',
    'chamfer',
    'shell',
    'draft',
    'defeature',
    'translate',
    'linearPattern',
    'circularPattern',
    'mirror',
    'multiTransform',
    'lattice',
    'hole'
] as const;

const INELIGIBLE = [
    'newDocument',
    'saveDocument',
    'undo',
    'redo',
    'rebuild',
    'exportPython',
    'importCad',
    'importCadBody',
    'createW7xGenerator',
    'createW7xCoilStudy',
    'createW7xShapeStudy',
    'newSketch',
    'editSketch',
    'measure',
    'measureList',
    'featureTree',
    'modelOutline',
    'keyboardShortcuts'
] as const;

describe('repeat eligibility', () => {
    it('audits every command id in the registry with explicit eligible and ineligible tables', () => {
        expect(new Set([...ELIGIBLE, ...INELIGIBLE])).toEqual(new Set(CAD_COMMAND_IDS));
        expect(CAD_REPEAT_ELIGIBLE_COMMAND_IDS).toEqual(new Set(ELIGIBLE));
        for (const id of CAD_COMMAND_IDS) {
            expect(isRepeatEligibleCommand(id), id).toBe((ELIGIBLE as readonly string[]).includes(id));
        }
        for (const id of ELIGIBLE) {
            expect(repeatCommandForFeatureType(id), id).toBe(id);
        }
    });

    it('defaults unknown, edit-existing, and immediate or non-creation ids to ineligible', () => {
        for (const id of [
            'repeatLastFeature',
            'deleteFeature',
            'delete',
            'scriptRun',
            'runScript',
            'editFeature',
            'closeDocument',
            '',
            'constructor',
            'unknownFutureCommand'
        ]) {
            expect(isRepeatEligibleCommand(id), id).toBe(false);
            expect(createRepeatTarget(id, 1), id).toBeUndefined();
        }
        for (const type of ['import', 'unknownFutureFeature', '__proto__']) {
            expect(repeatCommandForFeatureType(type), type).toBeUndefined();
        }
    });

    it('builds Repeat action labels from command captions', () => {
        const commands = buildCadCommands(context(), handlers());
        const command = (id: string) => commands.find((entry) => entry.id === id)!;
        expect(repeatCommandActionLabel(command('pad'))).toBe('Repeat Pad');
        expect(repeatCommandActionLabel(command('primitive'))).toBe('Repeat Primitive');
        expect(repeatCommandActionLabel(command('fillet'))).toBe('Repeat Fillet');
        expect(repeatCommandActionLabel(command('multiTransform'))).toBe('Repeat Multi-Transform');
        expect(repeatCommandActionLabel(command('coilSweep'))).toBe('Repeat Coil Sweep');
        expect(repeatCommandActionLabel(command('linearPattern'))).toBe('Repeat Linear Pattern');
        expect(repeatCommandActionLabel({ id: 'future', label: 'Future Feature (new)', shortLabel: 'Future' })).toBe(
            'Repeat Future Feature'
        );
        expect(repeatCommandActionLabel({ id: 'fallback', label: '', shortLabel: 'Fallback' })).toBe('Repeat Fallback');
    });
});

describe('RepeatTargetState', () => {
    it('records successful feature types and ignores ineligible ones', () => {
        const state = new RepeatTargetState();
        expect(state.target).toBeUndefined();
        expect(state.recordFeature('import', 1)).toBeUndefined();
        expect(state.target).toBeUndefined();
        expect(state.recordFeature('fillet', 1)).toEqual({ commandId: 'fillet', documentEpoch: 1 });
        expect(state.target).toEqual({ commandId: 'fillet', documentEpoch: 1 });
        expect(state.recordFeature('pad', 1)).toEqual({ commandId: 'pad', documentEpoch: 1 });
        expect(state.recordFeature('unknown', 1)).toEqual({ commandId: 'pad', documentEpoch: 1 });
        expect(state.target).toEqual({ commandId: 'pad', documentEpoch: 1 });
    });

    it('keeps the target on undo within the epoch and clears on history clear or model replacement', () => {
        const state = new RepeatTargetState();
        state.recordFeature('fillet', 1);
        state.syncDocumentEpoch(1);
        expect(state.target).toEqual({ commandId: 'fillet', documentEpoch: 1 });
        // Replacement with the same command ids still clears the old target.
        state.recordFeature('fillet', 1);
        state.syncDocumentEpoch(2);
        expect(state.target).toBeUndefined();
        state.recordFeature('chamfer', 2);
        state.clear();
        expect(state.target).toBeUndefined();
        expect(clearRepeatTargetForEpoch({ commandId: 'pad', documentEpoch: 3 }, 4)).toBeUndefined();
        expect(clearRepeatTargetForEpoch({ commandId: 'pad', documentEpoch: 3 }, 3)).toEqual({
            commandId: 'pad',
            documentEpoch: 3
        });
        expect(recordRepeatTargetForFeature({ commandId: 'pad', documentEpoch: 3 }, 'import', 3)).toEqual({
            commandId: 'pad',
            documentEpoch: 3
        });
    });
});

describe('resolveRepeatTarget / dispatchRepeatTarget', () => {
    const filletTarget: RepeatTarget = { commandId: 'fillet', documentEpoch: 7 };

    it('returns a placeholder when there is no target or the epoch changed', () => {
        const commands = buildCadCommands(context(), handlers());
        const none = resolveRepeatTarget(undefined, 7, commands, context());
        expect(none).toEqual({
            status: 'none',
            label: REPEAT_LAST_FEATURE_LABEL,
            reason: REPEAT_NOTHING_REASON
        });
        expect(dispatchRepeatTarget(none)).toBe(false);

        const staleEpoch = resolveRepeatTarget({ commandId: 'fillet', documentEpoch: 6 }, 7, commands, context());
        expect(staleEpoch.status).toBe('none');
        expect(staleEpoch.reason).toBe(REPEAT_NOTHING_REASON);
        expect(dispatchRepeatTarget(staleEpoch)).toBe(false);
    });

    it('resolves ready targets through the live command spec and dispatches once', () => {
        const onStartFeatureCreation = vi.fn();
        const commands = buildCadCommands(context(), handlers({ onStartFeatureCreation }));
        const resolution = resolveRepeatTarget(filletTarget, 7, commands, context());
        expect(resolution.status).toBe('ready');
        expect(resolution.label).toBe('Repeat Fillet');
        expect(resolution.target).toEqual(filletTarget);
        expect(resolution.command?.id).toBe('fillet');
        expect(dispatchRepeatTarget(resolution)).toBe(true);
        expect(onStartFeatureCreation).toHaveBeenCalledTimes(1);
        expect(onStartFeatureCreation).toHaveBeenCalledWith('fillet');
        // A disabled target never dispatches its bound handler.
        expect(dispatchRepeatTarget({ ...resolution, status: 'disabled' })).toBe(false);
        expect(onStartFeatureCreation).toHaveBeenCalledTimes(1);
    });

    it('uses the fresh current selection after a selection change', () => {
        const onStartFeatureCreation = vi.fn();
        const target = createRepeatTarget('pad', 3)!;
        const disabledContext = context({ selectedSketchId: undefined });
        const disabledCommands = buildCadCommands(disabledContext, handlers({ onStartFeatureCreation }));
        const disabled = resolveRepeatTarget(target, 3, disabledCommands, disabledContext);
        expect(disabled.status).toBe('disabled');
        expect(disabled.reason).toBe('Select a sketch first.');
        expect(disabled.label).toBe('Repeat Pad');
        expect(disabled.target).toEqual(target);
        expect(disabled.command?.id).toBe('pad');
        expect(dispatchRepeatTarget(disabled)).toBe(false);
        expect(onStartFeatureCreation).not.toHaveBeenCalled();

        const selectedContext = context({ selectedSketchId: 'sketch-2' });
        const selectedCommands = buildCadCommands(selectedContext, handlers({ onStartFeatureCreation }));
        const ready = resolveRepeatTarget(target, 3, selectedCommands, selectedContext);
        expect(ready.status).toBe('ready');
        expect(ready.label).toBe('Repeat Pad');
        expect(dispatchRepeatTarget(ready)).toBe(true);
        expect(onStartFeatureCreation).toHaveBeenCalledTimes(1);
        expect(onStartFeatureCreation).toHaveBeenCalledWith('pad');
    });

    it('keeps and explains missing or non-repeatable targets without falling back', () => {
        const onStartFeatureCreation = vi.fn();
        const onUndo = vi.fn();
        const commands = buildCadCommands(context(), handlers({ onStartFeatureCreation, onUndo }));
        const withoutFillet = commands.filter((entry) => entry.id !== 'fillet');
        const missing = resolveRepeatTarget(filletTarget, 7, withoutFillet, context());
        expect(missing.status).toBe('missing');
        expect(missing.reason).toBe(REPEAT_MISSING_REASON);
        expect(missing.target).toEqual(filletTarget);
        expect(missing.command).toBeUndefined();
        expect(dispatchRepeatTarget(missing)).toBe(false);

        const ineligible = resolveRepeatTarget({ commandId: 'undo', documentEpoch: 7 }, 7, commands, context());
        expect(ineligible.status).toBe('missing');
        expect(ineligible.reason).toBe(REPEAT_INELIGIBLE_REASON);
        expect(ineligible.target).toEqual({ commandId: 'undo', documentEpoch: 7 });
        expect(dispatchRepeatTarget(ineligible)).toBe(false);

        const unknown = resolveRepeatTarget({ commandId: 'futureCommand', documentEpoch: 7 }, 7, commands, context());
        expect(unknown.status).toBe('missing');
        expect(dispatchRepeatTarget(unknown)).toBe(false);

        expect(onStartFeatureCreation).not.toHaveBeenCalled();
        expect(onUndo).not.toHaveBeenCalled();
    });

    it('uses the disabled fallback when a command gives no reason', () => {
        const commands = buildCadCommands(context(), handlers()).filter((entry) => entry.id === 'fillet');
        const disabledCommand = [{ ...commands[0], isEnabled: () => false, disabledReason: undefined }];
        const resolution = resolveRepeatTarget(filletTarget, 7, disabledCommand, context());
        expect(resolution.status).toBe('disabled');
        expect(resolution.reason).toBe(REPEAT_DISABLED_FALLBACK_REASON);
    });
});

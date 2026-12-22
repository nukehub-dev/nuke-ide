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
import { NUKE_CAD_SCHEMA_VERSION, type FeatureDef, type NukeCadDocument } from '../../../common/cad-document';
import type { CadCommandContext, CadCommandSpec } from '../../cad-command-registry';
import type { EdgeFingerprint, FaceFingerprint, TopologyRef } from '../../../common/topology-refs';
import {
    MEASURE_TOOL_HINTS,
    SELECTION_ACTION_REASONS,
    buildSelectionActions,
    createBoxSelectionActionAnchor,
    createPointerSelectionActionAnchor,
    recheckSelectionActionAvailability,
    resolveSelectionActionBarKey,
    resolveSelectionActionCommands,
    verifySelectionReferenceForAction,
    verifySelectionTarget,
    verifyTopologyReference,
    type SelectionActionBarModel,
    type SelectionActionDescriptor,
    type SelectionActionGeometryTarget,
    type SelectionActionModelInput,
    type SelectionActionResolvedCommand,
    type SelectionActionStamp
} from './selection-actions-model';

const STAMP: SelectionActionStamp = {
    documentEpoch: 2,
    documentRevision: 4,
    meshGeneration: 7,
    buildStamp: 'build-a'
};

const PLANAR_FP: FaceFingerprint = {
    surfaceType: 'plane',
    area: 12,
    center: [0, 0, 0],
    normal: [0, 0, 1]
};

const CURVED_FP: FaceFingerprint = {
    surfaceType: 'cylinder',
    area: 20,
    center: [0, 0, 0],
    axis: { origin: [0, 0, 0], direction: [0, 0, 1] },
    radius: 2
};

const EDGE_FP: EdgeFingerprint = {
    curveType: 'line',
    length: 5,
    start: [0, 0, 0],
    end: [5, 0, 0]
};

function feature(
    id: string,
    type: FeatureDef['type'],
    body: string,
    suppressed = false,
    params: FeatureDef['params'] = { length: 1 }
): FeatureDef {
    return { id, name: id, type, body, params, suppressed, dependsOn: [] };
}

const DOCUMENT: NukeCadDocument = {
    version: NUKE_CAD_SCHEMA_VERSION,
    name: 'selection-actions',
    parameters: {},
    datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY' }],
    bodies: [
        { id: 'body-1', name: 'Bracket' },
        { id: 'body-2', name: 'Suppressed body' },
        { id: 'body-3', name: 'Imported body' }
    ],
    sketches: [],
    features: [
        feature('pad-1', 'pad', 'body-1'),
        feature('suppressed-1', 'fillet', 'body-1', true, { edges: [], radius: 1 }),
        feature('pad-suppressed', 'pad', 'body-2', true),
        feature('import-1', 'import', 'body-3', false, {
            sourcePath: 'part.step',
            sourceHash: 'a'.repeat(64),
            selection: { mode: 'all' }
        })
    ],
    curves: []
};

const COMMANDS: readonly SelectionActionResolvedCommand[] = [
    { id: 'fillet', label: 'Fillet', icon: 'codicon-nuke-cad-fillet', enabled: true },
    { id: 'chamfer', label: 'Chamfer', icon: 'codicon-nuke-cad-chamfer', enabled: true },
    {
        id: 'measure',
        label: 'Measure (distance, angle, radius)',
        shortLabel: 'Measure',
        icon: 'codicon-nuke-cad-measure',
        enabled: true
    }
];

function planarFaceTarget(overrides: Partial<SelectionActionGeometryTarget> = {}): SelectionActionGeometryTarget {
    return {
        solidId: 1,
        localId: 2,
        bodyId: 'body-1',
        featureId: 'pad-1',
        face: { planar: true, fingerprint: PLANAR_FP },
        point: [0, 0, 0],
        ...overrides
    };
}

function faceInput(overrides: Partial<SelectionActionModelInput> = {}): SelectionActionModelInput {
    return {
        hasModel: true,
        document: DOCUMENT,
        stamp: { ...STAMP },
        trigger: 'viewport-pick',
        detail: { generation: STAMP.meshGeneration, solidId: 1, kind: 'face', localId: 2 },
        selection: { solidId: 1 },
        visibleSolidIds: [1, 2, 3],
        target: planarFaceTarget(),
        resolvedCommands: COMMANDS,
        ...overrides
    };
}

function edgeInput(overrides: Partial<SelectionActionModelInput> = {}): SelectionActionModelInput {
    return faceInput({
        detail: { generation: STAMP.meshGeneration, solidId: 1, kind: 'edge', localId: 4 },
        target: {
            solidId: 1,
            localId: 4,
            bodyId: 'body-1',
            featureId: 'pad-1',
            edge: { fingerprint: EDGE_FP },
            point: [2, 0, 0]
        },
        ...overrides
    });
}

function vertexInput(overrides: Partial<SelectionActionModelInput> = {}): SelectionActionModelInput {
    return faceInput({
        detail: { generation: STAMP.meshGeneration, solidId: 1, kind: 'vertex', localId: 5 },
        target: {
            solidId: 1,
            localId: 5,
            bodyId: 'body-1',
            featureId: 'pad-1',
            vertex: { point: [1, 2, 3] },
            point: [1, 2, 3]
        },
        ...overrides
    });
}

function solidInput(overrides: Partial<SelectionActionModelInput> = {}): SelectionActionModelInput {
    return faceInput({
        detail: { generation: STAMP.meshGeneration, solidId: 1, kind: 'solid', localId: 1 },
        selection: { solidId: 1, solidIds: [1, 2] },
        target: {
            solidId: 1,
            localId: 1,
            bodyId: 'body-1',
            featureId: 'pad-1',
            point: [0, 0, 0]
        },
        ...overrides
    });
}

function labels(model: SelectionActionBarModel): string[] {
    return model.actions.map((action) => action.label);
}

function byId(model: SelectionActionBarModel, id: SelectionActionDescriptor['id']): SelectionActionDescriptor {
    const action = model.actions.find((entry) => entry.id === id);
    expect(action, id).toBeDefined();
    return action!;
}

function expectAccessibleActions(model: SelectionActionBarModel): void {
    for (const action of model.actions) {
        expect(action.label.length).toBeGreaterThan(0);
        expect(action.accessibleLabel.length).toBeGreaterThan(0);
        expect(action.tooltip.length).toBeGreaterThan(0);
        expect(action.menuLabel.length).toBeGreaterThan(0);
        expect(action.icon.length).toBeGreaterThan(0);
        if (!action.enabled) {
            expect(action.disabledReason?.length ?? 0).toBeGreaterThan(0);
        }
        expect(Object.isFrozen(action)).toBe(true);
        expect(Object.isFrozen(action.context)).toBe(true);
    }
    expect(Object.isFrozen(model.actions)).toBe(true);
    expect(Object.isFrozen(model.primaryActions)).toBe(true);
    expect(Object.isFrozen(model.overflowActions)).toBe(true);
}

describe('selection actions model matrix', () => {
    it('returns Sketch on Face, Measure, Fit for a planar face on an editable body', () => {
        const model = buildSelectionActions(faceInput());

        expect(model.visible).toBe(true);
        expect(model.selectionKind).toBe('planar-face');
        expect(labels(model)).toEqual(['Sketch on Face', 'Measure', 'Fit']);
        expect(model.actions.map((action) => action.id)).toEqual(['sketchOnFace', 'measure', 'fit']);
        expect(model.actions.every((action) => action.enabled)).toBe(true);
        expect(model.primaryActions).toHaveLength(3);
        expect(model.overflowActions).toEqual([]);
        expect(model.more).toBeUndefined();
        expectAccessibleActions(model);

        const sketch = byId(model, 'sketchOnFace');
        expect(sketch.creationContext).toMatchObject({
            kind: 'sketch-on-face',
            actionId: 'sketchOnFace',
            bodyId: 'body-1',
            faceRef: { featureId: 'pad-1', kind: 'face', fingerprint: PLANAR_FP },
            datum: { kind: 'face', offset: 0 },
            stamp: STAMP,
            selectionKey: model.selectionKey
        });
        expect(Object.isFrozen(sketch.creationContext)).toBe(true);
        expect(sketch.context.targetSolidIds).toEqual([1]);
        expect(sketch.context.tipFeatureId).toBe('pad-1');

        const measure = byId(model, 'measure');
        expect(measure.source).toBe('cad-command-registry');
        expect(measure.commandId).toBe('measure');
        expect(measure.startsFreshMode).toBe(true);
        expect(measure.measureHint).toBe(MEASURE_TOOL_HINTS.distance);
        expect(measure.creationContext).toMatchObject({
            kind: 'measure',
            actionId: 'measure',
            tool: 'distance',
            startsFreshMode: true
        });
        expect('point' in (measure.creationContext as object)).toBe(false);

        const fit = byId(model, 'fit');
        expect(fit.icon).toBe('codicon-zoom-in');
        expect(fit.source).toBe('viewport-context-menu');
        expect(fit.context.targetSolidIds).toEqual([1]);
    });

    it('returns Measure, Fit, Hide for curved or non-editable-reference faces and never invents Sketch', () => {
        const curved = buildSelectionActions(
            faceInput({
                target: planarFaceTarget({ face: { planar: false, fingerprint: CURVED_FP } })
            })
        );
        expect(curved.visible).toBe(true);
        expect(curved.selectionKind).toBe('face');
        expect(labels(curved)).toEqual(['Measure', 'Fit', 'Hide']);
        expect(curved.actions.some((action) => action.id === 'sketchOnFace')).toBe(false);
        expect(byId(curved, 'hide').menuLabel).toBe('Hide Solid');
        expectAccessibleActions(curved);

        const legacyPlanar = buildSelectionActions(
            faceInput({
                target: planarFaceTarget({ face: { planar: true } })
            })
        );
        expect(labels(legacyPlanar)).toEqual(['Measure', 'Fit', 'Hide']);
        expectAccessibleActions(legacyPlanar);

        const suppressedAttribution = buildSelectionActions(
            faceInput({
                target: planarFaceTarget({ featureId: 'suppressed-1' })
            })
        );
        expect(suppressedAttribution.selectionKind).toBe('face');
        expect(labels(suppressedAttribution)).toEqual(['Measure', 'Fit', 'Hide']);
        expect(suppressedAttribution.actions.some((action) => action.id === 'sketchOnFace')).toBe(false);

        const suppressedBody = buildSelectionActions(
            faceInput({
                target: planarFaceTarget({ bodyId: 'body-2', featureId: 'pad-suppressed' })
            })
        );
        expect(suppressedBody.selectionKind).toBe('imported');
        expect(labels(suppressedBody)).toEqual(['Fit', 'Isolate', 'Hide', 'Measure']);
        expect(suppressedBody.more?.id).toBe('more');
        expect(suppressedBody.overflowActions.map((action) => action.label)).toEqual(['Measure']);
    });

    it('returns Fillet, Chamfer, Measure with one exact edge reference and explicit no-chain prefill', () => {
        const model = buildSelectionActions(edgeInput());

        expect(model.visible).toBe(true);
        expect(model.selectionKind).toBe('edge');
        expect(labels(model)).toEqual(['Fillet', 'Chamfer', 'Measure']);
        expect(model.actions.map((action) => action.id)).toEqual(['fillet', 'chamfer', 'measure']);
        expect(model.actions.every((action) => action.enabled)).toBe(true);
        expectAccessibleActions(model);

        const expectedRef: TopologyRef = { featureId: 'pad-1', kind: 'edge', fingerprint: EDGE_FP };
        for (const type of ['fillet', 'chamfer'] as const) {
            const action = byId(model, type);
            expect(action.source).toBe('cad-command-registry');
            expect(action.creationContext).toMatchObject({
                kind: 'feature',
                actionId: type,
                type,
                bodyId: 'body-1',
                edges: [expectedRef],
                tangentChain: false,
                stamp: STAMP,
                selectionKey: model.selectionKey
            });
            expect(action.creationContext?.kind === 'feature' ? action.creationContext.edges : []).toHaveLength(1);
            expect(action.context.edgeRef).toEqual(expectedRef);
            expect(action.context.tipFeatureId).toBe('pad-1');
        }
        const measure = byId(model, 'measure');
        expect(measure.creationContext).toMatchObject({
            kind: 'measure',
            startsFreshMode: true
        });
        expect(measure.startsFreshMode).toBe(true);
    });

    it('disables Fillet/Chamfer with reasons for legacy missing fingerprints or invalid owning features', () => {
        const missingFingerprint = buildSelectionActions(
            edgeInput({
                target: {
                    solidId: 1,
                    localId: 4,
                    bodyId: 'body-1',
                    featureId: 'pad-1',
                    edge: {},
                    point: [2, 0, 0]
                }
            })
        );
        expect(labels(missingFingerprint)).toEqual(['Fillet', 'Chamfer', 'Measure']);
        for (const id of ['fillet', 'chamfer'] as const) {
            const action = byId(missingFingerprint, id);
            expect(action.enabled).toBe(false);
            expect(action.disabledReason).toBe(SELECTION_ACTION_REASONS.edgeReferenceUnavailable);
            expect(action.creationContext).toBeUndefined();
        }
        expect(byId(missingFingerprint, 'measure').enabled).toBe(true);
        expectAccessibleActions(missingFingerprint);

        const suppressedOwner = buildSelectionActions(
            edgeInput({
                target: {
                    solidId: 1,
                    localId: 4,
                    bodyId: 'body-1',
                    featureId: 'suppressed-1',
                    edge: { fingerprint: EDGE_FP }
                }
            })
        );
        expect(byId(suppressedOwner, 'fillet').enabled).toBe(false);
        expect(byId(suppressedOwner, 'fillet').disabledReason).toBe(SELECTION_ACTION_REASONS.owningFeatureUnavailable);
        expect(byId(suppressedOwner, 'chamfer').disabledReason).toBe(SELECTION_ACTION_REASONS.owningFeatureUnavailable);
    });

    it('returns Measure, Fit for a vertex and seeds an exact point only when measure accepts it', () => {
        const model = buildSelectionActions(vertexInput());
        expect(model.visible).toBe(true);
        expect(model.selectionKind).toBe('vertex');
        expect(labels(model)).toEqual(['Measure', 'Fit']);
        expect(model.actions.every((action) => action.enabled)).toBe(true);
        expectAccessibleActions(model);
        const measure = byId(model, 'measure');
        expect(measure.startsFreshMode).toBe(false);
        expect(measure.measureHint).toBe('Pick the next point to measure from this vertex.');
        expect(measure.creationContext).toMatchObject({
            kind: 'measure',
            actionId: 'measure',
            tool: 'distance',
            startsFreshMode: false,
            point: [1, 2, 3]
        });
        expect(measure.context.vertexPoint).toEqual([1, 2, 3]);

        const radius = buildSelectionActions(
            vertexInput({
                measureTool: 'radius',
                measureAcceptsPoint: false
            })
        );
        const radiusMeasure = byId(radius, 'measure');
        expect(radiusMeasure.startsFreshMode).toBe(true);
        expect(radiusMeasure.measureHint).toBe(MEASURE_TOOL_HINTS.radius);
        expect(radiusMeasure.creationContext).toMatchObject({ kind: 'measure', tool: 'radius', startsFreshMode: true });
        expect('point' in (radiusMeasure.creationContext as object)).toBe(false);

        const missingVertexPoint = buildSelectionActions(
            vertexInput({
                target: {
                    solidId: 1,
                    localId: 5,
                    bodyId: 'body-1',
                    featureId: 'pad-1',
                    point: [99, 99, 99],
                    vertex: {}
                }
            })
        );
        const missingMeasure = byId(missingVertexPoint, 'measure');
        expect(missingMeasure.startsFreshMode).toBe(true);
        expect(missingMeasure.creationContext).toMatchObject({ kind: 'measure', startsFreshMode: true });
        expect('point' in (missingMeasure.creationContext as object)).toBe(false);
        expect(missingMeasure.context.vertexPoint).toBeUndefined();
        expect(byId(missingVertexPoint, 'fit').enabled).toBe(true);
    });

    it('returns Fit Selected, Isolate, Hide for solids and multi-solid selections with count-aware labels', () => {
        const model = buildSelectionActions(solidInput());
        expect(model.visible).toBe(true);
        expect(model.selectionKind).toBe('solid');
        expect(labels(model)).toEqual(['Fit Selected', 'Isolate', 'Hide']);
        expect(model.actions.map((action) => action.id)).toEqual(['fitSelected', 'isolate', 'hide']);
        expect(model.actions.map((action) => action.selectionCount)).toEqual([2, 2, 2]);
        expect(model.actions.map((action) => action.menuLabel)).toEqual(['Fit Selected (2)', 'Isolate Selected (2)', 'Hide Selected (2)']);
        expect(model.actions.map((action) => action.accessibleLabel)).toEqual([
            'Fit 2 selected solids',
            'Isolate 2 selected solids',
            'Hide 2 selected solids'
        ]);
        for (const action of model.actions) {
            expect(action.enabled).toBe(true);
            expect(action.context.targetSolidIds).toEqual([1, 2]);
            expect(action.context.selectedSolidIds).toEqual([1, 2]);
        }
        expectAccessibleActions(model);

        const single = buildSelectionActions(
            solidInput({
                selection: { solidId: 1 }
            })
        );
        expect(labels(single)).toEqual(['Fit Selected', 'Isolate', 'Hide']);
        expect(single.actions.map((action) => action.selectionCount)).toEqual([1, 1, 1]);
        expect(single.actions.map((action) => action.menuLabel)).toEqual(['Fit Selected', 'Isolate Solid', 'Hide Solid']);
    });

    it('returns Fit, Isolate, Hide, Measure for imported and script models with More overflow and no guessed features', () => {
        const script = buildSelectionActions(
            faceInput({
                hasModel: true,
                document: undefined,
                target: planarFaceTarget({ bodyId: undefined, featureId: undefined, face: { planar: true, fingerprint: PLANAR_FP } })
            })
        );
        expect(script.visible).toBe(true);
        expect(script.selectionKind).toBe('imported');
        expect(labels(script)).toEqual(['Fit', 'Isolate', 'Hide', 'Measure']);
        expect(script.primaryActions.map((action) => action.label)).toEqual(['Fit', 'Isolate', 'Hide']);
        expect(script.overflowActions.map((action) => action.label)).toEqual(['Measure']);
        expect(script.more).toMatchObject({ id: 'more', label: 'More', icon: 'codicon-ellipsis', enabled: true });
        expect(script.actions.every((action) => action.creationContext?.actionId !== 'sketchOnFace')).toBe(true);
        expect(byId(script, 'measure').creationContext).toMatchObject({ kind: 'measure', startsFreshMode: true });
        expectAccessibleActions(script);

        const imported = buildSelectionActions(
            faceInput({
                target: planarFaceTarget({ bodyId: 'body-3', featureId: 'import-1' })
            })
        );
        expect(labels(imported)).toEqual(['Fit', 'Isolate', 'Hide', 'Measure']);
        expect(imported.actions.some((action) => action.id === 'sketchOnFace')).toBe(false);

        const unsupported = buildSelectionActions(
            faceInput({
                hasModel: true,
                document: undefined,
                measureSupported: false
            })
        );
        expect(labels(unsupported)).toEqual(['Fit', 'Isolate', 'Hide']);
        expect(unsupported.more).toBeUndefined();
    });

    it('honors resolved registry labels, icons, disabled state, and reasons', () => {
        const resolved: readonly SelectionActionResolvedCommand[] = [
            {
                id: 'fillet',
                label: 'Rounded Edge',
                shortLabel: 'Round',
                icon: 'custom-fillet',
                enabled: true
            },
            {
                id: 'chamfer',
                label: 'Chamfer',
                icon: 'custom-chamfer',
                enabled: false,
                disabledReason: 'Create a body first.'
            },
            {
                id: 'measure',
                label: 'Measure (distance, angle, radius)',
                shortLabel: 'Measure',
                icon: 'custom-measure',
                enabled: true
            }
        ];
        const model = buildSelectionActions(edgeInput({ resolvedCommands: resolved }));
        const fillet = byId(model, 'fillet');
        expect(fillet.label).toBe('Round');
        expect(fillet.icon).toBe('custom-fillet');
        expect(fillet.source).toBe('cad-command-registry');
        expect(fillet.commandId).toBe('fillet');
        expect(fillet.enabled).toBe(true);
        expect(fillet.creationContext).toBeDefined();
        const chamfer = byId(model, 'chamfer');
        expect(chamfer.enabled).toBe(false);
        expect(chamfer.disabledReason).toBe('Create a body first.');
        expect(chamfer.creationContext).toBeUndefined();
        expect(byId(model, 'measure').icon).toBe('custom-measure');
        expectAccessibleActions(model);

        const spec = {
            id: 'fillet',
            label: 'Fillet',
            shortLabel: 'F',
            icon: 'x',
            group: 'dressUp',
            isEnabled: () => false,
            disabledReason: () => 'Create a body first.',
            run: () => undefined
        } as unknown as CadCommandSpec;
        const flattened = resolveSelectionActionCommands([spec], {} as CadCommandContext);
        expect(flattened).toEqual([
            {
                id: 'fillet',
                label: 'Fillet',
                shortLabel: 'F',
                icon: 'x',
                enabled: false,
                disabledReason: 'Create a body first.'
            }
        ]);
    });
});

describe('selection action guarding and rechecks', () => {
    it('hides the bar for no model, no detail, non-deliberate triggers, and invalid stamps', () => {
        expect(buildSelectionActions({ stamp: STAMP })).toMatchObject({
            visible: false,
            reason: SELECTION_ACTION_REASONS.noModel,
            actions: [],
            primaryActions: []
        });
        expect(
            buildSelectionActions({
                hasModel: true,
                stamp: STAMP
            })
        ).toMatchObject({
            visible: false,
            reason: SELECTION_ACTION_REASONS.noDetail
        });
        for (const trigger of ['hover', 'context-menu', 'orbit', 'programmatic-reveal', 'external-selection'] as const) {
            const model = buildSelectionActions(faceInput({ trigger }));
            expect(model.visible, trigger).toBe(false);
            expect(model.reason, trigger).toBe(SELECTION_ACTION_REASONS.triggerNotDeliberate);
            expect(model.actions).toEqual([]);
        }
        expect(
            buildSelectionActions(
                faceInput({
                    stamp: { ...STAMP, documentRevision: Number.NaN }
                })
            )
        ).toMatchObject({ visible: false, reason: SELECTION_ACTION_REASONS.staleAction });
    });

    it('suppresses the bar for every competing active UI surface and manual rebuild state', () => {
        const flags = [
            'sketchActive',
            'toolActive',
            'measureActive',
            'popupOpen',
            'searchOpen',
            'shortcutReferenceOpen',
            'helpOpen',
            'loading',
            'featureEditorOpen',
            'adjustmentActive',
            'dragActive',
            'contextMenuOpen',
            'modalOpen'
        ] as const;
        for (const flag of flags) {
            const model = buildSelectionActions(faceInput({ interactions: { [flag]: true } }));
            expect(model.visible, flag).toBe(false);
            expect(model.reason, flag).toBe(SELECTION_ACTION_REASONS.interactionActive);
            expect(model.actions, flag).toEqual([]);
        }
        expect(
            buildSelectionActions(faceInput({ interactions: { sketchActive: true, featureEditorOpen: true, searchOpen: true } }))
        ).toMatchObject({ visible: false, reason: SELECTION_ACTION_REASONS.interactionActive });
        for (const state of [{ rebuildPending: true }, { buildStale: true }, { rebuildPending: true, buildStale: true }]) {
            expect(buildSelectionActions(faceInput({ interactions: state }))).toMatchObject({
                visible: false,
                reason: SELECTION_ACTION_REASONS.rebuildPending
            });
        }
    });

    it('rejects stale selections, wrong occurrences, hidden/ghost geometry, and clipped section hits', () => {
        expect(
            buildSelectionActions(
                faceInput({
                    detail: { generation: STAMP.meshGeneration - 1, solidId: 1, kind: 'face', localId: 2 }
                })
            )
        ).toMatchObject({ visible: false, reason: SELECTION_ACTION_REASONS.staleDetail });

        expect(
            buildSelectionActions(
                faceInput({
                    selection: { solidId: 2 }
                })
            )
        ).toMatchObject({ visible: false, reason: SELECTION_ACTION_REASONS.selectionMismatch });

        expect(
            buildSelectionActions(
                faceInput({
                    detail: { generation: STAMP.meshGeneration, occurrenceId: 'instance-a', solidId: 1, kind: 'face', localId: 2 },
                    target: planarFaceTarget({ occurrenceId: 'instance-b' })
                })
            )
        ).toMatchObject({ visible: false, reason: SELECTION_ACTION_REASONS.wrongOccurrence });

        expect(buildSelectionActions(faceInput({ hiddenSolidIds: [1] }))).toMatchObject({
            visible: false,
            reason: SELECTION_ACTION_REASONS.hiddenTarget
        });
        expect(buildSelectionActions(faceInput({ visibleSolidIds: [2, 3] }))).toMatchObject({
            visible: false,
            reason: SELECTION_ACTION_REASONS.hiddenTarget
        });
        expect(buildSelectionActions(faceInput({ ghostSolidIds: [1] }))).toMatchObject({
            visible: false,
            reason: SELECTION_ACTION_REASONS.ghostTarget
        });
        expect(
            buildSelectionActions(
                faceInput({
                    section: { active: true, acceptsPoint: () => false }
                })
            )
        ).toMatchObject({ visible: false, reason: SELECTION_ACTION_REASONS.clippedTarget });
        expect(
            buildSelectionActions(
                faceInput({
                    section: { active: true, selectionRetained: false }
                })
            )
        ).toMatchObject({ visible: false, reason: SELECTION_ACTION_REASONS.clippedTarget });
        expect(
            buildSelectionActions(
                faceInput({
                    section: { active: true, acceptsPoint: () => false },
                    target: planarFaceTarget({ point: undefined, face: { planar: true, fingerprint: PLANAR_FP } })
                })
            )
        ).toMatchObject({ visible: false, reason: SELECTION_ACTION_REASONS.clippedTarget });
        expect(
            buildSelectionActions(
                faceInput({
                    section: { active: true, acceptsPoint: (point) => point[0] >= 0 }
                })
            ).visible
        ).toBe(true);
    });

    it('supports a detail-free box selection through the solid row', () => {
        const model = buildSelectionActions({
            hasModel: true,
            document: DOCUMENT,
            stamp: { ...STAMP },
            trigger: 'box-selection',
            detail: undefined,
            selection: { solidId: 1, solidIds: [1, 2] },
            visibleSolidIds: [1, 2, 3],
            resolvedCommands: COMMANDS
        });
        expect(model.visible).toBe(true);
        expect(model.selectionKind).toBe('solid');
        expect(labels(model)).toEqual(['Fit Selected', 'Isolate', 'Hide']);
        expect(byId(model, 'fitSelected').context.targetSolidIds).toEqual([1, 2]);
        expect(byId(model, 'fitSelected').selectionCount).toBe(2);
    });

    it('verifies references against fresh selection, geometry, occurrence, suppression, section, and body tip', () => {
        const input = edgeInput();
        const verification = verifySelectionTarget(input);
        expect(verification.valid).toBe(true);
        expect(verification.editable).toBe(true);
        expect(verification.bodyEditable).toBe(true);
        expect(verification.tipFeatureId).toBe('pad-1');
        expect(verification.edgeRef).toEqual({ featureId: 'pad-1', kind: 'edge', fingerprint: EDGE_FP });

        const ref = verification.edgeRef!;
        expect(verifyTopologyReference(ref, input).valid).toBe(true);
        expect(verifyTopologyReference({ ...ref, featureId: 'other' }, input)).toMatchObject({
            valid: false,
            reason: 'The owning feature is no longer the current body tip.'
        });
        expect(verifyTopologyReference({ ...ref, fingerprint: { ...EDGE_FP, length: 99 } }, input)).toMatchObject({
            valid: false,
            reason: SELECTION_ACTION_REASONS.selectionChanged
        });
        expect(verifyTopologyReference(ref, edgeInput({ visibleSolidIds: [] })).valid).toBe(false);
        expect(verifyTopologyReference(ref, edgeInput({ section: { active: true, acceptsPoint: () => false } })).valid).toBe(false);
        expect(
            verifyTopologyReference(
                ref,
                edgeInput({
                    target: {
                        solidId: 1,
                        localId: 4,
                        bodyId: 'body-1',
                        featureId: 'suppressed-1',
                        edge: { fingerprint: EDGE_FP }
                    }
                })
            ).valid
        ).toBe(false);
        expect(
            verifyTopologyReference(
                ref,
                edgeInput({
                    target: {
                        solidId: 1,
                        localId: 4,
                        bodyId: 'body-1',
                        featureId: 'pad-1',
                        edge: { fingerprint: EDGE_FP }
                    },
                    interactions: { rebuildPending: true }
                })
            )
        ).toMatchObject({ valid: false, reason: SELECTION_ACTION_REASONS.rebuildPending });

        const faceModel = buildSelectionActions(faceInput());
        const faceRef = byId(faceModel, 'sketchOnFace').context.faceRef!;
        expect(verifySelectionReferenceForAction(faceRef, faceInput()).valid).toBe(true);
        const suppressedDoc: NukeCadDocument = {
            ...DOCUMENT,
            features: DOCUMENT.features.map((entry) => (entry.id === 'pad-1' ? { ...entry, suppressed: true } : entry))
        };
        expect(
            verifyTopologyReference(
                faceRef,
                faceInput({
                    document: suppressedDoc,
                    target: planarFaceTarget({ featureId: undefined })
                })
            ).valid
        ).toBe(false);
    });

    it('rechecks action availability at activation even when the bar rendered earlier', () => {
        const edge = edgeInput();
        const edgeModel = buildSelectionActions(edge);
        const fillet = byId(edgeModel, 'fillet');
        const available = recheckSelectionActionAvailability(fillet, edge);
        expect(available.available).toBe(true);
        expect(available.action?.creationContext).toMatchObject({
            kind: 'feature',
            type: 'fillet',
            edges: [{ featureId: 'pad-1', kind: 'edge', fingerprint: EDGE_FP }]
        });

        expect(
            recheckSelectionActionAvailability(fillet, edgeInput({ stamp: { ...STAMP, documentRevision: STAMP.documentRevision + 1 } }))
        ).toMatchObject({ available: false, reason: SELECTION_ACTION_REASONS.staleAction });
        expect(recheckSelectionActionAvailability(fillet, edgeInput({ interactions: { sketchActive: true } }))).toMatchObject({
            available: false,
            reason: SELECTION_ACTION_REASONS.interactionActive
        });
        expect(recheckSelectionActionAvailability(fillet, edgeInput({ ghostSolidIds: [1] }))).toMatchObject({
            available: false,
            reason: SELECTION_ACTION_REASONS.ghostTarget
        });
        expect(
            recheckSelectionActionAvailability(
                fillet,
                edgeInput({
                    stamp: { ...STAMP, documentRevision: STAMP.documentRevision + 1 }
                })
            ).available
        ).toBe(false);
        expect(
            recheckSelectionActionAvailability(
                fillet,
                edgeInput({
                    target: {
                        solidId: 1,
                        localId: 4,
                        bodyId: 'body-1',
                        featureId: 'pad-1',
                        edge: {}
                    }
                })
            )
        ).toMatchObject({ available: false, reason: SELECTION_ACTION_REASONS.edgeReferenceUnavailable });

        const faceModel = buildSelectionActions(faceInput());
        const sketch = byId(faceModel, 'sketchOnFace');
        expect(recheckSelectionActionAvailability(sketch, faceInput()).available).toBe(true);
        const changedSelection = recheckSelectionActionAvailability(sketch, faceInput({ selection: { solidId: 1, solidIds: [1, 2] } }));
        expect(changedSelection.available).toBe(false);
        expect(changedSelection.reason).toBe(SELECTION_ACTION_REASONS.selectionChanged);
        const hiddenLater = recheckSelectionActionAvailability(sketch, faceInput({ hiddenSolidIds: [1] }));
        expect(hiddenLater.available).toBe(false);
        expect(hiddenLater.reason).toBe(SELECTION_ACTION_REASONS.hiddenTarget);
        const curvedLater = recheckSelectionActionAvailability(
            sketch,
            faceInput({
                target: planarFaceTarget({ face: { planar: false, fingerprint: CURVED_FP } })
            })
        );
        expect(curvedLater.available).toBe(false);
        expect(curvedLater.reason).toBe(SELECTION_ACTION_REASONS.notAvailable);
        const suppressedLater = recheckSelectionActionAvailability(
            sketch,
            faceInput({
                document: {
                    ...DOCUMENT,
                    features: DOCUMENT.features.map((entry) => (entry.id === 'pad-1' ? { ...entry, suppressed: true } : entry))
                },
                target: planarFaceTarget({ featureId: 'pad-1' })
            })
        );
        expect(suppressedLater.available).toBe(false);
    });
});

describe('selection action anchors, keyboard, and accessibility', () => {
    it('creates immutable plain pointer and box anchors and excludes invalid ones', () => {
        const pointerSource = {
            pointer: { x: 10, y: 20 },
            world: { x: 1, y: 2, z: 3 },
            solidId: 4,
            occurrenceId: 'instance-a'
        };
        const pointer = createPointerSelectionActionAnchor(pointerSource);
        expect(pointer).toEqual({ kind: 'pointer', ...pointerSource });
        expect(Object.isFrozen(pointer)).toBe(true);
        expect(Object.isFrozen(pointer?.pointer)).toBe(true);
        expect(Object.isFrozen(pointer?.world)).toBe(true);
        pointerSource.world.x = 99;
        expect(pointer?.world.x).toBe(1);
        expect(
            createPointerSelectionActionAnchor({
                pointer: { x: Number.NaN, y: 0 },
                world: { x: 0, y: 0, z: 0 },
                solidId: 1
            })
        ).toBeUndefined();
        expect(
            createPointerSelectionActionAnchor({
                pointer: { x: 0, y: 0 },
                world: { x: 0, y: 0, z: 0 },
                solidId: 0
            })
        ).toBeUndefined();

        const box = createBoxSelectionActionAnchor({
            bounds: { left: 10, top: 20, right: 100, bottom: 80 },
            release: { x: 100, y: 80 }
        });
        expect(box).toEqual({
            kind: 'box',
            bounds: { left: 10, top: 20, right: 100, bottom: 80 },
            release: { x: 100, y: 80 }
        });
        expect(Object.isFrozen(box)).toBe(true);
        expect(
            createBoxSelectionActionAnchor({
                bounds: { left: 10, top: 20, right: 5, bottom: 80 },
                release: { x: 0, y: 0 }
            })
        ).toBeUndefined();

        const echoed = buildSelectionActions(faceInput({ anchor: pointer }));
        expect(echoed.anchor).toEqual(pointer);
        expect(Object.isFrozen(echoed.anchor)).toBe(true);
        expect(
            buildSelectionActions(
                faceInput({
                    anchor: {
                        kind: 'pointer',
                        pointer: { x: Number.NaN, y: 0 },
                        world: { x: 0, y: 0, z: 0 },
                        solidId: 1
                    }
                })
            )
        ).toMatchObject({ visible: false, reason: SELECTION_ACTION_REASONS.invalidAnchor });
    });

    it('keeps one-shot contexts isolated per model and free of command/repeat handlers', () => {
        const first = buildSelectionActions(edgeInput());
        const second = buildSelectionActions(edgeInput());
        const firstFillet = byId(first, 'fillet');
        const secondFillet = byId(second, 'fillet');
        expect(firstFillet.creationContext).not.toBe(secondFillet.creationContext);
        expect(firstFillet.creationContext).toEqual(secondFillet.creationContext);
        expect(Object.isFrozen(firstFillet.creationContext)).toBe(true);
        for (const action of first.actions) {
            expect('run' in action).toBe(false);
            expect('onClick' in action).toBe(false);
            expect('repeat' in action).toBe(false);
        }
        const imported = buildSelectionActions(
            faceInput({
                hasModel: true,
                document: undefined,
                target: planarFaceTarget({ bodyId: undefined, featureId: undefined })
            })
        );
        expect(imported.more).toBeDefined();
        expect(Object.isFrozen(imported.more)).toBe(true);
        expect(imported.more?.accessibleLabel.length ?? 0).toBeGreaterThan(0);
        expect(imported.more?.tooltip.length ?? 0).toBeGreaterThan(0);
    });

    it('resolves roving keyboard navigation, activation, and Escape dismissal', () => {
        expect(resolveSelectionActionBarKey('ArrowRight', 0, 3)).toEqual({ kind: 'focus', index: 1 });
        expect(resolveSelectionActionBarKey('ArrowRight', 2, 3)).toEqual({ kind: 'focus', index: 0 });
        expect(resolveSelectionActionBarKey('ArrowLeft', 0, 3)).toEqual({ kind: 'focus', index: 2 });
        expect(resolveSelectionActionBarKey('ArrowLeft', -1, 3)).toEqual({ kind: 'focus', index: 2 });
        expect(resolveSelectionActionBarKey('ArrowRight', -1, 3)).toEqual({ kind: 'focus', index: 1 });
        expect(resolveSelectionActionBarKey('Home', 2, 3)).toEqual({ kind: 'focus', index: 0 });
        expect(resolveSelectionActionBarKey('End', 0, 3)).toEqual({ kind: 'focus', index: 2 });
        expect(resolveSelectionActionBarKey('Enter', 1, 3)).toEqual({ kind: 'activate', index: 1 });
        expect(resolveSelectionActionBarKey(' ', 2, 3)).toEqual({ kind: 'activate', index: 2 });
        expect(resolveSelectionActionBarKey('Enter', 3, 3)).toEqual({ kind: 'unhandled' });
        expect(resolveSelectionActionBarKey('Escape', 0, 3)).toEqual({ kind: 'dismiss' });
        expect(resolveSelectionActionBarKey('Escape', -1, 0)).toEqual({ kind: 'dismiss' });
        expect(resolveSelectionActionBarKey('ArrowRight', 0, 0)).toEqual({ kind: 'unhandled' });
        expect(resolveSelectionActionBarKey('a', 0, 3)).toEqual({ kind: 'unhandled' });
    });
});

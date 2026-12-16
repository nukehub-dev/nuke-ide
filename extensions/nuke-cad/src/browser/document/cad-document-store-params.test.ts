// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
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

import { describe, it, expect } from 'vitest';
import {
    CadDocumentStore,
    collectParameterUsages,
    computeResultCacheKeys,
    evaluateParameterInput,
    validateParameterName
} from './cad-document-store';
import { NUKE_CAD_SCHEMA_VERSION, type FeatureDef, type NukeCadDocument, type SketchDef } from '../../common/cad-document';

function minimalDoc(overrides?: Partial<NukeCadDocument>): NukeCadDocument {
    return {
        version: NUKE_CAD_SCHEMA_VERSION,
        name: 'test',
        parameters: {},
        datums: [{ id: 'datum-xy', kind: 'XY', name: 'XY' }],
        bodies: [{ id: 'body-1', name: 'Body 1' }],
        sketches: [],
        features: [],
        curves: [],
        ...overrides
    };
}

function sketch(id: string, overrides?: Partial<SketchDef>): SketchDef {
    return {
        id,
        name: id,
        datumId: 'datum-xy',
        primitives: [],
        constraints: [],
        ...overrides
    };
}

function feature(id: string, dependsOn: string[] = [], sketchId?: string): FeatureDef {
    return {
        id,
        name: id,
        type: 'pad',
        body: 'body-1',
        params: { length: 1 },
        suppressed: false,
        dependsOn,
        ...(sketchId !== undefined ? { sketchId } : {})
    };
}

function storeWithDoc(doc: NukeCadDocument): CadDocumentStore {
    const store = new CadDocumentStore();
    const loaded = store.loadDocument(JSON.parse(JSON.stringify(doc)));
    expect(loaded.success).toBe(true);
    store.markSaved();
    return store;
}

describe('validateParameterName', () => {
    it('rejects empty and whitespace names', () => {
        expect(validateParameterName('')).toBeDefined();
        expect(validateParameterName('   ')).toBeDefined();
    });

    it('accepts ordinary names', () => {
        expect(validateParameterName('width')).toBeUndefined();
        expect(validateParameterName('major_radius')).toBeUndefined();
    });
});

describe('addParameter / setParameter / removeParameter', () => {
    it('tracks the live sketch session id and clears it on document install', () => {
        const store = storeWithDoc(minimalDoc());
        expect(store.activeSketchSessionId).toBeUndefined();
        store.setActiveSketchSessionId('sketch-1');
        expect(store.activeSketchSessionId).toBe('sketch-1');
        store.setActiveSketchSessionId(undefined);
        expect(store.activeSketchSessionId).toBeUndefined();
        store.setActiveSketchSessionId('sketch-1');
        expect(store.loadDocument(minimalDoc()).success).toBe(true);
        expect(store.activeSketchSessionId).toBeUndefined();
    });

    it('adds a new parameter through the commit path (dirty + undo)', () => {
        const store = storeWithDoc(minimalDoc());
        const result = store.addParameter('width', 10);
        expect(result.success).toBe(true);
        expect(store.document?.parameters.width).toBe(10);
        expect(store.dirty).toBe(true);
        expect(store.canUndo).toBe(true);
        expect(store.undo().success).toBe(true);
        expect(store.document?.parameters.width).toBeUndefined();
    });

    it('rejects adding a duplicate name', () => {
        const store = storeWithDoc(minimalDoc({ parameters: { width: 10 } }));
        const result = store.addParameter('width', 20);
        expect(result.success).toBe(false);
        expect(result.error).toContain('already exists');
        expect(store.document?.parameters.width).toBe(10);
        expect(store.dirty).toBe(false);
    });

    it('rejects empty names and non-finite values on add and set', () => {
        const store = storeWithDoc(minimalDoc());
        expect(store.addParameter('', 1).success).toBe(false);
        expect(store.addParameter('ok', NaN).success).toBe(false);
        expect(store.setParameter('', 1).success).toBe(false);
        expect(store.setParameter('ok', Infinity).success).toBe(false);
        expect(store.dirty).toBe(false);
    });

    it('setParameter still replaces an existing value', () => {
        const store = storeWithDoc(minimalDoc({ parameters: { width: 10 } }));
        expect(store.setParameter('width', 20).success).toBe(true);
        expect(store.document?.parameters.width).toBe(20);
    });

    it('rejects removing an unknown parameter', () => {
        const store = storeWithDoc(minimalDoc());
        const result = store.removeParameter('nope');
        expect(result.success).toBe(false);
        expect(result.error).toContain('Unknown parameter');
    });

    it('removes an unreferenced parameter', () => {
        const store = storeWithDoc(minimalDoc({ parameters: { width: 10 } }));
        expect(store.removeParameter('width').success).toBe(true);
        expect(store.document?.parameters.width).toBeUndefined();
        expect(store.dirty).toBe(true);
    });

    it('blocks removing a parameter bound to a sketch dimension, naming the referrer', () => {
        const doc = minimalDoc({ parameters: { width: 10 } });
        doc.sketches = [
            sketch('sk1', {
                primitives: [{ id: 'p1', type: 'point', x: 0, y: 0 }],
                constraints: [{ id: 'c1' }],
                dimensions: [
                    { id: 'd1', constraintId: 'c1', kind: 'distance', targetIds: ['p1'], driving: true, parameter: 'width', value: 10 }
                ]
            })
        ];
        const store = storeWithDoc(doc);
        const result = store.removeParameter('width');
        expect(result.success).toBe(false);
        expect(result.error).toContain('sk1');
        expect(result.error).toContain("dimension 'd1'");
        expect(store.document?.parameters.width).toBe(10);
        expect(store.dirty).toBe(false);
    });

    it('allows removal again after the dimension is unbound', () => {
        const doc = minimalDoc({ parameters: { width: 10 } });
        doc.sketches = [
            sketch('sk1', {
                primitives: [{ id: 'p1', type: 'point', x: 0, y: 0 }],
                constraints: [{ id: 'c1' }],
                dimensions: [
                    { id: 'd1', constraintId: 'c1', kind: 'distance', targetIds: ['p1'], driving: true, parameter: 'width', value: 10 }
                ]
            })
        ];
        const store = storeWithDoc(doc);
        const unbound = sketch('sk1', {
            primitives: [{ id: 'p1', type: 'point', x: 0, y: 0 }],
            constraints: [{ id: 'c1' }],
            dimensions: [{ id: 'd1', constraintId: 'c1', kind: 'distance', targetIds: ['p1'], driving: true, value: 10 }]
        });
        expect(store.upsertSketch(unbound).success).toBe(true);
        expect(store.removeParameter('width').success).toBe(true);
    });

    it('blocks removing a parameter referenced by a curve expression', () => {
        const store = storeWithDoc(minimalDoc({ parameters: { r: 5 } }));
        const added = store.addCurve({
            id: 'curve-1',
            name: 'loop',
            source: { kind: 'parametric', x: 'r*cos(t)', y: 'r*sin(t)', z: 't', tStart: 0, tEnd: Math.PI * 2, sampleCount: 16 },
            samples: []
        });
        expect(added.success).toBe(true);
        const result = store.removeParameter('r');
        expect(result.success).toBe(false);
        expect(result.error).toContain('loop');
        expect(result.error).toContain('x(t)');
    });
});

describe('collectParameterUsages', () => {
    it('returns one row per document parameter', () => {
        const usages = collectParameterUsages(minimalDoc({ parameters: { b: 2, a: 1 } }));
        expect(usages.map((u) => u.name)).toEqual(['b', 'a']);
        expect(usages.every((u) => u.usedBy.length === 0)).toBe(true);
    });

    it('resolves dimension bindings to sketch referrers', () => {
        const doc = minimalDoc({ parameters: { width: 10 } });
        doc.sketches = [
            sketch('sk1', {
                primitives: [{ id: 'p1', type: 'point', x: 0, y: 0 }],
                constraints: [{ id: 'c1' }],
                dimensions: [
                    { id: 'd1', constraintId: 'c1', kind: 'distance', targetIds: ['p1'], driving: true, parameter: 'width', value: 10 }
                ]
            })
        ];
        const usages = collectParameterUsages(doc);
        expect(usages).toHaveLength(1);
        expect(usages[0].usedBy).toEqual([{ kind: 'sketch', id: 'sk1', label: 'sk1', detail: "dimension 'd1'" }]);
    });

    it('resolves string constraint values to sketch referrers', () => {
        const doc = minimalDoc({ parameters: { width: 10 } });
        doc.sketches = [
            sketch('sk1', {
                primitives: [
                    { id: 'p1', type: 'point', x: 0, y: 0 },
                    { id: 'p2', type: 'point', x: 10, y: 0 }
                ],
                constraints: [{ id: 'dist-1', type: 'p2p_distance', p1_id: 'p1', p2_id: 'p2', distance: 'width', driving: true }]
            })
        ];
        const usages = collectParameterUsages(doc);
        expect(usages[0].usedBy).toEqual([{ kind: 'sketch', id: 'sk1', label: 'sk1', detail: "constraint 'dist-1'" }]);
    });

    it('resolves curve expression identifiers, ignoring t/pi/e', () => {
        const doc = minimalDoc({ parameters: { r: 5, turns: 3 } });
        doc.curves = [
            {
                id: 'curve-1',
                name: 'loop',
                source: { kind: 'parametric', x: 'r*cos(t) + pi', y: 'r*sin(t)', z: 'turns*e', tStart: 0, tEnd: 1, sampleCount: 8 },
                samples: []
            }
        ];
        const usages = collectParameterUsages(doc);
        const byName = new Map(usages.map((u) => [u.name, u.usedBy]));
        expect(byName.get('r')).toEqual([
            { kind: 'curve', id: 'curve-1', label: 'loop', detail: 'x(t)' },
            { kind: 'curve', id: 'curve-1', label: 'loop', detail: 'y(t)' }
        ]);
        expect(byName.get('turns')).toEqual([{ kind: 'curve', id: 'curve-1', label: 'loop', detail: 'z(t)' }]);
    });

    it('attributes consuming features via the sketch and transitive dependents via the graph', () => {
        const doc = minimalDoc({ parameters: { width: 10 } });
        doc.sketches = [
            sketch('sk1', {
                primitives: [{ id: 'p1', type: 'point', x: 0, y: 0 }],
                constraints: [{ id: 'c1' }],
                dimensions: [
                    { id: 'd1', constraintId: 'c1', kind: 'distance', targetIds: ['p1'], driving: true, parameter: 'width', value: 10 }
                ]
            })
        ];
        doc.features = [feature('pad1', [], 'sk1'), feature('pad2', ['pad1'])];
        const usages = collectParameterUsages(doc);
        expect(usages).toHaveLength(1);
        expect(usages[0].usedBy).toEqual([
            { kind: 'sketch', id: 'sk1', label: 'sk1', detail: "dimension 'd1'" },
            { kind: 'feature', id: 'pad1', label: 'pad1', detail: "via sketch 'sk1'" },
            { kind: 'feature', id: 'pad2', label: 'pad2', detail: 'dependent' }
        ]);
    });

    it('falls back to direct consumers when the feature graph is inconsistent', () => {
        const doc = minimalDoc({ parameters: { width: 10 } });
        doc.sketches = [
            sketch('sk1', {
                primitives: [{ id: 'p1', type: 'point', x: 0, y: 0 }],
                constraints: [{ id: 'c1' }],
                dimensions: [
                    { id: 'd1', constraintId: 'c1', kind: 'distance', targetIds: ['p1'], driving: true, parameter: 'width', value: 10 }
                ]
            })
        ];
        // Dangling dependsOn: FeatureGraph construction throws; usage must stay direct-only.
        doc.features = [feature('pad1', ['missing-feature'], 'sk1')];
        const usages = collectParameterUsages(doc);
        expect(usages[0].usedBy).toEqual([
            { kind: 'sketch', id: 'sk1', label: 'sk1', detail: "dimension 'd1'" },
            { kind: 'feature', id: 'pad1', label: 'pad1', detail: "via sketch 'sk1'" }
        ]);
    });

    it('ignores unparseable curve expressions', () => {
        const doc = minimalDoc({ parameters: { r: 5 } });
        doc.curves = [
            {
                id: 'curve-1',
                name: 'broken',
                source: { kind: 'parametric', x: 'r + (', y: '0', z: '0', tStart: 0, tEnd: 1, sampleCount: 8 },
                samples: []
            }
        ];
        expect(collectParameterUsages(doc)[0].usedBy).toEqual([]);
    });
});

describe('evaluateParameterInput', () => {
    it('evaluates plain numbers and expressions over the other parameters', () => {
        expect(evaluateParameterInput('10', {})).toEqual({ ok: true, value: 10 });
        expect(evaluateParameterInput('width * 2 + 1', { width: 10 })).toEqual({ ok: true, value: 21 });
        expect(evaluateParameterInput('  sin(pi / 2) ', {})).toEqual({ ok: true, value: 1 });
    });

    it('rejects empty input with an inline reason', () => {
        const result = evaluateParameterInput('   ', {});
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.error).toContain('Enter a number or expression');
        }
    });

    it('surfaces parse errors without committing', () => {
        const result = evaluateParameterInput('1 +', {});
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.error.length).toBeGreaterThan(0);
        }
    });

    it('surfaces unknown identifiers and evaluation errors', () => {
        const unknown = evaluateParameterInput('depth * 2', { width: 1 });
        expect(unknown.ok).toBe(false);
        if (!unknown.ok) {
            expect(unknown.error).toContain("'depth'");
        }
        const zero = evaluateParameterInput('1 / 0', {});
        expect(zero.ok).toBe(false);
        if (!zero.ok) {
            expect(zero.error).toContain('Division by zero');
        }
    });

    it('rejects unit syntax on unit-less documents', () => {
        const result = evaluateParameterInput('10mm', {});
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.error).toContain('no');
        }
    });

    it('coerces unit expressions to the declared document unit', () => {
        expect(evaluateParameterInput('10mm', {}, 'mm')).toEqual({ ok: true, value: 10 });
        expect(evaluateParameterInput('1cm', {}, 'mm')).toEqual({ ok: true, value: 10 });
        // Other parameters read in the declared unit, FreeCAD-style.
        expect(evaluateParameterInput('width + 5mm', { width: 10 }, 'mm')).toEqual({ ok: true, value: 15 });
        expect(evaluateParameterInput('width * 2', { width: 10 }, 'mm')).toEqual({ ok: true, value: 20 });
    });
});

describe('named configurations', () => {
    function configuredDoc(): NukeCadDocument {
        return minimalDoc({
            parameters: { width: 10, height: 5 },
            configurations: [
                { name: 'Big', parameters: { width: 20, height: 8 } },
                { name: 'Small', parameters: { width: 4, height: 2 } }
            ],
            activeConfiguration: 'Small'
        });
    }

    function configuration(store: CadDocumentStore, name: string): { name: string; parameters: Record<string, number> } | undefined {
        return store.document?.configurations?.find((entry) => entry.name === name);
    }

    it('saveConfigurationAs snapshots the effective values and activates the new set in one undoable commit', () => {
        const store = storeWithDoc(minimalDoc({ parameters: { width: 10, height: 5 } }));
        const result = store.saveConfigurationAs('  Big  ');
        expect(result.success).toBe(true);
        expect(store.document?.configurations).toEqual([{ name: 'Big', parameters: { width: 10, height: 5 } }]);
        expect(store.document?.activeConfiguration).toBe('Big');
        expect(store.dirty).toBe(true);

        expect(store.undo().success).toBe(true);
        expect(store.document?.configurations).toBeUndefined();
        expect(store.document?.activeConfiguration).toBeUndefined();
    });

    it('rejects duplicate (case-insensitive), blank, and over-cap configuration names', () => {
        const store = storeWithDoc(configuredDoc());
        expect(store.saveConfigurationAs('big').success).toBe(false);
        expect(store.saveConfigurationAs(' BIG ').error).toContain('already exists');
        expect(store.saveConfigurationAs('').success).toBe(false);
        expect(store.saveConfigurationAs('   ').success).toBe(false);
        expect(store.document?.configurations).toHaveLength(2);
        expect(store.dirty).toBe(false);

        const capped = storeWithDoc(minimalDoc({ parameters: { width: 1 } }));
        for (let i = 1; i <= 32; i++) {
            expect(capped.saveConfigurationAs(`Cfg ${i}`).success).toBe(true);
        }
        expect(capped.saveConfigurationAs('Cfg 33').success).toBe(false);
        expect(capped.document?.configurations).toHaveLength(32);
    });

    it('dual-writes set/add parameter changes into the active set only', () => {
        const store = storeWithDoc(configuredDoc());
        expect(store.setParameter('width', 6).success).toBe(true);
        expect(configuration(store, 'Small')?.parameters.width).toBe(6);
        expect(configuration(store, 'Big')?.parameters.width).toBe(20);

        expect(store.addParameter('depth', 3).success).toBe(true);
        expect(configuration(store, 'Small')?.parameters.depth).toBe(3);
        expect(configuration(store, 'Big')?.parameters.depth).toBeUndefined();

        // One undo restores the base value and the active snapshot together.
        expect(store.undo().success).toBe(true);
        expect(store.undo().success).toBe(true);
        expect(store.document?.parameters.width).toBe(10);
        expect(configuration(store, 'Small')?.parameters.width).toBe(4);
    });

    it('writes base parameters only when no configuration is active', () => {
        const doc = configuredDoc();
        delete doc.activeConfiguration;
        const store = storeWithDoc(doc);
        expect(store.setParameter('width', 7).success).toBe(true);
        expect(configuration(store, 'Small')?.parameters.width).toBe(4);
        expect(configuration(store, 'Big')?.parameters.width).toBe(20);
    });

    it('deep-copies configuration maps so undo history cannot be corrupted by dual-write', () => {
        const store = storeWithDoc(configuredDoc());
        expect(store.setParameter('width', 30).success).toBe(true);
        expect(configuration(store, 'Small')?.parameters.width).toBe(30);
        expect(store.undo().success).toBe(true);
        expect(store.document?.parameters.width).toBe(10);
        expect(configuration(store, 'Small')?.parameters.width).toBe(4);
        expect(store.redo().success).toBe(true);
        expect(configuration(store, 'Small')?.parameters.width).toBe(30);
    });

    it('blocks removing a parameter any configuration still snapshots', () => {
        const store = storeWithDoc(configuredDoc());
        const blocked = store.removeParameter('width');
        expect(blocked.success).toBe(false);
        expect(blocked.error).toContain("configuration 'Big'");
        expect(blocked.error).toContain("configuration 'Small'");
        expect(store.document?.parameters.width).toBe(10);

        // A parameter only non-active configurations name is guarded too, and
        // the guard lifts once every snapshotting configuration is gone.
        const doc = configuredDoc();
        doc.configurations!.push({ name: 'Tall', parameters: { height: 9 } }, { name: 'Base', parameters: { width: 1 } });
        const tallStore = storeWithDoc(doc);
        expect(tallStore.removeParameter('height').success).toBe(false);
        expect(tallStore.deleteConfiguration('Tall').success).toBe(true);
        expect(tallStore.deleteConfiguration('Big').success).toBe(true);
        // Small is still active and still snapshots height: still guarded,
        // and the active configuration itself cannot be deleted.
        expect(tallStore.removeParameter('height').success).toBe(false);
        expect(tallStore.deleteConfiguration('Small').success).toBe(false);
        // Switch the pointer to Base (which does not snapshot height), delete
        // Small, and the guard lifts.
        expect(tallStore.applySketchAuthoringEdit({ sketches: [], parameters: { width: 1 }, activeConfiguration: 'Base' }).success).toBe(
            true
        );
        expect(tallStore.deleteConfiguration('Small').success).toBe(true);
        expect(tallStore.removeParameter('height').success).toBe(true);
        expect(tallStore.document?.parameters.height).toBeUndefined();
    });

    it('refuses deleting the active configuration and unknown names', () => {
        const store = storeWithDoc(configuredDoc());
        const active = store.deleteConfiguration('small');
        expect(active.success).toBe(false);
        expect(active.error).toContain('active configuration');
        expect(store.deleteConfiguration('Missing').success).toBe(false);
        expect(store.document?.configurations).toHaveLength(2);
        expect(store.dirty).toBe(false);
    });

    it('drops both fields when the last configuration is deleted', () => {
        const doc = minimalDoc({
            parameters: { width: 10 },
            configurations: [{ name: 'Only', parameters: { width: 12 } }]
        });
        const store = storeWithDoc(doc);
        expect(store.deleteConfiguration('Only').success).toBe(true);
        expect(store.document?.configurations).toBeUndefined();
        expect(store.document?.activeConfiguration).toBeUndefined();
        expect(store.undo().success).toBe(true);
        expect(store.document?.configurations).toEqual([{ name: 'Only', parameters: { width: 12 } }]);
    });

    it('applies a configuration switch through the authoring commit without touching the old active set', () => {
        const store = storeWithDoc(configuredDoc());
        const result = store.applySketchAuthoringEdit({
            sketches: [],
            parameters: { width: 20, height: 8 },
            activeConfiguration: 'big'
        });
        expect(result.success).toBe(true);
        expect(store.document?.parameters).toEqual({ width: 20, height: 8 });
        expect(store.document?.activeConfiguration).toBe('Big');
        expect(configuration(store, 'Small')?.parameters).toEqual({ width: 4, height: 2 });
        expect(configuration(store, 'Big')?.parameters).toEqual({ width: 20, height: 8 });

        expect(store.undo().success).toBe(true);
        expect(store.document?.activeConfiguration).toBe('Small');
        expect(store.document?.parameters).toEqual({ width: 10, height: 5 });
    });

    it('rejects an authoring switch to an unknown configuration without mutating', () => {
        const store = storeWithDoc(configuredDoc());
        const result = store.applySketchAuthoringEdit({ sketches: [], parameters: { width: 1 }, activeConfiguration: 'Missing' });
        expect(result.success).toBe(false);
        expect(store.document?.activeConfiguration).toBe('Small');
        expect(store.document?.parameters.width).toBe(10);
        expect(store.dirty).toBe(false);
    });

    it('keeps result-cache keys on primitives/samples: value-only edits hit, resampled edits miss', () => {
        const doc = minimalDoc({ parameters: { amp: 1 } });
        doc.curves = [
            {
                id: 'curve-1',
                name: 'loop',
                source: { kind: 'parametric', x: 'amp*cos(t)', y: 'amp*sin(t)', z: '0', tStart: 0, tEnd: Math.PI * 2, sampleCount: 16 },
                samples: [
                    [1, 0, 0],
                    [0, 1, 0],
                    [-1, 0, 0],
                    [0, -1, 0]
                ]
            }
        ];
        const consuming = feature('sweep1');
        consuming.type = 'pipe';
        consuming.params = { pathCurveId: 'curve-1', radius: 1, orientation: 'frenet' };
        doc.features = [consuming];
        const store = storeWithDoc(doc);
        const versions = { builderVersion: 1, ocpVersion: 'unknown' };
        const before = computeResultCacheKeys(store.document!, versions).keys;

        // A value-only change (parameters + configurations, same samples) is
        // not a cache input, so keys are unchanged by design.
        const valueOnly = JSON.parse(JSON.stringify(store.document)) as NukeCadDocument;
        valueOnly.parameters.amp = 99;
        valueOnly.configurations = [{ name: 'Big', parameters: { amp: 99 } }];
        valueOnly.activeConfiguration = 'Big';
        expect(computeResultCacheKeys(valueOnly, versions).keys).toEqual(before);

        // The curve-only authoring transaction resamples, and the keys move.
        expect(store.applySketchAuthoringEdit({ sketches: [], parameters: { amp: 2 } }).success).toBe(true);
        expect(store.document!.curves[0].samples[0][0]).toBeCloseTo(2, 8);
        const after = computeResultCacheKeys(store.document!, versions).keys;
        expect(after['curve:curve-1']).not.toBe(before['curve:curve-1']);
        expect(after['feature:sweep1']).not.toBe(before['feature:sweep1']);
    });
});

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

/**
 * Drift tab.
 *
 * Authors drift terms (`SoretTerm`, `ElectromigrationTerm`, `AdvectionTerm`,
 * `StressDriftTerm`) assembled in divergence form (`J = -D ∇c + c v`): Soret
 * (`Q*` in eV, vanishing for a uniform temperature), electromigration (charge
 * `z` and potential in V, vanishing for a uniform potential), stress-assisted
 * diffusion (`V_H` in m3/mol and `σ_h` in Pa from a supplied stress field,
 * vanishing for a uniform stress), and advection (an uploaded `fem.Function`
 * or exactly-`("t",)` velocity callable, with the cell Peclet `Pe = |v|h/D`
 * refinement advisory). A missing `OutflowBC` outlet is flagged; flux BCs
 * constrain the total flux.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import {
    NukeCheckbox,
    NukeDialog,
    NukeEmptyState,
    NukeFormRow,
    NukePanel,
    NukeSection,
    NukeSelect,
    Tooltip
} from 'nuke-essentials/lib/theme/browser/components';
import type {
    FestimCallableValue,
    FestimCheckpointImport,
    FestimDriftTerm,
    FestimState,
    FestimVelocityField
} from '../../../../common/festim-state-schema';
import { CheckpointEditor } from './checkpoint-editor';
import { FestimGuide } from './festim-guide';
import {
    DEPRECATED_ADVECTION_TERMS_HINT,
    diffusionForPeclet,
    DIVERGENCE_FORM_HINT,
    driftClassName,
    hasDeprecatedAdvectionTerms,
    meshDimensionOf,
    minMeshSpacing,
    missingOutflowFinding,
    nextId,
    numberInputValue,
    OUTFLOW_OUTLET_HINT,
    parseNumberInput,
    pecletAdvisory,
    STRESS_DRIFT_HINT,
    uniformDriftWarning,
    validateDriftTerm,
    validateVelocityField,
    zeroVelocityWarning,
    type FestimDriftKind
} from './festim-permeation-state';
import { ValueEditor } from './value-editor';

export interface DriftTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
}

type VelocityKind = FestimVelocityField['kind'];

function readVelocityKind(term: FestimDriftTerm): VelocityKind {
    const velocity = term.velocity as unknown as Record<string, unknown> | undefined;
    const kind = velocity?.['kind'];
    return kind === 'fem-function' || kind === 'callable-t' || kind === 'expression' ? kind : 'callable-t';
}

function readVelocityFilename(term: FestimDriftTerm): string {
    const velocity = term.velocity as unknown as Record<string, unknown> | undefined;
    return typeof velocity?.['filename'] === 'string' ? (velocity['filename'] as string) : '';
}

/** Checkpoint metadata for an uploaded velocity; legacy filename-only states get defaults. */
function readVelocityCheckpoint(term: FestimDriftTerm): FestimCheckpointImport | undefined {
    const velocity = term.velocity as unknown as Record<string, unknown> | undefined;
    const checkpoint = velocity?.['checkpoint'];
    if (typeof checkpoint === 'object' && checkpoint !== null && !Array.isArray(checkpoint)) {
        return checkpoint as FestimCheckpointImport;
    }
    const filename = readVelocityFilename(term).trim();
    return filename.length > 0 ? { filename, name: 'velocity', timestamp: 0 } : undefined;
}

function readVelocityExpr(term: FestimDriftTerm): string {
    const velocity = term.velocity as unknown as Record<string, unknown> | undefined;
    return typeof velocity?.['expr'] === 'string' ? (velocity['expr'] as string) : '';
}

function readVelocityComponents(term: FestimDriftTerm): string[] {
    const velocity = term.velocity as unknown as Record<string, unknown> | undefined;
    return Array.isArray(velocity?.['components'])
        ? (velocity['components'] as unknown[]).filter((component): component is string => typeof component === 'string')
        : [];
}

const VELOCITY_AXES = ['x', 'y', 'z'] as const;

/** Component count for a spatial velocity (2D meshes take two, 3D meshes three). */
function velocityComponentCount(meshDimension: number): number {
    return meshDimension === 3 ? 3 : 2;
}

/** Live hint naming the ambient coordinates and the static-field restriction. */
function velocityExpressionHint(meshDimension: number): string {
    const count = velocityComponentCount(meshDimension);
    const coordinates = VELOCITY_AXES.slice(0, count)
        .map((axis, index) => `\`x[${index}]\` (${axis})`)
        .join(', ');
    const oneDimensional = meshDimension === 1 ? ' Spatial velocity expressions need a 2D or 3D mesh; 1D advection is not supported.' : '';
    return `Scalar components over the ambient coordinates ${coordinates}; time \`t\` is not available in a static field, so use \`callable(t)\` for time dependence.${oneDimensional}`;
}

interface VelocityExpressionEditorProps {
    components: string[];
    meshDimension: number;
    idPrefix: string;
    onChange: (components: string[]) => void;
}

function VelocityExpressionEditor(props: VelocityExpressionEditorProps): React.ReactElement {
    const count = velocityComponentCount(props.meshDimension);
    const values = Array.from({ length: count }, (_, index) => props.components[index] ?? '0.0');
    const update = (axis: number, value: string): void => {
        const next = [...values];
        next[axis] = value;
        props.onChange(next);
    };
    return (
        <React.Fragment>
            <p className="festim-hint">{velocityExpressionHint(props.meshDimension)}</p>
            {values.map((value, axis) => (
                <NukeFormRow
                    key={axis}
                    label={`Velocity ${VELOCITY_AXES[axis]} (m/s)`}
                    hint={`Scalar expression over \`x\`; use \`x[${axis}]\` for the ${VELOCITY_AXES[axis]} coordinate.`}
                >
                    <Tooltip
                        content={`Static spatial component, e.g. \`-4 * 0.001 * x[1] * (x[1] - 1)\`; the emitted code interpolates the components on the model mesh.`}
                        position="bottom"
                    >
                        <input
                            aria-label={`${props.idPrefix} component ${axis}`}
                            className="theia-input festim-mono-input"
                            type="text"
                            value={value}
                            onChange={(event) => update(axis, event.target.value)}
                        />
                    </Tooltip>
                </NukeFormRow>
            ))}
        </React.Fragment>
    );
}

export function DriftTab(props: DriftTabProps): React.ReactElement {
    const state = props.state;
    const meshDimension = meshDimensionOf(state);
    const [builderOpen, setBuilderOpen] = React.useState(false);
    const [builderKind, setBuilderKind] = React.useState<FestimDriftKind>('soret');

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        if (!Array.isArray(next.driftTerms)) {
            next.driftTerms = [];
        }
        mutator(next);
        props.onChange(next);
    };

    const terms = (state.driftTerms ?? []).map((entry) => entry as FestimDriftTerm);
    const speciesOptions = state.species.map((entry) => ({ value: String(entry.id), label: entry.name }));
    const volumeOptions = state.subdomains
        .filter((entry) => entry.kind === 'volume')
        .map((entry) => ({ value: String(entry.id), label: `Volume ${entry.id}` }));

    const updateTerm = (id: number, updates: Partial<FestimDriftTerm>): void => {
        commit((next) => {
            const entry = next.driftTerms.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                Object.assign(entry, updates);
            }
        });
    };

    const updateVelocityKind = (id: number, kind: string): void => {
        if (kind !== 'fem-function' && kind !== 'callable-t' && kind !== 'expression') {
            return;
        }
        commit((next) => {
            const entry = next.driftTerms.find((candidate) => candidate.id === id);
            if (entry === undefined) {
                return;
            }
            const current = entry.velocity as unknown as Record<string, unknown> | undefined;
            if (kind === 'fem-function') {
                const checkpoint = current?.['checkpoint'];
                entry.velocity = {
                    kind: 'fem-function',
                    filename: typeof current?.['filename'] === 'string' ? (current['filename'] as string) : '',
                    ...(typeof checkpoint === 'object' && checkpoint !== null && !Array.isArray(checkpoint)
                        ? { checkpoint: checkpoint as FestimCheckpointImport }
                        : {})
                };
            } else if (kind === 'expression') {
                const count = velocityComponentCount(meshDimension);
                const existing = Array.isArray(current?.['components'])
                    ? (current['components'] as unknown[]).filter((component): component is string => typeof component === 'string')
                    : [];
                entry.velocity = {
                    kind: 'expression',
                    args: ['x'],
                    components: Array.from({ length: count }, (_, index) => existing[index] ?? '0.0')
                };
            } else {
                entry.velocity = {
                    kind: 'callable-t',
                    expr: typeof current?.['expr'] === 'string' ? (current['expr'] as string) : 'field',
                    args: ['t']
                };
            }
        });
    };

    const updateVelocityComponents = (id: number, components: string[]): void => {
        commit((next) => {
            const entry = next.driftTerms.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                entry.velocity = { kind: 'expression', args: ['x'], components };
            }
        });
    };

    const updateVelocityCheckpoint = (id: number, checkpoint: FestimCheckpointImport | undefined): void => {
        commit((next) => {
            const entry = next.driftTerms.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                entry.velocity = {
                    kind: 'fem-function',
                    filename: checkpoint?.filename ?? '',
                    ...(checkpoint !== undefined ? { checkpoint } : {})
                };
            }
        });
    };

    const updateVelocityExpr = (id: number, expr: string): void => {
        commit((next) => {
            const entry = next.driftTerms.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                entry.velocity = { kind: 'callable-t', expr, args: ['t'] };
            }
        });
    };

    const removeTerm = (id: number): void => {
        commit((next) => {
            next.driftTerms = next.driftTerms.filter((candidate) => candidate.id !== id);
        });
    };

    const missingOutflow = missingOutflowFinding(state);
    const deprecatedTerms = hasDeprecatedAdvectionTerms(state);
    const spacing = minMeshSpacing(state);
    const diffusion = diffusionForPeclet(state);

    const openBuilder = (kind: FestimDriftKind): void => {
        setBuilderKind(kind);
        setBuilderOpen(true);
    };

    return (
        <div className="festim-tab-pane">
            <FestimGuide
                icon="arrow-right"
                title="How to add drift terms"
                steps={[
                    'Add Soret drift for transport down a temperature gradient (heat of transport Q* in eV).',
                    'Add electromigration for a charged species in a potential field (z and potential in V).',
                    'Add stress-assisted drift for a hydrostatic stress gradient (V_H in m3/mol, σ_h in Pa).',
                    'Add advection for a known velocity field; use an OutflowBC on surfaces where the species leaves.'
                ]}
            >
                Drift is assembled in divergence form (J = -D grad(c) + c v). Flux boundary conditions constrain the total flux, and
                untagged boundaries are no-flux.
            </FestimGuide>
            <NukePanel title="Drift terms">
                <p className="festim-hint">{DIVERGENCE_FORM_HINT}</p>
                <p className="festim-hint">{OUTFLOW_OUTLET_HINT}</p>
                {missingOutflow !== undefined && <p className="festim-warning">{missingOutflow}</p>}
                {deprecatedTerms && <p className="festim-hint">{DEPRECATED_ADVECTION_TERMS_HINT}</p>}
                <div className="festim-inline-controls">
                    <Tooltip content="Add a SoretTerm: drift down a temperature gradient (`v = -D Q*/k_B T^2 ∇T`)." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={() => openBuilder('soret')}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add Soret term</span>
                        </button>
                    </Tooltip>
                    <Tooltip
                        content="Add an ElectromigrationTerm: drift down a potential gradient (`v = -z D/k_B T ∇φ`)."
                        position="bottom"
                    >
                        <button
                            type="button"
                            className="theia-button secondary festim-action-button"
                            onClick={() => openBuilder('electromigration')}
                        >
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add electromigration term</span>
                        </button>
                    </Tooltip>
                    <Tooltip content="Add an AdvectionTerm with a prescribed velocity field in divergence form." position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary festim-action-button"
                            onClick={() => openBuilder('advection')}
                        >
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add advection term</span>
                        </button>
                    </Tooltip>
                    <Tooltip
                        content="Add a StressDriftTerm: drift along a hydrostatic stress gradient (`v = D V_H/R T ∇σ_h`); FESTIM does not solve mechanics."
                        position="bottom"
                    >
                        <button type="button" className="theia-button secondary festim-action-button" onClick={() => openBuilder('stress')}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add stress-assisted drift</span>
                        </button>
                    </Tooltip>
                </div>
                {terms.length === 0 ? (
                    <NukeEmptyState
                        icon="arrow-right"
                        title="No drift term"
                        message="Add a Soret, electromigration, stress-assisted, or advection term to carry a species down a gradient."
                        hint="Drift assembles in divergence form; an outlet carries the species out with an OutflowBC."
                    />
                ) : (
                    terms.map((term) => {
                        const termError = validateDriftTerm(term);
                        const zeroWarning = zeroVelocityWarning(term);
                        const uniformWarning = uniformDriftWarning(term, state);
                        const velocityError = term.kind === 'advection' ? validateVelocityField(term.velocity, meshDimension) : undefined;
                        const peAdvisory =
                            term.kind === 'advection' ? pecletAdvisory(term.velocityMagnitude, spacing, diffusion) : undefined;
                        return (
                            <div className="festim-path-anchor" key={term.id} data-festim-path={`driftTerms.${term.id}`}>
                                <NukeSection title={`${driftClassName(term.kind)} ${term.id}`} icon="arrow-right">
                                    <div className="festim-card-header">
                                        <span className="festim-card-title">
                                            {driftClassName(term.kind)} {term.id}
                                        </span>
                                        <Tooltip content={`Remove ${driftClassName(term.kind)} ${term.id}.`} position="bottom">
                                            <button
                                                type="button"
                                                className="theia-button secondary festim-icon-button"
                                                aria-label={`Remove ${driftClassName(term.kind)} ${term.id}`}
                                                onClick={() => removeTerm(term.id)}
                                            >
                                                <i className="codicon codicon-trashcan" aria-hidden="true" />
                                            </button>
                                        </Tooltip>
                                    </div>
                                    {termError !== undefined && <p className="festim-error">{termError}</p>}
                                    {velocityError !== undefined && <p className="festim-error">{velocityError}</p>}
                                    {zeroWarning !== undefined && <p className="festim-warning">{zeroWarning}</p>}
                                    {uniformWarning !== undefined && <p className="festim-warning">{uniformWarning}</p>}
                                    <NukeFormRow label="Name" hint="Optional generator comment for the drift variable.">
                                        <input
                                            aria-label={`${driftClassName(term.kind)} ${term.id} name`}
                                            className="theia-input festim-text-input"
                                            type="text"
                                            value={term.name ?? ''}
                                            onChange={(event) => updateTerm(term.id, { name: event.target.value || undefined })}
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Species" hint="Species this drift acts on.">
                                        <NukeSelect
                                            ariaLabel={`Species for ${driftClassName(term.kind)} ${term.id}`}
                                            value={term.speciesId !== undefined ? String(term.speciesId) : ''}
                                            options={[{ value: '', label: 'Select species...' }, ...speciesOptions]}
                                            onChange={(value) =>
                                                updateTerm(term.id, { speciesId: value === '' ? undefined : Number(value) })
                                            }
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Subdomain" hint="The volume this drift acts on.">
                                        <NukeSelect
                                            ariaLabel={`Subdomain for ${driftClassName(term.kind)} ${term.id}`}
                                            value={term.subdomainId !== undefined ? String(term.subdomainId) : ''}
                                            options={[{ value: '', label: 'Select volume...' }, ...volumeOptions]}
                                            onChange={(value) =>
                                                updateTerm(term.id, { subdomainId: value === '' ? undefined : Number(value) })
                                            }
                                        />
                                    </NukeFormRow>
                                    {term.kind === 'soret' && (
                                        <ValueEditor
                                            label="Q*"
                                            ariaLabel="Q* (eV)"
                                            quantity="energy"
                                            displayUnits={state.displayUnits}
                                            unit="Heat of transport: `Q*` scales `v = -D Q*/k_B T^2 ∇T`; zero means no drift."
                                            value={term.qStar ?? 0}
                                            allowSpatial={true}
                                            callableArgs="x, t, T"
                                            onChange={(value) => updateTerm(term.id, { qStar: value as FestimCallableValue })}
                                        />
                                    )}
                                    {term.kind === 'electromigration' && (
                                        <React.Fragment>
                                            <NukeFormRow
                                                label="Charge z"
                                                hint="Charge number (`+1` for a proton, `-1` for an electron); `z = 0` means no drift."
                                            >
                                                <input
                                                    aria-label={`Charge for ${driftClassName(term.kind)} ${term.id}`}
                                                    className="theia-input festim-number-input"
                                                    type="text"
                                                    inputMode="decimal"
                                                    value={numberInputValue(term.charge)}
                                                    onChange={(event) => {
                                                        const parsed = parseNumberInput(event.target.value);
                                                        if (Number.isFinite(parsed)) {
                                                            updateTerm(term.id, { charge: parsed });
                                                        }
                                                    }}
                                                />
                                            </NukeFormRow>
                                            <ValueEditor
                                                label="Potential φ"
                                                ariaLabel="Potential φ (V)"
                                                quantity="voltage"
                                                displayUnits={state.displayUnits}
                                                unit="Electric potential: constant, `x`/`t`/`T` callable, or a time-only value."
                                                value={term.potential ?? 0}
                                                allowSpatial={true}
                                                callableArgs="x, t, T"
                                                onChange={(value) => updateTerm(term.id, { potential: value as FestimCallableValue })}
                                            />
                                        </React.Fragment>
                                    )}
                                    {term.kind === 'stress' && (
                                        <React.Fragment>
                                            <p className="festim-hint">{STRESS_DRIFT_HINT}</p>
                                            <ValueEditor
                                                label="V_H"
                                                ariaLabel="V_H (m3/mol)"
                                                quantity="molarVolume"
                                                displayUnits={state.displayUnits}
                                                unit="Partial molar volume; `V_H = 0` means no drift. FESTIM uses `R` (J/mol/K), not `k_B`."
                                                value={term.partialMolarVolume ?? 0}
                                                allowSpatial={true}
                                                callableArgs="x, t, T"
                                                onChange={(value) =>
                                                    updateTerm(term.id, { partialMolarVolume: value as FestimCallableValue })
                                                }
                                            />
                                            <ValueEditor
                                                label="σ_h"
                                                ariaLabel="σ_h (Pa)"
                                                quantity="pressure"
                                                displayUnits={state.displayUnits}
                                                unit="Hydrostatic stress, positive in tension; a constant stress has no gradient, so the term is inert."
                                                value={term.hydrostaticStress ?? 0}
                                                allowSpatial={true}
                                                callableArgs="x, t, T"
                                                onChange={(value) =>
                                                    updateTerm(term.id, { hydrostaticStress: value as FestimCallableValue })
                                                }
                                            />
                                        </React.Fragment>
                                    )}
                                    {term.kind === 'advection' && (
                                        <React.Fragment>
                                            <NukeFormRow
                                                label="Velocity source"
                                                hint="An uploaded multivalue `fem.Function` (built over the ambient dimension for manifolds), `callable(t)` returning one, or a static spatial expression interpolated on the model mesh."
                                            >
                                                <NukeSelect
                                                    ariaLabel={`Velocity source for ${driftClassName(term.kind)} ${term.id}`}
                                                    value={readVelocityKind(term)}
                                                    options={[
                                                        { value: 'callable-t', label: 'Time callable' },
                                                        { value: 'expression', label: 'Spatial expression' },
                                                        { value: 'fem-function', label: 'Uploaded function' }
                                                    ]}
                                                    onChange={(value) => updateVelocityKind(term.id, value)}
                                                />
                                            </NukeFormRow>
                                            {readVelocityKind(term) === 'fem-function' ? (
                                                <CheckpointEditor
                                                    label={`Advection ${term.id} velocity checkpoint`}
                                                    checkpoint={readVelocityCheckpoint(term)}
                                                    meshes={state.mesh.slice(0, 1)}
                                                    defaultName="velocity"
                                                    onChange={(checkpoint) => updateVelocityCheckpoint(term.id, checkpoint)}
                                                    onClear={() => updateVelocityCheckpoint(term.id, undefined)}
                                                />
                                            ) : readVelocityKind(term) === 'expression' ? (
                                                <VelocityExpressionEditor
                                                    components={readVelocityComponents(term)}
                                                    meshDimension={meshDimension}
                                                    idPrefix={`Velocity expression for ${driftClassName(term.kind)} ${term.id}`}
                                                    onChange={(components) => updateVelocityComponents(term.id, components)}
                                                />
                                            ) : (
                                                <NukeFormRow
                                                    label="callable(t) body"
                                                    hint="Exactly `callable(t)` returning a `fem.Function`; x-bearing callables are refused."
                                                >
                                                    <Tooltip
                                                        content="Time-only body (e.g. `field`); the emitted code is `lambda t: (field)`."
                                                        position="bottom"
                                                    >
                                                        <textarea
                                                            aria-label={`Velocity callable for ${driftClassName(term.kind)} ${term.id}`}
                                                            className="theia-input festim-mono-input"
                                                            rows={2}
                                                            value={readVelocityExpr(term)}
                                                            onChange={(event) => updateVelocityExpr(term.id, event.target.value)}
                                                        />
                                                    </Tooltip>
                                                </NukeFormRow>
                                            )}
                                            <NukeFormRow
                                                label="Velocity magnitude |v| (m/s)"
                                                hint="For the cell Peclet `Pe = |v|h/D` refinement advisory; zero means no drift."
                                            >
                                                <input
                                                    aria-label={`Velocity magnitude for ${driftClassName(term.kind)} ${term.id}`}
                                                    className="theia-input festim-number-input"
                                                    type="text"
                                                    inputMode="decimal"
                                                    value={numberInputValue(term.velocityMagnitude)}
                                                    onChange={(event) => {
                                                        const parsed = parseNumberInput(event.target.value);
                                                        if (Number.isFinite(parsed)) {
                                                            updateTerm(term.id, { velocityMagnitude: parsed });
                                                        }
                                                    }}
                                                />
                                            </NukeFormRow>
                                            {peAdvisory !== undefined && <p className="festim-warning">{peAdvisory}</p>}
                                            {peAdvisory === undefined && (
                                                <p className="festim-hint">
                                                    {Number.isFinite(term.velocityMagnitude ?? Number.NaN) &&
                                                    (term.velocityMagnitude ?? 0) > 0
                                                        ? 'Cell Peclet `Pe = |v|h/D` stays below 1 on this mesh; refine where `Pe` is large.'
                                                        : 'Set a velocity magnitude plus a material `D_0` and mesh spacing to evaluate the cell Peclet `Pe = |v|h/D` advisory.'}
                                                </p>
                                            )}
                                        </React.Fragment>
                                    )}
                                </NukeSection>
                            </div>
                        );
                    })
                )}
            </NukePanel>
            {builderOpen && (
                <DriftBuilderDialog
                    state={state}
                    kind={builderKind}
                    onKindChange={setBuilderKind}
                    onClose={() => setBuilderOpen(false)}
                    onBuild={(next) => {
                        props.onChange(next);
                        setBuilderOpen(false);
                    }}
                />
            )}
        </div>
    );
}

interface DriftBuilderDialogProps {
    state: FestimState;
    kind: FestimDriftKind;
    onKindChange: (kind: FestimDriftKind) => void;
    onClose: () => void;
    onBuild: (next: FestimState) => void;
}

function DriftBuilderDialog(props: DriftBuilderDialogProps): React.ReactElement {
    const state = props.state;
    const meshDimension = meshDimensionOf(state);
    const [name, setName] = React.useState('');
    const [speciesId, setSpeciesId] = React.useState<string>(state.species[0] !== undefined ? String(state.species[0].id) : '');
    const [subdomainId, setSubdomainId] = React.useState<string>(
        state.subdomains.find((entry) => entry.kind === 'volume') !== undefined
            ? String(state.subdomains.find((entry) => entry.kind === 'volume')!.id)
            : ''
    );
    const [qStar, setQStar] = React.useState<number | FestimCallableValue>(0.1);
    const [charge, setCharge] = React.useState('1');
    const [potential, setPotential] = React.useState<number | FestimCallableValue>(0);
    const [partialMolarVolume, setPartialMolarVolume] = React.useState<number | FestimCallableValue>(2.0e-6);
    const [hydrostaticStress, setHydrostaticStress] = React.useState<number | FestimCallableValue>(0);
    const [velocityKind, setVelocityKind] = React.useState<VelocityKind>('callable-t');
    const [velocityFile, setVelocityFile] = React.useState('');
    const [velocityExpr, setVelocityExpr] = React.useState('field');
    const [velocityComponents, setVelocityComponents] = React.useState<string[]>(() =>
        Array.from({ length: velocityComponentCount(meshDimension) }, () => '0.0')
    );
    const [velocityMagnitude, setVelocityMagnitude] = React.useState('1e-6');
    const [outflow, setOutflow] = React.useState<boolean>(true);

    const speciesOptions = state.species.map((entry) => ({ value: String(entry.id), label: entry.name }));
    const volumeOptions = state.subdomains
        .filter((entry) => entry.kind === 'volume')
        .map((entry) => ({ value: String(entry.id), label: `Volume ${entry.id}` }));

    const kind = props.kind;
    const parsedCharge = parseNumberInput(charge);
    const parsedMagnitude = parseNumberInput(velocityMagnitude);
    const expressionReady = velocityKind !== 'expression' || velocityComponents.every((component) => component.trim().length > 0);
    const canBuild =
        speciesId !== '' &&
        subdomainId !== '' &&
        (kind !== 'electromigration' || Number.isFinite(parsedCharge)) &&
        (kind !== 'advection' || expressionReady);

    const build = (): void => {
        if (!canBuild) {
            return;
        }
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        if (!Array.isArray(next.driftTerms)) {
            next.driftTerms = [];
        }
        const id = nextId(next.driftTerms);
        const term: FestimDriftTerm = {
            id,
            kind,
            name: name.trim().length > 0 ? name.trim() : undefined,
            speciesId: Number(speciesId),
            subdomainId: Number(subdomainId)
        };
        if (kind === 'soret') {
            term.qStar = qStar;
        } else if (kind === 'electromigration') {
            term.charge = parsedCharge;
            term.potential = potential;
        } else if (kind === 'stress') {
            term.partialMolarVolume = partialMolarVolume;
            term.hydrostaticStress = hydrostaticStress;
        } else {
            term.velocity =
                velocityKind === 'fem-function'
                    ? { kind: 'fem-function', filename: velocityFile.trim() }
                    : velocityKind === 'expression'
                      ? { kind: 'expression', args: ['x'], components: velocityComponents.map((component) => component.trim()) }
                      : { kind: 'callable-t', expr: velocityExpr.trim(), args: ['t'] };
            if (Number.isFinite(parsedMagnitude)) {
                term.velocityMagnitude = parsedMagnitude;
            }
        }
        next.driftTerms.push(term);
        if (outflow && !(next.boundaryConditions ?? []).some((entry) => entry.kind === 'outflow')) {
            const surfaces = next.subdomains.filter((entry) => entry.kind === 'surface');
            if (surfaces.length > 0) {
                next.boundaryConditions.push({
                    id: nextId(next.boundaryConditions),
                    kind: 'outflow',
                    subdomainId: surfaces[0].id,
                    speciesId: Number(speciesId)
                });
            }
        }
        props.onBuild(next);
    };

    return (
        <NukeDialog
            title="Add drift term"
            onClose={props.onClose}
            footer={
                <div className="festim-inline-controls">
                    <Tooltip content="Create the drift term (and an OutflowBC outlet when checked)." position="bottom">
                        <button type="button" className="theia-button primary festim-action-button" onClick={build} disabled={!canBuild}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add drift term</span>
                        </button>
                    </Tooltip>
                    <Tooltip content="Close without adding." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={props.onClose}>
                            <span className="festim-action-label">Cancel</span>
                        </button>
                    </Tooltip>
                </div>
            }
        >
            <p className="festim-hint">{DIVERGENCE_FORM_HINT}</p>
            <NukeFormRow
                label="Drift class"
                hint="Soret follows a temperature gradient; electromigration a potential; stress-assisted diffusion a hydrostatic stress gradient; advection a prescribed velocity."
            >
                <NukeSelect
                    ariaLabel="Drift class"
                    value={kind}
                    options={[
                        { value: 'soret', label: 'SoretTerm' },
                        { value: 'electromigration', label: 'ElectromigrationTerm' },
                        { value: 'advection', label: 'AdvectionTerm' },
                        { value: 'stress', label: 'StressDriftTerm' }
                    ]}
                    onChange={(value) => {
                        if (value === 'soret' || value === 'electromigration' || value === 'advection' || value === 'stress') {
                            props.onKindChange(value);
                        }
                    }}
                />
            </NukeFormRow>
            <NukeFormRow label="Name" hint="Optional generator comment for the drift variable.">
                <input
                    aria-label="Drift term name"
                    className="theia-input festim-text-input"
                    type="text"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                />
            </NukeFormRow>
            <NukeFormRow label="Species" hint="Species this drift acts on.">
                <NukeSelect
                    ariaLabel="Drift species"
                    value={speciesId}
                    options={[{ value: '', label: 'Select species...' }, ...speciesOptions]}
                    onChange={setSpeciesId}
                />
            </NukeFormRow>
            <NukeFormRow label="Subdomain" hint="The volume this drift acts on.">
                <NukeSelect
                    ariaLabel="Drift subdomain"
                    value={subdomainId}
                    options={[{ value: '', label: 'Select volume...' }, ...volumeOptions]}
                    onChange={setSubdomainId}
                />
            </NukeFormRow>
            {kind === 'soret' && (
                <ValueEditor
                    label="Q*"
                    ariaLabel="Q* (eV)"
                    quantity="energy"
                    displayUnits={state.displayUnits}
                    unit="Heat of transport; the term vanishes for a uniform temperature."
                    value={qStar}
                    allowSpatial={true}
                    callableArgs="x, t, T"
                    onChange={(value) => setQStar(value as FestimCallableValue)}
                />
            )}
            {kind === 'electromigration' && (
                <React.Fragment>
                    <NukeFormRow label="Charge z" hint="Charge number (`+1` for a proton, `-1` for an electron).">
                        <input
                            aria-label="Drift charge"
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="decimal"
                            value={charge}
                            onChange={(event) => setCharge(event.target.value)}
                        />
                    </NukeFormRow>
                    <ValueEditor
                        label="Potential φ"
                        ariaLabel="Potential φ (V)"
                        quantity="voltage"
                        displayUnits={state.displayUnits}
                        unit="Electric potential: constant, `x`/`t`/`T` callable, or a time-only value."
                        value={potential}
                        allowSpatial={true}
                        callableArgs="x, t, T"
                        onChange={(value) => setPotential(value as FestimCallableValue)}
                    />
                </React.Fragment>
            )}
            {kind === 'stress' && (
                <React.Fragment>
                    <p className="festim-hint">{STRESS_DRIFT_HINT}</p>
                    <ValueEditor
                        label="V_H"
                        ariaLabel="V_H (m3/mol)"
                        quantity="molarVolume"
                        displayUnits={state.displayUnits}
                        unit="Partial molar volume; `V_H = 0` means no drift."
                        value={partialMolarVolume}
                        allowSpatial={true}
                        callableArgs="x, t, T"
                        onChange={(value) => setPartialMolarVolume(value as FestimCallableValue)}
                    />
                    <ValueEditor
                        label="σ_h"
                        ariaLabel="σ_h (Pa)"
                        quantity="pressure"
                        displayUnits={state.displayUnits}
                        unit="Hydrostatic stress, positive in tension; a constant stress has no gradient, so the term is inert."
                        value={hydrostaticStress}
                        allowSpatial={true}
                        callableArgs="x, t, T"
                        onChange={(value) => setHydrostaticStress(value as FestimCallableValue)}
                    />
                </React.Fragment>
            )}
            {kind === 'advection' && (
                <React.Fragment>
                    <NukeFormRow
                        label="Velocity source"
                        hint="An uploaded `fem.Function`, `callable(t)` returning one, or a static spatial expression interpolated on the model mesh."
                    >
                        <NukeSelect
                            ariaLabel="Drift velocity source"
                            value={velocityKind}
                            options={[
                                { value: 'callable-t', label: 'Time callable' },
                                { value: 'expression', label: 'Spatial expression' },
                                { value: 'fem-function', label: 'Uploaded function' }
                            ]}
                            onChange={(value) => {
                                if (value === 'fem-function' || value === 'callable-t' || value === 'expression') {
                                    setVelocityKind(value);
                                }
                            }}
                        />
                    </NukeFormRow>
                    {velocityKind === 'fem-function' ? (
                        <NukeFormRow
                            label="Velocity checkpoint"
                            hint="Project-relative `.h5`/`.bp` checkpoint; the stored name defaults to `velocity` and can be edited inline after adding."
                        >
                            <input
                                aria-label="Drift velocity checkpoint file"
                                className="theia-input festim-text-input"
                                type="text"
                                value={velocityFile}
                                onChange={(event) => setVelocityFile(event.target.value)}
                            />
                        </NukeFormRow>
                    ) : velocityKind === 'expression' ? (
                        <VelocityExpressionEditor
                            components={velocityComponents}
                            meshDimension={meshDimension}
                            idPrefix="Drift velocity expression"
                            onChange={setVelocityComponents}
                        />
                    ) : (
                        <NukeFormRow label="callable(t) body" hint="Exactly `callable(t)`; x-bearing callables are refused.">
                            <textarea
                                aria-label="Drift velocity callable"
                                className="theia-input festim-mono-input"
                                rows={2}
                                value={velocityExpr}
                                onChange={(event) => setVelocityExpr(event.target.value)}
                            />
                        </NukeFormRow>
                    )}
                    <NukeFormRow label="Velocity magnitude |v| (m/s)" hint="For the cell Peclet `Pe = |v|h/D` refinement advisory.">
                        <input
                            aria-label="Drift velocity magnitude"
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="decimal"
                            value={velocityMagnitude}
                            onChange={(event) => setVelocityMagnitude(event.target.value)}
                        />
                    </NukeFormRow>
                </React.Fragment>
            )}
            <NukeFormRow
                label="Outflow outlet"
                hint="Also add an `OutflowBC` on the first surface subdomain so the outlet carries the species out."
            >
                <NukeCheckbox ariaLabel="Add OutflowBC outlet" checked={outflow} onChange={setOutflow}>
                    Add OutflowBC
                </NukeCheckbox>
            </NukeFormRow>
        </NukeDialog>
    );
}

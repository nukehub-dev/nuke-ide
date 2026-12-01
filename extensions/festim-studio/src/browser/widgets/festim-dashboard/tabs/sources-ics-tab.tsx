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
 * Sources & ICs tab.
 *
 * Edits particle and heat sources plus initial concentrations and
 * temperatures. Particle sources pick a constant, an implantation Gaussian
 * (`phi`, `Rp`, `sigma` emitted as `phi/(sigma sqrt(2 pi)) *
 * exp(-((x - Rp)/sigma)^2 / 2)` with `ufl`), a spatial expression, or a
 * species-dependent value. Heat sources reject temperature-dependent values.
 * Initial conditions accept constants, spatial expressions, and
 * species-dependent values; the `t` argument is rejected there.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeEmptyState, NukeFormRow, NukePanel, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState } from '../../../../common/festim-state-schema';
import { FestimGuide } from './festim-guide';
import {
    expressionReferencesTemperature,
    nextId,
    parseNumberInput,
    type FestimInitialConditionExt,
    type FestimSourceExt
} from './festim-permeation-state';
import type { FestimCallableValue, FestimCheckpointImport } from '../../../../common/festim-state-schema';
import { ValueEditor } from './value-editor';
import { UnitAwareNumberField } from './units-field';
import { CheckpointEditor } from './checkpoint-editor';

export interface SourcesIcsTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
    /** Open the OpenMC-to-source handoff dialog. */
    onOpenMcHandoff?: () => void;
    /** Optional native picker for a checkpoint file. */
    onBrowseCheckpoint?: () => Promise<string | undefined>;
}

type ParticleValueKind = 'constant' | 'implantation' | 'expression' | 'speciesDependent' | 'checkpoint';

function particleValueKindOf(source: FestimSourceExt): ParticleValueKind {
    if (source.checkpoint !== undefined) {
        return 'checkpoint';
    }
    if (source.implantation !== undefined) {
        return 'implantation';
    }
    if (source.speciesDependentValue !== undefined && Object.keys(source.speciesDependentValue).length > 0) {
        return 'speciesDependent';
    }
    if (source.value !== undefined && typeof source.value === 'object') {
        return 'expression';
    }
    return 'constant';
}

export function SourcesIcsTab(props: SourcesIcsTabProps): React.ReactElement {
    const state = props.state;

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        mutator(next);
        props.onChange(next);
    };

    const volumeOptions = state.subdomains
        .filter((entry) => entry.kind === 'volume')
        .map((entry) => ({ value: String(entry.id), label: `Volume ${entry.id}` }));
    const speciesOptions = state.species.map((entry) => ({ value: String(entry.id), label: entry.name }));
    const speciesNameOf = (speciesId: number | undefined): string | undefined =>
        speciesId !== undefined ? state.species.find((entry) => entry.id === speciesId)?.name : undefined;
    const defaultCheckpoint = (name: string | undefined): FestimCheckpointImport => ({
        filename: '',
        name,
        timestamp: 0,
        backend: 'adios2',
        meshId: state.mesh[0]?.id
    });

    const addSource = (kind: 'particle' | 'heat'): void => {
        commit((next) => {
            const id = nextId(next.sources);
            next.sources.push({
                id,
                kind,
                volumeId: next.subdomains.find((entry) => entry.kind === 'volume')?.id,
                value: 0,
                speciesId: kind === 'particle' ? next.species[0]?.id : undefined
            });
        });
    };

    const updateSource = (id: number, updates: Partial<FestimSourceExt>): void => {
        commit((next) => {
            const source = next.sources.find((candidate) => candidate.id === id);
            if (source !== undefined) {
                Object.assign(source, updates);
            }
        });
    };

    const removeSource = (id: number): void => {
        commit((next) => {
            next.sources = next.sources.filter((candidate) => candidate.id !== id);
        });
    };

    const addInitialCondition = (kind: 'concentration' | 'temperature'): void => {
        commit((next) => {
            const id = nextId(next.initialConditions);
            next.initialConditions.push({
                id,
                kind,
                volumeId: next.subdomains.find((entry) => entry.kind === 'volume')?.id,
                value: 0,
                speciesId: kind === 'concentration' ? next.species[0]?.id : undefined
            });
        });
    };

    const updateInitialCondition = (id: number, updates: Partial<FestimInitialConditionExt>): void => {
        commit((next) => {
            const entry = next.initialConditions.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                Object.assign(entry, updates);
            }
        });
    };

    const removeInitialCondition = (id: number): void => {
        commit((next) => {
            next.initialConditions = next.initialConditions.filter((candidate) => candidate.id !== id);
        });
    };

    return (
        <div className="festim-tab-pane">
            <FestimGuide
                icon="festim-source"
                title="How to add sources and initial conditions"
                steps={[
                    'Add a particle source for volumetric implantation or generation, or a heat source for thermal loading.',
                    'Pick the volume and species each source feeds; use the implantation shape for a Gaussian range.',
                    'Add an initial concentration or temperature only when the case starts non-zero.',
                    'Initial temperature accepts x-only expressions; time-dependent initial states are rejected.'
                ]}
            >
                Sources drive the transport equation; initial conditions set the starting field. Both are optional when the case starts at
                zero with no volumetric source.
            </FestimGuide>
            {props.onOpenMcHandoff !== undefined && (
                <div className="festim-inline-controls festim-handoff-entry">
                    <Tooltip
                        content="Import OpenMC tally results as uniform-per-volume sources, or plan a checkpoint temperature, after a preview."
                        position="bottom"
                    >
                        <button type="button" className="theia-button secondary festim-action-button" onClick={props.onOpenMcHandoff}>
                            <i className="codicon codicon-cloud-download" aria-hidden="true" />
                            <span className="festim-action-label">From OpenMC</span>
                        </button>
                    </Tooltip>
                </div>
            )}
            <NukePanel title="Particle sources">
                {state.sources.filter((entry) => entry.kind === 'particle').length === 0 && (
                    <NukeEmptyState
                        icon="festim-source"
                        title="No particle source"
                        message="Add a constant, implantation, expression, or species-dependent source (particles/m^3/s)."
                    />
                )}
                {state.sources
                    .filter((entry) => entry.kind === 'particle')
                    .map((source) => {
                        const valueKind = particleValueKindOf(source);
                        return (
                            <div className="festim-path-anchor" key={source.id} data-festim-path={`sources.${source.id}`}>
                                <NukeSection title={`Source ${source.id}`} icon="festim-source">
                                    <div className="festim-card-header">
                                        <span className="festim-card-title">Particle source</span>
                                        <Tooltip content={`Remove source ${source.id}.`} position="bottom">
                                            <button
                                                type="button"
                                                className="theia-button secondary festim-icon-button"
                                                aria-label={`Remove source ${source.id}`}
                                                onClick={() => removeSource(source.id)}
                                            >
                                                <i className="codicon codicon-trashcan" aria-hidden="true" />
                                            </button>
                                        </Tooltip>
                                    </div>
                                    <NukeFormRow label="Volume" hint="Volume subdomain the source fills.">
                                        <NukeSelect
                                            ariaLabel={`Volume for source ${source.id}`}
                                            value={source.volumeId !== undefined ? String(source.volumeId) : ''}
                                            options={[{ value: '', label: 'Select volume...' }, ...volumeOptions]}
                                            onChange={(value) =>
                                                updateSource(source.id, { volumeId: value === '' ? undefined : Number(value) })
                                            }
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow label="Species" hint="Species this source feeds.">
                                        <NukeSelect
                                            ariaLabel={`Species for source ${source.id}`}
                                            value={source.speciesId !== undefined ? String(source.speciesId) : ''}
                                            options={[{ value: '', label: 'Select species...' }, ...speciesOptions]}
                                            onChange={(value) =>
                                                updateSource(source.id, { speciesId: value === '' ? undefined : Number(value) })
                                            }
                                        />
                                    </NukeFormRow>
                                    <NukeFormRow
                                        label="Value shape"
                                        hint="Constant, implantation Gaussian, spatial expression, or species-dependent."
                                    >
                                        <NukeSelect
                                            ariaLabel={`Value shape for source ${source.id}`}
                                            value={valueKind}
                                            options={[
                                                { value: 'constant', label: 'Constant' },
                                                { value: 'implantation', label: 'Implantation Gaussian' },
                                                { value: 'expression', label: 'Spatial expression (ufl)' },
                                                { value: 'speciesDependent', label: 'Species-dependent' },
                                                { value: 'checkpoint', label: 'Checkpoint import (read_function_from_file)' }
                                            ]}
                                            onChange={(value) => {
                                                const kind = value as ParticleValueKind;
                                                if (kind === 'checkpoint') {
                                                    updateSource(source.id, {
                                                        checkpoint: source.checkpoint ?? defaultCheckpoint(speciesNameOf(source.speciesId))
                                                    });
                                                } else if (kind === 'implantation') {
                                                    updateSource(source.id, {
                                                        checkpoint: undefined,
                                                        implantation: source.implantation ?? { phi: 1e20, rP: 5e-4, sigma: 1e-4 }
                                                    });
                                                } else if (kind === 'constant') {
                                                    updateSource(source.id, {
                                                        checkpoint: undefined,
                                                        implantation: undefined,
                                                        value: typeof source.value === 'number' ? source.value : 0
                                                    });
                                                } else if (kind === 'expression') {
                                                    updateSource(source.id, {
                                                        checkpoint: undefined,
                                                        implantation: undefined,
                                                        value:
                                                            source.value !== undefined && typeof source.value === 'object'
                                                                ? source.value
                                                                : { kind: 'callable', expr: '1e20', args: ['x'] }
                                                    });
                                                } else {
                                                    updateSource(source.id, { checkpoint: undefined, implantation: undefined });
                                                }
                                            }}
                                        />
                                    </NukeFormRow>
                                    {valueKind === 'constant' && (
                                        <UnitAwareNumberField
                                            label="Value"
                                            ariaLabel={`Source ${source.id} value`}
                                            quantity="sourceDensity"
                                            displayUnits={state.displayUnits}
                                            value={typeof source.value === 'number' ? source.value : undefined}
                                            hint="Constant volumetric source."
                                            onChange={(value) => updateSource(source.id, { value })}
                                        />
                                    )}
                                    {valueKind === 'implantation' && (
                                        <React.Fragment>
                                            <UnitAwareNumberField
                                                label="Fluence phi"
                                                ariaLabel={`Source ${source.id} phi`}
                                                quantity="flux"
                                                displayUnits={state.displayUnits}
                                                value={source.implantation?.phi}
                                                hint="Gaussian source: phi/(sigma sqrt(2 pi)) exp(-((x - Rp)/sigma)^2 / 2), emitted with ufl."
                                                onChange={(value) =>
                                                    updateSource(source.id, {
                                                        implantation: {
                                                            ...(source.implantation ?? { rP: 5e-4, sigma: 1e-4 }),
                                                            phi: value
                                                        }
                                                    })
                                                }
                                            />
                                            <UnitAwareNumberField
                                                label="Range Rp"
                                                ariaLabel={`Source ${source.id} Rp`}
                                                quantity="length"
                                                displayUnits={state.displayUnits}
                                                value={source.implantation?.rP}
                                                hint="Gaussian centre (projected range); stored in metres."
                                                onChange={(value) =>
                                                    updateSource(source.id, {
                                                        implantation: {
                                                            ...(source.implantation ?? { phi: 1e20, sigma: 1e-4 }),
                                                            rP: value
                                                        }
                                                    })
                                                }
                                            />
                                            <UnitAwareNumberField
                                                label="Sigma sigma"
                                                ariaLabel={`Source ${source.id} sigma`}
                                                quantity="length"
                                                displayUnits={state.displayUnits}
                                                value={source.implantation?.sigma}
                                                hint="Gaussian width; must be positive and is stored in metres."
                                                onChange={(value) =>
                                                    updateSource(source.id, {
                                                        implantation: {
                                                            ...(source.implantation ?? { phi: 1e20, rP: 5e-4 }),
                                                            sigma: value
                                                        }
                                                    })
                                                }
                                            />
                                            {source.implantation !== undefined && source.implantation.sigma <= 0 && (
                                                <p className="festim-error">Sigma must be positive.</p>
                                            )}
                                        </React.Fragment>
                                    )}
                                    {valueKind === 'expression' && (
                                        <NukeFormRow
                                            label="Expression (ufl)"
                                            hint="Spatial expression over x, t, T. Use ufl operators; numpy callables are rejected."
                                        >
                                            <textarea
                                                aria-label={`Source ${source.id} expression`}
                                                className="theia-input festim-mono-input"
                                                rows={3}
                                                placeholder="1e20 * ufl.exp(-x[0] / 1e-3)"
                                                value={
                                                    source.value !== undefined && typeof source.value === 'object' ? source.value.expr : ''
                                                }
                                                onChange={(event) =>
                                                    updateSource(source.id, {
                                                        value: { kind: 'callable', expr: event.target.value, args: ['x', 't', 'T'] }
                                                    })
                                                }
                                            />
                                        </NukeFormRow>
                                    )}
                                    {valueKind === 'speciesDependent' && (
                                        <SpeciesDependentValueEditor
                                            label={`Species-dependent value for source ${source.id}`}
                                            speciesOptions={speciesOptions}
                                            mapping={source.speciesDependentValue ?? {}}
                                            onChange={(mapping) => updateSource(source.id, { speciesDependentValue: mapping })}
                                        />
                                    )}
                                    {valueKind === 'checkpoint' && source.checkpoint !== undefined && (
                                        <CheckpointEditor
                                            label={`Source ${source.id} checkpoint`}
                                            checkpoint={source.checkpoint}
                                            meshes={state.mesh}
                                            defaultName={speciesNameOf(source.speciesId)}
                                            onChange={(checkpoint) => updateSource(source.id, { checkpoint })}
                                            onClear={() => updateSource(source.id, { checkpoint: undefined })}
                                            onBrowse={props.onBrowseCheckpoint}
                                        />
                                    )}
                                    {valueKind === 'checkpoint' &&
                                        source.checkpoint !== undefined &&
                                        (source.value !== undefined ||
                                            source.implantation !== undefined ||
                                            (source.speciesDependentValue !== undefined &&
                                                Object.keys(source.speciesDependentValue).length > 0)) && (
                                            <p className="festim-warning">
                                                The checkpoint value takes precedence; the stored constant/expression/implantation/species
                                                mapping is ignored by codegen.
                                            </p>
                                        )}
                                </NukeSection>
                            </div>
                        );
                    })}
                <div className="festim-inline-controls">
                    <Tooltip content="Add a particle source." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={() => addSource('particle')}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add particle source</span>
                        </button>
                    </Tooltip>
                </div>
            </NukePanel>

            <NukePanel title="Heat sources">
                {state.sources.filter((entry) => entry.kind === 'heat').length === 0 && (
                    <NukeEmptyState
                        icon="festim-heat"
                        title="No heat source"
                        message="Add a volumetric heat source (W/m^3). Temperature-dependent values are rejected."
                    />
                )}
                {state.sources
                    .filter((entry) => entry.kind === 'heat')
                    .map((source) => {
                        const temperatureError =
                            source.value !== undefined &&
                            typeof source.value === 'object' &&
                            expressionReferencesTemperature(source.value.expr)
                                ? 'Heat sources reject temperature-dependent values; remove the T reference.'
                                : undefined;
                        return (
                            <div className="festim-path-anchor" key={source.id} data-festim-path={`sources.${source.id}`}>
                                <NukeSection title={`Heat source ${source.id}`} icon="festim-heat">
                                    <div className="festim-card-header">
                                        <span className="festim-card-title">Heat source</span>
                                        <Tooltip content={`Remove heat source ${source.id}.`} position="bottom">
                                            <button
                                                type="button"
                                                className="theia-button secondary festim-icon-button"
                                                aria-label={`Remove heat source ${source.id}`}
                                                onClick={() => removeSource(source.id)}
                                            >
                                                <i className="codicon codicon-trashcan" aria-hidden="true" />
                                            </button>
                                        </Tooltip>
                                    </div>
                                    <NukeFormRow label="Volume" hint="Volume subdomain the source fills.">
                                        <NukeSelect
                                            ariaLabel={`Volume for heat source ${source.id}`}
                                            value={source.volumeId !== undefined ? String(source.volumeId) : ''}
                                            options={[{ value: '', label: 'Select volume...' }, ...volumeOptions]}
                                            onChange={(value) =>
                                                updateSource(source.id, { volumeId: value === '' ? undefined : Number(value) })
                                            }
                                        />
                                    </NukeFormRow>
                                    <ValueEditor
                                        label="Heat value"
                                        ariaLabel="Heat value (W/m^3)"
                                        quantity="heatSourceDensity"
                                        displayUnits={state.displayUnits}
                                        unit="Constant, spatial expression over x and t, or a checkpoint import. T references are rejected."
                                        value={source.value ?? 0}
                                        onChange={(value) => updateSource(source.id, { value })}
                                        allowSpatial
                                        allowCheckpoint
                                        checkpoint={source.checkpoint}
                                        onCheckpointChange={(checkpoint, value) =>
                                            updateSource(source.id, value === undefined ? { checkpoint } : { checkpoint, value })
                                        }
                                        meshes={state.mesh}
                                        checkpointDefaultName="f"
                                        onBrowseCheckpoint={props.onBrowseCheckpoint}
                                        callableArgs="x, t"
                                    />
                                    {temperatureError !== undefined && <p className="festim-error">{temperatureError}</p>}
                                </NukeSection>
                            </div>
                        );
                    })}
                <div className="festim-inline-controls">
                    <Tooltip content="Add a heat source." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={() => addSource('heat')}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add heat source</span>
                        </button>
                    </Tooltip>
                </div>
            </NukePanel>

            <NukePanel title="Initial conditions">
                {state.initialConditions.length === 0 && (
                    <NukeEmptyState
                        icon="clock"
                        title="No initial condition"
                        message="Add an initial concentration (atoms/m^3) or temperature (K). Default is zero."
                        hint="Initial temperature accepts x-only callables; t in the argument is rejected."
                    />
                )}
                {state.initialConditions.map((condition) => {
                    const valueKind =
                        condition.checkpoint !== undefined
                            ? 'checkpoint'
                            : condition.speciesDependentValue !== undefined && Object.keys(condition.speciesDependentValue).length > 0
                              ? 'speciesDependent'
                              : condition.value !== undefined && typeof condition.value === 'object'
                                ? 'expression'
                                : 'constant';
                    return (
                        <div className="festim-path-anchor" key={condition.id} data-festim-path={`initialConditions.${condition.id}`}>
                            <NukeSection title={`IC ${condition.id}`} icon="clock">
                                <div className="festim-card-header">
                                    <span className="festim-card-title">{condition.kind}</span>
                                    <Tooltip content={`Remove initial condition ${condition.id}.`} position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-icon-button"
                                            aria-label={`Remove initial condition ${condition.id}`}
                                            onClick={() => removeInitialCondition(condition.id)}
                                        >
                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        </button>
                                    </Tooltip>
                                </div>
                                <NukeFormRow label="Kind" hint="Concentration or temperature.">
                                    <NukeSelect
                                        ariaLabel={`IC kind ${condition.id}`}
                                        value={condition.kind}
                                        options={[
                                            { value: 'concentration', label: 'Concentration (atoms/m^3)' },
                                            { value: 'temperature', label: 'Temperature (K)' }
                                        ]}
                                        onChange={(value) =>
                                            updateInitialCondition(condition.id, { kind: value as FestimInitialConditionExt['kind'] })
                                        }
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Volume" hint="Volume this condition initializes.">
                                    <NukeSelect
                                        ariaLabel={`Volume for IC ${condition.id}`}
                                        value={condition.volumeId !== undefined ? String(condition.volumeId) : ''}
                                        options={[{ value: '', label: 'Select volume...' }, ...volumeOptions]}
                                        onChange={(value) =>
                                            updateInitialCondition(condition.id, { volumeId: value === '' ? undefined : Number(value) })
                                        }
                                    />
                                </NukeFormRow>
                                {condition.kind === 'concentration' && (
                                    <NukeFormRow label="Species" hint="Species this condition initializes.">
                                        <NukeSelect
                                            ariaLabel={`Species for IC ${condition.id}`}
                                            value={condition.speciesId !== undefined ? String(condition.speciesId) : ''}
                                            options={[{ value: '', label: 'Select species...' }, ...speciesOptions]}
                                            onChange={(value) =>
                                                updateInitialCondition(condition.id, {
                                                    speciesId: value === '' ? undefined : Number(value)
                                                })
                                            }
                                        />
                                    </NukeFormRow>
                                )}
                                <NukeFormRow
                                    label="Value source"
                                    hint="One source is active: constant, spatial expression, species-dependent (concentration), or checkpoint."
                                >
                                    <NukeSelect
                                        ariaLabel={`Value shape for IC ${condition.id}`}
                                        value={valueKind}
                                        options={[
                                            { value: 'constant', label: 'Constant' },
                                            { value: 'expression', label: 'Spatial expression (ufl)' },
                                            ...(condition.kind === 'concentration'
                                                ? [{ value: 'speciesDependent', label: 'Species-dependent' }]
                                                : []),
                                            { value: 'checkpoint', label: 'Checkpoint import (read_function_from_file)' }
                                        ]}
                                        onChange={(value) => {
                                            if (value === 'checkpoint') {
                                                updateInitialCondition(condition.id, {
                                                    checkpoint:
                                                        condition.checkpoint ??
                                                        defaultCheckpoint(
                                                            condition.kind === 'temperature' ? 'f' : speciesNameOf(condition.speciesId)
                                                        )
                                                });
                                            } else if (value === 'expression') {
                                                updateInitialCondition(condition.id, {
                                                    checkpoint: undefined,
                                                    value:
                                                        condition.value !== undefined && typeof condition.value === 'object'
                                                            ? condition.value
                                                            : { kind: 'callable', expr: '1e20', args: ['x'] }
                                                });
                                            } else if (value === 'constant') {
                                                updateInitialCondition(condition.id, {
                                                    checkpoint: undefined,
                                                    value: typeof condition.value === 'number' ? condition.value : 0
                                                });
                                            } else {
                                                updateInitialCondition(condition.id, { checkpoint: undefined });
                                            }
                                        }}
                                    />
                                </NukeFormRow>
                                {valueKind === 'constant' && (
                                    <UnitAwareNumberField
                                        label="Value"
                                        ariaLabel={`IC ${condition.id} value`}
                                        quantity={condition.kind === 'temperature' ? 'temperature' : 'concentration'}
                                        displayUnits={state.displayUnits}
                                        value={typeof condition.value === 'number' ? condition.value : undefined}
                                        hint="Constant initial value."
                                        onChange={(value) => updateInitialCondition(condition.id, { value })}
                                    />
                                )}
                                {valueKind === 'expression' && (
                                    <NukeFormRow
                                        label="Expression (ufl)"
                                        hint={
                                            condition.kind === 'temperature'
                                                ? 'Callable over x only; t in the argument is rejected.'
                                                : 'Callable over x or T only; t in the argument is rejected.'
                                        }
                                    >
                                        <textarea
                                            aria-label={`IC ${condition.id} expression`}
                                            className="theia-input festim-mono-input"
                                            rows={3}
                                            placeholder="1e20 * (1 - x[0] / 0.001)"
                                            value={
                                                condition.value !== undefined && typeof condition.value === 'object'
                                                    ? condition.value.expr
                                                    : ''
                                            }
                                            onChange={(event) =>
                                                updateInitialCondition(condition.id, {
                                                    value: { kind: 'callable', expr: event.target.value, args: ['x'] }
                                                })
                                            }
                                        />
                                    </NukeFormRow>
                                )}
                                {valueKind === 'speciesDependent' && (
                                    <SpeciesDependentValueEditor
                                        label={`Species-dependent value for IC ${condition.id}`}
                                        speciesOptions={speciesOptions}
                                        mapping={condition.speciesDependentValue ?? {}}
                                        onChange={(mapping) => updateInitialCondition(condition.id, { speciesDependentValue: mapping })}
                                    />
                                )}
                                {valueKind === 'checkpoint' && condition.checkpoint !== undefined && (
                                    <CheckpointEditor
                                        label={`IC ${condition.id} checkpoint`}
                                        checkpoint={condition.checkpoint}
                                        meshes={state.mesh}
                                        defaultName={condition.kind === 'temperature' ? 'f' : speciesNameOf(condition.speciesId)}
                                        onChange={(checkpoint) => updateInitialCondition(condition.id, { checkpoint })}
                                        onClear={() => updateInitialCondition(condition.id, { checkpoint: undefined })}
                                        onBrowse={props.onBrowseCheckpoint}
                                    />
                                )}
                                {valueKind === 'checkpoint' &&
                                    condition.checkpoint !== undefined &&
                                    (condition.value !== undefined ||
                                        (condition.speciesDependentValue !== undefined &&
                                            Object.keys(condition.speciesDependentValue).length > 0)) && (
                                        <p className="festim-warning">
                                            The checkpoint value takes precedence; keep exactly one value source. The stored
                                            value/expression is ignored by codegen.
                                        </p>
                                    )}
                            </NukeSection>
                        </div>
                    );
                })}
                <div className="festim-inline-controls">
                    <Tooltip content="Add an initial concentration (atoms/m^3)." position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary festim-action-button"
                            onClick={() => addInitialCondition('concentration')}
                        >
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add concentration IC</span>
                        </button>
                    </Tooltip>
                    <Tooltip content="Add an initial temperature (x-only)." position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary festim-action-button"
                            onClick={() => addInitialCondition('temperature')}
                        >
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add temperature IC</span>
                        </button>
                    </Tooltip>
                </div>
            </NukePanel>
        </div>
    );
}

function SpeciesDependentValueEditor(props: {
    label: string;
    speciesOptions: Array<{ value: string; label: string }>;
    mapping: Record<string, number | FestimCallableValue>;
    onChange: (mapping: Record<string, number | FestimCallableValue>) => void;
}): React.ReactElement {
    const [speciesId, setSpeciesId] = React.useState('');
    const [value, setValue] = React.useState('');
    const entries = Object.entries(props.mapping);
    return (
        <div className="festim-card">
            <p className="festim-hint">A separately-valued contribution per species (species_dependent_value).</p>
            {entries.map(([key, entryValue]) => (
                <div className="festim-inline-controls" key={key}>
                    <span className="festim-placeholder-value">{key}</span>
                    <span className="festim-placeholder-value">{typeof entryValue === 'number' ? entryValue : entryValue.expr}</span>
                    <Tooltip content={`Remove value for ${key}.`} position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary festim-icon-button"
                            aria-label={`Remove value for ${key}`}
                            onClick={() => {
                                const next = { ...props.mapping };
                                delete next[key];
                                props.onChange(next);
                            }}
                        >
                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                        </button>
                    </Tooltip>
                </div>
            ))}
            <NukeFormRow label={props.label} hint="Pick a species and its contribution.">
                <div className="festim-inline-controls">
                    <NukeSelect
                        ariaLabel={`${props.label} species`}
                        value={speciesId}
                        options={[{ value: '', label: 'Select species...' }, ...props.speciesOptions]}
                        onChange={setSpeciesId}
                    />
                    <input
                        aria-label={`${props.label} value`}
                        className="theia-input festim-number-input"
                        type="text"
                        inputMode="decimal"
                        value={value}
                        placeholder="value"
                        onChange={(event) => setValue(event.target.value)}
                    />
                </div>
            </NukeFormRow>
            <p className="festim-hint">
                Species-dependent maps have no single numeric unit: values stay in SI/canonical units with no display conversion.
            </p>
            <Tooltip content="Add a species-dependent value." position="bottom">
                <button
                    type="button"
                    className="theia-button secondary festim-action-button"
                    onClick={() => {
                        if (speciesId === '' || value.trim().length === 0) {
                            return;
                        }
                        const parsed = parseNumberInput(value);
                        if (!Number.isFinite(parsed)) {
                            return;
                        }
                        const key = props.speciesOptions.find((option) => option.value === speciesId)?.label ?? speciesId;
                        props.onChange({ ...props.mapping, [key]: parsed });
                        setSpeciesId('');
                        setValue('');
                    }}
                >
                    <i className="codicon codicon-add" aria-hidden="true" />
                    <span className="festim-action-label">Add value</span>
                </button>
            </Tooltip>
        </div>
    );
}

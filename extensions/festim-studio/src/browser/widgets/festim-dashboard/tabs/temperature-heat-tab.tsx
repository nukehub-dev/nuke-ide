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
 * Temperature & Heat tab.
 *
 * Analytic temperature presets (`constant`, `xt`, conditional step with a
 * `ufl` note), a standalone heat problem (hard-coded degree-1 — read-only),
 * the steady handoff (same mesh, `heat.u`; mismatched meshes are refused
 * with the `read_function_from_file` pointer), the coupled transient problem
 * (both transient, equal final time, `dt = min(...)`, matching `heat.u`
 * share vs `nmm_interpolate` for non-matching meshes), and the
 * discontinuous/change-of-variable refusal. Codegen emits `heat_model.py`
 * and `coupled_model.py` alongside `model.py`.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeCheckbox, NukeEmptyState, NukeFormRow, NukePanel, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimCheckpointImport, FestimState } from '../../../../common/festim-state-schema';
import { asNumberValue, nextId, type FestimHeatProblemExt } from './festim-permeation-state';
import { CheckpointEditor } from './checkpoint-editor';
import { UnitAwareNumberField } from './units-field';

export interface TemperatureHeatTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
    /** Optional native picker for a checkpoint file. */
    onBrowseCheckpoint?: () => Promise<string | undefined>;
}

type TemperaturePreset = 'constant' | 'xt' | 'conditional' | 'checkpoint';

function presetOf(kind: string | undefined): TemperaturePreset {
    if (kind === 'xt') {
        return 'xt';
    }
    if (kind === 'conditional') {
        return 'conditional';
    }
    if (kind === 'checkpoint') {
        return 'checkpoint';
    }
    return 'constant';
}

export function TemperatureHeatTab(props: TemperatureHeatTabProps): React.ReactElement {
    const state = props.state;
    const [heatName, setHeatName] = React.useState('Heat');
    const [heatTransient, setHeatTransient] = React.useState(false);
    const [heatFinalTime, setHeatFinalTime] = React.useState<number | undefined>(undefined);
    const [coupledTransient, setCoupledTransient] = React.useState(true);
    const [nonMatching, setNonMatching] = React.useState(false);

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        mutator(next);
        props.onChange(next);
    };

    const temperature = state.temperature[0];
    const preset = presetOf(temperature?.kind);
    const heatProblem = state.heatProblem[0];
    const heatExt: FestimHeatProblemExt | undefined = heatProblem;
    const coupled = state.coupledProblem[0];
    const finalTimeMismatch =
        coupled !== undefined && heatExt?.finalTime !== undefined && state.settings.finalTime !== undefined
            ? heatExt.finalTime !== state.settings.finalTime
            : false;

    const setTemperatureConstant = (value: number): void => {
        commit((next) => {
            if (next.temperature.length === 0) {
                next.temperature.push({ id: nextId(next.temperature), kind: 'constant', value: 573 });
            }
            const entry = next.temperature[0];
            entry.kind = 'constant';
            entry.value = value;
        });
    };

    const setTemperaturePreset = (nextPreset: TemperaturePreset): void => {
        commit((next) => {
            if (next.temperature.length === 0) {
                next.temperature.push({ id: nextId(next.temperature), kind: 'constant', value: 573 });
            }
            const entry = next.temperature[0];
            entry.kind = nextPreset;
            if (nextPreset === 'checkpoint') {
                entry.file = entry.file ?? '';
                entry.checkpointName = entry.checkpointName ?? 'f';
                entry.checkpointTimestamp = entry.checkpointTimestamp ?? 0;
                entry.checkpointBackend = entry.checkpointBackend ?? 'adios2';
                entry.checkpointMeshId = entry.checkpointMeshId ?? next.mesh[0]?.id;
            } else if (nextPreset !== 'constant' && entry.expr === undefined) {
                entry.expr = nextPreset === 'xt' ? '573 + 100 * x[0]' : '573 if t < 100 else 773';
            }
        });
    };

    const updateTemperatureCheckpoint = (checkpoint: FestimCheckpointImport): void => {
        commit((next) => {
            if (next.temperature.length === 0) {
                next.temperature.push({ id: nextId(next.temperature), kind: 'checkpoint', file: checkpoint.filename });
            }
            const entry = next.temperature[0];
            entry.kind = 'checkpoint';
            entry.file = checkpoint.filename;
            entry.checkpointName = checkpoint.name;
            entry.checkpointTimestamp = checkpoint.timestamp;
            entry.checkpointBackend = checkpoint.backend;
            entry.checkpointFamily = checkpoint.family;
            entry.checkpointOrder = checkpoint.order;
            entry.checkpointMeshId = checkpoint.meshId;
            entry.checkpointSourceFormat = undefined;
        });
    };

    const clearTemperatureCheckpoint = (): void => {
        commit((next) => {
            const entry = next.temperature[0];
            if (entry === undefined) {
                return;
            }
            entry.kind = 'constant';
            entry.file = undefined;
            entry.checkpointName = undefined;
            entry.checkpointTimestamp = undefined;
            entry.checkpointBackend = undefined;
            entry.checkpointFamily = undefined;
            entry.checkpointOrder = undefined;
            entry.checkpointMeshId = undefined;
            entry.checkpointSourceFormat = undefined;
        });
    };

    const setTemperatureExpr = (expr: string): void => {
        commit((next) => {
            const entry = next.temperature[0];
            entry.expr = expr;
            if (entry.kind === 'constant') {
                entry.kind = 'expression';
            }
        });
    };

    const clearTemperature = (): void => {
        commit((next) => {
            next.temperature = [];
        });
    };

    const addHeatProblem = (): void => {
        commit((next) => {
            if (next.heatProblem.length > 0) {
                return;
            }
            const id = nextId(next.heatProblem);
            next.heatProblem.push({
                id,
                name: heatName,
                transient: heatTransient,
                finalTime: heatFinalTime,
                // Codegen reads the nested settings; seed them from the tab so
                // the first run already uses the authored transient/final time.
                settings: {
                    ...next.settings,
                    transient: heatTransient,
                    ...(heatFinalTime !== undefined ? { finalTime: heatFinalTime } : {})
                }
            });
        });
    };

    const updateHeatProblem = (updates: Partial<FestimHeatProblemExt>): void => {
        commit((next) => {
            const entry = next.heatProblem[0];
            if (entry !== undefined) {
                Object.assign(entry, updates);
                if (updates.transient !== undefined || updates.finalTime !== undefined) {
                    entry.settings = {
                        ...(entry.settings ?? next.settings),
                        transient: entry.transient ?? false,
                        ...(entry.finalTime !== undefined ? { finalTime: entry.finalTime } : {})
                    };
                }
            }
        });
    };

    const removeHeatProblem = (): void => {
        commit((next) => {
            next.heatProblem = [];
        });
    };

    const addCoupledProblem = (): void => {
        commit((next) => {
            if (next.coupledProblem.length > 0) {
                return;
            }
            const id = nextId(next.coupledProblem);
            next.coupledProblem.push({ id, name: 'Coupled', nonMatchingMeshes: nonMatching });
        });
    };

    const updateCoupled = (updates: { nonMatchingMeshes?: boolean }): void => {
        commit((next) => {
            const entry = next.coupledProblem[0];
            if (entry !== undefined && updates.nonMatchingMeshes !== undefined) {
                entry.nonMatchingMeshes = updates.nonMatchingMeshes;
            }
        });
    };

    const removeCoupledProblem = (): void => {
        commit((next) => {
            next.coupledProblem = [];
        });
    };

    const materialsMissingThermal = state.materials.filter((material) => asNumberValue(material.thermalConductivity) === undefined);

    return (
        <div className="festim-tab-pane">
            {/* Guide banner (OpenMC Tally Configuration pattern): pick one temperature route. */}
            <div className="festim-info-banner">
                <i className="codicon codicon-festim-temperature" aria-hidden="true" />
                <div>
                    <strong>Temperature & heat</strong>
                    <p>
                        Pick one route: analytic `T` for quick studies, a standalone heat problem for a solved field, or the coupled problem
                        for two-way feedback.
                    </p>
                    <ol>
                        <li>Set the analytic preset if the temperature is known.</li>
                        <li>Add a heat problem only when `T` must be solved (`thermal_conductivity` required).</li>
                        <li>Link the two with steady handoff or the coupled transient; `final_time` must match.</li>
                    </ol>
                </div>
            </div>
            <div
                className="festim-path-anchor"
                data-festim-path={temperature !== undefined ? `temperature.${temperature.id}` : 'temperature'}
            >
                <NukePanel title="Analytic temperature">
                    <NukeFormRow
                        label="Preset"
                        hint="Constant, x + t, or conditional step. Spatial forms use ufl; only t-only forms may use Python conditionals."
                    >
                        <NukeSelect
                            ariaLabel="Temperature preset"
                            value={preset}
                            options={[
                                { value: 'constant', label: 'Constant' },
                                { value: 'xt', label: 'Spatial + time (x + t)' },
                                { value: 'conditional', label: 'Conditional step (ufl)' },
                                { value: 'checkpoint', label: 'Checkpoint import (read_function_from_file)' }
                            ]}
                            onChange={(value) => setTemperaturePreset(value as TemperaturePreset)}
                        />
                    </NukeFormRow>
                    {preset === 'constant' && (
                        <UnitAwareNumberField
                            label="Temperature"
                            ariaLabel="Temperature constant"
                            quantity="temperature"
                            displayUnits={state.displayUnits}
                            value={temperature?.value}
                            placeholder="573"
                            hint="Constant analytic temperature for the hydrogen job."
                            onChange={setTemperatureConstant}
                        />
                    )}
                    {(preset === 'xt' || preset === 'conditional') && (
                        <NukeFormRow
                            label="Expression (ufl)"
                            hint={
                                preset === 'xt'
                                    ? 'Callable over x and t (for example `573 + 100 * x[0]`). Use ufl operators for spatial terms.'
                                    : 'Conditional step over t (for example `ufl.conditional(t < 100, 573, 773)`). t-only forms may use Python conditionals.'
                            }
                        >
                            <textarea
                                aria-label="Temperature expression"
                                className="theia-input festim-mono-input"
                                rows={3}
                                placeholder={preset === 'xt' ? '573 + 100 * x[0]' : 'ufl.conditional(t < 100, 573, 773)'}
                                value={temperature?.expr ?? ''}
                                onChange={(event) => setTemperatureExpr(event.target.value)}
                            />
                        </NukeFormRow>
                    )}
                    <p className="festim-hint">
                        Spatial expressions are emitted with `ufl` operators; Python `if` is only allowed in time-only values. The
                        checkpoint route reads a `checkpoint` export with `read_function_from_file` and interpolates onto the selected mesh.
                    </p>
                    {preset === 'checkpoint' && temperature !== undefined && (
                        <CheckpointEditor
                            label="Temperature checkpoint"
                            checkpoint={{
                                filename: temperature.file ?? '',
                                name: temperature.checkpointName ?? 'f',
                                timestamp: temperature.checkpointTimestamp ?? 0,
                                backend: temperature.checkpointBackend,
                                family: temperature.checkpointFamily,
                                order: temperature.checkpointOrder,
                                meshId: temperature.checkpointMeshId
                            }}
                            meshes={state.mesh}
                            defaultName="f"
                            sourceFormat={temperature.checkpointSourceFormat}
                            onChange={updateTemperatureCheckpoint}
                            onClear={clearTemperatureCheckpoint}
                            onBrowse={props.onBrowseCheckpoint}
                        />
                    )}
                    {temperature !== undefined && (
                        <Tooltip content="Clear the stored temperature." position="bottom">
                            <button type="button" className="theia-button secondary festim-action-button" onClick={clearTemperature}>
                                <i className="codicon codicon-trashcan" aria-hidden="true" />
                                <span className="festim-action-label">Clear temperature</span>
                            </button>
                        </Tooltip>
                    )}
                </NukePanel>
            </div>

            <div
                className="festim-path-anchor"
                data-festim-path={heatProblem !== undefined ? `heatProblem.${heatProblem.id}` : 'heatProblem'}
            >
                <NukePanel title="Standalone heat problem">
                    <p className="festim-hint">
                        The standalone `HeatTransferProblem` solves T on its own. Its element degree is hard-coded to 1 (degree-1,
                        read-only). Sources accept `HeatSource` only; boundary conditions accept `FixedTemperatureBC` / `HeatFluxBC` only;
                        materials need `thermal_conductivity` always, plus `density` / `heat_capacity` when transient.
                    </p>
                    {heatProblem === undefined ? (
                        <React.Fragment>
                            <NukeFormRow label="Name" hint="Human-readable name.">
                                <input
                                    aria-label="Heat problem name"
                                    className="theia-input festim-text-input"
                                    type="text"
                                    value={heatName}
                                    onChange={(event) => setHeatName(event.target.value)}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Transient" hint="Transient heat problems also need density and heat capacity.">
                                <Tooltip content="Toggle transient vs steady heat solve." position="bottom">
                                    <NukeCheckbox ariaLabel="Heat transient" checked={heatTransient} onChange={setHeatTransient}>
                                        Transient
                                    </NukeCheckbox>
                                </Tooltip>
                            </NukeFormRow>
                            <UnitAwareNumberField
                                label="Final time"
                                ariaLabel="Heat final time"
                                quantity="time"
                                displayUnits={state.displayUnits}
                                value={heatFinalTime}
                                placeholder="3600"
                                disabled={!heatTransient}
                                hint="Required when transient. Must match the hydrogen final time for the coupled problem."
                                onChange={setHeatFinalTime}
                            />
                            <Tooltip content="Add the standalone heat problem (emits heat_model.py)." position="bottom">
                                <button type="button" className="theia-button secondary festim-action-button" onClick={addHeatProblem}>
                                    <i className="codicon codicon-add" aria-hidden="true" />
                                    <span className="festim-action-label">Add heat problem</span>
                                </button>
                            </Tooltip>
                        </React.Fragment>
                    ) : (
                        <React.Fragment>
                            <NukeFormRow label="Transient" hint="Transient heat problems also need density and heat capacity.">
                                <Tooltip content="Toggle transient vs steady heat solve." position="bottom">
                                    <NukeCheckbox
                                        ariaLabel="Heat transient"
                                        checked={heatExt?.transient === true}
                                        onChange={(checked) => updateHeatProblem({ transient: checked })}
                                    >
                                        Transient
                                    </NukeCheckbox>
                                </Tooltip>
                            </NukeFormRow>
                            <UnitAwareNumberField
                                label="Final time"
                                ariaLabel="Heat final time"
                                quantity="time"
                                displayUnits={state.displayUnits}
                                value={heatExt?.finalTime}
                                placeholder="3600"
                                disabled={heatExt?.transient !== true}
                                hint="Must match the hydrogen final time for the coupled problem."
                                onChange={(value) => updateHeatProblem({ finalTime: value })}
                            />
                            {materialsMissingThermal.length > 0 && (
                                <p className="festim-warning">
                                    {materialsMissingThermal.length} material(s) lack `thermal_conductivity` (
                                    {materialsMissingThermal.map((material) => material.name).join(', ')}). The heat problem needs it
                                    always, plus density / heat capacity when transient. Fill the thermal triple in Materials.
                                </p>
                            )}
                            <Tooltip content="Remove the standalone heat problem." position="bottom">
                                <button type="button" className="theia-button secondary festim-action-button" onClick={removeHeatProblem}>
                                    <i className="codicon codicon-trashcan" aria-hidden="true" />
                                    <span className="festim-action-label">Remove heat problem</span>
                                </button>
                            </Tooltip>
                        </React.Fragment>
                    )}
                </NukePanel>
            </div>

            <NukePanel title="Steady handoff">
                <p className="festim-hint">
                    Steady handoff passes the heat solution `heat.u` to the hydrogen job on the same mesh object. A mismatched mesh is
                    refused: restart it instead with `read_function_from_file` (checkpoint `TemperatureExport`, name `f`) on the target
                    mesh.
                </p>
                {heatProblem !== undefined && (
                    <NukeEmptyState
                        icon="festim-heat"
                        title="Steady handoff ready"
                        message="The heat solution hands off to the hydrogen temperature on the same mesh when the heat problem is enabled."
                        hint="Non-matching meshes require the coupled transient path below (nmm_interpolate)."
                    />
                )}
            </NukePanel>

            <div
                className="festim-path-anchor"
                data-festim-path={coupled !== undefined ? `coupledProblem.${coupled.id}` : 'coupledProblem'}
            >
                <NukePanel title="Coupled transient (heat + hydrogen)">
                    <p className="festim-hint">
                        The coupled problem solves sequentially per step: heat runs, temperature crosses over, then hydrogen runs. Both
                        problems must be transient with equal final time; the timestep is `dt = min(dt_heat, dt_hydrogen)`. Matching meshes
                        share `heat.u`; non-matching meshes interpolate with `nmm_interpolate`. The discontinuous and change-of-variable
                        families are refused here.
                    </p>
                    {coupled === undefined ? (
                        <React.Fragment>
                            <NukeFormRow label="Both transient" hint="Required for the coupled problem.">
                                <Tooltip content="Both heat and hydrogen must be transient." position="bottom">
                                    <NukeCheckbox ariaLabel="Coupled transient" checked={coupledTransient} onChange={setCoupledTransient}>
                                        Both transient
                                    </NukeCheckbox>
                                </Tooltip>
                            </NukeFormRow>
                            <NukeFormRow label="Meshes" hint="Matching meshes share heat.u; non-matching interpolate per step.">
                                <NukeSelect
                                    ariaLabel="Coupled meshes"
                                    value={nonMatching ? 'non-matching' : 'matching'}
                                    options={[
                                        { value: 'matching', label: 'Matching meshes (shared heat.u)' },
                                        { value: 'non-matching', label: 'Non-matching meshes (nmm_interpolate)' }
                                    ]}
                                    onChange={(value) => setNonMatching(value === 'non-matching')}
                                />
                            </NukeFormRow>
                            <Tooltip content="Add the coupled transient problem (emits coupled_model.py)." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button"
                                    onClick={addCoupledProblem}
                                    disabled={!coupledTransient}
                                >
                                    <i className="codicon codicon-add" aria-hidden="true" />
                                    <span className="festim-action-label">Add coupled problem</span>
                                </button>
                            </Tooltip>
                        </React.Fragment>
                    ) : (
                        <React.Fragment>
                            <NukeFormRow label="Meshes" hint="Matching meshes share heat.u; non-matching interpolate per step.">
                                <NukeSelect
                                    ariaLabel="Coupled meshes"
                                    value={coupled.nonMatchingMeshes === true ? 'non-matching' : 'matching'}
                                    options={[
                                        { value: 'matching', label: 'Matching meshes (shared heat.u)' },
                                        { value: 'non-matching', label: 'Non-matching meshes (nmm_interpolate)' }
                                    ]}
                                    onChange={(value) => updateCoupled({ nonMatchingMeshes: value === 'non-matching' })}
                                />
                            </NukeFormRow>
                            {coupled.nonMatchingMeshes === true && (
                                <p className="festim-hint">
                                    Non-matching meshes interpolate the temperature per step with `nmm_interpolate`.
                                </p>
                            )}
                            {finalTimeMismatch && (
                                <p className="festim-error">
                                    Heat and hydrogen final times must be equal for the coupled problem (heat {heatExt?.finalTime}s vs
                                    hydrogen {state.settings.finalTime}s).
                                </p>
                            )}
                            <Tooltip content="Remove the coupled problem." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button"
                                    onClick={removeCoupledProblem}
                                >
                                    <i className="codicon codicon-trashcan" aria-hidden="true" />
                                    <span className="festim-action-label">Remove coupled problem</span>
                                </button>
                            </Tooltip>
                        </React.Fragment>
                    )}
                    <p className="festim-hint">
                        `HydrogenTransportProblemDiscontinuous` and `…DiscontinuousChangeVar` are not authored in the continuous editor;
                        their families stay an explained boundary.
                    </p>
                </NukePanel>
            </div>
        </div>
    );
}

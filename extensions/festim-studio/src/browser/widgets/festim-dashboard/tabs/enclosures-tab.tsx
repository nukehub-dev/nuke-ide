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
 * Enclosures tab.
 *
 * Authors gas enclosures (`Enclosure`) for the discontinuous problem family:
 * volume, gas species with initial pressures, `t`-callable temperature, the
 * `gas_constant` pick (`k_B_SI` per particle or `R` per mole), surfaces in
 * list form (implicit area 1.0) or dict form (explicit areas, required when
 * the mesh does not measure area fully), and the four openings (`Pump`,
 * `Reservoir`, `PrescribedFlowRate`, `EnclosureConnection` — all
 * `Value`-wrapped, positive = into the enclosure). Each gas pressure is a
 * single global DOF; boundary conditions coupled to it must enforce weakly
 * with a penalty (see Boundary Conditions). The panel is a probe banner only:
 * the run checks `dolfinx.__version__ >= 0.11` at solve time.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeEmptyState, NukeFormRow, NukePanel, NukeSection, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState, FestimTCallableValue } from '../../../../common/festim-state-schema';
import type { FestimDisplayUnits } from '../../../../common/units';
import { FestimGuide } from './festim-guide';
import { ProblemFamilyNotice } from './problem-family-notice';
import {
    asEnclosureExt,
    ENCLOSED_VALUE_REFUSED_HINT,
    ENCLOSURE_CONNECTION_MIRROR_HINT,
    ENCLOSURE_DOLFINX_HINT,
    GAS_CONSTANT_K_B_SI,
    GAS_CONSTANT_R,
    nextId,
    STEADY_DETERMINED_HINT,
    steadyDeterminedFinding,
    surfaceAreaFinding,
    validateEnclosure,
    WEAK_GAS_COUPLING_HINT,
    type FestimEnclosureExt,
    type FestimEnclosureOpeningExt,
    type FestimEnclosureOpeningKind
} from './festim-permeation-state';
import { ValueEditor } from './value-editor';
import { UnitAwareNumberField } from './units-field';

export interface EnclosuresTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
}

const OPENING_KIND_OPTIONS: ReadonlyArray<{ value: FestimEnclosureOpeningKind; label: string }> = [
    { value: 'pump', label: 'Pump' },
    { value: 'reservoir', label: 'Reservoir' },
    { value: 'prescribed-flow-rate', label: 'PrescribedFlowRate' },
    { value: 'enclosure-connection', label: 'EnclosureConnection' }
];

const GAS_CONSTANT_OPTIONS = [
    { value: 'k_B_SI', label: 'k_B_SI (per particle, J/K)' },
    { value: 'R', label: 'R (per mole, J/mol/K)' }
] as const;

export function EnclosuresTab(props: EnclosuresTabProps): React.ReactElement {
    const state = props.state;

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        if (!Array.isArray(next.enclosures)) {
            next.enclosures = [];
        }
        mutator(next);
        props.onChange(next);
    };

    const surfaceOptions = state.subdomains
        .filter((entry) => entry.kind === 'surface')
        .map((entry) => ({ value: String(entry.id), label: `Surface ${entry.id}` }));

    const addEnclosure = (): void => {
        commit((next) => {
            const id = nextId(next.enclosures);
            const entry: FestimEnclosureExt = {
                id,
                name: `Enclosure-${id}`,
                volume: 1e-3,
                species: [{ id: 1, name: 'H2', initialPressure: 0 }],
                temperature: 573,
                gasConstant: 'k_B_SI',
                surfacesForm: 'dict',
                surfaces: [],
                openings: []
            };
            next.enclosures.push(entry);
        });
    };

    const removeEnclosure = (id: number): void => {
        commit((next) => {
            next.enclosures = next.enclosures.filter((candidate) => candidate.id !== id);
        });
    };

    const updateEnclosure = (id: number, updates: Partial<FestimEnclosureExt>): void => {
        commit((next) => {
            const entry = next.enclosures.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                Object.assign(entry, updates);
            }
        });
    };

    return (
        <div className="festim-tab-pane">
            <ProblemFamilyNotice state={state} onChange={props.onChange} />
            <FestimGuide
                icon="globe"
                title="How to model a gas enclosure"
                steps={[
                    'Add the enclosure volume, gas species, and initial pressure.',
                    'Tag the surfaces that exchange gas, or provide explicit areas when the mesh does not measure them.',
                    'Add pumps, reservoirs, flow rates, or enclosure connections; positive flow means into the enclosure.',
                    'Couple a boundary condition to the gas species weakly, with a penalty.'
                ]}
            >
                An enclosure solves one pressure per gas species as a global unknown. It belongs to the discontinuous problem family and
                needs DOLFINx with real function spaces.
            </FestimGuide>
            <NukePanel title="Enclosures">
                <p className="festim-warning">{ENCLOSURE_DOLFINX_HINT}</p>
                <p className="festim-hint">
                    An enclosure solves each gas pressure as one global DOF: `dP/dt = k_B T/V (sum of surface inflows + opening inflows)`.
                    Openings carry `Value`-wrapped magnitudes (constant or `t`-only callable) with positive meaning into the enclosure.{' '}
                    {WEAK_GAS_COUPLING_HINT} {ENCLOSED_VALUE_REFUSED_HINT}
                </p>
                {state.enclosures.length === 0 && (
                    <NukeEmptyState
                        icon="globe"
                        title="No enclosure"
                        message="Add a gas enclosure with gas species, surfaces, and openings; boundary conditions can then couple to its live pressures."
                        hint="Enclosures belong to the discontinuous problem family with dolfinx >= 0.11."
                    ></NukeEmptyState>
                )}
                {state.enclosures.map((entry) => {
                    const enclosure = asEnclosureExt(entry);
                    const validationError = validateEnclosure(enclosure);
                    const steadyFinding = steadyDeterminedFinding(enclosure, state.settings.transient);
                    const areaFinding = surfaceAreaFinding(enclosure, state);
                    return (
                        <div className="festim-path-anchor" key={entry.id} data-festim-path={`enclosures.${entry.id}`}>
                            <NukeSection title={`Enclosure ${entry.id}`} icon="globe">
                                <div className="festim-card-header">
                                    <span className="festim-card-title">{enclosure.name ?? `Enclosure ${entry.id}`}</span>
                                    <Tooltip content={`Remove enclosure ${entry.id}.`} position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-icon-button"
                                            aria-label={`Remove enclosure ${entry.id}`}
                                            onClick={() => removeEnclosure(entry.id)}
                                        >
                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        </button>
                                    </Tooltip>
                                </div>
                                {validationError !== undefined && <p className="festim-error">{validationError}</p>}
                                {steadyFinding !== undefined && <p className="festim-error">{steadyFinding}</p>}
                                <NukeFormRow label="Name" hint="Human-readable enclosure name.">
                                    <input
                                        aria-label={`Enclosure ${entry.id} name`}
                                        className="theia-input festim-text-input"
                                        type="text"
                                        value={enclosure.name ?? ''}
                                        onChange={(event) => updateEnclosure(entry.id, { name: event.target.value })}
                                    />
                                </NukeFormRow>
                                <UnitAwareNumberField
                                    label="Volume"
                                    ariaLabel={`Enclosure ${entry.id} volume`}
                                    quantity="volume"
                                    displayUnits={state.displayUnits}
                                    value={enclosure.volume}
                                    hint="Gas volume; must be positive."
                                    onChange={(value) => updateEnclosure(entry.id, { volume: value })}
                                />
                                <NukeFormRow label="Gas constant" hint="Picks the per-species gas law.">
                                    <Tooltip
                                        content={`k_B_SI = ${GAS_CONSTANT_K_B_SI} J/K for atom counts; R = ${GAS_CONSTANT_R} J/mol/K for mole counts.`}
                                        position="bottom"
                                    >
                                        <NukeSelect
                                            ariaLabel={`Gas constant for enclosure ${entry.id}`}
                                            value={enclosure.gasConstant ?? 'k_B_SI'}
                                            options={GAS_CONSTANT_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                                            onChange={(value) => updateEnclosure(entry.id, { gasConstant: value as 'k_B_SI' | 'R' })}
                                        />
                                    </Tooltip>
                                </NukeFormRow>
                                <ValueEditor
                                    label="Temperature"
                                    ariaLabel="Temperature (K)"
                                    quantity="temperature"
                                    displayUnits={state.displayUnits}
                                    unit="Enclosure temperature; constant or t-only callable."
                                    value={enclosure.temperature ?? 573}
                                    onChange={(value) => updateEnclosure(entry.id, { temperature: value as number | FestimTCallableValue })}
                                    callableArgs="t"
                                />
                                <GasSpeciesEditor
                                    enclosureId={entry.id}
                                    species={enclosure.species ?? []}
                                    displayUnits={state.displayUnits}
                                    onChange={(species) => updateEnclosure(entry.id, { species })}
                                />
                                <EnclosureSurfacesEditor
                                    enclosureId={entry.id}
                                    form={enclosure.surfacesForm ?? 'dict'}
                                    surfaces={enclosure.surfaces ?? []}
                                    surfaceIds={enclosure.surfaceIds ?? []}
                                    surfaceOptions={surfaceOptions}
                                    displayUnits={state.displayUnits}
                                    onChange={(updates) => updateEnclosure(entry.id, updates)}
                                />
                                {areaFinding !== undefined && <p className="festim-warning">{areaFinding}</p>}
                                <EnclosureOpeningsEditor
                                    enclosureId={entry.id}
                                    openings={enclosure.openings ?? []}
                                    gasSpecies={enclosure.species ?? []}
                                    displayUnits={state.displayUnits}
                                    onChange={(openings) => updateEnclosure(entry.id, { openings })}
                                />
                                <p className="festim-hint">
                                    {STEADY_DETERMINED_HINT} Steadiness is read from Settings (`transient`); findings appear here, never as
                                    silent solver failures.
                                </p>
                            </NukeSection>
                        </div>
                    );
                })}
                <div className="festim-inline-controls">
                    <Tooltip content="Add a gas enclosure." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={addEnclosure}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add enclosure</span>
                        </button>
                    </Tooltip>
                </div>
            </NukePanel>
        </div>
    );
}

function GasSpeciesEditor(props: {
    enclosureId: number;
    species: FestimEnclosureExt['species'];
    displayUnits?: FestimDisplayUnits;
    onChange: (species: FestimEnclosureExt['species']) => void;
}): React.ReactElement {
    const species = props.species ?? [];
    const updateSpecies = (index: number, updates: { name?: string; initialPressure?: number }): void => {
        const nextSpecies = species.map((entry, candidate) => (candidate === index ? { ...entry, ...updates } : entry));
        props.onChange(nextSpecies);
    };
    const addSpecies = (): void => {
        props.onChange([...species, { id: nextId(species), name: `Gas-${species.length}`, initialPressure: 0 }]);
    };
    const removeSpecies = (index: number): void => {
        props.onChange(species.filter((_, candidate) => candidate !== index));
    };
    return (
        <React.Fragment>
            <div className="festim-card-header">
                <span className="festim-card-title">Gas species</span>
                <Tooltip content="Add a gas species to this enclosure." position="bottom">
                    <button type="button" className="theia-button secondary festim-action-button" onClick={addSpecies}>
                        <i className="codicon codicon-add" aria-hidden="true" />
                        <span className="festim-action-label">Add species</span>
                    </button>
                </Tooltip>
            </div>
            {species.length === 0 && <p className="festim-warning">An enclosure needs at least one gas species.</p>}
            {species.map((entry, index) => (
                <div className="festim-inline-controls" key={index}>
                    <NukeFormRow label="Name" hint="Referenced by name from pressure dispatch.">
                        <input
                            aria-label={`Enclosure ${props.enclosureId} gas species ${index} name`}
                            className="theia-input festim-text-input"
                            type="text"
                            value={entry.name}
                            onChange={(event) => updateSpecies(index, { name: event.target.value })}
                        />
                    </NukeFormRow>
                    <UnitAwareNumberField
                        label="Initial pressure"
                        ariaLabel={`Enclosure ${props.enclosureId} gas species ${index} initial pressure`}
                        quantity="pressure"
                        displayUnits={props.displayUnits}
                        value={entry.initialPressure}
                        hint="Initial gas pressure; stored in Pa."
                        onChange={(value) => updateSpecies(index, { initialPressure: value })}
                    />
                    <Tooltip content={`Remove gas species ${index + 1}.`} position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary festim-icon-button"
                            aria-label={`Remove gas species ${index + 1}`}
                            onClick={() => removeSpecies(index)}
                        >
                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                        </button>
                    </Tooltip>
                </div>
            ))}
        </React.Fragment>
    );
}

function EnclosureSurfacesEditor(props: {
    enclosureId: number;
    form: 'list' | 'dict';
    surfaces: FestimEnclosureExt['surfaces'];
    surfaceIds: number[];
    surfaceOptions: Array<{ value: string; label: string }>;
    displayUnits?: FestimDisplayUnits;
    onChange: (updates: Partial<FestimEnclosureExt>) => void;
}): React.ReactElement {
    const dictSurfaces = props.surfaces ?? [];
    const listIds = props.surfaceIds ?? [];

    const updateForm = (value: string): void => {
        if (value === 'list') {
            props.onChange({ surfacesForm: 'list', surfaceIds: dictSurfaces.map((entry) => entry.surfaceId) });
        } else {
            props.onChange({ surfacesForm: 'dict', surfaces: listIds.map((id) => ({ surfaceId: id, area: 1 })) });
        }
    };
    const updateDictSurface = (index: number, updates: { surfaceId?: number; area?: number }): void => {
        const nextSurfaces = dictSurfaces.map((entry, candidate) => (candidate === index ? { ...entry, ...updates } : entry));
        props.onChange({ surfaces: nextSurfaces });
    };
    const addSurface = (): void => {
        if (props.form === 'list') {
            const occupied = new Set(listIds);
            const next = props.surfaceOptions.map((option) => Number(option.value)).find((id) => !occupied.has(id));
            props.onChange({ surfaceIds: [...listIds, next ?? 0] });
        } else {
            const occupied = new Set(dictSurfaces.map((entry) => entry.surfaceId));
            const next = props.surfaceOptions.map((option) => Number(option.value)).find((id) => !occupied.has(id));
            props.onChange({ surfaces: [...dictSurfaces, { surfaceId: next ?? 0, area: 1 }] });
        }
    };
    const removeSurface = (index: number): void => {
        if (props.form === 'list') {
            props.onChange({ surfaceIds: listIds.filter((_, candidate) => candidate !== index) });
        } else {
            props.onChange({ surfaces: dictSurfaces.filter((_, candidate) => candidate !== index) });
        }
    };

    const rows =
        props.form === 'dict'
            ? dictSurfaces.map((entry, index) => (
                  <div className="festim-inline-controls" key={index}>
                      <NukeFormRow label="Surface" hint="Surface feeding this enclosure.">
                          <NukeSelect
                              ariaLabel={`Surface ${index + 1} for enclosure ${props.enclosureId}`}
                              value={entry.surfaceId !== undefined ? String(entry.surfaceId) : ''}
                              options={[{ value: '', label: 'Select surface...' }, ...props.surfaceOptions]}
                              onChange={(value) => updateDictSurface(index, { surfaceId: value === '' ? 0 : Number(value) })}
                          />
                      </NukeFormRow>
                      <UnitAwareNumberField
                          label="Area"
                          ariaLabel={`Surface ${index + 1} area for enclosure ${props.enclosureId}`}
                          quantity="area"
                          displayUnits={props.displayUnits}
                          value={entry.area}
                          hint="Explicit surface area."
                          onChange={(value) => updateDictSurface(index, { area: value })}
                      />
                      <Tooltip content={`Remove surface ${index + 1}.`} position="bottom">
                          <button
                              type="button"
                              className="theia-button secondary festim-icon-button"
                              aria-label={`Remove surface ${index + 1}`}
                              onClick={() => removeSurface(index)}
                          >
                              <i className="codicon codicon-trashcan" aria-hidden="true" />
                          </button>
                      </Tooltip>
                  </div>
              ))
            : listIds.map((id, index) => (
                  <div className="festim-inline-controls" key={index}>
                      <NukeFormRow label="Surface" hint="Surface feeding this enclosure (implicit area 1.0).">
                          <NukeSelect
                              ariaLabel={`Surface ${index + 1} for enclosure ${props.enclosureId}`}
                              value={id !== undefined ? String(id) : ''}
                              options={[{ value: '', label: 'Select surface...' }, ...props.surfaceOptions]}
                              onChange={(value) => {
                                  const nextIds = [...listIds];
                                  nextIds[index] = value === '' ? 0 : Number(value);
                                  props.onChange({ surfaceIds: nextIds });
                              }}
                          />
                      </NukeFormRow>
                      <Tooltip content={`Remove surface ${index + 1}.`} position="bottom">
                          <button
                              type="button"
                              className="theia-button secondary festim-icon-button"
                              aria-label={`Remove surface ${index + 1}`}
                              onClick={() => removeSurface(index)}
                          >
                              <i className="codicon codicon-trashcan" aria-hidden="true" />
                          </button>
                      </Tooltip>
                  </div>
              ));
    return (
        <React.Fragment>
            <NukeFormRow label="Surface form" hint="List carries implicit area 1.0; dict sets explicit areas.">
                <NukeSelect
                    ariaLabel={`Surface form for enclosure ${props.enclosureId}`}
                    value={props.form}
                    options={[
                        { value: 'list', label: 'List (implicit area 1.0)' },
                        { value: 'dict', label: 'Dict (explicit areas)' }
                    ]}
                    onChange={updateForm}
                />
            </NukeFormRow>
            {rows}
            <div className="festim-inline-controls">
                <Tooltip content="Add a surface feeding this enclosure." position="bottom">
                    <button type="button" className="theia-button secondary festim-action-button" onClick={addSurface}>
                        <i className="codicon codicon-add" aria-hidden="true" />
                        <span className="festim-action-label">Add surface</span>
                    </button>
                </Tooltip>
            </div>
        </React.Fragment>
    );
}

function EnclosureOpeningsEditor(props: {
    enclosureId: number;
    openings: FestimEnclosureOpeningExt[];
    gasSpecies: FestimEnclosureExt['species'];
    displayUnits?: FestimDisplayUnits;
    onChange: (openings: FestimEnclosureOpeningExt[]) => void;
}): React.ReactElement {
    const updateOpening = (index: number, updates: Partial<FestimEnclosureOpeningExt>): void => {
        const nextOpenings = props.openings.map((entry, candidate) => (candidate === index ? { ...entry, ...updates } : entry));
        props.onChange(nextOpenings);
    };
    const addOpening = (kind: FestimEnclosureOpeningKind): void => {
        props.onChange([...props.openings, { kind }]);
    };
    const removeOpening = (index: number): void => {
        props.onChange(props.openings.filter((_, candidate) => candidate !== index));
    };
    return (
        <React.Fragment>
            <div className="festim-card-header">
                <span className="festim-card-title">Openings</span>
            </div>
            <p className="festim-hint">
                Pump, reservoir, and prescribed-flow openings apply to every gas species of the enclosure; connections name exactly two
                species ids.
            </p>
            {props.openings.length === 0 && (
                <p className="festim-hint">
                    No openings yet: the pressure then only follows the surfaces. Add pump, reservoir, flow, or connection openings.
                </p>
            )}
            {props.openings.map((opening, index) => (
                <div className="festim-card" key={index}>
                    <div className="festim-card-header">
                        <span className="festim-card-title">Opening {index + 1}</span>
                        <Tooltip content={`Remove opening ${index + 1}.`} position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-icon-button"
                                aria-label={`Remove opening ${index + 1}`}
                                onClick={() => removeOpening(index)}
                            >
                                <i className="codicon codicon-trashcan" aria-hidden="true" />
                            </button>
                        </Tooltip>
                    </div>
                    <NukeFormRow label="Class" hint="Positive magnitudes flow into the enclosure.">
                        <NukeSelect
                            ariaLabel={`Opening ${index + 1} class for enclosure ${props.enclosureId}`}
                            value={opening.kind}
                            options={OPENING_KIND_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                            onChange={(value) => updateOpening(index, { kind: value as FestimEnclosureOpeningKind })}
                        />
                    </NukeFormRow>
                    {opening.kind === 'pump' && (
                        <ValueEditor
                            label="Pumping speed"
                            ariaLabel="Pumping speed (m^3/s)"
                            quantity="volumetricFlow"
                            displayUnits={props.displayUnits}
                            unit="Pump removes particles; the speed must be positive."
                            value={opening.pumpingSpeed ?? 1e-3}
                            onChange={(value) => updateOpening(index, { pumpingSpeed: value as number | FestimTCallableValue })}
                            callableArgs="t"
                        />
                    )}
                    {opening.kind === 'reservoir' && (
                        <React.Fragment>
                            <ValueEditor
                                label="Conductance"
                                ariaLabel="Conductance (m^3/s)"
                                quantity="volumetricFlow"
                                displayUnits={props.displayUnits}
                                unit="Reservoir conductance."
                                value={opening.conductance ?? 1e-3}
                                onChange={(value) => updateOpening(index, { conductance: value as number | FestimTCallableValue })}
                                callableArgs="t"
                            />
                            <ValueEditor
                                label="Pressure"
                                ariaLabel="Pressure (Pa)"
                                quantity="pressure"
                                displayUnits={props.displayUnits}
                                unit="Reservoir pressure; stored in Pa."
                                value={opening.pressure ?? 1e5}
                                onChange={(value) => updateOpening(index, { pressure: value as number | FestimTCallableValue })}
                                callableArgs="t"
                            />
                        </React.Fragment>
                    )}
                    {opening.kind === 'prescribed-flow-rate' && (
                        <ValueEditor
                            label="Flow rate"
                            ariaLabel="Flow rate (particles/s)"
                            quantity="particleRate"
                            displayUnits={props.displayUnits}
                            unit="Positive flows into the enclosure, negative out."
                            value={opening.flowRate ?? 1e18}
                            onChange={(value) => updateOpening(index, { flowRate: value as number | FestimTCallableValue })}
                            callableArgs="t"
                        />
                    )}
                    {opening.kind === 'enclosure-connection' && (
                        <React.Fragment>
                            <ValueEditor
                                label="Conductance"
                                ariaLabel="Conductance (m^3/s)"
                                quantity="volumetricFlow"
                                displayUnits={props.displayUnits}
                                unit="Connection conductance."
                                value={opening.conductance ?? 1e-3}
                                onChange={(value) => updateOpening(index, { conductance: value as number | FestimTCallableValue })}
                                callableArgs="t"
                            />
                            <p className="festim-hint">{ENCLOSURE_CONNECTION_MIRROR_HINT}</p>
                            <NukeFormRow label="Species (exactly two)" hint="One gas species per connected enclosure.">
                                <div className="festim-inline-controls">
                                    {[0, 1].map((slot) => (
                                        <NukeSelect
                                            key={slot}
                                            ariaLabel={`Connection species ${slot + 1} for enclosure ${props.enclosureId}`}
                                            value={
                                                (opening.speciesIds ?? [])[slot] !== undefined
                                                    ? String((opening.speciesIds ?? [])[slot])
                                                    : ''
                                            }
                                            options={[
                                                { value: '', label: `Select species ${slot + 1}...` },
                                                ...(props.gasSpecies ?? []).map((entry) => ({ value: String(entry.id), label: entry.name }))
                                            ]}
                                            onChange={(value) => {
                                                const nextIds = [...(opening.speciesIds ?? [])];
                                                if (value === '') {
                                                    nextIds.splice(slot, 1);
                                                } else {
                                                    nextIds[slot] = Number(value);
                                                }
                                                updateOpening(index, { speciesIds: nextIds.filter((id) => Number.isFinite(id)) });
                                            }}
                                        />
                                    ))}
                                </div>
                            </NukeFormRow>
                            {(opening.speciesIds ?? []).length !== 2 && (
                                <p className="festim-error">EnclosureConnection needs exactly two gas species.</p>
                            )}
                        </React.Fragment>
                    )}
                </div>
            ))}
            <div className="festim-inline-controls">
                {OPENING_KIND_OPTIONS.map((option) => (
                    <Tooltip key={option.value} content={`Add a ${option.label} opening.`} position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary festim-action-button"
                            onClick={() => addOpening(option.value)}
                        >
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">{option.label}</span>
                        </button>
                    </Tooltip>
                ))}
            </div>
        </React.Fragment>
    );
}

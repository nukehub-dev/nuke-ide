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
 * Boundary Conditions tab (full set).
 *
 * Authors all eight boundary-condition classes: `FixedConcentrationBC` and
 * `FixedTemperatureBC` (Dirichlet/fixed-T with weak-enforcement penalty),
 * `ParticleFluxBC` and `HeatFluxBC`, `HenrysBC` and `SievertsBC` with the
 * `pressure` dispatch (constant, callable over x/t/T, or a live
 * `GasSpecies` pressure — enclosure-coupled pressures must enforce weakly
 * with a penalty, and spatial enclosed values are refused),
 * `SurfaceReactionBC` (float, `t`-only, or live `GasSpecies` gas pressure),
 * and `OutflowBC`. Untagged boundaries are no-flux (zero flux).
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import {
    NukeCheckbox,
    NukeEmptyState,
    NukeFormRow,
    NukePanel,
    NukeSection,
    NukeSelect,
    Tooltip
} from 'nuke-essentials/lib/theme/browser/components';
import type { FestimBoundaryCondition, FestimState } from '../../../../common/festim-state-schema';
import { FestimGuide } from './festim-guide';
import {
    asBoundaryConditionExt,
    callableExpressionOf,
    ENCLOSED_VALUE_REFUSED_HINT,
    gasSpeciesNamesOf,
    isSymmetrySurfaceRole,
    nextId,
    numberInputValue,
    parseNumberInput,
    suggestBoundaryConditionForRole,
    SYMMETRY_SURFACE_HINT,
    validateEnclosureCoupledBc,
    valueKindOf,
    WEAK_GAS_COUPLING_HINT,
    type FestimBoundaryConditionExt
} from './festim-permeation-state';
import { ValueEditor } from './value-editor';
import { UnitAwareNumberField } from './units-field';

export interface BoundaryConditionsTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
}

const BC_KIND_OPTIONS = [
    { value: 'fixed-concentration', label: 'FixedConcentrationBC' },
    { value: 'fixed-temperature', label: 'FixedTemperatureBC' },
    { value: 'particle-flux', label: 'ParticleFluxBC' },
    { value: 'heat-flux', label: 'HeatFluxBC' },
    { value: 'henry', label: 'HenrysBC' },
    { value: 'sievert', label: 'SievertsBC' },
    { value: 'outflow', label: 'OutflowBC' },
    { value: 'surface-reaction', label: 'SurfaceReactionBC' }
] as const;

type BcKind = FestimBoundaryCondition['kind'];

export function BoundaryConditionsTab(props: BoundaryConditionsTabProps): React.ReactElement {
    const state = props.state;

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        mutator(next);
        props.onChange(next);
    };

    const surfaceRoleOf = (surfaceId: number | undefined): string | undefined => {
        if (surfaceId === undefined) {
            return undefined;
        }
        const link = (state.regionLinks ?? []).find((entry) => entry.kind === 'surface' && entry.id === surfaceId);
        const role = link?.role?.trim();
        return role !== undefined && role.length > 0 ? role : undefined;
    };
    const surfaceOptions = state.subdomains
        .filter((entry) => entry.kind === 'surface')
        .map((entry) => {
            const role = surfaceRoleOf(entry.id);
            const name = entry.name?.trim();
            return {
                value: String(entry.id),
                label: `Surface ${entry.id}${name !== undefined && name.length > 0 ? ` — ${name}` : ''}${role !== undefined ? ` (${role})` : ''}`
            };
        });
    const speciesOptions = state.species.map((entry) => ({ value: String(entry.id), label: entry.name }));
    const gasSpeciesNames = gasSpeciesNamesOf(state);

    const addBoundaryCondition = (kind: BcKind): void => {
        commit((next) => {
            const id = nextId(next.boundaryConditions);
            const speciesId = next.species[0]?.id;
            const subdomainId = next.subdomains.find((entry) => entry.kind === 'surface')?.id;
            const base = { id, kind, subdomainId, speciesId };
            switch (kind) {
                case 'fixed-concentration':
                    next.boundaryConditions.push({ ...base, value: 1e20 });
                    break;
                case 'fixed-temperature':
                    next.boundaryConditions.push({ ...base, value: 573 });
                    break;
                case 'particle-flux':
                    next.boundaryConditions.push({ ...base, value: 1e18 });
                    break;
                case 'heat-flux':
                    next.boundaryConditions.push({ ...base, value: 1e5 });
                    break;
                case 'henry':
                    next.boundaryConditions.push({ ...base, pressure: 1e5, h0: 1e24, eH: 0.25 });
                    break;
                case 'sievert':
                    next.boundaryConditions.push({ ...base, pressure: 1e5, s0: 1e24, eS: 0.25 });
                    break;
                case 'outflow':
                    next.boundaryConditions.push({ ...base });
                    break;
                case 'surface-reaction':
                    next.boundaryConditions.push({
                        ...base,
                        gasPressure: 1e5,
                        kR0: 1e-10,
                        eKr: 0.5,
                        kD0: 1e-10,
                        eKd: 0.5,
                        reactantIds: speciesId !== undefined ? [speciesId] : []
                    });
                    break;
            }
        });
    };

    const updateBoundaryCondition = (id: number, updates: Partial<FestimBoundaryConditionExt>): void => {
        commit((next) => {
            const bc = next.boundaryConditions.find((candidate) => candidate.id === id);
            if (bc !== undefined) {
                Object.assign(bc, updates);
            }
        });
    };

    const removeBoundaryCondition = (id: number): void => {
        commit((next) => {
            next.boundaryConditions = next.boundaryConditions.filter((candidate) => candidate.id !== id);
        });
    };

    return (
        <div className="festim-tab-pane">
            <FestimGuide
                icon="symbol-miscellaneous"
                title="How to set boundary conditions"
                steps={[
                    'Add a condition on each surface that is not a natural no-flux boundary.',
                    'Use fixed concentration or Sievert/Henry for a gas-side surface, and flux for an imposed particle current.',
                    'Couple a live gas pressure only with weak enforcement and a penalty (about 10–100).',
                    'Leave symmetry boundaries untagged: FESTIM treats them as zero flux.'
                ]}
            >
                Boundary conditions replace the default zero-flux surface. Each one targets a surface subdomain and, usually, one species.
            </FestimGuide>
            <NukePanel title="Boundary conditions">
                <p className="festim-hint">
                    Every condition sits on a surface subdomain. Untagged boundaries are no-flux (zero flux). Weak (Nitsche) enforcement
                    needs an explicit dimensionless penalty (~10–100); weak enforcement without a penalty fails at solve time.
                </p>
                {state.boundaryConditions.length === 0 && (
                    <NukeEmptyState
                        icon="symbol-miscellaneous"
                        title="No boundary condition"
                        message="Add one of the eight boundary-condition classes. Untagged boundaries are no-flux (zero flux)."
                        hint="Fixed concentration sets c; fixed temperature sets T; particle and heat fluxes set -D grad(c).n and -lambda grad(T).n."
                    />
                )}
                {state.boundaryConditions.map((entry) => {
                    const bc = asBoundaryConditionExt(entry);
                    const pressureKind = valueKindOf(bc.pressure);
                    const gasPressureKind = valueKindOf(bc.gasPressure);
                    const selectedRole = surfaceRoleOf(bc.subdomainId);
                    const surfaceHint = suggestBoundaryConditionForRole(selectedRole);
                    const symmetry = isSymmetrySurfaceRole(selectedRole);
                    return (
                        <div className="festim-path-anchor" key={entry.id} data-festim-path={`boundaryConditions.${entry.id}`}>
                            <NukeSection title={`BC ${entry.id}`} icon="symbol-miscellaneous">
                                <div className="festim-card-header">
                                    <span className="festim-card-title">{entry.kind}</span>
                                    <Tooltip content={`Remove boundary condition ${entry.id}.`} position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-icon-button"
                                            aria-label={`Remove boundary condition ${entry.id}`}
                                            onClick={() => removeBoundaryCondition(entry.id)}
                                        >
                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        </button>
                                    </Tooltip>
                                </div>
                                <NukeFormRow label="Class" hint="Boundary-condition class.">
                                    <NukeSelect
                                        ariaLabel={`Boundary condition class ${entry.id}`}
                                        value={entry.kind}
                                        options={BC_KIND_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                                        onChange={(value) => {
                                            commit((next) => {
                                                const found = next.boundaryConditions.find((candidate) => candidate.id === entry.id);
                                                if (found !== undefined) {
                                                    found.kind = value as BcKind;
                                                }
                                            });
                                        }}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Surface" hint="Surface subdomain this condition sits on.">
                                    <NukeSelect
                                        ariaLabel={`Surface for boundary condition ${entry.id}`}
                                        value={bc.subdomainId !== undefined ? String(bc.subdomainId) : ''}
                                        options={[{ value: '', label: 'Select surface...' }, ...surfaceOptions]}
                                        onChange={(value) =>
                                            updateBoundaryCondition(entry.id, { subdomainId: value === '' ? undefined : Number(value) })
                                        }
                                    />
                                </NukeFormRow>
                                {surfaceHint !== undefined && surfaceHint.kind !== entry.kind && (
                                    <div className="festim-inline-controls">
                                        <Tooltip
                                            content={`Suggested from the CAD role '${selectedRole}': ${surfaceHint.reason}.`}
                                            position="bottom"
                                        >
                                            <button
                                                type="button"
                                                className="theia-button secondary festim-action-button"
                                                aria-label={`Use suggested boundary condition ${surfaceHint.label} for ${entry.id}`}
                                                onClick={() => updateBoundaryCondition(entry.id, { kind: surfaceHint.kind })}
                                            >
                                                <i className="codicon codicon-lightbulb" aria-hidden="true" />
                                                <span className="festim-action-label">Use suggested {surfaceHint.label}</span>
                                            </button>
                                        </Tooltip>
                                    </div>
                                )}
                                {symmetry && <p className="festim-hint">{SYMMETRY_SURFACE_HINT}</p>}
                                {(entry.kind === 'fixed-concentration' ||
                                    entry.kind === 'particle-flux' ||
                                    entry.kind === 'henry' ||
                                    entry.kind === 'sievert' ||
                                    entry.kind === 'surface-reaction') && (
                                    <NukeFormRow label="Species" hint="Species this condition applies to.">
                                        <NukeSelect
                                            ariaLabel={`Species for boundary condition ${entry.id}`}
                                            value={bc.speciesId !== undefined ? String(bc.speciesId) : ''}
                                            options={[{ value: '', label: 'Select species...' }, ...speciesOptions]}
                                            onChange={(value) =>
                                                updateBoundaryCondition(entry.id, { speciesId: value === '' ? undefined : Number(value) })
                                            }
                                        />
                                    </NukeFormRow>
                                )}
                                {(entry.kind === 'fixed-concentration' || entry.kind === 'particle-flux') && (
                                    <ValueEditor
                                        label={entry.kind === 'fixed-concentration' ? 'Concentration' : 'Flux'}
                                        ariaLabel={
                                            entry.kind === 'fixed-concentration' ? 'Concentration (atoms/m^3)' : 'Flux (particles/m^2/s)'
                                        }
                                        quantity={entry.kind === 'fixed-concentration' ? 'concentration' : 'flux'}
                                        displayUnits={state.displayUnits}
                                        unit={
                                            entry.kind === 'fixed-concentration'
                                                ? 'Dirichlet value for the species.'
                                                : '-D grad(c).n for the species.'
                                        }
                                        value={bc.value ?? (entry.kind === 'particle-flux' ? 1e18 : 1e20)}
                                        onChange={(value) => updateBoundaryCondition(entry.id, { value })}
                                        allowSpatial
                                        callableArgs="x, t, T"
                                    />
                                )}
                                {entry.kind === 'fixed-temperature' && (
                                    <ValueEditor
                                        label="Temperature"
                                        ariaLabel="Temperature (K)"
                                        quantity="temperature"
                                        displayUnits={state.displayUnits}
                                        unit="Fixed temperature; callable over x and t only (T is the unknown itself)."
                                        value={bc.value ?? 573}
                                        onChange={(value) => updateBoundaryCondition(entry.id, { value })}
                                        allowSpatial
                                        callableArgs="x, t"
                                    />
                                )}
                                {entry.kind === 'heat-flux' && (
                                    <ValueEditor
                                        label="Heat flux"
                                        ariaLabel="Heat flux (W/m^2)"
                                        quantity="heatFlux"
                                        displayUnits={state.displayUnits}
                                        unit="-lambda grad(T).n; callable over x, t, T."
                                        value={bc.value ?? 1e5}
                                        onChange={(value) => updateBoundaryCondition(entry.id, { value })}
                                        allowSpatial
                                        callableArgs="x, t, T"
                                    />
                                )}
                                {entry.kind === 'outflow' && (
                                    <p className="festim-hint">
                                        Outflow cancels the divergence-form boundary term so the natural diffusive flux stays zero. It is a
                                        no-op without a drift term.
                                    </p>
                                )}
                                {(entry.kind === 'henry' || entry.kind === 'sievert') && (
                                    <React.Fragment>
                                        <NukeFormRow label="Pressure shape" hint="Constant, callable over x/t/T, or a live gas pressure.">
                                            <NukeSelect
                                                ariaLabel={`Pressure shape for ${entry.id}`}
                                                value={pressureKind}
                                                options={[
                                                    { value: 'constant', label: 'Constant pressure' },
                                                    { value: 'tCallable', label: 'Time-only callable' },
                                                    { value: 'callable', label: 'Spatial callable (x/t/T)' },
                                                    { value: 'gasSpecies', label: 'GasSpecies (live gas pressure)' }
                                                ]}
                                                onChange={(value) => {
                                                    if (value === 'constant') {
                                                        updateBoundaryCondition(entry.id, {
                                                            pressure: typeof bc.pressure === 'number' ? bc.pressure : 1e5
                                                        });
                                                    } else if (value === 'tCallable') {
                                                        updateBoundaryCondition(entry.id, {
                                                            pressure: { kind: 'tCallable', expr: callableExpressionOf(bc.pressure) }
                                                        });
                                                    } else if (value === 'callable') {
                                                        updateBoundaryCondition(entry.id, {
                                                            pressure: {
                                                                kind: 'callable',
                                                                expr: callableExpressionOf(bc.pressure),
                                                                args: ['x', 't', 'T']
                                                            }
                                                        });
                                                    } else {
                                                        updateBoundaryCondition(entry.id, {
                                                            pressure: { kind: 'gasSpecies', name: 'gas' }
                                                        });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                        {pressureKind === 'gasSpecies' && (
                                            <React.Fragment>
                                                <p className="festim-warning">
                                                    {WEAK_GAS_COUPLING_HINT} {ENCLOSED_VALUE_REFUSED_HINT}
                                                </p>
                                                <NukeFormRow
                                                    label="Gas species"
                                                    hint={
                                                        gasSpeciesNames.length > 0
                                                            ? `Gas species in this case: ${gasSpeciesNames.join(', ')}.`
                                                            : 'Add a GasSpecies row in the Enclosures tab first; the name must match it.'
                                                    }
                                                >
                                                    <input
                                                        aria-label={`Gas species for ${entry.id}`}
                                                        className="theia-input festim-text-input"
                                                        type="text"
                                                        value={
                                                            typeof bc.pressure === 'object' && bc.pressure.kind === 'gasSpecies'
                                                                ? (bc.pressure.name ?? '')
                                                                : ''
                                                        }
                                                        placeholder="gas"
                                                        onChange={(event) =>
                                                            updateBoundaryCondition(entry.id, {
                                                                pressure: { kind: 'gasSpecies', name: event.target.value }
                                                            })
                                                        }
                                                    />
                                                </NukeFormRow>
                                                {validateEnclosureCoupledBc(bc.pressure, bc.enforceWeakly, bc.penalty) !== undefined && (
                                                    <p className="festim-error">
                                                        {validateEnclosureCoupledBc(bc.pressure, bc.enforceWeakly, bc.penalty)}
                                                    </p>
                                                )}
                                            </React.Fragment>
                                        )}
                                        {pressureKind === 'constant' && (
                                            <UnitAwareNumberField
                                                label="Pressure"
                                                ariaLabel={`Pressure for ${entry.id}`}
                                                quantity="pressure"
                                                displayUnits={state.displayUnits}
                                                value={typeof bc.pressure === 'number' ? bc.pressure : undefined}
                                                hint="Float pressure; stored in Pa."
                                                onChange={(value) => updateBoundaryCondition(entry.id, { pressure: value })}
                                            />
                                        )}
                                        {(pressureKind === 'tCallable' || pressureKind === 'callable') && (
                                            <NukeFormRow
                                                label="Pressure expression"
                                                hint="Callable over x, t, T (any subset). Expression is SI (Pa); display units apply to constants only."
                                            >
                                                <textarea
                                                    aria-label={`Pressure expression for ${entry.id}`}
                                                    className="theia-input festim-mono-input"
                                                    rows={2}
                                                    value={callableExpressionOf(bc.pressure)}
                                                    onChange={(event) =>
                                                        updateBoundaryCondition(entry.id, {
                                                            pressure:
                                                                pressureKind === 'tCallable'
                                                                    ? { kind: 'tCallable', expr: event.target.value }
                                                                    : { kind: 'callable', expr: event.target.value, args: ['x', 't', 'T'] }
                                                        })
                                                    }
                                                />
                                            </NukeFormRow>
                                        )}
                                        {entry.kind === 'henry' ? (
                                            <React.Fragment>
                                                <NukeFormRow
                                                    label="Henry H_0 (m^-3 Pa^-1)"
                                                    hint="Henry pre-exponential; c = H P. Solubility units stay canonical (no mol conversion)."
                                                >
                                                    <input
                                                        aria-label={`Henry H0 for ${entry.id}`}
                                                        className="theia-input festim-number-input"
                                                        type="text"
                                                        inputMode="decimal"
                                                        value={numberInputValue(bc.h0)}
                                                        onChange={(event) => {
                                                            const parsed = parseNumberInput(event.target.value);
                                                            if (Number.isFinite(parsed)) {
                                                                updateBoundaryCondition(entry.id, { h0: parsed });
                                                            }
                                                        }}
                                                    />
                                                </NukeFormRow>
                                                <UnitAwareNumberField
                                                    label="Henry E_H"
                                                    ariaLabel={`Henry EH for ${entry.id}`}
                                                    quantity="energy"
                                                    displayUnits={state.displayUnits}
                                                    value={bc.eH}
                                                    hint="Henry activation energy; stored in eV (FESTIM's unit)."
                                                    onChange={(value) => updateBoundaryCondition(entry.id, { eH: value })}
                                                />
                                                <p className="festim-hint">Henry law: c = H P with H = H_0 exp(-E_H / k_B T).</p>
                                            </React.Fragment>
                                        ) : (
                                            <React.Fragment>
                                                <NukeFormRow
                                                    label="Solubility S_0 (m^-3 Pa^-0.5)"
                                                    hint="Sievert pre-exponential. Solubility units stay canonical (no mol conversion)."
                                                >
                                                    <input
                                                        aria-label={`Sievert S0 for ${entry.id}`}
                                                        className="theia-input festim-number-input"
                                                        type="text"
                                                        inputMode="decimal"
                                                        value={numberInputValue(bc.s0)}
                                                        onChange={(event) => {
                                                            const parsed = parseNumberInput(event.target.value);
                                                            if (Number.isFinite(parsed)) {
                                                                updateBoundaryCondition(entry.id, { s0: parsed });
                                                            }
                                                        }}
                                                    />
                                                </NukeFormRow>
                                                <UnitAwareNumberField
                                                    label="Solubility energy E_S"
                                                    ariaLabel={`Sievert ES for ${entry.id}`}
                                                    quantity="energy"
                                                    displayUnits={state.displayUnits}
                                                    value={bc.eS}
                                                    hint="Sievert activation energy; stored in eV (FESTIM's unit)."
                                                    onChange={(value) => updateBoundaryCondition(entry.id, { eS: value })}
                                                />
                                                <p className="festim-hint">
                                                    Sievert law: c = S P^1/2 with S = S_0 exp(-E_S / k_B T); stoichiometry 2.
                                                </p>
                                            </React.Fragment>
                                        )}
                                    </React.Fragment>
                                )}
                                {entry.kind === 'surface-reaction' && (
                                    <React.Fragment>
                                        <NukeFormRow
                                            label="Reactants"
                                            hint="Surface species. When A == B (for example 2H ⇌ H2) the entering flux is 2K."
                                        >
                                            <div className="festim-check-list">
                                                {state.species.map((species) => (
                                                    <NukeCheckbox
                                                        key={species.id}
                                                        ariaLabel={`Surface reactant ${species.name} for ${entry.id}`}
                                                        checked={(bc.reactantIds ?? []).includes(species.id)}
                                                        onChange={(checked) => {
                                                            const nextIds = checked
                                                                ? [...(bc.reactantIds ?? []), species.id]
                                                                : (bc.reactantIds ?? []).filter((id) => id !== species.id);
                                                            updateBoundaryCondition(entry.id, { reactantIds: nextIds });
                                                        }}
                                                    >
                                                        {species.name}
                                                    </NukeCheckbox>
                                                ))}
                                            </div>
                                        </NukeFormRow>
                                        <NukeFormRow label="Gas pressure shape" hint="Float pressure or a t-only callable.">
                                            <NukeSelect
                                                ariaLabel={`Gas pressure shape for ${entry.id}`}
                                                value={gasPressureKind}
                                                options={[
                                                    { value: 'constant', label: 'Constant pressure' },
                                                    { value: 'tCallable', label: 'Time-only callable' },
                                                    { value: 'gasSpecies', label: 'GasSpecies (live gas pressure)' }
                                                ]}
                                                onChange={(value) => {
                                                    if (value === 'constant') {
                                                        updateBoundaryCondition(entry.id, {
                                                            gasPressure: typeof bc.gasPressure === 'number' ? bc.gasPressure : 1e5
                                                        });
                                                    } else if (value === 'tCallable') {
                                                        updateBoundaryCondition(entry.id, {
                                                            gasPressure: { kind: 'tCallable', expr: callableExpressionOf(bc.gasPressure) }
                                                        });
                                                    } else {
                                                        updateBoundaryCondition(entry.id, {
                                                            gasPressure: { kind: 'gasSpecies', name: 'gas' }
                                                        });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                        {gasPressureKind === 'gasSpecies' && (
                                            <React.Fragment>
                                                <p className="festim-warning">
                                                    {WEAK_GAS_COUPLING_HINT} {ENCLOSED_VALUE_REFUSED_HINT} The live pressure feeds the
                                                    enclosure balance through the unpacked surface fluxes; `t`-only gas pressures stay
                                                    valid.
                                                </p>
                                                <NukeFormRow
                                                    label="Gas species"
                                                    hint={
                                                        gasSpeciesNames.length > 0
                                                            ? `Gas species in this case: ${gasSpeciesNames.join(', ')}.`
                                                            : 'Add a GasSpecies row in the Enclosures tab first; the name must match it.'
                                                    }
                                                >
                                                    <input
                                                        aria-label={`Gas species for surface reaction ${entry.id}`}
                                                        className="theia-input festim-text-input"
                                                        type="text"
                                                        value={
                                                            typeof bc.gasPressure === 'object' && bc.gasPressure.kind === 'gasSpecies'
                                                                ? (bc.gasPressure.name ?? '')
                                                                : ''
                                                        }
                                                        placeholder="gas"
                                                        onChange={(event) =>
                                                            updateBoundaryCondition(entry.id, {
                                                                gasPressure: { kind: 'gasSpecies', name: event.target.value }
                                                            })
                                                        }
                                                    />
                                                </NukeFormRow>
                                            </React.Fragment>
                                        )}
                                        {gasPressureKind === 'constant' && (
                                            <UnitAwareNumberField
                                                label="Gas pressure"
                                                ariaLabel={`Gas pressure for ${entry.id}`}
                                                quantity="pressure"
                                                displayUnits={state.displayUnits}
                                                value={typeof bc.gasPressure === 'number' ? bc.gasPressure : undefined}
                                                hint="Float gas pressure; stored in Pa."
                                                onChange={(value) => updateBoundaryCondition(entry.id, { gasPressure: value })}
                                            />
                                        )}
                                        {gasPressureKind === 'tCallable' && (
                                            <NukeFormRow
                                                label="Gas pressure expression"
                                                hint="t-only callable over t. Expression is SI (Pa); display units apply to constants only."
                                            >
                                                <textarea
                                                    aria-label={`Gas pressure expression for ${entry.id}`}
                                                    className="theia-input festim-mono-input"
                                                    rows={2}
                                                    value={callableExpressionOf(bc.gasPressure)}
                                                    onChange={(event) =>
                                                        updateBoundaryCondition(entry.id, {
                                                            gasPressure: { kind: 'tCallable', expr: event.target.value }
                                                        })
                                                    }
                                                />
                                            </NukeFormRow>
                                        )}
                                        <UnitAwareNumberField
                                            label="Recombination k_r0"
                                            ariaLabel={`Surface reaction KR0 for ${entry.id}`}
                                            quantity="rate"
                                            displayUnits={state.displayUnits}
                                            value={bc.kR0}
                                            hint="Arrhenius k_r = k_r0 exp(-E_kr / k_B T); stored in 1/s."
                                            onChange={(value) => updateBoundaryCondition(entry.id, { kR0: value })}
                                        />
                                        <UnitAwareNumberField
                                            label="Recombination E_kr"
                                            ariaLabel={`Surface reaction EKR for ${entry.id}`}
                                            quantity="energy"
                                            displayUnits={state.displayUnits}
                                            value={bc.eKr ?? bc.eKR}
                                            hint="Recombination activation energy; stored in eV (FESTIM's unit)."
                                            onChange={(value) => updateBoundaryCondition(entry.id, { eKr: value, eKR: value })}
                                        />
                                        <UnitAwareNumberField
                                            label="Dissociation k_d0"
                                            ariaLabel={`Surface reaction KD0 for ${entry.id}`}
                                            quantity="rate"
                                            displayUnits={state.displayUnits}
                                            value={bc.kD0}
                                            hint="Arrhenius k_d = k_d0 exp(-E_kd / k_B T); stored in 1/s."
                                            onChange={(value) => updateBoundaryCondition(entry.id, { kD0: value })}
                                        />
                                        <UnitAwareNumberField
                                            label="Dissociation E_kd"
                                            ariaLabel={`Surface reaction EKD for ${entry.id}`}
                                            quantity="energy"
                                            displayUnits={state.displayUnits}
                                            value={bc.eKd ?? bc.eKD}
                                            hint="Dissociation activation energy; stored in eV (FESTIM's unit)."
                                            onChange={(value) => updateBoundaryCondition(entry.id, { eKd: value, eKD: value })}
                                        />
                                    </React.Fragment>
                                )}
                                {(entry.kind === 'fixed-concentration' || entry.kind === 'henry' || entry.kind === 'sievert') && (
                                    <React.Fragment>
                                        <NukeFormRow label="Weak enforcement" hint="Nitsche enforcement. Needs an explicit penalty.">
                                            <Tooltip
                                                content="Toggle Nitsche (weak) enforcement for this Dirichlet family condition."
                                                position="bottom"
                                            >
                                                <NukeCheckbox
                                                    ariaLabel={`Weak enforcement for ${entry.id}`}
                                                    checked={bc.enforceWeakly === true}
                                                    onChange={(checked) => updateBoundaryCondition(entry.id, { enforceWeakly: checked })}
                                                >
                                                    Enforce weakly
                                                </NukeCheckbox>
                                            </Tooltip>
                                        </NukeFormRow>
                                        {bc.enforceWeakly === true && (
                                            <NukeFormRow label="Penalty (~10-100)" hint="Dimensionless penalty; scales penalty * D / h.">
                                                <input
                                                    aria-label={`Penalty for ${entry.id}`}
                                                    className="theia-input festim-number-input"
                                                    type="text"
                                                    inputMode="decimal"
                                                    value={numberInputValue(bc.penalty)}
                                                    placeholder="50"
                                                    onChange={(event) => {
                                                        const parsed = parseNumberInput(event.target.value);
                                                        if (Number.isFinite(parsed)) {
                                                            updateBoundaryCondition(entry.id, { penalty: parsed });
                                                        }
                                                    }}
                                                />
                                            </NukeFormRow>
                                        )}
                                        {bc.enforceWeakly === true && bc.penalty === undefined && (
                                            <p className="festim-warning">
                                                Weak enforcement without a penalty fails at solve time; set a dimensionless penalty
                                                (~10–100).
                                            </p>
                                        )}
                                    </React.Fragment>
                                )}
                            </NukeSection>
                        </div>
                    );
                })}
                <div className="festim-inline-controls">
                    {BC_KIND_OPTIONS.map((option) => (
                        <Tooltip key={option.value} content={`Add a ${option.label}.`} position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={() => addBoundaryCondition(option.value)}
                            >
                                <i className="codicon codicon-add" aria-hidden="true" />
                                <span className="festim-action-label">{option.label}</span>
                            </button>
                        </Tooltip>
                    ))}
                </div>
            </NukePanel>
        </div>
    );
}

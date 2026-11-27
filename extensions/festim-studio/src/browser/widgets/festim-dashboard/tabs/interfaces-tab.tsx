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
 * Interfaces tab.
 *
 * Authors the two interface classes of the discontinuous problem family:
 * LTE coupling (`Interface`, penalty or Nitsche `InterfaceMethod` with a
 * numeric `penaltyTerm`) and mass-action interface kinetics
 * (`InterfaceReaction` with side-assigned reactants/products and `k_plus` /
 * `k_minus`). The detailed-balance pre-flight ties `k_plus/k_minus` to the
 * two solubilities and warns on unphysical ratios, and duplicate species in
 * a side list are squared (2H-style stoichiometry). Surface kinetics on a
 * boundary surface stay `SurfaceReactionBC` (Boundary Conditions) — an
 * interface always couples two volumes.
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
import type { FestimInterface, FestimState } from '../../../../common/festim-state-schema';
import { FestimGuide } from './festim-guide';
import { ProblemFamilyNotice } from './problem-family-notice';
import {
    asInterfaceExt,
    DETAILED_BALANCE_HINT,
    interfaceDetailedBalanceRatio,
    nextFacetId,
    numberInputValue,
    parseNumberInput,
    validateInterface,
    type FestimInterfaceExt,
    type FestimInterfaceMode
} from './festim-permeation-state';

export interface InterfacesTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
}

const MODE_OPTIONS: ReadonlyArray<{ value: FestimInterfaceMode; label: string }> = [
    { value: 'lte', label: 'LTE (Interface) — local thermodynamic equilibrium' },
    { value: 'reaction', label: 'InterfaceReaction — interface kinetics' }
];

export function InterfacesTab(props: InterfacesTabProps): React.ReactElement {
    const state = props.state;

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        if (!Array.isArray(next.interfaces)) {
            next.interfaces = [];
        }
        mutator(next);
        props.onChange(next);
    };

    const subdomainOptions = state.subdomains
        .filter((entry) => entry.kind === 'volume')
        .map((entry) => ({
            value: String(entry.id),
            label: entry.name !== undefined && entry.name.trim().length > 0 ? `${entry.name} (volume ${entry.id})` : `Volume ${entry.id}`
        }));
    const speciesOptions = state.species.map((entry) => ({ value: String(entry.id), label: entry.name }));

    const addInterface = (): void => {
        commit((next) => {
            const id = nextFacetId(next);
            const volumes = next.subdomains.filter((entry) => entry.kind === 'volume').slice(0, 2);
            const entry = {
                id,
                name: `Interface-${id}`,
                subdomains: volumes.map((subdomain) => subdomain.id),
                method: 'penalty',
                penaltyTerm: 10,
                mode: 'lte'
            } as unknown as FestimInterface;
            next.interfaces.push(entry);
        });
    };

    const removeInterface = (id: number): void => {
        commit((next) => {
            next.interfaces = next.interfaces.filter((candidate) => candidate.id !== id);
        });
    };

    const updateInterface = (id: number, updates: Partial<FestimInterfaceExt>): void => {
        commit((next) => {
            const entry = next.interfaces.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                Object.assign(entry, updates);
            }
        });
    };

    return (
        <div className="festim-tab-pane">
            <ProblemFamilyNotice state={state} onChange={props.onChange} />
            <FestimGuide
                icon="link"
                title="How to couple interfaces"
                steps={[
                    'Add an LTE interface to keep the partial pressure continuous across two subdomains.',
                    'Choose penalty or Nitsche and set a penalty term when using the penalty method.',
                    'Use an interface reaction instead when mass-action kinetics drives the exchange.',
                    'Check the detailed-balance ratio hint before running a reaction interface.'
                ]}
            >
                Interfaces couple exactly two volumes. Species must exist on both sides for LTE; interface reactions exchange reactants and
                products across the facet.
            </FestimGuide>
            <NukePanel title="Interfaces">
                <p className="festim-hint">
                    LTE (`Interface`) keeps the partial pressure continuous across the facet with a penalty or Nitsche method; species must
                    exist on both sides. `InterfaceReaction` instead drives mass-action kinetics. Surface kinetics on a boundary stay
                    `SurfaceReactionBC` — interfaces couple two volumes.
                </p>
                <div className="festim-inline-controls">
                    <Tooltip content="Add an interface." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={addInterface}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add interface</span>
                        </button>
                    </Tooltip>
                </div>
                {state.interfaces.length === 0 && (
                    <NukeEmptyState
                        icon="link"
                        title="No interface"
                        message="Add an interface to couple two subdomains with LTE or interface-reaction kinetics."
                        hint="An interface always couples exactly two subdomains."
                    />
                )}
                {state.interfaces.map((entry) => {
                    const iface = asInterfaceExt(entry);
                    const mode = iface.mode ?? 'lte';
                    const validationError = validateInterface(iface);
                    const ratio = interfaceDetailedBalanceRatio(iface);
                    const subdomains = iface.subdomains ?? [];
                    const setSubdomain = (slot: number, value: string): void => {
                        const nextSubdomains = [...subdomains];
                        if (value === '') {
                            nextSubdomains.splice(slot, 1);
                        } else {
                            nextSubdomains[slot] = Number(value);
                        }
                        updateInterface(entry.id, { subdomains: nextSubdomains.filter((id) => Number.isFinite(id)) });
                    };
                    const toggleSpecies = (side: 'reactantIds' | 'productIds', speciesId: number, checked: boolean): void => {
                        const current = iface[side] ?? [];
                        updateInterface(entry.id, {
                            [side]: checked ? [...current, speciesId] : current.filter((id) => id !== speciesId)
                        });
                    };
                    return (
                        <div className="festim-path-anchor" key={entry.id} data-festim-path={`interfaces.${entry.id}`}>
                            <NukeSection title={`Interface ${entry.id}`} icon="link">
                                <div className="festim-card-header">
                                    <span className="festim-card-title">{iface.name ?? `Interface ${entry.id}`}</span>
                                    <Tooltip content={`Remove interface ${entry.id}.`} position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-icon-button"
                                            aria-label={`Remove interface ${entry.id}`}
                                            onClick={() => removeInterface(entry.id)}
                                        >
                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        </button>
                                    </Tooltip>
                                </div>
                                {validationError !== undefined && <p className="festim-error">{validationError}</p>}
                                <NukeFormRow label="Name" hint="Human-readable interface name.">
                                    <input
                                        aria-label={`Interface ${entry.id} name`}
                                        className="theia-input festim-text-input"
                                        type="text"
                                        value={iface.name ?? ''}
                                        onChange={(event) => updateInterface(entry.id, { name: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Mode" hint="LTE continuity, or interface-reaction kinetics.">
                                    <NukeSelect
                                        ariaLabel={`Interface ${entry.id} mode`}
                                        value={mode}
                                        options={MODE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                                        onChange={(value) => updateInterface(entry.id, { mode: value as FestimInterfaceMode })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow
                                    label="Subdomains (exactly two)"
                                    hint={
                                        mode === 'lte'
                                            ? 'The two sides; LTE species must exist on both sides.'
                                            : 'Reactants live on the first, products on the second.'
                                    }
                                >
                                    <div className="festim-inline-controls">
                                        {[0, 1].map((slot) => (
                                            <NukeSelect
                                                key={slot}
                                                ariaLabel={`Interface ${entry.id} subdomain ${slot + 1}`}
                                                value={subdomains[slot] !== undefined ? String(subdomains[slot]) : ''}
                                                options={[{ value: '', label: `Select subdomain ${slot + 1}...` }, ...subdomainOptions]}
                                                onChange={(value) => setSubdomain(slot, value)}
                                            />
                                        ))}
                                    </div>
                                </NukeFormRow>
                                {mode === 'lte' ? (
                                    <React.Fragment>
                                        <NukeFormRow label="Method" hint="Penalty is the default; Nitsche is the stabilised DG form.">
                                            <NukeSelect
                                                ariaLabel={`Interface ${entry.id} method`}
                                                value={iface.method ?? 'penalty'}
                                                options={[
                                                    { value: 'penalty', label: 'Penalty (InterfaceMethod.penalty)' },
                                                    { value: 'nitsche', label: 'Nitsche (stabilised, average gradients)' }
                                                ]}
                                                onChange={(value) => updateInterface(entry.id, { method: value as 'penalty' | 'nitsche' })}
                                            />
                                        </NukeFormRow>
                                        <NukeFormRow label="Penalty term" hint="Scales the penalty (upstream default 10.0).">
                                            <input
                                                aria-label={`Interface ${entry.id} penalty term`}
                                                className="theia-input festim-number-input"
                                                type="text"
                                                inputMode="decimal"
                                                value={numberInputValue(iface.penaltyTerm ?? 10)}
                                                onChange={(event) => {
                                                    const parsed = parseNumberInput(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        updateInterface(entry.id, { penaltyTerm: parsed });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                    </React.Fragment>
                                ) : (
                                    <React.Fragment>
                                        <NukeFormRow
                                            label="Reactants (first subdomain)"
                                            hint="Listing a species twice squares it (2H-style)."
                                        >
                                            <div className="festim-check-list">
                                                {speciesOptions.map((option) => (
                                                    <NukeCheckbox
                                                        key={option.value}
                                                        ariaLabel={`Reactant ${option.label} for interface ${entry.id}`}
                                                        checked={(iface.reactantIds ?? []).includes(Number(option.value))}
                                                        onChange={(checked) => toggleSpecies('reactantIds', Number(option.value), checked)}
                                                    >
                                                        {option.label}
                                                    </NukeCheckbox>
                                                ))}
                                            </div>
                                        </NukeFormRow>
                                        <NukeFormRow label="Products (second subdomain)" hint="Products live on the second side.">
                                            <div className="festim-check-list">
                                                {speciesOptions.map((option) => (
                                                    <NukeCheckbox
                                                        key={option.value}
                                                        ariaLabel={`Product ${option.label} for interface ${entry.id}`}
                                                        checked={(iface.productIds ?? []).includes(Number(option.value))}
                                                        onChange={(checked) => toggleSpecies('productIds', Number(option.value), checked)}
                                                    >
                                                        {option.label}
                                                    </NukeCheckbox>
                                                ))}
                                            </div>
                                        </NukeFormRow>
                                        <NukeFormRow label="k_plus" hint="Forward interface rate constant.">
                                            <input
                                                aria-label={`Interface ${entry.id} k plus`}
                                                className="theia-input festim-number-input"
                                                type="text"
                                                inputMode="decimal"
                                                value={numberInputValue(iface.kPlus)}
                                                placeholder="1e-10"
                                                onChange={(event) => {
                                                    const parsed = parseNumberInput(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        updateInterface(entry.id, { kPlus: parsed });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                        <NukeFormRow label="k_minus" hint="Backward interface rate constant.">
                                            <input
                                                aria-label={`Interface ${entry.id} k minus`}
                                                className="theia-input festim-number-input"
                                                type="text"
                                                inputMode="decimal"
                                                value={numberInputValue(iface.kMinus)}
                                                placeholder="1e-10"
                                                onChange={(event) => {
                                                    const parsed = parseNumberInput(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        updateInterface(entry.id, { kMinus: parsed });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                        <p className="festim-hint">{DETAILED_BALANCE_HINT}</p>
                                        {ratio !== undefined && (
                                            <p className="festim-warning">
                                                k_plus/k_minus = {ratio}. Check the ratio against the two solubilities before running; an
                                                unphysical ratio never reaches equilibrium.
                                            </p>
                                        )}
                                        {(iface.reactantIds ?? []).length === 0 && (iface.productIds ?? []).length === 0 && (
                                            <p className="festim-warning">Pick at least one reactant or product side.</p>
                                        )}
                                    </React.Fragment>
                                )}
                            </NukeSection>
                        </div>
                    );
                })}
                {state.interfaces.length > 0 && (
                    <div className="festim-inline-controls">
                        <Tooltip content="Add an interface." position="bottom">
                            <button type="button" className="theia-button secondary festim-action-button" onClick={addInterface}>
                                <i className="codicon codicon-add" aria-hidden="true" />
                                <span className="festim-action-label">Add interface</span>
                            </button>
                        </Tooltip>
                    </div>
                )}
            </NukePanel>
        </div>
    );
}

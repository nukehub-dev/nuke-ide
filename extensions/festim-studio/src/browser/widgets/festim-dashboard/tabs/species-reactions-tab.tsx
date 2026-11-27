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
 * Species & Reactions tab.
 *
 * Edits mobile and immobile species, implicit (trap-site) species with trap
 * density `n` (a separate collection — they never appear in the solved
 * species list), the `Trap` convenience builder (equal to the explicit
 * triplet: immobile species + implicit species + Arrhenius reaction, kept
 * as one trap entry), and all four reaction classes (`ArrheniusReaction`,
 * `GenericReaction`, `ReactionBase`, `DecayReaction`) with `arg_to_species`
 * mapping guards. Duplicate reactants/products mean stoichiometry.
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
    SearchableMultiSelect,
    Tooltip
} from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState } from '../../../../common/festim-state-schema';
import { volumeSubdomainIds } from '../../../../common/festim-state-schema';
import { FestimGuide } from './festim-guide';
import {
    asNumberValue,
    implicitSpeciesOf,
    nextId,
    numberInputValue,
    parseNumberInput,
    problemKindOf,
    trapsOf,
    TRITIUM_HALF_LIFE_SECONDS,
    validateArgToSpecies,
    validateArrheniusBackward,
    type FestimReactionExt
} from './festim-permeation-state';

export interface SpeciesReactionsTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
}

const REACTION_KINDS = [
    { value: 'arrhenius', label: 'ArrheniusReaction' },
    { value: 'generic', label: 'GenericReaction' },
    { value: 'base', label: 'ReactionBase' },
    { value: 'decay', label: 'DecayReaction' }
] as const;

function rateText(value: number | string | { kind: string; expr: string } | undefined): string {
    if (value === undefined || typeof value === 'number') {
        return '';
    }
    if (typeof value === 'string') {
        return value;
    }
    return value.expr;
}

export function SpeciesReactionsTab(props: SpeciesReactionsTabProps): React.ReactElement {
    const state = props.state;
    const [trapMobileId, setTrapMobileId] = React.useState<string>('');
    const [trapK0, setTrapK0] = React.useState('1e13');
    const [trapEk, setTrapEk] = React.useState('0.25');
    const [trapP0, setTrapP0] = React.useState('1e13');
    const [trapEp, setTrapEp] = React.useState('0.5');
    const [trapN, setTrapN] = React.useState('1e24');
    const [trapVolumeId, setTrapVolumeId] = React.useState<string>('');

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        mutator(next);
        props.onChange(next);
    };

    const volumeOptions = state.subdomains
        .filter((entry) => entry.kind === 'volume')
        .map((entry) => ({ value: String(entry.id), label: `Volume ${entry.id}` }));
    const volumeIds = volumeSubdomainIds(state);
    const materialNameOf = (materialId: number | undefined): string | undefined =>
        materialId !== undefined ? state.materials.find((material) => material.id === materialId)?.name : undefined;
    const speciesSubdomainOptions = state.subdomains
        .filter((entry) => entry.kind === 'volume')
        .map((entry) => {
            const material = materialNameOf(entry.materialId) ?? entry.material;
            return {
                id: entry.id,
                label:
                    entry.name !== undefined && entry.name.trim().length > 0 ? `${entry.name} (volume ${entry.id})` : `Volume ${entry.id}`,
                description: material
            };
        });
    const discontinuous = problemKindOf(state) === 'discontinuous';
    const speciesOptions = state.species.map((entry) => ({ value: String(entry.id), label: entry.name }));
    const immobileSpeciesOptions = state.species
        .filter((entry) => !entry.mobile)
        .map((entry) => ({ id: String(entry.id), label: entry.name }));
    const speciesIdSet = new Set(state.species.map((entry) => entry.id));
    const implicitSpecies = implicitSpeciesOf(state);
    const traps = trapsOf(state);

    const speciesSubdomainEditor = (
        label: string,
        selected: number[],
        onChange: (ids: number[]) => void,
        scope: string
    ): React.ReactElement => (
        <NukeFormRow
            label="Volume subdomains"
            hint="Required in the discontinuous family: the species only solves on these volume subdomains."
        >
            <div className="festim-subdomain-picker">
                <SearchableMultiSelect
                    options={speciesSubdomainOptions}
                    selectedIds={selected.map(String)}
                    onChange={(ids) => onChange(ids.map(Number))}
                    placeholder="Select volume subdomains…"
                    searchPlaceholder="Search volumes…"
                    emptyMessage="No volume subdomains"
                    maxHeight={180}
                />
                {selected.length === 0 && (
                    <React.Fragment>
                        <p className="festim-error">{label} needs at least one volume subdomain.</p>
                        <Tooltip content="Select every volume subdomain for this restriction." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                aria-label={`Use all volumes for ${scope}`}
                                disabled={volumeIds.length === 0}
                                onClick={() => onChange([...volumeIds])}
                            >
                                <i className="codicon codicon-check-all" aria-hidden="true" />
                                <span className="festim-action-label">Use all volumes</span>
                            </button>
                        </Tooltip>
                    </React.Fragment>
                )}
                {volumeIds.length === 0 && <p className="festim-warning">Add at least one volume subdomain on the Mesh tab first.</p>}
            </div>
        </NukeFormRow>
    );

    const addSpecies = (mobile: boolean): void => {
        commit((next) => {
            const id = nextId(next.species);
            next.species.push({
                id,
                name: `Species-${id}`,
                mobile,
                ...(discontinuous ? { subdomains: volumeSubdomainIds(next) } : {})
            });
        });
    };

    const updateSpecies = (id: number, updates: { name?: string; mobile?: boolean; subdomains?: number[] }): void => {
        commit((next) => {
            const species = next.species.find((candidate) => candidate.id === id);
            if (species !== undefined) {
                if (updates.name !== undefined) {
                    species.name = updates.name;
                }
                if (updates.mobile !== undefined) {
                    species.mobile = updates.mobile;
                }
                if (updates.subdomains !== undefined) {
                    species.subdomains = updates.subdomains;
                }
            }
        });
    };

    const removeSpecies = (id: number): void => {
        commit((next) => {
            next.species = next.species.filter((candidate) => candidate.id !== id);
        });
    };

    const addImplicitSpecies = (): void => {
        commit((next) => {
            const id = nextId(next.implicitSpecies ?? []);
            (next.implicitSpecies ??= []).push({
                id,
                name: `Implicit-${id}`,
                n: 1e24,
                ...(discontinuous ? { subdomains: volumeSubdomainIds(next) } : {})
            });
        });
    };

    const updateImplicitSpecies = (id: number, updates: { name?: string; n?: number; others?: number[]; subdomains?: number[] }): void => {
        commit((next) => {
            const entry = (next.implicitSpecies ?? []).find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                if (updates.name !== undefined) {
                    entry.name = updates.name;
                }
                if (updates.n !== undefined) {
                    entry.n = updates.n;
                }
                if (updates.others !== undefined) {
                    entry.others = updates.others;
                }
                if (updates.subdomains !== undefined) {
                    entry.subdomains = updates.subdomains;
                }
            }
        });
    };

    const removeImplicitSpecies = (id: number): void => {
        commit((next) => {
            next.implicitSpecies = (next.implicitSpecies ?? []).filter((candidate) => candidate.id !== id);
        });
    };

    const addReaction = (kind: 'arrhenius' | 'generic' | 'base' | 'decay'): void => {
        commit((next) => {
            const id = nextId(next.reactions);
            const first = next.species[0]?.id;
            const volumeId = next.subdomains.find((entry) => entry.kind === 'volume')?.id;
            if (kind === 'arrhenius') {
                next.reactions.push({ id, kind, volumeId, reactantIds: first !== undefined ? [first] : [], k0: 1e-10, eK: 0.5 });
            } else if (kind === 'decay') {
                next.reactions.push({
                    id,
                    kind,
                    volumeId,
                    reactantIds: first !== undefined ? [first] : [],
                    halfLife: TRITIUM_HALF_LIFE_SECONDS
                });
            } else if (kind === 'generic') {
                next.reactions.push({ id, kind, volumeId, reactantIds: first !== undefined ? [first] : [], forwardRate: '' });
            } else {
                next.reactions.push({ id, kind, volumeId, reactantIds: first !== undefined ? [first] : [], reactionRate: '' });
            }
        });
    };

    const updateReaction = (id: number, updates: Partial<FestimReactionExt>): void => {
        commit((next) => {
            const reaction = next.reactions.find((candidate) => candidate.id === id);
            if (reaction !== undefined) {
                Object.assign(reaction, updates);
            }
        });
    };

    const removeReaction = (id: number): void => {
        commit((next) => {
            next.reactions = next.reactions.filter((candidate) => candidate.id !== id);
        });
    };

    const applyTrap = (): void => {
        const mobileId = Number(trapMobileId);
        const volumeId = Number(trapVolumeId);
        const k0 = parseNumberInput(trapK0);
        const eK = parseNumberInput(trapEk);
        const p0 = parseNumberInput(trapP0);
        const eP = parseNumberInput(trapEp);
        const n = parseNumberInput(trapN);
        if (!Number.isInteger(mobileId) || !speciesIdSet.has(mobileId)) {
            return;
        }
        if (!Number.isFinite(k0) || !Number.isFinite(eK) || !Number.isFinite(p0) || !Number.isFinite(eP) || !Number.isFinite(n)) {
            return;
        }
        commit((next) => {
            const trapId = nextId(next.traps ?? []);
            (next.traps ??= []).push({
                id: trapId,
                name: `Trap-${trapId}`,
                mobileSpeciesId: mobileId,
                k0,
                eK,
                p0,
                eP,
                n,
                volumeId:
                    Number.isInteger(volumeId) && volumeId !== 0 ? volumeId : next.subdomains.find((entry) => entry.kind === 'volume')?.id
            });
        });
    };

    const removeTrap = (id: number): void => {
        commit((next) => {
            next.traps = (next.traps ?? []).filter((candidate) => candidate.id !== id);
        });
    };

    return (
        <div className="festim-tab-pane">
            <FestimGuide
                icon="symbol-miscellaneous"
                title="How to build species, traps, and reactions"
                steps={[
                    'Add one mobile species for each diffusing isotope or atom.',
                    'Add a trap when hydrogen is held at immobile sites; the trap builder creates the immobile species and reaction.',
                    'Use reactions for conversion, decay, or surface kinetics; duplicate reactants encode stoichiometry.',
                    'Check the warning badges for paired material keys, reversible-rate rules, and detailed balance.'
                ]}
            >
                Species describe what moves. Traps and reactions describe where it is held or converted. Every boundary condition, source,
                and export refers to a species by id.
            </FestimGuide>
            <NukePanel title="Species">
                {state.species.length === 0 ? (
                    <NukeEmptyState
                        icon="symbol-miscellaneous"
                        title="No species"
                        message="Add mobile species that diffuse or immobile species that evolve only via reactions."
                        hint="A mobile species diffuses with the material D. An immobile species has no diffusion; reactions and sources drive it."
                    >
                        <div className="festim-inline-controls">
                            <Tooltip content="Add a mobile species that diffuses." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button primary festim-action-button"
                                    onClick={() => addSpecies(true)}
                                >
                                    <i className="codicon codicon-add" aria-hidden="true" />
                                    <span className="festim-action-label">Add mobile species</span>
                                </button>
                            </Tooltip>
                            <Tooltip content="Add an immobile (trapped) species." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button"
                                    onClick={() => addSpecies(false)}
                                >
                                    <i className="codicon codicon-add" aria-hidden="true" />
                                    <span className="festim-action-label">Add immobile species</span>
                                </button>
                            </Tooltip>
                        </div>
                    </NukeEmptyState>
                ) : (
                    <React.Fragment>
                        {state.species.map((species) => (
                            <div className="festim-card" key={species.id} data-festim-path={`species.${species.id}`}>
                                <div className="festim-card-header">
                                    <span className="festim-card-title">{species.name}</span>
                                    <Tooltip content={`Remove species ${species.id}.`} position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-icon-button"
                                            aria-label={`Remove species ${species.id}`}
                                            onClick={() => removeSpecies(species.id)}
                                        >
                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        </button>
                                    </Tooltip>
                                </div>
                                <NukeFormRow label="Name" hint="Unique within the project.">
                                    <input
                                        aria-label={`Species ${species.id} name`}
                                        className="theia-input festim-text-input"
                                        type="text"
                                        value={species.name}
                                        onChange={(event) => updateSpecies(species.id, { name: event.target.value })}
                                    />
                                </NukeFormRow>
                                <NukeFormRow
                                    label="Mobility"
                                    hint="Mobile diffuses with the material D; immobile evolves only via reactions/sources."
                                >
                                    <NukeSelect
                                        ariaLabel={`Mobility for species ${species.id}`}
                                        value={species.mobile ? 'mobile' : 'immobile'}
                                        options={[
                                            { value: 'mobile', label: 'Mobile (diffuses)' },
                                            { value: 'immobile', label: 'Immobile (trapped)' }
                                        ]}
                                        onChange={(value) => updateSpecies(species.id, { mobile: value === 'mobile' })}
                                    />
                                </NukeFormRow>
                                {discontinuous &&
                                    speciesSubdomainEditor(
                                        species.name,
                                        species.subdomains ?? [],
                                        (ids) => updateSpecies(species.id, { subdomains: ids }),
                                        `species ${species.id}`
                                    )}
                            </div>
                        ))}
                        <div className="festim-inline-controls">
                            <Tooltip content="Add a mobile species that diffuses." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button"
                                    onClick={() => addSpecies(true)}
                                >
                                    <i className="codicon codicon-add" aria-hidden="true" />
                                    <span className="festim-action-label">Add mobile species</span>
                                </button>
                            </Tooltip>
                            <Tooltip content="Add an immobile (trapped) species." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button"
                                    onClick={() => addSpecies(false)}
                                >
                                    <i className="codicon codicon-add" aria-hidden="true" />
                                    <span className="festim-action-label">Add immobile species</span>
                                </button>
                            </Tooltip>
                        </div>
                    </React.Fragment>
                )}
            </NukePanel>

            <NukePanel title="Implicit species (trap sites)">
                <p className="festim-hint">
                    An implicit species carries the empty trap-site density `n` (`c = n − Σ others`). It obeys no transport equation, is
                    never listed in the solved species, and appears only as a reaction reactant.
                </p>
                {implicitSpecies.length === 0 && (
                    <NukeEmptyState
                        icon="symbol-miscellaneous"
                        title="No implicit species"
                        message="Add the implicit species for the empty trap sites."
                    />
                )}
                {implicitSpecies.map((entry) => (
                    <div className="festim-path-anchor" key={entry.id} data-festim-path={`implicitSpecies.${entry.id}`}>
                        <NukeSection title={`Implicit species ${entry.id}`} icon="symbol-miscellaneous">
                            <div className="festim-card-header">
                                <span className="festim-card-title">{entry.name ?? `Implicit ${entry.id}`}</span>
                                <Tooltip content={`Remove implicit species ${entry.id}.`} position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary festim-icon-button"
                                        aria-label={`Remove implicit species ${entry.id}`}
                                        onClick={() => removeImplicitSpecies(entry.id)}
                                    >
                                        <i className="codicon codicon-trashcan" aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            </div>
                            <NukeFormRow label="Name" hint="Human-readable name.">
                                <input
                                    aria-label={`Implicit species ${entry.id} name`}
                                    className="theia-input festim-text-input"
                                    type="text"
                                    value={entry.name ?? ''}
                                    onChange={(event) => updateImplicitSpecies(entry.id, { name: event.target.value })}
                                />
                            </NukeFormRow>
                            <NukeFormRow
                                label="Trap density n (atoms/m^3)"
                                hint="Float, or a callable over x and t (bulk-only; manifolds need float / callable(x, t))."
                            >
                                <input
                                    aria-label={`Trap density n for implicit species ${entry.id}`}
                                    className="theia-input festim-number-input"
                                    type="text"
                                    inputMode="decimal"
                                    value={numberInputValue(asNumberValue(entry.n))}
                                    onChange={(event) => {
                                        const parsed = parseNumberInput(event.target.value);
                                        if (Number.isFinite(parsed)) {
                                            updateImplicitSpecies(entry.id, { n: parsed });
                                        }
                                    }}
                                />
                            </NukeFormRow>
                            <NukeFormRow
                                label="Others (trapped species)"
                                hint="Concentrations subtracted from n. Leave empty for a constant site density."
                            >
                                {immobileSpeciesOptions.length > 0 ? (
                                    <SearchableMultiSelect
                                        options={immobileSpeciesOptions}
                                        selectedIds={(entry.others ?? []).map(String)}
                                        onChange={(ids) => updateImplicitSpecies(entry.id, { others: ids.map(Number) })}
                                        placeholder="Select trapped species…"
                                        searchPlaceholder="Search species…"
                                        emptyMessage="No immobile species"
                                        maxHeight={180}
                                    />
                                ) : (
                                    <span className="festim-hint">Add an immobile species to subtract occupied trap sites from n.</span>
                                )}
                            </NukeFormRow>
                            {discontinuous &&
                                speciesSubdomainEditor(
                                    entry.name ?? `Implicit species ${entry.id}`,
                                    entry.subdomains ?? [],
                                    (ids) => updateImplicitSpecies(entry.id, { subdomains: ids }),
                                    `implicit species ${entry.id}`
                                )}
                        </NukeSection>
                    </div>
                ))}
                <div className="festim-inline-controls">
                    <Tooltip content="Add an implicit species with empty-site density n." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={addImplicitSpecies}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add implicit species</span>
                        </button>
                    </Tooltip>
                </div>
            </NukePanel>

            <NukePanel title="Traps (McNabb–Foster)">
                <p className="festim-hint">
                    A trap entry equals the explicit triplet — an immobile species, an implicit species for the empty sites, and an
                    Arrhenius reaction linking them — kept as one convenience entry (one per volume for multi-material).
                </p>
                {traps.map((trap) => (
                    <div className="festim-path-anchor" key={trap.id} data-festim-path={`traps.${trap.id}`}>
                        <NukeSection title={`Trap ${trap.id}`} icon="symbol-miscellaneous">
                            <div className="festim-card-header">
                                <span className="festim-card-title">{trap.name ?? `Trap ${trap.id}`}</span>
                                <Tooltip content={`Remove trap ${trap.id}.`} position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary festim-icon-button"
                                        aria-label={`Remove trap ${trap.id}`}
                                        onClick={() => removeTrap(trap.id)}
                                    >
                                        <i className="codicon codicon-trashcan" aria-hidden="true" />
                                    </button>
                                </Tooltip>
                            </div>
                            <p className="festim-hint">
                                Mobile species {state.species.find((species) => species.id === trap.mobileSpeciesId)?.name ?? 'unset'} ·
                                k_0=
                                {trap.k0} / E_k={trap.eK} / p_0={trap.p0} / E_p={trap.eP} · n={trap.n}
                                {trap.volumeId !== undefined && ` · volume ${trap.volumeId}`}
                            </p>
                        </NukeSection>
                    </div>
                ))}
                <NukeFormRow label="Mobile species" hint="Species that fills the traps.">
                    <NukeSelect
                        ariaLabel="Trap mobile species"
                        value={trapMobileId}
                        options={[{ value: '', label: 'Select species...' }, ...speciesOptions]}
                        onChange={setTrapMobileId}
                    />
                </NukeFormRow>
                <NukeFormRow label="Volume" hint="Volume the trap fills.">
                    <NukeSelect
                        ariaLabel="Trap volume"
                        value={trapVolumeId}
                        options={[{ value: '', label: 'Select volume...' }, ...volumeOptions]}
                        onChange={setTrapVolumeId}
                    />
                </NukeFormRow>
                <NukeFormRow label="Trapping k_0 (1/s)" hint="Attempt frequency for k = k_0 exp(-E_k / k_B T).">
                    <input
                        aria-label="Trap k0"
                        className="theia-input festim-number-input"
                        type="text"
                        inputMode="decimal"
                        value={trapK0}
                        onChange={(event) => setTrapK0(event.target.value)}
                    />
                </NukeFormRow>
                <NukeFormRow label="Trapping E_k (eV)" hint="Trapping activation energy.">
                    <input
                        aria-label="Trap Ek"
                        className="theia-input festim-number-input"
                        type="text"
                        inputMode="decimal"
                        value={trapEk}
                        onChange={(event) => setTrapEk(event.target.value)}
                    />
                </NukeFormRow>
                <NukeFormRow label="Detrapping p_0 (1/s)" hint="Attempt frequency for p = p_0 exp(-E_p / k_B T).">
                    <input
                        aria-label="Trap p0"
                        className="theia-input festim-number-input"
                        type="text"
                        inputMode="decimal"
                        value={trapP0}
                        onChange={(event) => setTrapP0(event.target.value)}
                    />
                </NukeFormRow>
                <NukeFormRow label="Detrapping E_p (eV)" hint="Detrapping activation energy.">
                    <input
                        aria-label="Trap Ep"
                        className="theia-input festim-number-input"
                        type="text"
                        inputMode="decimal"
                        value={trapEp}
                        onChange={(event) => setTrapEp(event.target.value)}
                    />
                </NukeFormRow>
                <NukeFormRow label="Trap density n (atoms/m^3)" hint="Total trap-site density.">
                    <input
                        aria-label="Trap n"
                        className="theia-input festim-number-input"
                        type="text"
                        inputMode="decimal"
                        value={trapN}
                        onChange={(event) => setTrapN(event.target.value)}
                    />
                </NukeFormRow>
                <Tooltip content="Add the trap (immobile + implicit + Arrhenius triplet)." position="bottom">
                    <button type="button" className="theia-button secondary festim-action-button" onClick={applyTrap}>
                        <i className="codicon codicon-add" aria-hidden="true" />
                        <span className="festim-action-label">Add trap</span>
                    </button>
                </Tooltip>
            </NukePanel>

            <NukePanel title="Reactions">
                {state.reactions.length === 0 && (
                    <NukeEmptyState
                        icon="symbol-miscellaneous"
                        title="No reaction"
                        message="Add an Arrhenius, generic, base, or decay reaction. Reactions expand internally to particle sources."
                        hint="Duplicate reactants mean stoichiometry: listing a species twice squares its rate (for example 2H)."
                    />
                )}
                {state.reactions.map((entry) => {
                    const reaction = entry as FestimReactionExt;
                    const backwardError = reaction.kind === 'arrhenius' ? validateArrheniusBackward(reaction) : undefined;
                    const mappingFindings =
                        reaction.kind === 'generic' || reaction.kind === 'base'
                            ? validateArgToSpecies(reaction.argToSpecies, speciesIdSet)
                            : [];
                    return (
                        <div className="festim-path-anchor" key={entry.id} data-festim-path={`reactions.${entry.id}`}>
                            <NukeSection title={`Reaction ${entry.id}`} icon="symbol-miscellaneous">
                                <div className="festim-card-header">
                                    <span className="festim-card-title">{entry.kind}</span>
                                    <Tooltip content={`Remove reaction ${entry.id}.`} position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-icon-button"
                                            aria-label={`Remove reaction ${entry.id}`}
                                            onClick={() => removeReaction(entry.id)}
                                        >
                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        </button>
                                    </Tooltip>
                                </div>
                                <NukeFormRow label="Class" hint="Reaction class.">
                                    <NukeSelect
                                        ariaLabel={`Reaction class ${entry.id}`}
                                        value={entry.kind}
                                        options={REACTION_KINDS.map((option) => ({ value: option.value, label: option.label }))}
                                        onChange={(value) => {
                                            commit((next) => {
                                                const found = next.reactions.find((candidate) => candidate.id === entry.id);
                                                if (found !== undefined) {
                                                    found.kind = value as FestimReactionExt['kind'];
                                                    if (found.kind === 'decay' && found.halfLife === undefined) {
                                                        found.halfLife = TRITIUM_HALF_LIFE_SECONDS;
                                                    }
                                                }
                                            });
                                        }}
                                    />
                                </NukeFormRow>
                                <NukeFormRow label="Volume" hint="Volume this reaction acts in.">
                                    <NukeSelect
                                        ariaLabel={`Volume for reaction ${entry.id}`}
                                        value={reaction.volumeId !== undefined ? String(reaction.volumeId) : ''}
                                        options={[{ value: '', label: 'Select volume...' }, ...volumeOptions]}
                                        onChange={(value) =>
                                            updateReaction(entry.id, { volumeId: value === '' ? undefined : Number(value) })
                                        }
                                    />
                                </NukeFormRow>
                                <NukeFormRow
                                    label="Reactants"
                                    hint="Check each reactant species. Listing a species twice means stoichiometry 2 (duplicates squared)."
                                >
                                    <div className="festim-check-list">
                                        {state.species.map((species) => (
                                            <NukeCheckbox
                                                key={species.id}
                                                ariaLabel={`Reactant ${species.name} for reaction ${entry.id}`}
                                                checked={(reaction.reactantIds ?? []).includes(species.id)}
                                                onChange={(checked) => {
                                                    const next = checked
                                                        ? [...(reaction.reactantIds ?? []), species.id]
                                                        : (reaction.reactantIds ?? []).filter((id) => id !== species.id);
                                                    updateReaction(entry.id, { reactantIds: next });
                                                }}
                                            >
                                                {species.name}
                                            </NukeCheckbox>
                                        ))}
                                    </div>
                                </NukeFormRow>
                                {reaction.kind !== 'base' && (
                                    <NukeFormRow
                                        label="Products"
                                        hint="Product species. Empty means the reaction consumes without producing."
                                    >
                                        <div className="festim-check-list">
                                            {state.species.map((species) => (
                                                <NukeCheckbox
                                                    key={species.id}
                                                    ariaLabel={`Product ${species.name} for reaction ${entry.id}`}
                                                    checked={(reaction.productIds ?? []).includes(species.id)}
                                                    onChange={(checked) => {
                                                        const next = checked
                                                            ? [...(reaction.productIds ?? []), species.id]
                                                            : (reaction.productIds ?? []).filter((id) => id !== species.id);
                                                        updateReaction(entry.id, { productIds: next });
                                                    }}
                                                >
                                                    {species.name}
                                                </NukeCheckbox>
                                            ))}
                                        </div>
                                    </NukeFormRow>
                                )}
                                {reaction.kind === 'arrhenius' && (
                                    <React.Fragment>
                                        <NukeFormRow label="Forward k_0 (1/s)" hint="forward = k_0 exp(-E_k / k_B T).">
                                            <input
                                                aria-label={`Reaction ${entry.id} k0`}
                                                className="theia-input festim-number-input"
                                                type="text"
                                                inputMode="decimal"
                                                value={numberInputValue(reaction.k0)}
                                                onChange={(event) => {
                                                    const parsed = parseNumberInput(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        updateReaction(entry.id, { k0: parsed });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                        <NukeFormRow label="Forward E_k (eV)" hint="Forward activation energy.">
                                            <input
                                                aria-label={`Reaction ${entry.id} eK`}
                                                className="theia-input festim-number-input"
                                                type="text"
                                                inputMode="decimal"
                                                value={numberInputValue(reaction.eK)}
                                                onChange={(event) => {
                                                    const parsed = parseNumberInput(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        updateReaction(entry.id, { eK: parsed });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                        <NukeFormRow label="Backward p_0 (1/s)" hint="Required with a product; forbidden without one.">
                                            <input
                                                aria-label={`Reaction ${entry.id} p0`}
                                                className="theia-input festim-number-input"
                                                type="text"
                                                inputMode="decimal"
                                                value={numberInputValue(reaction.p0)}
                                                onChange={(event) => {
                                                    const parsed = parseNumberInput(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        updateReaction(entry.id, { p0: parsed });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                        <NukeFormRow label="Backward E_p (eV)" hint="Backward activation energy.">
                                            <input
                                                aria-label={`Reaction ${entry.id} eP`}
                                                className="theia-input festim-number-input"
                                                type="text"
                                                inputMode="decimal"
                                                value={numberInputValue(reaction.eP)}
                                                onChange={(event) => {
                                                    const parsed = parseNumberInput(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        updateReaction(entry.id, { eP: parsed });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                        {backwardError !== undefined && <p className="festim-error">{backwardError}</p>}
                                    </React.Fragment>
                                )}
                                {reaction.kind === 'generic' && (
                                    <React.Fragment>
                                        <NukeFormRow
                                            label="Forward rate"
                                            hint="Mass-action forward rate (constant, expression string, or callable over x, t, T)."
                                        >
                                            <textarea
                                                aria-label={`Reaction ${entry.id} forward rate`}
                                                className="theia-input festim-mono-input"
                                                rows={2}
                                                value={rateText(reaction.forwardRate)}
                                                onChange={(event) => updateReaction(entry.id, { forwardRate: event.target.value })}
                                            />
                                        </NukeFormRow>
                                        <NukeFormRow
                                            label="Backward rate"
                                            hint="Mass-action backward rate. Empty means the forward direction only."
                                        >
                                            <textarea
                                                aria-label={`Reaction ${entry.id} backward rate`}
                                                className="theia-input festim-mono-input"
                                                rows={2}
                                                value={rateText(reaction.backwardRate)}
                                                onChange={(event) => updateReaction(entry.id, { backwardRate: event.target.value })}
                                            />
                                        </NukeFormRow>
                                    </React.Fragment>
                                )}
                                {reaction.kind === 'base' && (
                                    <NukeFormRow label="Net rate" hint="Net reaction rate R, emitted directly without mass action.">
                                        <textarea
                                            aria-label={`Reaction ${entry.id} net rate`}
                                            className="theia-input festim-mono-input"
                                            rows={2}
                                            value={rateText(reaction.reactionRate)}
                                            onChange={(event) => updateReaction(entry.id, { reactionRate: event.target.value })}
                                        />
                                    </NukeFormRow>
                                )}
                                {(reaction.kind === 'generic' || reaction.kind === 'base') && (
                                    <React.Fragment>
                                        <ArgToSpeciesEditor
                                            speciesOptions={speciesOptions}
                                            mapping={reaction.argToSpecies ?? {}}
                                            onChange={(mapping) => updateReaction(entry.id, { argToSpecies: mapping })}
                                        />
                                        {mappingFindings.map((finding, index) => (
                                            <p key={index} className={finding.severity === 'error' ? 'festim-error' : 'festim-warning'}>
                                                {finding.message}
                                            </p>
                                        ))}
                                    </React.Fragment>
                                )}
                                {reaction.kind === 'decay' && (
                                    <React.Fragment>
                                        <NukeFormRow
                                            label="Half-life (s)"
                                            hint="R = lambda c with lambda = ln(2) / half-life. Must be positive."
                                        >
                                            <input
                                                aria-label={`Reaction ${entry.id} half-life`}
                                                className="theia-input festim-number-input"
                                                type="text"
                                                inputMode="decimal"
                                                value={numberInputValue(reaction.halfLife)}
                                                onChange={(event) => {
                                                    const parsed = parseNumberInput(event.target.value);
                                                    if (Number.isFinite(parsed)) {
                                                        updateReaction(entry.id, { halfLife: parsed });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                        {reaction.halfLife !== undefined && reaction.halfLife <= 0 && (
                                            <p className="festim-error">Half-life must be positive (0 &lt; half-life).</p>
                                        )}
                                        <Tooltip
                                            content="Set the half-life to the tritium preset (3.888e8 s, about 12.3 years)."
                                            position="bottom"
                                        >
                                            <button
                                                type="button"
                                                className="theia-button secondary festim-action-button"
                                                onClick={() => updateReaction(entry.id, { halfLife: TRITIUM_HALF_LIFE_SECONDS })}
                                            >
                                                <i className="codicon codicon-flame" aria-hidden="true" />
                                                <span className="festim-action-label">Use tritium preset (3.888e8 s)</span>
                                            </button>
                                        </Tooltip>
                                    </React.Fragment>
                                )}
                            </NukeSection>
                        </div>
                    );
                })}
                <div className="festim-inline-controls">
                    {REACTION_KINDS.map((option) => (
                        <Tooltip key={option.value} content={`Add a ${option.label}.`} position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={() => addReaction(option.value)}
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

function ArgToSpeciesEditor(props: {
    speciesOptions: Array<{ value: string; label: string }>;
    mapping: Record<string, number>;
    onChange: (mapping: Record<string, number>) => void;
}): React.ReactElement {
    const [argName, setArgName] = React.useState('');
    const [speciesId, setSpeciesId] = React.useState('');
    const entries = Object.entries(props.mapping);
    const setMapping = (next: Record<string, number>): void => props.onChange(next);
    return (
        <div className="festim-card">
            <p className="festim-hint">
                arg_to_species maps callable argument names to species concentrations. Mapping the same argument twice is an error; an
                unused key warns.
            </p>
            {entries.map(([key, targetId]) => (
                <div className="festim-inline-controls" key={key}>
                    <span className="festim-placeholder-value">{key}</span>
                    <NukeSelect
                        ariaLabel={`Species for arg ${key}`}
                        value={String(targetId)}
                        options={props.speciesOptions}
                        onChange={(value) => setMapping({ ...props.mapping, [key]: Number(value) })}
                    />
                    <Tooltip content={`Remove mapping for ${key}.`} position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary festim-icon-button"
                            aria-label={`Remove mapping for ${key}`}
                            onClick={() => {
                                const next = { ...props.mapping };
                                delete next[key];
                                setMapping(next);
                            }}
                        >
                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                        </button>
                    </Tooltip>
                </div>
            ))}
            <div className="festim-inline-controls">
                <input
                    aria-label="arg_to_species argument name"
                    className="theia-input festim-text-input"
                    type="text"
                    value={argName}
                    placeholder="argument name"
                    onChange={(event) => setArgName(event.target.value)}
                />
                <NukeSelect
                    ariaLabel="arg_to_species species"
                    value={speciesId}
                    options={[{ value: '', label: 'Select species...' }, ...props.speciesOptions]}
                    onChange={setSpeciesId}
                />
            </div>
        </div>
    );
}

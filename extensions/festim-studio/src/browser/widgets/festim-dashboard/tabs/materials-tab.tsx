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
 * Materials tab.
 *
 * Edits Arrhenius materials (`D_0`/`E_D` plus `K_S_0`/`E_K_S` under the
 * selected solubility law) in single-species or per-species dict form
 * (keyed by species name; paired maps must share keys exactly), the thermal
 * triple (`thermal_conductivity`, `density`, `heat_capacity`), and the
 * curated fusion library (tungsten, EUROFER97, beryllium, PbLi, SiC — each
 * with a law/units citation; uncurated imports stay user-owned). A direct
 * `D: fem.Function` override stays outside the schema vocabulary and renders
 * as a disabled boundary note.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import {
    NukeDialog,
    NukeEmptyState,
    NukeFormRow,
    NukePanel,
    NukeSection,
    NukeSelect,
    Tooltip
} from 'nuke-essentials/lib/theme/browser/components';
import type { FestimState } from '../../../../common/festim-state-schema';
import type { HtmMaterialCard } from '../../../../common/festim-protocol';
import type { FestimDisplayUnits } from '../../../../common/units';
import { formatQuantity, unitLabel } from '../../../../common/units';
import { applyHtmCardToMaterial, buildHtmMaterial } from '../../../../common/htm-material';
import { HtmMaterialDialog, type HtmMaterialClient } from './htm-material-dialog';
import { FestimGuide } from './festim-guide';
import { UnitAwareNumberField } from './units-field';
import {
    asMaterial,
    asNumberValue,
    FUSION_LIBRARY,
    nextId,
    numberInputValue,
    parseNumberInput,
    validatePairedDictKeys,
    type FusionLibraryEntry
} from './festim-permeation-state';

export interface MaterialsTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
    /** Optional upstream material-library client; the Browse action hides without one. */
    htmClient?: HtmMaterialClient;
}

function isRecord(value: unknown): value is Record<string, number> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Whether a material is authored in per-species dict form. */
function isDictMaterial(material: { d0?: unknown; eD?: unknown; kS0?: unknown; eKS?: unknown }): boolean {
    return isRecord(material.d0) || isRecord(material.eD) || isRecord(material.kS0) || isRecord(material.eKS);
}

export function MaterialsTab(props: MaterialsTabProps): React.ReactElement {
    const state = props.state;
    const [libraryOpen, setLibraryOpen] = React.useState(false);
    const [libraryPick, setLibraryPick] = React.useState<string>(FUSION_LIBRARY[0].id);
    const [htmOpen, setHtmOpen] = React.useState(false);

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        mutator(next);
        props.onChange(next);
    };

    const addMaterial = (): void => {
        commit((next) => {
            const id = nextId(next.materials);
            next.materials.push({
                id,
                name: `Material-${id}`,
                d0: 1e-7,
                eD: 0.5,
                kS0: 1e24,
                eKS: 0.25,
                solubilityLaw: 'sievert'
            });
        });
    };

    const addFromLibrary = (): void => {
        const entry = FUSION_LIBRARY.find((candidate) => candidate.id === libraryPick) ?? FUSION_LIBRARY[0];
        commit((next) => {
            const id = nextId(next.materials);
            const material = {
                id,
                name: entry.name,
                d0: entry.d0,
                eD: entry.eD,
                kS0: entry.kS0,
                eKS: entry.eKS,
                solubilityLaw: entry.solubilityLaw,
                thermalConductivity: entry.thermalConductivity
            };
            const ext = asMaterial(material);
            ext.library = entry.id;
            ext.citation = entry.citation;
            next.materials.push(material);
        });
        setLibraryOpen(false);
    };

    const applyHtmCard = (target: number | 'new', card: HtmMaterialCard): void => {
        commit((next) => {
            if (target === 'new') {
                next.materials.push(buildHtmMaterial(card, nextId(next.materials)));
                return;
            }
            next.materials = next.materials.map((material) => (material.id === target ? applyHtmCardToMaterial(material, card) : material));
        });
        setHtmOpen(false);
    };

    const updateMaterial = (
        id: number,
        updates: {
            name?: string;
            d0?: number | Record<string, number>;
            eD?: number | Record<string, number>;
            kS0?: number | Record<string, number>;
            eKS?: number | Record<string, number>;
            solubilityLaw?: 'sievert' | 'henry' | 'none';
            thermalConductivity?: number;
            density?: number;
            heatCapacity?: number;
        }
    ): void => {
        commit((next) => {
            const material = next.materials.find((candidate) => candidate.id === id);
            if (material !== undefined) {
                Object.assign(material, updates);
            }
        });
    };

    const removeMaterial = (id: number): void => {
        commit((next) => {
            next.materials = next.materials.filter((candidate) => candidate.id !== id);
        });
    };

    return (
        <div className="festim-tab-pane">
            <FestimGuide
                icon="layers"
                title="How to create materials"
                steps={[
                    'Add a material or pick a curated fusion material from the library.',
                    'Optionally browse h_transport_materials and confirm a measured card with its citation.',
                    'Set D_0 and E_D (diffusion) plus K_S_0 and E_K_S (solubility), with the right law (Sievert or Henry).',
                    'Use per-species maps when the material has different values for each species.',
                    'Add thermal conductivity, density, and heat capacity when a heat or coupled problem is present.'
                ]}
            >
                Materials carry the transport and thermal numbers FESTIM needs. The material id links each volume subdomain to these values.
            </FestimGuide>
            <NukePanel title="Materials">
                <div className="festim-inline-controls">
                    <Tooltip content="Add a single-species Arrhenius material." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={addMaterial}>
                            <i className="codicon codicon-add" aria-hidden="true" />
                            <span className="festim-action-label">Add material</span>
                        </button>
                    </Tooltip>
                    <Tooltip content="Pick a curated fusion material with its law/units citation." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={() => setLibraryOpen(true)}>
                            <i className="codicon codicon-library" aria-hidden="true" />
                            <span className="festim-action-label">Fusion library</span>
                        </button>
                    </Tooltip>
                    {props.htmClient !== undefined && (
                        <Tooltip
                            content="Browse the optional h_transport_materials database and confirm a measured card."
                            position="bottom"
                        >
                            <button type="button" className="theia-button secondary festim-action-button" onClick={() => setHtmOpen(true)}>
                                <i className="codicon codicon-database" aria-hidden="true" />
                                <span className="festim-action-label">Browse h_transport_materials</span>
                            </button>
                        </Tooltip>
                    )}
                </div>
                {state.materials.length === 0 ? (
                    <NukeEmptyState
                        icon="layers"
                        title="No material"
                        message="Add a material with its diffusion numbers, or pick a curated fusion material from the library."
                        hint="Tungsten, EUROFER97, beryllium, PbLi, and SiC carry Sievert/Henry law citations; uncurated imports stay user-owned."
                    >
                        <Tooltip content="Pick a curated fusion material with its law/units citation." position="bottom">
                            <button
                                type="button"
                                className="theia-button primary festim-action-button"
                                onClick={() => setLibraryOpen(true)}
                            >
                                <i className="codicon codicon-library" aria-hidden="true" />
                                <span className="festim-action-label">Fusion library</span>
                            </button>
                        </Tooltip>
                        {props.htmClient !== undefined && (
                            <Tooltip
                                content="Browse the optional h_transport_materials database and confirm a measured card."
                                position="bottom"
                            >
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button"
                                    onClick={() => setHtmOpen(true)}
                                >
                                    <i className="codicon codicon-database" aria-hidden="true" />
                                    <span className="festim-action-label">Browse h_transport_materials</span>
                                </button>
                            </Tooltip>
                        )}
                    </NukeEmptyState>
                ) : (
                    <React.Fragment>
                        {state.materials.map((material) => {
                            const dictForm = isDictMaterial(material);
                            const d0 = typeof material.d0 === 'number' ? material.d0 : undefined;
                            const eD = typeof material.eD === 'number' ? material.eD : undefined;
                            const kS0 = typeof material.kS0 === 'number' ? material.kS0 : undefined;
                            const eKS = typeof material.eKS === 'number' ? material.eKS : undefined;
                            const pairError =
                                validatePairedDictKeys(material.d0, material.eD) ?? validatePairedDictKeys(material.kS0, material.eKS);
                            const materialExt = asMaterial(material);
                            return (
                                <div className="festim-path-anchor" key={material.id} data-festim-path={`materials.${material.id}`}>
                                    <NukeSection title={`Material ${material.id}`} icon="layers">
                                        <div className="festim-card-header">
                                            <span className="festim-card-title">{material.name}</span>
                                            <Tooltip content={`Remove material ${material.id}.`} position="bottom">
                                                <button
                                                    type="button"
                                                    className="theia-button secondary festim-icon-button"
                                                    aria-label={`Remove material ${material.id}`}
                                                    onClick={() => removeMaterial(material.id)}
                                                >
                                                    <i className="codicon codicon-trashcan" aria-hidden="true" />
                                                </button>
                                            </Tooltip>
                                        </div>
                                        {dictForm && (
                                            <p className="festim-warning">
                                                Per-species dict values are authored below as species maps. Single-species numbers above
                                                stay untouched; paired maps must share keys exactly. Per-species values stay in SI/canonical
                                                units; display units apply to single-value fields only.
                                            </p>
                                        )}
                                        {pairError !== undefined && <p className="festim-error">{pairError}</p>}
                                        {materialExt.library !== undefined && (
                                            <p className="festim-hint">
                                                Library: {materialExt.library}. Citation: {materialExt.citation ?? '—'}
                                            </p>
                                        )}
                                        {material.diffusivity !== undefined && (
                                            <p className="festim-cfd-diffusivity-note" role="note">
                                                <strong>Diffusivity: CFD checkpoint D_eff</strong> — the generated model reads{' '}
                                                <code>{material.diffusivity.checkpoint.filename}</code>. D_0/E_D stay in the case for the
                                                import calculation and provenance and are not emitted while the override is set.
                                            </p>
                                        )}
                                        <NukeFormRow label="Name" hint="Unique within the project.">
                                            <input
                                                aria-label={`Material ${material.id} name`}
                                                className="theia-input festim-text-input"
                                                type="text"
                                                value={material.name}
                                                onChange={(event) => updateMaterial(material.id, { name: event.target.value })}
                                            />
                                        </NukeFormRow>
                                        <NukeFormRow
                                            label="Arrhenius form"
                                            hint="Single number applies to every species; per-species maps key on species name."
                                        >
                                            <NukeSelect
                                                ariaLabel={`Arrhenius form for material ${material.id}`}
                                                value={dictForm ? 'dict' : 'single'}
                                                options={[
                                                    { value: 'single', label: 'Single-species (floats)' },
                                                    { value: 'dict', label: 'Per-species dict (by species name)' }
                                                ]}
                                                onChange={(value) => {
                                                    if (value === 'single') {
                                                        updateMaterial(material.id, {
                                                            d0: typeof material.d0 === 'number' ? material.d0 : 1e-7,
                                                            eD: typeof material.eD === 'number' ? material.eD : 0.5,
                                                            kS0: typeof material.kS0 === 'number' ? material.kS0 : 1e24,
                                                            eKS: typeof material.eKS === 'number' ? material.eKS : 0.25
                                                        });
                                                    } else if (state.species.length > 0) {
                                                        const speciesName = state.species[0].name;
                                                        updateMaterial(material.id, {
                                                            d0:
                                                                typeof material.d0 === 'number'
                                                                    ? { [speciesName]: material.d0 }
                                                                    : material.d0,
                                                            eD:
                                                                typeof material.eD === 'number'
                                                                    ? { [speciesName]: material.eD }
                                                                    : material.eD,
                                                            kS0:
                                                                typeof material.kS0 === 'number'
                                                                    ? { [speciesName]: material.kS0 }
                                                                    : material.kS0,
                                                            eKS:
                                                                typeof material.eKS === 'number'
                                                                    ? { [speciesName]: material.eKS }
                                                                    : material.eKS
                                                        });
                                                    }
                                                }}
                                            />
                                        </NukeFormRow>
                                        {dictForm ? (
                                            <DictMaterialEditor
                                                speciesNames={state.species.map((entry) => entry.name)}
                                                d0={material.d0}
                                                eD={material.eD}
                                                kS0={material.kS0}
                                                eKS={material.eKS}
                                                onChange={(updates) => updateMaterial(material.id, updates)}
                                            />
                                        ) : (
                                            <React.Fragment>
                                                <UnitAwareNumberField
                                                    label="Diffusion D_0"
                                                    ariaLabel={`Material ${material.id} D0`}
                                                    quantity="diffusion"
                                                    displayUnits={state.displayUnits}
                                                    value={d0}
                                                    hint="Pre-exponential; D = D_0 exp(-E_D / k_B T)."
                                                    onChange={(value) => updateMaterial(material.id, { d0: value })}
                                                />
                                                <UnitAwareNumberField
                                                    label="Diffusion E_D"
                                                    ariaLabel={`Material ${material.id} ED`}
                                                    quantity="energy"
                                                    displayUnits={state.displayUnits}
                                                    value={eD}
                                                    hint="Activation energy; stored in eV (FESTIM's unit)."
                                                    onChange={(value) => updateMaterial(material.id, { eD: value })}
                                                />
                                            </React.Fragment>
                                        )}
                                        <NukeFormRow
                                            label="Solubility law"
                                            hint="Sievert: P=(c/K_S)^2 (atoms); Henry: P=c/K_H (molecules). Record the law and species with every library value."
                                        >
                                            <Tooltip
                                                content="A Sievert solubility cannot be converted to a Henry solubility by a constant factor."
                                                position="bottom"
                                            >
                                                <NukeSelect
                                                    ariaLabel={`Solubility law for material ${material.id}`}
                                                    value={material.solubilityLaw ?? 'none'}
                                                    options={[
                                                        { value: 'sievert', label: 'Sievert (P=(c/K_S)^2)' },
                                                        { value: 'henry', label: 'Henry (P=c/K_H)' },
                                                        { value: 'none', label: 'None (no interface use)' }
                                                    ]}
                                                    onChange={(value) =>
                                                        updateMaterial(material.id, {
                                                            solubilityLaw: value as 'sievert' | 'henry' | 'none'
                                                        })
                                                    }
                                                />
                                            </Tooltip>
                                        </NukeFormRow>
                                        {dictForm ? (
                                            <DictSolubilityEditor
                                                speciesNames={state.species.map((entry) => entry.name)}
                                                kS0={material.kS0}
                                                eKS={material.eKS}
                                                onChange={(updates) => updateMaterial(material.id, updates)}
                                            />
                                        ) : (
                                            <React.Fragment>
                                                <NukeFormRow
                                                    label="Solubility K_S_0 (m^-3 Pa^-0.5)"
                                                    hint="Sievert pre-exponential; K_S = K_S_0 exp(-E_K_S / k_B T)."
                                                >
                                                    <input
                                                        aria-label={`Material ${material.id} KS0`}
                                                        className="theia-input festim-number-input"
                                                        type="text"
                                                        inputMode="decimal"
                                                        value={numberInputValue(kS0)}
                                                        onChange={(event) => {
                                                            const parsed = parseNumberInput(event.target.value);
                                                            if (Number.isFinite(parsed)) {
                                                                updateMaterial(material.id, { kS0: parsed });
                                                            }
                                                        }}
                                                    />
                                                </NukeFormRow>
                                                <UnitAwareNumberField
                                                    label="Solubility E_K_S"
                                                    ariaLabel={`Material ${material.id} EKS`}
                                                    quantity="energy"
                                                    displayUnits={state.displayUnits}
                                                    value={eKS}
                                                    hint="Solubility activation energy; stored in eV (FESTIM's unit)."
                                                    onChange={(value) => updateMaterial(material.id, { eKS: value })}
                                                />
                                            </React.Fragment>
                                        )}
                                        <UnitAwareNumberField
                                            label="Thermal conductivity"
                                            ariaLabel={`Material ${material.id} thermal conductivity`}
                                            quantity="thermalConductivity"
                                            displayUnits={state.displayUnits}
                                            value={asNumberValue(material.thermalConductivity)}
                                            placeholder="173"
                                            hint="Lambda. Required by the heat problem."
                                            onChange={(value) => updateMaterial(material.id, { thermalConductivity: value })}
                                        />
                                        <UnitAwareNumberField
                                            label="Density"
                                            ariaLabel={`Material ${material.id} density`}
                                            quantity="density"
                                            displayUnits={state.displayUnits}
                                            value={asNumberValue(material.density)}
                                            placeholder="19300"
                                            hint="Rho. Required for transient heat problems."
                                            onChange={(value) => updateMaterial(material.id, { density: value })}
                                        />
                                        <UnitAwareNumberField
                                            label="Heat capacity"
                                            ariaLabel={`Material ${material.id} heat capacity`}
                                            quantity="heatCapacity"
                                            displayUnits={state.displayUnits}
                                            value={asNumberValue(material.heatCapacity)}
                                            placeholder="250"
                                            hint="C_p. Required for transient heat problems."
                                            onChange={(value) => updateMaterial(material.id, { heatCapacity: value })}
                                        />
                                        <p className="festim-hint">
                                            A direct `D: fem.Function` override stays outside the schema vocabulary: use the Arrhenius pairs
                                            here, or hand-edit the generated `model.py` as an escape hatch.
                                        </p>
                                    </NukeSection>
                                </div>
                            );
                        })}
                    </React.Fragment>
                )}
            </NukePanel>

            {libraryOpen && (
                <NukeDialog
                    title="Fusion material library"
                    onClose={() => setLibraryOpen(false)}
                    footer={
                        <div className="festim-inline-controls">
                            <Tooltip content="Add the picked library material to the project." position="bottom">
                                <button type="button" className="theia-button primary festim-action-button" onClick={addFromLibrary}>
                                    <i className="codicon codicon-add" aria-hidden="true" />
                                    <span className="festim-action-label">Add material</span>
                                </button>
                            </Tooltip>
                            <Tooltip content="Close without adding." position="bottom">
                                <button
                                    type="button"
                                    className="theia-button secondary festim-action-button"
                                    onClick={() => setLibraryOpen(false)}
                                >
                                    <span className="festim-action-label">Close</span>
                                </button>
                            </Tooltip>
                        </div>
                    }
                >
                    <NukeFormRow
                        label="Material"
                        hint="Each entry carries its solubility law and units citation. Uncurated imports stay user-owned."
                    >
                        <NukeSelect
                            ariaLabel="Fusion library pick"
                            value={libraryPick}
                            options={FUSION_LIBRARY.map((entry) => ({ value: entry.id, label: entry.name }))}
                            onChange={setLibraryPick}
                        />
                    </NukeFormRow>
                    {FUSION_LIBRARY.filter((entry) => entry.id === libraryPick).map((entry) => (
                        <LibraryCitation key={entry.id} entry={entry} displayUnits={state.displayUnits} />
                    ))}
                </NukeDialog>
            )}

            {htmOpen && props.htmClient !== undefined && (
                <HtmMaterialDialog
                    client={props.htmClient}
                    materials={state.materials}
                    displayUnits={state.displayUnits}
                    onApply={applyHtmCard}
                    onClose={() => setHtmOpen(false)}
                />
            )}
        </div>
    );
}

function LibraryCitation(props: { entry: FusionLibraryEntry; displayUnits?: FestimDisplayUnits }): React.ReactElement {
    const entry = props.entry;
    const energyUnit = unitLabel('energy', props.displayUnits);
    return (
        <div className="festim-card">
            <p className="festim-placeholder-value">{entry.citation}</p>
            <p className="festim-hint">
                Starting values: D_0 = {entry.d0} m²/s, E_D = {formatQuantity('energy', entry.eD, props.displayUnits)} {energyUnit}, K_S_0 ={' '}
                {entry.kS0}, E_K_S = {formatQuantity('energy', entry.eKS, props.displayUnits)} {energyUnit}, thermal conductivity{' '}
                {entry.thermalConductivity} W/m/K.
            </p>
        </div>
    );
}

function DictMaterialEditor(props: {
    speciesNames: string[];
    d0?: number | Record<string, number>;
    eD?: number | Record<string, number>;
    kS0?: number | Record<string, number>;
    eKS?: number | Record<string, number>;
    onChange: (updates: { d0?: Record<string, number>; eD?: Record<string, number> }) => void;
}): React.ReactElement {
    const names = Object.keys(isRecord(props.d0) ? props.d0 : {});
    const list = names.length > 0 ? names : props.speciesNames;
    if (list.length === 0) {
        return <p className="festim-warning">Add a species first; dict maps key on species name.</p>;
    }
    return (
        <React.Fragment>
            {list.map((name) => (
                <div className="festim-inline-controls" key={name}>
                    <span className="festim-placeholder-value">{name}</span>
                    <input
                        aria-label={`D0 for ${name}`}
                        className="theia-input festim-number-input"
                        type="text"
                        inputMode="decimal"
                        value={numberInputValue(isRecord(props.d0) ? props.d0[name] : undefined)}
                        placeholder="D_0"
                        onChange={(event) => {
                            const parsed = parseNumberInput(event.target.value);
                            if (Number.isFinite(parsed)) {
                                props.onChange({ d0: { ...(isRecord(props.d0) ? props.d0 : {}), [name]: parsed } });
                            }
                        }}
                    />
                    <input
                        aria-label={`ED for ${name}`}
                        className="theia-input festim-number-input"
                        type="text"
                        inputMode="decimal"
                        value={numberInputValue(isRecord(props.eD) ? props.eD[name] : undefined)}
                        placeholder="E_D"
                        onChange={(event) => {
                            const parsed = parseNumberInput(event.target.value);
                            if (Number.isFinite(parsed)) {
                                props.onChange({ eD: { ...(isRecord(props.eD) ? props.eD : {}), [name]: parsed } });
                            }
                        }}
                    />
                </div>
            ))}
            <p className="festim-hint">
                Per-species D_0 / E_D columns (m²/s, eV). Paired maps must share keys exactly. Per-species values stay in SI/canonical
                units; no display conversion is applied.
            </p>
        </React.Fragment>
    );
}

function DictSolubilityEditor(props: {
    speciesNames: string[];
    kS0?: number | Record<string, number>;
    eKS?: number | Record<string, number>;
    onChange: (updates: { kS0?: Record<string, number>; eKS?: Record<string, number> }) => void;
}): React.ReactElement {
    const names = Object.keys(isRecord(props.kS0) ? props.kS0 : {});
    const list = names.length > 0 ? names : props.speciesNames;
    if (list.length === 0) {
        return <p className="festim-warning">Add a species first; dict maps key on species name.</p>;
    }
    return (
        <React.Fragment>
            {list.map((name) => (
                <div className="festim-inline-controls" key={name}>
                    <span className="festim-placeholder-value">{name}</span>
                    <input
                        aria-label={`KS0 for ${name}`}
                        className="theia-input festim-number-input"
                        type="text"
                        inputMode="decimal"
                        value={numberInputValue(isRecord(props.kS0) ? props.kS0[name] : undefined)}
                        placeholder="K_S_0"
                        onChange={(event) => {
                            const parsed = parseNumberInput(event.target.value);
                            if (Number.isFinite(parsed)) {
                                props.onChange({ kS0: { ...(isRecord(props.kS0) ? props.kS0 : {}), [name]: parsed } });
                            }
                        }}
                    />
                    <input
                        aria-label={`EKS for ${name}`}
                        className="theia-input festim-number-input"
                        type="text"
                        inputMode="decimal"
                        value={numberInputValue(isRecord(props.eKS) ? props.eKS[name] : undefined)}
                        placeholder="E_K_S"
                        onChange={(event) => {
                            const parsed = parseNumberInput(event.target.value);
                            if (Number.isFinite(parsed)) {
                                props.onChange({ eKS: { ...(isRecord(props.eKS) ? props.eKS : {}), [name]: parsed } });
                            }
                        }}
                    />
                </div>
            ))}
            <p className="festim-hint">
                Per-species K_S_0 / E_K_S columns (m⁻³ Pa⁻⁰·⁵, eV). Paired maps must share keys exactly. Solubility units do not convert to
                mol; these columns stay SI/canonical.
            </p>
        </React.Fragment>
    );
}

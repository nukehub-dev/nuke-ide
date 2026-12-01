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
// 3. Neither the name of the copyright holder nor the names of its
//    contributors may be used to endorse or promote products derived from
//    this software without specific prior written permission.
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
 * h_transport_materials browse dialog for the Materials tab.
 *
 * Search upstream materials, inspect every measured property entry with its
 * citation/isotope/units, explicitly choose diffusivity and solubility entries
 * when more than one exists, preview the bounded card, then apply it to a new
 * or existing material. The curated `FUSION_LIBRARY` stays the offline default;
 * nothing is applied automatically and a missing package shows an install
 * suggestion instead of a crash.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import {
    NukeDialog,
    NukeEmptyState,
    NukeFormRow,
    NukeSearchInput,
    NukeSelect,
    Tooltip
} from 'nuke-essentials/lib/theme/browser/components';
import type { FestimMaterial } from '../../../../common/festim-state-schema';
import type {
    HtmListRequest,
    HtmListResult,
    HtmMaterialCard,
    HtmMaterialCardRequest,
    HtmMaterialCardResult,
    HtmPropertiesRequest,
    HtmPropertiesResult,
    HtmPropertyEntry
} from '../../../../common/festim-protocol';
import type { FestimDisplayUnits } from '../../../../common/units';
import { formatQuantity, unitLabel } from '../../../../common/units';
import { validateHtmMaterialCard } from '../../../../common/htm-material';
import './htm-material.css';

/** Minimal RPC surface the browse dialog needs. */
export interface HtmMaterialClient {
    listHtmMaterials(request: HtmListRequest): Promise<HtmListResult>;
    listHtmProperties(request: HtmPropertiesRequest): Promise<HtmPropertiesResult>;
    getHtmMaterialCard(request: HtmMaterialCardRequest): Promise<HtmMaterialCardResult>;
}

export interface HtmMaterialDialogProps {
    client: HtmMaterialClient;
    materials: readonly FestimMaterial[];
    defaultTarget?: number | 'new';
    displayUnits?: FestimDisplayUnits;
    onApply: (target: number | 'new', card: HtmMaterialCard) => void;
    onClose: () => void;
}

/** Presentational browse state, exported for a dependency-free render test. */
export interface HtmMaterialPanelProps {
    query: string;
    list?: HtmListResult;
    listLoading?: boolean;
    selectedMaterial?: string;
    properties?: HtmPropertiesResult;
    propertiesLoading?: boolean;
    diffusivityId?: string;
    solubilityId?: string;
    card?: HtmMaterialCardResult;
    cardLoading?: boolean;
    target: number | 'new';
    materials: readonly FestimMaterial[];
    displayUnits?: FestimDisplayUnits;
    error?: string;
    onQueryChange: (query: string) => void;
    onSelectMaterial: (material: string) => void;
    onSelectDiffusivity: (id: string) => void;
    onSelectSolubility: (id: string) => void;
    onTargetChange: (target: number | 'new') => void;
}

const DEFAULT_INSTALL_HINT = 'python -m pip install "h-transport-materials>=0.18,<0.19"';

function scientific(value: number | null | undefined): string {
    return typeof value === 'number' && Number.isFinite(value) ? value.toExponential(3) : '—';
}

function entrySummary(entry: HtmPropertyEntry, displayUnits?: FestimDisplayUnits): string {
    const energyUnit = unitLabel('energy', displayUnits);
    const preExp = `${scientific(entry.preExp)} ${entry.units?.preExp ?? ''}`.trim();
    const energy =
        typeof entry.actEnergy === 'number' && Number.isFinite(entry.actEnergy)
            ? `${formatQuantity('energy', entry.actEnergy, displayUnits)} ${energyUnit}`
            : '—';
    return `${preExp} · ${energy}`;
}

function entryLabel(entry: HtmPropertyEntry): string {
    const details = [entry.author, entry.year, entry.isotope ? `isotope ${entry.isotope}` : undefined].filter(
        (part) => part !== undefined && part !== ''
    );
    return details.length > 0 ? details.join(' · ') : entry.source;
}

/** The dialog body: search, material list, property picks, and card preview. */
export function HtmMaterialPanel(props: HtmMaterialPanelProps): React.ReactElement {
    const list = props.list;
    const properties = props.properties;
    const card = props.card?.card;
    const issues = validateHtmMaterialCard(card);
    const missingPackage = list?.missingPackage ?? properties?.missingPackage;
    const installHint = list?.installHint ?? properties?.installHint ?? DEFAULT_INSTALL_HINT;
    const targetOptions = [
        { value: 'new', label: 'New material' },
        ...props.materials.map((material) => ({ value: String(material.id), label: `Material ${material.id}: ${material.name}` }))
    ];
    return (
        <div className="festim-htm-dialog">
            <p className="festim-hint">
                Optional source: <code>h_transport_materials</code> keeps measured ranges and multiple sources. Pick one diffusivity and one
                solubility entry; nothing is averaged or derived. The curated Fusion library stays available offline.
            </p>
            {props.error !== undefined && <p className="festim-error">{props.error}</p>}
            {missingPackage !== undefined ? (
                <div className="festim-htm-missing" role="status">
                    <NukeEmptyState
                        icon="library"
                        title="h_transport_materials is not installed"
                        message="Install the optional package in the selected Python environment to browse upstream cards."
                        hint="The Fusion library and every existing material keep working without it."
                    >
                        <code className="festim-htm-install">{installHint}</code>
                    </NukeEmptyState>
                </div>
            ) : (
                <div className="festim-htm-grid">
                    <div className="festim-htm-column">
                        <NukeSearchInput
                            value={props.query}
                            onChange={props.onQueryChange}
                            placeholder="Search materials (for example tungsten)"
                            ariaLabel="Search h_transport_materials"
                        />
                        {props.listLoading === true ? (
                            <p className="festim-hint" role="status">
                                Loading materials…
                            </p>
                        ) : (
                            <ul className="festim-htm-material-list" aria-label="h_transport_materials materials">
                                {(list?.materials ?? []).map((material) => (
                                    <li key={material.name}>
                                        <button
                                            type="button"
                                            className={`festim-htm-material${
                                                props.selectedMaterial === material.name ? ' is-selected' : ''
                                            }`}
                                            aria-pressed={props.selectedMaterial === material.name}
                                            onClick={() => props.onSelectMaterial(material.name)}
                                        >
                                            <span className="festim-htm-material-name">{material.name}</span>
                                            <span className="festim-htm-material-counts">
                                                {material.diffusivities} D · {material.solubilities} K
                                                {material.permeabilities > 0 ? ` · ${material.permeabilities} P` : ''}
                                            </span>
                                            {!material.cardable && <span className="festim-htm-badge">No complete card</span>}
                                        </button>
                                    </li>
                                ))}
                                {(list?.materials ?? []).length === 0 && <li className="festim-hint">No matching material.</li>}
                            </ul>
                        )}
                        {list?.truncated === true && <p className="festim-hint">More materials match; refine the search.</p>}
                    </div>
                    <div className="festim-htm-column festim-htm-properties">
                        {props.selectedMaterial === undefined ? (
                            <p className="festim-hint">Select a material to inspect its measured entries.</p>
                        ) : props.propertiesLoading === true ? (
                            <p className="festim-hint" role="status">
                                Loading property entries…
                            </p>
                        ) : properties?.success === true ? (
                            <React.Fragment>
                                <h3>{properties.material}</h3>
                                {properties.cardReady !== true && (
                                    <p className="festim-warning">
                                        This material has no matching diffusivity/solubility pair, so a complete card cannot be built.
                                        Permeability stays listed for reference only.
                                    </p>
                                )}
                                <PropertyChoice
                                    title="Diffusivity"
                                    entries={properties.diffusivities ?? []}
                                    selectedId={props.diffusivityId}
                                    displayUnits={props.displayUnits}
                                    onSelect={props.onSelectDiffusivity}
                                />
                                <PropertyChoice
                                    title="Solubility"
                                    entries={properties.solubilities ?? []}
                                    selectedId={props.solubilityId}
                                    displayUnits={props.displayUnits}
                                    onSelect={props.onSelectSolubility}
                                />
                                <PermeabilityList entries={properties.permeabilities ?? []} displayUnits={props.displayUnits} />
                            </React.Fragment>
                        ) : (
                            <p className="festim-error">{properties?.error ?? 'Property entries could not be read.'}</p>
                        )}
                    </div>
                </div>
            )}

            {props.selectedMaterial !== undefined && missingPackage === undefined && (
                <div className="festim-htm-apply">
                    <NukeFormRow label="Apply card to" hint="New material or replace the Arrhenius values of an existing one.">
                        <NukeSelect
                            ariaLabel="Apply h_transport_materials card to"
                            value={String(props.target)}
                            options={targetOptions}
                            onChange={(value) => props.onTargetChange(value === 'new' ? 'new' : Number(value))}
                        />
                    </NukeFormRow>
                    {props.cardLoading === true ? (
                        <p className="festim-hint" role="status">
                            Building card…
                        </p>
                    ) : props.card !== undefined && props.card.success !== true ? (
                        <p className="festim-error">{props.card.error ?? 'The card cannot be built from the selected entries.'}</p>
                    ) : card !== undefined ? (
                        <CardPreview card={card} displayUnits={props.displayUnits} issues={issues} />
                    ) : (
                        <p className="festim-hint">Select one diffusivity and one solubility entry to preview the card.</p>
                    )}
                </div>
            )}
        </div>
    );
}

function PropertyChoice(props: {
    title: string;
    entries: readonly HtmPropertyEntry[];
    selectedId?: string;
    displayUnits?: FestimDisplayUnits;
    onSelect: (id: string) => void;
}): React.ReactElement {
    return (
        <section className="festim-htm-property-group" aria-label={props.title}>
            <h4>
                {props.title}
                <span className="festim-htm-property-count">{props.entries.length}</span>
            </h4>
            {props.entries.length === 0 ? (
                <p className="festim-hint">No {props.title.toLowerCase()} entry.</p>
            ) : (
                props.entries.map((entry) => (
                    <label key={entry.id} className={`festim-htm-property${props.selectedId === entry.id ? ' is-selected' : ''}`}>
                        <input
                            type="radio"
                            name={`htm-${entry.property}`}
                            checked={props.selectedId === entry.id}
                            onChange={() => props.onSelect(entry.id)}
                        />
                        <span className="festim-htm-property-body">
                            <span className="festim-htm-property-head">
                                <span>{entryLabel(entry)}</span>
                                {entry.law !== null && entry.law !== undefined && <span className="festim-htm-badge">{entry.law}</span>}
                            </span>
                            <span className="festim-htm-property-value">{entrySummary(entry, props.displayUnits)}</span>
                            <span className="festim-htm-property-citation">{entry.citation}</span>
                        </span>
                    </label>
                ))
            )}
        </section>
    );
}

function PermeabilityList(props: { entries: readonly HtmPropertyEntry[]; displayUnits?: FestimDisplayUnits }): React.ReactElement | null {
    if (props.entries.length === 0) {
        return null;
    }
    return (
        <section className="festim-htm-property-group" aria-label="Permeability (reference)">
            <h4>
                Permeability (reference)
                <span className="festim-htm-property-count">{props.entries.length}</span>
            </h4>
            <p className="festim-hint">Permeability (P = D · K) stays informational; the material form uses the D and K entries above.</p>
            {props.entries.map((entry) => (
                <div className="festim-htm-property" key={entry.id}>
                    <span className="festim-htm-property-body">
                        <span className="festim-htm-property-head">{entryLabel(entry)}</span>
                        <span className="festim-htm-property-value">{entrySummary(entry, props.displayUnits)}</span>
                        <span className="festim-htm-property-citation">{entry.citation}</span>
                    </span>
                </div>
            ))}
        </section>
    );
}

function CardPreview(props: { card: HtmMaterialCard; displayUnits?: FestimDisplayUnits; issues: readonly string[] }): React.ReactElement {
    const energyUnit = unitLabel('energy', props.displayUnits);
    return (
        <div className="festim-card festim-htm-preview">
            <p className="festim-card-title">
                {props.card.name} <span className="festim-htm-badge">{props.card.source}</span>
            </p>
            <p className="festim-placeholder-value">
                D_0 {scientific(props.card.d0)} m²/s · E_D {formatQuantity('energy', props.card.eD, props.displayUnits)} {energyUnit} ·
                K_S_0 {scientific(props.card.kS0)} {props.card.solubilityLaw === 'sievert' ? 'm⁻³ Pa⁻⁰·⁵' : 'm⁻³ Pa⁻¹'} · E_K_S{' '}
                {formatQuantity('energy', props.card.eKS, props.displayUnits)} {energyUnit}
                {props.card.thermalConductivity !== undefined ? ` · λ ${scientific(props.card.thermalConductivity)} W/m/K` : ''}
            </p>
            {props.card.citations.map((citation) => (
                <p className="festim-htm-property-citation" key={citation}>
                    {citation}
                </p>
            ))}
            {(props.card.warnings ?? []).map((warning) => (
                <p className="festim-hint" key={warning}>
                    {warning}
                </p>
            ))}
            {props.issues.length > 0 && <p className="festim-error">{props.issues.join(' ')}</p>}
        </div>
    );
}

interface HtmDialogState {
    query: string;
    list?: HtmListResult;
    listLoading: boolean;
    selectedMaterial?: string;
    properties?: HtmPropertiesResult;
    propertiesLoading: boolean;
    diffusivityId?: string;
    solubilityId?: string;
    card?: HtmMaterialCardResult;
    cardLoading: boolean;
    target: number | 'new';
    error?: string;
}

/** Stateful dialog: debounced search, lazy property reads, and explicit apply. */
export function HtmMaterialDialog(props: HtmMaterialDialogProps): React.ReactElement {
    const [state, setState] = React.useState<HtmDialogState>(() => ({
        query: '',
        listLoading: true,
        propertiesLoading: false,
        cardLoading: false,
        target: props.defaultTarget ?? 'new'
    }));
    const selectionToken = React.useRef(0);
    const update = (patch: Partial<HtmDialogState>): void => setState((current) => ({ ...current, ...patch }));

    React.useEffect(() => {
        let cancelled = false;
        const timer = window.setTimeout(() => {
            props.client
                .listHtmMaterials({ query: state.query })
                .then((list) => {
                    if (!cancelled) {
                        update({
                            list,
                            listLoading: false,
                            error: list.success || list.missingPackage !== undefined ? undefined : list.error
                        });
                    }
                })
                .catch((error: unknown) => {
                    if (!cancelled) {
                        update({ listLoading: false, error: error instanceof Error ? error.message : String(error) });
                    }
                });
        }, 200);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
        // The client is a stable injected service; the query drives the search.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.query, props.client]);

    const selectMaterial = async (material: string): Promise<void> => {
        const token = ++selectionToken.current;
        update({
            selectedMaterial: material,
            properties: undefined,
            propertiesLoading: true,
            diffusivityId: undefined,
            solubilityId: undefined,
            card: undefined,
            error: undefined
        });
        try {
            const properties = await props.client.listHtmProperties({ material });
            if (token !== selectionToken.current) {
                return;
            }
            const diffusivities = properties.diffusivities ?? [];
            const solubilities = properties.solubilities ?? [];
            update({
                properties,
                propertiesLoading: false,
                diffusivityId: diffusivities.length === 1 ? diffusivities[0].id : undefined,
                solubilityId: solubilities.length === 1 ? solubilities[0].id : undefined,
                error: properties.success || properties.missingPackage !== undefined ? undefined : properties.error
            });
        } catch (error) {
            if (token === selectionToken.current) {
                update({ propertiesLoading: false, error: error instanceof Error ? error.message : String(error) });
            }
        }
    };

    React.useEffect(() => {
        if (state.selectedMaterial === undefined || state.diffusivityId === undefined || state.solubilityId === undefined) {
            update({ card: undefined, cardLoading: false });
            return;
        }
        let cancelled = false;
        update({ cardLoading: true });
        props.client
            .getHtmMaterialCard({
                material: state.selectedMaterial,
                diffusivityId: state.diffusivityId,
                solubilityId: state.solubilityId
            })
            .then((card) => {
                if (!cancelled) {
                    update({ card, cardLoading: false, error: card.success ? undefined : card.error });
                }
            })
            .catch((error: unknown) => {
                if (!cancelled) {
                    update({ cardLoading: false, error: error instanceof Error ? error.message : String(error) });
                }
            });
        return () => {
            cancelled = true;
        };
        // The selection drives the preview; the client is stable.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.selectedMaterial, state.diffusivityId, state.solubilityId, props.client]);

    const card = state.card?.card;
    const canApply = card !== undefined && validateHtmMaterialCard(card).length === 0;

    const apply = (): void => {
        if (card !== undefined && canApply) {
            props.onApply(state.target, card);
            props.onClose();
        }
    };

    return (
        <NukeDialog
            title="Browse h_transport_materials"
            onClose={props.onClose}
            className="festim-htm-dialog-box"
            maxWidth={860}
            footer={
                <div className="festim-inline-controls">
                    <Tooltip content="Write the previewed card into the selected material form." position="bottom">
                        <button type="button" className="theia-button primary festim-action-button" disabled={!canApply} onClick={apply}>
                            <i className="codicon codicon-check" aria-hidden="true" />
                            <span className="festim-action-label">Use values</span>
                        </button>
                    </Tooltip>
                    <Tooltip content="Close without changing any material." position="bottom">
                        <button type="button" className="theia-button secondary festim-action-button" onClick={props.onClose}>
                            <span className="festim-action-label">Close</span>
                        </button>
                    </Tooltip>
                </div>
            }
        >
            <HtmMaterialPanel
                query={state.query}
                list={state.list}
                listLoading={state.listLoading}
                selectedMaterial={state.selectedMaterial}
                properties={state.properties}
                propertiesLoading={state.propertiesLoading}
                diffusivityId={state.diffusivityId}
                solubilityId={state.solubilityId}
                card={state.card}
                cardLoading={state.cardLoading}
                target={state.target}
                materials={props.materials}
                displayUnits={props.displayUnits}
                error={state.error}
                onQueryChange={(query) => update({ query, listLoading: true })}
                onSelectMaterial={(material) => void selectMaterial(material)}
                onSelectDiffusivity={(diffusivityId) => update({ diffusivityId })}
                onSelectSolubility={(solubilityId) => update({ solubilityId })}
                onTargetChange={(target) => update({ target })}
            />
        </NukeDialog>
    );
}

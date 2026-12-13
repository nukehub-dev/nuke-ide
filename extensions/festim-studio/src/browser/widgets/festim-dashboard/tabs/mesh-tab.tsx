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
 * Mesh tab for the 1D permeation dashboard.
 *
 * Edits the 1D mesh (vertices, graded-refinement presets, disconnected blocks,
 * coordinate system with the spherical/cylindrical restrictions) and the 1D
 * volume/surface subdomain borders and positions, plus 2D/3D ingestion:
 * `MeshFromXDMF` (volume/facet files and tag names) and a DOLFINx `Mesh`
 * (external mesh variable plus coordinate-predicate locators), with the
 * persisted `regionLinks` audit. All edits flow through the state manager as
 * a committed state copy; the tab never solves physics.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import {
    NukeBadge,
    NukeEmptyState,
    NukeFormRow,
    NukePanel,
    NukeSection,
    NukeSelect,
    Tooltip
} from 'nuke-essentials/lib/theme/browser/components';
import type { FestimLocator, FestimState, FestimSubdomain } from '../../../../common/festim-state-schema';
import { cfdImportOf } from '../../../../common/festim-state-schema';
import {
    computeFestimCoverage,
    coverageSurfaceTarget,
    coverageVolumeTarget,
    type FestimCoverageTarget,
    type FestimSurfaceCoverage,
    type FestimVolumeCoverage
} from '../../../../common/coverage';
import { FestimGuide } from './festim-guide';
import type { FestimFindingTarget } from './validation-navigation';
import { unitLabel } from '../../../../common/units';
import { CadUnitScaleNote, CoordinateSystemGuide } from './coordinate-system-guide';
import { UnitAwareNumberField, UnitNumberInput } from './units-field';
import {
    coordinateSystemHint,
    DISCONNECTED_BLOCK_GAP_HINT,
    DOLFINX_NO_LOCATOR_NOTE,
    displayMeshEntry,
    ensureMeshEntry,
    generateLinearVertices,
    generateUniformVertices,
    locatorFallbackFinding,
    LOCATOR_KINDS,
    materialLabel,
    meshKindOf,
    nextId,
    numberInputValue,
    parseNumberInput,
    readMeshVertices,
    REGION_LINKS_STABILITY_NOTE,
    regionLinksAudit,
    regionLinksOf,
    validateBlocks,
    validateCoordinateSystem,
    validateLocator,
    validateMeshBlock,
    validateMeshKindCoords,
    validateMeshVertices,
    validateXdmfMesh,
    XDMF_TAG_PRESETS,
    XDMF_TAG_VALUE_NOTE,
    xdmfTagNames
} from './festim-permeation-state';
import './coverage.css';

export interface MeshTabProps {
    state: FestimState;
    onChange: (next: FestimState) => void;
    /** Mesh the active CAD document and hand the XDMF pair to FESTIM. */
    onMeshActiveCad?: () => void;
    /** Import a `<stem>.festim-mesh.json` manifest written by nuke-cad. */
    onImportCadMesh?: () => void;
    /** Explain the last CAD mesh import with NukeAI from its published bounded evidence. */
    onExplainCadImport?: () => void;
    /** Whether CAD import evidence is currently published for this case. */
    cadExplainAvailable?: boolean;
    /** Open the same-mesh OpenFOAM field handoff dialog. */
    onImportCfdFields?: () => void;
    /** Re-import fields on the existing CFD mesh. */
    onReimportCfd?: () => void;
    /** Remove one CFD import without deleting the written files. */
    onRemoveCfdImport?: (importId: number) => void;
    /** Focus a coverage row's owning card through the dashboard navigation model. */
    onNavigateToFinding?: (target: FestimFindingTarget) => void;
    /** Select the given CAD selectors in nuke-cad (internal command bridge). */
    onShowInCad?: (selectors: readonly string[]) => void;
    /** Whether the internal nuke-cad region selection command is registered. */
    cadSelectRegionsAvailable?: boolean;
    /** Whether the persisted CAD source exists on disk (`undefined` while checking). */
    cadSourceExists?: boolean;
}

const SURFACE_STATUS_LABEL: Record<FestimSurfaceCoverage['status'], string> = {
    covered: 'Covered',
    'no-flux': 'No-flux',
    unassigned: 'Unassigned'
};

const VOLUME_STATUS_LABEL: Record<FestimVolumeCoverage['status'], string> = {
    covered: 'Covered',
    'missing-material': 'Missing material'
};

/** Display basename for a persisted CAD source path. */
function cadSourceBasename(source: string): string {
    const parts = source.split(/[\\/]/);
    return parts[parts.length - 1] || source;
}

export function MeshTab(props: MeshTabProps): React.ReactElement {
    const state = props.state;
    const mesh = displayMeshEntry(state);
    const meshKind = meshKindOf(state);
    const vertices = mesh.vertices ?? [];
    const verticesError = validateMeshVertices(vertices);
    const coordinateError = validateCoordinateSystem(mesh.coordinateSystem);
    const kindCoordsError = validateMeshKindCoords(mesh.coordinateSystem, mesh.meshDimension);
    const xdmfError = meshKind === 'xdmf' ? validateXdmfMesh(mesh) : undefined;
    const tagNames = xdmfTagNames(mesh);
    const locatorFinding = locatorFallbackFinding(state);
    const blocks = mesh.blocks ?? [];
    const blocksActive = mesh.blocks !== undefined;
    const blocksError = blocksActive ? validateBlocks(blocks) : undefined;
    const regionLinks = regionLinksOf(state);
    const regionAudit = regionLinksAudit(state);
    const coverage = computeFestimCoverage(state);
    const cadSource = state.cadSource?.trim();
    const cadSourceName = cadSource !== undefined && cadSource.length > 0 ? cadSourceBasename(cadSource) : undefined;
    const cfd = cfdImportOf(state);

    const [presetKind, setPresetKind] = React.useState<'uniform' | 'linear'>('uniform');
    const [domainMin, setDomainMin] = React.useState(0);
    const [domainMax, setDomainMax] = React.useState(0.001);
    const [cellCount, setCellCount] = React.useState('100');

    const volumeSubdomains = state.subdomains.filter((entry) => entry.kind === 'volume');
    const surfaceSubdomains = state.subdomains.filter((entry) => entry.kind === 'surface');

    const commit = (mutator: (next: FestimState) => void): void => {
        const next = JSON.parse(JSON.stringify(state)) as FestimState;
        mutator(next);
        props.onChange(next);
    };

    const setMeshKind = (value: string): void => {
        if (value !== 'mesh1d' && value !== 'xdmf' && value !== 'dolfinx') {
            return;
        }
        commit((next) => {
            const entry = ensureMeshEntry(next);
            if (value === 'xdmf') {
                entry.kind = 'xdmf';
                if (entry.meshDimension === undefined) {
                    entry.meshDimension = 3;
                }
                entry.meshName ??= 'Grid';
                entry.volumeMeshtagsName ??= 'Grid';
                entry.surfaceMeshtagsName ??= 'Grid';
            } else if (value === 'dolfinx') {
                entry.kind = 'dolfinx';
                if (entry.meshDimension === undefined) {
                    entry.meshDimension = 3;
                }
                entry.dolfinxMesh ??= '';
            } else {
                entry.kind = 'mesh1d';
                if (entry.vertices === undefined && entry.blocks === undefined) {
                    entry.vertices = [0, 0.001];
                }
                if (entry.meshDimension === undefined) {
                    entry.meshDimension = 1;
                }
            }
        });
    };

    const setMeshDimension = (value: string): void => {
        const dimension = Number(value);
        commit((next) => {
            ensureMeshEntry(next).meshDimension = dimension;
        });
    };

    const setCoordinateSystem = (value: string): void => {
        if (value !== 'cartesian' && value !== 'cylindrical' && value !== 'spherical') {
            return;
        }
        commit((next) => {
            ensureMeshEntry(next).coordinateSystem = value;
        });
    };

    const setXdmfField = (
        field: 'volumeFile' | 'facetFile' | 'meshName' | 'volumeMeshtagsName' | 'surfaceMeshtagsName',
        value: string
    ): void => {
        commit((next) => {
            ensureMeshEntry(next)[field] = value;
        });
    };

    const applyTagPreset = (preset: 'grid' | 'dolfinx'): void => {
        const names = XDMF_TAG_PRESETS[preset];
        commit((next) => {
            const entry = ensureMeshEntry(next);
            entry.meshName = names.meshName;
            entry.volumeMeshtagsName = names.volumeMeshtagsName;
            entry.surfaceMeshtagsName = names.surfaceMeshtagsName;
        });
    };

    const setDolfinxMesh = (value: string): void => {
        commit((next) => {
            ensureMeshEntry(next).dolfinxMesh = value;
        });
    };

    const applyPreset = (): void => {
        const count = parseNumberInput(cellCount);
        if (!Number.isFinite(count) || domainMax <= domainMin || count < 2) {
            return;
        }
        const generated =
            presetKind === 'uniform'
                ? generateUniformVertices(domainMin, domainMax, count)
                : generateLinearVertices(domainMin, domainMax, count);
        commit((next) => {
            const entry = ensureMeshEntry(next);
            entry.blocks = undefined;
            entry.vertices = generated;
            entry.gradedRefinement = { type: presetKind };
        });
    };

    const addVertex = (): void => {
        commit((next) => {
            const current = ensureMeshEntry(next);
            current.blocks = undefined;
            const list = [...(current.vertices ?? [])];
            const last = list.length > 0 ? list[list.length - 1] : 0;
            list.push(last + (list.length > 1 ? last - list[list.length - 2] : 0.001));
            list.sort((a, b) => a - b);
            current.vertices = list;
        });
    };

    const updateVertex = (index: number, value: number): void => {
        commit((next) => {
            const list = [...(ensureMeshEntry(next).vertices ?? [])];
            list[index] = value;
            ensureMeshEntry(next).blocks = undefined;
            ensureMeshEntry(next).vertices = list;
        });
    };

    const removeVertex = (index: number): void => {
        commit((next) => {
            const list = [...(ensureMeshEntry(next).vertices ?? [])];
            list.splice(index, 1);
            ensureMeshEntry(next).blocks = undefined;
            ensureMeshEntry(next).vertices = list;
        });
    };

    const startBlocks = (): void => {
        commit((next) => {
            const entry = ensureMeshEntry(next);
            const source = entry.vertices ?? [0, 0.001];
            entry.blocks = [[source[0] ?? 0, source[source.length - 1] ?? 0.001]];
            entry.vertices = undefined;
        });
    };

    const addBlock = (): void => {
        commit((next) => {
            const entry = ensureMeshEntry(next);
            const list = [...(entry.blocks ?? [])];
            const last = list.length > 0 ? list[list.length - 1] : [0, 0.001];
            const start = last[last.length - 1] + 0.001;
            list.push([start, start + 0.001]);
            entry.blocks = list;
        });
    };

    const updateBlockVertex = (blockIndex: number, vertexIndex: number, value: number): void => {
        commit((next) => {
            const list = (ensureMeshEntry(next).blocks ?? []).map((block) => [...block]);
            if (list[blockIndex] !== undefined) {
                list[blockIndex][vertexIndex] = value;
            }
            ensureMeshEntry(next).blocks = list;
        });
    };

    const addBlockVertex = (blockIndex: number): void => {
        commit((next) => {
            const list = (ensureMeshEntry(next).blocks ?? []).map((block) => [...block]);
            const block = list[blockIndex];
            if (block !== undefined) {
                const last = block[block.length - 1] ?? 0;
                block.push(last + (block.length > 1 ? last - block[block.length - 2] : 0.001));
                block.sort((a, b) => a - b);
            }
            ensureMeshEntry(next).blocks = list;
        });
    };

    const removeBlockVertex = (blockIndex: number, vertexIndex: number): void => {
        commit((next) => {
            const list = (ensureMeshEntry(next).blocks ?? []).map((block) => [...block]);
            if (list[blockIndex] !== undefined) {
                list[blockIndex].splice(vertexIndex, 1);
            }
            ensureMeshEntry(next).blocks = list;
        });
    };

    const removeBlock = (blockIndex: number): void => {
        commit((next) => {
            const list = [...(ensureMeshEntry(next).blocks ?? [])];
            list.splice(blockIndex, 1);
            ensureMeshEntry(next).blocks = list.length > 0 ? list : undefined;
        });
    };

    const addVolumeSubdomain = (): void => {
        commit((next) => {
            const verticesNow = readMeshVertices(next);
            const min = verticesNow[0] ?? 0;
            const max = verticesNow[verticesNow.length - 1] ?? 0.001;
            const firstMaterial = next.materials[0];
            next.subdomains.push({
                id: nextId(next.subdomains.filter((entry) => entry.kind === 'volume')),
                kind: 'volume',
                material: firstMaterial?.name,
                materialId: firstMaterial?.id,
                borders: [min, max]
            });
        });
    };

    const updateVolumeBorders = (id: number, which: 0 | 1, value: number): void => {
        commit((next) => {
            const entry = next.subdomains.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                const borders = entry.borders ?? [0, 0.001];
                borders[which] = value;
                entry.borders = borders;
            }
        });
    };

    const updateVolumeMaterial = (id: number, materialIdText: string): void => {
        commit((next) => {
            const entry = next.subdomains.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                const material = next.materials.find((candidate) => String(candidate.id) === materialIdText);
                entry.material = material?.name;
                entry.materialId = material?.id;
            }
        });
    };

    const removeSubdomain = (id: number): void => {
        commit((next) => {
            next.subdomains = next.subdomains.filter((candidate) => candidate.id !== id);
        });
    };

    const addSurfaceSubdomain = (): void => {
        commit((next) => {
            const verticesNow = readMeshVertices(next);
            const position = verticesNow[0] ?? 0;
            next.subdomains.push({ id: nextId(next.subdomains), kind: 'surface', x: position });
        });
    };

    const updateSurfacePosition = (id: number, value: number): void => {
        commit((next) => {
            const entry = next.subdomains.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                entry.x = value;
            }
        });
    };

    const updateLocatorKind = (id: number, kindText: string): void => {
        const known = (LOCATOR_KINDS as readonly string[]).includes(kindText);
        const kind = (known ? kindText : 'x-le') as FestimLocator['kind'];
        commit((next) => {
            const entry = next.subdomains.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                const current = (entry.locator ?? {}) as FestimLocator;
                entry.locator = { ...current, kind };
            }
        });
    };

    const updateLocatorField = (id: number, field: 'axis' | 'value' | 'min' | 'max' | 'expr', text: string): void => {
        commit((next) => {
            const entry = next.subdomains.find((candidate) => candidate.id === id);
            if (entry === undefined) {
                return;
            }
            const locator: FestimLocator = { ...(entry.locator ?? { kind: 'x-le' as const }) };
            if (field === 'expr') {
                locator.expr = text;
            } else {
                const parsed = parseNumberInput(text);
                locator[field] = Number.isFinite(parsed) ? parsed : undefined;
            }
            entry.locator = locator;
        });
    };

    /** Persist a locator threshold that is always stored in metres. */
    const updateLocatorLength = (id: number, field: 'value' | 'min' | 'max', value: number): void => {
        commit((next) => {
            const entry = next.subdomains.find((candidate) => candidate.id === id);
            if (entry === undefined) {
                return;
            }
            entry.locator = { ...(entry.locator ?? { kind: 'x-le' as const }), [field]: value };
        });
    };

    const clearLocator = (id: number): void => {
        commit((next) => {
            const entry = next.subdomains.find((candidate) => candidate.id === id);
            if (entry !== undefined) {
                entry.locator = undefined;
            }
        });
    };

    const renderLocatorEditor = (entry: FestimSubdomain): React.ReactElement => {
        const locator = entry.locator;
        const locatorError = validateLocator(locator);
        return (
            <div className="festim-card" key={`locator-${entry.id}`}>
                <div className="festim-card-header">
                    <span className="festim-card-title">
                        {entry.kind === 'volume' ? 'Volume' : 'Surface'} {entry.id} locator
                    </span>
                    {locator !== undefined && (
                        <Tooltip content={`Remove the locator from subdomain ${entry.id}.`} position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-icon-button"
                                aria-label={`Remove locator from subdomain ${entry.id}`}
                                onClick={() => clearLocator(entry.id)}
                            >
                                <i className="codicon codicon-trashcan" aria-hidden="true" />
                            </button>
                        </Tooltip>
                    )}
                </div>
                {locatorError !== undefined && <p className="festim-error">{locatorError}</p>}
                <NukeFormRow label="Locator" hint={DOLFINX_NO_LOCATOR_NOTE}>
                    <Tooltip
                        content="Coordinate predicate over `x` (e.g. `x[0] <= 0.01`); `x[0]` is the radius in cylindrical/spherical systems."
                        position="bottom"
                    >
                        <NukeSelect
                            ariaLabel={`Locator kind for subdomain ${entry.id}`}
                            value={locator?.kind ?? 'none'}
                            options={[
                                { value: 'none', label: 'None (claim all)' },
                                { value: 'x-le', label: 'x <= value' },
                                { value: 'x-ge', label: 'x >= value' },
                                { value: 'x-eq', label: 'x == value' },
                                { value: 'x-between', label: 'min <= x <= max' },
                                { value: 'isclose', label: 'isclose(x, value)' },
                                { value: 'custom', label: 'Custom predicate' }
                            ]}
                            onChange={(value) => {
                                if (value === 'none') {
                                    clearLocator(entry.id);
                                } else {
                                    updateLocatorKind(entry.id, value);
                                }
                            }}
                        />
                    </Tooltip>
                </NukeFormRow>
                {locator !== undefined && (
                    <React.Fragment>
                        <NukeFormRow label="Axis (x[axis])" hint="`x[0]` is the radius in cylindrical/spherical systems.">
                            <input
                                aria-label={`Locator axis for subdomain ${entry.id}`}
                                className="theia-input festim-number-input"
                                type="text"
                                inputMode="numeric"
                                value={numberInputValue(locator.axis ?? 0)}
                                onChange={(event) => updateLocatorField(entry.id, 'axis', event.target.value)}
                            />
                        </NukeFormRow>
                        {(locator.kind === 'x-le' || locator.kind === 'x-ge' || locator.kind === 'x-eq' || locator.kind === 'isclose') && (
                            <NukeFormRow
                                label={`Value (${unitLabel('length', state.displayUnits)})`}
                                hint={`Threshold in ${unitLabel('length', state.displayUnits)}; stored in metres.`}
                            >
                                <UnitNumberInput
                                    ariaLabel={`Locator value for subdomain ${entry.id}`}
                                    quantity="length"
                                    displayUnits={state.displayUnits}
                                    value={locator.value ?? 0}
                                    onChange={(value) => updateLocatorLength(entry.id, 'value', value)}
                                />
                            </NukeFormRow>
                        )}
                        {locator.kind === 'x-between' && (
                            <NukeFormRow
                                label={`Bounds (${unitLabel('length', state.displayUnits)})`}
                                hint="Lower and upper bounds with min < max; stored in metres."
                            >
                                <div className="festim-inline-controls">
                                    <UnitNumberInput
                                        ariaLabel={`Locator min for subdomain ${entry.id}`}
                                        quantity="length"
                                        displayUnits={state.displayUnits}
                                        value={locator.min ?? 0}
                                        onChange={(value) => updateLocatorLength(entry.id, 'min', value)}
                                    />
                                    <UnitNumberInput
                                        ariaLabel={`Locator max for subdomain ${entry.id}`}
                                        quantity="length"
                                        displayUnits={state.displayUnits}
                                        value={locator.max ?? 0}
                                        onChange={(value) => updateLocatorLength(entry.id, 'max', value)}
                                    />
                                </div>
                            </NukeFormRow>
                        )}
                        {locator.kind === 'custom' && (
                            <NukeFormRow label="Custom predicate" hint="`lambda x:` body over `x`.">
                                <Tooltip content="Raw predicate body emitted as `lambda x: (...)`." position="bottom">
                                    <textarea
                                        aria-label={`Locator expression for subdomain ${entry.id}`}
                                        className="theia-input festim-mono-input"
                                        rows={2}
                                        value={locator.expr ?? ''}
                                        onChange={(event) => updateLocatorField(entry.id, 'expr', event.target.value)}
                                    />
                                </Tooltip>
                            </NukeFormRow>
                        )}
                    </React.Fragment>
                )}
            </div>
        );
    };

    /** Invoke the dashboard focus mechanism for a coverage row. */
    const activateCoverage = (target: FestimCoverageTarget): void => {
        props.onNavigateToFinding?.(target);
    };

    /** Keyboard/click activation for the coverage row's main area. */
    const coverageRowButtonProps = (target: FestimCoverageTarget, label: string): React.ButtonHTMLAttributes<HTMLButtonElement> => ({
        type: 'button',
        className: 'festim-coverage-main festim-coverage-main-button',
        onClick: () => activateCoverage(target),
        'aria-label': `Focus ${label} in the dashboard`
    });

    /** Fix button that uses the same target as the row. */
    const renderFixButton = (target: FestimCoverageTarget, label: string): React.ReactElement => (
        <Tooltip content={`Focus ${label} in the dashboard.`} position="bottom">
            <button
                type="button"
                className="theia-button secondary festim-action-button festim-coverage-action"
                onClick={(event) => {
                    event.stopPropagation();
                    activateCoverage(target);
                }}
            >
                <i className="codicon codicon-tools" aria-hidden="true" />
                <span className="festim-action-label">Fix</span>
            </button>
        </Tooltip>
    );

    /** Availability and explanation for the Show in CAD action of one row. */
    const cadAvailability = (selector: string | undefined): { disabled: boolean; tooltip: string } => {
        if (props.cadSelectRegionsAvailable !== true) {
            return { disabled: true, tooltip: 'CAD is not part of this build.' };
        }
        if (cadSource === undefined || cadSource.length === 0 || cadSourceName === undefined) {
            return { disabled: true, tooltip: 'Open the source CAD document to enable Show in CAD.' };
        }
        if (props.cadSourceExists === undefined) {
            return { disabled: true, tooltip: 'Checking the source CAD document…' };
        }
        if (!props.cadSourceExists) {
            return {
                disabled: true,
                tooltip: `The source CAD document is not on disk. Open the source CAD document to enable Show in CAD.`
            };
        }
        if (selector === undefined || selector.trim().length === 0) {
            return { disabled: true, tooltip: 'This entry has no CAD selector; import it from CAD to enable Show in CAD.' };
        }
        if (props.onShowInCad === undefined) {
            return { disabled: true, tooltip: 'Open the source CAD document to enable Show in CAD.' };
        }
        return {
            disabled: false,
            tooltip: `Show the mapped CAD body in ${cadSourceName}. A surface selects a body only when the CAD manifest maps one.`
        };
    };

    /** Show in CAD action shared by surface and volume rows. */
    const renderCadButton = (label: string, selector: string | undefined): React.ReactElement => {
        const availability = cadAvailability(selector);
        return (
            <Tooltip content={availability.tooltip} position="bottom">
                <button
                    type="button"
                    className="theia-button secondary festim-action-button festim-coverage-action"
                    aria-label={`Show ${label} in CAD`}
                    disabled={availability.disabled}
                    onClick={(event) => {
                        event.stopPropagation();
                        if (!availability.disabled && selector !== undefined) {
                            props.onShowInCad?.([selector]);
                        }
                    }}
                >
                    <i className="codicon codicon-globe" aria-hidden="true" />
                    <span className="festim-action-label">Show in CAD</span>
                </button>
            </Tooltip>
        );
    };

    /** Status chip on the shared badge primitive, with the status detail as its tooltip. */
    const renderCoverageChip = (status: string, label: string, tooltip: string): React.ReactElement => (
        <Tooltip content={tooltip} position="bottom">
            <NukeBadge className={`festim-coverage-chip is-${status}`}>{label}</NukeBadge>
        </Tooltip>
    );

    const surfaceRows = coverage.surfaces.map((surface) => {
        const target = coverageSurfaceTarget(surface);
        const title = surface.name !== undefined && surface.name.trim().length > 0 ? surface.name : `Surface ${surface.id}`;
        const meta = [
            surface.role !== undefined ? `role ${surface.role}` : undefined,
            surface.selector !== undefined ? `selector ${surface.selector}` : undefined,
            `surface id ${surface.id}`,
            `BCs ${surface.bcIds.length > 0 ? surface.bcIds.join(', ') : 'none'}`
        ].filter((entry): entry is string => entry !== undefined);
        return (
            <div
                className={`festim-coverage-row is-${surface.status}`}
                key={`coverage-surface-${surface.id}`}
                role="group"
                aria-label={`${title}: ${SURFACE_STATUS_LABEL[surface.status]}`}
            >
                <button {...coverageRowButtonProps(target, title)}>
                    {renderCoverageChip(surface.status, SURFACE_STATUS_LABEL[surface.status], surface.detail)}
                    <div className="festim-coverage-text">
                        <span className="festim-coverage-title">
                            {title} <span className="festim-coverage-id">Surface {surface.id}</span>
                        </span>
                        <span className="festim-coverage-meta">{surface.detail}</span>
                        <span className="festim-coverage-meta">{meta.join(' · ')}</span>
                    </div>
                </button>
                <div className="festim-coverage-actions">
                    {surface.status === 'unassigned' && renderFixButton(target, 'this surface')}
                    {renderCadButton(`surface ${surface.id}`, surface.selector)}
                </div>
            </div>
        );
    });

    const volumeRows = coverage.volumes.map((volume) => {
        const target = coverageVolumeTarget(volume);
        const title = volume.name !== undefined && volume.name.trim().length > 0 ? volume.name : `Volume ${volume.id}`;
        const meta = [
            `volume id ${volume.id}`,
            volume.selector !== undefined ? `selector ${volume.selector}` : undefined,
            volume.materialName !== undefined ? `material ${volume.materialName}` : undefined
        ].filter((entry): entry is string => entry !== undefined);
        return (
            <div
                className={`festim-coverage-row is-${volume.status}`}
                key={`coverage-volume-${volume.id}`}
                role="group"
                aria-label={`${title}: ${VOLUME_STATUS_LABEL[volume.status]}`}
            >
                <button {...coverageRowButtonProps(target, title)}>
                    {renderCoverageChip(volume.status, VOLUME_STATUS_LABEL[volume.status], volume.detail)}
                    <div className="festim-coverage-text">
                        <span className="festim-coverage-title">
                            {title} <span className="festim-coverage-id">Volume {volume.id}</span>
                        </span>
                        <span className="festim-coverage-meta">{volume.detail}</span>
                        <span className="festim-coverage-meta">{meta.join(' · ')}</span>
                    </div>
                </button>
                <div className="festim-coverage-actions">
                    {volume.status === 'missing-material' && renderFixButton(target, 'this volume')}
                    {renderCadButton(`volume ${volume.id}`, volume.selector)}
                </div>
            </div>
        );
    });

    const materialCount = coverage.counts.volumes - coverage.counts.missingMaterials;

    return (
        <div className="festim-tab-pane">
            <FestimGuide
                icon="festim-mesh"
                title="How to build the mesh and subdomains"
                steps={[
                    'Pick Mesh1D for an in-IDE 1D case, or ingest an XDMF pair from nuke-cad for 2D/3D.',
                    'Set the coordinate system and topological dimension before adding subdomains.',
                    'Tag every volume with a material and every boundary that carries a condition.',
                    'Check the region-link and locator findings; untagged boundaries are treated as no-flux.'
                ]}
            >
                The mesh is the geometric skeleton: volumes carry materials, surfaces carry boundary conditions, and every cell must be
                tagged for the solver.
            </FestimGuide>
            <NukePanel title="Mesh">
                <div className="festim-path-anchor" data-festim-path={mesh.id !== undefined ? `mesh.${mesh.id}` : 'mesh'}>
                    <NukeSection title="Mesh source" icon="festim-mesh">
                        <NukeFormRow label="Mesh source" hint="1D vertices, XDMF files, or an external DOLFINx mesh object.">
                            <Tooltip
                                content="2D/3D meshes arrive as XDMF files or as a DOLFINx mesh built outside the schema."
                                position="bottom"
                            >
                                <NukeSelect
                                    ariaLabel="Mesh source"
                                    value={meshKind}
                                    options={[
                                        { value: 'mesh1d', label: 'Mesh1D (1D vertices)' },
                                        { value: 'xdmf', label: 'MeshFromXDMF (XDMF files)' },
                                        { value: 'dolfinx', label: 'DOLFINx Mesh (external)' }
                                    ]}
                                    onChange={setMeshKind}
                                />
                            </Tooltip>
                        </NukeFormRow>
                        <NukeFormRow
                            label="Mesh dimension"
                            hint="Topological mesh dimension (1, 2, or 3); spherical is 1D-only, cylindrical is 1D/2D-only."
                        >
                            <NukeSelect
                                ariaLabel="Mesh dimension"
                                value={String(mesh.meshDimension ?? (meshKind === 'mesh1d' ? 1 : 3))}
                                options={[
                                    { value: '1', label: '1' },
                                    { value: '2', label: '2' },
                                    { value: '3', label: '3' }
                                ]}
                                onChange={setMeshDimension}
                            />
                        </NukeFormRow>
                        {kindCoordsError !== undefined && <p className="festim-error">{kindCoordsError}</p>}
                    </NukeSection>
                </div>

                <NukeSection title="From CAD" icon="link">
                    <p className="festim-hint">
                        Mesh a component in nuke-cad (FEM mesh + XDMF enabled), or import a saved <code>.festim-mesh.json</code> handoff.
                        The volume/facet tags become subdomain ids; assign materials and boundary conditions after import.
                    </p>
                    <CadUnitScaleNote />
                    <div className="festim-inline-controls">
                        <Tooltip
                            content="Build the FEM volume/facet XDMF pair for the active CAD document and open it here."
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={() => props.onMeshActiveCad?.()}
                                disabled={props.onMeshActiveCad === undefined}
                            >
                                <i className="codicon codicon-layers" aria-hidden="true" />
                                <span className="festim-action-label">Mesh active CAD document</span>
                            </button>
                        </Tooltip>
                        <Tooltip content="Import a .festim-mesh.json manifest written by nuke-cad." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={() => props.onImportCadMesh?.()}
                                disabled={props.onImportCadMesh === undefined}
                            >
                                <i className="codicon codicon-cloud-download" aria-hidden="true" />
                                <span className="festim-action-label">Import CAD mesh…</span>
                            </button>
                        </Tooltip>
                    </div>
                    {props.onExplainCadImport !== undefined && props.cadExplainAvailable === true && (
                        <div className="festim-inline-controls festim-cad-explain">
                            <button type="button" className="theia-button secondary" onClick={() => props.onExplainCadImport?.()}>
                                Explain CAD import
                            </button>
                            <span className="festim-hint">
                                Ask NukeAI to explain this import from its source document, region and surface tags, mesh quality, planned
                                scaffold, and warnings.
                            </span>
                        </div>
                    )}
                </NukeSection>

                <NukeSection title="From CFD" icon="cloud-download">
                    <p className="festim-hint">
                        Read a <code>.foam</code> case into the FESTIM mesh and map velocity, temperature, turbulent viscosity, and a source
                        field. The case mesh becomes the FESTIM mesh; the import never replaces an existing mesh.
                    </p>
                    <div className="festim-inline-controls">
                        <Tooltip
                            content="Read an OpenFOAM case, preview its fields, and attach the same-mesh XDMF/HDF5 pair."
                            position="bottom"
                        >
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={() => props.onImportCfdFields?.()}
                                disabled={props.onImportCfdFields === undefined}
                            >
                                <i className="codicon codicon-cloud-download" aria-hidden="true" />
                                <span className="festim-action-label">Import OpenFOAM fields…</span>
                            </button>
                        </Tooltip>
                    </div>
                    {cfd !== undefined && (
                        <div className="festim-cfd-import-card">
                            <div className="festim-cfd-import-head">
                                <span className="festim-cfd-import-title">{cadSourceBasename(cfd.casePath)}</span>
                                <span className="festim-hint">
                                    {cfd.cellType} · {cfd.cellCount} cells
                                </span>
                            </div>
                            <div className="festim-cfd-import-meta">
                                <span>Source time {cfd.sourceTime} s</span>
                                {cfd.producer && (
                                    <span>
                                        OpenFOAM attempt {cfd.producer.runId} · {cfd.producer.project}
                                        {cfd.producer.heating && ` · OpenMC tally ${cfd.producer.heating.tallyId}`}
                                    </span>
                                )}
                                {cfd.region !== undefined && <span>Region {cfd.region}</span>}
                                <span>Checkpoint {cadSourceBasename(cfd.checkpointFile)}</span>
                            </div>
                            <div className="festim-cfd-import-fields" aria-label="Imported CFD field checkpoint names">
                                <span className="festim-cfd-import-field">{cfd.fields.velocity}</span>
                                <span className="festim-cfd-import-field">{cfd.fields.temperature}</span>
                                <span className="festim-cfd-import-field">{cfd.fields.turbulentViscosity}</span>
                                {cfd.fields.source !== undefined && <span className="festim-cfd-import-field">{cfd.fields.source}</span>}
                                <span className="festim-cfd-import-field">{cfd.fields.diffusivity}</span>
                            </div>
                            <p className="festim-hint">
                                Removing the import clears the field mappings; the mesh, subdomains, and the XDMF/HDF5 files stay on disk.
                            </p>
                            <div className="festim-inline-controls">
                                <Tooltip
                                    content="Re-import fields on the same CFD mesh; the mesh and subdomains are reused."
                                    position="bottom"
                                >
                                    <button
                                        type="button"
                                        className="theia-button secondary festim-action-button"
                                        onClick={() => props.onReimportCfd?.()}
                                        disabled={props.onReimportCfd === undefined}
                                    >
                                        <i className="codicon codicon-refresh" aria-hidden="true" />
                                        <span className="festim-action-label">Re-import…</span>
                                    </button>
                                </Tooltip>
                                <Tooltip content="Clear the CFD field import; written files stay on disk." position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary festim-action-button"
                                        onClick={() => props.onRemoveCfdImport?.(cfd.id)}
                                        disabled={props.onRemoveCfdImport === undefined}
                                    >
                                        <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        <span className="festim-action-label">Remove import</span>
                                    </button>
                                </Tooltip>
                            </div>
                        </div>
                    )}
                </NukeSection>

                <div className="festim-path-anchor" data-festim-path="mesh.coordinateSystem">
                    <NukeSection title="Coordinate system" icon="festim-mesh">
                        <NukeFormRow label="Coordinate system" hint={coordinateSystemHint(mesh.coordinateSystem)}>
                            <Tooltip
                                content="Spherical is 1D-only; cylindrical is 1D/2D-only. Derived exports integrate with the coordinate-system weight."
                                position="bottom"
                            >
                                <NukeSelect
                                    ariaLabel="Coordinate system"
                                    value={mesh.coordinateSystem ?? 'cartesian'}
                                    options={[
                                        { value: 'cartesian', label: 'Cartesian' },
                                        { value: 'cylindrical', label: 'Cylindrical (x[0]=r, x[1]=z)' },
                                        { value: 'spherical', label: 'Spherical (x[0]=r)' }
                                    ]}
                                    onChange={setCoordinateSystem}
                                />
                            </Tooltip>
                        </NukeFormRow>
                        {coordinateError !== undefined && <p className="festim-error">{coordinateError}</p>}
                        <CoordinateSystemGuide system={mesh.coordinateSystem} />
                    </NukeSection>
                </div>

                {meshKind === 'mesh1d' && (
                    <React.Fragment>
                        <div className="festim-path-anchor" data-festim-path="mesh.vertices">
                            <NukeSection title="Vertices" icon="festim-mesh">
                                <p className="festim-hint">
                                    Positions are stored in metres and shown in {unitLabel('length', state.displayUnits)}.
                                </p>
                                {blocksActive ? (
                                    <p className="festim-hint">
                                        This mesh uses disconnected blocks; author the block vertices below (or start single-block authoring
                                        again from the refinement preset).
                                    </p>
                                ) : (
                                    <React.Fragment>
                                        {verticesError !== undefined && <p className="festim-error">{verticesError}</p>}
                                        <div className="festim-vertex-list">
                                            {vertices.map((vertex, index) => (
                                                <div className="festim-vertex-row" key={index}>
                                                    <span className="festim-vertex-index">{index}</span>
                                                    <Tooltip
                                                        content={`Vertex ${index} position in ${unitLabel('length', state.displayUnits)} (stored in metres).`}
                                                        position="bottom"
                                                    >
                                                        <UnitNumberInput
                                                            ariaLabel={`Vertex ${index}`}
                                                            quantity="length"
                                                            displayUnits={state.displayUnits}
                                                            value={vertex}
                                                            onChange={(value) => updateVertex(index, value)}
                                                        />
                                                    </Tooltip>
                                                    <Tooltip content={`Remove vertex ${index}.`} position="bottom">
                                                        <button
                                                            type="button"
                                                            className="theia-button secondary festim-icon-button"
                                                            aria-label={`Remove vertex ${index}`}
                                                            onClick={() => removeVertex(index)}
                                                            disabled={vertices.length <= 2}
                                                        >
                                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                                        </button>
                                                    </Tooltip>
                                                </div>
                                            ))}
                                        </div>
                                        <div className="festim-inline-controls">
                                            <Tooltip content="Append a vertex after the last one." position="bottom">
                                                <button
                                                    type="button"
                                                    className="theia-button secondary festim-action-button"
                                                    onClick={addVertex}
                                                >
                                                    <i className="codicon codicon-add" aria-hidden="true" />
                                                    <span className="festim-action-label">Add vertex</span>
                                                </button>
                                            </Tooltip>
                                            <Tooltip
                                                content="Author disconnected blocks (gap coupled through an enclosure in the discontinuous family)."
                                                position="bottom"
                                            >
                                                <button
                                                    type="button"
                                                    className="theia-button secondary festim-action-button"
                                                    onClick={startBlocks}
                                                >
                                                    <i className="codicon codicon-add" aria-hidden="true" />
                                                    <span className="festim-action-label">Disconnected blocks</span>
                                                </button>
                                            </Tooltip>
                                        </div>
                                    </React.Fragment>
                                )}
                            </NukeSection>
                        </div>

                        <NukeSection title="Refinement preset" icon="symbol-method">
                            <NukeFormRow label="Preset" hint="Uniform spreads vertices evenly; linear refines toward the domain start.">
                                <NukeSelect
                                    ariaLabel="Refinement preset"
                                    value={presetKind}
                                    options={[
                                        { value: 'uniform', label: 'Uniform' },
                                        { value: 'linear', label: 'Linear (refines toward start)' }
                                    ]}
                                    onChange={(value) => setPresetKind(value as 'uniform' | 'linear')}
                                />
                            </NukeFormRow>
                            <UnitAwareNumberField
                                label="Domain min"
                                ariaLabel="Domain minimum"
                                quantity="length"
                                displayUnits={state.displayUnits}
                                value={domainMin}
                                onChange={setDomainMin}
                            />
                            <UnitAwareNumberField
                                label="Domain max"
                                ariaLabel="Domain maximum"
                                quantity="length"
                                displayUnits={state.displayUnits}
                                value={domainMax}
                                onChange={setDomainMax}
                            />
                            <NukeFormRow label="Vertex count">
                                <input
                                    aria-label="Vertex count"
                                    className="theia-input festim-number-input"
                                    type="text"
                                    inputMode="numeric"
                                    value={cellCount}
                                    onChange={(event) => setCellCount(event.target.value)}
                                />
                            </NukeFormRow>
                            <Tooltip content="Generate vertices from the preset and replace the current list." position="bottom">
                                <button type="button" className="theia-button primary festim-action-button" onClick={applyPreset}>
                                    <i className="codicon codicon-sparkle" aria-hidden="true" />
                                    <span className="festim-action-label">Apply preset</span>
                                </button>
                            </Tooltip>
                        </NukeSection>

                        <div className="festim-path-anchor" data-festim-path="mesh.blocks">
                            <NukeSection title="Disconnected blocks" icon="festim-mesh">
                                {blocksError !== undefined && <p className="festim-error">{blocksError}</p>}
                                <p className="festim-hint">{DISCONNECTED_BLOCK_GAP_HINT}</p>
                                {blocks.map((block, blockIndex) => {
                                    const blockError = validateMeshBlock(block);
                                    return (
                                        <div className="festim-card" key={blockIndex}>
                                            <div className="festim-card-header">
                                                <span className="festim-card-title">Block {blockIndex + 1}</span>
                                                <Tooltip content={`Remove block ${blockIndex + 1}.`} position="bottom">
                                                    <button
                                                        type="button"
                                                        className="theia-button secondary festim-icon-button"
                                                        aria-label={`Remove block ${blockIndex + 1}`}
                                                        onClick={() => removeBlock(blockIndex)}
                                                    >
                                                        <i className="codicon codicon-trashcan" aria-hidden="true" />
                                                    </button>
                                                </Tooltip>
                                            </div>
                                            {blockError !== undefined && <p className="festim-error">{blockError}</p>}
                                            <div className="festim-vertex-list">
                                                {block.map((vertex, vertexIndex) => (
                                                    <div className="festim-vertex-row" key={vertexIndex}>
                                                        <span className="festim-vertex-index">{vertexIndex}</span>
                                                        <Tooltip
                                                            content={`Block ${blockIndex + 1} vertex ${vertexIndex} position in ${unitLabel(
                                                                'length',
                                                                state.displayUnits
                                                            )} (stored in metres).`}
                                                            position="bottom"
                                                        >
                                                            <UnitNumberInput
                                                                ariaLabel={`Block ${blockIndex + 1} vertex ${vertexIndex}`}
                                                                quantity="length"
                                                                displayUnits={state.displayUnits}
                                                                value={vertex}
                                                                onChange={(value) => updateBlockVertex(blockIndex, vertexIndex, value)}
                                                            />
                                                        </Tooltip>
                                                        <Tooltip
                                                            content={`Remove vertex ${vertexIndex} from block ${blockIndex + 1}.`}
                                                            position="bottom"
                                                        >
                                                            <button
                                                                type="button"
                                                                className="theia-button secondary festim-icon-button"
                                                                aria-label={`Remove block ${blockIndex + 1} vertex ${vertexIndex}`}
                                                                onClick={() => removeBlockVertex(blockIndex, vertexIndex)}
                                                                disabled={block.length <= 2}
                                                            >
                                                                <i className="codicon codicon-trashcan" aria-hidden="true" />
                                                            </button>
                                                        </Tooltip>
                                                    </div>
                                                ))}
                                            </div>
                                            <Tooltip content={`Append a vertex to block ${blockIndex + 1}.`} position="bottom">
                                                <button
                                                    type="button"
                                                    className="theia-button secondary festim-action-button"
                                                    onClick={() => addBlockVertex(blockIndex)}
                                                >
                                                    <i className="codicon codicon-add" aria-hidden="true" />
                                                    <span className="festim-action-label">Add vertex</span>
                                                </button>
                                            </Tooltip>
                                        </div>
                                    );
                                })}
                                <Tooltip content="Append a disconnected block after the last one." position="bottom">
                                    <button
                                        type="button"
                                        className="theia-button secondary festim-action-button"
                                        onClick={() => (blocksActive ? addBlock() : startBlocks())}
                                    >
                                        <i className="codicon codicon-add" aria-hidden="true" />
                                        <span className="festim-action-label">Add block</span>
                                    </button>
                                </Tooltip>
                            </NukeSection>
                        </div>
                    </React.Fragment>
                )}

                {meshKind === 'xdmf' && (
                    <div className="festim-path-anchor" data-festim-path="mesh.volumeFile">
                        <NukeSection title="XDMF ingestion (MeshFromXDMF)" icon="archive">
                            <p className="festim-hint">{XDMF_TAG_VALUE_NOTE}</p>
                            {xdmfError !== undefined && <p className="festim-error">{xdmfError}</p>}
                            <NukeFormRow label="Volume file" hint="Project-relative `volume_file` (mesh reads from this file only).">
                                <input
                                    aria-label="XDMF volume file"
                                    className="theia-input festim-text-input"
                                    type="text"
                                    value={mesh.volumeFile ?? ''}
                                    onChange={(event) => setXdmfField('volumeFile', event.target.value)}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Facet file" hint="Project-relative `facet_file` (facet tags come from this file).">
                                <input
                                    aria-label="XDMF facet file"
                                    className="theia-input festim-text-input"
                                    type="text"
                                    value={mesh.facetFile ?? ''}
                                    onChange={(event) => setXdmfField('facetFile', event.target.value)}
                                />
                            </NukeFormRow>
                            <NukeFormRow
                                label="Tag names"
                                hint="Meshio writers use `Grid` everywhere; direct `XDMFFile` writers use `mesh` / `mesh_tags`."
                            >
                                <NukeSelect
                                    ariaLabel="XDMF tag name preset"
                                    value={
                                        tagNames.meshName === 'Grid' &&
                                        tagNames.volumeMeshtagsName === 'Grid' &&
                                        tagNames.surfaceMeshtagsName === 'Grid'
                                            ? 'grid'
                                            : tagNames.meshName === 'mesh' &&
                                                tagNames.volumeMeshtagsName === 'mesh_tags' &&
                                                tagNames.surfaceMeshtagsName === 'mesh_tags'
                                              ? 'dolfinx'
                                              : 'custom'
                                    }
                                    options={[
                                        { value: 'grid', label: 'Grid (meshio)' },
                                        { value: 'dolfinx', label: 'mesh / mesh_tags (XDMFFile)' },
                                        { value: 'custom', label: 'Custom names' }
                                    ]}
                                    onChange={(value) => {
                                        if (value === 'grid' || value === 'dolfinx') {
                                            applyTagPreset(value);
                                        }
                                    }}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Mesh name" hint="`mesh_name` in the volume file (meshio default: `Grid`).">
                                <input
                                    aria-label="XDMF mesh name"
                                    className="theia-input festim-text-input"
                                    type="text"
                                    value={tagNames.meshName}
                                    onChange={(event) => setXdmfField('meshName', event.target.value)}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Volume meshtags name" hint="`volume_meshtags_name` (meshio default: `Grid`).">
                                <input
                                    aria-label="XDMF volume meshtags name"
                                    className="theia-input festim-text-input"
                                    type="text"
                                    value={tagNames.volumeMeshtagsName}
                                    onChange={(event) => setXdmfField('volumeMeshtagsName', event.target.value)}
                                />
                            </NukeFormRow>
                            <NukeFormRow label="Surface meshtags name" hint="`surface_meshtags_name` (meshio default: `Grid`).">
                                <input
                                    aria-label="XDMF surface meshtags name"
                                    className="theia-input festim-text-input"
                                    type="text"
                                    value={tagNames.surfaceMeshtagsName}
                                    onChange={(event) => setXdmfField('surfaceMeshtagsName', event.target.value)}
                                />
                            </NukeFormRow>
                        </NukeSection>
                    </div>
                )}

                {meshKind === 'dolfinx' && (
                    <div className="festim-path-anchor" data-festim-path="mesh.dolfinxMesh">
                        <NukeSection title="DOLFINx mesh (Mesh)" icon="archive">
                            <p className="festim-hint">
                                The mesh object is built outside the schema (`dolfinx.mesh.Mesh`); generated code is
                                `F.Mesh(mesh=&lt;variable&gt;)`.
                            </p>
                            <NukeFormRow
                                label="DOLFINx mesh variable"
                                hint="Variable name holding the `dolfinx.mesh.Mesh` object (built in the generated script)."
                            >
                                <input
                                    aria-label="DOLFINx mesh variable"
                                    className="theia-input festim-text-input"
                                    type="text"
                                    value={mesh.dolfinxMesh ?? ''}
                                    onChange={(event) => setDolfinxMesh(event.target.value)}
                                />
                            </NukeFormRow>
                            <p className="festim-hint">{DOLFINX_NO_LOCATOR_NOTE}</p>
                            {locatorFinding !== undefined && <p className="festim-error">{locatorFinding}</p>}
                        </NukeSection>
                    </div>
                )}

                <NukeSection title="Region links" icon="link">
                    <p className="festim-hint">{REGION_LINKS_STABILITY_NOTE}</p>
                    {regionLinks.length === 0 ? (
                        <NukeEmptyState
                            icon="link"
                            title="No region link"
                            message="Add the volume/surface subdomains that carry the physics; region links bind them to CAD selectors."
                        />
                    ) : (
                        <div className="festim-check-list">
                            {regionLinks.map((link, index) => (
                                <span className="festim-placeholder-value" key={`${link.selector}-${link.id}-${index}`}>
                                    {`${link.selector} → ${link.kind !== undefined ? `${link.kind} ` : ''}id ${link.id}${
                                        link.role !== undefined ? ` (${link.role})` : ''
                                    }`}
                                </span>
                            ))}
                        </div>
                    )}
                    {regionAudit.map((finding, index) => (
                        <p className="festim-warning" key={index}>
                            {finding}
                        </p>
                    ))}
                </NukeSection>

                <NukeSection title="Volume subdomains" icon="archive">
                    {meshKind === 'mesh1d' && volumeSubdomains.length === 0 && (
                        <NukeEmptyState
                            icon="archive"
                            title="No volume subdomain"
                            message="Add the volume the material fills. Borders must tile the mesh contiguously."
                        />
                    )}
                    {meshKind === 'dolfinx' && volumeSubdomains.length === 0 && (
                        <NukeEmptyState
                            icon="archive"
                            title="No volume subdomain"
                            message="Add the volumes the physics fills; locators tag them on the DOLFINx mesh."
                        />
                    )}
                    {volumeSubdomains.map((entry) => {
                        const borders = entry.borders ?? [0, 0.001];
                        return (
                            <div className="festim-card" key={`volume-${entry.id}`} data-festim-path={`subdomains.${entry.id}`}>
                                <div className="festim-card-header">
                                    <span className="festim-card-title">Volume {entry.id}</span>
                                    <Tooltip content={`Remove volume subdomain ${entry.id}.`} position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-icon-button"
                                            aria-label={`Remove volume ${entry.id}`}
                                            onClick={() => removeSubdomain(entry.id)}
                                        >
                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        </button>
                                    </Tooltip>
                                </div>
                                <NukeFormRow
                                    label="Material"
                                    hint={
                                        state.materials.length === 0
                                            ? 'Create a material in Materials before assigning it.'
                                            : 'Material filling this volume.'
                                    }
                                >
                                    <NukeSelect
                                        ariaLabel={`Material for volume ${entry.id}`}
                                        value={entry.materialId !== undefined ? String(entry.materialId) : ''}
                                        options={[
                                            { value: '', label: 'Select material...' },
                                            ...state.materials.map((material) => ({
                                                value: String(material.id),
                                                label: materialLabel(material)
                                            }))
                                        ]}
                                        onChange={(value) => updateVolumeMaterial(entry.id, value)}
                                    />
                                </NukeFormRow>
                                {meshKind === 'mesh1d' && (
                                    <NukeFormRow
                                        label={`Borders (${unitLabel('length', state.displayUnits)})`}
                                        hint={`Domain [${borders[0]}, ${borders[1]}] m. Borders must tile each mesh block contiguously.`}
                                    >
                                        <div className="festim-inline-controls">
                                            <UnitNumberInput
                                                ariaLabel={`Volume ${entry.id} min`}
                                                quantity="length"
                                                displayUnits={state.displayUnits}
                                                value={borders[0]}
                                                onChange={(value) => updateVolumeBorders(entry.id, 0, value)}
                                            />
                                            <UnitNumberInput
                                                ariaLabel={`Volume ${entry.id} max`}
                                                quantity="length"
                                                displayUnits={state.displayUnits}
                                                value={borders[1]}
                                                onChange={(value) => updateVolumeBorders(entry.id, 1, value)}
                                            />
                                        </div>
                                    </NukeFormRow>
                                )}
                                {meshKind === 'xdmf' && (
                                    <p className="festim-hint">
                                        Volume {entry.id} tags from the XDMF meshtags; its `id` must equal the tag value. No locator needed.
                                    </p>
                                )}
                            </div>
                        );
                    })}
                    <div className="festim-inline-controls">
                        <Tooltip content="Add a volume subdomain (1D domain by default)." position="bottom">
                            <button type="button" className="theia-button secondary festim-action-button" onClick={addVolumeSubdomain}>
                                <i className="codicon codicon-add" aria-hidden="true" />
                                <span className="festim-action-label">Add volume</span>
                            </button>
                        </Tooltip>
                    </div>
                </NukeSection>

                <NukeSection title="Surface subdomains" icon="location">
                    {meshKind === 'mesh1d' && surfaceSubdomains.length === 0 && (
                        <NukeEmptyState
                            icon="location"
                            title="No surface subdomain"
                            message="Add the boundaries that carry boundary conditions. Each surface sits at one position `x`."
                        />
                    )}
                    {meshKind === 'dolfinx' && surfaceSubdomains.length === 0 && (
                        <NukeEmptyState
                            icon="location"
                            title="No surface subdomain"
                            message="Add the boundaries that carry boundary conditions; locators tag them on the DOLFINx mesh."
                        />
                    )}
                    {surfaceSubdomains.map((entry) => {
                        return (
                            <div className="festim-card" key={`surface-${entry.id}`} data-festim-path={`subdomains.${entry.id}`}>
                                <div className="festim-card-header">
                                    <span className="festim-card-title">Surface {entry.id}</span>
                                    <Tooltip content={`Remove surface subdomain ${entry.id}.`} position="bottom">
                                        <button
                                            type="button"
                                            className="theia-button secondary festim-icon-button"
                                            aria-label={`Remove surface ${entry.id}`}
                                            onClick={() => removeSubdomain(entry.id)}
                                        >
                                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                                        </button>
                                    </Tooltip>
                                </div>
                                {meshKind === 'mesh1d' && (
                                    <NukeFormRow
                                        label={`Position x (${unitLabel('length', state.displayUnits)})`}
                                        hint="Surface position along the 1D domain; stored in metres."
                                    >
                                        <UnitNumberInput
                                            ariaLabel={`Surface ${entry.id} position`}
                                            quantity="length"
                                            displayUnits={state.displayUnits}
                                            value={entry.x}
                                            onChange={(value) => updateSurfacePosition(entry.id, value)}
                                        />
                                    </NukeFormRow>
                                )}
                                {meshKind === 'xdmf' && (
                                    <p className="festim-hint">
                                        Surface {entry.id} tags from the XDMF meshtags; its `id` must equal the tag value. No locator
                                        needed.
                                    </p>
                                )}
                            </div>
                        );
                    })}
                    <div className="festim-inline-controls">
                        <Tooltip content="Add a surface subdomain (1D domain by default)." position="bottom">
                            <button type="button" className="theia-button secondary festim-action-button" onClick={addSurfaceSubdomain}>
                                <i className="codicon codicon-add" aria-hidden="true" />
                                <span className="festim-action-label">Add surface</span>
                            </button>
                        </Tooltip>
                    </div>
                </NukeSection>

                {meshKind === 'dolfinx' && (
                    <NukeSection title="Locators (DOLFINx)" icon="symbol-method">
                        {locatorFinding !== undefined && <p className="festim-error">{locatorFinding}</p>}
                        {volumeSubdomains.length === 0 && surfaceSubdomains.length === 0 && (
                            <NukeEmptyState
                                icon="symbol-method"
                                title="No subdomain"
                                message="Add volume/surface subdomains above, then tag them with coordinate predicates below."
                            />
                        )}
                        {volumeSubdomains.map((entry) => renderLocatorEditor(entry))}
                        {surfaceSubdomains.map((entry) => renderLocatorEditor(entry))}
                    </NukeSection>
                )}
            </NukePanel>

            <NukePanel title="Coverage" className="festim-coverage-panel">
                <div className="festim-coverage-summary" role="status" aria-live="polite">
                    <span>
                        {coverage.counts.surfaces} surfaces · {coverage.counts.covered} covered · {coverage.counts.noFlux} no-flux ·{' '}
                        {coverage.counts.unassigned} unassigned
                    </span>
                    <span>
                        {coverage.counts.volumes} volumes · {materialCount} materials
                    </span>
                    {cadSourceName !== undefined && <span className="festim-coverage-source">CAD source: {cadSourceName}</span>}
                </div>
                <p className="festim-hint">
                    Coverage is advisory: an untagged surface or a surface with no boundary condition stays natural no-flux. Click a row to
                    focus the owning card; Show in CAD selects the mapped body when the source document is available.
                </p>

                <NukeSection title="Surfaces" icon="location">
                    {coverage.surfaces.length === 0 ? (
                        <NukeEmptyState
                            icon="location"
                            title="No surface subdomain"
                            message="Add the boundaries that carry boundary conditions; coverage tracks each surface status here."
                        />
                    ) : (
                        <div className="festim-coverage-list">{surfaceRows}</div>
                    )}
                </NukeSection>

                <NukeSection title="Volumes" icon="archive">
                    {coverage.volumes.length === 0 ? (
                        <NukeEmptyState
                            icon="archive"
                            title="No volume subdomain"
                            message="Add the volumes the physics fills; coverage reports missing materials and source/initial-condition counts here."
                        />
                    ) : (
                        <div className="festim-coverage-list">{volumeRows}</div>
                    )}
                </NukeSection>

                <NukeSection title="Mesh links" icon="link">
                    <p className="festim-hint">
                        CAD selector ↔ subdomain id bindings persist across remeshes. A surface selects a body only when its selector maps
                        directly or its CAD surface names a parent volume; selection is body-level, not a face.
                    </p>
                    {regionLinks.length === 0 ? (
                        <NukeEmptyState
                            icon="link"
                            title="No region link"
                            message="Import a CAD mesh or author region links to bind selectors to subdomain ids."
                        />
                    ) : (
                        <div className="festim-coverage-links">
                            {regionLinks.map((link, index) => (
                                <div className="festim-coverage-link" key={`${link.selector}-${link.kind ?? 'volume'}-${link.id}-${index}`}>
                                    <span className="festim-coverage-selector">{link.selector}</span>
                                    <span className="festim-coverage-link-target">
                                        → {link.kind ?? 'volume'} id {link.id}
                                    </span>
                                    {link.role !== undefined && <span className="festim-coverage-link-note">role {link.role}</span>}
                                    {link.materialId !== undefined && (
                                        <span className="festim-coverage-link-note">material id {link.materialId}</span>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                    {coverage.linkIssues.map((issue, index) => (
                        <p className="festim-coverage-issue" key={`coverage-link-issue-${index}`}>
                            {issue}
                        </p>
                    ))}
                </NukeSection>
            </NukePanel>
        </div>
    );
}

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
 * New OpenFOAM Studio project and template picker.
 *
 * Mirrors the FESTIM/OpenMC New Project dialogs: one modal with a project name,
 * the buildable foamForNuclear templates, and a short parameter preview. The
 * full parameter form stays in the Case tab after creation.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeBadge, NukeDialog, NukeFormRow } from 'nuke-essentials/lib/theme/browser/components';
import type { FfnTemplateDescriptor } from '../../common/openfoam-studio-protocol';
import { partitionTemplates } from './openfoam-dashboard-model';
import type { OpenFOAMTemplateCard } from './openfoam-dashboard-model';

/** Values returned by the New Project dialog. */
export interface OpenFOAMNewProjectRequest {
    /** Case slug used for the project file and case directory. */
    name: string;
    /** Buildable template selected in the dialog. */
    templateId: string;
}

/** Props for {@link OpenFOAMNewProjectDialog}. */
export interface OpenFOAMNewProjectDialogProps {
    /** Template catalog; falls back to the built-in buildable cards when absent. */
    templates?: readonly FfnTemplateDescriptor[];
    /** Template selected before the dialog opened. */
    initialTemplateId: string;
    /** Close without creating a project. */
    onCancel(): void;
    /** Create an unsaved project from the selected template. */
    onCreate(request: OpenFOAMNewProjectRequest): void;
}

const BLANK: Omit<OpenFOAMTemplateCard, 'kindLabel'> & { kindLabel: 'Custom' } = {
    id: 'blank',
    name: 'Blank project',
    kind: 'guided',
    kindLabel: 'Custom',
    description: 'Set up your own solver, mesh, and boundary conditions.',
    solver: 'Choose in Case',
    parameterSummary: 'Save an unfinished draft and fill in the case at your own pace.',
    buildable: true
};

/** Built-in buildable cards used while the catalog is loading or unavailable. */
const FALLBACK_TEMPLATES: readonly OpenFOAMTemplateCard[] = [
    {
        id: 'slab-1d-1g',
        name: 'Guided 1D reactor slab',
        kind: 'guided',
        kindLabel: 'Guided',
        description: 'One-group neutron diffusion in a 1D slab with the foamForNuclear tutorial cross sections.',
        solver: 'GeN-Foam · diffusionNeutronics',
        parameterSummary: 'Height, axial cells, end time, time step, write interval, fuel fraction, MPI.',
        buildable: true
    },
    {
        id: '2d-fftf',
        name: '2D FFTF core',
        kind: 'reactor',
        kindLabel: 'Reactor',
        description: 'Fixed reduced 2D FFTF wedge core with five radial regions and sodium thermal hydraulics.',
        solver: 'GeN-Foam · diffusionNeutronics + onePhase',
        parameterSummary: 'Power, inlet temperature, mass flow, steady/transient, end time, time step, MPI.',
        buildable: true
    },
    {
        id: '3d-small-esfr',
        name: '3D SmallESFR core',
        kind: 'reactor',
        kindLabel: 'Reactor',
        description: 'Fixed reduced SmallESFR sector with five radial regions and sodium thermal hydraulics.',
        solver: 'GeN-Foam · diffusionNeutronics + onePhase',
        parameterSummary: 'Power, inlet temperature, mass flow, steady/transient, end time, time step, MPI.',
        buildable: true
    },
    {
        id: 'msr',
        name: 'Molten salt reactor',
        kind: 'reactor',
        kindLabel: 'Reactor',
        description: 'Fixed reduced MSFR sector with six-group liquid-fuel diffusion and molten-salt thermal hydraulics.',
        solver: 'GeN-Foam · diffusionNeutronics + onePhase',
        parameterSummary: 'Power, inlet and heat-exchanger temperatures, mass flow, steady/transient, end time, time step, MPI.',
        buildable: true
    },
    {
        id: 'htgr',
        name: 'HTGR core',
        kind: 'reactor',
        kindLabel: 'Reactor',
        description: 'Fixed reduced HTR-10 pebble-bed sector with a pebble/TRISO core structure and helium thermal hydraulics.',
        solver: 'GeN-Foam · diffusionNeutronics + onePhase',
        parameterSummary: 'Power, inlet temperature, mass flow, steady/transient, end time, time step, MPI.',
        buildable: true
    },
    {
        id: 'generic-pwr',
        name: 'Generic PWR fuel rod',
        kind: 'fuel',
        kindLabel: 'Fuel',
        description: 'Fixed 2D r-z PWR fuel rod for OFFBEAT thermomechanics, burnup, and fission-gas release.',
        solver: 'OFFBEAT',
        parameterSummary: 'Fuel/clad material, power history, burnup model, linear heat rate, end time, axial slices, MPI.',
        buildable: true
    }
];

/** Built-in buildable cards, also used when the catalog is not loaded. */
export function fallbackBuildableTemplates(): readonly OpenFOAMTemplateCard[] {
    return FALLBACK_TEMPLATES;
}

/** Default case slug for one template. */
export function defaultCaseNameForTemplate(templateId: string): string {
    if (templateId === 'blank') {
        return 'openfoam-case';
    }
    if (templateId === '2d-fftf') {
        return 'ffn-fftf';
    }
    if (templateId === '3d-small-esfr') {
        return 'ffn-esfr';
    }
    if (templateId === 'msr') {
        return 'ffn-msfr';
    }
    if (templateId === 'htgr') {
        return 'ffn-htgr';
    }
    if (templateId === 'generic-pwr') {
        return 'ffn-pwr';
    }
    return 'ffn-guided-slab';
}

/** Case-name validity shared with the Case tab. */
export function validCaseName(value: string): boolean {
    return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.trim());
}

/** Render the New OpenFOAM Project picker. */
export function OpenFOAMNewProjectDialog(props: OpenFOAMNewProjectDialogProps): React.ReactElement {
    const templates = React.useMemo(() => {
        const buildable = partitionTemplates(props.templates).buildable;
        return [BLANK, ...(buildable.length > 0 ? buildable : FALLBACK_TEMPLATES)];
    }, [props.templates]);
    const initial = templates.find((template) => template.id === props.initialTemplateId) ?? templates[0];
    const [selectedId, setSelectedId] = React.useState(initial.id);
    const [name, setName] = React.useState(defaultCaseNameForTemplate(initial.id));
    const [nameEdited, setNameEdited] = React.useState(false);
    const selected = templates.find((template) => template.id === selectedId) ?? initial;
    const validName = validCaseName(name);

    const select = (template: (typeof templates)[number]): void => {
        setSelectedId(template.id);
        if (!nameEdited) {
            setName(defaultCaseNameForTemplate(template.id));
        }
    };

    return (
        <NukeDialog
            title="New OpenFOAM Project"
            maxWidth={980}
            className="openfoam-new-project-dialog"
            onClose={props.onCancel}
            footer={
                <>
                    <button type="button" className="theia-button secondary" onClick={props.onCancel}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="theia-button primary"
                        disabled={!validName}
                        onClick={() => props.onCreate({ name: name.trim(), templateId: selected.id })}
                    >
                        <i className="codicon codicon-add" aria-hidden="true" /> Create Project
                    </button>
                </>
            }
        >
            <p className="openfoam-dialog-subtitle">Start with a blank project or a ready-to-build template.</p>
            <NukeFormRow
                label="Project name"
                hint="Used for the project file and case directory; letters, digits, dots, underscores, or dashes."
            >
                <input
                    className="theia-input"
                    aria-label="Project name"
                    value={name}
                    aria-invalid={validName ? undefined : true}
                    onChange={(event) => {
                        setName(event.target.value);
                        setNameEdited(true);
                    }}
                />
            </NukeFormRow>
            <div className="openfoam-new-project-grid" role="group" aria-label="Project choices">
                {templates.map((template) => {
                    const isSelected = template.id === selected.id;
                    return (
                        <button
                            key={template.id}
                            type="button"
                            aria-pressed={isSelected}
                            className={`openfoam-template-card openfoam-new-project-card${isSelected ? ' is-selected' : ''}`}
                            onClick={() => select(template)}
                        >
                            <div className="openfoam-template-head">
                                <div className="openfoam-template-title">
                                    <span className="openfoam-template-name">{template.name}</span>
                                    {template.id !== BLANK.id && <span className="openfoam-template-id">{template.id}</span>}
                                </div>
                                <div className="openfoam-template-badges">
                                    <NukeBadge>{template.kindLabel}</NukeBadge>
                                    {isSelected && <NukeBadge className="openfoam-tone-ok">Selected</NukeBadge>}
                                </div>
                            </div>
                            <p className="openfoam-hint">{template.description}</p>
                            {template.parameterSummary !== undefined && (
                                <span className="openfoam-source-detail">{template.parameterSummary}</span>
                            )}
                        </button>
                    );
                })}
            </div>
            <div className="openfoam-new-project-preview">
                <h4>{selected.id === BLANK.id ? 'Setup' : 'Parameters'}</h4>
                <p>{selected.parameterSummary ?? 'This template has no adjustable parameters.'}</p>
                {selected.id !== BLANK.id && (
                    <p className="openfoam-hint">The selected template opens in the Case tab with these parameters editable.</p>
                )}
            </div>
        </NukeDialog>
    );
}

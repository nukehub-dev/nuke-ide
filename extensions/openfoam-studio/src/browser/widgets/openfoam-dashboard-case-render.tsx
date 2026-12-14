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
 * Parameter-form renders for the Case tab of the OpenFOAM dashboard.
 *
 * Owns the guided slab fields, the descriptor-driven template fields and
 * the read-only advanced details, the shared output fields, and the shared
 * number-field control that were inline in the widget. The widget supplies
 * the form, template values, and updaters through the callback-shaped host
 * and keeps owning the state; its render methods delegate one line each.
 *
 * The full Case tab stays in the widget: `renderCaseTab` together with its
 * section renders reads 34 distinct widget members. The tab composition
 * (quick-start and environment card slots, the build footer with its button
 * ref and gate id, the parameter findings, and the case summary), the
 * quick-start guide (7 distinct members; its dismiss handler writes two
 * fields, refreshes, and refocuses the Case tab), and the built-case card
 * (10 distinct members) remain in the widget until their host shapes are
 * decided. This parameter-form section reads 10 host members. Deviations
 * from the inline renders are hoisted pure calls only: the form, template
 * values, and build-busy flag are read once per render through the host,
 * and the legacy template state is still read at its original short-circuit
 * points rather than hoisted.
 *
 * @module openfoam-studio/browser/widgets
 */

import * as React from '@theia/core/shared/react';
import { NukeCheckbox, NukeFormRow, NukeSelect } from 'nuke-essentials/lib/theme/browser/components';
import type { NukeSelectOption } from 'nuke-essentials/lib/theme/browser/components';
import type { FfnTemplateParameter } from '../../common/openfoam-studio-protocol';
import type { OpenFOAMCaseState } from '../../common/openfoam-state-schema';
import { guidedCaseParameters } from './openfoam-dashboard-model';
import type { OpenFOAMDashboardForm, OpenFOAMTemplateCard } from './openfoam-dashboard-model';
import { groupTemplateParameters, templateParameterLabel } from './openfoam-template-parameters';
import type { OpenFOAMTemplateParameterValues } from './openfoam-template-parameters';

/** Widget surface the parameter-form sections read; state stays in the widget. */
export interface OpenFOAMDashboardCaseRenderHost {
    /** Editable guided-case form mapped onto the project state. */
    getForm: () => OpenFOAMDashboardForm;
    /** Editable values for the active descriptor-driven template. */
    getTemplateValues: () => OpenFOAMTemplateParameterValues;
    /** Whether a case build is currently busy. */
    getBuildBusy: () => boolean;
    /** Active buildable template id (guided by default). */
    getActiveTemplateId: () => string;
    /** Legacy template state; throws when no template project is active. */
    getLegacyState: () => OpenFOAMCaseState;
    /** Whether the active template uses the guided slab form. */
    isGuidedTemplate: () => boolean;
    /** Hint text for the MPI process selector. */
    mpiHint: () => string;
    /** Select options for the MPI process selector. */
    processOptions: () => NukeSelectOption[];
    /** Edit one form field and commit the mapped state. */
    updateForm: (key: keyof OpenFOAMDashboardForm, value: string) => void;
    /** Edit one descriptor value for the next build. */
    updateTemplateValue: (key: string, value: string | boolean) => void;
}

/** Parameter-form sections of the Case tab; all state is read through the host. */
export class OpenFOAMDashboardCaseRenderController {
    constructor(private readonly host: OpenFOAMDashboardCaseRenderHost) {}

    /** Legacy Mesh/Time/Physics groups for the guided slab. */
    public renderGuidedParameterFields(invalid: ReadonlySet<string>): React.ReactNode {
        const form = this.host.getForm();
        return (
            <>
                <fieldset className="openfoam-fieldset">
                    <legend>Mesh</legend>
                    <div className="openfoam-form-grid">
                        {this.renderNumberField('slabHeight', 'Slab height (m)', invalid, 'One-group guided physics stays fixed.')}
                        {this.renderNumberField('axialCells', 'Axial cells', invalid, 'Positive integer block-mesh divisions.')}
                        {this.renderNumberField('crossSectionWidth', 'Cross-section width (m)', invalid)}
                        {this.renderNumberField('crossSectionDepth', 'Cross-section depth (m)', invalid)}
                    </div>
                </fieldset>
                <fieldset className="openfoam-fieldset">
                    <legend>Time</legend>
                    <div className="openfoam-form-grid">
                        {this.renderNumberField('endTime', 'End time (s)', invalid)}
                        {this.renderNumberField('timeStep', 'Time step (s)', invalid, 'The guided default is 1e-9 s.')}
                        {this.renderNumberField('writeInterval', 'Write interval', invalid)}
                    </div>
                </fieldset>
                <fieldset className="openfoam-fieldset">
                    <legend>Physics</legend>
                    <div className="openfoam-form-grid">
                        {this.renderNumberField('fuelFraction', 'Fuel fraction', invalid, 'Between 0 and 1.')}
                        <NukeFormRow label="MPI processes" hint={this.host.mpiHint()}>
                            <NukeSelect
                                value={form.processes}
                                onChange={(value) => this.host.updateForm('processes', value)}
                                options={this.host.processOptions()}
                                ariaLabel="MPI processes"
                                disabled={this.host.getBuildBusy()}
                            />
                        </NukeFormRow>
                    </div>
                </fieldset>
            </>
        );
    }

    /** Descriptor-driven Mesh/Time/Physics/Output groups for a ported template. */
    public renderDescriptorParameterFields(template: OpenFOAMTemplateCard | undefined, invalid: ReadonlySet<string>): React.ReactNode {
        if (template === undefined) {
            return null;
        }
        return groupTemplateParameters(template.parameters).map((group) => (
            <fieldset className="openfoam-fieldset" key={group.group}>
                <legend>{group.group}</legend>
                <div className="openfoam-form-grid">
                    {group.parameters.map((parameter) => this.renderTemplateParameterField(parameter, invalid))}
                </div>
            </fieldset>
        ));
    }

    /** Render one descriptor-driven control. */
    public renderTemplateParameterField(parameter: FfnTemplateParameter, invalid: ReadonlySet<string>): React.ReactNode {
        const value = this.host.getTemplateValues()[parameter.key];
        const buildBusy = this.host.getBuildBusy();
        const label = templateParameterLabel(parameter);
        const hint = parameter.description;
        if (parameter.kind === 'boolean') {
            return (
                <NukeFormRow key={parameter.key} label={parameter.label} hint={hint}>
                    <NukeCheckbox
                        checked={value === true}
                        onChange={(checked) => this.host.updateTemplateValue(parameter.key, checked)}
                        ariaLabel={parameter.label}
                        disabled={buildBusy}
                    >
                        {parameter.label}
                    </NukeCheckbox>
                </NukeFormRow>
            );
        }
        if (parameter.kind === 'select') {
            const options = (parameter.options ?? []).map((option) => ({ value: option.value, label: option.label }));
            return (
                <NukeFormRow key={parameter.key} label={parameter.label} hint={hint}>
                    <NukeSelect
                        value={typeof value === 'string' ? value : ''}
                        onChange={(next) => this.host.updateTemplateValue(parameter.key, next)}
                        options={options}
                        ariaLabel={parameter.label}
                        disabled={buildBusy}
                    />
                </NukeFormRow>
            );
        }
        return (
            <NukeFormRow key={parameter.key} label={label} hint={hint}>
                <input
                    className="theia-input openfoam-number-input"
                    type="number"
                    step={parameter.kind === 'integer' ? 1 : (parameter.step ?? 'any')}
                    min={parameter.kind === 'integer' ? (parameter.min ?? 1) : parameter.min}
                    max={parameter.max}
                    value={typeof value === 'string' ? value : String(value ?? '')}
                    aria-label={label}
                    aria-invalid={invalid.has(parameter.key) ? true : undefined}
                    aria-describedby={invalid.has(parameter.key) ? 'openfoam-form-findings' : undefined}
                    onChange={(event) => this.host.updateTemplateValue(parameter.key, event.target.value)}
                    disabled={buildBusy}
                />
            </NukeFormRow>
        );
    }

    /** Project name and output directory shared by every template. */
    public renderOutputFields(invalid: ReadonlySet<string>): React.ReactNode {
        const form = this.host.getForm();
        return (
            <fieldset className="openfoam-fieldset">
                <legend>Output</legend>
                <div className="openfoam-form-grid">
                    <NukeFormRow label="Project name" hint="Writes <name>.nuke-openfoam and <name>/ in the output directory.">
                        <input
                            className="theia-input"
                            type="text"
                            value={form.projectName}
                            aria-label="Project name"
                            aria-invalid={invalid.has('projectName') ? true : undefined}
                            aria-describedby={invalid.has('projectName') ? 'openfoam-form-findings' : undefined}
                            onChange={(event) => this.host.updateForm('projectName', event.target.value)}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Output directory" hint="Defaults to the workspace openfoam-cases folder.">
                        <input
                            className="theia-input"
                            type="text"
                            value={form.outputDirectory}
                            aria-label="Output directory"
                            aria-invalid={invalid.has('outputDirectory') ? true : undefined}
                            aria-describedby={invalid.has('outputDirectory') ? 'openfoam-form-findings' : undefined}
                            onChange={(event) => this.host.updateForm('outputDirectory', event.target.value)}
                        />
                    </NukeFormRow>
                </div>
            </fieldset>
        );
    }

    /** Read-only solver/template details for the active case. */
    public renderTemplateAdvanced(template: OpenFOAMTemplateCard | undefined): React.ReactNode {
        return (
            <details className="openfoam-details openfoam-advanced">
                <summary>Advanced</summary>
                <div className="openfoam-details-body">
                    <dl className="openfoam-env-grid">
                        <div className="openfoam-env-item">
                            <dt>Solver</dt>
                            <dd>{template?.solver ?? this.host.getLegacyState().solver}</dd>
                        </div>
                        <div className="openfoam-env-item">
                            <dt>Template</dt>
                            <dd>{template?.id ?? this.host.getActiveTemplateId()}</dd>
                        </div>
                        {this.host.isGuidedTemplate() && (
                            <div className="openfoam-env-item">
                                <dt>Cross-section</dt>
                                <dd>{guidedCaseParameters(this.host.getForm()).crossSection?.join(' m × ') + ' m'}</dd>
                            </div>
                        )}
                        {template?.reference !== undefined && (
                            <div className="openfoam-env-item">
                                <dt>Reference</dt>
                                <dd>{template.reference}</dd>
                            </div>
                        )}
                    </dl>
                    <p className="openfoam-hint">
                        {template?.parameterSummary ??
                            `Boundary conditions stay template-fixed: ${this.host
                                .getLegacyState()
                                .boundaryConditions.map((entry) => `${entry.patch} (${entry.kind})`)
                                .join(', ')}.`}
                    </p>
                </div>
            </details>
        );
    }

    /** Number input bound to one guided-form field. */
    public renderNumberField(
        key: keyof OpenFOAMDashboardForm,
        label: string,
        invalid: ReadonlySet<string>,
        hint?: string
    ): React.ReactNode {
        return (
            <NukeFormRow label={label} hint={hint}>
                <input
                    className="theia-input openfoam-number-input"
                    type="number"
                    step="any"
                    min="0"
                    value={this.host.getForm()[key]}
                    aria-label={label}
                    aria-invalid={invalid.has(key) ? true : undefined}
                    aria-describedby={invalid.has(key) ? 'openfoam-form-findings' : undefined}
                    onChange={(event) => this.host.updateForm(key, event.target.value)}
                />
            </NukeFormRow>
        );
    }
}

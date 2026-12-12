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
 * New-project template picker for the FESTIM dashboard.
 *
 * Cards are keyboard-selectable, the blank project is selected by default,
 * and the preview summarises the model before it is created. The dialog
 * renders inside the dashboard widget so its narrow-panel container queries
 * follow the editor width rather than the browser viewport.
 *
 * @module festim-studio/browser/widgets/new-project
 */

import * as React from '@theia/core/shared/react';
import { Tooltip, useDialogFocusTrap } from 'nuke-essentials/lib/theme/browser/components';
import {
    FESTIM_PROJECT_TEMPLATE_DEFINITIONS,
    FestimProjectTemplateParameter,
    previewFestimProjectTemplate
} from '../../../common/project-templates';
import { FestimNewProjectTemplateId, NewProjectRequest } from '../../../common/new-project';
import { formatTemplateParameterValue, parseTemplateParameterValue } from './new-project-parameter-format';
// Keep the picker's public exports compatible with existing dashboard imports.
export { buildNewProjectState } from '../../../common/new-project';
export type { FestimNewProjectTemplateId, NewProjectRequest } from '../../../common/new-project';

/** Props for {@link NewProjectDialog}. */
export interface NewProjectDialogProps {
    /** Close without creating anything. */
    onCancel(): void;
    /** Create the selected template. */
    onCreate(request: NewProjectRequest): void;
}

/** One picker card, including the synthetic blank project. */
interface TemplateCard {
    readonly id: FestimNewProjectTemplateId;
    readonly name: string;
    readonly description: string;
    readonly icon: string;
    readonly whatYouGet: readonly string[];
    readonly parameters: readonly FestimProjectTemplateParameter[];
    readonly requires?: string;
    readonly badge?: string;
}

/** Blank project card shown before the shipped templates. */
const BLANK_TEMPLATE: TemplateCard = {
    id: 'blank',
    name: 'Blank project',
    description: 'Start from an empty state and build the case tab by tab.',
    icon: 'codicon codicon-file-add',
    whatYouGet: ['Empty schema with solver defaults', 'Full dashboard for every physics section', 'Setup Checklist guides the next step'],
    parameters: [],
    requires: 'Needs a Python environment with FESTIM and DOLFINx to run.'
};

/** Blank plus the shipped starter cases. */
const TEMPLATE_CARDS: readonly TemplateCard[] = [BLANK_TEMPLATE, ...FESTIM_PROJECT_TEMPLATE_DEFINITIONS];

/** Default parameter values for a template. */
function defaultParameters(template: TemplateCard): Record<string, number> {
    const values: Record<string, number> = {};
    for (const parameter of template.parameters) {
        values[parameter.key] = parameter.default;
    }
    return values;
}

/** Human-readable default project name for a template. */
function defaultProjectName(template: TemplateCard): string {
    return template.id === 'blank' ? 'Untitled FESTIM Project' : template.name;
}

/**
 * Render one numeric parameter field.
 *
 * The field is a text input showing the shared significant-digit format
 * (large/small magnitudes in trimmed scientific notation) rather than a
 * bare integer. While focused it keeps the raw typed text and commits
 * each parseable number exactly; on blur it re-expresses the stored
 * value. Formatting never changes the stored numeric value, and range
 * clamping stays with the template builders.
 */
function ParameterField(props: {
    parameter: FestimProjectTemplateParameter;
    value: number;
    onChange(value: number): void;
}): React.ReactElement {
    const { parameter, value, onChange } = props;
    const id = `festim-new-project-parameter-${parameter.key}`;
    const storedValue = Number.isFinite(value) ? value : parameter.default;
    const [text, setText] = React.useState(() => formatTemplateParameterValue(storedValue));
    const [focused, setFocused] = React.useState(false);

    React.useEffect(() => {
        if (!focused) {
            setText(formatTemplateParameterValue(storedValue));
        }
    }, [storedValue, focused]);

    return (
        <div className="new-project-parameter">
            <label htmlFor={id}>{parameter.label}</label>
            <div className="new-project-parameter-input">
                <input
                    id={id}
                    type="text"
                    inputMode="decimal"
                    value={text}
                    onFocus={() => setFocused(true)}
                    onBlur={(event) => {
                        setFocused(false);
                        const parsed = parseTemplateParameterValue(event.target.value);
                        setText(formatTemplateParameterValue(parsed ?? storedValue));
                    }}
                    onChange={(event) => {
                        setText(event.target.value);
                        const next = parseTemplateParameterValue(event.target.value);
                        if (next !== undefined) {
                            onChange(next);
                        }
                    }}
                />
                {parameter.unit && <span className="new-project-parameter-unit">{parameter.unit}</span>}
            </div>
        </div>
    );
}

/**
 * Template picker dialog. Renders a radio-style card group, parameter fields
 * for the selected template, and a live preview summary.
 */
export function NewProjectDialog(props: NewProjectDialogProps): React.ReactElement {
    const { onCancel, onCreate } = props;
    const [selectedId, setSelectedId] = React.useState<FestimNewProjectTemplateId>('blank');
    const [name, setName] = React.useState(defaultProjectName(BLANK_TEMPLATE));
    const [parameters, setParameters] = React.useState<Record<string, number>>({});
    const cardRefs = React.useRef<Array<HTMLDivElement | null>>([]);
    const dialogRef = useDialogFocusTrap<HTMLDivElement>({ onEscape: onCancel });

    const selected = TEMPLATE_CARDS.find((template) => template.id === selectedId) ?? BLANK_TEMPLATE;

    React.useEffect(() => {
        // Focus the selected card so keyboard users land in the picker.
        const index = TEMPLATE_CARDS.findIndex((template) => template.id === selected.id);
        window.setTimeout(() => cardRefs.current[index]?.focus(), 0);
    }, [selected.id]);

    const selectTemplate = (template: TemplateCard): void => {
        setSelectedId(template.id);
        setName(defaultProjectName(template));
        setParameters(defaultParameters(template));
    };

    const moveSelection = (delta: number): void => {
        const index = TEMPLATE_CARDS.findIndex((template) => template.id === selectedId);
        const nextIndex = (index + delta + TEMPLATE_CARDS.length) % TEMPLATE_CARDS.length;
        const next = TEMPLATE_CARDS[nextIndex];
        selectTemplate(next);
        window.setTimeout(() => cardRefs.current[nextIndex]?.focus(), 0);
    };

    const preview = previewFestimProjectTemplate(selected.id, parameters);
    const canCreate = name.trim().length > 0;

    const create = (): void => {
        if (!canCreate) {
            return;
        }
        onCreate({ templateId: selected.id, name: name.trim(), parameters });
    };

    return (
        <div
            className="new-project-overlay"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                    onCancel();
                }
            }}
        >
            <div ref={dialogRef} className="new-project-dialog" role="dialog" aria-modal="true" aria-labelledby="festim-new-project-title">
                <div className="new-project-header">
                    <div>
                        <h2 id="festim-new-project-title">New FESTIM Project</h2>
                        <p>Start from a runnable template or a blank model. You can change everything afterwards.</p>
                    </div>
                    <Tooltip content="Close" position="left">
                        <button type="button" className="theia-button secondary icon-only" onClick={onCancel} aria-label="Close">
                            <i className="codicon codicon-close"></i>
                        </button>
                    </Tooltip>
                </div>

                <div className="new-project-name">
                    <label htmlFor="festim-new-project-name">Project name</label>
                    <input
                        id="festim-new-project-name"
                        type="text"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        placeholder="Project name"
                    />
                </div>

                <div className="new-project-cards" role="radiogroup" aria-label="Project templates">
                    {TEMPLATE_CARDS.map((template, index) => {
                        const isSelected = template.id === selectedId;
                        return (
                            <div
                                key={template.id}
                                ref={(element) => {
                                    cardRefs.current[index] = element;
                                }}
                                className={`new-project-card ${isSelected ? 'selected' : ''}`}
                                role="radio"
                                aria-checked={isSelected}
                                aria-label={`${template.name}. ${template.description}`}
                                tabIndex={isSelected ? 0 : -1}
                                data-nuke-dialog-initial-focus={isSelected ? 'true' : undefined}
                                onClick={() => selectTemplate(template)}
                                onKeyDown={(event) => {
                                    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                                        event.preventDefault();
                                        moveSelection(1);
                                    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                                        event.preventDefault();
                                        moveSelection(-1);
                                    } else if (event.key === 'Enter' || event.key === ' ') {
                                        event.preventDefault();
                                        selectTemplate(template);
                                    }
                                }}
                            >
                                <div className="new-project-card-head">
                                    <i className={template.icon} aria-hidden="true"></i>
                                    <span className="new-project-card-name">{template.name}</span>
                                    {template.badge && <span className="new-project-card-badge">{template.badge}</span>}
                                </div>
                                <p className="new-project-card-description">{template.description}</p>
                                <ul className="new-project-card-list">
                                    {template.whatYouGet.map((item) => (
                                        <li key={item}>{item}</li>
                                    ))}
                                </ul>
                                <div className="new-project-card-preview">{previewFestimProjectTemplate(template.id)}</div>
                            </div>
                        );
                    })}
                </div>

                <div className="new-project-details" tabIndex={0} aria-label="Template parameters and preview">
                    <div className="new-project-parameters">
                        <h3>Parameters</h3>
                        {selected.parameters.length > 0 ? (
                            <div className="new-project-parameter-grid">
                                {selected.parameters.map((parameter) => (
                                    <ParameterField
                                        key={`${selected.id}-${parameter.key}`}
                                        parameter={parameter}
                                        value={parameters[parameter.key] ?? parameter.default}
                                        onChange={(value) =>
                                            setParameters((current) => ({
                                                ...current,
                                                [parameter.key]: value
                                            }))
                                        }
                                    />
                                ))}
                            </div>
                        ) : (
                            <p className="new-project-no-parameters">
                                This template has no adjustable parameters; it creates the case exactly as described.
                            </p>
                        )}
                        <div className="new-project-preview-summary">
                            <span className="new-project-preview-label">Preview</span>
                            <span>{preview}</span>
                        </div>
                        {selected.requires && <p className="new-project-requirement">{selected.requires}</p>}
                    </div>
                </div>

                <p className="new-project-footnote">
                    Runs need a Python environment with FESTIM and DOLFINx. The Results tab Setup Checklist and the environment health check
                    report anything missing.
                </p>

                <div className="new-project-footer">
                    <button type="button" className="theia-button secondary" onClick={onCancel}>
                        Cancel
                    </button>
                    <button type="button" className="theia-button primary" onClick={create} disabled={!canCreate}>
                        Create Project
                    </button>
                </div>
            </div>
        </div>
    );
}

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

import * as React from '@theia/core/shared/react';
import { NukeDialog, NukeSearchInput } from 'nuke-essentials/lib/theme/browser/components';
import { type DocumentTemplate } from '../../../common/document-templates';
import { type ComponentTemplate } from '../../../common/component-templates';
import { type SampleProject } from '../../../common/sample-projects';
import { ComponentSketch } from './component-sketch';

interface DocumentTemplatePickerProps {
    readonly templates: ReadonlyArray<DocumentTemplate>;
    readonly componentTemplates?: ReadonlyArray<ComponentTemplate>;
    readonly samples?: ReadonlyArray<SampleProject>;
    readonly onSelect: (templateId: string) => void;
    readonly onCreateComponentTemplate?: (templateId: string) => void;
    readonly onSelectSample?: (sampleId: string) => void;
    readonly onDownloadSample?: (sampleId: string) => void;
    readonly onCancel: () => void;
}

/** CSS modifier for a sample badge; every badge value has one. */
function sampleBadgeClass(badge: SampleProject['badge']): string {
    switch (badge) {
        case 'Fast':
            return 'cad-template-badge-fast';
        case 'Large model':
            return 'cad-template-badge-large';
        case 'External':
            return 'cad-template-badge-external';
        default:
            return '';
    }
}

type Filter = 'All' | 'Blank' | 'Components' | 'Examples';

function searchable(text: string): string {
    return text.toLowerCase().replace(/[-_]/g, '');
}

export function DocumentTemplatePicker(props: DocumentTemplatePickerProps): React.ReactElement {
    const { templates, componentTemplates, samples, onSelect, onCreateComponentTemplate, onSelectSample, onDownloadSample, onCancel } =
        props;
    const [pendingExternal, setPendingExternal] = React.useState<SampleProject | undefined>(undefined);

    const [query, setQuery] = React.useState('');
    const [filter, setFilter] = React.useState<Filter>('All');
    const picker = React.useRef<HTMLDivElement>(null);
    const results = React.useRef<HTMLDivElement>(null);
    const lastExternal = React.useRef<string | undefined>(undefined);

    React.useEffect(() => {
        results.current?.scrollTo(0, 0);
    }, [query, filter]);

    const focusSearch = (): void => picker.current?.querySelector('input')?.focus();
    React.useEffect(() => {
        if (pendingExternal) {
            lastExternal.current = pendingExternal.id;
        } else if (lastExternal.current) {
            // Returning from the STEP choice should reveal the same card even in a long list.
            picker.current?.querySelector<HTMLButtonElement>(`[data-sample-id="${lastExternal.current}"]`)?.focus();
        } else {
            focusSearch();
        }
    }, [pendingExternal]);

    if (pendingExternal !== undefined) {
        const download = pendingExternal.download;
        return (
            <NukeDialog
                key="source"
                title={pendingExternal.name}
                onClose={() => setPendingExternal(undefined)}
                footer={
                    <div className="cad-template-picker-actions">
                        {download !== undefined && onDownloadSample !== undefined && (
                            <button
                                className="theia-button"
                                onClick={() => {
                                    onDownloadSample(pendingExternal.id);
                                    setPendingExternal(undefined);
                                }}
                            >
                                <span className="codicon codicon-cloud-download" /> Download {download.sizeLabel}
                            </button>
                        )}
                        <button
                            className="theia-button secondary"
                            onClick={() => {
                                onSelectSample?.(pendingExternal.id);
                                setPendingExternal(undefined);
                            }}
                        >
                            Choose local STEP…
                        </button>
                        <button className="theia-button secondary" onClick={() => setPendingExternal(undefined)}>
                            Back
                        </button>
                    </div>
                }
            >
                <div className="cad-template-source">
                    <div className="cad-template-description">{pendingExternal.description}</div>
                    {download !== undefined && (
                        <div className="cad-template-section-hint">
                            {download.sizeLabel} · {download.license} license · Proxima Fusion open stellarator models
                        </div>
                    )}
                    <div className="cad-template-section-hint">
                        Download the STEP or choose a local copy. NukeIDE stores it in a .parts folder beside your saved .nuke-cad project.
                    </div>
                </div>
            </NukeDialog>
        );
    }

    // Accept both W7-X and W7X while keeping the registry order for filtered results.
    const terms = searchable(query).split(/\s+/).filter(Boolean);
    const matches = (...fields: string[]): boolean => {
        const text = searchable(fields.join(' '));
        return terms.every((term) => text.includes(term));
    };
    const blanks = templates.filter((t) => matches(t.name, t.description, ...Object.keys(t.parameters)));
    const components = onCreateComponentTemplate
        ? (componentTemplates ?? []).filter((t) => matches(t.name, t.description, t.category, ...t.keywords))
        : [];
    const examples = onSelectSample ? (samples ?? []).filter((s) => matches(s.name, s.description, s.badge ?? '')) : [];
    const counts: Record<Filter, number> = {
        All: blanks.length + components.length + examples.length,
        Blank: blanks.length,
        Components: components.length,
        Examples: examples.length
    };
    const reset = (): void => {
        setFilter('All');
        setQuery('');
        focusSearch();
    };
    return (
        <NukeDialog
            title="New Document"
            onClose={onCancel}
            closeOnEscape={!query}
            maxWidth={780}
            className="cad-template-dialog"
            bodyClassName="cad-template-picker"
            rootProps={{
                ref: picker,
                onKeyDown: (e) => {
                    if (e.key === 'Escape' && query) {
                        e.stopPropagation();
                        setQuery('');
                        focusSearch();
                    } else if (e.key === 'ArrowDown' && e.target instanceof HTMLInputElement) {
                        e.preventDefault();
                        picker.current?.querySelector<HTMLButtonElement>('.cad-template-item')?.focus();
                    }
                }
            }}
        >
            <div className="cad-template-controls">
                <NukeSearchInput
                    value={query}
                    onChange={setQuery}
                    ariaLabel="Search CAD templates"
                    placeholder="Search by name or keyword…"
                />
                <div className="cad-template-filters" role="group" aria-label="Starting point">
                    {(Object.keys(counts) as Filter[]).map((label) => (
                        <button key={label} aria-pressed={filter === label} onClick={() => setFilter(label)}>
                            {label} <span>{counts[label]}</span>
                        </button>
                    ))}
                </div>
            </div>
            <div className="cad-template-results" ref={results}>
                {counts[filter] === 0 && (
                    <div className="cad-template-no-results">
                        <strong>No matching templates</strong>
                        <button className="theia-button secondary" onClick={reset}>
                            Reset filters
                        </button>
                    </div>
                )}
                {(filter === 'All' || filter === 'Blank') && blanks.length > 0 && (
                    <div className="cad-template-section">
                        <div className="cad-template-section-title">Start blank</div>
                        <div className="cad-template-list">
                            {blanks.map((template) => (
                                <button key={template.id} className="cad-template-item" onClick={() => onSelect(template.id)}>
                                    <span className="cad-template-name">{template.name}</span>
                                    <span className="cad-template-description">{template.description}</span>
                                    {Object.keys(template.parameters).length > 0 && (
                                        <span className="cad-template-params">
                                            {Object.entries(template.parameters)
                                                .map(([name, value]) => `${name}=${value}`)
                                                .join(', ')}
                                        </span>
                                    )}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
                {(filter === 'All' || filter === 'Components') && components.length > 0 && onCreateComponentTemplate && (
                    <div className="cad-template-section">
                        <div className="cad-template-section-title">Parametric components</div>
                        <div className="cad-template-section-hint">
                            Choose a part, then save it to build the model with default dimensions.
                        </div>
                        <div className="cad-template-list">
                            {components.map((template) => (
                                <button
                                    key={template.id}
                                    className="cad-template-item cad-template-component"
                                    onClick={() => onCreateComponentTemplate(template.id)}
                                >
                                    <ComponentSketch id={template.id} />
                                    <span className="cad-template-copy">
                                        <span className="cad-template-name">{template.name}</span>
                                        <span className="cad-template-description">{template.description}</span>
                                    </span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}
                {(filter === 'All' || filter === 'Examples') && examples.length > 0 && onSelectSample && (
                    <div className="cad-template-section">
                        <div className="cad-template-section-title">Example projects</div>
                        <div className="cad-template-section-hint">
                            Save an editable copy to explore a model. External projects need a STEP file.
                        </div>
                        <div className="cad-template-list">
                            {examples.map((sample) => (
                                <button
                                    key={sample.id}
                                    className="cad-template-item cad-template-sample"
                                    data-sample-id={sample.id}
                                    onClick={() => {
                                        if (sample.external === true) {
                                            setPendingExternal(sample);
                                        } else {
                                            onSelectSample(sample.id);
                                        }
                                    }}
                                >
                                    <span className="cad-template-sample-header">
                                        <span className="cad-template-name">{sample.name}</span>
                                        {sample.badge !== undefined && (
                                            <span className={`cad-template-badge ${sampleBadgeClass(sample.badge)}`}>{sample.badge}</span>
                                        )}
                                    </span>
                                    <span className="cad-template-description">{sample.description}</span>
                                    {sample.warning !== undefined && (
                                        <span className="cad-template-warning">
                                            <span className="codicon codicon-warning" aria-hidden="true" />
                                            <span>{sample.warning}</span>
                                        </span>
                                    )}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </div>
            <div className="cad-template-picker-actions">
                <span role="status">
                    {counts[filter]} {counts[filter] === 1 ? 'result' : 'results'}
                </span>
                <button className="theia-button secondary" onClick={onCancel}>
                    Cancel
                </button>
            </div>
        </NukeDialog>
    );
}

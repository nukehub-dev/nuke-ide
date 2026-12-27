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
 * Read-only renderer for a saved, disconnected ipywidgets summary. Every
 * control is rendered disabled; no event handler or widget runtime is loaded.
 *
 * @module nuke-notebook/browser/results
 */

import * as React from '@theia/core/shared/react';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { describePassiveWidget } from './notebook-passive-widget';
import type { PassiveWidgetSummary } from './notebook-passive-widget';
import './notebook-passive-widget-view.css';

export interface NotebookPassiveWidgetViewProps {
    readonly widget: PassiveWidgetSummary;
    readonly identityKey?: string;
    readonly onShowInResults?: () => void;
    readonly onCopyText?: () => void;
}

function DisconnectedControl({ widget }: { readonly widget: PassiveWidgetSummary }): React.ReactElement {
    const label = widget.description || `${widget.modelName} ${widget.modelId}`;
    switch (widget.kind) {
        case 'slider': {
            const min = widget.min ?? Math.min(widget.value, 0);
            const max = widget.max ?? Math.max(widget.value, 100);
            const step = widget.step ?? (widget.numericKind === 'integer' ? 1 : 'any');
            return (
                <div className="nuke-notebook-saved-widget-control">
                    <label className="nuke-notebook-saved-widget-label">
                        <span>{label}</span>
                        <input
                            type="range"
                            min={min}
                            max={max}
                            step={step}
                            value={Math.min(max, Math.max(min, widget.value))}
                            disabled
                            readOnly
                            aria-label={`${label} saved value ${widget.value}; disconnected`}
                            tabIndex={-1}
                        />
                    </label>
                    <output className="nuke-notebook-saved-widget-value">{widget.value}</output>
                </div>
            );
        }
        case 'checkbox':
            return (
                <div className="nuke-notebook-saved-widget-control">
                    <label className="nuke-notebook-saved-widget-label nuke-notebook-saved-widget-checkbox">
                        <input
                            type="checkbox"
                            checked={widget.value}
                            disabled
                            readOnly
                            aria-label={`${label} saved state ${widget.value ? 'checked' : 'unchecked'}; disconnected`}
                            tabIndex={-1}
                        />
                        <span>{label}</span>
                    </label>
                </div>
            );
        case 'dropdown':
            return (
                <div className="nuke-notebook-saved-widget-control">
                    <label className="nuke-notebook-saved-widget-label">
                        <span>{label}</span>
                        <select
                            value={widget.selectedIndex >= 0 ? String(widget.selectedIndex) : ''}
                            disabled
                            aria-label={`${label} saved selection; disconnected`}
                            tabIndex={-1}
                            onChange={() => undefined}
                        >
                            {widget.selectedIndex < 0 && <option value="">Saved value unavailable</option>}
                            {widget.options.map((option, index) => (
                                <option key={`${index}-${option.label}`} value={String(index)}>
                                    {option.label}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
            );
        case 'button':
            return (
                <div className="nuke-notebook-saved-widget-control">
                    <button type="button" className="nuke-notebook-saved-widget-button" disabled tabIndex={-1}>
                        {widget.description || 'Button'}
                    </button>
                </div>
            );
    }
}

export const NotebookPassiveWidgetView: React.FC<NotebookPassiveWidgetViewProps> = ({
    widget,
    identityKey,
    onShowInResults,
    onCopyText
}) => {
    const summary = describePassiveWidget(widget);
    const badge = (
        <span className="nuke-notebook-saved-widget-badge">
            <span className="codicon codicon-debug-disconnect" aria-hidden="true" />
            Saved widget · disconnected
        </span>
    );
    return (
        <section
            className="nuke-notebook-saved-widget"
            data-widget-kind={widget.kind}
            data-widget-identity={identityKey ?? widget.modelId}
            aria-label={`Saved ${widget.modelName} summary (disconnected)`}
        >
            <header className="nuke-notebook-saved-widget-header">
                <Tooltip
                    content="Saved widget state is shown read-only. No kernel connection or widget JavaScript is active."
                    position="bottom"
                >
                    {badge}
                </Tooltip>
                <span className="nuke-notebook-saved-widget-model" aria-hidden="true">
                    {widget.modelName}
                </span>
                <div className="nuke-notebook-saved-widget-actions">
                    {onCopyText && (
                        <button type="button" className="nuke-notebook-saved-widget-link" onClick={onCopyText}>
                            Copy text
                        </button>
                    )}
                    {onShowInResults && (
                        <button type="button" className="nuke-notebook-saved-widget-link" onClick={onShowInResults}>
                            Show in Results
                        </button>
                    )}
                </div>
            </header>
            <DisconnectedControl widget={widget} />
            <p className="nuke-notebook-saved-widget-summary" role="status">
                {summary}. Pressing or changing these controls has no effect; open the saved notebook in JupyterLab with ipywidgets to
                interact with live widgets.
            </p>
            {widget.moduleVersion && (
                <p className="nuke-notebook-saved-widget-meta">
                    Saved model source: {widget.module} · {widget.modelName} {widget.moduleVersion} · model {widget.modelId.slice(0, 16)}
                    {widget.modelId.length > 16 ? '…' : ''}
                </p>
            )}
        </section>
    );
};

export default NotebookPassiveWidgetView;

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
 * Host-rendered inline outputs for Workbench code cells.
 *
 * Outputs come from the per-editor context's cached passive records and keep
 * their model order, visibility, selection, trust policy and identity. Charts
 * reuse the local SVG renderer and table view; no Plotly runtime, webview,
 * active HTML or saved-output mutation is involved.
 *
 * @module nuke-notebook/browser/workbench/outputs
 */

import * as React from '@theia/core/shared/react';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { NotebookCellModel } from '@theia/notebook/lib/browser/view-model/notebook-cell-model';
import type { NotebookWorkbenchContext } from '../notebook-workbench-context';
import type { PinnedResult } from '../../results/notebook-results-pins';
import type { NotebookOutputRecord } from '../../results/notebook-results-service';
import { NotebookChartSvg } from '../../results/notebook-chart-svg';
import { NotebookTableView } from '../../results/notebook-table-view';
import {
    chartTablePreviewNote,
    defaultCsvFilename,
    exportTableCsvInBrowser,
    findPinForOutput,
    inlineTableForRecord,
    isOutputSelected,
    outputHeaderTitle,
    outputKindForRecord,
    outputRenderKey,
    outputSelectionKey,
    outputTextTone,
    showOutputInResults,
    toggleOutputPin
} from './notebook-workbench-output-model';
import type { OutputPinHost, OutputResultsHost, WorkbenchOutputTextTone } from './notebook-workbench-output-model';
import './notebook-workbench-outputs.css';

export interface WorkbenchCellOutputsProps {
    readonly context: NotebookWorkbenchContext;
    readonly cell: NotebookCellModel;
    readonly records: readonly NotebookOutputRecord[];
    readonly hasRawOutputs: boolean;
    readonly outputVisible: boolean;
    readonly onShowOutputs: () => void;
}

export interface WorkbenchOutputItemProps {
    readonly context: NotebookWorkbenchContext;
    readonly record: NotebookOutputRecord;
    readonly outputIndex: number;
    readonly outputCount: number;
    readonly selected: boolean;
    readonly pinnedPin?: PinnedResult;
}

interface OutputActionButtonProps {
    readonly label: string;
    readonly tooltip: string;
    readonly icon: string;
    readonly pressed?: boolean;
    readonly pressedLabel?: string;
    readonly className?: string;
    readonly onClick: () => void;
}

const OutputActionButton: React.FC<OutputActionButtonProps> = ({ label, tooltip, icon, pressed, pressedLabel, className, onClick }) => {
    const button = (
        <button
            type="button"
            className={`nuke-notebook-workbench-output-action${pressed ? ' active' : ''}${className ? ` ${className}` : ''}`}
            aria-label={pressedLabel ?? label}
            aria-pressed={pressed === undefined ? undefined : pressed}
            onClick={onClick}
        >
            <span className={`${icon} nuke-notebook-workbench-output-action-icon`} aria-hidden="true" />
            <span className="nuke-notebook-workbench-output-action-label">{label}</span>
        </button>
    );
    return (
        <Tooltip content={tooltip} position="bottom">
            {button}
        </Tooltip>
    );
};

interface PinButtonProps {
    readonly pinned: boolean;
    readonly onPin: () => void;
}

const PinButton: React.FC<PinButtonProps> = ({ pinned, onPin }) => (
    <OutputActionButton
        label="Pin"
        tooltip={pinned ? 'Unpin result' : 'Pin result'}
        icon="codicon codicon-pin"
        pressed={pinned}
        pressedLabel={pinned ? 'Unpin result' : 'Pin result'}
        className={pinned ? 'nuke-notebook-workbench-output-pin-pinned' : undefined}
        onClick={onPin}
    />
);

interface InlineChartProps {
    readonly record: NotebookOutputRecord;
    readonly title: string;
    readonly pinned: boolean;
    readonly onPin: () => void;
    readonly onExportCsv: (
        rows: readonly Record<string, unknown>[],
        columns: readonly { readonly name: string; readonly type?: string }[],
        options: { readonly spreadsheetSafe: boolean }
    ) => void;
    readonly onNotice: (message: string, kind?: 'info' | 'warning') => void;
    readonly onShowInResults: () => void;
}

const InlineChart: React.FC<InlineChartProps> = ({ record, title, pinned, onPin, onExportCsv, onNotice, onShowInResults }) => {
    const projection = record.projection;
    const chart = projection.kind === 'chart' ? projection.chart : undefined;
    const table = React.useMemo(() => inlineTableForRecord(record), [record]);
    const [mode, setMode] = React.useState<'chart' | 'table'>('chart');
    const identityKey = outputSelectionKey(record);

    React.useEffect(() => {
        if (mode === 'table' && !table) {
            setMode('chart');
        }
    }, [mode, table]);

    if (!chart) {
        return null;
    }

    const displayMode: 'chart' | 'table' = mode === 'table' && table ? 'table' : 'chart';
    return (
        <div className="nuke-notebook-workbench-inline-chart">
            <header className="nuke-notebook-workbench-output-header">
                <div className="nuke-notebook-workbench-output-title">{title}</div>
                <div className="nuke-notebook-workbench-output-actions" role="group" aria-label="Output view actions">
                    <OutputActionButton
                        label="Plot"
                        tooltip="Plot view"
                        icon="codicon codicon-graph-line"
                        pressed={displayMode === 'chart'}
                        onClick={() => setMode('chart')}
                    />
                    {table && (
                        <OutputActionButton
                            label="Table"
                            tooltip="Table view"
                            icon="codicon codicon-table"
                            pressed={displayMode === 'table'}
                            onClick={() => setMode('table')}
                        />
                    )}
                    <PinButton pinned={pinned} onPin={onPin} />
                </div>
            </header>
            <WorkbenchOutputBoundary onShowInResults={onShowInResults}>
                {displayMode === 'table' && table ? (
                    <div className="nuke-notebook-workbench-inline-table" data-projection-mode="table">
                        <p className="nuke-notebook-workbench-inline-table-scope">{chartTablePreviewNote(table)}</p>
                        <NotebookTableView
                            table={table}
                            identityKey={identityKey}
                            caption={`${title} data table`}
                            compact
                            onExportCsv={onExportCsv}
                            onNotice={onNotice}
                        />
                    </div>
                ) : (
                    <div className="nuke-notebook-workbench-output-chart-body" data-projection-mode="chart">
                        <NotebookChartSvg chart={chart} hideTitle compact height={256} onNotice={onNotice} />
                    </div>
                )}
            </WorkbenchOutputBoundary>
        </div>
    );
};

interface InlineTableProps {
    readonly record: NotebookOutputRecord;
    readonly title: string;
    readonly pinned: boolean;
    readonly onPin: () => void;
    readonly onExportCsv: (
        rows: readonly Record<string, unknown>[],
        columns: readonly { readonly name: string; readonly type?: string }[],
        options: { readonly spreadsheetSafe: boolean }
    ) => void;
    readonly onNotice: (message: string, kind?: 'info' | 'warning') => void;
    readonly onShowInResults: () => void;
}

const InlineTable: React.FC<InlineTableProps> = ({ record, title, pinned, onPin, onExportCsv, onNotice, onShowInResults }) => {
    const projection = record.projection;
    if (projection.kind !== 'table') {
        return null;
    }
    return (
        <div className="nuke-notebook-workbench-inline-table">
            <header className="nuke-notebook-workbench-output-header">
                <div className="nuke-notebook-workbench-output-title">{title}</div>
                <div className="nuke-notebook-workbench-output-actions" role="group" aria-label="Output view actions">
                    <PinButton pinned={pinned} onPin={onPin} />
                </div>
            </header>
            <WorkbenchOutputBoundary onShowInResults={onShowInResults}>
                <NotebookTableView
                    table={projection.table}
                    identityKey={outputSelectionKey(record)}
                    caption={`${title} data table`}
                    compact
                    onExportCsv={onExportCsv}
                    onNotice={onNotice}
                />
            </WorkbenchOutputBoundary>
        </div>
    );
};

export interface WorkbenchOutputFallbackProps {
    readonly message: string;
    readonly onShowInResults: () => void;
}

export const WorkbenchOutputFallback: React.FC<WorkbenchOutputFallbackProps> = ({ message, onShowInResults }) => (
    <div className="nuke-notebook-workbench-output-placeholder nuke-notebook-workbench-output-fallback" role="note">
        <p className="nuke-notebook-workbench-output-placeholder-message">{message}</p>
        <button type="button" className="nuke-notebook-workbench-output-link-button" onClick={onShowInResults}>
            <span className="codicon codicon-graph-line nuke-notebook-workbench-output-action-icon" aria-hidden="true" />
            Show in Results
        </button>
    </div>
);

interface WorkbenchOutputBoundaryProps {
    readonly onShowInResults: () => void;
    readonly children?: React.ReactNode;
}

interface WorkbenchOutputBoundaryState {
    readonly failed: boolean;
}

class WorkbenchOutputBoundary extends React.Component<WorkbenchOutputBoundaryProps, WorkbenchOutputBoundaryState> {
    constructor(props: WorkbenchOutputBoundaryProps) {
        super(props);
        this.state = { failed: false };
    }

    static getDerivedStateFromError(): WorkbenchOutputBoundaryState {
        return { failed: true };
    }

    render(): React.ReactNode {
        if (this.state.failed) {
            return (
                <WorkbenchOutputFallback
                    message="This output could not be displayed inline. The saved output is unchanged."
                    onShowInResults={this.props.onShowInResults}
                />
            );
        }
        return this.props.children;
    }
}

export const WorkbenchOutputItem: React.FC<WorkbenchOutputItemProps> = ({
    context,
    record,
    outputIndex,
    outputCount,
    selected,
    pinnedPin
}) => {
    const kind = outputKindForRecord(record);
    const projection = record.projection;
    const title = outputHeaderTitle(record, outputIndex, outputCount);
    const tone: WorkbenchOutputTextTone = projection.kind === 'text' ? outputTextTone(record, projection) : 'plain';

    const select = (): void => {
        try {
            context.selectOutput(record.cellHandle, record.outputId);
        } catch {
            // Selection is a view concern; output rendering stays available.
        }
    };
    const onShowInResults = (): void => {
        void showOutputInResults(context as unknown as OutputResultsHost, record.cellHandle, record.outputId);
    };
    const onPin = (): void => {
        toggleOutputPin(context as unknown as OutputPinHost, record, pinnedPin);
    };
    const onNotice = (message: string, noticeKind?: 'info' | 'warning'): void => {
        context.notify(message, noticeKind === 'warning' ? 'warning' : 'info');
    };
    const onExportCsv = (
        rows: readonly Record<string, unknown>[],
        columns: readonly { readonly name: string; readonly type?: string }[],
        options: { readonly spreadsheetSafe: boolean }
    ): void => {
        exportTableCsvInBrowser(
            defaultCsvFilename(record, options.spreadsheetSafe),
            rows,
            columns,
            { spreadsheetSafe: options.spreadsheetSafe },
            onNotice
        );
    };
    const pinned = Boolean(pinnedPin);

    let body: React.ReactNode;
    switch (projection.kind) {
        case 'chart':
            body = (
                <InlineChart
                    record={record}
                    title={title}
                    pinned={pinned}
                    onPin={onPin}
                    onExportCsv={onExportCsv}
                    onNotice={onNotice}
                    onShowInResults={onShowInResults}
                />
            );
            break;
        case 'table':
            body = (
                <InlineTable
                    record={record}
                    title={title}
                    pinned={pinned}
                    onPin={onPin}
                    onExportCsv={onExportCsv}
                    onNotice={onNotice}
                    onShowInResults={onShowInResults}
                />
            );
            break;
        case 'text':
        case 'markdown':
        case 'json':
            body = (
                <div className={`nuke-notebook-workbench-output-body nuke-notebook-workbench-output-body-${projection.kind}`}>
                    <pre className={`nuke-notebook-workbench-output-text nuke-notebook-workbench-output-text-${projection.kind}`}>
                        {projection.text}
                    </pre>
                    {(projection.displayTruncated || projection.outputLimited) && (
                        <p className="nuke-notebook-workbench-output-note" role="status">
                            {projection.outputLimited
                                ? 'Output was shortened by the execution limit.'
                                : 'Preview truncated for display; the saved output is unchanged.'}
                        </p>
                    )}
                </div>
            );
            break;
        case 'image':
            body = (
                <figure className="nuke-notebook-workbench-output-image">
                    <img
                        src={`data:${projection.mime};base64,${projection.data}`}
                        alt={`Notebook output image (${projection.mime}, ${projection.width} by ${projection.height} pixels)`}
                        width={projection.width}
                        height={projection.height}
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                    />
                </figure>
            );
            break;
        case 'placeholder':
            body = <WorkbenchOutputFallback message={projection.message} onShowInResults={onShowInResults} />;
            break;
    }

    const className = [
        'nuke-notebook-workbench-output',
        `nuke-notebook-workbench-output-kind-${kind}`,
        projection.kind === 'text' ? `nuke-notebook-workbench-output-tone-${tone}` : '',
        selected ? 'nuke-notebook-workbench-output-selected' : ''
    ]
        .filter(Boolean)
        .join(' ');

    return (
        <div
            className={className}
            role="listitem"
            data-output-id={record.outputId}
            data-cell-handle={String(record.cellHandle)}
            data-output-kind={kind}
            data-selected={selected ? 'true' : undefined}
            onPointerDown={select}
            onClick={select}
            onFocusCapture={select}
        >
            {body}
        </div>
    );
};

export const WorkbenchCellOutputs: React.FC<WorkbenchCellOutputsProps> = ({
    context,
    cell,
    records,
    hasRawOutputs,
    outputVisible,
    onShowOutputs
}) => {
    const [, forceUpdate] = React.useReducer((value: number) => value + 1, 0);

    React.useEffect(() => {
        const disposables: Array<{ dispose?(): void }> = [];
        const keep = (candidate: unknown): void => {
            if (!candidate) {
                return;
            }
            if (typeof (candidate as { dispose?: unknown }).dispose === 'function') {
                disposables.push(candidate as { dispose(): void });
            } else if (typeof candidate === 'function') {
                disposables.push({ dispose: candidate as () => void });
            }
        };
        keep(context.onDidChangeSelection(() => forceUpdate()));
        keep(context.resultsService.onDidChange(() => forceUpdate()));
        return () => {
            for (const disposable of disposables) {
                disposable.dispose?.();
            }
        };
    }, [context]);

    if (records.length === 0) {
        if (!hasRawOutputs) {
            return null;
        }
        return (
            <div className="nuke-notebook-workbench-cell-outputs" role="list" aria-label="Cell outputs">
                <div
                    className="nuke-notebook-workbench-output nuke-notebook-workbench-output-placeholder"
                    role="listitem"
                    data-cell-handle={String(cell.handle)}
                    data-output-kind="placeholder"
                >
                    <WorkbenchOutputFallback
                        message="This output is not available inline. Open Notebook Results to inspect the saved output."
                        onShowInResults={() => {
                            void showOutputInResults(context as unknown as OutputResultsHost, cell.handle, '');
                        }}
                    />
                </div>
            </div>
        );
    }

    if (!outputVisible) {
        return (
            <div className="nuke-notebook-workbench-collapsed-outputs">
                <button
                    type="button"
                    className="nuke-notebook-workbench-collapsed-output-button"
                    aria-expanded="false"
                    onClick={onShowOutputs}
                >
                    <span className="codicon codicon-chevron-right nuke-notebook-workbench-collapsed-icon" aria-hidden="true" />
                    <span>
                        Outputs hidden · Show {records.length} {records.length === 1 ? 'output' : 'outputs'}
                    </span>
                </button>
            </div>
        );
    }

    const pins = context.resultsService.listPins();
    const selected = context.selectedOutput;
    return (
        <div className="nuke-notebook-workbench-cell-outputs" role="list" aria-label="Cell outputs">
            {records.map((record, index) => (
                <WorkbenchOutputItem
                    key={outputRenderKey(record)}
                    context={context}
                    record={record}
                    outputIndex={index}
                    outputCount={records.length}
                    selected={isOutputSelected(selected, record)}
                    pinnedPin={findPinForOutput(pins, record)}
                />
            ))}
        </div>
    );
};

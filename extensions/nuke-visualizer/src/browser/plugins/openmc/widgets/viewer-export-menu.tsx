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

import * as React from 'react';
import { NukeSelect, NukeSwitch, Tooltip, type NukeSelectOption } from 'nuke-essentials/lib/theme/browser/components';
import {
    SCREENSHOT_FORMATS,
    SCREENSHOT_SCALES,
    screenshotFormatSupportsTransparency,
    type ScreenshotFormat,
    type ScreenshotOptions,
    type ScreenshotScale
} from '../../../viewer-core/canvas-screenshot';
import './viewer-export-menu.css';

/**
 * Props-only screenshot/export popover for the native viewers.
 *
 * The host widget owns capture and delivery: `onExport` receives the chosen
 * `ScreenshotOptions` (call `captureRendererScreenshot`, then
 * `downloadScreenshotDataUrl` with the captured data URL), and `onCopy`
 * receives the same options when the host can put the image on the clipboard.
 * No Theia imports and no viewer state — the component only remembers the menu
 * selections between opens, so dropping it into `ViewerFileActions` (or any
 * viewer header) needs no wiring beyond the two callbacks.
 */

/** One select row value/label pair for the format picker. */
const FORMAT_LABELS: Readonly<Record<ScreenshotFormat, string>> = {
    png: 'PNG',
    jpeg: 'JPEG',
    webp: 'WebP'
};

const FORMAT_OPTIONS: readonly NukeSelectOption[] = SCREENSHOT_FORMATS.map((format) => ({
    value: format,
    label: FORMAT_LABELS[format]
}));

const SCALE_OPTIONS: readonly NukeSelectOption[] = SCREENSHOT_SCALES.map((scale) => ({
    value: String(scale),
    label: scale === 1 ? '1× (native)' : `${scale}×`
}));

function toScreenshotFormat(value: string): ScreenshotFormat {
    return SCREENSHOT_FORMATS.find((format) => format === value) ?? 'png';
}

function toScreenshotScale(value: string): ScreenshotScale {
    return SCREENSHOT_SCALES.find((scale) => String(scale) === value) ?? 1;
}

/**
 * Build the options handed to the host. Transparency is dropped for JPEG so
 * the UI and the capture helper agree even while the switch keeps its last
 * user selection.
 */
export function buildViewerExportOptions(format: ScreenshotFormat, scale: ScreenshotScale, transparent: boolean): ScreenshotOptions {
    return {
        format,
        scale,
        transparent: screenshotFormatSupportsTransparency(format) && transparent
    };
}

/** Minimal named-array shape used to decide whether probe/find-data actions are useful. */
export interface ViewerArraySummary {
    readonly name?: unknown;
    readonly components?: unknown;
    readonly values?: unknown;
}

/** Capability gates for host-supplied native viewer actions. */
export interface ViewerActionCapabilities {
    readonly datasetExport: boolean;
    readonly meshQuality: boolean;
    readonly findData: boolean;
    readonly probe: boolean;
    readonly datasetInspector: boolean;
}

/** Count named, non-empty numeric-array-like entries across point and cell data. */
export function countUsableViewerArrays(
    model:
        | {
              readonly pointArrays?: readonly ViewerArraySummary[];
              readonly cellArrays?: readonly ViewerArraySummary[];
          }
        | undefined
): number {
    if (!model) {
        return 0;
    }
    let count = 0;
    for (const list of [model.pointArrays, model.cellArrays]) {
        if (!Array.isArray(list)) {
            continue;
        }
        for (const array of list) {
            if (!array || typeof array.name !== 'string' || array.name.trim().length === 0) {
                continue;
            }
            if (typeof array.components !== 'number' || !(array.components > 0)) {
                continue;
            }
            const values = array.values as { readonly length?: unknown } | null | undefined;
            if (!values || typeof values.length !== 'number' || values.length <= 0) {
                continue;
            }
            count += 1;
        }
    }
    return count;
}

/**
 * Decide which inherited viewer actions are valid for the loaded representation.
 * File-backed dataset commands are offered only for real dataset sources, and
 * array/mesh inspection actions only when usable arrays exist.
 */
export function computeViewerActionCapabilities(options: {
    readonly hasModel: boolean;
    readonly hasFileUri: boolean;
    readonly fileBackedDataset: boolean;
    readonly usableArrayCount: number;
}): ViewerActionCapabilities {
    const hasFileDataset = options.hasModel && options.hasFileUri && options.fileBackedDataset;
    const hasArrays = options.hasModel && Number.isFinite(options.usableArrayCount) && options.usableArrayCount > 0;
    return {
        datasetExport: hasFileDataset,
        meshQuality: hasFileDataset,
        findData: hasArrays,
        probe: hasArrays,
        datasetInspector: hasArrays
    };
}

export interface ViewerExportMenuCopy {
    readonly triggerLabel: string;
    readonly triggerTooltip: string;
    readonly dialogLabel: string;
    readonly dialogTitle: string;
}

/** Accurate trigger/tooltip/dialog labels for image-only vs screenshot+dataset menus. */
export function viewerExportMenuCopy(hasDatasetActions: boolean): ViewerExportMenuCopy {
    return hasDatasetActions
        ? {
              triggerLabel: 'Export screenshot or dataset',
              triggerTooltip: 'Export screenshot or dataset',
              dialogLabel: 'Export screenshot or dataset',
              dialogTitle: 'Screenshot'
          }
        : {
              triggerLabel: 'Export screenshot options',
              triggerTooltip: 'Export screenshot options',
              dialogLabel: 'Screenshot export options',
              dialogTitle: 'Screenshot'
          };
}

export interface ViewerExportMenuProps {
    readonly disabled?: boolean;
    /** Popover side of the trigger: `above` for bottom-bar hosts (default), `below` for header hosts. */
    readonly placement?: 'above' | 'below';
    /** Download/export with the selected options. */
    readonly onExport: (options: ScreenshotOptions) => void;
    /** Copy to the clipboard with the selected options; when omitted the Copy action stays disabled. */
    readonly onCopy?: (options: ScreenshotOptions) => void;
    /** Export the dataset itself through `base.export` (CSV or VTK). */
    readonly onExportData?: (format: 'csv' | 'vtk') => void;
}

/** Opt-in extra popover action supplied by a specialized viewer through context. */
export interface ViewerExportMenuExtraAction {
    readonly id: string;
    readonly label: string;
    readonly busyLabel?: string;
    readonly className?: string;
    readonly busy?: boolean;
    readonly disabled?: boolean;
    readonly onSelect: () => void;
}

/** Default empty context keeps the generic viewer export menu byte-for-byte unchanged. */
export const ViewerExportMenuExtraActionsContext = React.createContext<readonly ViewerExportMenuExtraAction[]>([]);

export const ViewerExportMenu: React.FC<ViewerExportMenuProps> = ({
    disabled = false,
    placement = 'above',
    onExport,
    onCopy,
    onExportData
}) => {
    const [open, setOpen] = React.useState(false);
    const [format, setFormat] = React.useState<ScreenshotFormat>('png');
    const [scale, setScale] = React.useState<ScreenshotScale>(1);
    const [transparent, setTransparent] = React.useState(false);
    const rootRef = React.useRef<HTMLDivElement>(null);
    const triggerRef = React.useRef<HTMLButtonElement>(null);
    const copy = viewerExportMenuCopy(onExportData !== undefined);
    const extraActions = React.useContext(ViewerExportMenuExtraActionsContext);

    React.useEffect(() => {
        if (disabled) {
            setOpen(false);
        }
    }, [disabled]);

    React.useEffect(() => {
        if (!open) {
            return;
        }
        const handlePointerDown = (event: MouseEvent) => {
            const target = event.target;
            if (target instanceof Node && rootRef.current?.contains(target)) {
                return;
            }
            // NukeSelect portals its dropdown to document.body; a pick inside
            // the list must not dismiss the popover before the click lands.
            if (target instanceof Element && target.closest('.nuke-select-list')) {
                return;
            }
            setOpen(false);
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpen(false);
                triggerRef.current?.focus();
            }
        };
        document.addEventListener('mousedown', handlePointerDown);
        // Capture phase so the viewer's window-level Escape handling and
        // Theia keybindings cannot swallow dismissal of the open popover.
        window.addEventListener('keydown', handleKeyDown, true);
        return () => {
            document.removeEventListener('mousedown', handlePointerDown);
            window.removeEventListener('keydown', handleKeyDown, true);
        };
    }, [open]);

    const transparentAllowed = screenshotFormatSupportsTransparency(format);
    const options = buildViewerExportOptions(format, scale, transparent);

    const run = (action: ((selected: ScreenshotOptions) => void) | undefined) => {
        if (disabled || !action) {
            return;
        }
        action(options);
        setOpen(false);
    };

    return (
        <div ref={rootRef} className="viewer-export-menu">
            <Tooltip content={copy.triggerTooltip} position="left">
                <button
                    ref={triggerRef}
                    type="button"
                    className={`theia-button secondary nuke-viewer-nav-bar-button viewer-export-trigger${open ? ' active' : ''}`}
                    disabled={disabled}
                    onClick={() => setOpen((current) => !current)}
                    aria-haspopup="dialog"
                    aria-expanded={open}
                    aria-label={copy.triggerLabel}
                >
                    <span className="codicon codicon-export" aria-hidden="true" />
                </button>
            </Tooltip>
            {open && (
                <div
                    className="viewer-export-popover"
                    style={placement === 'below' ? { bottom: 'auto', top: 'calc(100% + 8px)' } : undefined}
                    role="dialog"
                    aria-label={copy.dialogLabel}
                >
                    <div className="viewer-export-title">{copy.dialogTitle}</div>
                    <div className="viewer-export-row">
                        <span className="viewer-export-label">Format</span>
                        <NukeSelect
                            className="viewer-export-select"
                            ariaLabel="Screenshot format"
                            value={format}
                            onChange={(value) => setFormat(toScreenshotFormat(value))}
                            options={FORMAT_OPTIONS}
                            disabled={disabled}
                        />
                    </div>
                    <div className="viewer-export-row">
                        <span className="viewer-export-label">Scale</span>
                        <NukeSelect
                            className="viewer-export-select"
                            ariaLabel="Screenshot resolution scale"
                            value={String(scale)}
                            onChange={(value) => setScale(toScreenshotScale(value))}
                            options={SCALE_OPTIONS}
                            disabled={disabled}
                        />
                    </div>
                    <div className="viewer-export-row">
                        <span className="viewer-export-label">Transparent</span>
                        <NukeSwitch
                            checked={transparentAllowed && transparent}
                            onChange={setTransparent}
                            disabled={disabled || !transparentAllowed}
                            ariaLabel="Transparent screenshot background"
                        />
                    </div>
                    {!transparentAllowed && <div className="viewer-export-hint">Transparency requires PNG or WebP.</div>}
                    <div className="viewer-export-actions">
                        <button
                            type="button"
                            className="theia-button secondary viewer-export-action viewer-export-copy"
                            disabled={disabled || !onCopy}
                            onClick={() => run(onCopy)}
                        >
                            Copy
                        </button>
                        <button
                            type="button"
                            className="theia-button viewer-export-action viewer-export-export"
                            disabled={disabled}
                            onClick={() => run(onExport)}
                        >
                            Export
                        </button>
                    </div>
                    {extraActions.length > 0 && (
                        <div className="viewer-export-extra-actions">
                            <div className="viewer-export-title">Equilibrium</div>
                            <div className="viewer-export-actions">
                                {extraActions.map((action) => {
                                    const actionDisabled = disabled || action.disabled === true || action.busy === true;
                                    return (
                                        <button
                                            key={action.id}
                                            type="button"
                                            className={`theia-button secondary viewer-export-action viewer-export-extra-action${action.className ? ` ${action.className}` : ''}`}
                                            disabled={actionDisabled}
                                            aria-busy={action.busy === true ? 'true' : undefined}
                                            onClick={() => {
                                                if (actionDisabled) {
                                                    return;
                                                }
                                                action.onSelect();
                                                setOpen(false);
                                            }}
                                        >
                                            {action.busy === true ? (action.busyLabel ?? `${action.label}…`) : action.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                    {onExportData && (
                        <div className="viewer-export-data">
                            <div className="viewer-export-title">Dataset</div>
                            <div className="viewer-export-actions">
                                <button
                                    type="button"
                                    className="theia-button secondary viewer-export-action viewer-export-data-csv"
                                    aria-label="Export dataset as CSV"
                                    disabled={disabled}
                                    onClick={() => {
                                        onExportData('csv');
                                        setOpen(false);
                                    }}
                                >
                                    CSV
                                </button>
                                <button
                                    type="button"
                                    className="theia-button secondary viewer-export-action viewer-export-data-vtk"
                                    aria-label="Export dataset as VTK"
                                    disabled={disabled}
                                    onClick={() => {
                                        onExportData('vtk');
                                        setOpen(false);
                                    }}
                                >
                                    VTK
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

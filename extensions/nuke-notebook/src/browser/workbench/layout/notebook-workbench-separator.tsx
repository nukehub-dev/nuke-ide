// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice
//    in the documentation and/or other materials provided with the distribution.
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
 * Accessible resizer for the embedded Workbench side panes.
 *
 * A wider invisible hit target sits over the pane boundary while the visible
 * rule stays 1px; pointer capture, Escape cancel, double-click reset and
 * arrow/Home/End keyboard resizing all update the same layout controller.
 *
 * @module nuke-notebook/browser/workbench/layout
 */

import * as React from '@theia/core/shared/react';
import type { WorkbenchLayoutController } from './notebook-workbench-layout-controller';
import type { WorkbenchPaneId } from './notebook-workbench-layout-model';

export interface WorkbenchPaneSeparatorProps {
    readonly pane: WorkbenchPaneId;
    readonly controller: WorkbenchLayoutController;
    readonly width: number;
    readonly minWidth: number;
    readonly maxWidth: number;
    readonly label: string;
}

const KEYBOARD_STEP = 16;
const KEYBOARD_LARGE_STEP = 48;

export const WorkbenchPaneSeparator: React.FC<WorkbenchPaneSeparatorProps> = ({ pane, controller, width, minWidth, maxWidth, label }) => {
    const dragRef = React.useRef<{ pointerId: number; startX: number; startWidth: number } | undefined>(undefined);
    const frameRef = React.useRef<number | undefined>(undefined);
    const pendingWidthRef = React.useRef<number | undefined>(undefined);
    const dragCleanupRef = React.useRef<(() => void) | undefined>(undefined);

    const closeDragFrame = (): void => {
        if (frameRef.current !== undefined && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(frameRef.current);
        }
        frameRef.current = undefined;
        pendingWidthRef.current = undefined;
    };

    const applyPointerWidth = (clientX: number): void => {
        const drag = dragRef.current;
        if (!drag) {
            return;
        }
        const delta = clientX - drag.startX;
        const next = pane === 'outline' ? drag.startWidth + delta : drag.startWidth - delta;
        pendingWidthRef.current = next;
        if (frameRef.current !== undefined) {
            return;
        }
        const commit = (): void => {
            frameRef.current = undefined;
            const pending = pendingWidthRef.current;
            pendingWidthRef.current = undefined;
            if (pending !== undefined && dragRef.current) {
                controller.previewResize(pane, pending);
            }
        };
        if (typeof requestAnimationFrame === 'function') {
            frameRef.current = requestAnimationFrame(commit);
        } else {
            commit();
        }
    };

    const endDrag = (commit: boolean): void => {
        if (!dragRef.current) {
            return;
        }
        closeDragFrame();
        dragRef.current = undefined;
        dragCleanupRef.current?.();
        dragCleanupRef.current = undefined;
        if (commit) {
            controller.commitResize(pane);
        } else {
            controller.cancelResize();
        }
    };

    React.useEffect(
        () => () => {
            closeDragFrame();
            dragCleanupRef.current?.();
            dragCleanupRef.current = undefined;
            if (dragRef.current) {
                controller.cancelResize();
                dragRef.current = undefined;
            }
        },
        [controller]
    );

    const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
        if (event.button !== 0 || dragRef.current) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        const target = event.currentTarget;
        const pointerId = event.pointerId;
        const derived = controller.getLayout();
        const startWidth = pane === 'outline' ? derived.outlineWidth : derived.inspectorWidth;
        dragRef.current = { pointerId, startX: event.clientX, startWidth };
        controller.beginResize(pane);
        try {
            target.setPointerCapture(pointerId);
        } catch {
            // Pointer capture may be unavailable in synthetic events.
        }
        const onKey = (keyEvent: KeyboardEvent): void => {
            if (keyEvent.key === 'Escape') {
                keyEvent.preventDefault();
                keyEvent.stopPropagation();
                endDrag(false);
            }
        };
        const pointerMove = (moveEvent: PointerEvent): void => {
            applyPointerWidth(moveEvent.clientX);
        };
        const pointerUp = (): void => {
            endDrag(true);
        };
        const pointerCancel = (): void => {
            endDrag(false);
        };
        document.addEventListener('keydown', onKey, true);
        target.addEventListener('pointermove', pointerMove);
        target.addEventListener('pointerup', pointerUp);
        target.addEventListener('pointercancel', pointerCancel);
        dragCleanupRef.current = () => {
            document.removeEventListener('keydown', onKey, true);
            target.removeEventListener('pointermove', pointerMove);
            target.removeEventListener('pointerup', pointerUp);
            target.removeEventListener('pointercancel', pointerCancel);
            try {
                target.releasePointerCapture(pointerId);
            } catch {
                // ignore release errors
            }
        };
    };

    const resizeTo = (nextWidth: number): void => {
        controller.beginResize(pane);
        controller.previewResize(pane, nextWidth);
        controller.commitResize(pane);
    };

    const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        const step = event.shiftKey ? KEYBOARD_LARGE_STEP : KEYBOARD_STEP;
        let target: number | undefined;
        switch (event.key) {
            case 'ArrowLeft':
                target = pane === 'outline' ? width - step : width + step;
                break;
            case 'ArrowRight':
                target = pane === 'outline' ? width + step : width - step;
                break;
            case 'Home':
                target = pane === 'outline' ? minWidth : maxWidth;
                break;
            case 'End':
                target = pane === 'outline' ? maxWidth : minWidth;
                break;
            default:
                break;
        }
        if (target === undefined) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        resizeTo(target);
    };

    return (
        <div
            className={`nuke-notebook-workbench-separator nuke-notebook-workbench-separator-${pane}`}
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label={label}
            aria-valuenow={Math.round(width)}
            aria-valuemin={Math.round(minWidth)}
            aria-valuemax={Math.round(maxWidth)}
            data-nuke-workbench-separator={pane}
            onPointerDown={onPointerDown}
            onKeyDown={onKeyDown}
            onDoubleClick={(event) => {
                event.preventDefault();
                controller.resetWidth(pane);
            }}
        />
    );
};

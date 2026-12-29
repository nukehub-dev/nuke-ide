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
 * Validated image descriptor and reusable inspection UI for notebook outputs,
 * Results and rendered Markdown.
 *
 * The descriptor contains only host-validated PNG/JPEG bytes and bounded
 * metadata. It never carries raw HTML, URLs or filesystem paths.
 *
 * @module nuke-notebook/browser/results
 */

import * as React from '@theia/core/shared/react';
import * as ReactDOM from '@theia/core/shared/react-dom';
import { NukeDialog, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import './notebook-image-viewer.css';

/** Host-validated image bytes and bounded geometry shared by every viewer surface. */
export interface NotebookImageDescriptor {
    readonly mime: 'image/png' | 'image/jpeg';
    /** Base64-encoded original bytes. */
    readonly data: string;
    readonly encoding: 'base64';
    readonly byteLength: number;
    readonly width: number;
    readonly height: number;
    readonly pixels: number;
}

export interface NotebookImageViewProps {
    readonly image: NotebookImageDescriptor;
    /** Stable identity that resets enlarged/zoom state when the bytes change. */
    readonly identityKey?: string;
    /** Accessible label for the image. Never contains a data URL. */
    readonly label?: string;
    /** Optional visible title shown in the card header. */
    readonly title?: string;
    /** Sanitized download basename without extension. */
    readonly filenameBase?: string;
    readonly compact?: boolean;
    readonly pinned?: boolean;
    readonly onPin?: () => void;
    readonly onShowInResults?: () => void;
    readonly onNotice?: (message: string, kind: 'info' | 'warning') => void;
    /** Optional action copying a separate plain-text alternative to the clipboard. */
    readonly onCopyText?: () => void;
    /** Called when the browser rejects the validated bytes during decode. */
    readonly onDecodeError?: () => void;
    /** Hide the card header when a parent already renders its own chrome. */
    readonly hideHeader?: boolean;
    readonly className?: string;
}

const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
const MIN_SCALE = 0.05;
const MAX_SCALE = 16;
const FIT_MAX_SCALE = 4;
const PAN_STEP_PX = 48;

function decodeBase64(data: string): Uint8Array | undefined {
    if (typeof data !== 'string' || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
        return undefined;
    }
    try {
        const binary = atob(data);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }
        return bytes;
    } catch {
        return undefined;
    }
}

function extensionForMime(mime: 'image/png' | 'image/jpeg'): string {
    return mime === 'image/jpeg' ? 'jpg' : 'png';
}

/** Build a sanitized download basename (no extension). Never contains paths or data URLs. */
export function sanitizeImageFilename(base: string | undefined, fallback = 'notebook-image'): string {
    const cleaned = (base ?? '')
        .replace(/[\u0000-\u001f\u007f]/g, '-')
        .replace(/[\\/:*?"<>|]+/g, '-')
        .replace(/\s+/g, ' ')
        .replace(/\.{2,}/g, '.')
        .replace(/^[.\-\s]+|[.\-\s]+$/g, '')
        .slice(0, 80)
        .trim();
    return cleaned.length > 0 ? cleaned : fallback;
}

function imageDataUrl(image: NotebookImageDescriptor): string {
    return `data:${image.mime};base64,${image.data}`;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

interface StageSize {
    readonly width: number;
    readonly height: number;
}

function fitScaleFor(image: NotebookImageDescriptor, stage: StageSize): number {
    if (stage.width <= 0 || stage.height <= 0 || image.width <= 0 || image.height <= 0) {
        return 1;
    }
    // Leave breathing room around the fitted image inside the stage.
    const availableWidth = Math.max(1, stage.width - 48);
    const availableHeight = Math.max(1, stage.height - 48);
    return clamp(Math.min(availableWidth / image.width, availableHeight / image.height), MIN_SCALE, FIT_MAX_SCALE);
}

function clampOffset(
    offset: { x: number; y: number },
    image: NotebookImageDescriptor,
    stage: StageSize,
    scale: number
): { x: number; y: number } {
    const displayWidth = image.width * scale;
    const displayHeight = image.height * scale;
    const maxX = Math.max(0, (displayWidth - stage.width) / 2);
    const maxY = Math.max(0, (displayHeight - stage.height) / 2);
    return { x: clamp(offset.x, -maxX, maxX), y: clamp(offset.y, -maxY, maxY) };
}

async function convertToPngBlob(image: NotebookImageDescriptor): Promise<Blob | undefined> {
    if (typeof document === 'undefined' || typeof Blob === 'undefined') {
        return undefined;
    }
    if (image.mime === 'image/png') {
        const bytes = decodeBase64(image.data);
        return bytes ? new Blob([bytes.slice().buffer], { type: 'image/png' }) : undefined;
    }
    if (image.width * image.height > MAX_IMAGE_PIXELS) {
        return undefined;
    }
    const sourceBlob = blobFromImage(image);
    if (!sourceBlob) {
        return undefined;
    }
    let bitmap: ImageBitmap | undefined;
    try {
        if (typeof createImageBitmap === 'function') {
            bitmap = await createImageBitmap(sourceBlob);
        } else {
            const decoded = await new Promise<HTMLImageElement | undefined>((resolve) => {
                const imageElement = document.createElement('img');
                imageElement.onload = () => resolve(imageElement);
                imageElement.onerror = () => resolve(undefined);
                imageElement.src = imageDataUrl(image);
            });
            if (!decoded) {
                return undefined;
            }
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext('2d');
            if (!context) {
                return undefined;
            }
            context.drawImage(decoded, 0, 0, image.width, image.height);
            return await new Promise<Blob | undefined>((resolve) => {
                canvas.toBlob((blob) => resolve(blob ?? undefined), 'image/png');
            });
        }
        if (!bitmap || bitmap.width <= 0 || bitmap.height <= 0 || bitmap.width * bitmap.height > MAX_IMAGE_PIXELS) {
            return undefined;
        }
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d');
        if (!context) {
            return undefined;
        }
        context.drawImage(bitmap, 0, 0);
        return await new Promise<Blob | undefined>((resolve) => {
            canvas.toBlob((blob) => resolve(blob ?? undefined), 'image/png');
        });
    } catch {
        return undefined;
    } finally {
        bitmap?.close?.();
    }
}

function blobFromImage(image: NotebookImageDescriptor): Blob | undefined {
    if (typeof Blob === 'undefined') {
        return undefined;
    }
    const bytes = decodeBase64(image.data);
    if (!bytes) {
        return undefined;
    }
    return new Blob([bytes.slice().buffer], { type: image.mime });
}

async function copyImageToClipboard(
    image: NotebookImageDescriptor,
    notify: (message: string, kind: 'info' | 'warning') => void
): Promise<void> {
    const clipboard = typeof navigator !== 'undefined' ? (navigator as Navigator & { clipboard?: Clipboard }).clipboard : undefined;
    const ClipboardItemCtor = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
    if (!clipboard || typeof clipboard.write !== 'function' || typeof ClipboardItemCtor === 'undefined') {
        notify('Clipboard access was unavailable. Download the image instead.', 'warning');
        return;
    }
    const pngBlob = await convertToPngBlob(image);
    if (!pngBlob) {
        notify('The image could not be converted for clipboard copy. Download the image instead.', 'warning');
        return;
    }
    try {
        await clipboard.write([new ClipboardItemCtor({ 'image/png': pngBlob })]);
        notify('Copied the image to the clipboard.', 'info');
    } catch (error) {
        const name = error && typeof error === 'object' && 'name' in error ? String((error as { name?: unknown }).name) : '';
        if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
            notify('Clipboard access was denied. Download the image instead.', 'warning');
        } else {
            notify('The image could not be copied. Download the image instead.', 'warning');
        }
    }
}

function downloadImage(
    image: NotebookImageDescriptor,
    filenameBase: string | undefined,
    notify: (message: string, kind: 'info' | 'warning') => void
): void {
    const blob = blobFromImage(image);
    if (!blob || typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        notify('The image download is unavailable in this environment.', 'warning');
        return;
    }
    const filename = `${sanitizeImageFilename(filenameBase)}.${extensionForMime(image.mime)}`;
    let url: string | undefined;
    let anchor: HTMLAnchorElement | undefined;
    try {
        url = URL.createObjectURL(blob);
        anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.rel = 'noopener';
        anchor.style.display = 'none';
        (document.body ?? document.documentElement).appendChild(anchor);
        anchor.click();
        notify(`Started download of ${filename}. The notebook was not modified.`, 'info');
    } catch {
        notify('The image download failed.', 'warning');
    } finally {
        anchor?.remove();
        const activeUrl = url;
        if (activeUrl && typeof URL.revokeObjectURL === 'function') {
            // Revoke after the browser has consumed the blob for the download.
            if (typeof setTimeout === 'function') {
                setTimeout(() => {
                    try {
                        URL.revokeObjectURL(activeUrl);
                    } catch {
                        // URL may already be revoked during unload.
                    }
                }, 1000);
            } else {
                try {
                    URL.revokeObjectURL(activeUrl);
                } catch {
                    // ignore
                }
            }
        }
    }
}

interface ActionButtonProps {
    readonly label: string;
    readonly tooltip: string;
    readonly icon: string;
    readonly pressed?: boolean;
    readonly disabled?: boolean;
    readonly className?: string;
    readonly onClick: () => void;
}

function ViewerActionButton({ label, tooltip, icon, pressed, disabled, className, onClick }: ActionButtonProps): React.ReactElement {
    const button = (
        <button
            type="button"
            className={`nuke-notebook-image-action${pressed ? ' active' : ''}${className ? ` ${className}` : ''}`}
            aria-label={label}
            aria-pressed={pressed === undefined ? undefined : pressed}
            disabled={disabled}
            onClick={onClick}
        >
            <span className={`${icon} nuke-notebook-image-action-icon`} aria-hidden="true" />
            <span className="nuke-notebook-image-action-label">{label}</span>
        </button>
    );
    return (
        <Tooltip content={tooltip} position="bottom">
            {button}
        </Tooltip>
    );
}

interface ImageOverflowMenuProps {
    readonly filenameBase: string;
    readonly onCopy: () => void;
    readonly onDownload: () => void;
    readonly onCopyText?: () => void;
}

function ImageOverflowMenu({ filenameBase, onCopy, onDownload, onCopyText }: ImageOverflowMenuProps): React.ReactElement {
    const [open, setOpen] = React.useState(false);
    const triggerRef = React.useRef<HTMLButtonElement>(null);
    const menuRef = React.useRef<HTMLDivElement>(null);
    const filenameId = React.useId();

    const close = React.useCallback((returnFocus: boolean) => {
        setOpen(false);
        if (returnFocus) {
            triggerRef.current?.focus({ preventScroll: true });
        }
    }, []);

    React.useEffect(() => {
        if (!open || typeof document === 'undefined') {
            return undefined;
        }
        const focusFirst = window.requestAnimationFrame(() => {
            menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
        });
        const onPointerDown = (event: PointerEvent): void => {
            const target = event.target as Node | null;
            if (target && (menuRef.current?.contains(target) || triggerRef.current?.contains(target))) {
                return;
            }
            close(false);
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close(true);
                return;
            }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
                return;
            }
            const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
            if (items.length === 0) {
                return;
            }
            const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
            const delta = event.key === 'ArrowDown' ? 1 : -1;
            const next = (activeIndex + delta + items.length) % items.length;
            event.preventDefault();
            items[next]?.focus({ preventScroll: true });
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.cancelAnimationFrame(focusFirst);
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown, true);
        };
    }, [open, close]);

    const menuId = React.useId();
    return (
        <div className="nuke-notebook-image-overflow">
            <Tooltip content="More image actions" position="bottom">
                <button
                    ref={triggerRef}
                    type="button"
                    className="nuke-notebook-image-action nuke-notebook-image-overflow-trigger"
                    aria-label="More image actions"
                    aria-haspopup="menu"
                    aria-expanded={open}
                    aria-controls={open ? menuId : undefined}
                    aria-describedby={filenameId}
                    onClick={() => setOpen((value) => !value)}
                >
                    <span className="codicon codicon-ellipsis nuke-notebook-image-action-icon" aria-hidden="true" />
                </button>
            </Tooltip>
            <span id={filenameId} className="nuke-notebook-visually-hidden">
                Actions for {sanitizeImageFilename(filenameBase, 'image')}
            </span>
            {open && (
                <div ref={menuRef} id={menuId} className="nuke-notebook-image-menu" role="menu" aria-label="Image actions">
                    <button
                        type="button"
                        role="menuitem"
                        className="nuke-notebook-image-menu-item"
                        onClick={() => {
                            close(true);
                            onCopy();
                        }}
                    >
                        <span className="codicon codicon-copy" aria-hidden="true" />
                        <span>Copy image</span>
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        className="nuke-notebook-image-menu-item"
                        onClick={() => {
                            close(true);
                            onDownload();
                        }}
                    >
                        <span className="codicon codicon-cloud-download" aria-hidden="true" />
                        <span>Download original</span>
                    </button>
                    {onCopyText && (
                        <button
                            type="button"
                            role="menuitem"
                            className="nuke-notebook-image-menu-item"
                            onClick={() => {
                                close(true);
                                onCopyText();
                            }}
                        >
                            <span className="codicon codicon-output" aria-hidden="true" />
                            <span>Copy text</span>
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}

interface ExpandedViewerProps {
    readonly image: NotebookImageDescriptor;
    readonly label: string;
    readonly filenameBase: string;
    readonly displayUrl: string;
    readonly onClose: () => void;
    readonly onCopy: () => void;
    readonly onDownload: () => void;
    readonly onNotice: (message: string, kind: 'info' | 'warning') => void;
}

function ExpandedImageViewer({
    image,
    label,
    filenameBase,
    displayUrl,
    onClose,
    onCopy,
    onDownload,
    onNotice
}: ExpandedViewerProps): React.ReactElement {
    const stageRef = React.useRef<HTMLDivElement>(null);
    const dialogRef = React.useRef<HTMLDivElement>(null);
    const [stage, setStage] = React.useState<StageSize>({ width: 0, height: 0 });
    const [mode, setMode] = React.useState<'fit' | 'actual' | 'custom'>('fit');
    const [scale, setScale] = React.useState(1);
    const [offset, setOffset] = React.useState({ x: 0, y: 0 });
    const [fullscreen, setFullscreen] = React.useState<'none' | 'native' | 'maximized'>('none');
    const [announcement, setAnnouncement] = React.useState('');
    const [decodeFailed, setDecodeFailed] = React.useState(false);
    const [localNotice, setLocalNotice] = React.useState<string | undefined>(undefined);
    const dragRef = React.useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | undefined>(
        undefined
    );
    const modeRef = React.useRef(mode);
    modeRef.current = mode;
    const scaleRef = React.useRef(scale);
    scaleRef.current = scale;
    const stageRefData = React.useRef(stage);
    stageRefData.current = stage;

    const notify = React.useCallback(
        (message: string, kind: 'info' | 'warning' = 'info') => {
            setLocalNotice(message);
            onNotice(message, kind);
        },
        [onNotice]
    );

    const applyScale = React.useCallback(
        (next: number, nextMode: 'fit' | 'actual' | 'custom', nextOffset?: { x: number; y: number }) => {
            const clamped = clamp(next, MIN_SCALE, MAX_SCALE);
            setScale(clamped);
            setMode(nextMode);
            setOffset((current) => clampOffset(nextOffset ?? current, image, stageRefData.current, clamped));
        },
        [image]
    );

    const fit = React.useCallback(() => {
        const nextFit = fitScaleFor(image, stageRefData.current);
        setScale(nextFit);
        setOffset({ x: 0, y: 0 });
        setMode('fit');
        setAnnouncement(`Fit to view, ${Math.round(nextFit * 100)} percent`);
    }, [image]);

    React.useEffect(() => {
        const element = stageRef.current;
        if (!element || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const measure = (): void => {
            const rect = element.getBoundingClientRect();
            const next = { width: Math.max(0, Math.floor(rect.width)), height: Math.max(0, Math.floor(rect.height)) };
            setStage((previous) => (previous.width === next.width && previous.height === next.height ? previous : next));
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    React.useEffect(() => {
        if (modeRef.current === 'fit' && stage.width > 0 && stage.height > 0) {
            const nextFit = fitScaleFor(image, stage);
            setScale(nextFit);
            setOffset((current) => clampOffset(current, image, stage, nextFit));
        } else {
            setOffset((current) => clampOffset(current, image, stage, scaleRef.current));
        }
    }, [stage, image]);

    // Native fullscreen state can also change when the browser exits fullscreen itself (Escape).
    React.useEffect(() => {
        if (typeof document === 'undefined') {
            return undefined;
        }
        const onFullscreenChange = (): void => {
            if (document.fullscreenElement) {
                setFullscreen('native');
            } else {
                setFullscreen((current) => (current === 'native' ? 'none' : current));
            }
        };
        document.addEventListener('fullscreenchange', onFullscreenChange);
        return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
    }, []);

    const requestFullscreen = React.useCallback(async () => {
        if (typeof document === 'undefined') {
            return;
        }
        if (document.fullscreenElement) {
            try {
                await document.exitFullscreen();
            } catch {
                // ignore; state follows fullscreenchange.
            }
            return;
        }
        const target = dialogRef.current;
        if (target && typeof target.requestFullscreen === 'function' && document.fullscreenEnabled !== false) {
            try {
                await target.requestFullscreen();
                setFullscreen('native');
                setAnnouncement('Entered fullscreen');
                return;
            } catch {
                // Fall back to maximizing within the IDE.
            }
        }
        setFullscreen((current) => {
            const next = current === 'maximized' ? 'none' : 'maximized';
            setAnnouncement(next === 'maximized' ? 'Maximized within NukeIDE' : 'Exited maximized view');
            return next;
        });
    }, []);

    const exitFullscreenIfActive = React.useCallback(async (): Promise<boolean> => {
        if (typeof document !== 'undefined' && document.fullscreenElement) {
            try {
                await document.exitFullscreen();
            } catch {
                // ignore
            }
            return true;
        }
        if (fullscreen === 'maximized') {
            setFullscreen('none');
            setAnnouncement('Exited maximized view');
            return true;
        }
        return false;
    }, [fullscreen]);

    const handleKeyDownCapture = React.useCallback(
        (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            void exitFullscreenIfActive().then((exited) => {
                if (!exited) {
                    onClose();
                }
            });
        },
        [exitFullscreenIfActive, onClose]
    );

    React.useEffect(() => {
        if (typeof document === 'undefined') {
            return undefined;
        }
        document.addEventListener('keydown', handleKeyDownCapture, true);
        return () => document.removeEventListener('keydown', handleKeyDownCapture, true);
    }, [handleKeyDownCapture]);

    const zoomBy = React.useCallback(
        (factor: number, point?: { x: number; y: number }) => {
            const previous = scaleRef.current;
            const next = clamp(previous * factor, MIN_SCALE, MAX_SCALE);
            if (next === previous) {
                return;
            }
            const center = point ?? { x: 0, y: 0 };
            const origin = offset;
            const localX = (center.x - origin.x) / previous;
            const localY = (center.y - origin.y) / previous;
            const nextOffset = { x: center.x - localX * next, y: center.y - localY * next };
            applyScale(next, 'custom', nextOffset);
            setAnnouncement(`Zoom ${Math.round(next * 100)} percent`);
        },
        [applyScale, offset]
    );

    const zoomButton = React.useCallback(
        (factor: number) => {
            zoomBy(factor);
        },
        [zoomBy]
    );

    // Native non-passive listener so Ctrl/Cmd+wheel can prevent browser zoom.
    React.useEffect(() => {
        const element = stageRef.current;
        if (!element) {
            return undefined;
        }
        const onWheel = (event: WheelEvent): void => {
            if (!event.ctrlKey && !event.metaKey) {
                return;
            }
            event.preventDefault();
            const rect = element.getBoundingClientRect();
            const point = { x: event.clientX - (rect.left + rect.width / 2), y: event.clientY - (rect.top + rect.height / 2) };
            const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
            zoomBy(factor, point);
        };
        element.addEventListener('wheel', onWheel, { passive: false });
        return () => element.removeEventListener('wheel', onWheel);
    }, [zoomBy]);

    const onPointerDown = React.useCallback(
        (event: React.PointerEvent<HTMLDivElement>) => {
            if (event.button !== 0 || decodeFailed) {
                return;
            }
            const displayWidth = image.width * scaleRef.current;
            const displayHeight = image.height * scaleRef.current;
            const canPan = displayWidth > stageRefData.current.width || displayHeight > stageRefData.current.height;
            if (!canPan) {
                return;
            }
            event.preventDefault();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            dragRef.current = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                originX: offset.x,
                originY: offset.y
            };
        },
        [decodeFailed, image, offset]
    );

    const onPointerMove = React.useCallback(
        (event: React.PointerEvent<HTMLDivElement>) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) {
                return;
            }
            const next = clampOffset(
                { x: drag.originX + (event.clientX - drag.startX), y: drag.originY + (event.clientY - drag.startY) },
                image,
                stageRefData.current,
                scaleRef.current
            );
            setOffset(next);
            setMode((current) => (current === 'fit' ? 'custom' : current));
        },
        [image]
    );

    const endDrag = React.useCallback((event: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) {
            return;
        }
        dragRef.current = undefined;
        event.currentTarget.releasePointerCapture?.(event.pointerId);
    }, []);

    const onStageKeyDown = React.useCallback(
        (event: React.KeyboardEvent<HTMLDivElement>) => {
            const target = event.target as HTMLElement | null;
            const tag = target?.tagName?.toLowerCase();
            if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
                return;
            }
            switch (event.key) {
                case '+':
                case '=':
                    event.preventDefault();
                    zoomButton(1.25);
                    break;
                case '-':
                case '_':
                    event.preventDefault();
                    zoomButton(1 / 1.25);
                    break;
                case '0':
                    event.preventDefault();
                    fit();
                    break;
                case '1':
                    event.preventDefault();
                    applyScale(1, 'actual', { x: 0, y: 0 });
                    setAnnouncement('Actual size, 100 percent');
                    break;
                case 'ArrowLeft':
                    event.preventDefault();
                    setOffset((current) => clampOffset({ x: current.x + PAN_STEP_PX, y: current.y }, image, stage, scale));
                    break;
                case 'ArrowRight':
                    event.preventDefault();
                    setOffset((current) => clampOffset({ x: current.x - PAN_STEP_PX, y: current.y }, image, stage, scale));
                    break;
                case 'ArrowUp':
                    event.preventDefault();
                    setOffset((current) => clampOffset({ x: current.x, y: current.y + PAN_STEP_PX }, image, stage, scale));
                    break;
                case 'ArrowDown':
                    event.preventDefault();
                    setOffset((current) => clampOffset({ x: current.x, y: current.y - PAN_STEP_PX }, image, stage, scale));
                    break;
                default:
                    break;
            }
        },
        [applyScale, fit, image, scale, stage, zoomButton]
    );

    const handleCopy = React.useCallback(() => {
        void copyImageToClipboard(image, notify);
    }, [image, notify]);

    const handleDownload = React.useCallback(() => {
        downloadImage(image, filenameBase, notify);
    }, [filenameBase, image, notify]);

    const zoomPercent = Math.round(scale * 100);
    const canPan = image.width * scale > stage.width || image.height * scale > stage.height;
    const dialogClass = [
        'nuke-notebook-image-dialog',
        fullscreen === 'maximized' ? 'nuke-notebook-image-dialog-maximized' : '',
        fullscreen === 'native' ? 'nuke-notebook-image-dialog-fullscreen' : ''
    ]
        .filter(Boolean)
        .join(' ');

    const dialog = (
        <NukeDialog
            title={label}
            onClose={onClose}
            closeOnEscape={false}
            maxWidth={fullscreen === 'maximized' ? '100vw' : 'min(1120px, 96vw)'}
            className={dialogClass}
            bodyClassName="nuke-notebook-image-dialog-body"
            rootProps={{ ref: dialogRef }}
            footer={
                <div className="nuke-notebook-image-dialog-actions" role="toolbar" aria-label="Image inspection actions">
                    <ViewerActionButton label="Fit" tooltip="Fit image to view (0)" icon="codicon codicon-screen-normal" onClick={fit} />
                    <ViewerActionButton
                        label="Actual size"
                        tooltip="Show at actual size (1)"
                        icon="codicon codicon-symbol-ruler"
                        pressed={mode === 'actual'}
                        onClick={() => {
                            applyScale(1, 'actual', { x: 0, y: 0 });
                            setAnnouncement('Actual size, 100 percent');
                        }}
                    />
                    <ViewerActionButton
                        label="Zoom out"
                        tooltip="Zoom out (-)"
                        icon="codicon codicon-zoom-out"
                        disabled={scale <= MIN_SCALE}
                        onClick={() => zoomButton(1 / 1.25)}
                    />
                    <span className="nuke-notebook-image-zoom" aria-live="off">
                        {zoomPercent}%
                    </span>
                    <ViewerActionButton
                        label="Zoom in"
                        tooltip="Zoom in (+)"
                        icon="codicon codicon-zoom-in"
                        disabled={scale >= MAX_SCALE}
                        onClick={() => zoomButton(1.25)}
                    />
                    <ViewerActionButton
                        label={fullscreen === 'none' ? 'Fullscreen' : 'Exit fullscreen'}
                        tooltip={fullscreen === 'none' ? 'Fullscreen' : 'Exit fullscreen'}
                        icon={fullscreen === 'none' ? 'codicon codicon-screen-full' : 'codicon codicon-screen-normal'}
                        pressed={fullscreen !== 'none'}
                        onClick={() => void requestFullscreen()}
                    />
                    <ViewerActionButton
                        label="Copy image"
                        tooltip="Copy image to clipboard"
                        icon="codicon codicon-copy"
                        onClick={handleCopy}
                    />
                    <ViewerActionButton
                        label="Download original"
                        tooltip="Download the original image bytes"
                        icon="codicon codicon-cloud-download"
                        onClick={handleDownload}
                    />
                </div>
            }
        >
            <p className="nuke-notebook-image-dialog-caption">
                {label} · {image.mime === 'image/png' ? 'PNG' : 'JPEG'} · {image.width}×{image.height} px ·{' '}
                {Math.max(1, Math.round(image.byteLength / 1024))} KiB
            </p>
            {localNotice && (
                <p className="nuke-notebook-image-dialog-notice" role="status">
                    {localNotice}
                </p>
            )}
            <div
                ref={stageRef}
                className={`nuke-notebook-image-stage${canPan ? ' pannable' : ''}${
                    image.mime === 'image/png' ? ' nuke-notebook-image-stage-transparent' : ''
                }`}
                tabIndex={0}
                role="group"
                aria-label={`${label} viewer. Use plus and minus to zoom, 0 to fit, 1 for actual size${canPan ? ', and arrow keys to pan' : ''}.`}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onKeyDown={onStageKeyDown}
            >
                {decodeFailed ? (
                    <div className="nuke-notebook-image-decode-fallback" role="note">
                        <p>
                            This image could not be decoded. The saved bytes are unchanged; download the original or open the file in
                            another image viewer.
                        </p>
                        <button type="button" className="nuke-notebook-image-link-button" onClick={handleDownload}>
                            Download original
                        </button>
                    </div>
                ) : (
                    <img
                        src={displayUrl}
                        alt={label}
                        width={image.width}
                        height={image.height}
                        draggable={false}
                        className="nuke-notebook-image-stage-img"
                        style={{
                            width: `${image.width}px`,
                            height: `${image.height}px`,
                            transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px)) scale(${scale})`
                        }}
                        onError={() => {
                            setDecodeFailed(true);
                            notify('This image could not be decoded. The saved output is unchanged.', 'warning');
                        }}
                    />
                )}
            </div>
            <span className="nuke-notebook-visually-hidden" role="status" aria-live="polite">
                {announcement}
            </span>
        </NukeDialog>
    );

    return typeof document !== 'undefined' && document.body ? ReactDOM.createPortal(dialog, document.body) : dialog;
}

/**
 * Inline validated image card with an expanded, keyboard-accessible
 * inspection dialog (zoom, pan, fullscreen, copy and original download).
 */
export const NotebookImageView: React.FC<NotebookImageViewProps> = ({
    image,
    identityKey,
    label,
    title,
    filenameBase,
    compact,
    pinned,
    onPin,
    onShowInResults,
    onNotice,
    onCopyText,
    onDecodeError,
    hideHeader,
    className
}) => {
    const [expanded, setExpanded] = React.useState(false);
    const [decodeFailed, setDecodeFailed] = React.useState(false);
    const decodeNotifiedRef = React.useRef<string | undefined>(undefined);
    const dataUrl = React.useMemo(() => imageDataUrl(image), [image]);
    const accessibleLabel = label ?? (title ? `${title} image` : 'Notebook output image');
    const displayTitle = title ?? 'Image';
    const safeFilenameBase = filenameBase ?? title ?? 'notebook-image';
    const identity = identityKey ?? `${image.mime}:${image.width}x${image.height}:${image.byteLength}:${image.data.length}`;

    React.useEffect(() => {
        setExpanded(false);
        setDecodeFailed(false);
        decodeNotifiedRef.current = undefined;
    }, [identity]);

    const notify = React.useCallback(
        (message: string, kind: 'info' | 'warning' = 'info') => {
            onNotice?.(message, kind);
        },
        [onNotice]
    );

    const handleDecodeError = React.useCallback(() => {
        setDecodeFailed(true);
        if (decodeNotifiedRef.current !== identity) {
            decodeNotifiedRef.current = identity;
            onNotice?.('This image could not be decoded. The saved output is unchanged.', 'warning');
            onDecodeError?.();
        }
    }, [identity, onDecodeError, onNotice]);

    const handleCopy = React.useCallback(() => {
        void copyImageToClipboard(image, notify);
    }, [image, notify]);

    const handleDownload = React.useCallback(() => {
        downloadImage(image, safeFilenameBase, notify);
    }, [image, notify, safeFilenameBase]);

    const rootClass = ['nuke-notebook-image-view', compact ? 'compact' : '', decodeFailed ? 'decode-failed' : '', className ?? '']
        .filter(Boolean)
        .join(' ');

    return (
        <div className={rootClass} data-image-identity={identity}>
            {!hideHeader && (
                <header className="nuke-notebook-image-header">
                    <div className="nuke-notebook-image-heading">
                        <span className="nuke-notebook-image-title">{displayTitle}</span>
                        <span className="nuke-notebook-image-dimensions" aria-label={`${image.width} by ${image.height} pixels`}>
                            {image.width}×{image.height}
                        </span>
                        <span className="nuke-notebook-image-mime">{image.mime === 'image/png' ? 'PNG' : 'JPEG'}</span>
                    </div>
                    <div className="nuke-notebook-image-actions" role="group" aria-label="Image actions">
                        <ViewerActionButton
                            label="Inspect image"
                            tooltip="Inspect image"
                            icon="codicon codicon-zoom-in"
                            disabled={decodeFailed}
                            onClick={() => setExpanded(true)}
                        />
                        {onPin && (
                            <ViewerActionButton
                                label={pinned ? 'Unpin result' : 'Pin'}
                                tooltip={pinned ? 'Unpin result' : 'Pin result'}
                                icon="codicon codicon-pin"
                                pressed={pinned}
                                onClick={onPin}
                            />
                        )}
                        {onShowInResults && (
                            <ViewerActionButton
                                label="Show in Results"
                                tooltip="Show in Results"
                                icon="codicon codicon-nuke-notebook-results"
                                onClick={onShowInResults}
                            />
                        )}
                        <ImageOverflowMenu
                            filenameBase={safeFilenameBase}
                            onCopy={handleCopy}
                            onDownload={handleDownload}
                            onCopyText={onCopyText}
                        />
                    </div>
                </header>
            )}
            <figure className="nuke-notebook-image-figure">
                {decodeFailed ? (
                    <div className="nuke-notebook-image-fallback" role="note">
                        <span className="codicon codicon-warning" aria-hidden="true" />
                        <span>{accessibleLabel}: this image could not be decoded. The saved output is unchanged.</span>
                        <button type="button" className="nuke-notebook-image-link-button" onClick={handleDownload}>
                            Download original
                        </button>
                    </div>
                ) : (
                    <button
                        type="button"
                        className="nuke-notebook-image-preview-button"
                        aria-label={`${accessibleLabel}, ${image.width} by ${image.height} pixels. Inspect image.`}
                        onClick={() => setExpanded(true)}
                    >
                        <img
                            src={dataUrl}
                            alt={accessibleLabel}
                            width={image.width}
                            height={image.height}
                            loading="lazy"
                            decoding="async"
                            draggable={false}
                            className="nuke-notebook-image-preview"
                            onError={handleDecodeError}
                        />
                    </button>
                )}
            </figure>
            {expanded && !decodeFailed && (
                <ExpandedImageViewer
                    image={image}
                    label={accessibleLabel}
                    filenameBase={safeFilenameBase}
                    displayUrl={dataUrl}
                    onClose={() => setExpanded(false)}
                    onCopy={handleCopy}
                    onDownload={handleDownload}
                    onNotice={notify}
                />
            )}
        </div>
    );
};

export default NotebookImageView;

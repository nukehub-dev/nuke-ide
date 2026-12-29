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
 * Static-first inline 3D mesh preview. A saved raster/text fallback is shown
 * until the user explicitly activates interactive rendering; interaction
 * requires an optional provider registered by Nuke Visualizer and reserves one
 * of the bounded active WebGL scene slots. No provider, no WebGL or a lost
 * context falls back to the saved poster and a truthful reason.
 *
 * @module nuke-notebook/browser/results
 */

import * as React from '@theia/core/shared/react';
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type {
    NukeNotebookSceneRegistry,
    NotebookSceneHandle,
    NotebookSceneProvider,
    NotebookSceneSlot
} from 'nuke-core/lib/common/notebook-scene-protocol';
import type { SafeImageOutputProjection, SafeOutputProjection } from '../../common/notebook-trust-policy';
import { describeMesh, meshColorByOptions } from './notebook-mesh-model';
import type { NormalizedMesh } from './notebook-mesh-model';
import { NotebookImageView } from './notebook-image-viewer';
import './notebook-mesh-view.css';

export interface NotebookMeshViewProps {
    /** A shared poster can offer explicit activation of another renderer too. */
    readonly renderPoster?: (activate: () => void) => React.ReactElement;
    readonly mesh: NormalizedMesh;
    readonly identityKey?: string;
    readonly title?: string;
    readonly fallback?: SafeOutputProjection;
    readonly registry?: NukeNotebookSceneRegistry;
    /** Editor identifier for the per-editor scene budget. */
    readonly ownerKey?: string;
    readonly onNotice?: (message: string, kind: 'info' | 'warning') => void;
    readonly onShowInResults?: () => void;
    readonly filenameBase?: string;
}

type MeshPhase = 'poster' | 'mounting' | 'active' | 'failed';

function detectSceneTheme(): 'light' | 'dark' {
    if (typeof document === 'undefined' || !document.body) {
        return 'dark';
    }
    return document.body.classList.contains('theia-light') || document.body.classList.contains('theia-hcLight') ? 'light' : 'dark';
}

function isImageFallback(fallback: SafeOutputProjection | undefined): fallback is SafeImageOutputProjection {
    return fallback?.kind === 'image';
}

function meshContentSignature(mesh: NormalizedMesh): string {
    let hash = 2166136261 >>> 0;
    const mix = (value: number): void => {
        hash ^= value & 0xff;
        hash = Math.imul(hash, 16777619) >>> 0;
        hash ^= (value >>> 8) & 0xff;
        hash = Math.imul(hash, 16777619) >>> 0;
    };
    const mixText = (text: string): void => {
        for (let index = 0; index < text.length; index += 1) {
            mix(text.charCodeAt(index));
        }
    };
    const mixArray = (values: Float32Array | Uint32Array | Uint8Array): void => {
        const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
        for (let index = 0; index < bytes.length; index += 1) {
            mix(bytes[index]);
        }
    };
    mixText(`${mesh.schemaVersion}:${mesh.vertexCount}:${mesh.triangleCount}:${mesh.name ?? ''}:${mesh.unit ?? ''}`);
    mixArray(mesh.positions);
    mixArray(mesh.indices);
    if (mesh.vertexColors) {
        mixArray(mesh.vertexColors);
    }
    for (const field of mesh.fields) {
        mixText(`${field.association}:${field.name}:${field.unit ?? ''}:${field.missingCount}`);
        mixArray(field.values);
    }
    return hash.toString(16).padStart(8, '0');
}

function downloadDataUrl(dataUrl: string, filename: string): void {
    if (typeof document === 'undefined') {
        return;
    }
    const anchor = document.createElement('a');
    anchor.href = dataUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    (document.body ?? document.documentElement).appendChild(anchor);
    try {
        anchor.click();
    } finally {
        anchor.remove();
    }
}

export const NotebookMeshView: React.FC<NotebookMeshViewProps> = ({
    renderPoster,
    mesh,
    identityKey,
    title,
    fallback,
    registry,
    ownerKey,
    onNotice,
    onShowInResults,
    filenameBase
}) => {
    const [phase, setPhase] = React.useState<MeshPhase>('poster');
    const phaseRef = React.useRef<MeshPhase>(phase);
    phaseRef.current = phase;
    const [activationId, setActivationId] = React.useState(0);
    const [failureReason, setFailureReason] = React.useState<string | undefined>(undefined);
    const [colorBy, setColorBy] = React.useState('Solid Color');
    const [theme, setTheme] = React.useState<'light' | 'dark'>(detectSceneTheme);
    const themeRef = React.useRef(theme);
    themeRef.current = theme;
    const colorByRef = React.useRef(colorBy);
    colorByRef.current = colorBy;
    const titleRef = React.useRef(title);
    titleRef.current = title;
    const hostRef = React.useRef<HTMLDivElement>(null);
    const handleRef = React.useRef<NotebookSceneHandle | undefined>(undefined);
    const slotRef = React.useRef<NotebookSceneSlot | undefined>(undefined);
    const attemptRef = React.useRef(0);
    const resizeRafRef = React.useRef<number | undefined>(undefined);
    const observerRef = React.useRef<ResizeObserver | undefined>(undefined);
    const onNoticeRef = React.useRef(onNotice);
    onNoticeRef.current = onNotice;
    const provider: NotebookSceneProvider | undefined = registry?.getProvider();
    const colorOptions = React.useMemo(() => meshColorByOptions(mesh), [mesh]);
    const summary = React.useMemo(() => describeMesh(mesh), [mesh]);
    const contentSignature = React.useMemo(() => meshContentSignature(mesh), [mesh]);
    const revisionKey = `${identityKey ?? 'mesh'}:${contentSignature}`;

    React.useEffect(() => {
        if (typeof document === 'undefined' || !document.body || typeof MutationObserver === 'undefined') {
            return undefined;
        }
        const observer = new MutationObserver(() => setTheme(detectSceneTheme()));
        observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
        return () => observer.disconnect();
    }, []);

    const releaseScene = React.useCallback(() => {
        if (resizeRafRef.current !== undefined) {
            cancelAnimationFrame(resizeRafRef.current);
            resizeRafRef.current = undefined;
        }
        observerRef.current?.disconnect();
        observerRef.current = undefined;
        const handle = handleRef.current;
        handleRef.current = undefined;
        try {
            handle?.dispose();
        } catch {
            // Disposal failures must not keep the scene slot reserved.
        }
        const slot = slotRef.current;
        slotRef.current = undefined;
        try {
            slot?.dispose();
        } catch {
            // Slot release is idempotent.
        }
    }, []);

    // Release everything when identity changes or the component unmounts.
    React.useEffect(() => {
        attemptRef.current += 1;
        releaseScene();
        setActivationId(0);
        setPhase('poster');
        setFailureReason(undefined);
        setColorBy('Solid Color');
        return () => {
            attemptRef.current += 1;
            releaseScene();
        };
    }, [revisionKey, releaseScene]);

    // Mount the provider scene for one explicit activation attempt. Phase
    // transitions after mounting must not re-run this effect cleanup.
    React.useEffect(() => {
        if (activationId <= 0 || phaseRef.current !== 'mounting') {
            return undefined;
        }
        const host = hostRef.current;
        const activeProvider = provider;
        if (!host || !activeProvider) {
            releaseScene();
            setPhase('failed');
            setFailureReason('A 3D scene provider is unavailable in this build.');
            return undefined;
        }
        const attempt = attemptRef.current;
        let cancelled = false;
        let mountedHandle: NotebookSceneHandle | undefined;
        const reducedMotion =
            typeof window !== 'undefined' && typeof window.matchMedia === 'function'
                ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
                : false;
        const initialColorBy = colorByRef.current;
        activeProvider
            .mount(host, mesh, {
                theme: themeRef.current,
                label: `${titleRef.current ?? mesh.name ?? 'Mesh'} interactive 3D preview`,
                reducedMotion,
                initialColorBy,
                onContextLost: () => {
                    if (attempt !== attemptRef.current || cancelled) {
                        return;
                    }
                    releaseScene();
                    setPhase('failed');
                    setFailureReason('The WebGL context was lost. Returning to the saved poster.');
                },
                onContextRestored: () => undefined
            })
            .then((handle) => {
                if (cancelled || attempt !== attemptRef.current) {
                    handle.dispose();
                    return;
                }
                mountedHandle = handle;
                handleRef.current = handle;
                if (colorByRef.current !== 'Solid Color') {
                    handle.setColorBy(colorByRef.current);
                }
                if (typeof ResizeObserver !== 'undefined' && host) {
                    const observer = new ResizeObserver(() => {
                        if (resizeRafRef.current !== undefined) {
                            return;
                        }
                        resizeRafRef.current = requestAnimationFrame(() => {
                            resizeRafRef.current = undefined;
                            handleRef.current?.resize();
                        });
                    });
                    observer.observe(host);
                    observerRef.current = observer;
                }
                setPhase('active');
            })
            .catch(() => {
                if (cancelled || attempt !== attemptRef.current) {
                    return;
                }
                releaseScene();
                setPhase('failed');
                setFailureReason('Interactive 3D needs WebGL in this host. Showing the saved fallback instead.');
            });
        return () => {
            cancelled = true;
            if (mountedHandle && handleRef.current === mountedHandle) {
                try {
                    mountedHandle.dispose();
                } catch {
                    // ignore disposal failures
                }
                handleRef.current = undefined;
            }
            observerRef.current?.disconnect();
            observerRef.current = undefined;
            if (resizeRafRef.current !== undefined) {
                cancelAnimationFrame(resizeRafRef.current);
                resizeRafRef.current = undefined;
            }
        };
    }, [activationId, provider, mesh, releaseScene]);

    React.useEffect(() => {
        if (phase !== 'active' || !handleRef.current) {
            return;
        }
        const applied = handleRef.current.setColorBy(colorBy);
        if (!applied && colorBy !== 'Solid Color') {
            onNoticeRef.current?.('This color-by field is not available in the 3D preview.', 'warning');
            setColorBy('Solid Color');
        }
    }, [colorBy, phase]);

    const activate = React.useCallback(() => {
        if (phase === 'mounting' || phase === 'active') {
            return;
        }
        if (!provider || !registry) {
            onNoticeRef.current?.('Interactive 3D needs Nuke Visualizer in this build. Showing the saved fallback.', 'warning');
            return;
        }
        const slot = registry.acquireSceneSlot(ownerKey ?? 'notebook');
        if (!slot) {
            onNoticeRef.current?.(
                'Another 3D preview is already active. Close it first (limit 2 per notebook, 4 across NukeIDE) and try again.',
                'warning'
            );
            return;
        }
        slotRef.current = slot;
        attemptRef.current += 1;
        setFailureReason(undefined);
        setPhase('mounting');
        setActivationId((value) => value + 1);
    }, [ownerKey, phase, provider, registry]);

    const returnToPoster = React.useCallback(() => {
        attemptRef.current += 1;
        releaseScene();
        setColorBy('Solid Color');
        setPhase('poster');
    }, [releaseScene]);

    const resetView = React.useCallback((direction?: 'iso' | 'top' | 'front' | 'right') => {
        handleRef.current?.resetView(direction);
    }, []);

    const captureScreenshot = React.useCallback(async () => {
        const handle = handleRef.current;
        if (!handle) {
            return;
        }
        try {
            const dataUrl = await handle.screenshot();
            if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
                onNoticeRef.current?.('The 3D preview screenshot could not be captured.', 'warning');
                return;
            }
            const base =
                (filenameBase ?? title ?? 'notebook-mesh')
                    .replace(/[\u0000-\u001f\u007f]/g, '-')
                    .replace(/[\\/:*?"<>|]+/g, '-')
                    .replace(/^[.\-\s]+|[.\-\s]+$/g, '')
                    .slice(0, 80) || 'notebook-mesh';
            downloadDataUrl(dataUrl, `${base}-3d.png`);
            onNoticeRef.current?.(`Saved ${base}-3d.png. The notebook was not modified.`, 'info');
        } catch {
            onNoticeRef.current?.('The 3D preview screenshot could not be captured.', 'warning');
        }
    }, [filenameBase, title]);

    const activeField = React.useMemo(() => {
        if (!colorBy.startsWith('Point: ') && !colorBy.startsWith('Cell: ')) {
            return undefined;
        }
        const association = colorBy.startsWith('Point: ') ? 'point' : 'cell';
        const name = colorBy.slice(association === 'point' ? 7 : 6);
        return mesh.fields.find((field) => field.association === association && field.name === name);
    }, [colorBy, mesh.fields]);

    const hasProvider = Boolean(provider && registry);
    if (phase === 'poster' && hasProvider && renderPoster) {
        return renderPoster(activate);
    }
    const fallbackImage = isImageFallback(fallback) ? fallback : undefined;
    const fallbackText =
        fallback && (fallback.kind === 'text' || fallback.kind === 'markdown' || fallback.kind === 'json') ? fallback.text : undefined;

    return (
        <section
            className="nuke-notebook-mesh-view"
            data-mesh-identity={revisionKey}
            data-mesh-phase={phase}
            aria-label={`${title ?? mesh.name ?? 'Mesh'} 3D preview`}
        >
            <header className="nuke-notebook-mesh-header">
                <div className="nuke-notebook-mesh-heading">
                    <span className="nuke-notebook-mesh-title">{title ?? mesh.name ?? 'Mesh'}</span>
                    <span className="nuke-notebook-mesh-meta">
                        {mesh.vertexCount.toLocaleString('en-US')} vertices · {mesh.triangleCount.toLocaleString('en-US')} triangles
                    </span>
                </div>
                <div className="nuke-notebook-mesh-header-actions">
                    {(phase === 'active' || (phase === 'failed' && renderPoster)) && (
                        <button type="button" className="nuke-notebook-mesh-link" onClick={returnToPoster}>
                            Return to poster
                        </button>
                    )}
                    {onShowInResults && (
                        <button type="button" className="nuke-notebook-mesh-link" onClick={onShowInResults}>
                            Show in Results
                        </button>
                    )}
                </div>
            </header>
            {phase === 'active' || phase === 'mounting' ? (
                <div className="nuke-notebook-mesh-interactive">
                    <div
                        ref={hostRef}
                        className="nuke-notebook-mesh-host"
                        // Keep the draggable notebook cell from stealing an orbit gesture.
                        onMouseDownCapture={(event) => event.preventDefault()}
                        role="img"
                        aria-label={`${title ?? mesh.name ?? 'Mesh'} interactive 3D view. Use the camera preset and reset buttons for non-pointer navigation.`}
                    />
                    {phase === 'mounting' && (
                        <div className="nuke-notebook-mesh-loading" role="status">
                            <p>Loading interactive 3D preview…</p>
                        </div>
                    )}
                    {phase === 'active' && (
                        <>
                            <div className="nuke-notebook-mesh-toolbar" role="toolbar" aria-label="3D preview controls">
                                <label className="nuke-notebook-mesh-field">
                                    <span>Color by</span>
                                    <select
                                        aria-label="Color by field"
                                        value={colorBy}
                                        onChange={(event) => setColorBy(event.target.value)}
                                    >
                                        {colorOptions.map((option) => (
                                            <option key={option} value={option}>
                                                {option}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <div className="nuke-notebook-mesh-presets" role="group" aria-label="Camera presets">
                                    {(
                                        [
                                            ['iso', 'ISO'],
                                            ['top', 'Top'],
                                            ['front', 'Front'],
                                            ['right', 'Right']
                                        ] as const
                                    ).map(([direction, label]) => (
                                        <button
                                            key={direction}
                                            type="button"
                                            className="nuke-notebook-mesh-button"
                                            onClick={() => resetView(direction)}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                    <button type="button" className="nuke-notebook-mesh-button" onClick={() => resetView()}>
                                        Reset
                                    </button>
                                </div>
                                <button type="button" className="nuke-notebook-mesh-button" onClick={() => void captureScreenshot()}>
                                    Screenshot
                                </button>
                            </div>
                            {activeField && (
                                <div className="nuke-notebook-mesh-legend" role="note" aria-label={`Scalar legend for ${activeField.name}`}>
                                    <span className="nuke-notebook-mesh-legend-title">
                                        {activeField.association === 'point' ? 'Point' : 'Cell'} {activeField.name}
                                        {activeField.unit ? ` [${activeField.unit}]` : ''}
                                    </span>
                                    {activeField.range ? (
                                        <>
                                            <span className="nuke-notebook-mesh-legend-bar" aria-hidden="true" />
                                            <span className="nuke-notebook-mesh-legend-range">
                                                {activeField.range[0]} … {activeField.range[1]}
                                            </span>
                                        </>
                                    ) : (
                                        <span className="nuke-notebook-mesh-legend-range">No finite values</span>
                                    )}
                                    {activeField.missingCount > 0 && (
                                        <span className="nuke-notebook-mesh-legend-missing">{activeField.missingCount} missing</span>
                                    )}
                                </div>
                            )}
                        </>
                    )}
                </div>
            ) : (
                <div className="nuke-notebook-mesh-poster">
                    {fallbackImage ? (
                        <NotebookImageView
                            image={fallbackImage}
                            identityKey={`${revisionKey}:poster`}
                            title="Saved image"
                            onNotice={onNotice}
                        />
                    ) : fallbackText ? (
                        <pre className="nuke-notebook-mesh-fallback-text">{fallbackText}</pre>
                    ) : (
                        <div className="nuke-notebook-mesh-poster-placeholder" role="note">
                            No saved raster fallback is available for this mesh.
                        </div>
                    )}
                    <div className="nuke-notebook-mesh-poster-actions">
                        {hasProvider ? (
                            <Tooltip content="Create an interactive 3D scene only when you click" position="top">
                                <button type="button" className="nuke-notebook-mesh-button nuke-notebook-mesh-activate" onClick={activate}>
                                    <span className="codicon codicon-globe nuke-notebook-mesh-icon" aria-hidden="true" />
                                    <span>Interact in 3D</span>
                                </button>
                            </Tooltip>
                        ) : (
                            <p className="nuke-notebook-mesh-note" role="note">
                                Interactive 3D needs Nuke Visualizer in this build. This preview shows the saved fallback and field summary
                                only.
                            </p>
                        )}
                    </div>
                    {phase === 'failed' && (
                        <div className="nuke-notebook-mesh-failure" role="status">
                            <p>{failureReason ?? 'The interactive 3D preview is unavailable.'}</p>
                            {hasProvider && (
                                <button type="button" className="nuke-notebook-mesh-button" onClick={activate}>
                                    Retry
                                </button>
                            )}
                        </div>
                    )}
                    <details className="nuke-notebook-mesh-summary">
                        <summary>Mesh field summary</summary>
                        <ul>
                            {summary.map((line) => (
                                <li key={line}>{line}</li>
                            ))}
                        </ul>
                    </details>
                </div>
            )}
        </section>
    );
};

export default NotebookMeshView;

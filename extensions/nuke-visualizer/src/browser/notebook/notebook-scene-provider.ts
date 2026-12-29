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
 * Optional Visualizer provider for inline notebook 3D mesh previews.
 *
 * Notebook owns validation and budgets; this provider only mounts a disposable
 * Three.js scene for already-validated mesh data and never grants file,
 * kernel, network or command access. Standalone Visualizer builds keep
 * working without nuke-notebook because the contract lives in Core.
 *
 * @module nuke-visualizer/browser/notebook
 */

import * as THREE from 'three';
import { injectable } from '@theia/core/shared/inversify';
import {
    NUKE_NOTEBOOK_SCENE_PROVIDER_VERSION,
    NukeNotebookSceneContribution,
    NukeNotebookSceneRegistry,
    NotebookSceneHandle,
    NotebookSceneMesh,
    NotebookSceneMountOptions,
    NotebookSceneProvider
} from 'nuke-core/lib/common/notebook-scene-protocol';
import { createOrbitControls, standardViewDirection, type OrbitControlsHandle } from '../viewer-core/orbit-controls';
import { getColormap, sampleColormap } from '../viewer-core/colormaps';

const SOLID_COLOR = 'Solid Color';
const COLOR_BY_PATTERN = /^(Point|Cell):\s*(.+)$/;

function parseColorBy(value: string | undefined): { kind: 'solid' } | { kind: 'point' | 'cell'; name: string } {
    if (!value || value === SOLID_COLOR) {
        return { kind: 'solid' };
    }
    const match = COLOR_BY_PATTERN.exec(value.trim());
    if (!match) {
        return { kind: 'solid' };
    }
    return { kind: match[1].toLowerCase() as 'point' | 'cell', name: match[2].trim() };
}

function resolveBackground(theme: 'light' | 'dark', host: HTMLElement): string {
    if (typeof getComputedStyle === 'function') {
        const computed = getComputedStyle(host).backgroundColor;
        if (computed && computed !== 'rgba(0, 0, 0, 0)' && computed !== 'transparent') {
            return computed;
        }
    }
    return theme === 'light' ? '#ffffff' : '#1e1e1e';
}

function normalizedScalar(field: NotebookSceneMesh['fields'][number], value: number): number {
    if (!Number.isFinite(value)) {
        return Number.NaN;
    }
    if (!field.range) {
        return 0.5;
    }
    const [min, max] = field.range;
    if (min === max) {
        return 0.5;
    }
    return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

function scalarColor(field: NotebookSceneMesh['fields'][number], t: number, rgbScale: number): [number, number, number] {
    if (!Number.isFinite(t)) {
        return [0.55, 0.55, 0.55];
    }
    const colormap = getColormap('Viridis');
    if (!colormap) {
        return [0.15 + 0.7 * t, 0.3 + 0.5 * t, 0.75 - 0.4 * t];
    }
    const [red, green, blue] = sampleColormap(colormap, t);
    return [red / rgbScale, green / rgbScale, blue / rgbScale];
}

function buildGeometry(mesh: NotebookSceneMesh, selection: string): { geometry: THREE.BufferGeometry; colorBy: string } {
    const parsed = parseColorBy(selection);
    const field =
        parsed.kind === 'solid'
            ? undefined
            : mesh.fields.find((candidate) => candidate.association === parsed.kind && candidate.name === parsed.name);
    const colorBy = field ? `${field.association === 'point' ? 'Point' : 'Cell'}: ${field.name}` : SOLID_COLOR;
    // Colormap stops are 0..255 for ParaView-sourced maps and 0..1 for some
    // matplotlib-sourced presets; normalize using the largest sampled channel.
    const rgbScale = (() => {
        const colormap = getColormap('Viridis');
        if (!colormap) {
            return 1;
        }
        const [red, green, blue] = sampleColormap(colormap, 0.5);
        return Math.max(red, green, blue) > 1.5 ? 255 : 1;
    })();
    const geometry = new THREE.BufferGeometry();
    if (field?.association === 'cell' && mesh.indices) {
        // Expand cells to unshared triangle corners so each triangle carries one scalar color.
        const cornerCount = mesh.triangleCount * 3;
        const positions = new Float32Array(cornerCount * 3);
        const colors = new Float32Array(cornerCount * 3);
        for (let corner = 0; corner < cornerCount; corner += 1) {
            const vertexIndex = mesh.indices[corner];
            positions[corner * 3] = mesh.positions[vertexIndex * 3];
            positions[corner * 3 + 1] = mesh.positions[vertexIndex * 3 + 1];
            positions[corner * 3 + 2] = mesh.positions[vertexIndex * 3 + 2];
            const triangleIndex = Math.floor(corner / 3);
            const value = field.values[triangleIndex];
            const [r, g, b] = scalarColor(field, normalizedScalar(field, value), rgbScale);
            colors[corner * 3] = r;
            colors[corner * 3 + 1] = g;
            colors[corner * 3 + 2] = b;
        }
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geometry.computeVertexNormals();
        geometry.computeBoundingSphere();
        return { geometry, colorBy };
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions.slice(), 3));
    if (mesh.indices) {
        geometry.setIndex(new THREE.BufferAttribute(mesh.indices.slice(), 1));
    }
    if (!field && mesh.vertexColors?.length === mesh.vertexCount * 3) {
        const rgb = new THREE.Color();
        const colors = new Float32Array(mesh.vertexColors.length);
        for (let i = 0; i < colors.length; i += 3) {
            rgb.fromArray(mesh.vertexColors, i)
                .multiplyScalar(1 / 255)
                .convertSRGBToLinear()
                .toArray(colors, i);
        }
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        geometry.computeVertexNormals();
        geometry.computeBoundingSphere();
        return { geometry, colorBy };
    }
    const colors = new Float32Array(mesh.vertexCount * 3);
    const solid: [number, number, number] = [0.34, 0.62, 0.88];
    for (let index = 0; index < mesh.vertexCount; index += 1) {
        let color: [number, number, number] = solid;
        if (field?.association === 'point') {
            color = scalarColor(field, normalizedScalar(field, field.values[index]), rgbScale);
        }
        colors[index * 3] = color[0];
        colors[index * 3 + 1] = color[1];
        colors[index * 3 + 2] = color[2];
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return { geometry, colorBy };
}

function createProvider(): NotebookSceneProvider {
    return {
        id: 'nuke-visualizer.three-mesh',
        label: 'Nuke Visualizer 3D preview',
        version: NUKE_NOTEBOOK_SCENE_PROVIDER_VERSION,
        async mount(host: HTMLElement, mesh: NotebookSceneMesh, options: NotebookSceneMountOptions): Promise<NotebookSceneHandle> {
            if (typeof document === 'undefined' || !host) {
                throw new Error('3D host is unavailable');
            }
            let disposed = false;
            let renderer: THREE.WebGLRenderer | undefined;
            try {
                renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
            } catch {
                throw new Error('WebGL is unavailable');
            }
            const activeRenderer = renderer;
            const width = Math.max(1, host.clientWidth || 320);
            const height = Math.max(1, host.clientHeight || 260);
            activeRenderer.setPixelRatio(Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1));
            activeRenderer.setSize(width, height, false);
            const background = resolveBackground(options.theme, host);
            activeRenderer.setClearColor(new THREE.Color(background), 1);
            const canvas = activeRenderer.domElement;
            canvas.style.display = 'block';
            canvas.style.width = '100%';
            canvas.style.height = '100%';
            canvas.setAttribute('aria-hidden', 'true');
            canvas.tabIndex = -1;
            host.appendChild(canvas);

            const scene = new THREE.Scene();
            const span = Math.max(
                1e-6,
                mesh.bounds.max[0] - mesh.bounds.min[0],
                mesh.bounds.max[1] - mesh.bounds.min[1],
                mesh.bounds.max[2] - mesh.bounds.min[2]
            );
            const camera = new THREE.PerspectiveCamera(45, width / height, Math.max(span * 1e-4, 1e-4), span * 100 + 100);
            camera.position.set(span, span, span);
            const ambient = new THREE.AmbientLight(0xffffff, options.theme === 'light' ? 0.85 : 0.65);
            scene.add(ambient);
            const key = new THREE.DirectionalLight(0xffffff, options.theme === 'light' ? 1.9 : 2.2);
            key.position.set(1, 1.4, 1);
            scene.add(key);
            const fill = new THREE.DirectionalLight(0xffffff, 0.7);
            fill.position.set(-1, -0.6, -1);
            scene.add(fill);

            let { geometry, colorBy: activeColorBy } = buildGeometry(mesh, options.initialColorBy ?? SOLID_COLOR);
            const material = new THREE.MeshStandardMaterial({
                vertexColors: true,
                side: THREE.DoubleSide,
                roughness: 0.72,
                metalness: 0.04
            });
            const meshObject = new THREE.Mesh(geometry, material);
            scene.add(meshObject);

            const render = (): void => {
                if (disposed || !activeRenderer) {
                    return;
                }
                activeRenderer.render(scene, camera);
            };

            let controls: OrbitControlsHandle | undefined;
            try {
                controls = await createOrbitControls(camera, canvas, { onChange: render });
            } catch {
                canvas.remove();
                geometry.dispose();
                material.dispose();
                activeRenderer.dispose();
                throw new Error('3D orbit controls are unavailable');
            }
            if (disposed) {
                controls.dispose();
                canvas.remove();
                geometry.dispose();
                material.dispose();
                activeRenderer.dispose();
                throw new Error('3D preview was disposed before ready');
            }
            const activeControls = controls;
            activeControls.fitBounds(
                [mesh.bounds.min[0], mesh.bounds.min[1], mesh.bounds.min[2]],
                [mesh.bounds.max[0], mesh.bounds.max[1], mesh.bounds.max[2]]
            );
            render();

            const onContextLost = (event: Event): void => {
                event.preventDefault();
                options.onContextLost?.();
            };
            const onContextRestored = (): void => {
                options.onContextRestored?.();
                render();
            };
            canvas.addEventListener('webglcontextlost', onContextLost, false);
            canvas.addEventListener('webglcontextrestored', onContextRestored, false);

            const dispose = (): void => {
                if (disposed) {
                    return;
                }
                disposed = true;
                canvas.removeEventListener('webglcontextlost', onContextLost, false);
                canvas.removeEventListener('webglcontextrestored', onContextRestored, false);
                try {
                    activeControls.dispose();
                } catch {
                    // ignore disposal failure
                }
                scene.remove(meshObject);
                geometry.dispose();
                material.dispose();
                try {
                    activeRenderer.dispose();
                    activeRenderer.forceContextLoss();
                } catch {
                    // WebGL context may already be lost.
                }
                canvas.remove();
            };

            return {
                resize: () => {
                    if (disposed) {
                        return;
                    }
                    const nextWidth = Math.max(1, host.clientWidth || 320);
                    const nextHeight = Math.max(1, host.clientHeight || 260);
                    camera.aspect = nextWidth / nextHeight;
                    camera.updateProjectionMatrix();
                    activeRenderer.setSize(nextWidth, nextHeight, false);
                    activeControls.refitFittedBounds();
                    render();
                },
                resetView: (direction) => {
                    if (disposed) {
                        return;
                    }
                    activeControls.fitBounds(
                        [mesh.bounds.min[0], mesh.bounds.min[1], mesh.bounds.min[2]],
                        [mesh.bounds.max[0], mesh.bounds.max[1], mesh.bounds.max[2]]
                    );
                    if (direction) {
                        activeControls.setViewDirection(standardViewDirection(direction));
                    }
                    render();
                },
                setColorBy: (selection) => {
                    if (disposed) {
                        return false;
                    }
                    const parsed = parseColorBy(selection);
                    if (parsed.kind === 'solid') {
                        if (activeColorBy !== SOLID_COLOR) {
                            const rebuilt = buildGeometry(mesh, SOLID_COLOR);
                            geometry.dispose();
                            geometry = rebuilt.geometry;
                            meshObject.geometry = geometry;
                            activeColorBy = SOLID_COLOR;
                            render();
                        }
                        return true;
                    }
                    const candidate = mesh.fields.find((field) => field.association === parsed.kind && field.name === parsed.name);
                    if (!candidate) {
                        return false;
                    }
                    const rebuilt = buildGeometry(mesh, selection);
                    geometry.dispose();
                    geometry = rebuilt.geometry;
                    meshObject.geometry = geometry;
                    activeColorBy = rebuilt.colorBy;
                    render();
                    return true;
                },
                screenshot: async () => {
                    if (disposed) {
                        return undefined;
                    }
                    render();
                    try {
                        return canvas.toDataURL('image/png');
                    } catch {
                        return undefined;
                    }
                },
                dispose
            };
        }
    };
}

@injectable()
export class NotebookSceneContribution implements NukeNotebookSceneContribution {
    registerNotebookScenes(registry: NukeNotebookSceneRegistry): void {
        registry.register(createProvider());
    }
}

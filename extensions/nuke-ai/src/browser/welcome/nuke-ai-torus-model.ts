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

import {
    AmbientLight,
    CatmullRomCurve3,
    Color,
    DirectionalLight,
    ExtrudeGeometry,
    Group,
    HemisphereLight,
    Material,
    MathUtils,
    Mesh,
    MeshBasicMaterial,
    MeshStandardMaterial,
    OrthographicCamera,
    Path,
    Scene,
    Shape,
    SphereGeometry,
    TubeGeometry,
    Vector3
} from 'three';

const outerDepth = 0.64;
export const TORUS_REACTIONS = ['wink', 'atom', 'surprised', 'radiation', 'laugh'] as const;
export type TorusReaction = (typeof TORUS_REACTIONS)[number];
export type TorusPose = 'rest' | TorusReaction;
type Point2 = readonly [number, number];
type Point3 = readonly [number, number, number];

function helmetOutline() {
    const outer = new Shape();
    outer.moveTo(0, 1.19);
    outer.bezierCurveTo(0.68, 1.19, 1.077, 0.77, 1.077, 0.292);
    outer.lineTo(1.272, 0.152);
    outer.lineTo(1.272, -0.155);
    outer.lineTo(1.077, -0.283);
    outer.bezierCurveTo(0.99, -0.79, 0.64, -1.114, 0, -1.114);
    outer.bezierCurveTo(-0.64, -1.114, -0.99, -0.79, -1.077, -0.283);
    outer.lineTo(-1.272, -0.155);
    outer.lineTo(-1.272, 0.152);
    outer.lineTo(-1.077, 0.292);
    outer.bezierCurveTo(-1.077, 0.77, -0.68, 1.19, 0, 1.19);
    return outer;
}

function oval(radiusX: number, radiusY: number) {
    const result = new Shape();
    result.absellipse(0, 0, radiusX, radiusY, 0, 2 * Math.PI, false);
    return result;
}

function insetHole(frame: Shape, radiusX: number, radiusY: number) {
    const hole = new Path();
    hole.absellipse(0, 0, radiusX, radiusY, 0, 2 * Math.PI, true);
    frame.holes.push(hole);
    return frame;
}

function solid(color: string, roughness = 0.45, metalness = 0.1) {
    return new MeshStandardMaterial({ color, roughness, metalness });
}

function extrude(profile: Shape, depth: number, bevel: number, surface: Material | Material[], z: number) {
    const geometry = new ExtrudeGeometry(profile, {
        depth,
        bevelEnabled: true,
        bevelSegments: 4,
        bevelSize: bevel,
        bevelThickness: bevel,
        curveSegments: 36,
        steps: 1
    });
    const mesh = new Mesh(geometry, surface);
    mesh.position.z = z;
    return mesh;
}

function curvedLine(points: readonly Point3[], thickness: number, material: Material) {
    const curve = new CatmullRomCurve3(points.map(([x, y, z]) => new Vector3(x, y, z)));
    return new Mesh(new TubeGeometry(curve, 32, thickness, 10, false), material);
}

function eye(x: number, material: Material) {
    const width = 0.151;
    const radius = width / 2;
    const cap = new Shape();
    cap.moveTo(-radius, -0.085);
    cap.absarc(0, -0.085, radius, Math.PI, 2 * Math.PI, false);
    cap.lineTo(radius, 0.085);
    cap.absarc(0, 0.085, radius, 0, Math.PI, false);
    cap.lineTo(-radius, -0.085);
    const result = extrude(cap, 0.014, 0.008, material, 0.234);
    result.position.set(x, 0.078, result.position.z);
    result.rotation.y = x > 0 ? 0.072 : -0.072;
    return result;
}

function faceLine(points: readonly Point2[], thickness: number, material: Material) {
    return curvedLine(
        points.map(([x, y]) => [x, y, 0.253]),
        thickness,
        material
    );
}

function orbitPoint(tilt: number, phase: number, depth: number) {
    const x = 0.52 * Math.cos(phase);
    const y = 0.193 * Math.sin(phase);
    return new Vector3(x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt), depth);
}

function makeAtomDisplay(cream: Material, highlight: Material) {
    const atom = new Group();
    const electronOrbit = -Math.PI / 3;
    for (const tilt of [electronOrbit, 0, Math.PI / 3]) {
        const orbit = new CatmullRomCurve3(
            Array.from({ length: 48 }, (_, index) => orbitPoint(tilt, (index / 48) * 2 * Math.PI, 0.263)),
            true
        );
        atom.add(new Mesh(new TubeGeometry(orbit, 48, 0.019, 8, true), cream));
    }
    atom.add(extrude(oval(0.079, 0.079), 0.012, 0.008, cream, 0.267));
    const electron = new Mesh(new SphereGeometry(0.055, 18, 12), highlight);
    atom.add(electron);
    const animateAtom = (progress: number) => {
        electron.position.copy(orbitPoint(electronOrbit, -Math.PI / 3 + progress * 2 * Math.PI, 0.287));
    };
    return { atom, animateAtom };
}

function makeRadiationDisplay(highlight: Material) {
    const radiation = new Group();
    radiation.add(extrude(oval(0.09, 0.09), 0.012, 0.006, highlight, 0.267));
    for (let blade = 0; blade < 3; blade++) {
        const center = -Math.PI / 2 + (blade * 2 * Math.PI) / 3;
        const start = center - Math.PI / 6;
        const end = center + Math.PI / 6;
        const outer = 0.49;
        const inner = 0.212;
        const sector = new Shape();
        sector.moveTo(outer * Math.cos(start), outer * Math.sin(start));
        sector.absarc(0, 0, outer, start, end, false);
        sector.lineTo(inner * Math.cos(end), inner * Math.sin(end));
        sector.absarc(0, 0, inner, end, start, true);
        sector.closePath();
        radiation.add(extrude(sector, 0.012, 0.006, highlight, 0.267));
    }
    const animateRadiation = (progress: number) => {
        radiation.rotation.z = MathUtils.smootherstep(progress, 0, 1) * ((2 * Math.PI) / 3);
        const swell = 1 + 0.07 * Math.sin(Math.PI * progress);
        radiation.scale.set(swell, swell, 1);
    };
    return { radiation, animateRadiation };
}

function makeFace(cream: Material, highlight: Material) {
    const rest = new Group();
    const blinkEyes = [eye(-0.365, cream), eye(0.365, cream)];
    rest.add(
        ...blinkEyes,
        faceLine(
            [
                [-0.116, -0.173],
                [0, -0.235],
                [0.116, -0.173]
            ],
            0.025,
            cream
        )
    );

    const wink = new Group();
    wink.add(
        faceLine(
            [
                [-0.499, 0.055],
                [-0.365, 0.125],
                [-0.231, 0.055]
            ],
            0.033,
            cream
        ),
        eye(0.365, cream),
        faceLine(
            [
                [-0.13, -0.208],
                [0.015, -0.262],
                [0.178, -0.143]
            ],
            0.027,
            cream
        )
    );

    const surprised = new Group();
    for (const center of [-0.365, 0.365]) {
        const openEye = extrude(oval(0.112, 0.131), 0.014, 0.008, cream, 0.234);
        openEye.position.set(center, 0.098, openEye.position.z);
        surprised.add(openEye);
    }
    const gasp = extrude(insetHole(oval(0.104, 0.129), 0.061, 0.084), 0.012, 0.006, cream, 0.25);
    gasp.position.y = -0.218;
    surprised.add(gasp);

    const laugh = new Group();
    for (const center of [-0.365, 0.365]) {
        laugh.add(
            faceLine(
                [
                    [center - 0.133, 0.019],
                    [center, 0.159],
                    [center + 0.133, 0.019]
                ],
                0.032,
                cream
            )
        );
    }
    const grin = new Shape();
    grin.moveTo(-0.214, -0.135);
    grin.quadraticCurveTo(0, -0.204, 0.214, -0.135);
    grin.bezierCurveTo(0.182, -0.419, -0.182, -0.419, -0.214, -0.135);
    laugh.add(extrude(grin, 0.013, 0.007, cream, 0.251));

    const { atom, animateAtom } = makeAtomDisplay(cream, highlight);
    const { radiation, animateRadiation } = makeRadiationDisplay(highlight);
    const expressions = { rest, wink, surprised, laugh, atom, radiation };
    const displayMotion = { atom: animateAtom, radiation: animateRadiation };
    return { expressions, blinkEyes, displayMotion };
}

function makeHelmet() {
    const front = solid('#e28243');
    const flank = solid('#a04b2d', 0.5);
    const back = solid('#773b29', 0.59);
    const trim = solid('#b76533', 0.35, 0.25);
    const darkEdge = solid('#542b22', 0.6);
    const glass = solid('#241b1b', 0.3, 0.17);
    const cream = new MeshBasicMaterial();
    const highlight = new MeshBasicMaterial();
    const accent = new Color();
    const white = new Color('#fffaf0');
    const charcoal = new Color('#19191e');

    function setAccent(color: string): void {
        accent.setStyle(color);
        front.color.copy(accent).lerp(white, 0.085);
        flank.color.copy(accent).multiplyScalar(0.49);
        back.color.copy(accent).multiplyScalar(0.28);
        trim.color.copy(accent).multiplyScalar(0.66);
        darkEdge.color.copy(charcoal).lerp(accent, 0.11);
        glass.color.copy(charcoal).lerp(accent, 0.025);
        cream.color.copy(white).lerp(accent, 0.1);
        highlight.color.copy(white).lerp(accent, 0.57);
    }

    const helmet = new Group();
    helmet.rotation.order = 'YXZ';
    helmet.add(
        extrude(helmetOutline(), outerDepth, 0.064, [flank, back], -0.53),
        extrude(insetHole(helmetOutline(), 0.977, 0.881), 0.192, 0.055, [front, flank], 0.107),
        extrude(insetHole(oval(1.007, 0.917), 0.894, 0.804), 0.07, 0.022, [trim, darkEdge], 0.221),
        extrude(oval(0.914, 0.828), 0.027, 0.02, darkEdge, 0.092)
    );

    const screen = new Mesh(new SphereGeometry(1, 56, 24), glass);
    screen.scale.set(0.886, 0.796, 0.156);
    screen.position.z = 0.087;
    helmet.add(screen);

    const { expressions, blinkEyes, displayMotion } = makeFace(cream, highlight);
    for (const [name, face] of Object.entries(expressions)) {
        face.visible = name === 'rest';
        helmet.add(face);
    }
    const materials = [front, flank, back, trim, darkEdge, glass, cream, highlight];
    const dispose = (): void => {
        helmet.traverse((node) => {
            if (node instanceof Mesh) {
                node.geometry.dispose();
            }
        });
        materials.forEach((material) => material.dispose());
    };
    return { helmet, expressions, blinkEyes, displayMotion, setAccent, dispose };
}

export function createTorusScene() {
    const scene = new Scene();
    const model = makeHelmet();
    const camera = new OrthographicCamera(-1.64, 1.64, 1.64, -1.64, 0.1, 30);
    camera.position.set(0, 0, 6);
    const key = new DirectionalLight('#fff5eb', 2.65);
    key.position.set(-3, 4, 5);
    const fill = new DirectionalLight('#dce6ff', 0.74);
    fill.position.set(4, 1, 2);
    const backLight = new DirectionalLight('#fff4e4', 1.3);
    backLight.position.set(3, 3, -4);
    scene.add(model.helmet, new AmbientLight('#fff8ee', 0.64), new HemisphereLight('#fff7e9', '#493b42', 0.8), key, fill, backLight);
    return { scene, camera, ...model };
}

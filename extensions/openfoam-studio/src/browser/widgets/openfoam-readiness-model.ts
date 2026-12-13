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

import { customProjectFindings } from '../../common/openfoam-custom-state';
import type { CustomSolver, OpenFOAMCustomCase } from '../../common/openfoam-custom-state';
import type { FfnFinding, FfnRunFieldsResult, OpenFOAMCaseOperationResult } from '../../common/openfoam-studio-protocol';

export type CustomReadinessAction = 'build' | 'local' | 'remote' | 'continuation' | 'fields';
export type ProbeState = { state: 'unchecked' | 'checking' } | { state: 'checked'; result: OpenFOAMCaseOperationResult };

export type CustomReadinessRequirementKind = 'python' | 'openfoam' | 'remote' | 'reader' | 'mesh';

export interface CustomReadinessRequirement {
    kind: CustomReadinessRequirementKind;
    name: string;
    available: boolean;
}

export interface CustomReadiness {
    state: 'unchecked' | 'checking' | 'ready' | 'blocked';
    runtime?: OpenFOAMCaseOperationResult['runtime'];
    requirements: CustomReadinessRequirement[];
    tools: { name: string; available: boolean }[];
    findings: FfnFinding[];
}

export const CUSTOM_ACTION_LABEL: Record<CustomReadinessAction, string> = {
    build: 'Build mesh',
    local: 'Run locally',
    remote: 'Run remotely',
    continuation: 'Run continuation',
    fields: 'View results'
};

export type CustomReadinessFix = 'choosePython' | 'reviewSource' | 'editRemote' | 'testConnection' | 'checkAgain';

const PYTHON_REQUIREMENTS = new Set(['Gmsh Python package', 'SciPy']);
const READER_REQUIREMENTS = new Set(['PyVista and VTK']);
const REMOTE_REQUIREMENTS = new Set(['ssh']);
const READINESS_FIX_ORDER: CustomReadinessFix[] = ['choosePython', 'reviewSource', 'editRemote', 'testConnection', 'checkAgain'];

function readinessRequirementKind(name: string): CustomReadinessRequirementKind {
    if (PYTHON_REQUIREMENTS.has(name)) {
        return 'python';
    }
    if (READER_REQUIREMENTS.has(name)) {
        return 'reader';
    }
    if (REMOTE_REQUIREMENTS.has(name)) {
        return 'remote';
    }
    return 'openfoam';
}

function checkFailedForPythonOrReader(readiness: CustomReadiness): boolean {
    return readiness.findings.some(({ severity, path, message, suggestion }) => {
        if (severity !== 'error') {
            return false;
        }
        if (path !== undefined && (PYTHON_REQUIREMENTS.has(path) || READER_REQUIREMENTS.has(path))) {
            return true;
        }
        const reason = `${message} ${suggestion ?? ''}`.toLowerCase();
        return reason.includes('python') || reason.includes('pyvista') || reason.includes('vtk');
    });
}

interface ReadinessInput {
    action: CustomReadinessAction;
    probe: ProbeState;
    draft?: OpenFOAMCustomCase;
    mesh?: Pick<NonNullable<OpenFOAMCustomCase['mesh']>, 'kind'>;
    solver?: CustomSolver;
    processes?: number;
    inventory?: FfnRunFieldsResult;
}

export function customReadiness({
    action,
    probe,
    draft,
    mesh = draft?.mesh,
    solver = draft?.solver,
    processes = draft?.processes ?? 1,
    inventory
}: ReadinessInput): CustomReadiness {
    const needsMesh = action === 'build' || action === 'local' || action === 'remote';
    const needsSolver = action === 'local' || action === 'continuation';
    const required: string[] = [];
    if (needsMesh && mesh) {
        required.push(mesh.kind === 'gmsh' ? 'gmshToFoam' : 'blockMesh', 'checkMesh');
        if (solver === 'chtMultiRegionFoam') {
            required.push('splitMeshRegions');
        }
    }
    if (needsSolver && solver) {
        required.push(solver);
        if (processes > 1) {
            required.push('decomposePar', 'mpirun', 'reconstructPar');
        }
    }
    if (action === 'remote') {
        required.push('ssh');
    }
    if (action === 'fields') {
        required.push('PyVista and VTK');
    }
    const issues = needsMesh && draft ? customProjectFindings(draft, true) : [];
    if (needsSolver && !solver) {
        issues.push({ code: 'openfoam.missing-custom-solver', severity: 'error', message: 'Choose a supported solver.' });
    }
    if (probe.state !== 'checked') {
        return { state: probe.state, findings: issues, tools: [], requirements: [] };
    }
    const result = probe.result;
    if (action === 'fields') {
        if (!inventory && result.success) {
            return { state: 'checking', runtime: result.runtime, findings: [], tools: [], requirements: [] };
        }
        if (inventory?.success && !inventory.regions.some(({ times }) => times.some(({ fields }) => fields.length > 0))) {
            issues.push({
                code: 'openfoam.no-written-fields',
                severity: 'error',
                message: 'This attempt has no supported written fields.'
            });
        }
    }
    if (needsMesh && mesh?.kind === 'gmsh') {
        for (const name of ['Gmsh Python package', 'PyVista and VTK', 'SciPy']) {
            if (result.tools?.[name] !== undefined) {
                required.push(name);
            }
        }
        issues.push(...(result.buildFindings ?? []));
    }
    const requirements = result.success
        ? required.map((name) => ({ kind: readinessRequirementKind(name), name, available: result.tools?.[name] === true }))
        : [];
    const tools = requirements.map(({ name, available }) => ({ name, available }));
    const findings: FfnFinding[] = [
        ...issues,
        ...result.findings,
        ...(action === 'fields' ? (inventory?.findings ?? []) : []),
        ...tools
            .filter(({ available }) => !available)
            .map(({ name }) => ({
                code: 'openfoam.action-tool-unavailable',
                severity: 'error' as const,
                path: name,
                message: name + ' is unavailable in the selected runtime.',
                suggestion: ['Gmsh Python package', 'PyVista and VTK', 'SciPy'].includes(name)
                    ? 'Install the missing package in the selected Python environment or select another environment.'
                    : name === 'ssh'
                      ? 'Make the OpenSSH client available to the IDE backend.'
                      : ['decomposePar', 'mpirun', 'reconstructPar'].includes(name)
                        ? 'Set MPI processes to 1 to run serially, or install the missing MPI tool in the selected environment.'
                        : 'Check the project OpenFOAM source script and install the required executable.'
            }))
    ];
    return {
        state:
            result.success && (action !== 'fields' || inventory?.success) && !findings.some((finding) => finding.severity === 'error')
                ? 'ready'
                : 'blocked',
        runtime: result.runtime,
        findings,
        tools,
        requirements
    };
}

export function customReadinessReason(readiness: CustomReadiness): string | undefined {
    if (readiness.state === 'ready') {
        return undefined;
    }
    return (
        readiness.findings.find((finding) => finding.severity === 'error')?.message ??
        (readiness.state === 'checking' ? 'Checking the selected runtime…' : 'Check the selected runtime.')
    );
}

export function readinessFixes(action: CustomReadinessAction, readiness: CustomReadiness): CustomReadinessFix[] {
    const fixes = new Set<CustomReadinessFix>();
    const checking = readiness.state === 'checking';
    if (
        !checking &&
        (readiness.requirements.some(({ kind, available }) => !available && (kind === 'python' || kind === 'reader')) ||
            checkFailedForPythonOrReader(readiness))
    ) {
        fixes.add('choosePython');
    }
    if (!checking && readiness.requirements.some(({ kind, available }) => !available && (kind === 'openfoam' || kind === 'mesh'))) {
        fixes.add('reviewSource');
    }
    if (action === 'remote') {
        fixes.add('editRemote');
        fixes.add('testConnection');
    }
    if (!checking) {
        fixes.add('checkAgain');
    }
    return READINESS_FIX_ORDER.filter((fix) => fixes.has(fix));
}

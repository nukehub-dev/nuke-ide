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
 * Target-scoped Python interpreter contracts shared by Core and consumers
 * such as notebooks and Python developer tools.
 *
 * The browser only ever addresses a target by opaque ID and revision. A
 * backend-owned launch record carries the executable, activation details and
 * filtered environment used to spawn a child process; it is never accepted
 * from the frontend.
 *
 * @module nuke-core/common
 */

import type { DependencyCheckResult, DependencyInstallCommand, PackageDependency } from './nuke-core-protocol';

/** Environment kinds exposed by Core's existing environment providers. */
export type PythonTargetKind = 'system' | 'conda' | 'venv' | 'virtualenv' | 'pyenv' | 'poetry';

/** Safe, frontend-visible identity for one Python environment or interpreter. */
export interface PythonTargetRef {
    /** Opaque stable id derived from kind, launch path and environment prefix. */
    id: string;
    kind: PythonTargetKind;
    displayName: string;
    /** Path shown only to disambiguate identical environment names. */
    displayPath?: string;
    pythonVersion?: string;
    /** Changes when the interpreter or its environment metadata is rebuilt. */
    revision: string;
}

/** Backend-only launch descriptor used to spawn a verified target. */
export interface PythonTargetLaunchRecord {
    targetId: string;
    revision: string;
    executable: string;
    kind: PythonTargetKind;
    envPath?: string;
    prefix?: string;
    cwdPolicy: 'document' | 'workspace';
    /** Deliberately captured environment overrides; never includes IDE secrets. */
    environment: Record<string, string>;
}

/** Result of resolving an opaque target id against live filesystem state. */
export interface PythonTargetResolution {
    target?: PythonTargetRef;
    /** Backend-only launch descriptor; never serialized over frontend RPC. */
    launch?: PythonTargetLaunchRecord;
    error?: 'unavailableTarget' | 'staleTarget';
    message?: string;
}

/** Frontend-safe target resolution without executable paths or launch environment. */
export interface PythonTargetRefResolution {
    target?: PythonTargetRef;
    error?: 'unavailableTarget' | 'staleTarget';
    message?: string;
}

/** Result of listing interpreter targets for the current configuration generation. */
export interface PythonTargetListResult {
    targets: PythonTargetRef[];
    selectedTargetId?: string;
    warnings?: string[];
}

/** Request to check notebook readiness for one exact target revision. */
export interface NotebookReadinessRequest {
    targetId: string;
    revision: string;
    packages: PackageDependency[];
}

/** State summary for a notebook environment row or picker. */
export type NotebookTargetState = 'ready' | 'needsInstall' | 'unsupported' | 'unavailable';

/** Notebook readiness for one exact target revision. */
export interface NotebookReadiness {
    targetId: string;
    revision: string;
    state: NotebookTargetState;
    target?: PythonTargetRef;
    missingPackages: string[];
    versionMismatches: DependencyCheckResult['versionMismatches'];
    versionWarnings?: DependencyCheckResult['versionWarnings'];
    message?: string;
}

/** Commands prepared for an explicit, target-scoped notebook support install. */
export interface TargetedInstallPlan {
    targetId: string;
    revision: string;
    commands: DependencyInstallCommand[];
    missingPackages: string[];
    skipped: PackageDependency[];
    error?: string;
}

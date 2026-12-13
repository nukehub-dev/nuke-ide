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

import type { FfnFinding, SavedFfnRun } from '../../common/openfoam-studio-protocol';
import { OPENFOAM_SWEEP_PARAMETERS, sweepValueFindings } from '../../common/openfoam-sweep';
import type { OpenFOAMSweepParameter } from '../../common/openfoam-sweep';
import type { ReadinessTone } from './openfoam-dashboard-model';

export type OpenFOAMSweepStatus = SavedFfnRun['status'] | 'queued';

export function sweepParameterOptions(templateId: string): OpenFOAMSweepParameter[] {
    return (Object.keys(OPENFOAM_SWEEP_PARAMETERS) as OpenFOAMSweepParameter[]).filter(
        (parameter) => OPENFOAM_SWEEP_PARAMETERS[parameter].templateId === templateId
    );
}

export function parseSweepValues(parameter: OpenFOAMSweepParameter, input: string): { values: number[]; findings: FfnFinding[] } {
    const values = input
        .split(',')
        .map((token) => token.trim())
        .filter(Boolean)
        .map(Number);
    const findings = sweepValueFindings(parameter, values);
    return { values: findings.length > 0 ? [] : values, findings };
}

export function formatSweepValue(value: number): string {
    return Number.isFinite(value) ? Number(value.toPrecision(6)).toString() : '—';
}

export function formatSweepDeltaKeff(value: number | undefined): string {
    if (value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    if (Math.abs(value) < 5e-6) {
        return '0.00000';
    }
    return (value > 0 ? '+' : '') + value.toFixed(5);
}

export function sweepStatusLabel(status: OpenFOAMSweepStatus): string {
    return status[0].toUpperCase() + status.slice(1);
}

export function sweepStatusTone(status: OpenFOAMSweepStatus): ReadinessTone {
    switch (status) {
        case 'running':
        case 'cancelled':
        case 'interrupted':
            return 'warning';
        case 'succeeded':
            return 'ok';
        case 'failed':
            return 'error';
        case 'queued':
            return 'muted';
    }
}

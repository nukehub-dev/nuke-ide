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
 * Environment deletion consumer registry.
 *
 * Domains register a participant that reports live work affected by deleting
 * a specific Core environment (for example running notebook kernels). Core's
 * delete flows ask all participants before deletion and require explicit
 * confirmation when any affected work exists; participants never kill
 * processes themselves.
 *
 * @module nuke-core/browser
 */

import { injectable } from '@theia/core/shared/inversify';
import { Disposable } from '@theia/core/lib/common';
import type { NukeEnvironment } from '../../common/nuke-core-protocol';

/** One user-visible impact reported by a deletion consumer. */
export interface EnvironmentDeletionImpact {
    readonly participantId: string;
    /** Short summary shown in the confirmation dialog. */
    readonly summary: string;
    /** Optional detail (for example affected notebook names). */
    readonly detail?: string;
}

/** A domain consumer that can report active work using an environment. */
export interface NukeEnvironmentDeletionParticipant {
    readonly id: string;
    /**
     * Return impacts for deleting `environment`, or undefined/empty when no
     * live work depends on it. Throwing is treated as an unverified impact so
     * deletion never proceeds silently.
     */
    getDeletionImpacts(environment: NukeEnvironment): Promise<EnvironmentDeletionImpact | readonly EnvironmentDeletionImpact[] | undefined>;
}

export interface EnvironmentDeletionInquiry {
    readonly impacts: readonly EnvironmentDeletionImpact[];
    readonly errors: readonly string[];
    readonly hasBlockingImpact: boolean;
}

/** In-memory participant registry with stable order by participant id. */
@injectable()
export class NukeEnvironmentDeletionRegistry {
    private readonly participants = new Map<string, NukeEnvironmentDeletionParticipant>();

    register(participant: NukeEnvironmentDeletionParticipant): Disposable {
        if (!participant || typeof participant.id !== 'string' || participant.id.length === 0) {
            throw new Error('Environment deletion participant requires a non-empty id.');
        }
        const id = participant.id;
        if (this.participants.has(id)) {
            throw new Error(`Environment deletion participant "${id}" is already registered.`);
        }
        this.participants.set(id, participant);
        return Disposable.create(() => {
            if (this.participants.get(id) === participant) {
                this.participants.delete(id);
            }
        });
    }

    registeredIds(): string[] {
        return [...this.participants.keys()].sort();
    }

    async collectImpacts(environment: NukeEnvironment): Promise<EnvironmentDeletionInquiry> {
        const impacts: EnvironmentDeletionImpact[] = [];
        const errors: string[] = [];
        const participants = [...this.participants.values()].sort((left, right) => left.id.localeCompare(right.id));
        for (const participant of participants) {
            try {
                const result = await participant.getDeletionImpacts(environment);
                if (!result) {
                    continue;
                }
                const list = Array.isArray(result) ? result : [result];
                for (const impact of list) {
                    if (impact && typeof impact.summary === 'string' && impact.summary.trim().length > 0) {
                        impacts.push({
                            participantId:
                                typeof impact.participantId === 'string' && impact.participantId ? impact.participantId : participant.id,
                            summary: impact.summary.trim(),
                            ...(typeof impact.detail === 'string' && impact.detail.trim() ? { detail: impact.detail.trim() } : {})
                        });
                    }
                }
            } catch {
                errors.push(`Could not check active ${participant.id} work.`);
            }
        }
        return {
            impacts,
            errors,
            hasBlockingImpact: impacts.length > 0 || errors.length > 0
        };
    }
}

/** Format an inquiry into a concise confirmation message. */
export function formatEnvironmentDeletionInquiry(environment: NukeEnvironment, inquiry: EnvironmentDeletionInquiry): string {
    const lines: string[] = [`Deleting environment '${environment.name}' affects active work:`];
    for (const impact of inquiry.impacts) {
        lines.push(`- ${impact.summary}${impact.detail ? `: ${impact.detail}` : ''}`);
    }
    for (const error of inquiry.errors) {
        lines.push(`- ${error}`);
    }
    lines.push('Deleting the environment does not stop unrelated processes. Continue with deletion?');
    return lines.join('\n');
}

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
 * Pure repeat-last-feature eligibility, window-local target state, and
 * resolution against the live CAD command registry.
 *
 * A repeat target stores only a supported creation command id and the document
 * epoch that accepted the feature. It never stores command arguments, geometry,
 * callbacks, or sketch references: resolving against the current registry and
 * context makes Repeat open a fresh dialog against the current selection, and
 * refuses to replay anything when the prerequisite is gone.
 *
 * @module nuke-cad/browser
 */

import { type FeatureType } from '../common/cad-document';
import { type CadCommandContext, type CadCommandSpec } from './cad-command-registry';

/** Window-local target of the last successful feature creation. */
export interface RepeatTarget {
    readonly commandId: string;
    readonly documentEpoch: number;
}

/** Label for the transient action when there is no repeatable feature yet. */
export const REPEAT_LAST_FEATURE_LABEL = 'Repeat last feature';

/** Explanation when no feature creation has been recorded in this document. */
export const REPEAT_NOTHING_REASON = 'Create a feature first.';

/** Explanation when the target command is no longer in the current registry. */
export const REPEAT_MISSING_REASON = 'The last command is no longer available.';

/** Explanation when a target names a command that is not repeat-eligible. */
export const REPEAT_INELIGIBLE_REASON = 'The last command cannot be repeated.';

/** Fallback explanation when a present command is disabled without a reason. */
export const REPEAT_DISABLED_FALLBACK_REASON = 'This command is not available right now.';

/**
 * Commands that open a fresh creation dialog through the normal creation
 * handler. Imported bodies, edits, document commands, inspection toggles,
 * generators, script execution, and immediate mutations are intentionally
 * absent; unknown/new command ids default to ineligible.
 */
const REPEAT_ELIGIBLE_COMMANDS: ReadonlyArray<readonly [commandId: string, featureType: FeatureType]> = [
    ['pad', 'pad'],
    ['pocket', 'pocket'],
    ['revolve', 'revolve'],
    ['groove', 'groove'],
    ['loft', 'loft'],
    ['sweep', 'sweep'],
    ['pipe', 'pipe'],
    ['helicalSweep', 'helicalSweep'],
    ['coilSweep', 'coilSweep'],
    ['primitive', 'primitive'],
    ['booleanFuse', 'booleanFuse'],
    ['booleanCut', 'booleanCut'],
    ['booleanCommon', 'booleanCommon'],
    ['fillet', 'fillet'],
    ['chamfer', 'chamfer'],
    ['shell', 'shell'],
    ['draft', 'draft'],
    ['defeature', 'defeature'],
    ['translate', 'translate'],
    ['linearPattern', 'linearPattern'],
    ['circularPattern', 'circularPattern'],
    ['mirror', 'mirror'],
    ['multiTransform', 'multiTransform'],
    ['lattice', 'lattice'],
    ['hole', 'hole']
];

/** Every repeat-eligible registry command id. */
export const CAD_REPEAT_ELIGIBLE_COMMAND_IDS: ReadonlySet<string> = new Set(REPEAT_ELIGIBLE_COMMANDS.map(([commandId]) => commandId));

const REPEAT_COMMAND_BY_FEATURE_TYPE: ReadonlyMap<string, string> = new Map(
    REPEAT_ELIGIBLE_COMMANDS.map(([commandId, featureType]) => [featureType, commandId])
);

/** True when the command id is explicitly repeat-eligible. */
export function isRepeatEligibleCommand(commandId: string): boolean {
    return CAD_REPEAT_ELIGIBLE_COMMAND_IDS.has(commandId);
}

/**
 * Registry command id for a successfully added feature type, or undefined for
 * non-repeatable types such as `import` and unknown/future feature types.
 */
export function repeatCommandForFeatureType(type: FeatureType | string): string | undefined {
    return REPEAT_COMMAND_BY_FEATURE_TYPE.get(type);
}

/** Create a target for an eligible command, or undefined for an ineligible one. */
export function createRepeatTarget(commandId: string, documentEpoch: number): RepeatTarget | undefined {
    return isRepeatEligibleCommand(commandId) ? { commandId, documentEpoch } : undefined;
}

/**
 * Record a successful feature creation. Ineligible or unknown feature types
 * leave the previous target untouched so a save/import/edit does not become a
 * repeat target or erase the last real creation.
 */
export function recordRepeatTargetForFeature(
    previous: RepeatTarget | undefined,
    featureType: FeatureType | string,
    documentEpoch: number
): RepeatTarget | undefined {
    const commandId = repeatCommandForFeatureType(featureType);
    return commandId === undefined ? previous : { commandId, documentEpoch };
}

/** Discard a target captured for a different document (model replacement). */
export function clearRepeatTargetForEpoch(target: RepeatTarget | undefined, documentEpoch: number): RepeatTarget | undefined {
    return target !== undefined && target.documentEpoch === documentEpoch ? target : undefined;
}

/** Action label for a resolved repeat command (`Repeat Fillet`, `Repeat Pad`). */
export function repeatCommandActionLabel(command: Pick<CadCommandSpec, 'id' | 'label' | 'shortLabel'>): string {
    const base = command.label.replace(/\s*\([^)]*\)\s*$/, '').trim() || command.shortLabel?.trim() || command.id;
    return `Repeat ${base}`;
}

/** Resolution state for a repeat action or its placeholder. */
export type RepeatTargetStatus = 'ready' | 'none' | 'missing' | 'disabled';

/** One resolved repeat action ready for display or activation. */
export interface RepeatTargetResolution {
    readonly status: RepeatTargetStatus;
    /** Action label; `Repeat last feature` when no current target exists. */
    readonly label: string;
    /** Explanation when not ready. */
    readonly reason?: string;
    /** The current target, kept for missing/disabled commands. */
    readonly target?: RepeatTarget;
    /** The live registry command when it is present in the current table. */
    readonly command?: CadCommandSpec;
}

/**
 * Resolve a target against the live command table and context.
 *
 * Availability is membership in `commands`; enablement uses the command's
 * own `isEnabled` and `disabledReason`, so Repeat shows the same prerequisite
 * as the normal creation action. A missing or disabled target stays in the
 * result for an explanatory UI instead of falling back to an earlier command.
 */
export function resolveRepeatTarget(
    target: RepeatTarget | undefined,
    documentEpoch: number,
    commands: readonly CadCommandSpec[],
    context: CadCommandContext
): RepeatTargetResolution {
    if (target === undefined || target.documentEpoch !== documentEpoch) {
        return { status: 'none', label: REPEAT_LAST_FEATURE_LABEL, reason: REPEAT_NOTHING_REASON };
    }
    if (!isRepeatEligibleCommand(target.commandId)) {
        return {
            status: 'missing',
            label: REPEAT_LAST_FEATURE_LABEL,
            reason: REPEAT_INELIGIBLE_REASON,
            target
        };
    }
    const command = commands.find((entry) => entry.id === target.commandId);
    if (command === undefined) {
        return {
            status: 'missing',
            label: REPEAT_LAST_FEATURE_LABEL,
            reason: REPEAT_MISSING_REASON,
            target
        };
    }
    const label = repeatCommandActionLabel(command);
    if (!command.isEnabled(context)) {
        return {
            status: 'disabled',
            label,
            reason: command.disabledReason?.(context) ?? REPEAT_DISABLED_FALLBACK_REASON,
            target,
            command
        };
    }
    return { status: 'ready', label, target, command };
}

/**
 * Run a ready repeat resolution exactly once. Missing/disabled/none targets
 * never dispatch anything; the ready command uses the normal creation handler
 * bound by `buildCadCommands`.
 */
export function dispatchRepeatTarget(resolution: RepeatTargetResolution): boolean {
    if (resolution.status !== 'ready' || resolution.command === undefined) {
        return false;
    }
    resolution.command.run();
    return true;
}

/**
 * Window-local holder for the repeat target. Keep one instance on the host
 * that survives toolbar unmounts; call {@link clear} when command history is
 * cleared or the host is disposed, and {@link syncDocumentEpoch} whenever the
 * active document changes.
 */
export class RepeatTargetState {
    private current: RepeatTarget | undefined;

    get target(): RepeatTarget | undefined {
        return this.current;
    }

    /** Record a successful feature creation for the current document epoch. */
    recordFeature(type: FeatureType | string, documentEpoch: number): RepeatTarget | undefined {
        this.current = recordRepeatTargetForFeature(this.current, type, documentEpoch);
        return this.current;
    }

    /** Drop the target when the active document epoch differs (replacement). */
    syncDocumentEpoch(documentEpoch: number): void {
        this.current = clearRepeatTargetForEpoch(this.current, documentEpoch);
    }

    /** Clear on explicit command-history clear, model close, or disposal. */
    clear(): void {
        this.current = undefined;
    }
}

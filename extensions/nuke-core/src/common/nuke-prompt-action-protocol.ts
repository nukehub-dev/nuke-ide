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
 * Nuke Prompt Action Protocol
 *
 * Neutral cross-extension contract for declarative AI prompt actions. A domain
 * extension contributes a titled action with an authored prompt; an optional
 * AI bridge resolves the prompt and starts the chat. The contract has no
 * nuke-ai, CAD, FESTIM, OpenMC, or visualizer dependency, and it carries no
 * executable payload: a prompt action can only describe a request, never run a
 * shell command or invoke a capability by itself.
 *
 * The registry lives in `nuke-core/src/browser/capabilities/nuke-prompt-action-registry.ts`.
 *
 * @module nuke-core/common
 */

import type { Event } from '@theia/core/lib/common/event';
import type { MaybePromise } from '@theia/core/lib/common/types';
import type { NukeCapabilityContext, NukeCapabilityResult } from './nuke-capability-protocol';

/** Stable prompt-action id: `nuke.<domain>.<action>`. */
export const NUKE_PROMPT_ACTION_ID_PATTERN = /^nuke\.[a-z][a-z0-9]*\.[a-z][a-zA-Z0-9]*$/;

/** Capability id shape reused for `requiredCapabilities` and the read-action target. */
export const NUKE_PROMPT_CAPABILITY_ID_PATTERN = /^nuke\.[a-z][a-z0-9]*\.[a-z][a-zA-Z0-9]*$/;

/** Theia command id shape accepted for the optional `command` field. */
export const NUKE_PROMPT_COMMAND_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/** Maximum prompt length, in characters, shared with the neutral AI command bridge. */
export const NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH = 12_000;

/** Maximum transcript label length, in characters. */
export const NUKE_PROMPT_ACTION_MAX_DISPLAY_TEXT_LENGTH = 200;

/** Maximum action title length, in characters. */
export const NUKE_PROMPT_ACTION_MAX_TITLE_LENGTH = 120;

/** Maximum action description length, in characters. */
export const NUKE_PROMPT_ACTION_MAX_DESCRIPTION_LENGTH = 600;

/** Maximum group label length, in characters. */
export const NUKE_PROMPT_ACTION_MAX_GROUP_LENGTH = 64;

/** Maximum icon class string length, in characters. */
export const NUKE_PROMPT_ACTION_MAX_ICON_LENGTH = 256;

/** Maximum number of capability ids in one precondition list. */
export const NUKE_PROMPT_ACTION_MAX_REQUIRED_CAPABILITIES = 8;

/** Maximum number of context fields in one precondition list. */
export const NUKE_PROMPT_ACTION_MAX_REQUIRED_CONTEXT = 8;

/**
 * Context fields a prompt action may require. `signal` is a transport detail,
 * not a user-facing precondition, and is intentionally excluded.
 */
export type NukePromptContextField = Exclude<keyof NukeCapabilityContext, 'signal'>;

/** Every accepted {@link NukePromptContextField}, in context declaration order. */
export const NUKE_PROMPT_CONTEXT_FIELDS: readonly NukePromptContextField[] = [
    'workspaceRoots',
    'activeCadDocument',
    'activeOpenmcProject',
    'activeFestimCase',
    'hasFestimCase',
    'activeDataset',
    'hasDagmcViewer',
    'activeExtension',
    'activeDocument',
    'activeTab',
    'activePath',
    'selection',
    'runState',
    'validationSummary'
];

/** Require an ambient context field before running a prompt action. */
export interface NukePromptContextPrecondition {
    readonly kind: 'context';
    readonly field: NukePromptContextField;
    readonly message: string;
}

/**
 * Require a registered capability to be enabled and report a ready state.
 * Preflight capabilities must be read-only; the AI bridge enforces the risk
 * check before invoking anything.
 */
export interface NukePromptCapabilityPrecondition {
    readonly kind: 'capability';
    readonly capability: string;
    readonly message: string;
    readonly input?: unknown;
    readonly isReady?: (result: NukeCapabilityResult) => boolean;
}

/** Preflight for a prompt action; failures warn without starting a chat request. */
export type NukePromptPrecondition = NukePromptContextPrecondition | NukePromptCapabilityPrecondition;

/** A declarative AI prompt action contributed by a domain extension. */
export interface NukePromptAction {
    /** Stable id: `nuke.<domain>.<action>`; duplicate ids keep the first registration. */
    readonly id: string;
    /** User-facing action title, for example `Fix with AI`. */
    readonly title: string;
    /** Optional explanation for tooltips and action menus. */
    readonly description?: string;
    /** Optional codicon name or domain icon class string. */
    readonly icon?: string;
    /** Optional menu group, for example `Fix`, `Explain`, `Create`, or `Run`. */
    readonly group?: string;
    /** Sort key inside the group; omitted actions sort first. */
    readonly order?: number;
    /** Enabled read-only capabilities that must be available before running. */
    readonly requiredCapabilities?: readonly string[];
    /** Context fields that must be present before running. */
    readonly requiredContext?: readonly NukePromptContextField[];
    /** Domain-authored prompt text, or a function over the bounded context snapshot. */
    readonly prompt: string | ((context: NukeCapabilityContext) => string);
    /** Short label shown in the chat transcript. */
    readonly displayText: string;
    /**
     * Optional read-only capability to execute directly instead of opening a
     * chat. The executor must still enforce the read-only risk rule.
     */
    readonly capability?: { readonly id: string; readonly input?: unknown };
    /** Optional neutral Theia command to execute instead of opening chat. */
    readonly command?: string;
}

/** DI symbol for the {@link NukePromptActionContribution} provider. */
export const NukePromptActionContribution = Symbol('NukePromptActionContribution');
export interface NukePromptActionContribution {
    registerPromptActions(registry: NukePromptActionRegistry): MaybePromise<void>;
}

/** DI symbol for the neutral prompt-action registry. */
export const NukePromptActionRegistry = Symbol('NukePromptActionRegistry');
export interface NukePromptActionRegistry {
    /** Register one action; invalid or duplicate actions are logged and skipped. */
    register(action: NukePromptAction): void;
    /** One registered action by id, or `undefined`. */
    get(id: string): NukePromptAction | undefined;
    /** Every registered action in stable group/order/title/id order. */
    getAll(): readonly NukePromptAction[];
    /** Resolves after the initial contribution pass and never rejects. */
    readonly ready: Promise<void>;
    /** Fires once after the initial pass and after every later accepted registration. */
    readonly onDidChange: Event<void>;
}

/** Whether a value names a known context field. */
export function isNukePromptContextField(value: unknown): value is NukePromptContextField {
    return typeof value === 'string' && (NUKE_PROMPT_CONTEXT_FIELDS as readonly string[]).includes(value);
}

/**
 * Whether one context field satisfies a presence precondition.
 *
 * Booleans must be `true`; arrays and strings must be non-empty; objects must
 * be present with a non-empty identity (`activeDocument.path`, `activeTab.id`).
 * `validationSummary` and `runState` only need to be present.
 */
export function isNukePromptContextSatisfied(context: NukeCapabilityContext | undefined, field: NukePromptContextField): boolean {
    if (!context || typeof context !== 'object') {
        return false;
    }
    let value: unknown;
    try {
        value = context[field];
    } catch {
        return false;
    }
    if (value === undefined || value === null) {
        return false;
    }
    if (typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'string') {
        return value.trim().length > 0;
    }
    if (Array.isArray(value)) {
        return value.length > 0;
    }
    if (typeof value === 'object') {
        const record = value as Record<string, unknown>;
        if (field === 'activeDocument') {
            return typeof record.path === 'string' && record.path.trim().length > 0;
        }
        if (field === 'activeTab') {
            return typeof record.id === 'string' && record.id.trim().length > 0;
        }
        return true;
    }
    return false;
}

/** Validate one prompt action's static contract. */
export function validateNukePromptAction(action: NukePromptAction): string[] {
    const errors: string[] = [];
    if (!action || typeof action !== 'object') {
        return ['action must be an object'];
    }
    if (typeof action.id !== 'string' || !NUKE_PROMPT_ACTION_ID_PATTERN.test(action.id)) {
        errors.push('id must match nuke.<domain>.<action>');
    }
    if (typeof action.title !== 'string' || action.title.trim().length === 0) {
        errors.push('title must be a non-empty string');
    } else if (action.title.length > NUKE_PROMPT_ACTION_MAX_TITLE_LENGTH) {
        errors.push(`title must be at most ${NUKE_PROMPT_ACTION_MAX_TITLE_LENGTH} characters`);
    }
    if (typeof action.displayText !== 'string' || action.displayText.trim().length === 0) {
        errors.push('displayText must be a non-empty string');
    } else if (action.displayText.length > NUKE_PROMPT_ACTION_MAX_DISPLAY_TEXT_LENGTH) {
        errors.push(`displayText must be at most ${NUKE_PROMPT_ACTION_MAX_DISPLAY_TEXT_LENGTH} characters`);
    }
    if (typeof action.prompt === 'string') {
        if (action.prompt.trim().length === 0) {
            errors.push('prompt must be non-empty');
        } else if (action.prompt.length > NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH) {
            errors.push(`prompt must be at most ${NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH} characters`);
        }
    } else if (typeof action.prompt !== 'function') {
        errors.push('prompt must be a string or a context function');
    }
    if (action.description !== undefined) {
        if (typeof action.description !== 'string') {
            errors.push('description must be a string when provided');
        } else if (action.description.length > NUKE_PROMPT_ACTION_MAX_DESCRIPTION_LENGTH) {
            errors.push(`description must be at most ${NUKE_PROMPT_ACTION_MAX_DESCRIPTION_LENGTH} characters`);
        }
    }
    if (action.group !== undefined) {
        if (typeof action.group !== 'string') {
            errors.push('group must be a string when provided');
        } else if (action.group.length > NUKE_PROMPT_ACTION_MAX_GROUP_LENGTH) {
            errors.push(`group must be at most ${NUKE_PROMPT_ACTION_MAX_GROUP_LENGTH} characters`);
        }
    }
    if (action.icon !== undefined) {
        if (typeof action.icon !== 'string' || action.icon.trim().length === 0) {
            errors.push('icon must be a non-empty string when provided');
        } else if (action.icon.length > NUKE_PROMPT_ACTION_MAX_ICON_LENGTH) {
            errors.push(`icon must be at most ${NUKE_PROMPT_ACTION_MAX_ICON_LENGTH} characters`);
        }
    }
    if (action.order !== undefined && (typeof action.order !== 'number' || !Number.isFinite(action.order))) {
        errors.push('order must be a finite number when provided');
    }
    if (action.requiredCapabilities !== undefined) {
        if (!Array.isArray(action.requiredCapabilities)) {
            errors.push('requiredCapabilities must be an array when provided');
        } else if (action.requiredCapabilities.length > NUKE_PROMPT_ACTION_MAX_REQUIRED_CAPABILITIES) {
            errors.push(`requiredCapabilities must have at most ${NUKE_PROMPT_ACTION_MAX_REQUIRED_CAPABILITIES} entries`);
        } else if (
            action.requiredCapabilities.some(
                (capability) => typeof capability !== 'string' || !NUKE_PROMPT_CAPABILITY_ID_PATTERN.test(capability)
            )
        ) {
            errors.push('requiredCapabilities must contain nuke.<domain>.<verbNoun> ids');
        }
    }
    if (action.requiredContext !== undefined) {
        if (!Array.isArray(action.requiredContext)) {
            errors.push('requiredContext must be an array when provided');
        } else if (action.requiredContext.length > NUKE_PROMPT_ACTION_MAX_REQUIRED_CONTEXT) {
            errors.push(`requiredContext must have at most ${NUKE_PROMPT_ACTION_MAX_REQUIRED_CONTEXT} entries`);
        } else if (action.requiredContext.some((field) => !isNukePromptContextField(field))) {
            errors.push('requiredContext must contain NukeCapabilityContext fields');
        }
    }
    if (action.capability !== undefined) {
        if (!action.capability || typeof action.capability !== 'object' || Array.isArray(action.capability)) {
            errors.push('capability must be an object when provided');
        } else if (typeof action.capability.id !== 'string' || !NUKE_PROMPT_CAPABILITY_ID_PATTERN.test(action.capability.id)) {
            errors.push('capability.id must match nuke.<domain>.<verbNoun>');
        }
    }
    if (action.command !== undefined) {
        if (typeof action.command !== 'string' || !NUKE_PROMPT_COMMAND_ID_PATTERN.test(action.command)) {
            errors.push('command must be a Theia command id');
        }
    }
    return errors;
}

/** Runtime check for a bounded {@link NukePromptPrecondition}. */
export function isNukePromptPrecondition(value: unknown): value is NukePromptPrecondition {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const record = value as Record<string, unknown>;
    if (typeof record.message !== 'string' || record.message.trim().length === 0) {
        return false;
    }
    if (record.kind === 'context') {
        return isNukePromptContextField(record.field);
    }
    if (record.kind === 'capability') {
        return (
            typeof record.capability === 'string' &&
            NUKE_PROMPT_CAPABILITY_ID_PATTERN.test(record.capability) &&
            (record.isReady === undefined || typeof record.isReady === 'function')
        );
    }
    return false;
}

/** Compare two strings with deterministic, locale-independent ordering. */
function compareStrings(left: string, right: string): number {
    if (left < right) {
        return -1;
    }
    if (left > right) {
        return 1;
    }
    return 0;
}

/** Stable prompt-action order: group, then order, then title, then id. */
export function compareNukePromptActions(left: NukePromptAction, right: NukePromptAction): number {
    const group = compareStrings(left.group ?? '', right.group ?? '');
    if (group !== 0) {
        return group;
    }
    const leftOrder = left.order ?? Number.NEGATIVE_INFINITY;
    const rightOrder = right.order ?? Number.NEGATIVE_INFINITY;
    if (leftOrder !== rightOrder) {
        return leftOrder < rightOrder ? -1 : 1;
    }
    return compareStrings(left.title, right.title) || compareStrings(left.id, right.id);
}

/**
 * Resolve a declarative prompt against a context snapshot. A throwing context
 * function, a non-string result, or an empty result yields `undefined`. The
 * returned string is clamped to {@link NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH}.
 */
export function resolveNukePromptActionPrompt(action: NukePromptAction, context: NukeCapabilityContext): string | undefined {
    let prompt: unknown;
    if (typeof action.prompt === 'function') {
        try {
            prompt = action.prompt(context);
        } catch {
            return undefined;
        }
    } else {
        prompt = action.prompt;
    }
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
        return undefined;
    }
    return prompt.length > NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH ? prompt.slice(0, NUKE_PROMPT_ACTION_MAX_PROMPT_LENGTH) : prompt;
}

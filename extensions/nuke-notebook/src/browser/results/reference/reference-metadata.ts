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
 * Canonical scientific metadata, source provenance and series validation.
 *
 * All text is trimmed and Unicode NFC-normalized without changing case. The
 * validators accept independently constructed data and return fresh frozen
 * values; they never mutate their inputs, infer equivalence, resolve links or
 * expose local paths.
 */

import type {
    CalculationEvidence,
    CalculationSeries,
    CalculationSource,
    Evidence,
    Grid,
    Issue,
    Meaning,
    Outcome,
    ReferenceSeries,
    ReferenceSource,
    Role,
    Sampling,
    Series,
    Source,
    SpectralDeclaration
} from './reference-types';
import {
    CALCULATION_EVIDENCE_OPTIONS,
    EVIDENCE_OPTIONS,
    REFERENCE_CSV_LIMITS,
    REFERENCE_TEXT_LIMITS,
    SAMPLING_OPTIONS,
    isSamplingCompatibleWithGrid
} from './reference-types';

/** Maximum length of the private source identifier in Unicode code points. */
export const REFERENCE_SOURCE_ID_LIMIT = 128;

const PLACEHOLDER_TEXTS = new Set(['unknown', 'unset', 'n/a', '?', 'tbd']);

function gridSamplingIncompatibilityMessage(sampling: Sampling, gridKind: 'points' | 'bins'): string {
    if (sampling === 'point' && gridKind === 'bins') {
        return 'Sampling rule "point" requires a point grid (x coordinates); bin boundaries are not compatible.';
    }
    if ((sampling === 'bin-integral' || sampling === 'bin-density') && gridKind === 'points') {
        return `Sampling rule "${sampling}" requires bin boundaries (low/high grid); point data is not compatible.`;
    }
    return `Sampling rule "${sampling}" is not compatible with the ${gridKind} grid.`;
}

/** Trim surrounding whitespace and normalize Unicode text to NFC. */
export function normalizeReferenceText(value: string): string {
    return value.trim().normalize('NFC');
}

/** True for blank or explicitly unknown placeholder text, case-insensitively. */
export function isReferencePlaceholder(value: string): boolean {
    return PLACEHOLDER_TEXTS.has(normalizeReferenceText(value).toLowerCase());
}

/** True for finite binary64 values that are exact integers above the safe range. */
export function isUnsafeReferenceNumber(value: number): boolean {
    return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && Math.abs(value) > Number.MAX_SAFE_INTEGER;
}

class IssueCollector {
    readonly issues: Issue[] = [];
    omitted = 0;

    push(issue: Issue): void {
        if (this.issues.length < REFERENCE_CSV_LIMITS.maxIssues) {
            this.issues.push(Object.freeze({ ...issue }));
        } else {
            this.omitted += 1;
        }
    }

    get hasIssues(): boolean {
        return this.issues.length > 0;
    }

    fail<T>(): Outcome<T> {
        return { ok: false, issues: Object.freeze(this.issues.slice()), omitted: this.omitted };
    }
}

function addBoundedIssues(collector: IssueCollector, issues: readonly Issue[], omitted: number): void {
    for (const issue of issues) {
        collector.push(issue);
    }
    collector.omitted += omitted;
}

function codePointLength(value: string): number {
    return Array.from(value).length;
}

function hasForbiddenControlOrDirection(value: string): boolean {
    for (const character of value) {
        const code = character.codePointAt(0);
        if (code === undefined) {
            continue;
        }
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
            return true;
        }
        if (code === 0x061c || code === 0x200e || code === 0x200f) {
            return true;
        }
        if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) {
            return true;
        }
    }
    return false;
}

function isPathLikeLabel(value: string): boolean {
    return value.includes('/') || value.includes('\\') || value.startsWith('~') || /^[A-Za-z]:/.test(value) || /^file:/i.test(value);
}

function normalizeSignedZero(value: number): number {
    return value === 0 ? 0 : value;
}

/**
 * Validate and canonicalize scientific meaning. Required fields reject blank
 * text and placeholders; spectra require explicit particle and score fields.
 */
export function validateReferenceMeaning(meaning: Meaning, role: Role): Outcome<Meaning> {
    const collector = new IssueCollector();
    if (!meaning || typeof meaning !== 'object') {
        collector.push({
            code: 'meaning-invalid',
            role,
            message: 'Declare the scientific meaning for this series.'
        });
        return collector.fail();
    }
    const record = meaning as unknown as Record<string, unknown>;
    const canonical: Record<string, unknown> = {};
    const requiredFields: ReadonlyArray<readonly [string, string, string]> = [
        ['quantity', 'meaning-quantity-required', 'quantity'],
        ['unit', 'meaning-unit-required', 'unit'],
        ['coordinate', 'meaning-coordinate-required', 'coordinate'],
        ['coordinateUnit', 'meaning-coordinate-unit-required', 'coordinate-unit'],
        ['normalization', 'meaning-normalization-required', 'normalization'],
        ['region', 'meaning-region-required', 'region'],
        ['state', 'meaning-state-required', 'state']
    ];
    for (const [field, code, kebab] of requiredFields) {
        const raw = record[field];
        if (typeof raw !== 'string') {
            collector.push({
                code,
                role,
                message: `Declare the ${field} field explicitly; blank text and placeholders such as "unknown" are not accepted.`
            });
            continue;
        }
        const normalized = normalizeReferenceText(raw);
        if (normalized.length === 0) {
            collector.push({
                code,
                role,
                message: `Declare the ${field} field explicitly; blank text and placeholders such as "unknown" are not accepted.`
            });
        } else if (isReferencePlaceholder(normalized)) {
            collector.push({
                code,
                role,
                message: `Replace the ${field} placeholder with an explicit scientific declaration; placeholders such as "unknown", "unset", "n/a", "?" and "tbd" are not accepted.`
            });
        } else if (hasForbiddenControlOrDirection(normalized)) {
            collector.push({
                code: `meaning-${kebab}-invalid`,
                role,
                message: `Remove control characters or direction overrides from the ${field} field.`
            });
        } else {
            canonical[field] = normalized;
        }
    }

    const rawSampling = record['sampling'];
    const sampling = typeof rawSampling === 'string' ? normalizeReferenceText(rawSampling) : '';
    if (!(SAMPLING_OPTIONS as readonly string[]).includes(sampling)) {
        collector.push({
            code: 'meaning-sampling-invalid',
            role,
            message: 'Declare a sampling rule using one of: point, cell-average, bin-integral or bin-density.'
        });
    } else {
        canonical['sampling'] = sampling;
    }

    const rawSpectral = record['spectral'];
    let spectral: SpectralDeclaration | undefined;
    if (typeof rawSpectral !== 'string') {
        collector.push({
            code: 'meaning-spectral-required',
            role,
            message: 'Declare explicitly whether the data are spectral or non-spectral using "spectral" or "non-spectral".'
        });
    } else {
        const normalizedSpectral = normalizeReferenceText(rawSpectral);
        if (normalizedSpectral.length === 0) {
            collector.push({
                code: 'meaning-spectral-required',
                role,
                message: 'Declare explicitly whether the data are spectral or non-spectral using "spectral" or "non-spectral".'
            });
        } else if (hasForbiddenControlOrDirection(normalizedSpectral)) {
            collector.push({
                code: 'meaning-spectral-invalid',
                role,
                message:
                    'Remove control characters or direction overrides from the spectral declaration; choose "spectral" or "non-spectral".'
            });
        } else if (normalizedSpectral !== 'spectral' && normalizedSpectral !== 'non-spectral') {
            collector.push({
                code: 'meaning-spectral-invalid',
                role,
                message:
                    'Choose an explicit spectral declaration of "spectral" or "non-spectral"; placeholders and other values are not accepted.'
            });
        } else {
            spectral = normalizedSpectral;
            canonical['spectral'] = normalizedSpectral;
        }
    }

    const isSpectral = spectral === 'spectral';
    const optionalRequiredFields: ReadonlyArray<readonly [string, string, string]> = [
        ['particle', 'meaning-particle-required', 'meaning-particle-invalid'],
        ['score', 'meaning-score-required', 'meaning-score-invalid']
    ];
    for (const [field, requiredCode, invalidCode] of optionalRequiredFields) {
        const raw = record[field];
        if (raw !== undefined && raw !== null && typeof raw !== 'string') {
            collector.push({
                code: invalidCode,
                role,
                message: `The optional ${field} declaration must be text.`
            });
            continue;
        }
        const normalized = typeof raw === 'string' ? normalizeReferenceText(raw) : '';
        if (normalized.length === 0) {
            if (isSpectral) {
                collector.push({
                    code: requiredCode,
                    role,
                    message:
                        field === 'particle'
                            ? 'Spectral data requires an explicit particle (for example neutron or photon); blank or placeholder values are not accepted.'
                            : 'Spectral data requires an explicit score (for example flux, current or heating); blank or placeholder values are not accepted.'
                });
            }
            continue;
        }
        if (hasForbiddenControlOrDirection(normalized)) {
            collector.push({
                code: invalidCode,
                role,
                message: `Remove control characters or direction overrides from the ${field} declaration.`
            });
            continue;
        }
        if (isReferencePlaceholder(normalized)) {
            if (isSpectral) {
                collector.push({
                    code: requiredCode,
                    role,
                    message: `Spectral data requires an explicit ${field}; placeholders such as "unknown" are not accepted.`
                });
            } else {
                collector.push({
                    code: invalidCode,
                    role,
                    message: `Replace the ${field} placeholder with an explicit declaration, or leave it blank for non-spectral data.`
                });
            }
            continue;
        }
        canonical[field] = normalized;
    }

    const rawUncertainty = record['uncertaintyMeaning'];
    if (rawUncertainty !== undefined && rawUncertainty !== null) {
        if (typeof rawUncertainty !== 'string') {
            collector.push({
                code: 'meaning-uncertainty-meaning-invalid',
                role,
                message: 'The uncertainty meaning declaration must be text.'
            });
        } else {
            const normalized = normalizeReferenceText(rawUncertainty);
            if (normalized.length > 0) {
                if (normalized !== 'absolute-standard') {
                    const controlSuffix = hasForbiddenControlOrDirection(normalized)
                        ? ' Remove control characters or direction overrides.'
                        : '';
                    collector.push({
                        code: 'meaning-uncertainty-meaning-invalid',
                        role,
                        message:
                            'Only absolute standard uncertainty in y units is supported; relative, percent, interval or prose descriptions require correction outside the tool. Set uncertaintyMeaning to "absolute-standard".' +
                            controlSuffix
                    });
                } else {
                    canonical['uncertaintyMeaning'] = 'absolute-standard';
                }
            }
        }
    }

    if (collector.hasIssues) {
        return collector.fail();
    }
    return { ok: true, value: Object.freeze(canonical as unknown as Meaning) };
}

/**
 * Validate source provenance and role correlation. Local paths are never
 * accepted in labels, and CSV sources require a lowercase SHA-256 digest.
 */
export function validateReferenceSource(source: Source, role: Role): Outcome<Source> {
    const collector = new IssueCollector();
    if (!source || typeof source !== 'object') {
        collector.push({
            code: 'source-invalid',
            role,
            message: 'A source description is required.'
        });
        return collector.fail();
    }
    const record = source as unknown as Record<string, unknown>;
    const rawKind = record['kind'];
    const kind = rawKind === 'csv' || rawKind === 'pin' || rawKind === 'output' ? rawKind : undefined;
    if (role === 'reference') {
        if (kind !== 'csv') {
            collector.push({
                code: 'source-kind-invalid',
                role,
                message: 'Reference sources must be local CSV files.'
            });
        }
    } else if (kind !== 'csv' && kind !== 'pin' && kind !== 'output') {
        collector.push({
            code: 'source-kind-invalid',
            role,
            message: 'Calculation sources must be a CSV file, a frozen pin or a notebook output.'
        });
    }

    const rawEvidence = record['evidence'];
    if (role === 'reference') {
        if (typeof rawEvidence !== 'string' || !(EVIDENCE_OPTIONS as readonly string[]).includes(rawEvidence)) {
            collector.push({
                code: 'source-evidence-invalid',
                role,
                message:
                    'Choose a supported reference evidence class: experiment, analytical, regression, published-calculation or synthetic; simulation is not a reference evidence class.'
            });
        }
    } else if (typeof rawEvidence !== 'string' || !(CALCULATION_EVIDENCE_OPTIONS as readonly string[]).includes(rawEvidence)) {
        collector.push({
            code: 'source-evidence-invalid',
            role,
            message: 'Choose a supported calculation evidence class: simulation, published-calculation or synthetic.'
        });
    }

    let canonicalId = '';
    const rawId = record['id'];
    if (typeof rawId !== 'string') {
        collector.push({
            code: 'source-id-required',
            role,
            message: 'Provide a non-empty source identifier.'
        });
    } else {
        canonicalId = normalizeReferenceText(rawId);
        if (canonicalId.length === 0) {
            collector.push({
                code: 'source-id-required',
                role,
                message: 'Provide a non-empty source identifier.'
            });
        } else {
            if (codePointLength(canonicalId) > REFERENCE_SOURCE_ID_LIMIT) {
                collector.push({
                    code: 'source-id-too-long',
                    role,
                    message: `The source identifier must be at most ${REFERENCE_SOURCE_ID_LIMIT} characters.`
                });
            }
            if (hasForbiddenControlOrDirection(canonicalId)) {
                collector.push({
                    code: 'source-id-control',
                    role,
                    message: 'The source identifier contains control or bidirectional override characters.'
                });
            }
        }
    }

    let canonicalLabel = '';
    const rawLabel = record['label'];
    if (typeof rawLabel !== 'string') {
        collector.push({
            code: 'source-label-required',
            role,
            message: 'Provide a display label for the source.'
        });
    } else {
        canonicalLabel = normalizeReferenceText(rawLabel);
        if (canonicalLabel.length === 0) {
            collector.push({
                code: 'source-label-required',
                role,
                message: 'Provide a display label for the source.'
            });
        } else if (isReferencePlaceholder(canonicalLabel)) {
            collector.push({
                code: 'source-label-placeholder',
                role,
                message:
                    'Replace the source label placeholder with a descriptive display label; placeholders such as "unknown", "unset", "n/a", "?", and "tbd" are not accepted.'
            });
        } else {
            if (codePointLength(canonicalLabel) > REFERENCE_TEXT_LIMITS.maxLabel) {
                collector.push({
                    code: 'source-label-too-long',
                    role,
                    message: `The source label must be at most ${REFERENCE_TEXT_LIMITS.maxLabel} characters.`
                });
            }
            if (hasForbiddenControlOrDirection(canonicalLabel)) {
                collector.push({
                    code: 'source-label-control',
                    role,
                    message: 'The source label contains control or bidirectional override characters.'
                });
            }
            if (isPathLikeLabel(canonicalLabel)) {
                collector.push({
                    code: 'source-label-path',
                    role,
                    message:
                        'Choose a display label without path separators, drive prefixes, file URIs or a leading "~"; local paths are never shown.'
                });
            }
        }
    }

    const readOptionalText = (field: 'citation' | 'note', maxLength: number): string | undefined => {
        const raw = record[field];
        if (raw === undefined) {
            return undefined;
        }
        if (typeof raw !== 'string') {
            collector.push({
                code: `source-${field}-invalid`,
                role,
                message: `The source ${field} must be text.`
            });
            return undefined;
        }
        const normalized = normalizeReferenceText(raw);
        if (normalized.length === 0) {
            return undefined;
        }
        if (codePointLength(normalized) > maxLength) {
            collector.push({
                code: `source-${field}-too-long`,
                role,
                message: `The source ${field} must be at most ${maxLength} characters.`
            });
        }
        if (hasForbiddenControlOrDirection(normalized)) {
            collector.push({
                code: `source-${field}-control`,
                role,
                message: `The source ${field} contains control or bidirectional override characters.`
            });
        }
        return normalized;
    };
    const citation = readOptionalText('citation', REFERENCE_TEXT_LIMITS.maxCitation);
    const note = readOptionalText('note', REFERENCE_TEXT_LIMITS.maxNote);
    if (rawEvidence === 'experiment' || rawEvidence === 'published-calculation') {
        if (!citation) {
            collector.push({
                code: 'source-citation-required',
                role,
                message:
                    'Experiment and published-calculation sources require a citation with attribution and a version or table locator (plain text; DOI may be written as plain text).'
            });
        } else if (isReferencePlaceholder(citation)) {
            collector.push({
                code: 'source-citation-placeholder',
                role,
                message:
                    'Replace the citation placeholder with attribution and a version or table locator (plain text; DOI may be written as plain text).'
            });
        }
    }

    let canonicalDigest: string | undefined;
    let canonicalRun: string | undefined;
    if (kind === 'csv') {
        const rawDigest = record['digest'];
        if (typeof rawDigest !== 'string' || !/^[0-9a-f]{64}$/.test(rawDigest)) {
            collector.push({
                code: 'source-digest-invalid',
                role,
                message: 'CSV sources require a lowercase 64-character SHA-256 digest; select the file again so its digest can be verified.'
            });
        } else {
            canonicalDigest = rawDigest;
        }
    } else if (kind === 'pin' || kind === 'output') {
        const rawRun = record['run'];
        if (typeof rawRun !== 'string') {
            collector.push({
                code: 'source-run-required',
                role,
                message: 'Pin and output sources require the captured run context.'
            });
        } else {
            canonicalRun = normalizeReferenceText(rawRun);
            if (canonicalRun.length === 0) {
                collector.push({
                    code: 'source-run-required',
                    role,
                    message: 'Pin and output sources require the captured run context.'
                });
            } else if (isReferencePlaceholder(canonicalRun)) {
                collector.push({
                    code: 'source-run-placeholder',
                    role,
                    message: 'Replace the run context placeholder with the captured run label.'
                });
            } else if (hasForbiddenControlOrDirection(canonicalRun)) {
                collector.push({
                    code: 'source-run-control',
                    role,
                    message: 'The run context contains control or bidirectional override characters.'
                });
            }
        }
    }

    if (collector.hasIssues) {
        return collector.fail();
    }
    if (role === 'reference') {
        const value: ReferenceSource = Object.freeze({
            id: canonicalId,
            kind: 'csv',
            label: canonicalLabel,
            digest: canonicalDigest ?? '',
            evidence: rawEvidence as Evidence,
            ...(citation ? { citation } : {}),
            ...(note ? { note } : {})
        });
        return { ok: true, value };
    }
    if (kind === 'csv') {
        const value: CalculationSource = Object.freeze({
            id: canonicalId,
            kind: 'csv',
            label: canonicalLabel,
            digest: canonicalDigest ?? '',
            evidence: rawEvidence as CalculationEvidence,
            ...(citation ? { citation } : {}),
            ...(note ? { note } : {})
        });
        return { ok: true, value };
    }
    if (kind === 'pin') {
        const value: CalculationSource = Object.freeze({
            id: canonicalId,
            kind: 'pin',
            label: canonicalLabel,
            run: canonicalRun ?? '',
            evidence: rawEvidence as CalculationEvidence,
            ...(citation ? { citation } : {}),
            ...(note ? { note } : {})
        });
        return { ok: true, value };
    }
    const value: CalculationSource = Object.freeze({
        id: canonicalId,
        kind: 'output',
        label: canonicalLabel,
        run: canonicalRun ?? '',
        evidence: rawEvidence as CalculationEvidence,
        ...(citation ? { citation } : {}),
        ...(note ? { note } : {})
    });
    return { ok: true, value };
}

/**
 * Revalidate a series from any adapter and return a fresh canonical frozen
 * copy with signed zeros normalized to +0. No sorting, interpolation,
 * conversion or truncation is performed.
 */
export function validateReferenceSeries(series: Series): Outcome<Series> {
    const collector = new IssueCollector();
    if (!series || typeof series !== 'object') {
        collector.push({
            code: 'series-invalid',
            message: 'A series description is required.'
        });
        return collector.fail();
    }
    const record = series as unknown as Record<string, unknown>;
    const rawRole = record['role'];
    if (rawRole !== 'reference' && rawRole !== 'calculation') {
        collector.push({
            code: 'series-role-invalid',
            message: 'A series role must be "reference" or "calculation".'
        });
        return collector.fail();
    }
    const role: Role = rawRole;

    const sourceOutcome = validateReferenceSource(record['source'] as Source, role);
    const meaningOutcome = validateReferenceMeaning(record['meaning'] as Meaning, role);
    if (!sourceOutcome.ok) {
        addBoundedIssues(collector, sourceOutcome.issues, sourceOutcome.omitted);
    }
    if (!meaningOutcome.ok) {
        addBoundedIssues(collector, meaningOutcome.issues, meaningOutcome.omitted);
    }
    if (!sourceOutcome.ok || !meaningOutcome.ok) {
        return collector.fail();
    }
    const canonicalSource = sourceOutcome.value;
    const canonicalMeaning = meaningOutcome.value;

    const gridRecord = record['grid'];
    if (!gridRecord || typeof gridRecord !== 'object') {
        collector.push({
            code: 'grid-shape-invalid',
            role,
            message: 'The series grid is missing.'
        });
        return collector.fail();
    }
    const gridFields = gridRecord as Record<string, unknown>;
    const gridKind = gridFields['kind'];
    if (gridKind !== 'points' && gridKind !== 'bins') {
        collector.push({
            code: 'grid-kind-invalid',
            role,
            message: 'The series grid must be either points or bins.'
        });
        return collector.fail();
    }
    if (!isSamplingCompatibleWithGrid(canonicalMeaning.sampling, gridKind)) {
        collector.push({
            code: 'grid-sampling-incompatible',
            role,
            message: gridSamplingIncompatibilityMessage(canonicalMeaning.sampling, gridKind)
        });
    }
    const rawValues = record['values'];
    if (!Array.isArray(rawValues)) {
        collector.push({
            code: 'series-values-invalid',
            role,
            message: 'Series values must be a numeric array.'
        });
        return collector.fail();
    }
    const valuesRaw = rawValues as readonly unknown[];
    const valuesLength = valuesRaw.length;
    let xRaw: readonly unknown[] | undefined;
    let lowRaw: readonly unknown[] | undefined;
    let highRaw: readonly unknown[] | undefined;
    let gridLength = 0;
    if (gridKind === 'points') {
        const rawX = gridFields['x'];
        if (!Array.isArray(rawX)) {
            collector.push({
                code: 'grid-shape-invalid',
                role,
                message: 'A point grid requires an array of x coordinates.'
            });
            return collector.fail();
        }
        xRaw = rawX as readonly unknown[];
        gridLength = xRaw.length;
        if (gridLength === 0) {
            collector.push({
                code: 'grid-empty',
                role,
                message: 'The series grid must contain at least one row.'
            });
        }
    } else {
        const rawLow = gridFields['low'];
        const rawHigh = gridFields['high'];
        if (!Array.isArray(rawLow) || !Array.isArray(rawHigh)) {
            collector.push({
                code: 'grid-shape-invalid',
                role,
                message: 'A bin grid requires low and high bound arrays.'
            });
            return collector.fail();
        }
        lowRaw = rawLow as readonly unknown[];
        highRaw = rawHigh as readonly unknown[];
        if (lowRaw.length !== highRaw.length) {
            collector.push({
                code: 'grid-bins-length-mismatch',
                role,
                message: 'Bin lower and upper bound arrays must have the same length.'
            });
        }
        gridLength = lowRaw.length;
        if (gridLength === 0 || highRaw.length === 0) {
            collector.push({
                code: 'grid-empty',
                role,
                message: 'The series grid must contain at least one row.'
            });
        }
    }
    if (gridLength > REFERENCE_CSV_LIMITS.maxRecords) {
        collector.push({
            code: 'series-too-many-rows',
            role,
            message: `A series for comparison can contain at most ${REFERENCE_CSV_LIMITS.maxRecords} rows; shorten the source before comparing.`
        });
    }
    if (gridLength !== valuesLength && !(gridLength === 0 && valuesLength === 0)) {
        collector.push({
            code: 'series-values-length',
            role,
            message: `The series has ${valuesLength} value${valuesLength === 1 ? '' : 's'} for ${gridLength} grid row${
                gridLength === 1 ? '' : 's'
            }; one value per row is required with no truncation.`
        });
    }

    const rawUncertainty = record['absoluteStandardUncertainty'];
    let uncertaintyRaw: readonly unknown[] | undefined;
    if (rawUncertainty !== undefined) {
        if (!Array.isArray(rawUncertainty)) {
            collector.push({
                code: 'uncertainty-invalid',
                role,
                message: 'Uncertainty values must be an array with one finite nonnegative value per row.'
            });
        } else {
            uncertaintyRaw = rawUncertainty as readonly unknown[];
            if (uncertaintyRaw.length !== valuesLength) {
                collector.push({
                    code: 'uncertainty-length',
                    role,
                    message: `The series has ${uncertaintyRaw.length} uncertainty value${
                        uncertaintyRaw.length === 1 ? '' : 's'
                    } for ${valuesLength} rows; supply one value per row or omit the uncertainty column.`
                });
            }
        }
    }

    if (collector.hasIssues) {
        return collector.fail();
    }

    if (uncertaintyRaw !== undefined && canonicalMeaning.uncertaintyMeaning !== 'absolute-standard') {
        collector.push({
            code: 'uncertainty-meaning-required',
            role,
            message:
                'Require an explicit declaration of meaning for supplied uncertainty values: set uncertaintyMeaning to "absolute-standard" (absolute standard uncertainty in y units); relative, percent, interval or prose descriptions are not supported.'
        });
    }

    const normalizedValues: number[] = new Array(valuesLength);
    for (let index = 0; index < valuesLength; index++) {
        const raw = valuesRaw[index];
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
            collector.push({
                code: 'series-value-nonfinite',
                role,
                row: index + 1,
                message: `Row ${index + 1}: series values must be finite numbers; non-finite values are not accepted.`
            });
            normalizedValues[index] = 0;
            continue;
        }
        normalizedValues[index] = normalizeSignedZero(raw);
    }

    let normalizedX: number[] | undefined;
    let normalizedLow: number[] | undefined;
    let normalizedHigh: number[] | undefined;
    if (gridKind === 'points' && xRaw) {
        normalizedX = new Array(gridLength);
        let pointsValid = true;
        for (let index = 0; index < gridLength; index++) {
            const raw = xRaw[index];
            if (typeof raw !== 'number' || !Number.isFinite(raw)) {
                collector.push({
                    code: 'grid-point-nonfinite',
                    role,
                    row: index + 1,
                    message: `Row ${index + 1}: x coordinates must be finite numbers; non-finite endpoints are not accepted.`
                });
                normalizedX[index] = 0;
                pointsValid = false;
                continue;
            }
            normalizedX[index] = normalizeSignedZero(raw);
        }
        if (pointsValid) {
            for (let index = 1; index < gridLength; index++) {
                if (!(normalizedX[index] > normalizedX[index - 1])) {
                    collector.push({
                        code: 'grid-not-increasing',
                        role,
                        row: index + 1,
                        message: `Row ${index + 1}: x coordinates must be strictly increasing; duplicate or reversed coordinates are not accepted.`
                    });
                }
            }
        }
    } else if (gridKind === 'bins' && lowRaw && highRaw) {
        normalizedLow = new Array(gridLength);
        normalizedHigh = new Array(gridLength);
        const boundsValid: boolean[] = new Array(gridLength).fill(true);
        for (let index = 0; index < gridLength; index++) {
            const rawLow = lowRaw[index];
            if (typeof rawLow !== 'number' || !Number.isFinite(rawLow)) {
                collector.push({
                    code: 'grid-bound-nonfinite',
                    role,
                    row: index + 1,
                    message: `Row ${index + 1}: bin bounds must be finite numbers; non-finite endpoints are not accepted.`
                });
                normalizedLow[index] = 0;
                boundsValid[index] = false;
            } else {
                normalizedLow[index] = normalizeSignedZero(rawLow);
            }
            const rawHigh = highRaw[index];
            if (typeof rawHigh !== 'number' || !Number.isFinite(rawHigh)) {
                collector.push({
                    code: 'grid-bound-nonfinite',
                    role,
                    row: index + 1,
                    message: `Row ${index + 1}: bin bounds must be finite numbers; non-finite endpoints are not accepted.`
                });
                normalizedHigh[index] = 0;
                boundsValid[index] = false;
            } else {
                normalizedHigh[index] = normalizeSignedZero(rawHigh);
            }
        }
        for (let index = 0; index < gridLength; index++) {
            if (!boundsValid[index]) {
                continue;
            }
            if (!(normalizedHigh[index] > normalizedLow[index])) {
                collector.push({
                    code: 'grid-bin-width',
                    role,
                    row: index + 1,
                    message: `Row ${index + 1}: each bin requires positive width with an upper bound greater than its lower bound.`
                });
            }
            if (index > 0 && boundsValid[index - 1]) {
                if (!(normalizedLow[index] > normalizedLow[index - 1])) {
                    collector.push({
                        code: 'grid-bins-not-ascending',
                        role,
                        row: index + 1,
                        message: `Row ${index + 1}: bins must be in ascending order; overlapping or reversed bin ranges are not accepted.`
                    });
                } else if (normalizedLow[index] !== normalizedHigh[index - 1]) {
                    collector.push({
                        code: 'grid-bins-not-contiguous',
                        role,
                        row: index + 1,
                        message: `Row ${index + 1}: bins must be exactly contiguous with each lower bound equal to the previous upper bound; gaps, overlaps and rebinning are not accepted.`
                    });
                }
            }
        }
    }

    let normalizedUncertainty: number[] | undefined;
    if (uncertaintyRaw !== undefined) {
        normalizedUncertainty = new Array(uncertaintyRaw.length);
        for (let index = 0; index < uncertaintyRaw.length; index++) {
            const raw = uncertaintyRaw[index];
            if (typeof raw !== 'number' || !Number.isFinite(raw)) {
                collector.push({
                    code: 'uncertainty-nonfinite',
                    role,
                    row: index + 1,
                    message: `Row ${index + 1}: absolute standard uncertainty must be a finite number.`
                });
                normalizedUncertainty[index] = 0;
                continue;
            }
            if (raw < 0) {
                collector.push({
                    code: 'uncertainty-negative',
                    role,
                    row: index + 1,
                    message: `Row ${index + 1}: absolute standard uncertainty cannot be negative; supply nonnegative values in y units.`
                });
                normalizedUncertainty[index] = 0;
                continue;
            }
            normalizedUncertainty[index] = normalizeSignedZero(raw);
        }
    }

    if (normalizedUncertainty) {
        for (let index = 0; index < normalizedUncertainty.length; index++) {
            const value = normalizedValues[index];
            const uncertainty = normalizedUncertainty[index];
            if (!Number.isFinite(value + uncertainty) || !Number.isFinite(value - uncertainty)) {
                collector.push({
                    code: 'uncertainty-endpoint-nonfinite',
                    role,
                    row: index + 1,
                    message: `Row ${index + 1}: value plus or minus uncertainty exceeds the finite binary64 range; correct or rescale the values or uncertainty.`
                });
            }
        }
    }

    if (collector.hasIssues) {
        return collector.fail();
    }

    const grid: Grid =
        gridKind === 'points'
            ? Object.freeze({ kind: 'points' as const, x: Object.freeze(normalizedX ?? []) })
            : Object.freeze({
                  kind: 'bins' as const,
                  low: Object.freeze(normalizedLow ?? []),
                  high: Object.freeze(normalizedHigh ?? [])
              });
    const values = Object.freeze(normalizedValues);
    const base = {
        meaning: canonicalMeaning,
        grid,
        values,
        ...(normalizedUncertainty ? { absoluteStandardUncertainty: Object.freeze(normalizedUncertainty) } : {})
    };
    if (role === 'reference') {
        const value: ReferenceSeries = Object.freeze({
            ...base,
            role: 'reference',
            source: canonicalSource as ReferenceSource
        });
        return { ok: true, value };
    }
    const value: CalculationSeries = Object.freeze({
        ...base,
        role: 'calculation',
        source: canonicalSource as CalculationSource
    });
    return { ok: true, value };
}

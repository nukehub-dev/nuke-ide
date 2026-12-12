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

import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    OPENFOAM_LOG_EXCERPT_LINES,
    OPENFOAM_LOG_LINE_LIMIT,
    clipLogLine,
    extractLogExcerpt,
    findFatalErrorLine,
    findLogLine,
    logLines,
    runLogEvidence
} from './openfoam-log-evidence';

const FIXTURES = path.resolve(__dirname, '../../../tests/fixtures/review');

function fixture(name: string): string {
    return fs.readFileSync(path.join(FIXTURES, name), 'utf8');
}

function lineOf(text: string, needle: string): number {
    const line = logLines(text).findIndex((entry) => entry.includes(needle));
    return line < 0 ? -1 : line + 1;
}

describe('bounded OpenFOAM log evidence', () => {
    it('keeps a clean channel log free of evidence', () => {
        expect(runLogEvidence(fixture('good-channel.log'))).toBeUndefined();
    });

    it('finds a fatal dictionary failure at its keyword line', () => {
        const log = fixture('fatal-dictionary-error.log');
        const evidence = runLogEvidence(log);
        expect(evidence?.kind).toBe('undefined-keyword');
        expect(evidence?.code).toBe('openfoam.log-undefined-keyword');
        expect(evidence?.message).toContain('nu');
        expect(evidence?.line).toBe(lineOf(log, 'keyword nu is undefined'));
        expect(findFatalErrorLine(log)).toBe(lineOf(log, 'FOAM FATAL IO ERROR'));
        expect(evidence?.excerpt.length).toBeLessThanOrEqual(OPENFOAM_LOG_EXCERPT_LINES);
        expect(evidence?.detail).toContain('keyword nu is undefined in dictionary');
        expect(evidence?.detail).toContain('FOAM exiting');
    });

    it('recognizes a checkMesh failure with its quality context', () => {
        const log = fixture('checkmesh-failure.log');
        const evidence = runLogEvidence(log);
        expect(evidence?.kind).toBe('checkmesh');
        expect(evidence?.code).toBe('openfoam.log-checkmesh-failed');
        expect(evidence?.line).toBe(lineOf(log, 'Failed 1 mesh checks.'));
        expect(evidence?.detail).toContain('High non-orthogonality cells found');
        expect(evidence?.excerpt.length).toBeLessThanOrEqual(OPENFOAM_LOG_EXCERPT_LINES);
    });

    it('reads a truncated log with solver rank prefixes without throwing', () => {
        const log = fixture('truncated.log');
        const evidence = runLogEvidence(log);
        expect(evidence?.kind).toBe('missing-file');
        expect(evidence?.code).toBe('openfoam.log-missing-file');
        expect(evidence?.message).toContain('Cannot find file');
        expect(evidence?.line).toBe(lineOf(log, 'Cannot find file'));
        expect(evidence?.detail).toContain('constant/polyMesh/faces');
        expect(evidence?.excerpt.every((line) => !line.startsWith('[0]'))).toBe(true);
        expect(evidence?.excerpt.length).toBeLessThanOrEqual(OPENFOAM_LOG_EXCERPT_LINES);
    });

    it('normalizes CRLF logs and repeated global regex searches', () => {
        const log = fixture('fatal-dictionary-error.log').replace(/\n/g, '\r\n');
        expect(runLogEvidence(log)?.line).toBe(lineOf(log, 'keyword nu is undefined'));
        const pattern = /Time =/g;
        const first = findLogLine(fixture('good-channel.log'), pattern);
        expect(first).toBe(30);
        expect(findLogLine(fixture('good-channel.log'), pattern)).toBe(first);
    });

    it('returns empty evidence for missing logs and clamps excerpts at the end', () => {
        expect(runLogEvidence(undefined)).toBeUndefined();
        expect(runLogEvidence('')).toBeUndefined();
        expect(extractLogExcerpt(undefined, 3)).toEqual([]);
        expect(extractLogExcerpt('', 3)).toEqual([]);
        const log = 'one\ntwo\nthree';
        expect(extractLogExcerpt(log, 99)).toEqual(['one', 'two', 'three']);
        expect(extractLogExcerpt(log, 1)).toEqual(['one', 'two', 'three']);
    });

    it('clips one long excerpt line to the bounded length', () => {
        const long = 'x'.repeat(OPENFOAM_LOG_LINE_LIMIT * 2);
        expect(clipLogLine(long).length).toBeLessThanOrEqual(OPENFOAM_LOG_LINE_LIMIT);
        const excerpt = extractLogExcerpt(`prefix\n${long}\nsuffix`, 2);
        expect(excerpt[1].length).toBeLessThanOrEqual(OPENFOAM_LOG_LINE_LIMIT);
    });

    it('recognizes missing boundary fields and boundary definitions', () => {
        expect(runLogEvidence('--> FOAM FATAL ERROR:\nboundary field inletVelocity not found in object U')?.kind).toBe(
            'missing-boundary-field'
        );
        expect(runLogEvidence('boundary definition outlet not found in constant/polyMesh/boundary')?.kind).toBe(
            'missing-boundary-definition'
        );
    });

    it('reads a fatal message split over continuation lines', () => {
        const log = 'Time = 0.1\n[1] --> FOAM FATAL ERROR:\n[1] Unable to open the time directory\n[1] FOAM exiting\n';
        const evidence = runLogEvidence(log);
        expect(evidence?.kind).toBe('fatal');
        expect(evidence?.message).toContain('Unable to open the time directory');
        expect(evidence?.line).toBe(2);
    });
});

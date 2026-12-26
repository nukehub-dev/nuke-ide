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
// POSSIBILITY OF SUCH DAMAGE. SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import { NUKE_NOTEBOOK_METADATA_NAMESPACE, stripOptionalNukeMetadata, type NotebookDocument } from './notebook-file-contract';
import {
    NUKE_NOTEBOOK_PARAMETERS_SCHEMA_VERSION,
    NUKE_NOTEBOOK_PARAMETERS_VERSION,
    computeParameterSourceVersion,
    createDeclaredParameterSet,
    formatParameterLiteral,
    highestReachableParameterValue,
    injectOptionalParameters,
    isFloatParameterLiteral,
    isParameterValueOnStep,
    parseDeclaredParameterMetadata,
    parseParameterAssignment,
    parseParameterValueAssignment,
    prepareParameterEdit,
    resolveDeclaredParameters,
    type ParameterCellLike
} from './notebook-parameters';

const PARAMETER_SOURCE = '# Maximum shield thickness\nmax_thickness = 20  # cm\n';

function documentWithParameter(metadata: Record<string, unknown> = {}, source = PARAMETER_SOURCE): NotebookDocument {
    const setResult = createDeclaredParameterSet(
        {
            cells: [
                {
                    cell_type: 'markdown',
                    id: 'title',
                    source: ['# Parameterized shielding study\n'],
                    metadata: {}
                },
                {
                    cell_type: 'code',
                    id: 'parameter-cell',
                    source: source.split(/(?<=\n)/),
                    metadata: { custom: true },
                    outputs: [],
                    execution_count: null
                }
            ],
            metadata: { custom_root: { keep: true } },
            nbformat: 4,
            nbformat_minor: 5
        },
        'gamma-shielding-parameterized',
        '1',
        [{ cellId: 'parameter-cell', name: 'max_thickness', label: 'Max thickness', unit: 'cm', min: 5, max: 50, step: 1 }]
    );
    if (!setResult.ok) {
        throw new Error(setResult.issue.message);
    }
    const base: NotebookDocument = {
        cells: [
            { cell_type: 'markdown', id: 'title', source: ['# Parameterized shielding study\n'], metadata: {} },
            {
                cell_type: 'code',
                id: 'parameter-cell',
                source: source.split(/(?<=\n)/),
                metadata: { custom: true },
                outputs: [],
                execution_count: null
            }
        ],
        metadata: { kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3' }, ...metadata },
        nbformat: 4,
        nbformat_minor: 5
    };
    return injectOptionalParameters(base, setResult.set);
}

function documentWithFloatParameter(source = 'ratio = 1.0\n'): NotebookDocument {
    const base: NotebookDocument = {
        cells: [
            {
                cell_type: 'code',
                id: 'float-parameter-cell',
                source: source.split(/(?<=\n)/),
                metadata: {},
                outputs: [],
                execution_count: null
            }
        ],
        metadata: { kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3' } },
        nbformat: 4,
        nbformat_minor: 5
    };
    const setResult = createDeclaredParameterSet(base, 'float-parameterized', '1', [
        { cellId: 'float-parameter-cell', name: 'ratio', label: 'Ratio', unit: 'x', min: 0, max: 10, step: 0.5 }
    ]);
    if (!setResult.ok) {
        throw new Error(setResult.issue.message);
    }
    return injectOptionalParameters(base, setResult.set);
}

function liveCells(document: NotebookDocument) {
    return document.cells.map((cell, index) => ({
        handle: index + 10,
        id: cell.id,
        source:
            cell.cell_type === 'code'
                ? (cell.source as string[]).join('')
                : Array.isArray(cell.source)
                  ? cell.source.join('')
                  : cell.source,
        metadata: cell.metadata,
        cellType: cell.cell_type,
        ...(cell.cell_type === 'code' ? { cellKind: 2, language: 'python' } : {})
    }));
}

describe('declared numeric parameter parsing', () => {
    it('parses one simple numeric assignment and digests the template independently of the literal', () => {
        const parsed = parseParameterAssignment(PARAMETER_SOURCE);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) {
            return;
        }
        expect(parsed.assignment).toMatchObject({ name: 'max_thickness', literal: '20', value: 20 });
        expect(PARAMETER_SOURCE.slice(parsed.assignment.literalStart, parsed.assignment.literalEnd)).toBe('20');
        const changed = parseParameterAssignment('# Maximum shield thickness\nmax_thickness = 37.5  # cm\n');
        expect(changed.ok).toBe(true);
        if (!changed.ok) {
            return;
        }
        expect(changed.assignment.value).toBe(37.5);
        expect(changed.assignment.sourceVersion).toBe(parsed.assignment.sourceVersion);
        expect(computeParameterSourceVersion(PARAMETER_SOURCE)).toBe(parsed.assignment.sourceVersion);
        const crlfEquivalent = parseParameterAssignment('# Maximum shield thickness\r\nmax_thickness = 20  # cm\r\n');
        expect(crlfEquivalent.ok && crlfEquivalent.assignment.sourceVersion).toBe(parsed.assignment.sourceVersion);
        expect(computeParameterSourceVersion('x = 1 + 2')).toBeUndefined();

        const crlf = 'limit = -2.5e-2\r\n# trailing comment\r\n';
        const parsedCrlf = parseParameterAssignment(crlf);
        expect(parsedCrlf.ok).toBe(true);
        if (parsedCrlf.ok) {
            expect(parsedCrlf.assignment.value).toBeCloseTo(-0.025, 12);
            expect(crlf.slice(parsedCrlf.assignment.literalStart, parsedCrlf.assignment.literalEnd)).toBe('-2.5e-2');
        }
    });

    it('rejects ambiguous, nonliteral, malformed and unsupported assignments', () => {
        const rejected = [
            'x = 1 + 2',
            'x = foo()',
            'value = some_name',
            'x = 01',
            'x = 1_000',
            'x: float = 2',
            'x = 2; y = 3',
            'x, y = 2, 3',
            'obj.attr = 2',
            'x = "20"',
            'x = 1\ny = 2',
            'x = 2\nprint(x)',
            'import math\nx = 2',
            ''
        ];
        for (const source of rejected) {
            expect(parseParameterAssignment(source).ok, source).toBe(false);
        }
    });

    it('rejects integer literals outside exact JS safe-integer precision without echoing source', () => {
        for (const source of ['x = 9007199254740993', 'x = -9007199254740993', 'x = 9007199254740992']) {
            const parsed = parseParameterAssignment(source);
            expect(parsed.ok, source).toBe(false);
            if (!parsed.ok) {
                expect(parsed.issue.code).toBe('value-out-of-precision');
                expect(parsed.issue.message).not.toContain('9007199254740993');
                expect(parsed.issue.message).not.toContain('9007199254740992');
                expect(parsed.issue.message.length).toBeLessThan(160);
            }
        }
        expect(computeParameterSourceVersion('x = 9007199254740993')).toBeUndefined();
        for (const source of ['x = 9007199254740991', 'x = -9007199254740991']) {
            const parsed = parseParameterAssignment(source);
            expect(parsed.ok, source).toBe(true);
        }
        // Python float literals use IEEE-754 double semantics just like JS Number.
        const floatLiteral = parseParameterAssignment('x = 9007199254740993.0');
        expect(floatLiteral.ok).toBe(true);
        if (floatLiteral.ok) {
            expect(floatLiteral.assignment.value).toBe(9007199254740992);
        }
        const scientific = parseParameterAssignment('x = 1e-13');
        expect(scientific.ok && scientific.assignment.value).toBe(1e-13);
    });

    it('rejects Python hard keywords and __debug__ as names while allowing soft keywords', () => {
        const reservedNames = [
            'False',
            'None',
            'True',
            'and',
            'as',
            'assert',
            'async',
            'await',
            'break',
            'class',
            'continue',
            'def',
            'del',
            'elif',
            'else',
            'except',
            'finally',
            'for',
            'from',
            'global',
            'if',
            'import',
            'in',
            'is',
            'lambda',
            'nonlocal',
            'not',
            'or',
            'pass',
            'raise',
            'return',
            'try',
            'while',
            'with',
            'yield',
            '__debug__'
        ];
        for (const name of reservedNames) {
            const parsed = parseParameterAssignment(`${name} = 1`);
            expect(parsed.ok, name).toBe(false);
            if (!parsed.ok) {
                expect(parsed.issue.code).toBe('invalid-declaration');
                expect(parsed.issue.message).not.toContain('= 1');
                expect(parsed.issue.message.length).toBeLessThan(160);
            }
        }
        for (const name of ['match', 'case', 'type', '_', '_value']) {
            const parsed = parseParameterAssignment(`${name} = 2`);
            expect(parsed.ok, name).toBe(true);
            if (parsed.ok) {
                expect(parsed.assignment.name).toBe(name);
            }
        }
    });
});

describe('declared parameter metadata resolution', () => {
    it('resolves valid declarations from normal or serializer-wrapped metadata and leaves ordinary notebooks empty', () => {
        const doc = documentWithParameter();
        const resolved = resolveDeclaredParameters(doc.metadata, liveCells(doc));
        expect(resolved.issues).toEqual([]);
        expect(resolved.recipeId).toBe('gamma-shielding-parameterized');
        expect(resolved.parameters).toHaveLength(1);
        expect(resolved.parameters[0]).toMatchObject({
            cellId: 'parameter-cell',
            cellHandle: 11,
            cellIndex: 1,
            name: 'max_thickness',
            label: 'Max thickness',
            unit: 'cm',
            min: 5,
            max: 50,
            step: 1,
            value: 20
        });

        const wrapped = { nbformat: 4, metadata: doc.metadata };
        const fromWrapper = resolveDeclaredParameters(wrapped, liveCells(doc));
        expect(fromWrapper.parameters).toHaveLength(1);

        const plain: NotebookDocument = {
            cells: [{ cell_type: 'code', id: 'plain', source: ['limit = 20'], outputs: [], execution_count: null }],
            metadata: {},
            nbformat: 4,
            nbformat_minor: 5
        };
        expect(resolveDeclaredParameters(plain.metadata, liveCells(plain))).toEqual({ parameters: [], issues: [] });
    });

    it('rejects unexpected schema, duplicate names, invalid ranges/steps and unknown fields', () => {
        const baseDeclaration = {
            cellId: 'parameter-cell',
            name: 'max_thickness',
            label: 'Max thickness',
            unit: 'cm',
            type: 'number',
            sourceVersion: computeParameterSourceVersion(PARAMETER_SOURCE),
            min: 5,
            max: 50,
            step: 1
        };
        const withParameters = (parameters: unknown) => ({
            [NUKE_NOTEBOOK_METADATA_NAMESPACE]: { version: NUKE_NOTEBOOK_PARAMETERS_VERSION, parameters }
        });
        const valid = {
            schemaVersion: 1,
            recipeId: 'recipe',
            recipeVersion: '1',
            declarations: [baseDeclaration]
        };
        expect(parseDeclaredParameterMetadata(withParameters(valid)).set).toBeDefined();
        expect(parseDeclaredParameterMetadata(withParameters({ ...valid, schemaVersion: 3 })).issues[0].code).toBe('unsupported-schema');
        expect(parseDeclaredParameterMetadata(withParameters({ ...valid, extra: true })).issues[0].code).toBe('unsupported-schema');
        expect(
            parseDeclaredParameterMetadata(withParameters({ ...valid, declarations: [{ ...baseDeclaration, extra: true }] })).issues[0].code
        ).toBe('unsupported-schema');
        expect(
            parseDeclaredParameterMetadata(
                withParameters({ ...valid, declarations: [baseDeclaration, { ...baseDeclaration, cellId: 'other' }] })
            ).issues[0].code
        ).toBe('duplicate-name');
        expect(
            parseDeclaredParameterMetadata(withParameters({ ...valid, declarations: [{ ...baseDeclaration, min: 50, max: 5 }] })).issues[0]
                .code
        ).toBe('invalid-declaration');
        expect(
            parseDeclaredParameterMetadata(withParameters({ ...valid, declarations: [{ ...baseDeclaration, step: 0 }] })).issues[0].code
        ).toBe('invalid-declaration');
        expect(
            parseDeclaredParameterMetadata(withParameters({ ...valid, declarations: [{ ...baseDeclaration, unit: ' ' }] })).issues[0].code
        ).toBe('invalid-declaration');
        expect(
            parseDeclaredParameterMetadata(withParameters({ ...valid, declarations: [{ ...baseDeclaration, type: 'string' }] })).issues[0]
                .code
        ).toBe('invalid-declaration');
        expect(
            parseDeclaredParameterMetadata(withParameters({ ...valid, declarations: [{ ...baseDeclaration, name: '1bad' }] })).issues[0]
                .code
        ).toBe('invalid-declaration');
    });

    it('rejects unsafe integer min/max/step metadata while allowing finite non-integer floats', () => {
        const baseDeclaration = {
            cellId: 'parameter-cell',
            name: 'max_thickness',
            label: 'Max thickness',
            unit: 'cm',
            type: 'number',
            sourceVersion: computeParameterSourceVersion(PARAMETER_SOURCE),
            min: 5,
            max: 50,
            step: 1
        };
        const withParameters = (declarations: unknown[]) => ({
            [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
                parameters: { schemaVersion: 1, recipeId: 'recipe', recipeVersion: '1', declarations }
            }
        });
        for (const override of [
            { min: 9007199254740992, max: 9007199254740994, step: 1 },
            { min: 0, max: 9007199254740992, step: 1 },
            { min: 0, max: 10, step: 9007199254740992 }
        ]) {
            const parsed = parseDeclaredParameterMetadata(withParameters([{ ...baseDeclaration, ...override }]));
            expect(parsed.set, JSON.stringify(override)).toBeUndefined();
            expect(parsed.issues[0]?.code, JSON.stringify(override)).toBe('value-out-of-precision');
        }
        const fractional = parseDeclaredParameterMetadata(withParameters([{ ...baseDeclaration, min: 4.5, max: 50.25, step: 0.25 }]));
        expect(fractional.issues).toEqual([]);
        expect(fractional.set?.declarations[0]).toMatchObject({ min: 4.5, max: 50.25, step: 0.25 });
    });

    it('rejects reserved keywords and __debug__ in declaration names but accepts soft keywords', () => {
        const baseDeclaration = {
            cellId: 'parameter-cell',
            name: 'max_thickness',
            label: 'Max thickness',
            unit: 'cm',
            type: 'number',
            sourceVersion: computeParameterSourceVersion(PARAMETER_SOURCE),
            min: 5,
            max: 50,
            step: 1
        };
        const withParameters = (name: string) => ({
            [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
                parameters: {
                    schemaVersion: 1,
                    recipeId: 'recipe',
                    recipeVersion: '1',
                    declarations: [{ ...baseDeclaration, name }]
                }
            }
        });
        for (const name of ['class', 'True', 'False', 'None', '__debug__', 'async', 'await']) {
            const parsed = parseDeclaredParameterMetadata(withParameters(name));
            expect(parsed.set, name).toBeUndefined();
            expect(parsed.issues[0]?.code, name).toBe('invalid-declaration');
            expect(parsed.issues[0]?.message.length ?? 0, name).toBeLessThan(160);
        }
        for (const name of ['match', 'case', 'type', '_']) {
            const parsed = parseDeclaredParameterMetadata(withParameters(name));
            expect(parsed.set?.declarations[0]?.name, name).toBe(name);
        }
    });

    it('rejects moved, edited, renamed, non-code, duplicate-id and out-of-range cells', () => {
        const doc = documentWithParameter();
        const cells = liveCells(doc);
        const edited = cells.map((cell) => (cell.id === 'parameter-cell' ? { ...cell, source: `${cell.source}# changed\n` } : cell));
        expect(resolveDeclaredParameters(doc.metadata, edited).issues[0].code).toBe('source-version-mismatch');
        expect(resolveDeclaredParameters(doc.metadata, edited).parameters).toEqual([]);

        const renamed = cells.map((cell) => (cell.id === 'parameter-cell' ? { ...cell, source: 'other_name = 20\n' } : cell));
        expect(resolveDeclaredParameters(doc.metadata, renamed).issues[0].code).toBe('name-mismatch');

        const missing = cells.filter((cell) => cell.id !== 'parameter-cell');
        expect(resolveDeclaredParameters(doc.metadata, missing).issues[0].code).toBe('missing-cell');

        const markdown = cells.map((cell) => (cell.id === 'parameter-cell' ? { ...cell, cellType: 'markdown' } : cell));
        expect(resolveDeclaredParameters(doc.metadata, markdown).issues[0].code).toBe('cell-not-code');

        const duplicate = [...cells, { ...cells[1], handle: 99 }];
        expect(resolveDeclaredParameters(doc.metadata, duplicate).issues[0].code).toBe('ambiguous-cell');

        const outOfRange = cells.map((cell) =>
            cell.id === 'parameter-cell' ? { ...cell, source: cell.source.replace('20', '99') } : cell
        );
        expect(resolveDeclaredParameters(doc.metadata, outOfRange).issues[0].code).toBe('value-out-of-range');
    });
});

describe('declared parameter edits and metadata injection', () => {
    it('replaces only the literal token, preserving comments, whitespace, CRLF and unrelated cells', () => {
        const doc = documentWithParameter();
        const cells = liveCells(doc);
        const resolved = resolveDeclaredParameters(doc.metadata, cells);
        const parameter = resolved.parameters[0];
        const result = prepareParameterEdit(
            doc.metadata,
            cells,
            {
                cellId: parameter.cellId,
                name: parameter.name,
                sourceVersion: parameter.sourceVersion,
                cellHandle: parameter.cellHandle,
                expectedValue: 20
            },
            25
        );
        expect(result.ok).toBe(true);
        if (!result.ok) {
            return;
        }
        expect(result.edit.newSource).toBe('# Maximum shield thickness\nmax_thickness = 25  # cm\n');
        expect(result.edit.literal).toBe('25');
        expect(result.edit.parameter.cellHandle).toBe(11);

        const crlfDoc = documentWithParameter({}, 'max_thickness = 7\r\n# note\r\n');
        const crlfCells = liveCells(crlfDoc);
        const crlfParameter = resolveDeclaredParameters(crlfDoc.metadata, crlfCells).parameters[0];
        const crlfEdit = prepareParameterEdit(
            crlfDoc.metadata,
            crlfCells,
            {
                cellId: crlfParameter.cellId,
                name: crlfParameter.name,
                sourceVersion: crlfParameter.sourceVersion,
                expectedValue: 7
            },
            12
        );
        expect(crlfEdit.ok).toBe(true);
        if (crlfEdit.ok) {
            expect(crlfEdit.edit.newSource).toBe('max_thickness = 12\r\n# note\r\n');
        }
    });

    it('preserves Python float type when applying integer-valued drafts to float literals', () => {
        expect(isFloatParameterLiteral('2')).toBe(false);
        expect(isFloatParameterLiteral('-2')).toBe(false);
        for (const literal of ['2.0', '2.', '.5', '1e3', '1E-3', '-2.5e+2']) {
            expect(isFloatParameterLiteral(literal), literal).toBe(true);
        }
        expect(formatParameterLiteral(2)).toBe('2');
        expect(formatParameterLiteral(2, true)).toBe('2.0');
        expect(formatParameterLiteral(-0, true)).toBe('0.0');
        expect(formatParameterLiteral(2.5, true)).toBe('2.5');
        expect(formatParameterLiteral(1e-13, true)).toBe('1e-13');

        const doc = documentWithFloatParameter();
        const cells = liveCells(doc);
        const parameter = resolveDeclaredParameters(doc.metadata, cells).parameters[0];
        expect(parameter.value).toBe(1);
        const target = {
            cellId: parameter.cellId,
            name: parameter.name,
            sourceVersion: parameter.sourceVersion,
            cellHandle: parameter.cellHandle,
            expectedValue: parameter.value
        };
        const integerDraft = prepareParameterEdit(doc.metadata, cells, target, 2);
        expect(integerDraft.ok).toBe(true);
        if (integerDraft.ok) {
            expect(integerDraft.edit.value).toBe(2);
            expect(integerDraft.edit.literal).toBe('2.0');
            expect(integerDraft.edit.newSource).toBe('ratio = 2.0\n');
        }
        const fractionalDraft = prepareParameterEdit(doc.metadata, cells, target, 2.5);
        expect(fractionalDraft.ok).toBe(true);
        if (fractionalDraft.ok) {
            expect(fractionalDraft.edit.literal).toBe('2.5');
            expect(fractionalDraft.edit.newSource).toBe('ratio = 2.5\n');
        }
        expect(prepareParameterEdit(doc.metadata, cells, target, 2.3)).toMatchObject({
            ok: false,
            issue: { code: 'invalid-value', message: expect.stringContaining('align to step') }
        });
        expect(isParameterValueOnStep(0.3, 0, 0.1)).toBe(true);
        expect(isParameterValueOnStep(2e-13, 0, 1e-13)).toBe(true);
        expect(isParameterValueOnStep(20.5, 0, 1)).toBe(false);
        expect(isParameterValueOnStep(1e-3, 0, 1)).toBe(false);
        expect(highestReachableParameterValue(0, 25, 10)).toBe(20);
        expect(highestReachableParameterValue(5, 50, 10)).toBe(45);
        expect(highestReachableParameterValue(0, 1, 0.3)).toBeCloseTo(0.9, 12);
        const trailingDotDoc = documentWithFloatParameter('ratio = 2.\n');
        const trailingCells = liveCells(trailingDotDoc);
        const trailingParameter = resolveDeclaredParameters(trailingDotDoc.metadata, trailingCells).parameters[0];
        const trailingEdit = prepareParameterEdit(
            trailingDotDoc.metadata,
            trailingCells,
            {
                cellId: trailingParameter.cellId,
                name: trailingParameter.name,
                sourceVersion: trailingParameter.sourceVersion,
                cellHandle: trailingParameter.cellHandle,
                expectedValue: trailingParameter.value
            },
            3
        );
        expect(trailingEdit.ok).toBe(true);
        if (trailingEdit.ok) {
            expect(trailingEdit.edit.literal).toBe('3.0');
            expect(trailingEdit.edit.newSource).toBe('ratio = 3.0\n');
        }

        const intDoc = documentWithParameter();
        const intCells = liveCells(intDoc);
        const intParameter = resolveDeclaredParameters(intDoc.metadata, intCells).parameters[0];
        const intEdit = prepareParameterEdit(
            intDoc.metadata,
            intCells,
            {
                cellId: intParameter.cellId,
                name: intParameter.name,
                sourceVersion: intParameter.sourceVersion,
                cellHandle: intParameter.cellHandle,
                expectedValue: intParameter.value
            },
            25
        );
        expect(intEdit.ok && intEdit.edit.literal).toBe('25');
    });

    it('rejects fractional and unsafe integer edits for integer-literal targets while keeping float drafts', () => {
        const doc = documentWithParameter();
        const cells = liveCells(doc);
        const parameter = resolveDeclaredParameters(doc.metadata, cells).parameters[0];
        const target = {
            cellId: parameter.cellId,
            name: parameter.name,
            sourceVersion: parameter.sourceVersion,
            cellHandle: parameter.cellHandle,
            expectedValue: parameter.value
        };
        expect(prepareParameterEdit(doc.metadata, cells, target, 20.5)).toMatchObject({
            ok: false,
            issue: { code: 'invalid-value', message: expect.stringContaining('whole number') }
        });
        expect(prepareParameterEdit(doc.metadata, cells, target, Number.MAX_SAFE_INTEGER + 1)).toMatchObject({
            ok: false,
            issue: { code: 'value-out-of-precision' }
        });

        const floatDoc = documentWithFloatParameter();
        const floatCells = liveCells(floatDoc);
        const floatParameter = resolveDeclaredParameters(floatDoc.metadata, floatCells).parameters[0];
        const floatEdit = prepareParameterEdit(
            floatDoc.metadata,
            floatCells,
            {
                cellId: floatParameter.cellId,
                name: floatParameter.name,
                sourceVersion: floatParameter.sourceVersion,
                cellHandle: floatParameter.cellHandle,
                expectedValue: floatParameter.value
            },
            2.5
        );
        expect(floatEdit.ok && floatEdit.edit.newSource).toBe('ratio = 2.5\n');
    });

    it('rejects fractional bounds or step for integer assignments while allowing them for float assignments', () => {
        const intSource = 'max_thickness = 20\n';
        const intDoc = documentWithParameter({}, intSource);
        const intCells = liveCells(intDoc);
        for (const override of [
            { min: 5.5, max: 50.5, step: 1 },
            { min: 5, max: 50, step: 0.5 },
            { min: 5, max: 50.5, step: 1 }
        ]) {
            const declaration = {
                cellId: 'parameter-cell',
                name: 'max_thickness',
                label: 'Max thickness',
                unit: 'cm',
                type: 'number',
                sourceVersion: computeParameterSourceVersion(intSource),
                ...override
            };
            const metadata = {
                [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                    version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
                    parameters: {
                        schemaVersion: 1,
                        recipeId: 'recipe',
                        recipeVersion: '1',
                        declarations: [declaration]
                    }
                }
            };
            const resolved = resolveDeclaredParameters(metadata, intCells);
            expect(resolved.parameters, JSON.stringify(override)).toEqual([]);
            expect(resolved.issues[0]?.code, JSON.stringify(override)).toBe('invalid-declaration');

            const created = createDeclaredParameterSet(
                {
                    cells: [
                        {
                            cell_type: 'code',
                            id: 'parameter-cell',
                            source: [intSource],
                            metadata: {},
                            outputs: [],
                            execution_count: null
                        }
                    ],
                    metadata: {},
                    nbformat: 4,
                    nbformat_minor: 5
                },
                'recipe',
                '1',
                [
                    {
                        cellId: 'parameter-cell',
                        name: 'max_thickness',
                        label: 'Max thickness',
                        unit: 'cm',
                        ...override
                    }
                ]
            );
            expect(created.ok, JSON.stringify(override)).toBe(false);
            if (!created.ok) {
                expect(created.issue.code, JSON.stringify(override)).toBe('invalid-declaration');
            }
        }

        const floatSource = 'ratio = 1e-3\n';
        const floatSet = createDeclaredParameterSet(
            {
                cells: [
                    {
                        cell_type: 'code',
                        id: 'float-parameter-cell',
                        source: [floatSource],
                        metadata: {},
                        outputs: [],
                        execution_count: null
                    }
                ],
                metadata: {},
                nbformat: 4,
                nbformat_minor: 5
            },
            'float-parameterized',
            '1',
            [{ cellId: 'float-parameter-cell', name: 'ratio', label: 'Ratio', unit: 'x', min: 0, max: 1, step: 0.001 }]
        );
        expect(floatSet.ok).toBe(true);
    });

    it('fails closed on stale declarations, changed values, wrong handles and out-of-range edits', () => {
        const doc = documentWithParameter();
        const cells = liveCells(doc);
        const parameter = resolveDeclaredParameters(doc.metadata, cells).parameters[0];
        const target = {
            cellId: parameter.cellId,
            name: parameter.name,
            sourceVersion: parameter.sourceVersion,
            cellHandle: parameter.cellHandle,
            expectedValue: parameter.value
        };
        expect(prepareParameterEdit(doc.metadata, cells, target, 100)).toMatchObject({
            ok: false,
            issue: { code: 'value-out-of-range' }
        });
        expect(prepareParameterEdit(doc.metadata, cells, target, Number.NaN)).toMatchObject({
            ok: false,
            issue: { code: 'invalid-value' }
        });
        expect(prepareParameterEdit(doc.metadata, cells, { ...target, expectedValue: 21 }, 25)).toMatchObject({
            ok: false,
            issue: { code: 'stale-parameter' }
        });
        expect(prepareParameterEdit(doc.metadata, cells, { ...target, cellHandle: 999 }, 25)).toMatchObject({
            ok: false,
            issue: { code: 'stale-parameter' }
        });
        const editedCells = cells.map((cell) => (cell.id === 'parameter-cell' ? { ...cell, source: `${cell.source}# changed\n` } : cell));
        expect(prepareParameterEdit(doc.metadata, editedCells, target, 25)).toMatchObject({
            ok: false,
            issue: { code: 'source-version-mismatch' }
        });
    });

    it('keeps declarations optional and removable without changing cells, other metadata or provenance', () => {
        const base: NotebookDocument = {
            cells: [
                {
                    cell_type: 'code',
                    id: 'parameter-cell',
                    source: [PARAMETER_SOURCE],
                    metadata: { custom: true },
                    outputs: [],
                    execution_count: null
                }
            ],
            metadata: {
                custom_root: { keep: true },
                [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                    version: 1,
                    provenance: { schemaVersion: 1, recipeId: 'recipe', recipeVersion: '1' }
                }
            },
            nbformat: 4,
            nbformat_minor: 5
        };
        const setResult = createDeclaredParameterSet(base, 'recipe', '1', [
            { cellId: 'parameter-cell', name: 'max_thickness', label: 'Max thickness', unit: 'cm', min: 5, max: 50, step: 1 }
        ]);
        expect(setResult.ok).toBe(true);
        if (!setResult.ok) {
            return;
        }
        const injected = injectOptionalParameters(base, setResult.set);
        expect(injected.cells).toEqual(base.cells);
        expect(injected.metadata.custom_root).toEqual({ keep: true });
        const namespace = injected.metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE] as Record<string, unknown>;
        expect(namespace.provenance).toBeDefined();
        expect(namespace.parameters).toEqual(setResult.set);
        const stripped = stripOptionalNukeMetadata(injected);
        expect(stripped.cells).toEqual(base.cells);
        expect(stripped.metadata.custom_root).toEqual({ keep: true });
        expect(stripped.metadata[NUKE_NOTEBOOK_METADATA_NAMESPACE]).toBeUndefined();
        // Removing metadata leaves ordinary runnable Python source.
        expect(resolveDeclaredParameters(stripped.metadata, liveCells(stripped)).parameters).toEqual([]);
    });
});

describe('declared choice, boolean and logarithmic parameters (schema 2)', () => {
    function mixedDocument(): NotebookDocument {
        return {
            cells: [
                {
                    cell_type: 'code',
                    id: 'thickness-cell',
                    source: ['# log scale thickness\nthickness = 10  # cm\n'],
                    metadata: {},
                    outputs: [],
                    execution_count: null
                },
                {
                    cell_type: 'code',
                    id: 'material-cell',
                    source: ['material = "concrete"  # choose material\n'],
                    metadata: {},
                    outputs: [],
                    execution_count: null
                },
                {
                    cell_type: 'code',
                    id: 'reflect-cell',
                    source: ['reflect = False\n'],
                    metadata: {},
                    outputs: [],
                    execution_count: null
                }
            ],
            metadata: { kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3' } },
            nbformat: 4,
            nbformat_minor: 5
        };
    }

    function mixedSet() {
        const base = mixedDocument();
        const created = createDeclaredParameterSet(base, 'scientific-controls', '1', [
            {
                cellId: 'thickness-cell',
                name: 'thickness',
                label: 'Thickness',
                unit: 'cm',
                min: 1,
                max: 100,
                step: 1,
                scale: 'log',
                group: 'Shield'
            },
            {
                type: 'choice',
                cellId: 'material-cell',
                name: 'material',
                label: 'Material',
                unit: 'material',
                group: 'Shield',
                options: [
                    { value: 'concrete', label: 'Concrete' },
                    { value: 'steel', label: 'Steel' }
                ]
            },
            {
                type: 'boolean',
                cellId: 'reflect-cell',
                name: 'reflect',
                label: 'Reflective boundary',
                group: 'Boundary',
                trueLabel: 'On',
                falseLabel: 'Off'
            }
        ]);
        if (!created.ok) {
            throw new Error(created.issue.message);
        }
        return { base, created };
    }

    it('parses boolean and quoted-string literals without executing source and keeps numeric parsing strict', () => {
        expect(parseParameterAssignment('material = "steel"').ok).toBe(false);
        const doubleQuoted = parseParameterValueAssignment('material = "steel"  # comment\n');
        expect(doubleQuoted.ok).toBe(true);
        if (doubleQuoted.ok) {
            expect(doubleQuoted.assignment).toMatchObject({
                kind: 'string',
                name: 'material',
                value: 'steel',
                quote: '"',
                literal: '"steel"'
            });
            expect('material = "steel"  # comment\n'.slice(doubleQuoted.assignment.literalStart, doubleQuoted.assignment.literalEnd)).toBe(
                '"steel"'
            );
        }
        const singleQuoted = parseParameterValueAssignment("material = 'steel'  # comment\n");
        expect(singleQuoted.ok && singleQuoted.assignment.kind === 'string' && singleQuoted.assignment.quote).toBe("'");
        expect(doubleQuoted.ok && singleQuoted.ok && doubleQuoted.assignment.sourceVersion === singleQuoted.assignment.sourceVersion).toBe(
            true
        );
        const trueAssignment = parseParameterValueAssignment('reflect = True\n');
        const falseAssignment = parseParameterValueAssignment('reflect = False\n');
        expect(trueAssignment.ok && trueAssignment.assignment).toMatchObject({ kind: 'boolean', value: true, literal: 'True' });
        expect(falseAssignment.ok && falseAssignment.assignment).toMatchObject({ kind: 'boolean', value: false, literal: 'False' });
        expect(
            trueAssignment.ok && falseAssignment.ok && trueAssignment.assignment.sourceVersion === falseAssignment.assignment.sourceVersion
        ).toBe(true);
        expect(computeParameterSourceVersion('material = "steel"')).toBeDefined();
        for (const rejected of [
            'x = b"steel"',
            'x = "escaped\\n"',
            "x = '''multi'''",
            'x = 1 + 2',
            'x = True\ny = False',
            'x = true',
            'x = "unterminated'
        ]) {
            expect(parseParameterValueAssignment(rejected).ok, rejected).toBe(false);
        }
    });

    it('creates, injects and resolves schema 2 controls while pure numeric recipes remain schema 1', () => {
        const { base, created } = mixedSet();
        expect(created.set.schemaVersion).toBe(NUKE_NOTEBOOK_PARAMETERS_SCHEMA_VERSION);
        expect(created.set.declarations).toHaveLength(3);
        const injected = injectOptionalParameters(base, created.set);
        const resolved = resolveDeclaredParameters(injected.metadata, liveCells(injected));
        expect(resolved.issues).toEqual([]);
        expect(resolved.parameters).toHaveLength(3);
        const [thickness, material, reflect] = resolved.parameters;
        expect(thickness).toMatchObject({
            type: 'number',
            name: 'thickness',
            value: 10,
            unit: 'cm',
            scale: 'log',
            group: 'Shield',
            min: 1,
            max: 100,
            step: 1
        });
        expect(material).toMatchObject({
            type: 'choice',
            name: 'material',
            value: 'concrete',
            unit: 'material',
            group: 'Shield',
            options: [
                { value: 'concrete', label: 'Concrete' },
                { value: 'steel', label: 'Steel' }
            ]
        });
        expect(reflect).toMatchObject({
            type: 'boolean',
            name: 'reflect',
            value: false,
            group: 'Boundary',
            trueLabel: 'On',
            falseLabel: 'Off'
        });
        expect(material.unit).toBe('material');
        expect('min' in material).toBe(false);

        const numericOnly = createDeclaredParameterSet(base, 'numeric-only', '1', [
            { cellId: 'thickness-cell', name: 'thickness', label: 'Thickness', unit: 'cm', min: 1, max: 100, step: 1 }
        ]);
        expect(numericOnly.ok && numericOnly.set.schemaVersion).toBe(1);

        const wrapped = { nbformat: 4, metadata: injected.metadata };
        expect(resolveDeclaredParameters(wrapped, liveCells(injected)).parameters).toHaveLength(3);
    });

    it('edits choice, boolean and log-number literals in place and rejects invalid values', () => {
        const { base, created } = mixedSet();
        const injected = injectOptionalParameters(base, created.set);
        const cells = liveCells(injected);
        const resolved = resolveDeclaredParameters(injected.metadata, cells);
        const material = resolved.parameters.find((entry) => entry.name === 'material');
        const reflect = resolved.parameters.find((entry) => entry.name === 'reflect');
        const thickness = resolved.parameters.find((entry) => entry.name === 'thickness');
        expect(material?.type).toBe('choice');
        expect(reflect?.type).toBe('boolean');
        expect(thickness?.type).toBe('number');
        if (!material || !reflect || !thickness) {
            return;
        }
        const editChoice = prepareParameterEdit(
            injected.metadata,
            cells,
            {
                cellId: material.cellId,
                name: material.name,
                sourceVersion: material.sourceVersion,
                cellHandle: material.cellHandle,
                expectedValue: material.value
            },
            'steel'
        );
        expect(editChoice.ok).toBe(true);
        if (editChoice.ok) {
            expect(editChoice.edit.literal).toBe('"steel"');
            expect(editChoice.edit.newSource).toBe('material = "steel"  # choose material\n');
        }
        expect(
            prepareParameterEdit(
                injected.metadata,
                cells,
                {
                    cellId: material.cellId,
                    name: material.name,
                    sourceVersion: material.sourceVersion,
                    expectedValue: material.value
                },
                'plastic'
            )
        ).toMatchObject({ ok: false, issue: { code: 'value-not-allowed' } });

        const editBoolean = prepareParameterEdit(
            injected.metadata,
            cells,
            {
                cellId: reflect.cellId,
                name: reflect.name,
                sourceVersion: reflect.sourceVersion,
                cellHandle: reflect.cellHandle,
                expectedValue: reflect.value
            },
            true
        );
        expect(editBoolean.ok).toBe(true);
        if (editBoolean.ok) {
            expect(editBoolean.edit.literal).toBe('True');
            expect(editBoolean.edit.newSource).toBe('reflect = True\n');
        }
        expect(
            prepareParameterEdit(
                injected.metadata,
                cells,
                {
                    cellId: reflect.cellId,
                    name: reflect.name,
                    sourceVersion: reflect.sourceVersion,
                    expectedValue: reflect.value
                },
                'True'
            )
        ).toMatchObject({ ok: false, issue: { code: 'invalid-value' } });

        const editNumber = prepareParameterEdit(
            injected.metadata,
            cells,
            {
                cellId: thickness.cellId,
                name: thickness.name,
                sourceVersion: thickness.sourceVersion,
                cellHandle: thickness.cellHandle,
                expectedValue: thickness.value
            },
            25
        );
        expect(editNumber.ok).toBe(true);
        if (editNumber.ok) {
            expect(editNumber.edit.newSource).toBe('# log scale thickness\nthickness = 25  # cm\n');
        }

        const staleCells = cells.map((cell) => (cell.id === 'material-cell' ? { ...cell, source: 'material = "steel"\n' } : cell));
        expect(
            prepareParameterEdit(
                injected.metadata,
                staleCells,
                {
                    cellId: material.cellId,
                    name: material.name,
                    sourceVersion: material.sourceVersion,
                    expectedValue: material.value
                },
                'steel'
            )
        ).toMatchObject({ ok: false, issue: { code: 'source-version-mismatch' } });
    });

    it('rejects invalid schema 2 declarations, source type mismatches, missing options and bad log bounds', () => {
        const validSource = 'material = "concrete"\n';
        const withV2 = (declarations: unknown[]) => ({
            [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
                parameters: {
                    schemaVersion: 2,
                    recipeId: 'recipe',
                    recipeVersion: '1',
                    declarations
                }
            }
        });
        const numberDeclaration = {
            cellId: 'material-cell',
            name: 'material',
            label: 'Material',
            unit: 'cm',
            type: 'number',
            sourceVersion: computeParameterSourceVersion('material = 1\n'),
            min: 0,
            max: 10,
            step: 1
        };
        const choiceDeclaration = {
            cellId: 'material-cell',
            name: 'material',
            label: 'Material',
            type: 'choice',
            sourceVersion: computeParameterSourceVersion(validSource),
            options: [
                { value: 'concrete', label: 'Concrete' },
                { value: 'steel', label: 'Steel' }
            ]
        };
        const booleanDeclaration = {
            cellId: 'reflect-cell',
            name: 'reflect',
            label: 'Reflect',
            type: 'boolean',
            sourceVersion: computeParameterSourceVersion('reflect = False\n')
        };
        expect(parseDeclaredParameterMetadata(withV2([choiceDeclaration])).set?.declarations[0]).toMatchObject({
            type: 'choice'
        });
        expect(parseDeclaredParameterMetadata(withV2([{ ...booleanDeclaration }])).set?.declarations[0]).toMatchObject({
            type: 'boolean'
        });
        expect(parseDeclaredParameterMetadata(withV2([numberDeclaration])).set?.declarations[0]).toMatchObject({
            type: 'number',
            min: 0,
            max: 10
        });
        expect(parseDeclaredParameterMetadata(withV2([{ ...numberDeclaration, min: 0, scale: 'log' }])).issues[0].code).toBe(
            'invalid-declaration'
        );
        expect(parseDeclaredParameterMetadata(withV2([{ ...numberDeclaration, scale: 'sqrt' }])).issues[0].code).toBe(
            'invalid-declaration'
        );
        expect(parseDeclaredParameterMetadata(withV2([{ ...numberDeclaration, unit: undefined }])).issues[0].code).toBe(
            'invalid-declaration'
        );
        expect(parseDeclaredParameterMetadata(withV2([{ ...choiceDeclaration, options: [{ value: 'concrete' }] }])).issues[0].code).toBe(
            'invalid-declaration'
        );
        expect(
            parseDeclaredParameterMetadata(
                withV2([
                    {
                        ...choiceDeclaration,
                        options: [{ value: 'concrete' }, { value: 'concrete' }]
                    }
                ])
            ).issues[0].code
        ).toBe('invalid-declaration');
        expect(
            parseDeclaredParameterMetadata(
                withV2([
                    {
                        ...choiceDeclaration,
                        options: [{ value: 'concrete' }, { value: 'bad"quote' }]
                    }
                ])
            ).issues[0].code
        ).toBe('invalid-declaration');
        expect(parseDeclaredParameterMetadata(withV2([{ ...booleanDeclaration, extra: true }])).issues[0].code).toBe('unsupported-schema');
        expect(parseDeclaredParameterMetadata(withV2([{ ...booleanDeclaration, trueLabel: '' }])).issues[0].code).toBe(
            'invalid-declaration'
        );
        expect(
            parseDeclaredParameterMetadata({
                [NUKE_NOTEBOOK_METADATA_NAMESPACE]: {
                    version: NUKE_NOTEBOOK_PARAMETERS_VERSION,
                    parameters: {
                        schemaVersion: 1,
                        recipeId: 'recipe',
                        recipeVersion: '1',
                        declarations: [
                            {
                                ...numberDeclaration,
                                type: 'choice',
                                min: undefined,
                                max: undefined,
                                step: undefined,
                                options: choiceDeclaration.options
                            }
                        ]
                    }
                }
            }).issues[0].code
        ).toBe('unsupported-schema');

        const cells: ParameterCellLike[] = [
            {
                handle: 1,
                id: 'material-cell',
                source: 'material = 1\n',
                cellKind: 2,
                language: 'python',
                cellType: 'code'
            }
        ];
        const typeMismatch = resolveDeclaredParameters(
            withV2([{ ...choiceDeclaration, sourceVersion: computeParameterSourceVersion('material = 1\n') }]),
            cells
        );
        expect(typeMismatch.parameters).toEqual([]);
        expect(typeMismatch.issues[0].code).toBe('type-mismatch');

        const notAllowedSource = 'material = "plastic"\n';
        const notAllowed = resolveDeclaredParameters(
            withV2([{ ...choiceDeclaration, sourceVersion: computeParameterSourceVersion(notAllowedSource) }]),
            [{ ...cells[0], source: notAllowedSource }]
        );
        expect(notAllowed.issues[0].code).toBe('value-not-allowed');
    });
});

// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

import { describe, expect, it } from 'vitest';
import {
    NOTEBOOK_CELL_TAG_LIMITS,
    formatCellTagsForEdit,
    normalizeCellTags,
    parseCellTagsInput,
    readCellTagsFromMetadata,
    updateCellMetadataTags
} from './notebook-cell-tags';

describe('notebook cell tags', () => {
    it('bounds display normalization separately from stored metadata', () => {
        expect(normalizeCellTags('  parameters, tutorial , parameters,,  ')).toEqual(['parameters', 'tutorial']);
        expect(normalizeCellTags(['a', 1, ' a ', 'b\u0000c'])).toEqual(['a', 'b c']);
        expect(normalizeCellTags('x'.repeat(80))).toEqual(['x'.repeat(NOTEBOOK_CELL_TAG_LIMITS.maxTagLength)]);
        expect(normalizeCellTags(Array.from({ length: 30 }, (_, index) => `t${index}`))).toHaveLength(NOTEBOOK_CELL_TAG_LIMITS.maxTags);
        const metadata = { tags: [...Array.from({ length: 21 }, (_, index) => `tag-${index}`), 'x'.repeat(49)] };
        expect(readCellTagsFromMetadata(metadata)).toHaveLength(NOTEBOOK_CELL_TAG_LIMITS.maxTags);
        expect(metadata.tags).toHaveLength(22);
        expect(metadata.tags[21]).toHaveLength(49);
    });

    it('reads tags from both Theia wrapper metadata and raw nbformat cell metadata', () => {
        expect(readCellTagsFromMetadata({ id: 'cell-1', metadata: { tags: ['run', 'cleanup'] } })).toEqual(['run', 'cleanup']);
        expect(readCellTagsFromMetadata({ tags: ['raw'] })).toEqual(['raw']);
        expect(readCellTagsFromMetadata({ id: 'cell-1', metadata: { custom: 1 } })).toEqual([]);
        expect(readCellTagsFromMetadata(undefined)).toEqual([]);
    });

    it('validates tag edits explicitly without truncating count or length', () => {
        expect(parseCellTagsInput('  parameters, tutorial,,  ')).toEqual({ ok: true, tags: ['parameters', 'tutorial'] });
        expect(parseCellTagsInput('a, a')).toEqual({ ok: false, message: "The tag 'a' is listed more than once." });
        expect(parseCellTagsInput('a, bad\nline')).toEqual({
            ok: false,
            message: 'Cell tags cannot contain control characters or line breaks.'
        });
        const many = Array.from({ length: 21 }, (_, index) => `tag-${index}`);
        const longTag = 'x'.repeat(49);
        expect(parseCellTagsInput([...many, longTag].join(', '))).toEqual({ ok: true, tags: [...many, longTag] });

        const formatted = formatCellTagsForEdit({ metadata: { tags: [...many, longTag], custom: 1 } });
        expect(formatted).toEqual({ ok: true, value: [...many, longTag].join(', ') });
        expect(formatCellTagsForEdit({ tags: 'not-a-list' })).toMatchObject({ ok: false });
        expect(formatCellTagsForEdit({ tags: ['ok', 'comma,value'] })).toMatchObject({ ok: false });
        expect(formatCellTagsForEdit({ tags: ['dup', 'dup'] })).toMatchObject({ ok: false });
    });

    it('updates only tags while preserving existing count, length, id, attachments and unknown metadata', () => {
        const metadata = {
            id: 'cell-1',
            metadata: { tags: ['old'], custom: { keep: true } },
            attachments: { 'a.txt': { 'text/plain': 'x' } },
            extra: 42
        };
        const tags = [...Array.from({ length: 21 }, (_, index) => `tag-${index}`), 'x'.repeat(49)];
        const updated = updateCellMetadataTags(metadata, tags);
        expect(updated).toEqual({
            id: 'cell-1',
            metadata: { custom: { keep: true }, tags },
            attachments: { 'a.txt': { 'text/plain': 'x' } },
            extra: 42
        });
        expect(metadata.metadata.tags).toEqual(['old']);

        const cleared = updateCellMetadataTags(metadata, []);
        expect(cleared).toEqual({
            id: 'cell-1',
            metadata: { custom: { keep: true } },
            attachments: { 'a.txt': { 'text/plain': 'x' } },
            extra: 42
        });
        expect(updateCellMetadataTags({ id: 'raw', tags: ['x'] }, ['y'])).toEqual({ id: 'raw', tags: ['y'] });
        expect(updateCellMetadataTags(undefined, ['tag'])).toEqual({ metadata: { tags: ['tag'] } });
    });
});

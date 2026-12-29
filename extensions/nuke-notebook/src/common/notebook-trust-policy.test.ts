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

import { describe, expect, it } from 'vitest';
import { ERROR_MIME, STDERR_MIME, STDOUT_MIME } from './nuke-notebook-protocol';
import type { NotebookOutputTrustBundle, OutputTrustOptions } from './notebook-trust-policy';
import {
    classifyOutputMime,
    describeOutputSupport,
    isSafeToAutoRender,
    NOTEBOOK_OUTPUT_TRUST_LIMITS,
    selectSafeOutputProjection
} from './notebook-trust-policy';

const ONE_PIXEL_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const TRUSTED: OutputTrustOptions = { workspaceTrusted: true };
const UNTRUSTED: OutputTrustOptions = { workspaceTrusted: false };
const TRUSTED_WITH_GESTURE: OutputTrustOptions = { workspaceTrusted: true, trustedUserGesture: true };

function textItem(text: string, mime = 'text/plain', encoding: 'utf8' | 'base64' = 'utf8') {
    return { mime, data: text, encoding };
}

function bundleOf(...items: NotebookOutputTrustBundle['items']): NotebookOutputTrustBundle {
    return { items };
}

function makePngWithDimensions(width: number, height: number): string {
    const bytes = Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64');
    const copy = Buffer.from(bytes);
    copy.writeUInt32BE(width, 16);
    copy.writeUInt32BE(height, 20);
    return copy.toString('base64');
}

function makeMinimalJpeg(width: number, height: number): string {
    const bytes = Uint8Array.from([
        0xff,
        0xd8,
        0xff,
        0xc0,
        0x00,
        0x11,
        0x08,
        (height >> 8) & 0xff,
        height & 0xff,
        (width >> 8) & 0xff,
        width & 0xff,
        0x03,
        0x01,
        0x11,
        0x00,
        0x02,
        0x11,
        0x01,
        0x03,
        0x11,
        0x01,
        0xff,
        0xd9
    ]);
    return Buffer.from(bytes).toString('base64');
}

describe('MIME classification and support descriptions', () => {
    it('normalizes jupyter aliases and classifies active and unknown content', () => {
        expect(classifyOutputMime('application/vnd.jupyter.stdout')).toMatchObject({ kind: 'text', mime: STDOUT_MIME, active: false });
        expect(classifyOutputMime('application/vnd.jupyter.stderr')).toMatchObject({ kind: 'text', mime: STDERR_MIME });
        expect(classifyOutputMime('application/vnd.jupyter.error')).toMatchObject({ kind: 'text', mime: ERROR_MIME });
        expect(classifyOutputMime('TEXT/PLAIN; charset=utf-8')).toMatchObject({ kind: 'text', mime: 'text/plain' });
        expect(classifyOutputMime('text/html')).toMatchObject({ kind: 'active', active: true });
        expect(classifyOutputMime('image/svg+xml')).toMatchObject({ kind: 'active', active: true });
        expect(classifyOutputMime('application/javascript')).toMatchObject({ kind: 'active', active: true });
        expect(classifyOutputMime('application/vnd.jupyter.widget-view+json')).toMatchObject({ kind: 'widget', active: true });
        expect(classifyOutputMime('application/vnd.example.unknown+json')).toMatchObject({ kind: 'unknown', active: false });
        expect(classifyOutputMime('not a mime')).toMatchObject({ kind: 'unknown', valid: false });
        expect(classifyOutputMime('')).toMatchObject({ kind: 'unknown', valid: false, mime: 'unknown' });
    });

    it('reports auto-render support and trust requirements for each MIME family', () => {
        expect(isSafeToAutoRender('text/plain', { workspaceTrusted: false })).toBe(true);
        expect(isSafeToAutoRender('image/png', { workspaceTrusted: false })).toBe(true);
        expect(isSafeToAutoRender('application/json', { workspaceTrusted: false })).toBe(false);
        expect(isSafeToAutoRender('application/json', { workspaceTrusted: true })).toBe(true);
        expect(isSafeToAutoRender('text/markdown', { workspaceTrusted: false })).toBe(false);
        expect(isSafeToAutoRender('text/markdown', { workspaceTrusted: true })).toBe(true);
        expect(isSafeToAutoRender('text/html', { workspaceTrusted: true })).toBe(false);
        expect(isSafeToAutoRender('image/svg+xml', { workspaceTrusted: true })).toBe(false);
        expect(isSafeToAutoRender('application/vnd.jupyter.widget-view+json', { workspaceTrusted: true })).toBe(false);
        expect(isSafeToAutoRender('application/vnd.example.unknown+json', { workspaceTrusted: true })).toBe(false);

        expect(describeOutputSupport('text/plain', { workspaceTrusted: false })).toMatchObject({
            kind: 'text',
            supported: true,
            requiresTrust: false,
            mode: 'text'
        });
        expect(describeOutputSupport('application/json', { workspaceTrusted: false })).toMatchObject({
            supported: false,
            requiresTrust: true,
            mode: 'placeholder',
            reason: 'untrusted'
        });
        expect(describeOutputSupport('application/json', { workspaceTrusted: true })).toMatchObject({
            supported: true,
            requiresTrust: true,
            mode: 'json'
        });
        expect(describeOutputSupport('text/markdown', { workspaceTrusted: true })).toMatchObject({
            supported: true,
            mode: 'markdown',
            description: expect.stringContaining('passive')
        });
        expect(describeOutputSupport('text/html', { workspaceTrusted: true })).toMatchObject({
            supported: false,
            active: true,
            mode: 'placeholder',
            reason: 'unsafeMime',
            description: expect.stringContaining('Active')
        });
        expect(describeOutputSupport('application/vnd.jupyter.widget-view+json', { workspaceTrusted: true })).toMatchObject({
            supported: false,
            mode: 'placeholder',
            reason: 'unsafeMime',
            description: expect.stringContaining('widget')
        });
        expect(describeOutputSupport('application/vnd.example.unknown+json', { workspaceTrusted: true })).toMatchObject({
            supported: false,
            mode: 'placeholder',
            reason: 'unsupported',
            description: expect.stringContaining('preserved')
        });
    });
});

describe('safe output projection', () => {
    it('explains iframe and old CadQuery object addresses without interpreting markup or altering ordinary text', () => {
        const frame = '<IPython.lib.display.IFrame at 0x7faf123>';
        const cad = '<cadquery.cq.Workplane at 0x7a213>';
        for (const options of [TRUSTED, UNTRUSTED]) {
            const bundle = bundleOf(textItem(frame), { mime: 'text/html', data: '<iframe src="https://example.org"></iframe>' });
            expect(selectSafeOutputProjection(bundle, options)).toMatchObject({
                kind: 'text',
                text: expect.stringContaining('Embedded frame blocked')
            });
            expect(bundle.items[0].data).toBe(frame);
            expect(selectSafeOutputProjection(bundleOf(textItem(cad)), options)).toMatchObject({
                text: expect.stringContaining('No CadQuery mesh')
            });
            for (const text of ['Output ' + frame, cad + ' is valid', '<Thing at 0x42>']) {
                expect(selectSafeOutputProjection(bundleOf(textItem(text)), options)).toMatchObject({ text });
            }
        }
    });

    it('renders passive text identically in trusted and untrusted workspaces', () => {
        const bundle = bundleOf(textItem('plain output'));
        for (const options of [TRUSTED, UNTRUSTED, TRUSTED_WITH_GESTURE]) {
            expect(selectSafeOutputProjection(bundle, options)).toMatchObject({
                kind: 'text',
                mime: 'text/plain',
                text: 'plain output',
                displayTruncated: false,
                outputLimited: false
            });
        }
    });

    it('allows JSON and passive markdown only in trusted workspaces', () => {
        const jsonText = '{"alpha":[1,2],"β":"ok"}';
        const jsonBundle = bundleOf({ mime: 'application/json', data: jsonText, encoding: 'utf8' });
        expect(selectSafeOutputProjection(jsonBundle, TRUSTED)).toMatchObject({
            kind: 'json',
            mime: 'application/json',
            text: jsonText,
            displayTruncated: false,
            outputLimited: false
        });
        expect(selectSafeOutputProjection(jsonBundle, UNTRUSTED)).toMatchObject({
            kind: 'placeholder',
            mime: 'application/json',
            reason: 'untrusted'
        });

        const markdown = '# Heading\n[click](command:evil.run) <script>alert(1)</script>\n![img](file:///etc/passwd)';
        const markdownBundle = bundleOf(textItem(markdown, 'text/markdown'));
        const projected = selectSafeOutputProjection(markdownBundle, TRUSTED);
        expect(projected).toMatchObject({
            kind: 'markdown',
            mime: 'text/markdown',
            inert: true,
            allowHtml: false,
            allowLinks: false,
            allowImages: false,
            displayTruncated: false
        });
        if (projected.kind === 'markdown') {
            expect(projected.text).toContain('# Heading');
            expect(projected.text).toContain('click');
            expect(projected.text).not.toContain('command:');
            expect(projected.text).not.toContain('<script');
            expect(projected.text).not.toContain('file:///');
            expect(projected.text).not.toContain('<img');
            expect(projected.text).toContain('&lt;script&gt;');
        }
        expect(selectSafeOutputProjection(markdownBundle, UNTRUSTED)).toMatchObject({
            kind: 'placeholder',
            mime: 'text/markdown',
            reason: 'untrusted'
        });
    });

    it('decodes bounded PNG and JPEG images in both trust modes', () => {
        const pngBundle = bundleOf({ mime: 'image/png', data: ONE_PIXEL_PNG_BASE64, encoding: 'base64' });
        for (const options of [TRUSTED, UNTRUSTED]) {
            expect(selectSafeOutputProjection(pngBundle, options)).toMatchObject({
                kind: 'image',
                mime: 'image/png',
                data: ONE_PIXEL_PNG_BASE64,
                encoding: 'base64',
                width: 1,
                height: 1,
                pixels: 1,
                displayTruncated: false,
                outputLimited: false
            });
        }
        const jpegBase64 = makeMinimalJpeg(640, 480);
        expect(selectSafeOutputProjection(bundleOf({ mime: 'image/jpeg', data: jpegBase64, encoding: 'base64' }), UNTRUSTED)).toMatchObject(
            {
                kind: 'image',
                mime: 'image/jpeg',
                width: 640,
                height: 480,
                pixels: 640 * 480
            }
        );
    });

    it('falls back from unsupported or unsafe primary items to safe text/image fallbacks regardless of ordering', () => {
        const fallbackText = textItem('safe fallback');
        const unknown = textItem('{"ignored":true}', 'application/vnd.example.unknown+json');
        expect(selectSafeOutputProjection(bundleOf(unknown, fallbackText), TRUSTED)).toMatchObject({
            kind: 'text',
            text: 'safe fallback'
        });
        expect(selectSafeOutputProjection(bundleOf(fallbackText, unknown), TRUSTED)).toMatchObject({
            kind: 'text',
            text: 'safe fallback'
        });

        const png = { mime: 'image/png', data: ONE_PIXEL_PNG_BASE64, encoding: 'base64' as const };
        expect(selectSafeOutputProjection(bundleOf(unknown, png), TRUSTED)).toMatchObject({ kind: 'image', mime: 'image/png' });
        expect(selectSafeOutputProjection(bundleOf(png, unknown), TRUSTED)).toMatchObject({ kind: 'image', mime: 'image/png' });

        const widget = {
            mime: 'application/vnd.jupyter.widget-view+json',
            data: JSON.stringify({ version_major: 2, version_minor: 0, model_id: 'model-id' }),
            encoding: 'utf8' as const
        };
        expect(selectSafeOutputProjection(bundleOf(widget, fallbackText), TRUSTED)).toMatchObject({
            kind: 'text',
            text: 'safe fallback'
        });
        expect(selectSafeOutputProjection(bundleOf(widget, fallbackText), UNTRUSTED)).toMatchObject({
            kind: 'text',
            text: 'safe fallback'
        });
        expect(selectSafeOutputProjection(bundleOf(widget), TRUSTED)).toMatchObject({
            kind: 'placeholder',
            mime: 'application/vnd.jupyter.widget-view+json',
            reason: 'unsafeMime'
        });

        const jsonBundle = bundleOf({ mime: 'application/json', data: '{"x":1}', encoding: 'utf8' });
        expect(
            selectSafeOutputProjection(bundleOf({ mime: 'application/json', data: 'not json', encoding: 'utf8' }, fallbackText), TRUSTED)
        ).toMatchObject({
            kind: 'text',
            text: 'safe fallback'
        });
        expect(selectSafeOutputProjection(bundleOf(jsonBundle.items[0], fallbackText), UNTRUSTED)).toMatchObject({
            kind: 'text',
            text: 'safe fallback'
        });
        expect(selectSafeOutputProjection(bundleOf(jsonBundle.items[0]), UNTRUSTED)).toMatchObject({
            kind: 'placeholder',
            reason: 'untrusted'
        });
    });

    it('selects passive projections by representation priority regardless of stored MIME order', () => {
        const png = { mime: 'image/png', data: ONE_PIXEL_PNG_BASE64, encoding: 'base64' as const };
        const jpeg = { mime: 'image/jpeg', data: makeMinimalJpeg(12, 8), encoding: 'base64' as const };
        const text = textItem('figure 1');
        const html = textItem('<script>alert(1)</script>', 'text/html');
        const svg = textItem('<svg onload="alert(1)"></svg>', 'image/svg+xml');
        const script = textItem('alert(1)', 'application/javascript');
        const widget = {
            mime: 'application/vnd.jupyter.widget-view+json',
            data: JSON.stringify({ version_major: 2, version_minor: 0, model_id: 'model-id' }),
            encoding: 'utf8' as const
        };
        for (const options of [TRUSTED, UNTRUSTED]) {
            for (const items of [
                [text, png],
                [png, text],
                [html, text, png, svg],
                [widget, png, script],
                [text, jpeg]
            ]) {
                const projection = selectSafeOutputProjection(bundleOf(...items), options);
                expect(projection).toMatchObject({ kind: 'image' });
            }
            expect(selectSafeOutputProjection(bundleOf(text, jpeg), options)).toMatchObject({ kind: 'image', mime: 'image/jpeg' });
            expect(selectSafeOutputProjection(bundleOf(jpeg, text), options)).toMatchObject({ kind: 'image', mime: 'image/jpeg' });
            expect(selectSafeOutputProjection(bundleOf(html, text, svg, script), options)).toMatchObject({
                kind: 'text',
                text: 'figure 1'
            });
            expect(selectSafeOutputProjection(bundleOf(widget, text), options)).toMatchObject({ kind: 'text', text: 'figure 1' });
            expect(selectSafeOutputProjection(bundleOf(png, jpeg, text), options)).toMatchObject({ kind: 'image', mime: 'image/png' });
            expect(selectSafeOutputProjection(bundleOf(jpeg, png, text), options)).toMatchObject({ kind: 'image', mime: 'image/png' });
        }
        expect(selectSafeOutputProjection(bundleOf(html, svg, script), TRUSTED)).toMatchObject({
            kind: 'placeholder',
            reason: 'unsafeMime'
        });
    });

    it('falls through malformed first candidates once without losing later valid alternatives', () => {
        const malformedPng = { mime: 'image/png', data: '%%%not-base64%%%', encoding: 'base64' as const };
        const badHeaderPng = { mime: 'image/png', data: Buffer.from('not a png').toString('base64'), encoding: 'base64' as const };
        const goodPng = { mime: 'image/png', data: ONE_PIXEL_PNG_BASE64, encoding: 'base64' as const };
        const goodJpeg = { mime: 'image/jpeg', data: makeMinimalJpeg(9, 7), encoding: 'base64' as const };
        const text = textItem('fallback text');
        for (const options of [TRUSTED, UNTRUSTED]) {
            expect(selectSafeOutputProjection(bundleOf(malformedPng, goodJpeg, text), options)).toMatchObject({
                kind: 'image',
                mime: 'image/jpeg'
            });
            expect(selectSafeOutputProjection(bundleOf(badHeaderPng, goodPng, text), options)).toMatchObject({
                kind: 'image',
                mime: 'image/png'
            });
            expect(selectSafeOutputProjection(bundleOf(malformedPng, badHeaderPng, goodJpeg, text), options)).toMatchObject({
                kind: 'image',
                mime: 'image/jpeg'
            });
            expect(selectSafeOutputProjection(bundleOf(malformedPng, badHeaderPng, text), options)).toMatchObject({
                kind: 'text',
                text: 'fallback text'
            });
            expect(selectSafeOutputProjection(bundleOf(malformedPng, badHeaderPng), options)).toMatchObject({
                kind: 'placeholder',
                reason: 'invalid'
            });
        }
        // Duplicate MIME types: the first valid duplicate wins, empty/invalid entries are skipped.
        const duplicateFirstBad = selectSafeOutputProjection(bundleOf(badHeaderPng, goodPng), TRUSTED);
        expect(duplicateFirstBad).toMatchObject({ kind: 'image', mime: 'image/png', data: ONE_PIXEL_PNG_BASE64 });
        const emptyMime = { mime: '', data: 'x', encoding: 'utf8' as const };
        expect(selectSafeOutputProjection(bundleOf(emptyMime, text), TRUSTED)).toMatchObject({ kind: 'text', text: 'fallback text' });
    });

    it('keeps display truncation and execution limits separate for the selected representation', () => {
        const png = { mime: 'image/png', data: ONE_PIXEL_PNG_BASE64, encoding: 'base64' as const };
        const text = textItem('long text');
        const limitedImage = selectSafeOutputProjection(bundleOf(text, { ...png, metadata: { outputLimited: true } }), TRUSTED);
        expect(limitedImage).toMatchObject({ kind: 'image', outputLimited: true, displayTruncated: false });
        const limitedTextOnly = selectSafeOutputProjection(bundleOf({ ...text, metadata: { outputLimited: true } }), TRUSTED);
        expect(limitedTextOnly).toMatchObject({ kind: 'text', outputLimited: true, displayTruncated: false });
        const longText = textItem('a'.repeat(NOTEBOOK_OUTPUT_TRUST_LIMITS.maxTextPreviewBytes + 10));
        expect(selectSafeOutputProjection(bundleOf(longText), TRUSTED)).toMatchObject({
            kind: 'text',
            displayTruncated: true,
            outputLimited: false
        });
        expect(selectSafeOutputProjection(bundleOf(longText, png), TRUSTED)).toMatchObject({
            kind: 'image',
            displayTruncated: false,
            outputLimited: false
        });
    });

    it('never mutates deeply frozen input metadata or bytes during projection', () => {
        const png = { mime: 'image/png', data: ONE_PIXEL_PNG_BASE64, encoding: 'base64' as const };
        const items: NotebookOutputTrustBundle['items'] = [
            Object.freeze({ ...textItem('frozen'), metadata: Object.freeze({ outputLimited: false, nested: Object.freeze({ a: 1 }) }) }),
            Object.freeze({ ...png, metadata: Object.freeze({ outputLimited: false }) })
        ];
        const bundle: NotebookOutputTrustBundle = Object.freeze({
            items: Object.freeze(items),
            metadata: Object.freeze({ outputType: 'display_data', outputLimited: false })
        });
        const snapshot = JSON.stringify(bundle);
        for (const options of [TRUSTED, UNTRUSTED]) {
            expect(selectSafeOutputProjection(bundle, options)).toMatchObject({ kind: 'image', mime: 'image/png' });
        }
        expect(JSON.stringify(bundle)).toBe(snapshot);
    });

    it('rejects malformed base64 and malformed image headers and falls back when available', () => {
        const malformedBase64 = { mime: 'image/png', data: '%%%not-base64%%%', encoding: 'base64' as const };
        expect(selectSafeOutputProjection(bundleOf(malformedBase64), UNTRUSTED)).toMatchObject({
            kind: 'placeholder',
            mime: 'image/png',
            reason: 'invalid'
        });
        expect(selectSafeOutputProjection(bundleOf(malformedBase64, textItem('image fallback')), UNTRUSTED)).toMatchObject({
            kind: 'text',
            text: 'image fallback'
        });
        const wrongHeader = Buffer.from('definitely not a png').toString('base64');
        expect(selectSafeOutputProjection(bundleOf({ mime: 'image/png', data: wrongHeader, encoding: 'base64' }), TRUSTED)).toMatchObject({
            kind: 'placeholder',
            reason: 'invalid'
        });
        const utf8Image = { mime: 'image/jpeg', data: 'text', encoding: 'utf8' as const };
        expect(selectSafeOutputProjection(bundleOf(utf8Image), TRUSTED)).toMatchObject({
            kind: 'placeholder',
            reason: 'invalid'
        });
    });

    it('rejects oversized item data and over-cap image dimensions', () => {
        const hugeText = 'a'.repeat(NOTEBOOK_OUTPUT_TRUST_LIMITS.maxItemBytes + 1);
        const oversized = selectSafeOutputProjection(bundleOf(textItem(hugeText)), TRUSTED);
        expect(oversized).toMatchObject({
            kind: 'placeholder',
            mime: 'text/plain',
            reason: 'oversized',
            byteLength: NOTEBOOK_OUTPUT_TRUST_LIMITS.maxItemBytes + 1,
            displayTruncated: false,
            outputLimited: false
        });
        expect(selectSafeOutputProjection(bundleOf(textItem(hugeText), textItem('retry fallback')), TRUSTED)).toMatchObject({
            kind: 'text',
            text: 'retry fallback'
        });

        const hugePng = makePngWithDimensions(5000, 5000);
        const overPixels = selectSafeOutputProjection(bundleOf({ mime: 'image/png', data: hugePng, encoding: 'base64' }), TRUSTED);
        expect(overPixels).toMatchObject({
            kind: 'placeholder',
            mime: 'image/png',
            reason: 'oversized',
            displayTruncated: false
        });
        expect((overPixels as { message: string }).message).toContain('5000x5000');

        const hugeJpeg = makeMinimalJpeg(20000, 20000);
        expect(selectSafeOutputProjection(bundleOf({ mime: 'image/jpeg', data: hugeJpeg, encoding: 'base64' }), TRUSTED)).toMatchObject({
            kind: 'placeholder',
            reason: 'oversized'
        });

        const oversizedBase64 = Buffer.alloc(NOTEBOOK_OUTPUT_TRUST_LIMITS.maxItemBytes + 16).toString('base64');
        expect(
            selectSafeOutputProjection(bundleOf({ mime: 'image/png', data: oversizedBase64, encoding: 'base64' }), TRUSTED)
        ).toMatchObject({
            kind: 'placeholder',
            reason: 'oversized'
        });
    });

    it('bounds JSON depth and node counts', () => {
        const deepJson = `${'['.repeat(25)}0${']'.repeat(25)}`;
        const deep = selectSafeOutputProjection(bundleOf({ mime: 'application/json', data: deepJson, encoding: 'utf8' }), TRUSTED);
        expect(deep).toMatchObject({
            kind: 'placeholder',
            mime: 'application/json',
            reason: 'bounds'
        });
        expect((deep as { message: string }).message).toContain('depth');

        const manyNodesJson = JSON.stringify(new Array(NOTEBOOK_OUTPUT_TRUST_LIMITS.maxJsonNodes + 1).fill(0));
        const nodes = selectSafeOutputProjection(bundleOf({ mime: 'application/json', data: manyNodesJson, encoding: 'utf8' }), TRUSTED);
        expect(nodes).toMatchObject({
            kind: 'placeholder',
            mime: 'application/json',
            reason: 'bounds'
        });
        expect((nodes as { message: string }).message).toContain('node');

        expect(
            selectSafeOutputProjection(
                bundleOf({ mime: 'application/json', data: deepJson, encoding: 'utf8' }, textItem('json fallback')),
                TRUSTED
            )
        ).toMatchObject({
            kind: 'text',
            text: 'json fallback'
        });

        const shallowJson = `${'['.repeat(20)}0${']'.repeat(20)}`;
        expect(
            selectSafeOutputProjection(bundleOf({ mime: 'application/json', data: shallowJson, encoding: 'utf8' }), TRUSTED)
        ).toMatchObject({
            kind: 'json',
            text: shallowJson
        });
    });

    it('keeps HTML, SVG, scripts and command/external links inert and never leaks raw markup', () => {
        const htmlData =
            '<script>alert("x")</script><a href="command:nuke.run">run</a><img src="https://evil.example/x.png" onerror="alert(1)">';
        const htmlBundle = bundleOf(textItem(htmlData, 'text/html'));
        for (const options of [TRUSTED, TRUSTED_WITH_GESTURE, UNTRUSTED]) {
            const projection = selectSafeOutputProjection(htmlBundle, options);
            expect(projection.kind).toBe('placeholder');
            if (projection.kind === 'placeholder') {
                expect(projection.reason).toBe('unsafeMime');
                expect(projection.mime).toBe('text/html');
                expect(projection.byteLength).toBe(Buffer.byteLength(htmlData, 'utf8'));
                expect(projection.message).toContain('text/html');
                expect(projection.message).toContain(`${Buffer.byteLength(htmlData, 'utf8')} bytes`);
                expect(projection.message).not.toContain('<script');
                expect(projection.message).not.toContain('command:');
                expect(projection.message).not.toContain('evil.example');
                expect(projection.message).not.toContain('onerror');
            }
        }
        const svgData = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><a href="javascript:alert(2)">x</a></svg>';
        const svgProjection = selectSafeOutputProjection(bundleOf(textItem(svgData, 'image/svg+xml')), TRUSTED);
        expect(svgProjection).toMatchObject({ kind: 'placeholder', mime: 'image/svg+xml', reason: 'unsafeMime' });
        expect((svgProjection as { message: string }).message).not.toContain('<svg');
        expect((svgProjection as { message: string }).message).not.toContain('javascript:');

        for (const mime of ['application/javascript', 'text/javascript', 'application/ecmascript', 'text/vbscript']) {
            expect(selectSafeOutputProjection(bundleOf(textItem('alert(1)', mime)), TRUSTED)).toMatchObject({
                kind: 'placeholder',
                mime,
                reason: 'unsafeMime'
            });
        }
        expect(selectSafeOutputProjection(bundleOf(textItem(htmlData, 'text/html'), textItem('text fallback')), TRUSTED)).toMatchObject({
            kind: 'text',
            text: 'text fallback'
        });
    });

    it('keeps unknown MIME unchanged in the original document and displays only an inert placeholder', () => {
        const bundle: NotebookOutputTrustBundle = {
            items: [
                {
                    mime: 'application/vnd.example.custom+json',
                    data: '{"secretish":"<script>x</script>"}',
                    encoding: 'utf8',
                    metadata: { source: 'unknown' }
                }
            ],
            metadata: { outputType: 'display_data' }
        };
        const snapshot = JSON.parse(JSON.stringify(bundle));
        const projection = selectSafeOutputProjection(bundle, TRUSTED);
        expect(bundle).toEqual(snapshot);
        expect(projection).toMatchObject({
            kind: 'placeholder',
            mime: 'application/vnd.example.custom+json',
            reason: 'unsupported'
        });
        if (projection.kind === 'placeholder') {
            expect(projection.message).toContain('application/vnd.example.custom+json');
            expect(projection.message).not.toContain('<script>');
            expect(projection.message).not.toContain('secretish');
        }
        expect(selectSafeOutputProjection(bundle, UNTRUSTED)).toMatchObject({
            kind: 'placeholder',
            mime: 'application/vnd.example.custom+json'
        });
    });

    it('formats native and saved error payloads without changing the original output or repeating the exception', () => {
        const message = "No module named 'pyne'";
        const lines = [
            '\x1b[31m----------\x1b[0m',
            'Cell In[3], line 1',
            '----> 1 import pyne',
            '\x1b[31mModuleNotFoundError\x1b[0m: ' + message
        ];
        for (const payload of [
            { name: 'ModuleNotFoundError', message, stack: lines.join('\n') },
            { ename: 'ModuleNotFoundError', evalue: message, traceback: lines }
        ]) {
            const data = JSON.stringify(payload);
            const bundle = bundleOf(textItem(data, ERROR_MIME));
            for (const trust of [TRUSTED, UNTRUSTED]) {
                expect(selectSafeOutputProjection(bundle, trust)).toMatchObject({
                    kind: 'text',
                    text: "Cell In[3], line 1\n----> 1 import pyne\nModuleNotFoundError: No module named 'pyne'",
                    byteLength: new TextEncoder().encode(data).length
                });
            }
            expect(bundle.items[0].data).toBe(data);
        }
    });

    it('keeps short failures, literal escape examples and unstructured output readable', () => {
        const error = (value: string) => selectSafeOutputProjection(bundleOf(textItem(value, 'application/vnd.jupyter.error')), UNTRUSTED);
        expect(error('{"ename":"ValueError","evalue":"negative","traceback":[]}')).toMatchObject({ text: 'ValueError: negative' });
        expect(error('{"name":"Error","message":"bad","stack":"line 1"}')).toMatchObject({ text: 'line 1\nError: bad' });
        expect(error('{\x1b[31mfailed\x1b[0m')).toMatchObject({ text: '{failed' });
        expect(error('{"unknown":true}')).toMatchObject({ text: '{"unknown":true}' });
        const literal = '{"name":"Example","stack":"\\u001b[31m"}';
        expect(selectSafeOutputProjection(bundleOf(textItem(literal)), TRUSTED)).toMatchObject({ text: literal });
        const stream = '\x1b]8;;https://example.org\x07\x1b[32mλ\x1b[0m\x1b]8;;\x07\n';
        expect(selectSafeOutputProjection(bundleOf(textItem(stream, STDOUT_MIME)), TRUSTED)).toMatchObject({ text: 'λ\n' });
    });

    it('preserves traceback, stdout/stderr aliases, Unicode and CRLF exactly', () => {
        const traceback = 'Traceback (most recent call last):\r\n  File "<cell>", line 1\r\nValueError: λ failed 💥\r\n';
        const errorBundle = bundleOf(textItem(traceback, ERROR_MIME));
        expect(selectSafeOutputProjection(errorBundle, UNTRUSTED)).toMatchObject({
            kind: 'text',
            mime: ERROR_MIME,
            text: traceback,
            displayTruncated: false,
            outputLimited: false
        });
        const stdout = 'out λ\r\n';
        expect(selectSafeOutputProjection(bundleOf(textItem(stdout, 'application/vnd.jupyter.stdout')), UNTRUSTED)).toMatchObject({
            kind: 'text',
            mime: STDOUT_MIME,
            text: stdout
        });
        const stderr = 'err β\r\n';
        expect(selectSafeOutputProjection(bundleOf(textItem(stderr, 'application/vnd.jupyter.stderr')), TRUSTED)).toMatchObject({
            kind: 'text',
            mime: STDERR_MIME,
            text: stderr
        });
    });

    it('truncates text previews at 64KiB without splitting UTF-8 and distinguishes display truncation from outputLimited', () => {
        const longGreek = 'λ'.repeat(Math.ceil((NOTEBOOK_OUTPUT_TRUST_LIMITS.maxTextPreviewBytes * 2) / 2));
        const projection = selectSafeOutputProjection(bundleOf(textItem(longGreek)), TRUSTED);
        expect(projection).toMatchObject({
            kind: 'text',
            displayTruncated: true,
            outputLimited: false
        });
        if (projection.kind === 'text') {
            expect(projection.previewByteLength).toBeLessThanOrEqual(NOTEBOOK_OUTPUT_TRUST_LIMITS.maxTextPreviewBytes);
            expect(projection.byteLength).toBeGreaterThan(NOTEBOOK_OUTPUT_TRUST_LIMITS.maxTextPreviewBytes);
            expect(projection.text.length).toBeGreaterThan(0);
            expect(Array.from(projection.text).every((char) => char === 'λ')).toBe(true);
            expect(projection.text).not.toContain('\ufffd');
        }

        const executionLimited = selectSafeOutputProjection({ items: [textItem('short')], metadata: { outputLimited: true } }, TRUSTED);
        expect(executionLimited).toMatchObject({
            kind: 'text',
            text: 'short',
            displayTruncated: false,
            outputLimited: true
        });
        const itemLimited = selectSafeOutputProjection(bundleOf({ ...textItem('short'), metadata: { outputLimited: true } }), UNTRUSTED);
        expect(itemLimited).toMatchObject({ displayTruncated: false, outputLimited: true });

        const bigJson = JSON.stringify({ payload: 'a'.repeat(NOTEBOOK_OUTPUT_TRUST_LIMITS.maxTextPreviewBytes + 100) });
        const jsonProjection = selectSafeOutputProjection(bundleOf({ mime: 'application/json', data: bigJson, encoding: 'utf8' }), TRUSTED);
        expect(jsonProjection).toMatchObject({
            kind: 'json',
            displayTruncated: true,
            outputLimited: false
        });
        if (jsonProjection.kind === 'json') {
            expect(jsonProjection.previewByteLength).toBeLessThanOrEqual(NOTEBOOK_OUTPUT_TRUST_LIMITS.maxTextPreviewBytes);
        }
    });

    it('returns an inert invalid placeholder for empty or malformed bundles', () => {
        expect(selectSafeOutputProjection({ items: [] }, TRUSTED)).toMatchObject({
            kind: 'placeholder',
            reason: 'invalid',
            displayTruncated: false,
            outputLimited: false
        });
        expect(selectSafeOutputProjection({ items: [{} as never] }, TRUSTED)).toMatchObject({
            kind: 'placeholder',
            reason: 'invalid'
        });
        expect(selectSafeOutputProjection(undefined as unknown as NotebookOutputTrustBundle, TRUSTED)).toMatchObject({
            kind: 'placeholder',
            reason: 'invalid'
        });
        expect(selectSafeOutputProjection({ items: [textItem('x')], metadata: { outputLimited: true } }, TRUSTED)).toMatchObject({
            kind: 'text'
        });
        expect(selectSafeOutputProjection({ items: [textItem('x')], metadata: { outputLimited: true } }, TRUSTED)).toMatchObject({
            outputLimited: true
        });
    });
});

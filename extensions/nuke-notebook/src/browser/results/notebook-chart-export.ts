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

/**
 * Explicit local SVG -> PNG export for Notebook charts.
 *
 * No network, server, plotting library or saved notebook data is touched: the
 * already-rendered SVG is cloned, its computed paint/font styles are inlined,
 * a theme-aware background is added, and the browser canvas encodes a PNG
 * download. Exported figures also carry a real title when the inline card
 * shows it outside the SVG, plus a series legend so standalone scientific
 * images stay interpretable. Failure returns a bounded message instead of
 * throwing.
 */

import { chartExportFilename } from './notebook-chart-interaction';

export type ChartPngExportResult =
    { readonly ok: true; readonly filename: string; readonly message: string } | { readonly ok: false; readonly message: string };

export interface ChartExportLegendItem {
    readonly label: string;
    readonly seriesIndex: number;
    readonly dash?: string;
    readonly marker?: boolean;
    readonly bar?: boolean;
}

export interface ChartPngExportOptions {
    readonly title?: string;
    /** Title-band wording override (for example the applied comparison pair); `title` still names the file. */
    readonly exportLabel?: string;
    readonly width: number;
    readonly height: number;
    readonly background?: string;
    /** Prepend the title when the host card shows it outside the SVG (inline cards). */
    readonly includeTitle?: boolean;
    /** Series legend appended below the chart so standalone figures stay interpretable. */
    readonly legend?: readonly ChartExportLegendItem[];
}

export interface ChartExportLegendPlacement {
    readonly item: ChartExportLegendItem;
    readonly label: string;
    readonly x: number;
    readonly rowTop: number;
    readonly textX: number;
    readonly textBaseline: number;
}

export interface ChartExportLayout {
    readonly width: number;
    readonly chartHeight: number;
    readonly totalHeight: number;
    readonly titleText?: string;
    /** Wrapped title lines so long applied-pair labels stay complete in narrow exports. */
    readonly titleLines?: readonly string[];
    readonly titleBandHeight: number;
    readonly legendBandHeight: number;
    readonly legend: readonly ChartExportLegendPlacement[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const EXPORT_PADDING = 16;
const TITLE_BAND_HEIGHT = 30;
const TITLE_LINE_HEIGHT = 18;
const TITLE_FONT_SIZE = 14;
const LEGEND_FONT_SIZE = 12;
const LEGEND_ROW_HEIGHT = 21;
const LEGEND_START_GAP = 10;
const LEGEND_BOTTOM_PAD = 6;
const LEGEND_SWATCH_WIDTH = 30;
const LEGEND_SWATCH_GAP = 6;
const LEGEND_ITEM_GAP = 14;
const MAX_TITLE_LENGTH = 160;
const MAX_LEGEND_LABEL_LENGTH = 80;
const FALLBACK_SERIES_PALETTE = ['#3794ff', '#d18616', '#388a34', '#b180d7', '#e51400', '#e5ba00'] as const;
const FALLBACK_FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", sans-serif';

const EXPORT_STYLE_PROPERTIES = [
    'fill',
    'fill-opacity',
    'stroke',
    'stroke-width',
    'stroke-dasharray',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-opacity',
    'opacity',
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'letter-spacing',
    'text-anchor',
    'dominant-baseline',
    'visibility'
] as const;

function finitePositive(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function normalizeLabel(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

function truncateLabel(text: string, maxChars: number): string {
    if (text.length <= maxChars) {
        return text;
    }
    if (maxChars <= 1) {
        return '…';
    }
    return `${text.slice(0, maxChars - 1)}…`;
}

/** Word-wrap a normalized title; joining the lines with spaces restores the original text. */
function wrapTitleLines(text: string, maxChars: number): string[] {
    const lines: string[] = [];
    let current = '';
    for (const word of text.split(' ')) {
        const candidate = current ? `${current} ${word}` : word;
        if (candidate.length <= maxChars) {
            current = candidate;
            continue;
        }
        if (current) {
            lines.push(current);
            current = '';
        }
        if (word.length <= maxChars) {
            current = word;
            continue;
        }
        let remaining = word;
        while (remaining.length > maxChars) {
            lines.push(remaining.slice(0, maxChars));
            remaining = remaining.slice(maxChars);
        }
        current = remaining;
    }
    if (current) {
        lines.push(current);
    }
    return lines;
}

/** Compute the exported figure dimensions and legend/title placement before DOM assembly. */
export function planChartExportLayout(options: ChartPngExportOptions): ChartExportLayout {
    const width = finitePositive(options.width, 560);
    const chartHeight = finitePositive(options.height, 260);
    const titleSource = options.exportLabel !== undefined ? options.exportLabel : options.title;
    const rawTitle = options.includeTitle === true && typeof titleSource === 'string' ? normalizeLabel(titleSource) : '';
    const maxTitleChars = Math.max(12, Math.floor(Math.max(80, width - EXPORT_PADDING * 2) / (TITLE_FONT_SIZE * 0.58)));
    const titleText = rawTitle ? truncateLabel(rawTitle, MAX_TITLE_LENGTH) : undefined;
    const titleLines = titleText ? wrapTitleLines(titleText, maxTitleChars) : undefined;
    const titleBandHeight = titleLines ? Math.max(TITLE_BAND_HEIGHT, titleLines.length * TITLE_LINE_HEIGHT + 12) : 0;
    const contentWidth = Math.max(80, width - EXPORT_PADDING * 2);
    const maxLabelChars = Math.max(8, Math.floor((contentWidth - LEGEND_SWATCH_WIDTH - LEGEND_SWATCH_GAP) / (LEGEND_FONT_SIZE * 0.56)));
    const rawLegend = Array.isArray(options.legend)
        ? options.legend.filter((item): item is ChartExportLegendItem => !!item && typeof item.label === 'string')
        : [];
    const placements: ChartExportLegendPlacement[] = [];
    let row = 0;
    let x = EXPORT_PADDING;
    for (const item of rawLegend) {
        const normalized = normalizeLabel(item.label) || 'Series';
        const label = truncateLabel(normalized, Math.min(MAX_LEGEND_LABEL_LENGTH, maxLabelChars));
        const textWidth = Math.min(
            Math.max(12, contentWidth - LEGEND_SWATCH_WIDTH - LEGEND_SWATCH_GAP),
            Math.max(12, label.length * LEGEND_FONT_SIZE * 0.56)
        );
        const itemWidth = LEGEND_SWATCH_WIDTH + LEGEND_SWATCH_GAP + textWidth;
        if (x > EXPORT_PADDING && x + itemWidth > width - EXPORT_PADDING) {
            row += 1;
            x = EXPORT_PADDING;
        }
        const rowTop = titleBandHeight + chartHeight + LEGEND_START_GAP + row * LEGEND_ROW_HEIGHT;
        placements.push({
            item: { ...item, label },
            label,
            x,
            rowTop,
            textX: x + LEGEND_SWATCH_WIDTH + LEGEND_SWATCH_GAP,
            textBaseline: rowTop + 14
        });
        x += itemWidth + LEGEND_ITEM_GAP;
    }
    const legendBandHeight = placements.length > 0 ? LEGEND_START_GAP + (row + 1) * LEGEND_ROW_HEIGHT + LEGEND_BOTTOM_PAD : 0;
    return {
        width,
        chartHeight,
        totalHeight: titleBandHeight + chartHeight + legendBandHeight,
        ...(titleText ? { titleText } : {}),
        ...(titleLines ? { titleLines } : {}),
        titleBandHeight,
        legendBandHeight,
        legend: placements
    };
}

function resolveChartBackground(svg: SVGSVGElement): string {
    let node: Element | null = svg.parentElement;
    while (node) {
        const background = getComputedStyle(node).backgroundColor;
        if (background && background !== 'transparent' && !/rgba\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(background)) {
            return background;
        }
        node = node.parentElement;
    }
    const dark =
        typeof document !== 'undefined' &&
        (document.body.classList.contains('theia-dark') || document.documentElement.classList.contains('theia-dark'));
    return dark ? '#1e1e1e' : '#fdfcf9';
}

function isDarkBackground(background: string): boolean {
    const trimmed = background.trim();
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
    if (hex) {
        const value = hex[1].length === 3 ? hex[1].replace(/./g, (char) => `${char}${char}`) : hex[1];
        const red = parseInt(value.slice(0, 2), 16);
        const green = parseInt(value.slice(2, 4), 16);
        const blue = parseInt(value.slice(4, 6), 16);
        return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 < 0.5;
    }
    const rgb = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(trimmed);
    if (rgb) {
        const red = Number(rgb[1]);
        const green = Number(rgb[2]);
        const blue = Number(rgb[3]);
        return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 < 0.5;
    }
    return false;
}

function safeComputedStyle(element: Element | null | undefined): CSSStyleDeclaration | undefined {
    if (!element || typeof getComputedStyle !== 'function') {
        return undefined;
    }
    try {
        return getComputedStyle(element);
    } catch {
        return undefined;
    }
}

function findStyleElement(svg: SVGSVGElement, selector: string): Element | undefined {
    try {
        const inside = svg.querySelector(selector);
        if (inside) {
            return inside;
        }
        const scope = svg.closest('.nuke-notebook-workbench-inline-chart') ?? svg.closest('.nuke-notebook-chart') ?? svg.parentElement;
        return scope?.querySelector(selector) ?? undefined;
    } catch {
        return undefined;
    }
}

function validPaint(value: string | undefined | null): string | undefined {
    if (!value) {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed === 'none' || trimmed === 'transparent' || /^rgba?\(\s*0,\s*0,\s*0,\s*0\s*\)$/.test(trimmed)) {
        return undefined;
    }
    return trimmed;
}

function colorFromComputed(element: Element | undefined, computed: CSSStyleDeclaration | undefined): string | undefined {
    if (!computed) {
        return undefined;
    }
    const tag = element?.tagName?.toLowerCase();
    if (tag === 'text' || tag === 'tspan' || tag === 'g' || tag === 'svg') {
        return validPaint(computed.fill) ?? validPaint(computed.color);
    }
    return validPaint(computed.color) ?? validPaint(computed.fill);
}

function resolveTextStyle(
    svg: SVGSVGElement,
    selectors: readonly string[],
    fallbackColor: string
): { readonly color: string; readonly fontFamily: string } {
    for (const selector of selectors) {
        const element = findStyleElement(svg, selector);
        const computed = safeComputedStyle(element);
        const color = colorFromComputed(element, computed);
        if (color) {
            const fontFamily = computed?.fontFamily?.trim();
            return {
                color,
                fontFamily: fontFamily && fontFamily.length <= 200 ? fontFamily : FALLBACK_FONT_FAMILY
            };
        }
    }
    return { color: fallbackColor, fontFamily: FALLBACK_FONT_FAMILY };
}

export interface ChartSeriesPaintSample {
    readonly tagName: string;
    readonly fill?: string;
    readonly stroke?: string;
}

/** Choose a series swatch color from the mark geometry that actually carries paint. */
export function pickSeriesColor(samples: readonly ChartSeriesPaintSample[]): string | undefined {
    let strokeColor: string | undefined;
    for (const sample of samples) {
        const tag = sample.tagName.toLowerCase();
        if (tag === 'rect' || tag === 'circle') {
            const fill = validPaint(sample.fill);
            if (fill) {
                return fill;
            }
        } else if (tag === 'line' || tag === 'polyline' || tag === 'path') {
            const stroke = validPaint(sample.stroke);
            if (stroke && !strokeColor) {
                strokeColor = stroke;
            }
        }
    }
    return strokeColor;
}

/**
 * Resolve the fill inlined into an exported SVG. Trace lines are always
 * unfilled, while bars and markers keep their own series fill (falling back to
 * the stroke color only if the computed fill is unavailable).
 */
export function chartExportFillValue(
    tagName: string,
    classNames: readonly string[],
    computedFill: string | undefined,
    computedStroke: string | undefined
): string {
    const tag = tagName.toLowerCase();
    const isSeries = classNames.includes('nuke-notebook-chart-series') || classNames.includes('nuke-notebook-chart-bar');
    if (tag === 'polyline' || (tag === 'line' && classNames.includes('nuke-notebook-chart-series'))) {
        return 'none';
    }
    if (isSeries && (tag === 'rect' || tag === 'circle')) {
        return validPaint(computedFill) ?? validPaint(computedStroke) ?? 'none';
    }
    return validPaint(computedFill) ?? 'none';
}

function resolveSeriesColor(svg: SVGSVGElement, index: number): string {
    const marks = Array.from(svg.querySelectorAll(`.nuke-notebook-chart-series-${index % 6}`));
    const samples = marks.map((mark) => {
        const computed = safeComputedStyle(mark);
        return {
            tagName: mark.tagName,
            ...(computed?.fill !== undefined ? { fill: computed.fill } : {}),
            ...(computed?.stroke !== undefined ? { stroke: computed.stroke } : {})
        };
    });
    return pickSeriesColor(samples) ?? FALLBACK_SERIES_PALETTE[index % FALLBACK_SERIES_PALETTE.length];
}

function inlineComputedStyles(source: Element, target: Element): void {
    if (!(target instanceof SVGElement || target instanceof HTMLElement)) {
        return;
    }
    const computed = getComputedStyle(source);
    const tagName = source.tagName?.toLowerCase() ?? '';
    const classNames = Array.from(source.classList ?? []);
    for (const property of EXPORT_STYLE_PROPERTIES) {
        if (property === 'fill') {
            target.style.setProperty(
                'fill',
                chartExportFillValue(tagName, classNames, computed.getPropertyValue('fill'), computed.getPropertyValue('stroke'))
            );
            continue;
        }
        const value = computed.getPropertyValue(property);
        if (value) {
            target.style.setProperty(property, value);
        }
    }
    const sourceChildren = Array.from(source.children);
    const targetChildren = Array.from(target.children);
    for (let index = 0; index < sourceChildren.length && index < targetChildren.length; index += 1) {
        inlineComputedStyles(sourceChildren[index], targetChildren[index]);
    }
}

/** Clone the SVG into a standalone document with inline paint/font styles, title and legend. */
export function buildExportableChartSvg(svg: SVGSVGElement, options: ChartPngExportOptions): SVGSVGElement {
    const layout = planChartExportLayout(options);
    const documentRef = svg.ownerDocument;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    const sourceElements = [svg, ...Array.from(svg.querySelectorAll('*'))];
    const targetElements = [clone, ...Array.from(clone.querySelectorAll('*'))];
    for (let index = 0; index < sourceElements.length && index < targetElements.length; index += 1) {
        inlineComputedStyles(sourceElements[index], targetElements[index]);
    }
    clone.querySelectorAll('[data-chart-export-exclude="true"]').forEach((element) => element.remove());

    const background = options.background ?? resolveChartBackground(svg);
    const dark = isDarkBackground(background);
    const titleStyle = resolveTextStyle(
        svg,
        ['.nuke-notebook-chart-title', '.nuke-notebook-workbench-output-title', '.nuke-notebook-chart-label'],
        dark ? '#e6e6e6' : '#1f2328'
    );
    const legendStyle = resolveTextStyle(
        svg,
        ['.nuke-notebook-chart-legend-label', '.nuke-notebook-chart-tick'],
        dark ? '#c7c7c7' : '#5f6368'
    );

    const backgroundRect = documentRef.createElementNS(SVG_NS, 'rect');
    backgroundRect.setAttribute('x', '0');
    backgroundRect.setAttribute('y', '0');
    backgroundRect.setAttribute('width', String(layout.width));
    backgroundRect.setAttribute('height', String(layout.totalHeight));
    backgroundRect.setAttribute('fill', background);

    const contentGroup = documentRef.createElementNS(SVG_NS, 'g');
    if (layout.titleBandHeight > 0) {
        contentGroup.setAttribute('transform', `translate(0 ${layout.titleBandHeight})`);
    }
    const defsNodes: ChildNode[] = [];
    for (const child of Array.from(clone.childNodes)) {
        if (child.nodeType === 1 && (child as Element).tagName.toLowerCase() === 'defs') {
            defsNodes.push(child);
        } else {
            contentGroup.appendChild(child);
        }
    }

    clone.setAttribute('xmlns', SVG_NS);
    clone.setAttribute('width', String(layout.width));
    clone.setAttribute('height', String(layout.totalHeight));
    clone.setAttribute('viewBox', `0 0 ${layout.width} ${layout.totalHeight}`);
    while (clone.firstChild) {
        clone.removeChild(clone.firstChild);
    }
    clone.appendChild(backgroundRect);
    for (const defs of defsNodes) {
        clone.appendChild(defs);
    }
    clone.appendChild(contentGroup);

    if (layout.titleLines && layout.titleLines.length > 0) {
        layout.titleLines.forEach((lineText, index) => {
            const title = documentRef.createElementNS(SVG_NS, 'text');
            title.setAttribute('class', 'nuke-notebook-chart-export-title');
            title.setAttribute('x', String(EXPORT_PADDING));
            title.setAttribute('y', String(20 + index * TITLE_LINE_HEIGHT));
            title.style.setProperty('fill', titleStyle.color);
            title.style.setProperty('font-family', titleStyle.fontFamily);
            title.style.setProperty('font-size', `${TITLE_FONT_SIZE}px`);
            title.style.setProperty('font-weight', '650');
            title.textContent = lineText;
            clone.appendChild(title);
        });
    }

    if (layout.legend.length > 0) {
        const legendGroup = documentRef.createElementNS(SVG_NS, 'g');
        legendGroup.setAttribute('class', 'nuke-notebook-chart-export-legend');
        for (const placement of layout.legend) {
            const itemGroup = documentRef.createElementNS(SVG_NS, 'g');
            itemGroup.setAttribute('transform', `translate(${placement.x} ${placement.rowTop})`);
            const color = resolveSeriesColor(svg, placement.item.seriesIndex);
            if (placement.item.bar) {
                const swatch = documentRef.createElementNS(SVG_NS, 'rect');
                swatch.setAttribute('x', '5');
                swatch.setAttribute('y', '4');
                swatch.setAttribute('width', '20');
                swatch.setAttribute('height', '11');
                swatch.setAttribute('rx', '1');
                swatch.style.setProperty('fill', color);
                swatch.style.setProperty('stroke', 'none');
                itemGroup.appendChild(swatch);
            } else {
                const line = documentRef.createElementNS(SVG_NS, 'line');
                line.setAttribute('x1', '1');
                line.setAttribute('y1', '10');
                line.setAttribute('x2', '29');
                line.setAttribute('y2', '10');
                line.style.setProperty('stroke', color);
                line.style.setProperty('stroke-width', '2');
                line.style.setProperty('stroke-linecap', 'round');
                line.style.setProperty('fill', 'none');
                if (placement.item.dash) {
                    line.setAttribute('stroke-dasharray', placement.item.dash);
                }
                itemGroup.appendChild(line);
                if (placement.item.marker) {
                    const marker = documentRef.createElementNS(SVG_NS, 'circle');
                    marker.setAttribute('cx', '15');
                    marker.setAttribute('cy', '10');
                    marker.setAttribute('r', '3');
                    marker.style.setProperty('fill', color);
                    marker.style.setProperty('stroke', 'none');
                    itemGroup.appendChild(marker);
                }
            }
            const text = documentRef.createElementNS(SVG_NS, 'text');
            text.setAttribute('x', '36');
            text.setAttribute('y', '14');
            text.style.setProperty('fill', legendStyle.color);
            text.style.setProperty('font-family', legendStyle.fontFamily);
            text.style.setProperty('font-size', `${LEGEND_FONT_SIZE}px`);
            text.textContent = placement.label;
            itemGroup.appendChild(text);
            legendGroup.appendChild(itemGroup);
        }
        clone.appendChild(legendGroup);
    }

    return clone;
}

function downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    const revoke = (): void => URL.revokeObjectURL(url);
    if (typeof setTimeout === 'function') {
        setTimeout(revoke, 1_000);
    } else {
        revoke();
    }
}

/** Render the local SVG to a PNG image and download it. */
export async function exportChartSvgAsPng(svg: SVGSVGElement, options: ChartPngExportOptions): Promise<ChartPngExportResult> {
    if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
        return { ok: false, message: 'Chart image export is unavailable in this environment.' };
    }
    const width = Math.round(finitePositive(options.width, 560));
    const height = Math.round(finitePositive(options.height, 260));
    const normalizedOptions: ChartPngExportOptions = { ...options, width, height };
    const layout = planChartExportLayout(normalizedOptions);
    const filename = chartExportFilename(options.title);
    try {
        const exportable = buildExportableChartSvg(svg, normalizedOptions);
        const serialized = new XMLSerializer().serializeToString(exportable);
        const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
        const svgUrl = URL.createObjectURL(svgBlob);
        try {
            const image = new Image();
            const loaded = new Promise<void>((resolve, reject) => {
                image.onload = () => resolve();
                image.onerror = () => reject(new Error('Chart image could not be rasterized.'));
            });
            image.src = svgUrl;
            await loaded;
            const scale = Math.min(2, 2400 / Math.max(width, layout.totalHeight));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(width * Math.max(1, scale)));
            canvas.height = Math.max(1, Math.round(layout.totalHeight * Math.max(1, scale)));
            const context = canvas.getContext('2d');
            if (!context) {
                return { ok: false, message: 'Chart image export could not create a drawing surface.' };
            }
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
            if (!blob) {
                return { ok: false, message: 'Chart image export could not encode a PNG.' };
            }
            downloadBlob(blob, filename);
            return { ok: true, filename, message: `Exported ${filename}.` };
        } finally {
            URL.revokeObjectURL(svgUrl);
        }
    } catch {
        return { ok: false, message: 'Chart image export failed; the chart is still visible in the notebook.' };
    }
}

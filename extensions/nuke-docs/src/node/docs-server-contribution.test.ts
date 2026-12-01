import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { DocsServerContribution } from './docs-server-contribution';

interface FakeResponse {
    statusCode: number;
    body: unknown;
    status(code: number): FakeResponse;
    json(body: unknown): FakeResponse;
}

type RouteHandler = (request: { query: Record<string, unknown> }, response: FakeResponse) => void;

function makeResponse(): FakeResponse {
    const response: FakeResponse = {
        statusCode: 200,
        body: undefined,
        status(code: number): FakeResponse {
            response.statusCode = code;
            return response;
        },
        json(body: unknown): FakeResponse {
            response.body = body;
            return response;
        }
    };
    return response;
}

describe('docs AI endpoints', () => {
    it('serves search/read JSON and keeps 400/404 handling', () => {
        const appProjectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-docs-server-'));
        const previousProjectPath = process.env.THEIA_APP_PROJECT_PATH;
        process.env.THEIA_APP_PROJECT_PATH = appProjectPath;
        try {
            fs.mkdirSync(path.join(appProjectPath, 'docs'), { recursive: true });
            fs.writeFileSync(path.join(appProjectPath, 'docs', 'guide.md'), '# Guide\n\nA needle in the body.\n', 'utf-8');

            const routes = new Map<string, RouteHandler>();
            const app = {
                get(route: string, handler: RouteHandler): void {
                    routes.set(route, handler);
                }
            };
            new DocsServerContribution().configure(app as unknown as Parameters<DocsServerContribution['configure']>[0]);

            expect([...routes.keys()]).toEqual(
                expect.arrayContaining([
                    '/docs-api/nav',
                    '/docs-api/content',
                    '/docs-api/file',
                    '/docs-api/search',
                    '/docs-api/ai/search',
                    '/docs-api/ai/read'
                ])
            );

            const search = routes.get('/docs-api/ai/search');
            expect(search).toBeDefined();
            const searchResponse = makeResponse();
            search?.({ query: { query: 'needle' } }, searchResponse);
            expect(searchResponse.statusCode).toBe(200);
            expect(searchResponse.body).toMatchObject({
                ok: true,
                query: 'needle',
                results: [{ path: '/product/guide.md' }]
            });

            const emptySearch = makeResponse();
            search?.({ query: { query: '   ' } }, emptySearch);
            expect(emptySearch.statusCode).toBe(400);
            expect(emptySearch.body).toMatchObject({ ok: false, status: 400 });

            const traversalSearch = makeResponse();
            search?.({ query: { query: 'needle', domain: '../product' } }, traversalSearch);
            expect(traversalSearch.statusCode).toBe(400);

            const read = routes.get('/docs-api/ai/read');
            expect(read).toBeDefined();
            const readResponse = makeResponse();
            read?.({ query: { path: '/product/guide.md' } }, readResponse);
            expect(readResponse.statusCode).toBe(200);
            expect(readResponse.body).toMatchObject({
                ok: true,
                title: 'Guide',
                path: '/product/guide.md',
                content: '# Guide\n\nA needle in the body.\n'
            });

            const missingRead = makeResponse();
            read?.({ query: { path: '/product/missing.md' } }, missingRead);
            expect(missingRead.statusCode).toBe(404);
            expect(missingRead.body).toMatchObject({ ok: false, status: 404 });

            const traversalRead = makeResponse();
            read?.({ query: { path: '/product/../guide.md' } }, traversalRead);
            expect(traversalRead.statusCode).toBe(400);

            const legacySearch = routes.get('/docs-api/search');
            const legacyResponse = makeResponse();
            legacySearch?.({ query: { q: 'needle' } }, legacyResponse);
            expect(legacyResponse.statusCode).toBe(200);
            expect(legacyResponse.body).toEqual([
                { title: 'Guide', path: '/product/guide.md', snippet: expect.stringContaining('needle') }
            ]);
        } finally {
            if (previousProjectPath === undefined) {
                delete process.env.THEIA_APP_PROJECT_PATH;
            } else {
                process.env.THEIA_APP_PROJECT_PATH = previousProjectPath;
            }
            fs.rmSync(appProjectPath, { recursive: true, force: true });
        }
    });
});

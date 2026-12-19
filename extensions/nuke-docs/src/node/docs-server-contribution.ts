import { injectable } from '@theia/core/shared/inversify';
import { BackendApplicationContribution } from '@theia/core/lib/node';
import * as express from '@theia/core/shared/express';
import * as fs from 'fs';
import * as path from 'path';
import { DocsAiService } from './docs-ai-service';
import { docsDirectoryLabel, docsDirectoryOrder, docsRootLabel, filterDocsPaths, orderDocsRoots, readDocsExtensionSet } from './docs-nav';

export interface DocsNavItem {
    title: string;
    path: string;
    /** Curated sort rank for standard subdirectories such as user/dev. */
    order?: number;
    children?: DocsNavItem[];
}

export interface SearchResult {
    title: string;
    path: string;
    snippet: string;
}

@injectable()
export class DocsServerContribution implements BackendApplicationContribution {
    protected searchIndex: SearchResult[] = [];
    /** Read-only AI search/read over the same build-visible roots as nav. */
    protected aiService: DocsAiService = new DocsAiService({});

    configure(app: express.Application): void {
        const appProjectPath = process.env.THEIA_APP_PROJECT_PATH || process.cwd();
        const devRoot = path.resolve(appProjectPath, '..', '..');

        const findDocsDir = (name: string): string | undefined => {
            const candidates = [
                path.resolve(appProjectPath, 'extensions', name, 'docs'),
                path.resolve(appProjectPath, 'node_modules', name, 'docs'),
                path.resolve(devRoot, 'extensions', name, 'docs')
            ];
            return candidates.find((c) => fs.existsSync(c));
        };

        const productDocs =
            [path.resolve(appProjectPath, 'docs'), path.resolve(devRoot, 'docs')].find((c) => fs.existsSync(c)) ||
            path.resolve(devRoot, 'docs');

        const rawPaths: Record<string, string> = {
            '/product': productDocs
        };

        // Serve every extension that ships a docs folder. The hardcoded lookup
        // below keeps installed extensions working from node_modules, while the
        // directory scan picks up new extensions without editing this file.
        const preferredOrder = ['nuke-core', 'nuke-visualizer', 'openmc-studio', 'nuke-cad'];
        for (const name of preferredOrder) {
            const dir = findDocsDir(name) || path.resolve(devRoot, 'extensions', name, 'docs');
            if (fs.existsSync(dir)) {
                rawPaths['/' + name] = dir;
            }
        }
        for (const extensionsRoot of [path.resolve(appProjectPath, 'extensions'), path.resolve(devRoot, 'extensions')]) {
            if (!fs.existsSync(extensionsRoot)) {
                continue;
            }
            for (const entry of fs.readdirSync(extensionsRoot, { withFileTypes: true })) {
                if (!entry.isDirectory() || rawPaths['/' + entry.name]) {
                    continue;
                }
                const dir = path.join(extensionsRoot, entry.name, 'docs');
                if (fs.existsSync(dir)) {
                    rawPaths['/' + entry.name] = dir;
                }
            }
        }

        // The build writes the selected extension set beside the app bundle.
        // Excluded extensions disappear from nav/search, but their content
        // routes stay registered so product cross-links still resolve. A
        // missing manifest (plain source checkout) shows every docs folder.
        const included = readDocsExtensionSet(path.resolve(appProjectPath, 'lib', 'extension-set.json'));
        const navPaths = filterDocsPaths(rawPaths, included);

        // Build search indexes at startup from the build-visible roots.
        this.searchIndex = this.buildSearchIndex(navPaths);
        this.aiService = new DocsAiService(navPaths);

        app.get('/docs-api/nav', (_req, res) => {
            try {
                res.json(this.buildNav(navPaths));
            } catch (e) {
                res.status(500).json({ error: String(e) });
            }
        });

        app.get('/docs-api/content', (req, res) => {
            const file = this.resolveDocPath(String(req.query.path || ''), rawPaths);
            if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
                res.status(404).json({ error: 'Not found' });
                return;
            }
            res.type('text/markdown').sendFile(file);
        });

        app.get('/docs-api/file', (req, res) => {
            const file = this.resolveDocPath(String(req.query.path || ''), rawPaths);
            if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
                res.status(404).json({ error: 'Not found' });
                return;
            }
            res.sendFile(file);
        });

        app.get('/docs-api/search', (req, res) => {
            const q = String(req.query.q || '')
                .toLowerCase()
                .trim();
            if (!q) {
                res.json([]);
                return;
            }
            const results = this.searchIndex
                .filter((item) => item.title.toLowerCase().includes(q) || item.snippet.toLowerCase().includes(q))
                .slice(0, 20);
            res.json(results);
        });

        app.get('/docs-api/ai/search', (req, res) => {
            try {
                const result = this.aiService.search({
                    query: req.query.query,
                    domain: req.query.domain,
                    limit: req.query.limit
                });
                res.status(result.ok ? 200 : result.status).json(result);
            } catch (e) {
                res.status(500).json({ error: String(e) });
            }
        });

        app.get('/docs-api/ai/read', (req, res) => {
            try {
                const result = this.aiService.read({
                    path: req.query.path,
                    section: req.query.section
                });
                res.status(result.ok ? 200 : result.status).json(result);
            } catch (e) {
                res.status(500).json({ error: String(e) });
            }
        });
    }

    protected buildSearchIndex(rawPaths: Record<string, string>): SearchResult[] {
        const results: SearchResult[] = [];
        for (const [prefix, dir] of Object.entries(rawPaths)) {
            if (!fs.existsSync(dir)) continue;
            this.indexDir(dir, prefix, results);
        }
        return results;
    }

    protected indexDir(dir: string, urlPrefix: string, results: SearchResult[]): void {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.name === '.vitepress' || entry.name === 'public' || entry.name === 'AGENTS.md') continue;
            const entryPath = path.join(dir, entry.name);
            const urlPath = urlPrefix + '/' + entry.name;
            if (entry.isDirectory()) {
                this.indexDir(entryPath, urlPath, results);
            } else if (entry.name.endsWith('.md')) {
                const content = fs.readFileSync(entryPath, 'utf-8');
                const title = this.extractTitle(content) || entry.name.replace(/\.md$/, '');
                const text = content.replace(/^---\s*\n[\s\S]*?^---\s*\n/m, '').replace(/[#*`\[\]\(\)\|>_-]/g, ' ');
                const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 240);
                results.push({ title, path: urlPath, snippet });
            }
        }
    }

    protected resolveDocPath(requestPath: string, rawPaths: Record<string, string>): string | undefined {
        const normalized = path.normalize(decodeURIComponent(requestPath)).replace(/^(\.\.(\/|\\|$))+/, '');
        for (const [prefix, dir] of Object.entries(rawPaths)) {
            if (normalized.startsWith(prefix + '/')) {
                const relative = normalized.slice(prefix.length + 1);
                const filePath = path.join(dir, relative);
                if (fs.existsSync(filePath) && !fs.statSync(filePath).isDirectory()) {
                    return filePath;
                }
                // Fallback: index.md → README.md
                if (relative.endsWith('index.md')) {
                    const readmePath = path.join(dir, relative.replace(/index\.md$/, 'README.md'));
                    if (fs.existsSync(readmePath)) {
                        return readmePath;
                    }
                }
                // Fallback: README.md → index.md
                if (relative.endsWith('README.md')) {
                    const indexPath = path.join(dir, relative.replace(/README\.md$/, 'index.md'));
                    if (fs.existsSync(indexPath)) {
                        return indexPath;
                    }
                }
                return filePath;
            }
        }
        return undefined;
    }

    protected buildNav(rawPaths: Record<string, string>): DocsNavItem[] {
        const result: DocsNavItem[] = [];
        const skipDirs = new Set(['nuke-core', 'nuke-visualizer', 'openmc-studio', '.vitepress', 'public']);

        for (const prefix of orderDocsRoots(Object.keys(rawPaths))) {
            const dir = rawPaths[prefix];
            if (!fs.existsSync(dir)) continue;
            const name = prefix === '/product' ? 'NukeIDE' : path.basename(dir);
            const rootItem = this.scanDir(dir, prefix, name, prefix === '/product' ? skipDirs : undefined);
            if (rootItem) {
                result.push({ ...rootItem, title: docsRootLabel(prefix, rootItem.title) });
            }
        }

        return result;
    }

    protected scanDir(dir: string, urlPrefix: string, fallbackTitle: string, skipDirs?: Set<string>): DocsNavItem | undefined {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        const children: DocsNavItem[] = [];

        for (const entry of entries) {
            if (skipDirs?.has(entry.name) || entry.name === 'AGENTS.md') continue;
            const entryPath = path.join(dir, entry.name);
            const urlPath = urlPrefix + '/' + entry.name;

            if (entry.isDirectory()) {
                const child = this.scanDir(entryPath, urlPath, entry.name, skipDirs);
                if (child) {
                    const order = docsDirectoryOrder(entry.name);
                    children.push({
                        ...child,
                        title: docsDirectoryLabel(entry.name, child.title),
                        ...(order === undefined ? {} : { order })
                    });
                }
            } else if (entry.name.endsWith('.md')) {
                if (entry.name === 'index.md' || entry.name === 'README.md') continue;
                const title = this.extractTitleFromFile(entryPath) || entry.name.replace(/\.md$/, '');
                children.push({ title, path: urlPath });
            }
        }

        children.sort((a, b) => {
            const aIsDir = a.children ? 1 : 0;
            const bIsDir = b.children ? 1 : 0;
            if (aIsDir !== bIsDir) return bIsDir - aIsDir;
            const aOrder = a.order ?? Number.MAX_SAFE_INTEGER;
            const bOrder = b.order ?? Number.MAX_SAFE_INTEGER;
            if (aOrder !== bOrder) return aOrder - bOrder;
            return a.title.localeCompare(b.title);
        });

        const rootMd = path.join(dir, 'index.md');
        const rootReadme = path.join(dir, 'README.md');
        const rootFile = fs.existsSync(rootMd) ? rootMd : fs.existsSync(rootReadme) ? rootReadme : undefined;
        const title = rootFile ? this.extractTitleFromFile(rootFile) || fallbackTitle : fallbackTitle;
        const rootPath = rootFile ? urlPrefix + '/' + path.basename(rootFile) : children[0]?.path;

        if (children.length === 0 && !rootFile) return undefined;

        return {
            title,
            path: rootPath || urlPrefix,
            children: children.length > 0 ? children : undefined
        };
    }

    protected extractTitleFromFile(filePath: string): string | undefined {
        try {
            const content = fs.readFileSync(filePath, 'utf-8');
            return this.extractTitle(content);
        } catch {
            return undefined;
        }
    }

    protected extractTitle(content: string): string | undefined {
        const match = content.match(/^#\s+(.+)$/m);
        return match ? match[1].trim() : undefined;
    }
}

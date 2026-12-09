# Nuke Docs

## Purpose

Offline in-IDE documentation for NukeIDE: serves product and extension Markdown, the nav tree, widget search, and the neutral read-only docs capabilities.

## Ownership

All files under `extensions/nuke-docs/` except generated artifacts (`lib/`, `node_modules/`, `*.tsbuildinfo`).

## Local Contracts

- Docs roots are `/product` (`docs/`) plus one `/<extension>` root per `extensions/<name>/docs`; reads resolve only through those roots. `src/node/docs-nav.ts` owns the curated sidebar labels/order; README headings stay page titles.
- `src/browser/docs-widget.tsx` owns the full-width search, ancestor expansion, click-to-zoom image preview, and the optional **Ask AI** page action. The action uses the neutral `NUKE_AI_PROMPT_COMMAND` only when registered; the docs extension never imports nuke-ai.
- `src/node/docs-server-contribution.ts` owns `/docs-api/nav|content|file|search`; keep those legacy routes unchanged. `/docs-api/ai/search` and `/docs-api/ai/read` are the AI-facing JSON routes and never return filesystem paths.
- `src/node/docs-ai-service.ts` indexes build-visible roots at startup. Search is case-insensitive over whitespace tokens, ranks title above headings above body, returns at most 20 results with 240-char snippets. Read accepts `.md` routes only and caps content at 16 KiB and 400 lines.
- Search and read use `filterDocsPaths` output, so excluded extensions are hidden. Legacy content routes still serve excluded pages for product cross-links.
- Reject `..`, URL schemes, control characters, hidden/VitePress/public segments, `AGENTS.md`, and non-`.md` paths. Never read outside a registered docs root or through a symlink escape.
- `src/browser/capabilities/docs-capabilities.ts` registers `nuke.docs.search` / `nuke.docs.read` with `risk: 'read'` and derived read annotations. They only GET the docs API: no writes, model calls, commands, web views, or UI actions, and no MCP allowlist entry in this extension.
- `src/browser/capabilities/docs-prompt-actions.ts` owns declarative `nuke.docs.*` learning actions: chat actions cite
  `nuke_docs_search`/`nuke_docs_read` with no write target, `openGuide` is the `nuke.docs.open` command action, and the
  resolver hides them when the matching command is absent. See `docs/dev/ai-learning.md`.
- `resolveDocsPromptTarget` maps `festim-studio`, `openmc-studio`, `nuke-cad`, and `nuke-visualizer` to a docs domain and
  shipped tab pages; unknown extensions fall back to `/product`. Never add a page or heading that does not exist.
- `src/browser/docs-api.ts` resolves API URLs through Theia `Endpoint`; never hardcode an origin-rooted `/docs-api` URL.

## Work Guidance

- Extension docs stay under `<extension>/docs/` and are read by this widget; see `docs/AGENTS.md` for authoring and screenshot rules.
- Keep capability ids `nuke.<domain>.<verbNoun>` and import the capability contract from `nuke-core/lib/`, never another extension's `src/`.
- Do not import `nuke-ai` here; prompt actions stay declarative and hide when its command is absent.

## Verification

```bash
npx vitest run extensions/nuke-docs
npx tsc -p extensions/nuke-docs/tsconfig.json --noEmit
npx lerna run build --scope nuke-docs
npx prettier --check extensions/nuke-docs
```

## Child NAD Index

- None

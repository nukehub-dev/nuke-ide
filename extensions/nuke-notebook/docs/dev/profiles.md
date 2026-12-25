# Plugin profiles

Developer contract for `NUKE_PLUGIN_PROFILE`, pinned compatibility plugin downloads, profile staging and
launch/packaging validation. User-facing profile behavior, execution providers and trust boundaries live in
[Compatibility and trust](../user/compatibility.md).

## Selection and default

Native Theia extension selection (`NUKE_EXTENSIONS` / `NUKE_EXCLUDE_EXTENSIONS`) and Open VSX plugin profiles
(`NUKE_PLUGIN_PROFILE`) are independent. The shipped runtime default is `native`: unset resolves to `native`
and unknown profile names fail with an actionable error instead of silently falling back. `legacy` remains the
explicit compatibility profile.

| Profile              | Microsoft Python | Microsoft Jupyter | Native execution | Nuke Python editor actions |
| -------------------- | ---------------- | ----------------- | ---------------- | -------------------------- |
| `legacy`             | present          | present           | off              | Microsoft Python           |
| `bridge`             | absent           | present           | off              | Nuke Python                |
| `native` (default)   | absent           | absent            | on               | Nuke Python                |
| `native-with-python` | present          | absent            | on               | Microsoft Python           |
| `minimal`            | absent           | absent            | pruned           | pruned                     |

Each profile declares its required providers and local extensions: `legacy` requires `ms-python.python` and
`ms-toolsai.jupyter`; `bridge` requires `ms-toolsai.jupyter` and `nuke-python`; `native-with-python` requires
`ms-python.python`, `nuke-notebook` and `nuke-python`; `native` requires `nuke-notebook` and `nuke-python`;
`minimal` requires neither provider and prunes optional native extensions. Native notebook kernels register only
after a positive readiness response (`ready` and native execution enabled); pending, rejected or disabled readiness
waits without registering. The controller reports `disabled` for profile-disabled native execution, `helper-unavailable`
for a native profile with a missing helper, and `error` for a rejected or malformed probe; Workbench shows neutral
onboarding only for `disabled` and warnings with Retry for actual readiness failures.

## Pinned compatibility manifest and downloads

`scripts/compatibility-plugins.json` is the tracked compatibility manifest: it pins all eight Microsoft provider
IDs (Python, debugpy, Python environments and the Jupyter pack, including transitive plugins such as
`ms-python.debugpy`) to exact versions and Open VSX `.vsix` URLs. Transitive provider versions are never floated.

`yarn download:plugins` with no profile resolves the default `native` plan and downloads only the built-in Theia
extension pack and icon theme, including the built-in `.ipynb` serializer, notebook renderers and Python grammar
plugins; no Microsoft providers are fetched. Explicit compatibility downloads resolve their pinned providers from
`scripts/compatibility-plugins.json`: `NUKE_PLUGIN_PROFILE=legacy yarn download:plugins` (or `--profile legacy`)
downloads both Microsoft provider suites for the explicit `legacy` compatibility route and rollback builds, `bridge`
downloads only the Jupyter suite, and `native-with-python` downloads only the Python suite; `minimal` downloads only
the built-ins.

Downloads run in an isolated sibling directory seeded from the current plugin tree, refuse symlinked or
non-directory plugin roots, and validate the complete selected profile inventory — required built-ins, provider pins,
allowed plugin inventory, symlink refusal, and `main`, `browser` and notebook-renderer entrypoints — before replacing
anything. Only after that verification succeeds is `plugins/` atomically swapped with the verified tree; a failed
download or verification removes the isolated directory and leaves the existing shared tree untouched. Cleanup only
omits or removes confirmed build-owned providers whose actual manifest identity is a pinned compatibility provider
ID forbidden by the selected profile; manifestless or unrelated entries such as `ms-python.notes` and required
built-ins are preserved, and symlink entries are never followed. Download verification, staging, browser launch,
Docker startup and packaged Electron runtime verification all enforce the same pinned versions, required providers
and complete dependency closure for compatibility providers, so a stale or incomplete compatibility plugin tree
cannot pass one path only.

## Staging and launch validation

Profile staging tools stage a build-owned plugin directory per launch and never delete or edit personal plugin
folders. Staging refuses overlapping source/destination trees, destinations inside or over the source tree,
symlinked or unmarked non-empty destinations, symlinked plugin directories, plugins outside the pinned
extension-pack inventory, and missing required providers, and it does not write a success manifest for an
incomplete profile.

Browser and Electron development launches always stage and verify a fresh per-launch `.plugins-run-<profile>-*`
plugin tree from the shared downloaded tree instead of launching from the mutable shared directory, so a later
profile download or cleanup cannot break an active IDE. Launch validates the staged plugin tree and the generated
`lib/extension-set.json` against the selected profile and fails closed if a forbidden Microsoft plugin is present
directly or through a dependency, a profile-required provider is missing, or the extension set is stale or
mismatched. The start wrapper also refuses conflicting `--plugins`, `THEIA_DEFAULT_PLUGINS` or `THEIA_PLUGINS`
arguments from the environment. Electron shared development mode selects a profile from actual manifest identities
and verifies the complete pinned inventory; empty, partial, or unverifiable shared directories fail closed instead
of defaulting to a profile.

For Docker, `NUKE_PLUGIN_PROFILE` defaults to `native` and is a build arg baked into the image together with its
verified plugin tree and extension-set manifest. An explicit `NUKE_PLUGIN_PROFILE=legacy` Docker build downloads and
stages the pinned compatibility providers, while the default native build stages only the built-ins. A runtime value
that disagrees with the baked profile or extension set fails closed, as do unknown or empty/whitespace values.
Electron production builds download the selected profile's plugins first (native built-ins by default, or pinned
compatibility providers with `NUKE_PLUGIN_PROFILE=legacy`), and packaging validates the generated extension-set
manifest for every profile including `legacy`; packaged runtime verification checks pinned providers and contents.
Docker images and Electron packages bake one profile: rolling back a deployed artifact to `legacy` requires building
and installing an artifact with `NUKE_PLUGIN_PROFILE=legacy` (downloading another profile or changing runtime
overrides does not alter a baked manifest, and conflicting overrides fail closed). See
[Installation](../../../../docs/installation.md#selecting-extensions-at-build-time) for extension-selection flags
and Docker build args.

## Building and switching profiles

Run and stage the default native profile from a source checkout:

```sh
yarn download:plugins
yarn build:browser
yarn --cwd applications/browser start
```

The default runtime profile is `native`; standard `yarn download:plugins` downloads only its built-ins. To use the
explicit `legacy` compatibility route, download the pinned compatibility providers first, then build and launch with
the matching profile:

```sh
NUKE_PLUGIN_PROFILE=legacy yarn download:plugins
NUKE_PLUGIN_PROFILE=legacy yarn build:browser
NUKE_PLUGIN_PROFILE=legacy yarn --cwd applications/browser start
```

`yarn download:plugins --profile <name>` is equivalent for `legacy`, `bridge`, `native-with-python`, `native` or
`minimal`. For Docker, pass the profile as a build arg; `native` is the default, and an explicit `legacy` build
downloads and stages the pinned compatibility providers:

```sh
NUKE_PLUGIN_PROFILE=legacy docker compose -f applications/docker/compose.yml up --build
```

Electron production builds download and stage the selected profile's plugins first; set `NUKE_PLUGIN_PROFILE=legacy`
to build a legacy package with the pinned compatibility providers. Packaged Docker images and Electron apps bake one
profile: rolling back a deployed artifact to `legacy` requires building and installing an artifact with that profile
and keeping the previous artifact available.

`yarn ext:list` previews extension selection before building. Incompatible combinations fail explicitly:
`minimal` cannot be combined with `NUKE_EXTENSIONS`, `bridge` requires `nuke-python`, `native` (the default) and
`native-with-python` require both `nuke-notebook` and `nuke-python`, and excluding a profile-required extension
through `NUKE_EXCLUDE_EXTENSIONS` also fails. The build's extension-set manifest controls docs nav/search
visibility; excluded extension pages stay served for product cross-links.

## Personal Python and Jupyter plugins

Never uninstall personal Microsoft Python or Jupyter plugins to try a NukeIDE profile. Personal extensions may be
used by other editors or workspaces, and profile staging deliberately uses build-owned directories instead of
deleting user plugin trees. If a personally installed Microsoft Python/Jupyter extension overlaps the Nuke-provided
providers under `native` or `bridge` (for example duplicate editors, status commands or kernels), resolve it without
uninstalling anything:

- Start NukeIDE with the intended profile and let its staged plugin directory own the providers; or
- Disable the personal extension in NukeIDE's extensions view for that workspace, and re-enable it when returning to
  a personal or `legacy` setup.

The same rule applies to personal Jupyter plugin folders: keep them, and use the profile-aware wrapper instead of
pointing `--plugins` at a shared tree.

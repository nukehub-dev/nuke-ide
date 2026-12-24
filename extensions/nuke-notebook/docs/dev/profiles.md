# Plugin profiles

Developer contract for `NUKE_PLUGIN_PROFILE`, pinned compatibility plugin downloads, profile staging and
launch/packaging validation. User-facing profile behavior, execution providers and trust boundaries live in
[Compatibility and trust](../user/compatibility.md).

## Selection and default

Native Theia extension selection (`NUKE_EXTENSIONS` / `NUKE_EXCLUDE_EXTENSIONS`) and Open VSX plugin profiles
(`NUKE_PLUGIN_PROFILE`) are independent. The shipped default remains `legacy` until the compatibility gates pass;
unset resolves to `legacy`, and unknown profile names fail with an actionable error instead of silently falling back.

| Profile              | Microsoft Python | Microsoft Jupyter | Native execution | Nuke Python editor actions |
| -------------------- | ---------------- | ----------------- | ---------------- | -------------------------- |
| `legacy` (default)   | present          | present           | off              | Microsoft Python           |
| `bridge`             | absent           | present           | off              | Nuke Python                |
| `native`             | absent           | absent            | on               | Nuke Python                |
| `native-with-python` | present          | absent            | on               | Microsoft Python           |
| `minimal`            | absent           | absent            | pruned           | pruned                     |

Each profile declares its required providers and local extensions: `legacy` requires `ms-python.python` and
`ms-toolsai.jupyter`; `bridge` requires `ms-toolsai.jupyter` and `nuke-python`; `native-with-python` requires
`ms-python.python`, `nuke-notebook` and `nuke-python`; `native` requires `nuke-notebook` and `nuke-python`;
`minimal` requires neither provider and prunes optional native extensions. Native notebook kernels register only
after a positive readiness response (`ready` and native execution enabled); pending, rejected or disabled readiness
waits without registering.

## Pinned compatibility manifest and downloads

`scripts/compatibility-plugins.json` is the tracked compatibility manifest: it pins all eight Microsoft provider
IDs (Python, debugpy, Python environments and the Jupyter pack, including transitive plugins such as
`ms-python.debugpy`) to exact versions and Open VSX `.vsix` URLs. Transitive provider versions are never floated.

`yarn download:plugins` follows `NUKE_PLUGIN_PROFILE` (default `legacy`): `legacy` downloads both provider suites,
`bridge` keeps only the Jupyter suite, `native-with-python` keeps only the Python suite, and `native`/`minimal`
download only the built-in Theia pack and icon theme. Download verification, staging, browser launch, Docker
startup and packaged Electron runtime verification all enforce the same pinned versions, required providers and
complete dependency closure, so a stale or incomplete plugin tree cannot pass one path only.

## Staging and launch validation

Profile staging tools stage a build-owned plugin directory per launch and never delete or edit personal plugin
folders. Staging refuses overlapping source/destination trees, destinations inside or over the source tree,
symlinked or unmarked non-empty destinations, symlinked plugin directories, plugins outside the pinned
extension-pack inventory, and missing required providers, and it does not write a success manifest for an
incomplete profile.

Browser launch validates the staged plugin tree and the generated `lib/extension-set.json` against the selected
profile and fails closed if a forbidden Microsoft plugin is present directly or through a dependency, a
profile-required provider is missing, or the extension set is stale or mismatched. The start wrapper also refuses
conflicting `--plugins`, `THEIA_DEFAULT_PLUGINS` or `THEIA_PLUGINS` arguments from the environment.

For Docker, `NUKE_PLUGIN_PROFILE` is a build arg baked into the image together with its verified plugin tree and
extension-set manifest. A runtime value that disagrees with the baked profile or extension set fails closed, as do
unknown or empty/whitespace values. Electron production builds download the selected profile's pinned plugins first,
and packaging validates the generated extension-set manifest for every profile including `legacy`; packaged
runtime verification checks pinned providers and contents. See [Installation](../../../../docs/installation.md#selecting-extensions-at-build-time)
for extension-selection flags and Docker build args.

## Building and switching profiles

Run and stage a profile from a source checkout:

```sh
export NUKE_PLUGIN_PROFILE=native
yarn download:plugins
yarn build:browser
yarn --cwd applications/browser start
```

Return to the compatibility baseline with `unset NUKE_PLUGIN_PROFILE` (or `NUKE_PLUGIN_PROFILE=legacy`) followed by
`yarn download:plugins`. For Docker, pass the profile as a build arg:

```sh
NUKE_PLUGIN_PROFILE=native docker compose -f applications/docker/compose.yml up --build
```

`yarn ext:list` previews extension selection before building. Incompatible combinations fail explicitly:
`minimal` cannot be combined with `NUKE_EXTENSIONS`, `bridge` requires `nuke-python`, `native` and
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

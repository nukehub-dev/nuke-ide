# Files, saving and trust

Nuke Notebook keeps standard `.ipynb` files as the only notebook format and keeps all output rendering passive and host-owned. The pure contracts live in `src/common/notebook-file-contract.ts` and `src/common/notebook-trust-policy.ts`; save coordination lives in `src/browser/editor/`.

## Notebook file contract

`src/common/notebook-file-contract.ts` owns nbformat 4 parsing, validation and safe edits:

- `parseNotebookDocument(text)` and `validateNotebookRoot(root)` accept nbformat 4.x, including older minors without cell ids (for example 4.2) and 4.5 cell ids. Invalid JSON, malformed cells and non-4 formats fail closed with `{ valid: false, readOnlyReason }`; formats are never converted implicitly.
- Newer additive minors (above 4.5) are accepted with a warning. Unknown root, cell, metadata, attachment and MIME fields are preserved by `snapshotDocument` and `applySingleSourceEdit`.
- `applySingleSourceEdit(document, index, source)` edits one cell's source without mutating the input or changing cell order, ids, execution counts (`null` included), outputs, metadata, attachments or unknown fields. Line endings are JSON text semantics: parsing exposes `\n` in values, `parseNotebookDocument` reports the structural newline, and `serializeNotebookDocument(document, { newline: '\r\n' })` restores CRLF structure.
- `isSupportedPythonKernel`, `getNotebookLanguage` and `getPythonExecutionBlockReason` guard Python execution without rewriting non-Python notebooks. `isRawCell`, `isCodeCell` and `isMarkdownCell` recognize cell kinds; raw cells stay inert.
- `generatePortablePythonKernelMetadata()` returns only standard portable `kernelspec`/`language_info` fields with no machine paths.
- `cellIds` and `ensureUniqueCellIds` preserve existing unique ids and assign valid unique ids only when explicitly asked (for duplicated or missing-id cells).
- `injectOptionalProvenance` writes only the namespaced `metadata["nuke-notebook"]` object with `version` and bounded provenance. Machine paths, `file:` URIs, credential-like keys and credential values are dropped. `stripOptionalNukeMetadata` removes only that namespace so removing provenance leaves the rest of the notebook unchanged.

Fixture contracts live in `tests/fixtures/` and are checked by both `src/common/notebook-file-contract.test.ts` and `tests/python/test_notebook_fixtures.py` (which validates every valid fixture with `nbformat` when installed). Fixtures cover mixed 4.5 metadata/attachments/unknown MIME, legacy 4.2 without ids, non-Python kernels, widget state, malformed cells, invalid JSON and CRLF.

## Creation safety

New notebooks are created as untitled models through the built-in `jupyter-notebook` provider (see
[Notebook UX](notebook-ux.md#new-notebook-and-active-context)). Creation never writes a workspace
file, so accepting the default name cannot replace an existing `.ipynb`. The only visible New Jupyter
Notebook action is `nuke.notebook.newJupyterNotebook` when nuke-notebook is included; the built-in
`ipynb.newUntitledIpynb` id remains executable as a hidden alias to that flow. Saving an untitled
notebook uses the explicit Save As path, which asks for confirmation before replacing an existing
file.

## Save As

`src/browser/editor/notebook-saveable-service.ts` rebinds Theia's `SaveableService` and overrides
Save As only for standard `NotebookEditorWidget` instances. It offers a notebook filter, normalizes
omitted, repeated or case-varied `.ipynb` suffixes to one canonical extension before checking or
writing, and reports failures without closing the editor or changing the source model. Saving over
the source URI delegates to the normal save path. Non-notebook widgets use the stock
`FilesystemSaveableService` behavior unchanged.

Existing destinations always require explicit consent for the normalized URI. On the browser dialog
`confirmOverwrite` prompts for the normalized path; when normalization changes an existing target in
an Electron shell, the service shows its own in-app confirmation for the normalized URI instead of
inheriting the native picker's blanket acceptance. The service resolves and records the destination
version (`mtime`/`etag`/size fingerprint) before prompting, so consent is bound to the exact normalized
URI and observed version. It revalidates immediately after consent and again after serialization; any
change or unavailable metadata cancels the write, warns that the destination changed, and returns to a
fresh Save dialog/consent without touching disk. Explicit overwrites then call
`NukeNotebookBackendService.replaceFileConditional` with the same expected version rather than relying
on the browser `FileService.writeFile` optimistic stat-then-write gap.

`src/node/notebook-file-writer.ts` is the local storage boundary for both Save As outcomes and accepts
only local `file:` `.ipynb` URIs up to 128 MiB. New destinations call `createFileExclusive`: bytes are
written and closed in a unique private temporary entry in the same directory, then published with an
atomic no-replace hard link (`fs.link`) and the owned temporary entry is removed. An existing
destination returns `exists` with its bytes unchanged; unsupported schemes, unavailable hard-link
publishing, invalid paths, permission errors and oversized content fail safely. Failed writes or
closes clean only owned temporary entries and never unlink the public destination, so a competing file
created by another writer survives. Conditional overwrite stages the new bytes the same way, moves the
current destination atomically to a private displaced entry, verifies its version at the storage
boundary (including same-size replacements whose mtime/etag changed), and either restores the
displaced file no-replace and returns `modified` or publishes the staged file with a no-replace hard
link. Restoration and publish failures preserve competing bytes; a concurrent creation at the final
publish returns `modified` without overwriting it. This is a storage-boundary version check and
no-replace publish, not a claim of atomic compare-and-swap on providers that cannot supply one.
`modified` warns with the destination name and re-prompts for another name or fresh consent. If the
backend methods are unavailable, Save As reports an error and leaves the source untouched instead of
falling back to a non-exclusive or unguarded write.

Save As captures the source widget, model, URI and `SafeNotebookModel.contentRevision` synchronously
with serialization; `serialize()` clones notebook data synchronously so later cell insertion,
editing, deletion and asynchronous execution output cannot leak into the snapshot. If the source
revision or identity changes or the source closes during serialization, nothing is written. If it
changes or closes while the write or target open is in flight, the saved snapshot remains on disk,
the open source keeps its newer edits, undo history and dirty state (a closed source is not
resurrected), and a notification reports where the snapshot was written. After an unchanged write
the target is opened first; only if opening succeeds and the source is still current does the old
tab soft-revert and close, so a reopen failure leaves the source usable. Warning notifications are
fire-and-forget so their dismissal lifetime never blocks re-prompting.

`src/browser/editor/notebook-saveable-service.test.ts` and
`src/node/notebook-file-writer.test.ts` cover these contracts with delayed serialization, delayed
write and open replies, source close/retry, pre-prompt/post-consent/post-serialization destination
version races, conditional backend write results, unavailable exclusivity/overwrite backends, staged
write/close failures with competing destinations, same-size replacements, hard-link publication and
conflict restoration on real files. The tracked browser regression spec is
`tests/ui/notebook-save-as-safety.spec.ts` (see `tests/ui/NOTEBOOK_PROFILE_E2E.md`). Electron native
dialog behavior and cross-platform case normalization still need packaged-host verification.

## Save reliability

`src/browser/editor/notebook-save-transaction.ts` is a Theia-free transaction model:

- `NotebookSaveCoordinator.save({ uri, revision, snapshot, persist, ... })` captures an immutable snapshot (with a clone callback for opaque binary outputs), serializes writes per destination URI, checks `expectedVersion` against the current storage version before writing, and returns `{ status: 'saved' | 'conflict' | 'failed' | 'superseded', error? }`.
- `saved` means storage resolved while the live revision was still equal to the snapshot revision and no newer save was queued. `conflict` means the file changed externally (or the provider rejected an optimistic write with `FILE_MODIFIED_SINCE`) and nothing was overwritten. `superseded` means an edit or newer save happened during the write; callers keep the newer dirty state. Failures never mutate storage or clear dirty state. `SafeNotebookModel` reports conflicts/write failures through `MessageService` while keeping the model dirty (headless model tests without `MessageService` receive the rejection).

`SafeNotebookModel` extends Theia's `NotebookModel` to replace the stock save path that cleared dirty state before serialization and did not await `writeFile`:

- Revisions advance on content, cell insertion/deletion, cell content, output, language, metadata and dirty events. `save()` clones `getData()` plus the current revision synchronously, then awaits baseline stat loading, serializes that immutable snapshot via `props.serializer.fromNotebook`, writes through `FileService.writeFile` (using optimistic `etag`/`mtime` from the last accepted stat when available), and awaits storage.
- Baseline fingerprints are captured on initialize, the first save and revert; our own successful write updates the baseline. If the on-disk stat changed since the baseline, the save fails with `NotebookSaveConflictError`, keeps dirty state and leaves the file untouched.
- `dirty` and `dirtyCells` clear, and `onDidSaveNotebook` fires, only after storage accepts the snapshot and the model revision still matches. Serialization/write failures rethrow with dirty state and bytes intact. Edits during a write leave the notebook dirty with newer content. Read-only resources refuse to save.
- Writes share one module-level `NotebookSaveCoordinator<NotebookData>`. To use the class, the frontend module owns a notebook model factory that creates the normal child container, rebinds `NotebookModel` to `SafeNotebookModel`, and resolves it:

  ```ts
  const child = createNotebookModelContainer(parent, props);
  child.rebind(NotebookModel).to(SafeNotebookModel);
  return child.get(NotebookModel);
  ```

  `SafeNotebookModel` is `@injectable()` and its `@postConstruct` initialize hook replaces the inherited lifecycle; the child container keeps the inherited property injection symbols.

## Passive output trust policy

`src/common/notebook-trust-policy.ts` decides what a webview may receive before any renderer sees output; it has no DOM or network code.

- `selectSafeOutputProjection(bundle, { workspaceTrusted })` returns a bounded discriminated `SafeOutputProjection`: `text`, `image` (PNG/JPEG only), trusted-workspace `json`, trusted-workspace passive `markdown`, or an inert `placeholder` carrying only the MIME name, byte size and a reason.
- `text/plain`, stdout/stderr and traceback MIME types (including Jupyter aliases) render as passive text in any trust mode. PNG/JPEG data must be strict base64, within 8 MiB and within 16M pixels, with dimensions read from the PNG IHDR or JPEG SOF header.
- Safe JSON requires a trusted workspace and is bounded to depth 20 and 10k nodes. Trusted Markdown is projected as inert, link-free text with HTML escaped and dangerous schemes neutralized. HTML, SVG, JavaScript/ECMAScript, VB script, widgets (`application/vnd.jupyter.widget-view+json`) and unknown MIME are never sent as active markup or raw payloads; a trusted workspace may use a passive table/text/markdown projection when available.
- If the primary item is unsupported, unsafe or invalid, the first safe text or image fallback in the bundle is selected (regardless of item order); otherwise a placeholder with MIME name and size is shown. Unknown MIME stays unchanged in the original document. `trustedUserGesture` never enables active content or external loads.
- Display clipping is bounded at 64 KiB of UTF-8 text and sets `displayTruncated` only. `outputLimited` reflects execution-layer output limiting from bundle/item metadata and is independent of display clipping.
- `isSafeToAutoRender(mime, { workspaceTrusted })` and `describeOutputSupport(mime, { workspaceTrusted })` expose the same policy for docs and status surfaces.

Tests in `src/common/notebook-trust-policy.test.ts` cover trusted/untrusted behavior, fallbacks and alternate ordering, widget fallback, malformed base64 and headers, embedded 1x1 PNG and crafted JPEG/PNG headers, oversized bytes/dimensions, JSON depth/node bounds, active HTML/SVG/scripts/links, unknown MIME immutability, traceback/Unicode/CRLF preservation, preview truncation versus execution truncation and the support helpers.

See also [compatibility and trust](../user/compatibility.md).

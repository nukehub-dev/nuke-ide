# Editable copies of imported cases

OpenFOAM Studio imports an existing case folder or `.foam` marker as a read-only reference. **Make editable copy** creates a separate NukeIDE-owned project with its own copied case inputs, so you can change one supported dictionary value without touching the imported source.

## Open the editable-copy panel

Run **Open OpenFOAM Editable Copy** from the Command Palette. The panel follows the active project:

- With an imported read-only case open, it offers **Make editable copy**.
- With an owned copy open, it shows the current `system/controlDict` end time and the previous-revision controls.

The imported source project and its copied project are separate documents. Opening the copy does not change the source reference.

## Create the copy

1. Choose a destination folder. The default is a new sibling folder named `<project>-copy`; the destination must not exist.
2. Select **Preview copy**. The preview names the destination, the copied project file, the copied inputs, the total footprint, and every source entry that will not be copied.
3. Select **Create copy**. The copied project is written only after the staged inputs are verified, so a failed or interrupted staging operation does not present a usable project.

The supported input set is:

- `system/`, `constant/`, and `0/`, including regular files those dictionaries need;
- local `#include` targets that stay inside the copied case root.

The copy records skipped time directories, processor trees, output and unrelated source-root entries, symbolic links, unsupported file types, missing input folders, and includes that are unresolved or leave the source root. Includes and macros stay as text. Directives and scripts are copied as inert input; Studio never executes them.

Copied bytes and encoding are preserved. The source case is read-only throughout: its files, project document, and tree digest do not change when the copy is created, edited, or restored.

## Edit dictionary values

Any direct, literal numeric entry in `system/controlDict` can be edited — `endTime`, `deltaT`, `writeInterval`, and similar scalar settings — up to 64 entries per change. Entries defined exactly once at the top level with a plain numeric value are listed with their current values.

1. Enter new values for the entries you want to change and select **Preview change**.
2. Review the before/after diff. The preview binds the copy revision, the canonical relative file, the current content hash, each entry's token span, and the replacements.
3. Select **Apply to copy**. Studio re-reads the dictionary, verifies the expected hash and spans, stages the previous bytes privately, and replaces the file atomically.

Values must be finite numbers (`endTime` and `deltaT` must be positive), and the effective `endTime` must stay greater than `startTime`. Unrelated bytes, comments, encoding, and LF or CRLF line endings are preserved. Studio blocks an entry when the dictionary has duplicate or ambiguous keys, a nested-only entry, a value defined by an include or macro, preprocessor conditionals that make the active entry ambiguous, an invalid numeric value, a binary or oversized file, an unsupported encoding, or a malformed structure. In each blocked case the copied dictionary and the source file keep their hashes.

A top-level include that cannot be resolved inside the copy also blocks the edit. The external reference and copied text remain available for inspection.

If the dictionary or copied project changes between preview and apply, the apply fails with **Refresh and prepare a new diff**. The approved revision stays readable in the copy; nothing is overwritten.

## Restore the previous value

One previous revision is kept privately with the copied project. Select **Restore previous value** to preview the reverse edit, then **Confirm restore**. Restore re-reads the current dictionary and requires the exact expected copy revision and hashes before replacing the bytes.

After a successful restore, the copied dictionary returns to the previous bytes and the recoverable previous revision is cleared.

## Limitations

- Edits are limited to simple numeric entries in `system/controlDict` (up to 64 per change). Other dictionaries, nested or non-numeric entries, includes, macros, and scripts are not edited.
- The imported source is never edited. Running the imported case, interpreting code directives, and NukeAI writes remain outside this workflow.
- A copy that fails verification stays in private staging or is cleaned up; it is never shown as a usable project.
- One previous revision is recoverable. Preparing a second approved write replaces the older recoverable revision with the immediately previous one.

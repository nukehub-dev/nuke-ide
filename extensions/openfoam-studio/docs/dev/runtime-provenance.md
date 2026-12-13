# Runtime Provenance

Saved attempts own a versioned runtime record beside their frozen input and result. The record answers what actually launched a case, independently of the current project pin, IDE preference, or environment probe.

## Storage

`src/common/openfoam-runtime-provenance.ts` owns the version-1 contract and the pure parser, merge, comparison, summary, and portable-evidence functions. The Node run store writes `runtime` inside the attempt's `run.json`:

```json
{
  "version": 1,
  "capturedAt": "2026-12-09T10:00:00.000Z",
  "launch": {
    "solver": "icoFoam",
    "executionMode": "local",
    "processes": 2,
    "toolchain": { "state": "applied", "provenance": "project", "toolchainId": "openfoam-v2606" }
  },
  "observations": {
    "version": 1,
    "source": "bridge",
    "capturedAt": "2026-12-09T10:00:05.000Z",
    "solverDistribution": { "status": "observed", "value": "esi" },
    "solverVersion": { "status": "observed", "value": "v2606" },
    "pythonBridge": {
      "pythonVersion": { "status": "observed", "value": "3.13.5" },
      "ffnVersion": { "status": "observed", "value": "v2512" }
    }
  }
}
```

`OpenFOAMStudioBackendService.listSavedRuns` exposes the validated record as `SavedFfnRun.runtime`; `readRunEngineeringInputs` carries the same record for report projection. Both are optional. A missing record reads as **Runtime history unavailable**.

## Freeze and observation rules

- `prepareSavedRun` / `prepareRestartRun` / the sweep attempt path create the attempt. The backend freezes the launch with `freezeAttemptRuntime` before spawning the bridge. A second freeze is a no-op, so changing a project pin, workspace preference, or remote profile cannot rewrite an existing attempt.
- Local guided and custom runs report `runtimeObservation` in their result. Node normalizes it through `parseOpenFOAMRuntimeObservationReport` and merges it into the stored launch.
- A result without a report produces explicit unavailable values (`not-reported`); a source-script or startup failure produces `launch-failed`; a blocked environment check produces `environment-blocked`.
- A late remote observation may replace an unavailable placeholder. An unavailable later poll never erases an observed value, and every update belongs to the attempt resolved by its run id and pinned target.
- Historical attempts with no runtime record never gain one at finish time; their evidence remains unavailable rather than reconstructed.

## Selection provenance

The browser resolver already chooses the effective `etc/bashrc` and Python command. The backend records what it can attribute:

1. an explicit `runtimeToolchain` on `RunFfnCaseRequest` / `OpenFOAMRemoteRequest` (additive; authoritative when the resolver sends it);
2. the frozen project pin, when its registered source script matches the effective script (`project`);
3. the provider's current toolchain, when it matches (`managed`);
4. another registered toolchain with the same canonical script (`request`);
5. an unregistered explicit script (`request`, no logical id);
6. no source script (`ambient`).

A path is compared only inside Node; it never enters the record. An unresolved pin still blocks the spawn through the existing resolver validation.

## Source-script failure

`buildShellInvocation` wraps `/bin/bash -lc` so a pinned source script that returns nonzero prints `nuke-openfoam-source-failed` and exits 97. The one-shot and streamed spawn paths map that to `openfoam.source-script-failed` instead of letting the bridge continue against ambient OpenFOAM. The attempt keeps the frozen launch and records unavailable observations with reason `launch-failed`.

A source script that calls `exit` terminates the wrapper shell before the guard can run; the failure still stops the launch, but is reported as a generic service exit rather than the dedicated source finding.

## Remote observations

The remote worker writes the sourced `WM_PROJECT_VERSION` and its ESI/Foundation distribution to a bounded `runtime` file in the job directory. The status reply carries `runtime-version` and `runtime-distribution` lines; `OpenFOAMRemoteJob.runtime` is parsed and attached to the matching attempt. The worker observes only the solver environment, so Python bridge values are explicitly `not-collected` for remote jobs. The read-only connection probe remains a separate preview and never becomes attempt evidence.

## Continue comparison

`compareOpenFOAMRuntime(original, proposed)` returns a bounded six-field model: solver, launcher, toolchain, OpenFOAM distribution, OpenFOAM version, and Python bridge. Each field carries original/proposed text and a `same`, `changed`, or `unavailable` state plus an explicit reason. The comparison marks changed values, counts unavailable fields, and reports `Runtime history unavailable` when the original record is absent.

The model is pure and never launches. The dashboard keeps the existing checkpoint validation and **Run continuation** action; it should render the comparison before that action and preserve the original attempt unchanged. Mount it from the existing Continue panel with:

```ts
import { compareOpenFOAMRuntime } from '../common/openfoam-runtime-provenance';

const comparison = compareOpenFOAMRuntime(selectedRun.runtime, {
  launch: proposedLaunch,
  observations: proposedProbeObservation
});
```

## Portable evidence

`toOpenFOAMRuntimeEvidence(runtime)` projects only allow-listed fields and lists unavailable names. Parsing rejects values that are not safe version tokens, so a smuggled path, host, alias, credential, or environment string is dropped before storage or export. `openFOAMRuntimeSummary` gives the one-line UI label.

## Verification

```bash
npx vitest run extensions/openfoam-studio/src/common/openfoam-runtime-provenance.test.ts
npx vitest run extensions/openfoam-studio/src/node/openfoam-run-store.test.ts extensions/openfoam-studio/src/node/openfoam-backend-service.test.ts
PYTHONPATH=extensions/openfoam-studio/python python -m pytest extensions/openfoam-studio/tests/python/test_ffn_service.py extensions/openfoam-studio/tests/python/test_openfoam_remote.py -q
```

Coverage includes complete and partial records, invalid and absent records, freeze/merge precedence, changed-runtime comparison, portable redaction, local bridge observations, a failed pinned source script with a usable ambient environment, and a fake SSH/Slurm transport observation. Live SSH and Slurm qualification requires an authorized disposable target and is not claimed here.

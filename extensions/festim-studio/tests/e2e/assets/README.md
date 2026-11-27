# FESTIM benchmark e2e assets

- `first-wall-benchmark.nuke-festim` — the committed `first-wall-benchmark` template state. The
  `project-templates.test.ts` fixture-sync test keeps it equal to `buildFestimProjectTemplate('first-wall-benchmark')`.
- `first-wall-benchmark-inventory.csv` — reference armour inventory versus time for the 20 s transient.

Reference environment: FESTIM 2.2 (`festim-dev/FESTIM@01f90bb2`), DOLFINx 0.11, Python 3.13, P1 elements,
`atol = 100`, `rtol = 1e-10`, a fixed 0.5 s step, and a serial run. Tolerance: 2% relative per inventory sample
with an absolute floor of `1e3` atoms (`test_festim_benchmark_e2e.py`).

Regenerate the reference curve from a full-profile run:

```bash
NUKE_TEST_PYTHON=/path/to/festim/env/bin/python \
NUKE_E2E_FESTIM=1 \
NUKE_FESTIM_BENCHMARK_UPDATE=1 \
  /path/to/festim/env/bin/python -m pytest extensions/festim-studio/tests/e2e/test_festim_benchmark_e2e.py
```

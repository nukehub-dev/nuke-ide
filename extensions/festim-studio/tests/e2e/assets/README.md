# FESTIM benchmark e2e assets

- `openfoam-channel/` — a tiny committed 2 x 2 x 2 hex OpenFOAM channel case (8 cells, 27 points,
  patches `inlet`/`outlet`/`walls`) with two time directories and non-uniform fields. It is the
  CFD field import fixture; its readers are verified by `tests/python/test_cfd_handoff.py`.
  See `openfoam-channel/README.md` for the generation rule and field ranges.
- `first-wall-benchmark.nuke-festim` — the committed `first-wall-benchmark` template state. The
  `project-templates.test.ts` fixture-sync test keeps it equal to `buildFestimProjectTemplate('first-wall-benchmark')`.
- `pumped-interspace.nuke-festim` — the committed `pumped-interspace` template state. The
  `project-templates.test.ts` fixture-sync test keeps it equal to `buildFestimProjectTemplate('pumped-interspace')`;
  `test_festim_pumped_interspace_e2e.py` runs it with and without the pump.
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

The pumped-interspace fixture runs the same FESTIM/DOLFINx line with a fixed 20 s step; its e2e
(`test_festim_pumped_interspace_e2e.py`) asserts the pumped terminal pressure is lower and the downstream
right-membrane inventory is more than 10× lower than the no-pump baseline.

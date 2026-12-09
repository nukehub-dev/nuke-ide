# OpenFOAM Studio User Guide

OpenFOAM Studio builds and runs nuclear cases through **foamForNuclear (FFN)**. FFN provides the validated GeN-Foam and OFFBEAT physics; NukeIDE provides the structured case surface, environment check, run control, and results summary.

## What you can do now

- Check that the selected Python environment has foamForNuclear, ESI OpenFOAM, GeN-Foam, and MPI.
- Inspect the fixed solver catalog (diffusion, SP3, SN, adjoint diffusion, point kinetics, one- and two-phase thermal hydraulics, OFFBEAT).
- Build the guided `slab-1d-1g` case: a 1.5 m one-group diffusion slab with the foamForNuclear tutorial cross sections.
- Review the reactor and fuel reference gallery (FFTF, SmallESFR, MSR, HTGR, SFR, the OFFBEAT fuel pin, generic PWR, and TRISO benchmarks) and the run-readiness strip.
- Import OpenMC nuclear data from a statepoint: map domains to zones, preview ranges, then apply to a patched project copy.
- Run the case and read k-eff, power, the log tail, and the generated artifacts; open XDMF/VTKHDF/VTX results in the native viewer.
- Summarize an existing case directory and solver log.
- Plan a session sweep over slab height, fuel fraction, or end time, run up to five variants in order, and compare their k-eff and power.

## What is not here yet

- Buildable reactor and fuel templates.
- A bundled FFN/OpenFOAM container.
- Any raw OpenFOAM dictionary editor.
- A persistent sweep history or exported comparison.
- NukeAI apply.

## Pages

- [Getting Started](getting-started.md) — install the toolchain, check the environment, build and run the guided case.
- [Coverage and Limitations](coverage.md) — supported versions, physics, and explicit boundaries.

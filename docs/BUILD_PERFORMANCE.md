# ASIC build performance

The ASIC flow panel exposes **Build performance · CPU**. Save settings before
starting a new build; an existing process is not reconfigured or restarted.
Settings live in `asic.resources` in the project descriptor and are recorded in
the generated configuration, command and job metadata.

- `threads`: LibreLane `--jobs`; also wafer.space precheck `--threads`.
- `staWorkers`: LibreLane `STA_THREADS`, limiting concurrent timing corners.
- `klayoutWorkers`: KLayout DRC/antenna/density worker options and wafer.space
  precheck `--workers`. Decks, corners and acceptance criteria are unchanged.

Leave fields blank to preserve existing defaults. CPU-heavy steps and independent
workers are different: increasing workers replicates memory-heavy work. On the
large GF180 tutorial, earlier runs used about 1.8 GB per DRC worker and 0.8 GB per
timing corner. Allow substantial additional RAM; these figures are not universal
or enforced limits. More concurrency can cause swapping or out-of-memory failure.
Settings apply within the Linux/WSL allocation. This panel does not modify global
WSL CPU/RAM allocation, shut down WSL, or constrain other jobs.

GPU acceleration is not exposed as a working toggle: the integrated flow has no
validated GPU execution path. Tools advertising GPU capabilities still require
specific compatible algorithms, builds and hardware. No speedup is promised for
serial steps. The current running build is left untouched.

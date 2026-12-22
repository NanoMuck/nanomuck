# Contributing to NanoMuck

Thank you for helping build an open hardware workbench. Keep changes transparent
and portable, and scope each one to the layer that owns it. Start with
[ROADMAP.md](ROADMAP.md) for what is most needed, and
[ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit.

## Development setup

1. Install Node.js 24+, Python 3.11+, Rust stable and the
   [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/).
2. `npm install`
3. `python -m venv .venv`, activate it, then `pip install -e ".[dev]"`.
4. Windows: `.\scripts\dev.ps1` starts the daemon and the desktop shell.
   Linux: see the README quick start.
5. Real EDA runs need the managed WSL runtime (Windows) or a Linux install of the
   tools and a PDK. See
   [docs/user-guide/RUNTIME_SETUP.md](docs/user-guide/RUNTIME_SETUP.md).

## Checks before a pull request

```text
ruff check daemon tests
pytest                      # unit/contract tests use test-double runtimes
npm run check && npm test && npm run build
cargo check --manifest-path src-tauri/Cargo.toml
```

Real-tool integration tests are opt-in. See
[docs/development/TESTING.md](docs/development/TESTING.md). If your change
touches an adapter or flow, run the relevant integration test and paste the
summary into the PR.

## Design rules

- Do not implement synthesis, simulation, placement, routing, timing or rendering
  engines in NanoMuck.
- Keep EDA invocations behind runtime and adapter boundaries.
- Never invent successful tool output or progress. A pass requires the tool's own
  artifact.
- Never describe a result as tapeout-ready or certified.
- Preserve raw commands, logs, artifacts, versions and reproducibility.
- Keep project paths portable and project files usable outside the application.
- Every tool parameter has exactly one owner in the UI. Don't silently override
  user values.
- Version public API routes and event contracts.
- Put parsing and authoritative state in the daemon, not the frontend.
- Add tests for schema, API, path-safety and persistence changes.

## Commits and sign-off (DCO)

Every commit must be signed off under the
[Developer Certificate of Origin](https://developercertificate.org/):

```text
git commit -s -m "adapter: explain what changed and why"
```

This adds a `Signed-off-by: Your Name <email>` line certifying that you have the
right to submit the work under the project license. If a tool such as an AI
assistant helped write the change, say so with a trailer (for example
`Co-Authored-By:`). You remain responsible for reviewing and understanding the
code.

## Pull requests

Keep each pull request focused. Explain:

* the user-visible effect;
* the architectural implications;
* the tests you ran, both automated and real-tool.

New dependencies need a clear purpose and a license compatible with Apache-2.0.
Run larger changes past an `rfc` issue first (see [GOVERNANCE.md](GOVERNANCE.md)).

## License

By contributing, you agree that your contributions are licensed under Apache-2.0.

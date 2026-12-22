# Security policy

## Supported versions

NanoMuck is pre-1.0. This is version **0.5.0-rc.7**, a release candidate for Windows, unsigned. Only
the newest version receives security fixes, on a best-effort basis: **no fix period is promised**. A first
long-term-support (LTS) release with 12 months of critical fixes is a proposal, not a promise
([docs/MAINTENANCE_POLICY.md](docs/MAINTENANCE_POLICY.md)); its plan and gates are in
[docs/LTS_RELEASE_CHECKLIST.md](docs/LTS_RELEASE_CHECKLIST.md).

| Version | Supported |
| --- | --- |
| 0.5.0-rc.7 and newer | Yes: use the newest version |
| Everything before 0.5.0-rc.7 | No. Install the newest version, it goes over the old one. Versions before 0.5.0-rc.6 were not public. In versions before 0.5.0-rc.1 a project from somebody else could run its code without a question ([release history](docs/RELEASE_HISTORY.md)): do not use them |

## Reporting a vulnerability

Report it in private, not in a public issue: on
[the page of the project](https://github.com/nanomuck/nanomuck) open **Security**, then choose
**Report a vulnerability**. Only the maintainers can read such a report. If that button is missing, open an
issue that asks for a private contact and says nothing about the problem itself.

Include:

* the affected version and platform (Windows + WSL, or Linux);
* reproduction steps or a proof of concept;
* the impact you expect.

Nobody is on duty for reports, so no reply time and no date for a fix is promised. We
credit reporters unless they ask otherwise.

## Scope

In scope:

* The `nanomuckd` daemon: HTTP/WebSocket API, path containment, terminal
  sessions, job execution, artifact serving.
* The desktop shell: Tauri configuration, CSP, IPC capabilities.
* Provisioning scripts and the installer.
* Handling of untrusted projects. Opening a project must not execute code
  until the user runs a job.

Out of scope:

* Vulnerabilities in upstream EDA tools or PDKs. Report those upstream; we will
  help coordinate.
* Behaviour that requires an attacker who already has the local user's privileges.

## Security model (summary)

* The daemon binds to `127.0.0.1` only.
* **Every** HTTP and WebSocket request passes one guard (`daemon/nanomuckd/trust.py`,
  outermost middleware, pinned by `tests/daemon/test_trust_boundary.py`, which enumerates every
  route): the `Host` header must be a loopback name (this blocks DNS rebinding), and a request
  that carries an `Origin` header must come from the IDE (the desktop webview, the development
  server, or the daemon's own page), whatever its method. A web page cannot omit or forge the
  `Origin` of a cross-origin request, so other pages cannot drive the daemon.
* Command-line clients send no `Origin` and are served. **This is not a defence against another
  local user or a hostile local process**: the port is fixed and the shipped app has no per-user token
  yet (`docs/LTS_RELEASE_CHECKLIST.md` item SEC-2: built behind a flag that is off by default and not
  yet proven on a clean machine, see `docs/LOCAL_TRUST.md`). A smaller set of sensitive routes
  (tool bindings, AI review, bundle export and import) additionally require an `Origin`.
* Some views start a tool or a helper for a project before any job: the ASIC flow panel and the
  LibreLane variable editor read LibreLane's variable catalogue, a terminal starts its helpers, and
  the chip planner reads the core's ports with Yosys. None of these runs code the project ships:
  the catalogue helper runs from a folder the service creates, the terminal helpers start with an
  isolated Python and the project's helper folder comes last on the shell's `PATH`, and project
  values cannot add commands to the Yosys script (`tests/daemon/test_project_code_isolation.py`,
  `tests/daemon/test_chip_script_values.py`). 0.5.0-beta.1 and the alphas did run such code
  ([release history](docs/RELEASE_HISTORY.md)).
* **NanoMuck uses the internet in normal use, not only during setup, and does not ask first.**
  Every chip tool except Verilator and Icarus is started with `nix develop`
  (`runtime/windows/provision-eda.sh`): by builds, analog simulations and layout checks, and by the
  version checks, the catalogue and the port read of the point above. Nix renews its package index
  when its copy is older than about an hour, and it can download helper programs or a missing tool
  environment. The one run that was measured added about 30 MB to the Nix store; which servers were
  contacted was not recorded, and what a run does without internet was not measured
  ([details](docs/user-guide/RUNTIME_SETUP.md#the-internet-after-setup)). Nix is started on the
  sources of the tools, not on the project.
* `NANOMUCK_NIX_OFFLINE_READS=1` in the service's environment forbids these downloads in the
  version checks, the catalogue and the port read, and limits their time; without it they have no
  time limit of their own. It does not cover builds and simulations. It is **off by default** because
  it has not been checked on a real managed runtime
  ([docs/BETA_VERIFICATION.md](docs/BETA_VERIFICATION.md#12-050-beta2-the-offline-nix-reads-are-an-opt-in)).
* The Xschem preview of a schematic runs Tcl from the schematic, its symbols and the project's
  `xschemrc`, so it runs only after the person chooses **Run Xschem and render** (a POST that carries
  that go-ahead; `tests/daemon/test_schematic_preview.py`). What a person starts (builds,
  simulations, repository checks, native tools) runs project code by design.
* Terminal WebSockets require an IDE origin and a per-session random token.
* At most 8 terminals can be open at once. Their working directory is confined to
  the project.
* Project file access is resolved under a canonical project root. Traversal and
  absolute paths are rejected.
* EDA jobs run as a dedicated WSL user (`siliconbench`) inside the managed distribution. That
  user has **passwordless sudo** there (`runtime/windows/provision-eda.sh`), because the runtime
  and tool installers use it, and WSL mounts the Windows drives under `/mnt`. **So jobs are not
  contained:** the code of a project (its testbenches, Tcl, constraints and lab scripts) runs
  with your rights and can read and change your Windows files. Before anything of a project runs
  that this version did not make here from a template, NanoMuck asks you once for each
  folder. Your own projects from an older version are asked about too. That question is your
  consent, not a sandbox. Say yes only to a project from somebody you trust. A terminal you
  open yourself does not ask. Narrowing this is tracked as
  `docs/LTS_RELEASE_CHECKLIST.md` item SEC-3.

A written threat model and an external review are planned before 1.0. See
[docs/CERTIFICATION_AND_LICENSING.md](docs/CERTIFICATION_AND_LICENSING.md).

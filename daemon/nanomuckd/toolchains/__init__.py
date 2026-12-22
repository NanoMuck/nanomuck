"""Versioned toolchain manifests and project locks (checklist items TC-1 and TC-2).

* ``manifest``: the bundle manifest, its validation and loader (``runtime/toolchains/*.json``).
* ``lock``: ``nanomuck.lock.json`` beside a project: build, read, write atomically.
* ``installed``: what the managed runtime has installed, read through the ``Runtime`` abstraction.
* ``resolve``: the project's pin against the installed toolchain, the refusal and its options,
  the environment a run records.
* ``record``: reading a run's recorded ``environment.json`` back.
* ``api``: the HTTP routes. ``draft``: what ``scripts/make-toolchain-manifest.py`` runs.

Import the submodule you need; nothing is imported here so that the pipeline record can read an
environment without loading the web layer. The model is described in docs/TOOLCHAIN_PINNING.md.
"""

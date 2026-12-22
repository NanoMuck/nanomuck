"""App and daemon updates (checklist UPD-1, UPD-2 and UPD-3; docs/UPDATES.md).

* ``compat``    the release pair: the app (window and shell) and this service ship as one release;
                the service says which releases of the shell it works with and judges a pair;
* ``policy``    the user-level settings (notify, install when idle, off) and the record of the last
                check, kept beside the other per-user settings and never in a project;
* ``activity``  what is running now (jobs, pipelines, terminals, native tools, toolchain installs,
                runtime setup), so that nothing is updated underneath running work;
* ``api``       the routes: ``GET /api/v1/activity``, ``GET /api/v1/updates/pair`` and the settings.

The daemon never contacts an update server. The desktop shell does (src-tauri/src/updates.rs),
and only after asking this service whether updates are on and whether anything is running.
"""

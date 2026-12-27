# Install, upgrade and remove NanoMuck

**On some new Windows 11 PCs Smart App Control blocks unsigned programs. If it blocks this one, this version
cannot be used on that PC. Do not turn it off.** (Not yet checked on such a PC.)

> **What this page rests on.** The steps were written from the installer's own script and from installations on one
> developer PC. Nobody has followed them on a clean PC yet, so the words that Windows shows may differ from the
> ones below. If something looks different, stop and ask on
> [the page of the project](https://github.com/nanomuck/nanomuck/issues).

## 1. What you need

* Windows 11 on a 64-bit Intel or AMD PC (x64). Not supported: Windows 10, ARM, Linux, macOS.
* At least 20 GB free on a drive inside the PC, better 40 GB. The chip tools run in a small Linux system that
  NanoMuck adds to Windows with WSL2, a part of Windows. The drive of Windows, normally `C:`, needs 5 GB free besides
  that, also when you put the Linux system on another drive: Windows keeps WSL2 itself there. With one drive for
  everything that is 25 GB.
* Virtualization turned on in the PC's firmware. NanoMuck checks this for you after the installation.
* Internet access, for the installation, for the setup and afterwards: most chip tools check for small downloads when they
  start ([the internet after setup](RUNTIME_SETUP.md#the-internet-after-setup)). What happens to a run without internet was
  not measured.
* Windows administrator approval once, during the setup. If another person has to approve with another account, setup stops
  and says what that person has to do first.

## 2. Check the file

Open PowerShell in the folder with the installer (in the Explorer, right-click an empty place in that folder and choose
**Open in Terminal**) and run this with the real file name:

```powershell
Get-FileHash .\NanoMuck_<version>_x64-setup.exe -Algorithm SHA256
```

Compare the long number with the line for this file in `SHA256SUMS.txt`, which came with it. Capital and small letters
mean the same here. If the numbers differ, do not run the file: it is damaged or it is another file.

Equal numbers prove that the file was not damaged or changed after the list was written. They do **not** prove who made
it: the installer has no digital signature. So take the file and the list only from
[the release page of the project](https://github.com/nanomuck/nanomuck/releases).

## 3. Windows will warn you

Because the file is not signed, the browser may say that it is not commonly downloaded, and Windows may show a blue
window that says it protected your PC and does not know the publisher. If you checked the file and it is from the release page
of the project, choose **More info**, then **Run anyway**.

If there is no such choice, or if Smart App Control, your security software or a rule of your company or school
blocks the file, stop there. Do not turn any protection off: this version cannot be used on that PC.

## 4. Install and start

1. Run the installer. It installs for your Windows account only and does not need an administrator. If the PC
   does not have Microsoft's WebView2, the installer downloads it from Microsoft. If that fails, the installer says
   that WebView2 could not be installed, and stops: connect to the Internet and run it again.
2. Start NanoMuck from the last page of the installer, the desktop or the Start menu. If it is in neither place,
   run `%LOCALAPPDATA%\NanoMuck\nanomuck.exe`. The first start can be slow. If a dialog says that the background
   service could not start or cannot be reached, do what it says; more help is in
   [Troubleshooting, T-01](../TROUBLESHOOTING.md#t-01-cannot-reach-the-nanomuck-service).
3. The start screen shows a **Setup** banner until the Linux system and the chip tools are installed. Choose
   **Set up the runtime** there and follow [First run](FIRST_RUN.md) (the section *More help* below says where to find
   that page if the link does not open). Setup downloads several gigabytes, and Windows may have to restart. Two PCs with
   the same NanoMuck version can still get different versions of some tools, because setup downloads them on the day
   you run it. If a project is locked to other versions than yours, a chip build does not start, and a dialog names both
   versions and shows what you can do.
4. **Runtime Setup** fills in a folder for the Linux system, normally `%LOCALAPPDATA%\NanoMuck-Linux`. You can
   choose another one before the installation, not afterwards. It has to be a new or an empty folder, so never the one with
   the program NanoMuck in it. Write the folder down. You need it if you ever remove
   everything. Then choose **Install runtime**.
5. **How you see that it works.** **Runtime Setup** lists the steps: check Windows, turn on or update WSL, download
   Ubuntu, install the chip tools, check everything. Each one says **Done**, **Running** or **Waiting**. If Windows asks
   for your permission, choose **Yes**. *Last sign: 12 s ago* tells when something last happened. Big downloads can be
   quiet for many minutes; Runtime Setup says when it is time to look, and what to do then. You can close this window:
   setup goes on, and the line at the bottom of NanoMuck says *Setting up runtime, step 3 of 5*. Keep the PC on and awake.
6. **How you know that it is done.** Runtime Setup says **Ready**. If you closed it, a message says *Runtime setup is
   finished* and stays until you close it. Soon after, the line at the bottom says *Runtime ready*. **Stopped** means that
   a step went wrong: Runtime Setup shows the reason, and **Resume setup** goes on. If Windows must restart first, choose
   **Restart**, not **Shut down**, open NanoMuck again and choose **Resume setup**.

These folders have similar names. `%LOCALAPPDATA%` is `C:\Users\<you>\AppData\Local`.

| Folder | What is in it |
| --- | --- |
| `C:\Users\<you>\NanoMuck` | **Your projects**, unless you chose another folder when you made them |
| `%LOCALAPPDATA%\NanoMuck` | The program and its settings, the setup record and the log |
| `%LOCALAPPDATA%\NanoMuck-Linux` | The Linux system with the chip tools, unless you chose another folder or an older version made it |
| `%LOCALAPPDATA%\dev.nanomuck.app` | What the window keeps: your work in the Learn course, the theme, the last projects and the file you had open in each |

## 5. Upgrade

**From Wafersmith (0.5.0-rc.4) or SiliconBench (0.5.0-rc.3 or older):** that is this program under its earlier names. NanoMuck installs beside it and
replaces nothing. What moves and what does not is in the [release notes](../RELEASE_NOTES.md#the-program-has-a-new-name).
The steps below are for an older NanoMuck.

1. Let builds finish, save your files and close NanoMuck.
2. Copy projects that matter to you to another drive. Older versions had no fixed folder for them: they are where you
   made them.
3. Check the new installer (section 2) and run it. If it says that an older version is installed, it recommends to
   uninstall that one first, and **Uninstall before installing** is already selected. That is not needed: choose **Do
   not uninstall** instead, then **Next**. (Not yet checked on a clean PC.) If the old version was uninstalled after all,
   install the new one: section 6 says what an uninstall leaves in place.
4. If it says *NanoMuck is open*, save your files there, close the window and choose **Retry**. If it says that the
   background service is still running, choose **OK**: it has to stop before its file can be replaced, and a build that
   is still running stops with it.
5. Start NanoMuck and open the menu button at the top left, **Help**, **About NanoMuck & tool versions**: it
   shows the new version. Your projects and the Linux system stay as they were. If the upgrade stopped halfway, see
   [An upgrade did not finish](../TROUBLESHOOTING.md#t-54-an-upgrade-did-not-finish).
6. Before a project from the older version runs again, NanoMuck asks once **Run code from this project?** The question
   is there for projects from other people, and it cannot tell which older ones are yours. For your own projects,
   choose **Trust this project**.

## 6. Uninstall the app

Save your files and close NanoMuck first. Then open Windows **Settings, Apps, Installed apps**, find NanoMuck and
choose **Uninstall**. If NanoMuck is still open, the uninstaller asks you to close its window first. If it says that
the background service is still running, choose **OK** once your builds have finished. This removes the program and its place as the program that opens `.nanomuck` files. It leaves your projects, the settings and the Linux system with the chip tools, which takes most of the space. The
box **Delete the application data** also deletes your work in the Learn course (your chips and your progress) and the
preferences of the window, such as the theme and the recent projects. Leave it unticked to keep them.

## 7. Remove everything

Keep this order. The later steps delete data.

1. **Copy your projects** to another place and check that the copies open (the table in section 4 says where they
   normally are). Also copy projects that you kept inside the
   Linux system; the Windows Explorer shows them under `\\wsl.localhost\NanoMuck` (or `\\wsl.localhost\Wafersmith` or `\\wsl.localhost\SiliconBench`). If you made chips in the
   **Learn** course, open it and choose **Export my work**. Copy the file `nanomuck-learning-<date>.json` too
   (normally in your Downloads folder; not yet checked in the installed app). If you cannot find this file, leave out
   the folder `dev.nanomuck.app` in step 5: your chips are in it.
2. **Find the folder of the Linux system.** **Runtime Setup** shows it, and so does the line `installLocation` in
   `%LOCALAPPDATA%\NanoMuck\runtime-setup.json`. Write it down. If Wafersmith or SiliconBench made it (the earlier names of this
   program), the line is in `%LOCALAPPDATA%\Wafersmith\runtime-setup.json` or `%LOCALAPPDATA%\SiliconBench\runtime-setup.json`, and the Linux system can be inside that folder, in `wsl`. If neither place names a folder, go on: step 4 finds the Linux system by its name.
3. **Uninstall the app** (section 6).
4. **Delete the Linux system** with everything in it. **This cannot be undone.** In PowerShell:

   ```powershell
   wsl --list --verbose
   wsl --unregister NanoMuck
   ```

   The first command lists the Linux systems on the PC. Delete only the one named `NanoMuck`; others belong to
   other programs. One exception: if you used this program when it was called Wafersmith or SiliconBench, its Linux system
   has that name. Then use that name in the second command, and only if you do not use the old program any more either.
5. **Delete what is left**, only after step 4: the folders `%LOCALAPPDATA%\NanoMuck` and
   `%LOCALAPPDATA%\dev.nanomuck.app`, and the folder from step 2 if it is empty. The folder `NanoMuck` directly in
   your home folder is another one: it holds your projects.

WSL itself is a part of Windows that other programs may use. It stays.

## 8. Licences and source

NanoMuck's own code is under the Apache License 2.0. The installed program also contains KLayout
(GPL-3.0-or-later) and other software. The folder of the program, normally `%LOCALAPPDATA%\NanoMuck`, has the
texts:

| File or folder | What is in it |
| --- | --- |
| `NOTICE.txt` | What the program contains, and whose work it is |
| `LICENSE.txt` | The Apache License 2.0, for our own source code and for the window |
| `THIRD_PARTY\licenses` | Licence texts of the other software; the GPL-3.0, under which the service program as a whole is offered, is among them |
| `THIRD_PARTY\third-party-licences.zip` | The licence files that the packages in the program bring along |
| `THIRD_PARTY\SOURCE_OFFER.txt` | Which source files there are and how to ask for them |

The source files are published in the same place as the installer: the source of NanoMuck and the source archives
that `SOURCE_OFFER.txt` lists, with that of KLayout among them. If they are missing where you
got the installer, you did not get the complete release. The chip tools that the setup downloads are not part of the
installer. They come from their own projects, with their own licences.

## More help

If you read this page next to the installer, the links below do not open. The same pages are in the folder `docs` of
the file `nanomuck-<version>-source.zip`, which came with the installer. In the app, **Help** in the menu shows
**First run guide** and **Troubleshooting**.

* [First run](FIRST_RUN.md): from the fresh installation to the first build.
* [Troubleshooting](../TROUBLESHOOTING.md): messages and what to do about them.
* [Rollback and recovery](../ROLLBACK_AND_RECOVERY.md): going back to an older version, and what to back up.
* Report a problem on [the page of the project](https://github.com/nanomuck/nanomuck/issues); a security problem in private, as
  `SECURITY.md` in the source says. [Reporting a
  problem](../TROUBLESHOOTING.md#where-the-records-are) says what to attach. Read what you send first: logs can contain
  folder names and parts of your design.

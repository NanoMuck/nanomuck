# NAND-to-computer: upstream redistribution audit

Checked 2026-11-23 against the live upstream sources (page text read directly; the two
GitHub LICENSE files were fetched as raw text). This is an engineering audit for deciding
what NanoMuck may bundle. It is not legal advice, and it does not certify any future
integration. Re-run the check before changing the decision below.

## What upstream states

| Source | Statement found | Consequence for NanoMuck |
| --- | --- | --- |
| nand2tetris.org/license | "All Nand to Tetris materials and tools and every item appearing in this website" are under Creative Commons Attribution-NonCommercial-ShareAlike 3.0 Unported. | NC and SA terms conflict with bundling the materials in an Apache-2.0 repository that may be used commercially. |
| nand2tetris.org/license, "Request" | The authors ask that solutions are not posted publicly on the web, for example in blogs, forums or GitHub-like places. Private, instructor-run or password-protected sharing is fine. | A request, not a licence term, but NanoMuck follows it: learner-facing material never contains a complete solution to a course project. |
| github.com/nand2tetris/projects, `LICENSE` | MIT, copyright Shimon Schocken and Noam Nisan (2017). The file also credits two earlier tools it is based on. | Permissive, but it contradicts the website statement above. Which one governs the project files is not settled by the sources. |
| github.com/nand2tetris/web-ide, `LICENSE` | MIT, copyright David Souther et al (2022), same two credits. | Permissive for the Web IDE source. Its bundled project files are covered by the same unresolved question. |
| nand2tetris.org/software | The desktop tools are "supplied freely, in open source"; downloads are hosted on Google Drive. No licence named on the page. | Unknown. Nothing from the Java suite is bundled. |

The website and the two repositories disagree. NanoMuck does not pick the more convenient
reading.

## Decision

1. **No upstream file, test script, compare file, HDL stub, Java tool, Web IDE source or
   Jack/VM program is bundled, copied or translated.** Every exercise, instruction text,
   starter, test vector and fixture in the NanoMuck course is original work written for
   this repository under its own licence.
2. The course is a **companion**: it follows the same twelve-project order and uses the
   public Hack architecture and Jack/VM language specifications as the interface that lets a
   learner move between NanoMuck and the official tools. A specification (instruction
   encoding, chip pin names, VM command set, Jack grammar) is an interface, not upstream
   text. Our wording of every specification is our own.
3. The course links to the official site and Web IDE. It never loads them in the background
   (the Web IDE is an external link only).
4. **Learner-facing material has no answer dumps.** Starters are blank implementations.
   Hints explain reasoning in stages and never contain a complete circuit, assembler routine
   or compiler routine. Built-in reference chips and reference tools (assembler, VM
   translator, Jack compiler, built-in OS) exist the way the official tool suite has built-in
   chips: so a later project can be tested before an earlier one is finished. They are
   labelled as references and are not offered as the answer to the project that builds them.
5. **Maintainer solutions.** Checking the course tests needs circuits and programs that pass
   them. **The owner decided on 2026-12-19:** they stay in the private repository and are not
   part of the public source tree.
   * They are in one folder. Every file in it starts with a "do not ship" mark. Only tests
     load them, never the application.
   * The tool that makes the public source tree leaves this folder out, and it stops if any
     other file has the mark.
   * Without the folder, the tests that need a solution are skipped and say why. All other
     tests use small circuits and programs that were made up for them.
   * `app/src/learning/solutions.test.ts` checks that no other source file of the app has the
     mark and that the application does not load the folder. Where the window was built in the
     same copy (`app/dist`), it also checks that the window has neither the mark nor the text of
     a solution.

   Correction: this page used to say that the files were removed from release archives and
   that a test looked for the mark in `app/dist`. Neither was true. The source archive of
   0.5.0-rc.3 still contains them, and there was no such test before 2026-12-19.

## Not established

* Whether the MIT notices or the CC BY-NC-SA statement governs upstream project files.
  Asking the authors (the software page lists a contact address) would settle it and would
  be needed before ever bundling a single upstream file.
* The licence file inside the downloadable Java suite was not read.
* The textbook's own licence was not checked and nothing from the book is reproduced.

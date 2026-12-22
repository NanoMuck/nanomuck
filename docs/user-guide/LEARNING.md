# Learn the IDE, and build your first gates from NAND

There are two ways to learn here. **Learn the IDE** shows you this window while you work in it. The **NAND labs** teach digital logic from its smallest part and need no project and no chip tools.

On this page: [Learn the IDE](#learn-the-ide), [the lessons](#the-lessons), [a good order](#a-good-order), [first gates from NAND](#first-gates-from-nand-6-labs).

## Learn the IDE

18 short lessons of 6 to 10 steps. Each step asks for one thing, and you do it in the real window, not in a copy. Nothing starts by itself and no lesson gives you a mark.

**Start:**

1. Press **Learn the IDE** on the start screen, or choose it under **Help** in the menu button. Searching (Ctrl+Shift+P) for **Learn the IDE** works too.
2. Choose a lesson from the list. You can read all its steps first.
3. Press **Start this lesson** (**Continue this lesson** when you have begun it). If the lesson needs a project that you do not have open, the list names a sample that fits and has the button **Examples**.

**A strip then stands below your work.** It says the lesson, *Step 3 of 7*, the one thing to do, and how far it is:

| The strip says | It means |
| --- | --- |
| *Not done yet.* | Do the step. The window notices by itself when it is done |
| *Done.* | Press **Continue** when you are ready. It never goes on by itself |
| *Already so here.* or *Done before.* | There is nothing to do. Press **Continue**, or do it again |
| *The window cannot see this. Tell it when you are done.* | Press **I did this** |
| *The run is going. You can go on working.* | A run takes its time. The strip waits |
| *The run failed.* | Press **If it does not work** |
| *This step needs …* a project or the chip tools | **Examples** or **Set up tools** helps, or skip the step |
| *This works only in the installed app.* | You use NanoMuck in a browser. Skip the step |

**Its buttons:** **About this step** tells you why and what there is to see. **If it does not work** helps when you are stuck. Both lead to the page with the rest. **Show me** opens the place, and goes to the card when the step is about one check; it never starts a run or
changes a file. **Go back**, **Skip step** and **All lessons** do what they say. The cross closes the strip.

You can do other things at any time. The strip covers nothing and never takes the keyboard from you. Closed it by mistake? Search for **Go to the current lesson step**. It opens the strip again at the step where you were.

At the end of a lesson there is **One question** to think about, and **Next lesson**. **Show the answer** below the question shows what one could say, to compare with your own words. *This is guided practice, not a scored pass*: the lesson does not say that your design is right. The checks of the project say that.

**Your progress** stays on this PC, in the storage of the window (`nanomuck.tour.v1`): which steps you did, skipped, and when. It holds no project name and no file. **Start again from step 1** forgets one lesson.

## The lessons

| Lesson | Steps | You learn | A sample that fits |
| --- | --- | --- | --- |
| **Start here** | | | |
| Find your way | 7 | The search box, the menu, the keys, the help pages | none needed |
| Make a project and edit a file | 9 | Templates, files, saving, searching, the project trash | Counter Lab |
| Panels, stages and the next step | 7 | Arranging the window, and finding what to do next | Counter Lab |
| What is ready on this PC | 6 | The service, the chip tools, the process files, updates | none needed |
| **Digital** | | | |
| Run a simulation, break it, repair it | 10 | Testbench, waveform, a failure on purpose, the repair | Counter Lab |
| Read a waveform | 7 | Cursor, changes, periods, the way back to the source | Tiny8 Processor |
| Check more than one run can | 6 | Hierarchy, lint, formal checks, resets | FIFO Lab |
| From RTL to a layout | 9 | Clock, chip build, acceptance, findings, the picture | Counter Lab |
| Find, compare and review results | 9 | Old runs, reports, comparing, experiments | Build Experiment Lab |
| A circuit for neural networks | 6 | Numbers of few bits, a reference in Python, the hardware | Portable inference MAC |
| **Analog and layout** | | | |
| Simulate a circuit | 10 | Curves over time and over frequency, a changed part, the spread of parts | RC low-pass |
| Draw and verify a layout | 6 | Shapes, design rules, comparison with the circuit, parasitics | SKY130 Op-Amp |
| Digital and analog together | 6 | One project with Verilog and a circuit, and the way between | PWM to Analog Lab |
| Another process node | 7 | The same work on GF180MCU or IHP SG13G2 | GF180MCU Node Lab |
| **Micro and nano** | | | |
| Thin film: process, device, coupon | 6 | From process values to a drawing for a talk with a lab | Thin-film Resistor Lab |
| Micro and nano workbench | 7 | Process steps, calculators, materials, a run card | Thin-film Resistor Lab |
| **Finish and share** | | | |
| Keep, share, get help | 6 | ZIP files, support files, the AI helper | Counter Lab |
| From a finished design to a hand-in | 9 | Target, details, build, findings, export | Tiny Tapeout IHP Tile Lab |

The list in the window shows all samples of a lesson.

In the two lessons about micro and nano the work is done inside the **Microfabrication** window, so the strip stands there.

## A good order

1. **Find your way**, then **Make a project and edit a file** and **Panels, stages and the next step**. They need no chip tools.
2. **What is ready on this PC**. Install the tools if they are missing ([First run](FIRST_RUN.md)).
3. Digital: **Run a simulation, break it, repair it**, then **Read a waveform**. Analog: **Simulate a circuit**.
4. **From RTL to a layout**. Plan time for it: a chip build takes minutes to hours.
5. After that, take what your own project needs. The last lesson leads to a tile that you can hand in.

If you have never worked with gates and clocks, do the first NAND labs before step 3.

## First gates from NAND (6 labs)

Six small labs, after a first look at the NAND gate itself, in the spirit of the course *Nand2Tetris*: every gate is made from one kind of gate, NAND, and checked against its whole truth table.

**Open them:** **New to logic? Build gates from NAND** on the start screen, or search for **Learn: first gates from NAND**. Everything runs in the window; no project and no Linux is needed. Nothing here becomes a chip. **Close the course** or Esc leads back to where you came from. The
text of these labs (`.hdl`) is not Verilog and is not turned into it.

### A lab

* **Goal** and the idea behind it: what the gate must do and why it matters.
* **Your HDL**: write the gate under `PARTS:`. You may use `Nand` and the gates you built before. The lines are numbered. A message below the text says what is wrong, and the number of that line is marked.
* **Try it**: switch each input. The output of your circuit stands next to the expected one. **Gate trace** lists every NAND that your circuit used, with the wire at each pin.
* **Truth table**: every combination of inputs, expected and yours. Rows that differ are red. **Try this row** sets the inputs to that row.
* **Predict → check → explain**: say the output first, then press **Check my prediction**. The first lab, **Meet the NAND gate**, shows `?` in place of the answer until you do that, or press **Show the answer**. **Inspect wire** shows which gates touch a wire. In the picture bright wires carry 1 and muted ones 0. It shows at most 12 gates, and it is logic, not a layout.
* **Show a hint** gives one hint at a time.
* **Reset to starter…** puts the first text of the lab back. It asks first and says how many later gates stop passing. **Bring my draft back**, or Ctrl+Z in the text, gives you your own text again as long as the panel is open.
* **Next step** says what to do now: the next lab, or an earlier gate that must work first.

One right prediction is not a right gate. All rows must match.

### Progress

A lab passes when your **current** text passes every row with your **current** versions of the earlier gates. This is checked again whenever you edit, open the labs or import work.

* **Passes**: every row matches now.
* **Changed — check fails**: it passed before, but this gate or one it uses changed.
* **Needs an earlier chip**: a gate it uses does not pass yet. Finish that one first.

### Keeping your work

* Your text is saved in the storage of this window while you type. If that is refused, the panel says so; then export.
* If saved work cannot be read, nothing is written over it until you choose **Download the saved data** or **Start fresh (replace it)**.
* **Export my work** saves everything as one `.json` file. **Import work…** reads it back, asks before it replaces a text of yours and never takes over "passed": every lab is checked again. Files over 1 MB are refused.
* **Download HDL** saves one lab as a `.hdl` file for the official tools. The two do not keep each other up to date.

### The full course

The course goes on to a whole computer with an operating system: twelve projects. Only the small gates of projects 1 and 2 run here. **Show course map** lists them, and
**Go on elsewhere (official course)** in it opens the list of the other ten. These run in the
[official Web IDE](https://nand2tetris.github.io/web-ide/) of the authors. Open it in your browser or press **Open it here**. It loads only when you ask and needs the internet. It is a website of other people with its own storage and privacy
settings.

The course, its texts and its tests belong to their authors ([overview](https://www.nand2tetris.org/course), [project 1](https://www.nand2tetris.org/project01), [terms](https://www.nand2tetris.org/license)). NanoMuck links to
them and does not copy them. Please do not publish solutions of the course.

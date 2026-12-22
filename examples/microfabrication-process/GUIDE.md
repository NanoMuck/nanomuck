# Thin-film Resistor Lab: guide

**Path:** Microfabrication · Basic → mask review. **Goal:** Draw a resistor from a thin film, estimate its
resistance, and keep apart what you know and what you assume.

## Before you start

- You need your own copy of this sample (File → Examples). Opening a mask in KLayout needs the
  Linux tools of NanoMuck; everything else works without them.
- A film resistor is a long, narrow track. Cut the track into squares in your mind: a track 10 µm wide and
  300 µm long has 30 squares. Each square of one film has the same resistance, however large it is. This is the
  **sheet resistance**, in ohms per square (Ω/□). So R = sheet resistance · number of squares.
- All sizes in this sample are **teaching values**. No lab gave them.

## File map

- [process/process-profile.json](process/process-profile.json): the facts about the process, known or not
- [process/device.json](process/device.json): the sizes of the resistor
- [README.md](README.md): what this sample is, and more about the files

## Step-by-step workflow

Search (Ctrl+Shift+P) for **Microfabrication process**. The window has four tabs. This lesson uses the first three.

### 1. Read the facts

Tab **01 · Process & materials**. One film, one mask, three rules. The line at the top counts
**6 unknown · 3 assumed · 0 confirmed**. The metal and its thickness are unknown, because no lab has chosen
them yet. An empty value is honest; a guessed one is not.

### 2. Count the squares

Tab **02 · Device & mask review**. The track runs up and down in six legs, with a contact pad at each end.

- The track is 2060.0 µm long and has **206.00** squares.
- *Estimated resistance* says **Unknown**: nobody has told the program the sheet resistance.
- The checks say **not run**: the smallest width and gap are unknown too.

Change *Track width* from 10 to 20. Now there are **105.50** squares. This is a little more than half of 206,
because the corners became longer: the track is 2110.0 µm long now.

### 3. Enter a sheet resistance

Suppose the film is aluminium, 100 nm thick. Aluminium has 2.65e-8 Ω·m (CRC Handbook). Divided by
1e-7 m this gives 0.265 Ω per square. Type

- *Property source / assumption*: Assumed: aluminium 100 nm, bulk value 2.65e-8 ohm m from the CRC Handbook
- *Sheet resistance*: 0.265
- *Device revision*: 0.2.0

The estimate is **27.96 Ω**. By hand: 105.5 · 0.265 = 27.96. A real film of 100 nm often has more, because a
thin film conducts worse than a thick piece of metal.

Press **Save device**. Until you save, the other tabs are locked, so that no change gets lost.

### 4. Check width and gap

The checks need limits. A lab would give them. For this lesson we assume 4 µm.

Tab **01**, button **Edit process values**. For *Minimum patterned conductor width* and for *Minimum spacing between
patterned conductors* choose **assumed**, type 4, and write "Teaching value for this lesson" as source. Set
*Process revision* to 0.2.0 and press **Save process revision**. The line at the top now counts
**4 unknown · 5 assumed · 0 confirmed**.

Before you go back to tab **02**: both checks now say **review** with 0 findings. That is the right answer. The
distances were checked and are large enough, but no lab has confirmed the limit. The third rule (alignment)
says *not run*; with one mask there is nothing to align.

### 5. Lay out a test mask

Tab **03 · Test coupon array**. One resistor tells you little. Nine resistors with three widths (5, 10 and 20 µm) and
three lengths (2, 4 and 6 legs) tell you the sheet resistance and how much narrower the tracks came out.

- The table lists the squares: R01 (5 µm, 2 legs) has **157.0**, R09 (20 µm, 6 legs) has **108.0**.
- Press **Save coupon**, then **Export review package**.

The export writes five files: `coupon.gds` (the mask), `measurements.csv` (an empty list for your readings),
`geometry-checks.json`, `review.json` and `sha256.json` (a fingerprint of each file, so that you can prove later
which mask you used). **Show in Results** finds them again.

## Expected observations

- Half as many squares give half the resistance. The size of the squares does not matter.
- No resistance without a sheet resistance, and no checked distance without a limit.
- Checks say *review*, never *passed*, as long as a limit is only assumed. The exported package says so too.
- **Problems & run history** shows 0 errors and 0 warnings. One line of information stays: the process has
  9 unconfirmed values, and no fabrication is authorized. It is true and it stays as long as no lab
  confirms the values.

## Parameters and safe experiments

- **Too narrow:** set *Track width* to 3 in tab **02**. The width check says **failed** and names 13 places. Click
  it to see them. Type 20 again before you go on.
- **Same resistance, other shape:** find a width and a leg length that also give 105.50 squares.
- **Another film:** gold has 2.214e-8 Ω·m (CRC Handbook). What is the sheet resistance of 50 nm? (0.4428 Ω/□)

Predict the change before you type it. Change only your own copy.

## Troubleshooting

- **The other tabs are locked:** this tab has changes that are not saved. Save them, or type the old
  values again.
- **Saving the device is refused:** change *Device revision*. Two different devices cannot have the same revision.
- **Saving the process is refused:** raise *Process revision* too.
- **The resistance says Unknown:** the sheet resistance is empty.
- **KLayout does not open:** the Linux tools are not set up. The exported files are there anyway.

## Completion checklist and limits

- [ ] I can count the squares of a track.
- [ ] I know the difference between unknown, assumed and confirmed.
- [ ] I can explain why the checks say *review*.
- [ ] My exported files are in the Results library.

The estimate takes the middle line of the track and forgets that current takes the short way round a corner. It
also leaves out the contacts, heating and tolerances. The checks look at width and gap only.

This is a lesson, **not tapeout-ready certification**. It is not the process of any lab. A lab decides
about materials, masks, people and access. Exporting a mask does not authorize fabrication.

# Thin-film Resistor Lab

A resistor made from one thin metal film. You write down what is known about the film and what is not,
draw the resistor, estimate its resistance and lay out a test mask with nine variants.

Start with [GUIDE.md](GUIDE.md). It takes about 20 minutes. Only looking at the masks in KLayout
needs the Linux tools of NanoMuck.

This is not the process of any lab, and not a process kit for chips. The sizes
are teaching values. Unknown values stay empty. Nothing here authorizes fabrication.

## More about the files

- `process/process-profile.json` holds the facts about the process. Every fact is *unknown*, *assumed* or
  *confirmed*. A confirmed fact needs a source. NanoMuck does not check the source itself.
- `process/device.json` holds the sizes of the resistor.
- To edit the profile as text, open **Edit versioned profile JSON** at the bottom of the first tab, change
  an entry, raise `revision` and press **Validate & save profile**. A text that is not valid, a confirmed
  value without a source, a negative size, two masks on one GDS layer or a file that changed meanwhile is
  refused.
- An export writes a new folder with the GDS file, a copy of the process and the sizes, the check results
  and a SHA-256 fingerprint of each file. It does not turn the mask polarity round, adds no alignment marks
  and approves nothing.

Before a real run, ask the lab for: substrate and films, deposition and etching, thickness, smallest width
and gap, alignment tolerance, mask polarity and file format, pads and packaging, measuring equipment, and
how supervised access works.

The test mask and the import of measurements are described in the help page **Thin-film coupons**.

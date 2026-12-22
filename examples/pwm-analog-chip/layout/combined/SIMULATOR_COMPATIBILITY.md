# Pinned SKY130 diode simulation compatibility

The antenna-protected layout uses seven native
`sky130_fd_pr__diode_pw2nd_05v5` cells, each 0.45 by 0.45 microns.
Their extracted parameters (`area=2.025e11`, `perim=1.8e6`) follow
the pinned PDK's conventions; they are not SI area and perimeter values.

Ngspice 42 scales level-3 diode area and perimeter by the global scale
squared and scale respectively. Ngspice 44 changed this behavior for
explicit area/perimeter parameters. The pinned models and the newer
simulator are therefore not interchangeable for this circuit.

An isolated reverse-biased cell at 0.9 V and 27 C, with the same PDK
startup configuration, produced:

| Simulator | Current magnitude | Junction capacitance |
| --- | --- | --- |
| ngspice 44 | 401.874 microamps | 190.46 microfarads |
| ngspice 42 | 0.90111 picoamps (includes numerical gmin) | 0.256482 femtofarads |

The full-chip verification scripts explicitly use `/usr/bin/ngspice`
from Ubuntu 24.04 package `42+ds-3build1`. The general-purpose Nix
ngspice installation remains unchanged. Do not reproduce these tests with
an arbitrary executable found first on PATH. The scripts must fail when
the compatible executable is missing or has a different major version.

The 42 simulator warns that `gap1`, `gap2`, and `xw` are unsupported.
These warnings are retained, not waived as foundry signoff. The comparison
establishes a simulator/model compatibility problem, not a foundry
qualification or measured-silicon correlation.

Primary implementation references:

- https://github.com/imr/ngspice/blob/ngspice-42/src/spicelib/devices/dio/diosetup.c
- https://github.com/imr/ngspice/blob/ngspice-44/src/spicelib/devices/dio/diosetup.c
- https://github.com/StefanSchippers/xschem_sky130/blob/main/sky130_fd_pr/diode.sym

No model parameter, global PDK file, or physical diode was changed to
make the simulation pass. Full submission acceptance still requires the
shuttle's approved model/tool combination and engineering review.

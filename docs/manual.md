# The manual of Vitrall

Everything Vitrall does, the long way. To begin with, [the front page](../README.md) is shorter.

## What it does

- **Readers.**
  - Amber topologies (parm7/prmtop) and restarts, ASCII or NetCDF.
  - Amber NetCDF trajectories (CDF-1/2), read a few frames at a time, so a trajectory of many gigabytes never has to fit in memory.
    The files of a run that blew up (positions that are no numbers) are refused, or played up to their last whole frame, saying so.
  - PDB and mmCIF, first model, with bonds found from distances (exact on the 495k-atom membrane, in about 3 s),
    and by name inside standard amino acids and nucleotides, so a badly modelled side chain (4HHB's lysines) is
    still drawn whole. Of a residue at several alternate locations the most occupied is read, and where two residues share a
    place by halves (1CBN's 22, PRO or SER), the most occupied of the two, whole. What is left out is said: `objects`
    answers `lyso (structure, 2203 atoms, 697 more at other locations)`, or `model 1 / 38`. A file with lines that cannot be
    read, or cut short, opens with the rest, and `objects` and the terminal say so: `1 not read, the first at line 6`.
    The data blocks of an mmCIF (a receptor in one, its ligand in another) are one structure; another state of one is a model.
  - The points of a force field that are no atom (the EP of a four-point water, a halogen's lone pair) have no element and are
    not drawn, and a water has its two bonds whatever its topology links.
  - What a residue is comes from its name, what it is made of and what it is bonded to: one of any name in a chain is protein or
    nucleic acid (a collagen's hydroxyprolines, a tRNA's modified bases), and alone a ligand; an ion is one atom, of any metal
    (chlorophyll, CLA, is no chloride); a water has no carbon; a spermine named as a piece of a lipid (SPM) is a ligand; and a
    residue of an unknown name that repeats is a lipid only with a lipid's tails, else a ligand, however many there are.
  - Docking poses: AutoDock Vina PDBQT, SDF (V2000 and V3000) and MOL2, each pose with its title, score and properties.
    A MOL2's atom types may be SYBYL's or a force field's (antechamber's GAFF, Amber's, CHARMM's, OPLS), and its residues' numbers
    be in their names, as Open Babel and PyMOL write them (`GLY184A`).
  - Orbitals: Molden files and Gaussian's formatted checkpoints (`.fchk`, `.fch`), with Cartesian or spherical d, f and g functions.
    ORCA's Molden files (`orca_2mkl`), whose coefficients and signs are written another way, are read as what they are.
    A checkpoint must be of a calculation: one without orbital coefficients (some converters write force constants alone) is refused,
    and so is one with shells past g or atoms past radon. The geometries of an optimization or a relaxed scan are read too, each with
    its energy, when the last one is that of the orbitals.
  - Orbitals of ORCA 6: its binary `.gbw` files, read without ORCA installed, of closed and open shells, with s, p, d and f functions.
    One of ORCA 5 or earlier, without a basis (the `_MM.gbw` of a QM/MM run: open the one of its QM part), cut or damaged, or with
    shells past f or atoms past radon is refused, saying why. For an older one, `orca_2mkl NAME -molden` writes a Molden file.
    One of a QM/MM run with an active region is refused too: it does not say which of its atoms the orbitals are of.
  - The geometries of an ORCA optimization, each with its energy: its `NAME_trj.xyz`, with the `NAME.gbw` of its orbitals.
  - Geometries without orbitals: an `.xyz` alone, of one or many, all of the same atoms. Of each comment only the energy is read, when
    it ends in one as ORCA writes it (` E -2012.98957`). A file cut or damaged is refused, saying at which geometry.
  - Outputs of Gaussian (`.log`, `.out`): the geometries its optimization, scan or path went through, each with its energy (SCF, MP2,
    a double hybrid or ONIOM; none after a method whose energy is not read, as TD-DFT, CIS or coupled cluster, nor at a step cut
    short). Of a job that moves no atoms, a frequency one too, the first geometry alone. An output has no orbitals: they are in the
    checkpoint, that Gaussian's `formchk calculation.chk` turns into the `.fchk` that opens here. One of ORCA is refused: open its
    `.gbw`, or its `_trj.xyz`.
- **Rendering.** Atoms and bonds are ray-cast on the GPU, so spheres and cylinders are exact at any zoom.
  - Lighting: screen-space ambient occlusion, refined over frames while the view is still, its history carried along
    while the camera turns so the shading flickers less, then depth fog and outlines.
  - A last pass smooths the stair-steps along edges, in the view (but under Swift) and in every figure, and leaves the
    selection light crisp.
  - Seven looks: *Studio*, *Illustration* (flat colour with ink outlines), *Swift* (plain light, no shadows or
    outlines: the view moves freely on a modest computer), *Engraving* (an old scientific plate: ink lines that
    follow the light, on warm paper, spaced in proportion to the picture's height, not in pixels) and three for a page's
    picture, *Clear* (white), *Warm* (warm paper) and *Night* (a dark ground), where the ribbon and the surface fade about
    the middle and the atoms do not. `look gloss` and `look basic`, looks since removed, open Studio and Swift.
- **Orbitals.** ψ is evaluated on a grid by a compute shader straight from the basis set. Isosurfaces are built on the GPU with surface nets.
  - The menu holds the orbitals around the gap: `HOMO-2` to `LUMO+2`. Of an open shell with beta orbitals, those around the gap
    of each spin, `alpha-HOMO`, `alpha-LUMO`… then `beta-HOMO`, `beta-LUMO`…; it opens at `alpha-HOMO` (`beta-HOMO` when no alpha orbital
    is occupied), and `orbital beta-homo` shows another.
  - An optimization (a `.fchk` that holds one, or an ORCA `.gbw` with its `_trj.xyz`) opens at its last geometry, with its orbital,
    and plays as a trajectory does, the bar naming each frame's energy: `frame 3 / 20 · -9767.40235 Eh`. An ORCA run cut short has
    one geometry more in its `.gbw` than in its `_trj.xyz`: it is the last frame, without energy. The orbitals are of the last geometry alone, so no other
    frame shows them; an orbital or an isovalue chosen meanwhile is drawn once back at it. `align` and `center` need a
    trajectory, and a saved session does not keep the frame. The path of an IRC in a `.fchk` is not shown.
  - The geometries of an `.xyz` alone (a scan, a reaction path, a single structure) open at the first and play in the same way, without
    orbitals: `orbital`, `iso`, `lobes` and `levels` are refused, and the Orbital section is Molecule, there only for its bonds.
    Those of an output of Gaussian play so too, but open at the last. When the output has only the standard orientation, another at
    each step, each geometry is turned to lie over the one before. The points of a scan and the two ways of a path come in the order
    they were computed, and that an optimization did not converge is not said.
  - The lobes of an occupied orbital are red and blue, one colour for each sign, and those of an empty one amber and teal, so a
    HOMO and a LUMO are told apart at a glance (occupied is over half an electron). Each pair is yours to choose:
    `lobes color occupied purple teal` or `lobes color empty purple teal` (names or `#rrggbb`), `lobes color purple teal` for
    both, and `lobes color default` gives back the usual ones. `lobes opacity 65` (10 to 100) makes them translucent, so the molecule
    shows through; only the nearest lobe is drawn at each point, so the two colours never mix. `lobes opacity 100` makes
    them solid again, and `lobes` alone says how they are. The choice stays from one orbital and scene to the next,
    `undo` takes it back and a saved session keeps it. The Orbital section has the same: a swatch for each sign, for the occupied and
    for the empty, Default, Translucent and its opacity.
  - Which electrons each orbital holds, and of which spin: the button Levels of the Orbital section (`levels on`, `levels off`)
    lists the menu's orbitals from the highest energy down, each with its electrons as arrows, ↑↓, ↑ or none, under the count
    of all the electrons in the file's orbitals: `10 electrons: 6 ↑ and 4 ↓, 2 more ↑`. Alpha's and beta's are a column each: they are different
    orbitals, never paired. A click on a level shows its orbital. An occupation that is no whole number (natural orbitals)
    is written, `1.37 e`, without arrows, and the count is then of the total alone. The levels are evenly spaced, not at the
    height of their energies. With pseudopotentials the cores' electrons are not in the file, nor in the count.
    `levels png NAME`, as Save image, saves the diagram as an image, dark on white.
  - `lobes label on` names the orbital drawn, with its electrons, under the molecule, on screen and in every figure: `HOMO ↑↓`,
    `alpha-HOMO ↑`, `LUMO`; `lobes label off` takes the name away. The box Name and electrons does the same. The choice stays as the lobes' colours do.
  - The bonds of a calculation are found by distance: atoms closer than 1.15 times the sum of their covalent radii (Cordero et al.,
    2008), at the geometry shown: along an optimization or a path each frame has its own. A metal is not joined to the atom between
    two it holds, both nearer to it, of another element than that atom, and neither carbons nor hydrogens: a calcium is held by the
    oxygens of a carboxylate, not by its carbon; an allyl's carbons are all joined. Two metals side by side, as the irons of an
    Fe4S4, are not drawn as a bond, whether they have one or not, and this is said: in the Console as the scene opens, with each figure saved, and by `bonds`:
    `bonds · 6 drawn · 1 Fe-Fe contact (2.70 Å) not drawn`. `bonds metal-metal on` draws them, `off` leaves them out again, as the box at the
    end of the Orbital section does; the choice stays from one scene to the next, `undo` takes it back and a saved session keeps it.
    `bonds caption` gives a sentence for the figure's caption. A structure (PDB, mmCIF) has rules of its own, the next ones.
  - In a structure, the metals are drawn bonded to what holds them, as its file declares it: the LINK records of a PDB,
    `_struct_conn` in an mmCIF, up to 4 Å, between atoms of the same copy of the crystal and of the alternate location shown. A
    transition metal of which the file declares nothing is bonded to the N, O, S, Se and halogens of other residues closer than 1.15
    times the sum of the covalent radii; and any transition metal, whatever the file declares, to a carbon as near that ends its
    molecule, as carbon monoxide's on a heme: files leave those bonds out. Sodium, potassium, magnesium, calcium and the other
    main-group metals are bonded to other residues only where the file says so. Here too, no metal is joined to the atom between
    two it holds, unless the file declares it. Two metals are never bonded: the irons of an Fe4S4 are held by its sulfurs.
    Every bond of a metal, in a calculation too, is a thin rod of glass, seen through; any other, a solid stick. Those to other residues
    join no molecules: `bymol` stops at them, and an ion under cartoon is still a ball. CONECT records are not read, and
    `bonds` and its options are for calculations only.
  - Bonds half made or half broken, as those of a hydrogen in transit in a transition state, are drawn dashed: two non-metals
    beyond that distance but within the sum of their radii plus 0.4 Å. `bonds` counts them: `bonds · 3 drawn, 2 partial`.
  - You can put or take a bond between any two atoms of a calculation: `bond S1, S2` draws a whole one, `bond partial S1, S2` a
    dashed one (a carbon at 2 Å, which the rule leaves out) and `unbond S1, S2` none, each S an atom
    (`bond index 0, index 1`), or one selection of two (`bond selected`). With two atoms selected, the Orbital section has the
    same: Bond, Partial and None. `bonds reset` gives back those found by distance. What you change holds in every frame, and is
    counted (`1 changed by hand`) in those where the distances say otherwise. It goes with the scene: `undo`
    takes it back, and a saved session keeps it. A bond you put is drawn however far apart its atoms are.
  - Switching orbitals or isovalues takes about 15 ms.
  - Every run checks the GPU values against the CPU reference shipped with the orbital (relative error about 1e-6, the float32 limit).
- **Figures.** One way to save a figure: the Figure tab's Save PNG (a name, `SCENE-LOOK` until you type
  one, and a size: 1920 × 1080, 4K, 8K, Custom or a print width; under them, what the picture will measure) runs
  `png NAME W H`, which saves the PNG next to the server and says where under the button; nothing is downloaded. It also works headless: `vitrall bench` renders
  figures without a window.
- **Trajectories.** A playback bar: play and pause, step, a slider with the numbers of the frames under it, the frame
  shown and its time (in ps, from 1000 ps on in ns), and the speed (2–30 frames/s). Click the frame shown to type the one
  to go to, then Enter.
  - Frames stream from the core in blocks of about 32 MB, with up to 512 MB cached. One you seek (the slider, a step)
    comes on its own first, unless its block is there or small: over a slow network too, the slider shows frames as you
    drag it and the one you leave it at comes at once. Its block follows if you stay there, and is dropped if you leave.
  - While its water is hidden, a run is played and dragged without it, several times faster over a slow network: of a
    system of 137,000 atoms, 15,500 a frame. The water of a frame comes once you stop there, or as soon as a command
    needs it: the line says `waiting for the water of the frame shown…`, the frame stays, and the answer is that of the
    whole frame. With water drawn, measured, in a surface or fitted on, and while interactions or overlaps are shown,
    frames come whole; and so they do always in a run with little water.
  - Only positions change: the camera and the style stay put. Space and the arrow keys play and step,
    but for Space on a button or a box in focus, and the arrows on a slider other than the bar's.
  - A run written without putting its molecules back in the cell, or with a dimer in two halves, is looked at with
    `wrap on`: every frame drawn and measured with its molecules whole, in one cell around the protein. The files never
    change.
- **Docking poses.** A receptor with its poses: a list ordered by file or by score, the arrow keys to go
  through it, and the camera framed on the pose. A docking opens like any structure: its receptor a ribbon, the
  pose drawn over it as licorice.
  `pose add N` (or Keep this pose, under the list) keeps pose N in the view as an object of its own, `NAME-N` (`dock-2`),
  its carbons in a colour of their own, so the next poses shown can be compared with it superimposed; `close dock-2`
  takes it away.
- **Picking and selecting with the mouse.** A click on an atom names it («A:ASP 189 · OD1») next to the atom
  and in the panel, and selects at a level: by default its residue for protein and nucleic acid, its whole
  molecule for a ligand or a haem (`level atom|residue|chain|molecule|object` sets it). What you see at the pointer's
  tip is what it takes: a sphere's atom, a stick's by the half you click, the residue of a ribbon or a surface; with nothing
  there, the nearest thing within 6 pixels. Shift+click adds or removes; a click on empty space clears. `]` widens the selection a level (`widen`), `[` goes back
  (`select back`, 20 steps). Escape clears the pick only.
- **The selection light.** What is selected gets an ink rim and an amber band around its silhouette, and the
  rest is dimmed (`marks dim 0–1`); it fades in, `g` or `marks off` hides it, and it never reaches a figure.
- **Selections.** A small language picks atoms by name, residue, number, chain, element, index,
  molecule type, distance and residue: `chain A and resi 140-150`, `byres within 5 of resn UNL`,
  `name C2*`, `not water and not lipid`. The panel says how many atoms and residues it takes, and
  Zoom frames them. `within` uses a spatial grid: on the 495k-atom membrane it takes well under a second.
  `selected` combines like any term (`show only selected or water`, `byres within 5 of selected`), and `bychain`,
  `bymol` (bonded molecules) and `byobject` widen a selection.
  A field takes several values, `name N CA C`, but a word of the language after the first needs its `and`, and one without
  it is refused: `'within' after 'name CA': write 'and' before it`. So is a set's name that nothing in the scene has,
  `chain A site`: `'site' after 'chain A' is a set: write 'and' before it`. Right after the field it is a value, `resn ALL`, but for `and`,
  `or`, `not`, `of`, `within`, `byres`, `bychain`, `bymol` and `byobject`. No object is named by one of these: a file `OF.pdb`
  opens as `OF-1`.
  A residue is named as its file names it, with its insertion code: in trypsin `resi 221` is GLN 221 and `resi 221A` is ALA 221A
  (upper and lower case are two), while a range, `resi 184-221` or `resi 221-221`, takes every residue of those numbers, whatever
  their letters. Where there is no 60 but 60A and 60B, `select resi 60` takes nothing and says so: `resi 60: here only 60A, 60B`.
- **What was chosen stays chosen.** The selection, a rule, a set and the surface stay on the atoms they were given to as other
  objects are added or closed. As another pose is shown they follow their words where these named exactly those atoms,
  so a pocket follows its ligand, and stay on their atoms elsewhere, so a pose kept beside keeps its colours. `selection`,
  `rules`, `sets` and the panel say words that name those very atoms, `(protein) and object 1CBN`, or that there are none:
  `byres index 200 (its words name other atoms now)`.
- **Style rules as layers.** `rules` lists the style rules in the order they apply, numbered, an off one marked.
  `rule N off` keeps a rule in its place but applies it nowhere, and `rule N on` brings it back. `rule N up`,
  `rule N down` and `rule N to M` move it: on an atom, the last rule wins. `rule N = color green, pocket` puts
  another rule in its place. N is a rule's number or `last`. Each change is one undo step, and a session keeps an
  off rule off. The rows of Style rules, in the right panel, do the same: a row's box turns it off and on, a colour rule's swatch and a
  representation rule's menu change it in place, a row dragged onto another moves it there (Alt+↑ and Alt+↓ on its
  box too), and a click on its label puts `rule N = LINE` in the console to be rewritten; each sends the `rule` line.
  The section starts folded: its heading counts the rules ("3 rules"), and a click on it opens it, with the sticks'
  thickness and Reset styles; the browser remembers it folded or open, and it is no command, so no undo step.
  A colour rule can colour one part alone: `color orange, resn BEN, cartoon` colours only the ribbon, `…, atoms` only
  the atoms and `…, surface` only the surface; without a part it colours all three. `color default, …` takes the colours off
  the same way.
  `opacity 40, protein, surface` makes the protein's surface translucent, so the ribbon shows through it
  (`…, cartoon` the ribbon, `…, atoms` the atoms, their spheres and sticks; without a part all three; without a
  selection all; 100 is opaque); it is a rule like the colour rules, listed, turned off, moved, removed, undone and
  kept by sessions. Translucent atoms are one layer: where a sphere meets its sticks, or atoms overlap, the joint is
  no darker. The palette has "Make the surface translucent" and "Make the selection's atoms translucent".
  In the right panel, the Opacity slider, under the colours, does it on the selection, or on everything with none,
  for the part chosen over them (All, Atoms, Carbons, Cartoon or Surface); dragged again on the same
  target (the same text and atoms) and part, it rewrites the rule it made rather than adding another, and it shows the opacity the target
  shares ('mixed' where it differs). An opacity rule's row has a slider of its own, as a colour rule has its swatch.
- **Named sets.** `define pocket = byres within 5 of resn UNL` names the atoms a selection takes now; the name
  then works wherever a selection does, in any case (`select pocket`, `color red, pocket and not protein`,
  `focus lig`). `define site = selected` names what is selected. A set is its atoms, not its words: redefining it
  leaves the rules, the selection and the sets made through it as they were, each holding the set's text rather
  than its name. `sets` lists them with their atom counts, `undefine NAME` removes one. A name starts with a letter
  (then letters, digits or `_`) and is no word of the language, nor one a command reads in place of a selection
  (`back`, `off`, `on`, `color`, `cartoon`, `atoms`, `surface`, `only`, `partners`,
  `distances`). Each scene keeps its own sets, and a session
  saves them as `define` lines. They are not undo steps, as selections are not. The menu Select has them too:
  *Save as a set…* starts the line for you to name the selection, and *Sets* lists them, to select one.
- **What can be selected.** Select, in the left panel, has the parts of what is open (protein, ligand, water, ions, the
  lipids or nucleic acid where there are some) and its chains: a click selects, Shift+click adds; what there is not is
  greyed. With several ligands, Ligand lists them one by one (`FAD A 501`). The menu Select widens what is selected:
  *Extend to* its neighbours within 5 Å, its whole molecules or its whole chains.
- **What is selected.** At the top of the right panel, always in sight: `Everything`, or in amber what is selected
  (`BEN A 1`), with its atoms and how many are hidden (`1701 atoms, 62 hidden`); a field to type a selection in, Enter
  selecting it; Zoom, Focus, Show, Hide and Show only. All that is under it, in Style, acts on that: how it is drawn, and,
  on the part of it you choose once (All, Atoms, Carbons, Cartoon or Surface, the others keeping theirs), by which scheme it
  is coloured, six swatches, a colour of your own, Default, which gives the first colours back, and how opaque it is; the
  scheme and the opacity shown are that part's. Swatches tried one after another on the same selection and part leave one
  rule, the last, Default too, and each is an undo step. Each control's title says what it does and the line it sends;
  a colour's says the line that adds it, though the next one tried sends `rule N = color …`, to rewrite that rule.
- **Styles per selection.** Show or hide a selection, draw it in its own representation, give it a
  colour. A selection can also be coloured by a scheme, as in `color chain, resn BEN` or
  `color secondary structure, protein` (its short name, or the one in the panel's menu). `color default, SEL` gives it its
  own colours back, those it would have with no colour rule, and `color default, SEL, surface` those of its surface alone;
  the palette has "Give the selection its own colours back". The rules apply in order on
  top of the base style and follow the ligand from pose to pose. Draw as and the schemes, in the right panel, act on
  the selection when there is one, and on everything, whose base style they change (a scheme on one part alone is a rule),
  when nothing is selected (a click on empty space clears the selection).
  Bonds take the thinner stick of their two atoms. `show only SEL` leaves SEL's atoms alone, in one undo step.
- **Answers that say what is seen.** `show resi 57` answers how many atoms it took and that they are in the ribbon;
  `draw licorice, water` with water off, `none drawn: 62 with water off`; `color red, protein, surface` without a surface,
  `no surface there`; `scheme rainbow` under colour rules that cover everything, `nothing changes: rules are over it`.
- **Console.** The same from the keyboard. A click on the strip under the view opens the console, ready to type in; Escape or
  another click closes it, and the strip then says the last line run and its answer. `hide not byres within 6 of resn UNL`,
  `draw ballstick, resn UNL`, `color orange, resn UNL and elem C`, `color element, resn UNL`, `zoom resn UNL`,
  `select …`, `remove 2`, `reset`. The arrow keys walk its history; a mistake answers
  `error at N: …` and changes nothing. What a click in the panel or `vitrall cmd` sends shows in the
  console's log too, so any click can be repeated by hand or from the shell; a click on a logged line puts it back in the
  input.
- **Objects.** Several scenes open at once, each an object: `add cage` puts the scene `cage` beside what
  is shown (*+ Add* does the same, and so does a file dropped on the window), `object cage off` hides it, `close cage` closes it, `objects` lists them.
  In an empty window, `add cage` opens it.
  The left panel lists them, each with a box to hide it, a small pane of glass in the colours it is drawn in, its name (a
  click selects its atoms) with how many of its atoms are selected, `model 1 of 38` when its file has several, and its menu,
  *···*: zoom to it, superpose it, rename it, close it.
  Each structure added has its carbons in a colour of its own, told apart from the others' with any colour vision, by an
  ordinary rule (`color #238c8c, object cage and elem C`) that you can turn off or remove; the first one keeps its colours.
  The camera stays where you had it when what comes is in the picture, or lies about the part you were looking at; else
  it moves back, without turning, until everything is seen.
  `add 4g73` and `open 4g73`, a PDB code that no scene has, download the entry from the RCSB PDB and show it in the window
  where you typed it (the others only list it): `add` in the scene you typed it on, and `open` unless you asked for another
  scene meanwhile. If it comes too late for that, the status line says so, and the line that shows it.
  `object lig = resn BEN` (`object NAME = SEL`) copies the atoms selected, where they are now, into an object of their
  own; the original does not change, and the copy stays put as the frames play or the poses change. A copy takes
  a name of its own, never one of the scenes listed.
  `object lig = resn BEN, move` moves the atoms instead: nothing on screen changes, but they are now an object of their
  own, hidden, closed or renamed alone, and every rule, selection, set, label and measure keeps them (one that said
  which object held them, `byobject`, by their indices from then on). Moved out of a hidden object, they stay hidden.
  An object closed is named by no rule, selection or set any longer: another given its name later is not meant.
  `object w = water, move` then `close w` takes the waters away. Whole residues of one object at a time only, and
  never a docking's or a trajectory's atoms (the next pose or frame would bring them back: copy those).
  `rename cage, host` (`rename OLD, NEW`) gives an object another name, and every rule, selection, set and measure that
  said the old one says the new. `open NAME as NEW`, `add NAME as NEW` and `pose add N as NEW` name what they open, so
  the same structure can be open twice: `add tryp as ref` beside `tryp`.
  `place cage 10 0 0 0 0 0 1` (`place NAME X Y Z QX QY QZ QW`, a translation in Å and a rotation as a quaternion) puts an
  object somewhere else as one rigid body, and everything drawn and measured on it follows, on every frame and pose; its
  file's coordinates are not touched: `place cage off` puts it back exactly, and `place cage` says where it is. A docking
  takes along the poses kept from it; a calculation cannot be placed. It is one step of undo, and a session keeps it.
  `superpose 4G73 on mio` (or *Superpose on mio* in its menu, which lays it on the first object) puts one structure on another: the
  chains that are alike are found by their sequences, whatever their letters, their order or Amber's names, paired as they fit
  best, and fitted on all their CA (C4' for nucleic acids). It answers which chain went on which and how well:
  `superpose · 4G73 on mio · A on 1, B on 2 · 1.81 Å over 926 CA, 98 % identical · 640 within 2 Å`. `, core` fits on the part
  that agrees best and gives its number too; `, A=2 B=1` pairs the chains you say; and a side can be a part,
  `superpose object 4G73 and resi 1-90 on object mio and resi 4-93`. Nothing moves when no chain is alike. Laid so, the two do
  not touch: `interactions` and `overlaps` of one leave the other out, and say it, until either is moved.
  Selections reach across them: `object cage`, `within 5 of object lig`. A trajectory plays among other
  structures, moving only its own atoms; structures added beside a docking stay as the poses change. With
  several objects, a picked atom's label starts with its object: «cage/A:TRP 6 · CA».
- **Scenes.** The scenes' button in the title bar, which says what the one shown holds, opens a menu of them all: choose one,
  or type `open NAME`, to go to it. A scene left comes back as you left it,
  whole: every structure in it, and all that was done to them (styles and rules, sets, the selection and those before it,
  labels, measures, the surface, interactions, overlaps, the box, the camera, the look and the plate, undo and redo). A
  trajectory comes back stopped at the frame you were seeing, wrapped and aligned as it was, and a docking at its pose,
  with the poses you kept. One opened for the first time is seen from the front and has no plate, whatever was open before;
  the look and the background stay. The menu says what each holds: `mio + 4G73`. `open NAME fresh` starts it again, as when it was
  first opened, and so does "Start this scene again" in the palette; `open NAME as NEW` brings it back with its first
  object renamed. A calculation opens afresh each time, for now. What is kept goes with the window (to keep it longer,
  save a session), and past ten million atoms in all, the scenes left longest ago keep their styles alone: the Console
  says so as one opens again.
- **From a cluster.** After `vitrall link`, once on your computer, `vitrall FILE` typed in an `ssh` session opens its
  window on your computer; so it does in one begun from there, once the cluster is linked too, or with `ssh -J`.
  `vitrall serve` runs on the node, next to the data; the view runs on your computer's GPU through an SSH tunnel.
  Nothing is downloaded. A file dropped on the window goes the other way, from your computer to where Vitrall runs, up
  to 512 MB. From the node's shell, `vitrall open FILE` shows a file in the view, and `vitrall cmd LINE` runs a console line there. See
  [on a cluster](#on-a-cluster-the-files-stay-there).
- **Skins.** How the page looks is apart from what it does. One look today: *taller*, hand-made (paper grain,
  pencil rules, Fraunces and Recursive, the app's coloured logo), light, in its one theme, *Paper*. A skin is a
  folder of two stylesheets plus a line in the list of skins, so another look can be added: then it is chosen with
  `ui skin NAME` (or `?skin=NAME`) and remembered; `ui skins` lists them.
- **The page.** A title bar (logo, title, menus, the scenes, Find a command), on the left what is open (the objects, a
  docking's poses) and what can be selected of it, on the right a panel of two tabs, Style (what is selected and how it is drawn) and Figure (the figure's look and export),
  and, under the view, the run's bar while there are frames and one strip that opens and closes the console (with the right
  panel hidden, it says what is selected).
  **View** hides each panel and brings it back, and its *Only the image* leaves the title bar, the image and what is
  under it; `ui left|right on|off` and `ui layout clear|default` do the same, and `ui inspector|dock` the rest.
- **Sequence.** *Sequence*, at the bottom left, opens the letters of each chain under the image, with its helices and strands
  above them and the colours of the image below. Click a residue to select it. Shift+click another and everything
  between the two is selected too, or drag over them. Ctrl+click (⌘ on a Mac) adds one or takes it away, and the name of a chain
  selects it whole. What you select in the image is lit there. The same numbers are one under another, so a drag over two rows
  takes the same residues of both chains. A dot is a residue that the structure lacks.
- **Menus.** File, Edit, Select, View, Tools and Help hold what the program does, each row with its key or the command
  line it runs. One that needs something from you («Rename…», «Distance…») starts its line in the console with the
  part to write selected: write it and press Enter. Help has what the mouse and the keys do (`help keys`) and how a
  selection is written (`help selections`).
- **Command palette.** Ctrl+K (on a Mac ⌘K: there ⌘ does what Ctrl does), or *Find a command* in the title bar, finds any action by typing («draw lic…») and runs its command line; one that cannot be
  run now is greyed and says why («needs a selection»), here and in the menus, and what is on is marked. `actions WORDS`
  lists the same from the console or `vitrall cmd`.
- **Cartoon.** `style cartoon` or `draw cartoon, SEL` draws proteins as ribbons: helices as bands on a
  round cylinder, strands as flat bands ending in an arrow with corners, loops as round tubes, each ending in a
  clean flat face where the next begins, from a secondary structure computed in the view (DSSP: hydrogen-bond
  energies). It agrees with the authors' HELIX and SHEET records about 90% of the time. `select helix`, `sheet`
  and `coil` select by it.
  - A structure opens as cartoon: coloured by chain when it has several polymer chains (protein or nucleic acid),
    else by secondary structure. Two objects' chains of one name are two chains, of two colours. Ligand carbons
    stay green and the other atoms keep their element's colour. `reset` gives this look back.
  - Ligands and water under cartoon stay as licorice; an atom with no bond (an ion, a water without hydrogens) is
    drawn as a ball, as in ball and stick, in licorice too.
  - The ribbon takes its residue's CA colour, so `color red, chain A` works.
  - It follows a trajectory frame by frame.
  - A click on the ribbon picks the residue's CA.
  - The selection light outlines the ribbon too.
  - The ribbon is a layer. Drawing some residues in another representation (`draw licorice, byres within 5
    of resn BEN`) adds their side chains, rising from the ribbon, and keeps the ribbon whole. Backbone atoms named
    alone (`draw licorice, resi 57 and name N`), and those in spacefill, are drawn over it. `hide SEL` takes the ribbon of
    SEL's CAs with it and brings no sticks, and `show SEL` of the same atoms gives back the picture there was;
    `show cartoon, SEL` gives the ribbon alone, and `hide cartoon, SEL` leaves the atoms as sticks.
- **Focus on a ligand.** `focus resn BEN`, the `f` key or the right panel's Focus button build the usual view of
  a pocket in one go:
  - the protein as ribbon, with the side chains and the nucleotides within 5 Å as licorice, their carbons grey;
  - the ligand as licorice too, with teal carbons, its metals as balls (both colours on the atoms only, `…, atoms`: a surface
    keeps its colouring);
  - far water and ions hidden; the ligand, the pocket and the ions within 5 Å drawn, whatever hid them. A hidden object stays
    hidden, and so do hydrogens hidden on purpose (`hydrogens off`, `hide elem H`);
  - the pocket framed, the clipping plane in front of all of it, and the ligand selected.

  What you coloured or drew there stays as you made it, before `focus` or between two: `color red, resi 189`, then `focus resn
  BEN`. What you did on more than that place (`color white, protein`) before the first gives way to it. `focus off` takes its rules
  and the clipping plane off, and leaves the rest.

  It answers what is there: `focus · 9 atoms · 8 residues within 5 Å · with A:ZN 901 · ZN (2.23 Å) · 4 waters within
  3.5 Å not drawn`: the residues of protein and the nucleotides; what else is within 5 Å, ions, other ligands or lipids, left as
  they are, by the distance from the ligand to their nearest atom, hydrogens counted, drawn or not, three at most, then
  ` and N more`; and the waters that stay hidden (`water on` shows them).
  It runs ordinary console lines, which the log shows, so each step can be repeated, changed or removed (`remove N`, `reset`).
- **The picture of a ligand.** `figure resn BEN` is the line to start from: it makes the picture of a ligand and what holds it,
  ready to save (`png`), in the look *Clear*, or in another, `figure resn BEN, night` or `, warm`. In the palette, `Figure of the
  selection`.
  - It draws the ligand, its polar contacts named and measured (N, O or S within 3.5 Å, all those of each of the six nearest
    residues), the metals it holds or touches with all that they hold, and what is bonded to it, over a pale ribbon, seen from the
    ligand's clearest side. Two oxygens that both only accept a hydrogen bond are no contact, unless they are within 2.7 Å; nor is
    a second one of a residue at too sharp an angle. A residue that holds the ligand by its backbone alone has its side chain in a
    paler colour. Other waters and ions, and the hydrogens on carbon, are not drawn.
  - The ribbon is solid at the residues that hold the ligand, and fainter the farther it is from it; what of it would cover them
    fades.
  - It answers what it found and how much of it is seen: `figure · 9 atoms · Gly 219 C=O 2.8, Asp 189 2.9 2.9, Ser 190 3.0 Å · 97%
    seen`: each contact's distance, and of a residue there by its backbone, where: `C=O`, `NH` or `side chain`. With more than six
    residues it says who is left out: `left out Phe 140 C=O 3.1 Å`. Of a ligand in several places it takes the first, and says so.
  - It takes off the labels and the measures there were, and the rules of a `focus` or a `figure` before. What you coloured or drew
    on those very atoms stays, as with `focus`. Its lines are ordinary ones too; `focus off` takes its rules off, and one `undo` all
    of it but the camera, the selection and its marks (`marks on`).
- **Figures from the console.** `png NAME [W H]` saves the view as a PNG (1600×900 by default) next to the
  server, and says where, and of which frame, pose or orbital it is: the same line the Figure tab's Save PNG runs. Asked
  for right after a pose or a frame, it waits for it. It also works from `vitrall cmd` on a cluster.
  - It says what the picture lacks of what you asked for: the labels, by cause, and the atoms selected that the clipping
    plane cuts: `png fig.png · 1600×900 · pose 4 · clip cuts 3 of the 9 atoms selected · labels not drawn: 2 without
    room (Asp 189, Ser 190), 1 out of the view (Ile 73), 1 of hidden atoms (His 57) · saved PATH`.
  - The label of a residue (`label SEL`) is drawn while an atom of it, or its ribbon, is; hidden, it waits for the residue
    to be shown again. It says `Ser 195`, with its chain, `Ser 195 (A)`, when the labels drawn are of more than one, in
    the residue's colour, and goes where it hides least, beside its own atoms; a distance goes on its line or beside it.
    `label size 20` makes them all larger, from 6 to 100 (13 at first), in the view and in figures.
  - A pose shown behind the plane that `focus` set for another says so in the Console, with what mends it: `pose 4 · clip
    cuts 12 of the 24 atoms selected · clip selected, or clip off`.
  - `png NAME card` says in words what the picture shows of the selection, for who cannot tell it by looking, a program
    among them. The picture is the same; the answer has more lines, such as:

    ```
    of · A:HEM 142 · 43 atoms
    seen · 83% · 177 × 232 px · covered by A:VAL 93 4%, A:HIS 87 3%, A:ARG 92 3%, A:PHE 98 2% and 2 more
    beside, not drawn · 3 waters from 2.84 Å, 9 residues by their ribbon alone
    others alike · B:HEM 148, C:HEM 142, D:HEM 148
    ```

    How much of what the selection shows alone is seen, how large it is and what covers it; the residues within 4 Å, and the
    waters within 3.5 Å, that are not drawn; the other ligands and ions of the same name. It also says what is out of the
    picture, seen through something translucent, or before the clipping plane. They are numbers, not a verdict. It needs a
    selection, which `focus` leaves; `card` goes after the sizes, in any order with `dpi N` and `transparent`.
- **Figures for print.** Every option is optional; without them a figure is the same as before. Sizes can be
  lengths: `png fig 85mm` is one journal column (1004 px at the default 300 dpi), and its height follows the view.
  `dpi N` (72–2400) is written into the PNG, so Word or Illustrator places it at its size. `transparent` leaves the
  background out. The framing is always the view's: move the 3D view to frame the figure. In the Figure tab, Size
  has 85, 114 and 178 mm widths and another of your own, with a Resolution of 300 or 600 dpi, and the line under them says what
  the picture will measure as you change them or the view (`85 × 67 mm · 2008 × 1576 pixels`); Transparent background is a box.
- **A plate for figures (optional).** `plate Fig. 1 · Trypsin with benzamidine` frames every figure as a plate of an
  old scientific atlas: a fine double rule around the molecule and the caption centred under it, in small caps. The
  figure keeps its size, and the plate scales with it, so it looks the same at any size or dpi; with `transparent`
  only the paper is left out. `plate off` removes it, `plate` says what it is; sessions keep it, and `undo` undoes it.
  In the Figure tab, the box *Frame it as a plate, with a caption* and its field do the same. Nothing changes without it.
- **Sessions.** `session save NAME` saves the view as `NAME.vitrall` next to the server: the command lines that
  rebuild it (scene, objects and poses, fit and frame, style, rules, named sets, look, a calculation's bonds put or taken by hand and its
  lobes' look, interactions, surface, labels, measures, box, selection, camera and clip), a text file you can read and edit. `session open NAME` runs those lines again, one by
  one, stopping at the first that fails; `sessions` lists the names saved. Rules, the selection and measures come back
  from their texts, evaluated on the scene the file rebuilds, and `focus` knows its own again. A session opened is a scene of its own, `NAME.vitrall` in the
  scenes' menu: the one you were in stays as it was, and you can go from one to the other. Opening another scene while its
  lines run stops them there. No other scene can be called `NAME.vitrall`. A session does not bring the files dropped on the window: it names them, and only opens where
  they are listed again. A session saved before insertion codes were read means what it meant: its `resi 221` took 221 and 221A,
  and is run as `resi 221-221`, which takes both, and is saved so again. A file says that its `resi 221` is 221 alone by its first
  line, `# resi N: the residue without a letter`, which `session save` writes: put it first in one you write by hand, else its
  `resi 221` takes both.
- **Interactions.** `interactions resn UNL` lists the non-covalent interactions that hold the ligand's residues to
  everything within 8 Å, on the frame or pose shown, with nothing else to install or give:

  ```
  interactions · 4 (2 hbond, 1 salt_bridge, 1 hydrophobic)
  hbond · UNL 1 N1 → A:ASP 189 OD1/OD2 · 2.91 Å · 162° · in the salt bridge
  ```

  The first line counts by type; then one line per interaction, by type and distance. A hydrogen bond, or a bridge by a
  water, between the two charged groups of a salt bridge says that it is part of it.

  It finds hydrogen bonds, salt bridges, bridges by one water and by two, salt bridges by a water, hydrophobic contacts,
  parallel and T-shaped π stacking, cation-π, halogen bonds and metals. The criteria are the author's, each with its value,
  unit and reference in one table, `src/vitrall/noncovalent/criteria.py`. Vitrall is a viewer: it measures the positions
  shown, never a whole trajectory.

  A crystal structure comes without hydrogens. Vitrall places those that are missing, at pH 7, for this alone: none is drawn,
  counted, selected or written. A hydrogen that cannot turn (an N-H, the NH2 of an amide) is where its neighbours say. One that
  turns (an O-H, an NH3+, a water's) is not guessed: what depends on it is only possible, and is told apart, as is what depends on
  which N of a histidine has its hydrogen when nothing near tells it:

  ```
  interactions · 7 (4 hbond, 3 hydrophobic) · 5 possible (3 hbond, 2 water_bridge) · hydrogens missing from the file placed
  hbond · BTN 1 O3 → A:SER 27 OG · 2.64 Å · possible
  ```

  The hydrogens of a ligand are those that its file says (an mmCIF of the PDB brings them); in a file that does not, they are told
  by its geometry, and the first line ends with `, those of BTN by geometry alone`: look at them twice. The panel's list starts
  with the same words. A residue that has any hydrogen in its file is taken as it is. The possible ones are drawn with their dots
  further apart; `interactions possible off`, or "Show the possible ones" in the panel, hides them, and `on` shows them again.

  The view also draws them, as rows of small dots in each type's colour (hydrogen bonds teal, salt bridges magenta,
  water bridges light blue through their waters, rings from centre to centre, ...), replacing any drawn before. They
  follow the coordinates: on a new trajectory frame or pose they are found again for the same selection (a saved
  selection is found again on a pose of another size by its atoms' chain, residue and names). `interactions off`
  removes them; they stay with their scene. An object hidden takes along the lines that end on it, a measure's too, and
  they come back with it. The palette (Ctrl+K) has "Show the selection's interactions" and
  "Hide the interactions".
- **Distances and angles.** `distance S1, S2` measures between the centres of two selections, `angle S1, S2, S3` the
  angle at S2's centre, at the frame or pose shown: `distance resi 57 and name NE2, resi 195 and name OG` answers
  `distance · D Å` (two decimals), `angle` `angle · A°` (one). When a selection has several atoms the answer says that it
  goes between centres, and `distance` gives the nearest atoms too: `distance resn BEN, resi 189 and protein`
  answers `distance · 6.39 Å between centres · nearest atoms 2.87 Å: A:BEN 1 · N2 – A:ASP 189 · OD2`. They are drawn as grey dots, with their value on the
  view where each selection is one atom, and recomputed on each frame and pose; `measures` lists them, `measures off`
  clears them; they stay with their scene, and `undo` takes back the last one, or gives back those cleared.
  `distance S1, S2, short` writes `2.8` in place of `2.80 Å`, beside what is seen of its line, and nothing where the line is
  hidden: for a picture with many. The answer and `measures` say the value whole. `orient SEL`, with distances or angles that
  end on SEL, looks from where most of their lines are read.
- **What is beside a selection, and what it has, by name.** `near resn BEN` names the residues with an atom within 4 Å of the
  selection's, the nearest first, each with its nearest pair of atoms and their distance, at the frame or pose shown:

  ```
  near · 13 residues within 4 Å of 9 atoms, by their heavy atoms
  A:GLY 219 · 2.82 Å · O (O) to N1 (N)
  A:ASP 189 · 2.87 Å · OD2 (O) to N2 (N)
  A:SER 190 · 3.04 Å · OG (O) to N2 (N)
  …
  ```

  `near SEL, 6` looks farther, to 20 Å at most, and `near SEL, 3, hydrogens` counts hydrogens too. It is a distance, nothing
  more. Hidden objects are left out; a residue that is there but not drawn, as a water may be, says ` · not drawn`.
  `list SEL` names the selection's residues, each with its atoms, its kind and a selection that takes it alone, to use in the
  next line: `A:HEM 142 · 43 atoms · ligand · resn HEM and chain A and resi 142`. Both write 100 rows at most, then how many
  more there are, and change nothing.
- **Alignment and RMSD.** On a trajectory, `align protein` fits every frame shown onto the frame shown then, on the
  selection's atoms (Horn's quaternion fit), so the protein stops drifting across the view; it answers
  `align · protein · on frame K · A atoms`, `align` alone says what is in force and `align off` stops it.
  `rmsd SEL` answers `rmsd · SEL · frame N against frame K · 0.00 Å after its own fit`, against the alignment's frame
  (frame 1 without one); while `align` is on it adds ` · 12.14 Å as aligned`, the selection where the alignment puts it, not
  fitted again: how far a loop or a ligand moved from the rest. Both need a trajectory open and at least 3 atoms; opening another scene stops the alignment.
- **Centring and the periodic box.** `center protein` keeps the protein's centre where it is at the frame shown, moving
  every frame without turning it (a membrane keeps its normal); it answers `center · protein · on frame K · A atoms`,
  and `center off` stops it. One fit is in force at a time: `center` replaces `align` and the other way round.
  `box on` draws the simulation's cell (the frame shown's on a trajectory, which comes with the frame, and moved with
  the frames by `align` or `center`) in the shape its molecules fill: a truncated octahedron as one, where Amber leaves
  its water, around (a/2, a/2, a/2); any other cell as its edges make it, triclinic, from the origin; and with `wrap on`
  the points nearest to the middle the molecules are brought around: a box, a hexagonal prism, a truncated octahedron.
  A truncated octahedron that another program left elsewhere needs `wrap on` to be drawn where its water is. It answers
  `box · on · A × B × C Å`, then ` · truncated octahedron`, or the angles when they are not all right,
  ` · 90.0 × 90.0 × 120.0°`; `box off` takes it away. A scene without a cell refuses it with "no periodic box here".
- **The molecules of a run in one cell.** `wrap on` brings the molecules of every frame shown back into one cell around
  the protein, each whole, and answers `wrap · on · M molecules`; `wrap` alone says whether it is on, `wrap off` draws
  them as read again. The largest chain stays where it is in frame 1; the other chains, the ligands and the ions go where
  they touch it, or each other, and water and lipids to their nearest image. `align`, `center`, `rmsd`, the distances,
  the selections and the box follow the frames wrapped. Give it before `align` or `center` (`align off` first, else). It
  needs a trajectory with a cell. A molecule that the file itself has in pieces stays so, and a protein that travels more
  than half a cell from where it was in frame 1 is drawn at another image from then on.
- **Overlaps.** `overlaps` finds the atoms of different residues that sit too close, to find clashes in a model (a
  ligand placed into a protein, a structure before minimisation, a frame of a simulation): their van der Waals spheres
  overlapping by 0.4 Å or more (a hydrogen-bond pair from 1.0 Å; metals and atoms within three bonds left out). It
  answers `overlaps · N pairs (M severe) · worst FAD 501 O3 – ASP 310 OD1 1.51 Å, overlap 1.53 Å` and the next four
  worst, and draws each pair as an orange line, red when severe (1.0 Å or more).
  `overlaps SEL` keeps the pairs with an atom in SEL; `overlaps off` takes them away; a session keeps them. SEL is read again
  each time, so that it takes atoms like those in an object added later; one with `selected`, a set or `index` keeps the
  atoms it had. With none of its atoms there, their object closed, there is no pair, and they stay on.
  While on, they are found again among the atoms drawn at each pose and frame, and as a style, a rule, a hidden object or a
  place changes them; the Console says those of each pose or frame shown, `overlaps · pose 4 · 3 pairs (1 severe)`, but not
  while a run plays. Where finding them takes too long for the run's speed, they are not drawn until it stops, and a figure
  saved meanwhile says ` · the overlaps, as the run plays, not drawn`.
- **Molecular surfaces.** `surface protein` draws the molecular surface of the selection's atoms, opaque, coloured
  by chain (each chain's colour, lightened, calm and smooth for figures; colour rules on its atoms still colour it,
  and one by secondary structure or rainbow gives each residue one colour),
  and answers `surface · protein · V vertices`; `surface` alone says which is drawn,
  `surface off` takes it away. One at a time, up to 50 000 atoms. It follows the rules (recoloured), the frames and the
  poses (computed again), and stays with its scene; a hidden object's part of it is not drawn; a click on
  it picks its residue. `undo` takes back what was drawn, coloured or taken away. `hide` and `reset` leave it, and say
  so. The palette has "Show the protein's surface" and "Hide the surface".
  `surface color atoms | charge | potential [R] | hydrophobicity | chain` colours it as its atoms are drawn, by formal
  charge, by Coulomb potential (ε = 4r, ±R kT/e, 10 unless given), by Kyte–Doolittle hydrophobicity, or by chain
  again; every colouring blends from atom to atom over about an ångström, without patches; sessions keep it.
- **The camera as a line.** `view` answers the camera as `view · X Y Z · QX QY QZ QW · D` (its target, its rotation
  and its distance); that answer pasted back, or `view` with those eight numbers, gives the same view again, the
  clipping plane kept and the clipping depth taken afresh from what is drawn around the target. The palette has
  "Copy the camera as a line".
- **Panel.** Style has, under what is selected, Draw as (cartoon, licorice, ball & stick, spacefill); Colour and
  opacity (the part they act on, a scheme, six swatches, a colour of your own, Default, the opacity); Style rules (the
  rules in force, the sticks' thickness, Reset styles); and, only while there is one, the orbital
  (its levels with their electrons, isovalue, the lobes' colours and opacity, its name in the picture, a
  calculation's metal-metal contacts), the picked atom and the interactions drawn. Figure has the look and
  the export. The water, the ions and the hydrogens are shown and hidden in the menu **View**.
  - Mouse: left drag turns, right/middle drag or shift pans, wheel zooms.

## Install

Vitrall is on [PyPI](https://pypi.org/project/vitrall/), under its own name. What is installed has all of it, the view too: it
needs Python ≥ 3.10 and numpy, and no Node. Where there is no network, the file of a release,
`vitrall-VERSION-py3-none-any.whl`, goes in the place of the name in each line below.

With [uv](https://docs.astral.sh/uv/), which brings numpy, and Python when there is none:

```bash
uv tool install vitrall
```

Without uv, this line installs it first (then open a new terminal):

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

**On a cluster**, where conda is at hand, in a folder of your own, with a link to it in `~/.local/bin` (which must be on
your PATH):

```bash
conda create -p ~/apps/vitrall python numpy pip
~/apps/vitrall/bin/pip install vitrall
mkdir -p ~/.local/bin && ln -s ~/apps/vitrall/bin/vitrall ~/.local/bin/vitrall
```

**With pip**, in an environment, never in the system's Python:

```bash
python3 -m venv ~/apps/vitrall && ~/apps/vitrall/bin/pip install vitrall
```

`vitrall --version` says which one runs, with which Python and from where. Then, once, `vitrall shortcut` for a launcher, and
[`vitrall link`](#on-a-cluster-the-files-stay-there) for the windows of a cluster. Both write down where this vitrall is, so they
refuse one that runs from a cache, as `uvx` runs it.

**To update it**:

```bash
uv tool upgrade vitrall
~/apps/vitrall/bin/pip install --upgrade vitrall    # conda's, or pip's
```

With the file of a release, even one of the same version, it is `uv tool install --reinstall FILE`, or
`pip install --force-reinstall --no-deps FILE`.

It stays where it was, so the launcher and the link go on working. A vitrall that is running goes on as it began, with its own
page. Your computer and the cluster need not have the same version.

**The wheel is made** in a checkout with [its page built](#how-it-is-built), which does need Node. `hatchling` writes the wheel
and the source archive in `results/release/`, and refuses when the page is not built or is older than its source:

```bash
(cd web && npm ci && npm run build)
.venv/bin/pip install hatchling                               # once
.venv/bin/python -m hatchling build -d results/release
```

## Running it

Any recent Chrome, Edge or Chromium shows the view: it needs WebGPU, which those browsers ship. Graphics acceleration
must be on (chrome://settings/system, or edge://settings/system). With it off, the browser
offers WebGPU without an adapter: the view then says so and how to fix it, and `vitrall serve`
prints it too. chrome://gpu shows what the browser can use.

`vitrall FILE` and `vitrall serve --open` avoid the question: they open the view in Chrome or Edge in its own app
window, with a browser profile of Vitrall's where acceleration is on. Your own profile and its
settings are left alone. Inside WSL it uses the Windows browser; `--browser PATH` picks
another one. On a laptop with two graphics cards the window asks for the dedicated one: Chrome
and Edge on Windows otherwise give WebGPU the integrated card, whatever the page asks for. Only
Vitrall's window is affected. A Vitrall window already open keeps the card it started with:
close it and run `--open` again. The render state at the right end of the strip under the view names the adapter in use in
its tooltip (`GPU: VENDOR ARCHITECTURE`).

Once [installed](#install), in any folder:

```bash
vitrall 3PTB.pdb                          # one file, in a window of its own
vitrall 3PTB                              # the same, when only one structure file has that name
vitrall 4G73   # a PDB code, when no file has that name: downloaded from the RCSB PDB once, kept in ~/.vitrall/pdb
vitrall 3PTB.pdb 1L2Y.cif water.molden    # several, shown together; water, an orbital, waits in the scenes' menu
vitrall calculation.fchk                  # the orbitals of a Gaussian calculation, and the steps of its optimization
vitrall calculation.gbw                   # those of an ORCA 6 calculation, with the steps in a calculation_trj.xyz beside it
vitrall calculation.gbw calculation_trj.xyz   # the same, the steps of its optimization given, in either order
vitrall path.xyz                          # geometries without orbitals, one or many, from the first
vitrall calculation.log                   # a Gaussian output (.log, .out): the steps of its optimization, scan or path, at the last
vitrall a.log b.log                       # a scene each; their orbitals are in the .fchk: formchk a.chk, then vitrall a.fchk
vitrall system.parm7 prod.nc              # an Amber topology with its restart or trajectory
vitrall system.top run_md*.x              # a run written in pieces (run_md1.x, run_md2.x...), one trajectory
vitrall receptor.pdbqt vina_out.pdbqt     # a receptor with its docking poses, in either order
vitrall 3PTB -c 'focus resn BEN' -c 'label resi 189 and protein'   # a view already prepared, by lines of its console
vitrall shot 3PTB -c 'figure resn BEN' -o benzamidine.png   # the picture of a ligand: the line to start from
vitrall                                   # an empty window, which says how to open a file
vitrall shortcut                          # a Vitrall launcher on the desktop and in the apps menu
vitrall shortcut --remove                 # takes it away

vitrall serve --open \
  --structure membrane=system.parm7,prod.rst7 \
  --orbital tests/data/benzene_def2svp.molden
```

Then open the printed address, if no window opened: `vitrall FILE` opens one, except in a batch job, or over SSH
without [`vitrall link`](#on-a-cluster-the-files-stay-there), and `vitrall serve` only with `--open`. A browser can take a
while to start, the first time above all or on a full disk: after 10 seconds without the window the terminal says so, once.

A `vitrall FILE` that opened its window ends about 10 seconds after the window is closed, and what was not saved is
gone; reloading the page does not end it. `--stay` keeps it running until Ctrl+C, and so does opening no window.
`vitrall serve` runs until Ctrl+C, even when the window is closed. Closing the terminal ends both as Ctrl+C does, unless
they were started with `nohup`; the window stays open until you close it.

`vitrall FILE...` names each scene from its file (`3PTB`, then `3PTB_2` for a second one) and reads the files before
the window opens, so one that cannot be read is reported in the terminal and nothing opens. With several topologies,
each restart or trajectory goes with the last topology before it. A file that holds one pose opens as a structure.
Each `vitrall FILE` is a server and a window of its own; `vitrall open FILE` adds a file to one already running. A file
named like a command is given as `./serve`.

The `.x` files of one folder whose names differ only in their last number are the pieces of one run: they open as one
trajectory (`run_md`), in the order of that number, whatever the order they are given in. Each must start after the one
before it ends, or the file at fault is named and nothing opens. A `.nc` file is always a trajectory of its own, and
so is each piece dropped on the window.

A `.gbw` and an `.xyz` open as one optimization, named after the `.gbw`. Among several `.gbw`, each `NAME_trj.xyz` goes
with `NAME.gbw`; an `.xyz` left without one, or that could go with several, is refused. A `.gbw` alone finds the
`NAME_trj.xyz` of its own folder by itself, and leaves it aside when it is cut or does not end at the orbitals' geometry
(it may be of another run): give both to see the steps of a run cut short. Without any `.gbw`, each `.xyz` opens on its
own, without orbitals; with a topology it is an Amber restart, but a `NAME_trj.xyz`, which is refused. Each `.log` or
`.out` opens on its own, beside a topology too: an output is never a restart.

Several files are shown together: the first opens, the others are added beside it, as `add NAME` does, and once they are
in the camera frames them all. One that cannot be added (docking poses, an orbital or an `.xyz`, a second trajectory, or anything after
an orbital or an `.xyz` given first) waits in the scenes' menu, in the title bar, and the status line says so. What the options below load, and everything
`vitrall serve` lists, waits there too, except the first scene.

`-c LINE` runs a line of the view's console in that window once its files are shown together: a view already prepared, to
show, to send as one command, or to go on with by hand. Give it as many times as you want, before or after the files; a
script goes in one, `-c "$(cat figure.vtl)"`, its blank lines and those starting with `#` skipped. The lines run in
order, each done before the next, and the terminal answers each: `> LINE`, then what it says. The first that fails ends
them, with its number and a caret where it went wrong, and the window stays as the lines before left it. When no window
opens, they run in the first page that opens the printed address, within 300 seconds. Another page opened meanwhile takes
no part in them.

The window also takes files dropped on it, or chosen with **File > Open…**, with Ctrl+O or with *A file…* in
**+ Add**. They are added beside what is shown; when none of them can be (docking poses, an orbital), the first opens in its place. Drop the files that go
together at once: a topology with its restart or trajectory, a receptor with its poses, a `.gbw` with its `_trj.xyz`
(a dropped one finds nothing beside it). One drop takes up to 16 files and 512 MB, and no folders. What is dropped is a copy where Vitrall runs, gone when it ends; your files are not touched.

`vitrall` alone opens a window that says `Nothing is open yet` and how to open something: drop files anywhere on it, press
**Open file…**, type a PDB code in its field and press Enter, or type `vitrall open FILE` in another terminal. The notice goes
as soon as something opens.

`vitrall shortcut` puts a **Vitrall** launcher, with the closed logo (the window unlit), where the system keeps its
apps; it opens that empty window, while the window itself shows the open, coloured logo. Inside WSL it goes on the
Windows desktop and in the Start menu, and starts through `wslg.exe`, without a console window; on Windows, the same,
through `pythonw.exe`; on Linux, in the applications menu (`~/.local/share/applications/vitrall.desktop`). macOS is
not done yet. The launcher runs the Python that ran `vitrall shortcut`, so run it again from another installation to
point it there. `vitrall shortcut --remove` deletes what it made, and nothing else: it keeps a record of the files it
wrote (`shortcuts.json` in Vitrall's own folder, with each file's sha256), and a `Vitrall.lnk`, `vitrall.desktop` or
icon there that is not in it, or was changed since, is left as it is (and nothing is put in its place), said so.

The options below work with `serve` and with `vitrall FILE`. Each can be given several times, and the scenes' button
in the title bar switches between what they load. `NAME=` is optional: without it, the name is taken from the file's. A path
that holds an `=` needs it.

- `--structure [NAME=]FILE` (PDB, mmCIF, PDBQT, SDF or MOL2) or `--structure [NAME=]TOPOLOGY,COORDINATES` (Amber);
- `--trajectory [NAME=]TOPOLOGY,TRAJECTORY.nc`;
- `--poses [NAME=]RECEPTOR,POSES` or `--poses [NAME=]POSES`, for example
  `--poses dock=tests/data/poses/3PTB_receptor.pdbqt,tests/data/poses/benzamidine_vina_out.pdbqt`;
- `--orbital [NAME=]FILE` (`.fchk` or `.fch`, a Gaussian formatted checkpoint; `.gbw`, an ORCA 6 file; `.xyz`, geometries
  without orbitals; `.log` or `.out`, a Gaussian output, the same; any other file is read as Molden) or `--orbital [NAME=]GBW,XYZ` (an ORCA 6 `.gbw` and the `_trj.xyz` of its optimization).

Figures and sessions are saved in `results/`, in the folder where vitrall was typed (`--results PATH` for another).
The folder is made when the first one is saved.

### On a cluster: the files stay there

Vitrall on the cluster reads the files where they are. The view on your computer gets
only what it draws, and draws it on your own GPU. Vitrall is [installed](#install) on both.

**Once, on your own computer, not on the cluster** (Linux, macOS, or Windows inside WSL), in the terminal where you type `ssh`:

```bash
vitrall link
```

Open a new terminal. From then on, connect as always and type `vitrall FILE` there:

```bash
ssh you@cluster
vitrall complex.pdb        # on the cluster: its window opens on your computer
```

There is nothing to click or copy, and nothing to set up for each cluster. `vitrall` ends about 10 seconds after its
window is closed, and at once when you leave the session. It works in tmux too, and several people can use one account
at once: each gets their own windows, up to 8 open per session.

**Through another computer.** When you go on from the cluster to a third computer with `ssh`, a window opened there comes
to your own computer too, once `vitrall link` has been run on the cluster as well:

```bash
ssh you@cluster
vitrall link               # once, on the cluster; then log in to it again
ssh office                 # typed on the cluster
vitrall complex.pdb        # on office: its window opens on your computer
```

Run it on each computer you go through, in a session that already opens its windows on yours: in any other SSH session it
refuses, and says why. Those computers must run Linux. The 8 windows are then for all the sessions begun from the first one, together,
and one of them stays counted until you leave the session it was opened from. If Vitrall is not on the computer between,
or you would rather not link it, go through it in one step, which needs nothing there: `ssh -J you@cluster you@office`
from your own computer, or `ProxyJump` in your ssh configuration.

`vitrall link` adds a function `ssh` to your shell's startup file (`~/.bashrc` or `~/.zshrc`, bash and zsh only). It
is the same ssh, with your keys, your configuration and your options; a session you type in a terminal also carries the
way back for the windows, and `ssh` still runs if Vitrall is broken or uninstalled. `git`, `scp`, scripts, and `ssh` with a command run as before. `~/.ssh` is not touched, and
`vitrall link --remove` takes the function out. The cluster can only ask for a window on a page of its own: never
for another address, a command or a file.

No window opens from GNU screen, from a compute node, from PuTTY or from Windows' own `ssh`, nor when the cluster's
ssh server forbids forwarding (ssh then prints a warning at each login). `vitrall FILE` says there what it says without
the link: the tunnel to open, as follows.

**Without the link**, or for a view that stays while you come and go: `vitrall serve` on the node, in tmux or a batch
job:

```bash
vitrall serve --trajectory md=system.parm7,prod.nc
```

In an SSH session, serve prints the address (with its token) and the tunnel to open. In a batch
job it leaves the token out of its output, since job logs may be readable by others. There,
`vitrall url` on the node gives the full address.

On your computer, open the tunnel serve printed, then the address:

```bash
ssh -N -L PORT:127.0.0.1:PORT you@node    # add -J you@login for a node behind a login node
```

Back on the node, from any shell of yours:

```bash
vitrall open complex.pdb                           # appears in the view's scenes' menu and opens
vitrall open receptor.pdbqt vina_out.pdbqt         # docking poses over their receptor
vitrall open system.parm7 prod.nc --name md2       # a trajectory
vitrall open system.top run_md*.x                  # a run written in pieces, one trajectory
vitrall open job.gbw job_trj.xyz                   # an ORCA optimization, step by step
vitrall open path.xyz                              # geometries without orbitals
vitrall open job.log                               # the steps of a Gaussian output, at the last
vitrall open crystal_ligand.pdb --add             # beside what the view shows, as another object
vitrall cmd 'color orange, resn LIG and elem C'    # any console line; prints its answer
vitrall cmd < figure.vtl                           # a script of lines; '#' starts a comment
```

Each line of a script is done before the next one runs: the scene open, the pose or the frame shown, the figure
saved. So `pose 4`, then `png fig`, saves pose 4, with the interactions you follow found again for it, and the answer
says so: `png fig.png · 1600×900 · pose 4 · saved PATH`. A line that fails ends the script, and so does a pose or a frame
that was never shown because another was asked for meanwhile. It works with the view's window minimized or covered too.

The server listens only on 127.0.0.1. On a cluster node, other users can reach that address too,
so every request must carry the token. serve writes it to `~/.vitrall/serve/HOST-PORT.json`
(mode 0600), which is how `vitrall open`, `cmd` and `url` find it.

### A picture and what it shows, from a shell

`vitrall shot` opens files without a window, runs lines of the console, saves the picture and says in words what it shows: for
scripts, and for any program that cannot look.

```
$ vitrall shot 3PTB -c 'figure resn BEN' -o benzamidine.png
> figure resn BEN
figure · 9 atoms · Gly 219 C=O 2.8, Asp 189 2.9 2.9, Ser 190 3.0 Å · 97% seen
benzamidine.png · 1600×900
of · A:BEN 1 · 9 atoms
seen · …
…
others alike · none
again · vitrall 3PTB -c 'figure resn BEN' -c 'view …'
```

(`…` stands for what is left out here.) `figure SEL` is the line to start from: it makes the picture of a ligand and what holds
it, and the lines after it change what you like. After the picture's name comes its card, that of `png NAME card`, about what is
selected, which `figure SEL` selects by itself: end other lines with `focus SEL` or `select SEL`. `again` opens the same view in
a window. The files, and the options that say what to open, are those of `vitrall FILE...`. The view opens as that window does,
a docking on its pose: `-c zoom` frames the receptor too.
`--size 1200x900` changes the size, `--timeout SECONDS` how long all of it may take (120), and
`--browser PATH` the browser, which needs WebGPU as the window does. Without `-o` the lines are only answered. Whatever fails
ends it with exit code 1 and why, and no picture is written. `vitrall shot --help` says the rest.

### Without a window: measurements, figures, checks

```bash
# Render the cases of a plan, time them, and save their figures in results/
vitrall bench --browser CHROME_OR_EDGE --plan tools/plans/phase0.json --structure ... --orbital ...
# Use the panel the way a person would and report any GPU error, plus a picture
vitrall check --browser CHROME_OR_EDGE --structure ... --orbital ...
```

The browser runs headless with a throw-away profile. Only the processes started with that
profile are stopped afterwards, however the command ends, `kill -9` included, and the profile is removed.

Inside WSL, the Windows browser works: it reaches the server on `localhost` and renders on
the Windows GPU driver. For example, `--browser "/mnt/c/Program Files (x86)/Microsoft/EdgeCore/<version>/msedge.exe"`.

## How it is built

To work on Vitrall, or to make its wheel, from a checkout. Its page is built with Node ≥ 22:

```bash
python3 -m venv .venv && .venv/bin/pip install -e .
cd web && npm ci && npm run build && cd ..
```

Then `.venv/bin/vitrall` is this checkout's. After a change in `web/src`, `npm run build` again: vitrall says so when its page is
older than its source.

## Tests

```bash
cd tests && ../.venv/bin/python -m unittest     # readers, trajectories, scene, orbitals, server, CLI
cd web && npm test                              # math, camera framing, scene decoding, frame streaming
cd web && npm run check                         # type check
```

`tools/gates.py` runs the checks each change has to pass:

- `unit` and `web` run the tests above.
- `formats` reads six RCSB entries in PDB and mmCIF, and compares the membrane as PDB with its Amber topology.
- `reading` checks the alternate locations read, what is an ion, a ligand or a lipid, and that what is left out is said.
- `poses` and `poses-api` read and serve the docking fixtures.
- `traj-api` serves a synthetic trajectory.
- `interactions` runs `interactions resn UNL` on the docking fixture's first two poses, and compares what its lines name
  with the contacts known of each.
- `dashes` draws them on the docking fixture's first pose and checks the figures: dashed teal and magenta lines,
  removed exactly by `interactions off`, following the pose.
- `measures` measures a distance and an angle in trypsin's active site through `vitrall cmd`, compares them with
  numpy on the file, and checks they are drawn, listed and cleared.
- `align` aligns the synthetic membrane trajectory on its protein through `vitrall cmd`: frame 5 drawn as frame 1,
  `rmsd protein` 0.00 Å for the rigid motion, the motion back after `align off`, and the refusals.
- `box` draws trypsin's crystal cell and the synthetic membrane's cell through `vitrall cmd`, refuses a scene without
  one, and checks that with `center protein` only the box moves between frames.
- `wrap` makes a run with each molecule in a cell of its own, and checks that wrapped it looks and measures as the same
  run with all in place, in three kinds of cell.
- `view` answers trypsin's camera as a line through `vitrall cmd`, pastes it back after the camera moved to get the
  same numbers and the same figure, and checks the refusals.
- `gpu`, `gpu --trajectory` and `gpu --poses` drive the real view in a headless browser through
  `vitrall check`, on a membrane that is not in the repository.

The docking fixtures in `tests/data/poses` come from a real AutoDock Vina run: benzamidine docked
into trypsin (3PTB), exported as each format (`tools/make_pose_fixtures.py`, with rdkit, meeko,
vina and openbabel-wheel).

The orbital fixtures were computed with PySCF (`tools/make_orbital_fixtures.py`, `pip install -e .[dev]`):

- benzene with def2-SVP;
- water with cc-pVTZ, which includes spherical f functions;
- water with 6-31G**, which has Cartesian d functions.

Next to each Molden file, PySCF's own values of five orbitals at 400 points are saved.
Vitrall matches them to 1e-10 relative, so the tests need neither PySCF nor a GPU.
`water_631gd.fchk` was written by Gaussian 16 (6-31G*), and the values beside it come from a calculation of PySCF's own
at the same geometry: they match to 1e-6. `tools/gates.py fchk FILE...` also checks that the orbitals of any checkpoint
are orthonormal, with the overlap of the functions as read.
The tests write `.gbw` files in ORCA's layout from the Molden fixtures and compare them with the same values of PySCF.
`tools/gates.py gbw FILE.gbw [FILE.S.tmp] [FILE.out]...` checks real ones: their orbitals are orthonormal, the overlap of
their functions is ORCA's own (`FILE.S.tmp`), and the occupations and energies are those ORCA printed (`FILE.out`; of an
optimization the occupations only, since ORCA prints the energies of its first geometry).
`tests/data/tiny.vtrl` is shared by both suites: the Python tests check it is current and the
view's tests decode it.


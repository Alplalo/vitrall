<img src="web/static/logo.svg" alt="Vitrall's logo, a small stained-glass window" width="72">

# Vitrall

Hi! This is Vitrall, a molecular viewer. *Vitrall* is the Catalan word for a stained-glass window, which is more or less what a protein looks like when you colour it well.

I made it because I work with docking, molecular dynamics and quantum chemistry, and I was tired of using a different program for each. I wanted to open everything in the same place, even when the files are on a cluster, and to get a nice figure without fighting for it.

![Haemoglobin in three styles, Studio, Illustration and Engraving](docs/img/looks.jpg)

## It works from the cluster

This is what I use the most. My simulations are on a cluster and I do not want to download them just to have a look. With Vitrall I type `vitrall` on the cluster, and the window opens on my own computer. The files never leave the cluster.

You need Vitrall on both sides. Then run this once on your own computer, and open a new terminal:

```bash
vitrall link
```

From then on, connect with `ssh` as always:

```bash
ssh you@cluster
vitrall system.parm7 trajectory.nc
```

Only what you see travels through the connection, and your own graphics card draws it, so the cluster needs no screen and no graphics card. The cluster has to run Linux. Your computer can be Linux, a Mac or Windows with WSL. It does not open windows from a compute node by itself, but [the manual](docs/manual.md#on-a-cluster-the-files-stay-there) explains how to do it with a tunnel.

## What it opens

- **Structures**: PDB and mmCIF files, or just a PDB code
- **Docking poses**: PDBQT, SDF and MOL2
- **Simulations**: Amber topologies and trajectories, even the huge ones
- **Orbitals**: Molden, Gaussian and ORCA 6 files

| DNA | A ligand at night | An orbital of benzene |
|---|---|---|
| ![DNA](docs/img/dna.png) | ![Biotin in its pocket, dark background](docs/img/night.png) | ![HOMO of benzene](docs/img/benzene.png) |

## Try it

You need Python 3.10 or newer and a recent Chrome or Edge. Download the `.whl` file from the [releases page](https://github.com/Alplalo/vitrall/releases) and install it with [uv](https://docs.astral.sh/uv/):

```bash
uv tool install vitrall-VERSION-py3-none-any.whl
```

Now open something. If you only give it a PDB code, it downloads the structure for you:

```bash
vitrall 3PTB
```

It works on Linux, macOS and Windows.

## My favourite trick

One line, and you get a ligand with the residues that hold it, named and measured:

```bash
vitrall shot 1STP -c 'figure resn BTN' -o biotin.png
```

![Biotin and the residues that hold it](docs/img/biotin.png)

Inside the window there is a console that does the same and a lot more. Type `help` and have a look around. The long version of everything is in [the manual](docs/manual.md).

## Before you trust it

Vitrall is young. I check it against real structures all the time, but it will still get things wrong. If something looks odd, please open an issue and tell me. That helps a lot.

It is also only a viewer. It shows your results and measures what is on the screen, and the analysis is still up to you.

## Who is behind this

Just me, Albert Plazas López. The ideas, the decisions and the mistakes are mine. AI tools helped me keep the code easy to maintain.

If Vitrall is useful to you, use it, change it and share it. The licence is the [AGPL 3](LICENSE), which means that if you pass on your own version, you share its code too. If that does not work for you, write to me and we will talk.

<img src="web/static/logo.svg" alt="Vitrall's logo, a small stained-glass window" width="72">

# Vitrall

Vitrall is a molecular viewer. The name is the Catalan word for a stained-glass window.

I made it because I work with docking, molecular dynamics and quantum chemistry, and I wanted a single program for all of it, one that also opens the files I keep on a cluster and makes good figures.

![Haemoglobin in three styles, Studio, Illustration and Engraving](docs/img/looks.jpg)

## It works from the cluster

This is what I use the most. My simulations are on a cluster and I do not want to download them just to have a look. With Vitrall I type `vitrall` on the cluster, and the window opens on my own computer. The files never leave the cluster.

You need Vitrall on both sides. Then run this once on your own computer, not on the cluster, and open a new terminal:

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
- **Simulations**: Amber topologies and trajectories, also very large ones
- **Orbitals**: Molden, Gaussian and ORCA 6 files

| DNA | A ligand at night | An orbital of benzene |
|---|---|---|
| ![DNA](docs/img/dna.png) | ![Biotin in its pocket, dark background](docs/img/night.png) | ![HOMO of benzene](docs/img/benzene.png) |

## Install

You need a recent Chrome or Edge. Install Vitrall with [uv](https://docs.astral.sh/uv/), which also brings Python if you do not have it:

```bash
uv tool install vitrall
```

If you do not have uv, this line installs it on Linux and macOS. Open a new terminal afterwards:

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

If you prefer pip, `pip install vitrall` works too, inside an environment of your own with Python 3.10 or newer.

Now open something. If you only give it a PDB code, it downloads the structure for you:

```bash
vitrall 3PTB
```

It works on Linux, macOS and Windows.

## Pictures from the terminal

This line saves a picture of a ligand with the residues around it, their names and the distances:

```bash
vitrall shot 1STP -c 'figure resn BTN' -o biotin.png
```

![Biotin and the residues that hold it](docs/img/biotin.png)

The window has a console that takes the same commands, and `help` lists them. Everything is explained in [the manual](docs/manual.md).

## Limits

Vitrall is young. I check it against real structures, but it will still get things wrong. If something looks odd, please open an issue.

It is only a viewer. It shows your results and measures what is on the screen, and the analysis is still up to you.

## About

I'm Albert. I made Vitrall for my own work and I hope it is useful for yours too. AI tools helped me keep the code easy to maintain, and any mistakes are mine.

If Vitrall is useful to you, use it, change it and share it. The licence is the [AGPL 3](LICENSE), which means that if you pass on your own version, you share its code too. If that does not work for you, write to me and we will talk.

# Fonts

Bundled so the view needs no network (it often runs on a cluster node reached through an SSH tunnel). All are under
the SIL Open Font License 1.1, whose texts are here.

| File | Family | Weights | Licence |
|---|---|---|---|
| `ibm-plex-sans.woff2` | IBM Plex Sans (variable, Latin) | 100–700 | `OFL-IBM-Plex.txt` |
| `ibm-plex-mono-400.woff2`, `ibm-plex-mono-500.woff2` | IBM Plex Mono (Latin) | 400, 500 | `OFL-IBM-Plex.txt` |
| `young-serif-400.woff2` | Young Serif (Latin) | 400 | `OFL-Young-Serif.txt` |
| `fraunces.woff2` | Fraunces (variable, Latin; axes wght, SOFT, WONK) | 100–900 | `OFL-Fraunces.txt` |
| `recursive.woff2` | Recursive (variable, Latin; axes wght, CASL) | 300–1000 | `OFL-Recursive.txt` |

From Google Fonts (fonts.gstatic.com), downloaded 2026-12-08. A skin declares the ones it uses with `@font-face` in
its tokens.css, pointing at `/fonts/FILE`.

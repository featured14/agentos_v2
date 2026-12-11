# Bundled fonts

The renderer ships these fonts locally (no network). All three are licensed
under the SIL Open Font License 1.1; the licence texts are next to them and
are copied into the build with the font files.

| File                       | Font                 | Source                                                         | Licence         |
| -------------------------- | -------------------- | -------------------------------------------------------------- | --------------- |
| `Geist-Variable.woff2`     | Geist, variable wght | github.com/vercel/geist-font v1.10.0 (`Geist[wght].woff2`)     | `Geist-OFL.txt` |
| `GeistMono-Variable.woff2` | Geist Mono, wght     | github.com/vercel/geist-font v1.10.0 (`GeistMono[wght].woff2`) | `Geist-OFL.txt` |
| `InterVariable.woff2`      | Inter, opsz + wght   | github.com/rsms/inter v4.1 (`web/InterVariable.woff2`)         | `Inter-OFL.txt` |

The files are unmodified copies from the release archives. Roles: Geist for
the interface (`font-sans`), Inter for reading and typing (`font-read`), Geist
Mono for code (`font-mono`); the tokens are in `src/renderer/shadcn.css`.

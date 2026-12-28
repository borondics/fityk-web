# fityk-web

Peak fitting in the browser. This is a rewrite of [fityk](https://github.com/wojdyr/fityk)
by Marcin Wojdyr in TypeScript. It is a static page: there is no server, and your
data files stay on your computer.

## Use

Open a data file (or drop it on the page), pick a function type, press **Add**, then **Fit**.
On the plot, dragging zooms, adds a peak, or activates/excludes points, depending on the
selected mode. Everything done with the mouse is written to the console as a fityk command.

Scripts (`.fit`) are run with **Open…**, by dropping them on the page, or from the Script tab.
Files a script needs must be opened together with it. The command language is described in the
[fityk manual](https://fityk.readthedocs.io/).

## Differences from the C++ program

- No shell commands (`!cmd`, `exec ! cmd`). `sleep` does not wait.
- Data is read from text files with columns of numbers. The other formats that fityk
  reads through xylib are not supported.
- Files written by scripts (`info ... > file`) are kept in memory; download them from the *Files* list.
- The NLopt fitting methods are not included. Levenberg-Marquardt, MPFIT, Nelder-Mead
  and the genetic algorithm are.
- Voigt functions are computed in double precision (single in fityk), so results
  differ at about the 4th to 5th significant digit.
- `fit undo` restores parameters by variable name, not by position.

## Develop

Needs Node 24 or newer. There is nothing to install for building or testing.

    npm test          # compares with results of the C++ fityk and NIST reference values
    npm run build     # writes the site to dist/
    npm start         # builds and serves it at http://localhost:8000

Type checking needs the TypeScript compiler: `npx -p typescript@7.1.2 tsc`.

A push to `main` runs the checks and publishes the site with GitHub Pages
(Settings → Pages → Source: GitHub Actions).

## Licence

GPL-2.0-or-later, like fityk. See [LICENSE](LICENSE). Original code: Copyright Marcin Wojdyr and
fityk contributors. `src/mpfit.ts` derives from MPFIT by Craig Markwardt and MINPACK-1 ([LICENSE-mpfit.txt](LICENSE-mpfit.txt)),
`src/background.ts` from ROOT's TSpectrum by Miroslav Morhac, `src/f_fcjasym.ts` from code
by James Hester.

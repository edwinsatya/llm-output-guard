---
'llm-output-guard': minor
---

The CLI answers `--version`, refuses options it does not know, stops waiting on
a terminal, and exits `2` from either command when a run could not happen.

- **`--version`** (or `-v`) prints the installed version. It used to fall
  through to `calibrate`, which then sat waiting on stdin with no prompt.
- **Unknown options are an error**, exit `2`, naming the option. They were
  dropped without a word, so `check reply.txt --jsn` printed the human report
  and `check reply.txt --expect-json` checked the reply as plain chat: a run
  that looked configured and was not. The values of valued options are still
  passed through, so `--window -1` reaches the range check that names it.
- **Nothing piped in, no file given** is an error too, rather than a silent wait
  for an end-of-file nobody knew to type. Both commands say what they wanted.
- **`calibrate` exits `2`** for an unreadable file, a bad `--fpr`, unknown
  options, and input with no scores in it. It returned `1` for most of those,
  which in `check` means "something was degenerate", so a script treating the
  two commands alike read a typo as a finding. A minor rather than a patch for
  this reason: a script that tested for exactly `1` from `calibrate` sees `2`.
- `--help` lists `--json` and `--quiet` under `check`'s own options, where they
  apply, instead of under `--trace`, where they had drifted.

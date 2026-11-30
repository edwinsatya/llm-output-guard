---
'llm-output-guard': patch
---

The published package is 228 KB instead of 631 KB, and installs at 0.9 MB
instead of 2.2 MB.

Most of it was source maps carrying a full copy of `src/` inlined, once per
format: 1.6 MB of maps for a 6 KB bundle. They now map without inlining the
sources, so a stack trace under `--enable-source-maps` still points at the
`src/` file and line. The CommonJS build of the CLI is gone too: `bin` has
always pointed at `dist/bin.js`, and the `exports` map never admitted
`dist/bin.cjs`, so nothing could reach it.

Nothing a consumer imports changes. The code in every bundle is identical; only
the internal chunk file names differ, because their hash covers the map. The
size budget is unchanged.

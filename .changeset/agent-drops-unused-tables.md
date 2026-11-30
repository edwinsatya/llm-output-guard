---
'llm-output-guard': patch
---

`llm-output-guard/agent` no longer bundles the script and language tables it never reads, which saves about 0.7 KB min+gzip and brings it to 2.1 KB.

`./agent` shares a build chunk with the per-response detectors, and a bundler
keeps any top-level call it cannot prove pure. `supportedScripts` and
`supportedLanguages` are each an `Object.keys(...)` call, so every bundle of
`./agent` kept both, and with them the script regexes and all eight
function-word lists, none of which `./agent` reads. Both are now marked pure.

Nothing else moves. The other entry points use those tables and are the same
size, and the CommonJS build was never affected, because it bundles each entry
on its own. The `./agent` size budget comes down to 2.5 KB so the saving cannot
quietly come back.

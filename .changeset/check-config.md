---
'llm-output-guard': minor
---

`check --config <file>` reads options from a JSON file, so CI can assert your own thresholds rather than only a preset's.

```bash
npx llm-output-guard check logs/*.txt --config guard.json --quiet
```

The file is applied over `--preset` (`chat` by default). It takes the same
option names as the library, the ones `calibrate` prints beside each `suggest`
line, so the file a service passes to `withOutputGuard` is the one CI checks.
Options that only mean something on a live client (`onDegenerate`, `window`,
`checkToolArguments`, ...) are accepted and set aside.

A config is checked more strictly than options in code, because it is edited by
hand. An unknown key exits 2 and names itself instead of being ignored, so a
misspelt threshold cannot leave the default in force while the file looks
tuned. Values follow the rules the library applies at setup, and switches must
be `true` or `false`. `schema` is refused with a pointer to `requiredKeys`,
since a validator cannot be written as JSON.

Under `--trace` the file holds the run options (`window`, `minTurns`,
`minRepeats`, `maxPeriod`, `maxAgentLoop`, `ignoreTools`), and a flag on the
command line beats the file.

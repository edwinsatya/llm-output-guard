---
'llm-output-guard': patch
---

An option set to `undefined` keeps its default instead of switching its detector off.

Every options merge was `{ ...DEFAULTS, ...options }`, and a spread copies a key
that is present with the value `undefined`. So
`{ ...presets.chat, maxTailLoop: config.tailLoop }`, with `tailLoop` missing from
the config, turned `TAIL_LOOP` off: the check reads `!= null` as enabled, and
`score > undefined` is never true. The same went for every nullable threshold,
`minLength`, and the agent detector, where `minRepeats` or `maxPeriod` set to
`undefined` made the period search run zero times and scored a six-turn loop
0.000. `ngram: undefined` printed "undefined-grams".

`undefined` now means what an absent key means, in `checkOutput`, every stream
and adapter path built on it, and `checkTrace` / `createAgentGuard`. `null` is
still the way to disable a detector, and is unchanged.

A patch, because no default and no threshold moved. It does mean a caller who
was passing `undefined` gets the detectors they configured back; if you were
relying on `undefined` to disable one, pass `null`.

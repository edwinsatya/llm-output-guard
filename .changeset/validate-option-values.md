---
'llm-output-guard': minor
---

Option values are checked. A guard built with one out of range throws at setup; `checkOutput` and `checkTrace` ignore it and use the default.

Every threshold is compared as `score > threshold`, so a bad value never failed
loudly; it changed what the guard did. `maxRepetition: 40`, a percentage where
a share was meant, passed every response. `NaN`, which is what a config value
that did not parse becomes, passed every response too. `ngram: 0` failed
healthy prose, `minRepeats: 1` called every agent run a loop, and
`requiredKeys: 'id'` or a `schema` that is not one threw from inside
`checkOutput`.

**At setup**, `withOutputGuard` (all three providers), `outputGuard`,
`createStreamGuard`, `guardStream` and `createAgentGuard` now throw a
`TypeError` naming every bad option and what it accepts:

```
llm-output-guard: invalid options: maxRepetition must be a number from 0 to 1, or null, got 40; ngram must be a whole number, 1 or more, got 0.
```

Setup also rejects values the detectors would quietly abstain on: an
`expectScript` or `expectLang` that is not in `supportedScripts` /
`supportedLanguages`, `redundancyScope: 'jsonvalues'`, an `onDegenerate` other
than `'throw'`, `'abort'` or `'ignore'`, and an options argument that is not an
object (`withOutputGuard(client, 'chat')`). `guardStream` now checks its options
when it is called rather than on the first chunk, and rejects the adapters'
`onDegenerate: 'abort'`, which used to surface as "onDegenerate is not a
function" at the first loop it should have reported.

**Per call**, `checkOutput` and `checkTrace` still never throw. They treat a bad
value as unset, exactly like `undefined`. `checkTrace(turns, null)` no longer
throws either.

The CLI's `--window`, `--min-turns` and `--max-agent-loop` use the same rules,
so `--window 0` or `--max-agent-loop 2` exits 2 rather than being accepted and
then ignored.

Nothing valid changes: every preset, `null` to disable, `undefined`, both ends
of each range, and keys this package does not know are all accepted as before.
If you were passing a value out of range, the detector it named was not
running the way you meant. `checkOutput` now runs it at its default, and a
guard built at startup tells you so at startup.

Bundles grow by about 0.65 KB min+gzip per entry (0.4 KB for `./agent`), and
the size budgets move by the same amount.

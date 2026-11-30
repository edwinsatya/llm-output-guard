---
'llm-output-guard': patch
---

`redundancyScope: 'jsonValues'` no longer throws on very wide or very deep payloads.

`checkOutput` promises never to throw, and under `'jsonValues'` it could, in two
ways. The worst span's `REPETITION` score was taken with
`Math.max(...spans)`, and spreading that many arguments exceeds the engine's
limit: a JSON array of about 125k strings threw a `RangeError` in plain Node.
And the walk that collects those strings was recursive, so an array nested 20k
deep overflowed the call stack even though `JSON.parse` had read it without
complaint.

Neither is a healthy response, but the failure is in the wrong place. A
`RangeError` is not a `DegenerateOutputError`, so it slips past the retry
predicate the README recommends, and with `checkToolArguments: true` the
payload is whatever the model chose to send as arguments. Both are now loops:
the same scores, the same document order, no limit but memory.

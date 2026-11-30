---
'llm-output-guard': minor
---

`parse()` is guarded, on both SDKs, and so is Anthropic's `beta.messages`.

Wrapping a client guarded `create` and nothing that merely called it. OpenAI's
`chat.completions.parse` and `responses.parse` call `create` through the SDK's
own reference to the unwrapped client, and Anthropic's `messages.parse` calls it
on the unwrapped resource, so every one of them returned a loop as a healthy
answer from a client that looked guarded. `parse` is the method structured
output is usually written with, which made it the worst place to be silent.
`beta.messages` is a separate resource with its own `create` and was never
guarded at all.

All five now go through the same check as `create`. Each resolves to the same
shape plus a `parsed` field, so nothing about how a response is read changes,
and the inner `create` still bypasses the guard, so a call is checked exactly
once rather than twice. A minor rather than a patch because calls that used to
pass unchecked can now throw `DegenerateOutputError`, which is the point, and
is also a change in what a caller's code sees.

`chat.completions.stream()`, `runTools()` and Anthropic's `messages.stream()`
are still unguarded, as documented in `docs/adapters.md`.

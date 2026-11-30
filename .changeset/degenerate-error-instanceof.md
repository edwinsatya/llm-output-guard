---
'llm-output-guard': patch
---

`instanceof DegenerateOutputError` holds across every entry point and both builds.

The CommonJS build bundles each entry point whole, so each one carried its own
copy of the class. An error thrown by `require('llm-output-guard/openai')` --
or `/anthropic`, `/google`, `/ai-sdk`, `/agent` -- was not an instance of the
`DegenerateOutputError` exported by `require('llm-output-guard')` -- and the
adapter subpaths do not export the class, so the root is where anyone catching
an adapter's error imports it from. No ES module needed to be involved. The ES build shares one class between its entry points, but an app
that `import`s the package while a dependency `require`s it had two classes
the same way.

So the `error instanceof DegenerateOutputError` retry predicate returned
`false` for exactly the errors it was written for, and a degenerate response
was handled as an ordinary failure instead of falling back.

`instanceof` now checks a brand (`Symbol.for`) rather than class identity, so
it holds for an error from any copy of the package. A subclass you define keeps
ordinary `instanceof`. Nothing is added to the error's own properties, so what
you log or serialise is unchanged. `npm run check:resolution` now asserts this
against the packed tarball, in both formats, for every entry point.

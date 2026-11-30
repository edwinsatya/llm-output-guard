---
'llm-output-guard': patch
---

Releases are published from GitHub Actions with npm provenance.

Until now each version was published from a maintainer's machine, so nothing
tied a tarball on npm to a commit in the repository. From this release a pushed
version tag publishes through npm trusted publishing: no long-lived token
exists to leak, and every version carries a signed attestation naming the
repository, the workflow and the commit it was built from. `npm audit
signatures` checks it, and npmjs.com shows it on the version page.

Nothing in the package changes.

# Reader entry-point integration

The Reader change now includes current main, including the settings sections
already merged in #56. The final diff against main remains the Reader behavior,
its regression tests, and this integration record.

The tag `core/settings-reader-20261201-v2` preserves a cumulative settings-and-Reader commit:

- Commit: `599ba3c776bc78ec7341f9fe12886b68ba455608`.
- Core tree: `4999d078c41de87e5251d951bf47649f08154219`.
- Base: the cumulative reviewed Reader and settings commit
  `00c10cbe0d69a1f26410c82bf9c4b62c35d3ff58`.

The v2 revision adds the reviewed navigation fix: insertion uses parsed HTML
elements so tag-like strings in scripts, comments and attributes remain intact.
The original tag remains unchanged; consumers should use v2.

This cumulative commit lets a consumer adopt both reviewed changes while
retaining its existing audio behavior. The later merge with main preserves
main's newer audio intake. The repository requires linear main history, so this
PR uses a squash merge. The tagged revision remains fetchable independently of
main and is checked against the consumer's exact core tree. No runtime feature
was reverted in this PR, and no deployment is part of this integration.

Verification must cover the final upstream tree and the consumer's exact pinned
tree separately. Successful tests on one tree do not establish tests on the
other. The PR records the final CI and review receipts.

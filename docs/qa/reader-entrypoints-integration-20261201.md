# Reader entry-point integration

The Reader change now includes current main, including the settings sections
already merged in #56. The final diff against main remains the Reader behavior,
its regression tests, and this integration record.

The tag `core/settings-reader-20261201` preserves a cumulative settings-and-Reader commit:

- Commit: `00c10cbe0d69a1f26410c82bf9c4b62c35d3ff58`.
- Core tree: `e3fc472bc7d6ae4406c2edd34932e33dd5fc63af`.
- Parents: the reviewed Reader head `474046cae90e16a060f5fa19d872114778702107`
  and settings head `de08dba0fb0e229f8b5610e77b57a9fd4e69c5d4`.

This cumulative commit lets a consumer adopt both reviewed changes while
retaining its existing audio behavior. The later merge with main preserves
main's newer audio intake. The repository requires linear main history, so this
PR uses a squash merge. The tagged revision remains fetchable independently of
main and is checked against the consumer's exact core tree. No runtime feature
was reverted in this PR, and no deployment is part of this integration.

Verification must cover the final upstream tree and the consumer's exact pinned
tree separately. Successful tests on one tree do not establish tests on the
other. The PR records the final CI and review receipts.

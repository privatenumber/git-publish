# Non-goals and removed features

Index of features and edge cases that git-publish intentionally excludes, does not support, or has removed. Deep experiments and design rationale live in the linked topic notes.

## Installation and package managers

### No `--allow-remote=all` or `npm-package-arg` manifest inspection

- **Decision:** git-publish always prints `--allow-git=all` for npm and `--config.block-exotic-subdeps=false` for pnpm, and does not emit npm's `--allow-remote=all` or scan packed manifests for direct HTTP(S) tarball URLs. Removed in [#143](https://github.com/privatenumber/git-publish/pull/143).
- **Evidence:** Direct HTTP(S) tarball URLs in runtime dependencies are rare. If a consumer hits one on npm 12+, npm fails with `EALLOWREMOTE` explaining how to allow it. Removing `src/package-publication/install-policy.ts` also dropped the `npm-package-arg` runtime dependency (which had no other callers) and removed manifest-policy traversal from install output formatting. See [Install policy for packed dependencies](./branch-channel.md#install-policy-for-packed-dependencies) and [Why consumers need Git dependency settings](./monorepo-install-sets.md#why-consumers-need-git-dependency-settings).
- **Revisit when:** Direct HTTP(S) tarball subdependencies become common, or npm or pnpm adds a per-repository allowlist for Git subdependencies.

### No Yarn 1 support

- **Decision:** Yarn 1 is rejected before packing each package ([`src/utils/pack-package.ts`](../../src/utils/pack-package.ts)). Yarn 2 and later remain accepted, with Yarn 4 recommended ([`README.md`](../../README.md)). Dry runs do not run this version check.
- **Evidence:** Yarn 1 entered maintenance mode with Yarn 2 in January 2020. No release of git-publish packed with Yarn 1: v2.2.1 and earlier did not invoke Yarn, and v2.3.0 through v2.5.0 passed `--pack-destination`, which Yarn 1 ignores ([#81](https://github.com/privatenumber/git-publish/issues/81)). Rejecting Yarn 1 is not a breaking change. See [Supported Yarn versions](./monorepo-install-sets.md#supported-yarn-versions).
- **Revisit when:** No revisit is expected.

## Workspaces and dependency resolution

### No internal workspace `catalog:` resolution

- **Decision:** git-publish does not resolve `catalog:` entries when planning internal workspace edges. External `catalog:` entries still work because pnpm, Yarn, and Bun resolve them natively during `pack`. Removed in [#144](https://github.com/privatenumber/git-publish/pull/144).
- **Evidence:** The removed `src/workspace-publication/catalogs.ts` (165 lines) spawned `pnpm config list --json` or per-package `yarn config get catalog/catalogs --json` whenever any workspace package referenced `catalog:`, even when every catalog entry pointed to external packages. In practice, monorepos use `catalog:` to align external dependency versions, while internal workspace packages use `workspace:*` (or plain ranges / `file:` in npm). See [Which entries are internal](./workspace-dependency-resolution.md#which-entries-are-internal) and [Packing and the publication graph](./monorepo-install-sets.md#packing-and-the-publication-graph).
- **Revisit when:** Real monorepos declare internal workspace packages through `catalog:`.

### No reading workspace dependencies from `node_modules` installs

- **Decision:** git-publish plans the publication graph from source manifests rather than inspecting installed `node_modules` realpaths, `yarn workspaces list -v`, or Yarn PnP APIs.
- **Evidence:** A 10-case matrix across npm 12, pnpm 12, Yarn 4 (node-modules and PnP), and Bun 1.4 showed that installed targets fail on stale or missing installs, disagree with the publication peer policy on pnpm (where pnpm installed a registry peer while git-publish includes the local peer), and do not exist in Yarn PnP. `yarn workspaces list -v --json` also misreported catalog, alias, peer, stale, and no-install cases. See [Reading workspace dependencies from an install](./read-install-experiment.md#results) and [Yarn query and PnP](./read-install-experiment.md#yarn-query-and-pnp).
- **Revisit when:** A non-mutating, fail-closed freshness check, an explicit peer publication policy, canonical boundary-checked alias resolution, and Yarn PnP support (or explicit rejection) are all established and tested end-to-end. See [Conditions for adoption](./read-install-experiment.md#conditions-for-adoption).

### No `private: true` publish gate

- **Decision:** `private: true` does not block publishing. It only filters default roots when running at a workspace root without package arguments (`--include-private` includes them). Standalone packages, explicit selections, and dependency closures publish without a flag. Decided in [#129](https://github.com/privatenumber/git-publish/pull/129).
- **Evidence:** `private: true` blocks registry publishing, whereas git-publish publishes to a Git branch as a prerelease channel and preserves `private: true` in the published `package.json`. Published dependents require their private internal dependencies to install, and pushing to the default remote (`origin`) creates no new read exposure. See [Private packages](./workspace-dependency-resolution.md#private-packages) and [CLI docs](../../docs/cli.md#private-packages).
- **Revisit when:** Users publish to destinations more visible than the source repository, such as a public mirror of a private repository, and expect private dependencies to stay out.

## Packing and publication commits

### No `@npmcli/package-json`, `@npmcli/map-workspaces`, or hand-rolled packlist staging

- **Decision:** Untracked-file staging uses `npm-packlist` directly ([`src/utils/pack-package.ts`](../../src/utils/pack-package.ts)) with local `readJson` normalization and the workspace map already discovered by `@manypkg/get-packages`, copying files with `COPYFILE_EXCL | COPYFILE_FICLONE`. git-publish does not depend on `@npmcli/package-json` or `@npmcli/map-workspaces`, and does not maintain a hand-rolled reimplementation of npm's pack-list rules.
- **Evidence:** Dropping untracked-file staging in [#148](https://github.com/privatenumber/git-publish/pull/148) broke pre-built `pnpm -r build && npx git-publish` workflows (gitignored `dist/` without per-package `prepack` hooks). Hand-rolling staging in [#149](https://github.com/privatenumber/git-publish/pull/149) (~290 lines) risked drifting from npm's `.npmignore` re-inclusion, nested `.npmignore` precedence, `files` glob, and entry-point rules. Measuring the three packages separately showed `npm-packlist` alone is 27 KB unpacked (~9 transitive packages), while ~19 extra transitive packages (`@npmcli/git`, `hosted-git-info`, `npm-package-arg`, `spdx-expression-parse`, duplicate `glob@13`) came from `@npmcli/package-json` and `@npmcli/map-workspaces`. See [Untracked-file staging with `npm-packlist` alone](./publication-commits.md#untracked-file-staging-with-npm-packlist-alone).
- **Revisit when:** Every supported package manager offers a fast, script-free file listing command, or `npm-packlist` stops accepting a plain tree object.

### Trimmed tarball and post-pack manifest guards

- **Decision:** git-publish does not run adversarial symlink-chain traversal (`validateSymlinks`) or track separate original-manifest bytes for tar hard links pointing to `package.json` in [`src/package-publication/import-tarball.ts`](../../src/package-publication/import-tarball.ts), does not decode Yarn `::locator=` metadata suffixes in [`src/package-publication/validate.ts`](../../src/package-publication/validate.ts), and does not check whether a pack hook moved an internal dependency between `dependencies`, `optionalDependencies`, and `peerDependencies` in [`src/package-publication/prepare.ts`](../../src/package-publication/prepare.ts). Core guards remain: `packedPath` rejects absolute paths, NUL bytes, `..`, and `.git` segments; `validatePackedManifest` checks `manifest.name`, unresolved `workspace:` entries, and local paths escaping the package directory; and `validatePeerRanges` checks packed peer ranges.
- **Evidence:** git-publish creates the packed tarball itself by running `npm`, `pnpm`, `yarn`, or `bun` pack on the user's own local repository, rather than importing untrusted archives. Full 40-hop case-insensitive symlink traversal with Windows syntax rejection, extra blob marks for hard links to `package.json`, Yarn `::locator=` decoding, and cross-field pack-hook move detection carried ~100 lines of defensive machinery for adversarial or rare edge cases. See [Mechanism](./publication-commits.md#mechanism) and [Pack hooks and published manifests](./workspace-dependency-resolution.md#pack-hooks-and-published-manifests).
- **Revisit when:** git-publish imports externally supplied or untrusted tarballs, or real packages hit hard-linked `package.json` files, Yarn `::locator=` local-path specifiers, or pack hooks that move internal dependencies between dependency fields.

## Versioning and history

### No `--version-sha` cross-commit reuse heuristic

- **Decision:** `--version-sha` uses exact-tree commit reuse (`newTree === parentTree`), matching publications without `--version-sha`. Re-publishing the same source commit reuses the existing publication commit; publishing a new source commit writes a new commit whose `version` and `gitHead` name the new source commit. Removed in [#145](https://github.com/privatenumber/git-publish/pull/145).
- **Evidence:** The removed heuristic (~87 lines running `git diff-tree`, `git cat-file`, and `git log`) reused the previous publication commit across different source commits when only `package.json`'s `version` and `gitHead` changed. Its main motivation ended when [#126](https://github.com/privatenumber/git-publish/pull/126) moved install specifiers to branch URLs (stopping cascading specifier churn across dependents), and bundled CLIs that inline `version` into `dist/` changed `dist/` on every source commit anyway. See [Revised decision: removed SHA-ignoring commit reuse](./version-sha.md#revised-decision-removed-sha-ignoring-commit-reuse) and [Branches as a prerelease channel](./branch-channel.md).
- **Revisit when:** Non-bundling monorepos using `--version-sha` need SHA-ignoring commit reuse to avoid creating new publication commits for unchanged packages on every source commit.

### No prerelease `--version-sha` format, version templates, or directory-level SHA

- **Decision:** `--version-sha` always appends `+sha-<short>` build metadata using the checked-out source commit (`HEAD`) and writes the full source SHA to `gitHead`. It does not emit prerelease versions (`-<sha>`), accept custom version templates, or use a package directory's last-change commit.
- **Evidence:** Semver build metadata preserves range matching across npm, pnpm, Yarn, and Bun, whereas a prerelease version (`1.2.3-abc1234`) broke npm 12.2.2 peer resolution with `ERESOLVE` against `^1.2.0`. A directory-level SHA misses external inputs (root lockfiles, shared build config, workspace dependencies) and returns the shallow boundary commit in shallow CI clones. One fixed format covers the use case without template configuration. See [Decision: build metadata, not a prerelease](./version-sha.md#decision-build-metadata-not-a-prerelease), [Decision: the source commit, with exact-tree commit reuse](./version-sha.md#decision-the-source-commit-with-exact-tree-commit-reuse), and [Rejected alternatives](./version-sha.md#rejected-alternatives).
- **Revisit when:** A supported package manager starts rewriting or rejecting build metadata in installed Git dependencies, starts accepting prereleases in peer checks, or users need a different version format.

## Remotes and transport

### No multiple push URLs per invocation

- **Decision:** A configured remote with multiple push URLs (including multiple `url` entries when no `pushurl` is set) is rejected before packing. Each invocation targets one destination; users who want multiple mirrors run separate invocations with separate remotes or `--remote <url>`.
- **Evidence:** Multi-package workspace publications already rejected multiple destinations. Requiring one push URL establishes a single destination for history lookup, install URL generation, and push strategy, and removes partial-outcome reporting for failed mirror pushes. Known limitation: the check counts configured `url` and `pushurl` entries after resets rather than resolved `pushInsteadOf` targets. See [Decision: require one push URL for every publication](./remote-urls.md#decision-require-one-push-url-for-every-publication).
- **Revisit when:** A user reports a configuration where several `url` entries collapse to one push URL via `pushInsteadOf`, or requires atomic multi-remote mirroring.

### No guard against pushes into the source repository

- **Decision:** git-publish does not verify whether the resolved push destination points to the source repository itself (for example via a local path, `file://` URL, symlink, or linked worktree).
- **Evidence:** Detecting every path that resolves to the source repository requires reimplementing Git's repository discovery, including `<path>.git` fallback and Git-directory identity. Simpler guards remain: empty `--remote` values are rejected, non-remote local paths that do not exist are rejected, and `--fresh` uses `--force-with-lease` on the observed branch tip. See [Decision: no guard against pushes into the source repository](./remote-urls.md#decision-no-guard-against-pushes-into-the-source-repository).
- **Revisit when:** Git exposes a reliable destination-identity check or real misconfigurations cause accidental overwrites despite the existing checks.

### Unsupported remote setups

- **Decision:** Several Git remote-resolution edge cases are explicitly unsupported: empty `pushInsteadOf` rewrites, chained `pushInsteadOf` + `insteadOf` rewrites, relative `pushInsteadOf` paths, command-scope remotes defined only via `GIT_CONFIG_COUNT`, trailing carriage returns in local paths, HTTPS/SSH scheme aliases rewritten to different repositories, generic SSH `.git` suffix equivalence, rewritten local-path aliases in printed `git+file:` URLs, `pushInsteadOf` divergence during `ls-remote` conflict checks, and npm's Unicode-whitespace ref splitting.
- **Evidence:** Running remote commands directly in the source repository's Git config would resolve rewrites and command-scope remotes natively, but was rejected because `git push` there can update remote-tracking refs to objects that exist only in the temporary object store, leaving broken refs in the source repository. See [Decision: unsupported remote setups](./remote-urls.md#decision-unsupported-remote-setups) and [Remote refs that can conflict](./branch-channel.md#remote-refs-that-can-conflict).
- **Revisit when:** A user reports a real configuration hitting one of the listed cases; each case has its own revisit trigger in [Decision: unsupported remote setups](./remote-urls.md#decision-unsupported-remote-setups).

# Workspace dependency resolution

**Decision.** git-publish builds the publication graph from source manifests before packing, because packing erases `workspace:` intent. It classifies internal edges using the rules below, which approximate package-manager linking but do not cover every linked dependency. In particular, it omits an `npm:` alias that Yarn or Bun links to a workspace in the [read-install experiment](./read-install-experiment.md#results). Verified 2026-11-14.

## Which entries are internal

| Entry | Internal when | Test |
| --- | --- | --- |
| `workspace:*`, `workspace:^`, `workspace:~`, aliases such as `workspace:core@*` | always; an explicit range (`workspace:^2.0.0`, also inside an alias) must be satisfied by the target's version | "rejects mismatched explicit workspace ranges before packing", "rejects an aliased workspace range that does not match its target" |
| plain semver range (`^1.0.0`) | the target's version satisfies it, and the package manager links plain ranges: npm and Bun always; Yarn unless transparent workspaces are disabled; pnpm only when `linkWorkspacePackages` is enabled | "links pnpm plain ranges when workspace linking is enabled", "reads Yarn transparent workspace configuration at the workspace root" |
| `file:<path>`, `link:<path>` | the path resolves to a workspace package directory | "publishes and pins an npm sibling file dependency" |

Tests are in [`tests/specs/publish-graph.ts`](../../tests/specs/publish-graph.ts) and [`tests/specs/workspace-publication.ts`](../../tests/specs/workspace-publication.ts).

The plain-range rule matters because npm has no `workspace:` protocol: an npm workspace links siblings only through ranges or `file:` paths, so a `workspace:`-only rule would publish no closure for npm monorepos. In a survey of 40 public monorepos, 11% of internal edges were plain ranges. pnpm does not link plain ranges by default, so treating them as internal there would replace a registry dependency with a sibling commit.

**Removed: internal `catalog:` resolution (2026-12-03).** git-publish no longer resolves `catalog:` entries when planning internal workspace edges. The previous `src/workspace-publication/catalogs.ts` implementation (165 lines) spawned `pnpm config list --json` or per-package `yarn config get catalog/catalogs --json` whenever any workspace package referenced `catalog:`, even when every catalog entry pointed to external packages. In practice, monorepos use `catalog:` to align external dependency versions, while internal workspace packages use `workspace:*` (or plain ranges / `file:` in npm). External `catalog:` entries still work because pnpm, Yarn, and Bun resolve them natively during `pack` (covered in [`tests/specs/package-managers.ts`](../../tests/specs/package-managers.ts)). Revisit this decision if real monorepos declare internal workspace packages through `catalog:`.

Explicit `workspace:` ranges are checked by git-publish because the package manager does not always check them. pnpm 10.34.9 installs a workspace where `app` declares `core: "workspace:^2.0.0"` and the local `core` is `1.0.0`; pnpm 12.18.0 rejects it (`No matching version found for core@workspace:^2.0.0 inside` the workspace).

Prerelease matching follows npm: a prerelease version satisfies only `*` and the empty range, not `x` or `^1.0.0`.

## Peers

Internal peer targets are published and included in the install set, but peer ranges are not rewritten: a root Git copy satisfies the packed semver peer range in npm, pnpm, Yarn, and Bun. With the registry pointed at a server that returns 404 for everything, no manager requested the peer from the registry. Because managers disagree on an unsatisfied peer (npm fails with `ERESOLVE`, pnpm and Yarn warn, Bun installs silently), git-publish checks every packed peer range against the target's packed version before pushing ("rejects a packed internal peer range mismatch before pushing").

Plain-range peers are internal for every package manager, including pnpm and Yarn with transparent workspaces disabled: those settings decide how runtime dependencies are linked, not which peer the consumer must provide. `file:` and `link:` peers are rejected because consumers cannot resolve them.

pnpm 10.29.3 packs an installed aliased peer `alias: "workspace:core@*"` as `"1.0.0core@*"`; pnpm 11.28.10 and 12.18.0 pack `"npm:core@*"`. git-publish accepts the `npm:` form and rejects the malformed one before pushing ("validates packed peer ranges, including pnpm aliases").

## Optional dependencies

A package reachable only through `optionalDependencies` or an optional peer (`peerDependenciesMeta`) is published but is not a required root install argument: a platform-restricted optional package would otherwise make the printed command fail. When a key appears in both `dependencies` and `optionalDependencies`, the optional entry wins, as in npm. Peers of optional dependencies are not installed by npm, so they get their own printed install line.

## Private packages

Decision (Mon Nov 23, [#129](https://github.com/privatenumber/git-publish/pull/129)): `private: true` is not a publish gate. It only filters the default roots at a workspace root. User-facing explanation: [Private packages](../../docs/cli.md#private-packages).

Behavior:
- **Root without arguments:** the [workspace planner](../../src/workspace-publication/plan.ts) skips private members and prints a notice; `--include-private` includes them. A private root is never a default root. This is the only place `private` is read.
- **Everything else publishes without a flag:** a standalone package, the workspace package you run in, an explicit selection (including a private workspace root), and the dependency closure. The skip notice omits private members that publish as dependencies.

Why:
- **`private` means "not for a registry".** Package managers use it to block registry publishing. git-publish is a prerelease channel that never publishes to a registry, so a package that isn't ready for npm is its main use case. Running git-publish in a private package is a request to test that package. Released versions through v2.5.0 refused a private standalone package without `--force`, so #129 carries a `BREAKING CHANGE:` footer.
- **The install needs private dependencies.** A published dependent references each dependency's branch URL, so skipping or rejecting one leaves a package that can't install.
- **Usually no new exposure.** The branch goes to the publish remote, which by default (`origin`) hosts the source. Anyone who can read the branch can already read the source, and anyone who can push can push a branch by hand. With `--remote` pointing at another repository, the user chose that destination.
- **The published `package.json` keeps `private: true`,** so a registry publish from the branch is still blocked.
- **The flag is `--include-private`, not `--force`.** v2.5.0's `--force` meant "publish this private package anyway", which no longer needs a flag. What remains is a selection option that overrides nothing, and in a tool that pushes branches, `--force` reads like `git push --force`, which `--fresh` already does. `--private` was rejected because it can read as "publish privately" or "only private packages", and `--all` because a root publish already means every member. `--force` has no alias; `strictFlags` rejects it, so old scripts fail instead of silently changing behavior.
- **The root default still needs a filter.** Without arguments, git-publish has to guess which members are meant for installing. Private members are typically apps, docs sites, examples, and fixtures. Publishing them packs each one with its hooks, adds branches, and a member that isn't set up as a package can fail the whole publication.

Rejected alternatives:
- **Never read `private`.** A root publish would include every app and fixture; see the last reason above.
- **Require `--force` for selected private packages** (an earlier version of #129, matching the v2.5.0 standalone behavior). Naming or running in a package already states intent, so the flag only added a confirmation step that blocked the main use case.
- **Require `--force` for private dependencies too** (the first version of #129). At the root, `--force` also includes every other private member, so the hint to pass it led to publishing unrelated private packages.
- **`"private": "git-publish"` as an opt-in value.** npm (`if (manifest.private)` in libnpmpublish) and Bun 1.4.4 block a string value, but Yarn 4 parses any non-boolean `private` as `false` ([`Manifest.ts`](https://github.com/yarnpkg/berry/blob/master/packages/yarnpkg-core/sources/Manifest.ts#L239-L242)), so `yarn npm publish` would publish it, and Yarn drops the field when it rewrites the manifest.

Revisit this if users publish to destinations more visible than the source, such as a public mirror of a private repository, and expect private dependencies to stay out.

The [workspace publication tests](../../tests/specs/workspace-publication.ts) cover each case, including dry runs.

## Pack hooks and published manifests

Lifecycle hooks may remove an internal dependency from the packed manifest; the removal is kept. Changing an internal dependency to an alias of another package or to a URL, Git, or `file:` value that differs from the source manifest fails before pushing. Adding internal dependencies during packing or moving them between dependency fields during packing is not supported (see [Trimmed tarball and post-pack manifest guards](./non-goals.md#trimmed-tarball-and-post-pack-manifest-guards)). After rewriting, a leftover `workspace:` value in any dependency field fails before pushing.

Packed dependency ranges are checked against the dependency's packed version even if unchanged, because a prepack hook can change that version. For unchanged `workspace:^` and `workspace:~` entries, the range uses the target source version; `workspace:*` remains `*`. The unplanned local-path check also applies to entries already present in the source manifest, except `dependencies` entries shadowed by `optionalDependencies`. It treats `file:`, `link:`, `portal:`, workspace path forms, and bare paths starting with `.`, `/`, or `~` as local. Paths are resolved relative to the package directory after stripping the protocol prefix and must stay inside the package after normalization; Yarn `::locator=` metadata suffixes are not decoded. This conservative rule rejects valid manager-specific spellings such as Yarn's `file:~/x` and npm's `file:/./x`; use `file:./x` for an in-package path. A packed name different from the planned name is also rejected before pushing. See the path table and shorthand regression in [`tests/specs/package-publication.ts`](../../tests/specs/package-publication.ts) and [`tests/specs/workspace-publication.ts`](../../tests/specs/workspace-publication.ts). Yarn uses `0.0.0` for a versionless workspace target, so the check uses that fallback for Yarn only. With a versionless `core` workspace and an `app` depending on `core` via `workspace:*`, `workspace:^`, or `workspace:~`, `yarn install` followed by `yarn pack --out out.tgz` with Yarn 4.18.1 produced `0.0.0`, `^0.0.0`, and `~0.0.0` respectively in the packed app manifest. With the same inputs, `pnpm install` and `pnpm pack --pack-destination .` on pnpm 12.18.0 failed with `ERR_PNPM_CANNOT_RESOLVE_WORKSPACE_PROTOCOL`; `bun install` and `bun pm pack --destination .` on Bun 1.4.4 failed with `Failed to resolve workspace version`. Verified 2026-11-14. The real-publication tests cover all three Yarn forms and the incompatible packed-version rejection.

### Rejected alternative

A single consolidated packed-manifest rule was tried on `fix/packed-manifest-invariant` and rejected after two review rounds found regressions:

- Non-string planned peer values were accepted.
- Peer ranges were checked against the full plan instead of the effective reachable plan.
- Yarn registry aliases whose target name matched an incompatible workspace package were rejected.

A packed `catalog:` resolving to an alias also bypassed the guard; that was pre-existing. Revisit consolidation if the planner exposes a single packed-manifest classification result covering catalogs and aliases.

The published manifest drops `scripts.prepare`, `scripts.prepack`, `scripts.postpack`, the `workspaces` field, and `devDependencies`. npm reruns preparation for a Git dependency that has `prepare`, `build`, install hooks, or `workspaces` ([npm package.json docs, "git URLs as dependencies"](https://docs.npmjs.com/cli/v11/configuring-npm/package-json#git-urls-as-dependencies)), and Yarn 4 packs Git dependencies with `yarn pack`, which runs `postpack`. Dropping `devDependencies` keeps that preparation from fetching unpublished private siblings. `scripts.build` is removed too, unless an install hook remains that may call it.

Dependency fields are written in the source manifest's key order, because `pnpm pack` emitted `dependencies` in two different orders across five packs of the same unchanged package (pnpm 11.13.1), which made unchanged packages republish and cascade new pins to their dependents.

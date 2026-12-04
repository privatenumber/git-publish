# Monorepos

`git-publish` publishes workspace packages together with the workspace packages they need, so the published package installs without a registry.

## Selecting packages

- **In a package directory:** publishes that package.
- **At the workspace root:** publishes every non-private member when the root `package.json` is private or unnamed. The notice lists any skipped private members. Pass `--include-private` to include them. A private root itself is not selected by default. A named, public root publishes itself.
- **With arguments:** publishes the packages selected by name, directory, or quoted glob:

  ```sh
  git-publish @acme/core ./packages/adapter './packages/plugins/*'
  ```

Private packages publish like any other when you select them, run in them, or a selected package depends on them. `private` only decides what the root publishes without arguments. See [Private packages](./cli.md#private-packages) for why. The skip notice omits private members that publish as dependencies, and `--dry` prints the same notice.

## What gets published

A selection publishes the selected packages plus every workspace package they need at runtime or as a peer. Each package gets its own branch (see [Branches](./cli.md#branches)), and all branches are updated in one atomic push, so a failed branch update does not expose a partial set.

`git-publish` treats a dependency as internal when your package manager would link it to a workspace package:

- `workspace:` references, including aliases such as `workspace:core@*`. An explicit range, such as `workspace:^2.0.0`, must match the target's version.
- `file:` and `link:` paths to workspace packages.
- Plain semver runtime ranges whose range the workspace package's version satisfies: for npm and Bun always, for Yarn unless transparent workspaces are disabled, and for pnpm when `linkWorkspacePackages` is enabled (`true` or `deep`). Plain peer ranges are considered for every package manager.

In each published package, internal runtime dependencies are rewritten to Git URLs with the dependency's bare publish branch. Internal peers keep their packed ranges. These branches form a prerelease channel, like an npm dist-tag. The consumer lockfile pins commits, but an unlocked install can resolve branch tips from different publications even when each push was atomic.

Before packing, git-publish checks the destination for conflicting refs, such as same-named tags and pull request refs that a package manager could resolve instead of a branch in the plan. The check can miss unusual ref spellings and cannot prevent someone from adding a conflicting ref later.

Publication fails before pushing if:

- a packed peer range does not match its target's packed version,
- a packed dependency or peer still uses `workspace:`,
- or a lifecycle hook changed or added an internal dependency during packing. Hooks may remove internal dependencies.

The conflict check covers every planned package before packing. A conflicting ref still blocks publication if a pack hook would later remove the dependency that brought the package into the plan.

See [`--remote`](./cli.md#--remote) for the push URL requirement.

## Installing

After the push, `git-publish` prints one install command per selected package, even when the workspace publishes a large selection. The command lists the selected package and its required internal peers. Runtime dependencies install transitively from the branch URLs in the published manifests. When a package appears in both places, it uses the same Git specifier. See [Installing](./installing.md) for consumer settings and [Updating](./installing.md#updating) to refresh the channel or migrate from commit pins.

## Preparing packages

Install the repository's dependencies before publishing so the package manager can resolve [`workspace:` references](https://pnpm.io/workspaces#workspace-protocol-workspace) and run package hooks. `git-publish` does not run a `build` script on its own and does not copy untracked or gitignored files from the working directory.

Each published package must either commit its published files or produce them in a lifecycle script (`prepack` or `prepare`). If packages need custom preparation, add or adjust their `prepack` scripts in your fork and commit the manifest and source changes before publishing.

If a package's `prepack` hook imports a sibling workspace package's built output through `node_modules`, run the workspace build first so the source checkout's `node_modules` contains those built dependencies. For example, in a pnpm monorepo with a root `build` script and a remote named `fork` pointing to your fork:

```sh
# From the repository root
pnpm install
pnpm build
cd packages/my-lib
git-publish --remote fork
```

Package hooks run in an isolated checkout of the committed snapshot that is cleaned between packages. Untracked files from the source checkout are not copied. Hooks of different packages may run at the same time.

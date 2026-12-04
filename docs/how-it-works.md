# How it works

`git-publish` publishes what `npm publish` would, but to a Git branch:

1. Captures the source commit, plans publication from the working directory, and checks the commit out in an isolated repository.
2. Checks the destination for refs that a package manager could resolve instead of a publish branch and stops if it finds one. Reads the publish branches' existing history unless `--fresh` is used.
3. Packs the package with your package manager (`npm pack`, `pnpm pack`, `yarn pack`, or `bun pm pack`). These commands run `prepack` and `postpack`; npm, pnpm, and Bun also run `prepare`.
4. Removes the `prepare`, `prepack`, and `postpack` scripts and the `workspaces` and `devDependencies` fields from the packed manifest, then commits the packed files. Package managers would otherwise rerun preparation when installing the Git dependency. Install lifecycle scripts remain; `build` is removed only when no install hook remains.
5. Pushes the branch to the Git remote.
6. Prints the command to install the package from Git.

Unchanged packages reuse their existing commit. Internal runtime dependencies use moving branch URLs, so changing a dependency alone does not change the dependent's published manifest.

Do not change the source checkout while `git-publish` runs; it checks for changes and aborts if it detects them.

## Build steps

Add your build command to the [`prepack`](https://docs.npmjs.com/cli/v11/using-npm/scripts#life-cycle-scripts) script, as you would for `npm publish`:

```json5
{
    // ...

    "scripts": {
        "prepack": "npm run build",
    },
}
```

You can also run the build before `git-publish`. Before running the package manager's pack command, `git-publish` stages untracked regular files (including gitignored build output) from your working directory into the isolated checkout using `package.json` `files` (plus `main` and `bin`), `.npmignore`, or `git ls-files --others --exclude-standard`, without overwriting committed files. The package manager then runs lifecycle hooks (`prepack`, `prepare`) and applies its own pack rules. Clean stale output as part of your build, for example with `pkgroll --clean-dist`. For workspace builds and custom hooks in a fork, see [Preparing packages](./monorepos.md#preparing-packages).

After lifecycle hooks run, `git-publish` checks each positive `files` entry against the packed package. If an entry matches no packed file or directory, it warns and still publishes. That usually means the build did not run or the entry is wrong.

## Commit history

Publish branches work like a prerelease dist-tag: a fresh install resolves the current tips, and the lockfile pins the resolved commits. `git-publish` keeps branch history by default so those commits remain available. An unreachable commit may be garbage-collected, which breaks installs that pinned it. `--fresh` replaces the history with a single commit; see [`--fresh`](./cli.md#--fresh).

## Why not commit the files manually?

Manual commits often miss files outside `dist/`, include irrelevant files such as tests, source, and configs, and skip npm lifecycle scripts. `git-publish` avoids these by packing with your package manager, like `npm publish` does.

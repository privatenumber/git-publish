import path from 'node:path';
import fs from 'node:fs/promises';
import type { Options as SpawnOptions } from 'nano-spawn';
import type { PackageManager } from './detect-package-manager.ts';
import { getStdout } from './get-stdout.ts';
import { spawnAbortable } from './spawn-abortable.ts';
import { stageUntrackedFiles } from './stage-untracked-files.ts';

const hasErrorCode = (error: unknown, ...codes: string[]): boolean => (
	typeof error === 'object'
	&& error !== null
	&& 'code' in error
	&& codes.includes(String(error.code))
);

const getPackArguments = async (
	packageManager: PackageManager,
	packDestinationDirectory: string,
	packOptions: SpawnOptions,
) => {
	if (packageManager === 'bun') {
		return ['pm', 'pack', '--destination', packDestinationDirectory];
	}

	if (packageManager === 'yarn') {
		const version = await getStdout(spawnAbortable('yarn', ['--version'], packOptions));
		if (Number.parseInt(version, 10) === 1) {
			throw new Error('Yarn 1 is not supported. Use Yarn 4 or later, for example through Corepack.');
		}
		return ['pack', '--out', path.join(packDestinationDirectory, 'package.tgz')];
	}

	return ['pack', '--pack-destination', packDestinationDirectory];
};

export const packPackage = async ({
	packageManager,
	packWorktreePath,
	packDestinationDirectory,
	cwd,
	gitRootPath,
	gitSubdirectory,
	manifestFields,
	signal,
}: {
	packageManager: PackageManager;
	packWorktreePath: string;
	packDestinationDirectory: string;
	cwd: string;
	gitRootPath: string;
	gitSubdirectory: string;
	manifestFields: Readonly<Record<string, string>> | undefined;
	signal: AbortSignal;
}): Promise<string> => {
	const isMonorepo = gitSubdirectory.length > 0;
	const packWorktreePackageRoot = path.join(packWorktreePath, gitSubdirectory);
	const checkoutRealPath = await fs.realpath(packWorktreePath);
	let packageRealPath: string;
	try {
		packageRealPath = await fs.realpath(packWorktreePackageRoot);
	} catch (error: unknown) {
		if (hasErrorCode(error, 'ENOENT')) {
			throw new Error(`Cannot pack ${gitSubdirectory || '.'}: the package directory is not committed in the source snapshot.`);
		}
		throw error;
	}
	const relativePackagePath = path.relative(checkoutRealPath, packageRealPath);
	if (relativePackagePath === '..' || relativePackagePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePackagePath)) {
		throw new Error(`Cannot pack ${gitSubdirectory || '.'}: the path leaves the isolated checkout through a symlink.`);
	}
	try {
		await fs.lstat(path.join(packWorktreePackageRoot, 'package.json'));
	} catch (error: unknown) {
		if (hasErrorCode(error, 'ENOENT')) {
			throw new Error(`Cannot pack ${gitSubdirectory || '.'}: package.json is not committed in the source snapshot.`);
		}
		throw error;
	}
	await fs.mkdir(packDestinationDirectory, { recursive: true });
	await stageUntrackedFiles({
		cwd,
		packWorktreePackageRoot,
		signal,
	});

	// Write before packing so pack hooks see the updated fields
	signal.throwIfAborted();
	if (manifestFields) {
		const manifestPath = path.join(packWorktreePackageRoot, 'package.json');
		const content = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as Record<string, unknown>;
		signal.throwIfAborted();
		if (Object.entries(manifestFields).some(([key, value]) => content[key] !== value)) {
			Object.assign(content, manifestFields);
			// Replace a tracked symlink so the write can't leave the checkout.
			// Writing a regular file in place keeps its mode.
			const manifestStat = await fs.lstat(manifestPath);
			signal.throwIfAborted();
			if (manifestStat.isSymbolicLink()) {
				await fs.rm(manifestPath);
			}
			await fs.writeFile(manifestPath, `${JSON.stringify(content, null, 2)}\n`);
		}
	}

	// Symlink node_modules so hooks have access to dependencies
	// Note: Remove any existing node_modules directory in worktree first
	// (git might have checked it out)
	const linkNodeModules = async (sourceDirectory: string, targetDirectory: string) => {
		const target = path.join(targetDirectory, 'node_modules');
		await fs.rm(target, {
			recursive: true,
			force: true,
		});
		try {
			await fs.symlink(path.join(sourceDirectory, 'node_modules'), target, 'dir');
		} catch (error: unknown) {
			// If node_modules doesn't exist, ignore (pack will likely fail later)
			if (!hasErrorCode(error, 'ENOENT')) {
				throw error;
			}
		}
	};
	if (isMonorepo) {
		await linkNodeModules(gitRootPath, packWorktreePath);
	}
	await linkNodeModules(cwd, packWorktreePackageRoot);

	const binaryPaths = new Set([
		path.join(cwd, 'node_modules', '.bin'),
		path.join(gitRootPath, 'node_modules', '.bin'),
		process.env.PATH,
	]);

	const packOptions = {
		cwd: packWorktreePackageRoot,
		signal,
		env: {
			PATH: [...binaryPaths].filter(pathEntry => pathEntry !== undefined).join(path.delimiter),
		},
	};
	const packArgs = await getPackArguments(packageManager, packDestinationDirectory, packOptions);
	signal.throwIfAborted();
	await spawnAbortable(packageManager, packArgs, packOptions, { processGroup: true });

	// Find the generated tarball (package managers create it with their own naming)
	const files = await fs.readdir(packDestinationDirectory);
	const tarball = files.find(file => file.endsWith('.tgz'));

	if (!tarball) {
		throw new Error('No tarball found after pack');
	}

	return path.join(packDestinationDirectory, tarball);
};

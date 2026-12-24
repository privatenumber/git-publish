import path from 'node:path';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import type { Options as SpawnOptions } from 'nano-spawn';
import packlist from 'npm-packlist';
import type { PackageManager } from './detect-package-manager.ts';
import { getStdout } from './get-stdout.ts';
import { readJson } from './read-json.ts';
import { spawnAbortable } from './spawn-abortable.ts';

// eslint-disable-next-line no-bitwise
const copyMode = constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE;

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

const normalizePackagePath = (value: string, allowRoot = false): string | undefined => {
	const normalized = path.posix.normalize(value.replaceAll('\\', '/')).replace(/^\/+/, '').replace(/\/+$/, '');
	if (!normalized || normalized === '..' || normalized.startsWith('../')) {
		return undefined;
	}
	if (normalized === '.') {
		return allowRoot ? '.' : undefined;
	}
	return normalized;
};

const collectDirectoriesBin = async (
	cwd: string,
	binDirectory: string,
	signal: AbortSignal,
) => {
	const normalizedDirectory = normalizePackagePath(binDirectory, true);
	if (!normalizedDirectory) {
		return undefined;
	}
	const bin: Record<string, string> = {};
	const walk = async (directory: string) => {
		signal.throwIfAborted();
		let entries;
		try {
			entries = await fs.readdir(directory, { withFileTypes: true });
		} catch (error: unknown) {
			if (hasErrorCode(error, 'ENOENT', 'ENOTDIR')) {
				return;
			}
			throw error;
		}
		for (const entry of entries) {
			signal.throwIfAborted();
			if (entry.name.startsWith('.') || entry.name === 'node_modules') {
				continue;
			}
			const fullPath = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				await walk(fullPath);
			} else if (entry.isFile()) {
				const relativePath = path.relative(cwd, fullPath).replaceAll('\\', '/');
				bin[relativePath] = relativePath;
			}
		}
	};
	await walk(path.join(cwd, normalizedDirectory));
	return Object.keys(bin).length > 0 ? bin : undefined;
};

// Normalize only the fields npm-packlist reads from tree.package:
// bin, browser, files, main, patchedDependencies, and bundleDependencies.
const normalizePackageForPacklist = async (
	cwd: string,
	signal: AbortSignal,
): Promise<Record<string, unknown>> => {
	const raw = await readJson(path.join(cwd, 'package.json'));
	const content: Record<string, unknown> = (
		typeof raw === 'object' && raw !== null && !Array.isArray(raw)
			? { ...(raw as Record<string, unknown>) }
			: {}
	);

	delete content.bundleDependencies;
	delete content.bundledDependencies;

	if (Array.isArray(content.files)) {
		content.files = content.files.filter((entry): entry is string => typeof entry === 'string');
	} else {
		delete content.files;
	}

	if (typeof content.main === 'string') {
		const main = normalizePackagePath(content.main);
		if (main) {
			content.main = main;
		} else {
			delete content.main;
		}
	} else {
		delete content.main;
	}

	if (typeof content.browser === 'string') {
		const browser = normalizePackagePath(content.browser);
		if (browser) {
			content.browser = browser;
		} else {
			delete content.browser;
		}
	} else {
		delete content.browser;
	}

	if (typeof content.bin === 'string') {
		const binPath = normalizePackagePath(content.bin);
		if (binPath) {
			const name = typeof content.name === 'string' && content.name ? content.name : 'bin';
			content.bin = { [name]: binPath };
		} else {
			delete content.bin;
		}
	} else if (Array.isArray(content.bin)) {
		const normalizedBin: Record<string, string> = {};
		for (const entry of content.bin) {
			if (typeof entry === 'string') {
				const binPath = normalizePackagePath(entry);
				if (binPath) {
					normalizedBin[binPath] = binPath;
				}
			}
		}
		if (Object.keys(normalizedBin).length > 0) {
			content.bin = normalizedBin;
		} else {
			delete content.bin;
		}
	} else if (typeof content.bin === 'object' && content.bin !== null) {
		const normalizedBin: Record<string, string> = {};
		for (const [key, value] of Object.entries(content.bin)) {
			if (typeof value === 'string') {
				const binPath = normalizePackagePath(value);
				if (binPath) {
					normalizedBin[key] = binPath;
				}
			}
		}
		if (Object.keys(normalizedBin).length > 0) {
			content.bin = normalizedBin;
		} else {
			delete content.bin;
		}
	} else {
		delete content.bin;
		const directories = (
			typeof content.directories === 'object'
			&& content.directories !== null
			&& !Array.isArray(content.directories)
		)
			? content.directories as Record<string, unknown>
			: undefined;
		if (typeof directories?.bin === 'string') {
			const directoriesBin = await collectDirectoriesBin(cwd, directories.bin, signal);
			if (directoriesBin) {
				content.bin = directoriesBin;
			}
		}
	}

	return content;
};

const listCandidates = async (
	cwd: string,
	workspaces: ReadonlyMap<string, string> | undefined,
	signal: AbortSignal,
) => {
	const content = await normalizePackageForPacklist(cwd, signal);
	signal.throwIfAborted();
	// This stub supplies the Arborist node fields npm-packlist reads.
	return packlist({
		path: cwd,
		package: content,
		isProjectRoot: true,
		edgesOut: new Map(),
		workspaces: workspaces && workspaces.size > 0 ? workspaces : undefined,
	});
};

const collectNpmignoreFiles = async (
	cwd: string,
	candidates: string[],
	signal: AbortSignal,
): Promise<string[]> => {
	const directories = new Set(['']);
	for (const relativePath of candidates) {
		let directory = path.posix.dirname(relativePath);
		while (directory !== '.' && !directories.has(directory)) {
			directories.add(directory);
			directory = path.posix.dirname(directory);
		}
	}
	const npmignoreFiles: string[] = [];
	for (const directory of directories) {
		signal.throwIfAborted();
		const relativePath = directory ? `${directory}/.npmignore` : '.npmignore';
		try {
			const stat = await fs.lstat(path.join(cwd, relativePath));
			if (stat.isFile()) {
				npmignoreFiles.push(relativePath);
			}
		} catch (error: unknown) {
			if (!hasErrorCode(error, 'ENOENT', 'ENOTDIR')) {
				throw error;
			}
		}
	}
	return npmignoreFiles;
};

const copyContained = async (
	cwd: string,
	packWorktreePackageRoot: string,
	candidates: string[],
	signal: AbortSignal,
) => {
	const checkedDirectories = new Map<string, boolean>();
	const isSafeDirectory = async (directory: string): Promise<boolean> => {
		const cached = checkedDirectories.get(directory);
		if (cached !== undefined) { return cached; }
		let safe = false;
		if (directory === packWorktreePackageRoot || await isSafeDirectory(path.dirname(directory))) {
			try {
				const stat = await (
					directory === packWorktreePackageRoot
						? fs.stat(directory)
						: fs.lstat(directory)
				);
				safe = stat.isDirectory();
			} catch (error: unknown) {
				if (!hasErrorCode(error, 'ENOENT')) { throw error; }
				await fs.mkdir(directory);
				safe = true;
			}
		}
		checkedDirectories.set(directory, safe);
		return safe;
	};
	for (const relativePath of candidates) {
		signal.throwIfAborted();
		const destinationPath = path.join(packWorktreePackageRoot, relativePath);
		if (!await isSafeDirectory(path.dirname(destinationPath))) { continue; }
		const source = path.join(cwd, relativePath);
		const stat = await fs.lstat(source);
		if (!stat.isFile()) { continue; }
		try {
			await fs.copyFile(source, destinationPath, copyMode);
			await fs.chmod(destinationPath, stat.mode);
		} catch (error: unknown) {
			if (!hasErrorCode(error, 'EEXIST', 'EISDIR', 'ENOTDIR')) { throw error; }
		}
	}
};

export const packPackage = async ({
	packageManager,
	packWorktreePath,
	packDestinationDirectory,
	cwd,
	gitRootPath,
	gitSubdirectory,
	workspaces,
	manifestFields,
	signal,
}: {
	packageManager: PackageManager;
	packWorktreePath: string;
	packDestinationDirectory: string;
	cwd: string;
	gitRootPath: string;
	gitSubdirectory: string;
	workspaces?: ReadonlyMap<string, string>;
	manifestFields: Readonly<Record<string, string>> | undefined;
	signal: AbortSignal;
}): Promise<string> => {
	const isMonorepo = gitSubdirectory.length > 0;
	const packWorktreePackageRoot = path.join(packWorktreePath, gitSubdirectory);
	const checkoutRealPath = await fs.realpath(packWorktreePath);
	const missingDirectories: string[] = [];
	let ancestor = packWorktreePackageRoot;
	let ancestorRealPath: string;
	while (true) {
		try {
			ancestorRealPath = await fs.realpath(ancestor);
			break;
		} catch (error: unknown) {
			if (!hasErrorCode(error, 'ENOENT') || ancestor === packWorktreePath) { throw error; }
			missingDirectories.push(ancestor);
			ancestor = path.dirname(ancestor);
		}
	}
	const relativePackagePath = path.relative(checkoutRealPath, ancestorRealPath);
	if (relativePackagePath === '..' || relativePackagePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePackagePath)) {
		throw new Error(`Cannot pack ${gitSubdirectory || '.'}: the path leaves the isolated checkout through a symlink.`);
	}
	for (const directory of missingDirectories.reverse()) {
		await fs.mkdir(directory);
	}
	await fs.mkdir(packDestinationDirectory, { recursive: true });
	const candidates = await listCandidates(cwd, workspaces, signal);
	signal.throwIfAborted();
	const npmignoreFiles = await collectNpmignoreFiles(cwd, candidates, signal);
	signal.throwIfAborted();
	await copyContained(cwd, packWorktreePackageRoot, [...candidates, ...npmignoreFiles], signal);

	// Write after copying, which supplies an untracked package.json, so pack hooks see the fields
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

import path from 'node:path';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import micromatch from 'micromatch';
import ignore, { type Ignore } from 'ignore';
import type { PackageJson } from './package-json.ts';
import { spawnAbortable } from './spawn-abortable.ts';

const hasErrorCode = (error: unknown, ...codes: string[]): boolean => (
	typeof error === 'object'
	&& error !== null
	&& 'code' in error
	&& codes.includes(String(error.code))
);

const skippedNames = new Set(['.git', 'node_modules']);

// eslint-disable-next-line no-bitwise
const copyFlags = constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE;

const normalizeEntry = (entry: string) => (
	entry.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
);

const readRegularFile = async (filePath: string) => {
	try {
		const stat = await fs.lstat(filePath);
		if (!stat.isFile()) {
			return undefined;
		}
		return await fs.readFile(filePath, 'utf8');
	} catch (error: unknown) {
		if (hasErrorCode(error, 'ENOENT', 'ENOTDIR')) {
			return undefined;
		}
		throw error;
	}
};

const getEntryPoints = (manifest: PackageJson) => {
	const raw: unknown[] = [];
	if (typeof manifest.main === 'string') {
		raw.push(manifest.main);
	}
	if (typeof manifest.bin === 'string') {
		raw.push(manifest.bin);
	} else if (manifest.bin && typeof manifest.bin === 'object') {
		raw.push(...Object.values(manifest.bin));
	}

	const entryPoints = new Set<string>();
	for (const value of raw) {
		if (typeof value !== 'string' || value.length === 0) {
			continue;
		}
		const normalized = normalizeEntry(value);
		if (normalized.length > 0 && normalized !== '.' && normalized !== '..' && !normalized.startsWith('../')) {
			entryPoints.add(normalized);
		}
	}
	return entryPoints;
};

const listByFilesField = async (
	cwd: string,
	manifest: PackageJson,
	signal: AbortSignal,
) => {
	const patterns: string[] = [];
	for (const entry of manifest.files ?? []) {
		if (typeof entry !== 'string' || entry.length === 0 || micromatch.scan(entry).negated) {
			continue;
		}
		const normalized = normalizeEntry(entry);
		if (normalized.length === 0 || normalized === '.') {
			patterns.push('**');
		} else {
			patterns.push(normalized, `${normalized}/**`);
		}
	}

	const entryPoints = getEntryPoints(manifest);
	if (patterns.length === 0 && entryPoints.size === 0) {
		return [];
	}

	const matchers = patterns.map(pattern => micromatch.matcher(pattern, { dot: true }));
	const scanned = patterns.map(pattern => ({
		pattern,
		scan: micromatch.scan(pattern),
	}));

	const canMatchDirectory = (relativeDirectory: string) => (
		[...entryPoints].some(entryPoint => entryPoint.startsWith(`${relativeDirectory}/`))
		|| scanned.some(({ pattern, scan }) => {
			if (pattern === '**') {
				return true;
			}
			if (scan.base.length === 0) {
				return pattern.includes('/') || pattern.includes('**');
			}
			return (
				scan.base === relativeDirectory
				|| scan.base.startsWith(`${relativeDirectory}/`)
				|| relativeDirectory.startsWith(`${scan.base}/`)
			);
		})
	);

	const candidates: string[] = [];
	const walk = async (relativeDirectory: string) => {
		signal.throwIfAborted();
		const entries = await fs.readdir(path.join(cwd, relativeDirectory), { withFileTypes: true });
		for (const entry of entries) {
			if (skippedNames.has(entry.name) || entry.isSymbolicLink()) {
				continue;
			}
			const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (canMatchDirectory(relativePath)) {
					await walk(relativePath);
				}
			} else if (
				entry.isFile()
				&& (entryPoints.has(relativePath) || matchers.some(match => match(relativePath)))
			) {
				candidates.push(relativePath);
			}
		}
	};

	await walk('');
	return candidates;
};

type IgnoreLayer = {
	dir: string;
	ig: Ignore;
};

const isIgnoredByStack = (relativePath: string, stack: readonly IgnoreLayer[]) => {
	for (let index = stack.length - 1; index >= 0; index -= 1) {
		const { dir, ig } = stack[index]!;
		const scoped = dir ? relativePath.slice(dir.length + 1) : relativePath;
		const result = ig.test(scoped);
		if (result.unignored) {
			return false;
		}
		if (result.ignored) {
			return true;
		}
	}
	return false;
};

const listByNpmignore = async (
	cwd: string,
	rootNpmignore: string,
	signal: AbortSignal,
) => {
	const candidates: string[] = [];
	const walk = async (relativeDirectory: string, stack: readonly IgnoreLayer[]) => {
		signal.throwIfAborted();
		const directoryPath = path.join(cwd, relativeDirectory);
		const entries = await fs.readdir(directoryPath, { withFileTypes: true });
		let currentStack = stack;
		if (relativeDirectory.length > 0) {
			const nested = entries.find(entry => entry.name === '.npmignore' && entry.isFile());
			if (nested) {
				const content = await fs.readFile(path.join(directoryPath, '.npmignore'), 'utf8');
				currentStack = [...stack, {
					dir: relativeDirectory,
					ig: ignore().add(content),
				}];
			}
		}

		for (const entry of entries) {
			if (skippedNames.has(entry.name) || entry.isSymbolicLink()) {
				continue;
			}
			const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (!isIgnoredByStack(`${relativePath}/`, currentStack)) {
					await walk(relativePath, currentStack);
				}
			} else if (entry.isFile() && !isIgnoredByStack(relativePath, currentStack)) {
				candidates.push(relativePath);
			}
		}
	};

	await walk('', [{
		dir: '',
		ig: ignore().add(rootNpmignore),
	}]);
	return candidates;
};

const listByGit = async (cwd: string, signal: AbortSignal) => {
	const { stdout } = await spawnAbortable(
		'git',
		['ls-files', '--others', '--exclude-standard', '-z'],
		{
			cwd,
			signal,
		},
	);
	return stdout
		.split('\0')
		.filter(relativePath => (
			relativePath.length > 0
			&& !relativePath.split('/').some(segment => skippedNames.has(segment))
		));
};

export const stageUntrackedFiles = async ({
	cwd,
	packWorktreePackageRoot,
	signal,
}: {
	cwd: string;
	packWorktreePackageRoot: string;
	signal: AbortSignal;
}) => {
	const manifest = JSON.parse(
		await fs.readFile(path.join(packWorktreePackageRoot, 'package.json'), 'utf8'),
	) as PackageJson;
	signal.throwIfAborted();

	let candidates: string[];
	if (Array.isArray(manifest.files)) {
		candidates = await listByFilesField(cwd, manifest, signal);
	} else {
		const rootNpmignore = await readRegularFile(path.join(cwd, '.npmignore'));
		candidates = rootNpmignore === undefined
			? await listByGit(cwd, signal)
			: await listByNpmignore(cwd, rootNpmignore, signal);
	}

	const checkedDirectories = new Map<string, boolean>();
	const isSafeDirectory = async (directory: string): Promise<boolean> => {
		const cached = checkedDirectories.get(directory);
		if (cached !== undefined) {
			return cached;
		}
		let safe = false;
		if (directory === packWorktreePackageRoot || await isSafeDirectory(path.dirname(directory))) {
			try {
				const stat = await fs.lstat(directory);
				safe = stat.isDirectory();
			} catch (error: unknown) {
				if (!hasErrorCode(error, 'ENOENT')) {
					throw error;
				}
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
		if (!await isSafeDirectory(path.dirname(destinationPath))) {
			continue;
		}
		const source = path.join(cwd, relativePath);
		let stat;
		try {
			stat = await fs.lstat(source);
		} catch (error: unknown) {
			if (hasErrorCode(error, 'ENOENT')) {
				continue;
			}
			throw error;
		}
		if (!stat.isFile()) {
			continue;
		}
		try {
			await fs.copyFile(source, destinationPath, copyFlags);
			await fs.chmod(destinationPath, stat.mode);
		} catch (error: unknown) {
			if (!hasErrorCode(error, 'EEXIST', 'EISDIR', 'ENOTDIR')) {
				throw error;
			}
		}
	}
};

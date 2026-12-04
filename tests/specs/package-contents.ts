import path from 'node:path';
import fs from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';
import {
	describe, test, expect, onFinish, onTestFail,
} from 'manten';
import { createFixture } from 'fs-fixture';
import spawn from 'nano-spawn';
import { packPackage } from '../../src/utils/pack-package.ts';
import { createGitFixture } from '../utils/create-git.ts';
import { gitPublish } from '../utils/git-publish.ts';

describe('Package contents', async () => {
	const remoteFixture = await createGitFixture(undefined, ['--bare']);
	onFinish(() => remoteFixture.rm());
	const { git: remoteGit } = remoteFixture;

	test('detects pnpm from an ignored live lockfile', async () => {
		await using remote = await createGitFixture(undefined, ['--bare']);
		await using fixture = await createGitFixture({
			'.gitignore': 'pnpm-lock.yaml\n',
			'package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
				scripts: { prepack: 'node -e "require(\u0027fs\u0027).writeFileSync(\u0027manager.txt\u0027,process.env.npm_config_user_agent)"' },
			}),
		}, ['--initial-branch=snapshot']);
		await fixture.git('add', ['.']);
		await fixture.git('commit', ['-m', 'Initial']);
		await fixture.git('remote', ['add', 'origin', remote.path]);
		await fixture.writeFile('pnpm-lock.yaml', 'lockfileVersion: 9.0\n');
		const result = await gitPublish(fixture.path);
		onTestFail(() => console.log(result.stdout, result.stderr));
		expect('exitCode' in result).toBe(false);
		expect(await remote.git('show', ['npm/snapshot:manager.txt'])).toMatch(/^pnpm\//);
	});

	for (const [description, manifest, extraFiles, file, gitExclude] of [
		['copies ignored mandatory main without files', { main: 'dist/index.js' }, { '.gitignore': 'dist/' }, 'dist/index.js'],
		['copies gitignored output with a root npmignore and no files', {}, {
			'.gitignore': 'dist/',
			'.npmignore': '',
		}, 'dist/index.js'],
		['copies untracked main outside files', {
			files: ['dist'],
			main: 'entry.js',
		}, {}, 'entry.js'],
		['copies untracked browser outside files', {
			files: ['dist'],
			browser: 'browser.js',
		}, {}, 'browser.js'],
		['copies a string bin outside files', {
			files: [],
			bin: './cli.js',
		}, {}, 'cli.js'],
		['copies an object bin outside files', {
			files: [],
			bin: { app: './cli.js' },
		}, {}, 'cli.js'],
		['copies an array bin outside files', {
			files: [],
			bin: ['./cli.js'],
		}, {}, 'cli.js'],
		['copies directories.bin outside files', {
			files: [],
			directories: { bin: 'bin' },
		}, {}, 'bin/cli.js'],
		['copies directories.bin at package root outside files', {
			files: [],
			directories: { bin: '.' },
		}, {}, 'cli.js'],
		['copies nested files matched by a directory glob', { files: ['src/*'] }, {}, 'src/sub/x.js'],
		['copies files excluded by git info exclude', {}, {}, 'excluded.js', 'excluded.js\n'],
		['prefers nested npmignore over gitignore', {}, {
			'sub/.gitignore': 'index.js',
			'sub/.npmignore': '',
		}, 'sub/index.js'],
	] as const) {
		test(description, async () => {
			await using remote = await createGitFixture(undefined, ['--bare']);
			await using fixture = await createGitFixture({
				'package.json': JSON.stringify({
					name: 'app',
					version: '1.0.0',
					...manifest,
				}),
				...extraFiles,
			}, ['--initial-branch=snapshot']);
			await fixture.git('add', ['.']);
			await fixture.git('commit', ['-m', 'Initial commit']);
			await fixture.git('remote', ['add', 'origin', remote.path]);
			if (gitExclude) {
				await fs.writeFile(fixture.getPath('.git/info/exclude'), gitExclude);
			}
			await fs.mkdir(path.dirname(fixture.getPath(file)), { recursive: true });
			await fixture.writeFile(file, 'untracked content');
			const result = await gitPublish(fixture.path);
			onTestFail(() => console.log(result.stdout, result.stderr));
			expect('exitCode' in result).toBe(false);
			expect(await remote.git('show', [`npm/snapshot:${file}`])).toBe('untracked content');
		});
	}

	test('respects .npmignore re-inclusions for gitignored output', async () => {
		await using remote = await createGitFixture(undefined, ['--bare']);
		await using fixture = await createGitFixture({
			'.gitignore': 'dist/\n',
			'.npmignore': 'dist/*\n!dist/index.js\n',
			'package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
			}),
		}, ['--initial-branch=snapshot']);
		await fixture.git('add', ['.']);
		await fixture.git('commit', ['-m', 'Initial commit']);
		await fixture.git('remote', ['add', 'origin', remote.path]);
		await fs.mkdir(fixture.getPath('dist'));
		await fixture.writeFile('dist/index.js', 'included content');
		await fixture.writeFile('dist/ignored.js', 'ignored content');

		const result = await gitPublish(fixture.path);
		onTestFail(() => console.log(result.stdout, result.stderr));
		expect('exitCode' in result).toBe(false);
		const filesInTreeString = await remote.git('ls-tree', ['-r', '--name-only', 'npm/snapshot']);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'dist/index.js',
			'package.json',
		]);
		expect(await remote.git('show', ['npm/snapshot:dist/index.js'])).toBe('included content');
	});

	test('respects nested .npmignore inside gitignored dist', async () => {
		await using remote = await createGitFixture(undefined, ['--bare']);
		await using fixture = await createGitFixture({
			'.gitignore': 'dist/\n',
			'package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
				files: ['dist'],
			}),
		}, ['--initial-branch=snapshot']);
		await fixture.git('add', ['.']);
		await fixture.git('commit', ['-m', 'Initial commit']);
		await fixture.git('remote', ['add', 'origin', remote.path]);
		await fs.mkdir(fixture.getPath('dist'));
		await fixture.writeFile('dist/.npmignore', '*.map\n');
		await fixture.writeFile('dist/index.js', 'built content');
		await fixture.writeFile('dist/index.js.map', 'source map');

		const result = await gitPublish(fixture.path);
		onTestFail(() => console.log(result.stdout, result.stderr));
		expect('exitCode' in result).toBe(false);
		const filesInTreeString = await remote.git('ls-tree', ['-r', '--name-only', 'npm/snapshot']);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'dist/index.js',
			'package.json',
		]);
		expect(await remote.git('show', ['npm/snapshot:dist/index.js'])).toBe('built content');
	});

	test('aligns untracked .npmignore rules between packlist and pack', async () => {
		await using remote = await createGitFixture(undefined, ['--bare']);
		await using fixture = await createGitFixture({
			'.gitignore': 'dist/\n',
			'package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
			}),
			'included.js': 'included content',
			'secret.js': 'secret content',
		}, ['--initial-branch=snapshot']);
		await fixture.git('add', ['.']);
		await fixture.git('commit', ['-m', 'Initial commit']);
		await fixture.git('remote', ['add', 'origin', remote.path]);
		await fixture.writeFile('.npmignore', 'secret.js\n');
		await fs.mkdir(fixture.getPath('dist'));
		await fixture.writeFile('dist/index.js', 'built content');

		const result = await gitPublish(fixture.path);
		onTestFail(() => console.log(result.stdout, result.stderr));
		expect('exitCode' in result).toBe(false);
		const filesInTreeString = await remote.git('ls-tree', ['-r', '--name-only', 'npm/snapshot']);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'dist/index.js',
			'included.js',
			'package.json',
		]);
		expect(await remote.git('show', ['npm/snapshot:dist/index.js'])).toBe('built content');
	});

	test('aligns untracked empty .npmignore overriding .gitignore', async () => {
		await using remote = await createGitFixture(undefined, ['--bare']);
		await using fixture = await createGitFixture({
			'.gitignore': 'dist/\n',
			'package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
			}),
		}, ['--initial-branch=snapshot']);
		await fixture.git('add', ['.']);
		await fixture.git('commit', ['-m', 'Initial commit']);
		await fixture.git('remote', ['add', 'origin', remote.path]);
		await fixture.writeFile('.npmignore', '');
		await fs.mkdir(fixture.getPath('dist'));
		await fixture.writeFile('dist/index.js', 'built content');

		const result = await gitPublish(fixture.path);
		onTestFail(() => console.log(result.stdout, result.stderr));
		expect('exitCode' in result).toBe(false);
		const filesInTreeString = await remote.git('ls-tree', ['-r', '--name-only', 'npm/snapshot']);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'dist/index.js',
			'package.json',
		]);
		expect(await remote.git('show', ['npm/snapshot:dist/index.js'])).toBe('built content');
	});

	test('never overwrites committed files and skips symlinked directories', async () => {
		await using remote = await createGitFixture(undefined, ['--bare']);
		await using external = await createGitFixture({
			'secret.js': 'outside content',
		});
		await using fixture = await createGitFixture({
			'.gitignore': 'dist/\nlinked/\n',
			'package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
				files: ['dist', 'linked', 'tracked.js'],
			}),
			'tracked.js': 'committed content',
		}, ['--initial-branch=snapshot']);
		await fixture.git('add', ['.']);
		await fixture.git('commit', ['-m', 'Initial commit']);
		await fixture.git('remote', ['add', 'origin', remote.path]);
		await fixture.git('update-index', ['--assume-unchanged', 'tracked.js']);
		await fixture.writeFile('tracked.js', 'working tree content');
		await fs.mkdir(fixture.getPath('dist'));
		await fixture.writeFile('dist/index.js', 'built content');
		await fs.symlink(external.path, fixture.getPath('linked'));

		const result = await gitPublish(fixture.path);
		onTestFail(() => console.log(result.stdout, result.stderr));
		expect('exitCode' in result).toBe(false);
		const filesInTreeString = await remote.git('ls-tree', ['-r', '--name-only', 'npm/snapshot']);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'dist/index.js',
			'package.json',
			'tracked.js',
		]);
		expect(await remote.git('show', ['npm/snapshot:tracked.js'])).toBe('committed content');
		expect(await remote.git('show', ['npm/snapshot:dist/index.js'])).toBe('built content');
		expect(await fs.readdir(external.path)).toEqual(['.git', 'secret.js']);
	});

	test('stages untracked dist when the package root is a contained symlink', async () => {
		await using source = await createFixture({
			'.gitignore': 'dist/\n',
			'real/app/package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
				files: ['dist'],
			}),
			'real/app/dist/index.js': 'built content',
		});
		await fs.mkdir(source.getPath('packages'));
		await fs.symlink('../real/app', source.getPath('packages/app'));

		await using worktree = await createFixture({
			'.gitignore': 'dist/\n',
			'real/app/package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
				files: ['dist'],
			}),
		});
		await fs.mkdir(worktree.getPath('packages'));
		await fs.symlink('../real/app', worktree.getPath('packages/app'));

		await using destination = await createFixture();
		const tarballPath = await packPackage({
			packageManager: 'npm',
			packWorktreePath: worktree.path,
			packDestinationDirectory: destination.path,
			cwd: source.getPath('packages/app'),
			gitRootPath: source.path,
			gitSubdirectory: 'packages/app',
			manifestFields: undefined,
			signal: new AbortController().signal,
		});
		expect(await worktree.readFile('real/app/dist/index.js', 'utf8')).toBe('built content');
		const { stdout } = await spawn('tar', ['-tzf', tarballPath]);
		expect(stdout.split('\n').filter(Boolean).sort()).toEqual([
			'package/dist/index.js',
			'package/package.json',
		]);
	});

	test('publishes files inside an untracked nested repository', async () => {
		await using remote = await createGitFixture(undefined, ['--bare']);
		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
				files: ['dist'],
			}),
		}, ['--initial-branch=snapshot']);
		await fixture.git('add', ['.']);
		await fixture.git('commit', ['-m', 'Initial commit']);
		await fixture.git('remote', ['add', 'origin', remote.path]);
		await fs.mkdir(fixture.getPath('dist/nested'), { recursive: true });
		await fixture.writeFile('dist/index.js', 'untracked content');
		await fixture.writeFile('dist/nested/index.js', 'nested repository content');
		await spawn('git', ['init', '-q'], { cwd: fixture.getPath('dist/nested') });
		const result = await gitPublish(fixture.path);
		onTestFail(() => console.log(result.stdout, result.stderr));
		expect('exitCode' in result).toBe(false);
		expect(await remote.git('ls-tree', ['-r', '--name-only', 'npm/snapshot'])).toBe('dist/index.js\ndist/nested/index.js\npackage.json');
	});

	test('publishes output ignored by a parent repository gitignore', async () => {
		await using remote = await createGitFixture(undefined, ['--bare']);
		await using fixture = await createGitFixture({
			'.gitignore': 'dist/\n',
			'packages/app/package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
			}),
		}, ['--initial-branch=snapshot']);
		await fixture.git('add', ['.']);
		await fixture.git('commit', ['-m', 'Initial']);
		await fixture.git('remote', ['add', 'origin', remote.path]);
		await fs.mkdir(fixture.getPath('packages/app/dist'));
		await fixture.writeFile('packages/app/dist/index.js', 'untracked content');
		const result = await gitPublish(fixture.getPath('packages/app'));
		onTestFail(() => console.log(result.output));
		expect('exitCode' in result).toBe(false);
		expect(await remote.git('show', ['npm/snapshot-app:dist/index.js'])).toBe('untracked content');
	});

	test('publishes untracked non-ignored files matched by files', async () => {
		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'app',
				version: '1.0.0',
				files: ['dist'],
			}),
		}, ['--initial-branch=untracked']);
		await fixture.git('add', ['.']);
		await fixture.git('commit', ['-m', 'Initial commit']);
		await fixture.git('remote', ['add', 'origin', remoteFixture.path]);
		await fs.mkdir(fixture.getPath('dist'));
		await fixture.writeFile('dist/index.js', 'untracked content');

		const result = await gitPublish(fixture.path);
		onTestFail(() => console.log(result.stdout, result.stderr));
		expect('exitCode' in result).toBe(false);
		expect(await remoteGit('show', ['npm/untracked:dist/index.js'])).toBe('untracked content');
	});

	test('publishes existing dist without build hooks', async () => {
		const branchName = 'test-existing-dist';

		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'test-existing-dist',
				version: '1.0.0',
				files: ['dist'],
			}, null, 2),
			dist: {
				'index.js': 'export const existingFile = true;',
				'utils.js': 'export const util = () => {};',
			},
			src: {
				'source.ts': '// This should not be published',
			},
			'.gitignore': 'dist',
		}, [`--initial-branch=${branchName}`]);

		const { git } = fixture;
		await git('add', ['.']);
		await git('commit', ['-m', 'Initial commit']);
		await git('remote', ['add', 'origin', remoteFixture.path]);

		const gitPublishProcess = await gitPublish(fixture.path, ['--fresh']);
		onTestFail(() => {
			console.log(gitPublishProcess);
		});

		expect('exitCode' in gitPublishProcess).toBe(false);
		expect(gitPublishProcess.stdout).toMatch('✔');

		const publishedBranch = `npm/${branchName}`;
		const filesInTreeString = await remoteGit('ls-tree', ['-r', '--name-only', publishedBranch]);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'dist/index.js',
			'dist/utils.js',
			'package.json',
		]);

		expect(await remoteGit('show', [`${publishedBranch}:dist/index.js`])).toBe('export const existingFile = true;');
		expect(await remoteGit('show', [`${publishedBranch}:dist/utils.js`])).toBe('export const util = () => {};');
	});

	test('publishes gitignored files specified by glob pattern', async () => {
		const branchName = 'test-glob-pattern';

		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'test-glob-pattern',
				version: '1.0.0',
				files: ['dist/*.js'],
			}, null, 2),
			dist: {
				'index.js': 'export const main = true;',
				'utils.js': 'export const util = () => {};',
				'types.ts': '// This should not be published',
				nested: {
					'deep.js': '// This should not be published (not matched by dist/*.js)',
				},
			},
			'.gitignore': 'dist',
		}, [`--initial-branch=${branchName}`]);

		const { git } = fixture;
		await git('add', ['.']);
		await git('commit', ['-m', 'Initial commit']);
		await git('remote', ['add', 'origin', remoteFixture.path]);

		const gitPublishProcess = await gitPublish(fixture.path, ['--fresh']);
		onTestFail(() => {
			console.log(gitPublishProcess);
		});

		expect('exitCode' in gitPublishProcess).toBe(false);
		expect(gitPublishProcess.stdout).toMatch('✔');

		const publishedBranch = `npm/${branchName}`;
		const filesInTreeString = await remoteGit('ls-tree', ['-r', '--name-only', publishedBranch]);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'dist/index.js',
			'dist/utils.js',
			'package.json',
		]);
	});

	test('publishes gitignored directory recursively', async () => {
		const branchName = 'test-directory-recursive';

		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'test-directory-recursive',
				version: '1.0.0',
				files: ['dist'],
			}, null, 2),
			dist: {
				'index.js': 'export const main = true;',
				nested: {
					'deep.js': 'export const deep = true;',
					'utils.js': 'export const util = () => {};',
				},
			},
			'.gitignore': 'dist',
		}, [`--initial-branch=${branchName}`]);

		const { git } = fixture;
		await git('add', ['.']);
		await git('commit', ['-m', 'Initial commit']);
		await git('remote', ['add', 'origin', remoteFixture.path]);

		const gitPublishProcess = await gitPublish(fixture.path, ['--fresh']);
		onTestFail(() => {
			console.log(gitPublishProcess);
		});

		expect('exitCode' in gitPublishProcess).toBe(false);
		expect(gitPublishProcess.stdout).toMatch('✔');

		const publishedBranch = `npm/${branchName}`;
		const filesInTreeString = await remoteGit('ls-tree', ['-r', '--name-only', publishedBranch]);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'dist/index.js',
			'dist/nested/deep.js',
			'dist/nested/utils.js',
			'package.json',
		]);
	});

	test('publishes gitignored dotfiles', async () => {
		const branchName = 'test-dotfiles';

		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'test-dotfiles',
				version: '1.0.0',
				files: ['.env.production', 'dist'],
			}, null, 2),
			'.env.production': 'PRODUCTION=true',
			dist: {
				'index.js': 'export const main = true;',
			},
			'.env.development': '// This should not be published',
			'.gitignore': 'dist\n.env.*',
		}, [`--initial-branch=${branchName}`]);

		const { git } = fixture;
		await git('add', ['.']);
		await git('commit', ['-m', 'Initial commit']);
		await git('remote', ['add', 'origin', remoteFixture.path]);

		const gitPublishProcess = await gitPublish(fixture.path, ['--fresh']);
		onTestFail(() => {
			console.log(gitPublishProcess);
		});

		expect('exitCode' in gitPublishProcess).toBe(false);
		expect(gitPublishProcess.stdout).toMatch('✔');

		const publishedBranch = `npm/${branchName}`;
		const filesInTreeString = await remoteGit('ls-tree', ['-r', '--name-only', publishedBranch]);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'.env.production',
			'dist/index.js',
			'package.json',
		]);

		expect(await remoteGit('show', [`${publishedBranch}:.env.production`])).toBe('PRODUCTION=true');
	});

	test('monorepo package', async () => {
		const branchName = 'test-monorepo';
		const packageName = '@org/test-pkg';

		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'monorepo-root',
				version: '1.0.0',
				private: true,
			}, null, 2),
			packages: {
				'test-pkg': {
					'package.json': JSON.stringify({
						name: packageName,
						version: '0.0.0',
						files: ['dist'],
					}, null, 2),
					dist: {
						'index.js': 'console.log("hello world");',
					},
					src: {
						'excluded.ts': '// This should not be published',
					},
				},
			},
		}, [`--initial-branch=${branchName}`]);

		const { git } = fixture;
		await git('add', ['.']);
		await git('commit', ['-m', 'Initial commit']);
		await git('remote', ['add', 'origin', remoteFixture.path]);

		const monorepoPackagePath = path.join(fixture.path, 'packages/test-pkg');
		const gitPublishProcess = await gitPublish(monorepoPackagePath, ['--fresh']);
		onTestFail(() => {
			console.log(gitPublishProcess);
		});

		expect('exitCode' in gitPublishProcess).toBe(false);
		expect(gitPublishProcess.stdout).toMatch('✔');
		const outputLines = stripVTControlCharacters(gitPublishProcess.stdout).split('\n');
		const totalIndex = outputLines.findIndex(line => line.startsWith('Total size'));
		const fileRows = outputLines.slice(totalIndex - 2, totalIndex + 1);
		expect(fileRows.map(line => line.trim().split(/\s{2,}/)[0])).toStrictEqual([
			'dist/index.js',
			'package.json',
			'Total size',
		]);
		expect(new Set(fileRows.map(line => line.trimEnd().length)).size).toBe(1);

		// Published branch should have exactly 1 commit
		const publishedBranch = `npm/${branchName}-${packageName}`;
		const commitCount = await remoteGit('rev-list', ['--count', publishedBranch]);
		expect(Number(commitCount)).toBe(1);

		// Verify only dist files are published, not src
		const filesInTreeString = await remoteGit('ls-tree', ['-r', '--name-only', publishedBranch]);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'dist/index.js',
			'package.json',
		]);
	});

	test('warns when files field paths are missing from the packed package', async () => {
		const branchName = 'test-missing-files-field';

		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'test-missing-files-field',
				version: '1.0.0',
				files: ['dist', 'bin', 'index.js'],
			}, null, 2),
			'index.js': 'export default true;',
		}, [`--initial-branch=${branchName}`]);

		const { git } = fixture;
		await git('add', ['.']);
		await git('commit', ['-m', 'Initial commit']);
		await git('remote', ['add', 'origin', remoteFixture.path]);

		const gitPublishProcess = await gitPublish(fixture.path, ['--fresh']);
		onTestFail(() => {
			console.log(gitPublishProcess);
		});

		expect('exitCode' in gitPublishProcess).toBe(false);
		expect(stripVTControlCharacters(gitPublishProcess.stdout)).toContain('package.json "files" lists paths that were not published: "dist", "bin"');

		const publishedBranch = `npm/${branchName}`;
		const filesInTreeString = await remoteGit('ls-tree', ['-r', '--name-only', publishedBranch]);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'index.js',
			'package.json',
		]);
	});

	test('does not warn when listed files are packed', async () => {
		const branchName = 'test-files-field-present';

		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'test-files-field-present',
				version: '1.0.0',
				files: ['dist', '!ignored.js'],
			}, null, 2),
			dist: {
				'index.js': 'export default true;',
			},
		}, [`--initial-branch=${branchName}`]);

		const { git } = fixture;
		await git('add', ['.']);
		await git('commit', ['-m', 'Initial commit']);
		await git('remote', ['add', 'origin', remoteFixture.path]);

		const gitPublishProcess = await gitPublish(fixture.path, ['--fresh']);
		onTestFail(() => {
			console.log(gitPublishProcess);
		});

		expect('exitCode' in gitPublishProcess).toBe(false);
		expect(stripVTControlCharacters(gitPublishProcess.stdout)).not.toContain('were not published');
	});

	test('does not warn when files patterns match packed dotfiles', async () => {
		const branchName = 'test-files-field-dotfile-pattern';

		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'test-files-field-dotfile-pattern',
				version: '1.0.0',
				files: ['assets/*'],
			}, null, 2),
			assets: {
				'.hidden.json': '{}',
			},
		}, [`--initial-branch=${branchName}`]);

		const { git } = fixture;
		await git('add', ['.']);
		await git('commit', ['-m', 'Initial commit']);
		await git('remote', ['add', 'origin', remoteFixture.path]);

		const gitPublishProcess = await gitPublish(fixture.path, ['--fresh']);
		onTestFail(() => {
			console.log(gitPublishProcess);
		});

		expect('exitCode' in gitPublishProcess).toBe(false);
		expect(stripVTControlCharacters(gitPublishProcess.stdout)).not.toContain('were not published');

		const publishedBranch = `npm/${branchName}`;
		const filesInTreeString = await remoteGit('ls-tree', ['-r', '--name-only', publishedBranch]);
		expect(filesInTreeString.split('\n').filter(Boolean).sort()).toEqual([
			'assets/.hidden.json',
			'package.json',
		]);
	});

	test('does not warn when files patterns match packed paths', async () => {
		const branchName = 'test-files-field-patterns';

		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'test-files-field-patterns',
				version: '1.0.0',
				files: [
					'dist/**/*.js',
					'dist/*.{js,mjs}',
					'dist/[ab].js',
					'dist/@(a|b).js',
					'./dist',
				],
			}, null, 2),
			dist: {
				'a.js': 'export default true;',
			},
		}, [`--initial-branch=${branchName}`]);

		const { git } = fixture;
		await git('add', ['.']);
		await git('commit', ['-m', 'Initial commit']);
		await git('remote', ['add', 'origin', remoteFixture.path]);

		const gitPublishProcess = await gitPublish(fixture.path, ['--fresh']);
		onTestFail(() => {
			console.log(gitPublishProcess);
		});

		expect('exitCode' in gitPublishProcess).toBe(false);
		expect(stripVTControlCharacters(gitPublishProcess.stdout)).not.toContain('were not published');
	});

	test('does not warn when prepack creates listed files', async () => {
		const branchName = 'test-files-field-prepack';

		await using fixture = await createGitFixture({
			'package.json': JSON.stringify({
				name: 'test-files-field-prepack',
				version: '1.0.0',
				files: ['dist'],
				scripts: {
					prepack: 'mkdir dist && echo "built" > dist/index.js',
				},
			}, null, 2),
		}, [`--initial-branch=${branchName}`]);

		const { git } = fixture;
		await git('add', ['.']);
		await git('commit', ['-m', 'Initial commit']);
		await git('remote', ['add', 'origin', remoteFixture.path]);

		const gitPublishProcess = await gitPublish(fixture.path, ['--fresh']);
		onTestFail(() => {
			console.log(gitPublishProcess);
		});

		expect('exitCode' in gitPublishProcess).toBe(false);
		expect(stripVTControlCharacters(gitPublishProcess.stdout)).not.toContain('were not published');

		const publishedBranch = `npm/${branchName}`;
		const filesInTreeString = await remoteGit('ls-tree', ['-r', '--name-only', publishedBranch]);
		const filesInTree = filesInTreeString.split('\n').filter(Boolean).sort();
		expect(filesInTree).toEqual([
			'dist/index.js',
			'package.json',
		]);
	});

	describe('Version SHA', () => {
		const createVersionShaFixture = async (
			files: Parameters<typeof createGitFixture>[0],
			branch: string,
		) => {
			const remote = await createGitFixture(undefined, ['--bare']);
			const fixture = await createGitFixture(files, [`--initial-branch=${branch}`]);
			await fixture.git('add', ['.']);
			await fixture.git('commit', ['-m', 'Initial']);
			await fixture.git('remote', ['add', 'origin', remote.path]);
			return {
				remote,
				fixture,
				readManifest: async (ref: string) => JSON.parse(await remote.git('show', [`${ref}:package.json`])),
				[Symbol.asyncDispose]: async () => {
					await fixture.rm();
					await remote.rm();
				},
			};
		};

		test('writes the version SHA before pack hooks run', async () => {
			await using setup = await createVersionShaFixture({
				'package.json': JSON.stringify({
					name: 'app',
					version: '1.0.0',
					scripts: { prepack: 'node hook.cjs' },
				}),
				'hook.cjs': 'const p = require("./package.json"); require("fs").writeFileSync("seen.txt", `${process.env.npm_package_version} ${p.version} ${p.gitHead}`);',
			}, 'version-sha');
			const result = await gitPublish(setup.fixture.path, ['--version-sha']);
			onTestFail(() => console.log(result.output));
			expect('exitCode' in result).toBe(false);
			const commit = await setup.fixture.git('rev-parse', ['HEAD']);
			const shortCommit = await setup.fixture.git('rev-parse', ['--short', 'HEAD']);
			const manifest = await setup.readManifest('npm/version-sha');
			expect(manifest.version).toBe(`1.0.0+sha-${shortCommit}`);
			expect(manifest.gitHead).toBe(commit);
			expect(await setup.remote.git('show', ['npm/version-sha:seen.txt'])).toBe(`1.0.0+sha-${shortCommit} 1.0.0+sha-${shortCommit} ${commit}`);
		});

		test('leaves version and gitHead unchanged without --version-sha', async () => {
			await using setup = await createVersionShaFixture({
				'package.json': JSON.stringify({
					name: 'app',
					version: '1.0.0',
				}),
			}, 'without-version-sha');
			const result = await gitPublish(setup.fixture.path);
			onTestFail(() => console.log(result.output));
			expect('exitCode' in result).toBe(false);
			expect(await setup.readManifest('npm/without-version-sha')).toStrictEqual({
				name: 'app',
				version: '1.0.0',
			});
		});

		test('keeps the version SHA when pnpm pack drops build metadata', async () => {
			await using setup = await createVersionShaFixture({
				'package.json': JSON.stringify({
					name: 'app',
					version: '1.0.0',
				}),
				'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
			}, 'version-sha-pnpm');
			const result = await gitPublish(setup.fixture.path, ['--version-sha']);
			onTestFail(() => console.log(result.output));
			expect('exitCode' in result).toBe(false);
			const shortCommit = await setup.fixture.git('rev-parse', ['--short', 'HEAD']);
			const { version } = await setup.readManifest('npm/version-sha-pnpm');
			expect(version).toBe(`1.0.0+sha-${shortCommit}`);
		});

		test('rejects a pnpm pack hook that changes the base version', async () => {
			await using setup = await createVersionShaFixture({
				'package.json': JSON.stringify({
					name: 'app',
					version: '1.0.0',
					scripts: { prepack: 'node hook.cjs' },
				}),
				'hook.cjs': 'const fs = require("fs"); const p = require("./package.json"); p.version = "1.0.1"; fs.writeFileSync("package.json", JSON.stringify(p));',
				'pnpm-lock.yaml': 'lockfileVersion: 9.0\n',
			}, 'version-sha-pnpm-hook');
			const result = await gitPublish(setup.fixture.path, ['--version-sha']);
			expect('exitCode' in result).toBe(true);
			expect(result.output).toContain('has packed version "1.0.1", but --version-sha set "1.0.0+sha-');
			expect(await setup.remote.git('for-each-ref')).toBe('');
		});

		test('gives a versionless package 0.0.0 with the version SHA', async () => {
			await using setup = await createVersionShaFixture({
				'package.json': JSON.stringify({ name: 'app' }),
			}, 'version-sha-versionless');
			const result = await gitPublish(setup.fixture.path, ['--version-sha']);
			onTestFail(() => console.log(result.output));
			expect('exitCode' in result).toBe(false);
			const shortCommit = await setup.fixture.git('rev-parse', ['--short', 'HEAD']);
			const { version } = await setup.readManifest('npm/version-sha-versionless');
			expect(version).toBe(`0.0.0+sha-${shortCommit}`);
		});

		test('reuses the publication commit for the same source commit and creates a new one for a new source commit', async () => {
			await using setup = await createVersionShaFixture({
				'package.json': JSON.stringify({
					name: 'app',
					version: '1.0.0',
					files: ['index.js'],
				}),
				'index.js': 'first',
			}, 'version-sha-reuse');
			const { fixture, remote } = setup;
			const expectVersionShaMatchesHead = async () => {
				const commit = await fixture.git('rev-parse', ['HEAD']);
				const shortCommit = await fixture.git('rev-parse', ['--short', 'HEAD']);
				const manifest = await setup.readManifest('npm/version-sha-reuse');
				const message = await remote.git('log', ['-1', '--format=%s', 'npm/version-sha-reuse']);
				expect(message).toBe(`Published from "version-sha-reuse" (${shortCommit})`);
				expect(manifest.version).toBe(`1.0.0+sha-${shortCommit}`);
				expect(manifest.gitHead).toBe(commit);
				return manifest;
			};
			expect('exitCode' in await gitPublish(fixture.path, ['--version-sha'])).toBe(false);
			const firstPublication = await remote.git('rev-parse', ['npm/version-sha-reuse']);
			await expectVersionShaMatchesHead();

			// Re-publishing the same source commit reuses the existing publication commit
			const reused = await gitPublish(fixture.path, ['--version-sha']);
			onTestFail(() => console.log(reused.output));
			expect('exitCode' in reused).toBe(false);
			expect(reused.output).toContain('Unchanged; reusing existing commit');
			expect(await remote.git('rev-parse', ['npm/version-sha-reuse'])).toBe(firstPublication);
			await expectVersionShaMatchesHead();

			// A new source commit creates a new publication commit naming the new source commit
			await fixture.writeFile('notes.txt', 'not packed');
			await fixture.git('add', ['notes.txt']);
			await fixture.git('commit', ['-m', 'Unpacked change']);
			const updated = await gitPublish(fixture.path, ['--version-sha']);
			onTestFail(() => console.log(updated.output));
			expect('exitCode' in updated).toBe(false);
			expect(await remote.git('rev-parse', ['npm/version-sha-reuse^'])).toBe(firstPublication);
			await expectVersionShaMatchesHead();
		});

		test('publishes a version bump as a new commit', async () => {
			await using setup = await createVersionShaFixture({
				'package.json': JSON.stringify({
					name: 'app',
					version: '1.0.0',
				}),
			}, 'version-sha-bump');
			const { fixture, remote } = setup;
			expect('exitCode' in await gitPublish(fixture.path, ['--version-sha'])).toBe(false);
			const firstPublication = await remote.git('rev-parse', ['npm/version-sha-bump']);

			await fixture.writeFile('package.json', JSON.stringify({
				name: 'app',
				version: '1.0.1',
			}));
			await fixture.git('add', ['package.json']);
			await fixture.git('commit', ['-m', 'Bump version']);
			const result = await gitPublish(fixture.path, ['--version-sha']);
			onTestFail(() => console.log(result.output));
			expect('exitCode' in result).toBe(false);
			expect(await remote.git('rev-parse', ['npm/version-sha-bump^'])).toBe(firstPublication);
			const shortCommit = await fixture.git('rev-parse', ['--short', 'HEAD']);
			const { version } = await setup.readManifest('npm/version-sha-bump');
			expect(version).toBe(`1.0.1+sha-${shortCommit}`);
		});

		test('adds the version SHA to a workspace dependency that a workspace:^ range still satisfies', async () => {
			await using setup = await createVersionShaFixture({
				'package.json': JSON.stringify({ private: true }),
				'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
				'packages/app/package.json': JSON.stringify({
					name: 'app',
					version: '1.0.0',
					dependencies: { core: 'workspace:^' },
				}),
				'packages/core/package.json': JSON.stringify({
					name: 'core',
					version: '2.0.0',
				}),
			}, 'version-sha-workspace');
			const result = await gitPublish(setup.fixture.getPath('packages/app'), ['--version-sha']);
			onTestFail(() => console.log(result.output));
			expect('exitCode' in result).toBe(false);
			const shortCommit = await setup.fixture.git('rev-parse', ['--short', 'HEAD']);
			const coreCommit = await setup.remote.git('rev-parse', ['npm/version-sha-workspace-core']);
			const app = await setup.readManifest('npm/version-sha-workspace-app');
			expect(app.version).toBe(`1.0.0+sha-${shortCommit}`);
			expect(app.dependencies.core).toBe(`git+file://${setup.remote.path}#npm/version-sha-workspace-core`);
			const core = await setup.readManifest('npm/version-sha-workspace-core');
			expect(core.version).toBe(`2.0.0+sha-${shortCommit}`);

			// Re-publishing the same source commit reuses both publications
			const appCommit = await setup.remote.git('rev-parse', ['npm/version-sha-workspace-app']);
			const republished = await gitPublish(setup.fixture.getPath('packages/app'), ['--version-sha']);
			onTestFail(() => console.log(republished.output));
			expect('exitCode' in republished).toBe(false);
			expect(await setup.remote.git('rev-parse', ['npm/version-sha-workspace-core'])).toBe(coreCommit);
			expect(await setup.remote.git('rev-parse', ['npm/version-sha-workspace-app'])).toBe(appCommit);
			expect(await setup.readManifest('npm/version-sha-workspace-app')).toStrictEqual(app);

			// A new source commit creates new commits for both packages with the new version SHA
			await setup.fixture.writeFile('packages/core/index.js', 'module.exports = 2;');
			await setup.fixture.git('add', ['packages/core/index.js']);
			await setup.fixture.git('commit', ['-m', 'Change core only']);
			const updated = await gitPublish(setup.fixture.getPath('packages/app'), ['--version-sha']);
			onTestFail(() => console.log(updated.output));
			expect('exitCode' in updated).toBe(false);
			const updatedShortCommit = await setup.fixture.git('rev-parse', ['--short', 'HEAD']);
			const updatedCore = await setup.readManifest('npm/version-sha-workspace-core');
			expect(updatedCore.version).toBe(`2.0.0+sha-${updatedShortCommit}`);
			expect(await setup.remote.git('rev-parse', ['npm/version-sha-workspace-core^'])).toBe(coreCommit);
			const updatedApp = await setup.readManifest('npm/version-sha-workspace-app');
			expect(updatedApp.version).toBe(`1.0.0+sha-${updatedShortCommit}`);
			expect(updatedApp.dependencies.core).toBe(`git+file://${setup.remote.path}#npm/version-sha-workspace-core`);
			expect(await setup.remote.git('rev-parse', ['npm/version-sha-workspace-app^'])).toBe(appCommit);
		});

		for (const [description, version, error] of [
			['build metadata', '1.0.0+build.1', 'Package "app" has version "1.0.0+build.1", which already has build metadata.'],
			['an unparseable version', '1.2', 'Package "app" has version "1.2", which is not valid semver.'],
			['a version with SHA over the length limit', `1.0.0-${'x'.repeat(240)}`, 'which is not valid semver. Versions can have at most 256 characters.'],
		]) {
			test(`rejects ${description}, including in a dry run`, async () => {
				await using setup = await createVersionShaFixture({
					'package.json': JSON.stringify({
						name: 'app',
						version,
					}),
				}, 'version-sha-invalid');
				for (const flags of [['--version-sha'], ['--dry', '--version-sha']]) {
					const result = await gitPublish(setup.fixture.path, flags);
					expect('exitCode' in result).toBe(true);
					expect(result.output).toContain(error);
				}
				expect(await setup.remote.git('for-each-ref')).toBe('');
			});
		}

		// npm keeps build metadata, so even the base version without the SHA is a change
		for (const packedVersion of ['1.0.1', '1.0.0']) {
			test(`rejects an npm pack hook that sets the version to ${packedVersion}`, async () => {
				await using setup = await createVersionShaFixture({
					'package.json': JSON.stringify({
						name: 'app',
						version: '1.0.0',
						scripts: { prepack: 'node hook.cjs' },
					}),
					'hook.cjs': `const fs = require("fs"); const p = require("./package.json"); p.version = "${packedVersion}"; fs.writeFileSync("package.json", JSON.stringify(p));`,
				}, 'version-sha-hook');
				const result = await gitPublish(setup.fixture.path, ['--version-sha']);
				expect('exitCode' in result).toBe(true);
				expect(result.output).toContain(`has packed version "${packedVersion}", but --version-sha set "1.0.0+sha-`);
				expect(result.output).toContain('A lifecycle script or the package manager\'s pack configuration changed the version.');
				expect(await setup.remote.git('for-each-ref')).toBe('');
			});
		}

		test('keeps dependency ranges that overlap peer ranges', async () => {
			await using setup = await createVersionShaFixture({
				'package.json': JSON.stringify({
					name: 'app',
					version: '1.0.0',
					dependencies: { b: '^2.0.0' },
					peerDependencies: { b: '>=1.0.0' },
				}),
			}, 'version-sha-ranges');
			const result = await gitPublish(setup.fixture.path, ['--version-sha']);
			onTestFail(() => console.log(result.output));
			expect('exitCode' in result).toBe(false);
			const manifest = await setup.readManifest('npm/version-sha-ranges');
			expect(manifest.dependencies).toStrictEqual({ b: '^2.0.0' });
			expect(manifest.peerDependencies).toStrictEqual({ b: '>=1.0.0' });
		});
	});
});

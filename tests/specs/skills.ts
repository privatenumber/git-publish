import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, test, expect } from 'manten';
import { createFixture } from 'fs-fixture';

const cliPath = fileURLToPath(new URL('../../dist/index.js', import.meta.url));
const skillUrl = new URL('../../skills/git-publish/SKILL.md', import.meta.url);
const { FORCE_COLOR: _forceColor, ...environment } = process.env;

const run = (args: string[], options?: {
	cwd?: string;
	env?: Record<string, string>;
}) => new Promise<{
	exitCode: number;
	stdout: string;
	stderr: string;
}>((resolve, reject) => {
	execFile(process.execPath, [cliPath, ...args], {
		cwd: options?.cwd,
		env: {
			...environment,
			NO_COLOR: '1',
			...options?.env,
		},
	}, (error, stdout, stderr) => {
		if (error && typeof error.code !== 'number') {
			reject(error);
			return;
		}
		resolve({
			exitCode: typeof error?.code === 'number' ? error.code : 0,
			stdout,
			stderr,
		});
	});
});

describe('skills', () => {
	test('prints the bundled skill', async () => {
		expect(await run(['skills'])).toStrictEqual({
			exitCode: 0,
			stdout: await fs.readFile(skillUrl, 'utf8'),
			stderr: '',
		});
	});

	test('rejects empty --install value without writing files', async () => {
		await using fixture = await createFixture();
		for (const args of [['skills', '--install'], ['skills', '--install=']]) {
			const result = await run(args, { cwd: fixture.path });
			expect(result.exitCode).toBe(1);
			expect(result.stdout).toBe('');
			expect(result.stderr.trim()).toBe('Error: --install requires a directory path.');
			expect(await fixture.exists('git-publish')).toBe(false);
		}
	});

	test('--install creates missing directories', async () => {
		await using fixture = await createFixture();
		const destination = path.join(await fs.realpath(fixture.path), '.agents', 'skills', 'git-publish');
		expect(await run(['skills', '--install', '.agents/skills/'], { cwd: fixture.path })).toStrictEqual({
			exitCode: 0,
			stdout: '',
			stderr: `Installed the git-publish skill to ${destination}\n`,
		});
		expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe(await fs.readFile(skillUrl, 'utf8'));
	});

	test('--install overwrites an earlier copy', async () => {
		await using fixture = await createFixture({
			'git-publish/SKILL.md': 'outdated',
		});
		const destination = fixture.getPath('git-publish');
		expect(await run(['skills', '--install', fixture.path])).toStrictEqual({
			exitCode: 0,
			stdout: '',
			stderr: `Installed the git-publish skill to ${destination}\n`,
		});
		expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe(await fs.readFile(skillUrl, 'utf8'));
	});

	test('--install= expands a leading ~ to the home directory', async () => {
		await using fixture = await createFixture();
		const destination = path.join(fixture.path, '.claude', 'skills', 'git-publish');
		expect(await run(['skills', '--install=~/.claude/skills'], {
			env: {
				HOME: fixture.path,
				USERPROFILE: fixture.path,
			},
		})).toStrictEqual({
			exitCode: 0,
			stdout: '',
			stderr: `Installed the git-publish skill to ${destination}\n`,
		});
		expect(await fs.readFile(path.join(destination, 'SKILL.md'), 'utf8')).toBe(await fs.readFile(skillUrl, 'utf8'));
	});
});

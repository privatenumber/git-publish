import semver from 'semver';

const { stringify } = JSON;

export type VersionSha = {
	version: string;
	gitHead: string;
};

/**
 * Build metadata, unlike a prerelease tag, keeps the version with its SHA inside
 * every range the source version satisfies.
 */
export const createVersionSha = (
	packageName: string,
	version: string | undefined,
	commit: string,
	shortCommit: string,
): VersionSha => {
	if (version === undefined) {
		return {
			version: `0.0.0+sha-${shortCommit}`,
			gitHead: commit,
		};
	}
	const parsed = semver.parse(version);
	if (!parsed) {
		throw new Error(`Package ${stringify(packageName)} has version ${stringify(version)}, which is not valid semver. --version-sha needs a semver version.`);
	}
	if (parsed.build.length > 0) {
		throw new Error(`Package ${stringify(packageName)} has version ${stringify(version)}, which already has build metadata. Remove it to use --version-sha.`);
	}
	const shaVersion = `${parsed.version}+sha-${shortCommit}`;
	// node-semver rejects versions longer than 256 characters.
	// semver.valid() drops build metadata, so parse instead.
	if (!semver.parse(shaVersion)) {
		throw new Error(`Package ${stringify(packageName)} would get version ${stringify(shaVersion)} with --version-sha, which is not valid semver. Versions can have at most 256 characters.`);
	}
	return {
		version: shaVersion,
		gitHead: commit,
	};
};

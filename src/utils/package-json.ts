export type PackageJson = {
	name?: string;
	version?: string;
	private?: boolean;
	files?: string[];
	main?: string;
	bin?: string | Partial<Record<string, string>>;
	gitHead?: string;
	workspaces?: unknown;
	scripts?: Partial<Record<string, string>>;
	dependencies?: Partial<Record<string, string>>;
	devDependencies?: Partial<Record<string, string>>;
	optionalDependencies?: Partial<Record<string, string>>;
	peerDependencies?: Partial<Record<string, string>>;
	peerDependenciesMeta?: Partial<Record<string, { optional?: boolean }>>;
	[key: string]: unknown;
};

import type { ToolchainDriver, ToolchainExecResult } from './driver.ts';

export interface CMakeConfigureOptions {
	sourceDir: string;
	buildDir: string;
	generator?: string;
	cacheEntries?: Record<string, string | boolean | number>;
	buildType?: string;
	toolchainFile?: string;
	installPrefix?: string;
	extraArgs?: string[];
	cwd?: string;
	env?: Record<string, string>;
}

export interface CMakeBuildOptions {
	buildDir: string;
	targets?: string[];
	config?: string;
	parallel?: number | true;
	cleanFirst?: boolean;
	verbose?: boolean;
	nativeArgs?: string[];
	cwd?: string;
	env?: Record<string, string>;
}

export function formatCMakeCacheValue(value: string | boolean | number): string {
	if (typeof value === 'boolean') return value ? 'ON' : 'OFF';
	return String(value);
}

export function buildConfigureArgs(options: CMakeConfigureOptions): string[] {
	const args: string[] = ['-S', options.sourceDir, '-B', options.buildDir];
	if (options.generator) {
		args.push('-G', options.generator);
	}
	if (options.buildType) {
		args.push(`-DCMAKE_BUILD_TYPE=${options.buildType}`);
	}
	if (options.toolchainFile) {
		args.push(`-DCMAKE_TOOLCHAIN_FILE=${options.toolchainFile}`);
	}
	if (options.installPrefix) {
		args.push(`-DCMAKE_INSTALL_PREFIX=${options.installPrefix}`);
	}
	for (const [key, value] of Object.entries(options.cacheEntries ?? {})) {
		args.push(`-D${key}=${formatCMakeCacheValue(value)}`);
	}
	if (options.extraArgs) {
		args.push(...options.extraArgs);
	}
	return args;
}

export function buildBuildArgs(options: CMakeBuildOptions): string[] {
	const args: string[] = ['--build', options.buildDir];
	if (options.targets && options.targets.length > 0) {
		for (const target of options.targets) {
			args.push('--target', target);
		}
	}
	if (options.config) {
		args.push('--config', options.config);
	}
	if (options.parallel === true) {
		args.push('--parallel');
	} else if (typeof options.parallel === 'number') {
		args.push('--parallel', String(options.parallel));
	}
	if (options.cleanFirst) {
		args.push('--clean-first');
	}
	if (options.verbose) {
		args.push('--verbose');
	}
	if (options.nativeArgs && options.nativeArgs.length > 0) {
		args.push('--', ...options.nativeArgs);
	}
	return args;
}

export class CMakeBridge {
	readonly driver: ToolchainDriver;
	readonly cmakeTool: string;

	constructor(driver: ToolchainDriver, cmakeTool = 'cmake') {
		this.driver = driver;
		this.cmakeTool = cmakeTool;
	}

	configure(options: CMakeConfigureOptions): Promise<ToolchainExecResult> {
		return this.driver.run(this.cmakeTool, buildConfigureArgs(options), {
			cwd: options.cwd,
			env: options.env,
		});
	}

	build(options: CMakeBuildOptions): Promise<ToolchainExecResult> {
		return this.driver.run(this.cmakeTool, buildBuildArgs(options), {
			cwd: options.cwd,
			env: options.env,
		});
	}

	async configureAndBuild(
		configureOptions: CMakeConfigureOptions,
		buildOptions: Omit<CMakeBuildOptions, 'buildDir'> = {}
	): Promise<{
		configure: ToolchainExecResult;
		build: ToolchainExecResult;
	}> {
		const configure = await this.configure(configureOptions);
		const build = await this.build({
			...buildOptions,
			buildDir: configureOptions.buildDir,
			cwd: buildOptions.cwd ?? configureOptions.cwd,
			env: buildOptions.env ?? configureOptions.env,
		});
		return { configure, build };
	}
}

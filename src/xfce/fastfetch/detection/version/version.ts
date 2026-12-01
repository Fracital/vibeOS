// fastfetch 2.71.0 src/detection/version/version.c: ffVersionResult as the
// wasm build has it. Emscripten defines none of the CPU macros (Unknown) and
// the build adds -D__linux__ (Linux). compileTime, compiler and the build type
// are the reference fastfetch.wasm's own (SHA256 f33ee0b3..., ref-aefc3ef),
// read from its Version module output.
export interface FFVersionResult {
	projectName: string;
	sysName: string;
	architecture: string;
	version: string;
	versionTweak: string;
	versionGit: string;
	cmakeBuiltType: string;
	compileTime: string;
	compiler: string;
	debugMode: boolean;
}
export const ffVersionResult: FFVersionResult = {
	projectName: 'fastfetch',
	sysName: 'Linux',
	architecture: 'Unknown',
	version: '2.71.0',
	versionTweak: '',
	versionGit: '',
	cmakeBuiltType: 'Release',
	compileTime: 'Nov 25 2026, 05:55:30',
	compiler: 'clang 24.0.0',
	debugMode: false,
};

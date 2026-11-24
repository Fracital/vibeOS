// Types of native-fs.mjs for src/dom/nativeFs.ts: the server it returns is
// a NativeFsServer.

export declare const createKernelNativeFs: (options: {
	layout: object;
	user: object;
	log: (line: string) => void;
}) => Promise<import('../../../src/dom/nativeFs').NativeFsServer>;

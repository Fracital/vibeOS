// Real Electron ASAR archive reader (Chromium Pickle header + JSON file index).

export interface AsarFileIntegrity {
	algorithm?: string;
	hash?: string;
	blockSize?: number;
	blocks?: string[];
}

export interface AsarHeaderNode {
	files?: Record<string, AsarHeaderNode>;
	size?: number;
	offset?: string | number;
	unpacked?: boolean;
	executable?: boolean;
	link?: string;
	integrity?: AsarFileIntegrity;
}

export interface AsarStat {
	size: number;
	unpacked: boolean;
	executable: boolean;
	isFile(): boolean;
	isDirectory(): boolean;
	isSymbolicLink(): boolean;
}

export interface AsarArchive {
	exists(relPath: string): boolean;
	stat(relPath: string): AsarStat;
	readdir(relPath?: string): string[];
	readFile(relPath: string): Uint8Array;
	readText(relPath: string): string;
	listFiles(): string[];
	getHeader(): AsarHeaderNode;
}

class AsarFsError extends Error {
	public readonly code: string;
	public readonly path: string;

	public constructor(code: string, message: string, targetPath: string) {
		super(`${code}: ${message}, '${targetPath}'`);
		this.name = 'Error';
		this.code = code;
		this.path = targetPath;
	}
}

const textDecoder = new TextDecoder('utf-8');

function normalizeAsarPath(rawPath: string): string {
	const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
	if (!cleaned || cleaned === '.') return '';
	const parts: string[] = [];
	for (const seg of cleaned.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') {
			parts.pop();
		} else {
			parts.push(seg);
		}
	}
	return parts.join('/');
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return view.getUint32(offset, true);
}

export function parseAsar(bytes: Uint8Array): AsarArchive {
	if (!(bytes instanceof Uint8Array)) {
		throw new TypeError('parseAsar expects a Uint8Array');
	}
	if (bytes.byteLength < 16) {
		throw new Error(`Invalid ASAR archive: buffer too small (${bytes.byteLength} bytes)`);
	}

	const headerSize = readUint32LE(bytes, 4);
	const jsonLen = readUint32LE(bytes, 12);
	const jsonEnd = 16 + jsonLen;
	const dataBaseOffset = 8 + headerSize;

	if (headerSize < 8 || jsonLen === 0 || jsonEnd > bytes.byteLength || dataBaseOffset > bytes.byteLength) {
		throw new Error(
			`Invalid ASAR header: headerSize=${headerSize}, jsonLen=${jsonLen}, totalBytes=${bytes.byteLength}`
		);
	}

	const headerJson = textDecoder.decode(bytes.subarray(16, jsonEnd));
	const root = JSON.parse(headerJson) as AsarHeaderNode;
	if (!root || typeof root !== 'object' || !root.files) {
		throw new Error('Invalid ASAR header: missing root files object');
	}

	const resolveNode = (relPath: string, depth = 0): AsarHeaderNode | null => {
		if (depth > 16) return null;
		const norm = normalizeAsarPath(relPath);
		if (!norm) return root;
		const segments = norm.split('/');
		let current: AsarHeaderNode = root;
		for (let i = 0; i < segments.length; i++) {
			const seg = segments[i];
			if (!current.files || !Object.prototype.hasOwnProperty.call(current.files, seg)) {
				return null;
			}
			current = current.files[seg];
			if (current.link) {
				const parentParts = segments.slice(0, i);
				const linkTarget = [...parentParts, current.link, ...segments.slice(i + 1)].join('/');
				return resolveNode(linkTarget, depth + 1);
			}
		}
		return current;
	};

	const exists = (relPath: string): boolean => resolveNode(relPath) !== null;

	const stat = (relPath: string): AsarStat => {
		const node = resolveNode(relPath);
		if (!node) {
			throw new AsarFsError('ENOENT', 'no such file or directory', relPath);
		}
		const isDir = Boolean(node.files);
		const isLink = Boolean(node.link);
		const isFile = !isDir && !isLink;
		return {
			size: isFile ? (node.size ?? 0) : 0,
			unpacked: Boolean(node.unpacked),
			executable: Boolean(node.executable),
			isFile: () => isFile,
			isDirectory: () => isDir,
			isSymbolicLink: () => isLink,
		};
	};

	const readdir = (relPath = ''): string[] => {
		const node = resolveNode(relPath);
		if (!node) {
			throw new AsarFsError('ENOENT', 'no such file or directory', relPath);
		}
		if (!node.files) {
			throw new AsarFsError('ENOTDIR', 'not a directory', relPath);
		}
		return Object.keys(node.files);
	};

	const readFile = (relPath: string): Uint8Array => {
		const node = resolveNode(relPath);
		if (!node) {
			throw new AsarFsError('ENOENT', 'no such file or directory', relPath);
		}
		if (node.files) {
			throw new AsarFsError('EISDIR', 'illegal operation on a directory', relPath);
		}
		if (node.unpacked) {
			throw new AsarFsError('ENOENT', 'file is unpacked outside the ASAR archive', relPath);
		}
		const size = node.size ?? 0;
		const relOffset = typeof node.offset === 'string' ? Number(node.offset) : (node.offset ?? 0);
		if (!Number.isFinite(relOffset) || relOffset < 0) {
			throw new Error(`Invalid ASAR file offset for '${relPath}': ${String(node.offset)}`);
		}
		const start = dataBaseOffset + relOffset;
		const end = start + size;
		if (start < dataBaseOffset || end > bytes.byteLength) {
			throw new Error(
				`ASAR file '${relPath}' out of bounds: [${start}, ${end}) > ${bytes.byteLength}`
			);
		}
		return bytes.subarray(start, end);
	};

	const readText = (relPath: string): string => textDecoder.decode(readFile(relPath));

	const listFiles = (): string[] => {
		const result: string[] = [];
		const walk = (node: AsarHeaderNode, prefix: string): void => {
			if (!node.files) return;
			for (const [name, child] of Object.entries(node.files)) {
				const full = prefix ? `${prefix}/${name}` : name;
				if (child.files) {
					walk(child, full);
				} else {
					result.push(full);
				}
			}
		};
		walk(root, '');
		return result;
	};

	return {
		exists,
		stat,
		readdir,
		readFile,
		readText,
		listFiles,
		getHeader: () => root,
	};
}

// GIO gio/gcontenttype.c g_content_type_is_a on xdgmime
// (gio/xdgmime/xdgmime.c _xdg_mime_mime_type_subclass), over the guest's
// shared-mime-info aliases and subclasses files.
// SPDX-License-Identifier: LGPL-2.1-or-later
// The JS ContentTypeHierarchy in file-utils.ts walks parents only; xdgmime
// also counts super types ("image/*"), every text/ type as text/plain and
// every non-inode type as application/octet-stream, at each level.
import type { FileSystem } from '../../../vgtk/platform/index.ts';

export class GContentTypes {
	private readonly aliases = new Map<string, string>();
	private readonly parents = new Map<string, string[]>();

	constructor(aliases = '', subclasses = '') {
		for (const line of aliases.split(/\r?\n/)) {
			const [alias, canonical] = line.trim().split(/\s+/);
			if (alias && canonical && !alias.startsWith('#')) this.aliases.set(alias, canonical);
		}
		for (const line of subclasses.split(/\r?\n/)) {
			const [child, parent] = line.trim().split(/\s+/);
			if (!child || !parent || child.startsWith('#')) continue;
			const list = this.parents.get(child) ?? [];
			list.push(parent);
			this.parents.set(child, list);
		}
	}

	/** The guest's /usr/share/mime/aliases and subclasses; missing files are empty. */
	static async load(fs: Pick<FileSystem, 'readFile'>): Promise<GContentTypes> {
		const decoder = new TextDecoder();
		const read = async (name: string) => {
			try {
				return decoder.decode(await fs.readFile('/usr/share/mime/' + name));
			} catch {
				return '';
			}
		};
		const [aliases, subclasses] = await Promise.all([read('aliases'), read('subclasses')]);
		return new GContentTypes(aliases, subclasses);
	}

	// xdgmime.c _xdg_mime_unalias_mime_type
	unalias(mime: string): string {
		return this.aliases.get(mime) ?? mime;
	}

	// xdgmime.c _xdg_mime_mime_type_subclass
	private subclass(mime: string, base: string, depth = 0): boolean {
		const umime = this.unalias(mime);
		const ubase = this.unalias(base);
		if (umime === ubase) return true;
		// xdg_mime_is_super_type and _xdg_mime_media_type_equal
		if (ubase.endsWith('/*') && umime.split('/', 1)[0] === ubase.split('/', 1)[0]) return true;
		if (ubase === 'text/plain' && umime.startsWith('text/')) return true;
		if (ubase === 'application/octet-stream' && !umime.startsWith('inode/')) return true;
		if (depth > 64) return false;
		for (const parent of this.parents.get(umime) ?? []) {
			if (this.subclass(parent, ubase, depth + 1)) return true;
		}
		return false;
	}

	// gcontenttype.c g_content_type_is_a
	isA(type: string, supertype: string): boolean {
		return this.subclass(type, supertype);
	}
}

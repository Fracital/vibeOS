// xfdesktop src/xfdesktop-icon-position-configs.c, 37729c47.
// Copyright(c) 2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// save_icons, save_icons_idled, schedule_save, configs_load and configs_free.
import type { FileSystem } from '../../vgtk/platform/index.ts';
import { XfdesktopIconPositionConfigs } from './icon-positions.ts';
import { loadIconPositions, saveIconPositions } from './icon-position-yaml.ts';

export class IconPositionStore {
	readonly configs = new XfdesktopIconPositionConfigs(() => this.scheduleSave());
	private scheduledSave?: ReturnType<typeof setTimeout>;
	private queue = Promise.resolve();
	private dirty = false;

	constructor(private readonly fs: FileSystem, readonly path: string, private readonly reportError: (error: unknown) => void) {}

	async load(): Promise<void> {
		let source: Uint8Array;
		try {
			source = await this.fs.readFile(this.path);
		} catch (error) {
			// Absence is normal for a fresh profile, but don't overwrite on an
			// unexplained read error.
			if (isNotFound(error)) return;
			throw error;
		}
		try {
			this.configs.load(loadIconPositions(new TextDecoder().decode(source)));
		} catch (error) {
			this.reportError(error);
			const stamp = new Date().toISOString();
			const backup = this.path.replace(/\.yaml$/, '.invalid-' + stamp + '.yaml');
			await this.fs.rename(this.path, backup);
		}
	}

	scheduleSave(): void {
		this.dirty = true;
		if (this.scheduledSave !== undefined) return;
		this.scheduledSave = setTimeout(() => {
			this.scheduledSave = undefined;
			void this.save().catch(this.reportError);
		}, 1000);
	}

	async save(): Promise<void> {
		if (!this.dirty) return this.queue;
		this.dirty = false;
		const data = new TextEncoder().encode(saveIconPositions(this.configs.getConfigs()));
		const operation = this.queue.catch(() => {}).then(async () => {
			await this.fs.mkdir(this.path.slice(0, this.path.lastIndexOf('/')), true);
			await this.fs.writeFileAtomic(this.path, data);
		});
		this.queue = operation;
		try {
			await operation;
		} catch (error) {
			this.dirty = true;
			throw error;
		}
	}

	async dispose(): Promise<void> {
		clearTimeout(this.scheduledSave);
		this.scheduledSave = undefined;
		await this.save();
	}
}

function isNotFound(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	return (error as Error & { code?: string }).code === 'ENOENT' || error.name === 'NotFoundError' || /ENOENT|no such file|not found/i.test(error.message);
}

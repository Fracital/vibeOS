// xfdesktop src/xfdesktop-file-icon-model-filter.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright(c) 2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Partial port: defaults, monitor assignment, special and regular file visibility.
// Skipped: is_volume_visible (no volumes in vibeOS).
// Deferred: GtkTreeModelFilter and live xfconf binding.
export type FileIcon =
	| { id: string; kind: 'regular'; hidden: boolean }
	| { id: string; kind: 'special'; iconType: 'home' | 'filesystem' | 'trash' };

export class XfdesktopFileIconModelFilter {
	showSpecialHome = true;
	showSpecialFilesystem = true;
	showSpecialTrash = true;
	showHiddenFiles = false;

	constructor(
		private readonly monitor: string,
		private readonly isPrimary: boolean,
		private readonly lookupMonitor: (id: string) => string | undefined,
	) {}

	visible(icon: FileIcon | null, parentVisible = true): boolean {
		if (icon === null) return false;
		const monitor = this.lookupMonitor(icon.id);
		const found = monitor !== undefined;
		return ((found && monitor === this.monitor) || (!found && this.isPrimary))
			&& ((icon.kind === 'regular' && this.isRegularFileVisible(icon))
				|| (icon.kind === 'special' && this.isSpecialFileVisible(icon)))
			&& parentVisible;
	}

	isSpecialFileVisible(icon: Extract<FileIcon, { kind: 'special' }>): boolean {
		switch (icon.iconType) {
			case 'home':
				return this.showSpecialHome;
			case 'filesystem':
				return this.showSpecialFilesystem;
			case 'trash':
				return this.showSpecialTrash;
			default:
				return false;
		}
	}

	isRegularFileVisible(icon: Extract<FileIcon, { kind: 'regular' }>): boolean {
		return this.showHiddenFiles || !icon.hidden;
	}
}

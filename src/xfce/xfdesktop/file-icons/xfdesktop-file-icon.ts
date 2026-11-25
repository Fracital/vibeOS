// xfdesktop src/xfdesktop-file-icon.c, 37729c47.
// Copyright (c) 2006-2007,2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
import type { FileInfo } from '../../../vgtk/platform/index.ts';
export interface DesktopFileIcon {
	id: string;
	path: string;
	label: string;
	iconName: string;
	url: string;
	hidden: boolean;
	directory: boolean;
	kind: 'regular' | 'special';
	iconType?: 'home' | 'filesystem' | 'trash';
	info?: FileInfo;
	opacity: number;
	tooltip: string;
	release?: () => void;
}

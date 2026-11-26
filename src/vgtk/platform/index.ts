import type { GuestAuthorityFs } from './authorityFs';
import type { ThemeEngine } from '../theme/engine';
import type { FontService } from './choosers';
import type { DisplayInfo } from '../display';
import type { XfconfClient } from './xfconfChannel';
import type { Bus, FileSystem, FileClipboardService, Garcon, IconLookup, Launcher, Notifications, Processes, SessionActions, StatusIcons, ThumbnailService, WindowList, WindowStateProvider, GuestPtyService, WorkspaceGroups } from './types';

export * from './types';
export * from './xfconfCache';
export * from './xfconfChannel';
export * from './nativePorts';

export interface PlatformServices {
	xfconf: Pick<XfconfClient, 'channel'> & Partial<Pick<XfconfClient,'listChannels'|'openQueryChannel'>>;
	garcon: Garcon;
	icons: IconLookup;
	launcher: Launcher;
	windows: WindowList;
	// Absent until the real WM/kernel provider is installed.
	windowState?: WindowStateProvider;
	workspaceGroups?:WorkspaceGroups;
	pty?: GuestPtyService;
	notifications: Notifications;
	statusIcons: StatusIcons;
	fs: FileSystem;
	fileClipboard?:FileClipboardService;
	bus: Bus;
	processes: Processes;
	session: SessionActions;
	display: DisplayInfo;
	env: Readonly<Record<string, string>>;
	thumbnails: ThumbnailService;
	fonts?: FontService;
	guestAuthorityFs?(pid:number):GuestAuthorityFs|Promise<GuestAuthorityFs>;
	theme?: Pick<ThemeEngine,'loadComponent'>;
}

export * from './choosers';

export * from './cli';

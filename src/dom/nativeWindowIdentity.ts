// Canonical identity of a page-native window. The desktop entry registry
// owns XDG precedence and the WM owns the legacy appId grouping key.
// The native session's GtkIconTheme owns icon selection and pixel decoding.
import { applicationEntries } from './appRegistry';
import { runningNativeSession, nativeProgramIcon, type VibeosSessionApi } from './nativeSession';
import { resolveWindowApplication, type WindowApplicationIdentity } from './windowIdentity';
import { iconNameResolver } from '../vgtk/widgets/imageSource';

export interface NativeWindowIdentityRequest extends WindowApplicationIdentity {
	program: string;
	// GtkWindow's explicit icon name (e.g. GtkBuilder's icon-name property)
	// takes precedence over the desktop file's Icon. This is a name, not URL.
	iconName?: string;
}
export interface NativeWindowIdentity extends WindowApplicationIdentity {
	program: string;
	icon?: string;
}

const cache = new WeakMap<VibeosSessionApi, Map<string, Promise<string | undefined>>>();

// The same conversion as replyIcon in gtkWm.ts. The helper returns raw
// non-premultiplied RGBA, not a guessed theme path or screenshot.
export const gtkWindowIconUrl = (bytes: Uint8Array): string | undefined => {
	if (bytes.byteLength < 8) return undefined;
	const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const width = header.getUint32(0, true);
	const height = header.getUint32(4, true);
	if (!width || !height || width > 64 || height > 64 || bytes.byteLength !== 8 + width * height * 4)
		return undefined;
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d');
	if (!ctx) return undefined;
	const image = new ImageData(width, height);
	image.data.set(bytes.subarray(8));
	ctx.putImageData(image, 0, 0);
	return canvas.toDataURL('image/png');
};

async function iconFor(session: VibeosSessionApi, name: string): Promise<string | undefined> {
	// Prefer the JS GuestIconLookup RPC (zero subprocesses, zero vibeos-window-icon.wasm).
	// When installed, it already searches the active icon theme, fallbacks and pixmaps,
	// so a miss must not fall through to spawning xfconf-query and vibeos-window-icon.wasm.
	const resolver = typeof document !== 'undefined' ? iconNameResolver(document) : undefined;
	if (resolver) {
		const fast = await resolver(name, 16, 1).catch(() => undefined);
		return fast?.url;
	}
	// Read the native setting, not the HTML channel's initial mirror.
	const setting = await session.xfconfQuery(['-c', 'xsettings', '-p', '/Net/IconThemeName']);
	const theme = setting.code === 0 ? setting.stdout.trim() : 'Tango';
	if (!theme || /[\/\\\u0000-\u001f\u007f]/.test(theme)) return undefined;
	let entries = cache.get(session);
	if (!entries) cache.set(session, (entries = new Map()));
	const key = JSON.stringify([theme, name]);
	let pending = entries.get(key);
	if (!pending) {
		pending = (async () => {
			const bytes = await session.windowIcon(theme, name);
			return bytes ? gtkWindowIconUrl(bytes) : undefined;
		})();
		entries.set(key, pending);
		// Do not cache a missing icon or a failed/aborted lookup.
		const forget = () => { if (entries.get(key) === pending) entries.delete(key); };
		void pending.then(url => { if (!url) forget(); }, forget);
		// Bound lifetime of data URLs in the running session.
		if (entries.size > 128) entries.delete(entries.keys().next().value!);
	}
	return pending;
}

export async function resolveNativeWindowIdentity(
	request: NativeWindowIdentityRequest,
	session = runningNativeSession()
): Promise<NativeWindowIdentity> {
	const match = resolveWindowApplication(request, '', applicationEntries());
	const result: NativeWindowIdentity = {
		program: request.program,
		desktopId: match.desktopId || undefined,
		icon: nativeProgramIcon(request.program),
	};
	// A hidden launcher (including the GTK demo's NoDisplay desktop file)
	// identifies the application but is not a selected launcher's icon.
	// Retain the registered native icon for direct invocations in that case.
	const name = request.iconName ?? (result.icon && match.entry?.noDisplay && !request.desktopId ? undefined : match.entry?.icon);
	if (!session || !name || /[\u0000-\u001f\u007f]/.test(name)) return result;
	// Absolute guest paths and theme icon names are handled by GTK. A URL
	// is an explicit application icon and must be supplied through setIcon.
	if (/^(?:https?:|data:|blob:)/i.test(name)) return result;
	try {
		const icon = await iconFor(session, name);
		if (icon) result.icon = icon;
	} catch (error) {
		console.warn('Native window icon lookup failed', name, error);
	}
	return result;
}

// Stage the native runtimes (upstream GTK 3, broadwayd and XFCE programs
// compiled to wasm32, see docs/NATIVE_INTEGRATION.md) from the ignored .parity
// builds into public/native/<id>/, where Astro serves and copies them like any
// static asset. Each runtime is one entry of the runtimes table below: the
// build output directory, the files it deploys with their roles, and the
// components linked into its modules. Every staged file is listed with its
// SHA-256 and the script that produced it in that runtime's manifest.json,
// next to the upstream license texts, NOTICE.txt and SOURCE-OFFER.txt.
//
// A fresh clone has no .parity outputs. Staging then removes any stale copy of
// that runtime, prints why and goes on; the matching vibeOS app reports that
// the native runtime is not built. The script always exits 0 in that case.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRootfsLight, mergeRootfsOverlay } from './rootfs-light.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const demo = resolve(process.env.XFCE_DEMO ?? join(root, '..', 'xfce-demo'));
const docDir = process.env.VIBEOS_HOST_DOC ?? '/usr/share/doc';
const gtkBuild = join(root, '.parity/xfce-gtk3-build');
const fontChain = join(gtkBuild, 'fontconfig-chain');
const xfceSrc = join(root, '.parity/xfce-deps/src');
const sessionSrc = join(root, '.parity/xfce-session-wasm/src');
const xfdesktopSrc = join(root, '.parity/xfdesktop-wasm/src');
const settingsSrc = join(root, '.parity/xfce-settings-wasm/src');
const thunarSrc = join(root, '.parity/thunar-wasm/src');
const mousepadSrc = join(root, '.parity/mousepad-wasm/src');
const appfinderSrc = join(root, '.parity/appfinder-wasm/src');
const notifydSrc = join(root, '.parity/notifyd-wasm/src');
const terminalSrc = join(root, '.parity/terminal-wasm/src');
const panelPlugins = join(root, '.parity/xfce-panel-wasm/plugins');
const xfwm4Src = join(root, '.parity/xfwm4-settings-wasm/src');
const taskmanagerSrc = join(root, '.parity/taskmanager-wasm/src');
const nativeRoot = join(root, 'public/native');
const emscripten = resolve(process.env.VIBEOS_EMSCRIPTEN ?? join(demo, 'toolchains/emsdk/upstream/emscripten'));
const manifestName = 'manifest.json';
const self = 'tooling/stage-native.mjs';
const buildGtk = 'wasm/xfce/build-gtk3-broadway.sh';
const buildBroadway = 'wasm/xfce/broadway-wasm/build-broadway-wasm.sh';
const buildDeps = 'wasm/xfce/build-xfce-deps.sh';
const buildDbus = 'wasm/xfce/dbus-wasm/build-dbus-wasm.sh';
const buildPanel = 'wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh';
const buildSession = 'wasm/xfce/session-wasm/build-session-wasm.sh';
const buildXfdesktop = 'wasm/xfce/xfdesktop-wasm/build-xfdesktop-wasm.sh';
const buildSettings = 'wasm/xfce/xfce-settings-wasm/build-xfce-settings-wasm.sh';
const buildXfwm4Settings = 'wasm/xfce/xfwm4-settings-wasm/build-xfwm4-settings-wasm.sh';
const buildTaskmanager = 'wasm/xfce/taskmanager-wasm/build-taskmanager-wasm.sh';
const buildLibffi = 'wasm/xfce/build-libffi-wasm.sh';
const buildThunar = 'wasm/xfce/thunar-wasm/build-thunar-wasm.sh';
const buildMousepad = 'wasm/xfce/mousepad-wasm/build-mousepad-wasm.sh';
const buildAppfinder = 'wasm/xfce/appfinder-wasm/build-appfinder-wasm.sh';
const buildNotifyd = 'wasm/xfce/notifyd-wasm/build-notifyd-wasm.sh';
const buildTerminalRuntime = 'wasm/xfce/terminal-wasm/build-terminal-wasm.sh';
const buildTerminal = 'wasm/xfce/terminal-wasm/build-vte-terminal.sh';

// every component linked into a staged module or packed into a data package
const componentTable = {
	gtk: { name: 'GTK', version: '3.24.53', license: 'LGPL-2.0-or-later', modified: ['wasm/xfce/broadway-wasm/patch-broadway-wasm.py (Broadway on wasm32)', 'wasm/xfce/patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch (applied by wasm/xfce/build-gtk3-broadway.sh)', 'wasm/xfce/patches/gtk-3.24.53-accel-map-save-one-write.patch (applied by wasm/xfce/build-gtk3-broadway.sh)'], url: 'https://gitlab.gnome.org/GNOME/gtk (branch gtk-3-24)', git: join(demo, 'upstream/gtk3'), texts: [[join(demo, 'upstream/gtk3/COPYING'), 'COPYING']] },
	glib: { name: 'GLib (GLib, GObject, GIO, GModule)', version: '2.86.0', license: 'LGPL-2.1-or-later', modified: ['$XFCE_DEMO/patches/glib-wasm-*.patch (six patches, applied by $XFCE_DEMO/tooling/build-native-deps.sh)'], url: 'https://gitlab.gnome.org/GNOME/glib', git: join(demo, 'upstream/glib'), texts: [[join(demo, 'upstream/glib/COPYING'), 'COPYING']] },
	pango: { name: 'Pango', version: '1.56.4', license: 'LGPL-2.0-or-later', url: 'https://download.gnome.org/sources/pango/1.56/pango-1.56.4.tar.xz', texts: [[join(fontChain, 'text-chain/fribidi-deps/pango-1.56.4/COPYING'), 'COPYING']] },
	atk: { name: 'ATK', version: '2.38.0', license: 'LGPL-2.0-or-later', url: 'https://download.gnome.org/sources/atk/2.38/atk-2.38.0.tar.xz', texts: [[join(gtkBuild, 'atk/atk-2.38.0/COPYING'), 'COPYING']] },
	'gdk-pixbuf': { name: 'gdk-pixbuf', version: '2.44.8', license: 'LGPL-2.1-or-later', url: 'https://gitlab.gnome.org/GNOME/gdk-pixbuf', git: join(demo, 'upstream/gdk-pixbuf'), texts: [[join(demo, 'upstream/gdk-pixbuf/COPYING'), 'COPYING']] },
	cairo: { name: 'cairo', version: '1.18.7', license: 'LGPL-2.1-only OR MPL-1.1', url: 'https://gitlab.freedesktop.org/cairo/cairo', git: join(demo, 'upstream/cairo'), texts: [[join(demo, 'upstream/cairo/COPYING'), 'COPYING'], [join(demo, 'upstream/cairo/COPYING-LGPL-2.1'), 'COPYING-LGPL-2.1'], [join(demo, 'upstream/cairo/COPYING-MPL-1.1'), 'COPYING-MPL-1.1']] },
	pixman: { name: 'Pixman', version: '0.44.2', license: 'MIT', url: 'https://cairographics.org/releases/pixman-0.44.2.tar.gz', texts: [[join(demo, 'upstream/cairo/subprojects/pixman-0.44.2/COPYING'), 'COPYING']] },
	harfbuzz: { name: 'HarfBuzz', version: '10.4.0', license: 'MIT', url: 'https://github.com/harfbuzz/harfbuzz/releases/download/10.4.0/harfbuzz-10.4.0.tar.xz', texts: [[join(fontChain, 'text-chain/harfbuzz-10.4.0/COPYING'), 'COPYING'], [join(fontChain, 'text-chain/harfbuzz-10.4.0/src/ms-use/COPYING'), 'COPYING-ms-use']] },
	fribidi: { name: 'GNU FriBidi', version: '1.0.16', license: 'LGPL-2.1-or-later', url: 'https://github.com/fribidi/fribidi/releases/download/v1.0.16/fribidi-1.0.16.tar.xz', texts: [[join(fontChain, 'text-chain/fribidi-deps/fribidi-1.0.16/COPYING'), 'COPYING']] },
	freetype: { name: 'FreeType', version: '2.13.3', license: 'FTL (chosen from FTL OR GPL-2.0-or-later)', url: 'https://download.savannah.gnu.org/releases/freetype/freetype-2.13.3.tar.xz', texts: [[join(fontChain, 'freetype/freetype-2.13.3/LICENSE.TXT'), 'LICENSE.TXT'], [join(fontChain, 'freetype/freetype-2.13.3/docs/FTL.TXT'), 'FTL.TXT']] },
	fontconfig: { name: 'Fontconfig', version: '2.17.1', license: 'MIT-style (see COPYING)', url: 'https://gitlab.freedesktop.org/api/v4/projects/890/packages/generic/fontconfig/2.17.1/fontconfig-2.17.1.tar.xz', texts: [[join(fontChain, 'fontconfig/fontconfig-2.17.1/COPYING'), 'COPYING']] },
	expat: { name: 'Expat', version: '2.7.3', license: 'MIT', url: 'https://github.com/libexpat/libexpat/releases/download/R_2_7_3/expat-2.7.3.tar.xz', texts: [[join(fontChain, 'expat/expat-2.7.3/COPYING'), 'COPYING']] },
	libepoxy: { name: 'libepoxy', version: '1.5.10', license: 'MIT', url: 'https://download.gnome.org/sources/libepoxy/1.5/libepoxy-1.5.10.tar.xz', texts: [[join(gtkBuild, 'epoxy/libepoxy-1.5.10/COPYING'), 'COPYING']] },
	libpng: { name: 'libpng', version: '1.6.60', license: 'libpng-2.0', url: 'https://github.com/pnggroup/libpng', git: join(demo, 'upstream/libpng'), texts: [[join(demo, 'upstream/libpng/LICENSE'), 'LICENSE']] },
	libffi: { name: 'libffi', version: '3.8.1', license: 'MIT', modified: ['wasm/xfce/patches/libffi-3.8.1-wasm-fpcast-emu.patch (applied by wasm/xfce/build-libffi-wasm.sh)'], url: 'https://github.com/libffi/libffi', git: join(demo, 'upstream/libffi'), texts: [[join(demo, 'upstream/libffi/LICENSE'), 'LICENSE']] },
	pcre2: { name: 'PCRE2', version: '10.44', license: 'BSD-3-Clause WITH PCRE2-exception', url: 'https://github.com/PCRE2Project/pcre2/releases/tag/pcre2-10.44', texts: [[join(demo, 'upstream/glib/subprojects/pcre2-10.44/LICENCE'), 'LICENCE']] },
	zlib: { name: 'zlib', version: '1.3.1', license: 'Zlib', url: 'https://zlib.net/fossils/zlib-1.3.1.tar.gz', texts: [[join(demo, 'upstream/glib/subprojects/zlib-1.3.1/LICENSE'), 'LICENSE']] },
	'zlib-js': { name: 'zlib.js (rawinflate.min.js, shipped by GTK Broadway)', version: 'as in GTK 3.24.53', license: 'MIT', url: 'https://github.com/imaya/zlib.js', texts: [] },
	dejavu: { name: 'DejaVu Sans fonts (in the .data packages)', version: 'Debian fonts-dejavu-core', license: 'Bitstream-Vera AND public domain', url: 'https://dejavu-fonts.github.io/', texts: [[process.env.VIBEOS_DEJAVU_COPYRIGHT ?? join(docDir, 'fonts-dejavu-core/copyright'), 'copyright']] },
	emscripten: { name: 'Emscripten runtime (the .js loaders and JS library code)', version: 'emsdk 7.0.1', license: 'MIT OR NCSA', url: 'https://github.com/emscripten-core/emscripten (tag 7.0.1)', texts: [[join(emscripten, 'LICENSE'), 'LICENSE']] },
	musl: { name: 'musl libc (Emscripten system library, statically linked)', version: 'as in emsdk 7.0.1', license: 'MIT', url: 'https://musl.libc.org/', texts: [[join(emscripten, 'system/lib/libc/musl/COPYRIGHT'), 'COPYRIGHT']] },
	llvm: { name: 'libc++, libc++abi and compiler-rt (Emscripten system libraries)', version: 'as in emsdk 7.0.1', license: 'Apache-2.0 WITH LLVM-exception', url: 'https://github.com/llvm/llvm-project', texts: [[join(emscripten, 'system/lib/libcxx/LICENSE.TXT'), 'LICENSE.TXT']] },
	libxfce4util: { name: 'libxfce4util', version: '4.21.0', license: 'LGPL-2.0-or-later', url: 'https://archive.xfce.org/src/xfce/libxfce4util/4.21/libxfce4util-4.21.0.tar.xz', texts: [[join(xfceSrc, 'libxfce4util-4.21.0/COPYING'), 'COPYING']] },
	// the tarball's COPYING is the GPL 2 text only; the client library's headers
	// say LGPL version 2 only, so the Library GPL 2 text ships next to it
	xfconf: { name: 'Xfconf (xfconfd, libxfconf, xfconf-query)', version: '4.21.2', license: 'GPL-2.0-only (xfconfd, xfconf-query), LGPL-2.0-only (libxfconf)', url: 'https://archive.xfce.org/src/xfce/xfconf/4.21/xfconf-4.21.2.tar.xz', texts: [[join(xfceSrc, 'xfconf-4.21.2/COPYING'), 'COPYING'], [join(xfceSrc, 'libxfce4util-4.21.0/COPYING'), 'COPYING.LGPL-2.0']] },
	libxfce4ui: { name: 'libxfce4ui', version: '4.21.9', license: 'LGPL-2.0-or-later', modified: ['wasm/xfce/patches/libxfce4ui-4.21.9-broadway.patch'], url: 'https://archive.xfce.org/src/xfce/libxfce4ui/4.21/libxfce4ui-4.21.9.tar.xz', texts: [[join(xfceSrc, 'libxfce4ui-4.21.9/COPYING'), 'COPYING']] },
	garcon: { name: 'garcon and garcon-gtk3', version: '4.21.0', license: 'LGPL-2.0-or-later (code; the GFDL-1.1 documentation is not shipped)', url: 'https://archive.xfce.org/src/xfce/garcon/4.21/garcon-4.21.0.tar.xz', texts: [[join(xfceSrc, 'garcon-4.21.0/COPYING'), 'COPYING']] },
	libxfce4windowing: { name: 'libxfce4windowing', version: '4.20.7', license: 'LGPL-2.1-or-later', modified: ['wasm/xfce/patches/libxfce4windowing-4.20.7-broadway.patch'], url: 'https://archive.xfce.org/src/xfce/libxfce4windowing/4.20/libxfce4windowing-4.20.7.tar.bz2', texts: [[join(xfceSrc, 'libxfce4windowing-4.20.7/COPYING'), 'COPYING']] },
	'xfce4-panel': { name: 'xfce4-panel and libxfce4panel', version: 'git e801d6e2', license: 'GPL-2.0-or-later (panel, plugins), LGPL-2.1-or-later (libxfce4panel)', modified: ['wasm/xfce/patches/xfce4-panel-e801d6e2-broadway.patch', 'wasm/xfce/patches/xfce4-panel-e801d6e2-external-plugins.patch (Whisker Menu linked in, external plugins in wrapper-2.0 with a Broadway plug)', 'wasm/xfce/xfce-panel-wasm/xfce4-popup-applicationsmenu.c (plugins/applicationsmenu/xfce4-popup-applicationsmenu.sh as a program)'], url: 'https://gitlab.xfce.org/xfce/xfce4-panel', git: join(demo, 'upstream/xfce4-panel'), texts: [[join(xfceSrc, 'xfce4-panel-e801d6e2/COPYING'), 'COPYING'], [join(xfceSrc, 'xfce4-panel-e801d6e2/COPYING.LIB'), 'COPYING.LIB']] },
	'xfce4-session': { name: 'xfce4-session (xfce4-session, xfce4-session-logout, libxfsm, libxfce4session-client)', version: 'git f6e8535b', license: 'GPL-2.0-or-later, with GPL-2.0-only files (xfce4-session/xfsm-error.c and .h, settings/)', modified: ['wasm/xfce/patches/xfce4-session-f6e8535b-broadway.patch'], url: 'https://gitlab.xfce.org/xfce/xfce4-session', git: join(demo, 'upstream/xfce4-session'), texts: [[join(sessionSrc, 'xfce4-session-f6e8535b/COPYING'), 'COPYING']] },
	libice: { name: 'libICE', version: '1.1.2', license: 'X11 (see COPYING)', modified: ['wasm/xfce/session-wasm/patches/libICE-1.1.2-wasm.patch'], url: 'https://xorg.freedesktop.org/releases/individual/lib/libICE-1.1.2.tar.xz', texts: [[join(sessionSrc, 'libICE-1.1.2/COPYING'), 'COPYING']] },
	libsm: { name: 'libSM', version: '1.2.6', license: 'MIT AND X11 (see COPYING)', url: 'https://xorg.freedesktop.org/releases/individual/lib/libSM-1.2.6.tar.xz', texts: [[join(sessionSrc, 'libSM-1.2.6/COPYING'), 'COPYING']] },
	xtrans: { name: 'xtrans', version: '1.6.0', license: 'MIT AND X11 (see COPYING)', modified: ['wasm/xfce/session-wasm/patches/xtrans-1.6.0-wasm.patch', 'wasm/xfce/session-wasm/xtrans/Xtranswasm.c (new transport)'], url: 'https://xorg.freedesktop.org/releases/individual/lib/xtrans-1.6.0.tar.xz', texts: [[join(sessionSrc, 'xtrans-1.6.0/COPYING'), 'COPYING']] },
	iceauth: { name: 'iceauth', version: '1.0.11', license: 'X11 (see COPYING)', url: 'https://xorg.freedesktop.org/releases/individual/app/iceauth-1.0.11.tar.xz', texts: [[join(sessionSrc, 'iceauth-1.0.11/COPYING'), 'COPYING']] },
	tango: { name: 'Tango icon theme (PNG icons in the .data packages)', version: 'Debian tango-icon-theme 0.9.0-1', license: 'CC0-1.0 (application-pdf icons LGPL-2.1)', url: 'https://git.golem.linux.it/matteobin/tango-icon-theme', texts: [[join(docDir, 'tango-icon-theme/copyright'), 'copyright'], [join(demo, 'upstream/glib/COPYING'), 'LGPL-2.1']] },
	xfdesktop: { name: 'xfdesktop', version: 'git 37729c47 (xfdesktop-4.21.1)', license: 'GPL-2.0-or-later', modified: ['wasm/xfce/patches/xfdesktop-37729c47-broadway.patch', 'wasm/xfce/patches/xfdesktop-37729c47-desktop-folder-error.patch', 'wasm/xfce/patches/xfdesktop-37729c47-accel-map-save.patch', 'wasm/xfce/patches/xfdesktop-37729c47-settings-broadway-window.patch'], url: 'https://gitlab.xfce.org/xfce/xfdesktop', git: join(demo, 'upstream/xfdesktop'), texts: [[join(xfdesktopSrc, 'xfdesktop-37729c47/COPYING'), 'COPYING']] },
	// the two raster backdrops of the last upstream commit that had them
	'xfdesktop-backdrops': {
		name: 'xfdesktop backdrops xfce-verticals.png and xfce-stripes.png (in xfdesktop.data)',
		version: 'xfdesktop commit 8f5e2cb34f1258344cd3fe13d6b9301867a602d0',
		license: 'GPL-2.0 (xfdesktop COPYING; the images carry no license of their own)',
		url: 'https://gitlab.xfce.org/xfce/xfdesktop (backgrounds/, added in 5c62fd6b and c6e08db4 by Simon Steinbeiss)',
		note: 'The images have no license statement of their own in the xfdesktop tree; they are distributed as part of xfdesktop under its COPYING. Upstream replaced them in 79328611 with SVG backdrops by Pasi Lallinaho under CC-BY-SA-4.0, which are not shipped here.',
		texts: [[join(xfdesktopSrc, 'xfdesktop-37729c47/COPYING'), 'COPYING']],
	},
	libyaml: { name: 'libyaml', version: '0.2.5', license: 'MIT', url: 'https://pyyaml.org/download/libyaml/yaml-0.2.5.tar.gz', texts: [[join(xfdesktopSrc, 'yaml-0.2.5/License'), 'License']] },
	'xfce4-settings': {
		name: 'xfce4-settings (xfce4-settings-manager, xfce4-appearance-settings, xfce4-settings-editor, xfce4-mime-settings, the xfsettingsd GTK settings module)',
		version: 'git aacc6077 (xfce4-settings-4.21.3)',
		license: 'GPL-2.0 (COPYING); file headers GPL-2.0-only (xfce4-settings-manager, parts of xfce4-settings-editor), GPL-2.0-or-later or LGPL-2.0-or-later elsewhere',
		modified: ['wasm/xfce/patches/xfce4-settings-aacc6077-broadway.patch', 'wasm/xfce/xfce-settings-wasm/gtk-module-dlfcn.c (new file: GTK module lookup in the program)'],
		url: 'https://gitlab.xfce.org/xfce/xfce4-settings',
		git: join(demo, 'upstream/xfce4-settings'),
		texts: [[join(settingsSrc, 'xfce4-settings-aacc6077/COPYING'), 'COPYING']],
	},
	xfwm4: {
		name: 'xfwm4 settings dialogs (xfwm4-settings, xfwm4-tweaks-settings, xfwm4-workspace-settings, their icons and .desktop files)',
		version: '4.20.0 (xfwm4-4.20.0.tar.bz2, sha256 a58b63e49397aa0d8d1dcf0636be93c8bb5926779aef5165e0852890190dcf06)',
		license: 'GPL-2.0-or-later (COPYING and the file headers)',
		modified: ['wasm/xfce/patches/xfwm4-4.20.0-broadway.patch', 'wasm/xfce/xfwm4-settings-wasm/meson.build (new file: the settings-dialogs/Makefile.am programs built with Meson)'],
		url: 'https://archive.xfce.org/src/xfce/xfwm4/4.20/xfwm4-4.20.0.tar.bz2',
		texts: [[join(xfwm4Src, 'xfwm4-4.20.0/COPYING'), 'COPYING']],
	},
	'xfce4-taskmanager': {
		name: 'xfce4-taskmanager (the process list of the session, its icons and .desktop file)',
		version: '1.6.0 (xfce4-taskmanager-1.6.0.tar.xz, sha256 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90)',
		license: 'GPL-2.0-or-later (COPYING and the file headers)',
		modified: ['wasm/xfce/patches/xfce4-taskmanager-1.6.0-vibeos.patch (libXmu only with X11; the Linux backend for Emscripten; applied by wasm/xfce/taskmanager-wasm/build-taskmanager-wasm.sh)'],
		url: 'https://archive.xfce.org/src/apps/xfce4-taskmanager/1.6/xfce4-taskmanager-1.6.0.tar.xz',
		texts: [[join(taskmanagerSrc, 'xfce4-taskmanager-1.6.0/COPYING'), 'COPYING']],
	},
	'gnome-themes-extra': { name: 'Adwaita, Adwaita-dark and HighContrast GTK themes (in the .data packages)', version: 'Debian gnome-themes-extra-data 3.28-4', license: 'LGPL-2.1-or-later', url: 'https://gitlab.gnome.org/GNOME/gnome-themes-extra', texts: [[join(docDir, 'gnome-themes-extra-data/copyright'), 'copyright'], [join(demo, 'upstream/glib/COPYING'), 'LGPL-2.1']] },
	'gnome-accessibility-themes': { name: 'HighContrast icon theme (PNG icons in the .data packages)', version: 'Debian gnome-accessibility-themes 3.28-4', license: 'LGPL-2.1-or-later', url: 'https://gitlab.gnome.org/GNOME/gnome-themes-extra', texts: [[join(docDir, 'gnome-accessibility-themes/copyright'), 'copyright'], [join(demo, 'upstream/glib/COPYING'), 'LGPL-2.1']] },
	'shared-mime-info': { name: 'shared-mime-info database (in xfdesktop.data)', version: 'Debian shared-mime-info 2.4-5+b2', license: 'GPL-2.0-or-later', url: 'https://gitlab.freedesktop.org/xdg/shared-mime-info', texts: [[join(docDir, 'shared-mime-info/copyright'), 'copyright'], [join(xfceSrc, 'xfce4-panel-e801d6e2/COPYING'), 'GPL-2']] },
	// rootfs.data of the session: the data wasm/xfce/vibeos-session-wasm/icon-data.mjs
	// and stage 2 of build-vibeos-session-wasm.sh install
	'arc-theme': { name: 'Arc, Arc-Dark, Arc-Darker and Arc-Lighter GTK 3 themes (in rootfs.data)', version: 'Debian arc-theme 20221218-1 (release 20221218)', license: 'GPL-3.0-or-later', url: 'https://github.com/jnsh/arc-theme', texts: [[join(docDir, 'arc-theme/copyright'), 'copyright'], [join(root, 'public/themes/arc/COPYING'), 'COPYING']] },
	'adwaita-icon-theme': { name: 'Adwaita icon theme, rendered from SVG into PNG (in rootfs.data)', version: 'Debian adwaita-icon-theme 48.1-1', license: 'CC-BY-SA-3.0 OR LGPL-3.0-only (see copyright)', modified: ['wasm/xfce/vibeos-session-wasm/icon-data.mjs (the SVG icons rendered into fixed size PNGs and symbolic PNGs, index.theme lists those directories)'], url: 'https://gitlab.gnome.org/GNOME/adwaita-icon-theme', texts: [[join(docDir, 'adwaita-icon-theme/copyright'), 'copyright']] },
	'thunar-volman-icons': { name: 'thunar-volman icon org.xfce.volman (in rootfs.data)', version: 'Debian thunar-volman 4.20.0-1', license: 'GPL-2.0-or-later', url: 'https://gitlab.xfce.org/xfce/thunar-volman', texts: [[join(docDir, 'thunar-volman/copyright'), 'copyright']] },
	'tumbler-icons': { name: 'tumbler icon org.xfce.tumbler (in rootfs.data)', version: 'Debian tumbler-common 4.20.0-1', license: 'GPL-2.0-or-later', url: 'https://gitlab.xfce.org/xfce/tumbler', texts: [[join(docDir, 'tumbler-common/copyright'), 'copyright']] },
	hicolor: { name: 'hicolor icon theme (index.theme only)', version: 'Debian hicolor-icon-theme', license: 'GPL-2.0-or-later', url: 'https://icon-theme.freedesktop.org/releases/', texts: [[join(docDir, 'hicolor-icon-theme/copyright'), 'copyright'], [join(xfceSrc, 'xfce4-panel-e801d6e2/COPYING'), 'GPL-2']] },
	// Thunar needs no source patch; its three thunarx plugins are linked into
	// the program and found by vibeOS's dlopen () for linked modules
	thunar: {
		name: 'Thunar (thunar, libthunarx-3, thunar-uca and the thunar-apr, thunar-sbr and thunar-wallpaper plugins)',
		version: 'git c5787ce8 (thunar-4.21.7)',
		license: 'GPL-2.0-or-later (Thunar), LGPL-2.0-or-later (libthunarx and the plugins, COPYING.LIB)',
		modified: ['no source patch; wasm/xfce/thunar-wasm/thunarx-module-dlfcn.c (new file: dlopen () of the plugins linked into the program)'],
		url: 'https://gitlab.xfce.org/xfce/thunar (tag thunar-4.21.7)',
		// the commit the build exports with git archive (the checkout may be ahead)
		commit: 'c5787ce863e51cd9baa17c9c4978619c3a7d6e81',
		texts: [[join(thunarSrc, 'thunar-c5787ce8/COPYING'), 'COPYING'], [join(thunarSrc, 'thunar-c5787ce8/COPYING.LIB'), 'COPYING.LIB']],
	},
	mousepad: {
		name: 'Mousepad (with the shortcuts plugin linked in)',
		version: 'git e9b6bebf (mousepad-0.7.0)',
		license: 'GPL-2.0-or-later',
		modified: ['wasm/xfce/patches/mousepad-e9b6bebf-quit-close-window-ref.patch (a use after free when a signal quits Mousepad, applied by wasm/xfce/mousepad-wasm/build-mousepad-wasm.sh)', 'wasm/xfce/mousepad-wasm/mousepad-dlfcn.c (new file: dlopen () of the plugin linked into the program)'],
		url: 'https://gitlab.xfce.org/apps/mousepad (tag mousepad-0.7.0)',
		// the commit the build exports with git archive (the checkout may be ahead)
		commit: 'e9b6bebf91bfcf20a5c3a4d23a476471c98ee456',
		texts: [[join(mousepadSrc, 'mousepad-e9b6bebf/COPYING'), 'COPYING']],
	},
	gtksourceview: { name: 'GtkSourceView (library, language files and style schemes in mousepad.data)', version: '4.8.4', license: 'LGPL-2.1-or-later', modified: ['wasm/xfce/patches/mousepad-gtksourceview-4.8.4-static.patch (static library, applied by wasm/xfce/mousepad-wasm/build-mousepad-wasm.sh)'], url: 'https://download.gnome.org/sources/gtksourceview/4.8/gtksourceview-4.8.4.tar.xz (sha256 7ec9d18fb283d1f84a3a3eff3b7a72b09a10c9c006597b3fbabbb5958420a87d)', texts: [[join(mousepadSrc, 'gtksourceview-4.8.4/COPYING'), 'COPYING']] },
	libxml2: { name: 'libxml2', version: '2.13.9', license: 'MIT', url: 'https://download.gnome.org/sources/libxml2/2.13/libxml2-2.13.9.tar.xz (sha256 a2c9ae7b770da34860050c309f903221c67830c86e4a7e760692b803df95143a)', texts: [[join(mousepadSrc, 'libxml2-2.13.9/Copyright'), 'Copyright']] },
	'xfce4-appfinder': {
		name: 'xfce4-appfinder (xfce4-appfinder and xfrun4)',
		version: 'git 1ce6be94 (xfce4-appfinder-4.21.1)',
		license: 'GPL-2.0-or-later',
		modified: ['no source patch'],
		url: 'https://gitlab.xfce.org/xfce/xfce4-appfinder (tag xfce4-appfinder-4.21.1)',
		// the commit the build exports with git archive (the checkout may be ahead)
		commit: '1ce6be94d8bc0abdd8fd565a55133a1be90496b8',
		texts: [[join(appfinderSrc, 'xfce4-appfinder-1ce6be94/COPYING'), 'COPYING']],
	},
	'xfce4-notifyd': {
		name: 'xfce4-notifyd (xfce4-notifyd, xfce4-notifyd-config and the notification themes)',
		version: 'git 9031cd94 (xfce4-notifyd-0.9.7)',
		license: 'GPL-2.0-or-later',
		modified: ['wasm/xfce/patches/xfce4-notifyd-9031cd94-broadway.patch (Broadway display path, sha256 769c9cc7dba196f4341e046256c128bb9a175370e1cee3625031cead9cd8820c)'],
		url: 'https://gitlab.xfce.org/apps/xfce4-notifyd (tag xfce4-notifyd-0.9.7)',
		// the commit the build exports with git archive (the checkout may be ahead)
		commit: '9031cd94e173424841b31201d158a766c20059a8',
		texts: [[join(notifydSrc, 'xfce4-notifyd-9031cd94/COPYING'), 'COPYING']],
	},
	libnotify: { name: 'libnotify (library and notify-send)', version: '0.8.9', license: 'LGPL-2.1-or-later', modified: ['wasm/xfce/notifyd-wasm/patches/libnotify-0.8.9-static-library.patch (static library, sha256 674ef4f6a0644168a429c4bb3b9c453c673e2105e933f5f416a10a5589cc9166)'], url: 'https://download.gnome.org/sources/libnotify/0.8/libnotify-0.8.9.tar.xz (sha256 c906bb084027ea512f94a60fbfc0cc8d4f17e4b4d525bed370d07a6d8714c923)', texts: [[join(notifydSrc, 'libnotify-0.8.9/COPYING'), 'COPYING']] },
	sqlite: { name: 'SQLite (the notification log)', version: '3.54.1', license: 'blessing (public domain)', url: 'https://www.sqlite.org/2026/sqlite-autoconf-3540100.tar.gz (sha256 926ef8d3eab93fbf6e06011901273eec076b25594a4e1cdadd50c987f4f6d64e)', texts: [], textNote: 'Public domain: the dedication is in the header of sqlite3.c, which the amalgamation tarball ships instead of a license file.' },
	'xfce4-terminal': {
		name: 'xfce4-terminal (with its color schemes)',
		version: 'git bcc92696 (xfce4-terminal-1.2.0)',
		license: 'GPL-2.0-or-later',
		modified: ['wasm/xfce/patches/xfce4-terminal-bcc92696-broadway.patch (Broadway build option, upstream commit b07d9546 backported)'],
		url: 'https://gitlab.xfce.org/apps/xfce4-terminal (tag xfce4-terminal-1.2.0)',
		// the commit the build exports with git archive (the checkout may be ahead)
		commit: 'bcc92696a1526b85875f03c21b265bd376bce00d',
		texts: [[join(terminalSrc, 'xfce4-terminal-bcc92696/COPYING'), 'COPYING']],
	},
	vte: {
		name: 'VTE (vte-2.91 for GTK 3)',
		version: '0.76.6',
		license: 'LGPL-3.0-or-later (some files GPL-3.0-or-later, CC-BY-4.0 or XTERM)',
		modified: ['wasm/xfce/patches/vte-0.76.6-wasm.patch (static library, W_EXITCODE, no hole punching, vfork () spawn, fdwalk () bound; applied by wasm/xfce/terminal-wasm/build-vte-terminal.sh)'],
		url: 'https://download.gnome.org/sources/vte/0.76/vte-0.76.6.tar.xz (sha256 9ac739ad73b63e109269088a6d27029b6d45700b0993977c1e00ed1bcb1a3d39)',
		note: 'xfce4-terminal.wasm links xfce4-terminal (GPL-2.0-or-later) and VTE statically; the module as a whole is therefore distributed under the GNU GPL version 3 or later, whose text is licenses/vte/COPYING.GPL3.',
		texts: [[join(terminalSrc, 'vte-0.76.6/COPYING.LGPL3'), 'COPYING.LGPL3'], [join(terminalSrc, 'vte-0.76.6/COPYING.GPL3'), 'COPYING.GPL3'], [join(terminalSrc, 'vte-0.76.6/COPYING.CC-BY-4-0'), 'COPYING.CC-BY-4-0'], [join(terminalSrc, 'vte-0.76.6/COPYING.XTERM'), 'COPYING.XTERM']],
	},
	'xfce4-whiskermenu-plugin': {
		name: 'Whisker Menu (xfce4-whiskermenu-plugin), linked into xfce4-panel',
		version: '2.10.1',
		license: 'GPL-2.0-or-later',
		modified: ['no source change; compiled by wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh with -Dxfce_panel_module_construct=whiskermenu_xfce_panel_module_construct'],
		url: 'https://archive.xfce.org/src/panel-plugins/xfce4-whiskermenu-plugin/2.10/xfce4-whiskermenu-plugin-2.10.1.tar.xz (sha256 8b5a777a5d9df1f1c39b109ba8b2d045cb2cc02c41a9a297aa00dcb2a4520530)',
		texts: [[join(panelPlugins, 'xfce4-whiskermenu-plugin-2.10.1/COPYING'), 'COPYING']],
	},
	'xfce4-docklike-plugin': {
		name: 'Docklike Taskbar (xfce4-docklike-plugin), linked into wrapper-2.0',
		version: '0.5.1',
		license: 'GPL-3.0-or-later',
		modified: ['no source change; compiled by wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh with -Dxfce_panel_module_construct=docklike_xfce_panel_module_construct, and wasm/xfce/xfce-panel-wasm/ftw.c (ftw (), which Emscripten\'s libc lacks)'],
		url: 'https://archive.xfce.org/src/panel-plugins/xfce4-docklike-plugin/0.5/xfce4-docklike-plugin-0.5.1.tar.xz (sha256 9d7b355c2be37fb0a73b77b4ed75f092d23c012a67b102c9f847c55ddc3095df)',
		note: 'wrapper-2.0.wasm links the xfce4-panel wrapper (GPL-2.0-or-later), libxfce4panel and Docklike (GPL-3.0-or-later) statically; the module as a whole is therefore distributed under the GNU GPL version 3 or later, whose text is licenses/xfce4-docklike-plugin/COPYING. No GPL-2.0-only code is linked into it.',
		texts: [[join(panelPlugins, 'xfce4-docklike-plugin-0.5.1/COPYING'), 'COPYING']],
	},
	lz4: { name: 'LZ4 library (used by VTE\'s scrollback)', version: '1.10.0', license: 'BSD-2-Clause', url: 'https://github.com/lz4/lz4/releases/download/v1.10.0/lz4-1.10.0.tar.gz (sha256 537512904744b35e232912055ccf8ec66d768639ff3abe5788d90d792ec5f48b)', texts: [[join(terminalSrc, 'lz4-1.10.0/lib/LICENSE'), 'LICENSE']] },
	busybox: {
		name: 'BusyBox (sh, the shell of xfce4-terminal, and its applets)',
		version: '1.37.0',
		license: 'GPL-2.0-only',
		modified: ['no source patch; wasm/xfce/terminal-wasm/busybox/busybox-1.37.0.config (configuration over allnoconfig) and the force-included wasm/xfce/session-wasm/proc/vibeos-vfork.h (vfork ())'],
		url: 'https://busybox.net/downloads/busybox-1.37.0.tar.bz2 (sha256 3311dff32e746499f4df0d5df04d7eb396382d7e108bb9250e7b519b837043a4)',
		texts: [[join(terminalSrc, 'busybox-1.37.0/LICENSE'), 'LICENSE']],
	},
	btop: {
		name: 'btop (terminal resource monitor)',
		version: '1.4.5',
		license: 'Apache-2.0 (btop), MIT (bundled fmt)',
		modified: ['wasm/xfce/btop-wasm/patches/btop-1.4.5-vibeos.patch (select Linux behavior without globally defining __linux__ for libc++; guard failed getifaddrs cleanup; availability-aware rendering; mountinfo optional fields and backed statvfs)', 'wasm/xfce/btop-wasm/vibeos-btop-loadavg.c (btop-only getloadavg from guest procfs)', 'wasm/xfce/btop-wasm/vibeos-btop-counters.hpp (guest counter scope)', 'wasm/xfce/btop-wasm/vibeos-btop-net.hpp (measured relay interfaces)'],
		url: 'https://github.com/aristocratos/btop/archive/refs/tags/v1.4.5.tar.gz (sha256 0ffe03d3e26a3e9bbfd5375adf34934137757994f297d6b699a46edd43c3fc02)',
		texts: [[join(root, '.parity/btop-wasm/source/LICENSE'), 'LICENSE'], [join(root, '.parity/btop-wasm/source/include/fmt/LICENSE.rst'), 'LICENSE.fmt']],
	},
	fastfetch: {
		name: 'fastfetch (the system information tool, a command of the shell)',
		version: '2.71.0',
		license: 'MIT',
		modified: ['wasm/xfce/fastfetch-wasm/patches/fastfetch-2.71.0-vibeos.patch (Emscripten builds the Linux sources, no getdents64 syscall, sendfile (), sysinfo () or utmp, the xfconf settings through libxfconf-0, the WebGL renderer as the GPU, vkfs as the disk, no line wrap by default, the vibeOS logo; applied by wasm/xfce/fastfetch-wasm/build-fastfetch-wasm.sh)'],
		url: 'https://github.com/fastfetch-cli/fastfetch/archive/refs/tags/2.71.0.tar.gz (sha256 e71d93de41e8e4b2554c36d2ae51758112a21ecf3a8c98605a2c689251e62987)',
		texts: [[join(root, '.parity/fastfetch-wasm/src/fastfetch-2.71.0/LICENSE'), 'LICENSE'], [join(root, '.parity/fastfetch-wasm/rootfs/usr/share/licenses/fastfetch/LICENSE.yyjson'), 'LICENSE.yyjson']],
	},
};
const gtkStack = ['gtk', 'glib', 'pango', 'atk', 'gdk-pixbuf', 'cairo', 'pixman', 'harfbuzz', 'fribidi', 'freetype', 'fontconfig', 'expat', 'libepoxy', 'libpng', 'libffi', 'pcre2', 'zlib', 'zlib-js', 'dejavu', 'emscripten', 'musl', 'llvm'];
// GPL-2.0 modules (xfce4-panel, xfce4-session, xfconfd) link FreeType through
// Pango and cairo; the FTL is not GPL-2 compatible, so those runtimes take
// FreeType's GPL-2.0-or-later option and ship its GPLv2.TXT
const freetypeGpl = {
	freetype: {
		license: 'GPL-2.0-or-later (chosen from FTL OR GPL-2.0-or-later, because GPL-2.0 modules link it)',
		texts: [...componentTable.freetype.texts, [join(fontChain, 'freetype/freetype-2.13.3/docs/GPLv2.TXT'), 'GPLv2.TXT']],
	},
};
const broadwayFiles = [
	['broadway-socket.js', 'vibeOS WebSocket replacement for broadway.js'],
	['broadway-split.js', 'vibeOS page host for broadwayd.wasm and the client workers'],
	['broadway.js', 'GTK 3.24.53 Broadway renderer (session uses the damage rectangle patch)'],
	['rawinflate.min.js', 'upstream zlib.js inflate shipped with GTK Broadway, unmodified'],
	['broadwayd.js', 'Emscripten loader for broadwayd.wasm'],
	['broadwayd.wasm', 'upstream broadwayd (DAEMON role)'],
];
// proc-kernel.mjs imports these two since 7edf668; the standalone pages that
// stage proc-kernel.mjs without them fail to load the page module
const kernelModules = [
	['kernel-tty.mjs', 'vibeOS ptys (N_TTY line discipline) and pipes of the process kernel'],
	['kernel-fs.mjs', 'vibeOS shared file system of the kernel (/home and /tmp of every process, in memory on this page)'],
];
const busFiles = [
	['dbus-wasm-host.mjs', 'vibeOS host for the D-Bus modules (bus router, processes, IDBFS)'],
	['gdbus-wasm-bus.mjs', 'Emscripten loader for gdbus-wasm-bus.wasm'],
	['gdbus-wasm-bus.wasm', 'GLib GDBusDaemon as the session bus (wasm:bus=session)'],
	['xfconfd.mjs', 'Emscripten loader for xfconfd.wasm'],
	['xfconfd.wasm', 'upstream xfconfd'],
	['xfconf-query.mjs', 'Emscripten loader for xfconf-query.wasm'],
	['xfconf-query.wasm', 'upstream xfconf-query, one instance per command'],
];
const demoClientFiles = [
	['gtk-client-worker.js', 'vibeOS worker host, one GTK application per worker'],
	['gtk-client.js', 'Emscripten loader for gtk-client.wasm'],
	['gtk-client.wasm', 'upstream GTK 3 application module (CLIENT role, demo program)'],
	['gtk-client.data', 'fontconfig configuration and DejaVu Sans fonts'],
];
// the whole build chain of each runtime, in order: the xfce-demo toolchain and
// GLib stack ($XFCE_DEMO), then the vibeOS scripts, patches and glue sources
const demoChain = [
	'tooling/install-emscripten.sh',
	'tooling/fetch-upstream.sh',
	'tooling/build-native-deps.sh',
	'tooling/emscripten.cross',
	'patches/glib-wasm-gcompletion.patch',
	'patches/glib-wasm-no-res-query.patch',
	'patches/glib-wasm-pthread-getaffinity-link.patch',
	'patches/glib-wasm-pthread-getname-link.patch',
	'patches/glib-wasm-resolver-records.patch',
	'patches/glib-wasm-size-type.patch',
].map((path) => join(demo, path));
const broadwayScripts = [
	...demoChain,
	'wasm/xfce/build-fontconfig-wasm.sh',
	'wasm/xfce/fontconfig-2.17.1-mkdir-race.patch',
	'wasm/xfce/build-harfbuzz-wasm.sh',
	'wasm/xfce/build-fribidi-pango.sh',
	'wasm/xfce/probe-atk-deps.sh',
	'wasm/xfce/probe-epoxy-deps.sh',
	buildGtk,
	buildBroadway,
	'wasm/xfce/broadway-wasm/patch-broadway-wasm.py',
	'wasm/xfce/broadway-wasm/gdkdnd-local.inc.c',
	'wasm/xfce/patches/gtk-3.24.53-broadway-damage.patch',
	'wasm/xfce/broadway-wasm/gdkselection-local.inc.c',
	'wasm/xfce/broadway-wasm/broadway-cursor.inc.c',
	'wasm/xfce/broadway-wasm/broadway-cursor.js',
	'wasm/xfce/broadway-wasm/broadway-wasm-host.c',
	'wasm/xfce/broadway-wasm/gtk-broadway-demo.c',
];
const sessionScripts = [buildSession, 'wasm/xfce/patches/xfce4-session-f6e8535b-broadway.patch', 'wasm/xfce/session-wasm/patches/glib-2.86.0-gspawn-wasm.patch', 'wasm/xfce/session-wasm/patches/libICE-1.1.2-wasm.patch', 'wasm/xfce/session-wasm/patches/xtrans-1.6.0-wasm.patch', 'wasm/xfce/session-wasm/xtrans/Xtranswasm.c', 'wasm/xfce/session-wasm/proc/vibeos-proc.c', 'wasm/xfce/session-wasm/proc/vibeos-proc-poll.c', 'wasm/xfce/session-wasm/tests/xsmp-client.c'];
const xfceScripts = [...broadwayScripts, buildDeps, 'wasm/xfce/patches/libxfce4ui-4.21.9-broadway.patch', 'wasm/xfce/patches/libxfce4windowing-4.20.7-broadway.patch', buildDbus, 'wasm/xfce/dbus-wasm/patch-glib-dbus-wasm.py', 'wasm/xfce/dbus-wasm/gdbus-wasm-transport.c', 'wasm/xfce/dbus-wasm/gdbus-wasm-bus.c'];
// GLib as patched for the D-Bus transport (all XFCE runtimes) and for spawn
const glibDbus = { glib: { modified: [...componentTable.glib.modified, 'wasm/xfce/dbus-wasm/patch-glib-dbus-wasm.py (D-Bus wasm transport)'] } };
const glibSession = { glib: { modified: [...glibDbus.glib.modified, 'wasm/xfce/session-wasm/patches/glib-2.86.0-gspawn-wasm.patch (process spawn)'] } };
// the XFCE applications built after the shared GTK keymap and libffi fixes:
// their chain also names those patches, the libffi build and the vibeOS user
// database (vibeos-user.c) every one of them links
const appScripts = [...xfceScripts, ...sessionScripts, buildLibffi, 'wasm/xfce/patches/libffi-3.8.1-wasm-fpcast-emu.patch', 'wasm/xfce/patches/gtk-3.24.53-broadway-keymap-consumed-modifiers.patch', 'wasm/xfce/patches/gtk-3.24.53-accel-map-save-one-write.patch', 'wasm/xfce/session-wasm/proc/vibeos-user.c'];
const appBuild = [buildGtk, buildLibffi, buildBroadway, buildDeps, buildDbus, buildSession];
const selfDlsym = ['wasm/xfce/self-dlsym/self-dlfcn.c', 'wasm/xfce/self-dlsym/gen-self-symbols.py'];
// the main window of a single-application runtime fills the frame (?fill=1)
const gtkFrame = 'wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c';
const programFiles = (name, role, data) => [
	[`${name}.js`, `Emscripten loader for ${name}.wasm`],
	[`${name}.wasm`, role],
	[`${name}.data`, data],
];

// one entry per deployed runtime. Adding a runtime is one more entry here (and
// an app spec in src/dom/nativeGtk.ts); tooling/check-build.mjs verifies every
// directory under public/native/ from its manifest.
//
// retired: true marks the per-application runtimes of xfce4-panel,
// xfce4-session, xfdesktop, xfce4-settings, Thunar, Mousepad, xfce4-terminal,
// xfce4-appfinder and xfce4-notifyd. They are not staged any more: their
// programs run as processes of the one shared session runtime (the last
// entry), which vibeOS starts once (src/dom/nativeSession.ts,
// docs/VIBEOS_NATIVE_SESSION.md). Their entries stay because the session's
// notices, components and build chain are made from them, and their builds
// stay because the session build relinks their objects and unions their root
// file systems. The GTK demo runtime (/native/broadway/) and the combined
// desktop (/native/xfce-desktop/) had no part in the session and are gone
// from the table. A staged copy left in public/native/ is removed as stale.
const runtimes = [
	{
		id: 'xfce-panel',
		retired: true,
		runtime: 'xfce-panel',
		entry: 'index.html',
		label: 'native xfce4-panel runtime',
		app: 'Xfce Panel (native)',
		www: '.parity/xfce-panel-wasm/www',
		docs: 'docs/XFCE_PANEL_WASM.md',
		build: [buildGtk, buildBroadway, buildDeps, buildDbus, buildSession, buildPanel],
		// the panel links libxfce4session-client from the session build
		scripts: [...xfceScripts, ...sessionScripts, buildPanel, 'wasm/xfce/patches/xfce4-panel-e801d6e2-broadway.patch', 'wasm/xfce/patches/xfce4-panel-e801d6e2-external-plugins.patch', 'wasm/xfce/xfce-panel-wasm/ftw.c', 'wasm/xfce/xfce-panel-wasm/xfce4-popup-applicationsmenu.c', 'wasm/xfce/self-dlsym/self-dlfcn.c', 'wasm/xfce/self-dlsym/gen-self-symbols.py'],
		overrides: {
			...freetypeGpl,
			...glibSession,
			libxfce4ui: {
				name: 'libxfce4ui and xfce4-about',
				license: 'LGPL-2.0-or-later (library), GPL-2.0-or-later (xfce4-about)',
				texts: [...componentTable.libxfce4ui.texts, [join(xfceSrc, 'xfce4-panel-e801d6e2/COPYING'), 'GPL-2']],
			},
		},
		components: [...gtkStack, 'libxfce4util', 'xfconf', 'libxfce4ui', 'garcon', 'libxfce4windowing', 'xfce4-panel', 'xfce4-whiskermenu-plugin', 'xfce4-docklike-plugin', 'xfce4-session', 'libice', 'libsm', 'xtrans', 'tango', 'hicolor'],
		modules: ['broadwayd.wasm', 'xfce4-panel.wasm', 'gdbus-wasm-bus.wasm', 'xfconfd.wasm', 'xfconf-query.wasm', 'xfce4-about.wasm', 'xfce4-session-logout.wasm', 'gtk-client.wasm'],
		files: [
			['index.html', 'page: broadwayd, the D-Bus bus and xfconfd on the page, every process in its own worker'],
			['xfce-panel-page.js', 'vibeOS page script: starts the bus, xfconfd, the process kernel with xfce4-panel, and the demo window'],
			['xfce4-panel-default.xml', 'upstream xfce4-panel migrate/default.xml, the system xfce4-panel channel'],
			['proc-kernel.mjs', 'vibeOS process runtime, page side (spawn, wait, signals, D-Bus routing)'],
			...kernelModules,
			['kernel-proc.mjs', 'vibeOS /proc and /sys of the process kernel (processes, uptime, memory, processors, the display)'],
			['proc-worker.js', 'vibeOS process runtime, one worker per process'],
			...broadwayFiles,
			...busFiles,
			['xfce4-panel.js', 'Emscripten loader for xfce4-panel.wasm'],
			['xfce4-panel.wasm', 'upstream xfce4-panel with its 11 internal plugins and Whisker Menu linked in'],
			['xfce4-panel.data', 'fonts, plugin and application .desktop files, garcon menu, Tango and hicolor icons, GSettings schemas'],
			['xfce4-about.js', 'Emscripten loader for xfce4-about.wasm'],
			['xfce4-about.wasm', 'upstream xfce4-about (libxfce4ui), launched from the panel'],
			['xfce4-about.data', 'root file system of xfce4-about'],
			['xfce4-session-logout.js', 'Emscripten loader for xfce4-session-logout.wasm'],
			['xfce4-session-logout.wasm', 'upstream xfce4-session-logout, launched from the panel'],
			['xfce4-session-logout.data', 'root file system of xfce4-session-logout'],
			...demoClientFiles,
		],
		ignore: ['COPYING.gtk'],
		about: [
			'The files in this directory run upstream xfce4-panel, the programs it',
			'launches (xfce4-about, xfce4-session-logout), xfconfd and GLib\'s GDBusDaemon',
			'on the upstream GTK 3.24.53 Broadway backend compiled to WebAssembly (wasm32,',
			'Emscripten). The .wasm modules statically link the libraries below; the',
			'.data packages hold fonts, .desktop files, the garcon menu, Tango and',
			'hicolor icons and GTK\'s GSettings schemas.',
		],
		vibeos: 'index.html, xfce-panel-page.js, proc-kernel.mjs, kernel-tty.mjs, kernel-fs.mjs, kernel-proc.mjs, proc-worker.js, broadway-socket.js, broadway-split.js, gtk-client-worker.js, dbus-wasm-host.mjs, and the Broadway, D-Bus transport, process runtime (vibeos-proc.c) and self-dlsym host code linked into the modules',
	},
	{
		id: 'xfce-session',
		retired: true,
		runtime: 'xfce-session',
		entry: 'session.html',
		label: 'native xfce4-session runtime',
		app: 'Xfce Session (native)',
		www: '.parity/xfce-session-wasm/www',
		docs: 'docs/XFCE_SESSION_WASM.md',
		build: [buildGtk, buildBroadway, buildDeps, buildDbus, buildSession],
		scripts: [...xfceScripts, ...sessionScripts],
		overrides: { ...freetypeGpl, ...glibSession },
		components: [...gtkStack, 'libxfce4util', 'xfconf', 'libxfce4ui', 'libxfce4windowing', 'xfce4-session', 'libice', 'libsm', 'xtrans', 'iceauth', 'tango', 'hicolor'],
		modules: ['broadwayd.wasm', 'xfce4-session.wasm', 'xfce4-session-logout.wasm', 'gdbus-wasm-bus.wasm', 'xfconfd.wasm', 'xfconf-query.wasm', 'iceauth.wasm', 'xsmp-client.wasm'],
		files: [
			['session.html', 'page: broadwayd, the D-Bus bus and xfconfd on the page, every process in its own worker'],
			['session-page.mjs', 'vibeOS page script: starts the bus, xfconfd and xfce4-session'],
			['proc-kernel.mjs', 'vibeOS process runtime, page side (spawn, wait, signals, ICE and D-Bus routing)'],
			...kernelModules,
			['proc-worker.js', 'vibeOS process runtime, one worker per process'],
			['xfce4-session.xml', 'upstream xfce4-session settings/xfce4-session.xml, the system channel'],
			['vibeos-session.xml', 'vibeOS layer of the xfce4-session channel (FailsafeSessionName)'],
			...broadwayFiles,
			...busFiles,
			['xfce4-session.js', 'Emscripten loader for xfce4-session.wasm'],
			['xfce4-session.wasm', 'upstream xfce4-session (session manager)'],
			['xfce4-session.data', 'root file system: fontconfig, DejaVu Sans, Tango and hicolor icons, GTK settings'],
			['xfce4-session-logout.js', 'Emscripten loader for xfce4-session-logout.wasm'],
			['xfce4-session-logout.wasm', 'upstream xfce4-session-logout'],
			['xfce4-session-logout.data', 'root file system of xfce4-session-logout (same content as xfce4-session.data)'],
			['iceauth.js', 'Emscripten loader for iceauth.wasm'],
			['iceauth.wasm', 'X.Org iceauth, run by xfce4-session as a child process'],
			['xsmp-client.js', 'Emscripten loader for xsmp-client.wasm'],
			['xsmp-client.wasm', 'the minimal session\'s XSMP client (plain libSM program)'],
		],
		ignore: ['COPYING.gtk', 'xsmp.html', 'xsmp-manager.js', 'xsmp-manager.wasm'],
		about: [
			'The files in this directory run upstream xfce4-session, xfce4-session-logout,',
			'xfconfd and GLib\'s GDBusDaemon on the upstream GTK 3.24.53 Broadway backend',
			'compiled to WebAssembly (wasm32, Emscripten), with the X.Org ICE and SM',
			'libraries for XSMP. The .wasm modules statically link the libraries below;',
			'the .data packages hold fonts, Tango icons and GTK settings.',
		],
		vibeos: 'session.html, session-page.mjs, proc-kernel.mjs, kernel-tty.mjs, kernel-fs.mjs, proc-worker.js, vibeos-session.xml, broadway-socket.js, broadway-split.js, dbus-wasm-host.mjs, the Xtranswasm.c transport, the process runtime (vibeos-proc.c) and the Broadway and D-Bus host code linked into the modules',
	},
	// upstream xfdesktop (backdrop and file icons) with the bus and xfconfd on
	// the page and xfdesktop as a process of the process kernel; the worker
	// hosts of the earlier layout are staged when a build still has them
	{
		id: 'xfdesktop',
		retired: true,
		runtime: 'xfdesktop',
		entry: 'index.html',
		label: 'native xfdesktop runtime',
		app: 'xfdesktop (native)',
		www: '.parity/xfdesktop-wasm/www',
		docs: 'docs/XFDESKTOP_WASM.md',
		build: [buildGtk, buildBroadway, buildDeps, buildDbus, buildSession, buildXfdesktop],
		scripts: [...xfceScripts, ...sessionScripts, buildXfdesktop, 'wasm/xfce/patches/xfdesktop-37729c47-broadway.patch', 'wasm/xfce/patches/xfdesktop-37729c47-desktop-folder-error.patch', 'wasm/xfce/patches/xfdesktop-37729c47-accel-map-save.patch', 'wasm/xfce/patches/xfdesktop-37729c47-settings-broadway-window.patch', 'wasm/xfce/self-dlsym/self-dlfcn.c', 'wasm/xfce/self-dlsym/gen-self-symbols.py'],
		overrides: { ...freetypeGpl, ...glibSession },
		components: [...gtkStack, 'libxfce4util', 'xfconf', 'libxfce4ui', 'garcon', 'libxfce4windowing', 'xfce4-session', 'libice', 'libsm', 'xtrans', 'libyaml', 'xfdesktop', 'xfdesktop-backdrops', 'tango', 'hicolor', 'shared-mime-info'],
		modules: ['broadwayd.wasm', 'xfdesktop.wasm', 'gdbus-wasm-bus.wasm', 'xfconfd.wasm', 'xfconf-query.wasm'],
		files: [
			['index.html', 'page: broadwayd, the D-Bus bus and xfconfd on the page, xfdesktop as a kernel process'],
			['xfdesktop-page.js', 'vibeOS page script: starts the bus, xfconfd (IndexedDB store), xfdesktop and a demo window'],
			['xfce4-desktop.xml', 'vibeOS system xfce4-desktop channel (backdrop image and icon style)'],
			...broadwayFiles,
			...busFiles,
			['xfdesktop.js', 'Emscripten loader for xfdesktop.wasm'],
			['xfdesktop.wasm', 'upstream xfdesktop (CLIENT role)'],
			['xfdesktop.data', 'fonts, xfdesktop data, the two backdrops, garcon menu, Tango and hicolor icons, shared-mime-info, GSettings schemas'],
		],
		optional: [
			['xfce-client-worker.js', 'vibeOS worker host for XFCE programs (Broadway streams and D-Bus connections)'],
			...demoClientFiles,
			['proc-kernel.mjs', 'vibeOS process runtime, page side'],
			...kernelModules,
			['proc-worker.js', 'vibeOS process runtime, one worker per process'],
		],
		ignore: ['COPYING.gtk', 'COPYING.xfdesktop'],
		about: [
			'The files in this directory run upstream xfdesktop 4.21.1 (backdrop and file',
			'icon view), xfconfd and GLib\'s GDBusDaemon on the upstream GTK 3.24.53',
			'Broadway backend compiled to WebAssembly (wasm32, Emscripten). The .wasm',
			'modules statically link the libraries below; xfdesktop.data holds fonts,',
			'the two upstream raster backdrops, icons and the MIME database.',
		],
		vibeos: 'index.html, xfdesktop-page.js, xfce4-desktop.xml, proc-kernel.mjs, kernel-tty.mjs, kernel-fs.mjs, proc-worker.js, the process runtime (vibeos-proc.c), broadway-socket.js, broadway-split.js, dbus-wasm-host.mjs and the Broadway, D-Bus and self-dlsym host code linked into the modules',
	},
	// upstream xfce4-settings: the settings manager as a kernel process, which
	// starts the dialogs as its child processes, with xfconfd's xsettings channel
	{
		id: 'xfce-settings',
		retired: true,
		runtime: 'xfce-settings',
		entry: 'index.html',
		label: 'native xfce4-settings runtime',
		app: 'Xfce Settings (native)',
		www: '.parity/xfce-settings-wasm/www',
		docs: 'docs/XFCE_SETTINGS_WASM.md',
		build: [buildGtk, buildBroadway, buildDeps, buildDbus, buildSession, buildSettings],
		scripts: [...xfceScripts, ...sessionScripts, buildSettings, 'wasm/xfce/patches/xfce4-settings-aacc6077-broadway.patch', 'wasm/xfce/xfce-settings-wasm/gtk-module-dlfcn.c', 'wasm/xfce/self-dlsym/self-dlfcn.c', 'wasm/xfce/self-dlsym/gen-self-symbols.py', gtkFrame],
		overrides: { ...freetypeGpl, ...glibSession },
		components: [...gtkStack, 'libxfce4util', 'xfconf', 'libxfce4ui', 'garcon', 'libice', 'libsm', 'xtrans', 'xfce4-settings', 'gnome-themes-extra', 'gnome-accessibility-themes', 'tango', 'hicolor'],
		modules: ['broadwayd.wasm', 'xfce4-settings-manager.wasm', 'xfce4-appearance-settings.wasm', 'xfce4-settings-editor.wasm', 'xfce4-mime-settings.wasm', 'gdbus-wasm-bus.wasm', 'xfconfd.wasm', 'xfconf-query.wasm'],
		files: [
			['index.html', 'page: broadwayd, the D-Bus bus and xfconfd on the page, each settings program a kernel process'],
			['xfce-settings-page.js', 'vibeOS page script: starts the bus, xfconfd (IndexedDB store) and the settings manager (or the programs chosen by ?apps=)'],
			['xsettings-default.xml', 'upstream xfce4-settings xfsettingsd/xsettings.xml, the system xsettings channel'],
			...broadwayFiles,
			...busFiles,
			...['xfce4-settings-manager', 'xfce4-appearance-settings', 'xfce4-settings-editor', 'xfce4-mime-settings'].flatMap((name) => [
				[`${name}.js`, `Emscripten loader for ${name}.wasm`],
				[`${name}.wasm`, `upstream ${name} (CLIENT role), with the xfsettingsd GTK settings module linked in`],
				[`${name}.data`, 'fonts, GTK and icon themes (Adwaita, HighContrast, Tango), settings .desktop files, GSettings schemas'],
			]),
		],
		optional: [
			['xfce-client-worker.js', 'vibeOS worker host for XFCE programs (Broadway streams and D-Bus connections)'],
			['proc-kernel.mjs', 'vibeOS process runtime, page side'],
			['proc-worker.js', 'vibeOS process runtime, one worker per process'],
			['xfce4-mime-helper.js', 'Emscripten loader for xfce4-mime-helper.wasm'],
			['xfce4-mime-helper.wasm', 'upstream xfce4-mime-helper, started by xfce4-mime-settings'],
			['xfce4-mime-helper.data', 'root file system of xfce4-mime-helper'],
		],
		ignore: ['COPYING.gtk', 'COPYING.xfce4-settings'],
		about: [
			'The files in this directory run upstream xfce4-settings 4.21.3',
			'(xfce4-settings-manager, xfce4-appearance-settings, xfce4-settings-editor,',
			'xfce4-mime-settings and the xfsettingsd GTK settings module), xfconfd and',
			'GLib\'s GDBusDaemon on the upstream GTK 3.24.53 Broadway backend compiled to',
			'WebAssembly (wasm32, Emscripten). The .wasm modules statically link the',
			'libraries below; the .data packages hold fonts, GTK and icon themes.',
		],
		vibeos: 'index.html, xfce-settings-page.js, proc-kernel.mjs, proc-worker.js, the process runtime (vibeos-proc.c), broadway-socket.js, broadway-split.js, dbus-wasm-host.mjs, gtk-module-dlfcn.c, vibeos-gtk-frame.c and the Broadway, D-Bus and self-dlsym host code linked into the modules',
	},
	// upstream Thunar in its own worker (no process kernel), the bus and
	// xfconfd on the page; the file system is the module's own
	{
		id: 'thunar',
		retired: true,
		runtime: 'thunar',
		entry: 'index.html',
		label: 'native Thunar runtime',
		app: 'Thunar (native)',
		www: '.parity/thunar-wasm/www',
		docs: 'docs/THUNAR_WASM.md',
		build: [...appBuild, buildThunar],
		scripts: [...appScripts, buildThunar, 'wasm/xfce/thunar-wasm/thunarx-module-dlfcn.c', ...selfDlsym, gtkFrame],
		overrides: { ...freetypeGpl, ...glibDbus, 'shared-mime-info': { name: 'shared-mime-info database (in thunar.data)' } },
		components: [...gtkStack, 'libxfce4util', 'xfconf', 'libxfce4ui', 'libice', 'libsm', 'xtrans', 'thunar', 'tango', 'hicolor', 'shared-mime-info'],
		modules: ['broadwayd.wasm', 'thunar.wasm', 'gdbus-wasm-bus.wasm', 'xfconfd.wasm', 'xfconf-query.wasm'],
		files: [
			['index.html', 'page: broadwayd, the D-Bus bus and xfconfd on the page, Thunar in its own worker'],
			['thunar-page.js', 'vibeOS page script: starts the bus, xfconfd (IndexedDB store) and Thunar on /home/xfce (or ?path=)'],
			['thunar-client-worker.js', 'vibeOS worker host for Thunar (Broadway streams, D-Bus connections, the XDG user directories, file system requests)'],
			...broadwayFiles,
			...busFiles,
			...programFiles('thunar', 'upstream Thunar 4.21.7 (CLIENT role) with thunar-apr, thunar-sbr and thunar-wallpaper linked in', 'fonts, Tango and hicolor icons, shared-mime-info, GSettings schemas, Thunar .desktop files, uca.xml, the plugin descriptors and the home directory'),
		],
		ignore: ['COPYING.gtk', 'COPYING.thunar', 'COPYING.LIB.thunarx', 'LICENSE.libffi'],
		about: [
			'The files in this directory run upstream Thunar 4.21.7 with its thunar-apr,',
			'thunar-sbr and thunar-wallpaper plugins, xfconfd and GLib\'s GDBusDaemon on',
			'the upstream GTK 3.24.53 Broadway backend compiled to WebAssembly (wasm32,',
			'Emscripten). The .wasm modules statically link the libraries below;',
			'thunar.data holds fonts, Tango and hicolor icons, the MIME database and the',
			'home directory Thunar shows.',
		],
		vibeos: 'index.html, thunar-page.js, thunar-client-worker.js, thunarx-module-dlfcn.c, broadway-socket.js, broadway-split.js, dbus-wasm-host.mjs, vibeos-user.c, vibeos-gtk-frame.c and the Broadway, D-Bus and self-dlsym host code linked into the modules',
	},
	// upstream Mousepad in its own worker with /home/xfce on IDBFS; settings
	// are GSettings through the keyfile backend, so there is no xfconfd
	{
		id: 'mousepad',
		retired: true,
		runtime: 'mousepad',
		entry: 'index.html',
		label: 'native Mousepad runtime',
		app: 'Mousepad (native)',
		www: '.parity/mousepad-wasm/www',
		docs: 'docs/MOUSEPAD_WASM.md',
		build: [...appBuild, buildMousepad],
		scripts: [...appScripts, buildMousepad, 'wasm/xfce/patches/mousepad-gtksourceview-4.8.4-static.patch', 'wasm/xfce/patches/mousepad-e9b6bebf-quit-close-window-ref.patch', 'wasm/xfce/mousepad-wasm/mousepad-dlfcn.c', 'wasm/xfce/mousepad-wasm/samples/hello.c', 'wasm/xfce/mousepad-wasm/samples/hello.py', ...selfDlsym, gtkFrame],
		overrides: { ...freetypeGpl, ...glibDbus, 'shared-mime-info': { name: 'shared-mime-info database (in mousepad.data)' } },
		components: [...gtkStack, 'libxfce4util', 'xfconf', 'libxfce4ui', 'libice', 'libsm', 'xtrans', 'libxml2', 'gtksourceview', 'mousepad', 'tango', 'hicolor', 'shared-mime-info'],
		modules: ['broadwayd.wasm', 'mousepad.wasm', 'gdbus-wasm-bus.wasm'],
		files: [
			['index.html', 'page: broadwayd and the D-Bus bus on the page, Mousepad in its own worker'],
			['mousepad-page.js', 'vibeOS page script: starts the bus and Mousepad on ?files= (default ~/Documents/hello.c)'],
			['mousepad-worker.js', 'vibeOS worker host for Mousepad (Broadway streams, D-Bus, /home/xfce on IDBFS from /etc/skel)'],
			...broadwayFiles,
			...busFiles.filter(([name]) => /^(dbus-wasm-host|gdbus-wasm-bus)\./.test(name)),
			...programFiles('mousepad', 'upstream Mousepad 0.7.0 (CLIENT role) with GtkSourceView 4 and the shortcuts plugin linked in', 'fonts, GtkSourceView language files and style schemes, GSettings schemas, Tango and hicolor icons, shared-mime-info, the /etc/skel documents'),
		],
		ignore: ['COPYING.gtk', 'COPYING.gtksourceview', 'COPYING.libxml2', 'COPYING.mousepad'],
		about: [
			'The files in this directory run upstream Mousepad 0.7.0 with GtkSourceView',
			'4.8.4 and GLib\'s GDBusDaemon on the upstream GTK 3.24.53 Broadway backend',
			'compiled to WebAssembly (wasm32, Emscripten). The .wasm modules statically',
			'link the libraries below; mousepad.data holds fonts, GtkSourceView\'s',
			'language files and style schemes, icons and the MIME database.',
		],
		vibeos: 'index.html, mousepad-page.js, mousepad-worker.js, mousepad-dlfcn.c, the sample documents, broadway-socket.js, broadway-split.js, dbus-wasm-host.mjs, vibeos-user.c, vibeos-gtk-frame.c and the Broadway, D-Bus and self-dlsym host code linked into the modules',
	},
	// upstream xfce4-appfinder as a kernel process; what it launches is
	// another process (the GTK demo program has an entry)
	{
		id: 'appfinder',
		retired: true,
		runtime: 'appfinder',
		entry: 'index.html',
		label: 'native xfce4-appfinder runtime',
		app: 'Application Finder (native)',
		www: '.parity/appfinder-wasm/www',
		docs: 'docs/XFCE_APPFINDER_WASM.md',
		build: [...appBuild, buildAppfinder],
		scripts: [...appScripts, buildAppfinder, 'wasm/xfce/broadway-wasm/gtk-broadway-demo.c', ...selfDlsym, gtkFrame],
		overrides: { ...freetypeGpl, ...glibSession },
		components: [...gtkStack, 'libxfce4util', 'xfconf', 'libxfce4ui', 'garcon', 'libice', 'libsm', 'xtrans', 'xfce4-appfinder', 'tango', 'hicolor'],
		modules: ['broadwayd.wasm', 'xfce4-appfinder.wasm', 'gdbus-wasm-bus.wasm', 'xfconfd.wasm', 'xfconf-query.wasm', 'gtk-client.wasm'],
		files: [
			['index.html', 'page: broadwayd, the D-Bus bus and xfconfd on the page, every process in its own worker'],
			['appfinder-page.mjs', 'vibeOS page script: starts the bus, xfconfd (IndexedDB store), the process kernel and xfce4-appfinder'],
			['proc-kernel.mjs', 'vibeOS process runtime, page side (spawn, wait, signals, D-Bus routing, shared home files)'],
			['proc-worker.js', 'vibeOS process runtime, one worker per process'],
			...broadwayFiles,
			...busFiles,
			...programFiles('xfce4-appfinder', 'upstream xfce4-appfinder 4.21.1 (CLIENT role), also run as xfrun4', 'fonts, Tango and appfinder icons, garcon menu and directory files, the .desktop entries, GSettings schemas, /etc/passwd'),
			...programFiles('gtk-client', 'the GTK demo program (gtk-broadway-demo.c) as a process, the "GTK demo window" entry', 'root file system of the GTK demo program'),
		],
		ignore: ['COPYING.gtk', 'COPYING.xfce4-appfinder'],
		about: [
			'The files in this directory run upstream xfce4-appfinder 4.21.1, xfconfd and',
			'GLib\'s GDBusDaemon on the upstream GTK 3.24.53 Broadway backend compiled to',
			'WebAssembly (wasm32, Emscripten), each program a process of the vibeOS',
			'process kernel. The .wasm modules statically link the libraries below; the',
			'.data packages hold fonts, icons, the garcon menu and .desktop files.',
		],
		vibeos: 'index.html, appfinder-page.mjs, proc-kernel.mjs, proc-worker.js, gtk-broadway-demo.c, the process runtime (vibeos-proc.c, vibeos-user.c), vibeos-gtk-frame.c, broadway-socket.js, broadway-split.js, dbus-wasm-host.mjs and the Broadway, D-Bus and self-dlsym host code linked into the modules',
	},
	// upstream xfce4-notifyd as org.freedesktop.Notifications on the page's
	// bus, its settings dialog and libnotify's notify-send as processes;
	// notify-watch is the page's GDBus watcher of the daemon's signals
	{
		id: 'notifyd',
		retired: true,
		runtime: 'notifyd',
		entry: 'index.html',
		label: 'native xfce4-notifyd runtime',
		app: 'Notifications (native)',
		www: '.parity/notifyd-wasm/www',
		docs: 'docs/XFCE_NOTIFYD_WASM.md',
		build: [...appBuild, buildNotifyd],
		scripts: [...appScripts, buildNotifyd, 'wasm/xfce/patches/xfce4-notifyd-9031cd94-broadway.patch', 'wasm/xfce/notifyd-wasm/patches/libnotify-0.8.9-static-library.patch', 'wasm/xfce/notifyd-wasm/notify-watch.c', ...selfDlsym],
		overrides: { ...freetypeGpl, ...glibSession },
		components: [...gtkStack, 'libxfce4util', 'xfconf', 'libxfce4ui', 'libice', 'libsm', 'xtrans', 'libnotify', 'sqlite', 'xfce4-notifyd', 'tango', 'hicolor'],
		modules: ['broadwayd.wasm', 'xfce4-notifyd.wasm', 'xfce4-notifyd-config.wasm', 'notify-send.wasm', 'notify-watch.wasm', 'gdbus-wasm-bus.wasm', 'xfconfd.wasm', 'xfconf-query.wasm'],
		files: [
			['index.html', 'page: broadwayd, the D-Bus bus and xfconfd on the page, every process in its own worker'],
			['notifyd-page.mjs', 'vibeOS page script: starts the bus, xfconfd (IndexedDB store), the process kernel, notify-watch and xfce4-notifyd'],
			['proc-kernel.mjs', 'vibeOS process runtime, page side (spawn, wait, signals, D-Bus routing)'],
			['proc-worker.js', 'vibeOS process runtime, one worker per process'],
			...broadwayFiles,
			...busFiles,
			...programFiles('xfce4-notifyd', 'upstream xfce4-notifyd 0.9.7, the org.freedesktop.Notifications daemon (CLIENT role)', 'fonts, Tango icons, the notification themes, GSettings schemas, /etc/passwd'),
			...programFiles('xfce4-notifyd-config', 'upstream xfce4-notifyd-config, the notification settings dialog (CLIENT role)', 'root file system of xfce4-notifyd-config (same content as xfce4-notifyd.data)'),
			...programFiles('notify-send', 'libnotify 0.8.9 tools/notify-send, one process per notification', 'empty root file system of notify-send'),
			...programFiles('notify-watch', 'vibeOS GDBus watcher (notify-watch.c) of the daemon\'s name and signals', 'empty root file system of notify-watch'),
		],
		ignore: ['COPYING.gtk', 'COPYING.libnotify', 'COPYING.xfce4-notifyd'],
		about: [
			'The files in this directory run upstream xfce4-notifyd 0.9.7 and',
			'xfce4-notifyd-config, libnotify 0.8.9\'s notify-send, xfconfd and GLib\'s',
			'GDBusDaemon on the upstream GTK 3.24.53 Broadway backend compiled to',
			'WebAssembly (wasm32, Emscripten), each program a process of the vibeOS',
			'process kernel. The .wasm modules statically link the libraries below; the',
			'.data packages hold fonts, icons and the notification themes.',
		],
		vibeos: 'index.html, notifyd-page.mjs, proc-kernel.mjs, proc-worker.js, notify-watch.c, the process runtime (vibeos-proc.c, vibeos-user.c), broadway-socket.js, broadway-split.js, dbus-wasm-host.mjs and the Broadway, D-Bus and self-dlsym host code linked into the modules',
	},
	// upstream xfce4-terminal with VTE; VTE starts BusyBox sh on a pty of the
	// vibeOS process kernel (wasm/xfce/session-wasm: ptys, pipes, sessions,
	// vfork (), execve () and the shared file system)
	{
		id: 'terminal',
		retired: true,
		runtime: 'terminal',
		entry: 'terminal.html',
		label: 'native xfce4-terminal runtime',
		app: 'Terminal (native)',
		www: '.parity/terminal-wasm/www',
		docs: 'docs/XFCE_TERMINAL_WASM.md',
		build: [...appBuild, buildTerminalRuntime, buildTerminal],
		scripts: [
			...appScripts,
			buildTerminalRuntime,
			'wasm/xfce/terminal-wasm/busybox/busybox-1.37.0.config',
			'wasm/xfce/terminal-wasm/busybox/profile',
			...['vibeos-proc.c', 'vibeos-proc.h', 'vibeos-proc-poll.c', 'vibeos-kfd.c', 'vibeos-kfd.js', 'vibeos-kfd-internal.h', 'vibeos-kpipe.c', 'vibeos-vfork.h'].map((name) => `wasm/xfce/session-wasm/proc/${name}`),
			...['proc-kernel.mjs', 'kernel-tty.mjs', 'kernel-fs.mjs', 'proc-worker.js'].map((name) => `wasm/xfce/session-wasm/www/${name}`),
			buildTerminal,
			'wasm/xfce/patches/vte-0.76.6-wasm.patch',
			'wasm/xfce/patches/xfce4-terminal-bcc92696-broadway.patch',
			...selfDlsym,
			gtkFrame,
		],
		overrides: { ...freetypeGpl, ...glibSession },
		components: [...gtkStack, 'libxfce4util', 'xfconf', 'libxfce4ui', 'libice', 'libsm', 'xtrans', 'vte', 'lz4', 'xfce4-terminal', 'busybox', 'tango', 'hicolor'],
		modules: ['broadwayd.wasm', 'xfce4-terminal.wasm', 'busybox.wasm', 'gdbus-wasm-bus.wasm', 'xfconfd.wasm', 'xfconf-query.wasm'],
		files: [
			['terminal.html', 'page: broadwayd, the D-Bus bus, xfconfd and the process kernel on the page, every process in its own worker'],
			['terminal-page.mjs', 'vibeOS page script: starts the bus, xfconfd (IndexedDB store), the process kernel and xfce4-terminal'],
			['proc-kernel.mjs', 'vibeOS terminal process runtime, page side (processes, sessions, process groups, signals, kernel file descriptors, vfork () and execve ())'],
			['kernel-tty.mjs', 'vibeOS ptys (N_TTY line discipline) and pipes of the process kernel'],
			['kernel-fs.mjs', 'vibeOS shared file system of the kernel (/home/xfce and /tmp of every process, in memory on this page)'],
			['proc-worker.js', 'vibeOS process runtime, one worker per process'],
			...broadwayFiles,
			...busFiles,
			...programFiles('xfce4-terminal', 'upstream xfce4-terminal 1.2.0 with VTE 0.76.6 linked in (CLIENT role)', 'fonts, Tango and hicolor icons, the color schemes, GSettings schemas, /etc/passwd'),
			...programFiles('busybox', 'BusyBox 1.37.0 (sh and its applets), started by VTE on the pty slave', 'root file system of BusyBox (/etc/profile, /etc/passwd, the program descriptors)'),
		],
		// the pty test page and its two programs, and the VTE render demo, are
		// test programs of the build
		ignore: ['COPYING.gtk', 'COPYING.xfce4-terminal', 'COPYING.busybox', 'COPYING.lz4', 'COPYING.LGPL3.vte', 'COPYING.GPL3.vte', 'COPYING.CC-BY-4-0.vte', 'COPYING.XTERM.vte', 'pty.html', 'pty-page.mjs', 'pty-test.js', 'pty-test.wasm', 'pty-test.data', 'pty-child.js', 'pty-child.wasm', 'pty-child.data', 'vte-demo.js', 'vte-demo.wasm', 'vte-demo.data'],
		about: [
			'The files in this directory run upstream xfce4-terminal 1.2.0 with GNOME VTE',
			'0.76.6, xfconfd and GLib\'s GDBusDaemon on the upstream GTK 3.24.53 Broadway',
			'backend compiled to WebAssembly (wasm32, Emscripten), and BusyBox 1.37.0 sh',
			'as the shell on a pty of the vibeOS process kernel. The .wasm modules',
			'statically link the libraries below; the .data packages hold fonts, icons,',
			'the color schemes and BusyBox\'s root file system.',
		],
		vibeos: 'terminal.html, terminal-page.mjs, proc-kernel.mjs, kernel-tty.mjs, kernel-fs.mjs, proc-worker.js, the process kernel (wasm/xfce/session-wasm/proc), vibeos-gtk-frame.c, broadway-socket.js, broadway-split.js, dbus-wasm-host.mjs and the Broadway, D-Bus and self-dlsym host code linked into the modules',
	},
];

// the vibeOS session runtime: one page with one Broadway display, one bus,
// one xfconfd and one process kernel, every native program a process of it
// (docs/VIBEOS_SESSION.md). Its programs are the ones of the runtimes it
// combines, relinked from their builds' objects, so its notices, sources and
// build chain are theirs together with the session's own files.
{
	const buildVibeosSession = 'wasm/xfce/vibeos-session-wasm/build-vibeos-session-wasm.sh';
	const combines = ['thunar', 'mousepad', 'appfinder', 'notifyd', 'terminal', 'xfce-settings', 'xfce-panel', 'xfce-session', 'xfdesktop'];
	const parts = combines.map((id) => {
		const spec = runtimes.find((e) => e.id === id);
		if(spec == null)throw new Error(`stage-native: the session runtime combines ${id}, which the table does not have`);
		return spec;
	});
	const union = (lists) => [...new Set(lists.flat())];
	const kernelProc = ['vibeos-proc.c', 'vibeos-proc.h', 'vibeos-proc-write.c', 'vibeos-proc-poll.c', 'vibeos-kfd.c', 'vibeos-kfd.js', 'vibeos-kfd-internal.h', 'vibeos-kpipe.c', 'vibeos-vfork.h', 'vibeos-user.c', 'vibeos-gtk-frame.c', 'vibeos-spawn.c', 'vibeos-uname.c', 'vibeos-cpu.c','vibeos-cpu-live.c','vibeos-cpu-live.h'].map((name) => `wasm/xfce/session-wasm/proc/${name}`);
	const kernelWww = ['proc-kernel.mjs', 'kernel-tty.mjs', 'kernel-fs.mjs', 'kernel-proc.mjs', 'kernel-counters.mjs', 'kernel-loadavg.mjs', 'kernel-browser-memory.mjs', 'proc-worker.js', 'pthread-port.js', 'kernel-worker.mjs', 'kernel-page.mjs', 'kernel-host-rpc.mjs', 'kernel-worker-broker.mjs', 'kernel-ice-rpc.mjs'].map((name) => `wasm/xfce/session-wasm/www/${name}`);
	const programs = [
		['thunar', 'upstream Thunar 4.21 with its plugins linked in (CLIENT role)'],
		['mousepad', 'upstream Mousepad with the shortcuts plugin (CLIENT role)'],
		['xfce4-terminal', 'upstream xfce4-terminal 1.2.0 with VTE 0.76.6 linked in (CLIENT role)'],
		['busybox', 'BusyBox 1.37.0: sh and its applets'],
		['xfce4-appfinder', 'upstream xfce4-appfinder 4.21.1 (CLIENT role), also run as xfrun4'],
		['gtk-client', 'the GTK demo program (gtk-broadway-demo.c) as a process'],
		['xfce4-settings-manager', 'upstream xfce4-settings-manager (CLIENT role)'],
		['xfce4-appearance-settings', 'upstream xfce4-appearance-settings (CLIENT role)'],
		['xfce4-mime-settings', 'upstream xfce4-mime-settings (CLIENT role)'],
		['xfce4-settings-editor', 'upstream xfce4-settings-editor (CLIENT role)'],
		['xfce4-mime-helper', 'upstream xfce4-mime-helper (CLIENT role)'],
		['xfwm4-settings', 'upstream xfwm4-settings 4.20.0, Window Manager (CLIENT role)'],
		['xfwm4-tweaks-settings', 'upstream xfwm4-tweaks-settings 4.20.0, Window Manager Tweaks (CLIENT role)'],
		['xfwm4-workspace-settings', 'upstream xfwm4-workspace-settings 4.20.0, Workspaces (CLIENT role)'],
		['xfce4-notifyd', 'upstream xfce4-notifyd 0.9.7, org.freedesktop.Notifications (CLIENT role)'],
		['xfce4-notifyd-config', 'upstream xfce4-notifyd-config (CLIENT role)'],
		['notify-send', 'libnotify 0.8.9 tools/notify-send'],
		['xfce4-about', 'upstream xfce4-about of libxfce4ui 4.21.9 (CLIENT role)'],
		['xfce4-panel', 'upstream xfce4-panel (CLIENT role), the native shell panels'],
		['wrapper-2.0', 'upstream xfce4-panel wrapper-2.0 with Docklike 0.5.1 linked in (CLIENT role), started by the panel for the Docklike plugin'],
		['xfce4-popup-whiskermenu', 'Whisker Menu 2.10.1 xfce4-popup-whiskermenu, which opens the panel\'s Whisker Menu (Show Whisker Menu in the keyboard shortcuts)'],
		['xfce4-popup-applicationsmenu', 'xfce4-panel\'s xfce4-popup-applicationsmenu (its script as a program, wasm/xfce/xfce-panel-wasm/xfce4-popup-applicationsmenu.c), which opens the panel\'s Applications Menu (Super, Alt+F1)'],
		['xfdesktop', 'upstream xfdesktop (CLIENT role), the native desktop'],
		['xfdesktop-settings', 'upstream xfdesktop-settings of xfdesktop 4.21.1, Desktop (CLIENT role)'],
		['xfce4-taskmanager', 'upstream xfce4-taskmanager 1.6.0, Task Manager (CLIENT role)'],
		['xfce4-session', 'upstream xfce4-session, the native session manager'],
		['xfce4-session-logout', 'upstream xfce4-session-logout'],
		['iceauth', 'X.Org iceauth, run by xfce4-session as a child process'],
		['xfconfd', 'upstream xfconfd 4.21.2 as a process (the user\'s channels in the shared home)'],
		['xfconf-query', 'upstream xfconf-query 4.21.2, one process per command'],
		['fastfetch', 'upstream fastfetch 2.71.0, a command of the shell'],
		['btop', 'upstream btop 1.4.5, interactive terminal resource monitor'],
		['vibeos-window-icon', 'GTK icon theme and GdkPixbuf window icon lookup'],
		['xfwm4', 'the session\'s xfwm4 (wasm/xfce/vibeos-session-wasm/xfwm4.c): xfwm4 4.20.0\'s options and version, exits 0 because the HTML window manager manages the display'],
	];
	// one module for several programs (build-vibeos-session-wasm.sh shared,
	// multicall.py): GTK and its stack once; their own .js/.wasm are not built
	const shared = [
		['gtk-shell', 'upstream xfce4-panel (with Whisker Menu), xfdesktop and xfce4-notifyd in one module (CLIENT role), each process started as one of them', ['xfce4-panel', 'xfdesktop', 'xfce4-notifyd']],
		['gtk-apps', 'upstream xfce4-settings-manager, xfce4-appearance-settings, xfce4-mime-settings, xfce4-settings-editor, xfce4-mime-helper, xfwm4-settings, xfwm4-tweaks-settings, xfwm4-workspace-settings, xfce4-notifyd-config, xfce4-appfinder and xfce4-session-logout in one module (CLIENT role), each process started as one of them', ['xfce4-settings-manager', 'xfce4-appearance-settings', 'xfce4-mime-settings', 'xfce4-settings-editor', 'xfce4-mime-helper', 'xfwm4-settings', 'xfwm4-tweaks-settings', 'xfwm4-workspace-settings', 'xfce4-notifyd-config', 'xfce4-appfinder', 'xfce4-session-logout']],
	];
	const inShared = new Set(shared.flatMap(([, , members]) => members));
	const own = programs.filter(([name]) => !inShared.has(name));
	runtimes.push({
		id: 'session',
		runtime: 'session',
		entry: 'index.html',
		label: 'native vibeOS session runtime',
		app: 'vibeOS session (native)',
		www: '.parity/vibeos-session-wasm/www',
		docs: 'docs/VIBEOS_SESSION.md',
		build: [...union(parts.map((e) => e.build)), buildPanel, buildXfwm4Settings, buildTaskmanager, buildVibeosSession],
		scripts: union([...parts.map((e) => e.scripts.filter((path) => !path.startsWith('wasm/xfce/terminal-wasm/proc/'))), [buildPanel, buildXfwm4Settings, 'wasm/xfce/patches/xfwm4-4.20.0-broadway.patch', 'wasm/xfce/xfwm4-settings-wasm/meson.build', buildTaskmanager, 'wasm/xfce/patches/xfce4-taskmanager-1.6.0-vibeos.patch', buildVibeosSession, 'wasm/xfce/vibeos-session-wasm/relink.py', 'wasm/xfce/vibeos-session-wasm/multicall.py', 'wasm/xfce/vibeos-session-wasm/rootfs.py', 'wasm/xfce/vibeos-session-wasm/gdbus-no-fd-passing.c', 'wasm/xfce/vibeos-session-wasm/gio-dir-monitor.c', 'wasm/xfce/vibeos-session-wasm/xfconfd-ready.c', 'wasm/xfce/vibeos-session-wasm/gtk-settings-sync-loader.c', 'wasm/xfce/vibeos-session-wasm/xfwm4.c', 'wasm/xfce/vibeos-session-wasm/window-icon.c', 'wasm/xfce/vibeos-session-wasm/icon-data.mjs', 'wasm/xfce/vibeos-session-wasm/tango-sizes.mjs', 'wasm/xfce/patches/xfconf-4.21.2-cache-prefetched-misses.patch', 'wasm/xfce/dbus-wasm/dbus-wasm-bus-worker.mjs', 'wasm/xfce/dbus-wasm/dbus-wire.mjs', 'wasm/xfce/dbus-wasm/gdbus-daemon.mjs', 'wasm/xfce/dbus-wasm/dbus-js-client.mjs', 'wasm/xfce/dbus-wasm/dbus-activation.mjs', 'wasm/xfce/dbus-wasm/dbus-system.mjs', 'wasm/xfce/dbus-wasm/dbus-fd-grants.mjs', 'wasm/xfce/dbus-wasm/udisks2-service.mjs', 'wasm/xfce/dbus-wasm/dbus-helpers.mjs', 'wasm/xfce/dbus-wasm/services/org.freedesktop.FileManager1.service', 'wasm/xfce/dbus-wasm/services/org.freedesktop.Notifications.service', 'wasm/xfce/dbus-wasm/services/org.xfce.FileManager.service', 'wasm/xfce/dbus-wasm/services/org.xfce.Notifyd.service', 'wasm/xfce/dbus-wasm/services/org.xfce.Thunar.service', 'wasm/xfce/dbus-wasm/services/org.xfce.Xfconf.service', ...kernelProc, ...kernelWww, 'wasm/xfce/vibeos-session-wasm/rootfs/etc/passwd', 'wasm/xfce/vibeos-session-wasm/rootfs/etc/group', 'wasm/xfce/vibeos-session-wasm/rootfs/etc/profile', 'wasm/xfce/vibeos-session-wasm/rootfs/etc/os-release', 'wasm/xfce/fastfetch-wasm/build-fastfetch-wasm.sh', 'wasm/xfce/fastfetch-wasm/patches/fastfetch-2.71.0-vibeos.patch', 'wasm/xfce/btop-wasm/build-btop-wasm.sh', 'wasm/xfce/btop-wasm/patches/btop-1.4.5-vibeos.patch', 'wasm/xfce/btop-wasm/vibeos-btop-loadavg.c', 'wasm/xfce/btop-wasm/vibeos-btop-counters.hpp', 'wasm/xfce/btop-wasm/vibeos-btop-net.hpp', 'wasm/xfce/vibeos-session-wasm/rootfs/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-session.xml']]),
		overrides: { ...freetypeGpl, ...glibSession, 'shared-mime-info': { name: 'shared-mime-info database (in rootfs.data)' } },
		components: union([...parts.map((e) => e.components), ['fastfetch', 'btop', 'xfwm4', 'xfce4-taskmanager', 'xfce4-settings', 'garcon', 'arc-theme', 'adwaita-icon-theme', 'thunar-volman-icons', 'tumbler-icons']]),
		modules: ['broadwayd.wasm', 'gdbus-wasm-bus.wasm', ...shared.map(([name]) => `${name}.wasm`), ...own.map(([name]) => `${name}.wasm`)],
		files: [
			['index.html', 'page: broadwayd, the D-Bus bus and the process kernel on the page, every program a process in its own worker'],
			['broadway-display-page.js', 'DOM and input host for the Broadway display worker'],
			['broadway-display-worker.js', 'Broadway daemon and OffscreenCanvas renderer in a dedicated worker'],
			['kernel-counters.mjs', 'measured guest CPU accounting (zero opt-out)'],
			['kernel-loadavg.mjs', 'measured guest runnable load averages'],
			['kernel-browser-memory.mjs', 'scoped browser memory observations'],
			['kernel-worker.mjs', 'Worker-owned process kernel runtime'],
			['kernel-page.mjs', 'Page facade and host services for the process kernel Worker'],
			['kernel-host-rpc.mjs', 'Kernel and host control RPC'],
			['kernel-worker-broker.mjs', 'Page-owned process and pthread Worker creation'],
			['kernel-ice-rpc.mjs', 'Native session ICE listener RPC'],
			['vibeos-session.mjs', 'vibeOS session page: the root file system, the kernel\'s file system (IndexedDB home), the bus, the kernel, xfconfd, xfce4-notifyd and window.vibeosSession'],
			['programs.json', 'the program table of the kernel'],
			['rootfs.data', 'the read-only root file system of every process: fonts, icons, themes, GSettings schemas, the programs\' data files, /etc and /etc/skel'],
			['rootfs.json', 'the index of rootfs.data'],
			['proc-kernel.mjs', 'vibeOS process kernel, page side (processes, sessions, process groups, signals, kernel file descriptors, vfork () and execve (), D-Bus routing)'],
			['kernel-tty.mjs', 'vibeOS ptys (N_TTY line discipline) and pipes of the process kernel'],
			['kernel-fs.mjs', 'vibeOS shared file system of the kernel (/home/xfce in IndexedDB, /tmp)'],
			['kernel-proc.mjs', 'vibeOS /proc and /sys of the process kernel (processes, uptime, memory, processors, the display)'],
			['proc-worker.js', 'vibeOS process runtime, one worker per process'],
			['pthread-port.js', 'vibeOS pthread Workers of the processes and the bus, made by the page'],
			...broadwayFiles,
			['dbus-wasm-host.mjs', 'vibeOS host for the D-Bus bus module (bus router, the bus Worker)'],
			['dbus-wasm-bus-worker.mjs', 'vibeOS Worker that runs the session bus off the page'],
			['dbus-wire.mjs', 'D-Bus wire codec for the JavaScript session bus'],
			['gdbus-daemon.mjs', 'JavaScript port of GLib GDBusDaemon (LGPL-2.1-or-later)'],
			['dbus-js-client.mjs', 'JavaScript D-Bus peer'],
			['dbus-activation.mjs', 'Guest D-Bus service file parser'],
			['dbus-system.mjs', 'Session-owned system bus and authenticated FD grants'],
			['dbus-fd-grants.mjs', 'Sender-scoped guest open description leases'],
			['udisks2-service.mjs', 'UDisks2 adapter for the session block registry'],
			['dbus-helpers.mjs', 'JavaScript D-Bus-only helper programs with wasm fallback'],
			['gdbus-wasm-bus.mjs', 'Emscripten loader for gdbus-wasm-bus.wasm'],
			['gdbus-wasm-bus.wasm', 'GLib GDBusDaemon as the session bus (wasm:bus=session)'],
			...shared.flatMap(([name, role]) => [[`${name}.js`, `Emscripten loader for ${name}.wasm`], [`${name}.wasm`, role]]),
			...own.flatMap(([name, role]) => [[`${name}.js`, `Emscripten loader for ${name}.wasm`], [`${name}.wasm`, role]]),
		],
		// rootfs.data.gz: Cloudflare compresses only listed Content-Types and
		// sends rootfs.data (no type) as it is, 13.0 MB against 6.1 MB gzip -9.
		// vibeos-session.mjs and src/dom/nativeApplications.ts read the .gz
		// with DecompressionStream and fall back to rootfs.data.
		compressed: [['rootfs.data', 'rootfs.data, gzip compressed (read with DecompressionStream)']],
		ignore: [],
		about: [
			'The files in this directory run one XFCE session on the upstream GTK 3.24.53',
			'Broadway backend compiled to WebAssembly (wasm32, Emscripten): Thunar,',
			'Mousepad, xfce4-terminal with BusyBox sh, xfce4-appfinder, xfce4-settings,',
			'the xfwm4 settings dialogs, xfdesktop-settings, xfce4-taskmanager,',
			'xfce4-notifyd, libnotify\'s notify-send, xfce4-about, xfconfd,',
			'xfconf-query and fastfetch, each program a process of one vibeOS process kernel with one',
			'shared file system. The .wasm modules statically link the libraries below;',
			'gtk-shell.wasm holds xfce4-panel, xfdesktop and xfce4-notifyd, and',
			'gtk-apps.wasm the settings dialogs, xfce4-appfinder, xfce4-notifyd-config',
			'and xfce4-session-logout; the programs of one module share',
			'one copy of those libraries;',
			'rootfs.data holds fonts, icons, themes and the programs\' data files.',
		],
		vibeos: 'index.html, vibeos-session.mjs, proc-kernel.mjs, kernel-tty.mjs, kernel-fs.mjs, kernel-proc.mjs, proc-worker.js, the process kernel\'s C side (wasm/xfce/session-wasm/proc), vibeos-gtk-frame.c, gdbus-no-fd-passing.c, gio-dir-monitor.c, gtk-settings-sync-loader.c, xfwm4.c, broadway-socket.js, broadway-split.js, dbus-wasm-host.mjs and the Broadway, D-Bus and self-dlsym host code linked into the modules',
	});
}

const display = (path) => {
	if(path.startsWith(root + '/'))return relative(root, path);
	if(path.startsWith(demo + '/'))return '$XFCE_DEMO/' + relative(demo, path);
	return path;
};
// where a license text comes from, without build machine paths: the path in
// the component's unpacked source (from its versioned directory), in
// $XFCE_DEMO, or in the Debian documentation directory
const licenseSource = (path) => {
	if(path.startsWith(docDir + '/'))return `Debian /usr/share/doc/${relative(docDir, path)}`;
	const shown = display(path);
	if(!shown.startsWith('.parity/'))return shown;
	const parts = shown.split('/');
	const tree = parts.findIndex((e) => /-(\d+\.\d+[\w.]*|[0-9a-f]{8})$/.test(e));
	return tree === -1 ? parts.slice(2).join('/') : parts.slice(tree).join('/');
};
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

// Packs the .desktop files under /usr/share/applications and the icons they
// name out of the session's rootfs.data, so that src/dom/nativeApplications.ts
// can populate the applications menu without fetching the 10 MB rootfs at
// cold boot. Icon theme preference follows the same order install () used:
// hicolor apps, then hicolor top-level, then each Tango context. The /bin
// program list is copied straight from rootfs.json's file index so the
// applications registry still knows which Exec= names map to real guest
// binaries.
const buildAppsCatalog = (www) => {
	const index = JSON.parse(readFileSync(join(www, 'rootfs.json'), 'utf8'));
	const data = readFileSync(join(www, 'rootfs.data'));
	const desktopRe = /^\/usr\/share\/applications\/[^/]+\.desktop$/;
	const programRe = /^\/(?:usr\/)?bin\/[^/]+$/;
	const decoder = new TextDecoder();
	const files = [];
	const iconNames = new Set();
	for(const [path, , from, to] of index.files) {
		if(!desktopRe.test(path))continue;
		const text = decoder.decode(data.subarray(from, to));
		files.push({ path, text });
		const match = text.match(/^Icon=([^\n]+)/m);
		if(match){
			const icon = match[1].trim();
			if(icon && !icon.includes('/'))iconNames.add(icon);
		}
	}
	files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
	const programs = [];
	for(const [path] of index.files){
		if(!programRe.test(path))continue;
		programs.push(path.slice(path.lastIndexOf('/') + 1));
	}
	programs.sort();
	const pathMap = new Map(index.files.map((entry) => [entry[0], entry]));
	const iconThemes = [
		[['hicolor/16x16/apps', 16], ['hicolor/48x48/apps', 48], ['hicolor/96x96/apps', 96], ['hicolor/128x128/apps', 128]],
		[['hicolor/16x16', 16]],
	];
	for(const context of ['apps', 'actions', 'categories', 'status', 'places', 'devices', 'mimetypes']){
		iconThemes.push([
			[`Tango/16x16/${context}`, 16],
			[`Tango/44x44/${context}`, 44],
			[`Tango/88x88/${context}`, 88],
		]);
	}
	const icons = [];
	for(const name of [...iconNames].sort()){
		let picked = null;
		for(const theme of iconThemes){
			if(!pathMap.has(`/usr/share/icons/${theme[0][0]}/${name}.png`))continue;
			picked = theme;
			break;
		}
		if(!picked)continue;
		const variants = [];
		for(const [dir, size] of picked){
			const entry = pathMap.get(`/usr/share/icons/${dir}/${name}.png`);
			if(!entry)continue;
			const bytes = data.subarray(entry[2], entry[3]);
			variants.push({ size, data: Buffer.from(bytes).toString('base64') });
		}
		if(variants.length)icons.push({ name, variants });
	}
	return JSON.stringify({ version: 1, files, programs, icons }) + '\n';
};
const gitCommit = (dir) => {
	if(dir == null || !existsSync(join(dir, '.git')))return null;
	try {
		return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		return null;
	}
};
const removeStale = (target) => {
	if(existsSync(target))rmSync(target, { recursive: true, force: true });
};

const wrap = (words, width = 78, indent = '') => {
	const lines = [];
	for(const word of words){
		const last = lines.length - 1;
		if(last >= 0 && lines[last].length + word.length + 1 <= width)lines[last] += ` ${word}`;
		else lines.push(indent + word);
	}
	return lines;
};

const noticeText = (spec, components, scripts) => [
	`${spec.app} for vibeOS: third-party notices`,
	'',
	...spec.about,
	'The modules were compiled and linked with Emscripten (emsdk 7.0.1), whose',
	'runtime and system libraries (musl, libc++, compiler-rt) they contain. Each',
	'license text is in licenses/<component>/. See SOURCE-OFFER.txt for the',
	'corresponding source.',
	'',
	...components.flatMap((e) => [
		`- ${e.name} ${e.version}: ${e.license}. Source: ${e.url}${e.commit ? ` (commit ${e.commit})` : ''}.` +
			(e.texts.length ? ` License: ${e.texts.map(([, as]) => `licenses/${e.id}/${as}`).join(', ')}.` : ` ${e.textNote ?? 'License header kept in rawinflate.min.js.'}`),
		...(e.modified ? [`  Modified by vibeOS for wasm32 (changes not dated in the files): ${e.modified.join('; ')}.`] : []),
		...(e.note ? wrap(e.note.split(' '), 78, '  ') : []),
	]),
	'',
	'Portions of this software are copyright (C) 2024 The FreeType Project',
	'(www.freetype.org). All rights reserved.',
	'',
	...wrap(`vibeOS parts (${spec.vibeos}) are part of vibeOS and covered by /LICENSE.md.`.split(' ')),
	'',
	`manifest.json lists the ${scripts.length} build scripts, patches and glue sources of this runtime`,
	'with their SHA-256.',
	'',
].join('\n');

const sourceOfferText = (spec, components, scripts) => {
	// license expressions that start with (L)GPL; the FreeType entry names its choice
	const gpl = components.filter((e) => /^L?GPL/.test(e.license)).map((e) => `${e.name.replace(/ \(.*\)$/, '')},`);
	if(gpl.length)gpl[gpl.length - 1] = gpl[gpl.length - 1].replace(/,$/, '.');
	const hasGpl = components.some((e) => /^GPL/.test(e.license));
	// VTE: LGPL-3.0-or-later with GPL-3.0-or-later files
	const hasV3 = components.some((e) => /GPL-3\.0/.test(e.license));
	return [
		`Corresponding source for the ${spec.label}`,
		'',
		'The .wasm modules in this directory contain object code of components licensed',
		`under the GNU ${hasGpl ? 'General Public License or the GNU ' : ''}Lesser General Public License:`,
		...wrap(gpl.join(' ').split(' ')),
		'You may obtain, modify, rebuild and relink them:',
		'',
		'1. Upstream sources: the release tarballs and repositories with the versions',
		'   and commits listed in NOTICE.txt and manifest.json.',
		'2. vibeOS changes and build: the build scripts, patches and glue sources below,',
		'   from the vibeOS repository (wasm/xfce/, tooling/) and its xfce-demo inputs',
		'   ($XFCE_DEMO: the Emscripten toolchain install, the upstream fetch, the GLib',
		'   stack build, the Meson cross file and the GLib wasm patches). In order, the',
		'   builds are:',
		...spec.build.map((e) => `     bash ${e}`),
		'   and the complete chain, as staged (SHA-256 in manifest.json), is:',
		...scripts.map((e) => `     ${e.path}`),
		'   The scripts pin every input, apply the narrow __EMSCRIPTEN__ patches and',
		'   link the modules with the vibeOS host code. Rebuilding with a modified',
		'   library and the same scripts produces a replacement module, which is the',
		'   relinking the LGPL requires for static linking.',
		'3. Written offer: for at least three years after this copy was distributed,',
		...(hasGpl
			? [
				'   the vibeOS maintainers will give any third party, for a charge no more',
				'   than the cost of physically performing source distribution, a complete',
				'   machine-readable copy of the corresponding source code (all of the above:',
				'   upstream sources at the pinned versions and commits, the patches and the',
				'   scripts used to control compilation), on a medium customarily used for',
				'   software interchange. Ask through the vibeOS repository issue tracker.',
				'   This offer is made under section 3(b) of the GNU General Public License',
				'   version 2 and section 6(c) of the GNU Lesser General Public License 2.1.',
				...(hasV3
					? [
						'   For the components under version 3 of these licenses it is also made',
						'   under section 6(b) of the GNU General Public License version 3.',
					]
					: []),
			]
			: [
				'   the vibeOS maintainers will give any third party the complete',
				'   corresponding source above on request through the vibeOS repository',
				'   issue tracker, for no more than the cost of physically performing the',
				'   distribution (section 6(c) of the GNU Lesser General Public License 2.1).',
			]),
		'',
	].join('\n');
};

// stages one runtime; returns a line for the summary
const stage = (spec) => {
	const www = join(root, spec.www);
	const target = join(nativeRoot, spec.id);
	const buildHint = spec.build.map((e) => `bash ${e}`).join(' && ');
	const skip = (reason) => {
		removeStale(target);
		return `stage-native: ${spec.label} not built (${reason}); skipped. ${spec.app} will report "Native runtime not built". Build it with: ${buildHint}`;
	};
	// the build directory exists but is incomplete or changing (a native build
	// is rewriting it): keep the previous staged copy, which check-build has
	// verified as a whole, instead of removing a working runtime
	const busy = (reason) => {
		if(!existsSync(join(target, manifestName)))return skip(reason);
		return `stage-native: ${spec.label} build is being rewritten (${reason}); kept the previous staged copy in ${display(target)}. Run again once the build has finished.`;
	};
	if(!existsSync(www))return skip(`${spec.www} does not exist`);
	// a build still in development publishes a document when it is done
	if(spec.finished && !existsSync(join(root, spec.finished)))return skip(`in development, staged once ${spec.finished} exists`);
	// Native port peers use these modules with either bus implementation.
	// Stage from the tracked sources, at the same paths as the JS bus, so
	// the shared client is available without rebuilding the session wasm.
	const peerFiles = spec.id === 'session' ? new Map([
		['dbus-js-client.mjs', 'JavaScript D-Bus peer'],
		['dbus-wire.mjs', 'D-Bus wire codec'],
		['guest-timezone.mjs', 'opt-in guest system time zone'],
		['xfconfd-keepalive.mjs', 'keeps the idle wasm xfconfd running until the session bus activates services'],
		['zoneinfo.json', 'pinned public-domain IANA TZif archive (2026f)'],
	]) : new Map();
	const peerPath = name => join(root, name==='guest-timezone.mjs' || name==='xfconfd-keepalive.mjs' ? 'wasm/xfce/vibeos-session-wasm/www' : name==='zoneinfo.json' ? 'wasm/xfce/vibeos-session-wasm/tzdata' : 'wasm/xfce/dbus-wasm', name);
	const runtimePath = name => peerFiles.has(name) ? peerPath(name) : join(www, name);
	const missingRuntime = [...spec.files.map(([name]) => runtimePath(name)), ...[...peerFiles.keys()].map(peerPath)].filter((path) => !existsSync(path) || statSync(path).size === 0);
	if(missingRuntime.length)return busy(`missing ${missingRuntime.map(display).join(', ')}`);
	// session processes link the file descriptor JS library into each factory.
	// a page-only rebuild cannot update that ABI, even when its manifest lists
	// the current library source. reject mixed pre-device-ABI binaries.
	if(spec.id === 'session'){
		const processModules = spec.modules.filter((name) => name !== 'broadwayd.wasm' && name !== 'gdbus-wasm-bus.wasm');
		const stale = processModules.map((name) => name.replace(/\.wasm$/, '.js')).filter((name) =>
			!readFileSync(join(www, name), 'utf8').includes('proc.kfs.devices'));
		if(stale.length){
			process.exitCode = 1;
			return `stage-native: ERROR ${spec.label}: stale process device ABI in ${stale.join(', ')}. Relink with bash wasm/xfce/vibeos-session-wasm/build-vibeos-session-wasm.sh --stage=3 before staging.`;
		}
	}
	const fallbackLicenses = join(root, '.parity/xfce-demo-licenses');
	const components = spec.components.map((id) => {
		const base = { id, ...componentTable[id], ...spec.overrides?.[id] };
		const texts = base.texts.map(([from, name]) => {
			if (existsSync(from)) return [from, name];
			const cached = join(fallbackLicenses, id, name);
			return existsSync(cached) ? [cached, name] : [from, name];
		});
		return { ...base, texts };
	});
	const missingLicense = components.flatMap((e) => e.texts.map(([from]) => from)).filter((path) => !existsSync(path));
	if(missingLicense.length)return skip(`license text not found: ${missingLicense.map(display).join(', ')}`);
	// optional files are staged when the build has them (layouts in transition)
	const present = (spec.optional ?? []).filter(([name]) => existsSync(join(www, name)) && statSync(join(www, name)).size > 0);
	const files = [...spec.files, ...present].filter(([name]) => !peerFiles.has(name));
	const checkedFiles = [...files, ...peerFiles];
	const known = new Set([...checkedFiles.map(([name]) => name), ...(spec.optional ?? []).map(([name]) => name), ...spec.ignore]);
	// a staged module that imports a sibling the runtime does not stage loads
	// nothing on the site (check-production assets.references): stop the build here
	const staged = new Set(checkedFiles.map(([name]) => name));
	const unresolved = checkedFiles.filter(([name]) => /\.m?js$/.test(name)).flatMap(([name]) =>
		[...readFileSync(runtimePath(name), 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]\.\/([^'"?#]+)['"]/g)].map((m) => m[1]).filter((dep) => !staged.has(dep)).map((dep) => `${name} imports ./${dep}`));
	if(unresolved.length){
		process.exitCode = 1;
		return `stage-native: ERROR ${spec.label}: ${[...new Set(unresolved)].join(', ')}, which the runtime does not stage. List it in the runtime's files in ${self}.`;
	}
	const unlisted = readdirSync(www).filter((name) => !known.has(name));
	if(unlisted.length)console.log(`stage-native: ${spec.www} has files the ${spec.id} runtime does not list, not staged: ${unlisted.join(', ')}`);

	// Native JS ports share one shell Worker. Bundle only the descriptors in
	// this checkout, without pulling in another port's private worktree.
	// Vite is already part of the Astro build; no added dependency.
	const portFiles = [...peerFiles].map(([name, role]) => ({
		path: name, from: peerPath(name), role, builtBy: self, source: display(peerPath(name)),
	})), portSources = [];
	if(spec.id === 'session' && existsSync(join(root, 'src/vgtk/platform/worker.ts'))) {
		const workerOutput = join(root, '.parity/vgtk-stage/worker');
		const bundle = `
			import {build} from 'vite';
			await build({configFile:false,publicDir:false,logLevel:'error',build:{
				outDir:process.argv[1],emptyOutDir:true,copyPublicDir:false,target:'es2022',
				minify:true,
				lib:{entry:'src/vgtk/platform/worker.ts',formats:['es'],fileName:()=> 'native-port-worker.mjs'},
				rollupOptions:{output:{chunkFileNames:(c)=>c.name==='native-port-boot'?'native-port-boot.mjs':'w.[hash].mjs',manualChunks(id){if(!id.includes('/src/vgtk/platform/worker.ts')&&['/src/vgtk/','/src/xfce/xfconfd/','/src/xfce/session/','/src/xfce/notifyd/','/src/xfce/panel/','/src/xfce/xfdesktop/'].some(p=>id.includes(p)))return 'native-port-boot';}}},sourcemap:false,
			}});
		`;
		try {
			execFileSync(process.execPath, ['--input-type=module', '-e', bundle, workerOutput], {cwd:root,stdio:'inherit'});
			if(!existsSync(join(workerOutput, 'native-port-worker.mjs')))throw Error('native port worker missing');
			for(const name of readdirSync(workerOutput).sort()) {
				const from = join(workerOutput, name);
				if(!statSync(from).isFile())throw Error('Unexpected native port bundle directory: '+name);
				portFiles.push({path:name,from,role:'native shell Worker bundle',builtBy:self,source:'src/vgtk/platform/worker.ts'});
			}
			// GTK registers this exact GStaticResource before loading a named
			// theme. The on-disk Adwaita stylesheet is intentionally empty.
			const gtkResourceC = join(gtkBuild, 'gtk-build/gtk/gtkresources.c');
			if(existsSync(gtkResourceC)) {
				const generated = readFileSync(gtkResourceC, 'utf8');
				const match = /data\[(\d+)\][^\n]*_gtk_resource_data\s*=\s*\{([\s\S]*?)\s*\};/.exec(generated);
				if(!match)throw Error('Unknown generated GTK resource format');
				const octets = [...match[2].matchAll(/\\([0-7]{3})/g)].map(m=>parseInt(m[1],8));
				if(octets.length!==Number(match[1])-1)throw Error('GTK resource size mismatch');
				const archive=Buffer.from(octets);
				if(archive.subarray(0,8).toString()!=='GVariant')throw Error('GTK resource header mismatch');
				const from=join(workerOutput,'native-gtk.gresource');
				writeFileSync(from,archive);
				portFiles.push({path:'native-gtk.gresource',from,role:'GTK built-in resource archive',builtBy:self,source:'GTK 3.24.53 generated gtk/gtkresources.c sha256='+sha256(gtkResourceC)});
			}
			// This library is built from notifyd's pinned SQLite source by the
			// integration owner. Stage both files or neither; an absent engine
			// rejects the opt-in notifyd startup, not the default wasm session.
			const sqliteDir = join(root, '.parity/notifyd-sqlite');
			const sqliteNames = ['notifyd-sqlite.mjs','notifyd-sqlite.wasm'];
			if(sqliteNames.every(name=>existsSync(join(sqliteDir,name))&&statSync(join(sqliteDir,name)).size>0)) {
				for(const name of sqliteNames)portFiles.push({path:name,from:join(sqliteDir,name),role:'notifyd SQLite engine',builtBy:'src/xfce/notifyd/build-sqlite.sh',source:name});
			}
			// Link-only from the same guest Pango/Cairo/Fontconfig archives.
			// Stage the loader and its exact module together, never a host font
			// rasterizer or a partial pair.
			const textDir=join(root,'.parity/vgtk-text');
			const textNames=['native-text-rasterizer.mjs','native-text-rasterizer.wasm'];
			if(textNames.every(name=>existsSync(join(textDir,name))&&statSync(join(textDir,name)).size>0)){
				for(const name of textNames)portFiles.push({path:name,from:join(textDir,name),role:'guest Pango Cairo text rasterizer',builtBy:'src/vgtk/theme/buildTextRasterizer.sh',source:'src/vgtk/theme/textRasterizer.c'});
			}
			// The JS BusyBox image: a classic script proc-worker.js imports as it
			// imports busybox.js, and the applets the kernel routes to it
			// (src/xfce/busybox/certified.ts). Stage both or neither: an applet
			// list without its image would send those applets nowhere.
			if(existsSync(join(root, 'src/xfce/busybox/busybox.ts'))) {
				const busyboxOutput = join(root, '.parity/vgtk-stage/busybox-js');
				const busyboxBundle = `
					import {build} from 'vite';
					import {writeFileSync} from 'node:fs';
					import {join} from 'node:path';
					await build({configFile:false,publicDir:false,logLevel:'error',build:{
						outDir:process.argv[1],emptyOutDir:true,copyPublicDir:false,target:'es2022',
						lib:{entry:'src/xfce/busybox/busybox.ts',formats:['iife'],name:'vibeosBusyboxJs',fileName:()=> 'busybox-js.js'},
						sourcemap:false,minify:false,
					}});
					const {certifiedApplets} = await import(join(process.cwd(), 'src/xfce/busybox/certified.ts'));
					writeFileSync(join(process.argv[1], 'busybox-js.json'), JSON.stringify({applets:[...certifiedApplets]}) + '\\n');
				`;
				execFileSync(process.execPath, ['--input-type=module', '-e', busyboxBundle, busyboxOutput], {cwd:root,stdio:'inherit'});
				for(const name of ['busybox-js.js', 'busybox-js.json']) {
					const from = join(busyboxOutput, name);
					if(!existsSync(from) || statSync(from).size === 0)throw Error('JS BusyBox bundle missing '+name);
					portFiles.push({path:name,from,role:name.endsWith('.js') ? 'JS BusyBox 1.37.0 program image (native-busybox)' : 'applets the kernel runs with the JS BusyBox image',builtBy:self,source:'src/xfce/busybox/busybox.ts'});
				}
			}
			const collect = directory => {
				if(!existsSync(directory))return;
				for(const name of readdirSync(directory).sort()) {
					const path=join(directory,name);
					if(statSync(path).isDirectory()){if(name!=='tests')collect(path);}
					else if(/\.(?:ts|mjs|mts|c|h|sh)$/.test(name)||/^(?:COPYING|LICENSE|.*\.LICENSE)$/.test(name))
						portSources.push(relative(root,path));
				}
			};
			collect(join(root,'src/vgtk'));
			collect(join(root,'src/xfce'));
		} catch(error) {
			process.exitCode=1;
			return `stage-native: ERROR native port worker: ${error.message}`;
		}
	}
	const chain = [...new Set([...spec.scripts, ...[...peerFiles.keys()].map(peerPath), ...(spec.id==='session' ? ['wasm/xfce/vibeos-session-wasm/tzdata/tzdata.zi','wasm/xfce/vibeos-session-wasm/tzdata/generate.py','wasm/xfce/vibeos-session-wasm/tzdata/README.md'] : []), ...portSources, ...(spec.id==='session' ? ['tooling/rootfs-light.mjs', 'tooling/data/rootfs-extra-themes.pack.gz'] : []), self].map((path) => resolve(root, path)))];
	const missingScripts = chain.filter((path) => !existsSync(path));
	if(missingScripts.length)console.log(`stage-native: ${spec.id}: build chain files not found, not listed in the manifest: ${missingScripts.map(display).join(', ')}`);
	const scripts = chain.filter((path) => existsSync(path)).map((path) => ({ path: display(path), sha256: sha256(path) }));
	// Some session-www files are pure JS and ship from the source tree: the
	// wasm build only copies them (build-vibeos-session-wasm.sh line 856 for
	// vibeos-session.mjs, line 850 for broadway-split.js and friends).
	// Prefer source over the .parity copy so an edit to these files lands
	// in the next stage without rebuilding every session wasm module; the
	// wasm rebuild would copy the same bytes a second later. Keeps the
	// fast-boot gates (train-6 earlyModules in vibeos-session.mjs, the
	// broadwayd deferral in broadway-split.js) in sync with the source.
	const sessionWwwSources = {
		'vibeos-session.mjs': 'wasm/xfce/vibeos-session-wasm/www',
		'guest-timezone.mjs': 'wasm/xfce/vibeos-session-wasm/www',
		'index.html': 'wasm/xfce/vibeos-session-wasm/www',
		'broadway-split.js': 'wasm/xfce/broadway-wasm/www',
		// Pure-JS kernel files whose source lives under wasm/xfce/session-wasm/www.
		// The wasm session build copies them verbatim; take the source so edits
		// land without rebuilding every session wasm module. The train-6 xfconfd
		// boot process relies on proc-kernel.mjs carrying the 'catch' signal
		// disposition (b3d6865d9) that the pre-built .parity copy does not have.
		'proc-kernel.mjs': 'wasm/xfce/session-wasm/www',
	};
	const fromPath = (name) => {
		if(spec.id === 'session' && sessionWwwSources[name]){
			const src = join(root, sessionWwwSources[name], name);
			if(existsSync(src))return src;
		}
		return join(www, name);
	};
	const extraThemesPack = join(root, 'tooling/data/rootfs-extra-themes.pack.gz');
	const hasExtraThemes = spec.id === 'session' && existsSync(extraThemesPack) && existsSync(join(www, 'rootfs.json')) && existsSync(join(www, 'rootfs.data'));
	const outputs = [...files.filter(([name]) => !(hasExtraThemes && (name === 'rootfs.json' || name === 'rootfs.data'))).map(([name, role]) => ({ path: name, from: fromPath(name), role, builtBy: spec.build[spec.build.length - 1], source: name })), ...portFiles];
	for(const component of components){
		component.commit ??= gitCommit(component.git);
		for(const [from, as] of component.texts){
			outputs.push({ path: `licenses/${component.id}/${as}`, from, role: `${component.name} ${component.version} license text`, builtBy: null, source: licenseSource(from) });
		}
	}
	const generated = [
		{ path: 'NOTICE.txt', content: noticeText(spec, components, scripts), role: 'third-party notices', builtBy: self },
		{ path: 'SOURCE-OFFER.txt', content: sourceOfferText(spec, components, scripts), role: '(L)GPL corresponding source offer', builtBy: self },
	];
	try {
		// level 9 and Node's fixed gzip header (no name, mtime 0) give the same bytes every run
		for(const [name, role] of spec.compressed ?? []){
			if(hasExtraThemes && name === 'rootfs.data') continue;
			generated.push({ path: name + '.gz', content: gzipSync(readFileSync(join(www, name)), { level: 9 }), role, builtBy: self });
		}
	} catch (error) {
		return busy(`${error.code ?? 'error'} compressing ${error.path ? display(error.path) : 'a build file'}`);
	}
	// apps-catalog.json: the .desktop files and icons that
	// src/dom/nativeApplications.ts needs for the menu, packed at stage time
	// so the page's install() no longer fetches rootfs.json (1.2 MB) and
	// rootfs.data.gz (10.1 MB) at cold boot. The catalog itself is well
	// under 500 KB, and its contents match what install () used to decode
	// from the root image at runtime.
	if(spec.id === 'session' && existsSync(join(www, 'rootfs.json')) && existsSync(join(www, 'rootfs.data'))) {
		try {
			const catalog = buildAppsCatalog(www);
			generated.push({ path: 'apps-catalog.json', content: catalog, role: 'packed .desktop files and their icons for the applications menu', builtBy: self });
		} catch (error) {
			return busy(`${error.code ?? 'error'} building apps-catalog.json: ${error.message}`);
		}
	}
	// rootfs-light: the fonts, Fontconfig, themes, mime database, /etc, the
	// 16 to 48 px Tango and hicolor icons and the program descriptors of the
	// root image (tooling/rootfs-light.mjs), which the session page boots
	// on; it loads rootfs.data when a wasm process starts or a JS program
	// reads a file the light image left out. 4.8 MB gzipped against 10.1 MB
	// for rootfs.data.gz on 2026-12-02.
	if(spec.id === 'session' && existsSync(join(www, 'rootfs.json')) && existsSync(join(www, 'rootfs.data'))) {
		try {
			let rootIndex = JSON.parse(readFileSync(join(www, 'rootfs.json'), 'utf8'));
			let rootData = readFileSync(join(www, 'rootfs.data'));
			if(hasExtraThemes) {
				const merged = mergeRootfsOverlay(rootIndex, rootData, extraThemesPack);
				rootIndex = merged.index;
				rootData = merged.data;
				generated.push(
					{ path: 'rootfs.json', content: JSON.stringify(rootIndex), role: 'the index of rootfs.data (with bundled GTK3 and xfwm4 themes)', builtBy: self },
					{ path: 'rootfs.data', content: rootData, role: 'the read-only root file system of every process: fonts, icons, themes, GSettings schemas, the programs\' data files, /etc and /etc/skel', builtBy: self },
					{ path: 'rootfs.data.gz', content: gzipSync(rootData, { level: 9 }), role: 'rootfs.data, gzip compressed (read with DecompressionStream)', builtBy: self },
				);
			}
			const light = buildRootfsLight(rootIndex, rootData);
			generated.push(
				{ path: 'rootfs-light.json', content: JSON.stringify(light.index), role: 'the index of rootfs-light.data, with the path, mode and size of every file of rootfs.data it left out', builtBy: self },
				{ path: 'rootfs-light.data', content: light.data, role: 'the files of rootfs.data the all-JS boot reads: fonts, /etc, themes, the mime database, the 16 to 48 px Tango and hicolor icons and the program descriptors', builtBy: self },
				// level 9 and Node's fixed gzip header give the same bytes every run
				{ path: 'rootfs-light.data.gz', content: gzipSync(light.data, { level: 9 }), role: 'rootfs-light.data, gzip compressed (read with DecompressionStream)', builtBy: self },
			);
		} catch (error) {
			return busy(`${error.code ?? 'error'} building rootfs-light: ${error.message}`);
		}
	}
	let built;
	try {
		built = outputs.map((e) => ({ path: e.path, bytes: statSync(e.from).size, sha256: sha256(e.from), source: e.source, builtBy: e.builtBy, role: e.role }));
	} catch (error) {
		return busy(`${error.code ?? 'error'} reading ${error.path ? display(error.path) : 'a build file'}`);
	}
	const fileEntries = [
		...built,
		...generated.map((e) => ({ path: e.path, bytes: Buffer.byteLength(e.content), sha256: createHash('sha256').update(e.content).digest('hex'), source: 'generated', builtBy: e.builtBy, role: e.role })),
	];
	const manifest = {
		version: 1,
		id: spec.id,
		runtime: spec.runtime,
		entry: spec.entry,
		app: spec.app,
		stagedBy: self,
		docs: spec.docs,
		requires: ['crossOriginIsolated', 'SharedArrayBuffer', 'WebAssembly threads'],
		modules: spec.modules,
		components: components.map((e) => ({ id: e.id, name: e.name, version: e.version, license: e.license, url: e.url, commit: e.commit ?? null, modified: e.modified ?? [] })),
		scripts,
		files: fileEntries,
	};
	const manifestText = JSON.stringify(manifest, null, '\t') + '\n';
	const manifestPath = join(target, manifestName);
	const total = fileEntries.reduce((sum, e) => sum + e.bytes, 0) + manifestText.length;
	const summary = `${fileEntries.length + 1} files, ${(total / 1024 / 1024).toFixed(2)} MiB in ${display(target)}`;
	const upToDate = existsSync(manifestPath) && readFileSync(manifestPath, 'utf8') === manifestText && readdirSync(target).length === new Set(fileEntries.map((e) => e.path.split('/')[0])).size + 1 &&
		fileEntries.every((e) => {
			const path = join(target, e.path);
			return existsSync(path) && statSync(path).size === e.bytes && sha256(path) === e.sha256;
		});
	if(upToDate)return `stage-native: ${spec.label} up to date, ${summary}.`;

	// write a sibling directory and swap it in, so a running server never serves a half copy
	const temp = `${target}.staging-${process.pid}`;
	rmSync(temp, { recursive: true, force: true });
	mkdirSync(temp, { recursive: true });
	try {
		for(const e of outputs){
			mkdirSync(dirname(join(temp, e.path)), { recursive: true });
			copyFileSync(e.from, join(temp, e.path));
		}
	} catch (error) {
		rmSync(temp, { recursive: true, force: true });
		return busy(`${error.code ?? 'error'} copying ${error.path ? display(error.path) : 'a build file'}`);
	}
	for(const e of generated)writeFileSync(join(temp, e.path), e.content);
	// the build may have changed a source while it was copied: compare to what was hashed
	const changed = fileEntries.find((e) => sha256(join(temp, e.path)) !== e.sha256);
	if(changed){
		rmSync(temp, { recursive: true, force: true });
		return busy(`${changed.path} changed while staging`);
	}
	writeFileSync(join(temp, manifestName), manifestText);
	rmSync(target, { recursive: true, force: true });
	mkdirSync(dirname(target), { recursive: true });
	renameSync(temp, target);
	return `stage-native: staged ${spec.label}, ${summary}.`;
};

const deployed = runtimes.filter((e) => !e.retired);
for(const spec of deployed)console.log(stage(spec));

// directories of runtimes no longer in the table or retired, and
// interrupted staging copies
if(existsSync(nativeRoot)){
	const ids = new Set(deployed.map((e) => e.id));
	for(const name of readdirSync(nativeRoot)){
		if(ids.has(name))continue;
		rmSync(join(nativeRoot, name), { recursive: true, force: true });
		console.log(`stage-native: removed stale public/native/${name}`);
	}
	if(readdirSync(nativeRoot).length === 0)rmSync(nativeRoot, { recursive: true });
}

# vibeOS: Meson build of the xfwm4 4.20.0 settings dialogs. xfwm4 4.20.0
# builds with autotools, and its configure requires the X11 libraries of
# the window manager itself (libX11, Xext, Xrender, Xinerama), which a
# Broadway GTK has none of. This file builds what settings-dialogs/Makefile.am
# and common/Makefile.am of the release tarball define for the three
# programs (sources, CFLAGS, LDADD), and nothing else: the window manager
# (src/) and helper-dialog/ are not built. The *_ui.h headers and
# workspace-resource.[ch] are the ones the release tarball ships
# (BUILT_SOURCES of a maintainer build, from xdt-csource and
# glib-compile-resources). build-xfwm4-settings-wasm.sh copies this file to
# the root of the extracted tarball.
project('xfwm4', 'c', version: '4.20.0', meson_version: '>= 0.61.0')

gtk = dependency('gtk+-3.0', version: '>= 3.24.0')
glib = dependency('glib-2.0', version: '>= 2.72.0')
libxfce4util = dependency('libxfce4util-1.0', version: '>= 4.8.0')
libxfce4ui = dependency('libxfce4ui-2', version: '>= 4.12.0')
libxfce4kbd = dependency('libxfce4kbd-private-3', version: '>= 4.12.0')
libxfconf = dependency('libxfconf-0', version: '>= 4.13.0')

# what configure.ac puts in config.h for these programs
conf = configuration_data()
conf.set_quoted('PACKAGE', 'xfwm4')
conf.set_quoted('PACKAGE_NAME', 'xfwm4')
conf.set_quoted('PACKAGE_TARNAME', 'xfwm4')
conf.set_quoted('PACKAGE_VERSION', meson.project_version())
conf.set_quoted('PACKAGE_STRING', 'xfwm4 ' + meson.project_version())
conf.set_quoted('PACKAGE_BUGREPORT', 'https://gitlab.xfce.org/xfce/xfwm4')
conf.set_quoted('VERSION', meson.project_version())
conf.set_quoted('GETTEXT_PACKAGE', 'xfwm4')
conf.set_quoted('REVISION', 'xfwm4-4.20.0')
foreach h : ['stdlib.h', 'string.h', 'strings.h', 'unistd.h', 'math.h', 'stdio.h', 'stdint.h', 'inttypes.h',
	'sys/types.h', 'sys/stat.h', 'sys/time.h', 'sys/wait.h', 'time.h', 'errno.h', 'fcntl.h', 'signal.h', 'stdarg.h', 'memory.h', 'wchar.h']
	conf.set('HAVE_' + h.underscorify().to_upper(), 1)
endforeach
conf.set('STDC_HEADERS', 1)
configure_file(output: 'config.h', configuration: conf)

prefix = get_option('prefix')
common_cflags = [
	'-DHAVE_CONFIG_H',
	'-DDATADIR="@0@"'.format(prefix / get_option('datadir')),
	'-DSRCDIR="@0@"'.format(meson.current_source_dir()),
	'-DLOCALEDIR="@0@"'.format(prefix / get_option('localedir')),
]
inc = include_directories('.')

# common/Makefile.am: libxfwm-common.la
libxfwm_common = static_library('xfwm-common', 'common/xfwm-common.c',
	dependencies: [gtk], include_directories: inc)

# settings-dialogs/Makefile.am: xfwm4-workspace-settings. LIBWNCK is used
# on X11 only (wasm/xfce/patches/xfwm4-4.20.0-broadway.patch).
executable('xfwm4-workspace-settings',
	'settings-dialogs/workspace-settings.c', 'settings-dialogs/workspace-resource.c',
	c_args: common_cflags + ['-DWNCK_I_KNOW_THIS_IS_UNSTABLE'],
	include_directories: inc, link_with: libxfwm_common,
	dependencies: [gtk, glib, libxfce4util, libxfce4ui, libxfconf])

# xfwm4-settings
executable('xfwm4-settings',
	'settings-dialogs/xfwm4-settings.c', 'settings-dialogs/range-debouncer.c',
	c_args: common_cflags,
	include_directories: inc, link_with: libxfwm_common,
	dependencies: [gtk, glib, libxfce4ui, libxfce4kbd, libxfconf])

# xfwm4-tweaks-settings
executable('xfwm4-tweaks-settings',
	'settings-dialogs/tweaks-settings.c', 'settings-dialogs/range-debouncer.c',
	c_args: common_cflags,
	include_directories: inc, link_with: libxfwm_common,
	dependencies: [gtk, glib, libxfce4ui, libxfconf])

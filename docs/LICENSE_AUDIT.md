# vibeOS third-party license audit

Audit date: 2026-11-22. Scope: every third-party component that the static deployment
(`npm run build`, output `dist/`, Cloudflare Pages) ships today, plus the native XFCE layer
that the build scripts in `wasm/xfce/` prepare for deployment. This document records what the
license files in the tree and build trees say. It is not legal advice and draws no legal
conclusions beyond the text of the licenses; open questions are collected for the maintainer
in the last section.

Method: license names below come from the COPYING, LICENSE or copyright files and the source
file headers (SPDX lines or the license paragraph) that were read for this audit, not from
memory. Where only package metadata (`package.json` `license`) was available, the row says
so. Paths are relative to the vibeOS repository unless they start with `xfce-demo/`
(the sibling checkout `/home/dev/src/xfce-demo`) or `.parity/` (the ignored build tree).

## 1. How the deployment is assembled

- `public/` exposes vendored trees through symlinks (`tango`, `appfiles`, `themes`,
  `scripts/net`, `scripts/stomp`, `scripts/v86`, `LICENSE.md`, `README.md`); Astro copies
  them into `dist/`.
- `prebuild` runs `tooling/stage-dusk.mjs` (copies and patches `@nightnetwork/dusk`, `nova`,
  `lunassh` into `public/dusk/`) and `tooling/stage-native.mjs` (at the audit it copied the
  GTK Broadway runtime from `.parity/broadway-wasm/www` and license texts into
  `public/native/broadway/`; since 2026-11-25 it stages only the shared session runtime,
  `.parity/vibeos-session-wasm/www` into `public/native/session/`, with its own
  `NOTICE.txt`, `SOURCE-OFFER.txt` and `licenses/`).
- `public/dusk/` and `public/native/` are in `.gitignore`. A Cloudflare Pages build from a
  fresh clone has no `.parity/` and therefore ships no native runtime (stage-native skips).
  The native runtime is only deployed when the maintainer builds locally and uploads `dist/`.
- Not tracked by git at the time of the audit (`git ls-files` is empty for them): all of
  `wasm/` (113 files, including every build script and patch), `themes/`,
  `public/wasm-apps/`, `tooling/stage-native.mjs`, `tooling/stage-dusk.mjs`, and most of
  `docs/`. `xfce-demo` has no commits and no git remote.
- Public repositories (checked with `gh repo view`): `Fracital/vibeOS` (public) and
  `Fracital/powerMouse` (public, GPL-3.0). The Stomp build commit
  `3334f682e76c682d742a44b44f6d3fbb37c26735` and the bookmark icon revision
  `058c7e729c67f1a2f31b09ed3919652572aa315c` are on `origin` branches of powerMouse.

## 2. Component inventory

Column "Notice next to code" answers the AGENTS.md rule (attribution next to the vendored
code). "Yes" means a license text and a provenance file (SOURCE, UPSTREAM, NOTICE or
manifest) sit in the same directory.

### 2.1 First-party

| Component | License (file) | Ships at |
| --- | --- | --- |
| vibeOS desktop (`src/dom/`, `src/pages/`, `tooling/`, `wasm/` glue such as `broadway-wasm-host.c`, `gtk-broadway-demo.c`, `vibeos-proc*.c`, `Xtranswasm.c`, `gdbus-wasm-transport.c`, broadway page scripts) | BSD-3-Clause (`LICENSE.md`) | `/_astro/`, `/native/broadway/*.js`, linked into the wasm modules |
| `public/wasm-apps/counter`, `hello`, `security-probe`, `runtime.html` | BSD-3-Clause (`LICENSE.md`, no header) | `/wasm-apps/` |
| `public/wasm-apps/xfce-proof/xfce-proof.c` and `.wasm` (adapted from xfce4-panel `panel-itembar.c` and xfce4-session `xfsm-manager.c`) | GPL-2.0-or-later (SPDX header in `xfce-proof.c`, `COPYING` next to it) | `/wasm-apps/xfce-proof/`; source and COPYING ship next to the binary |

### 2.2 Vendored web code and assets

| Component | Version / commit | License (from file) | Ships at | Notice next to code |
| --- | --- | --- | --- | --- |
| v86 (`libv86.js`, `v86.wasm`) | 0.5.473, commit `315b2b0b758703ef0e6cc7b4088d6068f83f3c20` | BSD-2-Clause (`scripts/v86/LICENSE`) | `/scripts/v86/` | Yes (`LICENSE`, `UPSTREAM`) |
| libcurl.js (`libcurl.js`, `libcurl.wasm`) | 0.7.5, npm gitHead `2b6cff872414dd248437a9a9fe5cf84d62ecd64c` (files byte-identical to the npm tarball, see `scripts/net/SOURCE`) | LGPL-3.0 (`scripts/net/LICENSE`, header in `libcurl.js`). Embedded notice in `libcurl.js` lists curl (curl license), Mbed TLS (Apache-2.0), cJSON (MIT), zlib (Zlib), brotli (MIT), nghttp2 (MIT) | `/scripts/net/` | Yes (`LICENSE`, `COPYING.GPL-3`, `SOURCE`); the bundled C libraries' license texts are not vendored |
| Stomp (`@sysce/stomp` dist) | `4.2.0-nightly.202611230121.gbd761ab`, commit `3513e2073dfa898f7b816a844cc7ee67eac664df` | GPL-3.0 (`scripts/stomp/LICENSE`) | `/scripts/stomp/` | Yes (`LICENSE`, `SOURCE`) |
| Stomp runtime dependencies (from the npm package's source maps and the powerMouse lockfile and Cargo.lock at `3513e207`): npm crypto-js 4.2.0, entities 9.0.0, idb 8.0.4, tldts 7.4.19, tldts-core 7.4.20, @mercuryworkshop/proxy-transports 1.0.2; code adapted from srcset 5.0.3, scramjet's rpc package, WebRTC and libopus; 175 Rust crates in `core.wasm`, `blocker.wasm` and `rtc.wasm`; uBlock Origin filter lists and resources in the adblock data | as listed in `scripts/stomp/THIRD_PARTY` | MIT, BSD-2-Clause, BSD-3-Clause, ISC, MPL-2.0, Unicode-3.0, Apache-2.0, GPL-3.0 (adblock data), AGPL-3.0-only (scramjet rpc); each license text is in `THIRD_PARTY` | `/scripts/stomp/` | Yes (`scripts/stomp/THIRD_PARTY`) |
| epoxy transport (patched epoxy-tls, epoxy-transport, hyper, hyper-util-wasm, h2-wasm, rustls 0.23.29) | revisions in `scripts/stomp/epoxy/UPSTREAM` | AGPL-3.0 (`scripts/stomp/epoxy/LICENSE`) for the transport; 102 Rust crates compiled in, listed with their license files in `scripts/stomp/epoxy/THIRD_PARTY` | `/scripts/stomp/epoxy/index.mjs` | Yes (`LICENSE`, `UPSTREAM` now names powerMouse `deploy/epoxy/patches/` at `3334f682`, `THIRD_PARTY`) |
| Stomp demo bookmark icons | powerMouse `058c7e72...`, `demo/public/pm/icons/` | Not stated; `SOURCE` points to upstream `LICENSE` (GPL-3.0). Most icons are third-party logos (Google, YouTube, Reddit, Discord, Krunker, Chrome Web Store) | `/stomp-bookmarks/icons/` | Partial (`SOURCE`); `flyinggorilla.png` is now listed with its source URL and SHA-256, license not stated upstream |
| Arc theme | jnsh/arc-theme release 20221218, tarball SHA-256 in `SOURCE` | GPL-3.0 (`themes/arc/COPYING`, README "available under the terms of the GPL-3.0") | `/themes/arc/` | Yes (`COPYING`, `AUTHORS`, `SOURCE`, `assets.svg` kept as source) |
| Tango icon set in `tango/` (3,702 PNG, cursors `.cur`/`.ani`, wallpapers, window buttons) | 3,685 PNGs are byte-identical to the Tango2 icon theme (github.com/dindinG41TR3/tango2iconthemes, commit `b188f7c9`); wallpapers, window buttons, cursors, `applications-button.png` and `vibeos.gif` have no identified upstream | Tango2: GPL-3.0 (`tango/COPYING`, `tango/CREDITS`); the rest unknown | `/tango/` | Yes for the icons (`SOURCE`, `COPYING`, `CREDITS`); no for the other 33 files |
| Kittydog Crystal cursors (`public/cursors/kittydog/`) | converted from `Kittydog-Crystal-cursors.zip` (pixel-identical, archive SHA-256 in `SOURCE`); author and origin not established | Unknown | `/cursors/kittydog/` | Provenance only (`SOURCE`) |
| Tango Classic cursors (`public/cursors/tango/`) | converted from `tango/cursor/` (pixel-identical) | Unknown (see Tango row) | `/cursors/tango/` | Provenance only (`SOURCE`) |
| `public/icons/youtube.svg` | added in `82b9988` | No license; YouTube trademark shape | `/icons/` | No |
| Tango at 44 and 88 px in `tango/<context>/44` and `/88` (462 PNG) | rendered by `tooling/gen-tango-large.mjs` from Debian tango-icon-theme 0.9.0-1's SVGs (`tango/SOURCE`, section 3) | CC0-1.0 (Debian `copyright`); the LGPL-2.1 `application-pdf` is not rendered | `/tango/` | Provenance (`SOURCE`) |
| `public/icons/xfce4-panel/<size>/org.xfce.panel.showdesktop.png` (7 PNG) | byte-identical to xfce4-panel git `e801d6e2` `icons/<size>x<size>/` | GPL-2.0-or-later (`public/icons/xfce4-panel/COPYING`) | `/icons/xfce4-panel/` | Yes (`SOURCE`, `COPYING`) |
| 2048 (`appfiles/2048/`) | gabrielecirulli/2048 `478b6ec3` (all files but `index.html` byte-identical) | MIT, Gabriele Cirulli (`appfiles/2048/LICENSE`); Clear Sans, Intel, Apache-2.0 (`style/fonts/LICENSE`) | `/appfiles/2048/` | Yes (`LICENSE`, `SOURCE`, `style/fonts/LICENSE`) |
| Breakout (`appfiles/breakout/`) | jakesgordon/javascript-breakout `eed59e2a` (vibeOS changes in `breakout.js`, `breakout.css`) | MIT, Jake Gordon (`appfiles/breakout/LICENSE`); SoundManager 2 BSD-3-Clause, Scott Schiller (`sound/license.txt`); mp3 samples from freesound.org per the author, license not stated | `/appfiles/breakout/` | Yes (`LICENSE`, `SOURCE`) |
| Tetris (`appfiles/tetris/`) and stats.js r6 | jakesgordon/javascript-tetris `e5c0c42f` (vibeOS changes in `index.html`); stats.js tag r6 `ced16d5c` (byte-identical) | MIT, Jake Gordon (`appfiles/tetris/LICENSE`); MIT, Mr.doob (`appfiles/tetris/LICENSE.stats-js`) | `/appfiles/tetris/` | Yes (`LICENSE`, `LICENSE.stats-js`, `SOURCE`) |
| chrome-tabs (CSS and JS, bundled by Astro) | 5.4.0 | MIT, Adam Schwartz (`public/licenses/chrome-tabs.txt`, from `node_modules/chrome-tabs/LICENSE.txt`) | `/_astro/*` | Yes (`/licenses/`) |
| draggabilly (dependency of chrome-tabs) | 2.2.0 | MIT, David DeSandro (`public/licenses/draggabilly.txt`) | `/_astro/*` | Yes (`/licenses/`) |

### 2.3 v86 BIOS and disk images (`scripts/v86/bios/`, `scripts/v86/images/`)

Updated 2026-11-23: `scripts/v86/bios/SOURCE` and `scripts/v86/images/SOURCE` now record the
provenance below, with hashes; the details and the license texts are in those files.

| File | Identified as | License indication | Notice |
| --- | --- | --- | --- |
| `bios/seabios.bin`, `vgabios.bin` | SeaBIOS / SeaVGABIOS 1.16.2 (`rel-1.16.2-0-gea1b7a0`), byte-identical to v86 `bios/` since `b8a39b11` | LGPL-3.0 (`bios/COPYING.LESSER`, `bios/COPYING` from SeaBIOS rel-1.16.2) | Yes |
| `bios/seabios-debug.bin`, `vgabios-debug.bin` | SeaBIOS debug build `rel-1.10.0-39-g3fdabae-dirty`, v86 `def5f9d1` (2017) | as above; "dirty" tree, modification unknown | Yes |
| `bios/bochs-bios.bin` | Bochs 2.6.9 `bios/BIOS-bochs-legacy` (byte-identical) | LGPL-2.0-or-later (`rombios.c` header), `bios/COPYING.LGPL-2.1` | Yes |
| `bios/bochs-vgabios.bin` | Bochs 2.6.9 `bios/VGABIOS-lgpl-latest-debug` (LGPL VGABios CVS 2014) | LGPL-2.0-or-later, `bios/COPYING.LGPL-2.1`; exact CVS source snapshot not published as a release | Yes (source pointer partial) |
| 13 images (boot sector games, `doof-1440`, `linux3.iso`, `msdos4`, `openbsd`, `os8`, `windows101`) | byte-identical to `https://i.copy.sh/<name>` | per image in `images/SOURCE` | Yes (`SOURCE`) |
| `freedos722.img`, `kolibri.img`, `linux.iso` | earlier copy.sh versions, SHA-1 matches Internet Archive captures of `copy.sh/v86/images/` (2014 to 2020) | FreeDOS, KolibriOS, Linux/BusyBox: GPL-2.0 (`images/COPYING.GPL-2`) | Yes, but no corresponding source |
| `images/windows101.img`, `msdos4.img` | Microsoft Windows 1.01; MS-DOS 4.00 ("Licensed Material - Property of Microsoft", IBM copyright) | no license grant found; MS-DOS 4.0 source is MIT since 2024 but coverage of this binary image is not established | Flagged for the maintainer |
| `images/doof-1440.img` | DOOF (Squashware): shareware Doom data, DR-DOS/OpenDOS boot files | id Software and Caldera notices; terms for the whole image not established | Flagged |
| `images/os8.dsk`, `pillman.img`, `invaders.img`, `bootchess.img` | Sol OS (oby.ro), nanochess games, BootChess | no license stated | Flagged |

Larger systems stream at runtime from `i.copy.sh` through the wisp relay and are not in
`dist/`.

### 2.4 npm packages bundled by Astro into `/_astro/`

Vite strips license comments: the built `isomorphic-git.*.js` chunk contains no copyright
line, and the main chunk keeps none for xterm or buffer. Updated 2026-11-23: the package list
below comes from the Vite source maps of a scratch `astro build` with source maps enabled, and
all notices now ship in `public/licenses/THIRD_PARTY_NOTICES.txt` (`/licenses/`).

| Package | Version | License (source) | Notice shipped |
| --- | --- | --- | --- |
| @xterm/xterm | 6.0.0 | MIT (`LICENSE` in package) | Yes |
| @xterm/addon-fit, addon-search, addon-web-links | 0.11.0, 0.16.0, 0.12.0 | MIT (`LICENSE` in each package) | Yes |
| isomorphic-git | 1.44.18 | MIT (`LICENSE.md`) | Yes |
| isomorphic-git dependencies in the chunk: async-lock 1.5.0, clean-git-ref 2.0.1, crc-32 1.2.2, diff3 0.0.3, ignore 5.3.2, pako 1.0.11, pify 4.0.1, sha.js 2.4.12, and through sha.js 29 small packages (inherits, safe-buffer, to-buffer, typed-array-buffer, get-intrinsic and its helpers) | as listed in the notices file | MIT, Apache-2.0 (no LICENSE file in the package or upstream repository), Apache-2.0, MIT (notices in `diff3.js` and `onp.js`), MIT, MIT AND Zlib, MIT, MIT AND BSD-3-Clause, ISC and MIT for the rest. minimisted and simple-get are not in the bundle | Yes |
| buffer, base64-js, ieee754 | 6.0.3, 1.5.1, 1.2.1 | MIT, MIT, BSD-3-Clause (`LICENSE` in each) | Yes |
| @nightnetwork/lunassh (`lunassh/dusk` entry imported by `src/dom/kernel.ts`) | 1.0.0 | Apache-2.0 (`LICENSE.md`) | Yes (and `/dusk/ssh/LICENSE.md`) |
| chrome-tabs, draggabilly and draggabilly's dependencies ev-emitter 1.1.1, get-size 2.0.3, unidragger 2.4.0, unipointer 2.4.0 | see 2.2 | MIT (ev-emitter, get-size and unidragger texts from their upstream repositories; unipointer publishes no license file) | Yes |

### 2.5 Dusk runtime staged into `public/dusk/`

| Component | Version | License (file) | Ships at | Notice |
| --- | --- | --- | --- | --- |
| @nightnetwork/dusk (`duskjs.js`, `chunks/`, `assets/`, `dpm_wasm_bg.wasm`, `browser.min.js`) | 1.0.1 | Apache-2.0 (`DUSK-LICENSE`, copyright 2026 Night Network) | `/dusk/` | License yes. `duskjs.js` and `chunks/world-*.js` are modified by `tooling/patch-dusk-backend.mjs` and `patch-dusk-path.mjs`; neither file carries a modification notice |
| esbuild (`esbuild.wasm`) | as bundled by Dusk | MIT, Evan Wallace (`DUSK-ESBUILD-LICENSE`) | `/dusk/` | Yes |
| Third-party code inside Dusk bundles: Babel (MIT, header kept in `chunks/babel-*.js`), Rollup 4.20.0 and Papa Parse 5.5.4 (`@license` comments kept in `duskjs.js`), Go `wasm_exec.js` (BSD-style header, "license that can be found in the LICENSE file") | as embedded | as stated in the embedded headers | `/dusk/` | Partial: the Go LICENSE file the header refers to is not shipped |
| @nightnetwork/nova (`nova_wasm.js`, `nova_wasm_bg.wasm`) | 1.1.1 | Apache-2.0 (`NOVA-LICENSE`) | `/dusk/nova/` | License one directory up |
| @nightnetwork/lunassh (`lunassh.wasm`, `wasm_exec.js`) | 1.0.0 | Apache-2.0 (`ssh/LICENSE.md`); `lunassh.wasm` is a Go program, so it contains the Go runtime (BSD-style per the `wasm_exec.js` header) | `/dusk/ssh/` | Apache yes, Go no |

### 2.6 Native GTK runtime staged into `public/native/broadway/`

`/native/broadway/` is no longer staged (retired on 2026-11-25); the same components ship in
`/native/session/`. The table records the audit of the Broadway runtime.

Staged by `tooling/stage-native.mjs` with `NOTICE.txt`, `SOURCE-OFFER.txt`, `manifest.json`
and `licenses/<component>/`. Every license text below was read from the staged copy.
`broadwayd.wasm` and `gtk-client.wasm` are static links (Emscripten). The build script hashes
recorded in `manifest.json` match the current files.

| Component | Version / commit | License as stated by NOTICE | License text read | Agrees? |
| --- | --- | --- | --- | --- |
| GTK (gtk, gdk, broadwayd, `broadway.js`) | 3.24.53, `f90db0289333c52b86b08060d6c5ee49742adb28` | LGPL-2.1-or-later | `COPYING` is the GNU Library GPL version 2; `gtk/gtkwidget.c` header: "GNU Lesser General Public License ... version 2 of the License, or (at your option) any later version" | Identifier should read LGPL-2.0-or-later |
| GLib, GObject, GIO, GModule | 2.86.0, `e33be08bda99f453e497064e9e021d6306bbeb7d` | LGPL-2.1-or-later | `COPYING` LGPL 2.1; 1,045 SPDX `LGPL-2.1-or-later` headers, 16 `LGPL-2.1-or-later or AFL-2.0`, 5 `CC0-1.0`; `glib/gutf8.c` has a part "dual-licensed Apache-2.0 or LGPLv2.1+"; the GPL-2.0-or-later files are Win32 only | Yes. Note: the checkout is modified (section 4.2) |
| Pango | 1.56.4 tarball | LGPL-2.1-or-later | `COPYING` is the Library GPL version 2; `pango-layout.c` header "GNU Library General Public ... version 2 ... or any later version" | Identifier should read LGPL-2.0-or-later |
| ATK | 2.38.0 tarball | LGPL-2.0-or-later | Library GPL version 2 text; header "Lesser ... version 2 ... or any later version" | Yes |
| gdk-pixbuf | 2.44.8, `ff4acb5b5c9a8ac29667235ec1626c996dec84de` | LGPL-2.1-or-later | `COPYING` LGPL 2.1 | Yes |
| cairo | 1.18.7, `07adef44b00a9765e9bdb92c4e6f3772debc83c2` | LGPL-2.1-only OR MPL-1.1 | `COPYING`: "either the GNU Lesser General Public License (LGPL) version 2.1 or the Mozilla Public License (MPL) version 1.1" | Yes |
| Pixman | 0.44.2 | MIT | `COPYING` MIT | Yes |
| HarfBuzz | 10.4.0 | MIT | `COPYING`: "Old MIT" license, and "For parts of HarfBuzz that are licensed under different licenses see individual files names COPYING in subdirectories"; `src/ms-use/COPYING` is MIT, Copyright Microsoft Corporation | Partly: `src/ms-use/COPYING` is not staged |
| GNU FriBidi | 1.0.16 | LGPL-2.1-or-later | `COPYING` LGPL 2.1 | Yes |
| FreeType | 2.13.3 | FTL (chosen from FTL OR GPL-2.0-or-later) | `LICENSE.TXT`, `FTL.TXT` | Yes for this module (see 3.4 for GPL-2 modules) |
| Fontconfig | 2.17.1 | MIT-style (see COPYING) | permission notice in `COPYING` | Yes |
| Expat | 2.7.3 | MIT | `COPYING` | Yes |
| libepoxy | 1.5.10 | MIT | `COPYING` | Yes |
| libpng | 1.6.60, `e88e1735a26788df76a570c59d1183c883e71401` | libpng-2.0 | `LICENSE`: "PNG Reference Library License version 2" | Yes |
| libffi | 3.8.1, `de7afe7aa9e8ab7ac36429428a7222caae1e7988` | MIT | `LICENSE` | Yes |
| PCRE2 (GLib subproject) | 10.44 | BSD-3-Clause WITH PCRE2-exception | `LICENCE` | Yes |
| zlib (GLib subproject) | 1.3.1 | Zlib | `LICENSE` | Yes |
| zlib.js (`rawinflate.min.js`) | as in GTK 3.24.53 | MIT | header `@license zlib.js 2012 - imaya ... The MIT License` kept | Yes |
| DejaVu Sans, Sans Bold (in `gtk-client.data`) | Debian fonts-dejavu-core 2.37-8 | Bitstream-Vera AND public domain | Debian `copyright`: Bitstream Vera license, "DejaVu changes are in public domain" | Yes |
| Emscripten runtime (loaders `broadwayd.js`, `gtk-client.js`, JS library code) | emsdk 7.0.1 (`xfce-demo/tooling/install-emscripten.sh`) | not listed | `emscripten/LICENSE`: MIT or University of Illinois/NCSA | Missing from NOTICE |
| musl libc (Emscripten system library, statically linked) | as in emsdk 7.0.1 | not listed | `system/lib/libc/musl/COPYRIGHT`: MIT | Missing from NOTICE |
| libc++, libc++abi, compiler-rt (C++ for HarfBuzz, builtins) | as in emsdk 7.0.1 | not listed | `LICENSE.TXT`: Apache-2.0 with LLVM Exceptions; the exception waives 4(a), 4(b), 4(d) for portions embedded in object form | Not required by the exception; listing is optional |

### 2.7 Native XFCE layer prepared for deployment (not staged yet)

Built into `.parity/xfce-panel-wasm/www`, `.parity/xfce-session-wasm/www`,
`.parity/dbus-wasm`, `.parity/xfdesktop-wasm`, and settings work in progress. The build
scripts copy only `COPYING.gtk` into those `www/` directories.

| Component | Version / pin | License (from file) | Linked into |
| --- | --- | --- | --- |
| xfce4-panel (panel and plugins) | git `e801d6e2c99fb599a882041fe1f10dc2a52097c8`, patch `wasm/xfce/patches/xfce4-panel-e801d6e2-broadway.patch` | `COPYING` GPL-2.0; `panel/panel-window.c` "version 2 ... or any later version": GPL-2.0-or-later | `xfce4-panel.wasm`; `xfce4-popup-applicationsmenu.wasm` (`panel/panel-dbus-client.c` and `wasm/xfce/xfce-panel-wasm/xfce4-popup-applicationsmenu.c`, the program form of `plugins/applicationsmenu/xfce4-popup-applicationsmenu.sh`, GPL-2.0-or-later as that script) |
| libxfce4panel | same checkout | `COPYING.LIB` LGPL-2.1; `xfce-panel-plugin.c` "Lesser ... version 2.1 ... any later version" | `xfce4-panel.wasm` |
| xfce4-session | git `f6e8535b698fa8ade9ba8c304920131bbf4b1b4e`, patch `xfce4-session-f6e8535b-broadway.patch` | `COPYING` GPL-2.0. Most files GPL-2.0-or-later, but `xfce4-session/xfsm-error.c` and `.h` (built, listed in `xfce4-session/meson.build`) and `settings/*` say "version 2 of the License ONLY" | `xfce4-session.wasm`, `xfce4-session-logout.wasm` |
| xfconf | 4.21.2 tarball, SHA-256 `99aa4366...` | `COPYING` GPL-2.0 only text in the tarball. `xfconf/*.c` (client library): "GNU Lesser General Public License ... version 2 of the License ONLY". `xfconfd/*.c`, `xfconf-query`: "GNU General Public License ... version 2 of the License ONLY" | `xfconfd.wasm`, `xfconf-query.wasm`, and libxfconf in panel and session |
| libxfce4util | 4.21.0, SHA-256 `205677cb...`, tag commit `af5f49d8...` | `COPYING` Library GPL v2; headers "version 2 ... or any later version": LGPL-2.0-or-later | panel, session, xfconf |
| libxfce4ui | 4.21.9, SHA-256 `d2072e0c...`, patch `libxfce4ui-4.21.9-broadway.patch` | `COPYING` Library GPL v2; headers "Library General Public ... version 2 ... any later version" | panel, session |
| garcon, garcon-gtk | 4.21.0, SHA-256 `3acc3f6b...` | `COPYING`: "source code is licensed under the LGPLv2, while its documentation is licensed under the GFDL 1.1"; headers "version 2 ... any later version" | panel |
| libxfce4windowing | 4.20.7, SHA-256 `01320b27...`, patch `libxfce4windowing-4.20.7-broadway.patch` | `COPYING` LGPL 2.1; header "version 2.1 of the License, or any later version" | panel |
| xfce4-whiskermenu-plugin (Whisker Menu) | 2.10.1 tarball, SHA-256 `8b5a777a...`, no source change, built by `build-xfce-panel-wasm.sh` | `COPYING` GPL-2.0; `panel-plugin/plugin.cpp` "either version 2 of the License, or (at your option) any later version": GPL-2.0-or-later | `xfce4-panel.wasm` (internal plugin, in gtk-shell); `xfce4-popup-whiskermenu.wasm` (`panel-plugin/xfce4-popup-whiskermenu.cpp`) |
| xfce4-docklike-plugin (Docklike Taskbar) | 0.5.1 tarball, SHA-256 `9d7b355c...`, no source change, plus `wasm/xfce/xfce-panel-wasm/ftw.c` | `COPYING` GPL-3.0; `src/Plugin.cpp` "either version 3 of the License, or (at your option) any later version": GPL-3.0-or-later | `wrapper-2.0.wasm`, a separate session module, so no GPL-2.0-only code (xfce4-notifyd, xfconfd) shares a module with it. The module as a whole is GPL-3.0-or-later; `NOTICE.txt` says so next to `licenses/xfce4-docklike-plugin/COPYING` |
| xtrans | 1.6.0, SHA-256 `faafea16...`, patch `session-wasm/patches/xtrans-1.6.0-wasm.patch` plus `Xtranswasm.c` | `COPYING`: permission notices of The Open Group, NCR Corporation, Oracle, Keith Packard and Noah Levitt (MIT/X11 style, 121 lines) | session modules |
| libICE | 1.1.2, SHA-256 `974e4ed4...`, patch `libICE-1.1.2-wasm.patch` | `COPYING`: The Open Group permission notice (X11 style) | session modules |
| libSM | 1.2.6, SHA-256 `be7c0abd...` | `COPYING`: Oracle (MIT) and The Open Group notices | session modules |
| iceauth | 1.0.11, SHA-256 `9d633cf0...` | `COPYING`: The Open Group notice | `iceauth.wasm` |
| fastfetch | 2.71.0 tarball, SHA-256 `e71d93de...`, patch `wasm/xfce/fastfetch-wasm/patches/fastfetch-2.71.0-vibeos.patch` | `LICENSE`: MIT, Linus Dierheimer and Carter Li. Bundled `src/3rdparty/yyjson` 0.13.0: MIT (in `yyjson.h`, YaoYuan). `src/3rdparty/widecharwidth`: public domain. The sixel and display-library sources are not built (no image logos, no AMD ADL). Staged as `licenses/fastfetch/LICENSE` and `LICENSE.yyjson` (the notice from the head of `yyjson.h`) by `tooling/stage-native.mjs`, and as `/usr/share/licenses/fastfetch/` in `rootfs.data` | `fastfetch.wasm` (session runtime) |
| xfce4-taskmanager | 1.6.0 tarball, SHA-256 `29bdc784...`, patch `wasm/xfce/patches/xfce4-taskmanager-1.6.0-vibeos.patch` (Meson only: libXmu with X11, the Linux backend for Emscripten) | `COPYING` GPL-2.0; all 16 `src/*.c` "version 2 of the License, or (at your option) any later version": GPL-2.0-or-later. No X11 or libwnck code is built (`app-manager.c` and the window picker are out). Staged as `licenses/xfce4-taskmanager/COPYING` by `tooling/stage-native.mjs` | `xfce4-taskmanager.wasm` (session runtime) |
| xorgproto | 2026.1 | per-protocol `COPYING-*` files (headers only, compile time) | headers |
| GLib GDBus wasm transport | GLib above, patched by `dbus-wasm/patch-glib-dbus-wasm.py` and `session-wasm/patches/glib-2.86.0-gspawn-wasm.patch` | LGPL-2.1-or-later | `gdbus-wasm-bus.wasm`, xfconfd, panel, session |
| xfdesktop | git `37729c473382ac6bd406b5e0742d7558060e7d43`, patches `xfdesktop-37729c47-broadway.patch`, `xfdesktop-37729c47-desktop-folder-error.patch`, `xfdesktop-37729c47-accel-map-save.patch`, `xfdesktop-37729c47-settings-broadway-window.patch` | `COPYING` GPL-2.0; headers "version 2 ... or any later version" | planned |
| libyaml | 0.2.5 tarball | `License`: MIT, Ingy dot Net and Kirill Simonov | xfdesktop build |
| xfce4-settings | git `aacc6077e924fc0947b906b5a45e1d86526bb6a1`, patch `xfce4-settings-aacc6077-broadway.patch` | `COPYING` GPL-2.0 | planned |
| Tango icon theme packed into `xfce4-panel.data` and `xfce4-session.data` | Debian tango-icon-theme 0.9.0-1 | Debian `copyright`: CC0-1.0 for `*`; LGPL-2.1 for `32x32/mimetypes/application-pdf.png` and its SVGs (that PNG is in the panel rootfs) | panel, session data |
| hicolor `index.theme` | Debian hicolor-icon-theme 0.18-2 | Debian `copyright`: GPL-2+ | panel, session data |
| DejaVu, GTK schemas, upstream `.desktop` files | as above | as above (GTK schemas LGPL, `.desktop.in` files from panel and session GPL-2.0-or-later) | panel, session data |
| gperf 3.1 | build host only | GPL-3.0 (`COPYING`); generates fontconfig sources, "never enters wasm" per `build-fontconfig-wasm.sh` | not shipped |

### 2.8 Loaded at runtime from third-party servers (not in `dist/`)

Google Fonts (`src/dom/desktop.css` imports Open Sans, Inconsolata, Roboto Mono from
`fonts.googleapis.com`), v86 disk images from `i.copy.sh`, Pyodide from `cdn.jsdelivr.net`
and SpiderMonkey demo data from `mozilla-spidermonkey.github.io` (both referenced by Dusk).
vibeOS does not redistribute these files; their licenses were not checked from files.

## 3. Obligations stated by the license texts

Only what the texts in this tree say is summarized here. Section numbers refer to those texts.

### 3.1 GPL-2.0 (xfce4-panel, xfce4-session, xfconfd, xfdesktop, xfce4-settings, xfce-proof)

- Section 3: object code may be distributed only with one of (a) the complete
  corresponding machine-readable source, (b) a written offer "valid for at least three
  years, to give any third party ... a complete machine-readable copy of the corresponding
  source code", or (c) the offer received from upstream (noncommercial only, and only for
  object code received with such an offer).
- Section 3 defines complete source for an executable as "all the source code for all
  modules it contains, plus any associated interface definition files, plus the scripts
  used to control compilation and installation of the executable". For `xfce4-panel.wasm`
  that covers xfce4-panel, every statically linked library (GTK, GLib, Pango, cairo,
  libxfce4ui, and so on), the vibeOS patches and glue C files, and the build scripts,
  including the `xfce-demo/tooling` scripts and `emscripten.cross`. The system-component
  exception applies to components "normally distributed ... with the major components
  (compiler, kernel, and so on) of the operating system", "unless that component itself
  accompanies the executable"; whether Emscripten's statically linked libc qualifies is a
  question for the maintainer.
- Section 3, last paragraph: "If distribution of executable or object code is made by
  offering access to copy from a designated place, then offering equivalent access to copy
  the source code from the same place counts as distribution of the source code."
- Section 2(a): modified files must "carry prominent notices stating that you changed the
  files and the date of any change". Section 2(b): the work as a whole must be licensed "at
  no charge to all third parties under the terms of this License".
- Section 1: keep the copyright notices and give recipients a copy of the license.

### 3.2 LGPL-2.0 and LGPL-2.1 static linking (GTK, GLib, Pango, ATK, gdk-pixbuf, cairo, FriBidi, libxfce4util, libxfce4ui, garcon, libxfce4windowing, libxfconf, libxfce4panel)

- LGPL-2.1 section 6 (read from `licenses/glib/COPYING`): "You must give prominent notice
  with each copy of the work that the Library is used in it ... You must supply a copy of
  this License. If the work during execution displays copyright notices, you must include
  the copyright notice for the Library among them". Then one of: (a) source of the Library
  with changes plus the "work that uses the Library" as object code and/or source "so that
  the user can modify the Library and then relink"; (b) shared library mechanism (not
  applicable to a static wasm link); (c) a written offer valid for three years; (d) "If
  distribution of the work is made by offering access to copy from a designated place,
  offer equivalent access to copy the above specified materials from the same place"; (e)
  verify the user already has them. "For an executable, the required form of the 'work
  that uses the Library' must include any data and utility programs needed for reproducing
  the executable from it."
- LGPL-2.1 section 2(b): modified library files must carry dated change notices (same
  wording as GPL-2.0 section 2(a)).
- For cairo, the LGPL-2.1 option is the one that combines with the GPL-2.0 modules; the
  MPL-1.1 option is an alternative only for the non-GPL module.

### 3.3 GPL-3.0, LGPL-3.0 and AGPL-3.0 (Stomp, Arc theme, libcurl.js, epoxy)

- GPL-3.0 section 6(d) (read from `scripts/stomp/LICENSE`): object code may be conveyed
  from a designated place with "equivalent access to the Corresponding Source in the same
  way through the same place at no further charge". "If the place to copy the object code
  is a network server, the Corresponding Source may be on a different server ... provided
  you maintain clear directions next to the object code saying where to find the
  Corresponding Source."
- LGPL-3.0 section 4 (read from `scripts/net/LICENSE`): for a Combined Work, (a) prominent
  notice that the Library is used, (b) "Accompany the Combined Work with a copy of the GNU
  GPL and this license document", (c) include the Library's copyright notice if the work
  displays notices, (d) Minimal Corresponding Source and relinkable application code, or a
  shared library mechanism. libcurl.js itself is conveyed as object code, so GPL-3.0
  section 6 applies to it through LGPL-3.0.
- AGPL-3.0 section 13 (read from `scripts/stomp/epoxy/LICENSE`): a modified version must
  "prominently offer all users interacting with it remotely through a computer network (if
  your version supports such interaction) an opportunity to receive the Corresponding
  Source". The epoxy build is modified (patch list in `UPSTREAM`). Whether a client-side
  transport "supports such interaction" in the section 13 sense is a question for the
  maintainer; publishing the patches next to the object code satisfies section 6 either way.
- Arc theme: the preferred form for modification (`assets.svg`, `_colors.scss`) ships next
  to the PNGs, and `COPYING` and `AUTHORS` are present.

### 3.4 FreeType in GPL-2.0 modules

`licenses/freetype/LICENSE.TXT` says the two licenses are mutually exclusive and that the
FTL is "compatible to the GNU General Public License version 3, but not version 2", and
"Note that the FTL is incompatible with GPLv2 due to its advertisement clause." The GTK-only
runtime chooses the FTL. `xfce4-panel.wasm`, `xfce4-session.wasm` and other GPL-2.0
modules that link FreeType through Pango and cairo would, by that text, need the
GPL-2.0-or-later option, with `docs/GPLv2.TXT` from the FreeType tarball as the license
text. The FTL also asks for a credit in the documentation; the suggested wording is
"Portions of this software are copyright (C) <year> The FreeType Project
(www.freetype.org). All rights reserved."

### 3.5 Permissive notices (MIT, X11, BSD, ISC, Zlib, libpng, Apache-2.0)

- MIT and X11 texts (Pixman, HarfBuzz, Expat, libepoxy, libffi, Fontconfig, libICE, libSM,
  xtrans, iceauth, musl, Emscripten, xterm, isomorphic-git, chrome-tabs, libyaml): the
  copyright notice and permission notice must be included in copies or substantial
  portions; the X11 variants ask that they "appear in supporting documentation".
- BSD-2 and BSD-3 (v86, SoundManager 2, ieee754, sha.js part, Go runtime, vibeOS): binary
  redistributions must reproduce the notice "in the documentation and/or other materials
  provided with the distribution".
- Apache-2.0 (Dusk, Nova, LunaSSH, crc-32, clean-git-ref, Mbed TLS inside libcurl.wasm):
  section 4(a) give a copy of the license, 4(b) "cause any modified files to carry
  prominent notices stating that You changed the files", 4(c) keep notices, 4(d) carry a
  NOTICE file if the work has one (none was found in the npm packages).
- DejaVu (Bitstream Vera license): "The above copyright and trademark notices and this
  permission notice shall be included in all copies of one or more of the Font Software
  typefaces."
- Tango 0.9.0 per Debian: CC0-1.0 needs no notice; the LGPL-2.1 `application-pdf` icon
  needs the LGPL-2.1 text and source (the SVG is the source).

## 4. Discrepancies found

1. `NOTICE.txt` and `manifest.json` label GTK and Pango as LGPL-2.1-or-later. Their COPYING
   files are the Library GPL version 2 and the source headers say version 2 or later
   (LGPL-2.0-or-later). The label comes from `components` in `tooling/stage-native.mjs`.
2. GLib is modified. `xfce-demo/upstream/glib` has four changed tracked files
   (`gio/gthreadedresolver.c`, `gio/meson.build`, `glib/deprecated/gcompletion.c`,
   `meson.build`), applied by `xfce-demo/tooling/build-native-deps.sh` from
   `xfce-demo/patches/glib-wasm-*.patch` (six patches). `NOTICE.txt` gives only the
   upstream commit, and `SOURCE-OFFER.txt` mentions only the Broadway patches.
3. `SOURCE-OFFER.txt` points to "the vibeOS repository, directory wasm/xfce/", but `wasm/`
   is not tracked by git, so the public repository does not contain it. The GLib,
   gdk-pixbuf, libpng, libffi and zlib builds come from `xfce-demo` (prefix
   `xfce-demo/build/prefix`, cross file `xfce-demo/tooling/emscripten.cross`), which has no
   commits and no remote.
4. `manifest.json` `scripts` lists six files, but the build also runs
   `wasm/xfce/build-fontconfig-wasm.sh`, `build-harfbuzz-wasm.sh`, `build-fribidi-pango.sh`,
   `probe-atk-deps.sh`, `probe-epoxy-deps.sh`, and the `xfce-demo/tooling` scripts.
5. HarfBuzz's `src/ms-use/COPYING` (Microsoft, MIT) is referenced by the main COPYING but not
   staged.
6. The Emscripten runtime and musl notices are not in `NOTICE.txt` or `licenses/`.
7. xfconf's client library headers say "GNU Lesser General Public License ... version 2 of
   the License ONLY", but the xfconf tarball contains only the GPL-2.0 text in `COPYING`.
8. xfce4-session contains GPL-2.0-only files (`xfsm-error.c`, `settings/*`), so the
   session binaries cannot use any GPL-2.0-or-later-only option that requires version 3.
9. None of the vibeOS patches to GLib (xfce-demo), xfce4-settings or xfdesktop mentions
   vibeOS or a date in the added lines; the other patches mention vibeOS but carry no dates.
   GPL-2.0 2(a) and LGPL-2.1 2(b) ask for dated change notices in the modified files.

## 5. Gaps and recommended additions

The first audit (2026-11-22) changed no file other than this one. The list gives the exact
paths to add or change; the maintainer decides. Files under `public/native/` and
`public/dusk/` are generated, so their fixes belong in the staging scripts.

Status 2026-11-23: items 14 to 23 in 5.4 and 5.5 were worked through by adding
documentation files next to the vendored code (no vendored file was edited; one line block
was appended to `scripts/stomp/epoxy/UPSTREAM` and to `public/stomp-bookmarks/SOURCE`).
Each item below says CLOSED, PARTLY CLOSED or OPEN, with the files and the reason.
Sections 5.1 to 5.3 and 5.6 are unchanged.

### 5.1 Corresponding source (highest priority before the native runtime is public)

1. Commit `wasm/` (build scripts, patches, glue C files), `tooling/stage-native.mjs` and
   `tooling/stage-dusk.mjs`, and tag the commit that produced each deployed `manifest.json`.
2. Publish the `xfce-demo` inputs the deployed modules depend on, either as a public
   repository or by moving them into vibeOS, for example
   `wasm/xfce/deps/build-native-deps.sh`, `wasm/xfce/deps/fetch-upstream.sh`,
   `wasm/xfce/deps/install-emscripten.sh`, `wasm/xfce/deps/emscripten.cross` and
   `wasm/xfce/deps/patches/glib-wasm-*.patch`.
3. Provide the source from the same place as the binaries (GPL-2.0 section 3 last
   paragraph, LGPL-2.1 6(d), GPL-3.0 6(d)): either a source archive per release (for
   example a GitHub release asset `vibeos-native-source-<commit>.tar.xz` holding the
   upstream tarballs and checkouts at the pinned commits, the patches and the scripts), or a
   staged `public/native/SOURCE.txt` with direct links to that archive and to every
   upstream tarball. Cloudflare Pages limits files to 25 MiB, so a GTK source tarball may
   not fit as a single static file; a release asset avoids that.
4. Update `SOURCE-OFFER.txt` (generated by `tooling/stage-native.mjs`): list the GLib
   patches and the `xfce-demo` scripts, name the exact tag or archive URL, and for GPL-2.0
   modules use the section 3(b) wording "to give any third party".
5. Extend `manifest.json` `scripts` (in `tooling/stage-native.mjs`) with every script and
   patch in the build chain listed in section 4 item 4, plus the GLib patches.
6. Add dated change notices for modified upstream files (GPL-2.0 2(a), LGPL-2.1 2(b)),
   for example a `MODIFICATIONS` header in each patch under `wasm/xfce/patches/`,
   `wasm/xfce/session-wasm/patches/`, `xfce-demo/patches/`, and in the files that
   `patch-broadway-wasm.py` and `patch-glib-dbus-wasm.py` write.

### 5.2 Native runtime notices (`tooling/stage-native.mjs`)

7. Correct GTK and Pango to LGPL-2.0-or-later in `components`.
8. Stage `licenses/emscripten/LICENSE` (from `emsdk/upstream/emscripten/LICENSE`),
   `licenses/musl/COPYRIGHT` (from `system/lib/libc/musl/COPYRIGHT`), and optionally
   `licenses/llvm/LICENSE.TXT` (libc++, libc++abi, compiler-rt), and name emsdk 7.0.1 in
   `NOTICE.txt`.
9. Stage `licenses/harfbuzz/COPYING-ms-use` from `harfbuzz-10.4.0/src/ms-use/COPYING`.
10. Add the FreeType credit sentence from `FTL.TXT` to `NOTICE.txt`.
11. Say in `NOTICE.txt` that GLib is modified and by which patches.

### 5.3 Before staging the XFCE layer (`.parity/xfce-panel-wasm/www`, `.parity/xfce-session-wasm/www`)

12. A staging step equivalent to `stage-native.mjs` that writes, for example,
    `public/native/xfce/NOTICE.txt`, `public/native/xfce/SOURCE-OFFER.txt`,
    `public/native/xfce/manifest.json` and `public/native/xfce/licenses/<component>/` with:
    xfce4-panel `COPYING` and `COPYING.LIB`; xfce4-session `COPYING`; xfconf `COPYING` plus
    the LGPL version 2 text for libxfconf; libxfce4util, libxfce4ui and garcon `COPYING`;
    libxfce4windowing `COPYING`; xtrans, libICE, libSM, iceauth `COPYING`; FreeType
    `docs/GPLv2.TXT` (GPL-2.0 option, section 3.4); Tango (Debian `copyright` and the
    LGPL-2.1 text for `application-pdf`); hicolor (GPL-2.0 text and Debian `copyright`);
    DejaVu; libyaml `License`; plus every row of section 2.6.
13. Replace the single `COPYING.gtk` copy in `wasm/xfce/xfce-panel-wasm/build-xfce-panel-wasm.sh`
    (line 284) and `wasm/xfce/session-wasm/build-session-wasm.sh` (line 446) with the set
    above.

### 5.4 Vendored code without provenance or license

14. CLOSED. `scripts/net/SOURCE`: libcurl.js 0.7.5 from npm (`libcurl.js-0.7.5.tgz`),
    gitHead `2b6cff872414dd248437a9a9fe5cf84d62ecd64c` of
    `https://github.com/ading2210/libcurl.js`; `libcurl.js`, `libcurl.wasm` and `LICENSE` are
    byte-identical to the tarball. Remaining: the license texts of curl, Mbed TLS, cJSON,
    zlib, Brotli and nghttp2 inside `libcurl.wasm` are only named, with links, by
    `libcurl.js`; vendoring them (for example `scripts/net/THIRD_PARTY`) is still open.
15. CLOSED. `scripts/net/COPYING.GPL-3`: the FSF GPL-3.0 text, identical to
    `https://www.gnu.org/licenses/gpl-3.0.txt`.
16. CLOSED. `scripts/stomp/epoxy/UPSTREAM`: a block appended after the build's own output
    names `https://github.com/Fracital/powerMouse`, commit `3334f682...`,
    `deploy/epoxy/patches/`, `upstream.env`, `build.sh` and `Dockerfile`. The 36 patch paths
    match that directory exactly, and every patch applies cleanly to the pinned revisions.
    AGENTS.md says these files are replaced, not edited; if the maintainer prefers, the block
    can move into the upstream build's `UPSTREAM` output instead.
17. CLOSED with caveats. `scripts/stomp/THIRD_PARTY`: 13 npm packages found in the Stomp
    bundles' source maps (more than the 5 listed before: also tldts-core, css-tree, meriyah,
    escodegen, estraverse, esutils, set-cookie-parser, srcset; parse5 is not bundled), with
    lockfile versions and their license files. `scripts/stomp/epoxy/THIRD_PARTY`: 102 Rust
    crates from `cargo tree` on the patched sources, each with its license file (MIT chosen
    where offered), plus ring's BoringSSL notices and zstd's BSD license. OPEN parts: (a) the
    Public Suffix List compiled into tldts is MPL-2.0 upstream and its notice is not shipped;
    (b) eight crates added by the patches (ml-kem, sha3, zstd and their dependencies) are not
    in the pinned Cargo.lock, so their versions are as resolved on 2026-11-23, not
    necessarily those of the 2026-11-10 build; (c) `index.mjs` was not rebuilt to compare
    bytes.
18. PARTLY CLOSED. `scripts/v86/bios/SOURCE` with `COPYING` (GPL-3.0) and `COPYING.LESSER`
    (LGPL-3.0) from SeaBIOS rel-1.16.2 and `COPYING.LGPL-2.1` from Bochs 2.6.9; all six BIOS
    files are byte-identical to v86 `bios/` history and to Bochs 2.6.9.
    `scripts/v86/images/SOURCE` and `COPYING.GPL-2`: every image is identified and hashed
    against `i.copy.sh` or Internet Archive captures of `copy.sh/v86/images/`, with MIT and
    BSD texts for dino, bootRogue, Floppy Bird and TetrOS. OPEN: (a) GPL corresponding source
    for `linux.iso`, `linux3.iso` (Buildroot configs and sources are not published with the
    images), `freedos722.img` and `kolibri.img` (KolibriOS r6019); (b) the exact SeaBIOS tree
    of the "-dirty" 1.10 debug builds and the VGABios CVS snapshot of 2014; (c) redistribution
    rights for the images flagged in `images/SOURCE`: `windows101.img` and `msdos4.img`
    (Microsoft proprietary notices; MS-DOS 4.00 source is MIT since 2024 but coverage of this
    binary image is not established), `doof-1440.img` (id Software Doom data and Caldera
    DR-DOS files), and `os8.dsk`, `pillman.img`, `invaders.img`, `bootchess.img` (no license
    stated). These are decisions for the maintainer, not documentation gaps.
19. PARTLY CLOSED. `tango/SOURCE`, `tango/COPYING` (GPL-3.0) and `tango/CREDITS`: 3,685 of the
    3,702 PNGs are byte-identical to the Tango2 icon theme by Dindin Hernawan
    (`https://github.com/dindinG41TR3/tango2iconthemes`, commit `b188f7c9`), which is
    GPL-3.0. Note that this changes the license picture: the set is GPL-3.0 as distributed,
    not CC0 as the PNG metadata of the original Tango artwork suggests, and GPL-3.0 section
    6 asks for the Corresponding Source (the upstream SVGs, not vendored). OPEN: the 7
    wallpapers, 9 window buttons, `applications-button.png`, `vibeos.gif` and the 15 cursors
    in `tango/cursor/` have no identified origin; the maintainer has to say whether they are
    first-party.
20. PARTLY CLOSED. `public/cursors/kittydog/SOURCE`: the 23 PNGs are pixel-identical to the
    archive `Kittydog-Crystal-cursors.zip` (hash recorded), but the archive names no author
    or license and no published source was found. OPEN: origin and redistribution rights.
    `public/cursors/tango/SOURCE`: CLOSED as provenance (pixel-identical to
    `tango/cursor/*.cur`), origin open as in item 19.
21. CLOSED. `appfiles/2048/LICENSE` (MIT) and `SOURCE` (gabrielecirulli/2048 `478b6ec3`),
    `appfiles/2048/style/fonts/LICENSE` (Apache-2.0 from intel/clear-sans),
    `appfiles/tetris/LICENSE`, `appfiles/tetris/LICENSE.stats-js` (stats.js r6, MIT) and
    `SOURCE` (javascript-tetris `e5c0c42f`), `appfiles/breakout/SOURCE` (javascript-breakout
    `eed59e2a`). Each SOURCE lists the vibeOS changes to the upstream files. Remaining note:
    the Breakout mp3 samples came from freesound.org per the author; their individual
    licenses are not stated.
22. CLOSED as provenance. `public/stomp-bookmarks/SOURCE` now lists `flyinggorilla.png`
    (byte-identical to `https://pages.eli.gift/fg/TemplateData/icons/icon-192.png`). OPEN:
    no license is stated for the icon.

### 5.5 Bundled npm packages and Dusk

23. CLOSED. `public/licenses/THIRD_PARTY_NOTICES.txt`, written by hand from the
    `node_modules` license files (no generator script): 52 packages, the exact set named in
    the source maps of a scratch `astro build` with source maps enabled (14 in the main
    desktop script, 38 in the isomorphic-git chunk). clean-git-ref and unipointer publish no
    license file anywhere; ev-emitter, get-size, unidragger and draggabilly texts come from
    their upstream repositories; diff3's notices come from its source headers; pako's zlib
    notice is included. When dependencies change, the file has to be updated by hand.
24. OPEN, proposal written. `docs/DUSK_NOTICES_PROPOSAL.md` gives the text for
    `public/dusk/MODIFICATIONS.txt` (with the upstream and staged SHA-256 of the two patched
    files) and where a per-file comment would have to go. Needs a change to
    `tooling/stage-dusk.mjs`, which this pass did not edit.
25. OPEN, proposal written. The same document carries the Go LICENSE texts for
    `public/dusk/ssh/GO-LICENSE` (go1.24.4, `lunassh.wasm`, `wasm_exec.js`) and
    `public/dusk/GO-LICENSE` (go1.20.12, `esbuild.wasm` and `browser.min.js`), both copied
    from the golang/go release tags.

### 5.6 Discoverability

26. A "Source code" link in the About dialog License tab (`src/dom/xfceSettings.ts`, the
    `license` section near line 1245) to the repository tag, plus links to `/LICENSE.md`,
    `/licenses/`, `/native/session/NOTICE.txt` and `/native/session/SOURCE-OFFER.txt`.
    LGPL-2.1 section 6 asks that a work which "displays copyright notices" during execution
    include the Library's notice "as well as a reference directing the user to the copy of
    this License"; the About dialog shows the vibeOS copyright line.
27. Optionally a top-level index `public/THIRD_PARTY.txt` that only points to the notice
    files next to each component (AGENTS.md keeps attribution next to the code and out of
    `README.md`).

## 6. Open questions for the maintainer

- Whether the GPL-2.0 system-component exception covers Emscripten's statically linked libc
  and runtime, or whether emsdk 7.0.1 must be part of the source offer (naming the version
  is cheap either way).
- Whether the "vibeOS repository issue tracker" offer in `SOURCE-OFFER.txt` is acceptable
  as the written offer, given that `xfce-demo` is not public.
- AGPL-3.0 section 13 applicability to the client-side epoxy transport.
- The license of the xfconf client library ("Lesser ... version 2 ONLY"): which text to ship.
- Redistribution rights for `windows101.img` and `msdos4.img` (Microsoft proprietary
  notices in the images), `doof-1440.img`, and the v86 images without a stated license
  (`os8.dsk`, `pillman.img`, `invaders.img`, `bootchess.img`); see
  `scripts/v86/images/SOURCE` (updated 2026-11-23: provenance of every image is now
  recorded there).
- GPL corresponding source for `linux.iso`, `linux3.iso`, `freedos722.img` and `kolibri.img`.
- Origin and rights for the Kittydog cursors, the wallpapers, window buttons and cursors in
  `tango/` (see `tango/SOURCE`, section 2), the Flying Gorilla icon, and the third-party
  logos in `public/stomp-bookmarks/icons/` and `public/icons/youtube.svg` (trademark use
  rather than copyright license).
- The `tango/` icons are GPL-3.0 (Tango2, 2026-11-23 finding): whether to ship or link the
  upstream SVG sources as Corresponding Source.
- The Public Suffix List (MPL-2.0) compiled into tldts inside the Stomp service worker.
- Whether first-party TypeScript that follows upstream GPL sources closely (for example
  `src/dom/panelPlugins.ts`: "Geometry follows panel/panel-window.c ... plugin management
  follows panel-application.c", `src/dom/panelBuiltins.ts`, and the source maps in
  `docs/*_SOURCE.md`) contains copied code or strings, which would affect its BSD-3-Clause
  licensing. This audit did not compare that code with upstream.
- `src/dom/gtkTheme.ts` evaluates palette values from Arc's `_colors.scss` (GPL-3.0) at
  runtime from the vendored file; whether any derived values are hard-coded in first-party
  CSS was not checked.
- Streaming larger v86 systems from `i.copy.sh` through the vibeOS relay: vibeOS does not
  host those images, but it serves them to users.
- Which isomorphic-git dependencies survive tree shaking: answered 2026-11-23 from source
  maps (section 2.4).

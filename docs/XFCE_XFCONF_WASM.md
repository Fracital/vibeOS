# Real upstream Xfconf WebAssembly dependency

Status: November 22, 2026. The **actual upstream** Xfconf library,
command-line client and daemon sources compile to Emscripten wasm32.
The command-line client executes, but a functioning browser D-Bus
service has **not** been implemented.

The verified upstream source is
[Xfconf 4.21.2](https://archive.xfce.org/src/xfce/xfconf/4.21/xfconf-4.21.2.tar.xz)
(project Meson license: GPL-2.0-or-later), release archive SHA-256
`99aa4366e909ba7b9f746aba48b610b9e9d2933aeb283c7fa5f37a7c3dc7a3a6`.
The existing GLib/GObject/GIO 2.86.0 target prefix is required.

From vibeOS:

```bash
bash wasm/xfce/probe-xfconf-wasm.sh
```

This script builds upstream libxfce4util 4.21.0 in a disposable target
prefix, verifies the Xfconf archive SHA-256, then cross-configures
and compiles Xfconf against only those wasm32 libraries. It creates:

- Real `libxfconf-0.a` target archive with `libxfconf-0.pc`.
- Actual upstream `xfconf-query.js` and `xfconf-query.wasm`.
- Actual upstream `xfconfd.js` and `xfconfd.wasm`.

The executable CLI smoke uses Emscripten Node 24, asserting that
`xfconf-query --version` reports 4.21.2 and `--help` exposes the
channel/property options. It runs the daemon in a bounded probe
and saves its output separately, without treating a binary's
successful compilation as proof of a functional configuration service.

The daemon originally crashed in GObject type initialization because
upstream callbacks have function-pointer signatures that native
ABI rules tolerate but strict WebAssembly indirect calls reject.
Linking with Emscripten
`-sEMULATE_FUNCTION_POINTER_CASTS=1` advances the executable past
that fault. The resulting daemon now reaches session D-Bus setup
and fails because a message bus/machine-id is unavailable within
Emscripten's virtual filesystem. Verified diagnostic from Node:

```text
Xfconfd failed to start: Cannot spawn a message bus without a machine-id
```

That is an actual unmet service/browser runtime requirement. It is
not addressed by creating a fake machine-id file alone: a session
message bus, host bridge, storage semantics, client callbacks and
process lifetime coordination remain necessary. The cast
compatibility flag also requires performance and correctness auditing.

The script writes only to a new temporary build directory and leaves
the sibling xfce-demo tracked checkout unchanged. No native XFCE
panel/session executable or interactive display is claimed.

# vibeOS: the VTE widget demo (vte-demo.c), configured by
# wasm/xfce/terminal-wasm/build-vte-terminal.sh against the static VTE of
# .parity/terminal-wasm/prefix and GTK 3 Broadway, then relinked for a Web
# Worker from this link command.
project('vte-demo', 'c', version: '1')
executable('vte-demo', 'vte-demo.c',
  dependencies: [dependency('gtk+-3.0'), dependency('vte-2.91')])

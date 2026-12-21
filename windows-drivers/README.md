# vibeOS guest drivers

Source-only Windows kernel miniport drivers for emulated PCI hardware in vibeOS that currently lacks a dedicated guest driver. No compiled binaries are stored in this directory.

## Drivers

| Directory | Driver binary | Target hardware | PCI slot | Class GUID | Current status |
| --- | --- | --- | --- | --- | --- |
| `ac97/` | `vibeac97.sys` | Intel 82801AA (ICH) AC'97 Audio (`8086:2415`, subsys `8086:2415`, rev `01`, class `040100`) | `00:06.0` | `{4d36e96c-e325-11ce-bfc1-08002be10318}` (`MEDIA`) | Compiles to x86 `.o` under mingw-w64; unlinked and untested in guest |
| `bochs-vbe/` | `vibevbe.sys` | Bochs/QEMU VBE Display (`1234:1111`, subsys `1AF4:1100`, rev `02`, class `030000`) | `00:02.0` | `{4d36e968-e325-11ce-bfc1-08002be10318}` (`Display`) | Compiles to x86 `.o` under mingw-w64; unlinked and untested in guest |

## `ac97/` (Intel ICH AC'97 audio miniport)

Matches the register contract in `rust/crates/vibe-dev/src/ac97.rs`:

- BAR0 (`0xC500`, 256 bytes I/O): Native Audio Mixer (NAM)
- BAR1 (`0xC600`, 64 bytes I/O): Native Audio Bus Master (NABM)
- Interrupt: `INTA#` (default IRQ 11, shared level-triggered)
- Codec: SigmaTel STAC9700 compatible (`0x8384:0x7600`) with Variable Rate Audio (VRA)

Files in `ac97/`:

- `vibeac97.inf`: INF matching `PCI\VEN_8086&DEV_2415` (plus `SUBSYS`, `REV`, and `CC_040100` IDs) for `NTx86` and `NTamd64`.
- `vibeac97.h`: Register offsets, BDL entry structure, private IOCTLs, device extension, and prototypes.
- `vibeac97.c`: WDM driver (`DriverEntry`, `VibeAc97AddDevice`, `VibeAc97Unload`, `VibeAc97StartIo`, `VibeAc97DispatchPnP`, `VibeAc97DispatchPower`, `VibeAc97DispatchCreateClose`, `VibeAc97DispatchDeviceControl`, `VibeAc97Isr`, `VibeAc97DpcForIsr`, codec init, sample rate, volume, and BDL DMA helpers).
- `Sources` and `DIRS`: Classic WDK build definitions.

Note: `vibeac97.sys` is a standalone WDM miniport (not a `portcls.sys` `IMiniportWavePci` COM object) so it does not collide with Windows XP's inbox `ac97intc.sys`. To install it in a guest you need `vibeac97.inf`, the built `vibeac97.sys`, and (for signed installs) `vibeac97.cat`. Inbox `ks.inf`, `wdmaudio.inf`, and `wdmaud.drv` come from Windows.

## `bochs-vbe/` (Bochs/QEMU VBE display miniport)

Matches the register and BAR contract in `rust/crates/vibe-dev/src/svga.rs` and `rust/crates/vibe-dev/src/pci.rs`:

- BAR0 (default `0xE0000000`, prefetchable): Linear Framebuffer (LFB)
- BAR2 (default `0xFEBD0000`, 4 KiB MMIO): EDID at offset `0x000`, DISPI registers at offset `0x500`
- Fallback I/O ports: `0x01CE` (DISPI index) and `0x01CF` (DISPI data)
- Mode limits: up to `2560x1600` at 32 bpp

Files in `bochs-vbe/`:

- `vibevbe.inf`: INF matching `PCI\VEN_1234&DEV_1111` (plus `SUBSYS`, `REV`, and `CC_030000` IDs) for `NTx86` and `NTamd64`.
- `vibevbe.h`: DISPI register definitions, mode struct, device extension, and miniport prototypes.
- `vibevbe.c`: XPDM video miniport (`DriverEntry`, `VibeVbeFindAdapter`, `VibeVbeInitialize`, `VibeVbeStartIO`, `VibeVbeResetHw`, `VibeVbeGetPowerState`, `VibeVbeSetPowerState`, `VibeVbeGetChildDescriptor`).
- `Sources` and `DIRS`: Classic WDK build definitions.

To install it in a guest you need `vibevbe.inf`, the built `vibevbe.sys`, and (for signed installs) `vibevbe.cat`. It uses Windows' inbox `framebuf.dll` as the GDI display driver (`InstalledDisplayDrivers = "framebuf"`).

## Validation

Run the repository check script to verify both INFs parse, reference the correct class GUIDs, and match the PCI hardware IDs exposed by `rust/crates/vibe-dev/src/`:

```sh
npm run check:drivers
```

See `BUILD.md` for toolchain requirements and compile commands.

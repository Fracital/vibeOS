//! vibe-dev: the vibeDOS PC as a native machine. Each device is a port of the TypeScript
//! model in src/dos/ with the same register behavior and the same snapshot state, so a
//! VDS1 snapshot saved in the browser resumes here.

pub mod ac97;
pub mod acpi;
pub mod ahci;
pub mod apic;
pub mod audio;
pub mod bios;
pub mod clock;
pub mod device;
pub mod disk;
pub mod display;
pub mod display_resize;
pub mod dma;
pub mod dos_extenders;
pub mod dos_kernel;
pub mod e1000;
pub mod gpu_cmd;
pub mod guest_mouse_sync;
pub mod guest_windows;
pub mod hle64;
pub mod hpet;
pub mod hyperv;
pub mod ide;
pub mod live_rust_replace;
pub mod machine;
pub mod memory;
pub mod mouse;
pub mod ne2000;
pub mod paravirt_input;
pub mod pci;
pub mod pool;
pub mod profiler;
pub mod pv_hypervisor;
pub mod ram;
pub mod raster;
pub mod seamless_bridge;
pub mod serial_mouse;
pub mod snapshot;
pub mod svga;
pub mod ud_intercept;
pub mod usb_audio;
pub mod usb_tablet;
pub mod vbox_vmmdev;
pub mod vga;
pub mod vibe_sync_drive;
pub mod virtio_balloon;
pub mod virtual_fat;
pub mod win30_display_resize;
pub mod win32k_hle;
pub mod wisp_net;

pub use live_rust_replace::{CB_RUST_REPLACE, LiveRustReplacer, PatchedExport, ReplaceKind, RustReplaceTelemetry};
pub use machine::{ColdBootConfig, Machine, MachineConfig};
pub use mouse::modern_mouse_sync;
pub use profiler::Profiler;
pub use ud_intercept::{UdInterceptTelemetry, UdInterceptor, UdRecord};

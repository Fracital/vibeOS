// Direct inline 16-bit execution host for vibeDOS.
// Eliminates the separate NTVDM OS layer and console window creation by running
// 16-bit real-mode code directly against flat RAM with an optional video callback.

use crate::bios::{BufferConsole, Console, KeyEvent, VRAM_BASE};
use crate::vfs::{MemoryVfs, Vfs};
use crate::Machine;

pub const GRAPHICS_VRAM_BASE: usize = 0xA0000;
pub const GRAPHICS_VRAM_LEN: usize = 0x10000;

/// Configuration for direct inline 16-bit execution.
#[derive(Debug, Clone, Copy)]
pub struct Direct16BitConfig {
    /// Suppresses creation of any visible NTVDM console window (default: true).
    pub headless_console: bool,
    /// Routes BIOS text output directly into flat VRAM at 0xB8000 (default: true).
    pub direct_vram: bool,
    /// CPU cycle budget per timer tick slice.
    pub slice_cycles: u64,
    /// Emits video callbacks when VRAM or video mode changes during inline execution.
    pub emit_video_callbacks: bool,
}

impl Default for Direct16BitConfig {
    fn default() -> Self {
        Self {
            headless_console: true,
            direct_vram: true,
            slice_cycles: 262_144,
            emit_video_callbacks: true,
        }
    }
}

/// Zero-copy view of the 16-bit guest's flat video memory.
#[derive(Debug, Clone, Copy)]
pub struct DirectVideoFrame<'a> {
    pub mode: u8,
    pub cols: u8,
    pub rows: u8,
    pub cursor_col: u8,
    pub cursor_row: u8,
    pub is_graphics: bool,
    pub vram: &'a [u8],
}

/// Summary returned after an inline direct 16-bit run.
#[derive(Debug, Clone)]
pub struct Direct16BitResult {
    pub exit_code: u8,
    pub exited: bool,
    pub halted: bool,
    pub instructions: u64,
    pub cycles: u64,
    pub headless_console: bool,
    pub console_output: Vec<u8>,
    pub vram_text: String,
}

pub type DirectVideoCallback = Box<dyn FnMut(DirectVideoFrame<'_>)>;

/// Returns the active video memory slice directly from flat 16-bit RAM.
pub fn active_vram_slice(ram: &[u8], mode: u8, cols: u8, rows: u8) -> (&[u8], bool) {
    let is_graphics = mode >= 0x04 && mode != 0x07;
    if is_graphics {
        let end = (GRAPHICS_VRAM_BASE + GRAPHICS_VRAM_LEN).min(ram.len());
        (&ram[GRAPHICS_VRAM_BASE..end], true)
    } else {
        let byte_len = (cols as usize).saturating_mul(rows as usize).saturating_mul(2);
        let end = (VRAM_BASE + byte_len).min(ram.len());
        (&ram[VRAM_BASE..end], false)
    }
}

fn fnv1a_bytes(data: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in data {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Direct inline 16-bit host that integrates 8086/186/286 execution straight into vibeDOS
/// without spawning an NTVDM subsystem process or console window.
pub struct Direct16BitHost<V: Vfs = MemoryVfs> {
    pub machine: Machine<V, BufferConsole>,
    pub config: Direct16BitConfig,
    pub headless_console: bool,
    video_callback: Option<DirectVideoCallback>,
    last_vram_hash: u64,
    last_video_mode: u8,
}

impl Direct16BitHost<MemoryVfs> {
    /// Creates an in-memory direct 16-bit host with `headless_console = true`.
    pub fn new_memory() -> Self {
        Self::new(MemoryVfs::new())
    }
}

impl<V: Vfs> Direct16BitHost<V> {
    /// Creates a direct 16-bit host with default headless configuration (`headless_console = true`).
    pub fn new(vfs: V) -> Self {
        Self::with_config(vfs, Direct16BitConfig::default())
    }

    pub fn with_config(vfs: V, config: Direct16BitConfig) -> Self {
        let mut machine = Machine::new(vfs, BufferConsole::new());
        machine.bios.use_direct_vram_console = config.direct_vram;
        let (vram, _) = active_vram_slice(
            machine.cpu.ram.as_slice(),
            machine.bios.video_mode,
            machine.bios.cols,
            machine.bios.rows,
        );
        let last_vram_hash = fnv1a_bytes(vram);
        let last_video_mode = machine.bios.video_mode;
        Self {
            machine,
            config,
            headless_console: config.headless_console,
            video_callback: None,
            last_vram_hash,
            last_video_mode,
        }
    }

    /// Registers a direct framebuffer/VRAM callback invoked whenever guest video memory changes.
    pub fn set_video_callback<F>(&mut self, cb: F)
    where
        F: FnMut(DirectVideoFrame<'_>) + 'static,
    {
        self.video_callback = Some(Box::new(cb));
    }

    pub fn clear_video_callback(&mut self) {
        self.video_callback = None;
    }

    /// Direct immutable access to the 1 MiB + 64 KiB flat 16-bit address space.
    pub fn ram(&self) -> &[u8] {
        self.machine.cpu.ram.as_slice()
    }

    /// Direct mutable access to the 1 MiB + 64 KiB flat 16-bit address space.
    pub fn ram_mut(&mut self) -> &mut [u8] {
        self.machine.cpu.ram.as_mut_slice()
    }

    /// Zero-copy slice of the active guest video memory (text VRAM or Mode 13h framebuffer).
    pub fn vram_slice(&self) -> &[u8] {
        active_vram_slice(
            self.machine.cpu.ram.as_slice(),
            self.machine.bios.video_mode,
            self.machine.bios.cols,
            self.machine.bios.rows,
        )
        .0
    }

    pub fn push_input_str(&mut self, s: &str) {
        self.machine.console.push_input_str(s);
    }

    pub fn push_key(&mut self, key: KeyEvent) {
        self.machine.console.push_key(key);
    }

    pub fn load_program(
        &mut self,
        data: &[u8],
        prog_path: &str,
        cmd_tail: &str,
    ) -> Result<u16, String> {
        self.machine.bios.use_direct_vram_console = self.config.direct_vram;
        self.machine.load_program(data, prog_path, cmd_tail)
    }

    fn maybe_emit_video(&mut self, force: bool) {
        if !self.config.emit_video_callbacks {
            return;
        }
        let Some(cb) = self.video_callback.as_mut() else {
            return;
        };
        let mode = self.machine.bios.video_mode;
        let cols = self.machine.bios.cols;
        let rows = self.machine.bios.rows;
        let (vram, is_graphics) = active_vram_slice(self.machine.cpu.ram.as_slice(), mode, cols, rows);
        let hash = fnv1a_bytes(vram);
        if force || hash != self.last_vram_hash || mode != self.last_video_mode {
            self.last_vram_hash = hash;
            self.last_video_mode = mode;
            cb(DirectVideoFrame {
                mode,
                cols,
                rows,
                cursor_col: self.machine.bios.cursor_col,
                cursor_row: self.machine.bios.cursor_row,
                is_graphics,
                vram,
            });
        }
    }

    /// Executes the loaded 16-bit program inline in the current thread with zero NTVDM console
    /// window creation, streaming flat VRAM updates directly to the registered video callback.
    pub fn run_inline_direct(&mut self, max_cycles: u64) -> Direct16BitResult {
        self.machine.bios.use_direct_vram_console = self.config.direct_vram;
        let slice = self.config.slice_cycles.max(1);
        let mut executed = 0u64;
        while executed < max_cycles && !self.machine.dos.exited && !self.machine.cpu.halted {
            let chunk = (max_cycles - executed).min(slice);
            let ran = self.machine.run_slice(chunk);
            executed = executed.saturating_add(ran.max(1));
            self.machine.bios.update_timer_ticks(&mut self.machine.cpu);
            if self.machine.cpu.if_
                && self.machine.cpu.is_interrupt_hooked(0x1C)
                && !self.machine.dos.exited
                && !self.machine.cpu.halted
            {
                self.machine.cpu.external_interrupt(0x1C);
            }
            self.maybe_emit_video(false);
        }
        self.machine.console.flush();
        self.maybe_emit_video(true);

        Direct16BitResult {
            exit_code: self.machine.dos.exit_code,
            exited: self.machine.dos.exited,
            halted: self.machine.cpu.halted,
            instructions: self.machine.cpu.instructions,
            cycles: self.machine.cpu.cycles,
            headless_console: self.headless_console,
            console_output: self.machine.console.output.clone(),
            vram_text: self.machine.bios.dump_vram_text(&self.machine.cpu),
        }
    }
}

/// Runs a 16-bit COM or EXE payload directly inline without creating an NTVDM console layer.
pub fn run_inline_direct<F>(
    program: &[u8],
    prog_path: &str,
    cmd_tail: &str,
    max_cycles: u64,
    video_cb: Option<F>,
) -> Result<Direct16BitResult, String>
where
    F: FnMut(DirectVideoFrame<'_>) + 'static,
{
    let mut host = Direct16BitHost::new_memory();
    if let Some(cb) = video_cb {
        host.set_video_callback(cb);
    }
    host.load_program(program, prog_path, cmd_tail)?;
    Ok(host.run_inline_direct(max_cycles))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn test_direct_16bit_host_headless_default_and_vram_callback() {
        let mut host = Direct16BitHost::new_memory();
        assert!(host.headless_console, "headless_console must default to true");
        assert!(host.config.headless_console);
        assert!(host.config.direct_vram);

        let frames: Arc<Mutex<Vec<(u8, bool, Vec<u8>)>>> = Arc::new(Mutex::new(Vec::new()));
        let frames_cb = Arc::clone(&frames);
        host.set_video_callback(move |frame| {
            frames_cb
                .lock()
                .unwrap()
                .push((frame.mode, frame.is_graphics, frame.vram[..16].to_vec()));
        });

        // Write "OK" directly via BIOS INT 10h TTY and exit 0.
        #[rustfmt::skip]
        let code: &[u8] = &[
            0xB8, b'O', 0x0E, 0xCD, 0x10,
            0xB8, b'K', 0x0E, 0xCD, 0x10,
            0xB8, 0x00, 0x4C, 0xCD, 0x21,
        ];
        host.load_program(code, "C:\\DIRECT.COM", "").unwrap();
        let res = host.run_inline_direct(1_000_000);

        assert!(res.exited);
        assert_eq!(res.exit_code, 0);
        assert!(res.headless_console);
        assert!(res.vram_text.contains("OK"));
        assert_eq!(host.ram()[VRAM_BASE], b'O');
        assert_eq!(host.ram()[VRAM_BASE + 2], b'K');

        let recorded = frames.lock().unwrap();
        assert!(!recorded.is_empty(), "expected direct video callback invocation");
        let last = recorded.last().unwrap();
        assert_eq!(last.0, 0x03);
        assert!(!last.1);
        assert_eq!(last.2[0], b'O');
        assert_eq!(last.2[2], b'K');
    }

    #[test]
    fn test_direct_16bit_host_mode_13h_direct_framebuffer() {
        let last_pixels: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
        let cb_pixels = Arc::clone(&last_pixels);

        // Switch to Mode 13h (320x200x256), write 0x2A, 0x55 to A000:0000..0001, exit 0.
        #[rustfmt::skip]
        let code: &[u8] = &[
            0xB8, 0x13, 0x00, 0xCD, 0x10,       // INT 10h AX=0013h
            0xB8, 0x00, 0xA0, 0x8E, 0xC0,       // mov es, A000h
            0x26, 0xC6, 0x06, 0x00, 0x00, 0x2A, // mov byte ptr es:[0], 2Ah
            0x26, 0xC6, 0x06, 0x01, 0x00, 0x55, // mov byte ptr es:[1], 55h
            0xB8, 0x00, 0x4C, 0xCD, 0x21,       // exit 0
        ];

        let res = run_inline_direct(
            code,
            "C:\\GFX.COM",
            "",
            1_000_000,
            Some(move |frame: DirectVideoFrame<'_>| {
                if frame.is_graphics && frame.vram.len() >= 2 {
                    *cb_pixels.lock().unwrap() = frame.vram[..2].to_vec();
                }
            }),
        )
        .unwrap();

        assert!(res.exited);
        assert_eq!(res.exit_code, 0);
        assert!(res.headless_console);
        assert_eq!(*last_pixels.lock().unwrap(), vec![0x2A, 0x55]);
    }
}

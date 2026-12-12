//! Console host (`conhost.exe`), ConPTY/VT100 parser, `rundll32.exe` /
//! `regsvr32.exe` dispatchers, and `.reg` / `reg.exe` CLI.

pub mod conhost;
pub mod reg_cli;
pub mod rundll;
pub mod vt100;

/// 24-bit RGB color used for truecolor VT100 cells and palette resolution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RgbColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl RgbColor {
    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }
}

/// Win32 `COORD` (2D character cell coordinate).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Coord {
    pub x: i16,
    pub y: i16,
}

impl Coord {
    pub const fn new(x: i16, y: i16) -> Self {
        Self { x, y }
    }
}

/// Win32 `SMALL_RECT` (inclusive bounding rectangle in cell coordinates).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SmallRect {
    pub left: i16,
    pub top: i16,
    pub right: i16,
    pub bottom: i16,
}

impl SmallRect {
    pub const fn new(left: i16, top: i16, right: i16, bottom: i16) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }
}

pub use conhost::{
    ConsoleCell, ConsoleError, ConsoleHost, ConsoleScreenBuffer, ConsoleScreenBufferInfo,
    FocusEventRecord, InputRecord, KeyEventRecord, MenuEventRecord, MouseEventRecord,
    WindowBufferSizeRecord,
};
pub use reg_cli::{
    RegCliResult, RegDocument, RegError, RegFileFormat, RegKeyData, RegOperation, RegStore,
    RegValue, execute_reg_cli, execute_reg_cmdline, parse_reg_file, serialize_reg_file,
};
pub use rundll::{
    ComClassEntry, ComExportCall, ComRegistry, ComServerDescriptor, ComTypeLibEntry,
    RegSvr32Command, RegSvr32Result, RunDllAction, RunDllCommand, RunDllDispatcher,
    RunDllEntryPoint, RunDllError, parse_regsvr32_cmdline, parse_rundll32_cmdline,
};
pub use vt100::{Vt100Parser, VtFeedResult, VtState, xterm_256_to_rgb};

#[cfg(test)]
mod tests {
    use super::conhost::{
        ENABLE_PROCESSED_OUTPUT, ENABLE_VIRTUAL_TERMINAL_PROCESSING, ENABLE_WRAP_AT_EOL_OUTPUT,
        STD_OUTPUT_HANDLE,
    };
    use super::*;

    #[test]
    fn conhost_with_conpty_vt100_truecolor_and_osc_title() {
        let mut host = ConsoleHost::with_size(40, 10, 50);
        let _ = host.take_dirty_rows().unwrap();

        host.SetConsoleMode(
            STD_OUTPUT_HANDLE,
            ENABLE_PROCESSED_OUTPUT
                | ENABLE_WRAP_AT_EOL_OUTPUT
                | ENABLE_VIRTUAL_TERMINAL_PROCESSING,
        )
        .unwrap();

        host.WriteConsole("\x1b]2;vibeOS ConPTY\x07\x1b[2;3H\x1b[38;2;255;128;0mOK\x1b[0m")
            .unwrap();

        assert_eq!(host.get_console_title().unwrap(), "vibeOS ConPTY");
        assert_eq!(host.take_dirty_rows().unwrap(), vec![1]);

        let buf = host.active_buffer().unwrap();
        let o_cell = buf.cell(2, 1).unwrap();
        assert_eq!(o_cell.ch, 'O');
        assert_eq!(o_cell.effective_fg_rgb(), RgbColor::new(255, 128, 0));
    }

    #[test]
    fn regsvr32_sync_export_and_reg_query_roundtrip() {
        let mut com = ComRegistry::new();
        com.register_server_descriptor(ComServerDescriptor {
            dll_name: "demo.dll".to_string(),
            classes: vec![ComClassEntry {
                clsid: "{11111111-2222-3333-4444-555555555555}".to_string(),
                prog_id: Some("Vibe.Demo".to_string()),
                inproc_server32: r"C:\Windows\System32\demo.dll".to_string(),
                threading_model: "Apartment".to_string(),
                description: "Demo COM Class".to_string(),
            }],
            typelibs: Vec::new(),
            supports_dll_install: false,
        });

        com.execute_regsvr32_cmdline("regsvr32 /s demo.dll")
            .unwrap();

        let mut store = RegStore::new();
        com.sync_to_reg_store(&mut store);

        let exp = execute_reg_cmdline(&mut store, "reg export HKCR\\Vibe.Demo demo.reg", None)
            .unwrap();
        assert_eq!(exp.exit_code, 0);
        let exported = exp.exported_content.unwrap();
        assert!(exported.contains("{11111111-2222-3333-4444-555555555555}"));

        let mut imported_store = RegStore::new();
        let imp = execute_reg_cmdline(&mut imported_store, "reg import demo.reg", Some(&exported))
            .unwrap();
        assert_eq!(imp.exit_code, 0);

        let q = execute_reg_cmdline(&mut imported_store, "reg query HKCR\\Vibe.Demo\\CLSID /ve", None)
            .unwrap();
        assert_eq!(q.exit_code, 0);
        assert!(q.stdout.contains("{11111111-2222-3333-4444-555555555555}"));
    }
}

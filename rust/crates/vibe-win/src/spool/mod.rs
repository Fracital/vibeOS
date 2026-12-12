//! Print Spooler (`spoolsv.exe` / `winspool.drv`), Windows Event Log (`EventLog` /
//! `wevtapi.dll`), Windows Error Reporting (`werfault.exe` / `drwtsn32.exe`), and
//! Minidump / Stack Walker (`dbghelp.dll`).
//!
//! Pure-Rust, zero-dependency implementation targeting both `x86_64` and
//! `wasm32-unknown-unknown`.

#![allow(dead_code)]

pub mod dbghelp;
pub mod eventlog;
pub mod spoolsv;
pub mod werfault;

pub use dbghelp::{
    MINIDUMP_NORMAL, MINIDUMP_SIGNATURE, MINIDUMP_VERSION, MinidumpDirectoryEntry,
    MinidumpExceptionInfo, MinidumpHeader, MinidumpMemoryRange, MinidumpModuleInfo, MinidumpSpec,
    MinidumpSystemInfo, MinidumpThreadInfo, ResolvedSymbol, StackFrameX86, SymbolEntry,
    SymbolTable, parse_minidump_directory, parse_minidump_header, stack_walk_x86, write_minidump,
};
pub use eventlog::{
    DEFAULT_CHANNEL_CAPACITY, EVENTLOG_BACKWARDS_READ, EVENTLOG_FORWARDS_READ, EVENTLOG_SEEK_READ,
    EVENTLOG_SEQUENTIAL_READ, EVT_SIGNATURE, EventChannel, EventLevel, EventLogError,
    EventLogHandle, EventLogResult, EventLogService, EventRecord, EventSourceHandle,
};
pub use spoolsv::{
    ColorMode, DevMode, DocInfo, JobStatus, Orientation, PRINTER_ENUM_DEFAULT, PRINTER_ENUM_LOCAL,
    PaperSize, PrintJob, PrintSpooler, PrinterHandle, PrinterInfo, PrinterOutputFormat,
    SpoolerError, SpoolerResult, synthesize_pdf,
};
pub use werfault::{
    CrashContext, CrashReport, CrashReporterEra, EXCEPTION_ACCESS_VIOLATION, EXCEPTION_BREAKPOINT,
    EXCEPTION_ILLEGAL_INSTRUCTION, EXCEPTION_IN_PAGE_ERROR, EXCEPTION_INT_DIVIDE_BY_ZERO,
    EXCEPTION_PRIV_INSTRUCTION, EXCEPTION_STACK_OVERFLOW, ExceptionCatalogEntry, X86Registers,
    compute_bucket_id, exception_catalog, format_fault_summary, generate_crash_report,
    lookup_exception,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn end_to_end_crash_to_minidump_eventlog_and_pdf_print() {
        // 1. Walk a small stack with symbols
        let mut syms = SymbolTable::new();
        syms.add_symbol("app.exe", "BuggyFunc", 0x0040_1000, 0x80);
        syms.add_symbol("app.exe", "WinMain", 0x0040_2000, 0x100);
        let frames = stack_walk_x86(0x0040_1020, 0x0012_FF00, None, 8, Some(&syms), |addr| {
            match addr {
                0x0012_FF00 => Some(0),
                0x0012_FF04 => Some(0x0040_2040),
                _ => None,
            }
        });
        assert_eq!(frames.len(), 2);

        // 2. Generate WER crash report
        let mut ctx = CrashContext::new(
            CrashReporterEra::Win11,
            "app.exe",
            "app.exe",
            0x0000_1020,
            EXCEPTION_ACCESS_VIOLATION,
        );
        ctx.exception_parameters = vec![1, 0x0000_0004];
        ctx.stack_frames = frames
            .iter()
            .filter_map(|f| f.symbol.as_ref().map(|s| s.to_string()))
            .collect();
        let report = generate_crash_report(&ctx);
        assert_eq!(report.reporter_exe, "werfault.exe");

        // 3. Write MDMP minidump
        let dump = write_minidump(&MinidumpSpec {
            timestamp: 1_700_000_500,
            exception: Some(MinidumpExceptionInfo {
                thread_id: ctx.thread_id,
                exception_code: ctx.exception_code,
                exception_flags: 0,
                exception_address: ctx.exception_address,
                parameters: ctx.exception_parameters.clone(),
                registers: ctx.registers,
            }),
            ..MinidumpSpec::default()
        });
        assert_eq!(parse_minidump_header(&dump).unwrap().signature, MINIDUMP_SIGNATURE);

        // 4. Record crash in Application Event Log (Event ID 1000)
        let mut evt = EventLogService::new("VIBEOS-11");
        let src = evt
            .register_event_source("Application", "Application Error")
            .unwrap();
        let str_refs: Vec<&str> = report.event_log_strings.iter().map(|s| s.as_str()).collect();
        let rec_id = evt
            .report_event(
                src,
                EventLevel::Error,
                100,
                1000,
                1_700_000_500,
                None,
                &str_refs,
                &dump[..32],
            )
            .unwrap();
        assert_eq!(rec_id, 1);

        let queried = evt
            .evt_query("Application", "*[System[EventID=1000 and Level=2]]")
            .unwrap();
        assert_eq!(queried.len(), 1);

        // 5. Print the crash report to PDF via spoolsv
        let mut spooler = PrintSpooler::new();
        let h = spooler.open_printer("Microsoft Print to PDF", None).unwrap();
        let job_id = spooler
            .start_doc_printer(h, DocInfo::new("Crash Report"))
            .unwrap();
        spooler
            .write_printer(h, report.report_text.as_bytes())
            .unwrap();
        spooler.end_doc_printer(h).unwrap();
        let pdf = spooler.get_job_pdf(job_id).unwrap();
        assert!(pdf.starts_with(b"%PDF-1.4\n"));
        assert!(pdf.ends_with(b"%%EOF\n"));
    }
}

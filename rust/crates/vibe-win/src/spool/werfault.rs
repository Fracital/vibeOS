//! `werfault.exe` (Vista/7/8.1/10/11 Windows Error Reporting) and `drwtsn32.exe`
//! (NT/2000/XP Dr. Watson) crash reporting engine.
//!
//! Includes the Win32/NT exception code catalog, deterministic Watson/WER bucket ID
//! hashing, register dump formatting, and era-accurate crash report generation.

use std::fmt::Write as _;

// ---------------------------------------------------------------------------
// Win32 / NT Exception Code Constants
// ---------------------------------------------------------------------------

pub const EXCEPTION_GUARD_PAGE: u32 = 0x8000_0001;
pub const EXCEPTION_DATATYPE_MISALIGNMENT: u32 = 0x8000_0002;
pub const EXCEPTION_BREAKPOINT: u32 = 0x8000_0003;
pub const EXCEPTION_SINGLE_STEP: u32 = 0x8000_0004;

pub const EXCEPTION_ACCESS_VIOLATION: u32 = 0xC000_0005;
pub const EXCEPTION_IN_PAGE_ERROR: u32 = 0xC000_0006;
pub const EXCEPTION_INVALID_HANDLE: u32 = 0xC000_0008;
pub const EXCEPTION_ILLEGAL_INSTRUCTION: u32 = 0xC000_001D;
pub const EXCEPTION_NONCONTINUABLE_EXCEPTION: u32 = 0xC000_0025;
pub const EXCEPTION_INVALID_DISPOSITION: u32 = 0xC000_0026;
pub const EXCEPTION_ARRAY_BOUNDS_EXCEEDED: u32 = 0xC000_008C;
pub const EXCEPTION_FLT_DENORMAL_OPERAND: u32 = 0xC000_008D;
pub const EXCEPTION_FLT_DIVIDE_BY_ZERO: u32 = 0xC000_008E;
pub const EXCEPTION_FLT_INEXACT_RESULT: u32 = 0xC000_008F;
pub const EXCEPTION_FLT_INVALID_OPERATION: u32 = 0xC000_0090;
pub const EXCEPTION_FLT_OVERFLOW: u32 = 0xC000_0091;
pub const EXCEPTION_FLT_STACK_CHECK: u32 = 0xC000_0092;
pub const EXCEPTION_FLT_UNDERFLOW: u32 = 0xC000_0093;
pub const EXCEPTION_INT_DIVIDE_BY_ZERO: u32 = 0xC000_0094;
pub const EXCEPTION_INT_OVERFLOW: u32 = 0xC000_0095;
pub const EXCEPTION_PRIV_INSTRUCTION: u32 = 0xC000_0096;
pub const EXCEPTION_STACK_OVERFLOW: u32 = 0xC000_00FD;
pub const STATUS_HEAP_CORRUPTION: u32 = 0xC000_0374;
pub const STATUS_STACK_BUFFER_OVERRUN: u32 = 0xC000_0409;

// ---------------------------------------------------------------------------
// Exception Catalog
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExceptionCatalogEntry {
    pub code: u32,
    pub symbol: &'static str,
    pub description: &'static str,
    pub is_fatal: bool,
}

const EXCEPTION_CATALOG: &[ExceptionCatalogEntry] = &[
    ExceptionCatalogEntry {
        code: EXCEPTION_ACCESS_VIOLATION,
        symbol: "ACCESS_VIOLATION",
        description: "The instruction referenced memory that could not be accessed",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_IN_PAGE_ERROR,
        symbol: "IN_PAGE_ERROR",
        description: "A required page could not be read from the paging file or image",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_ILLEGAL_INSTRUCTION,
        symbol: "ILLEGAL_INSTRUCTION",
        description: "The thread attempted to execute an invalid or undefined opcode",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_INT_DIVIDE_BY_ZERO,
        symbol: "INT_DIVIDE_BY_ZERO",
        description: "The thread attempted to divide an integer value by zero",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_INT_OVERFLOW,
        symbol: "INT_OVERFLOW",
        description: "The result of an integer operation caused a carry out of the most significant bit",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_STACK_OVERFLOW,
        symbol: "STACK_OVERFLOW",
        description: "The thread used up its stack",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_BREAKPOINT,
        symbol: "BREAKPOINT",
        description: "A breakpoint was encountered",
        is_fatal: false,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_SINGLE_STEP,
        symbol: "SINGLE_STEP",
        description: "A trace trap or single-instruction mechanism signaled one instruction executed",
        is_fatal: false,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_PRIV_INSTRUCTION,
        symbol: "PRIV_INSTRUCTION",
        description: "The thread attempted to execute a privileged instruction in user mode",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_DATATYPE_MISALIGNMENT,
        symbol: "DATATYPE_MISALIGNMENT",
        description: "The thread attempted to read or write misaligned data",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_ARRAY_BOUNDS_EXCEEDED,
        symbol: "ARRAY_BOUNDS_EXCEEDED",
        description: "The thread attempted to access an array element that is out of bounds",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_FLT_DENORMAL_OPERAND,
        symbol: "FLT_DENORMAL_OPERAND",
        description: "One of the operands in a floating-point operation is denormal",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_FLT_DIVIDE_BY_ZERO,
        symbol: "FLT_DIVIDE_BY_ZERO",
        description: "The thread attempted to divide a floating-point value by zero",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_FLT_INEXACT_RESULT,
        symbol: "FLT_INEXACT_RESULT",
        description: "The result of a floating-point operation cannot be represented exactly",
        is_fatal: false,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_FLT_INVALID_OPERATION,
        symbol: "FLT_INVALID_OPERATION",
        description: "An invalid floating-point operation was attempted",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_FLT_OVERFLOW,
        symbol: "FLT_OVERFLOW",
        description: "The exponent of a floating-point operation exceeded the allowed magnitude",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_FLT_STACK_CHECK,
        symbol: "FLT_STACK_CHECK",
        description: "The x87 floating-point stack overflowed or underflowed",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_FLT_UNDERFLOW,
        symbol: "FLT_UNDERFLOW",
        description: "The exponent of a floating-point operation fell below the allowed magnitude",
        is_fatal: false,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_GUARD_PAGE,
        symbol: "GUARD_PAGE",
        description: "A guard page was accessed",
        is_fatal: false,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_INVALID_HANDLE,
        symbol: "INVALID_HANDLE",
        description: "An invalid handle was specified",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_NONCONTINUABLE_EXCEPTION,
        symbol: "NONCONTINUABLE_EXCEPTION",
        description: "The thread attempted to continue execution after a noncontinuable exception",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: EXCEPTION_INVALID_DISPOSITION,
        symbol: "INVALID_DISPOSITION",
        description: "An exception handler returned an invalid disposition to the dispatcher",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: STATUS_HEAP_CORRUPTION,
        symbol: "HEAP_CORRUPTION",
        description: "A heap has been corrupted",
        is_fatal: true,
    },
    ExceptionCatalogEntry {
        code: STATUS_STACK_BUFFER_OVERRUN,
        symbol: "STACK_BUFFER_OVERRUN",
        description: "The system detected an overrun of a stack-based buffer (fast-fail)",
        is_fatal: true,
    },
];

/// Looks up a Win32/NT exception code in the catalog.
pub fn lookup_exception(code: u32) -> ExceptionCatalogEntry {
    for entry in EXCEPTION_CATALOG {
        if entry.code == code {
            return *entry;
        }
    }
    ExceptionCatalogEntry {
        code,
        symbol: "UNKNOWN_EXCEPTION",
        description: "An unhandled exception occurred",
        is_fatal: true,
    }
}

/// Returns the entire static exception catalog.
pub fn exception_catalog() -> &'static [ExceptionCatalogEntry] {
    EXCEPTION_CATALOG
}

// ---------------------------------------------------------------------------
// Era, Register Context, and Crash Input
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CrashReporterEra {
    Nt4,
    Win2000,
    WinXp,
    Vista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl CrashReporterEra {
    /// Returns the executable name responsible for crash reporting in this Windows era.
    pub const fn reporter_exe(self) -> &'static str {
        match self {
            Self::Nt4 | Self::Win2000 | Self::WinXp => "drwtsn32.exe",
            Self::Vista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => "werfault.exe",
        }
    }

    pub const fn is_dr_watson(self) -> bool {
        matches!(self, Self::Nt4 | Self::Win2000 | Self::WinXp)
    }

    pub const fn default_os_version(self) -> &'static str {
        match self {
            Self::Nt4 => "4.0.1381",
            Self::Win2000 => "5.0.2195",
            Self::WinXp => "5.1.2600",
            Self::Vista => "6.0.6002",
            Self::Win7 => "6.1.7601",
            Self::Win81 => "6.3.9600",
            Self::Win10 => "10.0.19045",
            Self::Win11 => "10.0.22631",
        }
    }
}

/// x86 (32-bit) register dump used in Dr. Watson and WER crash reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct X86Registers {
    pub eax: u32,
    pub ebx: u32,
    pub ecx: u32,
    pub edx: u32,
    pub esi: u32,
    pub edi: u32,
    pub ebp: u32,
    pub esp: u32,
    pub eip: u32,
    pub eflags: u32,
    pub cs: u16,
    pub ds: u16,
    pub es: u16,
    pub fs: u16,
    pub gs: u16,
    pub ss: u16,
}

impl X86Registers {
    pub fn format_dump(&self) -> String {
        format!(
            "eax={:08x} ebx={:08x} ecx={:08x} edx={:08x} esi={:08x} edi={:08x}\n\
             eip={:08x} esp={:08x} ebp={:08x} eflags={:08x}\n\
             cs={:04x} ss={:04x} ds={:04x} es={:04x} fs={:04x} gs={:04x}",
            self.eax,
            self.ebx,
            self.ecx,
            self.edx,
            self.esi,
            self.edi,
            self.eip,
            self.esp,
            self.ebp,
            self.eflags,
            self.cs,
            self.ss,
            self.ds,
            self.es,
            self.fs,
            self.gs,
        )
    }
}

/// Complete crash context supplied to `generate_crash_report`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CrashContext {
    pub era: CrashReporterEra,
    pub app_name: String,
    pub app_version: String,
    pub app_timestamp: u32,
    pub faulting_module: String,
    pub module_version: String,
    pub module_timestamp: u32,
    pub fault_offset: u64,
    pub exception_code: u32,
    pub exception_address: u64,
    /// For `ACCESS_VIOLATION`: `[access_type (0=read, 1=write, 8=DEP), target_address]`.
    pub exception_parameters: Vec<u64>,
    pub process_id: u32,
    pub thread_id: u32,
    pub registers: X86Registers,
    pub stack_frames: Vec<String>,
    pub timestamp_utc: u64,
}

impl CrashContext {
    pub fn new(
        era: CrashReporterEra,
        app_name: impl Into<String>,
        faulting_module: impl Into<String>,
        fault_offset: u64,
        exception_code: u32,
    ) -> Self {
        Self {
            era,
            app_name: app_name.into(),
            app_version: "1.0.0.0".to_string(),
            app_timestamp: 0,
            faulting_module: faulting_module.into(),
            module_version: "1.0.0.0".to_string(),
            module_timestamp: 0,
            fault_offset,
            exception_code,
            exception_address: fault_offset,
            exception_parameters: Vec::new(),
            process_id: 1000,
            thread_id: 1004,
            registers: X86Registers::default(),
            stack_frames: Vec::new(),
            timestamp_utc: 0,
        }
    }
}

/// Generated crash report artifact from `drwtsn32.exe` or `werfault.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CrashReport {
    pub era: CrashReporterEra,
    pub reporter_exe: &'static str,
    pub bucket_id: String,
    pub exception_symbol: &'static str,
    pub fault_summary: String,
    pub report_text: String,
    /// Formatted parameter strings suitable for Application Event Log Event ID 1000.
    pub event_log_strings: Vec<String>,
}

// ---------------------------------------------------------------------------
// Bucket ID Hash and Report Generator
// ---------------------------------------------------------------------------

/// Computes a deterministic 64-bit FNV-1a Watson/WER bucket ID from the crash signature.
pub fn compute_bucket_id(
    app_name: &str,
    faulting_module: &str,
    fault_offset: u64,
    exception_code: u32,
) -> String {
    const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const FNV_PRIME: u64 = 0x0100_0000_01b3;

    let mut hash = FNV_OFFSET;
    let mut feed = |bytes: &[u8]| {
        for &b in bytes {
            hash ^= b as u64;
            hash = hash.wrapping_mul(FNV_PRIME);
        }
        hash ^= 0xFF;
        hash = hash.wrapping_mul(FNV_PRIME);
    };

    feed(app_name.to_ascii_lowercase().as_bytes());
    feed(faulting_module.to_ascii_lowercase().as_bytes());
    feed(&fault_offset.to_le_bytes());
    feed(&exception_code.to_le_bytes());

    format!("{hash:016x}")
}

/// Builds a concise single-line fault summary string.
pub fn format_fault_summary(ctx: &CrashContext) -> String {
    let info = lookup_exception(ctx.exception_code);
    if ctx.exception_code == EXCEPTION_ACCESS_VIOLATION && ctx.exception_parameters.len() >= 2 {
        let op = match ctx.exception_parameters[0] {
            0 => "reading",
            1 => "writing",
            8 => "executing (DEP)",
            _ => "accessing",
        };
        let target = ctx.exception_parameters[1];
        return format!(
            "{} (0x{:08X}) in {}+0x{:X}: Access violation {} location 0x{:08X}",
            info.symbol, ctx.exception_code, ctx.faulting_module, ctx.fault_offset, op, target
        );
    }
    format!(
        "{} (0x{:08X}) in {}+0x{:X}: {}",
        info.symbol, ctx.exception_code, ctx.faulting_module, ctx.fault_offset, info.description
    )
}

/// Generates an era-accurate crash report (`drwtsn32.log` for NT/2k/XP, `Report.wer` for Vista+).
pub fn generate_crash_report(ctx: &CrashContext) -> CrashReport {
    let info = lookup_exception(ctx.exception_code);
    let bucket_id = compute_bucket_id(
        &ctx.app_name,
        &ctx.faulting_module,
        ctx.fault_offset,
        ctx.exception_code,
    );
    let fault_summary = format_fault_summary(ctx);
    let reporter_exe = ctx.era.reporter_exe();

    let report_text = if ctx.era.is_dr_watson() {
        render_dr_watson_report(ctx, &info, &bucket_id, &fault_summary)
    } else {
        render_wer_report(ctx, &info, &bucket_id, &fault_summary)
    };

    let event_log_strings = vec![
        ctx.app_name.clone(),
        ctx.app_version.clone(),
        format!("{:08x}", ctx.app_timestamp),
        ctx.faulting_module.clone(),
        ctx.module_version.clone(),
        format!("{:08x}", ctx.module_timestamp),
        format!("{:08x}", ctx.exception_code),
        format!("{:08x}", ctx.fault_offset),
        format!("0x{:x}", ctx.process_id),
        bucket_id.clone(),
    ];

    CrashReport {
        era: ctx.era,
        reporter_exe,
        bucket_id,
        exception_symbol: info.symbol,
        fault_summary,
        report_text,
        event_log_strings,
    }
}

fn render_dr_watson_report(
    ctx: &CrashContext,
    info: &ExceptionCatalogEntry,
    bucket_id: &str,
    fault_summary: &str,
) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "Microsoft (R) DrWtsn32");
    let _ = writeln!(out, "Windows Version {}", ctx.era.default_os_version());
    let _ = writeln!(out);
    let _ = writeln!(out, "Application exception occurred:");
    let _ = writeln!(out, "        App: {} (pid={})", ctx.app_name, ctx.process_id);
    let _ = writeln!(out, "        When: {}", ctx.timestamp_utc);
    let _ = writeln!(
        out,
        "        Exception number: {:08x} ({})",
        ctx.exception_code, info.symbol
    );
    let _ = writeln!(
        out,
        "        Faulting module: {} + 0x{:08x}",
        ctx.faulting_module, ctx.fault_offset
    );
    let _ = writeln!(out, "        Summary: {fault_summary}");
    let _ = writeln!(out, "        Watson Bucket ID: {bucket_id}");
    let _ = writeln!(out);
    let _ = writeln!(out, "*----> State Dump for Thread Id 0x{:x} <----*", ctx.thread_id);
    let _ = writeln!(out, "{}", ctx.registers.format_dump());
    let _ = writeln!(out);
    let _ = writeln!(out, "*----> Stack Back Trace <----*");
    if ctx.stack_frames.is_empty() {
        let _ = writeln!(
            out,
            "00 {}+0x{:x} (0x{:08x})",
            ctx.faulting_module, ctx.fault_offset, ctx.exception_address
        );
    } else {
        for (idx, frame) in ctx.stack_frames.iter().enumerate() {
            let _ = writeln!(out, "{idx:02} {frame}");
        }
    }
    out
}

fn render_wer_report(
    ctx: &CrashContext,
    info: &ExceptionCatalogEntry,
    bucket_id: &str,
    fault_summary: &str,
) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "Version=1");
    let _ = writeln!(out, "EventType=APPCRASH");
    let _ = writeln!(out, "EventTime={}", ctx.timestamp_utc);
    let _ = writeln!(out, "ReportType=2");
    let _ = writeln!(out, "Consent=1");
    let _ = writeln!(out, "ReportIdentifier={bucket_id}");
    let _ = writeln!(out, "Response.BucketId={bucket_id}");
    let _ = writeln!(out, "OSVersion={}", ctx.era.default_os_version());
    let _ = writeln!(out, "AppName={}", ctx.app_name);
    let _ = writeln!(out, "AppPath=C:\\Program Files\\{}\\{}", ctx.app_name, ctx.app_name);
    let _ = writeln!(out, "FriendlyEventName=Stopped working");
    let _ = writeln!(out, "FaultSummary={fault_summary}");
    let _ = writeln!(out, "Sig[0].Name=Application Name");
    let _ = writeln!(out, "Sig[0].Value={}", ctx.app_name);
    let _ = writeln!(out, "Sig[1].Name=Application Version");
    let _ = writeln!(out, "Sig[1].Value={}", ctx.app_version);
    let _ = writeln!(out, "Sig[2].Name=Application Timestamp");
    let _ = writeln!(out, "Sig[2].Value={:08x}", ctx.app_timestamp);
    let _ = writeln!(out, "Sig[3].Name=Fault Module Name");
    let _ = writeln!(out, "Sig[3].Value={}", ctx.faulting_module);
    let _ = writeln!(out, "Sig[4].Name=Fault Module Version");
    let _ = writeln!(out, "Sig[4].Value={}", ctx.module_version);
    let _ = writeln!(out, "Sig[5].Name=Fault Module Timestamp");
    let _ = writeln!(out, "Sig[5].Value={:08x}", ctx.module_timestamp);
    let _ = writeln!(out, "Sig[6].Name=Exception Code");
    let _ = writeln!(out, "Sig[6].Value={:08x}", ctx.exception_code);
    let _ = writeln!(out, "Sig[7].Name=Exception Offset");
    let _ = writeln!(out, "Sig[7].Value={:08x}", ctx.fault_offset);
    let _ = writeln!(out, "ExceptionSymbol={}", info.symbol);
    let _ = writeln!(out, "ProcessId={}", ctx.process_id);
    let _ = writeln!(out, "ThreadId={}", ctx.thread_id);
    let _ = writeln!(out, "[Registers]");
    let _ = writeln!(out, "{}", ctx.registers.format_dump());
    if !ctx.stack_frames.is_empty() {
        let _ = writeln!(out, "[StackTrace]");
        for (idx, frame) in ctx.stack_frames.iter().enumerate() {
            let _ = writeln!(out, "Frame[{idx}]={frame}");
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exception_catalog_covers_standard_codes() {
        assert_eq!(lookup_exception(EXCEPTION_ACCESS_VIOLATION).symbol, "ACCESS_VIOLATION");
        assert_eq!(lookup_exception(EXCEPTION_ILLEGAL_INSTRUCTION).symbol, "ILLEGAL_INSTRUCTION");
        assert_eq!(lookup_exception(EXCEPTION_INT_DIVIDE_BY_ZERO).symbol, "INT_DIVIDE_BY_ZERO");
        assert_eq!(lookup_exception(EXCEPTION_STACK_OVERFLOW).symbol, "STACK_OVERFLOW");
        assert_eq!(lookup_exception(EXCEPTION_BREAKPOINT).symbol, "BREAKPOINT");
        assert_eq!(lookup_exception(EXCEPTION_PRIV_INSTRUCTION).symbol, "PRIV_INSTRUCTION");
        assert_eq!(lookup_exception(EXCEPTION_IN_PAGE_ERROR).symbol, "IN_PAGE_ERROR");
        assert!(!lookup_exception(EXCEPTION_BREAKPOINT).is_fatal);
        assert!(lookup_exception(EXCEPTION_ACCESS_VIOLATION).is_fatal);
        assert_eq!(lookup_exception(0xDEAD_BEEF).symbol, "UNKNOWN_EXCEPTION");
    }

    #[test]
    fn dr_watson_xp_report_format_and_bucket_determinism() {
        let mut ctx = CrashContext::new(
            CrashReporterEra::WinXp,
            "notepad.exe",
            "ntdll.dll",
            0x0001_2340,
            EXCEPTION_ACCESS_VIOLATION,
        );
        ctx.exception_parameters = vec![0, 0x0000_0000];
        ctx.registers.eip = 0x7C91_2340;
        ctx.registers.esp = 0x0012_FF00;
        ctx.stack_frames = vec![
            "ntdll.dll!RtlAllocateHeap+0x40".to_string(),
            "notepad.exe!WinMain+0x120".to_string(),
        ];

        let r1 = generate_crash_report(&ctx);
        let r2 = generate_crash_report(&ctx);
        assert_eq!(r1.reporter_exe, "drwtsn32.exe");
        assert_eq!(r1.bucket_id, r2.bucket_id);
        assert_eq!(r1.bucket_id.len(), 16);
        assert!(r1.fault_summary.contains("reading location 0x00000000"));
        assert!(r1.report_text.contains("Microsoft (R) DrWtsn32"));
        assert!(r1.report_text.contains("eip=7c912340"));
        assert!(r1.report_text.contains("ntdll.dll!RtlAllocateHeap+0x40"));
    }

    #[test]
    fn werfault_win10_report_format() {
        let mut ctx = CrashContext::new(
            CrashReporterEra::Win10,
            "game.exe",
            "d3d9.dll",
            0x0004_5678,
            EXCEPTION_INT_DIVIDE_BY_ZERO,
        );
        ctx.app_version = "2.4.1.0".to_string();
        ctx.registers.eax = 0x0000_002A;

        let report = generate_crash_report(&ctx);
        assert_eq!(report.reporter_exe, "werfault.exe");
        assert_eq!(report.exception_symbol, "INT_DIVIDE_BY_ZERO");
        assert!(report.report_text.contains("EventType=APPCRASH"));
        assert!(report.report_text.contains("Sig[0].Value=game.exe"));
        assert!(report.report_text.contains("Sig[3].Value=d3d9.dll"));
        assert!(report.report_text.contains("Sig[6].Value=c0000094"));
        assert!(report.report_text.contains("Sig[7].Value=00045678"));
        assert!(report.report_text.contains("eax=0000002a"));
        assert_eq!(report.event_log_strings.len(), 10);
    }
}

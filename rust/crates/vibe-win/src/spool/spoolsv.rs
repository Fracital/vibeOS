//! `spoolsv.exe` Print Spooler and `winspool.drv` virtual printer engine.
//!
//! Provides virtual printers (`Microsoft Print to PDF`, `vibeOS Virtual Printer`,
//! `Generic / Text Only`), `DEVMODE` page configuration, the Win32 print spooler
//! job lifecycle, and a built-in minimal PDF 1.4 document synthesizer.

use std::collections::BTreeMap;
use std::fmt;

// ---------------------------------------------------------------------------
// Win32 DEVMODE and Printer Enumeration Constants
// ---------------------------------------------------------------------------

pub const DMORIENT_PORTRAIT: u16 = 1;
pub const DMORIENT_LANDSCAPE: u16 = 2;

pub const DMPAPER_LETTER: u16 = 1;
pub const DMPAPER_LEGAL: u16 = 5;
pub const DMPAPER_A3: u16 = 8;
pub const DMPAPER_A4: u16 = 9;
pub const DMPAPER_USER: u16 = 256;

pub const DMCOLOR_MONOCHROME: u16 = 1;
pub const DMCOLOR_COLOR: u16 = 2;

pub const PRINTER_ENUM_DEFAULT: u32 = 0x0000_0001;
pub const PRINTER_ENUM_LOCAL: u32 = 0x0000_0002;
pub const PRINTER_ENUM_CONNECTIONS: u32 = 0x0000_0004;
pub const PRINTER_ENUM_NAME: u32 = 0x0000_0008;

pub const PRINTER_ATTRIBUTE_LOCAL: u32 = 0x0000_0040;
pub const PRINTER_ATTRIBUTE_DEFAULT: u32 = 0x0000_0004;
pub const PRINTER_ATTRIBUTE_WORK_OFFLINE: u32 = 0x0000_0400;

pub const JOB_STATUS_PAUSED: u32 = 0x0000_0001;
pub const JOB_STATUS_ERROR: u32 = 0x0000_0002;
pub const JOB_STATUS_DELETING: u32 = 0x0000_0004;
pub const JOB_STATUS_SPOOLING: u32 = 0x0000_0008;
pub const JOB_STATUS_PRINTING: u32 = 0x0000_0010;
pub const JOB_STATUS_PRINTED: u32 = 0x0000_0080;
pub const JOB_STATUS_DELETED: u32 = 0x0000_0100;

// ---------------------------------------------------------------------------
// Error Type
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpoolerError {
    InvalidHandle,
    PrinterNotFound(String),
    InvalidParameter(String),
    NoActiveDoc,
    DocAlreadyStarted,
    NoActivePage,
    PageAlreadyStarted,
    JobNotFound(u32),
    PrinterAlreadyExists(String),
}

impl SpoolerError {
    pub const fn to_win32_error(&self) -> u32 {
        match self {
            Self::InvalidHandle => 6,         // ERROR_INVALID_HANDLE
            Self::PrinterNotFound(_) => 1801, // ERROR_INVALID_PRINTER_NAME
            Self::InvalidParameter(_) => 87,  // ERROR_INVALID_PARAMETER
            Self::NoActiveDoc => 3003,        // ERROR_SPL_NO_STARTDOC
            Self::DocAlreadyStarted => 1906,  // ERROR_INVALID_PRINTER_STATE
            Self::NoActivePage => 1906,       // ERROR_INVALID_PRINTER_STATE
            Self::PageAlreadyStarted => 1906, // ERROR_INVALID_PRINTER_STATE
            Self::JobNotFound(_) => 1904,     // ERROR_INVALID_JOB_ID (or 87)
            Self::PrinterAlreadyExists(_) => 1802, // ERROR_PRINTER_ALREADY_EXISTS
        }
    }
}

impl fmt::Display for SpoolerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidHandle => write!(f, "invalid printer handle"),
            Self::PrinterNotFound(name) => write!(f, "printer not found: {name}"),
            Self::InvalidParameter(msg) => write!(f, "invalid parameter: {msg}"),
            Self::NoActiveDoc => write!(f, "no document started on printer handle"),
            Self::DocAlreadyStarted => write!(f, "a document is already active on this handle"),
            Self::NoActivePage => write!(f, "no page started on printer handle"),
            Self::PageAlreadyStarted => write!(f, "a page is already active on this handle"),
            Self::JobNotFound(id) => write!(f, "print job not found: {id}"),
            Self::PrinterAlreadyExists(name) => write!(f, "printer already exists: {name}"),
        }
    }
}

impl std::error::Error for SpoolerError {}

pub type SpoolerResult<T> = Result<T, SpoolerError>;

// ---------------------------------------------------------------------------
// DEVMODE and Printer Metadata
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PrinterHandle(pub u32);

impl PrinterHandle {
    pub const NULL: Self = Self(0);

    pub const fn is_null(self) -> bool {
        self.0 == 0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaperSize {
    Letter,
    A4,
    Legal,
    A3,
    Custom { width_pt: u32, height_pt: u32 },
}

impl PaperSize {
    /// Returns `(width_pt, height_pt)` in standard 1/72-inch PDF points (portrait).
    pub const fn portrait_points(self) -> (u32, u32) {
        match self {
            Self::Letter => (612, 792),
            Self::A4 => (595, 842),
            Self::Legal => (612, 1008),
            Self::A3 => (842, 1191),
            Self::Custom {
                width_pt,
                height_pt,
            } => (width_pt, height_pt),
        }
    }

    pub const fn to_dmpaper(self) -> u16 {
        match self {
            Self::Letter => DMPAPER_LETTER,
            Self::A4 => DMPAPER_A4,
            Self::Legal => DMPAPER_LEGAL,
            Self::A3 => DMPAPER_A3,
            Self::Custom { .. } => DMPAPER_USER,
        }
    }

    pub const fn from_dmpaper(code: u16) -> Option<Self> {
        match code {
            DMPAPER_LETTER => Some(Self::Letter),
            DMPAPER_A4 => Some(Self::A4),
            DMPAPER_LEGAL => Some(Self::Legal),
            DMPAPER_A3 => Some(Self::A3),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Orientation {
    Portrait,
    Landscape,
}

impl Orientation {
    pub const fn to_dmorient(self) -> u16 {
        match self {
            Self::Portrait => DMORIENT_PORTRAIT,
            Self::Landscape => DMORIENT_LANDSCAPE,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ColorMode {
    Monochrome,
    Color,
}

impl ColorMode {
    pub const fn to_dmcolor(self) -> u16 {
        match self {
            Self::Monochrome => DMCOLOR_MONOCHROME,
            Self::Color => DMCOLOR_COLOR,
        }
    }
}

/// Win32 `DEVMODE` representation for a virtual printer or print job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevMode {
    pub device_name: String,
    pub paper_size: PaperSize,
    pub orientation: Orientation,
    pub dpi: u32,
    pub color: ColorMode,
    pub copies: u16,
    pub font_size_pt: u16,
}

impl DevMode {
    pub fn new(device_name: impl Into<String>) -> Self {
        Self {
            device_name: device_name.into(),
            paper_size: PaperSize::Letter,
            orientation: Orientation::Portrait,
            dpi: 600,
            color: ColorMode::Color,
            copies: 1,
            font_size_pt: 10,
        }
    }

    /// Returns effective `(width_pt, height_pt)` accounting for orientation.
    pub const fn page_dimensions_pt(&self) -> (u32, u32) {
        let (w, h) = self.paper_size.portrait_points();
        match self.orientation {
            Orientation::Portrait => (w, h),
            Orientation::Landscape => (h, w),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrinterOutputFormat {
    Pdf,
    PlainText,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrinterInfo {
    pub name: String,
    pub port_name: String,
    pub driver_name: String,
    pub comment: String,
    pub location: String,
    pub attributes: u32,
    pub devmode: DevMode,
    pub output_format: PrinterOutputFormat,
    pub is_default: bool,
    pub jobs_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocInfo {
    pub doc_name: String,
    pub output_file: Option<String>,
    pub data_type: String,
}

impl DocInfo {
    pub fn new(doc_name: impl Into<String>) -> Self {
        Self {
            doc_name: doc_name.into(),
            output_file: None,
            data_type: "RAW".to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JobStatus {
    Spooling,
    Printing,
    Paused,
    Printed,
    Aborted,
    Deleted,
    Error,
}

impl JobStatus {
    pub const fn to_win32_flags(self) -> u32 {
        match self {
            Self::Spooling => JOB_STATUS_SPOOLING,
            Self::Printing => JOB_STATUS_PRINTING,
            Self::Paused => JOB_STATUS_PAUSED,
            Self::Printed => JOB_STATUS_PRINTED,
            Self::Aborted => JOB_STATUS_DELETED,
            Self::Deleted => JOB_STATUS_DELETED,
            Self::Error => JOB_STATUS_ERROR,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrintJob {
    pub job_id: u32,
    pub printer_name: String,
    pub document_name: String,
    pub data_type: String,
    pub output_file: Option<String>,
    pub devmode: DevMode,
    pub status: JobStatus,
    pub pages: Vec<Vec<u8>>,
    pub total_bytes: usize,
    pub pdf_output: Option<Vec<u8>>,
    pub text_output: Option<String>,
}

// ---------------------------------------------------------------------------
// Internal Spooler State
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct OpenPrinterSession {
    printer_name: String,
    devmode: DevMode,
    active_job_id: Option<u32>,
    page_open: bool,
}

#[derive(Debug, Clone)]
struct PrinterRecord {
    name: String,
    port_name: String,
    driver_name: String,
    comment: String,
    location: String,
    attributes: u32,
    devmode: DevMode,
    output_format: PrinterOutputFormat,
}

/// Virtual Windows Print Spooler (`spoolsv.exe` / `winspool.drv`).
#[derive(Debug, Clone)]
pub struct PrintSpooler {
    printers: BTreeMap<String, PrinterRecord>,
    default_printer: Option<String>,
    handles: BTreeMap<u32, OpenPrinterSession>,
    jobs: BTreeMap<u32, PrintJob>,
    next_handle: u32,
    next_job_id: u32,
}

impl Default for PrintSpooler {
    fn default() -> Self {
        Self::new()
    }
}

impl PrintSpooler {
    /// Creates a new Print Spooler pre-populated with the three standard virtual printers.
    pub fn new() -> Self {
        let mut spooler = Self {
            printers: BTreeMap::new(),
            default_printer: Some("Microsoft Print to PDF".to_string()),
            handles: BTreeMap::new(),
            jobs: BTreeMap::new(),
            next_handle: 1,
            next_job_id: 1,
        };

        let mut pdf_dm = DevMode::new("Microsoft Print to PDF");
        pdf_dm.paper_size = PaperSize::Letter;
        pdf_dm.dpi = 600;
        pdf_dm.color = ColorMode::Color;
        spooler.insert_builtin_printer(PrinterRecord {
            name: "Microsoft Print to PDF".to_string(),
            port_name: "PORTPROMPT:".to_string(),
            driver_name: "Microsoft Print To PDF".to_string(),
            comment: "Virtual PDF printer".to_string(),
            location: "Local".to_string(),
            attributes: PRINTER_ATTRIBUTE_LOCAL | PRINTER_ATTRIBUTE_DEFAULT,
            devmode: pdf_dm,
            output_format: PrinterOutputFormat::Pdf,
        });

        let mut vibe_dm = DevMode::new("vibeOS Virtual Printer");
        vibe_dm.paper_size = PaperSize::A4;
        vibe_dm.dpi = 300;
        vibe_dm.color = ColorMode::Color;
        spooler.insert_builtin_printer(PrinterRecord {
            name: "vibeOS Virtual Printer".to_string(),
            port_name: "VIBE001:".to_string(),
            driver_name: "vibeOS Universal Print Driver".to_string(),
            comment: "vibeOS virtual document printer".to_string(),
            location: "vibeOS Desktop".to_string(),
            attributes: PRINTER_ATTRIBUTE_LOCAL,
            devmode: vibe_dm,
            output_format: PrinterOutputFormat::Pdf,
        });

        let mut text_dm = DevMode::new("Generic / Text Only");
        text_dm.paper_size = PaperSize::Letter;
        text_dm.dpi = 180;
        text_dm.color = ColorMode::Monochrome;
        spooler.insert_builtin_printer(PrinterRecord {
            name: "Generic / Text Only".to_string(),
            port_name: "LPT1:".to_string(),
            driver_name: "Generic / Text Only".to_string(),
            comment: "Plain ASCII text printer".to_string(),
            location: "LPT1".to_string(),
            attributes: PRINTER_ATTRIBUTE_LOCAL,
            devmode: text_dm,
            output_format: PrinterOutputFormat::PlainText,
        });

        spooler
    }

    fn insert_builtin_printer(&mut self, record: PrinterRecord) {
        self.printers.insert(record.name.clone(), record);
    }

    /// Registers an additional virtual printer.
    pub fn add_printer(&mut self, info: PrinterInfo) -> SpoolerResult<()> {
        if info.name.is_empty() {
            return Err(SpoolerError::InvalidParameter(
                "printer name cannot be empty".to_string(),
            ));
        }
        if self.printers.contains_key(&info.name) {
            return Err(SpoolerError::PrinterAlreadyExists(info.name));
        }
        let name = info.name.clone();
        let make_default = info.is_default || self.default_printer.is_none();
        self.printers.insert(
            name.clone(),
            PrinterRecord {
                name: info.name,
                port_name: info.port_name,
                driver_name: info.driver_name,
                comment: info.comment,
                location: info.location,
                attributes: info.attributes,
                devmode: info.devmode,
                output_format: info.output_format,
            },
        );
        if make_default {
            self.default_printer = Some(name);
        }
        Ok(())
    }

    /// `OpenPrinterW`: opens a handle to the named printer (or default printer if `name` is empty).
    pub fn open_printer(
        &mut self,
        name: &str,
        override_devmode: Option<DevMode>,
    ) -> SpoolerResult<PrinterHandle> {
        let resolved_name = if name.is_empty() {
            self.default_printer
                .clone()
                .ok_or_else(|| SpoolerError::PrinterNotFound(String::new()))?
        } else {
            // Case-insensitive match like Windows Print Spooler.
            self.find_printer_key(name)
                .ok_or_else(|| SpoolerError::PrinterNotFound(name.to_string()))?
        };

        let record = self
            .printers
            .get(&resolved_name)
            .ok_or_else(|| SpoolerError::PrinterNotFound(resolved_name.clone()))?;

        let mut dm = override_devmode.unwrap_or_else(|| record.devmode.clone());
        if dm.copies == 0 {
            dm.copies = 1;
        }
        if dm.font_size_pt == 0 {
            dm.font_size_pt = 10;
        }

        let handle_id = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(1);

        self.handles.insert(
            handle_id,
            OpenPrinterSession {
                printer_name: resolved_name,
                devmode: dm,
                active_job_id: None,
                page_open: false,
            },
        );
        Ok(PrinterHandle(handle_id))
    }

    /// `ClosePrinter`: closes an open printer handle.
    pub fn close_printer(&mut self, handle: PrinterHandle) -> SpoolerResult<()> {
        self.handles
            .remove(&handle.0)
            .map(|_| ())
            .ok_or(SpoolerError::InvalidHandle)
    }

    /// `EnumPrintersW`: enumerates installed printers matching the requested flags.
    pub fn enum_printers(&self, flags: u32) -> Vec<PrinterInfo> {
        let only_default = (flags & PRINTER_ENUM_DEFAULT) != 0 && (flags & PRINTER_ENUM_LOCAL) == 0;
        let mut out = Vec::new();
        for record in self.printers.values() {
            let is_default = self.default_printer.as_deref() == Some(record.name.as_str());
            if only_default && !is_default {
                continue;
            }
            let jobs_count = self
                .jobs
                .values()
                .filter(|j| {
                    j.printer_name == record.name
                        && matches!(
                            j.status,
                            JobStatus::Spooling | JobStatus::Printing | JobStatus::Paused
                        )
                })
                .count();
            let mut attrs = record.attributes;
            if is_default {
                attrs |= PRINTER_ATTRIBUTE_DEFAULT;
            } else {
                attrs &= !PRINTER_ATTRIBUTE_DEFAULT;
            }
            out.push(PrinterInfo {
                name: record.name.clone(),
                port_name: record.port_name.clone(),
                driver_name: record.driver_name.clone(),
                comment: record.comment.clone(),
                location: record.location.clone(),
                attributes: attrs,
                devmode: record.devmode.clone(),
                output_format: record.output_format,
                is_default,
                jobs_count,
            });
        }
        out
    }

    /// `GetDefaultPrinterW`: returns the name of the current default printer.
    pub fn get_default_printer(&self) -> Option<&str> {
        self.default_printer.as_deref()
    }

    /// `SetDefaultPrinterW`: changes the default printer by name.
    pub fn set_default_printer(&mut self, name: &str) -> SpoolerResult<()> {
        let key = self
            .find_printer_key(name)
            .ok_or_else(|| SpoolerError::PrinterNotFound(name.to_string()))?;
        self.default_printer = Some(key);
        Ok(())
    }

    /// Returns the active `DevMode` for an open printer handle.
    pub fn get_printer_devmode(&self, handle: PrinterHandle) -> SpoolerResult<&DevMode> {
        let session = self
            .handles
            .get(&handle.0)
            .ok_or(SpoolerError::InvalidHandle)?;
        Ok(&session.devmode)
    }

    /// Updates the `DevMode` for an open printer handle.
    pub fn set_printer_devmode(
        &mut self,
        handle: PrinterHandle,
        mut devmode: DevMode,
    ) -> SpoolerResult<()> {
        let session = self
            .handles
            .get_mut(&handle.0)
            .ok_or(SpoolerError::InvalidHandle)?;
        if devmode.copies == 0 {
            devmode.copies = 1;
        }
        if devmode.font_size_pt == 0 {
            devmode.font_size_pt = 10;
        }
        session.devmode = devmode;
        Ok(())
    }

    /// `StartDocPrinterW`: starts a new print job on the given printer handle and returns its Job ID.
    pub fn start_doc_printer(
        &mut self,
        handle: PrinterHandle,
        doc: DocInfo,
    ) -> SpoolerResult<u32> {
        let session = self
            .handles
            .get_mut(&handle.0)
            .ok_or(SpoolerError::InvalidHandle)?;
        if session.active_job_id.is_some() {
            return Err(SpoolerError::DocAlreadyStarted);
        }

        let job_id = self.next_job_id;
        self.next_job_id = self.next_job_id.wrapping_add(1).max(1);

        let job = PrintJob {
            job_id,
            printer_name: session.printer_name.clone(),
            document_name: if doc.doc_name.is_empty() {
                "Untitled Document".to_string()
            } else {
                doc.doc_name
            },
            data_type: if doc.data_type.is_empty() {
                "RAW".to_string()
            } else {
                doc.data_type
            },
            output_file: doc.output_file,
            devmode: session.devmode.clone(),
            status: JobStatus::Spooling,
            pages: Vec::new(),
            total_bytes: 0,
            pdf_output: None,
            text_output: None,
        };

        self.jobs.insert(job_id, job);
        session.active_job_id = Some(job_id);
        session.page_open = false;
        Ok(job_id)
    }

    /// `StartPagePrinter`: opens a new page buffer in the active print job.
    pub fn start_page_printer(&mut self, handle: PrinterHandle) -> SpoolerResult<()> {
        let session = self
            .handles
            .get_mut(&handle.0)
            .ok_or(SpoolerError::InvalidHandle)?;
        let job_id = session.active_job_id.ok_or(SpoolerError::NoActiveDoc)?;
        if session.page_open {
            return Err(SpoolerError::PageAlreadyStarted);
        }
        let job = self
            .jobs
            .get_mut(&job_id)
            .ok_or(SpoolerError::JobNotFound(job_id))?;
        job.pages.push(Vec::new());
        session.page_open = true;
        Ok(())
    }

    /// `WritePrinter`: appends bytes to the current page of the active print job.
    ///
    /// If `start_page_printer` was not called yet (common for `RAW` text streams),
    /// an implicit page is opened automatically.
    pub fn write_printer(&mut self, handle: PrinterHandle, data: &[u8]) -> SpoolerResult<usize> {
        let session = self
            .handles
            .get_mut(&handle.0)
            .ok_or(SpoolerError::InvalidHandle)?;
        let job_id = session.active_job_id.ok_or(SpoolerError::NoActiveDoc)?;
        let job = self
            .jobs
            .get_mut(&job_id)
            .ok_or(SpoolerError::JobNotFound(job_id))?;

        if !session.page_open {
            if job.pages.is_empty() {
                job.pages.push(Vec::new());
            }
            session.page_open = true;
        }
        if let Some(page) = job.pages.last_mut() {
            page.extend_from_slice(data);
        }
        job.total_bytes += data.len();
        Ok(data.len())
    }

    /// `EndPagePrinter`: closes the currently open page.
    pub fn end_page_printer(&mut self, handle: PrinterHandle) -> SpoolerResult<()> {
        let session = self
            .handles
            .get_mut(&handle.0)
            .ok_or(SpoolerError::InvalidHandle)?;
        if session.active_job_id.is_none() {
            return Err(SpoolerError::NoActiveDoc);
        }
        if !session.page_open {
            return Err(SpoolerError::NoActivePage);
        }
        session.page_open = false;
        Ok(())
    }

    /// `EndDocPrinter`: finishes the active print job and synthesizes its output artifact.
    ///
    /// For PDF-capable printers, produces a valid PDF 1.4 byte stream stored on the job.
    /// For plain text printers, produces a normalized text output (and still allows PDF
    /// synthesis on demand via [`synthesize_pdf`]).
    pub fn end_doc_printer(&mut self, handle: PrinterHandle) -> SpoolerResult<u32> {
        let session = self
            .handles
            .get_mut(&handle.0)
            .ok_or(SpoolerError::InvalidHandle)?;
        let job_id = session
            .active_job_id
            .take()
            .ok_or(SpoolerError::NoActiveDoc)?;
        session.page_open = false;

        let output_format = self
            .printers
            .get(&session.printer_name)
            .map(|p| p.output_format)
            .unwrap_or(PrinterOutputFormat::Pdf);

        let job = self
            .jobs
            .get_mut(&job_id)
            .ok_or(SpoolerError::JobNotFound(job_id))?;

        let text_pages = decode_job_pages(&job.pages);
        let joined_text = text_pages.join("\x0c");
        job.text_output = Some(joined_text);

        if output_format == PrinterOutputFormat::Pdf {
            let pdf = synthesize_pdf(&job.document_name, &text_pages, &job.devmode);
            job.pdf_output = Some(pdf);
        }

        job.status = JobStatus::Printed;
        Ok(job_id)
    }

    /// `AbortPrinter`: aborts the currently spooling document on the given handle.
    pub fn abort_printer(&mut self, handle: PrinterHandle) -> SpoolerResult<()> {
        let session = self
            .handles
            .get_mut(&handle.0)
            .ok_or(SpoolerError::InvalidHandle)?;
        let job_id = session
            .active_job_id
            .take()
            .ok_or(SpoolerError::NoActiveDoc)?;
        session.page_open = false;

        if let Some(job) = self.jobs.get_mut(&job_id) {
            job.status = JobStatus::Aborted;
            job.pages.clear();
            job.pdf_output = None;
            job.text_output = None;
        }
        Ok(())
    }

    /// `EnumJobsW`: returns all jobs associated with the printer opened by `handle`.
    pub fn enum_jobs(&self, handle: PrinterHandle) -> SpoolerResult<Vec<PrintJob>> {
        let session = self
            .handles
            .get(&handle.0)
            .ok_or(SpoolerError::InvalidHandle)?;
        let jobs = self
            .jobs
            .values()
            .filter(|j| j.printer_name == session.printer_name)
            .cloned()
            .collect();
        Ok(jobs)
    }

    /// Cancels a print job (`SetJobW(..., JOB_CONTROL_CANCEL)`).
    pub fn cancel_job(&mut self, handle: PrinterHandle, job_id: u32) -> SpoolerResult<()> {
        let session = self
            .handles
            .get_mut(&handle.0)
            .ok_or(SpoolerError::InvalidHandle)?;
        let printer_name = session.printer_name.clone();

        let job = self
            .jobs
            .get_mut(&job_id)
            .ok_or(SpoolerError::JobNotFound(job_id))?;
        if job.printer_name != printer_name {
            return Err(SpoolerError::JobNotFound(job_id));
        }

        job.status = JobStatus::Deleted;
        if session.active_job_id == Some(job_id) {
            session.active_job_id = None;
            session.page_open = false;
        }
        Ok(())
    }

    /// Looks up a job by its Job ID.
    pub fn get_job(&self, job_id: u32) -> Option<&PrintJob> {
        self.jobs.get(&job_id)
    }

    /// Returns the synthesized PDF 1.4 byte stream for a completed job, if present.
    pub fn get_job_pdf(&self, job_id: u32) -> Option<&[u8]> {
        self.jobs
            .get(&job_id)
            .and_then(|j| j.pdf_output.as_deref())
    }

    fn find_printer_key(&self, name: &str) -> Option<String> {
        if self.printers.contains_key(name) {
            return Some(name.to_string());
        }
        let lower = name.to_ascii_lowercase();
        self.printers
            .keys()
            .find(|k| k.to_ascii_lowercase() == lower)
            .cloned()
    }
}

/// Decodes raw page byte buffers into UTF-8 page strings, splitting on ASCII form-feed (`0x0C`).
fn decode_job_pages(raw_pages: &[Vec<u8>]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in raw_pages {
        let text = String::from_utf8_lossy(raw);
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        for part in normalized.split('\x0c') {
            out.push(part.to_string());
        }
    }
    if out.is_empty() {
        out.push(String::new());
    }
    out
}

// ---------------------------------------------------------------------------
// Minimal Valid PDF 1.4 Document Synthesizer
// ---------------------------------------------------------------------------

/// Escapes a string for use inside PDF literal parentheses `(...)`.
fn pdf_escape_literal(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            c if c.is_ascii() && (c as u8) >= 0x20 && (c as u8) <= 0x7E => out.push(c),
            '\t' => out.push_str("    "),
            _ => out.push('?'),
        }
    }
    out
}

/// Wraps a single line into chunks of at most `max_chars` characters.
fn wrap_line(line: &str, max_chars: usize) -> Vec<String> {
    let max_chars = max_chars.max(1);
    let expanded = line.replace('\t', "    ");
    if expanded.len() <= max_chars {
        return vec![expanded];
    }
    let mut chunks = Vec::new();
    let mut current = String::new();
    for ch in expanded.chars() {
        if current.chars().count() >= max_chars {
            chunks.push(current);
            current = String::new();
        }
        current.push(ch);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

/// Synthesizes a valid PDF 1.4 document from logical text pages and a `DevMode`.
///
/// Produces:
/// - `%PDF-1.4` header + binary comment
/// - Catalog (object 1), Pages tree (object 2), Type1 Courier font (object 3), Info dict (object 4)
/// - One Page + Content stream object pair per output page (replicated by `devmode.copies`)
/// - Exact byte-offset `xref` table, `trailer`, `startxref`, and `%%EOF`
pub fn synthesize_pdf(title: &str, pages: &[String], devmode: &DevMode) -> Vec<u8> {
    let (page_w, page_h) = devmode.page_dimensions_pt();
    let margin = 48u32;
    let font_size = (devmode.font_size_pt as u32).clamp(6, 36);
    let leading = (font_size * 12) / 10 + 2;
    let usable_w = page_w.saturating_sub(margin * 2).max(font_size * 4);
    let usable_h = page_h.saturating_sub(margin * 2).max(leading);
    // Courier character width is 0.6 * font_size.
    let chars_per_line = ((usable_w * 10) / (font_size * 6)).max(1) as usize;
    let lines_per_page = (usable_h / leading).max(1) as usize;

    // Paginate wrapped lines across physical pages.
    let mut physical_pages: Vec<Vec<String>> = Vec::new();
    let input_pages: &[String] = if pages.is_empty() {
        &[]
    } else {
        pages
    };

    if input_pages.is_empty() {
        physical_pages.push(Vec::new());
    } else {
        for page_text in input_pages {
            let mut lines = Vec::new();
            for raw_line in page_text.split('\n') {
                lines.extend(wrap_line(raw_line, chars_per_line));
            }
            if lines.is_empty() {
                physical_pages.push(Vec::new());
            } else {
                for chunk in lines.chunks(lines_per_page) {
                    physical_pages.push(chunk.to_vec());
                }
            }
        }
    }

    // Replicate pages according to devmode.copies (bounded for safety).
    let copies = devmode.copies.clamp(1, 100) as usize;
    let mut final_pages: Vec<Vec<String>> = Vec::with_capacity(physical_pages.len() * copies);
    for _ in 0..copies {
        final_pages.extend(physical_pages.iter().cloned());
    }

    let page_count = final_pages.len();
    // Object numbering:
    // 1 = Catalog
    // 2 = Pages
    // 3 = Font (Courier)
    // 4 = Info
    // For i in 0..page_count:
    //   page_obj_id    = 5 + 2*i
    //   content_obj_id = 6 + 2*i
    let total_objects = 4 + page_count * 2;
    let mut offsets: Vec<usize> = vec![0; total_objects + 1];
    let mut buf: Vec<u8> = Vec::new();

    // Header + binary marker bytes (recommended by PDF 1.4 spec section 3.4.1).
    buf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    // Object 1: Catalog
    offsets[1] = buf.len();
    buf.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

    // Object 2: Pages
    offsets[2] = buf.len();
    let mut kids = String::new();
    for i in 0..page_count {
        if i > 0 {
            kids.push(' ');
        }
        kids.push_str(&format!("{} 0 R", 5 + i * 2));
    }
    let pages_obj = format!(
        "2 0 obj\n<< /Type /Pages /Kids [ {kids} ] /Count {page_count} >>\nendobj\n"
    );
    buf.extend_from_slice(pages_obj.as_bytes());

    // Object 3: Font
    offsets[3] = buf.len();
    buf.extend_from_slice(
        b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>\nendobj\n",
    );

    // Object 4: Info
    offsets[4] = buf.len();
    let esc_title = pdf_escape_literal(title);
    let esc_creator = pdf_escape_literal(&devmode.device_name);
    let info_obj = format!(
        "4 0 obj\n<< /Title ({esc_title}) /Creator ({esc_creator}) /Producer (vibeOS Print Spooler) >>\nendobj\n"
    );
    buf.extend_from_slice(info_obj.as_bytes());

    // Page and Content objects
    let start_y = page_h.saturating_sub(margin + font_size);
    for (i, lines) in final_pages.iter().enumerate() {
        let page_id = 5 + i * 2;
        let content_id = 6 + i * 2;

        // Build content stream
        let mut stream = String::new();
        stream.push_str("BT\n");
        stream.push_str(&format!("/F1 {font_size} Tf\n"));
        stream.push_str(&format!("{leading} TL\n"));
        stream.push_str(&format!("{margin} {start_y} Td\n"));
        for (line_idx, line) in lines.iter().enumerate() {
            let escaped = pdf_escape_literal(line);
            if line_idx == 0 {
                stream.push_str(&format!("({escaped}) Tj\n"));
            } else {
                stream.push_str(&format!("T* ({escaped}) Tj\n"));
            }
        }
        stream.push_str("ET\n");

        // Page object
        offsets[page_id] = buf.len();
        let page_obj = format!(
            "{page_id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {page_w} {page_h}] /Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>\nendobj\n"
        );
        buf.extend_from_slice(page_obj.as_bytes());

        // Content stream object
        offsets[content_id] = buf.len();
        let content_header = format!(
            "{content_id} 0 obj\n<< /Length {} >>\nstream\n",
            stream.len()
        );
        buf.extend_from_slice(content_header.as_bytes());
        buf.extend_from_slice(stream.as_bytes());
        buf.extend_from_slice(b"endstream\nendobj\n");
    }

    // Cross-reference table
    let xref_offset = buf.len();
    let xref_size = total_objects + 1;
    buf.extend_from_slice(format!("xref\n0 {xref_size}\n").as_bytes());
    buf.extend_from_slice(b"0000000000 65535 f \n");
    for offset in offsets.iter().skip(1) {
        buf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }

    // Trailer
    let trailer = format!(
        "trailer\n<< /Size {xref_size} /Root 1 0 R /Info 4 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n"
    );
    buf.extend_from_slice(trailer.as_bytes());
    buf
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_printers_present_and_enumerable() {
        let spooler = PrintSpooler::new();
        assert_eq!(
            spooler.get_default_printer(),
            Some("Microsoft Print to PDF")
        );

        let all = spooler.enum_printers(PRINTER_ENUM_LOCAL);
        assert_eq!(all.len(), 3);
        let names: Vec<&str> = all.iter().map(|p| p.name.as_str()).collect();
        assert!(names.contains(&"Microsoft Print to PDF"));
        assert!(names.contains(&"vibeOS Virtual Printer"));
        assert!(names.contains(&"Generic / Text Only"));

        let def_only = spooler.enum_printers(PRINTER_ENUM_DEFAULT);
        assert_eq!(def_only.len(), 1);
        assert_eq!(def_only[0].name, "Microsoft Print to PDF");
    }

    #[test]
    fn set_default_printer_and_case_insensitive_open() {
        let mut spooler = PrintSpooler::new();
        spooler
            .set_default_printer("vibeos virtual printer")
            .expect("set default");
        assert_eq!(
            spooler.get_default_printer(),
            Some("vibeOS Virtual Printer")
        );

        let h = spooler.open_printer("", None).expect("open default");
        let dm = spooler.get_printer_devmode(h).expect("devmode");
        assert_eq!(dm.paper_size, PaperSize::A4);
        spooler.close_printer(h).expect("close");
        assert_eq!(spooler.close_printer(h), Err(SpoolerError::InvalidHandle));
    }

    #[test]
    fn full_pdf_print_job_lifecycle_produces_valid_pdf_14() {
        let mut spooler = PrintSpooler::new();
        let mut dm = DevMode::new("Microsoft Print to PDF");
        dm.paper_size = PaperSize::A4;
        dm.orientation = Orientation::Landscape;
        dm.copies = 2;

        let h = spooler
            .open_printer("Microsoft Print to PDF", Some(dm))
            .expect("open");
        let job_id = spooler
            .start_doc_printer(h, DocInfo::new("Invoice (2026)"))
            .expect("start doc");

        spooler.start_page_printer(h).expect("page 1");
        let written = spooler
            .write_printer(h, b"Line 1: Hello (World)\\Test\nLine 2: vibeOS")
            .expect("write p1");
        assert!(written > 0);
        spooler.end_page_printer(h).expect("end p1");

        spooler.start_page_printer(h).expect("page 2");
        spooler.write_printer(h, b"Second page content").expect("write p2");
        spooler.end_page_printer(h).expect("end p2");

        let finished_id = spooler.end_doc_printer(h).expect("end doc");
        assert_eq!(finished_id, job_id);

        let pdf_bytes = spooler.get_job_pdf(job_id).expect("pdf output");
        let pdf_str = String::from_utf8_lossy(pdf_bytes);
        assert!(pdf_str.starts_with("%PDF-1.4\n"));
        assert!(pdf_str.contains("/Type /Catalog /Pages 2 0 R"));
        // 2 logical pages * 2 copies = 4 physical pages
        assert!(pdf_str.contains("/Count 4"));
        // Landscape A4: 842 x 595
        assert!(pdf_str.contains("/MediaBox [0 0 842 595]"));
        // Escaped parentheses and backslash
        assert!(pdf_str.contains("Hello \\(World\\)\\\\Test"));
        assert!(pdf_str.contains("xref\n0 13\n"));
        assert!(pdf_str.ends_with("%%EOF\n"));

        // Verify startxref actually points to "xref\n"
        let startxref_pos = pdf_str.rfind("startxref\n").expect("startxref");
        let after = &pdf_str[startxref_pos + "startxref\n".len()..];
        let offset_str = after.lines().next().expect("offset line");
        let offset: usize = offset_str.parse().expect("numeric xref offset");
        assert_eq!(&pdf_bytes[offset..offset + 5], b"xref\n");

        let jobs = spooler.enum_jobs(h).expect("enum jobs");
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].status, JobStatus::Printed);
        spooler.close_printer(h).expect("close");
    }

    #[test]
    fn abort_and_cancel_job_behavior() {
        let mut spooler = PrintSpooler::new();
        let h = spooler
            .open_printer("Generic / Text Only", None)
            .expect("open");
        let j1 = spooler
            .start_doc_printer(h, DocInfo::new("Draft"))
            .expect("start");
        spooler.write_printer(h, b"partial").expect("write");
        spooler.abort_printer(h).expect("abort");

        let job = spooler.get_job(j1).expect("job");
        assert_eq!(job.status, JobStatus::Aborted);
        assert!(job.pdf_output.is_none());

        let j2 = spooler
            .start_doc_printer(h, DocInfo::new("To Cancel"))
            .expect("start j2");
        spooler.cancel_job(h, j2).expect("cancel");
        assert_eq!(spooler.get_job(j2).unwrap().status, JobStatus::Deleted);
        // Handle can immediately start a new document after cancel.
        let j3 = spooler
            .start_doc_printer(h, DocInfo::new("Final"))
            .expect("start j3");
        spooler.write_printer(h, b"OK").expect("write");
        spooler.end_doc_printer(h).expect("end");
        assert_eq!(spooler.get_job(j3).unwrap().text_output.as_deref(), Some("OK"));
    }
}

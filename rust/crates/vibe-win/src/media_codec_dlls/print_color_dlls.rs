//! Print Spooler and Color Management DLL implementations:
//! `winspool.drv`, `localspl.dll`, `spoolss.dll`, `mscms.dll`, and `icm32.dll`.

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// Win32 Print Spooler & Color Management constants
// ---------------------------------------------------------------------------

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
pub const ERROR_INVALID_PRINTER_NAME: u32 = 1801;
pub const ERROR_SPL_NO_STARTDOC: u32 = 3003;

pub const PRINTER_ENUM_DEFAULT: u32 = 0x0000_0001;
pub const PRINTER_ENUM_LOCAL: u32 = 0x0000_0002;
pub const PRINTER_ENUM_CONNECTIONS: u32 = 0x0000_0004;
pub const PRINTER_ENUM_NAME: u32 = 0x0000_0008;

pub const DM_UPDATE: u32 = 1;
pub const DM_COPY: u32 = 2;
pub const DM_PROMPT: u32 = 4;
pub const DM_MODIFY: u32 = 8;
pub const DM_IN_BUFFER: u32 = DM_MODIFY;
pub const DM_OUT_BUFFER: u32 = DM_COPY;

pub const DMORIENT_PORTRAIT: i16 = 1;
pub const DMORIENT_LANDSCAPE: i16 = 2;

pub const DMPAPER_LETTER: i16 = 1;
pub const DMPAPER_A4: i16 = 9;

pub const DMCOLOR_MONOCHROME: i16 = 1;
pub const DMCOLOR_COLOR: i16 = 2;

pub const DMDUP_SIMPLEX: i16 = 1;
pub const DMDUP_VERTICAL: i16 = 2;
pub const DMDUP_HORIZONTAL: i16 = 3;

// Color management constants (mscms.dll / icm32.dll)
pub const LCS_CALIBRATED_RGB: u32 = 0x0000_0000;
pub const LCS_SRGB: u32 = 0x7352_4742; // 'sRGB'
pub const LCS_WINDOWS_COLOR_SPACE: u32 = 0x5769_6E20; // 'Win '

pub const COLOR_GRAY: u32 = 1;
pub const COLOR_RGB: u32 = 2;
pub const COLOR_XYZ: u32 = 3;
pub const COLOR_YXY: u32 = 4;
pub const COLOR_LAB: u32 = 5;
pub const COLOR_CMYK: u32 = 7;

// ---------------------------------------------------------------------------
// 1. Print Spooler: winspool.drv + localspl.dll + spoolss.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrinterDefaults {
    pub datatype: Option<String>,
    pub desired_access: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DevMode {
    pub device_name: String,
    pub spec_version: u16,
    pub driver_version: u16,
    pub orientation: i16,
    pub paper_size: i16,
    pub paper_length_tenths_mm: i16,
    pub paper_width_tenths_mm: i16,
    pub copies: i16,
    pub print_quality_dpi: i16,
    pub color: i16,
    pub duplex: i16,
    pub y_resolution_dpi: i16,
}

impl DevMode {
    pub fn default_for_device(device_name: &str) -> Self {
        Self {
            device_name: device_name.to_string(),
            spec_version: 0x0401,
            driver_version: 0x0600,
            orientation: DMORIENT_PORTRAIT,
            paper_size: DMPAPER_LETTER,
            paper_length_tenths_mm: 2794,
            paper_width_tenths_mm: 2159,
            copies: 1,
            print_quality_dpi: 600,
            color: DMCOLOR_COLOR,
            duplex: DMDUP_SIMPLEX,
            y_resolution_dpi: 600,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrinterRecord {
    pub name: String,
    pub port_name: String,
    pub driver_name: String,
    pub print_processor: String,
    pub datatype: String,
    pub comment: String,
    pub location: String,
    pub is_local: bool,
    pub is_network: bool,
    pub status: u32,
    pub default_dev_mode: DevMode,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrinterInfo {
    pub level: u32,
    pub name: String,
    pub port_name: String,
    pub driver_name: String,
    pub comment: String,
    pub status: u32,
    pub jobs: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocInfo1 {
    pub doc_name: String,
    pub output_file: Option<String>,
    pub datatype: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrintJobState {
    Spooling,
    Spooled,
    Aborted,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrintJob {
    pub job_id: u32,
    pub printer_name: String,
    pub doc_name: String,
    pub output_file: Option<String>,
    pub datatype: String,
    pub pages: u32,
    pub in_page: bool,
    pub state: PrintJobState,
    pub spool_data: Vec<u8>,
}

#[derive(Debug, Clone)]
struct OpenPrinterHandle {
    printer_name: String,
    datatype: String,
    active_job_id: Option<u32>,
}

/// Implements `winspool.drv`, `localspl.dll` (local print provider), and `spoolss.dll` (spooler router).
pub struct PrintSpoolerDlls {
    next_handle: u64,
    next_job_id: u32,
    default_printer: String,
    printers: BTreeMap<String, PrinterRecord>,
    handles: BTreeMap<u64, OpenPrinterHandle>,
    jobs: BTreeMap<u32, PrintJob>,
    port_monitors: Vec<String>,
    spoolss_routed_calls: u64,
}

impl Default for PrintSpoolerDlls {
    fn default() -> Self {
        Self::new()
    }
}

impl PrintSpoolerDlls {
    pub fn new() -> Self {
        let mut printers = BTreeMap::new();
        let pdf_name = "Microsoft Print to PDF".to_string();
        printers.insert(
            pdf_name.clone(),
            PrinterRecord {
                name: pdf_name.clone(),
                port_name: "PORTPROMPT:".to_string(),
                driver_name: "Microsoft Print To PDF".to_string(),
                print_processor: "winprint".to_string(),
                datatype: "RAW".to_string(),
                comment: "Virtual PDF Printer".to_string(),
                location: "Local".to_string(),
                is_local: true,
                is_network: false,
                status: 0,
                default_dev_mode: DevMode::default_for_device(&pdf_name),
            },
        );
        let xps_name = "Microsoft XPS Document Writer".to_string();
        printers.insert(
            xps_name.clone(),
            PrinterRecord {
                name: xps_name.clone(),
                port_name: "PORTPROMPT:".to_string(),
                driver_name: "Microsoft XPS Document Writer v4".to_string(),
                print_processor: "winprint".to_string(),
                datatype: "RAW".to_string(),
                comment: "Virtual XPS Printer".to_string(),
                location: "Local".to_string(),
                is_local: true,
                is_network: false,
                status: 0,
                default_dev_mode: DevMode::default_for_device(&xps_name),
            },
        );
        let text_name = "vibeOS Generic / Text Only".to_string();
        printers.insert(
            text_name.clone(),
            PrinterRecord {
                name: text_name.clone(),
                port_name: "FILE:".to_string(),
                driver_name: "Generic / Text Only".to_string(),
                print_processor: "winprint".to_string(),
                datatype: "TEXT".to_string(),
                comment: "vibeOS Plaintext Spooler".to_string(),
                location: "Local".to_string(),
                is_local: true,
                is_network: false,
                status: 0,
                default_dev_mode: DevMode::default_for_device(&text_name),
            },
        );

        Self {
            next_handle: 0x3000,
            next_job_id: 1,
            default_printer: pdf_name,
            printers,
            handles: BTreeMap::new(),
            jobs: BTreeMap::new(),
            port_monitors: vec![
                "Local Port".to_string(),
                "Standard TCP/IP Port".to_string(),
                "WSD Port".to_string(),
            ],
            spoolss_routed_calls: 0,
        }
    }

    fn route_spoolss(&mut self) {
        self.spoolss_routed_calls = self.spoolss_routed_calls.saturating_add(1);
    }

    pub fn spoolss_routed_call_count(&self) -> u64 {
        self.spoolss_routed_calls
    }

    pub fn localspl_port_monitors(&self) -> &[String] {
        &self.port_monitors
    }

    pub fn add_printer_w(&mut self, record: PrinterRecord) {
        self.route_spoolss();
        self.printers.insert(record.name.clone(), record);
    }

    pub fn get_default_printer_w(&self) -> Result<String, u32> {
        if self.printers.contains_key(&self.default_printer) {
            Ok(self.default_printer.clone())
        } else {
            Err(ERROR_FILE_NOT_FOUND)
        }
    }

    pub fn set_default_printer_w(&mut self, printer_name: &str) -> Result<(), u32> {
        self.route_spoolss();
        if !self.printers.contains_key(printer_name) {
            return Err(ERROR_INVALID_PRINTER_NAME);
        }
        self.default_printer = printer_name.to_string();
        Ok(())
    }

    pub fn enum_printers_w(
        &mut self,
        flags: u32,
        name: Option<&str>,
        level: u32,
    ) -> Result<Vec<PrinterInfo>, u32> {
        self.route_spoolss();
        if !matches!(level, 1 | 2 | 4 | 5) {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let mut out = Vec::new();
        for p in self.printers.values() {
            if let Some(filter_name) = name {
                if !p.name.eq_ignore_ascii_case(filter_name) {
                    continue;
                }
            }
            if (flags & PRINTER_ENUM_DEFAULT) != 0 && p.name != self.default_printer {
                continue;
            }
            let want_local = (flags & PRINTER_ENUM_LOCAL) != 0;
            let want_conn = (flags & PRINTER_ENUM_CONNECTIONS) != 0;
            if (want_local || want_conn) && !((want_local && p.is_local) || (want_conn && p.is_network)) {
                continue;
            }
            let job_count = self
                .jobs
                .values()
                .filter(|j| j.printer_name == p.name && j.state == PrintJobState::Spooling)
                .count() as u32;
            out.push(PrinterInfo {
                level,
                name: p.name.clone(),
                port_name: p.port_name.clone(),
                driver_name: p.driver_name.clone(),
                comment: p.comment.clone(),
                status: p.status,
                jobs: job_count,
            });
        }
        Ok(out)
    }

    pub fn open_printer_w(
        &mut self,
        printer_name: Option<&str>,
        defaults: Option<PrinterDefaults>,
    ) -> Result<u64, u32> {
        self.route_spoolss();
        let target_name = match printer_name {
            Some(n) if !n.is_empty() => n.to_string(),
            _ => self.default_printer.clone(),
        };
        let printer = self
            .printers
            .get(&target_name)
            .ok_or(ERROR_INVALID_PRINTER_NAME)?;
        let datatype = defaults
            .and_then(|d| d.datatype)
            .unwrap_or_else(|| printer.datatype.clone());
        let handle = self.next_handle;
        self.next_handle += 1;
        self.handles.insert(
            handle,
            OpenPrinterHandle {
                printer_name: target_name,
                datatype,
                active_job_id: None,
            },
        );
        Ok(handle)
    }

    pub fn close_printer(&mut self, handle: u64) -> Result<(), u32> {
        self.route_spoolss();
        self.handles
            .remove(&handle)
            .map(|_| ())
            .ok_or(ERROR_INVALID_HANDLE)
    }

    pub fn start_doc_printer_w(
        &mut self,
        handle: u64,
        level: u32,
        doc_info: DocInfo1,
    ) -> Result<u32, u32> {
        self.route_spoolss();
        if level != 1 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let open = self.handles.get_mut(&handle).ok_or(ERROR_INVALID_HANDLE)?;
        let job_id = self.next_job_id;
        self.next_job_id += 1;
        let datatype = doc_info.datatype.unwrap_or_else(|| open.datatype.clone());
        let job = PrintJob {
            job_id,
            printer_name: open.printer_name.clone(),
            doc_name: doc_info.doc_name,
            output_file: doc_info.output_file,
            datatype,
            pages: 0,
            in_page: false,
            state: PrintJobState::Spooling,
            spool_data: Vec::new(),
        };
        open.active_job_id = Some(job_id);
        self.jobs.insert(job_id, job);
        Ok(job_id)
    }

    pub fn start_page_printer(&mut self, handle: u64) -> Result<(), u32> {
        self.route_spoolss();
        let job_id = self
            .handles
            .get(&handle)
            .ok_or(ERROR_INVALID_HANDLE)?
            .active_job_id
            .ok_or(ERROR_SPL_NO_STARTDOC)?;
        let job = self.jobs.get_mut(&job_id).ok_or(ERROR_SPL_NO_STARTDOC)?;
        job.in_page = true;
        job.pages += 1;
        Ok(())
    }

    pub fn end_page_printer(&mut self, handle: u64) -> Result<(), u32> {
        self.route_spoolss();
        let job_id = self
            .handles
            .get(&handle)
            .ok_or(ERROR_INVALID_HANDLE)?
            .active_job_id
            .ok_or(ERROR_SPL_NO_STARTDOC)?;
        let job = self.jobs.get_mut(&job_id).ok_or(ERROR_SPL_NO_STARTDOC)?;
        job.in_page = false;
        Ok(())
    }

    pub fn write_printer(&mut self, handle: u64, data: &[u8]) -> Result<usize, u32> {
        self.route_spoolss();
        let job_id = self
            .handles
            .get(&handle)
            .ok_or(ERROR_INVALID_HANDLE)?
            .active_job_id
            .ok_or(ERROR_SPL_NO_STARTDOC)?;
        let job = self.jobs.get_mut(&job_id).ok_or(ERROR_SPL_NO_STARTDOC)?;
        job.spool_data.extend_from_slice(data);
        Ok(data.len())
    }

    pub fn end_doc_printer(&mut self, handle: u64) -> Result<(), u32> {
        self.route_spoolss();
        let open = self.handles.get_mut(&handle).ok_or(ERROR_INVALID_HANDLE)?;
        let job_id = open.active_job_id.take().ok_or(ERROR_SPL_NO_STARTDOC)?;
        let job = self.jobs.get_mut(&job_id).ok_or(ERROR_SPL_NO_STARTDOC)?;
        job.in_page = false;
        job.state = PrintJobState::Spooled;
        Ok(())
    }

    pub fn abort_printer(&mut self, handle: u64) -> Result<(), u32> {
        self.route_spoolss();
        let open = self.handles.get_mut(&handle).ok_or(ERROR_INVALID_HANDLE)?;
        if let Some(job_id) = open.active_job_id.take() {
            if let Some(job) = self.jobs.get_mut(&job_id) {
                job.in_page = false;
                job.state = PrintJobState::Aborted;
            }
        }
        Ok(())
    }

    pub fn get_job(&self, job_id: u32) -> Option<&PrintJob> {
        self.jobs.get(&job_id)
    }

    pub fn enum_jobs_for_printer(&self, handle: u64) -> Result<Vec<PrintJob>, u32> {
        let open = self.handles.get(&handle).ok_or(ERROR_INVALID_HANDLE)?;
        Ok(self
            .jobs
            .values()
            .filter(|j| j.printer_name == open.printer_name)
            .cloned()
            .collect())
    }

    pub fn document_properties_w(
        &mut self,
        handle: u64,
        device_name: &str,
        dev_mode_in: Option<&DevMode>,
        mode: u32,
    ) -> Result<DevMode, u32> {
        self.route_spoolss();
        let printer_name = self
            .handles
            .get(&handle)
            .ok_or(ERROR_INVALID_HANDLE)?
            .printer_name
            .clone();
        let printer = self
            .printers
            .get_mut(&printer_name)
            .ok_or(ERROR_INVALID_PRINTER_NAME)?;

        let mut merged = printer.default_dev_mode.clone();
        if !device_name.is_empty() {
            merged.device_name = device_name.to_string();
        }
        if (mode & DM_IN_BUFFER) != 0 {
            if let Some(input) = dev_mode_in {
                if input.orientation == DMORIENT_PORTRAIT || input.orientation == DMORIENT_LANDSCAPE
                {
                    merged.orientation = input.orientation;
                }
                if input.paper_size > 0 {
                    merged.paper_size = input.paper_size;
                    if input.paper_size == DMPAPER_A4 {
                        merged.paper_width_tenths_mm = 2100;
                        merged.paper_length_tenths_mm = 2970;
                    } else if input.paper_size == DMPAPER_LETTER {
                        merged.paper_width_tenths_mm = 2159;
                        merged.paper_length_tenths_mm = 2794;
                    }
                }
                if input.copies >= 1 {
                    merged.copies = input.copies.min(999);
                }
                if input.print_quality_dpi > 0 {
                    merged.print_quality_dpi = input.print_quality_dpi;
                }
                if input.color == DMCOLOR_MONOCHROME || input.color == DMCOLOR_COLOR {
                    merged.color = input.color;
                }
                if matches!(
                    input.duplex,
                    DMDUP_SIMPLEX | DMDUP_VERTICAL | DMDUP_HORIZONTAL
                ) {
                    merged.duplex = input.duplex;
                }
                if (mode & DM_UPDATE) != 0 {
                    printer.default_dev_mode = merged.clone();
                }
            }
        }
        Ok(merged)
    }
}

// ---------------------------------------------------------------------------
// 2. Color Management: mscms.dll + icm32.dll
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ColorSpace {
    Srgb,
    LinearRgb,
    XyzD65,
    LabD65,
    Gray,
    Cmyk,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenderingIntent {
    Perceptual = 0,
    RelativeColorimetric = 1,
    Saturation = 2,
    AbsoluteColorimetric = 3,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ColorValue {
    /// sRGB channels in [0.0, 1.0].
    Srgb([f64; 3]),
    /// Linear-light RGB channels in [0.0, 1.0].
    LinearRgb([f64; 3]),
    /// CIE 1931 XYZ (D65 white point: X=0.95047, Y=1.0, Z=1.08883).
    Xyz([f64; 3]),
    /// CIE L*a*b* (D65).
    Lab([f64; 3]),
    /// Linear luminance gray in [0.0, 1.0].
    Gray(f64),
    /// Device CMYK in [0.0, 1.0].
    Cmyk([f64; 4]),
}

#[derive(Debug, Clone)]
pub struct ColorProfileHandle {
    pub handle: u64,
    pub path: String,
    pub space: ColorSpace,
}

#[derive(Debug, Clone)]
pub struct ColorTransformHandle {
    pub handle: u64,
    pub src_space: ColorSpace,
    pub dst_space: ColorSpace,
    pub intent: RenderingIntent,
}

// Exact IEC 61966-2-1 sRGB transfer functions and D65 XYZ matrices

pub fn srgb_to_linear_channel(c: f64) -> f64 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

pub fn linear_to_srgb_channel(c: f64) -> f64 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.0031308 {
        12.92 * c
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

pub fn srgb_to_linear(rgb: [f64; 3]) -> [f64; 3] {
    [
        srgb_to_linear_channel(rgb[0]),
        srgb_to_linear_channel(rgb[1]),
        srgb_to_linear_channel(rgb[2]),
    ]
}

pub fn linear_to_srgb(rgb: [f64; 3]) -> [f64; 3] {
    [
        linear_to_srgb_channel(rgb[0]),
        linear_to_srgb_channel(rgb[1]),
        linear_to_srgb_channel(rgb[2]),
    ]
}

pub fn linear_rgb_to_xyz_d65(rgb: [f64; 3]) -> [f64; 3] {
    let [r, g, b] = rgb;
    let x = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b;
    let y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b;
    let z = 0.0193339 * r + 0.1191920 * g + 0.9503041 * b;
    [x, y, z]
}

pub fn xyz_d65_to_linear_rgb(xyz: [f64; 3]) -> [f64; 3] {
    let [x, y, z] = xyz;
    let r = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
    let g = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
    let b = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;
    [r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0)]
}

const D65_XN: f64 = 0.95047;
const D65_YN: f64 = 1.00000;
const D65_ZN: f64 = 1.08883;

pub fn xyz_d65_to_lab(xyz: [f64; 3]) -> [f64; 3] {
    let f = |t: f64| -> f64 {
        if t > 0.008856 {
            t.cbrt()
        } else {
            7.787 * t + 16.0 / 116.0
        }
    };
    let fx = f(xyz[0] / D65_XN);
    let fy = f(xyz[1] / D65_YN);
    let fz = f(xyz[2] / D65_ZN);
    let l = 116.0 * fy - 16.0;
    let a = 500.0 * (fx - fy);
    let b = 200.0 * (fy - fz);
    [l, a, b]
}

pub fn lab_to_xyz_d65(lab: [f64; 3]) -> [f64; 3] {
    let fy = (lab[0] + 16.0) / 116.0;
    let fx = lab[1] / 500.0 + fy;
    let fz = fy - lab[2] / 200.0;
    let inv = |t: f64| -> f64 {
        let t3 = t * t * t;
        if t3 > 0.008856 {
            t3
        } else {
            (t - 16.0 / 116.0) / 7.787
        }
    };
    [inv(fx) * D65_XN, inv(fy) * D65_YN, inv(fz) * D65_ZN]
}

fn to_xyz_d65(val: ColorValue) -> [f64; 3] {
    match val {
        ColorValue::Srgb(rgb) => linear_rgb_to_xyz_d65(srgb_to_linear(rgb)),
        ColorValue::LinearRgb(rgb) => linear_rgb_to_xyz_d65(rgb),
        ColorValue::Xyz(xyz) => xyz,
        ColorValue::Lab(lab) => lab_to_xyz_d65(lab),
        ColorValue::Gray(g) => linear_rgb_to_xyz_d65([g, g, g]),
        ColorValue::Cmyk([c, m, y, k]) => {
            let r = (1.0 - c.clamp(0.0, 1.0)) * (1.0 - k.clamp(0.0, 1.0));
            let g = (1.0 - m.clamp(0.0, 1.0)) * (1.0 - k.clamp(0.0, 1.0));
            let b = (1.0 - y.clamp(0.0, 1.0)) * (1.0 - k.clamp(0.0, 1.0));
            linear_rgb_to_xyz_d65(srgb_to_linear([r, g, b]))
        }
    }
}

fn from_xyz_d65(xyz: [f64; 3], dst: ColorSpace) -> ColorValue {
    match dst {
        ColorSpace::XyzD65 => ColorValue::Xyz(xyz),
        ColorSpace::LinearRgb => ColorValue::LinearRgb(xyz_d65_to_linear_rgb(xyz)),
        ColorSpace::Srgb => ColorValue::Srgb(linear_to_srgb(xyz_d65_to_linear_rgb(xyz))),
        ColorSpace::LabD65 => ColorValue::Lab(xyz_d65_to_lab(xyz)),
        ColorSpace::Gray => ColorValue::Gray(xyz[1].clamp(0.0, 1.0)),
        ColorSpace::Cmyk => {
            let [r, g, b] = linear_to_srgb(xyz_d65_to_linear_rgb(xyz));
            let k = 1.0 - r.max(g).max(b);
            if k >= 1.0 - 1e-9 {
                ColorValue::Cmyk([0.0, 0.0, 0.0, 1.0])
            } else {
                let c = (1.0 - r - k) / (1.0 - k);
                let m = (1.0 - g - k) / (1.0 - k);
                let y = (1.0 - b - k) / (1.0 - k);
                ColorValue::Cmyk([c, m, y, k])
            }
        }
    }
}

/// Implements `mscms.dll` (Microsoft Color Management System) and `icm32.dll` (CMM engine).
pub struct ColorMgmtDlls {
    next_handle: u64,
    color_directory: String,
    standard_profiles: BTreeMap<u32, String>,
    open_profiles: BTreeMap<u64, ColorProfileHandle>,
    transforms: BTreeMap<u64, ColorTransformHandle>,
}

impl Default for ColorMgmtDlls {
    fn default() -> Self {
        Self::new()
    }
}

impl ColorMgmtDlls {
    pub fn new() -> Self {
        let color_dir = "C:\\Windows\\System32\\spool\\drivers\\color".to_string();
        let mut standard_profiles = BTreeMap::new();
        standard_profiles.insert(
            LCS_SRGB,
            format!("{color_dir}\\sRGB Color Space Profile.icm"),
        );
        standard_profiles.insert(
            LCS_WINDOWS_COLOR_SPACE,
            format!("{color_dir}\\sRGB Color Space Profile.icm"),
        );
        standard_profiles.insert(
            LCS_CALIBRATED_RGB,
            format!("{color_dir}\\wsRGB.cdmp"),
        );
        Self {
            next_handle: 0x4000,
            color_directory: color_dir,
            standard_profiles,
            open_profiles: BTreeMap::new(),
            transforms: BTreeMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> u64 {
        let h = self.next_handle;
        self.next_handle += 1;
        h
    }

    // --- mscms.dll ---

    pub fn get_color_directory_w(&self, _machine_name: Option<&str>) -> String {
        self.color_directory.clone()
    }

    pub fn get_standard_color_space_profile_w(
        &self,
        _machine_name: Option<&str>,
        scs_id: u32,
    ) -> Result<String, u32> {
        self.standard_profiles
            .get(&scs_id)
            .cloned()
            .ok_or(ERROR_FILE_NOT_FOUND)
    }

    pub fn set_standard_color_space_profile_w(
        &mut self,
        _machine_name: Option<&str>,
        scs_id: u32,
        profile_name: &str,
    ) -> Result<(), u32> {
        if profile_name.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        self.standard_profiles
            .insert(scs_id, profile_name.to_string());
        Ok(())
    }

    pub fn open_color_profile_w(&mut self, profile_path: &str) -> Result<u64, u32> {
        if profile_path.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let lower = profile_path.to_ascii_lowercase();
        let space = if lower.contains("xyz") {
            ColorSpace::XyzD65
        } else if lower.contains("linear") {
            ColorSpace::LinearRgb
        } else if lower.contains("lab") {
            ColorSpace::LabD65
        } else if lower.contains("cmyk") {
            ColorSpace::Cmyk
        } else if lower.contains("gray") {
            ColorSpace::Gray
        } else {
            ColorSpace::Srgb
        };
        let handle = self.alloc_handle();
        self.open_profiles.insert(
            handle,
            ColorProfileHandle {
                handle,
                path: profile_path.to_string(),
                space,
            },
        );
        Ok(handle)
    }

    pub fn close_color_profile(&mut self, handle: u64) -> Result<(), u32> {
        self.open_profiles
            .remove(&handle)
            .map(|_| ())
            .ok_or(ERROR_INVALID_HANDLE)
    }

    pub fn create_color_transform_w(
        &mut self,
        src_space: ColorSpace,
        dst_space: ColorSpace,
        intent: RenderingIntent,
    ) -> u64 {
        let handle = self.alloc_handle();
        self.transforms.insert(
            handle,
            ColorTransformHandle {
                handle,
                src_space,
                dst_space,
                intent,
            },
        );
        handle
    }

    pub fn delete_color_transform(&mut self, handle: u64) -> Result<(), u32> {
        self.transforms
            .remove(&handle)
            .map(|_| ())
            .ok_or(ERROR_INVALID_HANDLE)
    }

    /// `mscms.dll!TranslateColors` / `icm32.dll!CMTranslateColors`
    pub fn translate_colors(
        &self,
        transform_handle: u64,
        input: &[ColorValue],
    ) -> Result<Vec<ColorValue>, u32> {
        let xform = self
            .transforms
            .get(&transform_handle)
            .ok_or(ERROR_INVALID_HANDLE)?;
        let mut out = Vec::with_capacity(input.len());
        for &color in input {
            let result = match (color, xform.dst_space) {
                (ColorValue::Srgb(rgb), ColorSpace::LinearRgb) => {
                    ColorValue::LinearRgb(srgb_to_linear(rgb))
                }
                (ColorValue::LinearRgb(rgb), ColorSpace::Srgb) => {
                    ColorValue::Srgb(linear_to_srgb(rgb))
                }
                (ColorValue::LinearRgb(rgb), ColorSpace::XyzD65) => {
                    ColorValue::Xyz(linear_rgb_to_xyz_d65(rgb))
                }
                (ColorValue::Xyz(xyz), ColorSpace::LinearRgb) => {
                    ColorValue::LinearRgb(xyz_d65_to_linear_rgb(xyz))
                }
                _ => {
                    let xyz = to_xyz_d65(color);
                    from_xyz_d65(xyz, xform.dst_space)
                }
            };
            out.push(result);
        }
        Ok(out)
    }

    /// `mscms.dll!TranslateBitmapBits` for packed 8-bit RGB triples.
    pub fn translate_bitmap_bits_rgb8(
        &self,
        transform_handle: u64,
        pixels_rgb8: &[u8],
    ) -> Result<Vec<u8>, u32> {
        let xform = self
            .transforms
            .get(&transform_handle)
            .ok_or(ERROR_INVALID_HANDLE)?;
        if !pixels_rgb8.len().is_multiple_of(3) {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let mut out = Vec::with_capacity(pixels_rgb8.len());
        for px in pixels_rgb8.chunks_exact(3) {
            let input = match xform.src_space {
                ColorSpace::LinearRgb => ColorValue::LinearRgb([
                    px[0] as f64 / 255.0,
                    px[1] as f64 / 255.0,
                    px[2] as f64 / 255.0,
                ]),
                _ => ColorValue::Srgb([
                    px[0] as f64 / 255.0,
                    px[1] as f64 / 255.0,
                    px[2] as f64 / 255.0,
                ]),
            };
            let converted = self.translate_colors(transform_handle, &[input])?[0];
            let rgb = match converted {
                ColorValue::Srgb(c) | ColorValue::LinearRgb(c) | ColorValue::Xyz(c) => c,
                ColorValue::Gray(g) => [g, g, g],
                _ => linear_to_srgb(xyz_d65_to_linear_rgb(to_xyz_d65(converted))),
            };
            for ch in rgb {
                out.push((ch.clamp(0.0, 1.0) * 255.0).round() as u8);
            }
        }
        Ok(out)
    }

    // --- icm32.dll (CMM entry points) ---

    pub fn cm_get_info(&self, info_id: u32) -> u32 {
        match info_id {
            0 => 0x0005_0000, // CMM_WIN_VERSION
            1 => 0x4D53_4654, // 'MSFT' CMM_IDENT
            _ => 0x0002_0000, // CMM_CMM_VERSION
        }
    }

    pub fn cm_create_transform_ext(
        &mut self,
        src_profile_handle: u64,
        dst_profile_handle: u64,
        intent: RenderingIntent,
    ) -> Result<u64, u32> {
        let src_space = self
            .open_profiles
            .get(&src_profile_handle)
            .ok_or(ERROR_INVALID_HANDLE)?
            .space;
        let dst_space = self
            .open_profiles
            .get(&dst_profile_handle)
            .ok_or(ERROR_INVALID_HANDLE)?
            .space;
        Ok(self.create_color_transform_w(src_space, dst_space, intent))
    }

    pub fn cm_translate_colors(
        &self,
        transform_handle: u64,
        input: &[ColorValue],
    ) -> Result<Vec<ColorValue>, u32> {
        self.translate_colors(transform_handle, input)
    }

    pub fn cm_delete_transform(&mut self, transform_handle: u64) -> Result<(), u32> {
        self.delete_color_transform(transform_handle)
    }
}

//! Windows 11 OLE Automation (`oleaut32.dll`) and Cabinet (`cabinet.dll`) compatibility APIs.
//!
//! Implements zero-dependency Rust equivalents of:
//! - `oleaut32.dll`: Length-prefixed UTF-16LE `BStr` (`SysAllocString`, `SysFreeString`,
//!   `SysStringLen`), `Variant` (`VT_EMPTY`, `VT_I4`, `VT_R8`, `VT_BSTR`, `VT_BOOL`,
//!   `VT_ARRAY`, `variant_change_type`), multi-dimensional `SafeArray`, and `IDispatch`
//!   (`get_ids_of_names`, `invoke`).
//! - `cabinet.dll`: Microsoft `MSCF` (`0x4643534D`) `.cab` archive builder and parser
//!   supporting stored (`NONE`) and basic `MSZIP` (`CK` + DEFLATE) block framing with
//!   `CSUMCompute` checksums.

use std::collections::BTreeMap;

use super::shell_storage::{E_INVALIDARG, E_NOTIMPL};

// ============================================================================
// oleaut32.dll: BSTR, VARIANT, SAFEARRAY, IDispatch
// ============================================================================

pub const DISP_E_MEMBERNOTFOUND: i32 = 0x8002_0003u32 as i32;
pub const DISP_E_TYPEMISMATCH: i32 = 0x8002_0005u32 as i32;
pub const DISP_E_UNKNOWNNAME: i32 = 0x8002_0006u32 as i32;
pub const DISP_E_BADINDEX: i32 = 0x8002_000Bu32 as i32;
pub const DISP_E_OVERFLOW: i32 = 0x8002_000Au32 as i32;
pub const DISP_E_BADPARAMCOUNT: i32 = 0x8002_000Eu32 as i32;

pub const VT_EMPTY: u16 = 0;
pub const VT_I4: u16 = 3;
pub const VT_R8: u16 = 5;
pub const VT_BSTR: u16 = 8;
pub const VT_BOOL: u16 = 11;
pub const VT_VARIANT: u16 = 12;
pub const VT_ARRAY: u16 = 0x2000;

pub const VARIANT_TRUE: i16 = -1;
pub const VARIANT_FALSE: i16 = 0;

pub const DISPID_VALUE: i32 = 0;
pub const DISPID_UNKNOWN: i32 = -1;

pub const DISPATCH_METHOD: u16 = 0x1;
pub const DISPATCH_PROPERTYGET: u16 = 0x2;
pub const DISPATCH_PROPERTYPUT: u16 = 0x4;
pub const DISPATCH_PROPERTYPUTREF: u16 = 0x8;

/// Length-prefixed UTF-16LE `BSTR` (`[u32 byte_len][u16; n][0x0000u16]`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct BStr {
    units: Vec<u16>,
}

impl BStr {
    /// `SysAllocString` from a Rust UTF-8 string.
    pub fn sys_alloc_string(s: &str) -> Self {
        Self {
            units: s.encode_utf16().collect(),
        }
    }

    /// `SysAllocStringLen` from UTF-16 code units.
    pub fn sys_alloc_string_len(units: &[u16]) -> Self {
        Self {
            units: units.to_vec(),
        }
    }

    /// `SysAllocStringByteLen` from raw UTF-16LE bytes (truncates trailing odd byte if any).
    pub fn sys_alloc_string_byte_len(bytes: &[u8]) -> Self {
        let mut units = Vec::with_capacity(bytes.len() / 2);
        let mut chunks = bytes.chunks_exact(2);
        for c in &mut chunks {
            units.push(u16::from_le_bytes([c[0], c[1]]));
        }
        Self { units }
    }

    /// `SysStringLen`: number of UTF-16 code units excluding the NUL terminator.
    pub fn len(&self) -> u32 {
        self.units.len() as u32
    }

    /// `SysStringByteLen`: byte length excluding the trailing 2-byte NUL terminator.
    pub fn byte_len(&self) -> u32 {
        (self.units.len() * 2) as u32
    }

    pub fn is_empty(&self) -> bool {
        self.units.is_empty()
    }

    pub fn as_utf16(&self) -> &[u16] {
        &self.units
    }

    pub fn to_string_lossy(&self) -> String {
        String::from_utf16_lossy(&self.units)
    }

    /// Serialize into Windows in-memory `BSTR` layout: 4-byte LE byte length + UTF-16LE + NUL.
    pub fn to_wire_bytes(&self) -> Vec<u8> {
        let byte_len = self.byte_len();
        let mut out = Vec::with_capacity(4 + byte_len as usize + 2);
        out.extend_from_slice(&byte_len.to_le_bytes());
        for &u in &self.units {
            out.extend_from_slice(&u.to_le_bytes());
        }
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    /// Parse Windows in-memory `BSTR` layout: 4-byte LE byte length + UTF-16LE + NUL.
    pub fn from_wire_bytes(bytes: &[u8]) -> Result<Self, i32> {
        if bytes.len() < 6 {
            return Err(E_INVALIDARG);
        }
        let byte_len = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
        if !byte_len.is_multiple_of(2) || bytes.len() < 4 + byte_len + 2 {
            return Err(E_INVALIDARG);
        }
        let payload = &bytes[4..4 + byte_len];
        let term = u16::from_le_bytes([bytes[4 + byte_len], bytes[5 + byte_len]]);
        if term != 0 {
            return Err(E_INVALIDARG);
        }
        Ok(Self::sys_alloc_string_byte_len(payload))
    }
}

/// Dimension descriptor (`SAFEARRAYBOUND`) for a `SafeArray`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SafeArrayBound {
    pub c_elements: u32,
    pub l_lbound: i32,
}

impl SafeArrayBound {
    pub const fn new(c_elements: u32, l_lbound: i32) -> Self {
        Self {
            c_elements,
            l_lbound,
        }
    }

    pub fn ubound(&self) -> i32 {
        self.l_lbound + (self.c_elements as i32) - 1
    }
}

/// Multi-dimensional COM `SAFEARRAY` storing `Variant` elements in column-major order.
#[derive(Clone, Debug, PartialEq)]
pub struct SafeArray {
    elem_vt: u16,
    bounds: Vec<SafeArrayBound>,
    elements: Vec<Variant>,
}

impl SafeArray {
    /// `SafeArrayCreate`.
    pub fn create(elem_vt: u16, bounds: &[SafeArrayBound]) -> Result<Self, i32> {
        if bounds.is_empty() {
            return Err(E_INVALIDARG);
        }
        let mut total: usize = 1;
        for b in bounds {
            total = total
                .checked_mul(b.c_elements as usize)
                .ok_or(DISP_E_OVERFLOW)?;
        }
        let default_val = default_variant_for_vt(elem_vt);
        Ok(Self {
            elem_vt,
            bounds: bounds.to_vec(),
            elements: vec![default_val; total],
        })
    }

    pub fn elem_vt(&self) -> u16 {
        self.elem_vt
    }

    pub fn dims(&self) -> usize {
        self.bounds.len()
    }

    pub fn total_elements(&self) -> usize {
        self.elements.len()
    }

    /// `SafeArrayGetLBound` (1-based dimension index matching Win32).
    pub fn get_lbound(&self, dim_1based: usize) -> Result<i32, i32> {
        if dim_1based == 0 || dim_1based > self.bounds.len() {
            return Err(DISP_E_BADINDEX);
        }
        Ok(self.bounds[dim_1based - 1].l_lbound)
    }

    /// `SafeArrayGetUBound` (1-based dimension index matching Win32).
    pub fn get_ubound(&self, dim_1based: usize) -> Result<i32, i32> {
        if dim_1based == 0 || dim_1based > self.bounds.len() {
            return Err(DISP_E_BADINDEX);
        }
        Ok(self.bounds[dim_1based - 1].ubound())
    }

    fn flat_index(&self, indices: &[i32]) -> Result<usize, i32> {
        if indices.len() != self.bounds.len() {
            return Err(DISP_E_BADINDEX);
        }
        // COM SafeArray lays out dimension 0 as the fastest-varying stride.
        let mut offset: usize = 0;
        let mut stride: usize = 1;
        for (idx, bound) in indices.iter().zip(self.bounds.iter()) {
            let rel = idx.checked_sub(bound.l_lbound).ok_or(DISP_E_BADINDEX)?;
            if rel < 0 || (rel as u32) >= bound.c_elements {
                return Err(DISP_E_BADINDEX);
            }
            offset += (rel as usize) * stride;
            stride *= bound.c_elements as usize;
        }
        Ok(offset)
    }

    /// `SafeArrayGetElement`.
    pub fn get_element(&self, indices: &[i32]) -> Result<&Variant, i32> {
        let idx = self.flat_index(indices)?;
        Ok(&self.elements[idx])
    }

    /// `SafeArrayPutElement`.
    pub fn put_element(&mut self, indices: &[i32], value: Variant) -> Result<(), i32> {
        let idx = self.flat_index(indices)?;
        let coerced = if self.elem_vt == VT_VARIANT || value.vt() == self.elem_vt {
            value
        } else {
            value.variant_change_type(self.elem_vt)?
        };
        self.elements[idx] = coerced;
        Ok(())
    }
}

fn default_variant_for_vt(vt: u16) -> Variant {
    match vt {
        VT_I4 => Variant::I4(0),
        VT_R8 => Variant::R8(0.0),
        VT_BSTR => Variant::BStr(BStr::default()),
        VT_BOOL => Variant::Bool(false),
        _ => Variant::Empty,
    }
}

/// COM `VARIANT` supporting `VT_EMPTY`, `VT_I4`, `VT_R8`, `VT_BSTR`, `VT_BOOL`, and `VT_ARRAY`.
#[derive(Clone, Debug, PartialEq)]
pub enum Variant {
    Empty,
    I4(i32),
    R8(f64),
    BStr(BStr),
    Bool(bool),
    Array(SafeArray),
}

impl Variant {
    pub fn vt(&self) -> u16 {
        match self {
            Variant::Empty => VT_EMPTY,
            Variant::I4(_) => VT_I4,
            Variant::R8(_) => VT_R8,
            Variant::BStr(_) => VT_BSTR,
            Variant::Bool(_) => VT_BOOL,
            Variant::Array(sa) => VT_ARRAY | sa.elem_vt(),
        }
    }

    pub fn variant_init() -> Self {
        Variant::Empty
    }

    pub fn variant_clear(&mut self) {
        *self = Variant::Empty;
    }

    pub fn to_variant_bool(&self) -> Option<i16> {
        match self {
            Variant::Bool(true) => Some(VARIANT_TRUE),
            Variant::Bool(false) => Some(VARIANT_FALSE),
            _ => None,
        }
    }

    /// `VariantChangeType` coercion across scalar `VARIANT` types.
    pub fn variant_change_type(&self, target_vt: u16) -> Result<Variant, i32> {
        if self.vt() == target_vt {
            return Ok(self.clone());
        }
        match target_vt {
            VT_EMPTY => Ok(Variant::Empty),
            VT_I4 => match self {
                Variant::Empty => Ok(Variant::I4(0)),
                Variant::I4(v) => Ok(Variant::I4(*v)),
                Variant::R8(v) => {
                    if !v.is_finite() || *v < i32::MIN as f64 || *v > i32::MAX as f64 {
                        return Err(DISP_E_OVERFLOW);
                    }
                    Ok(Variant::I4(v.round() as i32))
                }
                Variant::Bool(b) => Ok(Variant::I4(if *b { VARIANT_TRUE as i32 } else { 0 })),
                Variant::BStr(bs) => {
                    let s = bs.to_string_lossy();
                    let trimmed = s.trim();
                    if let Ok(i) = trimmed.parse::<i32>() {
                        Ok(Variant::I4(i))
                    } else if let Ok(f) = trimmed.parse::<f64>() {
                        Variant::R8(f).variant_change_type(VT_I4)
                    } else {
                        Err(DISP_E_TYPEMISMATCH)
                    }
                }
                Variant::Array(_) => Err(DISP_E_TYPEMISMATCH),
            },
            VT_R8 => match self {
                Variant::Empty => Ok(Variant::R8(0.0)),
                Variant::I4(v) => Ok(Variant::R8(*v as f64)),
                Variant::R8(v) => Ok(Variant::R8(*v)),
                Variant::Bool(b) => Ok(Variant::R8(if *b { -1.0 } else { 0.0 })),
                Variant::BStr(bs) => {
                    let s = bs.to_string_lossy();
                    s.trim()
                        .parse::<f64>()
                        .map(Variant::R8)
                        .map_err(|_| DISP_E_TYPEMISMATCH)
                }
                Variant::Array(_) => Err(DISP_E_TYPEMISMATCH),
            },
            VT_BOOL => match self {
                Variant::Empty => Ok(Variant::Bool(false)),
                Variant::I4(v) => Ok(Variant::Bool(*v != 0)),
                Variant::R8(v) => Ok(Variant::Bool(*v != 0.0)),
                Variant::Bool(b) => Ok(Variant::Bool(*b)),
                Variant::BStr(bs) => {
                    let s = bs.to_string_lossy();
                    match s.trim().to_ascii_lowercase().as_str() {
                        "true" | "#true#" => Ok(Variant::Bool(true)),
                        "false" | "#false#" => Ok(Variant::Bool(false)),
                        other => other
                            .parse::<f64>()
                            .map(|f| Variant::Bool(f != 0.0))
                            .map_err(|_| DISP_E_TYPEMISMATCH),
                    }
                }
                Variant::Array(_) => Err(DISP_E_TYPEMISMATCH),
            },
            VT_BSTR => match self {
                Variant::Empty => Ok(Variant::BStr(BStr::default())),
                Variant::I4(v) => Ok(Variant::BStr(BStr::sys_alloc_string(&v.to_string()))),
                Variant::R8(v) => Ok(Variant::BStr(BStr::sys_alloc_string(&v.to_string()))),
                Variant::Bool(b) => Ok(Variant::BStr(BStr::sys_alloc_string(if *b {
                    "True"
                } else {
                    "False"
                }))),
                Variant::BStr(bs) => Ok(Variant::BStr(bs.clone())),
                Variant::Array(_) => Err(DISP_E_TYPEMISMATCH),
            },
            _ => Err(DISP_E_TYPEMISMATCH),
        }
    }
}

/// Parameters passed to `IDispatch::invoke`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DispParams {
    pub args: Vec<Variant>,
}

impl DispParams {
    pub fn new(args: Vec<Variant>) -> Self {
        Self { args }
    }
}

/// COM `IDispatch` late-binding automation interface.
pub trait IDispatch {
    fn get_type_info_count(&self) -> u32 {
        0
    }
    fn get_ids_of_names(&self, names: &[&str]) -> Result<Vec<i32>, i32>;
    fn invoke(&mut self, dispid: i32, flags: u16, params: &DispParams) -> Result<Variant, i32>;
}

type MethodHandler = Box<dyn FnMut(&[Variant]) -> Result<Variant, i32>>;

/// Concrete `IDispatch` automation object with named properties and methods.
pub struct DynamicDispatch {
    next_id: i32,
    name_to_id: BTreeMap<String, i32>,
    properties: BTreeMap<i32, Variant>,
    methods: BTreeMap<i32, MethodHandler>,
}

impl Default for DynamicDispatch {
    fn default() -> Self {
        Self::new()
    }
}

impl DynamicDispatch {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            name_to_id: BTreeMap::new(),
            properties: BTreeMap::new(),
            methods: BTreeMap::new(),
        }
    }

    pub fn register_property(&mut self, name: &str, initial: Variant) -> i32 {
        let id = self.next_id;
        self.next_id += 1;
        self.name_to_id.insert(name.to_ascii_lowercase(), id);
        self.properties.insert(id, initial);
        id
    }

    pub fn register_method<F>(&mut self, name: &str, handler: F) -> i32
    where
        F: FnMut(&[Variant]) -> Result<Variant, i32> + 'static,
    {
        let id = self.next_id;
        self.next_id += 1;
        self.name_to_id.insert(name.to_ascii_lowercase(), id);
        self.methods.insert(id, Box::new(handler));
        id
    }
}

impl IDispatch for DynamicDispatch {
    fn get_ids_of_names(&self, names: &[&str]) -> Result<Vec<i32>, i32> {
        let mut out = Vec::with_capacity(names.len());
        let mut unknown = false;
        for &n in names {
            if let Some(&id) = self.name_to_id.get(&n.to_ascii_lowercase()) {
                out.push(id);
            } else {
                out.push(DISPID_UNKNOWN);
                unknown = true;
            }
        }
        if unknown {
            Err(DISP_E_UNKNOWNNAME)
        } else {
            Ok(out)
        }
    }

    fn invoke(&mut self, dispid: i32, flags: u16, params: &DispParams) -> Result<Variant, i32> {
        if (flags & DISPATCH_METHOD) != 0
            && let Some(method) = self.methods.get_mut(&dispid)
        {
            return method(&params.args);
        }
        if (flags & DISPATCH_PROPERTYGET) != 0
            && let Some(val) = self.properties.get(&dispid)
        {
            return Ok(val.clone());
        }
        if (flags & (DISPATCH_PROPERTYPUT | DISPATCH_PROPERTYPUTREF)) != 0
            && let Some(slot) = self.properties.get_mut(&dispid)
        {
            if params.args.len() != 1 {
                return Err(DISP_E_BADPARAMCOUNT);
            }
            *slot = params.args[0].clone();
            return Ok(Variant::Empty);
        }
        if self.properties.contains_key(&dispid) || self.methods.contains_key(&dispid) {
            return Err(E_NOTIMPL);
        }
        Err(DISP_E_MEMBERNOTFOUND)
    }
}

/// Facade exposing standard `oleaut32.dll` entry points.
pub struct OleAut32;

impl OleAut32 {
    pub fn sys_alloc_string(s: &str) -> BStr {
        BStr::sys_alloc_string(s)
    }

    pub fn sys_free_string(_bstr: BStr) {}

    pub fn sys_string_len(bstr: &BStr) -> u32 {
        bstr.len()
    }

    pub fn variant_change_type(src: &Variant, target_vt: u16) -> Result<Variant, i32> {
        src.variant_change_type(target_vt)
    }

    pub fn safe_array_create(elem_vt: u16, bounds: &[SafeArrayBound]) -> Result<SafeArray, i32> {
        SafeArray::create(elem_vt, bounds)
    }
}

// ============================================================================
// cabinet.dll: Microsoft MSCF (0x4643534D) .cab parser and builder
// ============================================================================

/// Little-endian `"MSCF"` signature (`0x4643534D`).
pub const MSCF_SIGNATURE: u32 = 0x4643_534D;

pub const COMP_TYPE_NONE: u16 = 0x0000;
pub const COMP_TYPE_MSZIP: u16 = 0x0001;
pub const COMP_TYPE_MASK: u16 = 0x000F;

/// Maximum uncompressed payload per `CFDATA` block (32 KiB per CAB spec).
pub const CFDATA_MAX_UNCOMP: usize = 32_768;

/// Cabinet compression mode supported by the builder and parser.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CabCompression {
    None,
    MsZip,
}

impl CabCompression {
    pub const fn to_type_compress(self) -> u16 {
        match self {
            CabCompression::None => COMP_TYPE_NONE,
            CabCompression::MsZip => COMP_TYPE_MSZIP,
        }
    }
}

/// Errors produced when parsing or extracting a `.cab` archive.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CabError {
    Truncated,
    BadSignature(u32),
    UnsupportedCompression(u16),
    BadChecksum { expected: u32, actual: u32 },
    InvalidMsZipBlock,
    FileNotFound(String),
    CorruptArchive(&'static str),
}

/// 36-byte `CFHEADER` structure.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CfHeader {
    pub signature: u32,
    pub cb_cabinet: u32,
    pub coff_files: u32,
    pub version_minor: u8,
    pub version_major: u8,
    pub c_folders: u16,
    pub c_files: u16,
    pub flags: u16,
    pub set_id: u16,
    pub i_cabinet: u16,
}

/// 8-byte `CFFOLDER` structure.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CfFolder {
    pub coff_cab_start: u32,
    pub c_cf_data: u16,
    pub type_compress: u16,
}

/// `CFFILE` directory entry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CfFile {
    pub cb_file: u32,
    pub uoff_folder_start: u32,
    pub i_folder: u16,
    pub date: u16,
    pub time: u16,
    pub attribs: u16,
    pub name: String,
}

/// `CFDATA` block header + raw payload bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CfDataBlock {
    pub csum: u32,
    pub cb_data: u16,
    pub cb_uncomp: u16,
    pub payload: Vec<u8>,
}

/// Microsoft Cabinet specification `CSUMCompute` checksum.
pub fn csum_compute(data: &[u8], seed: u32) -> u32 {
    let mut csum = seed;
    let mut i = 0usize;
    let full_dwords = data.len() / 4;
    for _ in 0..full_dwords {
        let ul = u32::from_le_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]);
        csum ^= ul;
        i += 4;
    }
    let rem = data.len() - i;
    let mut ul = 0u32;
    if rem == 3 {
        ul = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8) | (data[i + 2] as u32);
    } else if rem == 2 {
        ul = ((data[i] as u32) << 8) | (data[i + 1] as u32);
    } else if rem == 1 {
        ul = data[i] as u32;
    }
    csum ^= ul;
    csum
}

/// Compute the full `CFDATA` checksum over `cb_data`, `cb_uncomp`, and payload.
pub fn cfdata_checksum(cb_data: u16, cb_uncomp: u16, payload: &[u8]) -> u32 {
    let mut hdr = [0u8; 4];
    hdr[0..2].copy_from_slice(&cb_data.to_le_bytes());
    hdr[2..4].copy_from_slice(&cb_uncomp.to_le_bytes());
    let payload_sum = csum_compute(payload, 0);
    csum_compute(&hdr, payload_sum)
}

/// Encode a single chunk into an MSZIP `CFDATA` payload (`"CK"` + RFC 1951 stored DEFLATE block).
fn encode_mszip_block(uncomp: &[u8]) -> Vec<u8> {
    // 2-byte "CK" signature + 1-byte DEFLATE header (BFINAL=1, BTYPE=00) + 2-byte LEN + 2-byte NLEN + data.
    let len = uncomp.len() as u16;
    let nlen = !len;
    let mut out = Vec::with_capacity(7 + uncomp.len());
    out.push(b'C');
    out.push(b'K');
    out.push(0x01); // BFINAL=1, BTYPE=00 (stored)
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(&nlen.to_le_bytes());
    out.extend_from_slice(uncomp);
    out
}

/// Decode an MSZIP `CFDATA` payload (`"CK"` + RFC 1951 DEFLATE stored or fixed-Huffman blocks).
fn decode_mszip_block(payload: &[u8], expected_uncomp: usize) -> Result<Vec<u8>, CabError> {
    if payload.len() < 3 || payload[0] != b'C' || payload[1] != b'K' {
        return Err(CabError::InvalidMsZipBlock);
    }
    let mut reader = BitReader::new(&payload[2..]);
    let mut out = Vec::with_capacity(expected_uncomp);

    loop {
        let bfinal = reader.read_bits(1).ok_or(CabError::InvalidMsZipBlock)?;
        let btype = reader.read_bits(2).ok_or(CabError::InvalidMsZipBlock)?;
        match btype {
            0 => {
                // Stored (uncompressed) block.
                reader.align_to_byte();
                let len = reader.read_u16_le().ok_or(CabError::InvalidMsZipBlock)?;
                let nlen = reader.read_u16_le().ok_or(CabError::InvalidMsZipBlock)?;
                if len != !nlen {
                    return Err(CabError::InvalidMsZipBlock);
                }
                let slice = reader
                    .read_bytes(len as usize)
                    .ok_or(CabError::InvalidMsZipBlock)?;
                out.extend_from_slice(slice);
            }
            1 => {
                // Fixed Huffman block (RFC 1951 section 3.2.6).
                decode_fixed_huffman_block(&mut reader, &mut out)?;
            }
            _ => return Err(CabError::InvalidMsZipBlock),
        }
        if bfinal == 1 {
            break;
        }
    }

    if out.len() != expected_uncomp {
        return Err(CabError::InvalidMsZipBlock);
    }
    Ok(out)
}

struct BitReader<'a> {
    data: &'a [u8],
    byte_pos: usize,
    bit_buf: u32,
    bit_count: u8,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self {
            data,
            byte_pos: 0,
            bit_buf: 0,
            bit_count: 0,
        }
    }

    fn read_bits(&mut self, n: u8) -> Option<u32> {
        while self.bit_count < n {
            if self.byte_pos >= self.data.len() {
                return None;
            }
            self.bit_buf |= (self.data[self.byte_pos] as u32) << self.bit_count;
            self.byte_pos += 1;
            self.bit_count += 8;
        }
        let mask = (1u32 << n) - 1;
        let val = self.bit_buf & mask;
        self.bit_buf >>= n;
        self.bit_count -= n;
        Some(val)
    }

    fn align_to_byte(&mut self) {
        let drop = self.bit_count % 8;
        self.bit_buf >>= drop;
        self.bit_count -= drop;
    }

    fn read_u16_le(&mut self) -> Option<u16> {
        let lo = self.read_bits(8)? as u16;
        let hi = self.read_bits(8)? as u16;
        Some(lo | (hi << 8))
    }

    fn read_bytes(&mut self, n: usize) -> Option<&'a [u8]> {
        // Drain any buffered whole bytes first by adjusting byte_pos backward.
        debug_assert!(self.bit_count.is_multiple_of(8));
        let buffered_bytes = (self.bit_count / 8) as usize;
        self.byte_pos -= buffered_bytes;
        self.bit_buf = 0;
        self.bit_count = 0;
        let end = self.byte_pos.checked_add(n)?;
        if end > self.data.len() {
            return None;
        }
        let slice = &self.data[self.byte_pos..end];
        self.byte_pos = end;
        Some(slice)
    }
}

fn decode_fixed_huffman_symbol(r: &mut BitReader<'_>) -> Option<u16> {
    // Read MSB-first Huffman code bit by bit (canonical fixed lengths 7, 8, 9).
    let mut code = 0u32;
    for len in 1..=9u8 {
        let bit = r.read_bits(1)?;
        code = (code << 1) | bit;
        match len {
            7 if code <= 0b001_0111 => return Some(256 + code as u16),
            8 if (0b0011_0000..=0b1011_1111).contains(&code) => {
                return Some((code - 0b0011_0000) as u16);
            }
            8 if (0b1100_0000..=0b1100_0111).contains(&code) => {
                return Some(280 + (code - 0b1100_0000) as u16);
            }
            9 if (0b1_1001_0000..=0b1_1111_1111).contains(&code) => {
                return Some(144 + (code - 0b1_1001_0000) as u16);
            }
            _ => {}
        }
    }
    None
}

fn decode_fixed_huffman_block(r: &mut BitReader<'_>, out: &mut Vec<u8>) -> Result<(), CabError> {
    const LEN_BASE: [u16; 29] = [
        3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
        131, 163, 195, 227, 258,
    ];
    const LEN_EXTRA: [u8; 29] = [
        0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
    ];
    const DIST_BASE: [u16; 30] = [
        1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
        2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
    ];
    const DIST_EXTRA: [u8; 30] = [
        0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12,
        13, 13,
    ];

    loop {
        let sym = decode_fixed_huffman_symbol(r).ok_or(CabError::InvalidMsZipBlock)?;
        if sym < 256 {
            out.push(sym as u8);
        } else if sym == 256 {
            break;
        } else if sym <= 285 {
            let lidx = (sym - 257) as usize;
            let extra = r
                .read_bits(LEN_EXTRA[lidx])
                .ok_or(CabError::InvalidMsZipBlock)? as usize;
            let length = LEN_BASE[lidx] as usize + extra;

            // Fixed distance code is 5 bits MSB-first.
            let mut dsym = 0u32;
            for _ in 0..5 {
                let b = r.read_bits(1).ok_or(CabError::InvalidMsZipBlock)?;
                dsym = (dsym << 1) | b;
            }
            if dsym >= 30 {
                return Err(CabError::InvalidMsZipBlock);
            }
            let dextra = r
                .read_bits(DIST_EXTRA[dsym as usize])
                .ok_or(CabError::InvalidMsZipBlock)? as usize;
            let dist = DIST_BASE[dsym as usize] as usize + dextra;
            if dist == 0 || dist > out.len() {
                return Err(CabError::InvalidMsZipBlock);
            }
            for _ in 0..length {
                let b = out[out.len() - dist];
                out.push(b);
            }
        } else {
            return Err(CabError::InvalidMsZipBlock);
        }
    }
    Ok(())
}

struct PendingCabFile {
    name: String,
    data: Vec<u8>,
    date: u16,
    time: u16,
    attribs: u16,
}

/// Builder for Microsoft `MSCF` `.cab` archives.
pub struct CabinetBuilder {
    compression: CabCompression,
    set_id: u16,
    files: Vec<PendingCabFile>,
}

impl Default for CabinetBuilder {
    fn default() -> Self {
        Self::new()
    }
}

impl CabinetBuilder {
    pub fn new() -> Self {
        Self {
            compression: CabCompression::None,
            set_id: 0,
            files: Vec::new(),
        }
    }

    pub fn set_compression(&mut self, compression: CabCompression) -> &mut Self {
        self.compression = compression;
        self
    }

    pub fn set_id(&mut self, set_id: u16) -> &mut Self {
        self.set_id = set_id;
        self
    }

    pub fn add_file(&mut self, name: impl Into<String>, data: Vec<u8>) -> &mut Self {
        self.add_file_with_meta(name, data, 0x598C, 0x6000, 0x0020)
    }

    pub fn add_file_with_meta(
        &mut self,
        name: impl Into<String>,
        data: Vec<u8>,
        date: u16,
        time: u16,
        attribs: u16,
    ) -> &mut Self {
        self.files.push(PendingCabFile {
            name: name.into(),
            data,
            date,
            time,
            attribs,
        });
        self
    }

    /// Serialize all added files into a valid single-folder `MSCF` `.cab` byte stream.
    pub fn build(&self) -> Vec<u8> {
        let mut folder_stream = Vec::new();
        let mut cf_files = Vec::with_capacity(self.files.len());
        for f in &self.files {
            let start = folder_stream.len() as u32;
            folder_stream.extend_from_slice(&f.data);
            cf_files.push(CfFile {
                cb_file: f.data.len() as u32,
                uoff_folder_start: start,
                i_folder: 0,
                date: f.date,
                time: f.time,
                attribs: f.attribs,
                name: f.name.clone(),
            });
        }

        // Split uncompressed folder stream into <= 32 KiB CFDATA blocks.
        let mut data_blocks = Vec::new();
        if folder_stream.is_empty() {
            let payload = match self.compression {
                CabCompression::None => Vec::new(),
                CabCompression::MsZip => encode_mszip_block(&[]),
            };
            let cb_data = payload.len() as u16;
            let csum = cfdata_checksum(cb_data, 0, &payload);
            data_blocks.push(CfDataBlock {
                csum,
                cb_data,
                cb_uncomp: 0,
                payload,
            });
        } else {
            for chunk in folder_stream.chunks(CFDATA_MAX_UNCOMP) {
                let payload = match self.compression {
                    CabCompression::None => chunk.to_vec(),
                    CabCompression::MsZip => encode_mszip_block(chunk),
                };
                let cb_data = payload.len() as u16;
                let cb_uncomp = chunk.len() as u16;
                let csum = cfdata_checksum(cb_data, cb_uncomp, &payload);
                data_blocks.push(CfDataBlock {
                    csum,
                    cb_data,
                    cb_uncomp,
                    payload,
                });
            }
        }

        // Layout: CFHEADER (36) + 1 * CFFOLDER (8) + CFFILE[] + CFDATA[].
        let coff_files: u32 = 36 + 8;
        let mut files_bytes = Vec::new();
        for f in &cf_files {
            files_bytes.extend_from_slice(&f.cb_file.to_le_bytes());
            files_bytes.extend_from_slice(&f.uoff_folder_start.to_le_bytes());
            files_bytes.extend_from_slice(&f.i_folder.to_le_bytes());
            files_bytes.extend_from_slice(&f.date.to_le_bytes());
            files_bytes.extend_from_slice(&f.time.to_le_bytes());
            files_bytes.extend_from_slice(&f.attribs.to_le_bytes());
            files_bytes.extend_from_slice(f.name.as_bytes());
            files_bytes.push(0);
        }

        let coff_cab_start = coff_files + files_bytes.len() as u32;
        let mut data_bytes = Vec::new();
        for b in &data_blocks {
            data_bytes.extend_from_slice(&b.csum.to_le_bytes());
            data_bytes.extend_from_slice(&b.cb_data.to_le_bytes());
            data_bytes.extend_from_slice(&b.cb_uncomp.to_le_bytes());
            data_bytes.extend_from_slice(&b.payload);
        }

        let cb_cabinet = coff_cab_start + data_bytes.len() as u32;
        let mut out = Vec::with_capacity(cb_cabinet as usize);

        // CFHEADER (36 bytes)
        out.extend_from_slice(&MSCF_SIGNATURE.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // reserved1
        out.extend_from_slice(&cb_cabinet.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // reserved2
        out.extend_from_slice(&coff_files.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes()); // reserved3
        out.push(3); // versionMinor
        out.push(1); // versionMajor
        out.extend_from_slice(&1u16.to_le_bytes()); // cFolders
        out.extend_from_slice(&(cf_files.len() as u16).to_le_bytes()); // cFiles
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&self.set_id.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // iCabinet

        // CFFOLDER (8 bytes)
        out.extend_from_slice(&coff_cab_start.to_le_bytes());
        out.extend_from_slice(&(data_blocks.len() as u16).to_le_bytes());
        out.extend_from_slice(&self.compression.to_type_compress().to_le_bytes());

        out.extend_from_slice(&files_bytes);
        out.extend_from_slice(&data_bytes);
        out
    }
}

/// Parsed Microsoft `MSCF` `.cab` archive.
#[derive(Clone, Debug)]
pub struct CabinetArchive {
    header: CfHeader,
    folders: Vec<CfFolder>,
    files: Vec<CfFile>,
    folder_blocks: Vec<Vec<CfDataBlock>>,
}

impl CabinetArchive {
    pub fn parse(bytes: &[u8]) -> Result<Self, CabError> {
        if bytes.len() < 36 {
            return Err(CabError::Truncated);
        }
        let signature = read_u32_le(bytes, 0)?;
        if signature != MSCF_SIGNATURE {
            return Err(CabError::BadSignature(signature));
        }
        let cb_cabinet = read_u32_le(bytes, 8)?;
        let coff_files = read_u32_le(bytes, 16)?;
        let version_minor = bytes[24];
        let version_major = bytes[25];
        let c_folders = read_u16_le(bytes, 26)?;
        let c_files = read_u16_le(bytes, 28)?;
        let flags = read_u16_le(bytes, 30)?;
        let set_id = read_u16_le(bytes, 32)?;
        let i_cabinet = read_u16_le(bytes, 34)?;

        let header = CfHeader {
            signature,
            cb_cabinet,
            coff_files,
            version_minor,
            version_major,
            c_folders,
            c_files,
            flags,
            set_id,
            i_cabinet,
        };

        // Optional reserve fields if flag 0x0004 (RESERVE_PRESENT) is set.
        let mut off = 36usize;
        let mut cb_cf_folder = 0usize;
        let mut cb_cf_data = 0usize;
        if (flags & 0x0004) != 0 {
            let cb_cf_header = read_u16_le(bytes, off)? as usize;
            cb_cf_folder = *bytes.get(off + 2).ok_or(CabError::Truncated)? as usize;
            cb_cf_data = *bytes.get(off + 3).ok_or(CabError::Truncated)? as usize;
            off += 4 + cb_cf_header;
        }
        if (flags & 0x0001) != 0 {
            // szCabinetPrev + szDiskPrev
            off = skip_cstr(bytes, off)?;
            off = skip_cstr(bytes, off)?;
        }
        if (flags & 0x0002) != 0 {
            // szCabinetNext + szDiskNext
            off = skip_cstr(bytes, off)?;
            off = skip_cstr(bytes, off)?;
        }

        let mut folders = Vec::with_capacity(c_folders as usize);
        for _ in 0..c_folders {
            let coff_cab_start = read_u32_le(bytes, off)?;
            let c_cf_data = read_u16_le(bytes, off + 4)?;
            let type_compress = read_u16_le(bytes, off + 6)?;
            off += 8 + cb_cf_folder;
            folders.push(CfFolder {
                coff_cab_start,
                c_cf_data,
                type_compress,
            });
        }

        let mut foff = coff_files as usize;
        let mut files = Vec::with_capacity(c_files as usize);
        for _ in 0..c_files {
            let cb_file = read_u32_le(bytes, foff)?;
            let uoff_folder_start = read_u32_le(bytes, foff + 4)?;
            let i_folder = read_u16_le(bytes, foff + 8)?;
            let date = read_u16_le(bytes, foff + 10)?;
            let time = read_u16_le(bytes, foff + 12)?;
            let attribs = read_u16_le(bytes, foff + 14)?;
            let (name, next_off) = read_cstr(bytes, foff + 16)?;
            foff = next_off;
            files.push(CfFile {
                cb_file,
                uoff_folder_start,
                i_folder,
                date,
                time,
                attribs,
                name,
            });
        }

        let mut folder_blocks = Vec::with_capacity(folders.len());
        for folder in &folders {
            let mut doff = folder.coff_cab_start as usize;
            let mut blocks = Vec::with_capacity(folder.c_cf_data as usize);
            for _ in 0..folder.c_cf_data {
                let csum = read_u32_le(bytes, doff)?;
                let cb_data = read_u16_le(bytes, doff + 4)?;
                let cb_uncomp = read_u16_le(bytes, doff + 6)?;
                doff += 8 + cb_cf_data;
                let end = doff.checked_add(cb_data as usize).ok_or(CabError::Truncated)?;
                if end > bytes.len() {
                    return Err(CabError::Truncated);
                }
                let payload = bytes[doff..end].to_vec();
                doff = end;
                blocks.push(CfDataBlock {
                    csum,
                    cb_data,
                    cb_uncomp,
                    payload,
                });
            }
            folder_blocks.push(blocks);
        }

        Ok(Self {
            header,
            folders,
            files,
            folder_blocks,
        })
    }

    pub fn header(&self) -> &CfHeader {
        &self.header
    }

    pub fn folders(&self) -> &[CfFolder] {
        &self.folders
    }

    pub fn files(&self) -> &[CfFile] {
        &self.files
    }

    /// Verify non-zero `CFDATA` checksums across all folders.
    pub fn verify_checksums(&self) -> Result<(), CabError> {
        for blocks in &self.folder_blocks {
            for b in blocks {
                if b.csum != 0 {
                    let actual = cfdata_checksum(b.cb_data, b.cb_uncomp, &b.payload);
                    if actual != b.csum {
                        return Err(CabError::BadChecksum {
                            expected: b.csum,
                            actual,
                        });
                    }
                }
            }
        }
        Ok(())
    }

    /// Decompress an entire folder stream by index.
    pub fn decompress_folder(&self, folder_index: usize) -> Result<Vec<u8>, CabError> {
        let folder = self
            .folders
            .get(folder_index)
            .ok_or(CabError::CorruptArchive("invalid folder index"))?;
        let blocks = self
            .folder_blocks
            .get(folder_index)
            .ok_or(CabError::CorruptArchive("missing folder blocks"))?;
        let comp = folder.type_compress & COMP_TYPE_MASK;
        let mut out = Vec::new();
        for b in blocks {
            if b.csum != 0 {
                let actual = cfdata_checksum(b.cb_data, b.cb_uncomp, &b.payload);
                if actual != b.csum {
                    return Err(CabError::BadChecksum {
                        expected: b.csum,
                        actual,
                    });
                }
            }
            match comp {
                COMP_TYPE_NONE => out.extend_from_slice(&b.payload),
                COMP_TYPE_MSZIP => {
                    let dec = decode_mszip_block(&b.payload, b.cb_uncomp as usize)?;
                    out.extend_from_slice(&dec);
                }
                other => return Err(CabError::UnsupportedCompression(other)),
            }
        }
        Ok(out)
    }

    /// Extract a named file (case-insensitive) from the archive.
    pub fn extract_file(&self, name: &str) -> Result<Vec<u8>, CabError> {
        let target = name.to_ascii_lowercase();
        let entry = self
            .files
            .iter()
            .find(|f| f.name.to_ascii_lowercase() == target)
            .ok_or_else(|| CabError::FileNotFound(name.to_string()))?;
        let folder_data = self.decompress_folder(entry.i_folder as usize)?;
        let start = entry.uoff_folder_start as usize;
        let end = start
            .checked_add(entry.cb_file as usize)
            .ok_or(CabError::CorruptArchive("file offset overflow"))?;
        if end > folder_data.len() {
            return Err(CabError::CorruptArchive("file exceeds folder data"));
        }
        Ok(folder_data[start..end].to_vec())
    }
}

fn read_u16_le(bytes: &[u8], off: usize) -> Result<u16, CabError> {
    if off + 2 > bytes.len() {
        return Err(CabError::Truncated);
    }
    Ok(u16::from_le_bytes([bytes[off], bytes[off + 1]]))
}

fn read_u32_le(bytes: &[u8], off: usize) -> Result<u32, CabError> {
    if off + 4 > bytes.len() {
        return Err(CabError::Truncated);
    }
    Ok(u32::from_le_bytes([
        bytes[off],
        bytes[off + 1],
        bytes[off + 2],
        bytes[off + 3],
    ]))
}

fn read_cstr(bytes: &[u8], off: usize) -> Result<(String, usize), CabError> {
    let mut i = off;
    while i < bytes.len() && bytes[i] != 0 {
        i += 1;
    }
    if i >= bytes.len() {
        return Err(CabError::Truncated);
    }
    let s = String::from_utf8_lossy(&bytes[off..i]).into_owned();
    Ok((s, i + 1))
}

fn skip_cstr(bytes: &[u8], off: usize) -> Result<usize, CabError> {
    let (_, next) = read_cstr(bytes, off)?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bstr_variant_safearray_and_idispatch() {
        let bs = OleAut32::sys_alloc_string("vibeOS 11");
        assert_eq!(OleAut32::sys_string_len(&bs), 9);
        let wire = bs.to_wire_bytes();
        assert_eq!(wire.len(), 4 + 18 + 2);
        let parsed = BStr::from_wire_bytes(&wire).unwrap();
        assert_eq!(parsed.to_string_lossy(), "vibeOS 11");

        // Variant coercions
        let v_str = Variant::BStr(BStr::sys_alloc_string("42"));
        assert_eq!(
            OleAut32::variant_change_type(&v_str, VT_I4).unwrap(),
            Variant::I4(42)
        );
        assert_eq!(
            OleAut32::variant_change_type(&Variant::I4(1), VT_BOOL).unwrap(),
            Variant::Bool(true)
        );
        assert_eq!(
            OleAut32::variant_change_type(&Variant::Bool(true), VT_I4).unwrap(),
            Variant::I4(-1)
        );

        // 2D SafeArray with non-zero lower bounds
        let mut sa = OleAut32::safe_array_create(
            VT_I4,
            &[SafeArrayBound::new(2, 1), SafeArrayBound::new(3, 10)],
        )
        .unwrap();
        assert_eq!(sa.get_lbound(1).unwrap(), 1);
        assert_eq!(sa.get_ubound(1).unwrap(), 2);
        assert_eq!(sa.get_lbound(2).unwrap(), 10);
        assert_eq!(sa.get_ubound(2).unwrap(), 12);
        sa.put_element(&[2, 11], Variant::I4(99)).unwrap();
        assert_eq!(sa.get_element(&[2, 11]).unwrap(), &Variant::I4(99));
        assert_eq!(sa.get_element(&[0, 10]), Err(DISP_E_BADINDEX));

        // IDispatch
        let mut disp = DynamicDispatch::new();
        disp.register_property("Title", Variant::BStr(BStr::sys_alloc_string("Shell")));
        disp.register_method("Add", |args| {
            let a = match args.first() {
                Some(v) => match v.variant_change_type(VT_I4)? {
                    Variant::I4(n) => n,
                    _ => unreachable!(),
                },
                None => return Err(DISP_E_BADPARAMCOUNT),
            };
            let b = match args.get(1) {
                Some(v) => match v.variant_change_type(VT_I4)? {
                    Variant::I4(n) => n,
                    _ => unreachable!(),
                },
                None => return Err(DISP_E_BADPARAMCOUNT),
            };
            Ok(Variant::I4(a + b))
        });

        let ids = disp.get_ids_of_names(&["Title", "Add"]).unwrap();
        let title = disp
            .invoke(ids[0], DISPATCH_PROPERTYGET, &DispParams::default())
            .unwrap();
        assert_eq!(title, Variant::BStr(BStr::sys_alloc_string("Shell")));
        let sum = disp
            .invoke(
                ids[1],
                DISPATCH_METHOD,
                &DispParams::new(vec![Variant::I4(17), Variant::I4(25)]),
            )
            .unwrap();
        assert_eq!(sum, Variant::I4(42));
    }

    #[test]
    fn cabinet_roundtrip_stored_and_mszip() {
        for mode in [CabCompression::None, CabCompression::MsZip] {
            let mut builder = CabinetBuilder::new();
            builder.set_compression(mode).set_id(0x1234);
            let payload_a = b"Windows 11 Cabinet Test Payload".to_vec();
            let payload_b = vec![0xABu8; 40_000]; // Spans multiple 32 KiB CFDATA blocks.
            builder
                .add_file("readme.txt", payload_a.clone())
                .add_file("big.bin", payload_b.clone());

            let cab_bytes = builder.build();
            let archive = CabinetArchive::parse(&cab_bytes).unwrap();
            assert_eq!(archive.header().signature, MSCF_SIGNATURE);
            assert_eq!(archive.header().c_files, 2);
            archive.verify_checksums().unwrap();

            assert_eq!(archive.extract_file("README.TXT").unwrap(), payload_a);
            assert_eq!(archive.extract_file("big.bin").unwrap(), payload_b);
        }
    }
}

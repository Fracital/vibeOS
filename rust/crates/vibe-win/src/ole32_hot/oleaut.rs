//! `oleaut32.dll` + Property Store (`PropVariant`) hot paths:
//! `Bstr` (with exact 4-byte LE byte-length prefix + UTF-16LE + NUL layout),
//! `Variant` + full `VariantChangeType` coercion matrix, `SafeArray`, and `PropVariant`.

use super::com_runtime::{
    ComObjectId, Guid, HResult, DISP_E_ARRAYISLOCKED, DISP_E_BADINDEX, DISP_E_BADVARTYPE,
    DISP_E_OVERFLOW, DISP_E_TYPEMISMATCH, E_INVALIDARG, E_UNEXPECTED, S_OK,
};

// ---------------------------------------------------------------------------
// VARENUM / VARIANT_BOOL / VARIANT_CHANGE_TYPE flags
// ---------------------------------------------------------------------------

pub const VT_EMPTY: u16 = 0;
pub const VT_NULL: u16 = 1;
pub const VT_I2: u16 = 2;
pub const VT_I4: u16 = 3;
pub const VT_R4: u16 = 4;
pub const VT_R8: u16 = 5;
pub const VT_BSTR: u16 = 8;
pub const VT_DISPATCH: u16 = 9;
pub const VT_BOOL: u16 = 11;
pub const VT_UNKNOWN: u16 = 13;
pub const VT_UI4: u16 = 19;
pub const VT_I8: u16 = 20;
pub const VT_UI8: u16 = 21;
pub const VT_LPWSTR: u16 = 31;
pub const VT_FILETIME: u16 = 64;
pub const VT_BLOB: u16 = 65;
pub const VT_CLSID: u16 = 72;
pub const VT_VECTOR: u16 = 0x1000;
pub const VT_ARRAY: u16 = 0x2000;

pub const VARIANT_TRUE: i16 = -1;
pub const VARIANT_FALSE: i16 = 0;

pub const VARIANT_NOVALUEPROP: u16 = 0x0001;
pub const VARIANT_ALPHABOOL: u16 = 0x0002;
pub const VARIANT_NOUSEROVERRIDE: u16 = 0x0004;
pub const VARIANT_LOCALBOOL: u16 = 0x0010;

// ---------------------------------------------------------------------------
// Bstr (exact Win32 BSTR memory layout: [u32_le byte_len][utf16le...][0, 0])
// ---------------------------------------------------------------------------

/// COM Automation `BSTR` storing the exact Windows binary representation:
/// 4-byte little-endian byte-length prefix (excluding trailing NUL),
/// followed by UTF-16LE code units, followed by a 2-byte UTF-16LE NUL terminator.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Bstr {
    /// `None` represents a `NULL` BSTR; `Some(bytes)` holds `[u32_le_byte_len][utf16le][0, 0]`.
    raw: Option<Vec<u8>>,
}

impl Bstr {
    /// Constructs a `NULL` BSTR (`SysStringLen == 0`, `is_null() == true`).
    pub const fn null() -> Self {
        Self { raw: None }
    }

    pub fn is_null(&self) -> bool {
        self.raw.is_none()
    }

    /// Returns the raw `[u32_le_byte_len][utf16le_payload][0x00, 0x00]` backing buffer.
    pub fn as_raw_bytes(&self) -> Option<&[u8]> {
        self.raw.as_deref()
    }

    /// Returns the UTF-16LE payload bytes (excluding the 4-byte prefix and 2-byte NUL).
    pub fn payload_bytes(&self) -> &[u8] {
        let Some(raw) = self.raw.as_deref() else {
            return &[];
        };
        let byte_len = sys_string_byte_len(self) as usize;
        &raw[4..4 + byte_len]
    }

    /// Decodes the BSTR payload into UTF-16 code units (preserving embedded NULs).
    pub fn to_utf16(&self) -> Vec<u16> {
        let bytes = self.payload_bytes();
        let mut out = Vec::with_capacity(bytes.len() / 2);
        for chunk in bytes.chunks_exact(2) {
            out.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        out
    }

    /// Converts the BSTR payload to a Rust `String` (lossy for unpaired surrogates).
    pub fn to_string_lossy(&self) -> String {
        String::from_utf16_lossy(&self.to_utf16())
    }
}

/// `SysAllocString(psz)`: encodes `s` up to the first NUL character into a `Bstr`
/// with a 4-byte LE byte-length prefix and trailing UTF-16LE NUL.
pub fn sys_alloc_string(s: &str) -> Bstr {
    let prefix_str = match s.find('\0') {
        Some(idx) => &s[..idx],
        None => s,
    };
    let units: Vec<u16> = prefix_str.encode_utf16().collect();
    sys_alloc_string_len(&units, units.len())
}

/// `SysAllocString` from a UTF-16 slice (stops at the first `0` code unit).
pub fn sys_alloc_string_utf16(units: &[u16]) -> Bstr {
    let len = units.iter().position(|&c| c == 0).unwrap_or(units.len());
    sys_alloc_string_len(&units[..len], len)
}

/// `SysAllocStringLen(pch, cch)`: allocates a `Bstr` of exactly `len` UTF-16 code units,
/// preserving embedded NULs and zero-padding if `units.len() < len`.
pub fn sys_alloc_string_len(units: &[u16], len: usize) -> Bstr {
    let byte_len = (len as u32).saturating_mul(2);
    let mut raw = Vec::with_capacity(4 + (byte_len as usize) + 2);
    raw.extend_from_slice(&byte_len.to_le_bytes());
    let copy_len = units.len().min(len);
    for &u in &units[..copy_len] {
        raw.extend_from_slice(&u.to_le_bytes());
    }
    for _ in copy_len..len {
        raw.extend_from_slice(&0u16.to_le_bytes());
    }
    // Trailing UTF-16LE NUL terminator (not counted in byte_len).
    raw.extend_from_slice(&0u16.to_le_bytes());
    Bstr { raw: Some(raw) }
}

/// `SysReAllocString(pbstr, psz)`: replaces `bstr` with a newly allocated string.
pub fn sys_realloc_string(bstr: &mut Bstr, s: &str) -> bool {
    *bstr = sys_alloc_string(s);
    true
}

/// `SysStringByteLen(bstr)`: reads the 4-byte LE byte-length prefix (`0` for NULL BSTR).
pub fn sys_string_byte_len(bstr: &Bstr) -> u32 {
    let Some(raw) = bstr.raw.as_deref() else {
        return 0;
    };
    if raw.len() < 4 {
        return 0;
    }
    u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]])
}

/// `SysStringLen(bstr)`: returns the number of UTF-16 code units (`SysStringByteLen / 2`).
pub fn sys_string_len(bstr: &Bstr) -> u32 {
    sys_string_byte_len(bstr) / 2
}

/// `SysFreeString(bstr)`: releases the BSTR buffer and resets it to `NULL`.
pub fn sys_free_string(bstr: &mut Bstr) {
    bstr.raw = None;
}

// ---------------------------------------------------------------------------
// SafeArray
// ---------------------------------------------------------------------------

/// `SAFEARRAYBOUND` descriptor for a single dimension.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SafeArrayBound {
    pub c_elements: u32,
    pub l_lbound: i32,
}

/// COM Automation `SAFEARRAY` supporting 1D and multi-dimensional arrays,
/// arbitrary lower bounds, and `SafeArrayAccessData`/`UnaccessData` lock counting.
#[derive(Debug, Clone, PartialEq)]
pub struct SafeArray {
    vt: u16,
    bounds: Vec<SafeArrayBound>,
    elements: Vec<Variant>,
    lock_count: u32,
}

impl SafeArray {
    pub fn element_vt(&self) -> u16 {
        self.vt
    }

    pub fn dims(&self) -> usize {
        self.bounds.len()
    }

    pub fn lock_count(&self) -> u32 {
        self.lock_count
    }

    pub fn len(&self) -> usize {
        self.elements.len()
    }

    pub fn is_empty(&self) -> bool {
        self.elements.is_empty()
    }

    fn flat_index(&self, indices: &[i32]) -> Result<usize, HResult> {
        if indices.len() != self.bounds.len() {
            return Err(DISP_E_BADINDEX);
        }
        // Standard column-major SAFEARRAY indexing (dim 0 varies fastest).
        let mut flat: usize = 0;
        let mut stride: usize = 1;
        for (idx, bound) in indices.iter().zip(self.bounds.iter()) {
            let offset = (*idx as i64) - (bound.l_lbound as i64);
            if offset < 0 || offset >= bound.c_elements as i64 {
                return Err(DISP_E_BADINDEX);
            }
            flat += (offset as usize) * stride;
            stride = stride.saturating_mul(bound.c_elements as usize);
        }
        Ok(flat)
    }
}

fn default_variant_for_vt(vt: u16) -> Result<Variant, HResult> {
    match vt {
        VT_EMPTY => Ok(Variant::Empty),
        VT_NULL => Ok(Variant::Null),
        VT_I2 => Ok(Variant::I2(0)),
        VT_I4 => Ok(Variant::I4(0)),
        VT_I8 => Ok(Variant::I8(0)),
        VT_UI4 => Ok(Variant::UI4(0)),
        VT_R4 => Ok(Variant::R4(0.0)),
        VT_R8 => Ok(Variant::R8(0.0)),
        VT_BOOL => Ok(Variant::Bool(false)),
        VT_BSTR => Ok(Variant::Bstr(Bstr::null())),
        VT_DISPATCH => Ok(Variant::Dispatch(0)),
        VT_UNKNOWN => Ok(Variant::Unknown(0)),
        _ => Err(DISP_E_BADVARTYPE),
    }
}

/// `SafeArrayCreate(vt, cDims, rgsabound)`.
pub fn safe_array_create(vt: u16, bounds: &[SafeArrayBound]) -> Result<SafeArray, HResult> {
    if bounds.is_empty() {
        return Err(E_INVALIDARG);
    }
    let default_val = default_variant_for_vt(vt)?;
    let mut total: usize = 1;
    for b in bounds {
        total = total
            .checked_mul(b.c_elements as usize)
            .ok_or(DISP_E_OVERFLOW)?;
    }
    Ok(SafeArray {
        vt,
        bounds: bounds.to_vec(),
        elements: vec![default_val; total],
        lock_count: 0,
    })
}

/// `SafeArrayDestroy(psa)`: fails with `DISP_E_ARRAYISLOCKED` if locked.
pub fn safe_array_destroy(sa: &mut Option<SafeArray>) -> HResult {
    let Some(arr) = sa.as_ref() else {
        return S_OK;
    };
    if arr.lock_count > 0 {
        return DISP_E_ARRAYISLOCKED;
    }
    *sa = None;
    S_OK
}

/// `SafeArrayGetLBound(psa, nDim, plLbound)` (`dim` is 1-based per Win32).
pub fn safe_array_get_lbound(sa: &SafeArray, dim: u32) -> Result<i32, HResult> {
    if dim == 0 || (dim as usize) > sa.bounds.len() {
        return Err(DISP_E_BADINDEX);
    }
    Ok(sa.bounds[(dim - 1) as usize].l_lbound)
}

/// `SafeArrayGetUBound(psa, nDim, plUbound)` (`dim` is 1-based per Win32).
pub fn safe_array_get_ubound(sa: &SafeArray, dim: u32) -> Result<i32, HResult> {
    if dim == 0 || (dim as usize) > sa.bounds.len() {
        return Err(DISP_E_BADINDEX);
    }
    let b = sa.bounds[(dim - 1) as usize];
    let ub = (b.l_lbound as i64) + (b.c_elements as i64) - 1;
    i32::try_from(ub).map_err(|_| DISP_E_OVERFLOW)
}

/// `SafeArrayAccessData(psa, ppvData)`: locks the array and returns mutable access to its storage.
pub fn safe_array_access_data(sa: &mut SafeArray) -> Result<&mut [Variant], HResult> {
    sa.lock_count = sa.lock_count.saturating_add(1);
    Ok(sa.elements.as_mut_slice())
}

/// `SafeArrayUnaccessData(psa)`: decrements the array lock count.
pub fn safe_array_unaccess_data(sa: &mut SafeArray) -> HResult {
    if sa.lock_count == 0 {
        return E_UNEXPECTED;
    }
    sa.lock_count -= 1;
    S_OK
}

/// `SafeArrayGetElement(psa, rgIndices, pv)`.
pub fn safe_array_get_element(sa: &SafeArray, indices: &[i32]) -> Result<Variant, HResult> {
    let idx = sa.flat_index(indices)?;
    Ok(sa.elements[idx].clone())
}

/// `SafeArrayPutElement(psa, rgIndices, pv)`.
pub fn safe_array_put_element(
    sa: &mut SafeArray,
    indices: &[i32],
    value: Variant,
) -> HResult {
    let idx = match sa.flat_index(indices) {
        Ok(i) => i,
        Err(hr) => return hr,
    };
    if sa.vt != VT_EMPTY && value.vt() != sa.vt {
        let mut coerced = Variant::Empty;
        let hr = variant_change_type(&mut coerced, &value, 0, sa.vt);
        if hr < 0 {
            return hr;
        }
        sa.elements[idx] = coerced;
    } else {
        sa.elements[idx] = value;
    }
    S_OK
}

// ---------------------------------------------------------------------------
// Variant & VariantChangeType coercion matrix
// ---------------------------------------------------------------------------

/// COM Automation `VARIANT` tagged union.
#[derive(Debug, Clone, PartialEq, Default)]
pub enum Variant {
    #[default]
    Empty,
    Null,
    I2(i16),
    I4(i32),
    I8(i64),
    UI4(u32),
    R4(f32),
    R8(f64),
    Bool(bool),
    Bstr(Bstr),
    Dispatch(ComObjectId),
    Unknown(ComObjectId),
    Array(Box<SafeArray>),
}

impl Variant {
    pub fn vt(&self) -> u16 {
        match self {
            Variant::Empty => VT_EMPTY,
            Variant::Null => VT_NULL,
            Variant::I2(_) => VT_I2,
            Variant::I4(_) => VT_I4,
            Variant::I8(_) => VT_I8,
            Variant::UI4(_) => VT_UI4,
            Variant::R4(_) => VT_R4,
            Variant::R8(_) => VT_R8,
            Variant::Bool(_) => VT_BOOL,
            Variant::Bstr(_) => VT_BSTR,
            Variant::Dispatch(_) => VT_DISPATCH,
            Variant::Unknown(_) => VT_UNKNOWN,
            Variant::Array(sa) => VT_ARRAY | sa.element_vt(),
        }
    }

    pub fn from_variant_bool(v: i16) -> Self {
        Variant::Bool(v != VARIANT_FALSE)
    }

    pub fn as_variant_bool(&self) -> Option<i16> {
        match self {
            Variant::Bool(true) => Some(VARIANT_TRUE),
            Variant::Bool(false) => Some(VARIANT_FALSE),
            _ => None,
        }
    }
}

/// `VariantInit(pvarg)`.
pub fn variant_init() -> Variant {
    Variant::Empty
}

/// `VariantClear(pvarg)`: clears the variant to `VT_EMPTY`.
/// Returns `DISP_E_ARRAYISLOCKED` if it holds a locked `SafeArray`.
pub fn variant_clear(v: &mut Variant) -> HResult {
    if let Variant::Array(sa) = v {
        if sa.lock_count() > 0 {
            return DISP_E_ARRAYISLOCKED;
        }
    }
    *v = Variant::Empty;
    S_OK
}

/// `VariantCopy(pvargDest, pvargSrc)`.
pub fn variant_copy(dst: &mut Variant, src: &Variant) -> HResult {
    let hr = variant_clear(dst);
    if hr < 0 {
        return hr;
    }
    *dst = src.clone();
    S_OK
}

fn round_ties_even(x: f64) -> f64 {
    x.round_ties_even()
}

fn parse_bstr_bool(s: &str) -> Result<bool, HResult> {
    let t = s.trim();
    if t.eq_ignore_ascii_case("true") || t.eq_ignore_ascii_case("#true#") {
        return Ok(true);
    }
    if t.eq_ignore_ascii_case("false") || t.eq_ignore_ascii_case("#false#") {
        return Ok(false);
    }
    let num: f64 = t.parse().map_err(|_| DISP_E_TYPEMISMATCH)?;
    if !num.is_finite() {
        return Err(DISP_E_OVERFLOW);
    }
    Ok(num != 0.0)
}

fn parse_bstr_f64(s: &str) -> Result<f64, HResult> {
    let t = s.trim();
    if t.is_empty() {
        return Err(DISP_E_TYPEMISMATCH);
    }
    let val: f64 = t.parse().map_err(|_| DISP_E_TYPEMISMATCH)?;
    if !val.is_finite() {
        return Err(DISP_E_OVERFLOW);
    }
    Ok(val)
}

fn to_f64_numeric(src: &Variant) -> Result<f64, HResult> {
    match src {
        Variant::Empty => Ok(0.0),
        Variant::I2(v) => Ok(*v as f64),
        Variant::I4(v) => Ok(*v as f64),
        Variant::I8(v) => Ok(*v as f64),
        Variant::UI4(v) => Ok(*v as f64),
        Variant::R4(v) => Ok(*v as f64),
        Variant::R8(v) => Ok(*v),
        Variant::Bool(b) => Ok(if *b { -1.0 } else { 0.0 }),
        Variant::Bstr(b) => parse_bstr_f64(&b.to_string_lossy()),
        Variant::Null | Variant::Dispatch(_) | Variant::Unknown(_) | Variant::Array(_) => {
            Err(DISP_E_TYPEMISMATCH)
        }
    }
}

fn to_i64_exact(src: &Variant) -> Result<i64, HResult> {
    match src {
        Variant::Empty => Ok(0),
        Variant::I2(v) => Ok(*v as i64),
        Variant::I4(v) => Ok(*v as i64),
        Variant::I8(v) => Ok(*v),
        Variant::UI4(v) => Ok(*v as i64),
        Variant::Bool(b) => Ok(if *b { -1 } else { 0 }),
        Variant::R4(v) => {
            let x = *v as f64;
            if !x.is_finite() {
                return Err(DISP_E_OVERFLOW);
            }
            let r = round_ties_even(x);
            if r < (i64::MIN as f64) || r >= (i64::MAX as f64) {
                return Err(DISP_E_OVERFLOW);
            }
            Ok(r as i64)
        }
        Variant::R8(v) => {
            if !v.is_finite() {
                return Err(DISP_E_OVERFLOW);
            }
            let r = round_ties_even(*v);
            if r < (i64::MIN as f64) || r >= (i64::MAX as f64) {
                return Err(DISP_E_OVERFLOW);
            }
            Ok(r as i64)
        }
        Variant::Bstr(b) => {
            let s = b.to_string_lossy();
            let t = s.trim();
            if let Ok(v) = t.parse::<i64>() {
                return Ok(v);
            }
            let f = parse_bstr_f64(t)?;
            let r = round_ties_even(f);
            if r < (i64::MIN as f64) || r >= (i64::MAX as f64) {
                return Err(DISP_E_OVERFLOW);
            }
            Ok(r as i64)
        }
        Variant::Null | Variant::Dispatch(_) | Variant::Unknown(_) | Variant::Array(_) => {
            Err(DISP_E_TYPEMISMATCH)
        }
    }
}

/// `VariantChangeType(pvargDest, pvarSrc, wFlags, vt)`:
/// Full COM Automation coercion matrix across `VT_EMPTY`, `VT_NULL`, `VT_I2`, `VT_I4`,
/// `VT_I8`, `VT_UI4`, `VT_R4`, `VT_R8`, `VT_BOOL`, `VT_BSTR`, `VT_DISPATCH`, `VT_UNKNOWN`,
/// and `VT_ARRAY`.
pub fn variant_change_type(
    dst: &mut Variant,
    src: &Variant,
    flags: u16,
    target_vt: u16,
) -> HResult {
    if src.vt() == target_vt {
        return variant_copy(dst, src);
    }

    let converted = match target_vt {
        VT_EMPTY => Ok(Variant::Empty),
        VT_NULL => match src {
            Variant::Null => Ok(Variant::Null),
            _ => Err(DISP_E_TYPEMISMATCH),
        },
        VT_I2 => to_i64_exact(src).and_then(|v| {
            i16::try_from(v)
                .map(Variant::I2)
                .map_err(|_| DISP_E_OVERFLOW)
        }),
        VT_I4 => to_i64_exact(src).and_then(|v| {
            i32::try_from(v)
                .map(Variant::I4)
                .map_err(|_| DISP_E_OVERFLOW)
        }),
        VT_I8 => to_i64_exact(src).map(Variant::I8),
        VT_UI4 => to_i64_exact(src).and_then(|v| {
            u32::try_from(v)
                .map(Variant::UI4)
                .map_err(|_| DISP_E_OVERFLOW)
        }),
        VT_R4 => to_f64_numeric(src).and_then(|v| {
            if !v.is_finite() || v.abs() > (f32::MAX as f64) {
                Err(DISP_E_OVERFLOW)
            } else {
                Ok(Variant::R4(v as f32))
            }
        }),
        VT_R8 => to_f64_numeric(src).map(Variant::R8),
        VT_BOOL => match src {
            Variant::Empty => Ok(Variant::Bool(false)),
            Variant::I2(v) => Ok(Variant::Bool(*v != 0)),
            Variant::I4(v) => Ok(Variant::Bool(*v != 0)),
            Variant::I8(v) => Ok(Variant::Bool(*v != 0)),
            Variant::UI4(v) => Ok(Variant::Bool(*v != 0)),
            Variant::R4(v) => Ok(Variant::Bool(*v != 0.0)),
            Variant::R8(v) => Ok(Variant::Bool(*v != 0.0)),
            Variant::Bool(b) => Ok(Variant::Bool(*b)),
            Variant::Bstr(b) => parse_bstr_bool(&b.to_string_lossy()).map(Variant::Bool),
            Variant::Null | Variant::Dispatch(_) | Variant::Unknown(_) | Variant::Array(_) => {
                Err(DISP_E_TYPEMISMATCH)
            }
        },
        VT_BSTR => match src {
            Variant::Empty => Ok(Variant::Bstr(sys_alloc_string(""))),
            Variant::I2(v) => Ok(Variant::Bstr(sys_alloc_string(&v.to_string()))),
            Variant::I4(v) => Ok(Variant::Bstr(sys_alloc_string(&v.to_string()))),
            Variant::I8(v) => Ok(Variant::Bstr(sys_alloc_string(&v.to_string()))),
            Variant::UI4(v) => Ok(Variant::Bstr(sys_alloc_string(&v.to_string()))),
            Variant::R4(v) => Ok(Variant::Bstr(sys_alloc_string(&v.to_string()))),
            Variant::R8(v) => Ok(Variant::Bstr(sys_alloc_string(&v.to_string()))),
            Variant::Bool(b) => {
                let text = if (flags & VARIANT_ALPHABOOL) != 0 {
                    if *b { "True" } else { "False" }
                } else if *b {
                    "-1"
                } else {
                    "0"
                };
                Ok(Variant::Bstr(sys_alloc_string(text)))
            }
            Variant::Bstr(b) => Ok(Variant::Bstr(b.clone())),
            Variant::Null | Variant::Dispatch(_) | Variant::Unknown(_) | Variant::Array(_) => {
                Err(DISP_E_TYPEMISMATCH)
            }
        },
        VT_UNKNOWN => match src {
            Variant::Unknown(id) | Variant::Dispatch(id) => Ok(Variant::Unknown(*id)),
            _ => Err(DISP_E_TYPEMISMATCH),
        },
        VT_DISPATCH => match src {
            Variant::Dispatch(id) => Ok(Variant::Dispatch(*id)),
            _ => Err(DISP_E_TYPEMISMATCH),
        },
        vt if (vt & VT_ARRAY) != 0 => Err(DISP_E_TYPEMISMATCH),
        _ => Err(DISP_E_BADVARTYPE),
    };

    match converted {
        Ok(val) => {
            let hr = variant_clear(dst);
            if hr < 0 {
                return hr;
            }
            *dst = val;
            S_OK
        }
        Err(hr) => hr,
    }
}

// ---------------------------------------------------------------------------
// PropVariant (Windows Property System / explorer.exe IPropertyStore)
// ---------------------------------------------------------------------------

/// `PROPVARIANT` representation used by `explorer.exe` Property Store APIs.
#[derive(Debug, Clone, PartialEq, Default)]
pub enum PropVariant {
    #[default]
    Empty,
    I2(i16),
    I4(i32),
    UI4(u32),
    I8(i64),
    UI8(u64),
    R8(f64),
    Bool(bool),
    Bstr(Bstr),
    LpWstr(String),
    FileTime(u64),
    Clsid(Guid),
    VectorLpWstr(Vec<String>),
    Blob(Vec<u8>),
    Unknown(ComObjectId),
}

impl PropVariant {
    pub fn vt(&self) -> u16 {
        match self {
            PropVariant::Empty => VT_EMPTY,
            PropVariant::I2(_) => VT_I2,
            PropVariant::I4(_) => VT_I4,
            PropVariant::UI4(_) => VT_UI4,
            PropVariant::I8(_) => VT_I8,
            PropVariant::UI8(_) => VT_UI8,
            PropVariant::R8(_) => VT_R8,
            PropVariant::Bool(_) => VT_BOOL,
            PropVariant::Bstr(_) => VT_BSTR,
            PropVariant::LpWstr(_) => VT_LPWSTR,
            PropVariant::FileTime(_) => VT_FILETIME,
            PropVariant::Clsid(_) => VT_CLSID,
            PropVariant::VectorLpWstr(_) => VT_VECTOR | VT_LPWSTR,
            PropVariant::Blob(_) => VT_BLOB,
            PropVariant::Unknown(_) => VT_UNKNOWN,
        }
    }
}

/// `PropVariantInit(pvar)`.
pub fn prop_variant_init() -> PropVariant {
    PropVariant::Empty
}

/// `PropVariantClear(pvar)`.
pub fn prop_variant_clear(pv: &mut PropVariant) -> HResult {
    *pv = PropVariant::Empty;
    S_OK
}

/// `PropVariantCopy(pvarDest, pvarSrc)`.
pub fn prop_variant_copy(dst: &mut PropVariant, src: &PropVariant) -> HResult {
    *dst = src.clone();
    S_OK
}

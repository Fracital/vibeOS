//! `msdmo.dll` DirectX Media Objects (DMO) media type helpers:
//! `MoInitMediaType`, `MoFreeMediaType`, `MoCopyMediaType`,
//! `MoDuplicateMediaType`, `MoCreateMediaType`, and `MoDeleteMediaType`.

use std::collections::BTreeMap;

use super::audio_media_foundation::{E_INVALIDARG, S_OK};

/// Win32 `E_POINTER`.
pub const E_POINTER: u32 = 0x8000_4003;

/// Canonical Win32 `DMO_MEDIA_TYPE` (`AM_MEDIA_TYPE`) layout descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DmoMediaType {
    pub majortype: [u8; 16],
    pub subtype: [u8; 16],
    pub b_fixed_size_samples: bool,
    pub b_temporal_compression: bool,
    pub l_sample_size: u32,
    pub formattype: [u8; 16],
    pub punk: u64,
    pub cb_format: u32,
    pub pb_format: u64,
}

impl Default for DmoMediaType {
    fn default() -> Self {
        Self {
            majortype: [0; 16],
            subtype: [0; 16],
            b_fixed_size_samples: false,
            b_temporal_compression: false,
            l_sample_size: 0,
            formattype: [0; 16],
            punk: 0,
            cb_format: 0,
            pb_format: 0,
        }
    }
}

/// Stateful `msdmo.dll` allocator backing `pbFormat` buffers and heap-allocated
/// `DMO_MEDIA_TYPE` instances via deterministic `CoTaskMemAlloc`/`CoTaskMemFree` handles.
#[derive(Debug, Clone)]
pub struct MsDmoRuntime {
    next_ptr: u64,
    format_allocs: BTreeMap<u64, Vec<u8>>,
    media_type_allocs: BTreeMap<u64, DmoMediaType>,
}

impl Default for MsDmoRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl MsDmoRuntime {
    pub const ALLOC_BASE: u64 = 0x0040_0000_0000;

    pub fn new() -> Self {
        Self {
            next_ptr: Self::ALLOC_BASE,
            format_allocs: BTreeMap::new(),
            media_type_allocs: BTreeMap::new(),
        }
    }

    fn alloc_addr(&mut self, size: usize) -> u64 {
        let addr = self.next_ptr;
        let stride = (size as u64).max(16).next_multiple_of(16);
        self.next_ptr = self.next_ptr.saturating_add(stride);
        addr
    }

    /// `MoInitMediaType(DMO_MEDIA_TYPE *pmt, DWORD cbFormat)`.
    /// Zero-initializes `pmt` and allocates a zeroed `cbFormat`-byte `pbFormat` buffer
    /// when `cbFormat > 0`.
    pub fn mo_init_media_type(&mut self, pmt: &mut DmoMediaType, cb_format: u32) -> u32 {
        *pmt = DmoMediaType::default();
        if cb_format == 0 {
            return S_OK;
        }
        let ptr = self.alloc_addr(cb_format as usize);
        self.format_allocs.insert(ptr, vec![0u8; cb_format as usize]);
        pmt.cb_format = cb_format;
        pmt.pb_format = ptr;
        S_OK
    }

    /// `MoFreeMediaType(DMO_MEDIA_TYPE *pmt)`.
    /// Releases `pmt.pb_format` if allocated, zeroes `cb_format`/`pb_format`, and
    /// clears `punk`.
    pub fn mo_free_media_type(&mut self, pmt: &mut DmoMediaType) -> u32 {
        if pmt.pb_format != 0 {
            self.format_allocs.remove(&pmt.pb_format);
            pmt.pb_format = 0;
        }
        pmt.cb_format = 0;
        pmt.punk = 0;
        S_OK
    }

    /// `MoCopyMediaType(DMO_MEDIA_TYPE *pmtDest, const DMO_MEDIA_TYPE *pmtSrc)`.
    pub fn mo_copy_media_type(
        &mut self,
        dest: &mut DmoMediaType,
        src: &DmoMediaType,
    ) -> u32 {
        *dest = src.clone();
        dest.pb_format = 0;
        if src.cb_format > 0 && src.pb_format != 0 {
            let Some(bytes) = self.format_allocs.get(&src.pb_format).cloned() else {
                return E_INVALIDARG;
            };
            let ptr = self.alloc_addr(bytes.len());
            self.format_allocs.insert(ptr, bytes);
            dest.pb_format = ptr;
        }
        S_OK
    }

    /// `MoCreateMediaType(DMO_MEDIA_TYPE **ppmt, DWORD cbFormat)`.
    pub fn mo_create_media_type(&mut self, cb_format: u32) -> Result<u64, u32> {
        let mut mt = DmoMediaType::default();
        let hr = self.mo_init_media_type(&mut mt, cb_format);
        if hr != S_OK {
            return Err(hr);
        }
        let handle = self.alloc_addr(64);
        self.media_type_allocs.insert(handle, mt);
        Ok(handle)
    }

    /// `MoDuplicateMediaType(DMO_MEDIA_TYPE **ppmtDest, const DMO_MEDIA_TYPE *pmtSrc)`.
    pub fn mo_duplicate_media_type(&mut self, src: &DmoMediaType) -> Result<u64, u32> {
        let mut dest = DmoMediaType::default();
        let hr = self.mo_copy_media_type(&mut dest, src);
        if hr != S_OK {
            return Err(hr);
        }
        let handle = self.alloc_addr(64);
        self.media_type_allocs.insert(handle, dest);
        Ok(handle)
    }

    /// `MoDeleteMediaType(DMO_MEDIA_TYPE *pmt)`.
    pub fn mo_delete_media_type(&mut self, handle: u64) -> u32 {
        if handle == 0 {
            return E_POINTER;
        }
        let Some(mut mt) = self.media_type_allocs.remove(&handle) else {
            return E_INVALIDARG;
        };
        self.mo_free_media_type(&mut mt)
    }

    pub fn format_buffer(&self, ptr: u64) -> Option<&[u8]> {
        self.format_allocs.get(&ptr).map(Vec::as_slice)
    }

    pub fn format_buffer_mut(&mut self, ptr: u64) -> Option<&mut [u8]> {
        self.format_allocs.get_mut(&ptr).map(Vec::as_mut_slice)
    }

    pub fn live_format_alloc_count(&self) -> usize {
        self.format_allocs.len()
    }

    pub fn live_media_type_count(&self) -> usize {
        self.media_type_allocs.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mo_init_copy_free_and_delete_media_type() {
        let mut dmo = MsDmoRuntime::new();
        let mut mt = DmoMediaType::default();
        assert_eq!(dmo.mo_init_media_type(&mut mt, 18), S_OK);
        assert_eq!(mt.cb_format, 18);
        assert_ne!(mt.pb_format, 0);
        assert_eq!(dmo.live_format_alloc_count(), 1);

        let buf = dmo.format_buffer_mut(mt.pb_format).unwrap();
        buf[0] = 1; // WAVE_FORMAT_PCM low byte
        buf[2] = 2; // channels

        let mut copy = DmoMediaType::default();
        assert_eq!(dmo.mo_copy_media_type(&mut copy, &mt), S_OK);
        assert_ne!(copy.pb_format, mt.pb_format);
        assert_eq!(dmo.format_buffer(copy.pb_format).unwrap()[2], 2);
        assert_eq!(dmo.live_format_alloc_count(), 2);

        assert_eq!(dmo.mo_free_media_type(&mut mt), S_OK);
        assert_eq!(mt.pb_format, 0);
        assert_eq!(mt.cb_format, 0);
        assert_eq!(dmo.live_format_alloc_count(), 1);

        let h = dmo.mo_duplicate_media_type(&copy).unwrap();
        assert_eq!(dmo.live_media_type_count(), 1);
        assert_eq!(dmo.live_format_alloc_count(), 2);
        assert_eq!(dmo.mo_delete_media_type(h), S_OK);
        assert_eq!(dmo.live_media_type_count(), 0);
        assert_eq!(dmo.live_format_alloc_count(), 1);

        assert_eq!(dmo.mo_free_media_type(&mut copy), S_OK);
        assert_eq!(dmo.live_format_alloc_count(), 0);
    }
}

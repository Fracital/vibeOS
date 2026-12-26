//! Windows 3.1 `SONIC/MMSYSTEM` WAV/RIFF parser, PCM conversion helpers,
//! and `SONIC/SNDBLST2` DSP command state machine.

pub const DSP_VERSION_REQD: u16 = 0x0200;
pub const DSP_VERSION_PRO: u16 = 0x0300;
pub const DSP_RESET_READY: u8 = 0xAA;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WavInfo {
    pub audio_format: u16,
    pub channels: u16,
    pub sample_rate: u32,
    pub byte_rate: u32,
    pub block_align: u16,
    pub bits_per_sample: u16,
    pub data_offset: u32,
    pub data_len: u32,
}

/// Parse a standard RIFF/WAVE file header by scanning `fmt ` and `data` chunks.
pub fn parse_wav_header(data: &[u8]) -> Option<WavInfo> {
    if data.len() < 12 {
        return None;
    }
    if &data[0..4] != b"RIFF" || &data[8..12] != b"WAVE" {
        return None;
    }

    let mut info = WavInfo::default();
    let mut have_fmt = false;
    let mut have_data = false;
    let mut pos = 12usize;

    while pos + 8 <= data.len() {
        let id = &data[pos..pos + 4];
        let chunk_len =
            u32::from_le_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]])
                as usize;
        let body_start = pos + 8;
        if body_start > data.len() {
            break;
        }
        let body_end = body_start.saturating_add(chunk_len).min(data.len());
        let body = &data[body_start..body_end];

        if id == b"fmt " && body.len() >= 16 {
            info.audio_format = u16::from_le_bytes([body[0], body[1]]);
            info.channels = u16::from_le_bytes([body[2], body[3]]);
            info.sample_rate = u32::from_le_bytes([body[4], body[5], body[6], body[7]]);
            info.byte_rate = u32::from_le_bytes([body[8], body[9], body[10], body[11]]);
            info.block_align = u16::from_le_bytes([body[12], body[13]]);
            info.bits_per_sample = u16::from_le_bytes([body[14], body[15]]);
            have_fmt = true;
        } else if id == b"data" {
            info.data_offset = body_start as u32;
            info.data_len = (body_end - body_start) as u32;
            have_data = true;
            if have_fmt {
                break;
            }
        }

        // RIFF chunks are padded to an even byte boundary.
        let step = 8usize.saturating_add(chunk_len).saturating_add(chunk_len & 1);
        pos = match pos.checked_add(step) {
            Some(next) if next > pos => next,
            _ => break,
        };
    }

    if have_fmt && have_data {
        Some(info)
    } else {
        None
    }
}

/// Convert unsigned 8-bit PCM samples to signed 16-bit little-endian PCM.
/// Returns the number of output bytes written.
pub fn pcm_u8_to_s16_le(src: &[u8], dst: &mut [u8]) -> usize {
    let count = src.len().min(dst.len() / 2);
    for i in 0..count {
        let centered = (src[i] as i16) - 128;
        let sample = centered << 8;
        let bytes = sample.to_le_bytes();
        dst[i * 2] = bytes[0];
        dst[i * 2 + 1] = bytes[1];
    }
    count * 2
}

/// Duplicate mono signed 16-bit LE samples into interleaved stereo (L, R).
/// Returns the number of output bytes written.
pub fn pcm_mono_to_stereo_s16_le(src: &[u8], dst: &mut [u8]) -> usize {
    let frames = (src.len() / 2).min(dst.len() / 4);
    for i in 0..frames {
        let lo = src[i * 2];
        let hi = src[i * 2 + 1];
        let o = i * 4;
        dst[o] = lo;
        dst[o + 1] = hi;
        dst[o + 2] = lo;
        dst[o + 3] = hi;
    }
    frames * 4
}

/// SoundBlaster 2.0/Pro DSP command state machine grounded in `SNDBLST2`.
#[derive(Clone, Copy, Debug)]
pub struct SbDspState {
    pub version: u16,
    pub speaker_on: bool,
    pub dma_active: bool,
    pub dma_paused: bool,
    pub time_constant: u8,
    pub dma_length: u16,
    pub direct_dac: u8,
    pending_cmd: u8,
    param_idx: u8,
    param_buf: [u8; 2],
    read_queue: [u8; 4],
    read_head: usize,
    read_len: usize,
}

impl SbDspState {
    pub const fn new() -> Self {
        Self {
            version: DSP_VERSION_REQD,
            speaker_on: false,
            dma_active: false,
            dma_paused: false,
            time_constant: 0,
            dma_length: 0,
            direct_dac: 0x80,
            pending_cmd: 0,
            param_idx: 0,
            param_buf: [0; 2],
            read_queue: [0; 4],
            read_head: 0,
            read_len: 0,
        }
    }

    pub fn reset(&mut self) {
        self.speaker_on = false;
        self.dma_active = false;
        self.dma_paused = false;
        self.time_constant = 0;
        self.dma_length = 0;
        self.direct_dac = 0x80;
        self.pending_cmd = 0;
        self.param_idx = 0;
        self.read_head = 0;
        self.read_len = 0;
        self.push_read(DSP_RESET_READY);
    }

    fn push_read(&mut self, b: u8) {
        if self.read_len < self.read_queue.len() {
            let idx = (self.read_head + self.read_len) % self.read_queue.len();
            self.read_queue[idx] = b;
            self.read_len += 1;
        }
    }

    pub fn read_data(&mut self) -> i32 {
        if self.read_len == 0 {
            return -1;
        }
        let b = self.read_queue[self.read_head];
        self.read_head = (self.read_head + 1) % self.read_queue.len();
        self.read_len -= 1;
        b as i32
    }

    pub fn write_cmd(&mut self, value: u8) {
        if self.pending_cmd != 0 {
            match self.pending_cmd {
                0x10 => {
                    self.direct_dac = value;
                    self.pending_cmd = 0;
                    self.param_idx = 0;
                }
                0x40 => {
                    self.time_constant = value;
                    self.pending_cmd = 0;
                    self.param_idx = 0;
                }
                0x14 => {
                    self.param_buf[self.param_idx as usize] = value;
                    self.param_idx += 1;
                    if self.param_idx >= 2 {
                        self.dma_length =
                            u16::from_le_bytes([self.param_buf[0], self.param_buf[1]])
                                .saturating_add(1);
                        self.dma_active = true;
                        self.dma_paused = false;
                        self.pending_cmd = 0;
                        self.param_idx = 0;
                    }
                }
                _ => {
                    self.pending_cmd = 0;
                    self.param_idx = 0;
                }
            }
            return;
        }

        match value {
            0x10 | 0x40 | 0x14 => {
                self.pending_cmd = value;
                self.param_idx = 0;
            }
            0xD0 => {
                self.dma_paused = true;
            }
            0xD1 => {
                self.speaker_on = true;
            }
            0xD3 => {
                self.speaker_on = false;
            }
            0xD4 => {
                if self.dma_active {
                    self.dma_paused = false;
                }
            }
            0xE1 => {
                self.push_read((self.version >> 8) as u8);
                self.push_read((self.version & 0xFF) as u8);
            }
            _ => {}
        }
    }

    pub fn packed_flags(&self) -> u32 {
        let mut f = 0u32;
        if self.speaker_on {
            f |= 1 << 0;
        }
        if self.dma_active {
            f |= 1 << 1;
        }
        if self.dma_paused {
            f |= 1 << 2;
        }
        if self.read_len > 0 {
            f |= 1 << 3;
        }
        f |= (self.time_constant as u32) << 8;
        f |= (self.dma_length as u32) << 16;
        f
    }
}

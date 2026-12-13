//! `audiodg.exe` - Windows Audio Device Graph Isolation.
//!
//! Implements a WASAPI shared/exclusive mixing graph, linear sample-rate
//! conversion (SRC), and an Audio Processing Object (APO) DSP chain.

use std::collections::BTreeMap;

/// WASAPI stream sharing mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WasapiShareMode {
    Shared,
    Exclusive,
}

/// PCM stream format descriptor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PcmFormat {
    pub sample_rate_hz: u32,
    pub channels: u16,
    pub bits_per_sample: u16,
}

impl Default for PcmFormat {
    fn default() -> Self {
        Self {
            sample_rate_hz: 48_000,
            channels: 2,
            bits_per_sample: 16,
        }
    }
}

/// Audio Processing Object (APO) DSP effect stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApoStage {
    /// Gain in fixed-point Q8 (256 = 1.0x, 128 = 0.5x, 512 = 2.0x).
    GainQ8(u16),
    /// Hard/soft amplitude ceiling in signed 16-bit PCM.
    Limiter { ceiling: i16 },
    /// Mutes the stream output.
    Mute,
}

/// Error returned by `audiodg.exe` graph operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AudioGraphError {
    ExclusiveDeviceInUse,
    SharedStreamsActive,
    StreamNotFound(u32),
    InvalidSampleRate,
}

/// Single WASAPI audio stream attached to `audiodg.exe`.
#[derive(Debug, Clone)]
pub struct WasapiStream {
    pub stream_id: u32,
    pub client_name: String,
    pub share_mode: WasapiShareMode,
    pub format: PcmFormat,
    pub volume_q8: u16,
    pub apo_chain: Vec<ApoStage>,
    pub samples: Vec<i16>,
}

/// Windows Audio Device Graph Isolation daemon (`audiodg.exe`).
#[derive(Debug, Clone)]
pub struct AudiodgDaemon {
    pub mix_format: PcmFormat,
    pub streams: BTreeMap<u32, WasapiStream>,
    pub master_apo_chain: Vec<ApoStage>,
    pub exclusive_owner: Option<u32>,
    next_stream_id: u32,
}

impl Default for AudiodgDaemon {
    fn default() -> Self {
        Self::new(PcmFormat::default())
    }
}

impl AudiodgDaemon {
    pub fn new(mix_format: PcmFormat) -> Self {
        Self {
            mix_format,
            streams: BTreeMap::new(),
            master_apo_chain: Vec::new(),
            exclusive_owner: None,
            next_stream_id: 1,
        }
    }

    pub fn open_stream(
        &mut self,
        client_name: impl Into<String>,
        share_mode: WasapiShareMode,
        format: PcmFormat,
    ) -> Result<u32, AudioGraphError> {
        if format.sample_rate_hz == 0 {
            return Err(AudioGraphError::InvalidSampleRate);
        }
        if self.exclusive_owner.is_some() {
            return Err(AudioGraphError::ExclusiveDeviceInUse);
        }
        if share_mode == WasapiShareMode::Exclusive && !self.streams.is_empty() {
            return Err(AudioGraphError::SharedStreamsActive);
        }

        let id = self.next_stream_id;
        self.next_stream_id += 1;
        if share_mode == WasapiShareMode::Exclusive {
            self.exclusive_owner = Some(id);
        }
        self.streams.insert(
            id,
            WasapiStream {
                stream_id: id,
                client_name: client_name.into(),
                share_mode,
                format,
                volume_q8: 256,
                apo_chain: Vec::new(),
                samples: Vec::new(),
            },
        );
        Ok(id)
    }

    pub fn close_stream(&mut self, stream_id: u32) -> Result<(), AudioGraphError> {
        if self.streams.remove(&stream_id).is_none() {
            return Err(AudioGraphError::StreamNotFound(stream_id));
        }
        if self.exclusive_owner == Some(stream_id) {
            self.exclusive_owner = None;
        }
        Ok(())
    }

    pub fn push_samples(&mut self, stream_id: u32, pcm: &[i16]) -> Result<(), AudioGraphError> {
        let stream = self
            .streams
            .get_mut(&stream_id)
            .ok_or(AudioGraphError::StreamNotFound(stream_id))?;
        stream.samples.extend_from_slice(pcm);
        Ok(())
    }

    pub fn add_stream_apo(&mut self, stream_id: u32, stage: ApoStage) -> Result<(), AudioGraphError> {
        let stream = self
            .streams
            .get_mut(&stream_id)
            .ok_or(AudioGraphError::StreamNotFound(stream_id))?;
        stream.apo_chain.push(stage);
        Ok(())
    }

    /// Resamples mono/interleaved PCM via linear interpolation to `dst_rate`.
    pub fn resample_linear(input: &[i16], src_rate: u32, dst_rate: u32) -> Vec<i16> {
        if input.is_empty() || src_rate == 0 || dst_rate == 0 {
            return Vec::new();
        }
        if src_rate == dst_rate {
            return input.to_vec();
        }
        let out_len = ((input.len() as u64 * u64::from(dst_rate)) / u64::from(src_rate)).max(1)
            as usize;
        let mut out = Vec::with_capacity(out_len);
        for i in 0..out_len {
            let num = (i as u64) * u64::from(src_rate);
            let idx = (num / u64::from(dst_rate)) as usize;
            let rem = num % u64::from(dst_rate);
            let s0 = i32::from(input[idx.min(input.len() - 1)]);
            let s1 = i32::from(input[(idx + 1).min(input.len() - 1)]);
            let interp = s0 + (((s1 - s0) * (rem as i32)) / (dst_rate as i32));
            out.push(interp.clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16);
        }
        out
    }

    fn apply_apo_chain(samples: &mut [i16], chain: &[ApoStage]) {
        for &stage in chain {
            match stage {
                ApoStage::GainQ8(gain) => {
                    for s in samples.iter_mut() {
                        let v = (i32::from(*s) * i32::from(gain)) >> 8;
                        *s = v.clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16;
                    }
                }
                ApoStage::Limiter { ceiling } => {
                    let c = ceiling.abs();
                    for s in samples.iter_mut() {
                        *s = (*s).clamp(-c, c);
                    }
                }
                ApoStage::Mute => {
                    for s in samples.iter_mut() {
                        *s = 0;
                    }
                }
            }
        }
    }

    /// Mixes all queued stream buffers through SRC, per-stream APO, and master APO.
    pub fn mix_frame(&mut self, frame_samples: usize) -> Vec<i16> {
        let mut acc = vec![0i32; frame_samples];
        let target_rate = self.mix_format.sample_rate_hz;

        for stream in self.streams.values_mut() {
            if stream.samples.is_empty() {
                continue;
            }
            let raw = std::mem::take(&mut stream.samples);
            let mut converted = Self::resample_linear(&raw, stream.format.sample_rate_hz, target_rate);
            Self::apply_apo_chain(&mut converted, &stream.apo_chain);
            let vol = i32::from(stream.volume_q8);
            for (i, &s) in converted.iter().take(frame_samples).enumerate() {
                acc[i] = acc[i].saturating_add((i32::from(s) * vol) >> 8);
            }
        }

        let mut out: Vec<i16> = acc
            .into_iter()
            .map(|v| v.clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16)
            .collect();
        Self::apply_apo_chain(&mut out, &self.master_apo_chain);
        out
    }
}

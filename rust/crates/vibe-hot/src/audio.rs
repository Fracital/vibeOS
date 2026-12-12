//! Fast Sound Blaster 16 PCM resampler + soft-gate ramp and OPL2/OPL3 2-operator FM sample mixer:
//! - hot_audio_sb16_resample_mix: 8/16-bit signed/unsigned mono/stereo PCM resampler + soft-gate ramp
//! - hot_audio_opl3_render_stereo: 9/18-channel 2-operator OPL2/OPL3 FM synth & stereo mixer
//! - hot_audio_soft_gate_mix: stereo f32 bus mixer with linear soft-gate ramp and optional clamp

use std::f32::consts::TAU;

const OPL_SAMPLE_CLOCK_HZ: f32 = 49_716.0;
const OPL_CHANNEL_SCALE: f32 = 0.22;

pub const SB16_STATE_LEN: usize = 8;
pub const SB16_FLAG_16BIT: u32 = 1 << 0;
pub const SB16_FLAG_STEREO: u32 = 1 << 1;
pub const SB16_FLAG_SIGNED: u32 = 1 << 2;
pub const SB16_FLAG_SPEAKER_ON: u32 = 1 << 3;
pub const SB16_FLAG_HAS_SOURCE: u32 = 1 << 4;

pub const OPL_CH_STRIDE: usize = 32;
const OPL_MOD_OFF: usize = 6;
const OPL_CAR_OFF: usize = 19;

const ENV_OFF: u32 = 0;
const ENV_ATTACK: u32 = 1;
const ENV_DECAY: u32 = 2;
const ENV_SUSTAIN: u32 = 3;
const ENV_RELEASE: u32 = 4;

#[inline(always)]
fn decode_pcm8(byte: u8, signed: bool) -> f32 {
	if signed {
		(byte as i8 as f32) * (1.0 / 128.0)
	} else {
		((byte as f32) - 128.0) * (1.0 / 128.0)
	}
}

#[inline(always)]
fn decode_pcm16(lo: u8, hi: u8, signed: bool) -> f32 {
	if signed {
		(i16::from_le_bytes([lo, hi]) as f32) * (1.0 / 32768.0)
	} else {
		((u16::from_le_bytes([lo, hi]) as f32) - 32768.0) * (1.0 / 32768.0)
	}
}

/// Safe Rust entry for SB16 8/16-bit PCM resampling with linear interpolation,
/// 5 ms exponential hold decay when idle, and 2 ms linear soft-gate ramp.
/// Mixes additively into interleaved stereo `out` (`num_frames * 2` floats).
///
/// `state` layout (8 floats):
/// `[accum, prev_l, prev_r, curr_l, curr_r, out_l, out_r, gate]`.
/// Returns the number of source bytes consumed from `src`.
#[allow(clippy::too_many_arguments)]
pub fn sb16_resample_mix(
	out: &mut [f32],
	num_frames: usize,
	src: &[u8],
	state: &mut [f32],
	src_rate: f32,
	dst_rate: f32,
	gain_l: f32,
	gain_r: f32,
	flags: u32,
) -> usize {
	if num_frames == 0 || out.len() < num_frames * 2 || state.len() < SB16_STATE_LEN {
		return 0;
	}

	let is_16bit = (flags & SB16_FLAG_16BIT) != 0;
	let is_stereo = (flags & SB16_FLAG_STEREO) != 0;
	let is_signed = (flags & SB16_FLAG_SIGNED) != 0;
	let speaker_on = (flags & SB16_FLAG_SPEAKER_ON) != 0;
	let has_source = (flags & SB16_FLAG_HAS_SOURCE) != 0;

	let frame_bytes = (if is_16bit { 2 } else { 1 }) * (if is_stereo { 2 } else { 1 });
	let safe_dst_rate = dst_rate.max(1.0);
	let rate_ratio = src_rate.max(1.0) / safe_dst_rate;
	let gate_step = 1.0 / (0.002 * safe_dst_rate);
	let hold_decay = (-1.0 / (0.005 * safe_dst_rate)).exp();

	let mut accum = state[0];
	let mut prev_l = state[1];
	let mut prev_r = state[2];
	let mut curr_l = state[3];
	let mut curr_r = state[4];
	let mut out_l = state[5];
	let mut out_r = state[6];
	let mut gate = state[7];
	let mut src_pos: usize = 0;

	for f in 0..num_frames {
		if has_source {
			accum += rate_ratio;
			while accum >= 1.0 && src_pos + frame_bytes <= src.len() {
				accum -= 1.0;
				prev_l = curr_l;
				prev_r = curr_r;
				if is_16bit {
					let l = decode_pcm16(src[src_pos], src[src_pos + 1], is_signed);
					let r = if is_stereo {
						decode_pcm16(src[src_pos + 2], src[src_pos + 3], is_signed)
					} else {
						l
					};
					curr_l = l;
					curr_r = r;
				} else {
					let l = decode_pcm8(src[src_pos], is_signed);
					let r = if is_stereo {
						decode_pcm8(src[src_pos + 1], is_signed)
					} else {
						l
					};
					curr_l = l;
					curr_r = r;
				}
				src_pos += frame_bytes;
			}
			let t = accum.clamp(0.0, 1.0);
			out_l = prev_l + (curr_l - prev_l) * t;
			out_r = prev_r + (curr_r - prev_r) * t;
		} else {
			out_l *= hold_decay;
			out_r *= hold_decay;
		}

		if speaker_on {
			gate = (gate + gate_step).min(1.0);
		} else {
			gate = (gate - gate_step).max(0.0);
		}

		if gate > 0.0 {
			let idx = f * 2;
			out[idx] += out_l * gate * gain_l;
			out[idx + 1] += out_r * gate * gain_r;
		}
	}

	state[0] = accum;
	state[1] = prev_l;
	state[2] = prev_r;
	state[3] = curr_l;
	state[4] = curr_r;
	state[5] = out_l;
	state[6] = out_r;
	state[7] = gate;

	src_pos
}

#[inline(always)]
fn eval_opl_waveform(phase: f32, ws: u32, opl3_mode: bool) -> f32 {
	let p = phase - phase.floor();
	let w = if opl3_mode { ws & 0x07 } else { ws & 0x03 };
	match w {
		0 => (p * TAU).sin(),
		1 => {
			if p < 0.5 {
				(p * TAU).sin()
			} else {
				0.0
			}
		}
		2 => (p * TAU).sin().abs(),
		3 => {
			if p < 0.25 {
				(p * TAU).sin()
			} else if (0.5..0.75).contains(&p) {
				((p - 0.5) * TAU).sin()
			} else {
				0.0
			}
		}
		4 => {
			if p < 0.5 {
				(p * TAU * 2.0).sin()
			} else {
				0.0
			}
		}
		5 => {
			if p < 0.5 {
				(p * TAU * 2.0).sin().abs()
			} else {
				0.0
			}
		}
		6 => {
			if p < 0.5 {
				1.0
			} else {
				-1.0
			}
		}
		7 => {
			if p < 0.5 {
				1.0 - p * 2.0
			} else {
				-(p - 0.5) * 2.0
			}
		}
		_ => (p * TAU).sin(),
	}
}

#[inline(always)]
fn opl_rate_step(rate: u32, sample_rate: f32, is_attack: bool) -> f32 {
	if rate == 0 {
		return 0.0;
	}
	if rate >= 15 {
		return 1.0;
	}
	let base_sec = if is_attack { 2.8 } else { 6.0 };
	let duration_sec = base_sec / ((1u32 << (rate - 1)) as f32);
	(1.0 / (duration_sec * sample_rate).max(1.0)).min(1.0)
}

#[inline(always)]
fn step_envelope(
	env_state: &mut u32,
	env_level: &mut f32,
	ar_step: f32,
	dr_step: f32,
	rr_step: f32,
	sl_level: f32,
	egt: bool,
) -> f32 {
	match *env_state {
		ENV_OFF => 0.0,
		ENV_ATTACK => {
			*env_level += ar_step;
			if *env_level >= 1.0 {
				*env_level = 1.0;
				*env_state = ENV_DECAY;
			}
			*env_level
		}
		ENV_DECAY => {
			*env_level -= dr_step;
			if *env_level <= sl_level {
				*env_level = sl_level;
				*env_state = if egt { ENV_SUSTAIN } else { ENV_RELEASE };
			}
			*env_level
		}
		ENV_SUSTAIN => *env_level,
		ENV_RELEASE => {
			*env_level -= rr_step;
			if *env_level <= 0.0001 {
				*env_level = 0.0;
				*env_state = ENV_OFF;
			}
			*env_level
		}
		_ => 0.0,
	}
}

/// Safe Rust entry for 9-channel (OPL2) or 18-channel (OPL3) 2-operator FM synth & stereo mixer.
/// Mixes additively into interleaved stereo `out` (`num_frames * 2` floats) and updates channel
/// phases, envelopes, and feedback history in place inside `channels`.
///
/// Each channel occupies `OPL_CH_STRIDE = 32` floats:
/// - `0..6`: `[fnum, block, feedback, additive, pan_left, pan_right]`
/// - `6..19`: modulator `[phase, mult, tl_gain, waveform, ar, dr, sl_level, rr, egt, env_state, env_level, prev_out1, prev_out2]`
/// - `19..32`: carrier `[phase, mult, tl_gain, waveform, ar, dr, sl_level, rr, egt, env_state, env_level, prev_out1, prev_out2]`
pub fn opl3_render_stereo(
	out: &mut [f32],
	num_frames: usize,
	channels: &mut [f32],
	num_channels: usize,
	sample_rate: f32,
	gain_l: f32,
	gain_r: f32,
	opl3_mode: bool,
) {
	if num_frames == 0 || num_channels == 0 || out.len() < num_frames * 2 {
		return;
	}
	let max_ch = (channels.len() / OPL_CH_STRIDE).min(num_channels).min(if opl3_mode { 18 } else { 9 });
	if max_ch == 0 {
		return;
	}
	let sr = sample_rate.max(1.0);

	// Render channel-by-channel into out so each channel's parameters stay in registers.
	for c in 0..max_ch {
		let ch = &mut channels[c * OPL_CH_STRIDE..(c + 1) * OPL_CH_STRIDE];
		let mut mod_env_state = ch[OPL_MOD_OFF + 9] as u32;
		let mut car_env_state = ch[OPL_CAR_OFF + 9] as u32;
		if mod_env_state == ENV_OFF && car_env_state == ENV_OFF {
			continue;
		}

		let fnum = ch[0];
		let block = (ch[1] as u32).min(7);
		let feedback = (ch[2] as u32).min(7);
		let additive = ch[3] != 0.0;
		let pan_l = !opl3_mode || ch[4] != 0.0;
		let pan_r = !opl3_mode || ch[5] != 0.0;

		let base_freq = (fnum * OPL_SAMPLE_CLOCK_HZ) / ((1u32 << (20 - block)) as f32);
		let mut mod_phase = ch[OPL_MOD_OFF];
		let mod_inc = (base_freq * ch[OPL_MOD_OFF + 1]) / sr;
		let mod_tl = ch[OPL_MOD_OFF + 2];
		let mod_ws = ch[OPL_MOD_OFF + 3] as u32;
		let mod_ar_step = opl_rate_step(ch[OPL_MOD_OFF + 4] as u32, sr, true);
		let mod_dr_step = opl_rate_step(ch[OPL_MOD_OFF + 5] as u32, sr, false);
		let mod_sl = ch[OPL_MOD_OFF + 6];
		let mod_rr_step = opl_rate_step(ch[OPL_MOD_OFF + 7] as u32, sr, false);
		let mod_egt = ch[OPL_MOD_OFF + 8] != 0.0;
		let mut mod_env_level = ch[OPL_MOD_OFF + 10];
		let mut mod_prev1 = ch[OPL_MOD_OFF + 11];
		let mut mod_prev2 = ch[OPL_MOD_OFF + 12];

		let mut car_phase = ch[OPL_CAR_OFF];
		let car_inc = (base_freq * ch[OPL_CAR_OFF + 1]) / sr;
		let car_tl = ch[OPL_CAR_OFF + 2];
		let car_ws = ch[OPL_CAR_OFF + 3] as u32;
		let car_ar_step = opl_rate_step(ch[OPL_CAR_OFF + 4] as u32, sr, true);
		let car_dr_step = opl_rate_step(ch[OPL_CAR_OFF + 5] as u32, sr, false);
		let car_sl = ch[OPL_CAR_OFF + 6];
		let car_rr_step = opl_rate_step(ch[OPL_CAR_OFF + 7] as u32, sr, false);
		let car_egt = ch[OPL_CAR_OFF + 8] != 0.0;
		let mut car_env_level = ch[OPL_CAR_OFF + 10];

		let fb_scale = if feedback > 0 {
			2.0f32.powi((feedback as i32) - 7)
		} else {
			0.0
		};
		let ch_gain_l = if pan_l { OPL_CHANNEL_SCALE * gain_l } else { 0.0 };
		let ch_gain_r = if pan_r { OPL_CHANNEL_SCALE * gain_r } else { 0.0 };

		for f in 0..num_frames {
			let mod_env = step_envelope(
				&mut mod_env_state,
				&mut mod_env_level,
				mod_ar_step,
				mod_dr_step,
				mod_rr_step,
				mod_sl,
				mod_egt,
			);
			let car_env = step_envelope(
				&mut car_env_state,
				&mut car_env_level,
				car_ar_step,
				car_dr_step,
				car_rr_step,
				car_sl,
				car_egt,
			);
			if mod_env == 0.0 && car_env == 0.0 {
				if mod_env_state == ENV_OFF && car_env_state == ENV_OFF {
					break;
				}
				continue;
			}

			let fb_mod = fb_scale * (mod_prev1 + mod_prev2) * 0.5;
			let mod_out = eval_opl_waveform(mod_phase + fb_mod, mod_ws, opl3_mode) * mod_env * mod_tl;
			mod_prev2 = mod_prev1;
			mod_prev1 = mod_out;
			mod_phase += mod_inc;
			if mod_phase >= 1.0 {
				mod_phase -= mod_phase.floor();
			}

			let sample = if additive {
				let car_out = eval_opl_waveform(car_phase, car_ws, opl3_mode) * car_env * car_tl;
				(mod_out + car_out) * 0.5
			} else {
				let pm = mod_out * 0.5;
				eval_opl_waveform(car_phase + pm, car_ws, opl3_mode) * car_env * car_tl
			};
			car_phase += car_inc;
			if car_phase >= 1.0 {
				car_phase -= car_phase.floor();
			}

			let idx = f * 2;
			if ch_gain_l != 0.0 {
				out[idx] += sample * ch_gain_l;
			}
			if ch_gain_r != 0.0 {
				out[idx + 1] += sample * ch_gain_r;
			}
		}

		ch[OPL_MOD_OFF] = mod_phase;
		ch[OPL_MOD_OFF + 9] = mod_env_state as f32;
		ch[OPL_MOD_OFF + 10] = mod_env_level;
		ch[OPL_MOD_OFF + 11] = mod_prev1;
		ch[OPL_MOD_OFF + 12] = mod_prev2;
		ch[OPL_CAR_OFF] = car_phase;
		ch[OPL_CAR_OFF + 9] = car_env_state as f32;
		ch[OPL_CAR_OFF + 10] = car_env_level;
	}
}

/// Mixes an interleaved stereo f32 source buffer additively into `dst` with a linear soft-gate
/// ramp from `gate_start` toward `gate_target` over `ramp_frames` frames, returning the final gate value.
pub fn soft_gate_mix_stereo(
	dst: &mut [f32],
	src: &[f32],
	num_frames: usize,
	gain_l: f32,
	gain_r: f32,
	gate_start: f32,
	gate_target: f32,
	gate_step: f32,
	clamp_output: bool,
) -> f32 {
	let frames = num_frames.min(dst.len() / 2).min(src.len() / 2);
	let mut gate = gate_start.clamp(0.0, 1.0);
	let target = gate_target.clamp(0.0, 1.0);
	let step = gate_step.abs();

	for f in 0..frames {
		if gate < target {
			gate = (gate + step).min(target);
		} else if gate > target {
			gate = (gate - step).max(target);
		}
		let idx = f * 2;
		let mut l = dst[idx] + src[idx] * gate * gain_l;
		let mut r = dst[idx + 1] + src[idx + 1] * gate * gain_r;
		if clamp_output {
			l = l.clamp(-1.0, 1.0);
			r = r.clamp(-1.0, 1.0);
		}
		dst[idx] = l;
		dst[idx + 1] = r;
	}

	gate
}

/// C-ABI export for SB16 8/16-bit PCM resampling + soft-gate ramp stereo mix.
///
/// # Safety
/// `out` must point to at least `num_frames * 2` writable f32s.
/// `src` must point to at least `src_bytes` readable bytes (or be null if `src_bytes == 0`).
/// `state` must point to at least 8 writable f32s.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hot_audio_sb16_resample_mix(
	out: *mut f32,
	num_frames: usize,
	src: *const u8,
	src_bytes: usize,
	state: *mut f32,
	src_rate: f32,
	dst_rate: f32,
	gain_l: f32,
	gain_r: f32,
	flags: u32,
) -> u32 {
	if out.is_null() || state.is_null() || num_frames == 0 {
		return 0;
	}
	let out_slice = unsafe { std::slice::from_raw_parts_mut(out, num_frames * 2) };
	let src_slice = if src.is_null() || src_bytes == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(src, src_bytes) }
	};
	let state_slice = unsafe { std::slice::from_raw_parts_mut(state, SB16_STATE_LEN) };
	sb16_resample_mix(
		out_slice, num_frames, src_slice, state_slice, src_rate, dst_rate, gain_l, gain_r, flags,
	) as u32
}

/// C-ABI export for OPL2/OPL3 2-operator FM synth & stereo mixer.
///
/// # Safety
/// `out` must point to at least `num_frames * 2` writable f32s.
/// `channels` must point to at least `num_channels * 32` writable f32s.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hot_audio_opl3_render_stereo(
	out: *mut f32,
	num_frames: usize,
	channels: *mut f32,
	num_channels: usize,
	sample_rate: f32,
	gain_l: f32,
	gain_r: f32,
	opl3_mode: u32,
) {
	if out.is_null() || channels.is_null() || num_frames == 0 || num_channels == 0 {
		return;
	}
	let out_slice = unsafe { std::slice::from_raw_parts_mut(out, num_frames * 2) };
	let ch_slice = unsafe { std::slice::from_raw_parts_mut(channels, num_channels * OPL_CH_STRIDE) };
	opl3_render_stereo(
		out_slice,
		num_frames,
		ch_slice,
		num_channels,
		sample_rate,
		gain_l,
		gain_r,
		opl3_mode != 0,
	);
}

/// C-ABI export for stereo soft-gate ramp + additive bus mixer.
///
/// # Safety
/// `dst` and `src` must each point to at least `num_frames * 2` f32s.
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hot_audio_soft_gate_mix(
	dst: *mut f32,
	src: *const f32,
	num_frames: usize,
	gain_l: f32,
	gain_r: f32,
	gate_start: f32,
	gate_target: f32,
	gate_step: f32,
	clamp_output: u32,
) -> f32 {
	if dst.is_null() || src.is_null() || num_frames == 0 {
		return gate_start;
	}
	let dst_slice = unsafe { std::slice::from_raw_parts_mut(dst, num_frames * 2) };
	let src_slice = unsafe { std::slice::from_raw_parts(src, num_frames * 2) };
	soft_gate_mix_stereo(
		dst_slice,
		src_slice,
		num_frames,
		gain_l,
		gain_r,
		gate_start,
		gate_target,
		gate_step,
		clamp_output != 0,
	)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn sb16_8bit_unsigned_mono_resample_and_soft_gate() {
		// 22050 Hz -> 44100 Hz (2x upsample), constant +0.5 sample (byte 192)
		let src = [192u8; 64];
		let mut state = [0.0f32; SB16_STATE_LEN];
		state[7] = 1.0; // gate already open
		let mut out = [0.0f32; 128]; // 64 stereo frames
		let consumed = sb16_resample_mix(
			&mut out,
			64,
			&src,
			&mut state,
			22050.0,
			44100.0,
			1.0,
			0.5,
			SB16_FLAG_SPEAKER_ON | SB16_FLAG_HAS_SOURCE,
		);
		assert_eq!(consumed, 32);
		// After the first couple interpolated frames, output converges to +0.5 on L and +0.25 on R.
		assert!((out[126] - 0.5).abs() < 1e-4, "left={}", out[126]);
		assert!((out[127] - 0.25).abs() < 1e-4, "right={}", out[127]);

		// Now turn speaker off and verify soft-gate ramps down smoothly toward 0.
		let mut out2 = [0.0f32; 256]; // 128 frames (~2.9 ms at 44100 Hz > 2 ms gate)
		sb16_resample_mix(&mut out2, 128, &[], &mut state, 22050.0, 44100.0, 1.0, 1.0, 0);
		assert_eq!(state[7], 0.0);
		assert_eq!(out2[254], 0.0);
		assert_eq!(out2[255], 0.0);
	}

	#[test]
	fn sb16_16bit_signed_stereo() {
		// 16-bit signed stereo at 1:1 rate: L = +16384 (+0.5), R = -16384 (-0.5)
		let mut src = Vec::new();
		for _ in 0..8 {
			src.extend_from_slice(&16384i16.to_le_bytes());
			src.extend_from_slice(&(-16384i16).to_le_bytes());
		}
		let mut state = [0.0f32; SB16_STATE_LEN];
		state[7] = 1.0;
		let mut out = [0.0f32; 16];
		let consumed = sb16_resample_mix(
			&mut out,
			8,
			&src,
			&mut state,
			44100.0,
			44100.0,
			1.0,
			1.0,
			SB16_FLAG_16BIT | SB16_FLAG_STEREO | SB16_FLAG_SIGNED | SB16_FLAG_SPEAKER_ON | SB16_FLAG_HAS_SOURCE,
		);
		assert_eq!(consumed, 32);
		assert!((out[14] - 0.5).abs() < 1e-4);
		assert!((out[15] + 0.5).abs() < 1e-4);
	}

	#[test]
	fn opl3_renders_nonzero_fm_tone_and_respects_panning() {
		let mut ch = [0.0f32; OPL_CH_STRIDE];
		ch[0] = 512.0; // fnum
		ch[1] = 4.0; // block
		ch[2] = 2.0; // feedback
		ch[3] = 0.0; // FM mode
		ch[4] = 1.0; // pan left
		ch[5] = 0.0; // pan right off

		// Modulator
		ch[OPL_MOD_OFF + 1] = 1.0; // mult
		ch[OPL_MOD_OFF + 2] = 0.5; // tl_gain
		ch[OPL_MOD_OFF + 3] = 0.0; // sine
		ch[OPL_MOD_OFF + 4] = 15.0; // instant attack
		ch[OPL_MOD_OFF + 9] = ENV_ATTACK as f32;

		// Carrier
		ch[OPL_CAR_OFF + 1] = 1.0;
		ch[OPL_CAR_OFF + 2] = 1.0;
		ch[OPL_CAR_OFF + 3] = 0.0;
		ch[OPL_CAR_OFF + 4] = 15.0;
		ch[OPL_CAR_OFF + 9] = ENV_ATTACK as f32;

		let mut out = [0.0f32; 256]; // 128 frames
		opl3_render_stereo(&mut out, 128, &mut ch, 1, 44100.0, 1.0, 1.0, true);

		let energy_l: f32 = (0..128).map(|f| out[f * 2].abs()).sum();
		let energy_r: f32 = (0..128).map(|f| out[f * 2 + 1].abs()).sum();
		assert!(energy_l > 1.0, "expected audible left FM output, got {energy_l}");
		assert_eq!(energy_r, 0.0, "expected muted right channel when pan_right=0");
		assert!(ch[OPL_CAR_OFF] > 0.0, "carrier phase should advance");
	}

	#[test]
	fn soft_gate_mix_ramps_and_clamps() {
		let src = [1.5f32; 8]; // 4 frames
		let mut dst = [0.0f32; 8];
		let end_gate = soft_gate_mix_stereo(&mut dst, &src, 4, 1.0, 1.0, 0.0, 1.0, 0.25, true);
		assert!((end_gate - 1.0).abs() < 1e-6);
		assert!((dst[0] - 0.375).abs() < 1e-6);
		assert!((dst[6] - 1.0).abs() < 1e-6); // clamped from 1.5
	}

	#[test]
	fn opl3_all_waveforms_and_envelope_release_to_off() {
		for ws in 0..8u32 {
			let v = eval_opl_waveform(0.125, ws, true);
			assert!(v.is_finite() && v.abs() <= 1.0001, "ws={ws} v={v}");
		}
		// Additive channel in fast release should transition to ENV_OFF and stop
		let mut ch = [0.0f32; OPL_CH_STRIDE];
		ch[0] = 400.0;
		ch[1] = 4.0;
		ch[3] = 1.0; // additive
		ch[4] = 1.0;
		ch[5] = 1.0;
		ch[OPL_MOD_OFF + 1] = 1.0;
		ch[OPL_MOD_OFF + 2] = 1.0;
		ch[OPL_MOD_OFF + 7] = 15.0; // instant release
		ch[OPL_MOD_OFF + 9] = ENV_RELEASE as f32;
		ch[OPL_MOD_OFF + 10] = 0.5;
		ch[OPL_CAR_OFF + 1] = 1.0;
		ch[OPL_CAR_OFF + 2] = 1.0;
		ch[OPL_CAR_OFF + 7] = 15.0;
		ch[OPL_CAR_OFF + 9] = ENV_RELEASE as f32;
		ch[OPL_CAR_OFF + 10] = 0.5;

		let mut out = [0.0f32; 32];
		opl3_render_stereo(&mut out, 16, &mut ch, 1, 44100.0, 1.0, 1.0, false);
		assert_eq!(ch[OPL_MOD_OFF + 9] as u32, ENV_OFF);
		assert_eq!(ch[OPL_CAR_OFF + 9] as u32, ENV_OFF);
	}
}

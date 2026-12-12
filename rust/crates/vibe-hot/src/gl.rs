//! C-ABI WASM exports wrapping `vibe-gl`: binary GPU stream optimization and
//! GLSL / fixed-function shader transpilation to WGSL or GLSL ES 3.00.

use vibe_gl::{
	CompareFunc, FixedFunctionKey, ShaderStage, ShaderTarget, VibeGpuOptimizer, VibeGpuStream,
	generate_fixed_function_shader, transpile_glsl,
};

use crate::set_result;

fn parse_stage(stage: u32) -> Option<ShaderStage> {
	match stage {
		0 => Some(ShaderStage::Vertex),
		1 => Some(ShaderStage::Fragment),
		_ => None,
	}
}

fn parse_target(target: u32) -> Option<ShaderTarget> {
	match target {
		0 => Some(ShaderTarget::Wgsl),
		1 => Some(ShaderTarget::GlslEs300),
		_ => None,
	}
}

fn parse_compare_func(code: u32) -> CompareFunc {
	match code {
		0 => CompareFunc::Never,
		1 => CompareFunc::Less,
		2 => CompareFunc::Equal,
		3 => CompareFunc::LessEqual,
		4 => CompareFunc::Greater,
		5 => CompareFunc::NotEqual,
		6 => CompareFunc::GreaterEqual,
		_ => CompareFunc::Always,
	}
}

/// Decodes a binary `VibeGpuStream`, runs the 4-pass `VibeGpuOptimizer`, and stores the
/// optimized binary stream in the shared result buffer (`hot_result_ptr` / `hot_result_len`).
///
/// If `stats_out` is non-null, writes 6 `u32` values:
/// `[ops_before, ops_after, redundant_states_removed, dead_states_removed, draws_merged, uniform_blocks_folded]`.
///
/// Returns the optimized byte length (`>= 0`) on success, or `-1` on invalid input.
///
/// # Safety
/// `in_ptr` must be valid for `in_len` bytes when `in_len > 0`.
/// If `stats_out` is non-null, it must be valid for 6 writable `u32`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_gl_optimize_stream(
	in_ptr: *const u8,
	in_len: usize,
	stats_out: *mut u32,
) -> i32 {
	if in_ptr.is_null() || in_len == 0 {
		return -1;
	}
	let bytes = unsafe { std::slice::from_raw_parts(in_ptr, in_len) };
	let Ok(stream) = VibeGpuStream::decode_bytes(bytes) else {
		return -1;
	};
	let (opt, stats) = VibeGpuOptimizer::new().optimize(&stream);
	if !stats_out.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(stats_out, 6) };
		out[0] = stats.ops_before as u32;
		out[1] = stats.ops_after as u32;
		out[2] = stats.redundant_states_removed as u32;
		out[3] = stats.dead_states_removed as u32;
		out[4] = stats.draws_merged as u32;
		out[5] = stats.uniform_blocks_folded as u32;
	}
	set_result(opt.encode_bytes())
}

/// Transpiles a UTF-8 GLSL shader (110/120/300 es/330/450) to WGSL (`target=0`) or
/// GLSL ES 3.00 (`target=1`) for `stage=0` (vertex) or `stage=1` (fragment).
///
/// Stores the UTF-8 output source in the shared result buffer and returns its byte length,
/// or `-1` on error.
///
/// # Safety
/// `src_ptr` must be valid for `src_len` bytes when `src_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_gl_transpile_glsl(
	src_ptr: *const u8,
	src_len: usize,
	stage: u32,
	target: u32,
) -> i32 {
	if src_ptr.is_null() || src_len == 0 {
		return -1;
	}
	let Some(stage) = parse_stage(stage) else {
		return -1;
	};
	let Some(target) = parse_target(target) else {
		return -1;
	};
	let bytes = unsafe { std::slice::from_raw_parts(src_ptr, src_len) };
	let Ok(src) = std::str::from_utf8(bytes) else {
		return -1;
	};
	let Ok(transpiled) = transpile_glsl(src, stage, target) else {
		return -1;
	};
	set_result(transpiled.source.into_bytes())
}

/// Generates a fixed-function uber-shader for the packed `key_bits`:
/// bit 0: textured, bit 1: lighting, bit 2: fog, bit 3: alpha_test,
/// bit 4: vertex_color, bit 5: flat_shading.
///
/// Stores the UTF-8 output source in the shared result buffer and returns its byte length,
/// or `-1` on invalid stage/target.
#[unsafe(no_mangle)]
pub extern "C" fn hot_gl_fixed_function_shader(
	key_bits: u32,
	alpha_func: u32,
	stage: u32,
	target: u32,
) -> i32 {
	let Some(stage) = parse_stage(stage) else {
		return -1;
	};
	let Some(target) = parse_target(target) else {
		return -1;
	};
	let key = FixedFunctionKey {
		textured: (key_bits & (1 << 0)) != 0,
		lighting: (key_bits & (1 << 1)) != 0,
		fog: (key_bits & (1 << 2)) != 0,
		alpha_test: (key_bits & (1 << 3)) != 0,
		alpha_func: parse_compare_func(alpha_func),
		vertex_color: (key_bits & (1 << 4)) != 0,
		flat_shading: (key_bits & (1 << 5)) != 0,
	};
	let shader = generate_fixed_function_shader(&key, stage, target);
	set_result(shader.source.into_bytes())
}

//! GLSL (110/120/300 es/330/450) and fixed-function pipeline key transpiler
//! targeting WGSL (WebGPU) and GLSL ES 3.00 (WebGL2).

use core::fmt;
use std::collections::{BTreeMap, BTreeSet};

use crate::ir::CompareFunc;

/// Programmable shader stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShaderStage {
    Vertex,
    Fragment,
}

/// Output shading language target.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ShaderTarget {
    /// WebGPU Shading Language.
    Wgsl,
    /// OpenGL ES 3.00 / WebGL2.
    GlslEs300,
}

/// Synthesized pipeline key for OpenGL fixed-function rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct FixedFunctionKey {
    pub textured: bool,
    pub lighting: bool,
    pub fog: bool,
    pub alpha_test: bool,
    pub alpha_func: CompareFunc,
    pub vertex_color: bool,
    pub flat_shading: bool,
}

impl Default for FixedFunctionKey {
    fn default() -> Self {
        Self {
            textured: false,
            lighting: false,
            fog: false,
            alpha_test: false,
            alpha_func: CompareFunc::Always,
            vertex_color: true,
            flat_shading: false,
        }
    }
}

impl FixedFunctionKey {
    /// Computes a stable 64-bit pipeline ID (high bit set to distinguish from user program IDs).
    pub fn pipeline_id(&self) -> u64 {
        let mut h: u64 = 0xcbf29ce484222325;
        let bytes = [
            u8::from(self.textured),
            u8::from(self.lighting),
            u8::from(self.fog),
            u8::from(self.alpha_test),
            self.alpha_func as u8,
            u8::from(self.vertex_color),
            u8::from(self.flat_shading),
        ];
        for b in bytes {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        h | (1u64 << 63)
    }
}

/// Result of shader transpilation or fixed-function synthesis.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TranspiledShader {
    pub target: ShaderTarget,
    pub stage: ShaderStage,
    pub source: String,
    pub warnings: Vec<String>,
}

/// Error returned when GLSL input cannot be transpiled.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShaderError {
    EmptySource,
    MissingMain,
}

impl fmt::Display for ShaderError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptySource => write!(f, "GLSL source is empty"),
            Self::MissingMain => write!(f, "GLSL shader is missing void main()"),
        }
    }
}

impl std::error::Error for ShaderError {}

#[derive(Debug, Clone)]
struct Decl {
    location: Option<u32>,
    ty: String,
    name: String,
}

#[derive(Debug, Clone)]
struct ParsedGlsl {
    inputs: Vec<Decl>,
    outputs: Vec<Decl>,
    uniforms: Vec<Decl>,
    samplers: Vec<Decl>,
    helpers: Vec<String>,
    main_body: String,
    uses_gl_frag_color: bool,
    uses_gl_vertex: bool,
    uses_gl_normal: bool,
    uses_gl_color: bool,
    uses_gl_texcoord0: bool,
    uses_gl_mvp: bool,
}

/// Transpiles GLSL (versions 110, 120, 300 es, 330, 450) to WGSL or GLSL ES 3.00.
pub fn transpile_glsl(
    source: &str,
    stage: ShaderStage,
    target: ShaderTarget,
) -> Result<TranspiledShader, ShaderError> {
    let trimmed = source.trim();
    if trimmed.is_empty() {
        return Err(ShaderError::EmptySource);
    }
    let parsed = parse_glsl(trimmed, stage)?;
    let out = match target {
        ShaderTarget::GlslEs300 => emit_glsl_es300(&parsed, stage),
        ShaderTarget::Wgsl => emit_wgsl(&parsed, stage),
    };
    Ok(TranspiledShader {
        target,
        stage,
        source: out,
        warnings: Vec::new(),
    })
}

/// Generates an optimized uber-shader for a fixed-function pipeline key.
pub fn generate_fixed_function_shader(
    key: &FixedFunctionKey,
    stage: ShaderStage,
    target: ShaderTarget,
) -> TranspiledShader {
    let source = match (target, stage) {
        (ShaderTarget::Wgsl, ShaderStage::Vertex) => gen_ff_wgsl_vs(key),
        (ShaderTarget::Wgsl, ShaderStage::Fragment) => gen_ff_wgsl_fs(key),
        (ShaderTarget::GlslEs300, ShaderStage::Vertex) => gen_ff_es300_vs(key),
        (ShaderTarget::GlslEs300, ShaderStage::Fragment) => gen_ff_es300_fs(key),
    };
    TranspiledShader {
        target,
        stage,
        source,
        warnings: Vec::new(),
    }
}

fn strip_comments(src: &str) -> String {
    let bytes = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    while i < bytes.len() {
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
        } else if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
        } else {
            out.push(bytes[i] as char);
            i += 1;
        }
    }
    out
}

fn parse_glsl(src: &str, stage: ShaderStage) -> Result<ParsedGlsl, ShaderError> {
    let clean = strip_comments(src);

    // Find `void main(...) { ... }`
    let main_pos = find_main_start(&clean).ok_or(ShaderError::MissingMain)?;
    let brace_open = clean[main_pos..]
        .find('{')
        .map(|o| main_pos + o)
        .ok_or(ShaderError::MissingMain)?;
    let brace_close = find_matching_brace(&clean, brace_open).ok_or(ShaderError::MissingMain)?;

    let main_body = clean[brace_open + 1..brace_close].trim().to_string();
    let preamble = &clean[..main_pos];

    let mut inputs = Vec::new();
    let mut outputs = Vec::new();
    let mut uniforms = Vec::new();
    let mut samplers = Vec::new();
    let mut helpers = Vec::new();

    for raw_line in preamble.lines() {
        let line = raw_line.trim();
        if line.is_empty()
            || line.starts_with("#version")
            || line.starts_with("#extension")
            || line.starts_with("precision ")
        {
            continue;
        }

        if let Some((qualifier, decl)) = parse_top_level_decl(line, stage) {
            match qualifier {
                Qual::In => inputs.push(decl),
                Qual::Out => outputs.push(decl),
                Qual::Uniform => {
                    if decl.ty.starts_with("sampler") {
                        samplers.push(decl);
                    } else {
                        uniforms.push(decl);
                    }
                }
            }
        } else {
            helpers.push(line.to_string());
        }
    }

    let uses_gl_frag_color = contains_ident(&main_body, "gl_FragColor");
    let uses_gl_vertex = contains_ident(&main_body, "gl_Vertex");
    let uses_gl_normal = contains_ident(&main_body, "gl_Normal");
    let uses_gl_color = contains_ident(&main_body, "gl_Color");
    let uses_gl_texcoord0 = contains_ident(&main_body, "gl_MultiTexCoord0");
    let uses_gl_mvp = contains_ident(&main_body, "gl_ModelViewProjectionMatrix");

    if stage == ShaderStage::Vertex {
        if uses_gl_vertex && !inputs.iter().any(|d| d.name == "vibe_in_pos") {
            inputs.push(Decl {
                location: Some(0),
                ty: "vec4".to_string(),
                name: "vibe_in_pos".to_string(),
            });
        }
        if uses_gl_normal && !inputs.iter().any(|d| d.name == "vibe_in_normal") {
            inputs.push(Decl {
                location: Some(1),
                ty: "vec3".to_string(),
                name: "vibe_in_normal".to_string(),
            });
        }
        if uses_gl_texcoord0 && !inputs.iter().any(|d| d.name == "vibe_in_uv") {
            inputs.push(Decl {
                location: Some(2),
                ty: "vec4".to_string(),
                name: "vibe_in_uv".to_string(),
            });
        }
        if uses_gl_color && !inputs.iter().any(|d| d.name == "vibe_in_color") {
            inputs.push(Decl {
                location: Some(3),
                ty: "vec4".to_string(),
                name: "vibe_in_color".to_string(),
            });
        }
        if uses_gl_mvp && !uniforms.iter().any(|d| d.name == "vibe_mvp") {
            uniforms.push(Decl {
                location: None,
                ty: "mat4".to_string(),
                name: "vibe_mvp".to_string(),
            });
        }
    }

    if stage == ShaderStage::Fragment && uses_gl_frag_color && outputs.is_empty() {
        outputs.push(Decl {
            location: Some(0),
            ty: "vec4".to_string(),
            name: "vibe_frag_color".to_string(),
        });
    }

    Ok(ParsedGlsl {
        inputs,
        outputs,
        uniforms,
        samplers,
        helpers,
        main_body,
        uses_gl_frag_color,
        uses_gl_vertex,
        uses_gl_normal,
        uses_gl_color,
        uses_gl_texcoord0,
        uses_gl_mvp,
    })
}

#[derive(Clone, Copy)]
enum Qual {
    In,
    Out,
    Uniform,
}

fn parse_top_level_decl(line: &str, stage: ShaderStage) -> Option<(Qual, Decl)> {
    let stmt = line.strip_suffix(';')?.trim();
    let mut rest = stmt;
    let mut location = None;

    if rest.starts_with("layout") {
        let open = rest.find('(')?;
        let close = rest.find(')')?;
        let inside = &rest[open + 1..close];
        if let Some(loc_pos) = inside.find("location") {
            let after = &inside[loc_pos + "location".len()..];
            if let Some(eq) = after.find('=') {
                let num_str: String = after[eq + 1..]
                    .trim()
                    .chars()
                    .take_while(|c| c.is_ascii_digit())
                    .collect();
                location = num_str.parse::<u32>().ok();
            }
        }
        rest = rest[close + 1..].trim();
    }

    let tokens: Vec<&str> = rest.split_whitespace().collect();
    if tokens.len() < 3 {
        return None;
    }

    let mut idx = 0;
    // Skip optional interpolation qualifiers.
    while idx < tokens.len()
        && matches!(
            tokens[idx],
            "flat" | "smooth" | "noperspective" | "centroid" | "highp" | "mediump" | "lowp"
        )
    {
        idx += 1;
    }
    if idx + 2 >= tokens.len() {
        return None;
    }

    let qual = match tokens[idx] {
        "attribute" => Qual::In,
        "in" => Qual::In,
        "out" => Qual::Out,
        "varying" => match stage {
            ShaderStage::Vertex => Qual::Out,
            ShaderStage::Fragment => Qual::In,
        },
        "uniform" => Qual::Uniform,
        _ => return None,
    };
    idx += 1;

    while idx < tokens.len() && matches!(tokens[idx], "highp" | "mediump" | "lowp") {
        idx += 1;
    }
    if idx + 1 >= tokens.len() {
        return None;
    }

    let ty = tokens[idx].to_string();
    let name = tokens[idx + 1]
        .trim_end_matches(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .to_string();
    if name.is_empty() {
        return None;
    }

    Some((qual, Decl { location, ty, name }))
}

fn find_main_start(s: &str) -> Option<usize> {
    let mut offset = 0;
    while let Some(pos) = s[offset..].find("main") {
        let abs = offset + pos;
        let before = s[..abs].trim_end();
        let after = s[abs + 4..].trim_start();
        if before.ends_with("void") && after.starts_with('(') {
            return Some(before.len() - "void".len());
        }
        offset = abs + 4;
    }
    None
}

fn find_matching_brace(s: &str, open_idx: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (i, ch) in s[open_idx..].char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(open_idx + i);
                }
            }
            _ => {}
        }
    }
    None
}

fn emit_glsl_es300(p: &ParsedGlsl, stage: ShaderStage) -> String {
    let mut out = String::new();
    out.push_str("#version 300 es\n");
    out.push_str("precision highp float;\n\n");

    let mut next_in_loc = 0u32;
    for d in &p.inputs {
        if stage == ShaderStage::Vertex {
            let loc = d.location.unwrap_or(next_in_loc);
            next_in_loc = loc + 1;
            out.push_str(&format!("layout(location = {}) in {} {};\n", loc, d.ty, d.name));
        } else {
            out.push_str(&format!("in {} {};\n", d.ty, d.name));
        }
    }

    let mut next_out_loc = 0u32;
    for d in &p.outputs {
        if stage == ShaderStage::Fragment {
            let loc = d.location.unwrap_or(next_out_loc);
            next_out_loc = loc + 1;
            out.push_str(&format!("layout(location = {}) out {} {};\n", loc, d.ty, d.name));
        } else {
            out.push_str(&format!("out {} {};\n", d.ty, d.name));
        }
    }

    for d in &p.uniforms {
        out.push_str(&format!("uniform {} {};\n", d.ty, d.name));
    }
    for d in &p.samplers {
        out.push_str(&format!("uniform {} {};\n", d.ty, d.name));
    }

    if !p.helpers.is_empty() {
        out.push('\n');
        for h in &p.helpers {
            out.push_str(h);
            out.push('\n');
        }
    }

    let mut body = p.main_body.clone();
    body = replace_ident(&body, "texture2D", "texture");
    body = replace_ident(&body, "textureCube", "texture");
    if p.uses_gl_frag_color {
        body = replace_ident(&body, "gl_FragColor", "vibe_frag_color");
    }
    if p.uses_gl_vertex {
        body = replace_ident(&body, "gl_Vertex", "vibe_in_pos");
    }
    if p.uses_gl_normal {
        body = replace_ident(&body, "gl_Normal", "vibe_in_normal");
    }
    if p.uses_gl_color {
        body = replace_ident(&body, "gl_Color", "vibe_in_color");
    }
    if p.uses_gl_texcoord0 {
        body = replace_ident(&body, "gl_MultiTexCoord0", "vibe_in_uv");
    }
    if p.uses_gl_mvp {
        body = replace_ident(&body, "gl_ModelViewProjectionMatrix", "vibe_mvp");
    }

    out.push_str("\nvoid main() {\n");
    for line in body.lines() {
        out.push_str("    ");
        out.push_str(line.trim());
        out.push('\n');
    }
    out.push_str("}\n");
    out
}

fn glsl_type_to_wgsl(ty: &str) -> &'static str {
    match ty {
        "float" => "f32",
        "int" => "i32",
        "uint" => "u32",
        "bool" => "bool",
        "vec2" => "vec2<f32>",
        "vec3" => "vec3<f32>",
        "vec4" => "vec4<f32>",
        "ivec2" => "vec2<i32>",
        "ivec3" => "vec3<i32>",
        "ivec4" => "vec4<i32>",
        "uvec2" => "vec2<u32>",
        "uvec3" => "vec3<u32>",
        "uvec4" => "vec4<u32>",
        "mat2" => "mat2x2<f32>",
        "mat3" => "mat3x3<f32>",
        "mat4" => "mat4x4<f32>",
        _ => "vec4<f32>",
    }
}

fn emit_wgsl(p: &ParsedGlsl, stage: ShaderStage) -> String {
    let mut out = String::new();
    let mut next_binding = 0u32;

    if !p.uniforms.is_empty() {
        out.push_str("struct Uniforms {\n");
        for u in &p.uniforms {
            out.push_str(&format!("    {}: {},\n", u.name, glsl_type_to_wgsl(&u.ty)));
        }
        out.push_str("};\n");
        out.push_str(&format!(
            "@group(0) @binding({}) var<uniform> u: Uniforms;\n\n",
            next_binding
        ));
        next_binding += 1;
    }

    let mut sampler_map = BTreeMap::new();
    for s in &p.samplers {
        let tex_ty = if s.ty == "samplerCube" {
            "texture_cube<f32>"
        } else {
            "texture_2d<f32>"
        };
        let samp_name = format!("{}_sampler", s.name);
        out.push_str(&format!(
            "@group(0) @binding({}) var {}: {};\n",
            next_binding, s.name, tex_ty
        ));
        next_binding += 1;
        out.push_str(&format!(
            "@group(0) @binding({}) var {}: sampler;\n",
            next_binding, samp_name
        ));
        next_binding += 1;
        sampler_map.insert(s.name.clone(), samp_name);
    }
    if !p.samplers.is_empty() {
        out.push('\n');
    }

    let mut in_names = BTreeSet::new();
    let mut out_names = BTreeSet::new();
    let mut uniform_names = BTreeSet::new();
    for u in &p.uniforms {
        uniform_names.insert(u.name.clone());
    }

    let in_struct = match stage {
        ShaderStage::Vertex => "VertexInput",
        ShaderStage::Fragment => "FragmentInput",
    };
    let out_struct = match stage {
        ShaderStage::Vertex => "VertexOutput",
        ShaderStage::Fragment => "FragmentOutput",
    };

    out.push_str(&format!("struct {} {{\n", in_struct));
    let mut next_in_loc = 0u32;
    for d in &p.inputs {
        let loc = d.location.unwrap_or(next_in_loc);
        next_in_loc = loc + 1;
        out.push_str(&format!(
            "    @location({}) {}: {},\n",
            loc,
            d.name,
            glsl_type_to_wgsl(&d.ty)
        ));
        in_names.insert(d.name.clone());
    }
    out.push_str("};\n\n");

    out.push_str(&format!("struct {} {{\n", out_struct));
    if stage == ShaderStage::Vertex {
        out.push_str("    @builtin(position) position: vec4<f32>,\n");
    }
    let mut next_out_loc = 0u32;
    for d in &p.outputs {
        let loc = d.location.unwrap_or(next_out_loc);
        next_out_loc = loc + 1;
        out.push_str(&format!(
            "    @location({}) {}: {},\n",
            loc,
            d.name,
            glsl_type_to_wgsl(&d.ty)
        ));
        out_names.insert(d.name.clone());
    }
    out.push_str("};\n\n");

    let entry_attr = match stage {
        ShaderStage::Vertex => "@vertex",
        ShaderStage::Fragment => "@fragment",
    };
    let fn_name = match stage {
        ShaderStage::Vertex => "vs_main",
        ShaderStage::Fragment => "fs_main",
    };

    out.push_str(&format!(
        "{}\nfn {}(in: {}) -> {} {{\n",
        entry_attr, fn_name, in_struct, out_struct
    ));
    out.push_str(&format!("    var out: {};\n", out_struct));

    let body = rewrite_body_to_wgsl(
        &p.main_body,
        &in_names,
        &out_names,
        &uniform_names,
        &sampler_map,
        p,
    );
    for line in body.lines() {
        let l = line.trim();
        if !l.is_empty() {
            out.push_str("    ");
            out.push_str(l);
            out.push('\n');
        }
    }
    out.push_str("    return out;\n}\n");
    out
}

fn rewrite_body_to_wgsl(
    body: &str,
    in_names: &BTreeSet<String>,
    out_names: &BTreeSet<String>,
    uniform_names: &BTreeSet<String>,
    sampler_map: &BTreeMap<String, String>,
    p: &ParsedGlsl,
) -> String {
    let mut s = body.to_string();

    // Rewrite legacy GLSL built-ins first.
    if p.uses_gl_vertex {
        s = replace_ident(&s, "gl_Vertex", "vibe_in_pos");
    }
    if p.uses_gl_normal {
        s = replace_ident(&s, "gl_Normal", "vibe_in_normal");
    }
    if p.uses_gl_color {
        s = replace_ident(&s, "gl_Color", "vibe_in_color");
    }
    if p.uses_gl_texcoord0 {
        s = replace_ident(&s, "gl_MultiTexCoord0", "vibe_in_uv");
    }
    if p.uses_gl_mvp {
        s = replace_ident(&s, "gl_ModelViewProjectionMatrix", "vibe_mvp");
    }
    if p.uses_gl_frag_color {
        s = replace_ident(&s, "gl_FragColor", "vibe_frag_color");
    }
    s = replace_ident(&s, "gl_Position", "out.position");

    // Rewrite texture2D(tex, uv) and texture(tex, uv) -> textureSample(tex, tex_sampler, uv).
    s = rewrite_texture_calls(&s, sampler_map);

    // Rewrite GLSL constructor names to WGSL equivalents.
    for (glsl_ty, wgsl_ty) in [
        ("vec2", "vec2<f32>"),
        ("vec3", "vec3<f32>"),
        ("vec4", "vec4<f32>"),
        ("ivec2", "vec2<i32>"),
        ("ivec3", "vec3<i32>"),
        ("ivec4", "vec4<i32>"),
        ("uvec2", "vec2<u32>"),
        ("uvec3", "vec3<u32>"),
        ("uvec4", "vec4<u32>"),
        ("mat2", "mat2x2<f32>"),
        ("mat3", "mat3x3<f32>"),
        ("mat4", "mat4x4<f32>"),
    ] {
        s = replace_ctor_or_decl_type(&s, glsl_ty, wgsl_ty);
    }

    // Rewrite local variable declarations line by line.
    let mut lines_out = Vec::new();
    for raw in s.lines() {
        let mut line = rewrite_local_decl(raw.trim());
        for name in in_names {
            line = replace_ident_unprefixed(&line, name, &format!("in.{}", name));
        }
        for name in out_names {
            line = replace_ident_unprefixed(&line, name, &format!("out.{}", name));
        }
        for name in uniform_names {
            line = replace_ident_unprefixed(&line, name, &format!("u.{}", name));
        }
        lines_out.push(line);
    }

    lines_out.join("\n")
}

fn rewrite_local_decl(line: &str) -> String {
    let type_map = [
        ("float ", "f32"),
        ("int ", "i32"),
        ("uint ", "u32"),
        ("bool ", "bool"),
        ("vec2<f32> ", "vec2<f32>"),
        ("vec3<f32> ", "vec3<f32>"),
        ("vec4<f32> ", "vec4<f32>"),
        ("vec2<i32> ", "vec2<i32>"),
        ("vec3<i32> ", "vec3<i32>"),
        ("vec4<i32> ", "vec4<i32>"),
        ("mat2x2<f32> ", "mat2x2<f32>"),
        ("mat3x3<f32> ", "mat3x3<f32>"),
        ("mat4x4<f32> ", "mat4x4<f32>"),
    ];
    for (prefix, wgsl_ty) in type_map {
        if let Some(rest) = line.strip_prefix(prefix) {
            let trimmed = rest.trim();
            if let Some(eq) = trimmed.find('=') {
                let var_name = trimmed[..eq].trim();
                let rhs = trimmed[eq + 1..].trim();
                return format!("var {}: {} = {}", var_name, wgsl_ty, rhs);
            } else if let Some(var_name) = trimmed.strip_suffix(';') {
                return format!("var {}: {};", var_name.trim(), wgsl_ty);
            }
        }
    }
    line.to_string()
}

fn rewrite_texture_calls(src: &str, sampler_map: &BTreeMap<String, String>) -> String {
    let mut out = src.to_string();
    for fn_name in ["texture2D", "textureCube", "texture"] {
        let pattern = format!("{}(", fn_name);
        let mut cursor = 0;
        while let Some(pos) = out[cursor..].find(&pattern) {
            let abs = cursor + pos;
            // Ensure identifier boundary before fn_name.
            if abs > 0 {
                let prev = out.as_bytes()[abs - 1] as char;
                if prev.is_ascii_alphanumeric() || prev == '_' {
                    cursor = abs + pattern.len();
                    continue;
                }
            }
            let args_start = abs + pattern.len();
            if let Some(comma_rel) = out[args_start..].find(',') {
                let tex_name = out[args_start..args_start + comma_rel].trim().to_string();
                let samp = sampler_map
                    .get(&tex_name)
                    .cloned()
                    .unwrap_or_else(|| format!("{}_sampler", tex_name));
                let replacement = format!("textureSample({}, {}", tex_name, samp);
                out.replace_range(abs..args_start + comma_rel, &replacement);
                cursor = abs + replacement.len();
            } else {
                cursor = args_start;
            }
        }
    }
    out
}

fn replace_ctor_or_decl_type(src: &str, glsl_ty: &str, wgsl_ty: &str) -> String {
    replace_ident(src, glsl_ty, wgsl_ty)
}

fn contains_ident(src: &str, ident: &str) -> bool {
    let bytes = src.as_bytes();
    let mut offset = 0;
    while let Some(pos) = src[offset..].find(ident) {
        let start = offset + pos;
        let end = start + ident.len();
        let before_ok = start == 0 || !is_ident_char(bytes[start - 1] as char);
        let after_ok = end == bytes.len() || !is_ident_char(bytes[end] as char);
        if before_ok && after_ok {
            return true;
        }
        offset = end;
    }
    false
}

fn replace_ident(src: &str, ident: &str, replacement: &str) -> String {
    let bytes = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut last = 0;
    let mut offset = 0;
    while let Some(pos) = src[offset..].find(ident) {
        let start = offset + pos;
        let end = start + ident.len();
        let before_ok = start == 0 || !is_ident_char(bytes[start - 1] as char);
        let after_ok = end == bytes.len() || !is_ident_char(bytes[end] as char);
        if before_ok && after_ok {
            out.push_str(&src[last..start]);
            out.push_str(replacement);
            last = end;
            offset = end;
        } else {
            offset = start + 1;
        }
    }
    out.push_str(&src[last..]);
    out
}

fn replace_ident_unprefixed(src: &str, ident: &str, replacement: &str) -> String {
    let bytes = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut last = 0;
    let mut offset = 0;
    while let Some(pos) = src[offset..].find(ident) {
        let start = offset + pos;
        let end = start + ident.len();
        let before_ok = start == 0
            || (!is_ident_char(bytes[start - 1] as char) && bytes[start - 1] != b'.');
        let after_ok = end == bytes.len() || !is_ident_char(bytes[end] as char);
        if before_ok && after_ok {
            out.push_str(&src[last..start]);
            out.push_str(replacement);
            last = end;
            offset = end;
        } else {
            offset = start + 1;
        }
    }
    out.push_str(&src[last..]);
    out
}

fn is_ident_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn alpha_fail_expr(func: CompareFunc, a: &str, r: &str) -> String {
    match func {
        CompareFunc::Never => "true".to_string(),
        CompareFunc::Less => format!("!({} < {})", a, r),
        CompareFunc::Equal => format!("!({} == {})", a, r),
        CompareFunc::LessEqual => format!("!({} <= {})", a, r),
        CompareFunc::Greater => format!("!({} > {})", a, r),
        CompareFunc::NotEqual => format!("!({} != {})", a, r),
        CompareFunc::GreaterEqual => format!("!({} >= {})", a, r),
        CompareFunc::Always => "false".to_string(),
    }
}

fn gen_ff_wgsl_vs(key: &FixedFunctionKey) -> String {
    let interp = if key.flat_shading {
        "@interpolate(flat) "
    } else {
        ""
    };
    let mut s = String::new();
    s.push_str(
        "struct FixedUniforms {\n\
    mvp: mat4x4<f32>,\n\
    modelview: mat4x4<f32>,\n\
    tex_matrix: mat4x4<f32>,\n\
    fog_color: vec4<f32>,\n\
    fog_params: vec4<f32>,\n\
    light_dir: vec4<f32>,\n\
    light_color: vec4<f32>,\n\
};\n\
@group(0) @binding(0) var<uniform> u: FixedUniforms;\n\n\
struct VertexInput {\n\
    @location(0) position: vec3<f32>,\n\
    @location(1) normal: vec3<f32>,\n\
    @location(2) uv: vec2<f32>,\n\
    @location(3) color: vec4<f32>,\n\
};\n\n\
struct VertexOutput {\n\
    @builtin(position) position: vec4<f32>,\n",
    );
    s.push_str(&format!("    @location(0) {}color: vec4<f32>,\n", interp));
    if key.textured {
        s.push_str("    @location(1) uv: vec2<f32>,\n");
    }
    if key.fog {
        s.push_str("    @location(2) fog_depth: f32,\n");
    }
    s.push_str(
        "};\n\n\
@vertex\n\
fn vs_main(in: VertexInput) -> VertexOutput {\n\
    var out: VertexOutput;\n\
    let pos4 = vec4<f32>(in.position, 1.0);\n\
    out.position = u.mvp * pos4;\n",
    );
    if key.vertex_color {
        s.push_str("    var col = in.color;\n");
    } else {
        s.push_str("    var col = vec4<f32>(1.0, 1.0, 1.0, 1.0);\n");
    }
    if key.lighting {
        s.push_str(
            "    let n = normalize((u.modelview * vec4<f32>(in.normal, 0.0)).xyz);\n\
    let ndl = max(dot(n, normalize(u.light_dir.xyz)), 0.0);\n\
    col = vec4<f32>(col.rgb * (0.2 + 0.8 * ndl) * u.light_color.rgb, col.a);\n",
        );
    }
    s.push_str("    out.color = col;\n");
    if key.textured {
        s.push_str("    out.uv = (u.tex_matrix * vec4<f32>(in.uv, 0.0, 1.0)).xy;\n");
    }
    if key.fog {
        s.push_str("    out.fog_depth = abs((u.modelview * pos4).z);\n");
    }
    s.push_str("    return out;\n}\n");
    s
}

fn gen_ff_wgsl_fs(key: &FixedFunctionKey) -> String {
    let interp = if key.flat_shading {
        "@interpolate(flat) "
    } else {
        ""
    };
    let mut s = String::new();
    s.push_str(
        "struct FixedUniforms {\n\
    mvp: mat4x4<f32>,\n\
    modelview: mat4x4<f32>,\n\
    tex_matrix: mat4x4<f32>,\n\
    fog_color: vec4<f32>,\n\
    fog_params: vec4<f32>,\n\
    light_dir: vec4<f32>,\n\
    light_color: vec4<f32>,\n\
};\n\
@group(0) @binding(0) var<uniform> u: FixedUniforms;\n",
    );
    if key.textured {
        s.push_str(
            "@group(0) @binding(1) var tex0: texture_2d<f32>;\n\
@group(0) @binding(2) var tex0_sampler: sampler;\n",
        );
    }
    s.push_str("\nstruct FragmentInput {\n");
    s.push_str(&format!("    @location(0) {}color: vec4<f32>,\n", interp));
    if key.textured {
        s.push_str("    @location(1) uv: vec2<f32>,\n");
    }
    if key.fog {
        s.push_str("    @location(2) fog_depth: f32,\n");
    }
    s.push_str(
        "};\n\n\
@fragment\n\
fn fs_main(in: FragmentInput) -> @location(0) vec4<f32> {\n\
    var color = in.color;\n",
    );
    if key.textured {
        s.push_str("    color = color * textureSample(tex0, tex0_sampler, in.uv);\n");
    }
    if key.alpha_test {
        let cond = alpha_fail_expr(key.alpha_func, "color.a", "u.fog_params.z");
        s.push_str(&format!("    if ({}) {{ discard; }}\n", cond));
    }
    if key.fog {
        s.push_str(
            "    let fog_f = clamp((u.fog_params.y - in.fog_depth) / max(u.fog_params.y - u.fog_params.x, 0.0001), 0.0, 1.0);\n\
    color = vec4<f32>(mix(u.fog_color.rgb, color.rgb, fog_f), color.a);\n",
        );
    }
    s.push_str("    return color;\n}\n");
    s
}

fn gen_ff_es300_vs(key: &FixedFunctionKey) -> String {
    let interp = if key.flat_shading { "flat " } else { "" };
    let mut s = String::new();
    s.push_str(
        "#version 300 es\n\
precision highp float;\n\n\
layout(location = 0) in vec3 a_pos;\n\
layout(location = 1) in vec3 a_normal;\n\
layout(location = 2) in vec2 a_uv;\n\
layout(location = 3) in vec4 a_color;\n\n\
uniform mat4 u_mvp;\n\
uniform mat4 u_modelview;\n\
uniform mat4 u_tex_matrix;\n\
uniform vec4 u_light_dir;\n\
uniform vec4 u_light_color;\n\n",
    );
    s.push_str(&format!("{}out vec4 v_color;\n", interp));
    if key.textured {
        s.push_str("out vec2 v_uv;\n");
    }
    if key.fog {
        s.push_str("out float v_fog_depth;\n");
    }
    s.push_str(
        "\nvoid main() {\n\
    vec4 pos4 = vec4(a_pos, 1.0);\n\
    gl_Position = u_mvp * pos4;\n",
    );
    if key.vertex_color {
        s.push_str("    vec4 col = a_color;\n");
    } else {
        s.push_str("    vec4 col = vec4(1.0);\n");
    }
    if key.lighting {
        s.push_str(
            "    vec3 n = normalize((u_modelview * vec4(a_normal, 0.0)).xyz);\n\
    float ndl = max(dot(n, normalize(u_light_dir.xyz)), 0.0);\n\
    col.rgb *= (0.2 + 0.8 * ndl) * u_light_color.rgb;\n",
        );
    }
    s.push_str("    v_color = col;\n");
    if key.textured {
        s.push_str("    v_uv = (u_tex_matrix * vec4(a_uv, 0.0, 1.0)).xy;\n");
    }
    if key.fog {
        s.push_str("    v_fog_depth = abs((u_modelview * pos4).z);\n");
    }
    s.push_str("}\n");
    s
}

fn gen_ff_es300_fs(key: &FixedFunctionKey) -> String {
    let interp = if key.flat_shading { "flat " } else { "" };
    let mut s = String::new();
    s.push_str("#version 300 es\nprecision highp float;\n\n");
    s.push_str(&format!("{}in vec4 v_color;\n", interp));
    if key.textured {
        s.push_str("in vec2 v_uv;\nuniform sampler2D u_tex0;\n");
    }
    if key.fog {
        s.push_str("in float v_fog_depth;\nuniform vec4 u_fog_color;\nuniform vec4 u_fog_params;\n");
    } else if key.alpha_test {
        s.push_str("uniform vec4 u_fog_params;\n");
    }
    s.push_str(
        "layout(location = 0) out vec4 o_color;\n\n\
void main() {\n\
    vec4 color = v_color;\n",
    );
    if key.textured {
        s.push_str("    color *= texture(u_tex0, v_uv);\n");
    }
    if key.alpha_test {
        let cond = alpha_fail_expr(key.alpha_func, "color.a", "u_fog_params.z");
        s.push_str(&format!("    if ({}) discard;\n", cond));
    }
    if key.fog {
        s.push_str(
            "    float fog_f = clamp((u_fog_params.y - v_fog_depth) / max(u_fog_params.y - u_fog_params.x, 0.0001), 0.0, 1.0);\n\
    color.rgb = mix(u_fog_color.rgb, color.rgb, fog_f);\n",
        );
    }
    s.push_str("    o_color = color;\n}\n");
    s
}

//! OpenGL and fixed-function GPU call transpiler for vibeOS.
//!
//! Architecture:
//! - `ir`: Compact binary GPU instruction set (`VibeGpuOp`, `VibeGpuStream`) with zero-copy encode/decode.
//! - `gl_frontend`: OpenGL 1.1 through 4.6 frontend (`GlContext`) lowering fixed-function and modern GL calls.
//! - `optimizer`: Multi-pass `VibeGpuOptimizer` (redundant state, dead state, draw coalescing, MVP folding).
//! - `shader`: GLSL (110/120/300 es/330/450) and fixed-function key transpiler to WGSL and GLSL ES 3.00.

pub mod gl_frontend;
pub mod ir;
pub mod optimizer;
pub mod shader;

pub use gl_frontend::{FixedVertex, GlContext, IMMEDIATE_VB_ID};
pub use ir::{
    BlendFactor, BlendOp, BlendState, BlitFilter, CLEAR_COLOR_BIT, CLEAR_DEPTH_BIT,
    CLEAR_STENCIL_BIT, CompareFunc, DecodeError, DepthStencilState, FixedUniformBlock,
    IndexFormat, MAT4_IDENTITY, Mat4, Topology, VibeGpuOp, VibeGpuStream, mat4_mul,
};
pub use optimizer::{OptStats, VibeGpuOptimizer};
pub use shader::{
    FixedFunctionKey, ShaderError, ShaderStage, ShaderTarget, TranspiledShader,
    generate_fixed_function_shader, transpile_glsl,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gl_frontend::*;

    #[test]
    fn binary_roundtrip_all_ops() {
        let mut stream = VibeGpuStream::new();
        stream.push(VibeGpuOp::SetPipeline {
            pipeline_id: 0xDEAD_BEEF_CAFE_0001,
        });
        stream.push(VibeGpuOp::SetViewport {
            x: 0,
            y: 0,
            width: 1280,
            height: 720,
            min_depth: 0.0,
            max_depth: 1.0,
        });
        stream.push(VibeGpuOp::SetScissor {
            enabled: true,
            x: 10,
            y: 20,
            width: 640,
            height: 480,
        });
        stream.push(VibeGpuOp::SetBlend(BlendState {
            enabled: true,
            src_rgb: BlendFactor::SrcAlpha,
            dst_rgb: BlendFactor::OneMinusSrcAlpha,
            src_alpha: BlendFactor::One,
            dst_alpha: BlendFactor::OneMinusSrcAlpha,
            op_rgb: BlendOp::Add,
            op_alpha: BlendOp::Add,
        }));
        stream.push(VibeGpuOp::SetDepthStencil(DepthStencilState {
            depth_test: true,
            depth_write: true,
            depth_func: CompareFunc::LessEqual,
            stencil_test: true,
            stencil_func: CompareFunc::Equal,
            stencil_ref: 1,
            stencil_mask: 0xFF,
        }));
        stream.push(VibeGpuOp::BindVertexBuffer {
            slot: 0,
            buffer_id: 7,
            offset: 64,
            stride: 48,
        });
        stream.push(VibeGpuOp::BindIndexBuffer {
            buffer_id: 8,
            offset: 16,
            format: IndexFormat::Uint32,
        });
        stream.push(VibeGpuOp::BindTexture {
            unit: 2,
            texture_id: 42,
            sampler_id: 3,
        });
        stream.push(VibeGpuOp::SetUniformBlock {
            slot: 0,
            data: vec![1, 2, 3, 4, 5, 6, 7, 8],
        });
        stream.push(VibeGpuOp::Clear {
            mask: CLEAR_COLOR_BIT | CLEAR_DEPTH_BIT,
            color: [0.1, 0.2, 0.3, 1.0],
            depth: 1.0,
            stencil: 0,
        });
        stream.push(VibeGpuOp::Draw {
            topology: Topology::Triangles,
            first_vertex: 0,
            vertex_count: 36,
        });
        stream.push(VibeGpuOp::DrawIndexed {
            topology: Topology::Triangles,
            index_count: 72,
            first_index: 6,
            base_vertex: -2,
        });
        stream.push(VibeGpuOp::DrawInstanced {
            topology: Topology::TriangleStrip,
            first_vertex: 0,
            vertex_count: 4,
            instance_count: 100,
            first_instance: 5,
        });
        stream.push(VibeGpuOp::Blit {
            src_fb: 1,
            dst_fb: 0,
            src_rect: [0, 0, 1280, 720],
            dst_rect: [0, 0, 640, 360],
            mask: CLEAR_COLOR_BIT,
            filter: BlitFilter::Linear,
        });
        stream.push(VibeGpuOp::Barrier { flags: 0x000F });

        let encoded = stream.encode_bytes();
        let decoded = VibeGpuStream::decode_bytes(&encoded).expect("decode should succeed");
        assert_eq!(stream, decoded);

        // Verify error cases
        assert_eq!(
            VibeGpuStream::decode_bytes(b"NOPE"),
            Err(DecodeError::BadMagic)
        );
        assert_eq!(
            VibeGpuStream::decode_bytes(&encoded[..encoded.len() - 3]),
            Err(DecodeError::UnexpectedEof)
        );
    }

    #[test]
    fn fixed_function_immediate_mode_matrix_stack_and_batching() {
        let mut gl = GlContext::new();
        gl.gl_viewport(0, 0, 800, 600);
        gl.gl_enable(GL_DEPTH_TEST);
        gl.gl_enable(GL_TEXTURE_2D);
        gl.gl_enable(GL_LIGHTING);
        gl.gl_enable(GL_FOG);
        gl.gl_enable(GL_ALPHA_TEST);
        gl.gl_alpha_func(GL_GREATER, 0.5);
        gl.gl_fogf(GL_FOG_START, 10.0);
        gl.gl_fogf(GL_FOG_END, 100.0);
        gl.gl_fogfv(GL_FOG_COLOR, [0.5, 0.6, 0.7, 1.0]);
        gl.gl_lightfv(GL_LIGHT0, GL_POSITION, [0.0, 1.0, 0.0, 0.0]);
        gl.gl_lightfv(GL_LIGHT0, GL_DIFFUSE, [1.0, 0.9, 0.8, 1.0]);

        let tex = gl.gl_gen_textures(1)[0];
        gl.gl_bind_texture(GL_TEXTURE_2D, tex);

        // Set up projection + modelview matrices
        gl.gl_matrix_mode(GL_PROJECTION);
        gl.gl_load_identity();
        gl.gl_ortho(0.0, 800.0, 600.0, 0.0, -1.0, 1.0);

        gl.gl_matrix_mode(GL_MODELVIEW);
        gl.gl_load_identity();
        gl.gl_push_matrix();
        gl.gl_translatef(10.0, 20.0, 0.0);
        gl.gl_scalef(2.0, 2.0, 1.0);
        let expected_proj = gl.current_matrix(GL_PROJECTION);
        let expected_mv = gl.current_matrix(GL_MODELVIEW);
        let expected_mvp = mat4_mul(&expected_proj, &expected_mv);

        // Emit 8 separate immediate-mode quads with identical state -> should coalesce into 1 Draw!
        for i in 0..8 {
            let x = (i as f32) * 16.0;
            gl.gl_begin(GL_QUADS);
            gl.gl_normal3f(0.0, 0.0, 1.0);
            gl.gl_color4f(1.0, 1.0, 1.0, 1.0);
            gl.gl_tex_coord2f(0.0, 0.0);
            gl.gl_vertex3f(x, 0.0, 0.0);
            gl.gl_tex_coord2f(1.0, 0.0);
            gl.gl_vertex3f(x + 16.0, 0.0, 0.0);
            gl.gl_tex_coord2f(1.0, 1.0);
            gl.gl_vertex3f(x + 16.0, 16.0, 0.0);
            gl.gl_tex_coord2f(0.0, 1.0);
            gl.gl_vertex3f(x, 16.0, 0.0);
            gl.gl_end();
        }

        gl.gl_pop_matrix();
        assert_eq!(gl.current_matrix(GL_MODELVIEW), MAT4_IDENTITY);

        // 8 quads * 6 triangulated vertices = 48 vertices
        assert_eq!(gl.immediate_vertices().len(), 48);
        assert_eq!(gl.synthesized_pipelines().len(), 1);

        let raw = gl.take_stream();
        let (opt, stats) = VibeGpuOptimizer::new().optimize(&raw);

        // 8 draws merged into 1 -> 7 merges
        assert_eq!(stats.draws_merged, 7);
        assert!(stats.redundant_states_removed >= 28);
        assert_eq!(stats.uniform_blocks_folded, 1);
        assert!(
            stats.reduction_percent() > 75.0,
            "expected >75% reduction, got {:.1}%",
            stats.reduction_percent()
        );

        // Verify the single merged Draw covers all 48 vertices
        let draws: Vec<&VibeGpuOp> = opt
            .ops
            .iter()
            .filter(|op| matches!(op, VibeGpuOp::Draw { .. }))
            .collect();
        assert_eq!(draws.len(), 1);
        assert_eq!(
            draws[0],
            &VibeGpuOp::Draw {
                topology: Topology::Triangles,
                first_vertex: 0,
                vertex_count: 48,
            }
        );

        // Verify Pass 4 folded MVP = Projection * ModelView
        let ubo_bytes = opt.ops.iter().find_map(|op| match op {
            VibeGpuOp::SetUniformBlock { slot: 0, data } => Some(data.as_slice()),
            _ => None,
        });
        let ubo = FixedUniformBlock::decode(ubo_bytes.expect("uniform block present"))
            .expect("fixed uniform decode");
        assert!(ubo.mvp_folded);
        for (a, b) in ubo.mvp.iter().zip(expected_mvp.iter()) {
            assert!((a - b).abs() < 1e-5, "MVP mismatch: {} vs {}", a, b);
        }
    }

    #[test]
    fn display_list_compile_and_replay() {
        let mut gl = GlContext::new();
        let list = gl.gl_gen_lists(1);
        gl.gl_new_list(list, GL_COMPILE);
        gl.gl_begin(GL_TRIANGLES);
        gl.gl_color3f(1.0, 0.0, 0.0);
        gl.gl_vertex3f(0.0, 0.0, 0.0);
        gl.gl_vertex3f(1.0, 0.0, 0.0);
        gl.gl_vertex3f(0.0, 1.0, 0.0);
        gl.gl_end();
        gl.gl_end_list();

        // GL_COMPILE should not emit anything until glCallList
        assert!(gl.stream().is_empty());

        gl.gl_call_list(list);
        gl.gl_call_list(list);
        assert_eq!(gl.immediate_vertices().len(), 6);

        let raw = gl.take_stream();
        let (opt, stats) = VibeGpuOptimizer::new().optimize(&raw);
        assert_eq!(stats.draws_merged, 1);
        assert!(opt.ops.iter().any(|op| matches!(
            op,
            VibeGpuOp::Draw {
                topology: Topology::Triangles,
                first_vertex: 0,
                vertex_count: 6
            }
        )));
    }

    #[test]
    fn modern_gl_buffers_draw_indexed_instanced_and_blit() {
        let mut gl = GlContext::new();
        let bufs = gl.gl_gen_buffers(2);
        let (vbo, ebo) = (bufs[0], bufs[1]);
        gl.gl_bind_buffer(GL_ARRAY_BUFFER, vbo);
        gl.gl_buffer_data(GL_ARRAY_BUFFER, &[0u8; 256]);
        gl.gl_vertex_attrib_pointer(0, 3, 12, 0);
        gl.gl_enable_vertex_attrib_array(0);

        gl.gl_bind_buffer(GL_ELEMENT_ARRAY_BUFFER, ebo);
        gl.gl_buffer_data(GL_ELEMENT_ARRAY_BUFFER, &[0u8; 64]);

        let tex = gl.gl_gen_textures(1)[0];
        let fb = gl.gl_gen_framebuffers(1)[0];
        gl.gl_bind_framebuffer(fb);
        assert_eq!(gl.bound_framebuffer(), fb);

        gl.gl_use_program(7);
        gl.gl_active_texture(GL_TEXTURE0);
        gl.gl_bind_texture(GL_TEXTURE_2D, tex);
        gl.gl_uniform_matrix4fv(0, &MAT4_IDENTITY);

        gl.gl_clear_color(0.0, 0.0, 0.0, 1.0);
        gl.gl_clear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
        gl.gl_draw_arrays(GL_TRIANGLES, 0, 12);
        gl.gl_draw_arrays(GL_TRIANGLES, 12, 18);
        gl.gl_draw_elements(GL_TRIANGLES, 24, GL_UNSIGNED_SHORT, 0);
        gl.gl_draw_arrays_instanced(GL_TRIANGLES, 0, 6, 32);
        gl.gl_memory_barrier(0x1);
        gl.gl_blit_framebuffer(
            fb,
            0,
            [0, 0, 640, 480],
            [0, 0, 640, 480],
            GL_COLOR_BUFFER_BIT,
            GL_LINEAR,
        );

        let raw = gl.take_stream();
        let (opt, stats) = VibeGpuOptimizer::new().optimize(&raw);
        assert_eq!(stats.draws_merged, 1);
        assert!(opt.ops.iter().any(|op| matches!(
            op,
            VibeGpuOp::Draw {
                topology: Topology::Triangles,
                first_vertex: 0,
                vertex_count: 30
            }
        )));
        assert!(opt.ops.iter().any(|op| matches!(
            op,
            VibeGpuOp::DrawIndexed {
                index_count: 24,
                ..
            }
        )));
        assert!(opt.ops.iter().any(|op| matches!(
            op,
            VibeGpuOp::DrawInstanced {
                instance_count: 32,
                ..
            }
        )));
        assert!(opt.ops.iter().any(|op| matches!(op, VibeGpuOp::Blit { .. })));
    }

    #[test]
    fn optimizer_exceeds_50_percent_reduction_on_redundant_stream() {
        let mut s = VibeGpuStream::new();
        let blend = BlendState {
            enabled: true,
            src_rgb: BlendFactor::SrcAlpha,
            dst_rgb: BlendFactor::OneMinusSrcAlpha,
            ..BlendState::default()
        };
        let ds = DepthStencilState {
            depth_test: true,
            depth_write: true,
            depth_func: CompareFunc::Less,
            ..DepthStencilState::default()
        };

        // Dead state overwrites before first draw
        s.push(VibeGpuOp::SetPipeline { pipeline_id: 999 });
        s.push(VibeGpuOp::SetViewport {
            x: 0,
            y: 0,
            width: 320,
            height: 240,
            min_depth: 0.0,
            max_depth: 1.0,
        });

        // 12 draws repeating identical viewport, blend, depth, pipeline, texture, vb
        for i in 0..12u32 {
            s.push(VibeGpuOp::SetViewport {
                x: 0,
                y: 0,
                width: 1280,
                height: 720,
                min_depth: 0.0,
                max_depth: 1.0,
            });
            s.push(VibeGpuOp::SetBlend(blend));
            s.push(VibeGpuOp::SetDepthStencil(ds));
            s.push(VibeGpuOp::SetPipeline { pipeline_id: 1 });
            s.push(VibeGpuOp::BindTexture {
                unit: 0,
                texture_id: 5,
                sampler_id: 0,
            });
            s.push(VibeGpuOp::BindVertexBuffer {
                slot: 0,
                buffer_id: 1,
                offset: 0,
                stride: 32,
            });
            s.push(VibeGpuOp::Draw {
                topology: Topology::Triangles,
                first_vertex: i * 3,
                vertex_count: 3,
            });
        }

        // Trailing dead state set after final draw
        s.push(VibeGpuOp::SetPipeline { pipeline_id: 42 });

        let (opt, stats) = VibeGpuOptimizer::new().optimize(&s);
        assert_eq!(stats.ops_before, 87);
        assert_eq!(stats.ops_after, 7);
        assert_eq!(stats.draws_merged, 11);
        assert_eq!(stats.redundant_states_removed, 66);
        assert_eq!(stats.dead_states_removed, 3);
        assert!(
            stats.reduction_percent() > 50.0,
            "expected >50% reduction, got {:.1}%",
            stats.reduction_percent()
        );
        assert_eq!(opt.len(), 7);
    }

    #[test]
    fn glsl_120_to_wgsl_and_es300() {
        let vs_120 = r#"
            #version 120
            attribute vec3 a_pos;
            attribute vec2 a_uv;
            uniform mat4 u_mvp;
            varying vec2 v_uv;
            void main() {
                v_uv = a_uv;
                gl_Position = u_mvp * vec4(a_pos, 1.0);
            }
        "#;

        let fs_120 = r#"
            #version 120
            varying vec2 v_uv;
            uniform sampler2D u_tex;
            uniform vec4 u_tint;
            void main() {
                vec4 c = texture2D(u_tex, v_uv);
                gl_FragColor = c * u_tint;
            }
        "#;

        let vs_wgsl = transpile_glsl(vs_120, ShaderStage::Vertex, ShaderTarget::Wgsl)
            .expect("vs -> wgsl");
        assert!(vs_wgsl.source.contains("@vertex"));
        assert!(vs_wgsl.source.contains("mat4x4<f32>"));
        assert!(vs_wgsl.source.contains("out.position = u.u_mvp * vec4<f32>(in.a_pos, 1.0);"));
        assert!(vs_wgsl.source.contains("out.v_uv = in.a_uv;"));

        let fs_wgsl = transpile_glsl(fs_120, ShaderStage::Fragment, ShaderTarget::Wgsl)
            .expect("fs -> wgsl");
        assert!(fs_wgsl.source.contains("@fragment"));
        assert!(fs_wgsl.source.contains("texture_2d<f32>"));
        assert!(fs_wgsl.source.contains("textureSample(u_tex, u_tex_sampler, in.v_uv)"));
        assert!(fs_wgsl.source.contains("@location(0) vibe_frag_color: vec4<f32>"));
        assert!(fs_wgsl.source.contains("out.vibe_frag_color = c * u.u_tint;"));

        let vs_es = transpile_glsl(vs_120, ShaderStage::Vertex, ShaderTarget::GlslEs300)
            .expect("vs -> es300");
        assert!(vs_es.source.starts_with("#version 300 es"));
        assert!(vs_es.source.contains("layout(location = 0) in vec3 a_pos;"));
        assert!(vs_es.source.contains("out vec2 v_uv;"));

        let fs_es = transpile_glsl(fs_120, ShaderStage::Fragment, ShaderTarget::GlslEs300)
            .expect("fs -> es300");
        assert!(fs_es.source.starts_with("#version 300 es"));
        assert!(fs_es.source.contains("in vec2 v_uv;"));
        assert!(fs_es.source.contains("layout(location = 0) out vec4 vibe_frag_color;"));
        assert!(fs_es.source.contains("texture(u_tex, v_uv)"));
        assert!(fs_es.source.contains("vibe_frag_color = c * u_tint;"));
    }

    #[test]
    fn glsl_450_and_fixed_function_uber_shader_generation() {
        let vs_450 = r#"
            #version 450
            layout(location = 0) in vec3 in_pos;
            layout(location = 1) in vec4 in_col;
            layout(location = 0) out vec4 out_col;
            uniform mat4 mvp;
            void main() {
                out_col = in_col;
                gl_Position = mvp * vec4(in_pos, 1.0);
            }
        "#;
        let wgsl = transpile_glsl(vs_450, ShaderStage::Vertex, ShaderTarget::Wgsl)
            .expect("glsl 450 -> wgsl");
        assert!(wgsl.source.contains("@location(0) in_pos: vec3<f32>"));
        assert!(wgsl.source.contains("@location(1) in_col: vec4<f32>"));
        assert!(wgsl.source.contains("out.out_col = in.in_col;"));

        let key = FixedFunctionKey {
            textured: true,
            lighting: true,
            fog: true,
            alpha_test: true,
            alpha_func: CompareFunc::Greater,
            vertex_color: true,
            flat_shading: false,
        };
        let ff_vs_wgsl =
            generate_fixed_function_shader(&key, ShaderStage::Vertex, ShaderTarget::Wgsl);
        let ff_fs_wgsl =
            generate_fixed_function_shader(&key, ShaderStage::Fragment, ShaderTarget::Wgsl);
        let ff_vs_es =
            generate_fixed_function_shader(&key, ShaderStage::Vertex, ShaderTarget::GlslEs300);
        let ff_fs_es =
            generate_fixed_function_shader(&key, ShaderStage::Fragment, ShaderTarget::GlslEs300);

        assert!(ff_vs_wgsl.source.contains("u.mvp * pos4"));
        assert!(ff_fs_wgsl.source.contains("textureSample(tex0, tex0_sampler, in.uv)"));
        assert!(ff_fs_wgsl.source.contains("discard;"));
        assert!(ff_fs_wgsl.source.contains("mix(u.fog_color.rgb"));

        assert!(ff_vs_es.source.contains("#version 300 es"));
        assert!(ff_fs_es.source.contains("texture(u_tex0, v_uv)"));
        assert!(ff_fs_es.source.contains("discard;"));
    }
}

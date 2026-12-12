//! Legacy DirectX, OpenGL Utility, DirectSound, XAudio2, Media Foundation
//! Source Reader, and Enhanced Video Renderer subsystems.
//!
//! Submodules:
//! - [`d3d8_d3d10_glu`]: `D3D8Device` (`d3d8.dll`), `D3D10Device` (`d3d10.dll`),
//!   and `Glu32` (`glu32.dll`).
//! - [`dsound_xaudio2`]: `DirectSound8` (`dsound.dll`) 3D audio mixer and
//!   `XAudio2Engine` (`xaudio2_9.dll`) voice graph.
//! - [`mfreadwrite_evr`]: `MfSourceReader` (`mfreadwrite.dll`) and
//!   `EvrPresenter` (`evr.dll`).
//!
//! Zero external crate dependencies; compiles cleanly on both `x86_64` and
//! `wasm32-unknown-unknown`.

pub mod d3d8_d3d10_glu;
pub mod dsound_xaudio2;
pub mod mfreadwrite_evr;

pub use d3d8_d3d10_glu::{
    D3D8Device, D3D8Error, D3D8IndexBuffer, D3D8IndexFormat, D3D8Light, D3D8Material,
    D3D8PrimitiveType, D3D8RenderState, D3D8TransformState, D3D8VertexBuffer, D3D8Viewport,
    D3D10_BIND_CONSTANT_BUFFER, D3D10_BIND_DEPTH_STENCIL, D3D10_BIND_INDEX_BUFFER,
    D3D10_BIND_RENDER_TARGET, D3D10_BIND_SHADER_RESOURCE, D3D10_BIND_VERTEX_BUFFER,
    D3D10BlendDesc, D3D10Buffer, D3D10BufferDesc, D3D10CullMode, D3D10DepthStencilDesc,
    D3D10Device, D3D10Error, D3D10Format, D3D10InputElementDesc, D3D10InputLayout,
    D3D10PrimitiveTopology, D3D10RasterizerDesc, D3D10Rect, D3D10Texture2D, D3D10Texture2DDesc,
    D3D10Viewport, D3DCLEAR_STENCIL, D3DCLEAR_TARGET, D3DCLEAR_ZBUFFER, D3DCULL_CCW, D3DCULL_CW,
    D3DCULL_NONE, D3DFVF_DIFFUSE, D3DFVF_NORMAL, D3DFVF_SPECULAR, D3DFVF_TEX0, D3DFVF_TEX1,
    D3DFVF_TEX2, D3DFVF_TEX3, D3DFVF_TEX4, D3DFVF_TEXCOUNT_MASK, D3DFVF_TEXCOUNT_SHIFT, D3DFVF_XYZ,
    D3DFVF_XYZRHW, FvfLayout, Glu32, GluError, GluMipLevel, Mat4, fvf_vertex_size,
};
pub use dsound_xaudio2::{
    DSBCAPS_CTRL3D, DSBCAPS_CTRLFREQUENCY, DSBCAPS_CTRLPAN, DSBCAPS_CTRLVOLUME,
    DSBCAPS_GLOBALFOCUS, DSBCAPS_PRIMARYBUFFER, DSBPAN_CENTER, DSBPAN_LEFT, DSBPAN_RIGHT,
    DSBPLAY_LOOPING, DSBVOLUME_MAX, DSBVOLUME_MIN, DirectSound8, DirectSoundError, Ds3dBuffer,
    Ds3dListener, Ds3dMode, DsBufferDesc, DsSoundBuffer, DsWaveFormat, XAUDIO2_END_OF_STREAM,
    XAUDIO2_LOOP_INFINITE, XAUDIO2_MAX_FREQ_RATIO, XAUDIO2_MIN_FREQ_RATIO, XAudio2Buffer,
    XAudio2Engine, XAudio2Error, XAudio2MasteringVoice, XAudio2SourceVoice, XAudio2SubmixVoice,
    XAudio2VoiceState, dsound_db_to_gain, dsound_pan_gains,
};
pub use mfreadwrite_evr::{
    EvrColorSpace, EvrError, EvrPixelFormat, EvrPresentResult, EvrPresenter, EvrStats, EvrSurface,
    MF_SOURCE_READER_FIRST_AUDIO_STREAM, MF_SOURCE_READER_FIRST_VIDEO_STREAM,
    MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED, MF_SOURCE_READERF_DISCONTINUITY,
    MF_SOURCE_READERF_ENDOFSTREAM, MF_SOURCE_READERF_ERROR, MF_SOURCE_READERF_NEWSTREAM,
    MF_SOURCE_READERF_STREAMTICK, MF_UNITS_PER_SECOND, MfError, MfMediaType, MfSample,
    MfSourceReader, convert_surface_to_rgba32, encode_wav_pcm16, nv12_to_rgba32, yuy2_to_rgba32,
};

#[cfg(test)]
mod integration_tests {
    use super::*;

    #[test]
    fn graphics_pipeline_d3d8_d3d10_and_glu_mipmaps() {
        // 1. Render a lit D3D8 scene with fixed-function T&L matrices and mipmap the result with GLU.
        let mut d3d8 = D3D8Device::new(8, 8).unwrap();
        d3d8.set_render_state(D3D8RenderState::CullMode, D3DCULL_NONE);
        d3d8.set_render_state(D3D8RenderState::Lighting, 1);
        d3d8.set_render_state(D3D8RenderState::Ambient, 0xFF00_0000);
        d3d8.set_light(
            0,
            D3D8Light {
                direction: [0.0, 0.0, 1.0],
                diffuse: [0.0, 0.0, 1.0, 1.0],
                ambient: [0.0, 0.0, 0.0, 1.0],
                enabled: true,
            },
        );
        d3d8.clear(D3DCLEAR_TARGET | D3DCLEAR_ZBUFFER, 0xFF00_0000, 1.0, 0);

        let fvf = D3DFVF_XYZ | D3DFVF_NORMAL;
        let mut vb_bytes = Vec::new();
        for pos in [[-1.0f32, -1.0, 0.5], [1.0, -1.0, 0.5], [1.0, 1.0, 0.5], [-1.0, 1.0, 0.5]] {
            for f in pos {
                vb_bytes.extend_from_slice(&f.to_le_bytes());
            }
            for n in [0.0f32, 0.0, -1.0] {
                vb_bytes.extend_from_slice(&n.to_le_bytes());
            }
        }
        let vb = d3d8.create_vertex_buffer(vb_bytes.len(), fvf).unwrap();
        d3d8.write_vertex_buffer(vb, 0, &vb_bytes).unwrap();
        let ib = d3d8
            .create_index_buffer(12, D3D8IndexFormat::Index16)
            .unwrap();
        let mut ib_bytes = Vec::new();
        for i in [0u16, 1, 2, 0, 2, 3] {
            ib_bytes.extend_from_slice(&i.to_le_bytes());
        }
        d3d8.write_index_buffer(ib, 0, &ib_bytes).unwrap();
        d3d8.set_vertex_shader(fvf);
        d3d8.set_stream_source(0, vb, fvf_vertex_size(fvf)).unwrap();
        d3d8.set_indices(ib, 0).unwrap();

        d3d8.begin_scene().unwrap();
        d3d8.draw_indexed_primitive(D3D8PrimitiveType::TriangleList, 0, 2)
            .unwrap();
        d3d8.end_scene().unwrap();
        let front = d3d8.present().to_vec();

        // Build a mipmap chain from the D3D8 frontbuffer using GLU.
        let mips = Glu32::glu_build_2d_mipmaps(8, 8, 4, &front).unwrap();
        assert_eq!(mips.len(), 4);
        assert_eq!(mips[3].data, vec![0, 0, 255, 255]);

        // 2. Render a depth-tested D3D10 scene with scissor clipping.
        let mut d3d10 = D3D10Device::new();
        let rt_tex = d3d10
            .create_texture_2d(D3D10Texture2DDesc {
                width: 8,
                height: 8,
                format: D3D10Format::R8G8B8A8Unorm,
                bind_flags: D3D10_BIND_RENDER_TARGET,
            })
            .unwrap();
        let ds_tex = d3d10
            .create_texture_2d(D3D10Texture2DDesc {
                width: 8,
                height: 8,
                format: D3D10Format::D32Float,
                bind_flags: D3D10_BIND_DEPTH_STENCIL,
            })
            .unwrap();
        let rtv = d3d10.create_render_target_view(rt_tex).unwrap();
        let dsv = d3d10.create_depth_stencil_view(ds_tex).unwrap();
        d3d10.om_set_render_targets(&[rtv], Some(dsv)).unwrap();
        d3d10.clear_render_target_view(rtv, [0.0, 0.0, 0.0, 1.0]).unwrap();
        d3d10.clear_depth_stencil_view(dsv, 1.0).unwrap();

        let rs = d3d10.create_rasterizer_state(D3D10RasterizerDesc {
            cull_mode: D3D10CullMode::None,
            front_counter_clockwise: false,
            scissor_enable: true,
        });
        d3d10.rs_set_state(rs).unwrap();
        d3d10.rs_set_scissor_rects(&[D3D10Rect {
            left: 0,
            top: 0,
            right: 4,
            bottom: 8,
        }]);

        let layout = d3d10
            .create_input_layout(vec![
                D3D10InputElementDesc {
                    semantic_name: "POSITION".to_string(),
                    semantic_index: 0,
                    format: D3D10Format::R32G32B32Float,
                    input_slot: 0,
                    aligned_byte_offset: 0,
                },
                D3D10InputElementDesc {
                    semantic_name: "COLOR".to_string(),
                    semantic_index: 0,
                    format: D3D10Format::R8G8B8A8Unorm,
                    input_slot: 0,
                    aligned_byte_offset: 12,
                },
            ])
            .unwrap();
        d3d10.ia_set_input_layout(layout).unwrap();
        let mut vb10_data = Vec::new();
        for p in [[-1.0f32, -1.0, 0.2], [1.0, -1.0, 0.2], [1.0, 1.0, 0.2]] {
            for f in p {
                vb10_data.extend_from_slice(&f.to_le_bytes());
            }
            vb10_data.extend_from_slice(&[255, 128, 0, 255]);
        }
        let vb10 = d3d10
            .create_buffer(
                D3D10BufferDesc {
                    byte_width: vb10_data.len(),
                    bind_flags: D3D10_BIND_VERTEX_BUFFER,
                },
                Some(&vb10_data),
            )
            .unwrap();
        d3d10.ia_set_vertex_buffers(0, &[vb10], &[16], &[0]).unwrap();
        d3d10.draw(3, 0).unwrap();

        let out10 = d3d10.texture_rgba(rt_tex).unwrap();
        // Left half pixel (2, 6) inside triangle and scissor -> orange.
        let p_in = (6 * 8 + 2) * 4;
        assert_eq!(&out10[p_in..p_in + 4], &[255, 128, 0, 255]);
        // Right half pixel (6, 6) clipped by scissor -> black.
        let p_out = (6 * 8 + 6) * 4;
        assert_eq!(&out10[p_out..p_out + 4], &[0, 0, 0, 255]);
    }

    #[test]
    fn audio_pipeline_wav_to_dsound_and_xaudio2() {
        // Encode a short 48 kHz mono WAV at constant +0.5 amplitude, decode via MfSourceReader,
        // and feed both DirectSound8 and XAudio2Engine.
        let samples_i16 = vec![16384i16; 256];
        let wav = encode_wav_pcm16(1, 48_000, &samples_i16);
        let mut reader = MfSourceReader::from_wav_bytes(&wav).unwrap();
        let chunk = reader
            .read_sample(MF_SOURCE_READER_FIRST_AUDIO_STREAM)
            .unwrap();
        assert_eq!(chunk.data.len(), 512);

        // Feed DirectSound8 with hard left pan.
        let mut ds = DirectSound8::new(48_000).unwrap();
        let sb = ds
            .create_sound_buffer(DsBufferDesc {
                flags: DSBCAPS_CTRLPAN | DSBCAPS_CTRLVOLUME,
                buffer_bytes: chunk.data.len(),
                format: DsWaveFormat::pcm16(1, 48_000),
            })
            .unwrap();
        ds.write_pcm(sb, 0, &chunk.data).unwrap();
        ds.set_pan(sb, DSBPAN_LEFT).unwrap();
        ds.play(sb, 0).unwrap();
        let ds_mix = ds.mix_frames(64);
        assert!(ds_mix[0] > 0.49 && ds_mix[1] == 0.0);

        // Feed XAudio2Engine with PCM16 converted from the same Media Foundation sample.
        let mut xa = XAudio2Engine::new();
        let _master = xa.create_mastering_voice(2, 48_000).unwrap();
        let src = xa.create_source_voice(1, 48_000).unwrap();
        let pcm16: Vec<i16> = chunk
            .data
            .chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]]))
            .collect();
        xa.submit_source_buffer(src, XAudio2Buffer::from_pcm16(&pcm16))
            .unwrap();
        xa.start_source(src).unwrap();
        let xa_mix = xa.process_frames(64).unwrap();
        assert!((xa_mix[0] - 0.5).abs() < 1e-3);
        assert!((xa_mix[1] - 0.5).abs() < 1e-3);
    }

    #[test]
    fn video_pipeline_mf_source_reader_into_evr_presenter() {
        // Two 2x2 NV12 frames at 30 fps: frame 0 black (Y=16), frame 1 white (Y=235).
        let f0 = vec![16, 16, 16, 16, 128, 128];
        let f1 = vec![235, 235, 235, 235, 128, 128];
        let mut reader =
            MfSourceReader::from_raw_video(2, 2, EvrPixelFormat::Nv12, 30, 1, vec![f0, f1])
                .unwrap();

        let mut evr = EvrPresenter::new(4, 60, EvrColorSpace::Bt709).unwrap();
        loop {
            let sample = reader
                .read_sample(MF_SOURCE_READER_FIRST_VIDEO_STREAM)
                .unwrap();
            if (sample.flags & MF_SOURCE_READERF_ENDOFSTREAM) != 0 {
                break;
            }
            evr.queue_sample(EvrSurface {
                width: 2,
                height: 2,
                format: EvrPixelFormat::Nv12,
                pts_100ns: sample.timestamp_100ns,
                duration_100ns: sample.duration_100ns,
                data: sample.data,
            })
            .unwrap();
        }
        assert_eq!(evr.queued_count(), 2);

        // Present frame 0 at t = 0.
        let r0 = evr.present_at(0).unwrap();
        assert!(matches!(r0, EvrPresentResult::Presented { pts_100ns: 0, .. }));
        assert_eq!(&evr.last_presented_rgba()[0..4], &[0, 0, 0, 255]);

        // Present frame 1 at t = 333_333 (1/30 s).
        let r1 = evr.present_at(333_333).unwrap();
        assert!(matches!(
            r1,
            EvrPresentResult::Presented {
                pts_100ns: 333_333,
                ..
            }
        ));
        assert_eq!(&evr.last_presented_rgba()[0..4], &[255, 255, 255, 255]);
    }
}

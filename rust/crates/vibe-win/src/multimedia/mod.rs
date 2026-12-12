//! Multimedia DLLs for vibeOS: `d3d9.dll`, `d3d11.dll`, `mfplat.dll`, and
//! `winmm.dll`.
//!
//! Submodules:
//! - [`d3d9`]: Direct3D 9 (`Direct3D9`, `D3D9Device`, adapter caps, render
//!   states, texture stages, vertex/index buffers, 2D textures, viewport,
//!   matrix transforms, and coalesced draw command recording).
//! - [`d3d11`]: Direct3D 11 (`D3D11Device`, `D3D11DeviceContext`,
//!   `D3D11Buffer`, `D3D11Texture2D`, `BlendState`, `RasterizerState`,
//!   `DepthStencilState`, `InputLayout`, stage binders, and draw/compute
//!   dispatch).
//! - [`mf_winmm`]: Media Foundation (`MfAttributes`, `MfMediaType`, `MfSample`,
//!   `MfPresentationClock`, `MfTopology`) and WinMM (`WaveOut`/`WaveIn` PCM
//!   ring buffers, `MidiOut` short/SysEx queues, multimedia timers, and
//!   `joyGetPosEx`).
//!
//! Zero external crate dependencies; compiles cleanly on `x86_64` and
//! `wasm32-unknown-unknown`.

pub mod d3d11;
pub mod d3d9;
pub mod mf_winmm;

pub use d3d11::{
    BlendState, BlendStateDesc, BlendStateHandle, BufferHandle, ComputeShaderHandle,
    D3D11Buffer, D3D11Device, D3D11DeviceContext, D3D11Texture2D, D3d11BindFlags, D3d11Blend,
    D3d11BlendOp, D3d11BufferDesc, D3d11Command, D3d11ComparisonFunc, D3d11ContextStats,
    D3d11CpuAccessFlags, D3d11CullMode, D3d11Error, D3d11FillMode, D3d11InputElementDesc,
    D3d11PrimitiveTopology, D3d11Rect, D3d11Texture2DDesc, D3d11Usage, D3d11ViewTarget,
    D3d11Viewport, D3dFeatureLevel, DepthStencilState, DepthStencilStateDesc,
    DepthStencilStateHandle, DepthStencilViewHandle, DxgiFormat, IndexBufferBinding, InputLayout,
    InputLayoutHandle, PixelShaderHandle, RasterizerState, RasterizerStateDesc,
    RasterizerStateHandle, RenderTargetBlendDesc, RenderTargetViewHandle, SamplerStateDesc,
    SamplerStateHandle, ShaderResourceViewHandle, Texture2DHandle, UnorderedAccessViewHandle,
    VertexBufferBinding, VertexShaderHandle,
};
pub use d3d9::{
    D3D_SDK_VERSION, D3DADAPTER_DEFAULT, D3DCLEAR_STENCIL, D3DCLEAR_TARGET, D3DCLEAR_ZBUFFER,
    D3D9Device, D3d9DrawCommand, D3d9Error, D3d9FrameStats, D3d9IndexBuffer, D3d9MipLevel,
    D3d9StreamSource, D3d9Texture2D, D3d9VertexBuffer, D3dAdapterIdentifier, D3dCaps9,
    D3dDisplayMode, D3dFormat, D3dMatrix, D3dPool, D3dPresentParameters, D3dPrimitiveType,
    D3dRect, D3dRenderState, D3dSamplerState, D3dTextureStageState, D3dTransformState, D3dUsage,
    D3dViewport, Direct3D9, IndexBufferHandle, TextureHandle, VertexBufferHandle,
};
pub use mf_winmm::{
    JOY_POVCENTERED, JOY_RETURNALL, JOY_RETURNBUTTONS, JOY_RETURNPOV, JOY_RETURNR, JOY_RETURNU,
    JOY_RETURNV, JOY_RETURNX, JOY_RETURNY, JOY_RETURNZ, JoyCaps, JoyInfoEx, JoystickSubsystem,
    MF_AUDIO_FORMAT_AAC, MF_AUDIO_FORMAT_PCM, MF_MEDIA_TYPE_AUDIO, MF_MEDIA_TYPE_VIDEO,
    MF_MT_AUDIO_BITS_PER_SAMPLE, MF_MT_AUDIO_NUM_CHANNELS, MF_MT_AUDIO_SAMPLES_PER_SECOND,
    MF_MT_AVG_BITRATE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE, MF_MT_MAJOR_TYPE, MF_MT_SUBTYPE,
    MF_VIDEO_FORMAT_H264, MF_VIDEO_FORMAT_NV12, MF_VIDEO_FORMAT_RGB32, MfAttributeValue,
    MfAttributes, MfClockState, MfError, MfGuid, MfMediaBuffer, MfMediaType, MfPlatform,
    MfPresentationClock, MfSample, MfTopology, MfTopologyEdge, MfTopologyNode, MfTopologyNodeId,
    MfTopologyNodeType, MidiMessage, MidiOut, MmResult, MultimediaTimerSystem, PcmRingBuffer,
    TimerCallbackEvent, TimerEventMode, WaveFormatEx, WaveIn, WaveOut,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn integration_game_loop_d3d9_winmm_timers_audio_joystick() {
        // 1. D3D9 device setup
        let d3d = Direct3D9::new(D3D_SDK_VERSION).unwrap();
        let mut dev = d3d
            .create_device(D3DADAPTER_DEFAULT, D3dPresentParameters::default())
            .unwrap();
        let vb = dev
            .create_vertex_buffer(128, D3dUsage::WRITEONLY, 0x0042, D3dPool::Managed)
            .unwrap();

        // 2. WinMM audio, MIDI, timer, and joystick setup
        let mut timers = MultimediaTimerSystem::new(0);
        assert_eq!(timers.time_begin_period(1), MmResult::NoError);
        let frame_timer = timers
            .time_set_event(16, 1, TimerEventMode::Periodic, 0xCAFE)
            .unwrap();

        let mut wave_out = WaveOut::open(WaveFormatEx::pcm(2, 48_000, 16), 8192).unwrap();
        let mut midi_out = MidiOut::open();
        let mut joys = JoystickSubsystem::new();
        assert_eq!(joys.connect(0, "Player 1 Pad"), MmResult::NoError);
        joys.update_state(
            0,
            JoyInfoEx {
                x_pos: 48_000,
                y_pos: 32_768,
                buttons: 0x01,
                ..JoyInfoEx::default()
            },
        );

        // Simulate 3 frames (48 ms)
        let ticks = timers.advance_ms(48);
        assert_eq!(ticks.len(), 3);
        assert_eq!(ticks[0].timer_id, frame_timer);

        for tick in ticks {
            let pad = joys.joy_get_pos_ex(0, JOY_RETURNX | JOY_RETURNBUTTONS).unwrap();
            let dx = (pad.x_pos as f32 - 32768.0) / 32768.0;

            dev.begin_scene().unwrap();
            dev.clear(&[], D3DCLEAR_TARGET | D3DCLEAR_ZBUFFER, 0xFF00_0000, 1.0, 0)
                .unwrap();
            dev.set_transform(
                D3dTransformState::World,
                D3dMatrix::translation(dx * (tick.fire_time_ms as f32), 0.0, 0.0),
            );
            dev.set_stream_source(0, Some(vb), 0, 32).unwrap();
            dev.draw_primitive(D3dPrimitiveType::TriangleList, 0, 1)
                .unwrap();
            dev.end_scene().unwrap();
            dev.present().unwrap();

            // Queue 16 bytes of PCM and a note-on event
            assert_eq!(wave_out.write(&[0x10; 16]).unwrap(), 16);
            assert_eq!(midi_out.short_msg(0x0064_3C90), MmResult::NoError);
        }

        assert_eq!(dev.frame_index(), 3);
        assert_eq!(wave_out.buffered_bytes(), 48);
        assert_eq!(midi_out.drain_messages().len(), 3);
    }

    #[test]
    fn integration_media_foundation_playback_with_d3d11_upload() {
        let mut mf = MfPlatform::new();
        mf.startup();

        let mut topo = MfTopology::new();
        let src = topo.add_node(MfTopologyNodeType::Source, "StreamSource");
        let tee = topo.add_node(MfTopologyNodeType::Tee, "AVSplitter");
        let vdec = topo.add_node(MfTopologyNodeType::Transform, "VideoDecoder");
        let adec = topo.add_node(MfTopologyNodeType::Transform, "AudioDecoder");
        let vsink = topo.add_node(MfTopologyNodeType::Output, "D3D11VideoSink");
        let asink = topo.add_node(MfTopologyNodeType::Output, "WaveOutAudioSink");

        topo.node_mut(vdec)
            .unwrap()
            .output_types
            .insert(0, MfMediaType::video(MF_VIDEO_FORMAT_RGB32, 320, 240, 30, 1));
        topo.node_mut(adec)
            .unwrap()
            .output_types
            .insert(0, MfMediaType::audio(MF_AUDIO_FORMAT_PCM, 2, 48_000, 16));

        topo.connect_output(src, 0, tee, 0).unwrap();
        topo.connect_output(tee, 0, vdec, 0).unwrap();
        topo.connect_output(tee, 1, adec, 0).unwrap();
        topo.connect_output(vdec, 0, vsink, 0).unwrap();
        topo.connect_output(adec, 0, asink, 0).unwrap();

        let order = topo.topological_order().unwrap();
        assert_eq!(order.len(), 6);
        assert_eq!(order[0], src);
        assert_eq!(topo.source_nodes(), vec![src]);
        assert_eq!(topo.output_nodes().len(), 2);

        // Present decoded frame on D3D11 with compute post-process
        let (mut d3d11_dev, mut d3d11_ctx) = D3D11Device::create(D3dFeatureLevel::Level11_0);
        let tex = d3d11_dev
            .create_texture2d(
                D3d11Texture2DDesc {
                    width: 320,
                    height: 240,
                    mip_levels: 1,
                    array_size: 1,
                    format: DxgiFormat::R8G8B8A8Unorm,
                    sample_count: 1,
                    usage: D3d11Usage::Default,
                    bind_flags: D3d11BindFlags::SHADER_RESOURCE.union(D3d11BindFlags::UNORDERED_ACCESS),
                    cpu_access_flags: D3d11CpuAccessFlags::NONE,
                },
                None,
            )
            .unwrap();
        let uav = d3d11_dev
            .create_unordered_access_view(D3d11ViewTarget::Texture2D(tex), DxgiFormat::R8G8B8A8Unorm)
            .unwrap();
        let cs = d3d11_dev.create_compute_shader(b"DXBC_YUV_TO_RGB").unwrap();
        d3d11_ctx.cs_set_shader(Some(cs));
        d3d11_ctx.cs_set_unordered_access_views(0, &[Some(uav)]).unwrap();
        d3d11_ctx.dispatch(20, 15, 1).unwrap();
        assert_eq!(d3d11_ctx.stats().dispatch_calls, 1);

        let mut clock = MfPresentationClock::new();
        clock.start(0);
        clock.advance_100ns(333_333);
        assert_eq!(clock.time_ms(), 33);

        mf.shutdown().unwrap();
    }
}

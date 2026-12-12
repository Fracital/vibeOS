//! Direct3D 12 (`d3d12.dll`), HLSL/DXBC compiler (`d3dcompiler_47.dll`),
//! Windows Imaging Component (`windowscodecs.dll`), and WASAPI audio engine
//! (`mmdevapi.dll` + `audioses.dll`).
//!
//! Submodules:
//! - [`d3d12`]: `D3D12Device`, `D3D12CommandQueue`, `D3D12CommandAllocator`,
//!   `D3D12GraphicsCommandList`, `D3D12Fence`, `D3D12DescriptorHeap`,
//!   `DxbcContainer`, and `D3DCompiler` (HLSL/DXBC to WGSL transpiler).
//! - [`wic`]: `WicImagingFactory`, pixel format conversion, `WicBitmapScaler`,
//!   `WicBitmapClipper`, `WicBitmapFlipRotator`, and pure-Rust BMP, ICO, and
//!   PNG codecs with exact CRC32 and Adler-32.
//! - [`wasapi`]: `MMDeviceEnumerator`, `MMDevice`, `AudioClient`,
//!   `AudioRenderClient`, `SimpleAudioVolume`, and `AudioSessionMixer`.
//!
//! Zero external crate dependencies; compiles cleanly on both `x86_64` and
//! `wasm32-unknown-unknown`.

pub mod d3d12;
pub mod wasapi;
pub mod wic;

pub use d3d12::{
    D3D12Command, D3D12CommandAllocator, D3D12CommandListType, D3D12CommandQueue,
    D3D12ComputePipelineStateDesc, D3D12CpuDescriptorHandle, D3D12Descriptor,
    D3D12DescriptorHeap, D3D12DescriptorHeapFlags, D3D12DescriptorHeapType, D3D12Device,
    D3D12Error, D3D12Fence, D3D12Format, D3D12GpuDescriptorHandle, D3D12GraphicsCommandList,
    D3D12GraphicsPipelineStateDesc, D3D12HeapType, D3D12IndexBufferView, D3D12PipelineState,
    D3D12PrimitiveTopology, D3D12QueueStats, D3D12Rect, D3D12Resource, D3D12ResourceBarrier,
    D3D12ResourceDesc, D3D12ResourceDimension, D3D12ResourceStates, D3D12RootParameter,
    D3D12RootSignature, D3D12ShaderBytecode, D3D12VertexBufferView, D3D12Viewport, D3DCompiler,
    DXBC_MAGIC, DXGI_ERROR_INVALID_CALL, DxbcChunk, DxbcCompileResult, DxbcContainer,
    DxbcShaderStage, E_INVALIDARG, E_OUTOFMEMORY, S_OK, ShaderCBuffer, ShaderIoParam,
};
pub use wasapi::{
    AUDCLNT_BUFFERFLAGS_SILENT, AudioClient, AudioRenderClient, AudioSessionMixer, AudioShareMode,
    DEVICE_STATE_ACTIVE, DEVICE_STATE_DISABLED, DEVICE_STATE_NOTPRESENT, DEVICE_STATE_UNPLUGGED,
    DEVICE_STATEMASK_ALL, DeviceState, EDataFlow, ERole, MMDevice, MMDeviceEnumerator,
    SimpleAudioVolume, VIBEOS_VIRTUAL_AUDIO_OUTPUT, VIBEOS_VIRTUAL_MICROPHONE,
    WAVE_FORMAT_EXTENSIBLE, WAVE_FORMAT_IEEE_FLOAT, WAVE_FORMAT_PCM, WasapiError, WaveFormat,
};
pub use wic::{
    IcoEntry, IcoEntryEncoding, PNG_SIGNATURE, WicBitmap, WicBitmapClipper,
    WicBitmapFlipRotator, WicBitmapInterpolationMode, WicBitmapScaler,
    WicBitmapTransformOptions, WicError, WicFormatConverter, WicImagingFactory, WicPixelFormat,
    WicRect, adler32, crc32_ieee, decode_bmp, decode_ico, decode_png, encode_bmp, encode_ico,
    encode_png,
};

#[cfg(test)]
mod integration_tests {
    use super::*;

    #[test]
    fn end_to_end_d3d12_wic_and_wasapi_pipeline() {
        // 1. Compile HLSL vertex, pixel, and compute shaders to DXBC + WGSL,
        //    upload a WIC-decoded texture into a D3D12 buffer, and submit work.
        let factory = WicImagingFactory::new();
        let mut tex = factory.create_bitmap(8, 8, WicPixelFormat::Rgba32).unwrap();
        for y in 0..8 {
            for x in 0..8 {
                tex.set_pixel_rgba(x, y, [(x * 32) as u8, (y * 32) as u8, 200, 255])
                    .unwrap();
            }
        }
        let png_bytes = factory.encode_png(&tex).unwrap();
        let decoded_png = factory.decode_from_bytes(&png_bytes).unwrap();
        assert_eq!(decoded_png, tex);

        let scaled = factory
            .scale(&decoded_png, 4, 4, WicBitmapInterpolationMode::Bilinear)
            .unwrap();
        let flipped = factory
            .flip_rotate(&scaled, WicBitmapTransformOptions::FlipVertical)
            .unwrap();
        let bgra = factory
            .convert_format(&flipped, WicPixelFormat::Bgra32)
            .unwrap();
        let ico = factory
            .encode_ico(&[
                (&bgra, IcoEntryEncoding::Dib32),
                (&decoded_png, IcoEntryEncoding::Png),
            ])
            .unwrap();
        assert_eq!(factory.decode_ico(&ico).unwrap().len(), 2);

        let mut device = D3D12Device::new();
        let mut direct_q = device
            .create_command_queue(D3D12CommandListType::Direct)
            .unwrap();
        let mut copy_q = device
            .create_command_queue(D3D12CommandListType::Copy)
            .unwrap();
        let copy_alloc = device.create_command_allocator(D3D12CommandListType::Copy);
        let direct_alloc = device.create_command_allocator(D3D12CommandListType::Direct);

        let upload_id = device.create_committed_resource(
            D3D12HeapType::Upload,
            D3D12ResourceDesc::buffer(bgra.data.len() as u64),
            D3D12ResourceStates::GENERIC_READ,
        );
        let gpu_buf_id = device.create_committed_resource(
            D3D12HeapType::Default,
            D3D12ResourceDesc::buffer(bgra.data.len() as u64),
            D3D12ResourceStates::COPY_DEST,
        );
        device
            .resource_mut(upload_id)
            .unwrap()
            .write(0, &bgra.data)
            .unwrap();

        let mut copy_list = device
            .create_command_list(D3D12CommandListType::Copy, &copy_alloc, None)
            .unwrap();
        copy_list
            .copy_buffer_region(gpu_buf_id, 0, upload_id, 0, bgra.data.len() as u64)
            .unwrap();
        copy_list.close().unwrap();

        let mut copy_fence = device.create_fence(0);
        device.execute_on_queue(&mut copy_q, &[&copy_list]).unwrap();
        copy_q.signal(&mut copy_fence, 1).unwrap();
        direct_q.wait(&copy_fence, 1).unwrap();
        assert_eq!(
            device.resource(gpu_buf_id).unwrap().data,
            bgra.data
        );

        let vs = D3DCompiler::compile(
            "float4 main_vs(float3 p : POSITION) : SV_Position { return float4(p, 1.0); }",
            "main_vs",
            "vs_5_0",
        )
        .unwrap();
        let ps = D3DCompiler::compile(
            "float4 main_ps(float4 c : COLOR0) : SV_Target0 { return c; }",
            "main_ps",
            "ps_5_0",
        )
        .unwrap();
        let cs = D3DCompiler::compile(
            "[numthreads(4, 4, 1)] void main_cs(uint3 id : SV_DispatchThreadID) { uint x = id.x; }",
            "main_cs",
            "cs_5_0",
        )
        .unwrap();
        assert!(D3DCompiler::transpile_dxbc_to_wgsl(&vs.dxbc).unwrap().contains("@vertex"));
        assert!(D3DCompiler::transpile_dxbc_to_wgsl(&ps.dxbc).unwrap().contains("@fragment"));
        assert!(D3DCompiler::transpile_dxbc_to_wgsl(&cs.dxbc).unwrap().contains("@workgroup_size(4, 4, 1)"));

        let rs = device.create_root_signature(vec![D3D12RootParameter::DescriptorTable {
            heap_type: D3D12DescriptorHeapType::CbvSrvUav,
            base_shader_register: 0,
            num_descriptors: 1,
        }]);
        let pso = device
            .create_graphics_pipeline_state(D3D12GraphicsPipelineStateDesc {
                root_signature_id: rs,
                vs: D3D12ShaderBytecode {
                    dxbc: vs.dxbc,
                    wgsl: Some(vs.wgsl),
                },
                ps: Some(D3D12ShaderBytecode {
                    dxbc: ps.dxbc,
                    wgsl: Some(ps.wgsl),
                }),
                rtv_formats: vec![D3D12Format::B8G8R8A8Unorm],
                dsv_format: D3D12Format::D32Float,
            })
            .unwrap();

        let mut draw_list = device
            .create_command_list(D3D12CommandListType::Direct, &direct_alloc, Some(pso))
            .unwrap();
        draw_list.set_graphics_root_signature(rs).unwrap();
        draw_list
            .ia_set_primitive_topology(D3D12PrimitiveTopology::TriangleList)
            .unwrap();
        draw_list.draw_instanced(3, 1, 0, 0).unwrap();
        draw_list.close().unwrap();

        let mut frame_fence = device.create_fence(0);
        device
            .execute_on_queue(&mut direct_q, &[&draw_list])
            .unwrap();
        direct_q.signal(&mut frame_fence, 1).unwrap();
        frame_fence.wait(1).unwrap();
        assert_eq!(direct_q.stats.draw_calls, 1);

        // 2. Mix two concurrent WASAPI streams on the default virtual output.
        let enumerator = MMDeviceEnumerator::new();
        let output = enumerator
            .get_default_audio_endpoint(EDataFlow::Render, ERole::Multimedia)
            .unwrap();
        assert_eq!(output.friendly_name, VIBEOS_VIRTUAL_AUDIO_OUTPUT);

        let mut bgm = output.activate_audio_client();
        bgm.initialize(AudioShareMode::Shared, 200_000, bgm.get_mix_format())
            .unwrap();
        bgm.volume_mut().set_master_volume(0.5).unwrap();
        {
            let mut rc = bgm.render_client().unwrap();
            rc.get_buffer(8).unwrap().fill(0.6);
            rc.release_buffer(8, 0).unwrap();
        }
        bgm.start().unwrap();

        let mut sfx = output.activate_audio_client();
        sfx.initialize(AudioShareMode::Shared, 200_000, sfx.get_mix_format())
            .unwrap();
        {
            let mut rc = sfx.render_client().unwrap();
            rc.get_buffer(8).unwrap().fill(0.2);
            rc.release_buffer(8, 0).unwrap();
        }
        sfx.start().unwrap();

        let mut mixer = AudioSessionMixer::new();
        mixer.add_session("bgm", bgm);
        mixer.add_session("sfx", sfx);
        let pcm = mixer.mix_frames(8);
        assert_eq!(pcm.len(), 16);
        for s in pcm {
            assert!((s - 0.5).abs() < 1e-5);
        }
    }
}

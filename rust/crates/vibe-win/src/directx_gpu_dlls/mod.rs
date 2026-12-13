#![forbid(unsafe_code)]

//! DirectX, OpenGL, Input, and Graphics Runtime DLLs:
//! `d3d11.dll`, `d3d10_1.dll`, `d3d10core.dll`, `d3d10warp.dll`,
//! `d3dcompiler_47.dll`, `dxcore.dll`, `dxva2.dll`, `dcomp.dll`,
//! `dinput.dll`, `dinput8.dll`, `xinput1_4.dll`, `xinput9_1_0.dll`,
//! `ddraw.dll`, `opengl32.dll`, `glu32.dll`, and `d3dx9_43.dll`.

pub mod d3d11_warp_dxbc;
pub mod ddraw_gl_input;

pub use d3d11_warp_dxbc::{
    BufferHandle, ConstantBufferDesc, D3D11Buffer, D3D11BufferDesc, D3D11Device, D3D11Error,
    D3D11PrimitiveTopology, D3D11RenderTargetView, D3D11ShaderReflection, D3D11Texture2D,
    D3D11Texture2DDesc, D3D11Viewport, D3DCompilerDxbc, D3DDriverType, D3DFeatureLevel,
    D3DXMatrix, D3DXVector3, D3dxMath, DXBC_MAGIC, DxCoreAdapter, DxCoreAdapterFactory,
    DxbcChunk, DxbcContainer, DxbcError, DxgiFormat, Dxva2Codec, Dxva2Decoder,
    Dxva2DeviceManager, FOURCC_ISGN, FOURCC_OSGN, FOURCC_RDEF, FOURCC_SHDR, FOURCC_SHEX,
    RenderTargetViewHandle, ShaderProgramType, SignatureParameterDesc, Texture2DHandle,
    WarpVertex, d3d11_bind_flags,
};
pub use ddraw_gl_input::{
    DCompDevice, DCompTarget, DCompVisual, DDrawError, DDrawOpenGl, DDrawRect, DDrawSurfaceDesc,
    DiJoyState2, DiMouseState2, DirectDraw7, DirectDrawSurface7, DirectInput8, DirectXInput,
    ERROR_DEVICE_NOT_CONNECTED, ERROR_SUCCESS, GL_COLOR_BUFFER_BIT, GL_DEPTH_BUFFER_BIT,
    GL_INVALID_ENUM, GL_INVALID_VALUE, GL_NO_ERROR, GL_STACK_OVERFLOW, GL_STACK_UNDERFLOW,
    GlMat4, GlMatrixMode, SurfaceHandle, WglContext, XInputCapabilities, XInputGamepad,
    XInputState, XInputVibration, XUSER_MAX_COUNT, gl_mat4_identity, gl_mat4_mul, xinput_buttons,
};

/// All 16 DirectX, OpenGL, Input, and Graphics Runtime DLLs implemented by this module.
pub const DIRECTX_GPU_DLL_NAMES: [&str; 16] = [
    "d3d11.dll",
    "d3d10_1.dll",
    "d3d10core.dll",
    "d3d10warp.dll",
    "d3dcompiler_47.dll",
    "dxcore.dll",
    "dxva2.dll",
    "dcomp.dll",
    "dinput.dll",
    "dinput8.dll",
    "xinput1_4.dll",
    "xinput9_1_0.dll",
    "ddraw.dll",
    "opengl32.dll",
    "glu32.dll",
    "d3dx9_43.dll",
];

/// Unified host combining all 16 DirectX, OpenGL, Input, and Graphics runtimes.
#[derive(Debug, Clone)]
pub struct DirectXGpuSuite {
    pub d3d11: D3D11Device,
    pub dxcore: DxCoreAdapterFactory,
    pub dxva2: Dxva2DeviceManager,
    pub compiler: D3DCompilerDxbc,
    pub ddraw_gl: DDrawOpenGl,
    pub input: DirectXInput,
}

impl Default for DirectXGpuSuite {
    fn default() -> Self {
        Self::new()
    }
}

impl DirectXGpuSuite {
    pub fn new() -> Self {
        let d3d11 = D3D11Device::d3d11_create_device(
            D3DDriverType::Warp,
            0,
            &[D3DFeatureLevel::Level11_0, D3DFeatureLevel::Level10_1],
        )
        .expect("default WARP D3D11 device creation");
        Self {
            d3d11,
            dxcore: DxCoreAdapterFactory::dxcore_create_adapter_factory(),
            dxva2: Dxva2DeviceManager::dxva2_create_direct3d_device_manager9(1),
            compiler: D3DCompilerDxbc::new(),
            ddraw_gl: DDrawOpenGl::new(),
            input: DirectXInput::new(),
        }
    }

    pub fn supported_dlls(&self) -> &'static [&'static str; 16] {
        &DIRECTX_GPU_DLL_NAMES
    }

    pub fn handles_dll(&self, name: &str) -> bool {
        let lower = name.to_ascii_lowercase();
        DIRECTX_GPU_DLL_NAMES.iter().any(|&d| d == lower)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approx_eq(a: f32, b: f32, eps: f32) -> bool {
        (a - b).abs() <= eps
    }

    #[test]
    fn test_d3d11_warp_triangle_rasterization() {
        let mut dev = D3D11Device::d3d11_create_device(
            D3DDriverType::Warp,
            0,
            &[D3DFeatureLevel::Level11_1, D3DFeatureLevel::Level11_0],
        )
        .expect("D3D11CreateDevice WARP");
        assert_eq!(dev.driver_type(), D3DDriverType::Warp);
        assert_eq!(dev.feature_level(), D3DFeatureLevel::Level11_1);

        let rt_tex = dev
            .create_texture_2d(
                D3D11Texture2DDesc {
                    width: 64,
                    height: 64,
                    mip_levels: 1,
                    array_size: 1,
                    format: DxgiFormat::R8G8B8A8Unorm,
                    bind_flags: d3d11_bind_flags::RENDER_TARGET,
                },
                None,
            )
            .expect("CreateTexture2D");
        let rtv = dev
            .create_render_target_view(rt_tex)
            .expect("CreateRenderTargetView");
        dev.om_set_render_targets(&[rtv]).expect("OMSetRenderTargets");
        dev.clear_render_target_view(rtv, [0.0, 0.0, 0.2, 1.0])
            .expect("ClearRenderTargetView");
        dev.rs_set_viewports(&[D3D11Viewport::new(64.0, 64.0)]);
        dev.ia_set_primitive_topology(D3D11PrimitiveTopology::TriangleList);

        let verts = [
            WarpVertex::new(0.0, 0.8, 0.0, [1.0, 0.0, 0.0, 1.0]),
            WarpVertex::new(0.8, -0.8, 0.0, [0.0, 1.0, 0.0, 1.0]),
            WarpVertex::new(-0.8, -0.8, 0.0, [0.0, 0.0, 1.0, 1.0]),
        ];
        let vb = dev.create_vertex_buffer(&verts).expect("CreateBuffer VB");
        dev.ia_set_vertex_buffers(0, &[vb], &[WarpVertex::STRIDE], &[0])
            .expect("IASetVertexBuffers");

        let written = dev.draw(3, 0).expect("Draw");
        assert!(written > 500, "expected rasterized triangle pixels, got {written}");
        assert_eq!(dev.draw_call_count(), 1);

        // Corner outside triangle keeps clear color (0, 0, 51, 255).
        assert_eq!(dev.sample_pixel(rt_tex, 1, 1), Some([0, 0, 51, 255]));

        // Center inside triangle has interpolated RGB components > 0.
        let center = dev.sample_pixel(rt_tex, 32, 36).expect("center pixel");
        assert!(center[0] > 40 && center[1] > 40 && center[2] > 40);
        assert_eq!(center[3], 255);
    }

    #[test]
    fn test_d3d11_draw_indexed_and_d3d10_1_compat() {
        let mut dev = D3D11Device::d3d10_create_device1(
            D3DDriverType::Warp,
            0,
            D3DFeatureLevel::Level10_1,
        )
        .expect("D3D10CreateDevice1");
        assert_eq!(dev.feature_level(), D3DFeatureLevel::Level10_1);

        let rt = dev
            .create_texture_2d(
                D3D11Texture2DDesc {
                    width: 32,
                    height: 32,
                    mip_levels: 1,
                    array_size: 1,
                    format: DxgiFormat::R8G8B8A8Unorm,
                    bind_flags: d3d11_bind_flags::RENDER_TARGET,
                },
                None,
            )
            .expect("RT");
        let rtv = dev.create_render_target_view(rt).expect("RTV");
        dev.om_set_render_targets(&[rtv]).unwrap();
        dev.clear_render_target_view(rtv, [0.0, 0.0, 0.0, 1.0]).unwrap();
        dev.rs_set_viewports(&[D3D11Viewport::new(32.0, 32.0)]);

        // Full-screen green quad via 4 vertices and 6 u16 indices.
        let verts = [
            WarpVertex::new(-1.0, 1.0, 0.0, [0.0, 1.0, 0.0, 1.0]),
            WarpVertex::new(1.0, 1.0, 0.0, [0.0, 1.0, 0.0, 1.0]),
            WarpVertex::new(1.0, -1.0, 0.0, [0.0, 1.0, 0.0, 1.0]),
            WarpVertex::new(-1.0, -1.0, 0.0, [0.0, 1.0, 0.0, 1.0]),
        ];
        let vb = dev.create_vertex_buffer(&verts).unwrap();
        let ib = dev.create_index_buffer_u16(&[0, 1, 2, 0, 2, 3]).unwrap();
        dev.ia_set_vertex_buffers(0, &[vb], &[WarpVertex::STRIDE], &[0])
            .unwrap();
        dev.ia_set_index_buffer(ib, DxgiFormat::R16Uint, 0).unwrap();

        let written = dev.draw_indexed(6, 0, 0).expect("DrawIndexed");
        assert!(written >= 32 * 32);
        assert_eq!(dev.sample_pixel(rt, 16, 16), Some([0, 255, 0, 255]));
    }

    #[test]
    fn test_dxcore_and_dxva2_runtime() {
        let factory = DxCoreAdapterFactory::dxcore_create_adapter_factory();
        let all = factory.create_adapter_list(false);
        assert_eq!(all.len(), 1);
        assert!(!all[0].is_hardware);
        assert!(factory.get_adapter_by_luid(all[0].luid).is_some());

        let mut dxva = Dxva2DeviceManager::dxva2_create_direct3d_device_manager9(42);
        assert_eq!(dxva.reset_token(), 42);
        let dec = dxva
            .create_video_decoder(Dxva2Codec::H264VldNoFgt, 1920, 1080)
            .expect("create H264 decoder");
        dxva.begin_frame(dec, 7).expect("begin_frame");
        let decoded = dxva.end_frame(dec).expect("end_frame");
        assert_eq!(decoded, 1);
        assert_eq!(dxva.decoder(dec).unwrap().codec, Dxva2Codec::H264VldNoFgt);
    }

    #[test]
    fn test_dxbc_container_roundtrip_and_d3dcompile_reflect() {
        let compiler = D3DCompilerDxbc::new();
        let hlsl = r#"
            cbuffer CameraCB : register(b0) {
                float4x4 mvp;
            };
            struct VSIn {
                float3 pos : POSITION;
                float4 col : COLOR;
                float2 uv  : TEXCOORD;
            };
            float4 main(VSIn i) : SV_Position {
                float4 p = float4(i.pos, 1.0);
                return p;
            }
        "#;

        let blob = compiler
            .d3d_compile(hlsl, "main", "vs_5_0")
            .expect("D3DCompile vs_5_0");
        assert_eq!(&blob[0..4], &DXBC_MAGIC);

        let parsed = DxbcContainer::parse(&blob).expect("DXBC parse");
        assert!(parsed.find_chunk(FOURCC_RDEF).is_some());
        assert!(parsed.find_chunk(FOURCC_ISGN).is_some());
        assert!(parsed.find_chunk(FOURCC_OSGN).is_some());
        assert!(parsed.find_chunk(FOURCC_SHEX).is_some());

        let refl = compiler.d3d_reflect(&blob).expect("D3DReflect");
        assert_eq!(refl.program_type, ShaderProgramType::Vertex);
        assert_eq!(refl.major_version, 5);
        assert_eq!(refl.minor_version, 0);
        assert!(refl.instruction_count >= 2);
        assert_eq!(refl.constant_buffers.len(), 1);
        assert_eq!(refl.constant_buffers[0].name, "CameraCB");
        assert!(refl.input_parameters.iter().any(|p| p.semantic_name == "POSITION"));
        assert!(refl.output_parameters.iter().any(|p| p.semantic_name == "SV_POSITION"));

        // Corrupting a payload byte must trigger a digest mismatch.
        let mut corrupted = blob.clone();
        let last = corrupted.len() - 1;
        corrupted[last] ^= 0xFF;
        assert_eq!(DxbcContainer::parse(&corrupted), Err(DxbcError::DigestMismatch));

        // SM 4.0 uses SHDR chunk.
        let ps4 = compiler
            .d3d_compile("float4 ps() : SV_Target { return float4(1,0,0,1); }", "ps", "ps_4_0")
            .expect("D3DCompile ps_4_0");
        let ps4_parsed = DxbcContainer::parse(&ps4).unwrap();
        assert!(ps4_parsed.find_chunk(FOURCC_SHDR).is_some());
    }

    #[test]
    fn test_d3dx9_math_matrices_and_vectors() {
        let id = D3dxMath::d3dx_matrix_identity();
        let t = D3dxMath::d3dx_matrix_translation(2.0, 3.0, 4.0);
        let s = D3dxMath::d3dx_matrix_scaling(2.0, 2.0, 2.0);
        let st = D3dxMath::d3dx_matrix_multiply(&s, &t);
        let st_id = D3dxMath::d3dx_matrix_multiply(&st, &id);
        assert_eq!(st, st_id);

        let p = D3dxMath::d3dx_vec3_transform_coord(D3DXVector3::new(1.0, 1.0, 1.0), &st);
        assert!(approx_eq(p.x, 4.0, 1e-5));
        assert!(approx_eq(p.y, 5.0, 1e-5));
        assert!(approx_eq(p.z, 6.0, 1e-5));

        let rot = D3dxMath::d3dx_matrix_rotation_y(std::f32::consts::FRAC_PI_2);
        let rx = D3dxMath::d3dx_vec3_transform_coord(D3DXVector3::new(1.0, 0.0, 0.0), &rot);
        assert!(approx_eq(rx.x, 0.0, 1e-5));
        assert!(approx_eq(rx.z, -1.0, 1e-5));

        let proj = D3dxMath::d3dx_matrix_perspective_fov_lh(
            std::f32::consts::FRAC_PI_2,
            16.0 / 9.0,
            0.1,
            100.0,
        );
        assert!(approx_eq(proj.m[1][1], 1.0, 1e-5));
        assert!(approx_eq(proj.m[2][3], 1.0, 1e-5));

        let view = D3dxMath::d3dx_matrix_look_at_lh(
            D3DXVector3::new(0.0, 0.0, -5.0),
            D3DXVector3::new(0.0, 0.0, 0.0),
            D3DXVector3::new(0.0, 1.0, 0.0),
        );
        let origin_in_view =
            D3dxMath::d3dx_vec3_transform_coord(D3DXVector3::new(0.0, 0.0, 0.0), &view);
        assert!(approx_eq(origin_in_view.z, 5.0, 1e-5));

        let n = D3dxMath::d3dx_vec3_normalize(D3DXVector3::new(3.0, 4.0, 0.0));
        assert!(approx_eq(n.x, 0.6, 1e-5));
        assert!(approx_eq(n.y, 0.8, 1e-5));
        let cross = D3dxMath::d3dx_vec3_cross(
            D3DXVector3::new(1.0, 0.0, 0.0),
            D3DXVector3::new(0.0, 1.0, 0.0),
        );
        assert_eq!(cross, D3DXVector3::new(0.0, 0.0, 1.0));
        assert!(approx_eq(
            D3dxMath::d3dx_vec3_dot(D3DXVector3::new(1.0, 2.0, 3.0), D3DXVector3::new(4.0, 5.0, 6.0)),
            32.0,
            1e-5,
        ));
    }

    #[test]
    fn test_ddraw_surface_lock_blt_and_flip() {
        let mut ddraw = DirectDraw7::direct_draw_create_ex();
        ddraw.set_cooperative_level(0x1234, 0x0008);
        ddraw.set_display_mode(64, 64, 32);

        let primary = ddraw
            .create_surface(DDrawSurfaceDesc {
                width: 32,
                height: 32,
                bpp: 32,
                has_back_buffer: true,
            })
            .expect("primary surface");
        let sprite = ddraw
            .create_surface(DDrawSurfaceDesc {
                width: 8,
                height: 8,
                bpp: 32,
                has_back_buffer: false,
            })
            .expect("sprite surface");

        // Lock/Unlock write on sprite, then Blt to primary.
        {
            let s = ddraw.surface_mut(sprite).unwrap();
            let buf = s.lock().expect("Lock");
            for px in buf.chunks_exact_mut(4) {
                px.copy_from_slice(&0xFF11_2233u32.to_le_bytes());
            }
            assert_eq!(s.lock(), Err(DDrawError::SurfaceBusy));
            s.unlock().expect("Unlock");
        }

        ddraw
            .surface_mut(primary)
            .unwrap()
            .blt_color_fill(None, 0xFF00_0000)
            .expect("color fill");
        ddraw
            .blt_surfaces(
                primary,
                Some(DDrawRect::new(4, 4, 12, 12)),
                sprite,
                Some(DDrawRect::new(0, 0, 8, 8)),
            )
            .expect("Blt");

        assert_eq!(
            ddraw.surface(primary).unwrap().read_pixel_u32(6, 6),
            Some(0xFF11_2233)
        );
        assert_eq!(
            ddraw.surface(primary).unwrap().read_pixel_u32(0, 0),
            Some(0xFF00_0000)
        );

        // Write sentinel to back buffer and Flip.
        let p = ddraw.surface_mut(primary).unwrap();
        p.back_buffer_mut().unwrap()[0..4].copy_from_slice(&0xAABB_CCDDu32.to_le_bytes());
        assert_eq!(p.flip().expect("Flip"), 1);
        assert_eq!(p.read_pixel_u32(0, 0), Some(0xAABB_CCDD));
    }

    #[test]
    fn test_opengl_wgl_matrix_stack_ortho_perspective_and_clear() {
        let mut host = DDrawOpenGl::new();
        let ctx_id = host.wgl_create_context(0xABCD, 16, 16);
        assert!(host.wgl_make_current(0xABCD, Some(ctx_id)));

        let ctx = host.gl_context_mut(ctx_id).unwrap();
        assert!(ctx.is_current);
        ctx.gl_viewport(0, 0, 16, 16);
        assert_eq!(ctx.viewport(), (0, 0, 16, 16));

        ctx.gl_matrix_mode(GlMatrixMode::Projection);
        ctx.gl_load_identity();
        ctx.gl_ortho(0.0, 16.0, 16.0, 0.0, -1.0, 1.0);
        let ortho = ctx.current_matrix();
        assert!(approx_eq(ortho[0], 0.125, 1e-5));
        assert!(approx_eq(ortho[5], -0.125, 1e-5));

        ctx.gl_push_matrix();
        ctx.gl_load_identity();
        ctx.glu_perspective(90.0, 1.0, 0.1, 100.0);
        let persp = ctx.current_matrix();
        assert!(approx_eq(persp[0], 1.0, 1e-5));
        assert!(approx_eq(persp[11], -1.0, 1e-5));
        ctx.gl_pop_matrix();
        assert_eq!(ctx.current_matrix(), ortho);

        ctx.gl_clear_color(0.25, 0.5, 0.75, 1.0);
        ctx.gl_clear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
        assert_eq!(ctx.sample_color_pixel(8, 8), Some([64, 128, 191, 255]));
        assert_eq!(ctx.wgl_swap_buffers(), 1);
        assert_eq!(ctx.gl_get_error(), GL_NO_ERROR);
    }

    #[test]
    fn test_dcomp_visual_tree_and_commit() {
        let mut dcomp = DCompDevice::dcomposition_create_device();
        let target = dcomp.create_target_for_hwnd(0x5555, true);
        let root = dcomp.create_visual();
        let child = dcomp.create_visual();

        assert!(dcomp.target_set_root(target, root));
        assert!(dcomp.visual_set_offset(child, 12.5, 24.0));
        assert!(dcomp.visual_set_content(child, 99));
        assert!(dcomp.visual_add_child(root, child));
        assert_eq!(dcomp.commit(), 1);

        let v = dcomp.visual(child).unwrap();
        assert_eq!(v.surface_id, Some(99));
        assert_eq!(dcomp.target(target).unwrap().root_visual, Some(root));
    }

    #[test]
    fn test_directinput_keyboard_mouse_joystick() {
        let mut input = DirectXInput::new();
        assert!(input.dinput.get_keyboard_state().is_err());

        input.dinput.acquire_keyboard();
        input.dinput.set_key_down(0x1E, true); // DIK_A
        let kb = input.dinput.get_keyboard_state().expect("keyboard state");
        assert_eq!(kb[0x1E], 0x80);
        assert_eq!(kb[0x1F], 0x00);

        input.dinput.acquire_mouse();
        input.dinput.set_mouse_delta(14, -7, 120);
        input.dinput.set_mouse_button(0, true);
        let mouse = input.dinput.get_mouse_state().expect("mouse state");
        assert_eq!(mouse.l_x, 14);
        assert_eq!(mouse.l_y, -7);
        assert_eq!(mouse.l_z, 120);
        assert_eq!(mouse.rgb_buttons[0], 0x80);

        input.dinput.acquire_joystick();
        input.dinput.set_joystick_axes(1000, -500, 250);
        input.dinput.set_joystick_button(3, true);
        let joy = input.dinput.get_joystick_state().expect("joystick state");
        assert_eq!((joy.l_x, joy.l_y, joy.l_z), (1000, -500, 250));
        assert_eq!(joy.rgb_buttons[3], 0x80);
    }

    #[test]
    fn test_xinput_4_controllers_state_vibration_and_capabilities() {
        let mut input = DirectXInput::new();
        assert_eq!(input.xinput_get_state(0), Err(ERROR_DEVICE_NOT_CONNECTED));

        assert!(input.connect_xinput_controller(0));
        assert!(input.connect_xinput_controller(3));

        let gp = XInputGamepad {
            buttons: xinput_buttons::A | xinput_buttons::START,
            left_trigger: 128,
            right_trigger: 255,
            thumb_lx: 16000,
            thumb_ly: -8000,
            thumb_rx: 0,
            thumb_ry: 0,
        };
        assert!(input.update_xinput_gamepad(0, gp));
        let st = input.xinput_get_state(0).expect("XInputGetState slot 0");
        assert_eq!(st.packet_number, 1);
        assert_eq!(st.gamepad, gp);

        let vib = XInputVibration {
            left_motor_speed: 32000,
            right_motor_speed: 65535,
        };
        assert_eq!(input.xinput_set_state(0, vib), Ok(ERROR_SUCCESS));
        assert_eq!(input.xinput_vibration(0), Some(vib));

        let caps = input
            .xinput_get_capabilities(3, 0)
            .expect("XInputGetCapabilities slot 3");
        assert_eq!(caps.dev_type, 0x01);
        assert_eq!(caps.sub_type, 0x01);

        // Slot 1 remains disconnected, slot 4 is out of bounds.
        assert_eq!(input.xinput_get_state(1), Err(ERROR_DEVICE_NOT_CONNECTED));
        assert_eq!(input.xinput_get_state(4), Err(ERROR_DEVICE_NOT_CONNECTED));
    }

    #[test]
    fn test_directx_gpu_suite_registers_all_16_dlls() {
        let suite = DirectXGpuSuite::new();
        assert_eq!(suite.supported_dlls().len(), 16);
        for dll in [
            "d3d11.dll",
            "d3d10_1.dll",
            "d3d10core.dll",
            "d3d10warp.dll",
            "d3dcompiler_47.dll",
            "dxcore.dll",
            "dxva2.dll",
            "dcomp.dll",
            "dinput.dll",
            "dinput8.dll",
            "xinput1_4.dll",
            "xinput9_1_0.dll",
            "ddraw.dll",
            "opengl32.dll",
            "glu32.dll",
            "d3dx9_43.dll",
        ] {
            assert!(suite.handles_dll(dll), "missing DLL {dll}");
        }
    }
}

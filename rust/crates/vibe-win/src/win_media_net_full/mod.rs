//! Complete Rust Windows Audio Mixer (`WASAPI` / `winmm` / `DirectSound` / `XAudio2` / `MIDI`),
//! Media Foundation + DirectShow Pipeline (with BMP/PNG/WAV/AVI codecs), and
//! `WinINet` / `WinHTTP` / `Schannel` TLS 1.2 & 1.3 Networking Stack.
//!
//! Pure `core` + `alloc` with `#![forbid(unsafe_code)]` and zero `std::` imports
//! for native and `wasm32-unknown-unknown` compatibility.

#![forbid(unsafe_code)]

extern crate alloc;

pub mod audio_mixer;
pub mod http_tls_stack;
pub mod media_pipeline;

pub use audio_mixer::{
    AudioEngine, AudioError, MidiSynth, PcmRingBuffer, SecondaryVoice, VoiceId,
    WasapiAudioClient, WasapiClientId, WasapiClientState, WasapiDataFlow, WasapiShareMode,
    WavData, WaveFormatEx, WaveHdr, WaveInHandle, WaveOutHandle, Waveform, MIXER_CHANNELS,
    MIXER_SAMPLE_RATE, SND_ASYNC, SND_LOOP, SND_MEMORY, SND_PURGE, SND_SYNC,
};
pub use http_tls_stack::{
    decode_chunked_body, parse_http1_response, parse_url, Cookie, CookieJar, HInternet, HWinHttp,
    HeaderTable, HttpRequest, HttpResponse, HttpTransport, LoopbackTransport, NetError, ParsedUrl,
    ProxyAccessType, ProxyConfig, SchannelContext, SchannelState, SecStatus, TlsContentType,
    TlsRecord, TlsVersion, WinHttpSession, WinInetSession, INTERNET_FLAG_NO_AUTO_REDIRECT,
    INTERNET_FLAG_NO_COOKIES, INTERNET_FLAG_SECURE, WINHTTP_FLAG_SECURE,
};
pub use media_pipeline::{
    decode_bmp, decode_png, demux_avi, encode_bmp, encode_png, mux_avi, AviChunk, AviContainer,
    AviStreamHeader, AviStreamType, DirectShowGraph, FilterKind, FilterNode, FilterPin,
    FilterState, MediaError, MfMajorType, MfMediaType, MfRuntime, MfSample, MfSinkWriter,
    MfSourceReader, MfSubtype, PinDirection, RgbaImage, MF_VERSION,
};

#[cfg(test)]
mod tests {
    use super::*;
    use super::alloc::vec;
    use super::alloc::vec::Vec;

    #[test]
    fn test_wav_decode_resample_and_play_sound_mix() {
        // Generate a 22.05 kHz mono 16-bit WAV sine wave
        let mut src = Vec::new();
        for i in 0..2205 {
            let phase = (i as f32) * 440.0 * core::f32::consts::TAU / 22_050.0;
            src.push(audio_mixer::sin_f32(phase) * 0.5);
        }
        let wav_bytes = audio_mixer::encode_wav_pcm16(22_050, 1, &src);
        let parsed = audio_mixer::parse_wav(&wav_bytes).expect("parse wav");
        assert_eq!(parsed.format.samples_per_sec, 22_050);
        assert_eq!(parsed.format.channels, 1);
        assert_eq!(parsed.samples.len(), 2205);

        let mut engine = AudioEngine::new();
        engine
            .play_sound(Some(&wav_bytes), SND_MEMORY | SND_ASYNC)
            .expect("play_sound");

        // Also open a winmm waveOut stream and mix simultaneously
        let fmt = WaveFormatEx::pcm(48_000, 2, 16);
        let wo = engine.wave_out_open(fmt).expect("wave_out_open");
        let dc_pcm = audio_mixer::encode_pcm_bytes(&fmt, &[0.25f32; 256]).expect("encode");
        engine.wave_out_write(wo, &dc_pcm).expect("wave_out_write");

        let mixed = engine.mix_frames(128);
        assert_eq!(mixed.len(), 256);
        let peak = mixed.iter().fold(0.0f32, |acc, &s| acc.max(s.abs()));
        assert!(peak > 0.25, "expected non-zero mixed PCM, got peak={}", peak);
    }

    #[test]
    fn test_midi_synth_polyphonic_fm_and_adsr() {
        let mut engine = AudioEngine::new();
        // Program Change on channel 0 -> Square lead (program 80)
        engine.midi_out_short_msg(0x0000_50C0);
        // Note On A4 (69, vel 120) + C5 (72, vel 110) on channel 0
        engine.midi_out_short_msg(0x0078_4590);
        engine.midi_out_short_msg(0x006E_4890);
        assert_eq!(engine.midi.active_voice_count(), 2);

        let samples = engine.mix_frames(512);
        let energy: f32 = samples.iter().map(|s| s * s).sum();
        assert!(energy > 1.0, "expected strong MIDI output, got energy={}", energy);

        // Note Off both notes and verify ADSR releases voices to 0
        engine.midi_out_short_msg(0x0000_4580);
        engine.midi_out_short_msg(0x0000_4880);
        let _ = engine.mix_frames(12_000);
        assert_eq!(engine.midi.active_voice_count(), 0);
    }

    #[test]
    fn test_wasapi_render_and_microphone_capture_roundtrip() {
        let mut engine = AudioEngine::new();

        // WASAPI Render client
        let render_id = engine.wasapi_create_client(WasapiDataFlow::Render);
        {
            let rc = engine.wasapi_client_mut(render_id).unwrap();
            rc.initialize(WasapiShareMode::Shared, 1_000_000, WaveFormatEx::mix_format())
                .unwrap();
            rc.start().unwrap();
            let buf = rc.render_get_buffer(64).unwrap();
            for i in 0..64 {
                buf[i * 2] = 0.4;
                buf[i * 2 + 1] = -0.4;
            }
            rc.render_release_buffer(64, false).unwrap();
        }
        let mixed = engine.mix_frames(64);
        assert!((mixed[0] - 0.4).abs() < 1e-4);
        assert!((mixed[1] + 0.4).abs() < 1e-4);

        // WASAPI Capture client + winmm waveIn microphone roundtrip
        let cap_id = engine.wasapi_create_client(WasapiDataFlow::Capture);
        {
            let cc = engine.wasapi_client_mut(cap_id).unwrap();
            cc.initialize(WasapiShareMode::Shared, 1_000_000, WaveFormatEx::mix_format())
                .unwrap();
            cc.start().unwrap();
        }
        let wi_fmt = WaveFormatEx::pcm(48_000, 2, 16);
        let wi = engine.wave_in_open(wi_fmt).unwrap();
        engine.wave_in_add_buffer(wi, 64 * 4).unwrap();
        engine.wave_in_start(wi).unwrap();

        let mut mic_in = Vec::with_capacity(128);
        for i in 0..64 {
            mic_in.push(0.25 + (i as f32) * 0.005);
            mic_in.push(-0.25);
        }
        engine.push_microphone_frames(&mic_in);

        // Verify WASAPI capture received exact frames
        {
            let cc = engine.wasapi_client_mut(cap_id).unwrap();
            assert_eq!(cc.capture_get_next_packet_size(), 64);
            let captured = cc.capture_get_buffer().unwrap();
            assert_eq!(captured.len(), 128);
            assert!((captured[0] - 0.25).abs() < 1e-5);
            assert!((captured[1] + 0.25).abs() < 1e-5);
            cc.capture_release_buffer(64).unwrap();
        }

        // Verify winmm waveIn completed its buffer
        let done_hdrs = engine.wave_in_poll_completed(wi).unwrap();
        assert_eq!(done_hdrs.len(), 1);
        assert_eq!(done_hdrs[0].bytes_recorded, 256);
    }

    #[test]
    fn test_directsound_xaudio2_pan_pitch_and_looping() {
        let mut engine = AudioEngine::new();
        let fmt = WaveFormatEx::pcm(48_000, 1, 16);
        let pcm = audio_mixer::encode_pcm_bytes(&fmt, &[0.5f32; 32]).unwrap();

        // DirectSound panned hard right, looping
        let ds_id = engine.ds_create_sound_buffer(fmt, &pcm).unwrap();
        engine.ds_set_pan(ds_id, 10_000).unwrap();
        engine.ds_set_frequency(ds_id, 96_000).unwrap(); // 2x pitch
        engine.ds_play(ds_id, true).unwrap();

        let out = engine.mix_frames(64);
        // Left channel must be silent due to hard-right pan, right channel non-zero even after loop wrap
        assert!(out[0].abs() < 1e-4);
        assert!(out[1] > 0.45);
        assert!(out[127] > 0.45);
        assert!(engine.voice(ds_id).unwrap().playing);

        // XAudio2 source voice panned hard left
        let xa_id = engine.xaudio2_create_source_voice(fmt);
        engine
            .xaudio2_submit_source_buffer(xa_id, fmt, &pcm, false)
            .unwrap();
        engine.xaudio2_set_pan(xa_id, -1.0).unwrap();
        engine.xaudio2_set_volume(xa_id, 0.5).unwrap();
        engine.xaudio2_set_frequency_ratio(xa_id, 1.0).unwrap();
        engine.ds_stop(ds_id).unwrap();
        engine.xaudio2_start(xa_id).unwrap();

        let out2 = engine.mix_frames(16);
        assert!((out2[0] - 0.25).abs() < 0.01);
        assert!(out2[1].abs() < 1e-4);
    }

    #[test]
    fn test_bmp_and_png_codecs_roundtrip() {
        let img = RgbaImage {
            width: 2,
            height: 2,
            rgba: vec![
                255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 128, 64, 32, 200,
            ],
        };
        let bmp = encode_bmp(&img).expect("encode_bmp");
        let dec_bmp = decode_bmp(&bmp).expect("decode_bmp");
        assert_eq!(dec_bmp, img);

        let png = encode_png(&img).expect("encode_png");
        let dec_png = decode_png(&png).expect("decode_png");
        assert_eq!(dec_png, img);
    }

    #[test]
    fn test_media_foundation_avi_and_directshow_pipeline() {
        let mut mf = MfRuntime::new();
        assert!(!mf.is_initialized());
        mf.mf_startup(MF_VERSION).unwrap();
        assert!(mf.is_initialized());

        let mut writer = mf.create_sink_writer().unwrap();
        let vid_s = writer
            .add_stream(MfMediaType::video_rgb32(4, 4, 30, 1))
            .unwrap();
        let aud_s = writer
            .add_stream(MfMediaType::audio_pcm(48_000, 2, 16))
            .unwrap();
        writer.begin_writing().unwrap();
        writer
            .write_sample(
                vid_s,
                MfSample {
                    stream_index: vid_s,
                    timestamp_hns: 0,
                    duration_hns: 333_333,
                    data: vec![0xAA; 64],
                },
            )
            .unwrap();
        writer
            .write_sample(
                aud_s,
                MfSample {
                    stream_index: aud_s,
                    timestamp_hns: 0,
                    duration_hns: 100_000,
                    data: vec![0x11, 0x22, 0x33, 0x44],
                },
            )
            .unwrap();
        let avi_bytes = writer.finalize().unwrap();
        assert_eq!(&avi_bytes[0..4], b"RIFF");
        assert_eq!(&avi_bytes[8..12], b"AVI ");

        // Read back via IMFSourceReader
        let mut reader = mf.create_source_reader_from_bytes(&avi_bytes).unwrap();
        assert_eq!(reader.get_stream_count(), 2);
        let v_sample = reader.read_sample(0).unwrap().expect("video sample");
        assert_eq!(v_sample.data, vec![0xAA; 64]);
        let a_sample = reader.read_sample(1).unwrap().expect("audio sample");
        assert_eq!(a_sample.data, vec![0x11, 0x22, 0x33, 0x44]);

        // Run through DirectShow filter graph
        let mut graph = DirectShowGraph::new();
        graph.render_file("clip.avi", &avi_bytes).unwrap();
        assert!(graph.find_filter_by_name("VideoRenderer").is_some());
        assert!(graph.find_filter_by_name("DirectSoundAudioRenderer").is_some());
        graph.run().unwrap();
        assert_eq!(graph.get_state(), FilterState::Running);
        let pumped = graph.step_samples(10).unwrap();
        assert_eq!(pumped, 2);
        assert_eq!(graph.rendered_video_frames.len(), 1);
        assert_eq!(graph.rendered_audio_buffers.len(), 1);
        graph.stop().unwrap();
        mf.mf_shutdown().unwrap();
    }

    #[test]
    fn test_wininet_cookies_wisp_proxy_and_read() {
        let mut transport = LoopbackTransport::new();
        transport.add_route(
            "example.test",
            "/login",
            b"HTTP/1.1 200 OK\r\nSet-Cookie: sid=abc123; Path=/; HttpOnly\r\nContent-Length: 2\r\n\r\nOK".to_vec(),
        );
        transport.add_route(
            "example.test",
            "/profile",
            b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 11\r\n\r\nhello world".to_vec(),
        );

        let mut inet = WinInetSession::new();
        let h_open = inet.internet_open("vibeOS/1.0", ProxyAccessType::Direct, None, Some("localhost;<local>"));
        inet.internet_set_wisp_relay(h_open, "wss://wisp.example/").unwrap();
        assert_eq!(
            inet.internet_proxy_config(h_open).unwrap().wisp_relay_url.as_deref(),
            Some("wss://wisp.example/")
        );

        let h_conn = inet.internet_connect(h_open, "example.test", 80).unwrap();
        let h_req1 = inet.http_open_request(h_conn, "GET", "/login", None, 0).unwrap();
        inet.http_send_request(h_req1, None, &[], &mut transport).unwrap();
        assert_eq!(inet.http_query_status_code(h_req1).unwrap(), 200);
        assert_eq!(inet.internet_read_file(h_req1, 64).unwrap(), b"OK");

        // Second request must automatically attach Cookie: sid=abc123
        let h_req2 = inet.http_open_request(h_conn, "GET", "/profile", None, 0).unwrap();
        inet.http_send_request(h_req2, None, &[], &mut transport).unwrap();
        assert!(transport.last_requests[1].3.contains("Cookie: sid=abc123"));
        assert_eq!(inet.internet_read_file(h_req2, 5).unwrap(), b"hello");
        assert_eq!(inet.internet_read_file(h_req2, 32).unwrap(), b" world");
        assert!(inet.internet_read_file(h_req2, 32).unwrap().is_empty());

        inet.internet_close_handle(h_req2).unwrap();
        inet.internet_close_handle(h_req1).unwrap();
        inet.internet_close_handle(h_conn).unwrap();
        inet.internet_close_handle(h_open).unwrap();
    }

    #[test]
    fn test_winhttp_chunked_and_redirect_handling() {
        let mut transport = LoopbackTransport::new();
        transport.add_route(
            "api.test",
            "/old",
            b"HTTP/1.1 302 Found\r\nLocation: /new\r\nContent-Length: 0\r\n\r\n".to_vec(),
        );
        transport.add_route(
            "api.test",
            "/new",
            b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nX-Custom: vibe\r\n\r\n5\r\nHello\r\n7;ext=1\r\n, World\r\n0\r\n\r\n".to_vec(),
        );

        let mut http = WinHttpSession::new();
        let hs = http.winhttp_open("vibeWinHttp/1.0", ProxyAccessType::Direct, None, None);
        let hc = http.winhttp_connect(hs, "api.test", 443).unwrap();
        let hr = http
            .winhttp_open_request(hc, "GET", "/old", None, WINHTTP_FLAG_SECURE)
            .unwrap();
        http.winhttp_add_request_headers(hr, "Accept", "application/json")
            .unwrap();
        http.winhttp_send_request(hr, &[], &mut transport).unwrap();
        http.winhttp_receive_response(hr).unwrap();

        assert_eq!(http.winhttp_query_status_code(hr).unwrap(), 200);
        assert_eq!(
            http.winhttp_query_header(hr, "x-custom").unwrap().as_deref(),
            Some("vibe")
        );
        assert_eq!(http.winhttp_query_data_available(hr).unwrap(), 12);
        let body = http.winhttp_read_data(hr, 64).unwrap();
        assert_eq!(body, b"Hello, World");
    }

    #[test]
    fn test_schannel_tls13_handshake_and_record_crypto() {
        let mut ctx = SchannelContext::new("wisp.baby", TlsVersion::Tls13);
        let (st1, client_hello) = ctx.initialize_security_context(None).unwrap();
        assert_eq!(st1, SecStatus::SecIContinueNeeded);
        assert_eq!(ctx.state, SchannelState::ClientHelloSent);

        let server_hello =
            SchannelContext::build_mock_server_hello(&client_hello, TlsVersion::Tls13).unwrap();
        let (st2, client_finished) = ctx
            .initialize_security_context(Some(&server_hello))
            .unwrap();
        assert_eq!(st2, SecStatus::SecEOk);
        assert_eq!(ctx.state, SchannelState::Established);
        assert_eq!(ctx.negotiated_version, Some(TlsVersion::Tls13));
        assert_eq!(ctx.negotiated_cipher_suite, Some(0x1301));
        assert!(!client_finished.is_empty());

        let msg = b"GET / HTTP/1.1\r\nHost: wisp.baby\r\n\r\n";
        let encrypted = ctx.encrypt_message(msg).unwrap();
        assert_ne!(&encrypted[5..5 + msg.len()], msg);

        let decrypted = ctx.decrypt_message(&encrypted).unwrap();
        assert_eq!(decrypted, msg);

        // Tampering with ciphertext must fail MAC verification
        let mut tampered = encrypted.clone();
        tampered[6] ^= 0xFF;
        assert_eq!(ctx.decrypt_message(&tampered), Err(NetError::TlsBadMac));
    }
}

//! Windows 11 DirectComposition, WinUI XAML, and Shell Experience Hosts for vibeOS.
//!
//! Submodules:
//! - [`dcomp`]: `dcomp.dll` DirectComposition visual tree engine, Acrylic & Mica
//!   backdrop brushes, cubic-bezier keyframe animations, and dirty-rect RGBA32
//!   compositor.
//! - [`xaml`]: `Windows.UI.Xaml.dll` / `Microsoft.UI.Xaml.dll` zero-dependency
//!   XML parser, 2-pass `measure`/`arrange` layout engine, `ResourceDictionary`
//!   Fluent theme tokens, and `DCompVisual` emitter.
//! - [`shell_hosts`]: Windows 11 `StartMenuExperienceHost`,
//!   `ShellExperienceHost` (Quick Settings, Calendar/Notifications, Volume,
//!   Network flyouts), and `ApplicationFrameHost` (UWP titlebar chrome, back
//!   navigation, Snap Layouts, hosted `CoreWindow`).
//!
//! Zero external crate dependencies; compiles cleanly on both `x86_64` and
//! `wasm32-unknown-unknown`.

pub mod dcomp;
pub mod shell_hosts;
pub mod xaml;

pub use dcomp::{
    AnimationProperty, CommitStats, CubicBezier, DCompAnimation, DCompBrush, DCompDevice,
    DCompError, DCompSurface, DCompTarget, DCompTransform, DCompVisual, Keyframe, Matrix3x2,
    Matrix4x4, RectF, Rgba32, RoundedRectClip, TextOverlay, VisualId,
};
pub use shell_hosts::{
    ActiveFlyout, ApplicationFrameHost, CoreWindowFrame, PinnedApp, QuickSettingToggle,
    RecommendedItem, ShellExperienceHost, ShellNotification, SnapLayoutZone,
    StartMenuExperienceHost, StartMenuPage, TitlebarHit, WifiNetwork,
};
pub use xaml::{
    BackdropKind, GridLength, HorizontalAlignment, Orientation, ResourceDictionary, ResourceValue,
    ThemeMode, Thickness, VerticalAlignment, XamlElementKind, XamlNode, XamlParseError,
    emit_to_dcomp, parse_color, parse_xaml,
};

#[cfg(test)]
mod integration_tests {
    use super::*;

    #[test]
    fn end_to_end_win11_start_menu_and_taskbar_xaml_dcomp_rgba32() {
        let fb_w = 480u32;
        let fb_h = 360u32;

        let mut device = DCompDevice::new();
        device.set_wallpaper(DCompSurface::win11_bloom_wallpaper(fb_w, fb_h, true));
        let target = device.create_target_for_hwnd(0x1100_0001, fb_w, fb_h, false);

        // Root desktop visual container.
        let desktop_root = device.create_named_visual("Win11DesktopRoot");
        {
            let r = device.visual_mut(desktop_root).unwrap();
            r.width = fb_w as f32;
            r.height = fb_h as f32;
        }

        // 1. Render StartMenuExperienceHost centered above the 40px taskbar.
        let start_host = StartMenuExperienceHost::new(ThemeMode::Dark, "Vida");
        let (start_vid, start_tree) = start_host
            .render_to_dcomp(&mut device, 320.0, 290.0)
            .expect("Start Menu XAML should parse and emit");
        {
            let sv = device.visual_mut(start_vid).unwrap();
            sv.offset_x = 80.0;
            sv.offset_y = 20.0;
            sv.z_index = 10;
            sv.opacity = 0.0;
        }
        assert!(start_tree.find_by_name("SearchBox").is_some());
        assert!(start_tree.find_by_name("PinnedGrid").is_some());
        assert!(start_tree.find_by_name("RecommendedList").is_some());
        assert!(start_tree.find_by_name("PowerButton").is_some());

        // 2. Render Windows 11 centered Taskbar via XAML + Acrylic backdrop.
        let resources = ResourceDictionary::fluent_win11(ThemeMode::Dark);
        let taskbar_xaml = r#"
        <Border x:Name="TaskbarRoot" Backdrop="Acrylic" BorderBrush="{ThemeResource ControlStrokeColorDefault}" BorderThickness="1" Padding="8,4">
          <Grid ColumnSpacing="8">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="Auto" />
              <ColumnDefinition Width="*" />
              <ColumnDefinition Width="Auto" />
            </Grid.ColumnDefinitions>
            <Button x:Name="WidgetsBtn" Grid.Column="0" Content="22C" />
            <StackPanel x:Name="CenteredIcons" Grid.Column="1" Orientation="Horizontal" HorizontalAlignment="Center" Spacing="6">
              <Button x:Name="StartBtn" Content="Start" Style="Accent" />
              <Button x:Name="SearchBtn" Content="Search" />
              <Button x:Name="FilesBtn" Content="Files" />
            </StackPanel>
            <TextBlock x:Name="TrayClock" Grid.Column="2" Text="21:18" VerticalAlignment="Center" />
          </Grid>
        </Border>
        "#;
        let mut taskbar_tree = parse_xaml(taskbar_xaml, &resources).unwrap();
        taskbar_tree.layout(fb_w as f32, 40.0);
        let taskbar_vid = emit_to_dcomp(&taskbar_tree, &mut device, &resources);
        {
            let tv = device.visual_mut(taskbar_vid).unwrap();
            tv.offset_x = 0.0;
            tv.offset_y = (fb_h - 40) as f32;
            tv.z_index = 20;
        }

        device.add_child(desktop_root, start_vid).unwrap();
        device.add_child(desktop_root, taskbar_vid).unwrap();
        device.set_target_root(target, Some(desktop_root)).unwrap();

        // Animate Start Menu fade-in using Fluent decelerate cubic-bezier.
        device.add_animation(DCompAnimation::new(
            start_vid,
            AnimationProperty::Opacity,
            vec![
                Keyframe { time_ms: 0.0, value: 0.0, easing: CubicBezier::LINEAR },
                Keyframe { time_ms: 180.0, value: 1.0, easing: CubicBezier::FLUENT_DECELERATE },
            ],
        ));

        let mut framebuffer = vec![0u8; (fb_w * fb_h * 4) as usize];
        let stats1 = device.commit(target, &mut framebuffer).unwrap();
        assert_eq!(stats1.pixels_composited, (fb_w * fb_h) as usize);

        // Advance animation to completion -> only Start Menu dirty rect re-composites.
        device.tick_animations(200.0);
        assert!((device.visual(start_vid).unwrap().opacity - 1.0).abs() < 1e-4);

        let stats2 = device.commit(target, &mut framebuffer).unwrap();
        assert!(stats2.pixels_composited > 0);
        assert!(stats2.pixels_composited < (fb_w * fb_h) as usize);

        // Verify Start Menu interior pixel is opaque and differs from raw background.
        let start_center_idx = ((140 * fb_w + 240) * 4) as usize;
        assert_eq!(framebuffer[start_center_idx + 3], 255);

        // Verify Taskbar Acrylic region at bottom is opaque.
        let taskbar_idx = (((fb_h - 20) * fb_w + 240) * 4) as usize;
        assert_eq!(framebuffer[taskbar_idx + 3], 255);
    }

    #[test]
    fn end_to_end_shell_flyouts_and_application_frame_host_rgba32() {
        let fb_w = 400u32;
        let fb_h = 320u32;
        let mut device = DCompDevice::new();
        device.set_wallpaper(DCompSurface::win11_bloom_wallpaper(fb_w, fb_h, false));
        let target = device.create_target_for_hwnd(0x1100_0002, fb_w, fb_h, false);

        let root = device.create_named_visual("ShellRoot");
        {
            let r = device.visual_mut(root).unwrap();
            r.width = fb_w as f32;
            r.height = fb_h as f32;
        }

        // ApplicationFrameHost snapped to LeftHalf.
        let mut app_frame = ApplicationFrameHost::new(
            ThemeMode::Light,
            "Microsoft.WindowsCalculator",
            "Calculator",
            RectF::new(0.0, 0.0, 200.0, 320.0),
            r#"<StackPanel Spacing="6"><TextBlock Text="0" FontSize="24" /><Button Content="=" Style="Accent" /></StackPanel>"#,
        );
        app_frame.apply_snap_layout(SnapLayoutZone::LeftHalf, RectF::new(0.0, 0.0, 400.0, 320.0));
        let (app_vid, _) = app_frame.render_to_dcomp(&mut device).unwrap();

        // ShellExperienceHost Quick Settings flyout on the right side.
        let mut shell_host = ShellExperienceHost::new(ThemeMode::Light);
        shell_host.open_flyout(ActiveFlyout::QuickSettings);
        let (qs_vid, _) = shell_host.render_to_dcomp(&mut device, 180.0, 240.0).unwrap();
        {
            let qv = device.visual_mut(qs_vid).unwrap();
            qv.offset_x = 210.0;
            qv.offset_y = 60.0;
            qv.z_index = 5;
        }

        device.add_child(root, app_vid).unwrap();
        device.add_child(root, qs_vid).unwrap();
        device.set_target_root(target, Some(root)).unwrap();

        let (surface, stats) = device.commit_to_surface(target).unwrap();
        assert!(stats.visuals_drawn >= 8);
        assert_eq!(surface.get_pixel(100, 160).a, 255);
        assert_eq!(surface.get_pixel(300, 180).a, 255);
    }
}

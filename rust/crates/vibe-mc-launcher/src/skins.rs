//! Skins for the launcher's preview: the default Steve or Alex from the client jar for offline
//! players, the real skin from Mojang's public profile service for signed-in players, and the
//! head cut from either.

use crate::host::{self, Host};
use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{imageops, ImageFormat, RgbaImage};
use serde_json::Value;
use std::io::Read;

const PROFILE: &str = "https://sessionserver.mojang.com/session/minecraft/profile";
const MAX_SKIN: usize = 1 << 20;
/// The size heads are made at; the UI scales them down.
const SIZE: u32 = 64;

fn valid_uuid(uuid: &str) -> bool {
    uuid.len() == 32 && uuid.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A signed-in player's skin PNG.
pub async fn player_skin<H: Host>(host: &H, uuid: &str) -> Result<Vec<u8>> {
    let uuid = uuid.replace('-', "").to_ascii_lowercase();
    if !valid_uuid(&uuid) {
        bail!("not a player UUID");
    }
    let profile: Value = serde_json::from_slice(
        &host::get_ok(host, &format!("{PROFILE}/{uuid}"), "Mojang").await?,
    )
    .context("Mojang sent a profile we could not read")?;
    let url = skin_url(&profile).context("this player has no skin")?;
    let bytes = host::get_ok(host, &url, "Mojang's skin server").await?;
    if bytes.len() > MAX_SKIN {
        bail!("the skin is too big");
    }
    Ok(bytes)
}

/// The skin's URL from a profile's base64 `textures` property, only on Mojang's texture server
/// and always over HTTPS.
pub fn skin_url(profile: &Value) -> Option<String> {
    let encoded = profile["properties"]
        .as_array()?
        .iter()
        .find(|p| p["name"] == "textures")?["value"]
        .as_str()?;
    let textures: Value = serde_json::from_slice(&STANDARD.decode(encoded).ok()?).ok()?;
    let url = textures["textures"]["SKIN"]["url"].as_str()?;
    let path = url
        .strip_prefix("http://textures.minecraft.net/")
        .or_else(|| url.strip_prefix("https://textures.minecraft.net/"))?;
    Some(format!("https://textures.minecraft.net/{path}"))
}

/// The default skin from a client jar: Steve, or Alex for `slim`. 1.19.3 moved them into
/// `player/wide` and `player/slim`.
pub fn skin_from_jar(jar: &[u8], slim: bool) -> Result<Vec<u8>> {
    let mut archive =
        zip::ZipArchive::new(std::io::Cursor::new(jar)).context("the client jar is not a zip")?;
    let names: &[&str] = if slim {
        &[
            "assets/minecraft/textures/entity/alex.png",
            "assets/minecraft/textures/entity/player/slim/alex.png",
        ]
    } else {
        &[
            "assets/minecraft/textures/entity/steve.png",
            "assets/minecraft/textures/entity/player/wide/steve.png",
        ]
    };
    for name in names {
        if let Ok(mut entry) = archive.by_name(name) {
            let mut bytes = Vec::with_capacity(entry.size() as usize);
            entry.by_ref().take(MAX_SKIN as u64).read_to_end(&mut bytes)?;
            return Ok(bytes);
        }
    }
    bail!("the client jar has no default skin")
}

/// The face (8x8 at 8,8) with the hat layer (at 40,8) on top, scaled to [`SIZE`].
pub fn head_from_skin(skin_png: &[u8]) -> Result<Vec<u8>> {
    let skin = image::load_from_memory_with_format(skin_png, ImageFormat::Png)
        .context("the skin is not a PNG")?
        .to_rgba8();
    if skin.width() != 64 || !(skin.height() == 64 || skin.height() == 32) {
        bail!("the skin has an unexpected size");
    }
    let mut face: RgbaImage = imageops::crop_imm(&skin, 8, 8, 8, 8).to_image();
    let hat = imageops::crop_imm(&skin, 40, 8, 8, 8).to_image();
    // Like Minecraft, a hat layer with no transparent pixel is ignored: old skins often fill it
    // with opaque black, which would hide the face.
    if hat.pixels().any(|p| p.0[3] < 255) {
        imageops::overlay(&mut face, &hat, 0, 0);
    }
    let head = imageops::resize(&face, SIZE, SIZE, imageops::FilterType::Nearest);
    let mut png = Vec::new();
    head.write_to(&mut std::io::Cursor::new(&mut png), ImageFormat::Png)?;
    Ok(png)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    fn png(img: &RgbaImage) -> Vec<u8> {
        let mut out = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Png).unwrap();
        out
    }

    #[test]
    fn cuts_the_face_and_hat_from_a_skin() {
        let mut skin = RgbaImage::new(64, 64);
        // A red face, with one green hat pixel at its top-left corner.
        for y in 8..16 {
            for x in 8..16 {
                skin.put_pixel(x, y, image::Rgba([255, 0, 0, 255]));
            }
        }
        skin.put_pixel(40, 8, image::Rgba([0, 255, 0, 255]));
        let head = image::load_from_memory(&head_from_skin(&png(&skin)).unwrap())
            .unwrap()
            .to_rgba8();
        assert_eq!(head.dimensions(), (SIZE, SIZE));
        assert_eq!(head.get_pixel(0, 0).0, [0, 255, 0, 255]);
        assert_eq!(head.get_pixel(SIZE - 1, SIZE - 1).0, [255, 0, 0, 255]);
        assert!(head_from_skin(b"not a png").is_err());

        // An old 64x32 skin whose hat layer is opaque black: the face shows.
        let mut old = RgbaImage::new(64, 32);
        for y in 8..16 {
            for x in 8..16 {
                old.put_pixel(x, y, image::Rgba([200, 150, 120, 255]));
                old.put_pixel(x + 32, y, image::Rgba([0, 0, 0, 255]));
            }
        }
        let head = image::load_from_memory(&head_from_skin(&png(&old)).unwrap())
            .unwrap()
            .to_rgba8();
        assert_eq!(head.get_pixel(5, 5).0, [200, 150, 120, 255]);
    }

    #[test]
    fn skin_urls_stay_on_mojangs_server() {
        let profile = |url: &str| {
            let textures = json!({"textures": {"SKIN": {"url": url}}}).to_string();
            json!({"properties": [{"name": "textures", "value": STANDARD.encode(textures)}]})
        };
        assert_eq!(
            skin_url(&profile("http://textures.minecraft.net/texture/abc")).as_deref(),
            Some("https://textures.minecraft.net/texture/abc")
        );
        assert_eq!(skin_url(&profile("https://evil.example/texture/abc")), None);
        assert_eq!(skin_url(&json!({})), None);
    }

    #[test]
    fn reads_default_skins_from_a_jar() {
        let mut jar = Vec::new();
        {
            let mut zip = zip::ZipWriter::new(std::io::Cursor::new(&mut jar));
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            zip.start_file("assets/minecraft/textures/entity/player/slim/alex.png", options)
                .unwrap();
            zip.write_all(b"alex").unwrap();
            zip.start_file("assets/minecraft/textures/entity/steve.png", options).unwrap();
            zip.write_all(b"steve").unwrap();
            zip.finish().unwrap();
        }
        assert_eq!(skin_from_jar(&jar, false).unwrap(), b"steve");
        assert_eq!(skin_from_jar(&jar, true).unwrap(), b"alex");
        assert!(skin_from_jar(b"nope", false).is_err());
    }
}

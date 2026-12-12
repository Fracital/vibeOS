// java.io natives over the in-memory C:\ (WinNTFileSystem, RandomAccessFile, file streams),
// java.util.zip (CRC32, Adler32, Inflater, Deflater) and the PNG decoder behind ImageIO.read.

use std::sync::Arc;

use crate::heap::{ArrayData, NativeData, Ref, Value, NULL};
use crate::jar::{deflate_stored, inflate_raw_with_consumed};
use crate::vm::{JResult, Vm};

use super::{arg, int, jstr, reg, stub};

pub struct DecodedImage {
	pub width: i32,
	pub height: i32,
	pub argb: Vec<i32>,
}

pub enum ZStream {
	Inflate { nowrap: bool, in_chunks: Vec<u8>, out: Option<Vec<u8>>, out_pos: usize, adler: i32 },
	Deflate { nowrap: bool, in_chunks: Vec<u8>, out: Option<Vec<u8>>, out_pos: usize, adler: i32, wrote_header: bool },
}

pub(crate) fn crc32_update(crc: i32, bytes: &[u8]) -> i32 {
	static TABLE: std::sync::OnceLock<[u32; 256]> = std::sync::OnceLock::new();
	let t = TABLE.get_or_init(|| {
		let mut t = [0u32; 256];
		for (i, e) in t.iter_mut().enumerate() {
			let mut c = i as u32;
			for _ in 0..8 {
				c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
			}
			*e = c;
		}
		t
	});
	let mut c = !(crc as u32);
	for &b in bytes {
		c = t[((c ^ b as u32) & 0xff) as usize] ^ (c >> 8);
	}
	!c as i32
}

pub(crate) fn adler32_update(adler: i32, bytes: &[u8]) -> i32 {
	let mut s1 = (adler as u32) & 0xffff;
	let mut s2 = ((adler as u32) >> 16) & 0xffff;
	for &b in bytes {
		s1 = (s1 + b as u32) % 65521;
		s2 = (s2 + s1) % 65521;
	}
	((s2 << 16) | s1) as i32
}

fn byte_range(vm: &Vm, r: Option<Ref>, off: i32, len: i32) -> Vec<u8> {
	let Some(b) = vm.byte_array(r) else { return Vec::new() };
	let s = (off.max(0) as usize).min(b.len());
	let e = (off.max(0) as i64 + len.max(0) as i64).min(b.len() as i64) as usize;
	b[s..e.max(s)].iter().map(|&x| x as u8).collect()
}

pub fn decode_png_to_argb(png: &[u8]) -> Option<DecodedImage> {
	if png.len() < 33 || &png[..4] != b"\x89PNG" {
		return None;
	}
	let be32 = |p: usize| u32::from_be_bytes([png[p], png[p + 1], png[p + 2], png[p + 3]]);
	let mut pos = 8;
	let (mut w, mut h, mut depth, mut ctype) = (0usize, 0usize, 8u8, 6u8);
	let mut palette: &[u8] = &[];
	let mut trns: Option<&[u8]> = None;
	let mut idat = Vec::new();
	while pos + 12 <= png.len() {
		let len = be32(pos) as usize;
		let typ = &png[pos + 4..pos + 8];
		let ds = pos + 8;
		if ds + len > png.len() {
			break;
		}
		match typ {
			b"IHDR" if len >= 13 => {
				w = be32(ds) as usize;
				h = be32(ds + 4) as usize;
				depth = png[ds + 8];
				ctype = png[ds + 9];
			}
			b"PLTE" => palette = &png[ds..ds + len],
			b"tRNS" => trns = Some(&png[ds..ds + len]),
			b"IDAT" => idat.extend_from_slice(&png[ds..ds + len]),
			b"IEND" => break,
			_ => {}
		}
		pos = ds + len + 4;
	}
	if w == 0 || h == 0 || idat.len() < 6 {
		return None;
	}
	let fdict = if idat[1] & 0x20 != 0 { 4 } else { 0 };
	let raw = inflate_raw_with_consumed(&idat[2 + fdict..idat.len() - 4], 0).ok()?.0;
	let spp = match ctype {
		0 => 1,
		2 => 3,
		3 => 1,
		4 => 2,
		_ => 4,
	};
	let bpp = ((spp * depth as usize).div_ceil(8)).max(1);
	let stride = (w * spp * depth as usize).div_ceil(8);
	let mut recon = vec![0u8; h * stride];
	let mut ip = 0;
	for y in 0..h {
		if ip >= raw.len() {
			break;
		}
		let filter = raw[ip];
		ip += 1;
		for x in 0..stride {
			let xv = *raw.get(ip).unwrap_or(&0) as i32;
			ip += 1;
			let a = if x >= bpp { recon[y * stride + x - bpp] as i32 } else { 0 };
			let b = if y > 0 { recon[(y - 1) * stride + x] as i32 } else { 0 };
			let c = if x >= bpp && y > 0 { recon[(y - 1) * stride + x - bpp] as i32 } else { 0 };
			let out = match filter {
				1 => xv + a,
				2 => xv + b,
				3 => xv + ((a + b) >> 1),
				4 => {
					let p = a + b - c;
					let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
					xv + if pa <= pb && pa <= pc { a } else if pb <= pc { b } else { c }
				}
				_ => xv,
			};
			recon[y * stride + x] = (out & 0xff) as u8;
		}
	}
	let mut argb = vec![0i32; w * h];
	for y in 0..h {
		let ro = y * stride;
		for x in 0..w {
			let (mut r, mut g, mut b, mut a) = (255u32, 255u32, 255u32, 255u32);
			match (ctype, depth) {
				(6, 8) => {
					let o = ro + x * 4;
					(r, g, b, a) = (recon[o] as u32, recon[o + 1] as u32, recon[o + 2] as u32, recon[o + 3] as u32);
				}
				(2, 8) => {
					let o = ro + x * 3;
					(r, g, b) = (recon[o] as u32, recon[o + 1] as u32, recon[o + 2] as u32);
				}
				(4, 8) => {
					let o = ro + x * 2;
					r = recon[o] as u32;
					g = r;
					b = r;
					a = recon[o + 1] as u32;
				}
				(0, 8) => {
					r = recon[ro + x] as u32;
					g = r;
					b = r;
				}
				(3, _) if !palette.is_empty() => {
					let idx = match depth {
						8 => recon[ro + x] as usize,
						4 => ((recon[ro + (x >> 1)] >> ((1 - (x & 1)) * 4)) & 0x0f) as usize,
						2 => ((recon[ro + (x >> 2)] >> ((3 - (x & 3)) * 2)) & 0x03) as usize,
						1 => ((recon[ro + (x >> 3)] >> (7 - (x & 7))) & 0x01) as usize,
						_ => 0,
					};
					r = *palette.get(idx * 3).unwrap_or(&0) as u32;
					g = *palette.get(idx * 3 + 1).unwrap_or(&0) as u32;
					b = *palette.get(idx * 3 + 2).unwrap_or(&0) as u32;
					a = trns.and_then(|t| t.get(idx)).map(|v| *v as u32).unwrap_or(255);
				}
				(6, 16) => {
					let o = ro + x * 8;
					(r, g, b, a) = (recon[o] as u32, recon[o + 2] as u32, recon[o + 4] as u32, recon[o + 6] as u32);
				}
				(2, 16) => {
					let o = ro + x * 6;
					(r, g, b) = (recon[o] as u32, recon[o + 2] as u32, recon[o + 4] as u32);
				}
				_ => {}
			}
			argb[y * w + x] = ((a << 24) | (r << 16) | (g << 8) | b) as i32;
		}
	}
	Some(DecodedImage { width: w as i32, height: h as i32, argb })
}

fn read_all_stream(vm: &mut Vm, s: Ref) -> JResult<Vec<u8>> {
	if let Some(NativeData::Bytes { bytes, pos }) = vm.native_mut(s) {
		let start = (*pos).min(bytes.len());
		*pos = bytes.len();
		return Ok(bytes[start..].to_vec());
	}
	if let Some(buf) = vm.field_ref(s, "buf", "[B") {
		if vm.byte_array(Some(buf)).is_some() {
			let pos = vm.get_field(s, "pos", "I").i().max(0) as usize;
			let blen = vm.byte_array(Some(buf)).unwrap().len();
			let count = if vm.has_field_value(s, "count", "I") { vm.get_field(s, "count", "I").i().max(0) as usize } else { blen };
			vm.set_field(s, "pos", "I", Value::Int(count as i32));
			let b = vm.byte_array(Some(buf)).unwrap();
			let e = count.min(b.len());
			return Ok(b[pos.min(e)..e].iter().map(|&x| x as u8).collect());
		}
	}
	let mut out = Vec::new();
	let tmp = vm.new_prim_array(8, 4096)?;
	loop {
		let n = vm.invoke_virtual("java/io/InputStream", "read", "([BII)I", &[s.into(), tmp.into(), Value::Int(0), Value::Int(4096)])?.i();
		if n <= 0 {
			break;
		}
		out.extend(vm.byte_array(Some(tmp)).unwrap()[..n as usize].iter().map(|&x| x as u8));
	}
	Ok(out)
}

fn image(vm: &Vm, r: Ref) -> Option<&DecodedImage> {
	vm.native_any::<DecodedImage>(r)
}

fn norm_vfs_path(vm: &mut Vm, f: Value) -> String {
	let Some(r) = f.r() else { return String::new() };
	let p = vm.get_field(r, "path", "Ljava/lang/String;");
	let raw = if !p.is_null() {
		vm.extract_string(p)
	} else if let Some(NativeData::Text(t)) = vm.native(r) {
		t.clone()
	} else {
		String::new()
	};
	let s = raw.replace('/', "\\");
	let s = s.trim_end_matches('\\');
	if s.is_empty() { "C:\\".into() } else { s.to_string() }
}

// a file the host registered by size only; its bytes come from vm.file_provider on first read
struct LazyFile {
	path: String,
}

// the bytes of a lazy file, fetched once and then kept as a normal VFS file
fn materialize(vm: &mut Vm, path: &str) -> Option<Vec<u8>> {
	if let Some(b) = vm.st.vfs_files.get(path) {
		return Some(b.clone());
	}
	vm.st.vfs_lazy.get(path)?;
	let mut p = vm.file_provider.take()?;
	let bytes = p(path);
	vm.file_provider = Some(p);
	let bytes = bytes?;
	vm.st.vfs_lazy.remove(path);
	vm.st.vfs_files.insert(path.to_string(), bytes.clone());
	Some(bytes)
}

// turn a stream opened on a lazy file into a normal byte stream before reading it
fn fis_ready(vm: &mut Vm, r: Ref) -> JResult<()> {
	let Some(path) = vm.native_any::<LazyFile>(r).map(|l| l.path.clone()) else { return Ok(()) };
	match materialize(vm, &path) {
		Some(b) => {
			vm.set_native(r, NativeData::Bytes { bytes: Arc::from(b), pos: 0 });
			Ok(())
		}
		None => Err(vm.throwable("java/io/IOException", Some(&format!("{path}: download failed")))),
	}
}

struct ImageGraphics {
	image: Ref,
	color: i32,
}

struct Raf {
	path: String,
	buf: Vec<u8>,
	pos: usize,
	writable: bool,
}

struct FileOut {
	path: String,
	data: Vec<u8>,
}

fn raf_sync(vm: &mut Vm, path: &str, data: &[u8]) {
	vm.st.vfs_files.insert(path.to_string(), data.to_vec());
}

pub(super) fn register(vm: &mut Vm) {
	reg(vm, "javax/imageio/ImageIO", "read", "(Ljava/io/InputStream;)Ljava/awt/image/BufferedImage;", |vm, a| {
		let Some(s) = arg(a, 0).r() else {
			return Err(vm.throwable("java/lang/IllegalArgumentException", Some("input == null!")));
		};
		let bytes = read_all_stream(vm, s)?;
		let Some(img) = decode_png_to_argb(&bytes) else {
			return Err(vm.throwable("java/io/IOException", Some("Unsupported image format")));
		};
		let r = vm.create_object("java/awt/image/BufferedImage", Some(NativeData::Any(Box::new(img))))?;
		vm.set_field(r, "imageType", "I", Value::Int(2));
		Ok(r.into())
	});
	let bi = "java/awt/image/BufferedImage";
	reg(vm, bi, "<init>", "(III)V", |vm, a| {
		let (w, h) = (arg(a, 1).i().max(1), arg(a, 2).i().max(1));
		let r = a[0].r().unwrap();
		vm.set_native(r, NativeData::Any(Box::new(DecodedImage { width: w, height: h, argb: vec![0; (w * h) as usize] })));
		vm.set_field(r, "imageType", "I", Value::Int(arg(a, 3).i()));
		Ok(Value::Void)
	});
	reg(vm, bi, "getWidth", "()I", |vm, a| Ok(Value::Int(image(vm, a[0].r().unwrap()).map(|i| i.width).unwrap_or(0))));
	reg(vm, bi, "getHeight", "()I", |vm, a| Ok(Value::Int(image(vm, a[0].r().unwrap()).map(|i| i.height).unwrap_or(0))));
	reg(vm, bi, "getType", "()I", |vm, a| {
		let r = a[0].r().unwrap();
		Ok(Value::Int(if vm.has_field_value(r, "imageType", "I") { vm.get_field(r, "imageType", "I").i() } else { 2 }))
	});
	reg(vm, bi, "getRGB", "(II)I", |vm, a| {
		let Some(i) = image(vm, a[0].r().unwrap()) else { return Ok(Value::Int(0)) };
		let idx = arg(a, 2).i() as i64 * i.width as i64 + arg(a, 1).i() as i64;
		Ok(Value::Int(if idx >= 0 { i.argb.get(idx as usize).copied().unwrap_or(0) } else { 0 }))
	});
	reg(vm, bi, "getRGB", "(IIII[III)[I", |vm, a| {
		let (sx, sy, w, h) = (arg(a, 1).i(), arg(a, 2).i(), arg(a, 3).i(), arg(a, 4).i());
		let (off, scan) = (arg(a, 6).i(), arg(a, 7).i());
		let dst = match arg(a, 5).r() {
			Some(r) => r,
			None => vm.new_prim_array(10, off + h * scan)?,
		};
		let src = image(vm, a[0].r().unwrap()).map(|i| (i.width, i.argb.clone()));
		if let (Some((iw, px)), Some(ArrayData::Int(d))) = (src, vm.array_mut(dst)) {
			for row in 0..h {
				for col in 0..w {
					let si = (sy + row) as i64 * iw as i64 + (sx + col) as i64;
					let di = (off + row * scan + col) as usize;
					if di < d.len() {
						d[di] = if si >= 0 { px.get(si as usize).copied().unwrap_or(0) } else { 0 };
					}
				}
			}
		}
		Ok(dst.into())
	});
	reg(vm, bi, "setRGB", "(III)V", |vm, a| {
		let (x, y, v) = (arg(a, 1).i(), arg(a, 2).i(), arg(a, 3).i());
		if let Some(i) = vm.native_any_mut::<DecodedImage>(a[0].r().unwrap()) {
			let idx = y as i64 * i.width as i64 + x as i64;
			if idx >= 0 && (idx as usize) < i.argb.len() {
				i.argb[idx as usize] = v;
			}
		}
		Ok(Value::Void)
	});

	// BufferedImage.getGraphics for skin processing (ImageBufferDownload copies the downloaded
	// image into a 64x64 one with drawImage): a native Graphics2D over the ARGB pixels
	let g2d = "vibeos/awt/ImageGraphics";
	vm.define_synthetic_subclass(g2d, "java/awt/Graphics2D", Vec::new());
	for n in ["getGraphics", "createGraphics"] {
		reg(vm, bi, n, "*", |vm, a| {
			let img = a[0].r().unwrap();
			vm.pinned.push(img);
			let g = vm.create_object("vibeos/awt/ImageGraphics", Some(NativeData::Any(Box::new(ImageGraphics { image: img, color: 0xff00_0000u32 as i32 }))))?;
			Ok(g.into())
		});
	}
	reg(vm, g2d, "drawImage", "*", |vm, a| {
		let Some(gs) = vm.native_any::<ImageGraphics>(a[0].r().unwrap()).map(|g| g.image) else { return Ok(int(false)) };
		let Some(src) = arg(a, 1).r() else { return Ok(int(true)) };
		let Some(s) = image(vm, src).map(|i| (i.width, i.height, i.argb.clone())) else { return Ok(int(false)) };
		let (sw, sh, spx) = s;
		// (img,x,y,obs) | (img,x,y,w,h,obs) | (img,dx1,dy1,dx2,dy2,sx1,sy1,sx2,sy2,obs), optional bgcolor ignored
		let ints: Vec<i32> = a[2..].iter().take_while(|v| matches!(v, Value::Int(_))).map(|v| v.i()).collect();
		let (dx1, dy1, dx2, dy2, sx1, sy1, sx2, sy2) = match ints.len() {
			2 => (ints[0], ints[1], ints[0] + sw, ints[1] + sh, 0, 0, sw, sh),
			4 => (ints[0], ints[1], ints[0] + ints[2], ints[1] + ints[3], 0, 0, sw, sh),
			n if n >= 8 => (ints[0], ints[1], ints[2], ints[3], ints[4], ints[5], ints[6], ints[7]),
			_ => return Ok(int(false)),
		};
		let Some(dst) = vm.native_any_mut::<DecodedImage>(gs) else { return Ok(int(false)) };
		let (dw, dh) = (dx2 - dx1, dy2 - dy1);
		if dw == 0 || dh == 0 {
			return Ok(int(true));
		}
		for y in 0..dh.abs() {
			for x in 0..dw.abs() {
				let tx = dx1.min(dx2) + x;
				let ty = dy1.min(dy2) + y;
				if tx < 0 || ty < 0 || tx >= dst.width || ty >= dst.height {
					continue;
				}
				let fx = sx1 + ((if dw < 0 { dw.abs() - 1 - x } else { x }) as i64 * (sx2 - sx1) as i64 / dw.abs() as i64) as i32;
				let fy = sy1 + ((if dh < 0 { dh.abs() - 1 - y } else { y }) as i64 * (sy2 - sy1) as i64 / dh.abs() as i64) as i32;
				if fx < 0 || fy < 0 || fx >= sw || fy >= sh {
					continue;
				}
				let p = spx[(fy * sw + fx) as usize];
				let a8 = (p as u32) >> 24;
				let di = (ty * dst.width + tx) as usize;
				if a8 == 255 {
					dst.argb[di] = p;
				} else if a8 > 0 {
					// src-over
					let d = dst.argb[di] as u32;
					let blend = |sh: u32| -> u32 { (((p as u32 >> sh) & 255) * a8 + ((d >> sh) & 255) * (255 - a8)) / 255 };
					let da = a8 + ((d >> 24) * (255 - a8)) / 255;
					dst.argb[di] = ((da << 24) | (blend(16) << 16) | (blend(8) << 8) | blend(0)) as i32;
				}
			}
		}
		Ok(int(true))
	});
	reg(vm, g2d, "setColor", "*", |vm, a| {
		let rgb = match arg(a, 1).r() {
			Some(c) => vm.invoke_virtual("java/awt/Color", "getRGB", "()I", &[c.into()])?.i(),
			None => 0,
		};
		if let Some(g) = vm.native_any_mut::<ImageGraphics>(a[0].r().unwrap()) {
			g.color = rgb;
		}
		Ok(Value::Void)
	});
	for (n, clear) in [("fillRect", false), ("clearRect", true)] {
		reg(vm, g2d, n, "*", move |vm, a| {
			let Some((img, color)) = vm.native_any::<ImageGraphics>(a[0].r().unwrap()).map(|g| (g.image, g.color)) else { return Ok(Value::Void) };
			let (x, y, w, h) = (arg(a, 1).i(), arg(a, 2).i(), arg(a, 3).i(), arg(a, 4).i());
			if let Some(d) = vm.native_any_mut::<DecodedImage>(img) {
				for yy in y.max(0)..(y + h).min(d.height) {
					for xx in x.max(0)..(x + w).min(d.width) {
						d.argb[(yy * d.width + xx) as usize] = if clear { 0 } else { color };
					}
				}
			}
			Ok(Value::Void)
		});
	}
	for n in ["dispose", "setBackground", "setComposite", "setRenderingHint", "setRenderingHints", "setPaint", "setStroke", "setFont", "translate", "scale", "rotate", "setTransform", "setClip", "clipRect", "drawRect", "drawLine"] {
		reg(vm, g2d, n, "*", |_, _| Ok(Value::Void));
	}

	// virtual file system
	for d in [
		"C:",
		"C:\\",
		"C:\\Users",
		"C:\\Users\\Player",
		"C:\\Users\\Player\\.minecraft",
		"C:\\Users\\Player\\.minecraft\\assets",
		"C:\\Users\\Player\\.minecraft\\assets\\indexes",
		"C:\\Users\\Player\\.minecraft\\assets\\objects",
		"C:\\Users\\Player\\.minecraft\\resourcepacks",
		"C:\\Users\\Player\\.minecraft\\saves",
		"C:\\Users\\Player\\.minecraft\\logs",
		"C:\\Temp",
	] {
		vm.st.vfs_dirs.insert(d.to_string());
	}
	// low render distance keeps the integrated server and chunk meshing responsive
	vm.st.vfs_files.insert(
		"C:\\Users\\Player\\.minecraft\\options.txt".into(),
		b"renderDistance:3\nmaxFps:60\nuseVbo:true\nsnooperEnabled:false\n".to_vec(),
	);
	// minimal OpenJDK 8 currency.data (format 3) so Currency and DecimalFormatSymbols initialize
	let mut cur = vec![0u8; 12 + 26 * 26 * 4 + 32];
	cur[0..4].copy_from_slice(&0x4375_7244u32.to_be_bytes());
	cur[4..8].copy_from_slice(&3u32.to_be_bytes());
	cur[8..12].copy_from_slice(&1u32.to_be_bytes());
	for i in 0..26 * 26 {
		cur[12 + i * 4..16 + i * 4].copy_from_slice(&0x7fu32.to_be_bytes());
	}
	vm.st.vfs_files.insert("C:\\jre\\lib\\currency.data".into(), cur);

	let fs = "java/io/WinNTFileSystem";
	reg(vm, fs, "initIDs", "()V", |_, _| Ok(Value::Void));
	reg(vm, fs, "getBooleanAttributes", "(Ljava/io/File;)I", |vm, a| {
		let p = norm_vfs_path(vm, arg(a, 1));
		Ok(Value::Int(if vm.st.vfs_dirs.contains(&p) {
			0x05
		} else if vm.st.vfs_files.contains_key(&p) || vm.st.vfs_lazy.contains_key(&p) {
			0x03
		} else {
			0
		}))
	});
	reg(vm, fs, "checkAccess", "(Ljava/io/File;I)Z", |vm, a| {
		let p = norm_vfs_path(vm, arg(a, 1));
		Ok(int(vm.st.vfs_dirs.contains(&p) || vm.st.vfs_files.contains_key(&p) || vm.st.vfs_lazy.contains_key(&p)))
	});
	reg(vm, fs, "createDirectory", "(Ljava/io/File;)Z", |vm, a| {
		let p = norm_vfs_path(vm, arg(a, 1));
		if p.is_empty() {
			return Ok(int(false));
		}
		vm.st.vfs_dirs.insert(p);
		Ok(int(true))
	});
	reg(vm, fs, "getLength", "(Ljava/io/File;)J", |vm, a| {
		let p = norm_vfs_path(vm, arg(a, 1));
		Ok(Value::Long(vm.st.vfs_files.get(&p).map(|f| f.len() as i64).or_else(|| vm.st.vfs_lazy.get(&p).map(|n| *n as i64)).unwrap_or(0)))
	});
	reg(vm, fs, "list", "(Ljava/io/File;)[Ljava/lang/String;", |vm, a| {
		let dir = norm_vfs_path(vm, arg(a, 1));
		let prefix = if dir.ends_with('\\') { dir } else { format!("{dir}\\") };
		let mut children: Vec<String> = Vec::new();
		let mut push = |k: &String| {
			if let Some(rest) = k.strip_prefix(&prefix) {
				if !rest.is_empty() && !rest.contains('\\') && !children.iter().any(|c| c == rest) {
					children.push(rest.to_string());
				}
			}
		};
		vm.st.vfs_dirs.iter().for_each(&mut push);
		vm.st.vfs_files.keys().for_each(&mut push);
		vm.st.vfs_lazy.keys().for_each(&mut push);
		let mut items = Vec::new();
		for c in children {
			items.push(Some(vm.new_string(&c)?));
		}
		Ok(vm.new_ref_array_from("java/lang/String", &items)?.into())
	});
	reg(vm, fs, "canonicalize0", "(Ljava/lang/String;)Ljava/lang/String;", |_, a| Ok(arg(a, 1)));
	reg(vm, fs, "canonicalizeWithPrefix0", "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;", |_, a| Ok(arg(a, 2)));
	reg(vm, fs, "delete0", "(Ljava/io/File;)Z", |vm, a| {
		let p = norm_vfs_path(vm, arg(a, 1));
		Ok(int(vm.st.vfs_files.remove(&p).is_some() || vm.st.vfs_dirs.remove(&p)))
	});
	reg(vm, fs, "createFileExclusively", "(Ljava/lang/String;)Z", |vm, a| {
		let p = vm.extract_string(arg(a, 1)).replace('/', "\\");
		if vm.st.vfs_files.contains_key(&p) {
			return Ok(int(false));
		}
		vm.st.vfs_files.insert(p, Vec::new());
		Ok(int(true))
	});
	reg(vm, fs, "rename0", "(Ljava/io/File;Ljava/io/File;)Z", |vm, a| {
		let src = norm_vfs_path(vm, arg(a, 1));
		let dst = norm_vfs_path(vm, arg(a, 2));
		if let Some(d) = vm.st.vfs_files.remove(&src) {
			vm.st.vfs_files.insert(dst, d);
			return Ok(int(true));
		}
		if vm.st.vfs_dirs.remove(&src) {
			vm.st.vfs_dirs.insert(dst.clone());
			let prefix = format!("{src}\\");
			let files: Vec<String> = vm.st.vfs_files.keys().filter(|k| k.starts_with(&prefix)).cloned().collect();
			for k in files {
				let v = vm.st.vfs_files.remove(&k).unwrap();
				vm.st.vfs_files.insert(format!("{dst}{}", &k[src.len()..]), v);
			}
			let dirs: Vec<String> = vm.st.vfs_dirs.iter().filter(|k| k.starts_with(&prefix)).cloned().collect();
			for k in dirs {
				vm.st.vfs_dirs.remove(&k);
				vm.st.vfs_dirs.insert(format!("{dst}{}", &k[src.len()..]));
			}
			return Ok(int(true));
		}
		Ok(int(false))
	});
	reg(vm, fs, "getLastModifiedTime", "(Ljava/io/File;)J", |vm, a| {
		let p = norm_vfs_path(vm, arg(a, 1));
		let exists = vm.st.vfs_files.contains_key(&p) || vm.st.vfs_dirs.contains(&p) || vm.st.vfs_lazy.contains_key(&p);
		Ok(Value::Long(if exists { super::now_millis_pub() } else { 0 }))
	});
	reg(vm, fs, "setLastModifiedTime", "(Ljava/io/File;J)Z", |_, _| Ok(int(true)));
	reg(vm, fs, "setPermission", "(Ljava/io/File;IZZ)Z", |_, _| Ok(int(true)));
	reg(vm, fs, "setReadOnly", "(Ljava/io/File;)Z", |_, _| Ok(int(true)));
	reg(vm, fs, "getSpace0", "(Ljava/io/File;I)J", |_, _| Ok(Value::Long(1073741824)));
	reg(vm, fs, "listRoots0", "()I", |_, _| Ok(Value::Int(1 << 2)));
	reg(vm, fs, "getDriveDirectory", "(I)Ljava/lang/String;", |vm, _| jstr(vm, "C:\\"));

	let raf = "java/io/RandomAccessFile";
	reg(vm, raf, "initIDs", "()V", |_, _| Ok(Value::Void));
	reg(vm, raf, "open0", "(Ljava/lang/String;I)V", |vm, a| {
		let p = vm.extract_string(arg(a, 1)).replace('/', "\\").trim_end_matches('\\').to_string();
		let writable = arg(a, 2).i() & 2 != 0;
		let existing = match vm.st.vfs_files.get(&p).cloned() {
			Some(b) => Some(b),
			None => materialize(vm, &p),
		};
		if existing.is_none() && !writable {
			return Err(vm.throwable("java/io/FileNotFoundException", Some(&format!("{p} (The system cannot find the file specified)"))));
		}
		if existing.is_none() {
			vm.st.vfs_files.insert(p.clone(), Vec::new());
		}
		let st = Raf { path: p, buf: existing.unwrap_or_default(), pos: 0, writable };
		vm.set_native(a[0].r().unwrap(), NativeData::Any(Box::new(st)));
		Ok(Value::Void)
	});
	reg(vm, raf, "read0", "()I", |vm, a| {
		let Some(st) = vm.native_any_mut::<Raf>(a[0].r().unwrap()) else { return Ok(Value::Int(-1)) };
		if st.pos >= st.buf.len() {
			return Ok(Value::Int(-1));
		}
		st.pos += 1;
		Ok(Value::Int(st.buf[st.pos - 1] as i32))
	});
	reg(vm, raf, "readBytes", "([BII)I", |vm, a| {
		let (off, len) = (arg(a, 2).i().max(0) as usize, arg(a, 3).i().max(0) as usize);
		let chunk = {
			let Some(st) = vm.native_any_mut::<Raf>(a[0].r().unwrap()) else { return Ok(Value::Int(-1)) };
			if st.pos >= st.buf.len() {
				return Ok(Value::Int(-1));
			}
			let n = len.min(st.buf.len() - st.pos);
			let c = st.buf[st.pos..st.pos + n].to_vec();
			c
		};
		let Some(dst) = vm.byte_array_mut(arg(a, 1).r()) else { return Ok(Value::Int(-1)) };
		let n = chunk.len().min(dst.len().saturating_sub(off));
		if n == 0 {
			return Ok(Value::Int(-1));
		}
		for i in 0..n {
			dst[off + i] = chunk[i] as i8;
		}
		vm.native_any_mut::<Raf>(a[0].r().unwrap()).unwrap().pos += n;
		Ok(Value::Int(n as i32))
	});
	fn raf_write(vm: &mut Vm, r: Ref, data: &[u8]) {
		let Some(st) = vm.native_any_mut::<Raf>(r) else { return };
		let end = st.pos + data.len();
		if end > st.buf.len() {
			st.buf.resize(end, 0);
		}
		st.buf[st.pos..end].copy_from_slice(data);
		st.pos = end;
		let (p, b) = (st.path.clone(), st.buf.clone());
		raf_sync(vm, &p, &b);
	}
	reg(vm, raf, "write0", "(I)V", |vm, a| {
		raf_write(vm, a[0].r().unwrap(), &[arg(a, 1).i() as u8]);
		Ok(Value::Void)
	});
	reg(vm, raf, "writeBytes", "([BII)V", |vm, a| {
		let d = byte_range(vm, arg(a, 1).r(), arg(a, 2).i(), arg(a, 3).i());
		if !d.is_empty() {
			raf_write(vm, a[0].r().unwrap(), &d);
		}
		Ok(Value::Void)
	});
	reg(vm, raf, "getFilePointer", "()J", |vm, a| Ok(Value::Long(vm.native_any::<Raf>(a[0].r().unwrap()).map(|s| s.pos as i64).unwrap_or(0))));
	reg(vm, raf, "seek0", "(J)V", |vm, a| {
		let p = arg(a, 1).j().max(0) as usize;
		if let Some(st) = vm.native_any_mut::<Raf>(a[0].r().unwrap()) {
			st.pos = p;
		}
		Ok(Value::Void)
	});
	reg(vm, raf, "length", "()J", |vm, a| Ok(Value::Long(vm.native_any::<Raf>(a[0].r().unwrap()).map(|s| s.buf.len() as i64).unwrap_or(0))));
	reg(vm, raf, "setLength", "(J)V", |vm, a| {
		let n = arg(a, 1).j().max(0) as usize;
		let Some(st) = vm.native_any_mut::<Raf>(a[0].r().unwrap()) else { return Ok(Value::Void) };
		st.buf.resize(n, 0);
		st.pos = st.pos.min(n);
		let (p, b) = (st.path.clone(), st.buf.clone());
		raf_sync(vm, &p, &b);
		Ok(Value::Void)
	});
	reg(vm, raf, "close0", "()V", |vm, a| {
		if let Some(st) = vm.native_any::<Raf>(a[0].r().unwrap()) {
			if st.writable {
				let (p, b) = (st.path.clone(), st.buf.clone());
				raf_sync(vm, &p, &b);
			}
		}
		Ok(Value::Void)
	});

	reg(vm, "java/io/FileDescriptor", "initIDs", "()V", |_, _| Ok(Value::Void));
	reg(vm, "java/io/FileDescriptor", "set", "(I)J", |_, a| Ok(Value::Long(arg(a, 0).i() as i64)));
	let fis = "java/io/FileInputStream";
	reg(vm, fis, "initIDs", "()V", |_, _| Ok(Value::Void));
	reg(vm, fis, "open0", "(Ljava/lang/String;)V", |vm, a| {
		let p = vm.extract_string(arg(a, 1)).replace('/', "\\");
		if let Some(d) = vm.st.vfs_files.get(&p).cloned() {
			vm.set_native(a[0].r().unwrap(), NativeData::Bytes { bytes: Arc::from(d), pos: 0 });
			return Ok(Value::Void);
		}
		// opening (resource validation) costs nothing; the download waits for the first read
		if vm.st.vfs_lazy.contains_key(&p) {
			vm.set_native(a[0].r().unwrap(), NativeData::Any(Box::new(LazyFile { path: p })));
			return Ok(Value::Void);
		}
		Err(vm.throwable("java/io/FileNotFoundException", Some(&format!("{p} (The system cannot find the file specified)"))))
	});
	reg(vm, fis, "read0", "()I", |vm, a| {
		fis_ready(vm, a[0].r().unwrap())?;
		if let Some(NativeData::Bytes { bytes, pos }) = vm.native_mut(a[0].r().unwrap()) {
			if *pos < bytes.len() {
				*pos += 1;
				return Ok(Value::Int(bytes[*pos - 1] as i32));
			}
		}
		Ok(Value::Int(-1))
	});
	reg(vm, fis, "readBytes", "([BII)I", |vm, a| {
		fis_ready(vm, a[0].r().unwrap())?;
		bytes_stream_read(vm, a)
	});
	reg(vm, fis, "available0", "()I", |vm, a| {
		if let Some(l) = vm.native_any::<LazyFile>(a[0].r().unwrap()) {
			return Ok(Value::Int(vm.st.vfs_lazy.get(&l.path).map(|n| *n as i32).unwrap_or(0)));
		}
		Ok(Value::Int(match vm.native(a[0].r().unwrap()) {
			Some(NativeData::Bytes { bytes, pos }) => bytes.len().saturating_sub(*pos) as i32,
			_ => 0,
		}))
	});
	reg(vm, fis, "skip0", "(J)J", |vm, a| {
		fis_ready(vm, a[0].r().unwrap())?;
		let want = arg(a, 1).j().max(0) as usize;
		if let Some(NativeData::Bytes { bytes, pos }) = vm.native_mut(a[0].r().unwrap()) {
			let n = want.min(bytes.len().saturating_sub(*pos));
			*pos += n;
			return Ok(Value::Long(n as i64));
		}
		Ok(Value::Long(0))
	});
	reg(vm, fis, "close0", "()V", |_, _| Ok(Value::Void));
	let fos = "java/io/FileOutputStream";
	reg(vm, fos, "initIDs", "()V", |_, _| Ok(Value::Void));
	reg(vm, fos, "open0", "(Ljava/lang/String;Z)V", |vm, a| {
		let p = vm.extract_string(arg(a, 1)).replace('/', "\\");
		let data = if arg(a, 2).i() != 0 { vm.st.vfs_files.get(&p).cloned().unwrap_or_default() } else { Vec::new() };
		vm.st.vfs_files.insert(p.clone(), data.clone());
		vm.set_native(a[0].r().unwrap(), NativeData::Any(Box::new(FileOut { path: p, data })));
		Ok(Value::Void)
	});
	fn fos_write(vm: &mut Vm, r: Ref, d: &[u8]) {
		let Some(st) = vm.native_any_mut::<FileOut>(r) else { return };
		st.data.extend_from_slice(d);
		let (p, b) = (st.path.clone(), st.data.clone());
		vm.st.vfs_files.insert(p, b);
	}
	reg(vm, fos, "write", "(IZ)V", |vm, a| {
		fos_write(vm, a[0].r().unwrap(), &[arg(a, 1).i() as u8]);
		Ok(Value::Void)
	});
	reg(vm, fos, "writeBytes", "([BIIZ)V", |vm, a| {
		let d = byte_range(vm, arg(a, 1).r(), arg(a, 2).i(), arg(a, 3).i());
		fos_write(vm, a[0].r().unwrap(), &d);
		Ok(Value::Void)
	});
	reg(vm, fos, "close0", "()V", |_, _| Ok(Value::Void));
	stub(vm, "java/io/ByteArrayInputStream", "read", "()I", |vm, a| {
		if let Some(NativeData::Bytes { bytes, pos }) = vm.native_mut(a[0].r().unwrap()) {
			if *pos < bytes.len() {
				*pos += 1;
				return Ok(Value::Int(bytes[*pos - 1] as i32));
			}
		}
		Ok(Value::Int(-1))
	});
	stub(vm, "java/io/ByteArrayInputStream", "available", "()I", |vm, a| {
		Ok(Value::Int(match vm.native(a[0].r().unwrap()) {
			Some(NativeData::Bytes { bytes, pos }) => bytes.len().saturating_sub(*pos) as i32,
			_ => 0,
		}))
	});

	register_zip(vm);
	super::misc::register(vm);
}

fn bytes_stream_read(vm: &mut Vm, a: &[Value]) -> JResult<Value> {
	let (off, len) = (arg(a, 2).i().max(0) as usize, arg(a, 3).i().max(0) as usize);
	let chunk = match vm.native(a[0].r().unwrap()) {
		Some(NativeData::Bytes { bytes, pos }) if *pos < bytes.len() => {
			let n = len.min(bytes.len() - *pos);
			bytes[*pos..*pos + n].to_vec()
		}
		_ => return Ok(Value::Int(-1)),
	};
	let Some(dst) = vm.byte_array_mut(arg(a, 1).r()) else { return Ok(Value::Int(-1)) };
	let n = chunk.len().min(dst.len().saturating_sub(off));
	if n == 0 {
		return Ok(Value::Int(-1));
	}
	for i in 0..n {
		dst[off + i] = chunk[i] as i8;
	}
	if let Some(NativeData::Bytes { pos, .. }) = vm.native_mut(a[0].r().unwrap()) {
		*pos += n;
	}
	Ok(Value::Int(n as i32))
}

fn add_long_field(vm: &mut Vm, r: Ref, name: &str, n: i64) {
	let v = vm.get_field(r, name, "J").j();
	vm.set_field(r, name, "J", Value::Long(v + n));
}

fn register_zip(vm: &mut Vm) {
	reg(vm, "java/util/zip/CRC32", "update", "(II)I", |_, a| Ok(Value::Int(crc32_update(arg(a, 0).i(), &[arg(a, 1).i() as u8]))));
	reg(vm, "java/util/zip/CRC32", "updateBytes", "(I[BII)I", |vm, a| {
		let d = byte_range(vm, arg(a, 1).r(), arg(a, 2).i(), arg(a, 3).i());
		Ok(Value::Int(crc32_update(arg(a, 0).i(), &d)))
	});
	reg(vm, "java/util/zip/CRC32", "updateByteBuffer", "(IJII)I", |vm, a| {
		let s = super::unsafe_mem::unsafe_slice(vm, arg(a, 1).j(), None).map(|s| s.to_vec()).unwrap_or_default();
		let (o, l) = (arg(a, 2).i().max(0) as usize, arg(a, 3).i().max(0) as usize);
		let e = (o + l).min(s.len());
		Ok(Value::Int(crc32_update(arg(a, 0).i(), &s[o.min(e)..e])))
	});
	reg(vm, "java/util/zip/Adler32", "update", "(II)I", |_, a| Ok(Value::Int(adler32_update(arg(a, 0).i(), &[arg(a, 1).i() as u8]))));
	reg(vm, "java/util/zip/Adler32", "updateBytes", "(I[BII)I", |vm, a| {
		let d = byte_range(vm, arg(a, 1).r(), arg(a, 2).i(), arg(a, 3).i());
		Ok(Value::Int(adler32_update(arg(a, 0).i(), &d)))
	});
	reg(vm, "java/util/zip/Adler32", "updateByteBuffer", "(IJII)I", |vm, a| {
		let s = super::unsafe_mem::unsafe_slice(vm, arg(a, 1).j(), None).map(|s| s.to_vec()).unwrap_or_default();
		let (o, l) = (arg(a, 2).i().max(0) as usize, arg(a, 3).i().max(0) as usize);
		let e = (o + l).min(s.len());
		Ok(Value::Int(adler32_update(arg(a, 0).i(), &s[o.min(e)..e])))
	});

	let inf = "java/util/zip/Inflater";
	reg(vm, inf, "initIDs", "()V", |_, _| Ok(Value::Void));
	reg(vm, inf, "init", "(Z)J", |vm, a| {
		let id = vm.st.next_zstream;
		vm.st.next_zstream += 1;
		vm.st.zstreams.insert(id, ZStream::Inflate { nowrap: arg(a, 0).i() != 0, in_chunks: Vec::new(), out: None, out_pos: 0, adler: 1 });
		Ok(Value::Long(id))
	});
	reg(vm, inf, "setDictionary", "(J[BII)V", |_, _| Ok(Value::Void));
	reg(vm, inf, "getAdler", "(J)I", |vm, a| {
		Ok(Value::Int(match vm.st.zstreams.get(&arg(a, 0).j()) {
			Some(ZStream::Inflate { adler, .. }) => *adler,
			_ => 1,
		}))
	});
	reg(vm, inf, "reset", "(J)V", |vm, a| {
		if let Some(ZStream::Inflate { in_chunks, out, out_pos, adler, .. }) = vm.st.zstreams.get_mut(&arg(a, 0).j()) {
			in_chunks.clear();
			*out = None;
			*out_pos = 0;
			*adler = 1;
		}
		Ok(Value::Void)
	});
	reg(vm, inf, "end", "(J)V", |vm, a| {
		vm.st.zstreams.remove(&arg(a, 0).j());
		Ok(Value::Void)
	});
	reg(vm, inf, "inflateBytes", "(J[BII)I", |vm, a| {
		let me = a[0].r().unwrap();
		let id = arg(a, 1).j();
		let (doff, dlen) = (arg(a, 3).i().max(0) as usize, arg(a, 4).i());
		if dlen <= 0 || vm.byte_array(arg(a, 2).r()).is_none() || !vm.st.zstreams.contains_key(&id) {
			return Ok(Value::Int(0));
		}
		let has_out = matches!(vm.st.zstreams.get(&id), Some(ZStream::Inflate { out: Some(_), .. }));
		if !has_out {
			let buf = vm.field_ref(me, "buf", "[B");
			let in_off = vm.get_field(me, "off", "I").i();
			let in_len = vm.get_field(me, "len", "I").i().max(0);
			let chunk = byte_range(vm, buf, in_off, in_len);
			let Some(ZStream::Inflate { nowrap, in_chunks, .. }) = vm.st.zstreams.get_mut(&id) else { return Ok(Value::Int(0)) };
			let nowrap = *nowrap;
			in_chunks.extend_from_slice(&chunk);
			let combined = in_chunks.clone();
			let total = combined.len();
			if total == 0 {
				return Ok(Value::Int(0));
			}
			let header = if nowrap { 0 } else { 2 };
			let consume_all = |vm: &mut Vm| {
				if in_len > 0 {
					vm.set_field(me, "off", "I", Value::Int(in_off + in_len));
					vm.set_field(me, "len", "I", Value::Int(0));
					add_long_field(vm, me, "bytesRead", in_len as i64);
				}
			};
			if total <= header {
				consume_all(vm);
				return Ok(Value::Int(0));
			}
			match inflate_raw_with_consumed(&combined[header..], 0) {
				Ok((output, used)) => {
					let consumed_total = header + used + if nowrap { 0 } else { 4 };
					let prev = total - in_len as usize;
					let from_cur = (consumed_total as i64 - prev as i64).clamp(0, in_len as i64) as i32;
					if in_len > 0 {
						vm.set_field(me, "off", "I", Value::Int(in_off + from_cur));
						vm.set_field(me, "len", "I", Value::Int(in_len - from_cur));
						add_long_field(vm, me, "bytesRead", from_cur as i64);
					}
					let ad = adler32_update(1, &output);
					if let Some(ZStream::Inflate { in_chunks, out, out_pos, adler, .. }) = vm.st.zstreams.get_mut(&id) {
						in_chunks.clear();
						*out = Some(output);
						*out_pos = 0;
						*adler = ad;
					}
				}
				Err(_) => {
					consume_all(vm);
					return Ok(Value::Int(0));
				}
			}
		}
		let (piece, finished) = match vm.st.zstreams.get_mut(&id) {
			Some(ZStream::Inflate { out: Some(o), out_pos, .. }) => {
				let n = (dlen as usize).min(o.len() - *out_pos);
				let p = o[*out_pos..*out_pos + n].to_vec();
				*out_pos += n;
				(p, *out_pos >= o.len())
			}
			_ => (Vec::new(), false),
		};
		let dst = vm.byte_array_mut(arg(a, 2).r()).unwrap();
		let n = piece.len().min(dst.len().saturating_sub(doff));
		for i in 0..n {
			dst[doff + i] = piece[i] as i8;
		}
		add_long_field(vm, me, "bytesWritten", n as i64);
		if finished {
			vm.set_field(me, "finished", "Z", Value::Int(1));
		}
		Ok(Value::Int(n as i32))
	});

	let def = "java/util/zip/Deflater";
	reg(vm, def, "initIDs", "()V", |_, _| Ok(Value::Void));
	reg(vm, def, "init", "(IIZ)J", |vm, a| {
		let id = vm.st.next_zstream;
		vm.st.next_zstream += 1;
		vm.st.zstreams.insert(id, ZStream::Deflate { nowrap: arg(a, 2).i() != 0, in_chunks: Vec::new(), out: None, out_pos: 0, adler: 1, wrote_header: false });
		Ok(Value::Long(id))
	});
	reg(vm, def, "setDictionary", "(J[BII)V", |_, _| Ok(Value::Void));
	reg(vm, def, "getAdler", "(J)I", |vm, a| {
		Ok(Value::Int(match vm.st.zstreams.get(&arg(a, 0).j()) {
			Some(ZStream::Deflate { adler, .. }) => *adler,
			_ => 1,
		}))
	});
	reg(vm, def, "reset", "(J)V", |vm, a| {
		if let Some(ZStream::Deflate { in_chunks, out, out_pos, adler, wrote_header, .. }) = vm.st.zstreams.get_mut(&arg(a, 0).j()) {
			in_chunks.clear();
			*out = None;
			*out_pos = 0;
			*adler = 1;
			*wrote_header = false;
		}
		Ok(Value::Void)
	});
	reg(vm, def, "end", "(J)V", |vm, a| {
		vm.st.zstreams.remove(&arg(a, 0).j());
		Ok(Value::Void)
	});
	reg(vm, def, "deflateBytes", "(J[BIII)I", |vm, a| {
		let me = a[0].r().unwrap();
		let id = arg(a, 1).j();
		let (doff, dlen, flush) = (arg(a, 3).i().max(0) as usize, arg(a, 4).i(), arg(a, 5).i());
		if dlen <= 0 || vm.byte_array(arg(a, 2).r()).is_none() || !vm.st.zstreams.contains_key(&id) {
			return Ok(Value::Int(0));
		}
		let buf = vm.field_ref(me, "buf", "[B");
		let in_off = vm.get_field(me, "off", "I").i();
		let in_len = vm.get_field(me, "len", "I").i();
		let finish = vm.get_field(me, "finish", "Z").i() != 0;
		if buf.is_some() && in_len > 0 {
			let chunk = byte_range(vm, buf, in_off, in_len);
			if let Some(ZStream::Deflate { in_chunks, adler, .. }) = vm.st.zstreams.get_mut(&id) {
				*adler = adler32_update(*adler, &chunk);
				in_chunks.extend_from_slice(&chunk);
			}
			vm.set_field(me, "off", "I", Value::Int(in_off + in_len));
			vm.set_field(me, "len", "I", Value::Int(0));
			add_long_field(vm, me, "bytesRead", in_len as i64);
		}
		let Some(ZStream::Deflate { nowrap, in_chunks, out, out_pos, adler, wrote_header }) = vm.st.zstreams.get_mut(&id) else {
			return Ok(Value::Int(0));
		};
		let drained = out.as_ref().is_none_or(|o| *out_pos >= o.len());
		if drained {
			if finish || flush == 2 || flush == 3 {
				let raw = std::mem::take(in_chunks);
				let mut o = Vec::new();
				if !*nowrap && !*wrote_header {
					o.extend_from_slice(&[0x78, 0x01]);
					*wrote_header = true;
				}
				o.extend_from_slice(&deflate_stored(&raw));
				if !*nowrap && finish {
					o.extend_from_slice(&(*adler as u32).to_be_bytes());
				}
				*out = Some(o);
				*out_pos = 0;
			} else {
				return Ok(Value::Int(0));
			}
		}
		let o = out.as_ref().unwrap();
		let n0 = (dlen as usize).min(o.len() - *out_pos);
		let piece = o[*out_pos..*out_pos + n0].to_vec();
		*out_pos += n0;
		let done = *out_pos >= o.len();
		let dst = vm.byte_array_mut(arg(a, 2).r()).unwrap();
		let n = piece.len().min(dst.len().saturating_sub(doff));
		for i in 0..n {
			dst[doff + i] = piece[i] as i8;
		}
		add_long_field(vm, me, "bytesWritten", n as i64);
		if finish && done {
			vm.set_field(me, "finished", "Z", Value::Int(1));
		}
		Ok(Value::Int(n as i32))
	});
	let _ = NULL;
}

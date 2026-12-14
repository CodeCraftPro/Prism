use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use anyhow::{Context, Result};
use jpeg_decoder::Decoder;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JpegMetaResult {
    pub p: String,
    pub w: u32,
    pub h: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub c: Option<u64>,
    #[serde(default)]
    pub t: Vec<String>,
    #[serde(default)]
    pub has_preview: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pw: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ph: Option<u32>,
    /// True when Rust parsed all needed header metadata (dimensions, EXIF date/orientation)
    /// and Node does NOT need to re-open with exifr (false when XMP/IPTC or unsupported format).
    #[serde(default)]
    pub complete: bool,
}

fn read_u16(b: &[u8], off: usize, le: bool) -> Option<u16> {
    let s = b.get(off..off + 2)?;
    Some(if le { u16::from_le_bytes([s[0], s[1]]) } else { u16::from_be_bytes([s[0], s[1]]) })
}

fn read_u32(b: &[u8], off: usize, le: bool) -> Option<u32> {
    let s = b.get(off..off + 4)?;
    Some(if le {
        u32::from_le_bytes([s[0], s[1], s[2], s[3]])
    } else {
        u32::from_be_bytes([s[0], s[1], s[2], s[3]])
    })
}

/// Parses `"YYYY:MM:DD HH:MM:SS"` into UTC-ish Unix milliseconds (matching Date.parse local/ISO).
fn parse_exif_datetime_ms(s: &str) -> Option<u64> {
    let s = s.trim_matches(|c: char| c == '\0' || c.is_whitespace());
    if s.len() < 10 {
        return None;
    }
    let bytes = s.as_bytes();
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: i64 = s.get(5..7)?.parse().ok()?;
    let d: i64 = s.get(8..10)?.parse().ok()?;
    if !(1900..=2100).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let (hh, mm, ss): (i64, i64, i64) = if bytes.len() >= 19 {
        (
            s.get(11..13).and_then(|v| v.parse().ok()).unwrap_or(12),
            s.get(14..16).and_then(|v| v.parse().ok()).unwrap_or(0),
            s.get(17..19).and_then(|v| v.parse().ok()).unwrap_or(0),
        )
    } else {
        (12, 0, 0)
    };

    // Howard Hinnant civil-from-days / days-from-civil algorithm
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let secs = days * 86400 + hh.clamp(0, 23) * 3600 + mm.clamp(0, 59) * 60 + ss.clamp(0, 59);
    if secs > 0 { Some((secs as u64) * 1000) } else { None }
}

struct ExifHeaderInfo {
    orientation: u16,
    created_ms: Option<u64>,
    tags: Vec<String>,
}

fn parse_tiff_exif(tiff: &[u8]) -> ExifHeaderInfo {
    let mut out = ExifHeaderInfo {
        orientation: 1,
        created_ms: None,
        tags: Vec::new(),
    };
    if tiff.len() < 8 {
        return out;
    }
    let le = match &tiff[0..2] {
        b"II" => true,
        b"MM" => false,
        _ => return out,
    };
    if read_u16(tiff, 2, le) != Some(42) {
        return out;
    }
    let Some(ifd0) = read_u32(tiff, 4, le).map(|v| v as usize) else { return out };
    let mut exif_ifd: Option<usize> = None;
    let mut date_modify: Option<u64> = None;

    let read_ifd_str = |count: usize, val_off: usize| -> Option<String> {
        if count == 0 || count > 256 || val_off + count > tiff.len() {
            return None;
        }
        String::from_utf8(tiff[val_off..val_off + count].to_vec()).ok()
    };

    if let Some(n) = read_u16(tiff, ifd0, le).map(|v| v as usize) {
        if n <= 512 && ifd0 + 2 + n * 12 <= tiff.len() {
            for idx in 0..n {
                let e = ifd0 + 2 + idx * 12;
                let tag = read_u16(tiff, e, le).unwrap_or(0);
                let typ = read_u16(tiff, e + 2, le).unwrap_or(0);
                let cnt = read_u32(tiff, e + 4, le).unwrap_or(0) as usize;
                let val = read_u32(tiff, e + 8, le).unwrap_or(0) as usize;
                match tag {
                    0x0112 => {
                        if let Some(o) = read_u16(tiff, e + 8, le) {
                            if (1..=8).contains(&o) {
                                out.orientation = o;
                            }
                        }
                    }
                    0x0132 if typ == 2 => {
                        if let Some(s) = read_ifd_str(cnt, val) {
                            date_modify = parse_exif_datetime_ms(&s);
                        }
                    }
                    0x8769 => {
                        exif_ifd = Some(val);
                    }
                    0x9C9E if typ == 1 && cnt >= 2 && cnt <= 4096 && val + cnt <= tiff.len() => {
                        // XPKeywords: UTF-16LE semicolon-separated
                        let units: Vec<u16> = tiff[val..val + cnt]
                            .chunks_exact(2)
                            .map(|c| u16::from_le_bytes([c[0], c[1]]))
                            .take_while(|&u| u != 0)
                            .collect();
                        let s = String::from_utf16_lossy(&units);
                        for kw in s.split([';', ',']).map(str::trim).filter(|k| !k.is_empty()) {
                            out.tags.push(kw.to_string());
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    if let Some(eifd) = exif_ifd {
        if let Some(n) = read_u16(tiff, eifd, le).map(|v| v as usize) {
            if n <= 512 && eifd + 2 + n * 12 <= tiff.len() {
                for idx in 0..n {
                    let e = eifd + 2 + idx * 12;
                    let tag = read_u16(tiff, e, le).unwrap_or(0);
                    let typ = read_u16(tiff, e + 2, le).unwrap_or(0);
                    let cnt = read_u32(tiff, e + 4, le).unwrap_or(0) as usize;
                    let val = read_u32(tiff, e + 8, le).unwrap_or(0) as usize;
                    if (tag == 0x9003 || tag == 0x9004) && typ == 2 {
                        if let Some(s) = read_ifd_str(cnt, val) {
                            if let Some(ms) = parse_exif_datetime_ms(&s) {
                                out.created_ms = Some(ms);
                                if tag == 0x9003 {
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if out.created_ms.is_none() {
        out.created_ms = date_modify;
    }
    out
}

fn extract_non_jpeg_dims(buf: &[u8]) -> Option<(u32, u32)> {
    if buf.len() >= 24 && &buf[0..4] == b"\x89PNG" {
        let w = u32::from_be_bytes([buf[16], buf[17], buf[18], buf[19]]);
        let h = u32::from_be_bytes([buf[20], buf[21], buf[22], buf[23]]);
        return Some((w, h));
    }
    if buf.len() >= 10 && (&buf[0..6] == b"GIF87a" || &buf[0..6] == b"GIF89a") {
        let w = u16::from_le_bytes([buf[6], buf[7]]) as u32;
        let h = u16::from_le_bytes([buf[8], buf[9]]) as u32;
        return Some((w, h));
    }
    if buf.len() >= 26 && &buf[0..2] == b"BM" {
        let w = i32::from_le_bytes([buf[18], buf[19], buf[20], buf[21]]).unsigned_abs();
        let h = i32::from_le_bytes([buf[22], buf[23], buf[24], buf[25]]).unsigned_abs();
        return Some((w, h));
    }
    if buf.len() >= 30 && &buf[0..4] == b"RIFF" && &buf[8..12] == b"WEBP" {
        match &buf[12..16] {
            b"VP8X" => {
                let w = 1 + (buf[24] as u32 | ((buf[25] as u32) << 8) | ((buf[26] as u32) << 16));
                let h = 1 + (buf[27] as u32 | ((buf[28] as u32) << 8) | ((buf[29] as u32) << 16));
                return Some((w, h));
            }
            b"VP8 " => {
                let w = (u16::from_le_bytes([buf[26], buf[27]]) & 0x3fff) as u32;
                let h = (u16::from_le_bytes([buf[28], buf[29]]) & 0x3fff) as u32;
                return Some((w, h));
            }
            b"VP8L" => {
                let b0 = buf[21] as u32;
                let b1 = buf[22] as u32;
                let b2 = buf[23] as u32;
                let b3 = buf[24] as u32;
                let w = 1 + (((b1 & 0x3f) << 8) | b0);
                let h = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
                return Some((w, h));
            }
            _ => {}
        }
    }
    None
}

pub fn extract_jpeg_metadata(path: &Path) -> Result<JpegMetaResult> {
    const MAX_READ_BYTES: usize = 64 * 1024;

    let file = File::open(path).context("Failed to open file")?;
    let metadata = file.metadata()?;
    let file_size = metadata.len() as usize;
    if file_size == 0 {
        anyhow::bail!("Empty file");
    }

    let read_len = MAX_READ_BYTES.min(file_size);
    let mut buf = vec![0u8; read_len];
    let mut reader = BufReader::new(file);
    reader.read_exact(&mut buf).context("Failed to read file header")?;

    // Fast path for PNG / GIF / BMP / WebP
    if !(buf.len() >= 2 && buf[0] == 0xFF && buf[1] == 0xD8) {
        if let Some((w, h)) = extract_non_jpeg_dims(&buf) {
            // Check if PNG/WebP embeds XMP/eXIf text chunks so Node fallback can extract tags if present
            let has_xmp = buf.windows(4).any(|win| win == b"XMP " || win == b"iTXt" || win == b"eXIf");
            return Ok(JpegMetaResult {
                p: path.to_string_lossy().into_owned(),
                w,
                h,
                c: None,
                t: Vec::new(),
                has_preview: false,
                pw: None,
                ph: None,
                complete: !has_xmp,
            });
        }
        anyhow::bail!("Unsupported format for fast Rust header parser");
    }

    let mut width = 0u32;
    let mut height = 0u32;
    let mut orientation = 1u16;
    let mut created_ms: Option<u64> = None;
    let mut tags = Vec::new();
    let mut has_preview = false;
    let mut has_xmp_or_iptc = false;

    let mut i = 2;
    while i + 3 < buf.len() {
        if buf[i] != 0xFF {
            i += 1;
            continue;
        }
        let marker = buf[i + 1];
        if marker == 0xDA {
            break;
        }
        if marker == 0xD8 || marker == 0xD9 {
            i += 2;
            continue;
        }
        if i + 3 >= buf.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([buf[i + 2], buf[i + 3]]) as usize;
        if seg_len < 2 || i + 2 + seg_len > buf.len() {
            break;
        }
        let segment_start = i + 4;
        let segment_end = i + 2 + seg_len;

        match marker {
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF => {
                if segment_end >= segment_start + 5 {
                    height = u16::from_be_bytes([buf[segment_start + 1], buf[segment_start + 2]]) as u32;
                    width = u16::from_be_bytes([buf[segment_start + 3], buf[segment_start + 4]]) as u32;
                }
            }
            0xE1 => {
                let seg = &buf[segment_start..segment_end];
                if seg.starts_with(b"Exif\0\0") {
                    let exif = parse_tiff_exif(&seg[6..]);
                    orientation = exif.orientation;
                    if exif.created_ms.is_some() {
                        created_ms = exif.created_ms;
                    }
                    if !exif.tags.is_empty() {
                        tags = exif.tags;
                    }
                } else if seg.starts_with(b"http://ns.adobe.com/xap/1.0/\0") {
                    has_xmp_or_iptc = true;
                }
            }
            0xE2 => {
                if segment_end >= segment_start + 4 && &buf[segment_start..segment_start + 4] == b"MPF\0" {
                    has_preview = true;
                }
            }
            0xED => {
                // APP13 Photoshop / IPTC
                has_xmp_or_iptc = true;
            }
            _ => {}
        }
        i += 2 + seg_len;
    }

    if width == 0 || height == 0 {
        let mut decoder = Decoder::new(BufReader::new(&buf[..]));
        let _ = decoder.read_info();
        if let Some(info) = decoder.info() {
            width = info.width as u32;
            height = info.height as u32;
        }
    }

    // Apply EXIF orientation 5..8 dimension swap so masonry aspect ratio matches rotated thumbnails
    if (5..=8).contains(&orientation) && width > 0 && height > 0 {
        std::mem::swap(&mut width, &mut height);
    }

    Ok(JpegMetaResult {
        p: path.to_string_lossy().into_owned(),
        w: width,
        h: height,
        c: created_ms,
        t: tags,
        has_preview,
        pw: None,
        ph: None,
        complete: !has_xmp_or_iptc && width > 0 && height > 0,
    })
}

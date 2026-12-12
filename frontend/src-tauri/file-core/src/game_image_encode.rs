use image::codecs::{jpeg::JpegEncoder, png::PngDecoder, webp::WebPEncoder};
use image::{ColorType, ImageDecoder, ImageEncoder};
use std::io::Cursor;

pub const INPUT_LIMIT: usize = 64 * 1024 * 1024;
const PIXEL_BUFFER_LIMIT: u64 = 256 * 1024 * 1024;

pub fn encode(png: &[u8], formats: &str) -> Result<Vec<u8>, String> {
    let (webp, jpeg) = match formats {
        "webp" => (true, false),
        "jpeg" => (false, true),
        "webp,jpeg" => (true, true),
        _ => return Err("图片转换格式无效".into()),
    };
    if png.is_empty() || png.len() > INPUT_LIMIT {
        return Err("图片超出转换大小限制，请选择原样 PNG".into());
    }

    let failure = |error: image::ImageError| format!("图片转换失败：{error}");
    let mut decoder = PngDecoder::new(Cursor::new(png)).map_err(failure)?;
    let (width, height) = decoder.dimensions();
    let color = decoder.color_type();
    if decoder.is_apng().map_err(failure)?
        || matches!(color, ColorType::L16 | ColorType::La16 | ColorType::Rgb16 | ColorType::Rgba16)
    {
        return Err("动画或 16 位 PNG 请原样导出，以保留帧和位深".into());
    }
    if decoder.total_bytes() > PIXEL_BUFFER_LIMIT {
        return Err("图片像素超出转换大小限制，请选择原样 PNG".into());
    }
    let profile = decoder.icc_profile().map_err(failure)?;
    let exif = decoder.exif_metadata().map_err(failure)?;
    if profile.is_none() && decoder.gamma_value().map_err(failure)?.is_some_and(|gamma| (gamma - 0.45455).abs() > 0.00001) {
        return Err("原图使用非标准伽马且没有 ICC，请选择原样 PNG 保留色彩".into());
    }
    if webp && profile.as_ref().is_some_and(|icc| icc.get(16..20) == Some(b"GRAY")) {
        return Err("WebP 不能原样携带灰度 ICC 配置，请选择原样 PNG".into());
    }

    let mut pixels = vec![0; decoder.total_bytes() as usize];
    decoder.read_image(&mut pixels).map_err(failure)?;

    // Little-endian WebP and JPEG lengths, followed by the encoded files in that order.
    let mut response = vec![0; 8];
    if webp {
        let mut encoder = WebPEncoder::new_lossless(&mut response);
        if let Some(icc) = profile.as_ref() {
            encoder.set_icc_profile(icc.clone()).map_err(|error| error.to_string())?;
        }
        if let Some(exif) = exif.as_ref() {
            encoder.set_exif_metadata(exif.clone()).map_err(|error| error.to_string())?;
        }
        encoder.encode(&pixels, width, height, color.into()).map_err(failure)?;
    }
    let jpeg_start = response.len();
    if jpeg {
        let jpeg_color = if color.has_alpha() {
            flatten_on_white(&mut pixels, color.channel_count() as usize);
            if color == ColorType::La8 { ColorType::L8 } else { ColorType::Rgb8 }
        } else {
            color
        };
        // image's encoder uses 1×1 sampling for every channel.
        let mut encoder = JpegEncoder::new_with_quality(&mut response, 100);
        if let Some(icc) = profile {
            encoder.set_icc_profile(icc).map_err(|error| error.to_string())?;
        }
        if let Some(exif) = exif {
            encoder.set_exif_metadata(exif).map_err(|error| error.to_string())?;
        }
        encoder.encode(&pixels, width, height, jpeg_color.into()).map_err(failure)?;
    }
    let webp_length = u32::try_from(jpeg_start - 8).map_err(|_| "WebP 文件过大")?;
    let jpeg_length = u32::try_from(response.len() - jpeg_start).map_err(|_| "JPEG 文件过大")?;
    response[..4].copy_from_slice(&webp_length.to_le_bytes());
    response[4..8].copy_from_slice(&jpeg_length.to_le_bytes());
    Ok(response)
}

fn flatten_on_white(pixels: &mut Vec<u8>, channels: usize) {
    let mut output = 0;
    for start in (0..pixels.len()).step_by(channels) {
        let alpha = u16::from(pixels[start + channels - 1]);
        for channel in 0..channels - 1 {
            let value = u16::from(pixels[start + channel]);
            pixels[output] = ((value * alpha + 255 * (255 - alpha) + 127) / 255) as u8;
            output += 1;
        }
    }
    pixels.truncate(output);
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{codecs::png::PngEncoder, ExtendedColorType, ImageFormat};

    #[test]
    fn multiple_formats_preserve_webp_pixels_and_jpeg_sampling() {
        let pixels = [19, 113, 37, 0, 79, 129, 223, 32, 15, 19, 183, 128, 147, 101, 91, 255];
        let mut png = Vec::new();
        PngEncoder::new(&mut png).write_image(&pixels, 2, 2, ExtendedColorType::Rgba8).unwrap();

        let combined = encode(&png, "webp,jpeg").unwrap();
        let webp_end = 8 + u32::from_le_bytes(combined[..4].try_into().unwrap()) as usize;
        assert_eq!(combined.len() - webp_end, u32::from_le_bytes(combined[4..8].try_into().unwrap()) as usize);
        let decoded = image::load_from_memory_with_format(&combined[8..webp_end], ImageFormat::WebP).unwrap().into_rgba8();
        assert_eq!(decoded.dimensions(), (2, 2));
        assert_eq!(decoded.as_raw(), &pixels);
        let jpeg = &combined[webp_end..];
        let frame = jpeg.windows(2).position(|pair| pair == [0xff, 0xc0]).unwrap();
        assert_eq!(jpeg[frame + 9], 3);
        assert_eq!([jpeg[frame + 11], jpeg[frame + 14], jpeg[frame + 17]], [0x11; 3]);
    }

    #[test]
    fn cannot_silently_lower_sixteen_bit_precision() {
        let mut png = Vec::new();
        let pixels = [13u16, 33, 455].map(u16::to_ne_bytes).concat();
        PngEncoder::new(&mut png).write_image(&pixels, 1, 1, ExtendedColorType::Rgb16).unwrap();
        assert!(encode(&png, "webp").unwrap_err().contains("16 位"));
        assert!(encode(&png, "jpeg").unwrap_err().contains("16 位"));
    }
}

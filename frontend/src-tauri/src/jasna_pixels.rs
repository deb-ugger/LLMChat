use image::RgbImage;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Deserialize)]
pub struct PixelRequest {
    pub id: String,
    pub source: String,
    pub output: String,
    pub boxes: Vec<[u32; 4]>,
    pub reference: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegionPixels {
    pub width: u32,
    pub height: u32,
    pub mean_abs: f64,
    pub changed_frac: f64,
    pub changed: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PixelComparison {
    pub regions: Vec<RegionPixels>,
    pub whole_mean: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference: Option<ReferenceComparison>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceComparison {
    masked_pixels: usize,
    outside_pixels: usize,
    outside_changed_pixels: usize,
    masked_rgb: ErrorPair,
    interior_gradient: ErrorPair,
    boundary_gradient: ErrorPair,
}

#[derive(Debug, Serialize)]
struct ErrorPair {
    samples: usize,
    input: Option<f64>,
    output: Option<f64>,
}

#[derive(Default)]
struct AbsoluteErrors {
    samples: usize,
    sums: [u64; 2],
}

impl AbsoluteErrors {
    fn record(&mut self, input: [i16; 3], output: [i16; 3]) {
        self.samples += 1;
        for (sum, difference) in self.sums.iter_mut().zip([input, output]) {
            *sum += difference.iter().map(|d| u64::from(d.unsigned_abs())).sum::<u64>();
        }
    }

    fn means(self) -> ErrorPair {
        let [input, output] = self.sums.map(|sum|
            (self.samples > 0).then(|| sum as f64 / (3.0 * self.samples as f64)));
        ErrorPair { samples: self.samples, input, output }
    }
}
#[derive(Debug, Serialize)]
pub struct PixelOutcome {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comparison: Option<PixelComparison>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[cfg(not(test))]
#[tauri::command]
pub async fn compare_jasna_regions(requests: Vec<PixelRequest>) -> Result<Vec<PixelOutcome>, String> {
    tauri::async_runtime::spawn_blocking(move || compare_batch(&requests))
        .await.map_err(|error| format!("蒙版像素对照失败：{error}"))
}

fn read_rgb(path: &str) -> Result<RgbImage, String> {
    // Drop alpha without compositing: transparent pixels retain their stored RGB.
    image::open(path).map(|image| image.to_rgb8())
        .map_err(|error| format!("无法解码图片 {path}：{error}"))
}

pub fn compare_batch(requests: &[PixelRequest]) -> Vec<PixelOutcome> {
    // A selected image's configurations share one original decode. Outputs are
    // decoded sequentially and released after each comparison.
    let mut sources = HashMap::new();
    requests.iter().map(|request| {
        let source = sources.entry(&request.source).or_insert_with(|| read_rgb(&request.source));
        let result = source.as_ref().map_err(Clone::clone).and_then(|source| {
            let output = read_rgb(&request.output)?;
            let mut comparison = compare_rgb(source, &output, &request.boxes)?;
            if let Some(path) = &request.reference {
                let reference = read_rgb(path)?;
                comparison.reference = Some(compare_reference(source, &output, &reference, &request.boxes)?);
            }
            Ok::<_, String>(comparison)
        });
        match result {
            Ok(comparison) => PixelOutcome { id: request.id.clone(), comparison: Some(comparison), error: None },
            Err(error) => PixelOutcome { id: request.id.clone(), comparison: None, error: Some(error) },
        }
    }).collect()
}

fn compare_rgb(source: &RgbImage, output: &RgbImage, boxes: &[[u32; 4]]) -> Result<PixelComparison, String> {
    if source.dimensions() != output.dimensions() {
        return Err(format!("尺寸不一致：原图 {}×{}，结果 {}×{}；未纳入蒙版对照",
            source.width(), source.height(), output.width(), output.height()));
    }
    let (width, height) = source.dimensions();
    let mut regions = Vec::with_capacity(boxes.len());
    for (index, &[left, top, right, bottom]) in boxes.iter().enumerate() {
        if left >= right || top >= bottom || right > width || bottom > height {
            return Err(format!("第 {} 框坐标无效或超出图片范围；未纳入蒙版对照", index + 1));
        }
        let mut sum = 0u64;
        let mut changed_pixels = 0u64;
        for y in top..bottom {
            for x in left..right {
                let before = source.get_pixel(x, y).0;
                let after = output.get_pixel(x, y).0;
                let diff = std::array::from_fn::<_, 3, _>(|channel| before[channel].abs_diff(after[channel]));
                sum += diff.iter().map(|&value| u64::from(value)).sum::<u64>();
                changed_pixels += u64::from(diff.iter().any(|&value| value > 8));
            }
        }
        let pixels = u64::from(right - left) * u64::from(bottom - top);
        regions.push(RegionPixels {
            width: right - left, height: bottom - top,
            mean_abs: sum as f64 / (pixels * 3) as f64,
            changed_frac: changed_pixels as f64 / pixels as f64,
            // Tiny changes <=8 still count as changed when meanAbs >0.
            changed: sum != 0,
        });
    }
    let total: u64 = source.as_raw().iter().zip(output.as_raw())
        .map(|(&before, &after)| u64::from(before.abs_diff(after))).sum();
    Ok(PixelComparison { regions, whole_mean: total as f64 / source.as_raw().len() as f64, reference: None })
}

// The caller has validated the output dimensions and box coordinates.
fn compare_reference(source: &RgbImage, output: &RgbImage, reference: &RgbImage,
                     boxes: &[[u32; 4]]) -> Result<ReferenceComparison, String> {
    if reference.dimensions() != source.dimensions() {
        return Err(format!("干净参考图尺寸 {}×{}，需要 {}×{}，请使用同一张图的对齐参考",
            reference.width(), reference.height(), source.width(), source.height()));
    }
    let width = source.width() as usize;
    let mut mask = vec![false; source.as_raw().len() / 3];
    for &[left, top, right, bottom] in boxes {
        for y in top..bottom {
            let row = y as usize * width;
            mask[row + left as usize..row + right as usize].fill(true);
        }
    }
    let residual = |image: &RgbImage, i: usize| -> [i16; 3] {
        std::array::from_fn(|c| i16::from(image.as_raw()[3*i+c]) - i16::from(reference.as_raw()[3*i+c]))
    };
    let mut rgb = AbsoluteErrors::default();
    let mut interior = AbsoluteErrors::default();
    let mut boundary = AbsoluteErrors::default();
    let mut outside_changed_pixels = 0;
    for (i, &inside) in mask.iter().enumerate() {
        if !inside {
            outside_changed_pixels += usize::from(source.as_raw()[3*i..3*i+3] != output.as_raw()[3*i..3*i+3]);
            continue;
        }
        let input_here = residual(source, i);
        let output_here = residual(output, i);
        rgb.record(input_here, output_here);
        // Count each right/down interior pair once. Examine all four directions
        // at boundaries so the left and top edges of the mask are included.
        let x = i % width;
        let adjacent = [
            ((x + 1 < width).then_some(i+1), true),
            ((i + width < mask.len()).then_some(i+width), true),
            (i.checked_sub(1).filter(|_| x > 0), false),
            (i.checked_sub(width), false),
        ];
        for (neighbor, forward) in adjacent {
            let Some(j) = neighbor else { continue };
            let errors = if !mask[j] { &mut boundary } else if forward { &mut interior } else { continue };
            let input_there = residual(source, j);
            let output_there = residual(output, j);
            errors.record(std::array::from_fn(|c| input_here[c] - input_there[c]),
                          std::array::from_fn(|c| output_here[c] - output_there[c]));
        }
    }
    Ok(ReferenceComparison { masked_pixels: rgb.samples, outside_pixels: mask.len() - rgb.samples,
        outside_changed_pixels, masked_rgb: rgb.means(), interior_gradient: interior.means(),
        boundary_gradient: boundary.means() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, Rgba, RgbaImage};

    #[test]
    fn reference_uses_union_and_signed_differences_across_edges() {
        let clean = RgbImage::new(4, 3);
        let input = RgbImage::from_pixel(4, 3, Rgb([5; 3]));
        let mut output = clean.clone();
        output.put_pixel(1, 1, Rgb([20; 3]));
        output.put_pixel(0, 0, Rgb([8; 3]));
        let stats = compare_reference(&input, &output, &clean, &[[1,1,3,2], [1,1,2,2]]).unwrap();
        assert_eq!((stats.masked_pixels, stats.outside_pixels, stats.outside_changed_pixels), (2,10,10));
        assert_eq!(stats.masked_rgb.input, Some(5.0));
        assert_eq!(stats.masked_rgb.output, Some(10.0));
        assert_eq!(stats.interior_gradient.samples, 1);
        assert_eq!(stats.interior_gradient.input, Some(0.0));
        assert_eq!(stats.interior_gradient.output, Some(20.0));
        assert_eq!(stats.boundary_gradient.samples, 6);
        assert_eq!(stats.boundary_gradient.output, Some(10.0));
        let full = compare_reference(&input, &clean, &clean, &[[0,0,4,3]]).unwrap();
        assert_eq!(full.masked_rgb.output, Some(0.0));
        assert_eq!(full.boundary_gradient.output, None);
        assert_eq!(full.outside_pixels, 0);
        assert!(compare_reference(&input, &clean, &RgbImage::new(1,1), &[]).is_err());
    }

    #[test]
    fn threshold_is_strict_and_small_changes_still_count() {
        let source = RgbImage::new(2, 1);
        let output = RgbImage::from_fn(2, 1, |x, _| Rgb([if x == 0 { 8 } else { 9 }, 0, 0]));
        let result = compare_rgb(&source, &output, &[[0,0,2,1], [0,0,1,1]]).unwrap();
        assert_eq!(result.regions[0].mean_abs, 17.0 / 6.0);
        assert_eq!(result.regions[0].changed_frac, 0.5);
        assert!(result.regions[1].changed);
        assert_eq!(result.regions[1].changed_frac, 0.0);
    }

    #[test]
    fn masks_are_independent_and_whole_mean_is_not_the_verdict() {
        let source = RgbImage::new(3, 1);
        let mut output = source.clone();
        output.put_pixel(2, 0, Rgb([30,0,0]));
        let result = compare_rgb(&source, &output, &[[0,0,1,1], [2,0,3,1]]).unwrap();
        assert!(!result.regions[0].changed);
        assert!(result.regions[1].changed);
        assert_eq!(result.whole_mean, 30.0 / 9.0);
    }

    #[test]
    fn transparent_rgb_is_not_discarded_or_composited() {
        let source = RgbaImage::from_pixel(1, 1, Rgba([80,90,100,0]));
        let before = image::DynamicImage::ImageRgba8(source).to_rgb8();
        let unchanged = RgbImage::from_pixel(1, 1, Rgb([80,90,100]));
        let result = compare_rgb(&before, &unchanged, &[[0,0,1,1]]).unwrap();
        assert_eq!(result.regions[0].mean_abs, 0.0);
        assert_eq!(result.regions[0].changed_frac, 0.0);
        assert!(!result.regions[0].changed);
    }

    #[test]
    fn mismatched_dimensions_and_invalid_boxes_are_errors() {
        let image = RgbImage::new(2, 2);
        assert!(compare_rgb(&image, &RgbImage::new(3,2), &[]).unwrap_err().contains("尺寸不一致"));
        for box_ in [[0,0,0,1], [0,0,3,1]] {
            assert!(compare_rgb(&image, &image, &[box_]).is_err());
        }
    }
}

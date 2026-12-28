//! Pictures: reading and writing PNG, and drawing them small the way Java2D does.
use std::io::Cursor;

pub struct Image {
    pub width: usize,
    pub height: usize,
    /// ARGB, row by row, as stored in the file.
    pub pixels: Vec<u32>,
    /// Java takes grey pictures for linear light and converts them when they are drawn; those without transparency only when single pixels are read.
    grey: bool,
    transparent: bool,
}

fn linear_to_srgb(c: u32) -> u32 {
    let light = |v: u32| {
        let v = v as f64 / 255.0;
        let v = if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
        (v * 255.0 + 0.5) as u32
    };
    c & 0xFF000000 | light(c >> 16 & 255) << 16 | light(c >> 8 & 255) << 8 | light(c & 255)
}

impl Image {
    pub fn read(data: &[u8]) -> Option<Image> {
        let mut decoder = png::Decoder::new(Cursor::new(data));
        decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = decoder.read_info().ok()?;
        let whole = matches!(reader.info().color_type, png::ColorType::Grayscale | png::ColorType::GrayscaleAlpha) && reader.info().bit_depth as u8 >= 8;
        let mut data = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut data).ok()?;
        let pack = |r: u8, g: u8, b: u8, a: u8| (a as u32) << 24 | (r as u32) << 16 | (g as u32) << 8 | b as u32;
        let n = info.color_type.samples();
        let pixels = data[..info.buffer_size()]
            .chunks_exact(n)
            .map(|p| match n {
                1 => pack(p[0], p[0], p[0], 255),
                2 => pack(p[0], p[0], p[0], p[1]),
                3 => pack(p[0], p[1], p[2], 255),
                _ => pack(p[0], p[1], p[2], p[3]),
            })
            .collect();
        Some(Image { width: info.width as usize, height: info.height as usize, pixels, grey: whole, transparent: n == 2 })
    }

    /// What Java's getRGB returns.
    pub fn rgb(&self, x: usize, y: usize) -> u32 {
        let c = self.pixels[y * self.width + x];
        if self.grey { linear_to_srgb(c) } else { c }
    }

    pub fn part(&self, x: usize, y: usize, width: usize, height: usize) -> Option<Image> {
        if width == 0 || height == 0 || x + width > self.width || y + height > self.height {
            return None;
        }
        let pixels = (0..width * height).map(|i| self.pixels[(y + i / width) * self.width + x + i % width]).collect();
        Some(Image { width, height, pixels, grey: self.grey, transparent: self.transparent })
    }

    pub fn from_pixels(width: usize, height: usize, pixels: Vec<u32>) -> Image {
        Image { width, height, pixels, grey: false, transparent: true }
    }

    /// Draws the first square of a picture in another size, like Graphics2D: larger ones with four pixels for each.
    pub fn square(&self, size: usize) -> Vec<u32> {
        let (side, high) = (self.width, self.width.min(self.height));
        let at = |x: usize, y: usize| {
            let c = self.pixels[y * self.width + x];
            premultiply(if self.grey && self.transparent { linear_to_srgb(c) } else { c })
        };
        (0..size * size)
            .map(|i| {
                let (x, y) = (i % size, i / size);
                if side <= size {
                    return straighten(at((2 * x + 1) * side / (2 * size), (2 * y + 1) * high / (2 * size)));
                }
                // position of the first of the four, and how far it is to the next in 1/256
                let place = |v: usize, from: usize| {
                    let p = ((2 * v + 1) * from * 256 / (2 * size)) as i64 - 128;
                    let first = p.div_euclid(256);
                    ((first.max(0) as usize).min(from - 1), ((first + 1).max(0) as usize).min(from - 1), p.rem_euclid(256) as i32)
                };
                let ((x0, x1, fx), (y0, y1, fy)) = (place(x, side), place(y, high));
                let four = [at(x0, y0), at(x1, y0), at(x0, y1), at(x1, y1)];
                let mut out = 0;
                for shift in [0, 8, 16, 24] {
                    let c = four.map(|c| (c >> shift & 255) as i32);
                    let mix = |a: i32, b: i32, f: i32| (a << 8) + (b - a) * f;
                    let v = (mix(mix(c[0], c[1], fx), mix(c[2], c[3], fx), fy) + (1 << 15)) >> 16;
                    out |= (v as u32) << shift;
                }
                straighten(out)
            })
            .collect()
    }
}

fn premultiply(c: u32) -> u32 {
    let a = c >> 24;
    let part = |shift: u32| (a * (c >> shift & 255) + 127) / 255;
    a << 24 | part(16) << 16 | part(8) << 8 | part(0)
}

fn straighten(c: u32) -> u32 {
    let a = c >> 24;
    if a == 0 {
        return 0;
    }
    // with the rounding of Java's table for this
    let step = ((255u64 << 24) + a as u64 / 2) / a as u64;
    let part = |shift: u32| (((1 << 23) + (c >> shift & 255) as u64 * step) >> 24).min(255) as u32;
    a << 24 | part(16) << 16 | part(8) << 8 | part(0)
}

/// Writes ARGB pixels as a PNG.
pub fn png(width: usize, height: usize, pixels: &[u32]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, width as u32, height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_adaptive_filter(png::AdaptiveFilterType::Adaptive);
    let data: Vec<u8> = pixels.iter().flat_map(|p| [(p >> 16) as u8, (p >> 8) as u8, *p as u8, (p >> 24) as u8]).collect();
    encoder.write_header().and_then(|mut w| w.write_image_data(&data)).expect("writing to memory");
    out
}

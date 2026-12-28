//! Colours and matrices as in BlueMap (MIT, see assets/LICENSE-bluemap), down to the order of every step, so that all numbers come out the same.

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Color {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
    pub premultiplied: bool,
}

impl Color {
    pub fn new(argb: u32, premultiplied: bool) -> Color {
        let part = |shift: u32| (argb >> shift & 255) as f32 / 255.0;
        Color { r: part(16), g: part(8), b: part(0), a: part(24), premultiplied }
    }

    /// From "#rgb", "#rrggbb", "#rrggbbaa", or a whole number.
    pub fn parse(text: &str) -> Option<Color> {
        let Some(hex) = text.strip_prefix('#') else {
            let c = text.parse::<i32>().ok()? as u32;
            return Some(Color::new(if c >> 24 == 0 { c | 0xFF000000 } else { c }, false));
        };
        let mut hex = hex.to_string();
        if hex.len() == 3 {
            hex.push('f');
        }
        if hex.len() == 4 {
            hex = hex.chars().flat_map(|c| [c, c]).collect();
        }
        if hex.len() == 6 {
            hex += "ff";
        }
        if hex.len() != 8 {
            return None;
        }
        Some(Color::new(u32::from_str_radix(&hex, 16).ok()?.rotate_right(8), false))
    }

    pub fn argb(&self) -> u32 {
        let part = |v: f32| (v * 255.0) as i32 as u32 & 255;
        part(self.a) << 24 | part(self.r) << 16 | part(self.g) << 8 | part(self.b)
    }

    fn scale(&mut self, f: f32) {
        self.r *= f;
        self.g *= f;
        self.b *= f;
    }

    pub fn add(&mut self, c: &Color) {
        *self = self.premultiplied();
        self.r += c.r;
        self.g += c.g;
        self.b += c.b;
        self.a += c.a;
    }

    pub fn overlay(&mut self, c: &Color) {
        *self = self.premultiplied();
        let p = 1.0 - c.a;
        self.a = p * self.a + c.a;
        self.r = p * self.r + c.r;
        self.g = p * self.g + c.g;
        self.b = p * self.b + c.b;
    }

    pub fn flatten(&mut self) {
        if self.a == 1.0 {
            return;
        }
        if self.premultiplied && self.a > 0.0 {
            self.scale(1.0 / self.a);
        }
        self.a = 1.0;
    }

    #[must_use]
    pub fn premultiplied(mut self) -> Color {
        if !self.premultiplied {
            self.scale(self.a);
            self.premultiplied = true;
        }
        self
    }

    #[must_use]
    pub fn straight(mut self) -> Color {
        if self.premultiplied {
            if self.a > 0.0 {
                self.scale(1.0 / self.a);
            }
            self.premultiplied = false;
        }
        self
    }
}

// --- the approximations of flow-math's TrigMath, which BlueMap uses ---

const SIN_STEPS: i32 = 1 << 22;

fn sin_step(i: i32) -> f32 {
    ((i & (SIN_STEPS - 1)) as f64 * std::f64::consts::TAU / SIN_STEPS as f64).sin() as f32
}
pub fn sin(v: f64) -> f32 {
    sin_step((v * 667544.214430109).floor() as i32)
}
pub fn cos(v: f64) -> f32 {
    sin_step((v * 667544.214430109).floor() as i32 + SIN_STEPS / 4)
}

fn atan_small(x: f64) -> f64 {
    let s = x * x;
    let up = (((16.15364129822302 * s + 268.42548195503974) * s + 1153.029351540485) * s + 1780.406316433197) * s + 896.7859740366387;
    let down = ((((s + 58.95697050844462) * s + 536.2653740312153) * s + 1666.7838148816337) * s + 2079.33497444541) * s + 896.7859740366387;
    up / down * x
}
fn atan_positive(x: f64) -> f64 {
    use std::f64::consts::*;
    if x < 0.41421356237309503 {
        atan_small(x)
    } else if x > 2.414213562373095 {
        FRAC_PI_2 - atan_small(1.0 / x)
    } else {
        FRAC_PI_4 + atan_small((x - 1.0) / (x + 1.0))
    }
}
pub fn atan2(y: f64, x: f64) -> f64 {
    use std::f64::consts::*;
    if y + x == y {
        return if y >= 0.0 { FRAC_PI_2 } else { -FRAC_PI_2 };
    }
    let v = y / x;
    let a = if v > 0.0 { atan_positive(v) } else { -atan_positive(-v) };
    if x < 0.0 {
        if a <= 0.0 { a + PI } else { a - PI }
    } else {
        a
    }
}
fn asin(v: f64) -> f64 {
    if v > 1.0 {
        return f64::NAN;
    }
    if v < 0.0 {
        return -asin(-v);
    }
    let t = (1.0 - v * v).sqrt();
    if v > 0.7 { std::f64::consts::FRAC_PI_2 - atan_positive(t / v) } else { atan_positive(v / t) }
}
pub fn acos(v: f64) -> f64 {
    if !(-1.0..=1.0).contains(&v) { f64::NAN } else { std::f64::consts::FRAC_PI_2 - asin(v) }
}

/// Like Java's Math.round.
pub fn round(v: f32) -> i32 {
    (v as f64 + 0.5).floor() as i32
}

pub type V3 = [f32; 3];

pub fn dot(a: V3, b: V3) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// Three rows of a matrix that moves, turns and scales.
#[derive(Clone, Copy, Debug)]
pub struct Matrix(pub [[f32; 4]; 4]);

impl Matrix {
    pub const NONE: Matrix = Matrix([[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]]);

    /// First this, then the other one.
    pub fn then(&self, m: &[[f32; 4]; 4]) -> Matrix {
        let t = &self.0;
        Matrix(std::array::from_fn(|r| std::array::from_fn(|c| m[r][0] * t[0][c] + m[r][1] * t[1][c] + m[r][2] * t[2][c] + m[r][3] * t[3][c])))
    }
    pub fn translate(&self, x: f32, y: f32, z: f32) -> Matrix {
        self.then(&[[1.0, 0.0, 0.0, x], [0.0, 1.0, 0.0, y], [0.0, 0.0, 1.0, z], [0.0, 0.0, 0.0, 1.0]])
    }
    pub fn scale(&self, x: f32, y: f32, z: f32) -> Matrix {
        self.then(&[[x, 0.0, 0.0, 0.0], [0.0, y, 0.0, 0.0], [0.0, 0.0, z, 0.0], [0.0, 0.0, 0.0, 1.0]])
    }
    pub fn rotate_yxz(&self, pitch: f32, yaw: f32, roll: f32) -> Matrix {
        let half = |v: f32| (v as f64).to_radians_java() * 0.5;
        let (p, y, r) = (half(pitch), half(yaw), half(roll));
        let (sx, cx, sy, cy, sz, cz) = (sin(p) as f64, cos(p) as f64, sin(y) as f64, cos(y) as f64, sin(r) as f64, cos(r) as f64);
        let (cysx, sycx, sysx, cycx) = (cy * sx, sy * cx, sy * sx, cy * cx);
        self.turn((cysx * cz + sycx * sz) as f32, (sycx * cz - cysx * sz) as f32, (cycx * sz - sysx * cz) as f32, (cycx * cz + sysx * sz) as f32)
    }
    /// By an angle in degrees around the third axis.
    pub fn rotate_z(&self, angle: f32) -> Matrix {
        let half = (angle as f64).to_radians_java() * 0.5;
        let (z, w) = (sin(half) as f64, cos(half) as f64);
        let length = (z * z + w * w).sqrt();
        self.turn(0.0, 0.0, (z / length) as f32, (w / length) as f32)
    }
    fn turn(&self, x: f32, y: f32, z: f32, w: f32) -> Matrix {
        self.then(&[
            [1.0 - 2.0 * y * y - 2.0 * z * z, 2.0 * x * y - 2.0 * w * z, 2.0 * x * z + 2.0 * w * y, 0.0],
            [2.0 * x * y + 2.0 * w * z, 1.0 - 2.0 * x * x - 2.0 * z * z, 2.0 * y * z - 2.0 * w * x, 0.0],
            [2.0 * x * z - 2.0 * w * y, 2.0 * y * z + 2.0 * x * w, 1.0 - 2.0 * x * x - 2.0 * y * y, 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ])
    }
    pub fn apply(&self, v: V3) -> V3 {
        std::array::from_fn(|r| self.0[r][0] * v[0] + self.0[r][1] * v[1] + self.0[r][2] * v[2] + self.0[r][3])
    }
    /// Without the movement.
    pub fn direction(&self, v: V3) -> V3 {
        std::array::from_fn(|r| self.0[r][0] * v[0] + self.0[r][1] * v[1] + self.0[r][2] * v[2])
    }
}

/// Java multiplies by a constant, where Rust's own functions may differ in the last bit.
pub trait Degrees {
    fn to_radians_java(self) -> f64;
    fn to_degrees_java(self) -> f64;
}
impl Degrees for f64 {
    fn to_radians_java(self) -> f64 {
        self * 0.017453292519943295
    }
    fn to_degrees_java(self) -> f64 {
        self * 57.29577951308232
    }
}

/// Minecraft's noise for the colour of grass in swamps.
pub struct SimplexNoise([i32; 256]);

impl SimplexNoise {
    pub fn new(seed: i64) -> SimplexNoise {
        // java.util.Random
        let mut state = (seed ^ 0x5DEECE66D) & ((1 << 48) - 1);
        let mut next = |bits: u32| {
            state = state.wrapping_mul(0x5DEECE66D).wrapping_add(0xB) & ((1 << 48) - 1);
            (state >> (48 - bits)) as i32
        };
        for _ in 0..3 {
            next(26);
            next(27);
        }
        let mut p: [i32; 256] = std::array::from_fn(|i| i as i32);
        for i in 0..256 {
            let bound = 256 - i as i32;
            let mut r = next(31);
            if bound & (bound - 1) == 0 {
                r = ((bound as i64 * r as i64) >> 31) as i32;
            } else {
                let mut u = r;
                loop {
                    r = u % bound;
                    if u.wrapping_sub(r).wrapping_add(bound - 1) >= 0 {
                        break;
                    }
                    u = next(31);
                }
            }
            p.swap(i, i + r as usize);
        }
        SimplexNoise(p)
    }

    pub fn value(&self, x: f64, y: f64) -> f64 {
        const GRADIENT: [[f64; 2]; 12] = [
            [1.0, 1.0], [-1.0, 1.0], [1.0, -1.0], [-1.0, -1.0], [1.0, 0.0], [-1.0, 0.0], [1.0, 0.0], [-1.0, 0.0], [0.0, 1.0], [0.0, -1.0], [0.0, 1.0], [0.0, -1.0],
        ];
        let root = 3f64.sqrt();
        let (f, g) = (0.5 * (root - 1.0), (3.0 - root) / 6.0);
        let skew = (x + y) * f;
        let (i, j) = ((x + skew).floor() as i32, (y + skew).floor() as i32);
        let back = i.wrapping_add(j) as f64 * g;
        let (x0, y0) = (x - (i as f64 - back), y - (j as f64 - back));
        let (i1, j1) = if x0 > y0 { (1, 0) } else { (0, 1) };
        let p = |i: i32| self.0[(i & 255) as usize];
        let (ii, jj) = (i & 255, j & 255);
        let corner = |index: i32, x: f64, y: f64| {
            let t = 0.5 - x * x - y * y;
            if t < 0.0 {
                return 0.0;
            }
            let (t, d) = (t * t, GRADIENT[(index % 12) as usize]);
            t * t * (d[0] * x + d[1] * y)
        };
        70.0 * (corner(p(ii + p(jj)), x0, y0)
            + corner(p(ii + i1 + p(jj + j1)), x0 - i1 as f64 + g, y0 - j1 as f64 + g)
            + corner(p(ii + 1 + p(jj + 1)), x0 - 1.0 + 2.0 * g, y0 - 1.0 + 2.0 * g))
    }
}

/// Like Java's Math.round for doubles.
pub fn round64(v: f64) -> i64 {
    let f = v.floor();
    f as i64 + (v - f >= 0.5) as i64
}

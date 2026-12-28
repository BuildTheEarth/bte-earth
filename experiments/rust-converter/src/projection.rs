//! From blocks of a BTE world to places on Earth. Adapted from Terra++ (https://github.com/BuildTheEarth/terraplusplus),
//! MIT License, see assets/LICENSE-terraplusplus. The same steps as in projection/, so that the numbers come out the same.
use crate::math::Degrees;
use std::f64::consts::FRAC_PI_2;
use std::sync::LazyLock;

type V3 = [f64; 3];
type M3 = [V3; 3];

const SIDE: usize = 256;
const SCALE: f64 = 7318261.522857145;
const WGS84_A: f64 = 6378137.0;
const WGS84_E2: f64 = 0.0066943799901413165;

const VERTICES: [[f64; 2]; 12] = [
    [10.536199, 64.700000], [-5.245390, 2.300882], [58.157706, 10.447378], [122.300000, 39.100000], [-143.478490, 50.103201], [-67.132330, 23.717925],
    [36.521510, -50.103200], [112.867673, -23.717930], [174.754610, -2.300882], [-121.842290, -10.447350], [-57.700000, -39.100000], [-169.463800, -64.700000],
];
const FACES: [[usize; 3]; 22] = [
    [2, 1, 6], [1, 0, 2], [0, 1, 5], [1, 5, 10], [1, 6, 10], [7, 2, 6], [2, 3, 7], [3, 0, 2], [0, 3, 4], [4, 0, 5], [5, 4, 9], [9, 5, 10], [10, 9, 11], [11, 6, 10],
    [6, 7, 11], [8, 3, 7], [8, 3, 4], [8, 4, 9], [9, 8, 11], [7, 8, 11], [11, 6, 7], [3, 7, 8],
];
const CENTERS: [[f64; 2]; 22] = [
    [-3.0, 7.0], [-2.0, 5.0], [-1.0, 7.0], [2.0, 5.0], [4.0, 5.0], [-4.0, 1.0], [-3.0, -1.0], [-2.0, 1.0], [-1.0, -1.0], [0.0, 1.0], [1.0, -1.0], [2.0, 1.0], [3.0, -1.0], [4.0, 1.0],
    [5.0, -1.0], [-3.0, -5.0], [-1.0, -5.0], [1.0, -5.0], [2.0, -7.0], [-4.0, -7.0], [-5.0, -5.0], [-2.0, -7.0],
];
/// One bit for each face that is upside down.
const FLIPPED: u32 = 0b01_0011_1010_1010_1010_0101;
const GRID: [i32; 33] = [-1, -1, 0, 1, 2, -1, -1, 3, -1, 4, -1, -1, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 20, 19, 15, 21, 16, -1, 17, 18, -1, -1, -1];

struct Projection {
    root3: f64,
    arc: f64,
    z: f64,
    el6: f64,
    dve: f64,
    r: f64,
    sin: f64,
    cos: f64,
    arctic: (f64, f64),
    aleutian: (f64, f64),
    centers: Vec<[f64; 2]>,
    back: Vec<M3>,
    /// At u * 257 + v.
    field: Vec<[f64; 2]>,
}

fn cartesian([lambda, phi]: [f64; 2]) -> V3 {
    let s = phi.sin();
    [s * lambda.cos(), s * lambda.sin(), phi.cos()]
}
fn spherical(c: V3) -> [f64; 2] {
    [c[1].atan2(c[0]), (c[0] * c[0] + c[1] * c[1]).sqrt().atan2(c[2])]
}

const BERING: [f64; 2] = [-0.3420420960118339, -0.322211064085279];
const ARCTIC_Y: f64 = -0.2;
const ALEUTIAN_Y: f64 = -0.5000446805492526;
const ALEUTIAN_XL: f64 = -0.5149231279757507;
const ALEUTIAN_XR: f64 = -0.45;

static BTE: LazyLock<Projection> = LazyLock::new(|| {
    let (root3, root5) = (3f64.sqrt(), 5f64.sqrt());
    let arc = 2.0 * ((5.0 - root5).sqrt() / 10f64.sqrt()).asin();
    let el6 = 8f64.sqrt() / (5.0 + root5).sqrt() / 6.0;
    let dve = (3.0 + root5).sqrt() / (5.0 + root5).sqrt();
    let vertices = VERTICES.map(|v| [v[0].to_radians_java(), (90.0 - v[1]).to_radians_java()]);
    let back = FACES.iter().map(|f| {
        let v = f.map(|i| cartesian(vertices[i]));
        let sum: V3 = std::array::from_fn(|i| v[0][i] + v[1][i] + v[2][i]);
        let size = (sum[0] * sum[0] + sum[1] * sum[1] + sum[2] * sum[2]).sqrt();
        let [lambda, phi] = spherical(sum.map(|s| s / size));
        // turn the first corner by the middle's angle
        let mut c = cartesian([vertices[f[0]][0] - lambda, vertices[f[0]][1]]);
        let (turn, x) = (-phi, c[0]);
        c[0] = c[2] * turn.sin() + x * turn.cos();
        c[2] = c[2] * turn.cos() - x * turn.sin();
        let size = (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).sqrt();
        let first = spherical(c.map(|v| v / size))[0];
        let (a, b, c) = (first - FRAC_PI_2, phi, lambda);
        let (sa, ca, sb, cb, sc, cc) = (a.sin(), a.cos(), b.sin(), b.cos(), c.sin(), c.cos());
        [
            [ca * cb * cc - sc * sa, -sa * cb * cc - sc * ca, cc * sb],
            [sc * cb * ca + cc * sa, cc * ca - sc * cb * sa, sc * sb],
            [-sb * ca, sb * sa, cb],
        ]
    }).collect();
    let mut data = Vec::new();
    lzma_rs::lzma_decompress(&mut &include_bytes!("../assets/conformal.lzma")[..], &mut data).expect("conformal.lzma");
    let mut numbers = data.chunks_exact(8).map(|b| f64::from_be_bytes(b.try_into().unwrap()) * (1.0 / 1.1473979730192934));
    let mut field = vec![[0.0; 2]; (SIDE + 1) * (SIDE + 1)];
    for v in 0..=SIDE {
        for u in 0..=SIDE - v {
            field[u * (SIDE + 1) + v] = [numbers.next().unwrap(), numbers.next().unwrap()];
        }
    }
    let arctic = (ARCTIC_Y - root3 * arc / 4.0) / (BERING[0] - -0.5 * arc);
    let aleutian = (BERING[1] - ALEUTIAN_Y) / (BERING[0] - ALEUTIAN_XR);
    let theta = (-150f64).to_radians_java();
    Projection {
        root3, arc, z: (5.0 + 2.0 * root5).sqrt() / 15f64.sqrt(), el6, dve, r: -3.0 * el6 / dve, sin: theta.sin(), cos: theta.cos(),
        arctic: (arctic, ARCTIC_Y - arctic * BERING[0]), aleutian: (aleutian, BERING[1] - aleutian * BERING[0]),
        centers: CENTERS.iter().map(|c| [c[0] * (0.5 * arc), c[1] * (arc * root3 / 12.0)]).collect(), back, field,
    }
});

impl Projection {
    fn is_eurasian(&self, x: f64, y: f64) -> bool {
        if x > 0.0 {
            false
        } else if x < -0.5 * self.arc {
            true
        } else if y > self.root3 * self.arc / 4.0 {
            x < 0.0 // above the arctic ocean
        } else if y < ALEUTIAN_Y {
            y < (ALEUTIAN_Y + ALEUTIAN_XL) - x // below the Bering sea
        } else if y > BERING[1] {
            if y < ARCTIC_Y { x < BERING[0] } else { y < self.arctic.0 * x + self.arctic.1 }
        } else {
            y > self.aleutian.0 * x + self.aleutian.1
        }
    }

    /// Longitude and latitude.
    fn to_geo(&self, x: f64, y: f64) -> Option<[f64; 2]> {
        let (arc, root3) = (self.arc, self.root3);
        let eurasian = if y < 0.0 { x > 0.0 } else if y > arc / 2.0 { x > -root3 * arc / 2.0 } else { y * -root3 < x };
        let (mut x, mut y) = (-y, x);
        if eurasian {
            (x, y) = (self.cos * x + self.sin * y, self.cos * y - self.sin * x);
            x -= arc;
        } else {
            x += arc;
        }
        y += 0.75 * arc * root3;
        if eurasian != self.is_eurasian(x, y) {
            return None;
        }

        let face = self.face(x, y)?;
        x -= self.centers[face][0];
        y -= self.centers[face][1];
        // faces that are cut in two
        if match face {
            14 => x > 0.0,
            20 => -y * root3 > x,
            15 => x > 0.0 && x > y * root3,
            21 => x < 0.0 || -y * root3 > x,
            _ => false,
        } {
            return None;
        }
        if FLIPPED >> face & 1 == 1 {
            (x, y) = (-x, -y);
        }
        let v = self.from_triangle(x, y);
        let m = &self.back[face];
        let s = spherical(std::array::from_fn(|i| 0.0 + m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2]));
        Some([s[0].to_degrees_java(), 90.0 - s[1].to_degrees_java()])
    }

    fn face(&self, x: f64, y: f64) -> Option<usize> {
        let xp = x / self.arc;
        let mut yp = y / (self.arc * self.root3);
        let row;
        if yp > -0.25 {
            if yp < 0.25 {
                row = 1;
            } else if yp <= 0.75 {
                row = 0;
                yp = 0.5 - yp;
            } else {
                return None;
            }
        } else if yp >= -0.75 {
            row = 2;
            yp = -yp - 0.5;
        } else {
            return None;
        }
        yp += 0.25;
        let (gx, gy) = ((xp - yp).floor() as i32, (xp + yp).floor() as i32);
        let col = 2 * gx + (gy != gx) as i32 + 6;
        if !(0..11).contains(&col) {
            return None;
        }
        usize::try_from(GRID[row * 11 + col as usize]).ok()
    }

    fn from_triangle(&self, x: f64, y: f64) -> V3 {
        let root3 = self.root3;
        let [x, y] = self.interpolate(x / self.arc + 0.5, y / self.arc + root3 / 6.0);
        // solved for tan c, starting at 0
        let (a_off, b_off) = ((root3 * y + x).tan(), (2.0 * x).tan());
        let (a_num, b_num) = (a_off * a_off + 1.0, b_off * b_off + 1.0);
        let (mut a, mut b, mut c) = (a_off, b_off, 0.0);
        let (mut a_den, mut b_den) = (1.0, 1.0);
        for _ in 0..5 {
            let f = a + b + c - self.r;
            let slope = a_num * a_den * a_den + b_num * b_den * b_den + 1.0;
            c -= f / slope;
            a_den = 1.0 / (1.0 - c * a_off);
            b_den = 1.0 / (1.0 - c * b_off);
            a = (c + a_off) * a_den;
            b = (c + b_off) * b_den;
        }
        let yp = root3 * (self.dve * a + self.el6) / 2.0;
        let xp = self.dve * b + yp / root3 + self.el6;
        let (xz, yz) = (xp / self.z, yp / self.z);
        let z = 1.0 / (1.0 + xz * xz + yz * yz).sqrt();
        [z * xz, z * yz, z]
    }

    fn interpolate(&self, x: f64, y: f64) -> [f64; 2] {
        let root3 = self.root3;
        let (x, mut y) = (x * SIDE as f64, y * SIDE as f64);
        let v = 2.0 * y / root3;
        let u = x - v * 0.5;
        let u1 = (u as i32).clamp(0, SIDE as i32 - 1);
        let v1 = (v as i32).clamp(0, SIDE as i32 - u1 - 1);
        let at = |du: i32, dv: i32| self.field[((u1 + du) * (SIDE as i32 + 1) + v1 + dv) as usize];
        let (uf, vf) = (u1 as f64, v1 as f64);
        let (p, x3, y3);
        if y < -root3 * (x - uf - vf - 1.0) || v1 == SIDE as i32 - u1 - 1 {
            p = [at(0, 0), at(0, 1), at(1, 0)];
            y3 = 0.5 * root3 * vf;
            x3 = (uf + 1.0) + 0.5 * vf;
        } else {
            p = [at(0, 1), at(1, 0), at(1, 1)];
            y = -y;
            y3 = -(0.5 * root3 * (vf + 1.0));
            x3 = (uf + 1.0) + 0.5 * (vf + 1.0);
        }
        let w1 = -(y - y3) / root3 - (x - x3);
        let w2 = 2.0 * (y - y3) / root3;
        let w3 = 1.0 - w1 - w2;
        std::array::from_fn(|i| p[0][i] * w1 + p[1][i] * w2 + p[2][i] * w3)
    }
}

/// Longitude and latitude of a block. None if it has no place on Earth.
pub fn to_geo(x: f64, z: f64) -> Option<[f64; 2]> {
    BTE.to_geo(x / SCALE, -z / SCALE)
}

/// Position in metres from the middle of the Earth.
fn to_ecef(x: f64, height: f64, z: f64) -> Option<V3> {
    let [lon, lat] = to_geo(x, z)?.map(Degrees::to_radians_java);
    let n = WGS84_A / (1.0 - WGS84_E2 * lat.sin() * lat.sin()).sqrt();
    Some([(n + height) * lat.cos() * lon.cos(), (n + height) * lat.cos() * lon.sin(), (n * (1.0 - WGS84_E2) + height) * lat.sin()])
}

/// Where points of a square lie: origin + x * ex + y * up + z * ez + x * z * twist, as 15 numbers in a row. All corners are exact, so neighbouring squares always meet.
/// Takes the block position of its corner, cells per side and blocks per cell.
pub fn frame([min_x, base_y, min_z]: [i32; 3], size: i32, cell_blocks: i32) -> Option<[f64; 15]> {
    let at = |x: i32, y: i32, z: i32| to_ecef((min_x + x * cell_blocks) as f64, (base_y + y * cell_blocks) as f64, (min_z + z * cell_blocks) as f64);
    let minus = |a: V3, b: V3, f: f64| -> V3 { std::array::from_fn(|i| (a[i] - b[i]) * f) };
    let n = size as f64;
    let o = at(0, 0, 0)?;
    let top = minus(at(0, 16, 0)?, o, 1.0 / 16.0);
    let whole = || {
        let (x, z, xz) = (at(size, 0, 0)?, at(0, 0, size)?, at(size, 0, size)?);
        let longest = n * cell_blocks as f64 * 2.0;
        for c in [x, z, xz] {
            let d = minus(c, o, 1.0);
            if (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt() > longest * 1.5 {
                return None;
            }
        }
        let twist: V3 = std::array::from_fn(|i| (xz[i] - x[i] - z[i] + o[i]) / (n * n));
        Some([o, minus(x, o, 1.0 / n), top, minus(z, o, 1.0 / n), twist])
    };
    // if a corner lies past a cut in the projection, go by the surroundings of the first corner, which does not
    let f = match whole() {
        Some(f) => f,
        None => [o, minus(at(1, 0, 0)?, o, 1.0), top, minus(at(0, 0, 1)?, o, 1.0), [0.0; 3]],
    };
    Some(std::array::from_fn(|i| f[i / 3][i % 3]))
}

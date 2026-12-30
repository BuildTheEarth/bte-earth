// Programs for the graphics card that draw blocks.

const COMMON = `
precision highp int;
precision highp usampler2D;
uniform usampler2D u_faces;
uniform vec3 u_east, u_up, u_south, u_twist;
uniform vec3 u_grow;
out vec2 v_uv;
flat out vec3 v_color;
flat out int v_layer;
out vec2 v_ground;
// the faces are whole numbers in a texture: the graphics card gets through them faster than as attributes, and can start anywhere
uvec4 face(int i) {
  int wide = textureSize(u_faces, 0).x;
  return texelFetch(u_faces, ivec2(i % wide, i / wide), 0);
}
vec2 halves(uint v) {
  return vec2(float(v & 65535u), float(v >> 16));
}
vec4 bytes(uint v) {
  return vec4(float(v & 255u), float((v >> 8) & 255u), float((v >> 16) & 255u), float(v >> 24));
}
// "into" moves from a side into its block, to find the road that it belongs to
vec4 project(vec3 p) {
  return czm_modelViewProjection * vec4(u_east * p.x + u_up * p.y + u_south * p.z + u_twist * p.x * p.z, 1.0);
}
void place(vec3 p, bool paved, vec2 into) {
  // starts in the shape of the coarser blocks that it replaces and grows into its own
  vec3 real = p;
  if (u_grow.z < 1.0) p = mix(floor(p / u_grow.xyx + 0.5) * u_grow.xyx, p, u_grow.z);
  v_ground = paved ? (p.xz + into) / 128.0 : vec2(-1.0); // follows the corner while it moves
  gl_Position = project(p);
  // thin blocks and gaps have no thickness in the coarser shape, so faces end up in the same place: those that are really in front must still win
  vec4 apart = gl_Position;
  if (u_grow.z < 0.25) apart = project(p + (real - p) * (0.25 - u_grow.z) / (1.0 - u_grow.z));
  if (apart.w > 0.0 && gl_Position.w > 0.0) gl_Position.z = apart.z / apart.w * gl_Position.w;
  czm_vertexLogDepth();
#ifdef LOG_DEPTH
  v_depthFromNearPlusOne += apart.w - gl_Position.w; // Cesium usually stores this distance instead
#endif
}`

/** Rectangles, whose corners are worked out here. */
export const RECTS = `
uniform vec4 u_clip;
uniform vec2 u_size;
${COMMON}
void main() {
  uvec4 data = face(gl_VertexID >> 2);
  vec2 corner0 = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1), planeAndB = halves(data.x);
  vec4 rect = bytes(data.y);
  int bits = int(rect.w + 0.5), axis = (bits & 7) >> 1, turn = bits >> 3;
  bool positive = (bits & 1) == 1;
  vec2 corner = corner0;
  if (axis == 2 ? !positive : positive) corner.x = 1.0 - corner.x; // counter-clockwise seen from outside
  float plane = planeAndB.x / 16.0;
  vec2 start = vec2(rect.x, planeAndB.y), from = start, to = start + rect.yz + 1.0;
  bool gone = false;
  if (axis == 1) {
    from = max(from, u_clip.xy);
    to = min(to, u_clip.zw);
  } else {
    vec2 along = axis == 0 ? u_clip.yw : u_clip.xz, across = axis == 0 ? u_clip.xz : u_clip.yw;
    from.x = max(from.x, along.x);
    to.x = min(to.x, along.y);
    float inside = plane + (positive ? -0.5 : 0.5);
    gone = inside < across.x || inside > across.y;
  }
  if (gone || from.x >= to.x || from.y >= to.y) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // a little larger, which hides the hairline gaps between faces of different sizes; the texture ends at the real edge, or its other side would show there
  vec2 at = mix(from, to, corner), uv = (at - start) * vec2(u_size.x, axis == 1 ? u_size.x : u_size.y);
  at += (corner * 2.0 - 1.0) / 256.0;
  if ((turn & 1) != 0) uv = uv.yx;
  if ((turn & 2) != 0) uv.x = -uv.x;
  if ((turn & 4) != 0) uv.y = -uv.y;
  v_uv = uv;
  v_color = bytes(data.z).rgb / 255.0;
  v_layer = int(data.w & 65535u);
  // roads lie on top, and go down small steps in the ground
  float into = positive ? -0.5 : 0.5;
  place(axis == 0 ? vec3(plane, at.y, at.x) : axis == 1 ? vec3(at.x, plane, at.y) : vec3(at, plane),
    axis != 1 || positive, axis == 0 ? vec2(into, 0.0) : axis == 1 ? vec2(0.0) : vec2(0.0, into));
}`

/** Quads of any shape, such as plants and stairs. packQuads says where everything is. */
export const QUADS = `
uniform int u_count;
${COMMON}
void main() {
  int quad = gl_VertexID >> 2, i = gl_VertexID & 3;
  if (i > 1) i = 5 - i; // they go around, and triangles go across
  uvec4 pair = face(quad * 2 + (i >> 1)), others = face(u_count * 2 + (quad >> 1));
  uvec2 corner = (i & 1) == 0 ? pair.xy : pair.zw, look = (quad & 1) == 0 ? others.xy : others.zw;
  vec3 p = vec3(halves(corner.x), float(corner.y & 65535u));
  v_uv = bytes(corner.y >> 16).xy / 128.0;
  v_color = bytes(look.x).rgb / 255.0;
  v_layer = int(look.y & 65535u);
  place(vec3(p.x / 256.0 - 1.0, p.y / 32.0, p.z / 256.0 - 1.0), false, vec2(0.0));
}`

/**
 * Merged faces repeat a texture many times, which an atlas cannot do by itself: this looks up the right pixel in the right square,
 * blending two smaller versions in the distance so that nothing flickers.
 * While detail levels change, the new one takes over pixel by pixel. Both use the same pattern, so there are never holes.
 */
export const fragment = (columns: number, discards: boolean, heads = false) => `
in vec2 v_uv;
flat in vec3 v_color;
flat in int v_layer;
in vec2 v_ground;
uniform sampler2D u_blocks;
uniform sampler2D u_roads;
uniform float u_road;
uniform vec2 u_fade;
uniform float u_cutoff;
uniform vec3 u_haze;
uniform float u_thin;
${heads ? 'uniform bool u_known;' : ''}
${
	heads
		? `vec4 texel(ivec2 square, vec2 uv, int lod) {
  ivec2 size = ivec2(64, 16) >> lod;
  return texelFetch(u_blocks, square * size + min(ivec2(uv * vec2(size)), size - 1), lod);
}`
		: `vec4 texel(ivec2 square, vec2 uv, int lod) {
  int size = 16 >> lod;
  return texelFetch(u_blocks, square * size + min(ivec2(uv * float(size)), size - 1), lod);
}`
}
void main() {
  ${
		discards
			? `if (u_fade.y != 0.0) {
    float noise = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
    if ((noise < u_fade.x) != (u_fade.y > 0.0)) discard;
  }`
			: ''
  }
  ${heads ? 'vec2 dx = dFdx(v_uv) * 64.0, dy = dFdy(v_uv) * 64.0, uv = v_uv * vec2(1.0, 4.0),' : 'vec2 dx = dFdx(v_uv) * 16.0, dy = dFdy(v_uv) * 16.0, uv = fract(v_uv),'} gx = dFdx(v_ground), gy = dFdy(v_ground);
  float lod = clamp(0.5 * log2(max(dot(dx, dx), dot(dy, dy))), 0.0, ${heads ? '3.0' : '4.0'}); // smaller versions of heads would mix their sides
  int level = int(lod);
  ivec2 square = ${heads ? `u_known ? ivec2(v_layer / ${HEAD_ROWS}, v_layer % ${HEAD_ROWS}) : ivec2(0)` : `ivec2(v_layer % ${columns}, v_layer / ${columns})`};
  vec4 c = texel(square, uv, level);
  if (level < ${heads ? 3 : 4}) c = mix(c, texel(square, uv, level + 1), lod - float(level));
  ${discards ? 'if (c.a < u_cutoff) discard;' : ''}
  c.rgb *= v_color;
  if (u_road > 0.0 && v_ground.x >= 0.0) {
    vec4 road = textureGrad(u_roads, v_ground, gx, gy) * u_road; // already multiplied by its strength
    c = vec4(c.rgb * (1.0 - road.a) + road.rgb, max(c.a, road.a));
  }
  float haze = u_thin / gl_FragCoord.w;
  out_FragColor = vec4(mix(u_haze, c.rgb, exp(-haze * haze)), c.a);
}`

/** Pictures of heads below each other in their texture, before the next column starts. */
export const HEAD_ROWS = 64
export const HEAD_COLUMNS = 32
export const HEAD_WIDTH = 64
export const HEAD_HEIGHT = 16

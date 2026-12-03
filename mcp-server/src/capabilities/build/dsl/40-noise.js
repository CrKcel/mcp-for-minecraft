  function hash01(x, y, z, seed) {
    var h = (seed | 0) ^ 0x9e3779b9;
    h = Math.imul(h ^ (x | 0), 0x85ebca6b);
    h = Math.imul(h ^ (y | 0), 0xc2b2ae35);
    h = Math.imul(h ^ (z | 0), 0x27d4eb2d);
    h ^= h >>> 16;
    h = Math.imul(h, 0x7feb352d);
    h ^= h >>> 15;
    h = Math.imul(h, 0x846ca68b);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function rng(seed) {
    var s = (Number(seed) | 0) || 1;
    return function () {
      s |= 0;
      s = (s + 0x6d2b79f5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function lerp(a, c, t) { return a + (c - a) * t; }
  function smooth(t) { return t * t * (3 - 2 * t); }

  function valueNoise2(x, z, seed) {
    var xi = Math.floor(x), zi = Math.floor(z);
    var u = smooth(x - xi), v = smooth(z - zi);
    var a = hash01(xi, 0, zi, seed);
    var b = hash01(xi + 1, 0, zi, seed);
    var c = hash01(xi, 0, zi + 1, seed);
    var d = hash01(xi + 1, 0, zi + 1, seed);
    return lerp(lerp(a, b, u), lerp(c, d, u), v) * 2 - 1;
  }

  function valueNoise3(x, y, z, seed) {
    var xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    var u = smooth(x - xi), v = smooth(y - yi), w = smooth(z - zi);
    var n000 = hash01(xi, yi, zi, seed);
    var n100 = hash01(xi + 1, yi, zi, seed);
    var n010 = hash01(xi, yi + 1, zi, seed);
    var n110 = hash01(xi + 1, yi + 1, zi, seed);
    var n001 = hash01(xi, yi, zi + 1, seed);
    var n101 = hash01(xi + 1, yi, zi + 1, seed);
    var n011 = hash01(xi, yi + 1, zi + 1, seed);
    var n111 = hash01(xi + 1, yi + 1, zi + 1, seed);
    var x00 = lerp(n000, n100, u), x10 = lerp(n010, n110, u);
    var x01 = lerp(n001, n101, u), x11 = lerp(n011, n111, u);
    return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w) * 2 - 1;
  }

  function noise2(x, z, options) {
    var o = options || {};
    var scale = Number(o.scale === undefined ? 1 : o.scale);
    if (!isFinite(scale) || scale === 0) scale = 1;
    var seed = o.seed === undefined ? 0 : (Number(o.seed) | 0);
    return valueNoise2(Number(x) / scale, Number(z) / scale, seed);
  }

  function noise3(x, y, z, options) {
    var o = options || {};
    var scale = Number(o.scale === undefined ? 1 : o.scale);
    if (!isFinite(scale) || scale === 0) scale = 1;
    var seed = o.seed === undefined ? 0 : (Number(o.seed) | 0);
    return valueNoise3(Number(x) / scale, Number(y) / scale, Number(z) / scale, seed);
  }

  function fbm2(x, z, options) {
    var o = options || {};
    var octaves = Math.floor(Number(o.octaves === undefined ? 4 : o.octaves));
    if (!isFinite(octaves) || octaves < 1) octaves = 1;
    var scale = Number(o.scale === undefined ? 1 : o.scale);
    if (!isFinite(scale) || scale === 0) scale = 1;
    var seed = o.seed === undefined ? 0 : (Number(o.seed) | 0);
    var amp = 1, freq = 1, sum = 0, norm = 0;
    for (var i = 0; i < octaves; i++) {
      sum += valueNoise2(Number(x) * freq / scale, Number(z) * freq / scale, seed + i * 1013) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return norm === 0 ? 0 : sum / norm;
  }


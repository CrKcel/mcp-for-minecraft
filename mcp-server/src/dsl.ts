/**
 * DSL bootstrap. Runs *inside* the vm context so user code never touches host
 * objects (no sandbox escape via host prototypes). Data is injected as JSON
 * literals beforehand; results are exported through one frozen function.
 */
export const DSL_BOOTSTRAP = String.raw`
(function () {
  'use strict';

  var MAX_OPS = globalThis.__maxOps;
  var paletteEntries = globalThis.__palette.blocks;
  var allBlockIds = globalThis.__palette.allBlocks || [];
  var playerData = globalThis.__player;
  var anchorData = globalThis.__anchor;
  var logs = [];
  var ops = new Map();
  var duplicateWrites = 0;

  function num(value, label) {
    var v = Number(value);
    if (!isFinite(v)) throw new Error('invalid ' + (label || 'number') + ': ' + value);
    return Math.round(v);
  }

  function Vec(x, y, z) {
    this.x = num(x, 'x');
    this.y = num(y, 'y');
    this.z = num(z, 'z');
  }
  Vec.prototype.add = function (a, b, c) {
    if (a instanceof Vec) return new Vec(this.x + a.x, this.y + a.y, this.z + a.z);
    if (Array.isArray(a)) return new Vec(this.x + num(a[0]), this.y + num(a[1]), this.z + num(a[2]));
    if (a && typeof a === 'object') return new Vec(this.x + num(a.x), this.y + num(a.y), this.z + num(a.z));
    return new Vec(this.x + num(a), this.y + num(b), this.z + num(c));
  };
  Vec.prototype.offset = Vec.prototype.add;
  Vec.prototype.clone = function () { return new Vec(this.x, this.y, this.z); };
  Vec.prototype.above = function (n) { return new Vec(this.x, this.y + (n === undefined ? 1 : num(n)), this.z); };
  Vec.prototype.below = function (n) { return new Vec(this.x, this.y - (n === undefined ? 1 : num(n)), this.z); };
  Vec.prototype.north = function (n) { return new Vec(this.x, this.y, this.z - (n === undefined ? 1 : num(n))); };
  Vec.prototype.south = function (n) { return new Vec(this.x, this.y, this.z + (n === undefined ? 1 : num(n))); };
  Vec.prototype.east = function (n) { return new Vec(this.x + (n === undefined ? 1 : num(n)), this.y, this.z); };
  Vec.prototype.west = function (n) { return new Vec(this.x - (n === undefined ? 1 : num(n)), this.y, this.z); };
  Vec.prototype.toString = function () { return this.x + ', ' + this.y + ', ' + this.z; };

  function toVec(a, b, c) {
    if (a instanceof Vec) return a;
    if (Array.isArray(a)) return new Vec(a[0], a[1], a[2]);
    if (a && typeof a === 'object') return new Vec(a.x, a.y, a.z);
    return new Vec(a, b, c);
  }

  var origin = anchorData
    ? new Vec(anchorData[0], anchorData[1], anchorData[2])
    : new Vec(Math.floor(playerData.x), Math.floor(playerData.y), Math.floor(playerData.z));

  var known = Object.create(null);
  for (var ki = 0; ki < allBlockIds.length; ki++) known[allBlockIds[ki]] = true;
  for (var kj = 0; kj < paletteEntries.length; kj++) known[paletteEntries[kj].id] = true;
  known['minecraft:air'] = true;

  function blockSpec(value) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('block must be a non-empty string');
    var s = value.trim();
    if (s.charAt(0) === '#') throw new Error('tags cannot be placed directly, use a concrete block id');
    if (s.indexOf(':') < 0) s = 'minecraft:' + s;
    var base = s.split('[')[0];
    if (!known[base]) {
      throw new Error("unknown block id '" + base + "' (not in the block registry; use get_palette / palette.list(); tags are not allowed)");
    }
    return s;
  }

  function put(v, spec) {
    var key = v.x + ',' + v.y + ',' + v.z;
    if (!ops.has(key) && ops.size >= MAX_OPS) {
      throw new Error('operation limit exceeded (' + MAX_OPS + ' blocks); split the build into smaller jobs');
    }
    if (ops.has(key)) duplicateWrites++;
    ops.set(key, { x: v.x, y: v.y, z: v.z, block: spec });
  }

  function region(from, to) {
    var a = toVec(from);
    var b = toVec(to);
    return {
      x1: Math.min(a.x, b.x), x2: Math.max(a.x, b.x),
      y1: Math.min(a.y, b.y), y2: Math.max(a.y, b.y),
      z1: Math.min(a.z, b.z), z2: Math.max(a.z, b.z)
    };
  }

  function box(from, to, block) {
    var r = region(from, to);
    var spec = blockSpec(block);
    for (var y = r.y1; y <= r.y2; y++) {
      for (var x = r.x1; x <= r.x2; x++) {
        for (var z = r.z1; z <= r.z2; z++) put(new Vec(x, y, z), spec);
      }
    }
    return b;
  }

  function hollow(from, to, block) {
    var r = region(from, to);
    var spec = blockSpec(block);
    for (var y = r.y1; y <= r.y2; y++) {
      for (var x = r.x1; x <= r.x2; x++) {
        for (var z = r.z1; z <= r.z2; z++) {
          if (x === r.x1 || x === r.x2 || y === r.y1 || y === r.y2 || z === r.z1 || z === r.z2) {
            put(new Vec(x, y, z), spec);
          }
        }
      }
    }
    return b;
  }

  function walls(from, to, block) {
    var r = region(from, to);
    var spec = blockSpec(block);
    for (var y = r.y1; y <= r.y2; y++) {
      for (var x = r.x1; x <= r.x2; x++) {
        for (var z = r.z1; z <= r.z2; z++) {
          if (x === r.x1 || x === r.x2 || z === r.z1 || z === r.z2) {
            put(new Vec(x, y, z), spec);
          }
        }
      }
    }
    return b;
  }

  function line(from, to, block) {
    var a = toVec(from);
    var c = toVec(to);
    var spec = blockSpec(block);
    var dx = c.x - a.x, dy = c.y - a.y, dz = c.z - a.z;
    var steps = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
    if (steps === 0) {
      put(a, spec);
      return b;
    }
    for (var i = 0; i <= steps; i++) {
      var t = i / steps;
      put(new Vec(Math.round(a.x + dx * t), Math.round(a.y + dy * t), Math.round(a.z + dz * t)), spec);
    }
    return b;
  }

  function sphere(arg, radius, block, options) {
    var center, r, spec, isHollow;
    if (arg && typeof arg === 'object' && !(arg instanceof Vec) && !Array.isArray(arg) && arg.center !== undefined) {
      center = toVec(arg.center);
      r = Number(arg.radius);
      spec = blockSpec(arg.block);
      isHollow = !!arg.hollow;
    } else {
      center = toVec(arg);
      r = Number(radius);
      spec = blockSpec(block);
      isHollow = !!(options && options.hollow);
    }
    var outer = r * r;
    var inner = (r - 1) * (r - 1);
    var limit = Math.ceil(r);
    for (var y = -limit; y <= limit; y++) {
      for (var x = -limit; x <= limit; x++) {
        for (var z = -limit; z <= limit; z++) {
          var d = x * x + y * y + z * z;
          if (d > outer) continue;
          if (isHollow && d < inner) continue;
          put(new Vec(center.x + x, center.y + y, center.z + z), spec);
        }
      }
    }
    return b;
  }

  function cylinder(arg) {
    var base = toVec(arg.base !== undefined ? arg.base : arg.center);
    var radius = Number(arg.radius);
    var height = arg.height === undefined ? 1 : Number(arg.height);
    var spec = blockSpec(arg.block);
    var axis = String(arg.axis || 'y').toLowerCase();
    var isHollow = !!arg.hollow;
    var outer = radius * radius;
    var inner = (radius - 1) * (radius - 1);
    var limit = Math.ceil(radius);
    for (var h = 0; h < height; h++) {
      for (var u = -limit; u <= limit; u++) {
        for (var v = -limit; v <= limit; v++) {
          var d = u * u + v * v;
          if (d > outer) continue;
          if (isHollow && d < inner) continue;
          if (axis === 'x') put(new Vec(base.x + h, base.y + u, base.z + v), spec);
          else if (axis === 'z') put(new Vec(base.x + u, base.y + v, base.z + h), spec);
          else put(new Vec(base.x + u, base.y + h, base.z + v), spec);
        }
      }
    }
    return b;
  }

  function normalizePattern(pattern) {
    var p = String(pattern).trim();
    if (p.indexOf(':') < 0) p = 'minecraft:' + p;
    return p;
  }

  function baseOf(spec) {
    var bracket = spec.indexOf('[');
    return bracket >= 0 ? spec.slice(0, bracket) : spec;
  }

  function propertyKey(spec) {
    var bracket = spec.indexOf('[');
    if (bracket < 0) return '';
    var body = spec.slice(bracket + 1, spec.length - 1);
    if (!body) return '';
    return body.split(',').map(function (part) { return part.trim(); })
      .filter(function (part) { return part.length > 0; })
      .sort().join(',');
  }

  function matchesRecorded(block, pattern) {
    var p = normalizePattern(pattern);
    if (p.slice(-1) === '*') {
      return block.indexOf(p.slice(0, -1)) === 0;
    }
    if (p.indexOf('[') >= 0) {
      return baseOf(block) === baseOf(p) && propertyKey(block) === propertyKey(p);
    }
    return baseOf(block) === p;
  }

  function replaceRecorded(from, to, match, block) {
    var r = region(from, to);
    var spec = blockSpec(block);
    var patterns = null;
    if (match !== true && match !== null && match !== undefined) {
      var list = Array.isArray(match) ? match : [match];
      patterns = [];
      for (var i = 0; i < list.length; i++) patterns.push(list[i]);
    }
    var changed = 0;
    ops.forEach(function (op) {
      if (op.x < r.x1 || op.x > r.x2 || op.y < r.y1 || op.y > r.y2 || op.z < r.z1 || op.z > r.z2) return;
      if (patterns) {
        var ok = false;
        for (var p = 0; p < patterns.length; p++) {
          if (matchesRecorded(op.block, patterns[p])) { ok = true; break; }
        }
        if (!ok) return;
      }
      op.block = spec;
      changed++;
    });
    return changed;
  }

  function cone(arg) {
    if (!arg || typeof arg !== 'object') {
      throw new Error('cone expects {base, height, radius, topRadius?, block, hollow?}');
    }
    if (arg.base === undefined) throw new Error('cone base is required');
    var base = toVec(arg.base);
    var height = Math.floor(Number(arg.height));
    var radius = Number(arg.radius);
    var topRadius = arg.topRadius === undefined ? 0 : Number(arg.topRadius);
    if (!isFinite(height) || height < 1) throw new Error('cone height must be an integer >= 1');
    if (!isFinite(radius) || radius < 0) throw new Error('cone radius must be >= 0');
    if (!isFinite(topRadius) || topRadius < 0) throw new Error('cone topRadius must be >= 0');
    var spec = blockSpec(arg.block);
    var hollow = !!arg.hollow;
    for (var h = 0; h < height; h++) {
      var t = height === 1 ? 0 : h / (height - 1);
      var r = radius + (topRadius - radius) * t;
      var y = base.y + h;
      if (r < 0.5) {
        put(new Vec(base.x, y, base.z), spec);
        continue;
      }
      var R = Math.ceil(r);
      for (var u = -R; u <= R; u++) {
        for (var v = -R; v <= R; v++) {
          var d2 = u * u + v * v;
          if (d2 > r * r) continue;
          if (hollow && r >= 1 && d2 < (r - 1) * (r - 1)) continue;
          put(new Vec(base.x + u, y, base.z + v), spec);
        }
      }
    }
    return b;
  }

  function unpack(arg, b, c) {
    if (arg && typeof arg === 'object' && arg.from !== undefined) {
      return { from: arg.from, to: arg.to, block: arg.block };
    }
    return { from: arg, to: b, block: c };
  }

  var b = {
    V: function (x, y, z) { return new Vec(x, y, z); },
    at: function (x, y, z) {
      if (x === undefined) return origin.clone();
      return toVec(x, y, z);
    },
    origin: function () { return origin.clone(); },
    set: function (pos, block) {
      put(toVec(pos), blockSpec(block));
      return b;
    },
    box: function (a, c, d) {
      var u = unpack(a, c, d);
      return box(u.from, u.to, u.block);
    },
    fill: function (a, c, d) {
      var u = unpack(a, c, d);
      return box(u.from, u.to, u.block);
    },
    hollow: function (a, c, d) {
      var u = unpack(a, c, d);
      return hollow(u.from, u.to, u.block);
    },
    walls: function (a, c, d) {
      var u = unpack(a, c, d);
      return walls(u.from, u.to, u.block);
    },
    line: function (a, c, d) {
      return line(a, c, d);
    },
    sphere: function (a, radius, block, options) {
      return sphere(a, radius, block, options);
    },
    cylinder: function (arg) {
      return cylinder(arg);
    },
    cone: function (arg) {
      return cone(arg);
    },
    replaceRecorded: function (a, c, d, e) {
      replaceRecorded(a, c, d, e);
      return b;
    },
    clear: function (a, c) {
      var u = unpack(a, c);
      return box(u.from, u.to, 'minecraft:air');
    },
    count: function () { return ops.size; },
    log: function (message) { logs.push(String(message)); }
  };
  Object.freeze(b);

  function parseHex(hex) {
    var s = String(hex).trim().replace('#', '');
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    if (!/^[0-9a-fA-F]{6}$/.test(s)) throw new Error('invalid hex color: ' + hex);
    return [parseInt(s.slice(0, 2), 16) / 255, parseInt(s.slice(2, 4), 16) / 255, parseInt(s.slice(4, 6), 16) / 255];
  }
  function lin(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  function piv(t) { return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; }
  function toLab(rgb) {
    var r = lin(rgb[0]), g = lin(rgb[1]), bl = lin(rgb[2]);
    var x = (r * 0.4124564 + g * 0.3575761 + bl * 0.1804375) / 0.95047;
    var y = r * 0.2126729 + g * 0.7151522 + bl * 0.072175;
    var z = (r * 0.0193339 + g * 0.1191920 + bl * 0.9503041) / 1.08883;
    var fx = piv(x), fy = piv(y), fz = piv(z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  }
  function filterEntries(opts) {
    var category = opts && opts.category ? String(opts.category) : null;
    var tag = opts && opts.tag ? String(opts.tag) : null;
    if (tag && tag.indexOf(':') < 0) tag = 'minecraft:' + tag;
    var result = [];
    for (var i = 0; i < paletteEntries.length; i++) {
      var entry = paletteEntries[i];
      if (category && entry.category !== category) continue;
      if (tag && entry.tags.indexOf(tag) < 0) continue;
      result.push(entry);
    }
    return result;
  }
  function nearestEntries(hex, k, opts) {
    var target = toLab(parseHex(hex));
    var pool = filterEntries(opts);
    var scored = [];
    for (var i = 0; i < pool.length; i++) {
      var lab = toLab(parseHex(pool[i].hex));
      var dl = lab[0] - target[0], da = lab[1] - target[1], db = lab[2] - target[2];
      scored.push({ entry: pool[i], d2: dl * dl + da * da + db * db });
    }
    scored.sort(function (a, b) { return a.d2 - b.d2; });
    var out = [];
    for (var j = 0; j < scored.length && j < k; j++) {
      out.push({
        id: scored[j].entry.id,
        hex: scored[j].entry.hex,
        category: scored[j].entry.category,
        tags: scored[j].entry.tags,
        distance: Math.sqrt(scored[j].d2)
      });
    }
    return out;
  }

  var palette = {
    nearest: function (hex, opts) {
      var found = nearestEntries(hex, 1, opts);
      return found.length ? found[0].id : null;
    },
    find: function (hex, opts) {
      return nearestEntries(hex, (opts && opts.k) || 5, opts);
    },
    byTag: function (tag) {
      return filterEntries({ tag: tag }).map(function (e) { return e.id; });
    },
    byCategory: function (category) {
      return filterEntries({ category: category }).map(function (e) { return e.id; });
    },
    random: function (opts) {
      var pool = filterEntries(opts);
      return pool.length ? pool[Math.floor(Math.random() * pool.length)].id : null;
    },
    categories: function () {
      var counts = Object.create(null);
      for (var i = 0; i < paletteEntries.length; i++) {
        var c = paletteEntries[i].category;
        counts[c] = (counts[c] || 0) + 1;
      }
      var out = [];
      for (var key in counts) out.push({ name: key, count: counts[key] });
      out.sort(function (a, b) { return b.count - a.count; });
      return out;
    },
    list: function () {
      return paletteEntries.map(function (e) { return e.id; });
    }
  };
  Object.freeze(palette);

  var consoleObject = {
    log: function () { logs.push(Array.prototype.slice.call(arguments).map(String).join(' ')); },
    info: function () { logs.push(Array.prototype.slice.call(arguments).map(String).join(' ')); },
    warn: function () { logs.push('warn: ' + Array.prototype.slice.call(arguments).map(String).join(' ')); },
    error: function () { logs.push('error: ' + Array.prototype.slice.call(arguments).map(String).join(' ')); }
  };

  var player = Object.freeze({
    x: playerData.x,
    y: playerData.y,
    z: playerData.z,
    eyeY: playerData.eyeY,
    yaw: playerData.yaw,
    pitch: playerData.pitch,
    dimension: playerData.dimension,
    creative: playerData.creative,
    opLevel: playerData.opLevel,
    strategy: playerData.strategy,
    reach: playerData.reach,
    block: Object.freeze({
      x: Math.floor(playerData.x),
      y: Math.floor(playerData.y),
      z: Math.floor(playerData.z)
    })
  });

  Object.defineProperty(globalThis, 'b', { value: b, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'palette', { value: palette, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'player', { value: player, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'console', { value: consoleObject, writable: false, configurable: false });
  Object.defineProperty(globalThis, '__mcpExtract', {
    value: function () {
      var list = Array.from(ops.values());
      list.sort(function (a, c) { return a.y - c.y || a.x - c.x || a.z - c.z; });
      var bbox = null;
      if (list.length > 0) {
        var minX = Infinity, minY = Infinity, minZ = Infinity;
        var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (var i = 0; i < list.length; i++) {
          var op = list[i];
          if (op.x < minX) minX = op.x;
          if (op.y < minY) minY = op.y;
          if (op.z < minZ) minZ = op.z;
          if (op.x > maxX) maxX = op.x;
          if (op.y > maxY) maxY = op.y;
          if (op.z > maxZ) maxZ = op.z;
        }
        bbox = { minX: minX, minY: minY, minZ: minZ, maxX: maxX, maxY: maxY, maxZ: maxZ };
      }
      return JSON.stringify({
        ops: list,
        logs: logs,
        origin: [origin.x, origin.y, origin.z],
        anchorApplied: !!anchorData,
        bbox: bbox,
        playerBlock: [Math.floor(playerData.x), Math.floor(playerData.y), Math.floor(playerData.z)],
        stats: { duplicateWrites: duplicateWrites, ops: ops.size, maxOps: MAX_OPS }
      });
    },
    writable: false,
    configurable: false
  });

  delete globalThis.__palette;
  delete globalThis.__player;
  delete globalThis.__anchor;
  delete globalThis.__maxOps;
})();
`;

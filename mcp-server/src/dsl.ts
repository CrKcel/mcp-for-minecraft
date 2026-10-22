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
  var worldData = globalThis.__world || null;
  var MAX_LOG_ENTRIES = 200;
  var MAX_LOG_LENGTH = 4000;
  var MAX_DATA_OPS = 2000;
  var MAX_ENTITY_OPS = 512;
  var MAX_SNBT_LENGTH = 8192;
  var logs = [];
  var logsTruncated = 0;
  var ops = new Map();
  var dataOps = new Map();
  var entityOps = [];
  var entityKeys = Object.create(null);
  var duplicateWrites = 0;
  var internalOverwrites = 0;

  function formatLogArg(value) {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return value.message;
    if (typeof value === 'undefined') return 'undefined';
    if (typeof value === 'function') return '[function]';
    try {
      var json = JSON.stringify(value);
      return json === undefined ? String(value) : json;
    } catch (e) {
      return String(value);
    }
  }

  function addLog(level, args) {
    if (logs.length >= MAX_LOG_ENTRIES - 1) {
      logsTruncated++;
      return;
    }
    var line = Array.prototype.slice.call(args).map(formatLogArg).join(' ');
    if (level === 'warn') line = 'warn: ' + line;
    else if (level === 'error') line = 'error: ' + line;
    if (line.length > MAX_LOG_LENGTH) {
      line = line.slice(0, MAX_LOG_LENGTH) + '… [truncated]';
    }
    logs.push(line);
  }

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
  var propSchemas = Object.create(null);
  for (var ki = 0; ki < allBlockIds.length; ki++) known[allBlockIds[ki]] = true;
  for (var kj = 0; kj < paletteEntries.length; kj++) {
    known[paletteEntries[kj].id] = true;
    if (paletteEntries[kj].props) propSchemas[paletteEntries[kj].id] = paletteEntries[kj].props;
  }
  known['minecraft:air'] = true;

  function blockSpec(value) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('block must be a non-empty string');
    var s = value.trim();
    if (s.charAt(0) === '#') throw new Error('tags cannot be placed directly, use a concrete block id');
    if (s.indexOf(':') < 0) s = 'minecraft:' + s;
    var parts = splitSpec(s);
    var base = parts.base;
    if (!known[base]) {
      throw new Error("unknown block id '" + base + "' (not in the block registry; use get_palette / palette.list(); tags are not allowed)");
    }
    var schema = propSchemas[base];
    for (var key in parts.props) {
      if (!schema || schema[key] === undefined) {
        var allowed = schema ? Object.keys(schema).join(', ') : 'none';
        throw new Error(
          "unknown property '" + key + "' for " + base + ' (allowed: ' + allowed + ')'
        );
      }
      if (schema[key].indexOf(parts.props[key]) < 0) {
        throw new Error(
          "invalid value '" + parts.props[key] + "' for " + base + '.' + key +
          ' (allowed: ' + schema[key].join(', ') + ')'
        );
      }
    }
    return s;
  }

  function normalizeId(value, label) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error((label || 'block') + ' must be a non-empty string');
    }
    var s = value.trim();
    if (s.charAt(0) === '#') throw new Error('tags cannot be placed directly, use a concrete block id');
    if (s.indexOf(':') < 0) s = 'minecraft:' + s;
    return s;
  }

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
    var octaves = Math.max(1, Math.floor(Number(o.octaves === undefined ? 4 : o.octaves)));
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

  function familyStems(id) {
    var colon = id.indexOf(':');
    var ns = colon >= 0 ? id.slice(0, colon) : 'minecraft';
    var base = colon >= 0 ? id.slice(colon + 1) : id;
    var stems = [base];
    function add(stem) {
      if (stem && stems.indexOf(stem) < 0) stems.push(stem);
    }
    if (/_planks$/.test(base)) add(base.replace(/_planks$/, ''));
    if (/_bricks$/.test(base)) add(base.replace(/_bricks$/, '_brick'));
    if (/_tiles$/.test(base)) add(base.replace(/_tiles$/, '_tile'));
    if (/_block$/.test(base)) add(base.replace(/_block$/, ''));
    if (/_wool$/.test(base)) add(base.replace(/_wool$/, ''));
    if (base === 'bricks') add('brick');
    if (base === 'tiles') add('tile');
    return { ns: ns, stems: stems };
  }

  var familyCache = Object.create(null);

  function findFamilyBlock(ns, name) {
    var id = ns + ':' + name;
    if (known[id]) return id;
    var vanilla = 'minecraft:' + name;
    return known[vanilla] ? vanilla : null;
  }

  function family(id, options) {
    var normalized = blockSpec(id);
    var plain = normalized.split('[')[0];
    var forms = familyCache[plain];
    if (!forms) {
      var info = familyStems(plain);
      forms = Object.create(null);
      var suffixes = {
        stairs: '_stairs', slab: '_slab', wall: '_wall',
        fence: '_fence', fence_gate: '_fence_gate', pane: '_pane'
      };
      for (var key in suffixes) {
        for (var i = 0; i < info.stems.length; i++) {
          var found = findFamilyBlock(info.ns, info.stems[i] + suffixes[key]);
          if (found) { forms[key] = found; break; }
        }
      }
      familyCache[plain] = forms;
    }
    var def = { block: plain };
    for (var f in forms) def[f] = forms[f];
    if (options) {
      for (var k in options) def[k] = options[k];
    }
    return material(def);
  }

  function material(def) {
    if (!def || typeof def !== 'object' || Array.isArray(def)) {
      throw new Error('material expects an object like { block, stairs?, slab?, wall?, variants? }');
    }
    var base = def.block || (def.blocks && def.blocks[0]);
    if (!base) throw new Error('material requires a block');
    var forms = { stairs: def.stairs, slab: def.slab, wall: def.wall, fence: def.fence, fence_gate: def.fence_gate, pane: def.pane };
    var variants = [];
    var list = def.variants || [];
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      var block, weight;
      if (typeof entry === 'string') {
        block = entry;
        weight = 0.05;
      } else if (Array.isArray(entry)) {
        block = entry[0];
        weight = entry.length > 1 ? Number(entry[1]) : 0.05;
      } else if (entry && typeof entry === 'object') {
        block = entry.block;
        weight = entry.weight === undefined ? 0.05 : Number(entry.weight);
      } else {
        throw new Error('material variant must be a string, [block, weight] or { block, weight }');
      }
      if (!isFinite(weight) || weight < 0) throw new Error('material variant weight must be a number >= 0');
      variants.push(Object.freeze({ block: blockSpec(block), weight: weight }));
    }
    var m = {
      __material: true,
      block: blockSpec(base),
      variants: Object.freeze(variants),
      stairs: forms.stairs ? blockSpec(forms.stairs) : null,
      slab: forms.slab ? blockSpec(forms.slab) : null,
      wall: forms.wall ? blockSpec(forms.wall) : null,
      fence: forms.fence ? blockSpec(forms.fence) : null,
      fence_gate: forms.fence_gate ? blockSpec(forms.fence_gate) : null,
      pane: forms.pane ? blockSpec(forms.pane) : null,
      seed: def.seed === undefined ? 0 : (Number(def.seed) | 0)
    };
    return Object.freeze(m);
  }

  function mat(def) { return material(def); }
  mat.family = family;

  function pickVariant(m, x, y, z) {
    var list = m.variants;
    if (!list.length) return m.block;
    var total = 0;
    for (var i = 0; i < list.length; i++) total += list[i].weight;
    var r = hash01(x, y, z, m.seed);
    if (total <= 1) {
      if (r >= total) return m.block;
      var t = r;
      for (var j = 0; j < list.length; j++) {
        if (t < list[j].weight) return list[j].block;
        t -= list[j].weight;
      }
      return m.block;
    }
    var scaled = r * total;
    for (var k = 0; k < list.length; k++) {
      if (scaled < list[k].weight) return list[k].block;
      scaled -= list[k].weight;
    }
    return list[list.length - 1].block;
  }

  function resolveBlock(spec, x, y, z) {
    if (typeof spec === 'string') return blockSpec(spec);
    if (spec && spec.__material) return blockSpec(pickVariant(spec, x, y, z));
    throw new Error('block must be a block id string or material(...)');
  }

  function blockValue(value) {
    if (value && value.__material) return value;
    return blockSpec(value);
  }

  function materialBlock(value) {
    if (typeof value === 'string') return blockSpec(value);
    if (value && value.__material) return value.block;
    throw new Error('expected a block id or material(...)');
  }

  function materialForm(value, form) {
    if (value && value.__material) return value[form] || null;
    if (typeof value === 'string') {
      var found = family(value);
      return found[form] || null;
    }
    return null;
  }

  function splitSpec(spec) {
    var text = String(spec).trim();
    var bracket = text.indexOf('[');
    if (bracket < 0) return { base: text, props: Object.create(null) };
    if (text.charAt(text.length - 1) !== ']') throw new Error('invalid block state: ' + text);
    var body = text.slice(bracket + 1, text.length - 1);
    var props = Object.create(null);
    if (body) {
      var pairs = body.split(',');
      for (var i = 0; i < pairs.length; i++) {
        var eq = pairs[i].indexOf('=');
        if (eq <= 0) throw new Error('invalid block property: ' + pairs[i]);
        var key = pairs[i].slice(0, eq).trim();
        var value = pairs[i].slice(eq + 1).trim();
        if (!key || !value) throw new Error('invalid block property: ' + pairs[i]);
        if (props[key] !== undefined) throw new Error('duplicate block property: ' + key);
        props[key] = value;
      }
    }
    return { base: text.slice(0, bracket), props: props };
  }

  function withProps(spec, props, onlyMissing) {
    var parts = splitSpec(spec);
    for (var key in props) {
      if (!onlyMissing || parts.props[key] === undefined) parts.props[key] = props[key];
    }
    var keys = Object.keys(parts.props).sort();
    if (!keys.length) return parts.base;
    var out = [];
    for (var i = 0; i < keys.length; i++) out.push(keys[i] + '=' + parts.props[keys[i]]);
    return parts.base + '[' + out.join(',') + ']';
  }

  function rawSnbt(text) { return { __rawSnbt: String(text) }; }

  function snbtString(value) {
    return JSON.stringify(String(value));
  }

  function snbtKey(key) {
    return /^[A-Za-z0-9_+.-]+$/.test(key) ? key : snbtString(key);
  }

  function snbt(value) {
    if (value === undefined || value === null) return null;
    if (typeof value === 'string') return snbtString(value);
    if (typeof value === 'boolean') return value ? '1b' : '0b';
    if (typeof value === 'number') {
      if (!isFinite(value)) throw new Error('invalid NBT number: ' + value);
      return Number.isInteger(value) ? String(value) : String(value) + 'd';
    }
    if (Array.isArray(value)) {
      var items = [];
      for (var i = 0; i < value.length; i++) {
        var item = snbt(value[i]);
        if (item !== null) items.push(item);
      }
      return '[' + items.join(',') + ']';
    }
    if (typeof value === 'object') {
      if (value.__rawSnbt !== undefined) return String(value.__rawSnbt);
      var parts = [];
      var keys = Object.keys(value);
      for (var k = 0; k < keys.length; k++) {
        var part = snbt(value[keys[k]]);
        if (part !== null) parts.push(snbtKey(keys[k]) + ':' + part);
      }
      return '{' + parts.join(',') + '}';
    }
    throw new Error('unsupported NBT value: ' + typeof value);
  }

  function snbtText(value, label) {
    var text = typeof value === 'string' ? value : snbt(value);
    if (text === null || text === '') text = '{}';
    if (text.length > MAX_SNBT_LENGTH) {
      throw new Error((label || 'NBT') + ' is longer than ' + MAX_SNBT_LENGTH + ' characters');
    }
    return text;
  }

  function normalizeItemId(value) {
    return normalizeId(value, 'item');
  }

  function itemSnbt(item, count, components, label) {
    var id = normalizeItemId(item);
    var amount = count === undefined ? 1 : Math.floor(Number(count));
    if (!isFinite(amount) || amount < 1) amount = 1;
    var parts = ['id:' + snbtString(id), 'count:' + String(amount)];
    if (components !== undefined && components !== null) {
      var compText = typeof components === 'string' ? components : snbt(components);
      if (compText && compText !== '{}') parts.push('components:' + compText);
    }
    return '{' + parts.join(',') + '}';
  }

  function composedId(base, suffix) {
    var normalized = normalizeId(base, 'block');
    var bracket = normalized.indexOf('[');
    if (bracket >= 0) normalized = normalized.slice(0, bracket);
    var colon = normalized.indexOf(':');
    var ns = colon >= 0 ? normalized.slice(0, colon) : 'minecraft';
    var name = colon >= 0 ? normalized.slice(colon + 1) : normalized;
    return ns + ':' + name + suffix;
  }

  function dataKey(x, y, z) { return x + ',' + y + ',' + z; }

  function commitData(x, y, z, text) {
    var value = typeof text === 'string' ? text : snbtText(text, 'block NBT');
    if (value.length > MAX_SNBT_LENGTH) {
      throw new Error('block NBT is longer than ' + MAX_SNBT_LENGTH + ' characters (at ' + x + ', ' + y + ', ' + z + ')');
    }
    var key = dataKey(x, y, z);
    if (!dataOps.has(key) && dataOps.size >= MAX_DATA_OPS) {
      throw new Error('decoration data limit exceeded (' + MAX_DATA_OPS + ' block entities)');
    }
    dataOps.set(key, { x: x, y: y, z: z, nbt: value });
  }

  function normalizeEntitySpec(spec) {
    if (!spec || typeof spec !== 'object') throw new Error('entity expects {type, x, y, z, nbt}');
    var type = normalizeId(spec.type, 'entity type');
    var x = num(spec.x, 'x');
    var y = num(spec.y, 'y');
    var z = num(spec.z, 'z');
    var facing = spec.facing === undefined ? undefined : String(spec.facing).toLowerCase();
    if (facing !== undefined && ['north', 'east', 'south', 'west', 'up', 'down'].indexOf(facing) < 0) {
      throw new Error("entity facing must be north, east, south, west, up or down (at " + x + ', ' + y + ', ' + z + ')');
    }
    var yaw = spec.yaw === undefined ? undefined : Number(spec.yaw);
    var pitch = spec.pitch === undefined ? undefined : Number(spec.pitch);
    if (yaw !== undefined && !isFinite(yaw)) throw new Error('entity yaw must be a number (at ' + x + ', ' + y + ', ' + z + ')');
    if (pitch !== undefined && !isFinite(pitch)) throw new Error('entity pitch must be a number (at ' + x + ', ' + y + ', ' + z + ')');
    return {
      type: type,
      x: x,
      y: y,
      z: z,
      facing: facing,
      yaw: yaw,
      pitch: pitch,
      nbt: snbtText(spec.nbt === undefined ? '{}' : spec.nbt, 'entity NBT')
    };
  }

  function commitEntity(spec) {
    var normalized = normalizeEntitySpec(spec);
    var key = normalized.type + '@' + normalized.x + ',' + normalized.y + ',' + normalized.z;
    if (entityKeys[key] !== undefined) {
      entityOps[entityKeys[key]] = normalized;
      return;
    }
    if (entityOps.length >= MAX_ENTITY_OPS) {
      throw new Error('decoration entity limit exceeded (' + MAX_ENTITY_OPS + ' entities)');
    }
    entityKeys[key] = entityOps.length;
    entityOps.push(normalized);
  }

  var DIRS = ['north', 'east', 'south', 'west'];

  function rotateDir(name, quarter) {
    var i = DIRS.indexOf(name);
    return i < 0 ? name : DIRS[(i + quarter) % 4];
  }

  function mirrorDir(name, axis) {
    if (axis === 'x') {
      if (name === 'east') return 'west';
      if (name === 'west') return 'east';
    } else if (axis === 'z') {
      if (name === 'north') return 'south';
      if (name === 'south') return 'north';
    }
    return name;
  }

  function swapLR(value) {
    if (value === 'left') return 'right';
    if (value === 'right') return 'left';
    if (value === 'inner_left') return 'inner_right';
    if (value === 'inner_right') return 'inner_left';
    if (value === 'outer_left') return 'outer_right';
    if (value === 'outer_right') return 'outer_left';
    return value;
  }

  function swapTB(value) {
    if (value === 'top') return 'bottom';
    if (value === 'bottom') return 'top';
    if (value === 'up') return 'down';
    if (value === 'down') return 'up';
    if (value === 'upper') return 'lower';
    if (value === 'lower') return 'upper';
    return value;
  }

  function transformState(spec, quarter, mirrorAxis) {
    if (!spec || spec.indexOf('[') < 0) return spec;
    var parts = splitSpec(spec);
    var map = parts.props;
    if (mirrorAxis) {
      var mirrored = Object.create(null);
      for (var k in map) {
        var key = k;
        if (k === 'north' || k === 'east' || k === 'south' || k === 'west') key = mirrorDir(k, mirrorAxis);
        mirrored[key] = map[k];
      }
      map = mirrored;
      if (map.facing) map.facing = mirrorDir(map.facing, mirrorAxis);
      if (mirrorAxis !== 'y') {
        if (map.shape) map.shape = swapLR(map.shape);
        if (map.hinge) map.hinge = swapLR(map.hinge);
      } else {
        if (map.half) map.half = swapTB(map.half);
        if (map.type) map.type = swapTB(map.type);
        if (map.vertical_direction) map.vertical_direction = swapTB(map.vertical_direction);
      }
    }
    if (quarter) {
      var rotated = Object.create(null);
      for (var k2 in map) {
        var key2 = k2;
        if (k2 === 'north' || k2 === 'east' || k2 === 'south' || k2 === 'west') key2 = rotateDir(k2, quarter);
        rotated[key2] = map[k2];
      }
      map = rotated;
      if (map.facing) map.facing = rotateDir(map.facing, quarter);
      if (quarter % 2 === 1 && map.axis) {
        if (map.axis === 'x') map.axis = 'z';
        else if (map.axis === 'z') map.axis = 'x';
      }
      if (map.rotation !== undefined) {
        var rotation = parseInt(map.rotation, 10);
        if (!isNaN(rotation)) map.rotation = String(((rotation - 4 * quarter) % 16 + 16) % 16);
      }
    }
    var keys = Object.keys(map).sort();
    if (!keys.length) return parts.base;
    var out = [];
    for (var i = 0; i < keys.length; i++) out.push(keys[i] + '=' + map[keys[i]]);
    return parts.base + '[' + out.join(',') + ']';
  }

  function transformPoint(x, y, z, quarter, mirrorAxis) {
    if (mirrorAxis === 'x') x = -x;
    else if (mirrorAxis === 'y') y = -y;
    else if (mirrorAxis === 'z') z = -z;
    for (var i = 0; i < quarter; i++) {
      var nx = -z;
      z = x;
      x = nx;
    }
    return { x: x, y: y, z: z };
  }

  function commit(x, y, z, spec, internal) {
    var key = x + ',' + y + ',' + z;
    if (!ops.has(key) && ops.size >= MAX_OPS) {
      throw new Error('operation limit exceeded (' + MAX_OPS + ' blocks); split the build into smaller jobs');
    }
    if (ops.has(key)) {
      if (internal) internalOverwrites++;
      else duplicateWrites++;
    }
    var block;
    try {
      block = resolveBlock(spec, x, y, z);
    } catch (error) {
      throw new Error(error.message + ' (at ' + x + ', ' + y + ', ' + z + ')');
    }
    ops.set(key, { x: x, y: y, z: z, block: block });
  }

  var capture = null;

  function put(v, spec, internal) {
    if (capture) {
      capture.push({ kind: 'block', x: v.x, y: v.y, z: v.z, spec: spec, internal: !!internal });
      return;
    }
    commit(v.x, v.y, v.z, spec, internal);
  }

  function putInternal(v, spec) {
    put(v, spec, true);
  }

  function putData(v, nbt, internal) {
    var text = typeof nbt === 'string' ? nbt : snbtText(nbt, 'block NBT');
    if (text.length > MAX_SNBT_LENGTH) {
      throw new Error('block NBT is longer than ' + MAX_SNBT_LENGTH + ' characters (at ' + v.x + ', ' + v.y + ', ' + v.z + ')');
    }
    if (capture) {
      capture.push({ kind: 'data', x: v.x, y: v.y, z: v.z, nbt: text, internal: !!internal });
      return;
    }
    commitData(v.x, v.y, v.z, text);
  }

  function putEntity(spec, internal) {
    var normalized = normalizeEntitySpec(spec);
    if (capture) {
      capture.push({
        kind: 'entity',
        x: normalized.x,
        y: normalized.y,
        z: normalized.z,
        entity: normalized,
        internal: !!internal
      });
      return;
    }
    commitEntity(normalized);
  }

  function group(options, fn) {
    if (typeof options === 'function') { fn = options; options = {}; }
    var opts = options || {};
    if (typeof fn !== 'function') throw new Error('group expects a callback');
    var base = opts.at !== undefined ? toVec(opts.at) : new Vec(0, 0, 0);
    var quarter = 0;
    if (opts.rotate !== undefined) {
      var degrees = Number(opts.rotate);
      if (!isFinite(degrees) || Math.abs(degrees / 90 - Math.round(degrees / 90)) > 1e-6) {
        throw new Error('group rotate must be a multiple of 90 degrees');
      }
      quarter = ((Math.round(degrees / 90) % 4) + 4) % 4;
    }
    if (opts.quarter !== undefined) quarter = ((Math.round(Number(opts.quarter)) % 4) + 4) % 4;
    var mirrorAxis = opts.mirror ? String(opts.mirror).toLowerCase() : null;
    if (mirrorAxis && mirrorAxis !== 'x' && mirrorAxis !== 'y' && mirrorAxis !== 'z') {
      throw new Error("group mirror must be 'x', 'y' or 'z'");
    }
    var repeatCount = 1;
    var step = new Vec(0, 0, 0);
    var repeat = opts.repeat;
    if (!repeat && (opts.count !== undefined || opts.step !== undefined)) {
      repeat = { count: opts.count, step: opts.step };
    }
    if (repeat) {
      repeatCount = Math.max(1, Math.floor(Number(repeat.count) || 1));
      if (repeat.step !== undefined) step = toVec(repeat.step);
    }
    var variantSpace = opts.variantSpace === 'world' ? 'world' : 'local';
    var buffer = [];
    var previous = capture;
    capture = buffer;
    try {
      fn();
    } finally {
      capture = previous;
    }
    for (var r = 0; r < repeatCount; r++) {
      for (var i = 0; i < buffer.length; i++) {
        var op = buffer[i];
        var point = transformPoint(op.x, op.y, op.z, quarter, mirrorAxis);
        var wx = base.x + point.x + step.x * r;
        var wy = base.y + point.y + step.y * r;
        var wz = base.z + point.z + step.z * r;
        if (op.kind === 'data') {
          putData(new Vec(wx, wy, wz), op.nbt, op.internal);
          continue;
        }
        if (op.kind === 'entity') {
          var source = op.entity;
          var facing = source.facing;
          if (facing) {
            if (facing === 'up' || facing === 'down') {
              if (mirrorAxis === 'y') facing = facing === 'up' ? 'down' : 'up';
            } else {
              facing = rotateDir(facing, quarter);
              if (mirrorAxis) facing = mirrorDir(facing, mirrorAxis);
            }
          }
          var yaw = source.yaw;
          if (yaw !== undefined) {
            yaw = yaw + 90 * quarter;
            if (mirrorAxis === 'x') yaw = -yaw;
            else if (mirrorAxis === 'z') yaw = 180 - yaw;
            yaw = ((yaw % 360) + 360) % 360;
          }
          var pitch = source.pitch;
          if (pitch !== undefined && mirrorAxis === 'y') pitch = -pitch;
          putEntity({
            type: source.type,
            x: wx, y: wy, z: wz,
            facing: facing,
            yaw: yaw,
            pitch: pitch,
            nbt: source.nbt
          }, op.internal);
          continue;
        }
        var resolved;
        try {
          resolved = variantSpace === 'world'
            ? resolveBlock(op.spec, wx, wy, wz)
            : resolveBlock(op.spec, op.x, op.y, op.z);
        } catch (error) {
          throw new Error(error.message + ' (at ' + wx + ', ' + wy + ', ' + wz + ')');
        }
        var spec = transformState(resolved, quarter, mirrorAxis);
        put(new Vec(wx, wy, wz), spec, op.internal);
      }
    }
    return b;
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
    var spec = blockValue(block);
    for (var y = r.y1; y <= r.y2; y++) {
      for (var x = r.x1; x <= r.x2; x++) {
        for (var z = r.z1; z <= r.z2; z++) put(new Vec(x, y, z), spec);
      }
    }
    return b;
  }

  function hollow(from, to, block) {
    var r = region(from, to);
    var spec = blockValue(block);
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
    var spec = blockValue(block);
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
    var spec = blockValue(block);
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
      spec = blockValue(arg.block);
      isHollow = !!arg.hollow;
    } else {
      center = toVec(arg);
      r = Number(radius);
      spec = blockValue(block);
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
    var spec = blockValue(arg.block);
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

  function finalizeConnections() {
    var changed = [];
    ops.forEach(function (op) {
      var base = baseOf(op.block);
      var kind = /_wall$/.test(base) ? 'wall'
        : /_fence$/.test(base) ? 'fence'
          : /_pane$/.test(base) ? 'pane'
            : /_bars$/.test(base) ? 'bars' : null;
      if (!kind) return;
      var current = splitSpec(op.block).props;
      var props = {};
      var dirs = { north: [0, 0, -1], east: [1, 0, 0], south: [0, 0, 1], west: [-1, 0, 0] };
      for (var name in dirs) {
        var delta = dirs[name];
        var key = (op.x + delta[0]) + ',' + (op.y + delta[1]) + ',' + (op.z + delta[2]);
        var neighbor = ops.get(key);
        var connect = false;
        if (neighbor) {
          var neighborBase = baseOf(neighbor.block);
          if (kind === 'wall') connect = /_wall$/.test(neighborBase);
          else if (kind === 'fence') connect = neighborBase === base || /_fence$/.test(neighborBase);
          else if (kind === 'bars') {
            connect = /_bars$/.test(neighborBase) || /_pane$/.test(neighborBase) ||
              neighborBase === 'minecraft:glass' || /_glass$/.test(neighborBase);
          } else {
            connect = neighborBase === base || /_pane$/.test(neighborBase) ||
              /_bars$/.test(neighborBase) || neighborBase === 'minecraft:glass' ||
              /_glass$/.test(neighborBase);
          }
        }
        if (current[name] === undefined) {
          props[name] = kind === 'wall' ? (connect ? 'low' : 'none') : (connect ? 'true' : 'false');
        }
      }
      if (kind === 'wall' && current.up === undefined) {
        var above = ops.get(op.x + ',' + (op.y + 1) + ',' + op.z);
        props.up = above && /_wall$/.test(baseOf(above.block)) ? 'true' : 'false';
      }
      if (Object.keys(props).length) changed.push({ op: op, props: props });
    });
    for (var i = 0; i < changed.length; i++) {
      changed[i].op.block = withProps(changed[i].op.block, changed[i].props, true);
    }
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
    var spec = blockValue(block);
    var patterns = null;
    if (match !== true && match !== null && match !== undefined) {
      var list = Array.isArray(match) ? match : [match];
      patterns = [];
      for (var i = 0; i < list.length; i++) patterns.push(list[i]);
    }
    function matches(opBlock) {
      if (!patterns) return true;
      for (var p = 0; p < patterns.length; p++) {
        if (matchesRecorded(opBlock, patterns[p])) return true;
      }
      return false;
    }
    var changed = 0;
    if (capture) {
      for (var c = 0; c < capture.length; c++) {
        var entry = capture[c];
        if (entry.kind !== 'block') continue;
        if (entry.x < r.x1 || entry.x > r.x2 || entry.y < r.y1 || entry.y > r.y2 || entry.z < r.z1 || entry.z > r.z2) continue;
        if (!matches(resolveBlock(entry.spec, entry.x, entry.y, entry.z))) continue;
        entry.spec = spec;
        changed++;
      }
      return changed;
    }
    ops.forEach(function (op) {
      if (op.x < r.x1 || op.x > r.x2 || op.y < r.y1 || op.y > r.y2 || op.z < r.z1 || op.z > r.z2) return;
      if (!matches(op.block)) return;
      op.block = resolveBlock(spec, op.x, op.y, op.z);
      changed++;
    });
    return changed;
  }

  function copyOrMoveRegion(from, to, options, removeSource) {
    var r = region(from, to);
    var opts = options || {};
    var offset = opts.offset !== undefined ? toVec(opts.offset) : new Vec(0, 0, 0);
    var quarter = 0;
    if (opts.rotate !== undefined) {
      var degrees = Number(opts.rotate);
      if (!isFinite(degrees) || Math.abs(degrees / 90 - Math.round(degrees / 90)) > 1e-6) {
        throw new Error('region rotate must be a multiple of 90 degrees');
      }
      quarter = ((Math.round(degrees / 90) % 4) + 4) % 4;
    }
    var mirrorAxis = opts.mirror ? String(opts.mirror).toLowerCase() : null;
    if (mirrorAxis && mirrorAxis !== 'x' && mirrorAxis !== 'y' && mirrorAxis !== 'z') {
      throw new Error("region mirror must be 'x', 'y' or 'z'");
    }
    var patterns = null;
    if (opts.match !== undefined && opts.match !== true) {
      var list = Array.isArray(opts.match) ? opts.match : [opts.match];
      patterns = list;
    }
    var includeAir = !!opts.includeAir;
    var entries = [];
    ops.forEach(function (op) {
      if (op.x < r.x1 || op.x > r.x2 || op.y < r.y1 || op.y > r.y2 || op.z < r.z1 || op.z > r.z2) return;
      var base = baseOf(op.block);
      if (!includeAir && (base === 'minecraft:air' || base === 'minecraft:cave_air' || base === 'minecraft:void_air')) return;
      if (patterns) {
        var matched = false;
        for (var i = 0; i < patterns.length; i++) {
          if (matchesRecorded(op.block, patterns[i])) { matched = true; break; }
        }
        if (!matched) return;
      }
      entries.push({ x: op.x, y: op.y, z: op.z, block: op.block });
    });
    if (removeSource) {
      for (var d = 0; d < entries.length; d++) {
        ops.delete(entries[d].x + ',' + entries[d].y + ',' + entries[d].z);
      }
    }
    var w = r.x2 - r.x1 + 1;
    var depth = r.z2 - r.z1 + 1;
    var height = r.y2 - r.y1 + 1;
    var cx = (w - 1) / 2;
    var cz = (depth - 1) / 2;
    var count = 0;
    for (var e = 0; e < entries.length; e++) {
      var entry = entries[e];
      var lx = entry.x - r.x1;
      var ly = entry.y - r.y1;
      var lz = entry.z - r.z1;
      if (mirrorAxis === 'x') lx = w - 1 - lx;
      else if (mirrorAxis === 'y') ly = height - 1 - ly;
      else if (mirrorAxis === 'z') lz = depth - 1 - lz;
      if (quarter) {
        var dx = lx - cx;
        var dz = lz - cz;
        var nx = lx;
        var nz = lz;
        if (quarter === 1) { nx = -dz + (depth - 1) / 2; nz = dx + (w - 1) / 2; }
        else if (quarter === 2) { nx = -dx + (w - 1) / 2; nz = -dz + (depth - 1) / 2; }
        else { nx = dz + (depth - 1) / 2; nz = -dx + (w - 1) / 2; }
        lx = Math.round(nx);
        lz = Math.round(nz);
      }
      var wx = r.x1 + lx + offset.x;
      var wy = r.y1 + ly + offset.y;
      var wz = r.z1 + lz + offset.z;
      put(new Vec(wx, wy, wz), transformState(entry.block, quarter, mirrorAxis));
      count++;
    }
    return count;
  }

  function doorComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('door expects { at, facing?, hinge?, block?, open? }');
    }
    var at = toVec(arg.at);
    var facing = String(arg.facing || 'south').toLowerCase();
    if (DIRS.indexOf(facing) < 0) throw new Error('door facing must be north, east, south or west');
    var hinge = String(arg.hinge || 'left').toLowerCase();
    if (hinge !== 'left' && hinge !== 'right') throw new Error("door hinge must be 'left' or 'right'");
    var block = arg.block || arg.material || 'minecraft:oak_door';
    var base = materialBlock(block);
    var open = !!arg.open;
    var common = { facing: facing, hinge: hinge, open: open ? 'true' : 'false' };
    putInternal(at, withProps(base, { facing: common.facing, hinge: common.hinge, open: common.open, half: 'lower' }));
    putInternal(at.above(1), withProps(base, { facing: common.facing, hinge: common.hinge, open: common.open, half: 'upper' }));
    return b;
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
    var spec = blockValue(arg.block);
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

  var meshColorCache = Object.create(null);

  function nearestPaletteBlock(hex) {
    var key = String(hex).toLowerCase();
    if (meshColorCache[key] !== undefined) return meshColorCache[key];
    if (!paletteEntries || !paletteEntries.length) {
      meshColorCache[key] = 'minecraft:stone';
      return meshColorCache[key];
    }
    var target = toLab(parseHex(hex));
    var best = null;
    var bestDistance = Infinity;
    for (var i = 0; i < paletteEntries.length; i++) {
      var entry = paletteEntries[i];
      var lab;
      try {
        lab = toLab(parseHex(entry.hex));
      } catch (e) {
        continue;
      }
      var dl = lab[0] - target[0], da = lab[1] - target[1], db = lab[2] - target[2];
      var distance = dl * dl + da * da + db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = entry.id;
      }
    }
    meshColorCache[key] = best || 'minecraft:stone';
    return meshColorCache[key];
  }

  function pointTriangleDistanceSq(px, py, pz, a, c, d) {
    var abx = c[0] - a[0], aby = c[1] - a[1], abz = c[2] - a[2];
    var acx = d[0] - a[0], acy = d[1] - a[1], acz = d[2] - a[2];
    var apx = px - a[0], apy = py - a[1], apz = pz - a[2];
    var d1 = abx * apx + aby * apy + abz * apz;
    var d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
    var bpx = px - c[0], bpy = py - c[1], bpz = pz - c[2];
    var d3 = abx * bpx + aby * bpy + abz * bpz;
    var d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
    var vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      var v = d1 / (d1 - d3);
      var vx = a[0] + v * abx - px, vy = a[1] + v * aby - py, vz = a[2] + v * abz - pz;
      return vx * vx + vy * vy + vz * vz;
    }
    var cpx = px - d[0], cpy = py - d[1], cpz = pz - d[2];
    var d5 = abx * cpx + aby * cpy + abz * cpz;
    var d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
    var vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      var w = d2 / (d2 - d6);
      var wx = a[0] + w * acx - px, wy = a[1] + w * acy - py, wz = a[2] + w * acz - pz;
      return wx * wx + wy * wy + wz * wz;
    }
    var va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
      var u = (d4 - d3) / ((d4 - d3) + (d5 - d6));
      var ux = c[0] + u * (d[0] - c[0]) - px;
      var uy = c[1] + u * (d[1] - c[1]) - py;
      var uz = c[2] + u * (d[2] - c[2]) - pz;
      return ux * ux + uy * uy + uz * uz;
    }
    var denom = 1 / (va + vb + vc);
    var vv = vb * denom, ww = vc * denom;
    var qx = a[0] + abx * vv + acx * ww - px;
    var qy = a[1] + aby * vv + acy * ww - py;
    var qz = a[2] + abz * vv + acz * ww - pz;
    return qx * qx + qy * qy + qz * qz;
  }

  function resolveMaterialValue(value, mesh) {
    if (!value) return 'minecraft:stone';
    if (value.__material || typeof value === 'string') return value;
    if (value.userData && value.userData.block) return value.userData.block;
    if (value.color && typeof value.color.getHexString === 'function') {
      return nearestPaletteBlock('#' + value.color.getHexString());
    }
    return 'minecraft:stone';
  }

  function meshMaterialList(mesh, options) {
    if (options && options.material) return [options.material];
    if (mesh.userData && mesh.userData.block) return [mesh.userData.block];
    var material = mesh.material;
    if (Array.isArray(material)) {
      var list = [];
      for (var i = 0; i < material.length; i++) list.push(resolveMaterialValue(material[i], mesh));
      return list.length ? list : ['minecraft:stone'];
    }
    return [resolveMaterialValue(material, mesh)];
  }

  function triangleMaterialIndex(mesh, triangle, materialCount) {
    if (materialCount <= 1) return 0;
    var groups = mesh.geometry.groups;
    if (!groups || !groups.length) return 0;
    for (var i = 0; i < groups.length; i++) {
      var start = Math.floor(groups[i].start / 3);
      var end = Math.floor((groups[i].start + groups[i].count) / 3);
      if (triangle >= start && triangle < end) {
        var index = groups[i].materialIndex === undefined ? 0 : groups[i].materialIndex;
        return index >= 0 && index < materialCount ? index : 0;
      }
    }
    return 0;
  }

  function solidInterior(surfaceCells, minX, minY, minZ, maxX, maxY, maxZ, maxGridCells, opts, mesh, materials) {
    var x0 = minX - 1, x1 = maxX + 1;
    var y0 = minY - 1, y1 = maxY + 1;
    var z0 = minZ - 1, z1 = maxZ + 1;
    var gx = x1 - x0 + 1, gy = y1 - y0 + 1, gz = z1 - z0 + 1;
    var gridCells = gx * gy * gz;
    if (!isFinite(gridCells) || gridCells > maxGridCells) {
      throw new Error('mesh solid fill grid is too large (' + gridCells + ' cells); raise maxGridCells or use mode:"shell"');
    }
    var grid = new Uint8Array(gridCells);

    function cellIndex(x, y, z) {
      return ((y - y0) * gz + (z - z0)) * gx + (x - x0);
    }

    for (var i = 0; i < surfaceCells.length; i++) {
      var cell = surfaceCells[i];
      grid[cellIndex(cell.x, cell.y, cell.z)] = 1;
    }

    var queue = new Int32Array(gridCells);
    var head = 0, tail = 0;

    function push(x, y, z) {
      if (x < x0 || x > x1 || y < y0 || y > y1 || z < z0 || z > z1) return;
      var index = cellIndex(x, y, z);
      if (grid[index] === 0) {
        grid[index] = 2;
        queue[tail++] = index;
      }
    }

    for (var fy = y0; fy <= y1; fy++) {
      for (var fz = z0; fz <= z1; fz++) {
        push(x0, fy, fz);
        push(x1, fy, fz);
      }
    }
    for (var fx = x0; fx <= x1; fx++) {
      for (var fz2 = z0; fz2 <= z1; fz2++) {
        push(fx, y0, fz2);
        push(fx, y1, fz2);
      }
    }
    for (var fx2 = x0; fx2 <= x1; fx2++) {
      for (var fy2 = y0; fy2 <= y1; fy2++) {
        push(fx2, fy2, z0);
        push(fx2, fy2, z1);
      }
    }

    while (head < tail) {
      var current = queue[head++];
      var gxi = current % gx;
      var rest = (current - gxi) / gx;
      var gzi = rest % gz;
      var gyi = (rest - gzi) / gz;
      var cx = x0 + gxi, cy = y0 + gyi, cz = z0 + gzi;
      push(cx + 1, cy, cz);
      push(cx - 1, cy, cz);
      push(cx, cy + 1, cz);
      push(cx, cy - 1, cz);
      push(cx, cy, cz + 1);
      push(cx, cy, cz - 1);
    }

    var interiorMaterial = opts.interiorMaterial
      ? resolveMaterialValue(opts.interiorMaterial, mesh)
      : materials[0];
    var interior = [];
    for (var index = 0; index < grid.length; index++) {
      if (grid[index] !== 0) continue;
      var ix = index % gx;
      var irest = (index - ix) / gx;
      var iz = irest % gz;
      var iy = (irest - iz) / gz;
      interior.push({ x: x0 + ix, y: y0 + iy, z: z0 + iz, material: interiorMaterial });
    }
    return interior;
  }

  function meshToOps(root, options) {
    if (typeof THREE === 'undefined') {
      throw new Error("three.js is not available; run 'npm run build:vendor' in mcp-server");
    }
    if (!root) throw new Error('mesh expects a THREE.Object3D');
    var opts = options || {};
    var mode = opts.mode === undefined ? 'shell' : String(opts.mode).toLowerCase();
    if (mode !== 'shell' && mode !== 'solid') throw new Error("mesh mode must be 'shell' or 'solid'");
    var thickness = Number(opts.thickness === undefined ? 0.75 : opts.thickness);
    if (!isFinite(thickness) || thickness <= 0) throw new Error('mesh thickness must be > 0');
    var maxCells = Math.max(1, num(opts.maxCells === undefined ? 400000 : opts.maxCells, 'mesh maxCells'));
    var maxGridCells = Math.max(1, num(opts.maxGridCells === undefined ? 8000000 : opts.maxGridCells, 'mesh maxGridCells'));
    if (root.updateMatrixWorld) root.updateMatrixWorld(true);

    var meshes = [];
    (function collect(node) {
      if (!node || node.visible === false) return;
      if (node.isMesh && node.geometry) meshes.push(node);
      var children = node.children || [];
      for (var i = 0; i < children.length; i++) collect(children[i]);
    })(root);
    if (!meshes.length) return 0;

    var vec = new THREE.Vector3();
    var threshold = thickness * thickness;
    var tri = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    var totalCells = 0;
    var warnedOpen = false;
    var inverseRoot = opts.local ? root.matrixWorld.clone().invert() : null;

    function voxelize(mesh, matrix, materials) {
      var position = mesh.geometry.attributes && mesh.geometry.attributes.position;
      if (!position) return;
      var index = mesh.geometry.index ? mesh.geometry.index.array : null;
      var triangleCount = index ? index.length / 3 : position.count / 3;
      var surface = Object.create(null);
      var surfaceCells = [];
      var minX = Infinity, minY = Infinity, minZ = Infinity;
      var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

      for (var t = 0; t < triangleCount; t++) {
        var material = materials[triangleMaterialIndex(mesh, t, materials.length)];
        var tMinX = Infinity, tMinY = Infinity, tMinZ = Infinity;
        var tMaxX = -Infinity, tMaxY = -Infinity, tMaxZ = -Infinity;
        for (var k = 0; k < 3; k++) {
          var vertex = index ? index[t * 3 + k] : t * 3 + k;
          vec.set(position.getX(vertex), position.getY(vertex), position.getZ(vertex)).applyMatrix4(matrix);
          tri[k][0] = vec.x;
          tri[k][1] = vec.y;
          tri[k][2] = vec.z;
          if (vec.x < tMinX) tMinX = vec.x;
          if (vec.x > tMaxX) tMaxX = vec.x;
          if (vec.y < tMinY) tMinY = vec.y;
          if (vec.y > tMaxY) tMaxY = vec.y;
          if (vec.z < tMinZ) tMinZ = vec.z;
          if (vec.z > tMaxZ) tMaxZ = vec.z;
        }
        var x0 = Math.floor(tMinX - thickness);
        var x1 = Math.ceil(tMaxX + thickness);
        var y0 = Math.floor(tMinY - thickness);
        var y1 = Math.ceil(tMaxY + thickness);
        var z0 = Math.floor(tMinZ - thickness);
        var z1 = Math.ceil(tMaxZ + thickness);
        var triangleCells = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
        if (triangleCells > maxCells) {
          throw new Error('mesh triangle is too large to voxelize; lower the geometry scale or split the mesh');
        }
        for (var x = x0; x <= x1; x++) {
          for (var y = y0; y <= y1; y++) {
            for (var z = z0; z <= z1; z++) {
              if (pointTriangleDistanceSq(x + 0.5, y + 0.5, z + 0.5, tri[0], tri[1], tri[2]) <= threshold) {
                var key = x + ',' + y + ',' + z;
                var existing = surface[key];
                if (existing) {
                  existing.material = material;
                } else {
                  surface[key] = { x: x, y: y, z: z, material: material };
                  surfaceCells.push(surface[key]);
                  if (x < minX) minX = x;
                  if (x > maxX) maxX = x;
                  if (y < minY) minY = y;
                  if (y > maxY) maxY = y;
                  if (z < minZ) minZ = z;
                  if (z > maxZ) maxZ = z;
                }
              }
            }
          }
        }
      }

      var interior = null;
      if (mode === 'solid' && surfaceCells.length > 0) {
        interior = solidInterior(surfaceCells, minX, minY, minZ, maxX, maxY, maxZ, maxGridCells, opts, mesh, materials);
        if (interior.length === 0 && !warnedOpen) {
          addLog('warn', ['mesh solid fill found no interior; the mesh may be open']);
          warnedOpen = true;
        }
      }
      var addCount = surfaceCells.length + (interior ? interior.length : 0);
      if (totalCells + addCount > maxCells) {
        throw new Error('mesh voxelization exceeded maxCells (' + maxCells + '); raise maxCells or reduce detail');
      }
      for (var si = 0; si < surfaceCells.length; si++) {
        var surfaceCell = surfaceCells[si];
        put(new Vec(surfaceCell.x, surfaceCell.y, surfaceCell.z), surfaceCell.material);
      }
      if (interior) {
        for (var ii = 0; ii < interior.length; ii++) {
          var interiorCell = interior[ii];
          put(new Vec(interiorCell.x, interiorCell.y, interiorCell.z), interiorCell.material);
        }
      }
      totalCells += addCount;
    }

    for (var mi = 0; mi < meshes.length; mi++) {
      var mesh = meshes[mi];
      var materials = meshMaterialList(mesh, opts);
      if (!materials.length) materials = ['minecraft:stone'];
      var instanceCount = mesh.isInstancedMesh ? Math.max(0, Math.floor(Number(mesh.count) || 0)) : 1;
      for (var ii = 0; ii < instanceCount; ii++) {
        var matrix;
        if (mesh.isInstancedMesh) {
          matrix = new THREE.Matrix4();
          mesh.getMatrixAt(ii, matrix);
          matrix.premultiply(mesh.matrixWorld);
        } else {
          matrix = mesh.matrixWorld;
        }
        if (inverseRoot) {
          matrix = matrix.clone().premultiply(inverseRoot);
        }
        voxelize(mesh, matrix, materials);
      }
    }
    return totalCells;
  }

  function stairSpec(value, facing, half) {
    var stair = materialForm(value, 'stairs');
    if (!stair) return materialBlock(value);
    return withProps(stair, { facing: facing, half: half || 'bottom' });
  }

  function roof(arg) {
    if (!arg || typeof arg !== 'object') {
      throw new Error('roof expects { base, size:[w,d], height, type, material }');
    }
    var base = toVec(arg.base !== undefined ? arg.base : arg.from);
    var width, depth, to;
    if (arg.size) {
      width = Math.max(1, num(arg.size[0], 'roof width'));
      depth = Math.max(1, num(arg.size[1], 'roof depth'));
    } else if (arg.to !== undefined) {
      to = toVec(arg.to);
      width = Math.abs(to.x - base.x) + 1;
      depth = Math.abs(to.z - base.z) + 1;
      base = new Vec(Math.min(base.x, to.x), base.y, Math.min(base.z, to.z));
    } else {
      throw new Error('roof requires size [width, depth] or from/to');
    }
    var material = arg.material || arg.block;
    if (!material) throw new Error('roof requires material');
    var type = String(arg.type || 'gable').toLowerCase();
    if (['gable', 'hip', 'shed', 'pyramid', 'flat'].indexOf(type) < 0) {
      throw new Error("roof type must be 'gable', 'hip', 'shed', 'pyramid' or 'flat'");
    }
    var overhang = Math.max(0, num(arg.overhang === undefined ? 0 : arg.overhang, 'roof overhang'));
    var x1 = base.x - overhang, z1 = base.z - overhang;
    var x2 = base.x + width - 1 + overhang, z2 = base.z + depth - 1 + overhang;
    var full = materialBlock(material);
    if (type === 'flat') {
      for (var fx = x1; fx <= x2; fx++) {
        for (var fz = z1; fz <= z2; fz++) put(new Vec(fx, base.y, fz), material);
      }
      return b;
    }
    var axis = arg.axis ? String(arg.axis).toLowerCase() : (width >= depth ? 'x' : 'z');
    if (axis !== 'x' && axis !== 'z') throw new Error("roof axis must be 'x' or 'z'");
    var half = arg.half === 'top' ? 'top' : 'bottom';
    var shell = !!arg.shell || arg.filled === false;
    var stair = materialForm(material, 'stairs');
    var rangeX = x2 - x1 + 1;
    var rangeZ = z2 - z1 + 1;
    var maxLayers = type === 'gable'
      ? Math.ceil((axis === 'x' ? rangeZ : rangeX) / 2)
      : type === 'shed' ? (axis === 'x' ? rangeZ : rangeX)
        : type === 'pyramid' ? Math.max(1, Math.min(rangeX, rangeZ))
          : Math.ceil(Math.min(rangeX, rangeZ) / 2);
    var height = Math.max(1, num(arg.height === undefined ? maxLayers : arg.height, 'roof height'));
    if (height > maxLayers) height = maxLayers;
    if (shell && !stair) {
      addLog('warn', ['roof shell requested but material has no stairs form; keeping a filled roof']);
      shell = false;
    }

    for (var h = 0; h < height; h++) {
      var y = base.y + h;
      var r = { x1: x1, x2: x2, z1: z1, z2: z2 };
      if (type === 'gable') {
        if (axis === 'x') { r.z1 += h; r.z2 -= h; }
        else { r.x1 += h; r.x2 -= h; }
      } else if (type === 'hip') {
        r.x1 += h; r.x2 -= h; r.z1 += h; r.z2 -= h;
      } else if (type === 'pyramid') {
        var denominator = Math.max(1, height - 1);
        var insetX = Math.floor((h * (rangeX - 1)) / (2 * denominator));
        var insetZ = Math.floor((h * (rangeZ - 1)) / (2 * denominator));
        r.x1 += insetX; r.x2 -= insetX;
        r.z1 += insetZ; r.z2 -= insetZ;
      } else if (type === 'shed') {
        if (axis === 'x') r.z1 += h;
        else r.x1 += h;
      }
      if (r.x1 > r.x2 || r.z1 > r.z2) break;

      var fillLayer = !shell || h === height - 1;
      if (fillLayer) {
        for (var x = r.x1; x <= r.x2; x++) {
          for (var z = r.z1; z <= r.z2; z++) put(new Vec(x, y, z), material);
        }
      }
      if (type === 'gable' && arg.gableEnds) {
        var endMaterial = arg.gableEnds === true ? material : arg.gableEnds;
        if (axis === 'x') {
          for (var ez = r.z1; ez <= r.z2; ez++) {
            putInternal(new Vec(r.x1, y, ez), endMaterial);
            putInternal(new Vec(r.x2, y, ez), endMaterial);
          }
        } else {
          for (var ex = r.x1; ex <= r.x2; ex++) {
            putInternal(new Vec(ex, y, r.z1), endMaterial);
            putInternal(new Vec(ex, y, r.z2), endMaterial);
          }
        }
      }
      if (!stair) continue;

      if (type === 'gable') {
        if (axis === 'x') {
          if (r.z1 === r.z2) continue;
          for (var gx = r.x1; gx <= r.x2; gx++) {
            putInternal(new Vec(gx, y, r.z1), withProps(stair, { facing: 'north', half: half }));
            putInternal(new Vec(gx, y, r.z2), withProps(stair, { facing: 'south', half: half }));
          }
        } else {
          if (r.x1 === r.x2) continue;
          for (var gz = r.z1; gz <= r.z2; gz++) {
            putInternal(new Vec(r.x1, y, gz), withProps(stair, { facing: 'west', half: half }));
            putInternal(new Vec(r.x2, y, gz), withProps(stair, { facing: 'east', half: half }));
          }
        }
      } else if (type === 'hip' || type === 'pyramid') {
        for (var hx = r.x1; hx <= r.x2; hx++) {
          if (hx !== r.x1 && hx !== r.x2) {
            putInternal(new Vec(hx, y, r.z1), withProps(stair, { facing: 'north', half: half }));
            putInternal(new Vec(hx, y, r.z2), withProps(stair, { facing: 'south', half: half }));
          }
        }
        for (var hz = r.z1 + 1; hz <= r.z2 - 1; hz++) {
          putInternal(new Vec(r.x1, y, hz), withProps(stair, { facing: 'west', half: half }));
          putInternal(new Vec(r.x2, y, hz), withProps(stair, { facing: 'east', half: half }));
        }
      } else if (type === 'shed') {
        if (axis === 'x') {
          for (var sx = r.x1; sx <= r.x2; sx++) {
            putInternal(new Vec(sx, y, r.z1), withProps(stair, { facing: 'north', half: half }));
          }
        } else {
          for (var sz = r.z1; sz <= r.z2; sz++) {
            putInternal(new Vec(r.x1, y, sz), withProps(stair, { facing: 'west', half: half }));
          }
        }
      }
    }
    return b;
  }

  function windowComponent(arg) {
    if (!arg || typeof arg !== 'object') {
      throw new Error('window expects { at, facing, width, height, glass, frame }');
    }
    if (arg.at === undefined && arg.from === undefined) throw new Error('window requires at');
    var at = toVec(arg.at !== undefined ? arg.at : arg.from);
    var facing = String(arg.facing || 'south').toLowerCase();
    if (DIRS.indexOf(facing) < 0) throw new Error("window facing must be north, east, south or west");
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'window width'));
    var height = Math.max(1, num(arg.height === undefined ? 1 : arg.height, 'window height'));
    var horizontal = facing === 'north' || facing === 'south';
    var dirX = horizontal ? 1 : 0;
    var dirZ = horizontal ? 0 : 1;
    var glass = arg.glass || 'glass';
    var glassBlock = materialBlock(glass);
    var pane = materialForm(glass, 'pane');
    var glassSpec = pane || glassBlock;

    for (var i = 0; i < width; i++) {
      for (var j = 0; j < height; j++) {
        var cx = at.x + dirX * i;
        var cy = at.y + j;
        var cz = at.z + dirZ * i;
        putInternal(new Vec(cx, cy, cz), 'minecraft:air');
        // Let finalizeConnections derive pane connections from the final layout.
        putInternal(new Vec(cx, cy, cz), glassSpec);
      }
    }

    if (arg.frame) {
      var frame = materialBlock(arg.frame);
      for (var fi = -1; fi <= width; fi++) {
        for (var fj = -1; fj <= height; fj++) {
          var border = fi === -1 || fi === width || fj === -1 || fj === height;
          if (!border) continue;
          putInternal(new Vec(at.x + dirX * fi, at.y + fj, at.z + dirZ * fi), frame);
        }
      }
    }
    return b;
  }

  function stairsRun(arg) {
    if (!arg || typeof arg !== 'object') throw new Error('stairsRun expects { from, to, width, material }');
    var from = toVec(arg.from);
    var to = toVec(arg.to);
    var material = arg.material || arg.block;
    if (!material) throw new Error('stairsRun requires material');
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'stairsRun width'));
    var dx = Math.sign(to.x - from.x);
    var dz = Math.sign(to.z - from.z);
    if (Math.abs(dx) + Math.abs(dz) !== 1) throw new Error('stairsRun supports an axis-aligned x or z run');
    var steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.z - from.z));
    if (steps === 0) return b;
    if (Math.abs(to.y - from.y) > steps) {
      throw new Error('stairsRun rises/falls faster than one block per step; shorten the vertical delta or lengthen the run');
    }
    var descending = to.y < from.y;
    var facing;
    if (dx === 1) facing = descending ? 'east' : 'west';
    else if (dx === -1) facing = descending ? 'west' : 'east';
    else if (dz === 1) facing = descending ? 'south' : 'north';
    else facing = descending ? 'north' : 'south';
    var perpX = dz !== 0 ? 1 : 0;
    var perpZ = dx !== 0 ? 1 : 0;
    for (var i = 0; i <= steps; i++) {
      var x = from.x + (to.x - from.x) * i / steps;
      var y = from.y + (to.y - from.y) * i / steps;
      var z = from.z + (to.z - from.z) * i / steps;
      for (var w = 0; w < width; w++) {
        put(new Vec(x + perpX * w, y, z + perpZ * w), stairSpec(material, facing, arg.half));
      }
    }
    return b;
  }

  function railingComponent(arg) {
    if (!arg || typeof arg !== 'object') throw new Error('railing expects { from, to, material }');
    var from = toVec(arg.from);
    var to = toVec(arg.to);
    var material = arg.material || arg.block;
    if (!material) throw new Error('railing requires material');
    var dx = Math.sign(to.x - from.x);
    var dz = Math.sign(to.z - from.z);
    if (Math.abs(dx) + Math.abs(dz) !== 1) throw new Error('railing supports an axis-aligned x or z run');
    if (to.y !== from.y) throw new Error('railing supports a level run only; split sloped rails into one railing per level');
    var steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.z - from.z));
    var fence = materialForm(material, 'fence');
    var wall = materialForm(material, 'wall');
    var pane = materialForm(material, 'pane');
    var block = fence || wall || pane || materialBlock(material);
    for (var i = 0; i <= steps; i++) {
      put(new Vec(from.x + dx * i, from.y, from.z + dz * i), block);
    }
    return b;
  }

  function columnComponent(arg) {
    if (!arg || typeof arg !== 'object') throw new Error('column expects { base, height, material }');
    var base = toVec(arg.base !== undefined ? arg.base : arg.at);
    var height = Math.max(1, num(arg.height === undefined ? 4 : arg.height, 'column height'));
    var material = arg.material || arg.block;
    if (!material) throw new Error('column requires material');
    var full = materialBlock(material);
    if (String(arg.shape || 'square').toLowerCase() === 'round') {
      var radius = Math.max(1, num(arg.radius === undefined ? 1 : arg.radius, 'column radius'));
      cylinder({ base: base, radius: radius, height: height, block: full });
    } else {
      var size = Math.max(1, num(arg.size === undefined ? 1 : arg.size, 'column size'));
      for (var y = 0; y < height; y++) {
        for (var x = 0; x < size; x++) {
          for (var z = 0; z < size; z++) {
            put(new Vec(base.x + x, base.y + y, base.z + z), full);
          }
        }
      }
    }
    return b;
  }

  function each(from, to, fn) {
    if (typeof fn !== 'function') throw new Error('each expects a callback');
    var r = region(from, to);
    for (var y = r.y1; y <= r.y2; y++) {
      for (var x = r.x1; x <= r.x2; x++) {
        for (var z = r.z1; z <= r.z2; z++) {
          var spec = fn(new Vec(x, y, z), x - r.x1, y - r.y1, z - r.z1);
          if (spec !== undefined && spec !== null && spec !== false) {
            put(new Vec(x, y, z), spec);
          }
        }
      }
    }
    return b;
  }

  function nbtByte(value) {
    return String(Math.round(Number(value))) + 'b';
  }

  function nbtFloat(value) {
    return String(Number(value)) + 'f';
  }

  function normalizeDirection(value, label) {
    var dir = String(value === undefined ? 'south' : value).toLowerCase();
    if (['north', 'east', 'south', 'west', 'up', 'down'].indexOf(dir) < 0) {
      throw new Error((label || 'direction') + ' must be north, east, south, west, up or down');
    }
    return dir;
  }

  function normalizeFacing(value, label) {
    var dir = String(value === undefined ? 'south' : value).toLowerCase();
    if (DIRS.indexOf(dir) < 0) {
      throw new Error((label || 'facing') + ' must be north, east, south or west');
    }
    return dir;
  }

  function directionYaw(direction) {
    if (direction === 'south') return 0;
    if (direction === 'west') return 90;
    if (direction === 'north') return 180;
    if (direction === 'east') return 270;
    return 0;
  }

  function rotationForFacing(facing) {
    if (facing === 'south') return 0;
    if (facing === 'west') return 4;
    if (facing === 'north') return 8;
    return 12;
  }

  function signLines(value) {
    var lines = Array.isArray(value) ? value.slice(0, 4) : String(value === undefined ? '' : value).split('\n').slice(0, 4);
    var out = [];
    for (var i = 0; i < 4; i++) out.push(i < lines.length ? String(lines[i]) : '');
    return out;
  }

  function signTextNbt(lines, color, glowing) {
    var messages = [];
    for (var i = 0; i < lines.length; i++) {
      // ComponentSerialization treats a plain string as a literal text component.
      messages.push(String(lines[i]));
    }
    return {
      messages: messages,
      color: color || 'black',
      has_glowing_text: !!glowing
    };
  }

  function signComponent(pos, lines, options) {
    if (lines && typeof lines === 'object' && !Array.isArray(lines)) {
      options = lines;
      lines = options.lines;
    }
    var at = toVec(pos);
    var opts = options || {};
    var kind = String(opts.kind || 'standing').toLowerCase();
    if (['standing', 'wall', 'hanging', 'wall_hanging'].indexOf(kind) < 0) {
      throw new Error("sign kind must be 'standing', 'wall', 'hanging' or 'wall_hanging'");
    }
    var facing = normalizeFacing(opts.facing === undefined ? 'south' : opts.facing, 'sign facing');
    var rotation = opts.rotation === undefined ? rotationForFacing(facing) : num(opts.rotation, 'sign rotation');
    if (rotation < 0 || rotation > 15) throw new Error('sign rotation must be 0..15');
    var block;
    if (kind === 'standing' && opts.block) {
      block = materialBlock(opts.block);
    } else {
      var suffix = kind === 'standing' ? '_sign'
        : kind === 'wall' ? '_wall_sign'
          : kind === 'hanging' ? '_hanging_sign' : '_wall_hanging_sign';
      block = composedId(opts.wood || 'oak', suffix);
    }
    var props = { waterlogged: 'false' };
    if (kind === 'wall' || kind === 'wall_hanging') props.facing = facing;
    else props.rotation = String(rotation);
    if ((kind === 'hanging' || kind === 'wall_hanging') && opts.attached !== undefined) {
      props.attached = opts.attached ? 'true' : 'false';
    }
    put(at, withProps(block, props));
    var front = signLines(opts.lines === undefined ? lines : opts.lines);
    var back = signLines(opts.backLines === undefined ? '' : opts.backLines);
    var color = opts.color || 'black';
    var glowing = !!opts.glowing;
    putData(at, {
      front_text: signTextNbt(front, color, glowing),
      back_text: signTextNbt(back, color, glowing),
      is_waxed: !!opts.waxed
    });
    return b;
  }

  function bannerComponent(pos, options) {
    var at = toVec(pos);
    var opts = options || {};
    var kind = String(opts.kind || 'standing').toLowerCase();
    if (kind !== 'standing' && kind !== 'wall') {
      throw new Error("banner kind must be 'standing' or 'wall'");
    }
    var facing = normalizeFacing(opts.facing === undefined ? 'south' : opts.facing, 'banner facing');
    var rotation = opts.rotation === undefined ? rotationForFacing(facing) : num(opts.rotation, 'banner rotation');
    if (rotation < 0 || rotation > 15) throw new Error('banner rotation must be 0..15');
    var color = String(opts.color || 'white').toLowerCase();
    var block = composedId(color, kind === 'wall' ? '_wall_banner' : '_banner');
    put(at, withProps(block, kind === 'wall' ? { facing: facing } : { rotation: String(rotation) }));
    var patterns = [];
    var list = opts.patterns || [];
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      var pattern = typeof entry === 'string' ? entry : (entry && entry.pattern);
      var patternColor = typeof entry === 'string' ? 'white' : ((entry && entry.color) || 'white');
      if (!pattern) throw new Error('banner pattern requires a pattern id');
      patterns.push({ pattern: normalizePattern(pattern), color: String(patternColor).toLowerCase() });
    }
    var nbt = { patterns: patterns };
    if (opts.name) nbt.CustomName = String(opts.name);
    putData(at, nbt);
    return b;
  }

  function itemFrameComponent(pos, options) {
    var at = toVec(pos);
    var opts = options || {};
    var facing = normalizeDirection(opts.facing === undefined ? 'north' : opts.facing, 'item frame facing');
    var rotation = Math.floor(Number(opts.rotation === undefined ? 0 : opts.rotation));
    if (!isFinite(rotation) || rotation < 0 || rotation > 7) {
      throw new Error('item frame rotation must be 0..7');
    }
    var nbt = {
      ItemRotation: rawSnbt(nbtByte(rotation)),
      Invisible: !!opts.invisible,
      Fixed: !!opts.fixed
    };
    if (opts.item !== undefined && opts.item !== null && opts.item !== '') {
      nbt.Item = rawSnbt(itemSnbt(opts.item, 1, opts.components, 'item frame item'));
    }
    putEntity({
      type: opts.glow ? 'minecraft:glow_item_frame' : 'minecraft:item_frame',
      x: at.x, y: at.y, z: at.z,
      facing: facing,
      yaw: directionYaw(facing),
      pitch: 0,
      nbt: nbt
    });
    return b;
  }

  function equipmentItem(value, label) {
    if (!value) return '{}';
    if (typeof value === 'string') return itemSnbt(value, 1, undefined, label);
    if (typeof value === 'object') {
      var id = value.item || value.id;
      if (!id) throw new Error(label + ' requires an item id');
      return itemSnbt(id, value.count === undefined ? 1 : value.count, value.components, label);
    }
    throw new Error(label + ' must be an item id or {item, count, components}');
  }

  function armorStandComponent(pos, options) {
    var at = toVec(pos);
    var opts = options || {};
    var nbt = {};
    if (opts.invisible !== undefined) nbt.Invisible = !!opts.invisible;
    if (opts.small !== undefined) nbt.Small = !!opts.small;
    if (opts.arms !== undefined) nbt.ShowArms = !!opts.arms;
    if (opts.marker !== undefined) nbt.Marker = !!opts.marker;
    if (opts.noBasePlate !== undefined) nbt.NoBasePlate = !!opts.noBasePlate;
    if (opts.pose) {
      var pose = {};
      var parts = {
        head: 'Head', body: 'Body',
        leftArm: 'LeftArm', rightArm: 'RightArm',
        leftLeg: 'LeftLeg', rightLeg: 'RightLeg'
      };
      for (var key in opts.pose) {
        if (parts[key] === undefined) {
          throw new Error("armor stand pose part must be head, body, leftArm, rightArm, leftLeg or rightLeg");
        }
        var value = opts.pose[key];
        if (!Array.isArray(value) || value.length !== 3) {
          throw new Error('armor stand pose ' + key + ' must be [x, y, z]');
        }
        pose[parts[key]] = [
          rawSnbt(nbtFloat(value[0])),
          rawSnbt(nbtFloat(value[1])),
          rawSnbt(nbtFloat(value[2]))
        ];
      }
      nbt.Pose = pose;
    }
    if (opts.name) {
      nbt.CustomName = String(opts.name);
      nbt.CustomNameVisible = true;
    }
    if (opts.equipment) {
      var eq = opts.equipment;
      nbt.ArmorItems = [
        rawSnbt(equipmentItem(eq.feet, 'armor stand feet')),
        rawSnbt(equipmentItem(eq.legs, 'armor stand legs')),
        rawSnbt(equipmentItem(eq.chest, 'armor stand chest')),
        rawSnbt(equipmentItem(eq.head, 'armor stand head'))
      ];
      nbt.HandItems = [
        rawSnbt(equipmentItem(eq.mainhand, 'armor stand mainhand')),
        rawSnbt(equipmentItem(eq.offhand, 'armor stand offhand'))
      ];
    }
    var facing = opts.facing === undefined ? undefined : normalizeDirection(opts.facing, 'armor stand facing');
    var yaw = opts.yaw === undefined ? (facing === undefined ? 0 : directionYaw(facing)) : Number(opts.yaw);
    var pitch = opts.pitch === undefined ? 0 : Number(opts.pitch);
    putEntity({
      type: 'minecraft:armor_stand',
      x: at.x, y: at.y, z: at.z,
      facing: facing,
      yaw: yaw,
      pitch: pitch,
      nbt: nbt
    });
    return b;
  }

  function containerComponent(pos, options) {
    var at = toVec(pos);
    var opts = options || {};
    var block = normalizeId(opts.block || 'minecraft:chest', 'container block');
    var bracket = block.indexOf('[');
    var plain = bracket >= 0 ? block.slice(0, bracket) : block;
    var isChest = plain === 'minecraft:chest' || plain === 'minecraft:trapped_chest';
    var isShulker = plain === 'minecraft:shulker_box' || /_shulker_box$/.test(plain);
    var supported = isChest || plain === 'minecraft:barrel' ||
      isShulker || plain === 'minecraft:chiseled_bookshelf';
    if (!supported) {
      throw new Error('container supports chest, barrel, shulker_box and chiseled_bookshelf blocks');
    }
    var facing = normalizeFacing(opts.facing === undefined ? 'south' : opts.facing, 'container facing');
    var maxSlot = plain === 'minecraft:chiseled_bookshelf' ? 6 : 27;
    var entries = [];
    var used = Object.create(null);
    var list = opts.items || [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var slot = Math.floor(Number(item.slot));
      if (!isFinite(slot) || slot < 0 || slot >= maxSlot) {
        throw new Error('container slot must be 0..' + (maxSlot - 1));
      }
      var id = item.item || item.id;
      if (!id) throw new Error('container item requires an item id');
      var text = itemSnbt(id, item.count, item.components, 'container item');
      var inner = text.slice(1, text.length - 1);
      entries.push(rawSnbt('{Slot:' + nbtByte(slot) + ',' + inner + '}'));
      used[slot] = true;
    }
    var props = { facing: facing };
    if (isChest) props.type = 'single';
    if (plain === 'minecraft:chiseled_bookshelf') {
      for (var s = 0; s < 6; s++) props['slot_' + s + '_occupied'] = used[s] ? 'true' : 'false';
    }
    put(at, withProps(plain, props));
    var nbt = { Items: entries };
    if (opts.name) nbt.CustomName = String(opts.name);
    putData(at, nbt);
    return b;
  }

  function flowerPotComponent(pos, plant) {
    var at = toVec(pos);
    var id = normalizeId(plant, 'flower pot plant');
    var bracket = id.indexOf('[');
    var plain = bracket >= 0 ? id.slice(0, bracket) : id;
    var colon = plain.indexOf(':');
    var ns = colon >= 0 ? plain.slice(0, colon) : 'minecraft';
    var name = colon >= 0 ? plain.slice(colon + 1) : plain;
    if (name.indexOf('potted_') !== 0) name = 'potted_' + name;
    put(at, ns + ':' + name);
    return b;
  }

  function blockDataComponent(pos, nbt) {
    putData(toVec(pos), nbt);
    return b;
  }

  function entityComponent(type, pos, options) {
    var at = toVec(pos);
    var opts = options || {};
    putEntity({
      type: type,
      x: at.x, y: at.y, z: at.z,
      facing: opts.facing,
      yaw: opts.yaw,
      pitch: opts.pitch,
      nbt: opts.nbt
    });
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
      put(toVec(pos), blockValue(block));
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
    mesh: function (root, options) {
      return meshToOps(root, options);
    },
    roof: function (arg) {
      return roof(arg);
    },
    window: function (arg) {
      return windowComponent(arg);
    },
    stairsRun: function (arg) {
      return stairsRun(arg);
    },
    railing: function (arg) {
      return railingComponent(arg);
    },
    column: function (arg) {
      return columnComponent(arg);
    },
    door: function (arg) {
      return doorComponent(arg);
    },
    blockData: function (pos, nbt) {
      return blockDataComponent(pos, nbt);
    },
    entity: function (type, pos, options) {
      return entityComponent(type, pos, options);
    },
    sign: function (pos, lines, options) {
      return signComponent(pos, lines, options);
    },
    banner: function (pos, options) {
      return bannerComponent(pos, options);
    },
    itemFrame: function (pos, options) {
      return itemFrameComponent(pos, options);
    },
    armorStand: function (pos, options) {
      return armorStandComponent(pos, options);
    },
    container: function (pos, options) {
      return containerComponent(pos, options);
    },
    flowerPot: function (pos, plant) {
      return flowerPotComponent(pos, plant);
    },
    dataCount: function () { return dataOps.size; },
    entityCount: function () { return entityOps.length; },
    copyRegion: function (from, to, options) {
      return copyOrMoveRegion(from, to, options, false);
    },
    moveRegion: function (from, to, options) {
      return copyOrMoveRegion(from, to, options, true);
    },
    each: function (from, to, fn) {
      return each(from, to, fn);
    },
    group: function (options, fn) {
      return group(options, fn);
    },
    array: function (options, fn) {
      return group(options, fn);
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
    log: function (message) { addLog('info', [message]); }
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

  var paletteRandomCounter = 0;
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
      if (!pool.length) return null;
      if (opts && opts.seed !== undefined) {
        var seed = Number(opts.seed) | 0;
        var index = Math.floor(hash01(seed, paletteRandomCounter++, 0, 0) * pool.length);
        return pool[index].id;
      }
      return pool[Math.floor(Math.random() * pool.length)].id;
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
    log: function () { addLog('info', arguments); },
    info: function () { addLog('info', arguments); },
    warn: function () { addLog('warn', arguments); },
    error: function () { addLog('error', arguments); }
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

  var world = null;
  if (worldData && worldData.heightmap) {
    (function () {
      var hm = worldData.heightmap;
      var x0 = hm.from[0];
      var z0 = hm.from[1];
      var width = hm.width;
      var depth = hm.depth;
      var ys = hm.ys;
      var topBlocks = hm.blocks || null;
      function sampleCoords(a, b) {
        if (a && typeof a === 'object') {
          if (Array.isArray(a)) return [Math.floor(Number(a[0])), Math.floor(Number(a[1]))];
          return [Math.floor(Number(a.x)), Math.floor(Number(a.z))];
        }
        return [Math.floor(Number(a)), Math.floor(Number(b))];
      }
      function sampleIndex(x, z) {
        var ix = x - x0;
        var iz = z - z0;
        if (ix < 0 || iz < 0 || ix >= width || iz >= depth) return -1;
        return iz * width + ix;
      }
      function heightAt(a, b) {
        var c = sampleCoords(a, b);
        var index = sampleIndex(c[0], c[1]);
        if (index < 0) return null;
        return ys[index] === undefined ? null : ys[index];
      }
      function topBlockAt(a, b) {
        var c = sampleCoords(a, b);
        var index = sampleIndex(c[0], c[1]);
        if (index < 0 || !topBlocks) return null;
        return topBlocks[index] === undefined ? null : topBlocks[index];
      }
      function loadedAt(a, b) {
        return heightAt(a, b) !== null;
      }
      world = Object.freeze({
        height: heightAt,
        heightAt: heightAt,
        topBlock: topBlockAt,
        topBlockAt: topBlockAt,
        loaded: loadedAt,
        loadedAt: loadedAt,
        from: Object.freeze([x0, z0]),
        to: Object.freeze([x0 + width - 1, z0 + depth - 1]),
        width: width,
        depth: depth
      });
    })();
  }

  Object.defineProperty(globalThis, 'b', { value: b, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'world', { value: world, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'palette', { value: palette, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'player', { value: player, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'console', { value: consoleObject, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'mat', { value: Object.freeze(mat), writable: false, configurable: false });
  Object.defineProperty(globalThis, 'rng', { value: rng, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'noise2', { value: noise2, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'noise3', { value: noise3, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'fbm2', { value: fbm2, writable: false, configurable: false });
  Object.defineProperty(globalThis, '__mcpExtract', {
    value: function () {
      finalizeConnections();
      var list = Array.from(ops.values());
      list.sort(function (a, c) { return a.y - c.y || a.x - c.x || a.z - c.z; });
      var dataList = Array.from(dataOps.values());
      dataList.sort(function (a, c) { return a.y - c.y || a.x - c.x || a.z - c.z; });
      var entityList = entityOps.slice();
      entityList.sort(function (a, c) {
        return a.y - c.y || a.x - c.x || a.z - c.z || String(a.type).localeCompare(String(c.type));
      });
      var bbox = null;
      var minX = Infinity, minY = Infinity, minZ = Infinity;
      var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      function includePoint(x, y, z) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
      for (var bi = 0; bi < list.length; bi++) includePoint(list[bi].x, list[bi].y, list[bi].z);
      for (var di = 0; di < dataList.length; di++) includePoint(dataList[di].x, dataList[di].y, dataList[di].z);
      for (var ei = 0; ei < entityList.length; ei++) includePoint(entityList[ei].x, entityList[ei].y, entityList[ei].z);
      if (minX !== Infinity) {
        bbox = { minX: minX, minY: minY, minZ: minZ, maxX: maxX, maxY: maxY, maxZ: maxZ };
      }
      if (logsTruncated > 0) {
        logs.push('… ' + logsTruncated + ' log line(s) truncated');
      }
      return JSON.stringify({
        ops: list,
        dataOps: dataList,
        entityOps: entityList,
        logs: logs,
        origin: [origin.x, origin.y, origin.z],
        anchorApplied: !!anchorData,
        bbox: bbox,
        playerBlock: [Math.floor(playerData.x), Math.floor(playerData.y), Math.floor(playerData.z)],
        stats: {
          duplicateWrites: duplicateWrites,
          internalOverwrites: internalOverwrites,
          ops: ops.size,
          maxOps: MAX_OPS,
          dataOps: dataOps.size,
          entityOps: entityOps.length
        }
      });
    },
    writable: false,
    configurable: false
  });

  delete globalThis.__palette;
  delete globalThis.__player;
  delete globalThis.__world;
  delete globalThis.__anchor;
  delete globalThis.__maxOps;
})();
`;

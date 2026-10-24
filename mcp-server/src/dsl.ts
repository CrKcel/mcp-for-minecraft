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
  var metaData;
  var MAX_META_LENGTH = 65536;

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
        fence: '_fence', fence_gate: '_fence_gate', pane: '_pane',
        trapdoor: '_trapdoor', door: '_door'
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
    var forms = { stairs: def.stairs, slab: def.slab, wall: def.wall, fence: def.fence, fence_gate: def.fence_gate, pane: def.pane, trapdoor: def.trapdoor, door: def.door };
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
      trapdoor: forms.trapdoor ? blockSpec(forms.trapdoor) : null,
      door: forms.door ? blockSpec(forms.door) : null,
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
        if (map.rotation !== undefined) {
          // 16-step compass rotation: mirror x negates the index, mirror z reflects around 8.
          var mirroredRotation = parseInt(map.rotation, 10);
          if (!isNaN(mirroredRotation)) {
            mirroredRotation = mirrorAxis === 'x' ? -mirroredRotation : 8 - mirroredRotation;
            map.rotation = String(((mirroredRotation % 16) + 16) % 16);
          }
        }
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
        if (!isNaN(rotation)) map.rotation = String(((rotation + 4 * quarter) % 16 + 16) % 16);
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
    if (opts.quarter !== undefined) {
      var quarterValue = Number(opts.quarter);
      if (!isFinite(quarterValue)) {
        throw new Error('group quarter must be a finite number');
      }
      quarter = ((Math.round(quarterValue) % 4) + 4) % 4;
    }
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
      if (repeat.count !== undefined && repeat.count !== null) {
        var requestedCount = Math.floor(Number(repeat.count));
        if (!isFinite(requestedCount)) {
          throw new Error('group repeat count must be a finite number');
        }
        // count <= 0 repeats zero times (empty output).
        repeatCount = Math.max(0, requestedCount);
      }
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
              // Match transformPoint/transformState ordering: mirror first, then rotate.
              if (mirrorAxis) facing = mirrorDir(facing, mirrorAxis);
              facing = rotateDir(facing, quarter);
            }
          }
          var yaw = source.yaw;
          if (yaw !== undefined) {
            if (mirrorAxis === 'x') yaw = -yaw;
            else if (mirrorAxis === 'z') yaw = 180 - yaw;
            yaw = yaw + 90 * quarter;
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
    if (!isFinite(r) || r < 0) throw new Error('sphere radius must be a finite number >= 0');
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
    if (!isFinite(radius) || radius < 0) throw new Error('cylinder radius must be a finite number >= 0');
    if (!isFinite(height) || height < 1) throw new Error('cylinder height must be a finite number >= 1');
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

  function stripDerivedProps(spec) {
    var parts = splitSpec(spec);
    var base = parts.base;
    if (/_stairs$/.test(base)) {
      delete parts.props.shape;
    }
    if (/_fence$/.test(base) || /_pane$/.test(base) || /_bars$/.test(base)) {
      delete parts.props.north;
      delete parts.props.east;
      delete parts.props.south;
      delete parts.props.west;
    }
    if (/_wall$/.test(base)) {
      delete parts.props.north;
      delete parts.props.east;
      delete parts.props.south;
      delete parts.props.west;
      delete parts.props.up;
    }
    if (/_fence_gate$/.test(base)) {
      delete parts.props.in_wall;
    }
    var keys = Object.keys(parts.props).sort();
    if (!keys.length) return base;
    var out = [];
    for (var i = 0; i < keys.length; i++) out.push(keys[i] + '=' + parts.props[keys[i]]);
    return base + '[' + out.join(',') + ']';
  }

  function snapshotRegion(from, to, options) {
    if (!world || !world.getBlock || !world.blockFrom) {
      throw new Error('snapshotRegion requires run_build_script worldSample.blocks');
    }
    var r = region(from, to);
    if (world.blockFrom && world.blockTo) {
      r.x1 = Math.max(r.x1, world.blockFrom[0]);
      r.y1 = Math.max(r.y1, world.blockFrom[1]);
      r.z1 = Math.max(r.z1, world.blockFrom[2]);
      r.x2 = Math.min(r.x2, world.blockTo[0]);
      r.y2 = Math.min(r.y2, world.blockTo[1]);
      r.z2 = Math.min(r.z2, world.blockTo[2]);
      if (r.x1 > r.x2 || r.y1 > r.y2 || r.z1 > r.z2) return 0;
    }
    var opts = options || {};
    var offset = opts.offset !== undefined ? toVec(opts.offset) : new Vec(0, 0, 0);
    var quarter = 0;
    if (opts.rotate !== undefined) {
      var degrees = Number(opts.rotate);
      if (!isFinite(degrees) || Math.abs(degrees / 90 - Math.round(degrees / 90)) > 1e-6) {
        throw new Error('snapshot rotate must be a multiple of 90 degrees');
      }
      quarter = ((Math.round(degrees / 90) % 4) + 4) % 4;
    }
    var mirrorAxis = opts.mirror ? String(opts.mirror).toLowerCase() : null;
    if (mirrorAxis && mirrorAxis !== 'x' && mirrorAxis !== 'y' && mirrorAxis !== 'z') {
      throw new Error("snapshot mirror must be 'x', 'y' or 'z'");
    }
    var includeAir = !!opts.includeAir;
    var deriveStates = opts.deriveStates === undefined ? true : !!opts.deriveStates;
    var overwrite = opts.overwrite === undefined ? true : !!opts.overwrite;
    var patterns = null;
    if (opts.match !== undefined && opts.match !== true) {
      patterns = Array.isArray(opts.match) ? opts.match : [opts.match];
    }
    var entries = [];
    for (var y = r.y1; y <= r.y2; y++) {
      for (var x = r.x1; x <= r.x2; x++) {
        for (var z = r.z1; z <= r.z2; z++) {
          var block = world.getBlock(x, y, z);
          if (block === null) continue;
          var base = block.split('[')[0];
          if (!includeAir && (base === 'minecraft:air' || base === 'minecraft:cave_air' || base === 'minecraft:void_air')) {
            continue;
          }
          if (patterns) {
            var matched = false;
            for (var p = 0; p < patterns.length; p++) {
              if (matchesRecorded(block, patterns[p])) { matched = true; break; }
            }
            if (!matched) continue;
          }
          entries.push({ x: x, y: y, z: z, block: block });
        }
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
      if (!overwrite && ops.has(wx + ',' + wy + ',' + wz)) continue;
      var spec = deriveStates ? stripDerivedProps(entry.block) : entry.block;
      put(new Vec(wx, wy, wz), transformState(spec, quarter, mirrorAxis));
      count++;
    }
    return count;
  }

  function copyOrMoveRegion(from, to, options, removeSource) {    var r = region(from, to);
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
    var base = formOrBlock(block, 'door', 'minecraft:oak_door');
    var open = !!arg.open;
    var common = { facing: facing, hinge: hinge, open: open ? 'true' : 'false' };
    putInternal(at, withProps(base, { facing: common.facing, hinge: common.hinge, open: common.open, half: 'lower' }));
    putInternal(at.above(1), withProps(base, { facing: common.facing, hinge: common.hinge, open: common.open, half: 'upper' }));
    return b;
  }

  var STAIR_SHAPES = ['straight', 'inner_left', 'inner_right', 'outer_left', 'outer_right'];

  function formOrBlock(value, form, fallback) {
    var source = value === undefined || value === null ? fallback : value;
    var formBlock = materialForm(source, form);
    return formBlock || materialBlock(source);
  }

  function stairComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('stair expects { at, facing?, half?, shape?, material }');
    }
    var at = toVec(arg.at);
    var stair = formOrBlock(arg.material !== undefined ? arg.material : arg.block, 'stairs', 'minecraft:oak_planks');
    var props = {};
    if (arg.facing !== undefined) props.facing = normalizeFacing(arg.facing, 'stair facing');
    if (arg.half !== undefined) {
      var half = String(arg.half).toLowerCase();
      if (half !== 'top' && half !== 'bottom') throw new Error("stair half must be 'top' or 'bottom'");
      props.half = half;
    } else if (arg.top !== undefined) {
      props.half = arg.top ? 'top' : 'bottom';
    }
    if (arg.shape !== undefined && String(arg.shape).toLowerCase() !== 'auto') {
      var shape = String(arg.shape).toLowerCase();
      if (STAIR_SHAPES.indexOf(shape) < 0) {
        throw new Error("stair shape must be one of " + STAIR_SHAPES.join(', '));
      }
      props.shape = shape;
    }
    put(at, withProps(stair, props));
    return b;
  }

  function slabComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('slab expects { at, type?, half?, material }');
    }
    var at = toVec(arg.at);
    var slab = formOrBlock(arg.material !== undefined ? arg.material : arg.block, 'slab', 'minecraft:oak_planks');
    var type = arg.type !== undefined ? arg.type : (arg.half !== undefined ? arg.half : 'bottom');
    if (arg.layers === 2 || arg.double) type = 'double';
    type = String(type).toLowerCase();
    if (type !== 'top' && type !== 'bottom' && type !== 'double') {
      throw new Error("slab type must be 'top', 'bottom' or 'double'");
    }
    put(at, withProps(slab, { type: type }));
    return b;
  }

  function trapdoorComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('trapdoor expects { at, on?, facing?, half?, open?, material }');
    }
    var at = toVec(arg.at);
    var trapdoor = formOrBlock(arg.material !== undefined ? arg.material : arg.block, 'trapdoor', 'minecraft:oak_planks');
    var on = arg.on !== undefined ? String(arg.on).toLowerCase() : null;
    if (on !== null && ['north', 'east', 'south', 'west', 'up', 'down'].indexOf(on) < 0) {
      throw new Error("trapdoor on must be north, east, south, west, up or down");
    }
    var facing = arg.facing !== undefined
      ? normalizeFacing(arg.facing, 'trapdoor facing')
      : (on && on !== 'up' && on !== 'down' ? on : 'south');
    var half = arg.half !== undefined ? String(arg.half).toLowerCase() : null;
    if (half !== null && half !== 'top' && half !== 'bottom') {
      throw new Error("trapdoor half must be 'top' or 'bottom'");
    }
    if (half === null) half = on === 'down' ? 'top' : 'bottom';
    put(at, withProps(trapdoor, {
      facing: facing,
      half: half,
      open: !!arg.open ? 'true' : 'false',
      powered: !!arg.powered ? 'true' : 'false',
      waterlogged: !!arg.waterlogged ? 'true' : 'false'
    }));
    return b;
  }

  function fenceGateComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('fenceGate expects { at, facing?, open?, material }');
    }
    var at = toVec(arg.at);
    var gate = formOrBlock(arg.material !== undefined ? arg.material : arg.block, 'fence_gate', 'minecraft:oak_planks');
    var facing = normalizeFacing(arg.facing === undefined ? 'south' : arg.facing, 'fence gate facing');
    var props = {
      facing: facing,
      open: !!arg.open ? 'true' : 'false',
      powered: !!arg.powered ? 'true' : 'false'
    };
    if (arg.inWall !== undefined) props.in_wall = arg.inWall ? 'true' : 'false';
    put(at, withProps(gate, props));
    return b;
  }

  var FACE_QUARTERS = { south: 0, west: 1, north: 2, east: 3 };

  function faceQuarter(value) {
    var face = String(value === undefined ? 'south' : value).toLowerCase();
    if (!(face in FACE_QUARTERS)) {
      throw new Error('face must be north, east, south or west');
    }
    return { face: face, quarter: FACE_QUARTERS[face] };
  }

  function mountComponent(options, fn) {
    if (typeof options === 'function') { fn = options; options = {}; }
    var opts = options || {};
    if (typeof fn !== 'function') throw new Error('mount expects a callback');
    if (opts.at === undefined) throw new Error('mount requires at');
    var f = faceQuarter(opts.face !== undefined ? opts.face : opts.facing);
    var mirrorAxis = opts.mirror ? String(opts.mirror).toLowerCase() : null;
    if (mirrorAxis && mirrorAxis !== 'x' && mirrorAxis !== 'y' && mirrorAxis !== 'z') {
      throw new Error("mount mirror must be 'x', 'y' or 'z'");
    }
    return group({
      at: toVec(opts.at),
      rotate: f.quarter * 90,
      mirror: mirrorAxis
    }, fn);
  }

  function stampComponent(patternOrOptions, maybeOptions) {
    var opts;
    if (typeof patternOrOptions === 'string' || Array.isArray(patternOrOptions)) {
      opts = maybeOptions || {};
      opts.pattern = patternOrOptions;
    } else {
      opts = patternOrOptions || {};
    }
    if (opts.at === undefined) throw new Error('stamp requires at');
    var legend = opts.legend;
    if (!legend || typeof legend !== 'object') throw new Error('stamp requires a legend object');
    var rows;
    if (typeof opts.pattern === 'string') rows = opts.pattern.split(/\r?\n/);
    else if (Array.isArray(opts.pattern)) rows = opts.pattern.slice();
    else throw new Error('stamp pattern must be a string or an array of strings');
    while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();

    return mountComponent(opts, function () {
      for (var r = 0; r < rows.length; r++) {
        var line = String(rows[r]);
        for (var c = 0; c < line.length; c++) {
          var ch = line.charAt(c);
          if (ch === ' ' || ch === '.') continue;
          var spec;
          if (ch === '_') {
            spec = 'minecraft:air';
          } else {
            spec = legend[ch];
            if (spec === undefined || spec === null) {
              throw new Error("stamp legend has no entry for '" + ch + "' (row " + (r + 1) + ', column ' + (c + 1) + ')');
            }
            if (spec && spec.__material) spec = spec.block;
          }
          put(new Vec(c, rows.length - 1 - r, 0), spec);
        }
      }
    });
  }

  function stairPathComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.from === undefined) {
      throw new Error('stairPath expects { from, to | points, width?, rise?, material }');
    }
    var from = toVec(arg.from);
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'stairPath width'));
    var rise = num(arg.rise === undefined ? 1 : arg.rise, 'stairPath rise');
    var material = arg.material || arg.block;
    if (!material) throw new Error('stairPath requires material');
    var half = arg.half;
    var points = [];
    if (arg.points !== undefined) {
      if (!Array.isArray(arg.points) || arg.points.length === 0) {
        throw new Error('stairPath points must be a non-empty array');
      }
      points.push({ x: from.x, z: from.z });
      for (var i = 0; i < arg.points.length; i++) {
        var point = arg.points[i];
        var px;
        var pz;
        if (Array.isArray(point)) {
          px = num(point[0], 'stairPath point x');
          pz = num(point.length >= 3 ? point[2] : point[1], 'stairPath point z');
        } else if (point && typeof point === 'object') {
          px = num(point.x, 'stairPath point x');
          pz = num(point.z !== undefined ? point.z : point.y, 'stairPath point z');
        } else {
          throw new Error('stairPath points must be [x,z], [x,y,z] or {x,z}');
        }
        points.push({ x: px, z: pz });
      }
    } else if (arg.to !== undefined) {
      var to = toVec(arg.to);
      points.push({ x: from.x, z: from.z });
      points.push({ x: to.x, z: to.z });
    } else {
      throw new Error('stairPath requires to or points');
    }

    var steps = [{ x: from.x, z: from.z, dir: null }];
    for (var p = 1; p < points.length; p++) {
      var prev = points[p - 1];
      var next = points[p];
      var dx = Math.sign(next.x - prev.x);
      var dz = Math.sign(next.z - prev.z);
      if (dx !== 0 && dz !== 0) {
        throw new Error('stairPath segments must be axis-aligned (x or z only)');
      }
      var length = Math.max(Math.abs(next.x - prev.x), Math.abs(next.z - prev.z));
      if (length === 0) continue;
      var dir = dx === 1 ? 'x+' : dx === -1 ? 'x-' : dz === 1 ? 'z+' : 'z-';
      for (var s = 0; s < length; s++) {
        steps.push({ x: prev.x + dx * (s + 1), z: prev.z + dz * (s + 1), dir: dir });
      }
    }
    if (steps.length === 1) return b;

    var firstDir = null;
    for (var si = 1; si < steps.length; si++) {
      if (steps[si].dir) { firstDir = steps[si].dir; break; }
    }
    if (firstDir && !steps[0].dir) steps[0].dir = firstDir;

    var written = Object.create(null);
    for (var k = 0; k < steps.length; k++) {
      var step = steps[k];
      var direction = step.dir;
      if (!direction) continue;
      var descending = rise < 0;
      var facing;
      if (direction === 'x+') facing = descending ? 'west' : 'east';
      else if (direction === 'x-') facing = descending ? 'east' : 'west';
      else if (direction === 'z+') facing = descending ? 'north' : 'south';
      else facing = descending ? 'south' : 'north';
      var perpX = direction === 'z+' || direction === 'z-' ? 1 : 0;
      var perpZ = direction === 'x+' || direction === 'x-' ? 1 : 0;
      var stepY = from.y + rise * k;
      for (var w = 0; w < width; w++) {
        var wx = step.x + perpX * w;
        var wz = step.z + perpZ * w;
        var key = wx + ',' + stepY + ',' + wz;
        if (written[key]) continue;
        written[key] = true;
        put(new Vec(wx, stepY, wz), stairSpec(material, facing, half));
      }
    }
    return b;
  }

  function slabRunComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.from === undefined || arg.to === undefined) {
      throw new Error('slabRun expects { from, to, width?, type?, material }');
    }
    var from = toVec(arg.from);
    var to = toVec(arg.to);
    if (from.y !== to.y) throw new Error('slabRun requires a level run; use b.slab per cell for stepped slabs');
    var dx = Math.sign(to.x - from.x);
    var dz = Math.sign(to.z - from.z);
    if (dx !== 0 && dz !== 0) throw new Error('slabRun supports an axis-aligned x or z run');
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'slabRun width'));
    var type = String(arg.type !== undefined ? arg.type : (arg.half !== undefined ? arg.half : 'bottom')).toLowerCase();
    if (type !== 'top' && type !== 'bottom' && type !== 'double') {
      throw new Error("slabRun type must be 'top', 'bottom' or 'double'");
    }
    var slab = formOrBlock(arg.material !== undefined ? arg.material : arg.block, 'slab', 'minecraft:oak_planks');
    var perpX = dz !== 0 ? 1 : 0;
    var perpZ = dx !== 0 ? 1 : 0;
    var steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.z - from.z));
    for (var i = 0; i <= steps; i++) {
      for (var w = 0; w < width; w++) {
        put(new Vec(
          from.x + dx * i + perpX * w,
          from.y,
          from.z + dz * i + perpZ * w
        ), withProps(slab, { type: type }));
      }
    }
    return b;
  }

  function sillComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('sill expects { at, face, width?, style?, material }');
    }
    var at = toVec(arg.at);
    var f = faceQuarter(arg.face);
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'sill width'));
    var material = arg.material || arg.block || 'minecraft:oak_planks';
    var style = String(arg.style || 'slab').toLowerCase();
    var protrude = !!arg.protrude;
    return mountComponent({ at: at, face: f.face }, function () {
      for (var x = 0; x < width; x++) {
        if (style === 'stairs') {
          put(new Vec(x, 0, 0), withProps(formOrBlock(material, 'stairs', material), {
            facing: 'north', half: 'top'
          }));
        } else if (style === 'slab') {
          put(new Vec(x, 0, 0), withProps(formOrBlock(material, 'slab', material), { type: 'top' }));
          if (protrude) {
            put(new Vec(x, 0, 1), withProps(formOrBlock(material, 'slab', material), { type: 'top' }));
          }
        } else {
          throw new Error("sill style must be 'slab' or 'stairs'");
        }
      }
    });
  }

  function trimComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('trim expects { at, face, length, style?, profile?, material }');
    }
    var at = toVec(arg.at);
    var f = faceQuarter(arg.face);
    var length = Math.max(1, num(arg.length === undefined ? 1 : arg.length, 'trim length'));
    var material = arg.material || arg.block || 'minecraft:oak_planks';
    var style = String(arg.style || 'cornice').toLowerCase();
    var profile = arg.profile;
    if (!profile) {
      if (style === 'simple') {
        profile = [{ y: 0, z: 0, form: 'slab', type: 'top' }];
      } else if (style === 'base') {
        profile = [
          { y: 0, z: 0, form: 'slab', type: 'top' },
          { y: 1, z: 0, form: 'stairs', half: 'top', facing: 'north' }
        ];
      } else if (style === 'cornice') {
        profile = [
          { y: 0, z: 0, form: 'stairs', half: 'top', facing: 'north' },
          { y: 0, z: 1, form: 'slab', type: 'top' }
        ];
      } else {
        throw new Error("trim style must be 'simple', 'base', 'cornice' or provide profile");
      }
    }
    if (!Array.isArray(profile)) throw new Error('trim profile must be an array');
    return mountComponent({ at: at, face: f.face }, function () {
      for (var x = 0; x < length; x++) {
        for (var i = 0; i < profile.length; i++) {
          var row = profile[i];
          if (!row || typeof row !== 'object') throw new Error('trim profile rows must be objects');
          var form = String(row.form || 'block').toLowerCase();
          var spec;
          if (form === 'block') spec = materialBlock(material);
          else if (form === 'stairs') spec = formOrBlock(material, 'stairs', material);
          else if (form === 'slab') spec = formOrBlock(material, 'slab', material);
          else if (form === 'trapdoor') spec = formOrBlock(material, 'trapdoor', material);
          else throw new Error("trim profile form must be 'block', 'stairs', 'slab' or 'trapdoor'");
          var props = row.props && typeof row.props === 'object' ? row.props : {};
          if (form === 'stairs' && props.half === undefined) props.half = row.half || 'top';
          if (form === 'stairs' && props.facing === undefined) props.facing = row.facing || 'north';
          if (form === 'slab' && props.type === undefined) props.type = row.type || 'top';
          if (form === 'trapdoor') {
            if (props.facing === undefined) props.facing = row.facing || 'south';
            if (props.half === undefined) props.half = row.half || 'top';
            if (props.open === undefined) props.open = false;
          }
          put(new Vec(x, num(row.y === undefined ? 0 : row.y, 'trim y'), num(row.z === undefined ? 0 : row.z, 'trim z')), withProps(spec, props));
        }
      }
    });
  }

  function shutterComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('shutter expects { at, face, width?, height?, material }');
    }
    var at = toVec(arg.at);
    var f = faceQuarter(arg.face);
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'shutter width'));
    var height = Math.max(1, num(arg.height === undefined ? 2 : arg.height, 'shutter height'));
    var material = arg.material || arg.block || 'minecraft:oak_trapdoor';
    var open = arg.open === undefined ? true : !!arg.open;
    var alternate = arg.alternate === undefined ? true : !!arg.alternate;
    var trapdoor = formOrBlock(material, 'trapdoor', material);
    return mountComponent({ at: at, face: f.face }, function () {
      for (var x = 0; x < width; x++) {
        for (var y = 0; y < height; y++) {
          var half = alternate && y % 2 === 1 ? 'top' : 'bottom';
          put(new Vec(x, y, 0), withProps(trapdoor, {
            facing: 'south', half: half, open: open ? 'true' : 'false'
          }));
        }
      }
    });
  }

  function hatchComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('hatch expects { at, face?, width?, depth?, material }');
    }
    var at = toVec(arg.at);
    var face = String(arg.face || 'up').toLowerCase();
    if (face !== 'up' && face !== 'down') throw new Error("hatch face must be 'up' or 'down'");
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'hatch width'));
    var depth = Math.max(1, num(arg.depth === undefined ? 1 : arg.depth, 'hatch depth'));
    var material = arg.material || arg.block || 'minecraft:oak_trapdoor';
    var trapdoor = formOrBlock(material, 'trapdoor', material);
    var half = face === 'down' ? 'top' : 'bottom';
    for (var x = 0; x < width; x++) {
      for (var z = 0; z < depth; z++) {
        put(new Vec(at.x + x, at.y, at.z + z), withProps(trapdoor, {
          facing: normalizeFacing(arg.facing === undefined ? 'south' : arg.facing, 'hatch facing'),
          half: half,
          open: !!arg.open ? 'true' : 'false'
        }));
      }
    }
    return b;
  }

  function louverComponent(arg) {
    if (!arg || typeof arg !== 'object') throw new Error('louver expects a shutter-style object');
    var opts = {};
    for (var key in arg) opts[key] = arg[key];
    opts.alternate = arg.alternate === undefined ? true : arg.alternate;
    return shutterComponent(opts);
  }

  function balustradeComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.from === undefined || arg.to === undefined) {
      throw new Error('balustrade expects { from, to, material, style?, postEvery?, gateAt? }');
    }
    var from = toVec(arg.from);
    var to = toVec(arg.to);
    if (from.y !== to.y) throw new Error('balustrade requires a level run');
    var dx = Math.sign(to.x - from.x);
    var dz = Math.sign(to.z - from.z);
    if (dx !== 0 && dz !== 0) throw new Error('balustrade supports an axis-aligned x or z run');
    var steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.z - from.z));
    var material = arg.material || arg.block;
    if (!material) throw new Error('balustrade requires material');
    var full = materialBlock(material);
    var style = String(arg.style || 'fence').toLowerCase();
    var block = style === 'wall' ? (materialForm(material, 'wall') || full)
      : style === 'pane' ? (materialForm(material, 'pane') || full)
        : (materialForm(material, 'fence') || materialForm(material, 'wall') || full);
    var postEvery = Math.max(0, num(arg.postEvery === undefined ? 4 : arg.postEvery, 'balustrade postEvery'));
    var postHeight = Math.max(1, num(arg.postHeight === undefined ? 2 : arg.postHeight, 'balustrade postHeight'));
    var cap = arg.cap === undefined ? true : !!arg.cap;
    var slab = materialForm(material, 'slab');
    var gateAt = arg.gateAt === undefined ? null : num(arg.gateAt, 'balustrade gateAt');
    if (gateAt !== null) {
      var gate = materialForm(material, 'fence_gate');
      var gateFacing = dx !== 0 ? 'north' : 'east';
      if (!gate) throw new Error('balustrade gateAt requires a material with a fence gate form');
      b.fenceGate({ at: new Vec(from.x + dx * gateAt, from.y, from.z + dz * gateAt), facing: gateFacing, open: !!arg.gateOpen, material: gate });
    }
    for (var i = 0; i <= steps; i++) {
      var x = from.x + dx * i;
      var z = from.z + dz * i;
      var isPost = postEvery > 0 && (i === 0 || i === steps || i % postEvery === 0);
      if (gateAt !== null && i === gateAt) continue;
      if (isPost) {
        for (var h = 0; h < postHeight; h++) put(new Vec(x, from.y + h, z), full);
        if (cap && slab) put(new Vec(x, from.y + postHeight, z), withProps(slab, { type: 'top' }));
      } else {
        put(new Vec(x, from.y, z), block);
      }
    }
    return b;
  }

  function pergolaComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.from === undefined || arg.to === undefined) {
      throw new Error('pergola expects { from, to, height?, material, postEvery? }');
    }
    var a = toVec(arg.from);
    var c = toVec(arg.to);
    var r = region(a, c);
    var baseY = a.y;
    var height = Math.max(1, num(arg.height === undefined ? 4 : arg.height, 'pergola height'));
    var material = arg.material || arg.block || 'minecraft:oak_planks';
    var full = materialBlock(material);
    var beam = formOrBlock(material, 'slab', material);
    var every = Math.max(1, num(arg.postEvery === undefined ? 4 : arg.postEvery, 'pergola postEvery'));
    var x;
    var z;
    var y;
    var postXs = [];
    var postZs = [];
    for (x = r.x1; x <= r.x2; x += every) postXs.push(x);
    if (postXs[postXs.length - 1] !== r.x2) postXs.push(r.x2);
    for (z = r.z1; z <= r.z2; z += every) postZs.push(z);
    if (postZs[postZs.length - 1] !== r.z2) postZs.push(r.z2);
    for (var xi = 0; xi < postXs.length; xi++) {
      for (var zi = 0; zi < postZs.length; zi++) {
        var px = postXs[xi];
        var pz = postZs[zi];
        var onEdge = px === r.x1 || px === r.x2 || pz === r.z1 || pz === r.z2;
        if (!onEdge) continue;
        for (y = 0; y < height; y++) put(new Vec(px, baseY + y, pz), full);
      }
    }
    for (x = r.x1; x <= r.x2; x++) {
      put(new Vec(x, baseY + height, r.z1), beam);
      put(new Vec(x, baseY + height, r.z2), beam);
    }
    for (z = r.z1; z <= r.z2; z++) {
      put(new Vec(r.x1, baseY + height, z), beam);
      put(new Vec(r.x2, baseY + height, z), beam);
    }
    if (arg.crossBeams !== false) {
      for (var zz = r.z1 + every; zz < r.z2; zz += every) {
        for (x = r.x1 + 1; x < r.x2; x++) put(new Vec(x, baseY + height, zz), beam);
      }
    }
    return b;
  }

  function trellisComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('trellis expects { at, face, width, height, material, spacing? }');
    }
    var at = toVec(arg.at);
    var f = faceQuarter(arg.face);
    var width = Math.max(1, num(arg.width === undefined ? 4 : arg.width, 'trellis width'));
    var height = Math.max(1, num(arg.height === undefined ? 4 : arg.height, 'trellis height'));
    var spacing = Math.max(1, num(arg.spacing === undefined ? 2 : arg.spacing, 'trellis spacing'));
    var material = arg.material || arg.block || 'minecraft:oak_planks';
    var rail = materialForm(material, 'fence') || materialForm(material, 'wall') || materialBlock(material);
    return mountComponent({ at: at, face: f.face }, function () {
      for (var x = 0; x < width; x += spacing) {
        for (var y = 0; y < height; y++) put(new Vec(x, y, 0), rail);
      }
      for (var yy = 0; yy < height; yy += spacing) {
        for (var xx = 0; xx < width; xx++) put(new Vec(xx, yy, 0), rail);
      }
    });
  }

  function archComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('arch expects { at, face, width, height?, style?, material }');
    }
    var at = toVec(arg.at);
    var f = faceQuarter(arg.face);
    var width = Math.max(3, num(arg.width === undefined ? 5 : arg.width, 'arch width'));
    var spring = Math.max(1, num(arg.height === undefined ? 3 : arg.height, 'arch height'));
    var style = String(arg.style || 'round').toLowerCase();
    if (style !== 'round' && style !== 'flat' && style !== 'segmental') {
      throw new Error("arch style must be 'round', 'flat' or 'segmental'");
    }
    var material = arg.material || arg.block || 'minecraft:stone_bricks';
    var full = materialBlock(material);
    var carve = !!arg.carve;
    var radius = (width - 1) / 2;
    var cx = (width - 1) / 2;
    var topCurve = [];
    var x;
    for (x = 0; x < width; x++) {
      var rise;
      if (style === 'flat') {
        rise = 0;
      } else if (style === 'segmental') {
        var t = width <= 1 ? 0 : (x - cx) / radius;
        rise = Math.round((spring * 0.45) * (1 - t * t));
      } else {
        var inside = radius * radius - (x - cx) * (x - cx);
        rise = Math.round(Math.sqrt(Math.max(0, inside)));
      }
      topCurve.push(rise);
    }
    return mountComponent({ at: at, face: f.face }, function () {
      for (var y = 0; y < spring; y++) {
        put(new Vec(-1, y, 0), full);
        put(new Vec(width, y, 0), full);
      }
      for (x = 0; x < width; x++) {
        var curveY = spring - 1 + topCurve[x];
        put(new Vec(x, curveY, 0), full);
        if (style !== 'flat') {
          put(new Vec(x, curveY + 1, 0), full);
        }
      }
      if (carve) {
        for (x = 0; x < width; x++) {
          for (var clearY = 0; clearY < spring - 1; clearY++) {
            put(new Vec(x, clearY, 0), 'minecraft:air');
          }
          for (var sy = 0; sy < topCurve[x]; sy++) {
            put(new Vec(x, spring - 1 + sy, 0), 'minecraft:air');
          }
        }
      }
    });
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
            putInternal(new Vec(gx, y, r.z1), withProps(stair, { facing: 'south', half: half }));
            putInternal(new Vec(gx, y, r.z2), withProps(stair, { facing: 'north', half: half }));
          }
        } else {
          if (r.x1 === r.x2) continue;
          for (var gz = r.z1; gz <= r.z2; gz++) {
            putInternal(new Vec(r.x1, y, gz), withProps(stair, { facing: 'east', half: half }));
            putInternal(new Vec(r.x2, y, gz), withProps(stair, { facing: 'west', half: half }));
          }
        }
      } else if (type === 'hip' || type === 'pyramid') {
        for (var hx = r.x1; hx <= r.x2; hx++) {
          if (hx !== r.x1 && hx !== r.x2) {
            putInternal(new Vec(hx, y, r.z1), withProps(stair, { facing: 'south', half: half }));
            putInternal(new Vec(hx, y, r.z2), withProps(stair, { facing: 'north', half: half }));
          }
        }
        for (var hz = r.z1 + 1; hz <= r.z2 - 1; hz++) {
          putInternal(new Vec(r.x1, y, hz), withProps(stair, { facing: 'east', half: half }));
          putInternal(new Vec(r.x2, y, hz), withProps(stair, { facing: 'west', half: half }));
        }
        if (shell && !fillLayer && r.x1 < r.x2 && r.z1 < r.z2) {
          // Edge rows exclude corners; close them so hollow roofs have no holes.
          putInternal(new Vec(r.x1, y, r.z1), withProps(stair, { facing: 'south', half: half }));
          putInternal(new Vec(r.x2, y, r.z1), withProps(stair, { facing: 'south', half: half }));
          putInternal(new Vec(r.x1, y, r.z2), withProps(stair, { facing: 'north', half: half }));
          putInternal(new Vec(r.x2, y, r.z2), withProps(stair, { facing: 'north', half: half }));
        }
      } else if (type === 'shed') {
        if (axis === 'x') {
          for (var sx = r.x1; sx <= r.x2; sx++) {
            putInternal(new Vec(sx, y, r.z1), withProps(stair, { facing: 'south', half: half }));
          }
        } else {
          for (var sz = r.z1; sz <= r.z2; sz++) {
            putInternal(new Vec(r.x1, y, sz), withProps(stair, { facing: 'east', half: half }));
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
    if (dx === 1) facing = descending ? 'west' : 'east';
    else if (dx === -1) facing = descending ? 'east' : 'west';
    else if (dz === 1) facing = descending ? 'north' : 'south';
    else facing = descending ? 'south' : 'north';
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

  var terrainData = worldData && worldData.terrain ? worldData.terrain : null;

  function setMeta(value) {
    if (value === undefined) {
      metaData = undefined;
      return b;
    }
    var text;
    try {
      text = JSON.stringify(value);
    } catch (error) {
      throw new Error('b.meta value must be JSON-serializable');
    }
    if (text === undefined) throw new Error('b.meta value must be JSON-serializable');
    if (text.length > MAX_META_LENGTH) throw new Error('b.meta value is larger than 64 KB');
    metaData = JSON.parse(text);
    return b;
  }

  function terrainPair(value, label) {
    if (Array.isArray(value)) {
      return [Math.floor(Number(value[0])), Math.floor(Number(value[1]))];
    }
    if (value && typeof value === 'object' && value.x !== undefined && value.z !== undefined) {
      return [Math.floor(Number(value.x)), Math.floor(Number(value.z))];
    }
    throw new Error((label || 'position') + ' must be [x,z] or {x,z}');
  }

  function terrainIndexAt(x, z, exact) {
    if (!terrainData) return -1;
    var step = terrainData.step || 1;
    var px = Math.floor(Number(x));
    var pz = Math.floor(Number(z));
    var dx = px - terrainData.from[0];
    var dz = pz - terrainData.from[1];
    if (!isFinite(px) || !isFinite(pz) || dx < 0 || dz < 0) return -1;
    if (exact !== false && (dx % step !== 0 || dz % step !== 0)) return -1;
    var ix = Math.floor(dx / step);
    var iz = Math.floor(dz / step);
    if (ix >= terrainData.width || iz >= terrainData.depth) return -1;
    return iz * terrainData.width + ix;
  }

  function terrainValueAt(array, x, z) {
    if (!terrainData || !array) return null;
    var index = terrainIndexAt(x, z, true);
    if (index < 0) return null;
    var value = array[index];
    return value === undefined ? null : value;
  }

  function terrainGroundValue(x, z) {
    return terrainValueAt(terrainData ? terrainData.groundY : null, x, z);
  }
  function terrainTopValue(x, z) {
    return terrainValueAt(terrainData ? terrainData.topY : null, x, z);
  }
  function terrainWaterValue(x, z) {
    return terrainValueAt(terrainData ? terrainData.waterDepth : null, x, z);
  }
  function terrainSurfaceValue(x, z) {
    if (!terrainData) return null;
    var index = terrainValueAt(terrainData.surface, x, z);
    if (index === null || index < 0 || !terrainData.blockTable) return null;
    return terrainData.blockTable[index] || null;
  }
  function terrainBiomeValue(x, z) {
    if (!terrainData || !terrainData.biomeIdx || !terrainData.biomeTable) return null;
    var index = terrainValueAt(terrainData.biomeIdx, x, z);
    if (index === null || index < 0) return null;
    return terrainData.biomeTable[index] || null;
  }
  function terrainLoadedValue(x, z) {
    return terrainGroundValue(x, z) !== null || terrainTopValue(x, z) !== null;
  }

  function terrainBaseOf(value) {
    var text = typeof value === 'string' ? value : (value && value.block ? value.block : '');
    var bracket = text.indexOf('[');
    return bracket >= 0 ? text.slice(0, bracket) : text;
  }

  function terrainSurfaceSpec(text, stats) {
    if (!text) {
      stats.surfaceFallbacks++;
      return 'minecraft:stone';
    }
    try {
      return blockSpec(text);
    } catch (error) {
      stats.surfaceFallbacks++;
      return blockSpec(String(text).split('[')[0]);
    }
  }

  function terrainInt(options, name, fallback, min, max) {
    var raw = options[name] === undefined ? fallback : options[name];
    var value = Number(raw);
    if (!isFinite(value)) throw new Error(name + ' must be a number');
    value = Math.round(value);
    if (value < min) value = min;
    if (value > max) value = max;
    return value;
  }

  function terrainValidateY(value, label) {
    if (terrainData.worldMinY !== undefined && value < terrainData.worldMinY) {
      throw new Error((label || 'terrain Y') + ' ' + value + ' is below the world bottom ' + terrainData.worldMinY);
    }
    if (terrainData.worldMaxY !== undefined && value > terrainData.worldMaxY) {
      throw new Error((label || 'terrain Y') + ' ' + value + ' is above the world top ' + terrainData.worldMaxY);
    }
  }

  function terrainRequireRegion(options) {
    if (!terrainData) {
      throw new Error(
        'b.terrain requires worldSample.terrain; pass terrain:{from:[x,z],to:[x,z]} to run_build_script, ' +
        'or use the terraform tool'
      );
    }
    if ((terrainData.step || 1) !== 1) {
      throw new Error(
        'b.terrain requires a terrain sample with step 1; increase worldSample.terrain.maxSamples or narrow the region'
      );
    }
    if (capture !== null) {
      throw new Error('b.terrain cannot be used inside b.group; call it at top level with world coordinates');
    }
    var opts = options || {};
    var a = terrainPair(opts.from, 'from');
    var c = terrainPair(opts.to, 'to');
    var x1 = Math.min(a[0], c[0]);
    var x2 = Math.max(a[0], c[0]);
    var z1 = Math.min(a[1], c[1]);
    var z2 = Math.max(a[1], c[1]);
    var blend = opts.edgeBlend === undefined ? 0 : Math.floor(Number(opts.edgeBlend));
    if (!isFinite(blend) || blend < 0) throw new Error('edgeBlend must be a number >= 0');
    blend = Math.min(blend, 256);
    var minX = terrainData.from[0];
    var minZ = terrainData.from[1];
    var maxX = terrainData.from[0] + terrainData.width - 1;
    var maxZ = terrainData.from[1] + terrainData.depth - 1;
    if (x1 - blend < minX || x2 + blend > maxX || z1 - blend < minZ || z2 + blend > maxZ) {
      throw new Error(
        'b.terrain region plus edgeBlend (' + blend + ') is outside the terrain sample ' +
        JSON.stringify([minX, minZ]) + '..' + JSON.stringify([maxX, maxZ]) +
        '; expand worldSample.terrain'
      );
    }
    return {
      options: opts,
      x1: x1, z1: z1, x2: x2, z2: z2,
      width: x2 - x1 + 1,
      depth: z2 - z1 + 1,
      blend: blend
    };
  }

  function terrainLayers(options) {
    var layers = options.layers || {};
    var top = layers.top !== undefined ? blockValue(layers.top) : null;
    var filler = layers.filler !== undefined ? blockValue(layers.filler) : null;
    var deep = layers.deep !== undefined ? blockValue(layers.deep) : null;
    return {
      top: top,
      filler: filler,
      deep: deep,
      topDepth: terrainInt(options, 'topDepth', 1, 0, 32),
      fillerDepth: terrainInt(options, 'fillerDepth', 3, 0, 32),
      explicitTop: layers.top !== undefined
    };
  }

  function terrainStats(operation, region, targetY, mode) {
    return {
      operation: operation,
      region: {
        from: [region.x1, region.z1],
        to: [region.x2, region.z2],
        columns: region.width * region.depth
      },
      targetY: targetY,
      mode: mode,
      columns: region.width * region.depth,
      loaded: 0,
      blendColumns: 0,
      modified: 0,
      filled: 0,
      carved: 0,
      painted: 0,
      cleared: 0,
      skipped: { unloaded: 0, water: 0, tolerance: 0, same: 0 },
      unclearedColumns: 0,
      tolerance: 0,
      clearAbove: 0,
      ops: 0,
      estimatedOps: 0,
      surfaceFallbacks: 0,
      warnings: []
    };
  }

  function terrainPickHeight(values, mode) {
    if (!values.length) throw new Error('b.terrain found no loaded ground columns in the region');
    var sorted = values.slice().sort(function (a, c) { return a - c; });
    var total = 0;
    for (var i = 0; i < sorted.length; i++) total += sorted[i];
    var middle = Math.floor(sorted.length / 2);
    var median = sorted.length % 2
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2;
    if (mode === 'mean') return Math.round(total / sorted.length);
    if (mode === 'median') return Math.round(median);
    if (mode === 'min') return sorted[0];
    if (mode === 'max') return sorted[sorted.length - 1];
    throw new Error('b.terrain mode must be mean, median, min or max');
  }

  function terrainTargetGridFlatten(region, options) {
    var mode = 'fixed';
    var targetY;
    if (options.y !== undefined) {
      targetY = Math.round(Number(options.y));
      if (!isFinite(targetY)) throw new Error('b.terrain.flatten y must be a number');
    } else {
      mode = String(options.mode || 'median').toLowerCase();
      var values = [];
      var skipWater = options.skipWater !== false;
      for (var z = region.z1; z <= region.z2; z++) {
        for (var x = region.x1; x <= region.x2; x++) {
          var ground = terrainGroundValue(x, z);
          if (ground === null) continue;
          if (skipWater && terrainWaterValue(x, z) > 0) continue;
          values.push(ground);
        }
      }
      targetY = terrainPickHeight(values, mode);
    }
    terrainValidateY(targetY, 'b.terrain target Y');
    var grid = {
      x1: region.x1 - region.blend,
      z1: region.z1 - region.blend,
      width: region.width + region.blend * 2,
      depth: region.depth + region.blend * 2
    };
    grid.targets = new Array(grid.width * grid.depth);
    for (var iz = 0; iz < grid.depth; iz++) {
      for (var ix = 0; ix < grid.width; ix++) {
        var px = grid.x1 + ix;
        var pz = grid.z1 + iz;
        var height = terrainGroundValue(px, pz);
        if (height === null) {
          grid.targets[iz * grid.width + ix] = null;
          continue;
        }
        var inside = px >= region.x1 && px <= region.x2 && pz >= region.z1 && pz <= region.z2;
        if (inside || region.blend === 0) {
          grid.targets[iz * grid.width + ix] = targetY;
        } else {
          var dx = px < region.x1 ? region.x1 - px : (px > region.x2 ? px - region.x2 : 0);
          var dz = pz < region.z1 ? region.z1 - pz : (pz > region.z2 ? pz - region.z2 : 0);
          var distance = Math.max(dx, dz);
          var weight = smooth(Math.min(1, distance / (region.blend + 1)));
          grid.targets[iz * grid.width + ix] = Math.round(targetY + (height - targetY) * weight);
        }
      }
    }
    grid.targetY = targetY;
    grid.mode = mode;
    return grid;
  }

  function terrainTargetGridSmooth(region, options) {
    var blend = region.blend;
    var grid = {
      x1: region.x1 - blend,
      z1: region.z1 - blend,
      width: region.width + blend * 2,
      depth: region.depth + blend * 2
    };
    var current = new Array(grid.width * grid.depth);
    var loaded = 0;
    for (var iz = 0; iz < grid.depth; iz++) {
      for (var ix = 0; ix < grid.width; ix++) {
        var height = terrainGroundValue(grid.x1 + ix, grid.z1 + iz);
        current[iz * grid.width + ix] = height;
        if (height !== null) loaded++;
      }
    }
    if (!loaded) throw new Error('b.terrain found no loaded ground columns in the region');
    var iterations = terrainInt(options, 'iterations', 1, 1, 8);
    var strength = Number(options.strength === undefined ? 0.5 : options.strength);
    if (!isFinite(strength)) throw new Error('strength must be a number');
    strength = Math.max(0, Math.min(1, strength));
    for (var pass = 0; pass < iterations; pass++) {
      var next = current.slice();
      for (var gz = 0; gz < grid.depth; gz++) {
        for (var gx = 0; gx < grid.width; gx++) {
          var index = gz * grid.width + gx;
          if (current[index] === null) continue;
          var sum = 0;
          var count = 0;
          for (var dz = -1; dz <= 1; dz++) {
            for (var dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dz === 0) continue;
              var nx = gx + dx;
              var nz = gz + dz;
              if (nx < 0 || nz < 0 || nx >= grid.width || nz >= grid.depth) continue;
              var neighbor = current[nz * grid.width + nx];
              if (neighbor === null) continue;
              sum += neighbor;
              count++;
            }
          }
          if (count > 0) {
            next[index] = Math.round(current[index] + (sum / count - current[index]) * strength);
          }
        }
      }
      current = next;
    }
    grid.targets = new Array(grid.width * grid.depth);
    var totalDelta = 0;
    var maxDelta = 0;
    var samples = 0;
    for (var tz = 0; tz < grid.depth; tz++) {
      for (var tx = 0; tx < grid.width; tx++) {
        var targetIndex = tz * grid.width + tx;
        var smoothed = current[targetIndex];
        if (smoothed === null) {
          grid.targets[targetIndex] = null;
          continue;
        }
        var px = grid.x1 + tx;
        var pz = grid.z1 + tz;
        var inside = px >= region.x1 && px <= region.x2 && pz >= region.z1 && pz <= region.z2;
        var target = smoothed;
        if (!inside && blend > 0) {
          var ddx = px < region.x1 ? region.x1 - px : (px > region.x2 ? px - region.x2 : 0);
          var ddz = pz < region.z1 ? region.z1 - pz : (pz > region.z2 ? pz - region.z2 : 0);
          var distance = Math.max(ddx, ddz);
          var weight = smooth(Math.min(1, distance / (blend + 1)));
          var natural = terrainGroundValue(px, pz);
          // Unloaded column: keep the smoothed value instead of blending toward
          // null (which would coerce to 0 and drag targets toward bedrock).
          if (natural === null) {
            target = smoothed;
          } else {
            target = Math.round(smoothed + (natural - smoothed) * weight);
          }
        }
        grid.targets[targetIndex] = target;
        if (inside) {
          var ground = terrainGroundValue(px, pz);
          if (ground !== null) {
            var delta = Math.abs(target - ground);
            totalDelta += delta;
            maxDelta = Math.max(maxDelta, delta);
            samples++;
          }
        }
      }
    }
    grid.targetY = null;
    grid.mode = 'smooth';
    grid.iterations = iterations;
    grid.strength = strength;
    grid.maxDelta = maxDelta;
    grid.meanAbsDelta = samples ? Math.round((totalDelta / samples) * 100) / 100 : 0;
    return grid;
  }

  function terrainApply(region, grid, options, layers, stats, dry) {
    var minY = terrainData.worldMinY;
    var maxY = terrainData.worldMaxY;
    var skipWater = options.skipWater !== false;
    for (var iz = 0; iz < grid.depth; iz++) {
      for (var ix = 0; ix < grid.width; ix++) {
        var x = grid.x1 + ix;
        var z = grid.z1 + iz;
        var index = terrainIndexAt(x, z, true);
        if (index < 0) {
          stats.skipped.unloaded++;
          continue;
        }
        var ground = terrainData.groundY[index];
        var target = grid.targets[iz * grid.width + ix];
        if (ground === null || ground === undefined || target === null || target === undefined) {
          stats.skipped.unloaded++;
          continue;
        }
        var top = terrainData.topY[index];
        var water = terrainData.waterDepth[index];
        if (water === null || water === undefined) water = 0;
        var inside = x >= region.x1 && x <= region.x2 && z >= region.z1 && z <= region.z2;
        if (inside) stats.loaded++;
        else stats.blendColumns++;
        if (water > 0 && (skipWater || target <= ground + water)) {
          stats.skipped.water++;
          continue;
        }
        if (minY !== undefined && target < minY) {
          throw new Error('b.terrain target Y ' + target + ' is below the world bottom ' + minY + ' at ' + x + ',' + z);
        }
        if (maxY !== undefined && target > maxY) {
          throw new Error('b.terrain target Y ' + target + ' is above the world top ' + maxY + ' at ' + x + ',' + z);
        }

        var surfaceState = terrainData.surface[index];
        var surfaceText = surfaceState === null || surfaceState === undefined
          ? null
          : terrainData.blockTable[surfaceState];
        var surfaceSpec = terrainSurfaceSpec(surfaceText, stats);
        var topSpec = layers.top || surfaceSpec;
        var fillerSpec = layers.filler || topSpec;
        var deepSpec = layers.deep || fillerSpec;

        var delta = target - ground;
        var tolerance = stats.tolerance;
        var withinTolerance = Math.abs(delta) <= tolerance;
        var reference = Math.max(ground, target);
        var clearFrom = reference + 1;
        var clearTo = top === null || top === undefined
          ? reference
          : Math.min(top, reference + stats.clearAbove);
        var clearAboveCount = Math.max(0, clearTo - clearFrom + 1);
        var fillCount = Math.max(0, target - ground);
        var carveCount = Math.max(0, ground - target);
        var topWrite = layers.explicitTop && target <= ground ? 1 : 0;
        if (withinTolerance) {
          fillCount = 0;
          carveCount = 0;
          if (target !== ground) topWrite = 0;
          if (fillCount + carveCount + clearAboveCount + topWrite === 0) {
            stats.skipped.tolerance++;
            continue;
          }
        }

        var opsForColumn = fillCount + carveCount + clearAboveCount + topWrite;
        stats.estimatedOps += opsForColumn;
        if (dry) continue;

        if (fillCount > 0) {
          for (var y = ground + 1; y <= target; y++) {
            var depthFromTop = target - y;
            var spec = depthFromTop < layers.topDepth
              ? topSpec
              : (depthFromTop < layers.topDepth + layers.fillerDepth ? fillerSpec : deepSpec);
            put(new Vec(x, y, z), spec);
          }
        }
        if (carveCount > 0) {
          for (var carveY = target + 1; carveY <= ground; carveY++) {
            put(new Vec(x, carveY, z), 'minecraft:air');
          }
        }
        if (clearAboveCount > 0) {
          for (var clearY = clearFrom; clearY <= clearTo; clearY++) {
            put(new Vec(x, clearY, z), 'minecraft:air');
          }
        }
        if (topWrite > 0) {
          put(new Vec(x, target, z), topSpec);
        }
        if (top !== null && top !== undefined && top > reference + stats.clearAbove) {
          stats.unclearedColumns++;
        }
        stats.modified++;
        stats.filled += fillCount;
        stats.carved += carveCount;
        stats.cleared += clearAboveCount;
        stats.painted += topWrite;
      }
    }
  }

  function terrainRun(operation, region, grid, options, layers) {
    var stats = terrainStats(operation, region, grid.targetY, grid.mode);
    stats.tolerance = grid.tolerance;
    stats.clearAbove = grid.clearAbove;

    var estimate = terrainStats(operation, region, grid.targetY, grid.mode);
    estimate.tolerance = grid.tolerance;
    estimate.clearAbove = grid.clearAbove;
    terrainApply(region, grid, options, layers, estimate, true);
    if (estimate.estimatedOps > MAX_OPS - ops.size) {
      throw new Error(
        'b.terrain would write about ' + estimate.estimatedOps + ' blocks, but only ' +
        (MAX_OPS - ops.size) + ' operation slots remain (' + MAX_OPS + ' total). ' +
        'Shrink the region, reduce clearAbove, or raise maxOps.'
      );
    }

    var startOps = ops.size;
    terrainApply(region, grid, options, layers, stats, false);
    stats.ops = ops.size - startOps;
    if (stats.unclearedColumns > 0) {
      stats.warnings.push(
        stats.unclearedColumns + ' column(s) still have vegetation above targetY + clearAbove; ' +
        'increase clearAbove or clear them manually'
      );
    }
    if (stats.surfaceFallbacks > 0) {
      stats.warnings.push(
        stats.surfaceFallbacks + ' sampled surface state(s) could not be reused exactly and fell back to the base block id'
      );
    }
    return stats;
  }

  function terrainFlatten(options) {
    var region = terrainRequireRegion(options);
    var layers = terrainLayers(region.options);
    var grid = terrainTargetGridFlatten(region, region.options);
    grid.tolerance = terrainInt(region.options, 'tolerance', 0, 0, 256);
    grid.clearAbove = terrainInt(region.options, 'clearAbove', 0, 0, 256);
    return terrainRun('flatten', region, grid, region.options, layers);
  }

  function terrainSmooth(options) {
    var region = terrainRequireRegion(options);
    var layers = terrainLayers(region.options);
    var grid = terrainTargetGridSmooth(region, region.options);
    grid.tolerance = terrainInt(region.options, 'tolerance', 1, 0, 256);
    grid.clearAbove = terrainInt(region.options, 'clearAbove', 0, 0, 256);
    var stats = terrainRun('smooth', region, grid, region.options, layers);
    stats.iterations = grid.iterations;
    stats.strength = grid.strength;
    stats.maxDelta = grid.maxDelta;
    stats.meanAbsDelta = grid.meanAbsDelta;
    return stats;
  }

  function terrainPaint(options) {
    var region = terrainRequireRegion(options);
    if (!options || options.material === undefined) {
      throw new Error('b.terrain.paint requires material');
    }
    var material = blockValue(options.material);
    var materialBase = terrainBaseOf(typeof material === 'string' ? material : material.block);
    var depth = terrainInt(region.options, 'depth', 1, 1, 16);
    var skipWater = region.options.skipWater !== false;
    var stats = terrainStats('paint', region, null, 'fixed');
    stats.depth = depth;

    function paintColumn(x, z, write) {
      var index = terrainIndexAt(x, z, true);
      if (index < 0) {
        stats.skipped.unloaded++;
        return 0;
      }
      var ground = terrainData.groundY[index];
      if (ground === null || ground === undefined) {
        stats.skipped.unloaded++;
        return 0;
      }
      var water = terrainData.waterDepth[index];
      if (water === null || water === undefined) water = 0;
      if (water > 0 && skipWater) {
        stats.skipped.water++;
        return 0;
      }
      var surfaceState = terrainData.surface[index];
      var surfaceText = surfaceState === null || surfaceState === undefined
        ? null
        : terrainData.blockTable[surfaceState];
      if (depth === 1 && surfaceText && terrainBaseOf(surfaceText) === materialBase) {
        stats.skipped.same++;
        return 0;
      }
      var actualDepth = depth;
      if (terrainData.worldMinY !== undefined) {
        actualDepth = Math.min(actualDepth, ground - terrainData.worldMinY + 1);
      }
      if (actualDepth <= 0) {
        stats.skipped.unloaded++;
        return 0;
      }
      if (write) {
        for (var y = ground; y > ground - actualDepth; y--) {
          put(new Vec(x, y, z), material);
        }
        stats.painted += actualDepth;
        stats.modified++;
      }
      return actualDepth;
    }

    var estimate = 0;
    for (var z = region.z1; z <= region.z2; z++) {
      for (var x = region.x1; x <= region.x2; x++) {
        var ground = terrainGroundValue(x, z);
        if (ground !== null) stats.loaded++;
        estimate += paintColumn(x, z, false);
      }
    }
    if (estimate > MAX_OPS - ops.size) {
      throw new Error(
        'b.terrain.paint would write about ' + estimate + ' blocks, but only ' +
        (MAX_OPS - ops.size) + ' operation slots remain (' + MAX_OPS + ' total). ' +
        'Shrink the region or reduce depth.'
      );
    }
    var reset = terrainStats('paint', region, null, 'fixed');
    reset.depth = depth;
    reset.loaded = 0;
    stats = reset;
    var startOps = ops.size;
    for (var pz = region.z1; pz <= region.z2; pz++) {
      for (var px = region.x1; px <= region.x2; px++) {
        if (terrainGroundValue(px, pz) !== null) stats.loaded++;
        paintColumn(px, pz, true);
      }
    }
    stats.ops = ops.size - startOps;
    return stats;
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
    stair: function (arg) {
      return stairComponent(arg);
    },
    slab: function (arg) {
      return slabComponent(arg);
    },
    trapdoor: function (arg) {
      return trapdoorComponent(arg);
    },
    fenceGate: function (arg) {
      return fenceGateComponent(arg);
    },
    mount: function (options, fn) {
      return mountComponent(options, fn);
    },
    stamp: function (pattern, options) {
      return stampComponent(pattern, options);
    },
    stairPath: function (arg) {
      return stairPathComponent(arg);
    },
    slabRun: function (arg) {
      return slabRunComponent(arg);
    },
    sill: function (arg) {
      return sillComponent(arg);
    },
    trim: function (arg) {
      return trimComponent(arg);
    },
    cornice: function (arg) {
      if (!arg || typeof arg !== 'object') throw new Error('cornice expects a trim object');
      var opts = {};
      for (var key in arg) opts[key] = arg[key];
      opts.style = arg.style || 'cornice';
      return trimComponent(opts);
    },
    shutter: function (arg) {
      return shutterComponent(arg);
    },
    hatch: function (arg) {
      return hatchComponent(arg);
    },
    louver: function (arg) {
      return louverComponent(arg);
    },
    balustrade: function (arg) {
      return balustradeComponent(arg);
    },
    pergola: function (arg) {
      return pergolaComponent(arg);
    },
    trellis: function (arg) {
      return trellisComponent(arg);
    },
    arch: function (arg) {
      return archComponent(arg);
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
    snapshotRegion: function (from, to, options) {
      return snapshotRegion(from, to, options);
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
    meta: function (value) { return setMeta(value); },
    terrain: Object.freeze({
      flatten: function (options) { return terrainFlatten(options); },
      smooth: function (options) { return terrainSmooth(options); },
      paint: function (options) { return terrainPaint(options); },
      groundAt: function (x, z) { return terrainGroundValue(x, z); },
      surfaceAt: function (x, z) { return terrainSurfaceValue(x, z); },
      waterAt: function (x, z) { return terrainWaterValue(x, z); },
      biomeAt: function (x, z) { return terrainBiomeValue(x, z); },
      loadedAt: function (x, z) { return terrainLoadedValue(x, z); }
    }),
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
  if (worldData && (worldData.heightmap || worldData.blocks || worldData.terrain)) {
    (function () {
      var hm = worldData.heightmap || null;
      var blockSample = worldData.blocks || null;
      var blockMap = null;
      var blockFrom = blockSample ? blockSample.from : null;
      var blockTo = blockSample ? blockSample.to : null;

      function sampleCoords(a, b) {
        if (a && typeof a === 'object') {
          if (Array.isArray(a)) return [Math.floor(Number(a[0])), Math.floor(Number(a[1]))];
          return [Math.floor(Number(a.x)), Math.floor(Number(a.z))];
        }
        return [Math.floor(Number(a)), Math.floor(Number(b))];
      }
      function sampleCoords3(a, b, c) {
        if (a && typeof a === 'object') {
          if (Array.isArray(a)) return [Math.floor(Number(a[0])), Math.floor(Number(a[1])), Math.floor(Number(a[2]))];
          return [Math.floor(Number(a.x)), Math.floor(Number(a.y)), Math.floor(Number(a.z))];
        }
        return [Math.floor(Number(a)), Math.floor(Number(b)), Math.floor(Number(c))];
      }

      var hmX0 = hm ? hm.from[0] : 0;
      var hmZ0 = hm ? hm.from[1] : 0;
      var hmWidth = hm ? hm.width : 0;
      var hmDepth = hm ? hm.depth : 0;
      function heightIndex(x, z) {
        var ix = x - hmX0;
        var iz = z - hmZ0;
        if (!hm || ix < 0 || iz < 0 || ix >= hmWidth || iz >= hmDepth) return -1;
        return iz * hmWidth + ix;
      }
      function heightAt(a, b) {
        var c = sampleCoords(a, b);
        var index = heightIndex(c[0], c[1]);
        if (index >= 0) {
          return hm.ys[index] === undefined ? null : hm.ys[index];
        }
        return terrainTopValue(c[0], c[1]);
      }
      function topBlockAt(a, b) {
        if (!hm || !hm.blocks) return null;
        var c = sampleCoords(a, b);
        var index = heightIndex(c[0], c[1]);
        if (index < 0) return null;
        return hm.blocks[index] === undefined ? null : hm.blocks[index];
      }

      function ensureBlockMap() {
        if (blockMap) return blockMap;
        blockMap = Object.create(null);
        if (!blockSample) return blockMap;
        for (var i = 0; i < blockSample.cells.length; i++) {
          var cell = blockSample.cells[i];
          blockMap[cell[0] + ',' + cell[1] + ',' + cell[2]] = blockSample.blockTable[cell[3]];
        }
        return blockMap;
      }
      function inBlockSample(x, y, z) {
        if (!blockFrom) return false;
        return x >= blockFrom[0] && x <= blockTo[0]
          && y >= blockFrom[1] && y <= blockTo[1]
          && z >= blockFrom[2] && z <= blockTo[2];
      }
      function getBlockAt(a, b, c) {
        var p = sampleCoords3(a, b, c);
        if (!blockFrom) return null;
        if (!inBlockSample(p[0], p[1], p[2])) return null;
        var value = ensureBlockMap()[p[0] + ',' + p[1] + ',' + p[2]];
        return value === undefined ? null : value;
      }
      function hasBlockAt(a, b, c) {
        return getBlockAt(a, b, c) !== null;
      }
      function clipRegion(r) {
        if (!blockFrom) return null;
        var clipped = {
          x1: Math.max(r.x1, blockFrom[0]),
          y1: Math.max(r.y1, blockFrom[1]),
          z1: Math.max(r.z1, blockFrom[2]),
          x2: Math.min(r.x2, blockTo[0]),
          y2: Math.min(r.y2, blockTo[1]),
          z2: Math.min(r.z2, blockTo[2])
        };
        if (clipped.x1 > clipped.x2 || clipped.y1 > clipped.y2 || clipped.z1 > clipped.z2) return null;
        return clipped;
      }
      function listBlocks(from, to) {
        var r = clipRegion(region(from, to));
        var out = [];
        if (!r) return out;
        for (var y = r.y1; y <= r.y2; y++) {
          for (var x = r.x1; x <= r.x2; x++) {
            for (var z = r.z1; z <= r.z2; z++) {
              var block = getBlockAt(x, y, z);
              if (block !== null) out.push({ x: x, y: y, z: z, block: block });
            }
          }
        }
        return out;
      }
      function eachBlock(from, to, fn) {
        if (typeof fn !== 'function') throw new Error('world.eachBlock expects a callback');
        var r = clipRegion(region(from, to));
        if (!r) return 0;
        var count = 0;
        for (var y = r.y1; y <= r.y2; y++) {
          for (var x = r.x1; x <= r.x2; x++) {
            for (var z = r.z1; z <= r.z2; z++) {
              var block = getBlockAt(x, y, z);
              if (block === null) continue;
              count++;
              if (fn({ x: x, y: y, z: z }, block) === false) return count;
            }
          }
        }
        return count;
      }
      function loadedAt(a, b) {
        var c = sampleCoords(a, b);
        if (heightIndex(c[0], c[1]) >= 0) {
          return heightAt(a, b) !== null;
        }
        if (terrainIndexAt(c[0], c[1], true) >= 0) {
          return terrainLoadedValue(c[0], c[1]);
        }
        if (blockFrom) {
          return c[0] >= blockFrom[0] && c[0] <= blockTo[0]
            && c[1] >= blockFrom[2] && c[1] <= blockTo[2];
        }
        return false;
      }

      var boundsFrom = blockFrom || (hm ? [hmX0, 0, hmZ0] : [0, 0, 0]);
      var boundsTo = blockTo || (hm ? [hmX0 + hmWidth - 1, 0, hmZ0 + hmDepth - 1] : [0, 0, 0]);
      if (!blockFrom && !hm && terrainData) {
        boundsFrom = [terrainData.from[0], 0, terrainData.from[1]];
        boundsTo = [
          terrainData.from[0] + terrainData.width - 1,
          0,
          terrainData.from[1] + terrainData.depth - 1
        ];
      }
      var terrainMeta = terrainData
        ? Object.freeze({
            from: Object.freeze([terrainData.from[0], terrainData.from[1]]),
            to: Object.freeze([
              terrainData.from[0] + terrainData.width - 1,
              terrainData.from[1] + terrainData.depth - 1
            ]),
            step: terrainData.step,
            width: terrainData.width,
            depth: terrainData.depth,
            minY: terrainData.worldMinY === undefined ? null : terrainData.worldMinY,
            maxY: terrainData.worldMaxY === undefined ? null : terrainData.worldMaxY
          })
        : null;
      world = Object.freeze({
        height: heightAt,
        heightAt: heightAt,
        topBlock: topBlockAt,
        topBlockAt: topBlockAt,
        groundY: terrainGroundValue,
        groundAt: terrainGroundValue,
        topY: terrainTopValue,
        surface: terrainSurfaceValue,
        surfaceAt: terrainSurfaceValue,
        waterDepth: terrainWaterValue,
        waterDepthAt: terrainWaterValue,
        biome: terrainBiomeValue,
        terrainLoaded: terrainLoadedValue,
        terrain: terrainMeta,
        loaded: loadedAt,
        loadedAt: loadedAt,
        getBlock: getBlockAt,
        getBlockAt: getBlockAt,
        hasBlock: hasBlockAt,
        blocks: listBlocks,
        region: listBlocks,
        eachBlock: eachBlock,
        from: Object.freeze([boundsFrom[0], boundsFrom[2]]),
        to: Object.freeze([boundsTo[0], boundsTo[2]]),
        width: boundsTo[0] - boundsFrom[0] + 1,
        depth: boundsTo[2] - boundsFrom[2] + 1,
        blockFrom: blockFrom ? Object.freeze(blockFrom.slice(0, 3)) : null,
        blockTo: blockTo ? Object.freeze(blockTo.slice(0, 3)) : null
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
        meta: metaData,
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

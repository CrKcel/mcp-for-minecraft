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


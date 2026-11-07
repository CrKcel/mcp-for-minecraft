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


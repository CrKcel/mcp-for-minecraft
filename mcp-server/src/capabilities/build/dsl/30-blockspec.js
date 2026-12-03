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


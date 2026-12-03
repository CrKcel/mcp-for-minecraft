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


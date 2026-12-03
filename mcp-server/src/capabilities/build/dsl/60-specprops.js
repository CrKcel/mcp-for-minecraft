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


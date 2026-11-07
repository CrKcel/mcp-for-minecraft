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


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


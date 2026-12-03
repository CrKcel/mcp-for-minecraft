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


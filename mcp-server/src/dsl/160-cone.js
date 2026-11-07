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


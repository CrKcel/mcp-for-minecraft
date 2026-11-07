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


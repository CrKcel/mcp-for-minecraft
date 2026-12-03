  function rotateDir(name, quarter) {
    var i = DIRS.indexOf(name);
    return i < 0 ? name : DIRS[(i + quarter) % 4];
  }

  function mirrorDir(name, axis) {
    if (axis === 'x') {
      if (name === 'east') return 'west';
      if (name === 'west') return 'east';
    } else if (axis === 'z') {
      if (name === 'north') return 'south';
      if (name === 'south') return 'north';
    }
    return name;
  }

  function swapLR(value) {
    if (value === 'left') return 'right';
    if (value === 'right') return 'left';
    if (value === 'inner_left') return 'inner_right';
    if (value === 'inner_right') return 'inner_left';
    if (value === 'outer_left') return 'outer_right';
    if (value === 'outer_right') return 'outer_left';
    return value;
  }

  function swapTB(value) {
    if (value === 'top') return 'bottom';
    if (value === 'bottom') return 'top';
    if (value === 'up') return 'down';
    if (value === 'down') return 'up';
    if (value === 'upper') return 'lower';
    if (value === 'lower') return 'upper';
    return value;
  }

  function transformState(spec, quarter, mirrorAxis) {
    if (!spec || spec.indexOf('[') < 0) return spec;
    var parts = splitSpec(spec);
    var map = parts.props;
    if (mirrorAxis) {
      var mirrored = Object.create(null);
      for (var k in map) {
        var key = k;
        if (k === 'north' || k === 'east' || k === 'south' || k === 'west') key = mirrorDir(k, mirrorAxis);
        mirrored[key] = map[k];
      }
      map = mirrored;
      if (map.facing) map.facing = mirrorDir(map.facing, mirrorAxis);
      if (mirrorAxis !== 'y') {
        if (map.shape) map.shape = swapLR(map.shape);
        if (map.hinge) map.hinge = swapLR(map.hinge);
        if (map.rotation !== undefined) {
          // 16-step compass rotation: mirror x negates the index, mirror z reflects around 8.
          var mirroredRotation = parseInt(map.rotation, 10);
          if (!isNaN(mirroredRotation)) {
            mirroredRotation = mirrorAxis === 'x' ? -mirroredRotation : 8 - mirroredRotation;
            map.rotation = String(((mirroredRotation % 16) + 16) % 16);
          }
        }
      } else {
        if (map.half) map.half = swapTB(map.half);
        if (map.type) map.type = swapTB(map.type);
        if (map.vertical_direction) map.vertical_direction = swapTB(map.vertical_direction);
      }
    }
    if (quarter) {
      var rotated = Object.create(null);
      for (var k2 in map) {
        var key2 = k2;
        if (k2 === 'north' || k2 === 'east' || k2 === 'south' || k2 === 'west') key2 = rotateDir(k2, quarter);
        rotated[key2] = map[k2];
      }
      map = rotated;
      if (map.facing) map.facing = rotateDir(map.facing, quarter);
      if (quarter % 2 === 1 && map.axis) {
        if (map.axis === 'x') map.axis = 'z';
        else if (map.axis === 'z') map.axis = 'x';
      }
      if (map.rotation !== undefined) {
        var rotation = parseInt(map.rotation, 10);
        if (!isNaN(rotation)) map.rotation = String(((rotation + 4 * quarter) % 16 + 16) % 16);
      }
    }
    var keys = Object.keys(map).sort();
    if (!keys.length) return parts.base;
    var out = [];
    for (var i = 0; i < keys.length; i++) out.push(keys[i] + '=' + map[keys[i]]);
    return parts.base + '[' + out.join(',') + ']';
  }

  function transformPoint(x, y, z, quarter, mirrorAxis) {
    if (mirrorAxis === 'x') x = -x;
    else if (mirrorAxis === 'y') y = -y;
    else if (mirrorAxis === 'z') z = -z;
    for (var i = 0; i < quarter; i++) {
      var nx = -z;
      z = x;
      x = nx;
    }
    return { x: x, y: y, z: z };
  }


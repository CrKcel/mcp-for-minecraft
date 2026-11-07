  function windowComponent(arg) {
    if (!arg || typeof arg !== 'object') {
      throw new Error('window expects { at, facing, width, height, glass, frame }');
    }
    if (arg.at === undefined && arg.from === undefined) throw new Error('window requires at');
    var at = toVec(arg.at !== undefined ? arg.at : arg.from);
    var facing = String(arg.facing || 'south').toLowerCase();
    if (DIRS.indexOf(facing) < 0) throw new Error("window facing must be north, east, south or west");
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'window width'));
    var height = Math.max(1, num(arg.height === undefined ? 1 : arg.height, 'window height'));
    var horizontal = facing === 'north' || facing === 'south';
    var dirX = horizontal ? 1 : 0;
    var dirZ = horizontal ? 0 : 1;
    var glass = arg.glass || 'glass';
    var glassBlock = materialBlock(glass);
    var pane = materialForm(glass, 'pane');
    var glassSpec = pane || glassBlock;

    for (var i = 0; i < width; i++) {
      for (var j = 0; j < height; j++) {
        var cx = at.x + dirX * i;
        var cy = at.y + j;
        var cz = at.z + dirZ * i;
        putInternal(new Vec(cx, cy, cz), 'minecraft:air');
        // Let finalizeConnections derive pane connections from the final layout.
        putInternal(new Vec(cx, cy, cz), glassSpec);
      }
    }

    if (arg.frame) {
      var frame = materialBlock(arg.frame);
      for (var fi = -1; fi <= width; fi++) {
        for (var fj = -1; fj <= height; fj++) {
          var border = fi === -1 || fi === width || fj === -1 || fj === height;
          if (!border) continue;
          putInternal(new Vec(at.x + dirX * fi, at.y + fj, at.z + dirZ * fi), frame);
        }
      }
    }
    return b;
  }

  function stairsRun(arg) {
    if (!arg || typeof arg !== 'object') throw new Error('stairsRun expects { from, to, width, material }');
    var from = toVec(arg.from);
    var to = toVec(arg.to);
    var material = arg.material || arg.block;
    if (!material) throw new Error('stairsRun requires material');
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'stairsRun width'));
    var dx = Math.sign(to.x - from.x);
    var dz = Math.sign(to.z - from.z);
    if (Math.abs(dx) + Math.abs(dz) !== 1) throw new Error('stairsRun supports an axis-aligned x or z run');
    var steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.z - from.z));
    if (steps === 0) return b;
    if (Math.abs(to.y - from.y) > steps) {
      throw new Error('stairsRun rises/falls faster than one block per step; shorten the vertical delta or lengthen the run');
    }
    var descending = to.y < from.y;
    var facing;
    if (dx === 1) facing = descending ? 'west' : 'east';
    else if (dx === -1) facing = descending ? 'east' : 'west';
    else if (dz === 1) facing = descending ? 'north' : 'south';
    else facing = descending ? 'south' : 'north';
    var perpX = dz !== 0 ? 1 : 0;
    var perpZ = dx !== 0 ? 1 : 0;
    for (var i = 0; i <= steps; i++) {
      var x = from.x + (to.x - from.x) * i / steps;
      var y = from.y + (to.y - from.y) * i / steps;
      var z = from.z + (to.z - from.z) * i / steps;
      for (var w = 0; w < width; w++) {
        put(new Vec(x + perpX * w, y, z + perpZ * w), stairSpec(material, facing, arg.half));
      }
    }
    return b;
  }

  function railingComponent(arg) {
    if (!arg || typeof arg !== 'object') throw new Error('railing expects { from, to, material }');
    var from = toVec(arg.from);
    var to = toVec(arg.to);
    var material = arg.material || arg.block;
    if (!material) throw new Error('railing requires material');
    var dx = Math.sign(to.x - from.x);
    var dz = Math.sign(to.z - from.z);
    if (Math.abs(dx) + Math.abs(dz) !== 1) throw new Error('railing supports an axis-aligned x or z run');
    if (to.y !== from.y) throw new Error('railing supports a level run only; split sloped rails into one railing per level');
    var steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.z - from.z));
    var fence = materialForm(material, 'fence');
    var wall = materialForm(material, 'wall');
    var pane = materialForm(material, 'pane');
    var block = fence || wall || pane || materialBlock(material);
    for (var i = 0; i <= steps; i++) {
      put(new Vec(from.x + dx * i, from.y, from.z + dz * i), block);
    }
    return b;
  }

  function columnComponent(arg) {
    if (!arg || typeof arg !== 'object') throw new Error('column expects { base, height, material }');
    var base = toVec(arg.base !== undefined ? arg.base : arg.at);
    var height = Math.max(1, num(arg.height === undefined ? 4 : arg.height, 'column height'));
    var material = arg.material || arg.block;
    if (!material) throw new Error('column requires material');
    var full = materialBlock(material);
    if (String(arg.shape || 'square').toLowerCase() === 'round') {
      var radius = Math.max(1, num(arg.radius === undefined ? 1 : arg.radius, 'column radius'));
      cylinder({ base: base, radius: radius, height: height, block: full });
    } else {
      var size = Math.max(1, num(arg.size === undefined ? 1 : arg.size, 'column size'));
      for (var y = 0; y < height; y++) {
        for (var x = 0; x < size; x++) {
          for (var z = 0; z < size; z++) {
            put(new Vec(base.x + x, base.y + y, base.z + z), full);
          }
        }
      }
    }
    return b;
  }

  function each(from, to, fn) {
    if (typeof fn !== 'function') throw new Error('each expects a callback');
    var r = region(from, to);
    for (var y = r.y1; y <= r.y2; y++) {
      for (var x = r.x1; x <= r.x2; x++) {
        for (var z = r.z1; z <= r.z2; z++) {
          var spec = fn(new Vec(x, y, z), x - r.x1, y - r.y1, z - r.z1);
          if (spec !== undefined && spec !== null && spec !== false) {
            put(new Vec(x, y, z), spec);
          }
        }
      }
    }
    return b;
  }

  function nbtByte(value) {
    return String(Math.round(Number(value))) + 'b';
  }

  function nbtFloat(value) {
    return String(Number(value)) + 'f';
  }

  function normalizeDirection(value, label) {
    var dir = String(value === undefined ? 'south' : value).toLowerCase();
    if (['north', 'east', 'south', 'west', 'up', 'down'].indexOf(dir) < 0) {
      throw new Error((label || 'direction') + ' must be north, east, south, west, up or down');
    }
    return dir;
  }

  function normalizeFacing(value, label) {
    var dir = String(value === undefined ? 'south' : value).toLowerCase();
    if (DIRS.indexOf(dir) < 0) {
      throw new Error((label || 'facing') + ' must be north, east, south or west');
    }
    return dir;
  }

  function directionYaw(direction) {
    if (direction === 'south') return 0;
    if (direction === 'west') return 90;
    if (direction === 'north') return 180;
    if (direction === 'east') return 270;
    return 0;
  }

  function rotationForFacing(facing) {
    if (facing === 'south') return 0;
    if (facing === 'west') return 4;
    if (facing === 'north') return 8;
    return 12;
  }

  function signLines(value) {
    var lines = Array.isArray(value) ? value.slice(0, 4) : String(value === undefined ? '' : value).split('\n').slice(0, 4);
    var out = [];
    for (var i = 0; i < 4; i++) out.push(i < lines.length ? String(lines[i]) : '');
    return out;
  }

  function signTextNbt(lines, color, glowing) {
    var messages = [];
    for (var i = 0; i < lines.length; i++) {
      // ComponentSerialization treats a plain string as a literal text component.
      messages.push(String(lines[i]));
    }
    return {
      messages: messages,
      color: color || 'black',
      has_glowing_text: !!glowing
    };
  }


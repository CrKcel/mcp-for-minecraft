  function dataKey(x, y, z) { return x + ',' + y + ',' + z; }

  function commitData(x, y, z, text) {
    var value = typeof text === 'string' ? text : snbtText(text, 'block NBT');
    if (value.length > MAX_SNBT_LENGTH) {
      throw new Error('block NBT is longer than ' + MAX_SNBT_LENGTH + ' characters (at ' + x + ', ' + y + ', ' + z + ')');
    }
    var key = dataKey(x, y, z);
    if (!dataOps.has(key) && dataOps.size >= MAX_DATA_OPS) {
      throw new Error('decoration data limit exceeded (' + MAX_DATA_OPS + ' block entities)');
    }
    dataOps.set(key, { x: x, y: y, z: z, nbt: value });
  }

  function normalizeEntitySpec(spec) {
    if (!spec || typeof spec !== 'object') throw new Error('entity expects {type, x, y, z, nbt}');
    var type = normalizeId(spec.type, 'entity type');
    var x = num(spec.x, 'x');
    var y = num(spec.y, 'y');
    var z = num(spec.z, 'z');
    var facing = spec.facing === undefined ? undefined : String(spec.facing).toLowerCase();
    if (facing !== undefined && ['north', 'east', 'south', 'west', 'up', 'down'].indexOf(facing) < 0) {
      throw new Error("entity facing must be north, east, south, west, up or down (at " + x + ', ' + y + ', ' + z + ')');
    }
    var yaw = spec.yaw === undefined ? undefined : Number(spec.yaw);
    var pitch = spec.pitch === undefined ? undefined : Number(spec.pitch);
    if (yaw !== undefined && !isFinite(yaw)) throw new Error('entity yaw must be a number (at ' + x + ', ' + y + ', ' + z + ')');
    if (pitch !== undefined && !isFinite(pitch)) throw new Error('entity pitch must be a number (at ' + x + ', ' + y + ', ' + z + ')');
    return {
      type: type,
      x: x,
      y: y,
      z: z,
      facing: facing,
      yaw: yaw,
      pitch: pitch,
      nbt: snbtText(spec.nbt === undefined ? '{}' : spec.nbt, 'entity NBT')
    };
  }

  function commitEntity(spec) {
    var normalized = normalizeEntitySpec(spec);
    var key = normalized.type + '@' + normalized.x + ',' + normalized.y + ',' + normalized.z;
    if (entityKeys[key] !== undefined) {
      entityOps[entityKeys[key]] = normalized;
      return;
    }
    if (entityOps.length >= MAX_ENTITY_OPS) {
      throw new Error('decoration entity limit exceeded (' + MAX_ENTITY_OPS + ' entities)');
    }
    entityKeys[key] = entityOps.length;
    entityOps.push(normalized);
  }

  var DIRS = ['north', 'east', 'south', 'west'];


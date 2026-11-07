  function commit(x, y, z, spec, internal) {
    var key = x + ',' + y + ',' + z;
    if (!ops.has(key) && ops.size >= MAX_OPS) {
      throw new Error('operation limit exceeded (' + MAX_OPS + ' blocks); split the build into smaller jobs');
    }
    if (ops.has(key)) {
      if (internal) internalOverwrites++;
      else duplicateWrites++;
    }
    var block;
    try {
      block = resolveBlock(spec, x, y, z);
    } catch (error) {
      throw new Error(error.message + ' (at ' + x + ', ' + y + ', ' + z + ')');
    }
    ops.set(key, { x: x, y: y, z: z, block: block });
  }

  var capture = null;

  function put(v, spec, internal) {
    if (capture) {
      capture.push({ kind: 'block', x: v.x, y: v.y, z: v.z, spec: spec, internal: !!internal });
      return;
    }
    commit(v.x, v.y, v.z, spec, internal);
  }

  function putInternal(v, spec) {
    put(v, spec, true);
  }

  function putData(v, nbt, internal) {
    var text = typeof nbt === 'string' ? nbt : snbtText(nbt, 'block NBT');
    if (text.length > MAX_SNBT_LENGTH) {
      throw new Error('block NBT is longer than ' + MAX_SNBT_LENGTH + ' characters (at ' + v.x + ', ' + v.y + ', ' + v.z + ')');
    }
    if (capture) {
      capture.push({ kind: 'data', x: v.x, y: v.y, z: v.z, nbt: text, internal: !!internal });
      return;
    }
    commitData(v.x, v.y, v.z, text);
  }

  function putEntity(spec, internal) {
    var normalized = normalizeEntitySpec(spec);
    if (capture) {
      capture.push({
        kind: 'entity',
        x: normalized.x,
        y: normalized.y,
        z: normalized.z,
        entity: normalized,
        internal: !!internal
      });
      return;
    }
    commitEntity(normalized);
  }


  }

  Object.defineProperty(globalThis, 'b', { value: b, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'world', { value: world, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'palette', { value: palette, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'player', { value: player, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'console', { value: consoleObject, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'mat', { value: Object.freeze(mat), writable: false, configurable: false });
  Object.defineProperty(globalThis, 'rng', { value: rng, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'noise2', { value: noise2, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'noise3', { value: noise3, writable: false, configurable: false });
  Object.defineProperty(globalThis, 'fbm2', { value: fbm2, writable: false, configurable: false });
  Object.defineProperty(globalThis, '__mcpExtract', {
    value: function () {
      var list = Array.from(ops.values());
      list.sort(function (a, c) { return a.y - c.y || a.x - c.x || a.z - c.z; });
      var dataList = Array.from(dataOps.values());
      dataList.sort(function (a, c) { return a.y - c.y || a.x - c.x || a.z - c.z; });
      var entityList = entityOps.slice();
      entityList.sort(function (a, c) {
        return a.y - c.y || a.x - c.x || a.z - c.z || String(a.type).localeCompare(String(c.type));
      });
      var bbox = null;
      var minX = Infinity, minY = Infinity, minZ = Infinity;
      var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      function includePoint(x, y, z) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
      for (var bi = 0; bi < list.length; bi++) includePoint(list[bi].x, list[bi].y, list[bi].z);
      for (var di = 0; di < dataList.length; di++) includePoint(dataList[di].x, dataList[di].y, dataList[di].z);
      for (var ei = 0; ei < entityList.length; ei++) includePoint(entityList[ei].x, entityList[ei].y, entityList[ei].z);
      if (minX !== Infinity) {
        bbox = { minX: minX, minY: minY, minZ: minZ, maxX: maxX, maxY: maxY, maxZ: maxZ };
      }
      if (logsTruncated > 0) {
        logs.push('… ' + logsTruncated + ' log line(s) truncated');
      }
      return JSON.stringify({
        ops: list,
        dataOps: dataList,
        entityOps: entityList,
        logs: logs,
        meta: metaData,
        origin: [origin.x, origin.y, origin.z],
        anchorApplied: !!anchorData,
        bbox: bbox,
        playerBlock: [Math.floor(playerData.x), Math.floor(playerData.y), Math.floor(playerData.z)],
        stats: {
          duplicateWrites: duplicateWrites,
          internalOverwrites: internalOverwrites,
          ops: ops.size,
          maxOps: MAX_OPS,
          dataOps: dataOps.size,
          entityOps: entityOps.length
        }
      });
    },
    writable: false,
    configurable: false
  });

  delete globalThis.__palette;
  delete globalThis.__player;
  delete globalThis.__world;
  delete globalThis.__anchor;
  delete globalThis.__maxOps;

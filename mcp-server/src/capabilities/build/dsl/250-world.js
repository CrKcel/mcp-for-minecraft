  var world = null;
  if (worldData && (worldData.heightmap || worldData.blocks || worldData.terrain)) {
    (function () {
      var hm = worldData.heightmap || null;
      var blockSample = worldData.blocks || null;
      var blockMap = null;
      var blockFrom = blockSample ? blockSample.from : null;
      var blockTo = blockSample ? blockSample.to : null;

      function sampleCoords(a, b) {
        if (a && typeof a === 'object') {
          if (Array.isArray(a)) return [Math.floor(Number(a[0])), Math.floor(Number(a[1]))];
          return [Math.floor(Number(a.x)), Math.floor(Number(a.z))];
        }
        return [Math.floor(Number(a)), Math.floor(Number(b))];
      }
      function sampleCoords3(a, b, c) {
        if (a && typeof a === 'object') {
          if (Array.isArray(a)) return [Math.floor(Number(a[0])), Math.floor(Number(a[1])), Math.floor(Number(a[2]))];
          return [Math.floor(Number(a.x)), Math.floor(Number(a.y)), Math.floor(Number(a.z))];
        }
        return [Math.floor(Number(a)), Math.floor(Number(b)), Math.floor(Number(c))];
      }

      var hmX0 = hm ? hm.from[0] : 0;
      var hmZ0 = hm ? hm.from[1] : 0;
      var hmWidth = hm ? hm.width : 0;
      var hmDepth = hm ? hm.depth : 0;
      function heightIndex(x, z) {
        var ix = x - hmX0;
        var iz = z - hmZ0;
        if (!hm || ix < 0 || iz < 0 || ix >= hmWidth || iz >= hmDepth) return -1;
        return iz * hmWidth + ix;
      }
      function heightAt(a, b) {
        var c = sampleCoords(a, b);
        var index = heightIndex(c[0], c[1]);
        if (index >= 0) {
          return hm.ys[index] === undefined ? null : hm.ys[index];
        }
        return terrainTopValue(c[0], c[1]);
      }
      function topBlockAt(a, b) {
        if (!hm || !hm.blocks) return null;
        var c = sampleCoords(a, b);
        var index = heightIndex(c[0], c[1]);
        if (index < 0) return null;
        return hm.blocks[index] === undefined ? null : hm.blocks[index];
      }

      function ensureBlockMap() {
        if (blockMap) return blockMap;
        blockMap = Object.create(null);
        if (!blockSample) return blockMap;
        for (var i = 0; i < blockSample.cells.length; i++) {
          var cell = blockSample.cells[i];
          blockMap[cell[0] + ',' + cell[1] + ',' + cell[2]] = blockSample.blockTable[cell[3]];
        }
        return blockMap;
      }
      function inBlockSample(x, y, z) {
        if (!blockFrom) return false;
        return x >= blockFrom[0] && x <= blockTo[0]
          && y >= blockFrom[1] && y <= blockTo[1]
          && z >= blockFrom[2] && z <= blockTo[2];
      }
      function getBlockAt(a, b, c) {
        var p = sampleCoords3(a, b, c);
        if (!blockFrom) return null;
        if (!inBlockSample(p[0], p[1], p[2])) return null;
        var value = ensureBlockMap()[p[0] + ',' + p[1] + ',' + p[2]];
        return value === undefined ? null : value;
      }
      function hasBlockAt(a, b, c) {
        return getBlockAt(a, b, c) !== null;
      }
      function clipRegion(r) {
        if (!blockFrom) return null;
        var clipped = {
          x1: Math.max(r.x1, blockFrom[0]),
          y1: Math.max(r.y1, blockFrom[1]),
          z1: Math.max(r.z1, blockFrom[2]),
          x2: Math.min(r.x2, blockTo[0]),
          y2: Math.min(r.y2, blockTo[1]),
          z2: Math.min(r.z2, blockTo[2])
        };
        if (clipped.x1 > clipped.x2 || clipped.y1 > clipped.y2 || clipped.z1 > clipped.z2) return null;
        return clipped;
      }
      function listBlocks(from, to) {
        var r = clipRegion(region(from, to));
        var out = [];
        if (!r) return out;
        for (var y = r.y1; y <= r.y2; y++) {
          for (var x = r.x1; x <= r.x2; x++) {
            for (var z = r.z1; z <= r.z2; z++) {
              var block = getBlockAt(x, y, z);
              if (block !== null) out.push({ x: x, y: y, z: z, block: block });
            }
          }
        }
        return out;
      }
      function eachBlock(from, to, fn) {
        if (typeof fn !== 'function') throw new Error('world.eachBlock expects a callback');
        var r = clipRegion(region(from, to));
        if (!r) return 0;
        var count = 0;
        for (var y = r.y1; y <= r.y2; y++) {
          for (var x = r.x1; x <= r.x2; x++) {
            for (var z = r.z1; z <= r.z2; z++) {
              var block = getBlockAt(x, y, z);
              if (block === null) continue;
              count++;
              if (fn({ x: x, y: y, z: z }, block) === false) return count;
            }
          }
        }
        return count;
      }
      function loadedAt(a, b) {
        var c = sampleCoords(a, b);
        if (heightIndex(c[0], c[1]) >= 0) {
          return heightAt(a, b) !== null;
        }
        if (terrainIndexAt(c[0], c[1], true) >= 0) {
          return terrainLoadedValue(c[0], c[1]);
        }
        if (blockFrom) {
          return c[0] >= blockFrom[0] && c[0] <= blockTo[0]
            && c[1] >= blockFrom[2] && c[1] <= blockTo[2];
        }
        return false;
      }

      var boundsFrom = blockFrom || (hm ? [hmX0, 0, hmZ0] : [0, 0, 0]);
      var boundsTo = blockTo || (hm ? [hmX0 + hmWidth - 1, 0, hmZ0 + hmDepth - 1] : [0, 0, 0]);
      if (!blockFrom && !hm && terrainData) {
        boundsFrom = [terrainData.from[0], 0, terrainData.from[1]];
        boundsTo = [
          terrainData.from[0] + terrainData.width - 1,
          0,
          terrainData.from[1] + terrainData.depth - 1
        ];
      }
      var terrainMeta = terrainData
        ? Object.freeze({
            from: Object.freeze([terrainData.from[0], terrainData.from[1]]),
            to: Object.freeze([
              terrainData.from[0] + terrainData.width - 1,
              terrainData.from[1] + terrainData.depth - 1
            ]),
            step: terrainData.step,
            width: terrainData.width,
            depth: terrainData.depth,
            minY: terrainData.worldMinY === undefined ? null : terrainData.worldMinY,
            maxY: terrainData.worldMaxY === undefined ? null : terrainData.worldMaxY
          })
        : null;
      world = Object.freeze({
        height: heightAt,
        heightAt: heightAt,
        topBlock: topBlockAt,
        topBlockAt: topBlockAt,
        groundY: terrainGroundValue,
        groundAt: terrainGroundValue,
        topY: terrainTopValue,
        surface: terrainSurfaceValue,
        surfaceAt: terrainSurfaceValue,
        waterDepth: terrainWaterValue,
        waterDepthAt: terrainWaterValue,
        biome: terrainBiomeValue,
        terrainLoaded: terrainLoadedValue,
        terrain: terrainMeta,
        loaded: loadedAt,
        loadedAt: loadedAt,
        getBlock: getBlockAt,
        getBlockAt: getBlockAt,
        hasBlock: hasBlockAt,
        blocks: listBlocks,
        region: listBlocks,
        eachBlock: eachBlock,
        from: Object.freeze([boundsFrom[0], boundsFrom[2]]),
        to: Object.freeze([boundsTo[0], boundsTo[2]]),
        width: boundsTo[0] - boundsFrom[0] + 1,
        depth: boundsTo[2] - boundsFrom[2] + 1,
        blockFrom: blockFrom ? Object.freeze(blockFrom.slice(0, 3)) : null,
        blockTo: blockTo ? Object.freeze(blockTo.slice(0, 3)) : null
      });
    })();

  function terrainPair(value, label) {
    if (Array.isArray(value)) {
      return [Math.floor(Number(value[0])), Math.floor(Number(value[1]))];
    }
    if (value && typeof value === 'object' && value.x !== undefined && value.z !== undefined) {
      return [Math.floor(Number(value.x)), Math.floor(Number(value.z))];
    }
    throw new Error((label || 'position') + ' must be [x,z] or {x,z}');
  }

  function terrainIndexAt(x, z, exact) {
    if (!terrainData) return -1;
    var step = terrainData.step || 1;
    var px = Math.floor(Number(x));
    var pz = Math.floor(Number(z));
    var dx = px - terrainData.from[0];
    var dz = pz - terrainData.from[1];
    if (!isFinite(px) || !isFinite(pz) || dx < 0 || dz < 0) return -1;
    if (exact !== false && (dx % step !== 0 || dz % step !== 0)) return -1;
    var ix = Math.floor(dx / step);
    var iz = Math.floor(dz / step);
    if (ix >= terrainData.width || iz >= terrainData.depth) return -1;
    return iz * terrainData.width + ix;
  }

  function terrainValueAt(array, x, z) {
    if (!terrainData || !array) return null;
    var index = terrainIndexAt(x, z, true);
    if (index < 0) return null;
    var value = array[index];
    return value === undefined ? null : value;
  }

  function terrainGroundValue(x, z) {
    return terrainValueAt(terrainData ? terrainData.groundY : null, x, z);
  }
  function terrainTopValue(x, z) {
    return terrainValueAt(terrainData ? terrainData.topY : null, x, z);
  }
  function terrainWaterValue(x, z) {
    return terrainValueAt(terrainData ? terrainData.waterDepth : null, x, z);
  }
  function terrainSurfaceValue(x, z) {
    if (!terrainData) return null;
    var index = terrainValueAt(terrainData.surface, x, z);
    if (index === null || index < 0 || !terrainData.blockTable) return null;
    return terrainData.blockTable[index] || null;
  }
  function terrainBiomeValue(x, z) {
    if (!terrainData || !terrainData.biomeIdx || !terrainData.biomeTable) return null;
    var index = terrainValueAt(terrainData.biomeIdx, x, z);
    if (index === null || index < 0) return null;
    return terrainData.biomeTable[index] || null;
  }
  function terrainLoadedValue(x, z) {
    return terrainGroundValue(x, z) !== null || terrainTopValue(x, z) !== null;
  }

  function terrainBaseOf(value) {
    var text = typeof value === 'string' ? value : (value && value.block ? value.block : '');
    var bracket = text.indexOf('[');
    return bracket >= 0 ? text.slice(0, bracket) : text;
  }

  function terrainSurfaceSpec(text, stats) {
    if (!text) {
      stats.surfaceFallbacks++;
      return 'minecraft:stone';
    }
    try {
      return blockSpec(text);
    } catch (error) {
      stats.surfaceFallbacks++;
      return blockSpec(String(text).split('[')[0]);
    }
  }

  function terrainInt(options, name, fallback, min, max) {
    var raw = options[name] === undefined ? fallback : options[name];
    var value = Number(raw);
    if (!isFinite(value)) throw new Error(name + ' must be a number');
    value = Math.round(value);
    if (value < min) value = min;
    if (value > max) value = max;
    return value;
  }

  function terrainValidateY(value, label) {
    if (terrainData.worldMinY !== undefined && value < terrainData.worldMinY) {
      throw new Error((label || 'terrain Y') + ' ' + value + ' is below the world bottom ' + terrainData.worldMinY);
    }
    if (terrainData.worldMaxY !== undefined && value > terrainData.worldMaxY) {
      throw new Error((label || 'terrain Y') + ' ' + value + ' is above the world top ' + terrainData.worldMaxY);
    }
  }

  function terrainRequireRegion(options) {
    if (!terrainData) {
      throw new Error(
        'b.terrain requires worldSample.terrain; pass terrain:{from:[x,z],to:[x,z]} to run_build_script, ' +
        'or use the terraform tool'
      );
    }
    if ((terrainData.step || 1) !== 1) {
      throw new Error(
        'b.terrain requires a terrain sample with step 1; increase worldSample.terrain.maxSamples or narrow the region'
      );
    }
    if (capture !== null) {
      throw new Error('b.terrain cannot be used inside b.group; call it at top level with world coordinates');
    }
    var opts = options || {};
    var a = terrainPair(opts.from, 'from');
    var c = terrainPair(opts.to, 'to');
    var x1 = Math.min(a[0], c[0]);
    var x2 = Math.max(a[0], c[0]);
    var z1 = Math.min(a[1], c[1]);
    var z2 = Math.max(a[1], c[1]);
    var blend = opts.edgeBlend === undefined ? 0 : Math.floor(Number(opts.edgeBlend));
    if (!isFinite(blend) || blend < 0) throw new Error('edgeBlend must be a number >= 0');
    blend = Math.min(blend, 256);
    var minX = terrainData.from[0];
    var minZ = terrainData.from[1];
    var maxX = terrainData.from[0] + terrainData.width - 1;
    var maxZ = terrainData.from[1] + terrainData.depth - 1;
    if (x1 - blend < minX || x2 + blend > maxX || z1 - blend < minZ || z2 + blend > maxZ) {
      throw new Error(
        'b.terrain region plus edgeBlend (' + blend + ') is outside the terrain sample ' +
        JSON.stringify([minX, minZ]) + '..' + JSON.stringify([maxX, maxZ]) +
        '; expand worldSample.terrain'
      );
    }
    return {
      options: opts,
      x1: x1, z1: z1, x2: x2, z2: z2,
      width: x2 - x1 + 1,
      depth: z2 - z1 + 1,
      blend: blend
    };
  }

  function terrainLayers(options) {
    var layers = options.layers || {};
    var top = layers.top !== undefined ? blockValue(layers.top) : null;
    var filler = layers.filler !== undefined ? blockValue(layers.filler) : null;
    var deep = layers.deep !== undefined ? blockValue(layers.deep) : null;
    return {
      top: top,
      filler: filler,
      deep: deep,
      topDepth: terrainInt(options, 'topDepth', 1, 0, 32),
      fillerDepth: terrainInt(options, 'fillerDepth', 3, 0, 32),
      explicitTop: layers.top !== undefined
    };
  }

  function terrainStats(operation, region, targetY, mode) {
    return {
      operation: operation,
      region: {
        from: [region.x1, region.z1],
        to: [region.x2, region.z2],
        columns: region.width * region.depth
      },
      targetY: targetY,
      mode: mode,
      columns: region.width * region.depth,
      loaded: 0,
      blendColumns: 0,
      modified: 0,
      filled: 0,
      carved: 0,
      painted: 0,
      cleared: 0,
      skipped: { unloaded: 0, water: 0, tolerance: 0, same: 0 },
      unclearedColumns: 0,
      tolerance: 0,
      clearAbove: 0,
      ops: 0,
      estimatedOps: 0,
      surfaceFallbacks: 0,
      warnings: []
    };
  }

  function terrainPickHeight(values, mode) {
    if (!values.length) throw new Error('b.terrain found no loaded ground columns in the region');
    var sorted = values.slice().sort(function (a, c) { return a - c; });
    var total = 0;
    for (var i = 0; i < sorted.length; i++) total += sorted[i];
    var middle = Math.floor(sorted.length / 2);
    var median = sorted.length % 2
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2;
    if (mode === 'mean') return Math.round(total / sorted.length);
    if (mode === 'median') return Math.round(median);
    if (mode === 'min') return sorted[0];
    if (mode === 'max') return sorted[sorted.length - 1];
    throw new Error('b.terrain mode must be mean, median, min or max');
  }

  function terrainTargetGridFlatten(region, options) {
    var mode = 'fixed';
    var targetY;
    if (options.y !== undefined) {
      targetY = Math.round(Number(options.y));
      if (!isFinite(targetY)) throw new Error('b.terrain.flatten y must be a number');
    } else {
      mode = String(options.mode || 'median').toLowerCase();
      var values = [];
      var skipWater = options.skipWater !== false;
      for (var z = region.z1; z <= region.z2; z++) {
        for (var x = region.x1; x <= region.x2; x++) {
          var ground = terrainGroundValue(x, z);
          if (ground === null) continue;
          if (skipWater && terrainWaterValue(x, z) > 0) continue;
          values.push(ground);
        }
      }
      targetY = terrainPickHeight(values, mode);
    }
    terrainValidateY(targetY, 'b.terrain target Y');
    var grid = {
      x1: region.x1 - region.blend,
      z1: region.z1 - region.blend,
      width: region.width + region.blend * 2,
      depth: region.depth + region.blend * 2
    };
    grid.targets = new Array(grid.width * grid.depth);
    for (var iz = 0; iz < grid.depth; iz++) {
      for (var ix = 0; ix < grid.width; ix++) {
        var px = grid.x1 + ix;
        var pz = grid.z1 + iz;
        var height = terrainGroundValue(px, pz);
        if (height === null) {
          grid.targets[iz * grid.width + ix] = null;
          continue;
        }
        var inside = px >= region.x1 && px <= region.x2 && pz >= region.z1 && pz <= region.z2;
        if (inside || region.blend === 0) {
          grid.targets[iz * grid.width + ix] = targetY;
        } else {
          var dx = px < region.x1 ? region.x1 - px : (px > region.x2 ? px - region.x2 : 0);
          var dz = pz < region.z1 ? region.z1 - pz : (pz > region.z2 ? pz - region.z2 : 0);
          var distance = Math.max(dx, dz);
          var weight = smooth(Math.min(1, distance / (region.blend + 1)));
          grid.targets[iz * grid.width + ix] = Math.round(targetY + (height - targetY) * weight);
        }
      }
    }
    grid.targetY = targetY;
    grid.mode = mode;
    return grid;
  }

  function terrainTargetGridSmooth(region, options) {
    var blend = region.blend;
    var grid = {
      x1: region.x1 - blend,
      z1: region.z1 - blend,
      width: region.width + blend * 2,
      depth: region.depth + blend * 2
    };
    var current = new Array(grid.width * grid.depth);
    var loaded = 0;
    for (var iz = 0; iz < grid.depth; iz++) {
      for (var ix = 0; ix < grid.width; ix++) {
        var height = terrainGroundValue(grid.x1 + ix, grid.z1 + iz);
        current[iz * grid.width + ix] = height;
        if (height !== null) loaded++;
      }
    }
    if (!loaded) throw new Error('b.terrain found no loaded ground columns in the region');
    var iterations = terrainInt(options, 'iterations', 1, 1, 8);
    var strength = Number(options.strength === undefined ? 0.5 : options.strength);
    if (!isFinite(strength)) throw new Error('strength must be a number');
    strength = Math.max(0, Math.min(1, strength));
    for (var pass = 0; pass < iterations; pass++) {
      var next = current.slice();
      for (var gz = 0; gz < grid.depth; gz++) {
        for (var gx = 0; gx < grid.width; gx++) {
          var index = gz * grid.width + gx;
          if (current[index] === null) continue;
          var sum = 0;
          var count = 0;
          for (var dz = -1; dz <= 1; dz++) {
            for (var dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dz === 0) continue;
              var nx = gx + dx;
              var nz = gz + dz;
              if (nx < 0 || nz < 0 || nx >= grid.width || nz >= grid.depth) continue;
              var neighbor = current[nz * grid.width + nx];
              if (neighbor === null) continue;
              sum += neighbor;
              count++;
            }
          }
          if (count > 0) {
            next[index] = Math.round(current[index] + (sum / count - current[index]) * strength);
          }
        }
      }
      current = next;
    }
    grid.targets = new Array(grid.width * grid.depth);
    var totalDelta = 0;
    var maxDelta = 0;
    var samples = 0;
    for (var tz = 0; tz < grid.depth; tz++) {
      for (var tx = 0; tx < grid.width; tx++) {
        var targetIndex = tz * grid.width + tx;
        var smoothed = current[targetIndex];
        if (smoothed === null) {
          grid.targets[targetIndex] = null;
          continue;
        }
        var px = grid.x1 + tx;
        var pz = grid.z1 + tz;
        var inside = px >= region.x1 && px <= region.x2 && pz >= region.z1 && pz <= region.z2;
        var target = smoothed;
        if (!inside && blend > 0) {
          var ddx = px < region.x1 ? region.x1 - px : (px > region.x2 ? px - region.x2 : 0);
          var ddz = pz < region.z1 ? region.z1 - pz : (pz > region.z2 ? pz - region.z2 : 0);
          var distance = Math.max(ddx, ddz);
          var weight = smooth(Math.min(1, distance / (blend + 1)));
          var natural = terrainGroundValue(px, pz);
          // Unloaded column: keep the smoothed value instead of blending toward
          // null (which would coerce to 0 and drag targets toward bedrock).
          if (natural === null) {
            target = smoothed;
          } else {
            target = Math.round(smoothed + (natural - smoothed) * weight);
          }
        }
        grid.targets[targetIndex] = target;
        if (inside) {
          var ground = terrainGroundValue(px, pz);
          if (ground !== null) {
            var delta = Math.abs(target - ground);
            totalDelta += delta;
            maxDelta = Math.max(maxDelta, delta);
            samples++;
          }
        }
      }
    }
    grid.targetY = null;
    grid.mode = 'smooth';
    grid.iterations = iterations;
    grid.strength = strength;
    grid.maxDelta = maxDelta;
    grid.meanAbsDelta = samples ? Math.round((totalDelta / samples) * 100) / 100 : 0;
    return grid;
  }

  function terrainApply(region, grid, options, layers, stats, dry) {
    var minY = terrainData.worldMinY;
    var maxY = terrainData.worldMaxY;
    var skipWater = options.skipWater !== false;
    for (var iz = 0; iz < grid.depth; iz++) {
      for (var ix = 0; ix < grid.width; ix++) {
        var x = grid.x1 + ix;
        var z = grid.z1 + iz;
        var index = terrainIndexAt(x, z, true);
        if (index < 0) {
          stats.skipped.unloaded++;
          continue;
        }
        var ground = terrainData.groundY[index];
        var target = grid.targets[iz * grid.width + ix];
        if (ground === null || ground === undefined || target === null || target === undefined) {
          stats.skipped.unloaded++;
          continue;
        }
        var top = terrainData.topY[index];
        var water = terrainData.waterDepth[index];
        if (water === null || water === undefined) water = 0;
        var inside = x >= region.x1 && x <= region.x2 && z >= region.z1 && z <= region.z2;
        if (inside) stats.loaded++;
        else stats.blendColumns++;
        if (water > 0 && (skipWater || target <= ground + water)) {
          stats.skipped.water++;
          continue;
        }
        if (minY !== undefined && target < minY) {
          throw new Error('b.terrain target Y ' + target + ' is below the world bottom ' + minY + ' at ' + x + ',' + z);
        }
        if (maxY !== undefined && target > maxY) {
          throw new Error('b.terrain target Y ' + target + ' is above the world top ' + maxY + ' at ' + x + ',' + z);
        }

        var surfaceState = terrainData.surface[index];
        var surfaceText = surfaceState === null || surfaceState === undefined
          ? null
          : terrainData.blockTable[surfaceState];
        var surfaceSpec = terrainSurfaceSpec(surfaceText, stats);
        var topSpec = layers.top || surfaceSpec;
        var fillerSpec = layers.filler || topSpec;
        var deepSpec = layers.deep || fillerSpec;

        var delta = target - ground;
        var tolerance = stats.tolerance;
        var withinTolerance = Math.abs(delta) <= tolerance;
        var reference = Math.max(ground, target);
        var clearFrom = reference + 1;
        var clearTo = top === null || top === undefined
          ? reference
          : Math.min(top, reference + stats.clearAbove);
        var clearAboveCount = Math.max(0, clearTo - clearFrom + 1);
        var fillCount = Math.max(0, target - ground);
        var carveCount = Math.max(0, ground - target);
        var topWrite = layers.explicitTop && target <= ground ? 1 : 0;
        if (withinTolerance) {
          fillCount = 0;
          carveCount = 0;
          if (target !== ground) topWrite = 0;
          if (fillCount + carveCount + clearAboveCount + topWrite === 0) {
            stats.skipped.tolerance++;
            continue;
          }
        }

        var opsForColumn = fillCount + carveCount + clearAboveCount + topWrite;
        stats.estimatedOps += opsForColumn;
        if (dry) continue;

        if (fillCount > 0) {
          for (var y = ground + 1; y <= target; y++) {
            var depthFromTop = target - y;
            var spec = depthFromTop < layers.topDepth
              ? topSpec
              : (depthFromTop < layers.topDepth + layers.fillerDepth ? fillerSpec : deepSpec);
            put(new Vec(x, y, z), spec);
          }
        }
        if (carveCount > 0) {
          for (var carveY = target + 1; carveY <= ground; carveY++) {
            put(new Vec(x, carveY, z), 'minecraft:air');
          }
        }
        if (clearAboveCount > 0) {
          for (var clearY = clearFrom; clearY <= clearTo; clearY++) {
            put(new Vec(x, clearY, z), 'minecraft:air');
          }
        }
        if (topWrite > 0) {
          put(new Vec(x, target, z), topSpec);
        }
        if (top !== null && top !== undefined && top > reference + stats.clearAbove) {
          stats.unclearedColumns++;
        }
        stats.modified++;
        stats.filled += fillCount;
        stats.carved += carveCount;
        stats.cleared += clearAboveCount;
        stats.painted += topWrite;
      }
    }
  }

  function terrainRun(operation, region, grid, options, layers) {
    var stats = terrainStats(operation, region, grid.targetY, grid.mode);
    stats.tolerance = grid.tolerance;
    stats.clearAbove = grid.clearAbove;

    var estimate = terrainStats(operation, region, grid.targetY, grid.mode);
    estimate.tolerance = grid.tolerance;
    estimate.clearAbove = grid.clearAbove;
    terrainApply(region, grid, options, layers, estimate, true);
    if (estimate.estimatedOps > MAX_OPS - ops.size) {
      throw new Error(
        'b.terrain would write about ' + estimate.estimatedOps + ' blocks, but only ' +
        (MAX_OPS - ops.size) + ' operation slots remain (' + MAX_OPS + ' total). ' +
        'Shrink the region, reduce clearAbove, or raise maxOps.'
      );
    }

    var startOps = ops.size;
    terrainApply(region, grid, options, layers, stats, false);
    stats.ops = ops.size - startOps;
    if (stats.unclearedColumns > 0) {
      stats.warnings.push(
        stats.unclearedColumns + ' column(s) still have vegetation above targetY + clearAbove; ' +
        'increase clearAbove or clear them manually'
      );
    }
    if (stats.surfaceFallbacks > 0) {
      stats.warnings.push(
        stats.surfaceFallbacks + ' sampled surface state(s) could not be reused exactly and fell back to the base block id'
      );
    }
    return stats;
  }

  function terrainFlatten(options) {
    var region = terrainRequireRegion(options);
    var layers = terrainLayers(region.options);
    var grid = terrainTargetGridFlatten(region, region.options);
    grid.tolerance = terrainInt(region.options, 'tolerance', 0, 0, 256);
    grid.clearAbove = terrainInt(region.options, 'clearAbove', 0, 0, 256);
    return terrainRun('flatten', region, grid, region.options, layers);
  }

  function terrainSmooth(options) {
    var region = terrainRequireRegion(options);
    var layers = terrainLayers(region.options);
    var grid = terrainTargetGridSmooth(region, region.options);
    grid.tolerance = terrainInt(region.options, 'tolerance', 1, 0, 256);
    grid.clearAbove = terrainInt(region.options, 'clearAbove', 0, 0, 256);
    var stats = terrainRun('smooth', region, grid, region.options, layers);
    stats.iterations = grid.iterations;
    stats.strength = grid.strength;
    stats.maxDelta = grid.maxDelta;
    stats.meanAbsDelta = grid.meanAbsDelta;
    return stats;
  }

  function terrainPaint(options) {
    var region = terrainRequireRegion(options);
    if (!options || options.material === undefined) {
      throw new Error('b.terrain.paint requires material');
    }
    var material = blockValue(options.material);
    var materialBase = terrainBaseOf(typeof material === 'string' ? material : material.block);
    var depth = terrainInt(region.options, 'depth', 1, 1, 16);
    var skipWater = region.options.skipWater !== false;
    var stats = terrainStats('paint', region, null, 'fixed');
    stats.depth = depth;

    function paintColumn(x, z, write) {
      var index = terrainIndexAt(x, z, true);
      if (index < 0) {
        stats.skipped.unloaded++;
        return 0;
      }
      var ground = terrainData.groundY[index];
      if (ground === null || ground === undefined) {
        stats.skipped.unloaded++;
        return 0;
      }
      var water = terrainData.waterDepth[index];
      if (water === null || water === undefined) water = 0;
      if (water > 0 && skipWater) {
        stats.skipped.water++;
        return 0;
      }
      var surfaceState = terrainData.surface[index];
      var surfaceText = surfaceState === null || surfaceState === undefined
        ? null
        : terrainData.blockTable[surfaceState];
      if (depth === 1 && surfaceText && terrainBaseOf(surfaceText) === materialBase) {
        stats.skipped.same++;
        return 0;
      }
      var actualDepth = depth;
      if (terrainData.worldMinY !== undefined) {
        actualDepth = Math.min(actualDepth, ground - terrainData.worldMinY + 1);
      }
      if (actualDepth <= 0) {
        stats.skipped.unloaded++;
        return 0;
      }
      if (write) {
        for (var y = ground; y > ground - actualDepth; y--) {
          put(new Vec(x, y, z), material);
        }
        stats.painted += actualDepth;
        stats.modified++;
      }
      return actualDepth;
    }

    var estimate = 0;
    for (var z = region.z1; z <= region.z2; z++) {
      for (var x = region.x1; x <= region.x2; x++) {
        var ground = terrainGroundValue(x, z);
        if (ground !== null) stats.loaded++;
        estimate += paintColumn(x, z, false);
      }
    }
    if (estimate > MAX_OPS - ops.size) {
      throw new Error(
        'b.terrain.paint would write about ' + estimate + ' blocks, but only ' +
        (MAX_OPS - ops.size) + ' operation slots remain (' + MAX_OPS + ' total). ' +
        'Shrink the region or reduce depth.'
      );
    }
    var reset = terrainStats('paint', region, null, 'fixed');
    reset.depth = depth;
    reset.loaded = 0;
    stats = reset;
    var startOps = ops.size;
    for (var pz = region.z1; pz <= region.z2; pz++) {
      for (var px = region.x1; px <= region.x2; px++) {
        if (terrainGroundValue(px, pz) !== null) stats.loaded++;
        paintColumn(px, pz, true);
      }
    }
    stats.ops = ops.size - startOps;
    return stats;
  }


  var b = {
    V: function (x, y, z) { return new Vec(x, y, z); },
    at: function (x, y, z) {
      if (x === undefined) return origin.clone();
      return toVec(x, y, z);
    },
    origin: function () { return origin.clone(); },
    set: function (pos, block) {
      put(toVec(pos), blockValue(block));
      return b;
    },
    box: function (a, c, d) {
      var u = unpack(a, c, d);
      return box(u.from, u.to, u.block);
    },
    fill: function (a, c, d) {
      var u = unpack(a, c, d);
      return box(u.from, u.to, u.block);
    },
    hollow: function (a, c, d) {
      var u = unpack(a, c, d);
      return hollow(u.from, u.to, u.block);
    },
    walls: function (a, c, d) {
      var u = unpack(a, c, d);
      return walls(u.from, u.to, u.block);
    },
    line: function (a, c, d) {
      return line(a, c, d);
    },
    sphere: function (a, radius, block, options) {
      return sphere(a, radius, block, options);
    },
    cylinder: function (arg) {
      return cylinder(arg);
    },
    cone: function (arg) {
      return cone(arg);
    },
    mesh: function (root, options) {
      return meshToOps(root, options);
    },
    roof: function (arg) {
      return roof(arg);
    },
    window: function (arg) {
      return windowComponent(arg);
    },
    stairsRun: function (arg) {
      return stairsRun(arg);
    },
    railing: function (arg) {
      return railingComponent(arg);
    },
    column: function (arg) {
      return columnComponent(arg);
    },
    door: function (arg) {
      return doorComponent(arg);
    },
    stair: function (arg) {
      return stairComponent(arg);
    },
    slab: function (arg) {
      return slabComponent(arg);
    },
    trapdoor: function (arg) {
      return trapdoorComponent(arg);
    },
    fenceGate: function (arg) {
      return fenceGateComponent(arg);
    },
    mount: function (options, fn) {
      return mountComponent(options, fn);
    },
    stamp: function (pattern, options) {
      return stampComponent(pattern, options);
    },
    stairPath: function (arg) {
      return stairPathComponent(arg);
    },
    slabRun: function (arg) {
      return slabRunComponent(arg);
    },
    sill: function (arg) {
      return sillComponent(arg);
    },
    trim: function (arg) {
      return trimComponent(arg);
    },
    cornice: function (arg) {
      if (!arg || typeof arg !== 'object') throw new Error('cornice expects a trim object');
      var opts = {};
      for (var key in arg) opts[key] = arg[key];
      opts.style = arg.style || 'cornice';
      return trimComponent(opts);
    },
    shutter: function (arg) {
      return shutterComponent(arg);
    },
    hatch: function (arg) {
      return hatchComponent(arg);
    },
    louver: function (arg) {
      return louverComponent(arg);
    },
    balustrade: function (arg) {
      return balustradeComponent(arg);
    },
    pergola: function (arg) {
      return pergolaComponent(arg);
    },
    trellis: function (arg) {
      return trellisComponent(arg);
    },
    arch: function (arg) {
      return archComponent(arg);
    },
    blockData: function (pos, nbt) {
      return blockDataComponent(pos, nbt);
    },
    entity: function (type, pos, options) {
      return entityComponent(type, pos, options);
    },
    sign: function (pos, lines, options) {
      return signComponent(pos, lines, options);
    },
    banner: function (pos, options) {
      return bannerComponent(pos, options);
    },
    itemFrame: function (pos, options) {
      return itemFrameComponent(pos, options);
    },
    armorStand: function (pos, options) {
      return armorStandComponent(pos, options);
    },
    container: function (pos, options) {
      return containerComponent(pos, options);
    },
    flowerPot: function (pos, plant) {
      return flowerPotComponent(pos, plant);
    },
    dataCount: function () { return dataOps.size; },
    entityCount: function () { return entityOps.length; },
    copyRegion: function (from, to, options) {
      return copyOrMoveRegion(from, to, options, false);
    },
    moveRegion: function (from, to, options) {
      return copyOrMoveRegion(from, to, options, true);
    },
    snapshotRegion: function (from, to, options) {
      return snapshotRegion(from, to, options);
    },
    each: function (from, to, fn) {
      return each(from, to, fn);
    },
    group: function (options, fn) {
      return group(options, fn);
    },
    array: function (options, fn) {
      return group(options, fn);
    },
    replaceRecorded: function (a, c, d, e) {
      replaceRecorded(a, c, d, e);
      return b;
    },
    clear: function (a, c) {
      var u = unpack(a, c);
      return box(u.from, u.to, 'minecraft:air');
    },
    meta: function (value) { return setMeta(value); },
    terrain: Object.freeze({
      flatten: function (options) { return terrainFlatten(options); },
      smooth: function (options) { return terrainSmooth(options); },
      paint: function (options) { return terrainPaint(options); },
      groundAt: function (x, z) { return terrainGroundValue(x, z); },
      surfaceAt: function (x, z) { return terrainSurfaceValue(x, z); },
      waterAt: function (x, z) { return terrainWaterValue(x, z); },
      biomeAt: function (x, z) { return terrainBiomeValue(x, z); },
      loadedAt: function (x, z) { return terrainLoadedValue(x, z); }
    }),
    count: function () { return ops.size; },
    log: function (message) { addLog('info', [message]); }
  };
  Object.freeze(b);


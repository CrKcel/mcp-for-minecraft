  function doorComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('door expects { at, facing?, hinge?, block?, open? }');
    }
    var at = toVec(arg.at);
    var facing = String(arg.facing || 'south').toLowerCase();
    if (DIRS.indexOf(facing) < 0) throw new Error('door facing must be north, east, south or west');
    var hinge = String(arg.hinge || 'left').toLowerCase();
    if (hinge !== 'left' && hinge !== 'right') throw new Error("door hinge must be 'left' or 'right'");
    var block = arg.block || arg.material || 'minecraft:oak_door';
    var base = formOrBlock(block, 'door', 'minecraft:oak_door');
    var open = !!arg.open;
    var common = { facing: facing, hinge: hinge, open: open ? 'true' : 'false' };
    putInternal(at, withProps(base, { facing: common.facing, hinge: common.hinge, open: common.open, half: 'lower' }));
    putInternal(at.above(1), withProps(base, { facing: common.facing, hinge: common.hinge, open: common.open, half: 'upper' }));
    return b;
  }

  var STAIR_SHAPES = ['straight', 'inner_left', 'inner_right', 'outer_left', 'outer_right'];

  function formOrBlock(value, form, fallback) {
    var source = value === undefined || value === null ? fallback : value;
    var formBlock = materialForm(source, form);
    return formBlock || materialBlock(source);
  }

  function stairComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('stair expects { at, facing?, half?, shape?, material }');
    }
    var at = toVec(arg.at);
    var stair = formOrBlock(arg.material !== undefined ? arg.material : arg.block, 'stairs', 'minecraft:oak_planks');
    var props = {};
    if (arg.facing !== undefined) props.facing = normalizeFacing(arg.facing, 'stair facing');
    if (arg.half !== undefined) {
      var half = String(arg.half).toLowerCase();
      if (half !== 'top' && half !== 'bottom') throw new Error("stair half must be 'top' or 'bottom'");
      props.half = half;
    } else if (arg.top !== undefined) {
      props.half = arg.top ? 'top' : 'bottom';
    }
    if (arg.shape !== undefined && String(arg.shape).toLowerCase() !== 'auto') {
      var shape = String(arg.shape).toLowerCase();
      if (STAIR_SHAPES.indexOf(shape) < 0) {
        throw new Error("stair shape must be one of " + STAIR_SHAPES.join(', '));
      }
      props.shape = shape;
    }
    put(at, withProps(stair, props));
    return b;
  }

  function slabComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('slab expects { at, type?, half?, material }');
    }
    var at = toVec(arg.at);
    var slab = formOrBlock(arg.material !== undefined ? arg.material : arg.block, 'slab', 'minecraft:oak_planks');
    var type = arg.type !== undefined ? arg.type : (arg.half !== undefined ? arg.half : 'bottom');
    if (arg.layers === 2 || arg.double) type = 'double';
    type = String(type).toLowerCase();
    if (type !== 'top' && type !== 'bottom' && type !== 'double') {
      throw new Error("slab type must be 'top', 'bottom' or 'double'");
    }
    put(at, withProps(slab, { type: type }));
    return b;
  }

  function trapdoorComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('trapdoor expects { at, on?, facing?, half?, open?, material }');
    }
    var at = toVec(arg.at);
    var trapdoor = formOrBlock(arg.material !== undefined ? arg.material : arg.block, 'trapdoor', 'minecraft:oak_planks');
    var on = arg.on !== undefined ? String(arg.on).toLowerCase() : null;
    if (on !== null && ['north', 'east', 'south', 'west', 'up', 'down'].indexOf(on) < 0) {
      throw new Error("trapdoor on must be north, east, south, west, up or down");
    }
    var facing = arg.facing !== undefined
      ? normalizeFacing(arg.facing, 'trapdoor facing')
      : (on && on !== 'up' && on !== 'down' ? on : 'south');
    var half = arg.half !== undefined ? String(arg.half).toLowerCase() : null;
    if (half !== null && half !== 'top' && half !== 'bottom') {
      throw new Error("trapdoor half must be 'top' or 'bottom'");
    }
    if (half === null) half = on === 'down' ? 'top' : 'bottom';
    put(at, withProps(trapdoor, {
      facing: facing,
      half: half,
      open: !!arg.open ? 'true' : 'false',
      powered: !!arg.powered ? 'true' : 'false',
      waterlogged: !!arg.waterlogged ? 'true' : 'false'
    }));
    return b;
  }

  function fenceGateComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('fenceGate expects { at, facing?, open?, material }');
    }
    var at = toVec(arg.at);
    var gate = formOrBlock(arg.material !== undefined ? arg.material : arg.block, 'fence_gate', 'minecraft:oak_planks');
    var facing = normalizeFacing(arg.facing === undefined ? 'south' : arg.facing, 'fence gate facing');
    var props = {
      facing: facing,
      open: !!arg.open ? 'true' : 'false',
      powered: !!arg.powered ? 'true' : 'false'
    };
    if (arg.inWall !== undefined) props.in_wall = arg.inWall ? 'true' : 'false';
    put(at, withProps(gate, props));
    return b;
  }

  var FACE_QUARTERS = { south: 0, west: 1, north: 2, east: 3 };

  function faceQuarter(value) {
    var face = String(value === undefined ? 'south' : value).toLowerCase();
    if (!(face in FACE_QUARTERS)) {
      throw new Error('face must be north, east, south or west');
    }
    return { face: face, quarter: FACE_QUARTERS[face] };
  }

  function mountComponent(options, fn) {
    if (typeof options === 'function') { fn = options; options = {}; }
    var opts = options || {};
    if (typeof fn !== 'function') throw new Error('mount expects a callback');
    if (opts.at === undefined) throw new Error('mount requires at');
    var f = faceQuarter(opts.face !== undefined ? opts.face : opts.facing);
    var mirrorAxis = opts.mirror ? String(opts.mirror).toLowerCase() : null;
    if (mirrorAxis && mirrorAxis !== 'x' && mirrorAxis !== 'y' && mirrorAxis !== 'z') {
      throw new Error("mount mirror must be 'x', 'y' or 'z'");
    }
    return group({
      at: toVec(opts.at),
      rotate: f.quarter * 90,
      mirror: mirrorAxis
    }, fn);
  }

  function stampComponent(patternOrOptions, maybeOptions) {
    var opts;
    if (typeof patternOrOptions === 'string' || Array.isArray(patternOrOptions)) {
      opts = maybeOptions || {};
      opts.pattern = patternOrOptions;
    } else {
      opts = patternOrOptions || {};
    }
    if (opts.at === undefined) throw new Error('stamp requires at');
    var legend = opts.legend;
    if (!legend || typeof legend !== 'object') throw new Error('stamp requires a legend object');
    var rows;
    if (typeof opts.pattern === 'string') rows = opts.pattern.split(/\r?\n/);
    else if (Array.isArray(opts.pattern)) rows = opts.pattern.slice();
    else throw new Error('stamp pattern must be a string or an array of strings');
    while (rows.length > 0 && rows[rows.length - 1] === '') rows.pop();

    return mountComponent(opts, function () {
      for (var r = 0; r < rows.length; r++) {
        var line = String(rows[r]);
        for (var c = 0; c < line.length; c++) {
          var ch = line.charAt(c);
          if (ch === ' ' || ch === '.') continue;
          var spec;
          if (ch === '_') {
            spec = 'minecraft:air';
          } else {
            spec = legend[ch];
            if (spec === undefined || spec === null) {
              throw new Error("stamp legend has no entry for '" + ch + "' (row " + (r + 1) + ', column ' + (c + 1) + ')');
            }
            if (spec && spec.__material) spec = spec.block;
          }
          put(new Vec(c, rows.length - 1 - r, 0), spec);
        }
      }
    });
  }

  function stairPathComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.from === undefined) {
      throw new Error('stairPath expects { from, to | points, width?, rise?, material }');
    }
    var from = toVec(arg.from);
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'stairPath width'));
    var rise = num(arg.rise === undefined ? 1 : arg.rise, 'stairPath rise');
    var material = arg.material || arg.block;
    if (!material) throw new Error('stairPath requires material');
    var half = arg.half;
    var points = [];
    if (arg.points !== undefined) {
      if (!Array.isArray(arg.points) || arg.points.length === 0) {
        throw new Error('stairPath points must be a non-empty array');
      }
      points.push({ x: from.x, z: from.z });
      for (var i = 0; i < arg.points.length; i++) {
        var point = arg.points[i];
        var px;
        var pz;
        if (Array.isArray(point)) {
          px = num(point[0], 'stairPath point x');
          pz = num(point.length >= 3 ? point[2] : point[1], 'stairPath point z');
        } else if (point && typeof point === 'object') {
          px = num(point.x, 'stairPath point x');
          pz = num(point.z !== undefined ? point.z : point.y, 'stairPath point z');
        } else {
          throw new Error('stairPath points must be [x,z], [x,y,z] or {x,z}');
        }
        points.push({ x: px, z: pz });
      }
    } else if (arg.to !== undefined) {
      var to = toVec(arg.to);
      points.push({ x: from.x, z: from.z });
      points.push({ x: to.x, z: to.z });
    } else {
      throw new Error('stairPath requires to or points');
    }

    var steps = [{ x: from.x, z: from.z, dir: null }];
    for (var p = 1; p < points.length; p++) {
      var prev = points[p - 1];
      var next = points[p];
      var dx = Math.sign(next.x - prev.x);
      var dz = Math.sign(next.z - prev.z);
      if (dx !== 0 && dz !== 0) {
        throw new Error('stairPath segments must be axis-aligned (x or z only)');
      }
      var length = Math.max(Math.abs(next.x - prev.x), Math.abs(next.z - prev.z));
      if (length === 0) continue;
      var dir = dx === 1 ? 'x+' : dx === -1 ? 'x-' : dz === 1 ? 'z+' : 'z-';
      for (var s = 0; s < length; s++) {
        steps.push({ x: prev.x + dx * (s + 1), z: prev.z + dz * (s + 1), dir: dir });
      }
    }
    if (steps.length === 1) return b;

    var firstDir = null;
    for (var si = 1; si < steps.length; si++) {
      if (steps[si].dir) { firstDir = steps[si].dir; break; }
    }
    if (firstDir && !steps[0].dir) steps[0].dir = firstDir;

    var written = Object.create(null);
    for (var k = 0; k < steps.length; k++) {
      var step = steps[k];
      var direction = step.dir;
      if (!direction) continue;
      var descending = rise < 0;
      var facing;
      if (direction === 'x+') facing = descending ? 'west' : 'east';
      else if (direction === 'x-') facing = descending ? 'east' : 'west';
      else if (direction === 'z+') facing = descending ? 'north' : 'south';
      else facing = descending ? 'south' : 'north';
      var perpX = direction === 'z+' || direction === 'z-' ? 1 : 0;
      var perpZ = direction === 'x+' || direction === 'x-' ? 1 : 0;
      var stepY = from.y + rise * k;
      for (var w = 0; w < width; w++) {
        var wx = step.x + perpX * w;
        var wz = step.z + perpZ * w;
        var key = wx + ',' + stepY + ',' + wz;
        if (written[key]) continue;
        written[key] = true;
        put(new Vec(wx, stepY, wz), stairSpec(material, facing, half));
      }
    }
    return b;
  }

  function slabRunComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.from === undefined || arg.to === undefined) {
      throw new Error('slabRun expects { from, to, width?, type?, material }');
    }
    var from = toVec(arg.from);
    var to = toVec(arg.to);
    if (from.y !== to.y) throw new Error('slabRun requires a level run; use b.slab per cell for stepped slabs');
    var dx = Math.sign(to.x - from.x);
    var dz = Math.sign(to.z - from.z);
    if (dx !== 0 && dz !== 0) throw new Error('slabRun supports an axis-aligned x or z run');
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'slabRun width'));
    var type = String(arg.type !== undefined ? arg.type : (arg.half !== undefined ? arg.half : 'bottom')).toLowerCase();
    if (type !== 'top' && type !== 'bottom' && type !== 'double') {
      throw new Error("slabRun type must be 'top', 'bottom' or 'double'");
    }
    var slab = formOrBlock(arg.material !== undefined ? arg.material : arg.block, 'slab', 'minecraft:oak_planks');
    var perpX = dz !== 0 ? 1 : 0;
    var perpZ = dx !== 0 ? 1 : 0;
    var steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.z - from.z));
    for (var i = 0; i <= steps; i++) {
      for (var w = 0; w < width; w++) {
        put(new Vec(
          from.x + dx * i + perpX * w,
          from.y,
          from.z + dz * i + perpZ * w
        ), withProps(slab, { type: type }));
      }
    }
    return b;
  }

  function sillComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('sill expects { at, face, width?, style?, material }');
    }
    var at = toVec(arg.at);
    var f = faceQuarter(arg.face);
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'sill width'));
    var material = arg.material || arg.block || 'minecraft:oak_planks';
    var style = String(arg.style || 'slab').toLowerCase();
    var protrude = !!arg.protrude;
    return mountComponent({ at: at, face: f.face }, function () {
      for (var x = 0; x < width; x++) {
        if (style === 'stairs') {
          put(new Vec(x, 0, 0), withProps(formOrBlock(material, 'stairs', material), {
            facing: 'north', half: 'top'
          }));
        } else if (style === 'slab') {
          put(new Vec(x, 0, 0), withProps(formOrBlock(material, 'slab', material), { type: 'top' }));
          if (protrude) {
            put(new Vec(x, 0, 1), withProps(formOrBlock(material, 'slab', material), { type: 'top' }));
          }
        } else {
          throw new Error("sill style must be 'slab' or 'stairs'");
        }
      }
    });
  }

  function trimComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('trim expects { at, face, length, style?, profile?, material }');
    }
    var at = toVec(arg.at);
    var f = faceQuarter(arg.face);
    var length = Math.max(1, num(arg.length === undefined ? 1 : arg.length, 'trim length'));
    var material = arg.material || arg.block || 'minecraft:oak_planks';
    var style = String(arg.style || 'cornice').toLowerCase();
    var profile = arg.profile;
    if (!profile) {
      if (style === 'simple') {
        profile = [{ y: 0, z: 0, form: 'slab', type: 'top' }];
      } else if (style === 'base') {
        profile = [
          { y: 0, z: 0, form: 'slab', type: 'top' },
          { y: 1, z: 0, form: 'stairs', half: 'top', facing: 'north' }
        ];
      } else if (style === 'cornice') {
        profile = [
          { y: 0, z: 0, form: 'stairs', half: 'top', facing: 'north' },
          { y: 0, z: 1, form: 'slab', type: 'top' }
        ];
      } else {
        throw new Error("trim style must be 'simple', 'base', 'cornice' or provide profile");
      }
    }
    if (!Array.isArray(profile)) throw new Error('trim profile must be an array');
    return mountComponent({ at: at, face: f.face }, function () {
      for (var x = 0; x < length; x++) {
        for (var i = 0; i < profile.length; i++) {
          var row = profile[i];
          if (!row || typeof row !== 'object') throw new Error('trim profile rows must be objects');
          var form = String(row.form || 'block').toLowerCase();
          var spec;
          if (form === 'block') spec = materialBlock(material);
          else if (form === 'stairs') spec = formOrBlock(material, 'stairs', material);
          else if (form === 'slab') spec = formOrBlock(material, 'slab', material);
          else if (form === 'trapdoor') spec = formOrBlock(material, 'trapdoor', material);
          else throw new Error("trim profile form must be 'block', 'stairs', 'slab' or 'trapdoor'");
          var props = row.props && typeof row.props === 'object' ? row.props : {};
          if (form === 'stairs' && props.half === undefined) props.half = row.half || 'top';
          if (form === 'stairs' && props.facing === undefined) props.facing = row.facing || 'north';
          if (form === 'slab' && props.type === undefined) props.type = row.type || 'top';
          if (form === 'trapdoor') {
            if (props.facing === undefined) props.facing = row.facing || 'south';
            if (props.half === undefined) props.half = row.half || 'top';
            if (props.open === undefined) props.open = false;
          }
          put(new Vec(x, num(row.y === undefined ? 0 : row.y, 'trim y'), num(row.z === undefined ? 0 : row.z, 'trim z')), withProps(spec, props));
        }
      }
    });
  }

  function shutterComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('shutter expects { at, face, width?, height?, material }');
    }
    var at = toVec(arg.at);
    var f = faceQuarter(arg.face);
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'shutter width'));
    var height = Math.max(1, num(arg.height === undefined ? 2 : arg.height, 'shutter height'));
    var material = arg.material || arg.block || 'minecraft:oak_trapdoor';
    var open = arg.open === undefined ? true : !!arg.open;
    var alternate = arg.alternate === undefined ? true : !!arg.alternate;
    var trapdoor = formOrBlock(material, 'trapdoor', material);
    return mountComponent({ at: at, face: f.face }, function () {
      for (var x = 0; x < width; x++) {
        for (var y = 0; y < height; y++) {
          var half = alternate && y % 2 === 1 ? 'top' : 'bottom';
          put(new Vec(x, y, 0), withProps(trapdoor, {
            facing: 'south', half: half, open: open ? 'true' : 'false'
          }));
        }
      }
    });
  }

  function hatchComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('hatch expects { at, face?, width?, depth?, material }');
    }
    var at = toVec(arg.at);
    var face = String(arg.face || 'up').toLowerCase();
    if (face !== 'up' && face !== 'down') throw new Error("hatch face must be 'up' or 'down'");
    var width = Math.max(1, num(arg.width === undefined ? 1 : arg.width, 'hatch width'));
    var depth = Math.max(1, num(arg.depth === undefined ? 1 : arg.depth, 'hatch depth'));
    var material = arg.material || arg.block || 'minecraft:oak_trapdoor';
    var trapdoor = formOrBlock(material, 'trapdoor', material);
    var half = face === 'down' ? 'top' : 'bottom';
    for (var x = 0; x < width; x++) {
      for (var z = 0; z < depth; z++) {
        put(new Vec(at.x + x, at.y, at.z + z), withProps(trapdoor, {
          facing: normalizeFacing(arg.facing === undefined ? 'south' : arg.facing, 'hatch facing'),
          half: half,
          open: !!arg.open ? 'true' : 'false'
        }));
      }
    }
    return b;
  }

  function louverComponent(arg) {
    if (!arg || typeof arg !== 'object') throw new Error('louver expects a shutter-style object');
    var opts = {};
    for (var key in arg) opts[key] = arg[key];
    opts.alternate = arg.alternate === undefined ? true : arg.alternate;
    return shutterComponent(opts);
  }

  function balustradeComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.from === undefined || arg.to === undefined) {
      throw new Error('balustrade expects { from, to, material, style?, postEvery?, gateAt? }');
    }
    var from = toVec(arg.from);
    var to = toVec(arg.to);
    if (from.y !== to.y) throw new Error('balustrade requires a level run');
    var dx = Math.sign(to.x - from.x);
    var dz = Math.sign(to.z - from.z);
    if (dx !== 0 && dz !== 0) throw new Error('balustrade supports an axis-aligned x or z run');
    var steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.z - from.z));
    var material = arg.material || arg.block;
    if (!material) throw new Error('balustrade requires material');
    var full = materialBlock(material);
    var style = String(arg.style || 'fence').toLowerCase();
    var block = style === 'wall' ? (materialForm(material, 'wall') || full)
      : style === 'pane' ? (materialForm(material, 'pane') || full)
        : (materialForm(material, 'fence') || materialForm(material, 'wall') || full);
    var postEvery = Math.max(0, num(arg.postEvery === undefined ? 4 : arg.postEvery, 'balustrade postEvery'));
    var postHeight = Math.max(1, num(arg.postHeight === undefined ? 2 : arg.postHeight, 'balustrade postHeight'));
    var cap = arg.cap === undefined ? true : !!arg.cap;
    var slab = materialForm(material, 'slab');
    var gateAt = arg.gateAt === undefined ? null : num(arg.gateAt, 'balustrade gateAt');
    if (gateAt !== null) {
      var gate = materialForm(material, 'fence_gate');
      var gateFacing = dx !== 0 ? 'north' : 'east';
      if (!gate) throw new Error('balustrade gateAt requires a material with a fence gate form');
      b.fenceGate({ at: new Vec(from.x + dx * gateAt, from.y, from.z + dz * gateAt), facing: gateFacing, open: !!arg.gateOpen, material: gate });
    }
    for (var i = 0; i <= steps; i++) {
      var x = from.x + dx * i;
      var z = from.z + dz * i;
      var isPost = postEvery > 0 && (i === 0 || i === steps || i % postEvery === 0);
      if (gateAt !== null && i === gateAt) continue;
      if (isPost) {
        for (var h = 0; h < postHeight; h++) put(new Vec(x, from.y + h, z), full);
        if (cap && slab) put(new Vec(x, from.y + postHeight, z), withProps(slab, { type: 'top' }));
      } else {
        put(new Vec(x, from.y, z), block);
      }
    }
    return b;
  }

  function pergolaComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.from === undefined || arg.to === undefined) {
      throw new Error('pergola expects { from, to, height?, material, postEvery? }');
    }
    var a = toVec(arg.from);
    var c = toVec(arg.to);
    var r = region(a, c);
    var baseY = a.y;
    var height = Math.max(1, num(arg.height === undefined ? 4 : arg.height, 'pergola height'));
    var material = arg.material || arg.block || 'minecraft:oak_planks';
    var full = materialBlock(material);
    var beam = formOrBlock(material, 'slab', material);
    var every = Math.max(1, num(arg.postEvery === undefined ? 4 : arg.postEvery, 'pergola postEvery'));
    var x;
    var z;
    var y;
    var postXs = [];
    var postZs = [];
    for (x = r.x1; x <= r.x2; x += every) postXs.push(x);
    if (postXs[postXs.length - 1] !== r.x2) postXs.push(r.x2);
    for (z = r.z1; z <= r.z2; z += every) postZs.push(z);
    if (postZs[postZs.length - 1] !== r.z2) postZs.push(r.z2);
    for (var xi = 0; xi < postXs.length; xi++) {
      for (var zi = 0; zi < postZs.length; zi++) {
        var px = postXs[xi];
        var pz = postZs[zi];
        var onEdge = px === r.x1 || px === r.x2 || pz === r.z1 || pz === r.z2;
        if (!onEdge) continue;
        for (y = 0; y < height; y++) put(new Vec(px, baseY + y, pz), full);
      }
    }
    for (x = r.x1; x <= r.x2; x++) {
      put(new Vec(x, baseY + height, r.z1), beam);
      put(new Vec(x, baseY + height, r.z2), beam);
    }
    for (z = r.z1; z <= r.z2; z++) {
      put(new Vec(r.x1, baseY + height, z), beam);
      put(new Vec(r.x2, baseY + height, z), beam);
    }
    if (arg.crossBeams !== false) {
      for (var zz = r.z1 + every; zz < r.z2; zz += every) {
        for (x = r.x1 + 1; x < r.x2; x++) put(new Vec(x, baseY + height, zz), beam);
      }
    }
    return b;
  }

  function trellisComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('trellis expects { at, face, width, height, material, spacing? }');
    }
    var at = toVec(arg.at);
    var f = faceQuarter(arg.face);
    var width = Math.max(1, num(arg.width === undefined ? 4 : arg.width, 'trellis width'));
    var height = Math.max(1, num(arg.height === undefined ? 4 : arg.height, 'trellis height'));
    var spacing = Math.max(1, num(arg.spacing === undefined ? 2 : arg.spacing, 'trellis spacing'));
    var material = arg.material || arg.block || 'minecraft:oak_planks';
    var rail = materialForm(material, 'fence') || materialForm(material, 'wall') || materialBlock(material);
    return mountComponent({ at: at, face: f.face }, function () {
      for (var x = 0; x < width; x += spacing) {
        for (var y = 0; y < height; y++) put(new Vec(x, y, 0), rail);
      }
      for (var yy = 0; yy < height; yy += spacing) {
        for (var xx = 0; xx < width; xx++) put(new Vec(xx, yy, 0), rail);
      }
    });
  }

  function archComponent(arg) {
    if (!arg || typeof arg !== 'object' || arg.at === undefined) {
      throw new Error('arch expects { at, face, width, height?, style?, material }');
    }
    var at = toVec(arg.at);
    var f = faceQuarter(arg.face);
    var width = Math.max(3, num(arg.width === undefined ? 5 : arg.width, 'arch width'));
    var spring = Math.max(1, num(arg.height === undefined ? 3 : arg.height, 'arch height'));
    var style = String(arg.style || 'round').toLowerCase();
    if (style !== 'round' && style !== 'flat' && style !== 'segmental') {
      throw new Error("arch style must be 'round', 'flat' or 'segmental'");
    }
    var material = arg.material || arg.block || 'minecraft:stone_bricks';
    var full = materialBlock(material);
    var carve = !!arg.carve;
    var radius = (width - 1) / 2;
    var cx = (width - 1) / 2;
    var topCurve = [];
    var x;
    for (x = 0; x < width; x++) {
      var rise;
      if (style === 'flat') {
        rise = 0;
      } else if (style === 'segmental') {
        var t = width <= 1 ? 0 : (x - cx) / radius;
        rise = Math.round((spring * 0.45) * (1 - t * t));
      } else {
        var inside = radius * radius - (x - cx) * (x - cx);
        rise = Math.round(Math.sqrt(Math.max(0, inside)));
      }
      topCurve.push(rise);
    }
    return mountComponent({ at: at, face: f.face }, function () {
      for (var y = 0; y < spring; y++) {
        put(new Vec(-1, y, 0), full);
        put(new Vec(width, y, 0), full);
      }
      for (x = 0; x < width; x++) {
        var curveY = spring - 1 + topCurve[x];
        put(new Vec(x, curveY, 0), full);
        if (style !== 'flat') {
          put(new Vec(x, curveY + 1, 0), full);
        }
      }
      if (carve) {
        for (x = 0; x < width; x++) {
          for (var clearY = 0; clearY < spring - 1; clearY++) {
            put(new Vec(x, clearY, 0), 'minecraft:air');
          }
          for (var sy = 0; sy < topCurve[x]; sy++) {
            put(new Vec(x, spring - 1 + sy, 0), 'minecraft:air');
          }
        }
      }
    });
  }


  function nearestPaletteBlock(hex) {
    var key = String(hex).toLowerCase();
    if (meshColorCache[key] !== undefined) return meshColorCache[key];
    if (!paletteEntries || !paletteEntries.length) {
      meshColorCache[key] = 'minecraft:stone';
      return meshColorCache[key];
    }
    var target = toLab(parseHex(hex));
    var best = null;
    var bestDistance = Infinity;
    for (var i = 0; i < paletteEntries.length; i++) {
      var entry = paletteEntries[i];
      var lab;
      try {
        lab = toLab(parseHex(entry.hex));
      } catch (e) {
        continue;
      }
      var dl = lab[0] - target[0], da = lab[1] - target[1], db = lab[2] - target[2];
      var distance = dl * dl + da * da + db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = entry.id;
      }
    }
    meshColorCache[key] = best || 'minecraft:stone';
    return meshColorCache[key];
  }

  function pointTriangleDistanceSq(px, py, pz, a, c, d) {
    var abx = c[0] - a[0], aby = c[1] - a[1], abz = c[2] - a[2];
    var acx = d[0] - a[0], acy = d[1] - a[1], acz = d[2] - a[2];
    var apx = px - a[0], apy = py - a[1], apz = pz - a[2];
    var d1 = abx * apx + aby * apy + abz * apz;
    var d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
    var bpx = px - c[0], bpy = py - c[1], bpz = pz - c[2];
    var d3 = abx * bpx + aby * bpy + abz * bpz;
    var d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
    var vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      var v = d1 / (d1 - d3);
      var vx = a[0] + v * abx - px, vy = a[1] + v * aby - py, vz = a[2] + v * abz - pz;
      return vx * vx + vy * vy + vz * vz;
    }
    var cpx = px - d[0], cpy = py - d[1], cpz = pz - d[2];
    var d5 = abx * cpx + aby * cpy + abz * cpz;
    var d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
    var vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      var w = d2 / (d2 - d6);
      var wx = a[0] + w * acx - px, wy = a[1] + w * acy - py, wz = a[2] + w * acz - pz;
      return wx * wx + wy * wy + wz * wz;
    }
    var va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
      var u = (d4 - d3) / ((d4 - d3) + (d5 - d6));
      var ux = c[0] + u * (d[0] - c[0]) - px;
      var uy = c[1] + u * (d[1] - c[1]) - py;
      var uz = c[2] + u * (d[2] - c[2]) - pz;
      return ux * ux + uy * uy + uz * uz;
    }
    var denom = 1 / (va + vb + vc);
    var vv = vb * denom, ww = vc * denom;
    var qx = a[0] + abx * vv + acx * ww - px;
    var qy = a[1] + aby * vv + acy * ww - py;
    var qz = a[2] + abz * vv + acz * ww - pz;
    return qx * qx + qy * qy + qz * qz;
  }

  function resolveMaterialValue(value, mesh) {
    if (!value) return 'minecraft:stone';
    if (value.__material || typeof value === 'string') return value;
    if (value.userData && value.userData.block) return value.userData.block;
    if (value.color && typeof value.color.getHexString === 'function') {
      return nearestPaletteBlock('#' + value.color.getHexString());
    }
    return 'minecraft:stone';
  }

  function meshMaterialList(mesh, options) {
    if (options && options.material) return [options.material];
    if (mesh.userData && mesh.userData.block) return [mesh.userData.block];
    var material = mesh.material;
    if (Array.isArray(material)) {
      var list = [];
      for (var i = 0; i < material.length; i++) list.push(resolveMaterialValue(material[i], mesh));
      return list.length ? list : ['minecraft:stone'];
    }
    return [resolveMaterialValue(material, mesh)];
  }

  function triangleMaterialIndex(mesh, triangle, materialCount) {
    if (materialCount <= 1) return 0;
    var groups = mesh.geometry.groups;
    if (!groups || !groups.length) return 0;
    for (var i = 0; i < groups.length; i++) {
      var start = Math.floor(groups[i].start / 3);
      var end = Math.floor((groups[i].start + groups[i].count) / 3);
      if (triangle >= start && triangle < end) {
        var index = groups[i].materialIndex === undefined ? 0 : groups[i].materialIndex;
        return index >= 0 && index < materialCount ? index : 0;
      }
    }
    return 0;
  }

  function solidInterior(surfaceCells, minX, minY, minZ, maxX, maxY, maxZ, maxGridCells, opts, mesh, materials) {
    var x0 = minX - 1, x1 = maxX + 1;
    var y0 = minY - 1, y1 = maxY + 1;
    var z0 = minZ - 1, z1 = maxZ + 1;
    var gx = x1 - x0 + 1, gy = y1 - y0 + 1, gz = z1 - z0 + 1;
    var gridCells = gx * gy * gz;
    if (!isFinite(gridCells) || gridCells > maxGridCells) {
      throw new Error('mesh solid fill grid is too large (' + gridCells + ' cells); raise maxGridCells or use mode:"shell"');
    }
    var grid = new Uint8Array(gridCells);

    function cellIndex(x, y, z) {
      return ((y - y0) * gz + (z - z0)) * gx + (x - x0);
    }

    for (var i = 0; i < surfaceCells.length; i++) {
      var cell = surfaceCells[i];
      grid[cellIndex(cell.x, cell.y, cell.z)] = 1;
    }

    var queue = new Int32Array(gridCells);
    var head = 0, tail = 0;

    function push(x, y, z) {
      if (x < x0 || x > x1 || y < y0 || y > y1 || z < z0 || z > z1) return;
      var index = cellIndex(x, y, z);
      if (grid[index] === 0) {
        grid[index] = 2;
        queue[tail++] = index;
      }
    }

    for (var fy = y0; fy <= y1; fy++) {
      for (var fz = z0; fz <= z1; fz++) {
        push(x0, fy, fz);
        push(x1, fy, fz);
      }
    }
    for (var fx = x0; fx <= x1; fx++) {
      for (var fz2 = z0; fz2 <= z1; fz2++) {
        push(fx, y0, fz2);
        push(fx, y1, fz2);
      }
    }
    for (var fx2 = x0; fx2 <= x1; fx2++) {
      for (var fy2 = y0; fy2 <= y1; fy2++) {
        push(fx2, fy2, z0);
        push(fx2, fy2, z1);
      }
    }

    while (head < tail) {
      var current = queue[head++];
      var gxi = current % gx;
      var rest = (current - gxi) / gx;
      var gzi = rest % gz;
      var gyi = (rest - gzi) / gz;
      var cx = x0 + gxi, cy = y0 + gyi, cz = z0 + gzi;
      push(cx + 1, cy, cz);
      push(cx - 1, cy, cz);
      push(cx, cy + 1, cz);
      push(cx, cy - 1, cz);
      push(cx, cy, cz + 1);
      push(cx, cy, cz - 1);
    }

    var interiorMaterial = opts.interiorMaterial
      ? resolveMaterialValue(opts.interiorMaterial, mesh)
      : materials[0];
    var interior = [];
    for (var index = 0; index < grid.length; index++) {
      if (grid[index] !== 0) continue;
      var ix = index % gx;
      var irest = (index - ix) / gx;
      var iz = irest % gz;
      var iy = (irest - iz) / gz;
      interior.push({ x: x0 + ix, y: y0 + iy, z: z0 + iz, material: interiorMaterial });
    }
    return interior;
  }

  function meshToOps(root, options) {
    if (typeof THREE === 'undefined') {
      throw new Error("three.js is not available; run 'npm run build:vendor' in mcp-server");
    }
    if (!root) throw new Error('mesh expects a THREE.Object3D');
    var opts = options || {};
    var mode = opts.mode === undefined ? 'shell' : String(opts.mode).toLowerCase();
    if (mode !== 'shell' && mode !== 'solid') throw new Error("mesh mode must be 'shell' or 'solid'");
    var thickness = Number(opts.thickness === undefined ? 0.75 : opts.thickness);
    if (!isFinite(thickness) || thickness <= 0) throw new Error('mesh thickness must be > 0');
    var maxCells = Math.max(1, num(opts.maxCells === undefined ? 400000 : opts.maxCells, 'mesh maxCells'));
    var maxGridCells = Math.max(1, num(opts.maxGridCells === undefined ? 8000000 : opts.maxGridCells, 'mesh maxGridCells'));
    if (root.updateMatrixWorld) root.updateMatrixWorld(true);

    var meshes = [];
    (function collect(node) {
      if (!node || node.visible === false) return;
      if (node.isMesh && node.geometry) meshes.push(node);
      var children = node.children || [];
      for (var i = 0; i < children.length; i++) collect(children[i]);
    })(root);
    if (!meshes.length) return 0;

    var vec = new THREE.Vector3();
    var threshold = thickness * thickness;
    var tri = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    var totalCells = 0;
    var warnedOpen = false;
    var inverseRoot = opts.local ? root.matrixWorld.clone().invert() : null;

    function voxelize(mesh, matrix, materials) {
      var position = mesh.geometry.attributes && mesh.geometry.attributes.position;
      if (!position) return;
      var index = mesh.geometry.index ? mesh.geometry.index.array : null;
      var triangleCount = index ? index.length / 3 : position.count / 3;
      var surface = Object.create(null);
      var surfaceCells = [];
      var minX = Infinity, minY = Infinity, minZ = Infinity;
      var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

      for (var t = 0; t < triangleCount; t++) {
        var material = materials[triangleMaterialIndex(mesh, t, materials.length)];
        var tMinX = Infinity, tMinY = Infinity, tMinZ = Infinity;
        var tMaxX = -Infinity, tMaxY = -Infinity, tMaxZ = -Infinity;
        for (var k = 0; k < 3; k++) {
          var vertex = index ? index[t * 3 + k] : t * 3 + k;
          vec.set(position.getX(vertex), position.getY(vertex), position.getZ(vertex)).applyMatrix4(matrix);
          tri[k][0] = vec.x;
          tri[k][1] = vec.y;
          tri[k][2] = vec.z;
          if (vec.x < tMinX) tMinX = vec.x;
          if (vec.x > tMaxX) tMaxX = vec.x;
          if (vec.y < tMinY) tMinY = vec.y;
          if (vec.y > tMaxY) tMaxY = vec.y;
          if (vec.z < tMinZ) tMinZ = vec.z;
          if (vec.z > tMaxZ) tMaxZ = vec.z;
        }
        var x0 = Math.floor(tMinX - thickness);
        var x1 = Math.ceil(tMaxX + thickness);
        var y0 = Math.floor(tMinY - thickness);
        var y1 = Math.ceil(tMaxY + thickness);
        var z0 = Math.floor(tMinZ - thickness);
        var z1 = Math.ceil(tMaxZ + thickness);
        var triangleCells = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
        if (triangleCells > maxCells) {
          throw new Error('mesh triangle is too large to voxelize; lower the geometry scale or split the mesh');
        }
        for (var x = x0; x <= x1; x++) {
          for (var y = y0; y <= y1; y++) {
            for (var z = z0; z <= z1; z++) {
              if (pointTriangleDistanceSq(x + 0.5, y + 0.5, z + 0.5, tri[0], tri[1], tri[2]) <= threshold) {
                var key = x + ',' + y + ',' + z;
                var existing = surface[key];
                if (existing) {
                  existing.material = material;
                } else {
                  surface[key] = { x: x, y: y, z: z, material: material };
                  surfaceCells.push(surface[key]);
                  if (x < minX) minX = x;
                  if (x > maxX) maxX = x;
                  if (y < minY) minY = y;
                  if (y > maxY) maxY = y;
                  if (z < minZ) minZ = z;
                  if (z > maxZ) maxZ = z;
                }
              }
            }
          }
        }
      }

      var interior = null;
      if (mode === 'solid' && surfaceCells.length > 0) {
        interior = solidInterior(surfaceCells, minX, minY, minZ, maxX, maxY, maxZ, maxGridCells, opts, mesh, materials);
        if (interior.length === 0 && !warnedOpen) {
          addLog('warn', ['mesh solid fill found no interior; the mesh may be open']);
          warnedOpen = true;
        }
      }
      var addCount = surfaceCells.length + (interior ? interior.length : 0);
      if (totalCells + addCount > maxCells) {
        throw new Error('mesh voxelization exceeded maxCells (' + maxCells + '); raise maxCells or reduce detail');
      }
      for (var si = 0; si < surfaceCells.length; si++) {
        var surfaceCell = surfaceCells[si];
        put(new Vec(surfaceCell.x, surfaceCell.y, surfaceCell.z), surfaceCell.material);
      }
      if (interior) {
        for (var ii = 0; ii < interior.length; ii++) {
          var interiorCell = interior[ii];
          put(new Vec(interiorCell.x, interiorCell.y, interiorCell.z), interiorCell.material);
        }
      }
      totalCells += addCount;
    }

    for (var mi = 0; mi < meshes.length; mi++) {
      var mesh = meshes[mi];
      var materials = meshMaterialList(mesh, opts);
      if (!materials.length) materials = ['minecraft:stone'];
      var instanceCount = mesh.isInstancedMesh ? Math.max(0, Math.floor(Number(mesh.count) || 0)) : 1;
      for (var ii = 0; ii < instanceCount; ii++) {
        var matrix;
        if (mesh.isInstancedMesh) {
          matrix = new THREE.Matrix4();
          mesh.getMatrixAt(ii, matrix);
          matrix.premultiply(mesh.matrixWorld);
        } else {
          matrix = mesh.matrixWorld;
        }
        if (inverseRoot) {
          matrix = matrix.clone().premultiply(inverseRoot);
        }
        voxelize(mesh, matrix, materials);
      }
    }
    return totalCells;
  }

  function stairSpec(value, facing, half) {
    var stair = materialForm(value, 'stairs');
    if (!stair) return materialBlock(value);
    return withProps(stair, { facing: facing, half: half || 'bottom' });
  }

  function roof(arg) {
    if (!arg || typeof arg !== 'object') {
      throw new Error('roof expects { base, size:[w,d], height, type, material }');
    }
    var base = toVec(arg.base !== undefined ? arg.base : arg.from);
    var width, depth, to;
    if (arg.size) {
      width = Math.max(1, num(arg.size[0], 'roof width'));
      depth = Math.max(1, num(arg.size[1], 'roof depth'));
    } else if (arg.to !== undefined) {
      to = toVec(arg.to);
      width = Math.abs(to.x - base.x) + 1;
      depth = Math.abs(to.z - base.z) + 1;
      base = new Vec(Math.min(base.x, to.x), base.y, Math.min(base.z, to.z));
    } else {
      throw new Error('roof requires size [width, depth] or from/to');
    }
    var material = arg.material || arg.block;
    if (!material) throw new Error('roof requires material');
    var type = String(arg.type || 'gable').toLowerCase();
    if (['gable', 'hip', 'shed', 'pyramid', 'flat'].indexOf(type) < 0) {
      throw new Error("roof type must be 'gable', 'hip', 'shed', 'pyramid' or 'flat'");
    }
    var overhang = Math.max(0, num(arg.overhang === undefined ? 0 : arg.overhang, 'roof overhang'));
    var x1 = base.x - overhang, z1 = base.z - overhang;
    var x2 = base.x + width - 1 + overhang, z2 = base.z + depth - 1 + overhang;
    var full = materialBlock(material);
    if (type === 'flat') {
      for (var fx = x1; fx <= x2; fx++) {
        for (var fz = z1; fz <= z2; fz++) put(new Vec(fx, base.y, fz), material);
      }
      return b;
    }
    var axis = arg.axis ? String(arg.axis).toLowerCase() : (width >= depth ? 'x' : 'z');
    if (axis !== 'x' && axis !== 'z') throw new Error("roof axis must be 'x' or 'z'");
    var half = arg.half === 'top' ? 'top' : 'bottom';
    var shell = !!arg.shell || arg.filled === false;
    var stair = materialForm(material, 'stairs');
    var rangeX = x2 - x1 + 1;
    var rangeZ = z2 - z1 + 1;
    var maxLayers = type === 'gable'
      ? Math.ceil((axis === 'x' ? rangeZ : rangeX) / 2)
      : type === 'shed' ? (axis === 'x' ? rangeZ : rangeX)
        : type === 'pyramid' ? Math.max(1, Math.min(rangeX, rangeZ))
          : Math.ceil(Math.min(rangeX, rangeZ) / 2);
    var height = Math.max(1, num(arg.height === undefined ? maxLayers : arg.height, 'roof height'));
    if (height > maxLayers) height = maxLayers;
    if (shell && !stair) {
      addLog('warn', ['roof shell requested but material has no stairs form; keeping a filled roof']);
      shell = false;
    }

    for (var h = 0; h < height; h++) {
      var y = base.y + h;
      var r = { x1: x1, x2: x2, z1: z1, z2: z2 };
      if (type === 'gable') {
        if (axis === 'x') { r.z1 += h; r.z2 -= h; }
        else { r.x1 += h; r.x2 -= h; }
      } else if (type === 'hip') {
        r.x1 += h; r.x2 -= h; r.z1 += h; r.z2 -= h;
      } else if (type === 'pyramid') {
        var denominator = Math.max(1, height - 1);
        var insetX = Math.floor((h * (rangeX - 1)) / (2 * denominator));
        var insetZ = Math.floor((h * (rangeZ - 1)) / (2 * denominator));
        r.x1 += insetX; r.x2 -= insetX;
        r.z1 += insetZ; r.z2 -= insetZ;
      } else if (type === 'shed') {
        if (axis === 'x') r.z1 += h;
        else r.x1 += h;
      }
      if (r.x1 > r.x2 || r.z1 > r.z2) break;

      var fillLayer = !shell || h === height - 1;
      if (fillLayer) {
        for (var x = r.x1; x <= r.x2; x++) {
          for (var z = r.z1; z <= r.z2; z++) put(new Vec(x, y, z), material);
        }
      }
      if (type === 'gable' && arg.gableEnds) {
        var endMaterial = arg.gableEnds === true ? material : arg.gableEnds;
        if (axis === 'x') {
          for (var ez = r.z1; ez <= r.z2; ez++) {
            putInternal(new Vec(r.x1, y, ez), endMaterial);
            putInternal(new Vec(r.x2, y, ez), endMaterial);
          }
        } else {
          for (var ex = r.x1; ex <= r.x2; ex++) {
            putInternal(new Vec(ex, y, r.z1), endMaterial);
            putInternal(new Vec(ex, y, r.z2), endMaterial);
          }
        }
      }
      if (!stair) continue;

      if (type === 'gable') {
        if (axis === 'x') {
          if (r.z1 === r.z2) continue;
          for (var gx = r.x1; gx <= r.x2; gx++) {
            putInternal(new Vec(gx, y, r.z1), withProps(stair, { facing: 'south', half: half }));
            putInternal(new Vec(gx, y, r.z2), withProps(stair, { facing: 'north', half: half }));
          }
        } else {
          if (r.x1 === r.x2) continue;
          for (var gz = r.z1; gz <= r.z2; gz++) {
            putInternal(new Vec(r.x1, y, gz), withProps(stair, { facing: 'east', half: half }));
            putInternal(new Vec(r.x2, y, gz), withProps(stair, { facing: 'west', half: half }));
          }
        }
      } else if (type === 'hip' || type === 'pyramid') {
        for (var hx = r.x1; hx <= r.x2; hx++) {
          if (hx !== r.x1 && hx !== r.x2) {
            putInternal(new Vec(hx, y, r.z1), withProps(stair, { facing: 'south', half: half }));
            putInternal(new Vec(hx, y, r.z2), withProps(stair, { facing: 'north', half: half }));
          }
        }
        for (var hz = r.z1 + 1; hz <= r.z2 - 1; hz++) {
          putInternal(new Vec(r.x1, y, hz), withProps(stair, { facing: 'east', half: half }));
          putInternal(new Vec(r.x2, y, hz), withProps(stair, { facing: 'west', half: half }));
        }
        if (shell && !fillLayer && r.x1 < r.x2 && r.z1 < r.z2) {
          // Edge rows exclude corners; close them so hollow roofs have no holes.
          putInternal(new Vec(r.x1, y, r.z1), withProps(stair, { facing: 'south', half: half }));
          putInternal(new Vec(r.x2, y, r.z1), withProps(stair, { facing: 'south', half: half }));
          putInternal(new Vec(r.x1, y, r.z2), withProps(stair, { facing: 'north', half: half }));
          putInternal(new Vec(r.x2, y, r.z2), withProps(stair, { facing: 'north', half: half }));
        }
      } else if (type === 'shed') {
        if (axis === 'x') {
          for (var sx = r.x1; sx <= r.x2; sx++) {
            putInternal(new Vec(sx, y, r.z1), withProps(stair, { facing: 'south', half: half }));
          }
        } else {
          for (var sz = r.z1; sz <= r.z2; sz++) {
            putInternal(new Vec(r.x1, y, sz), withProps(stair, { facing: 'east', half: half }));
          }
        }
      }
    }
    return b;
  }


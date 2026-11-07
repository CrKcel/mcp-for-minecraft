  function signComponent(pos, lines, options) {
    if (lines && typeof lines === 'object' && !Array.isArray(lines)) {
      options = lines;
      lines = options.lines;
    }
    var at = toVec(pos);
    var opts = options || {};
    var kind = String(opts.kind || 'standing').toLowerCase();
    if (['standing', 'wall', 'hanging', 'wall_hanging'].indexOf(kind) < 0) {
      throw new Error("sign kind must be 'standing', 'wall', 'hanging' or 'wall_hanging'");
    }
    var facing = normalizeFacing(opts.facing === undefined ? 'south' : opts.facing, 'sign facing');
    var rotation = opts.rotation === undefined ? rotationForFacing(facing) : num(opts.rotation, 'sign rotation');
    if (rotation < 0 || rotation > 15) throw new Error('sign rotation must be 0..15');
    var block;
    if (kind === 'standing' && opts.block) {
      block = materialBlock(opts.block);
    } else {
      var suffix = kind === 'standing' ? '_sign'
        : kind === 'wall' ? '_wall_sign'
          : kind === 'hanging' ? '_hanging_sign' : '_wall_hanging_sign';
      block = composedId(opts.wood || 'oak', suffix);
    }
    var props = { waterlogged: 'false' };
    if (kind === 'wall' || kind === 'wall_hanging') props.facing = facing;
    else props.rotation = String(rotation);
    if ((kind === 'hanging' || kind === 'wall_hanging') && opts.attached !== undefined) {
      props.attached = opts.attached ? 'true' : 'false';
    }
    put(at, withProps(block, props));
    var front = signLines(opts.lines === undefined ? lines : opts.lines);
    var back = signLines(opts.backLines === undefined ? '' : opts.backLines);
    var color = opts.color || 'black';
    var glowing = !!opts.glowing;
    putData(at, {
      front_text: signTextNbt(front, color, glowing),
      back_text: signTextNbt(back, color, glowing),
      is_waxed: !!opts.waxed
    });
    return b;
  }

  function bannerComponent(pos, options) {
    var at = toVec(pos);
    var opts = options || {};
    var kind = String(opts.kind || 'standing').toLowerCase();
    if (kind !== 'standing' && kind !== 'wall') {
      throw new Error("banner kind must be 'standing' or 'wall'");
    }
    var facing = normalizeFacing(opts.facing === undefined ? 'south' : opts.facing, 'banner facing');
    var rotation = opts.rotation === undefined ? rotationForFacing(facing) : num(opts.rotation, 'banner rotation');
    if (rotation < 0 || rotation > 15) throw new Error('banner rotation must be 0..15');
    var color = String(opts.color || 'white').toLowerCase();
    var block = composedId(color, kind === 'wall' ? '_wall_banner' : '_banner');
    put(at, withProps(block, kind === 'wall' ? { facing: facing } : { rotation: String(rotation) }));
    var patterns = [];
    var list = opts.patterns || [];
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      var pattern = typeof entry === 'string' ? entry : (entry && entry.pattern);
      var patternColor = typeof entry === 'string' ? 'white' : ((entry && entry.color) || 'white');
      if (!pattern) throw new Error('banner pattern requires a pattern id');
      patterns.push({ pattern: normalizePattern(pattern), color: String(patternColor).toLowerCase() });
    }
    var nbt = { patterns: patterns };
    if (opts.name) nbt.CustomName = String(opts.name);
    putData(at, nbt);
    return b;
  }

  function itemFrameComponent(pos, options) {
    var at = toVec(pos);
    var opts = options || {};
    var facing = normalizeDirection(opts.facing === undefined ? 'north' : opts.facing, 'item frame facing');
    var rotation = Math.floor(Number(opts.rotation === undefined ? 0 : opts.rotation));
    if (!isFinite(rotation) || rotation < 0 || rotation > 7) {
      throw new Error('item frame rotation must be 0..7');
    }
    var nbt = {
      ItemRotation: rawSnbt(nbtByte(rotation)),
      Invisible: !!opts.invisible,
      Fixed: !!opts.fixed
    };
    if (opts.item !== undefined && opts.item !== null && opts.item !== '') {
      nbt.Item = rawSnbt(itemSnbt(opts.item, 1, opts.components, 'item frame item'));
    }
    putEntity({
      type: opts.glow ? 'minecraft:glow_item_frame' : 'minecraft:item_frame',
      x: at.x, y: at.y, z: at.z,
      facing: facing,
      yaw: directionYaw(facing),
      pitch: 0,
      nbt: nbt
    });
    return b;
  }

  function equipmentItem(value, label) {
    if (!value) return '{}';
    if (typeof value === 'string') return itemSnbt(value, 1, undefined, label);
    if (typeof value === 'object') {
      var id = value.item || value.id;
      if (!id) throw new Error(label + ' requires an item id');
      return itemSnbt(id, value.count === undefined ? 1 : value.count, value.components, label);
    }
    throw new Error(label + ' must be an item id or {item, count, components}');
  }

  function armorStandComponent(pos, options) {
    var at = toVec(pos);
    var opts = options || {};
    var nbt = {};
    if (opts.invisible !== undefined) nbt.Invisible = !!opts.invisible;
    if (opts.small !== undefined) nbt.Small = !!opts.small;
    if (opts.arms !== undefined) nbt.ShowArms = !!opts.arms;
    if (opts.marker !== undefined) nbt.Marker = !!opts.marker;
    if (opts.noBasePlate !== undefined) nbt.NoBasePlate = !!opts.noBasePlate;
    if (opts.pose) {
      var pose = {};
      var parts = {
        head: 'Head', body: 'Body',
        leftArm: 'LeftArm', rightArm: 'RightArm',
        leftLeg: 'LeftLeg', rightLeg: 'RightLeg'
      };
      for (var key in opts.pose) {
        if (parts[key] === undefined) {
          throw new Error("armor stand pose part must be head, body, leftArm, rightArm, leftLeg or rightLeg");
        }
        var value = opts.pose[key];
        if (!Array.isArray(value) || value.length !== 3) {
          throw new Error('armor stand pose ' + key + ' must be [x, y, z]');
        }
        pose[parts[key]] = [
          rawSnbt(nbtFloat(value[0])),
          rawSnbt(nbtFloat(value[1])),
          rawSnbt(nbtFloat(value[2]))
        ];
      }
      nbt.Pose = pose;
    }
    if (opts.name) {
      nbt.CustomName = String(opts.name);
      nbt.CustomNameVisible = true;
    }
    if (opts.equipment) {
      var eq = opts.equipment;
      nbt.ArmorItems = [
        rawSnbt(equipmentItem(eq.feet, 'armor stand feet')),
        rawSnbt(equipmentItem(eq.legs, 'armor stand legs')),
        rawSnbt(equipmentItem(eq.chest, 'armor stand chest')),
        rawSnbt(equipmentItem(eq.head, 'armor stand head'))
      ];
      nbt.HandItems = [
        rawSnbt(equipmentItem(eq.mainhand, 'armor stand mainhand')),
        rawSnbt(equipmentItem(eq.offhand, 'armor stand offhand'))
      ];
    }
    var facing = opts.facing === undefined ? undefined : normalizeDirection(opts.facing, 'armor stand facing');
    var yaw = opts.yaw === undefined ? (facing === undefined ? 0 : directionYaw(facing)) : Number(opts.yaw);
    var pitch = opts.pitch === undefined ? 0 : Number(opts.pitch);
    putEntity({
      type: 'minecraft:armor_stand',
      x: at.x, y: at.y, z: at.z,
      facing: facing,
      yaw: yaw,
      pitch: pitch,
      nbt: nbt
    });
    return b;
  }

  function containerComponent(pos, options) {
    var at = toVec(pos);
    var opts = options || {};
    var block = normalizeId(opts.block || 'minecraft:chest', 'container block');
    var bracket = block.indexOf('[');
    var plain = bracket >= 0 ? block.slice(0, bracket) : block;
    var isChest = plain === 'minecraft:chest' || plain === 'minecraft:trapped_chest';
    var isShulker = plain === 'minecraft:shulker_box' || /_shulker_box$/.test(plain);
    var supported = isChest || plain === 'minecraft:barrel' ||
      isShulker || plain === 'minecraft:chiseled_bookshelf';
    if (!supported) {
      throw new Error('container supports chest, barrel, shulker_box and chiseled_bookshelf blocks');
    }
    var facing = normalizeFacing(opts.facing === undefined ? 'south' : opts.facing, 'container facing');
    var maxSlot = plain === 'minecraft:chiseled_bookshelf' ? 6 : 27;
    var entries = [];
    var used = Object.create(null);
    var list = opts.items || [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var slot = Math.floor(Number(item.slot));
      if (!isFinite(slot) || slot < 0 || slot >= maxSlot) {
        throw new Error('container slot must be 0..' + (maxSlot - 1));
      }
      var id = item.item || item.id;
      if (!id) throw new Error('container item requires an item id');
      var text = itemSnbt(id, item.count, item.components, 'container item');
      var inner = text.slice(1, text.length - 1);
      entries.push(rawSnbt('{Slot:' + nbtByte(slot) + ',' + inner + '}'));
      used[slot] = true;
    }
    var props = { facing: facing };
    if (isChest) props.type = 'single';
    if (plain === 'minecraft:chiseled_bookshelf') {
      for (var s = 0; s < 6; s++) props['slot_' + s + '_occupied'] = used[s] ? 'true' : 'false';
    }
    put(at, withProps(plain, props));
    var nbt = { Items: entries };
    if (opts.name) nbt.CustomName = String(opts.name);
    putData(at, nbt);
    return b;
  }

  function flowerPotComponent(pos, plant) {
    var at = toVec(pos);
    var id = normalizeId(plant, 'flower pot plant');
    var bracket = id.indexOf('[');
    var plain = bracket >= 0 ? id.slice(0, bracket) : id;
    var colon = plain.indexOf(':');
    var ns = colon >= 0 ? plain.slice(0, colon) : 'minecraft';
    var name = colon >= 0 ? plain.slice(colon + 1) : plain;
    if (name.indexOf('potted_') !== 0) name = 'potted_' + name;
    put(at, ns + ':' + name);
    return b;
  }

  function blockDataComponent(pos, nbt) {
    putData(toVec(pos), nbt);
    return b;
  }

  function entityComponent(type, pos, options) {
    var at = toVec(pos);
    var opts = options || {};
    putEntity({
      type: type,
      x: at.x, y: at.y, z: at.z,
      facing: opts.facing,
      yaw: opts.yaw,
      pitch: opts.pitch,
      nbt: opts.nbt
    });
    return b;
  }


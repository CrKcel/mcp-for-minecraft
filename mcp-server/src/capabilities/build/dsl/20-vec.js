  function Vec(x, y, z) {
    this.x = num(x, 'x');
    this.y = num(y, 'y');
    this.z = num(z, 'z');
  }
  Vec.prototype.add = function (a, b, c) {
    if (a instanceof Vec) return new Vec(this.x + a.x, this.y + a.y, this.z + a.z);
    if (Array.isArray(a)) return new Vec(this.x + num(a[0]), this.y + num(a[1]), this.z + num(a[2]));
    if (a && typeof a === 'object') return new Vec(this.x + num(a.x), this.y + num(a.y), this.z + num(a.z));
    return new Vec(this.x + num(a), this.y + num(b), this.z + num(c));
  };
  Vec.prototype.offset = Vec.prototype.add;
  Vec.prototype.clone = function () { return new Vec(this.x, this.y, this.z); };
  Vec.prototype.above = function (n) { return new Vec(this.x, this.y + (n === undefined ? 1 : num(n)), this.z); };
  Vec.prototype.below = function (n) { return new Vec(this.x, this.y - (n === undefined ? 1 : num(n)), this.z); };
  Vec.prototype.north = function (n) { return new Vec(this.x, this.y, this.z - (n === undefined ? 1 : num(n))); };
  Vec.prototype.south = function (n) { return new Vec(this.x, this.y, this.z + (n === undefined ? 1 : num(n))); };
  Vec.prototype.east = function (n) { return new Vec(this.x + (n === undefined ? 1 : num(n)), this.y, this.z); };
  Vec.prototype.west = function (n) { return new Vec(this.x - (n === undefined ? 1 : num(n)), this.y, this.z); };
  Vec.prototype.toString = function () { return this.x + ', ' + this.y + ', ' + this.z; };

  function toVec(a, b, c) {
    if (a instanceof Vec) return a;
    if (Array.isArray(a)) return new Vec(a[0], a[1], a[2]);
    if (a && typeof a === 'object') return new Vec(a.x, a.y, a.z);
    return new Vec(a, b, c);
  }

  var origin = anchorData
    ? new Vec(anchorData[0], anchorData[1], anchorData[2])
    : new Vec(Math.floor(playerData.x), Math.floor(playerData.y), Math.floor(playerData.z));

  var known = Object.create(null);
  var propSchemas = Object.create(null);
  for (var ki = 0; ki < allBlockIds.length; ki++) known[allBlockIds[ki]] = true;
  for (var kj = 0; kj < paletteEntries.length; kj++) {
    known[paletteEntries[kj].id] = true;
    if (paletteEntries[kj].props) propSchemas[paletteEntries[kj].id] = paletteEntries[kj].props;
  }
  known['minecraft:air'] = true;


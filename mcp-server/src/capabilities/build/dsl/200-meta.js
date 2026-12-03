  function unpack(arg, b, c) {
    if (arg && typeof arg === 'object' && arg.from !== undefined) {
      return { from: arg.from, to: arg.to, block: arg.block };
    }
    return { from: arg, to: b, block: c };
  }

  var terrainData = worldData && worldData.terrain ? worldData.terrain : null;

  function setMeta(value) {
    if (value === undefined) {
      metaData = undefined;
      return b;
    }
    var text;
    try {
      text = JSON.stringify(value);
    } catch (error) {
      throw new Error('b.meta value must be JSON-serializable');
    }
    if (text === undefined) throw new Error('b.meta value must be JSON-serializable');
    if (text.length > MAX_META_LENGTH) throw new Error('b.meta value is larger than 64 KB');
    metaData = JSON.parse(text);
    return b;
  }


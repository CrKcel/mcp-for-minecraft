  var MAX_OPS = globalThis.__maxOps;
  var paletteEntries = globalThis.__palette.blocks;
  var allBlockIds = globalThis.__palette.allBlocks || [];
  var playerData = globalThis.__player;
  var anchorData = globalThis.__anchor;
  var worldData = globalThis.__world || null;
  var MAX_LOG_ENTRIES = 200;
  var MAX_LOG_LENGTH = 4000;
  var MAX_DATA_OPS = 2000;
  var MAX_ENTITY_OPS = 512;
  var MAX_SNBT_LENGTH = 8192;
  var logs = [];
  var logsTruncated = 0;
  var ops = new Map();
  var dataOps = new Map();
  var entityOps = [];
  var entityKeys = Object.create(null);
  var duplicateWrites = 0;
  var internalOverwrites = 0;
  var metaData;
  var MAX_META_LENGTH = 65536;

  function formatLogArg(value) {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return value.message;
    if (typeof value === 'undefined') return 'undefined';
    if (typeof value === 'function') return '[function]';
    try {
      var json = JSON.stringify(value);
      return json === undefined ? String(value) : json;
    } catch (e) {
      return String(value);
    }
  }

  function addLog(level, args) {
    if (logs.length >= MAX_LOG_ENTRIES - 1) {
      logsTruncated++;
      return;
    }
    var line = Array.prototype.slice.call(args).map(formatLogArg).join(' ');
    if (level === 'warn') line = 'warn: ' + line;
    else if (level === 'error') line = 'error: ' + line;
    if (line.length > MAX_LOG_LENGTH) {
      line = line.slice(0, MAX_LOG_LENGTH) + '… [truncated]';
    }
    logs.push(line);
  }

  function num(value, label) {
    var v = Number(value);
    if (!isFinite(v)) throw new Error('invalid ' + (label || 'number') + ': ' + value);
    return Math.round(v);
  }


  var consoleObject = {
    log: function () { addLog('info', arguments); },
    info: function () { addLog('info', arguments); },
    warn: function () { addLog('warn', arguments); },
    error: function () { addLog('error', arguments); }
  };

  var player = Object.freeze({
    x: playerData.x,
    y: playerData.y,
    z: playerData.z,
    eyeY: playerData.eyeY,
    yaw: playerData.yaw,
    pitch: playerData.pitch,
    dimension: playerData.dimension,
    creative: playerData.creative,
    opLevel: playerData.opLevel,
    strategy: playerData.strategy,
    reach: playerData.reach,
    block: Object.freeze({
      x: Math.floor(playerData.x),
      y: Math.floor(playerData.y),
      z: Math.floor(playerData.z)
    })
  });


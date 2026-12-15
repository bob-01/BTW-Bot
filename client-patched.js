var net = require('net')
  , EventEmitter = require('events').EventEmitter
  , util = require('util')
  , protocol = require('./protocol')
  , dns = require('dns')
  , createPacketBuffer = protocol.createPacketBuffer
  , parsePacket = protocol.parsePacket
  , debug = protocol.debug;

module.exports = Client;

// BTW PATCH: robust resync. Модовые пакеты (0x8d/0x8e/0xaa и др.) не имеют
// описания в старом protocol.js. Раньше перебор находил случайный байт 0xff
// внутри их бинарника, «кикал» бота мусорным reason и навсегда терял синхрон.
// Теперь кандидат принимается только если за ним идут ещё валидные пакеты.
var MAX_INCOMING_BUFFER = 256 * 1024;
var MAX_SANE_SIZE = 256 * 1024;

// Если поток расходится несколько раз подряд, дешевле переподключиться,
// чем пытаться спасти его и получить фальшивые 0x01/0x09 + OOM.
var resyncWindowStart = Date.now();
var resyncCount = 0;
var clientConnectedAt = Date.now();

function plausible(id, size) {
  if (!size || size < 1) return false;
  if (id === 0x38) return size <= 512 * 1024; // map chunk bulk
  if (id === 0x18 || id === 0x17) return size <= 8 * 1024; // spawn mob/object
  if (id === 0x64 || id === 0x67) return size <= 16 * 1024; // windows
  return size <= MAX_SANE_SIZE;
}

function sane(packet) {
  if (!packet) return false;
  // Поддельный 0xff внутри бинарника модового пакета давал "кик" с 32К
  // мусорным reason. Настоящий reason короткий и_peчатаемый.
  if (packet.id === 0xff) {
    var reason = String(packet.reason || '');
    if (reason.length > 300) return false;
    for (var i = 0; i < reason.length; ++i) {
      var c = reason.charCodeAt(i);
      if (c < 32 && c !== 9 && c !== 10 && c !== 13) return false;
    }
  }
  if (packet.id === 0x64 || packet.id === 0x65 || packet.id === 0x67) {
    if (packet.slotCount != null && (packet.slotCount < 0 || packet.slotCount > 127)) return false;
  }
  // BTW PATCH: respawn guard (0x09). Мусорный 0x09 из расшатанного потока
  // (dimension=0x7d8850c7, worldHeight=30611, levelType длиной 30164) проходил
  // plausible()/sane() и доходил до blocks.js, где очищал columns = {} — бот
  // слеп и «под ногами #?». Настоящий respawn короткий и имеет нормальные
  // dimension/worldHeight/levelType.
  if (packet.id === 0x09) {
    if (packet.dimension !== -1 && packet.dimension !== 0 && packet.dimension !== 1) return false;
    if (packet.worldHeight !== 256 && packet.worldHeight !== 128) return false;
    if (typeof packet.levelType !== 'string' || packet.levelType.length < 1 || packet.levelType.length > 20) return false;
  }
  // BTW PATCH: Update Health (0x08). После рассинхрона/respawn приходят
  // мусорные значения (например HP 1.6e-42 и невозможная еда) — их нельзя
  // пускать в state. Диапазоны: health 0..20, food 0..60, saturation finite.
  // Минимум: 0 (мёртв) валиден, но положительный денормал < 1e-6 (1.6e-42) —
  // это мусор парсера, а не реальное HP.
  if (packet.id === 0x08) {
    var health = packet.health == null ? NaN : Number(packet.health);
    var food = packet.food == null ? NaN : Number(packet.food);
    var saturation = packet.foodSaturation == null ? NaN : Number(packet.foodSaturation);
    if (!isFinite(health) || health < 0 || health > 20 || (health > 0 && health < 1e-6)) return false;
    if (!isFinite(food) || food < 0 || food > 60) return false;
    if (!isFinite(saturation)) return false;
  }
  if (packet.id === 0x0b || packet.id === 0x0d) {
    var coords = [packet.x, packet.y, packet.z, packet.stance];
    for (var j = 0; j < coords.length; ++j) {
      if (coords[j] != null && (!isFinite(coords[j]) || Math.abs(coords[j]) > 3e7)) return false;
    }
  }
  return true;
}

// BTW PATCH: цепочка из нескольких пакетов подряд. Случайные байты внутри
// неизвестного модового пакета почти никогда не образуют 6 валидных пакетов
// подряд, поэтому такая проверка не даёт «найти» фальшивые 0x01/0x09/0xff.
// BTW иногда присылает 0x18 с одним лишним байтом в заголовке. Пробуем
// альтернативный разбор только когда ванильный не сработал.
function parseSpawnMobAlt(buffer) {
  const fields = protocol.get(0x18, false);
  if (!fields || !fields[1]) return null;
  const old = fields[1].type;
  fields[1].type = 'short';
  try { return parsePacket(buffer, false); } finally { fields[1].type = old; }
}

function chainValid(buffer, pos, isServer, count) {
  for (var n = 0; n < count; ++n) {
    if (pos >= buffer.length) return false;
    var id = buffer.readUInt8(pos);
    if (!protocol.get(id, isServer)) return false;
    var next = parsePacket(buffer.slice(pos), isServer);
    if (!next || next.error || !plausible(next.results.id, next.size) || !sane(next.results)) return false;
    pos += next.size;
  }
  return true;
}

function findResync(buffer, isServer) {
  var limit = Math.min(buffer.length, 1024 * 1024);
  for (var probe = 1; probe < limit; ++probe) {
    var id = buffer.readUInt8(probe);
    if (!protocol.get(id, isServer)) continue;
    var first = parsePacket(buffer.slice(probe), isServer);
    if (!first || first.error || !plausible(first.results.id, first.size) || !sane(first.results)) continue;
    if (!chainValid(buffer, probe + first.size, isServer, 6)) continue;
    return probe;
  }
  return -1;
}

function Client(isServer) {
  EventEmitter.call(this);

  this.isServer = !!isServer;
  this.socket = null;
  this.encryptionEnabled = false;
  this.cipher = null;
  this.decipher = null;
}
util.inherits(Client, EventEmitter);

Client.prototype.setSocket = function(socket) {
  var self = this;
  self.socket = socket;
  var incomingBuffer = new Buffer(0);
  var recent = [];
  var rawRecent = Buffer.alloc(0);
  var loginSeen = false;
  self.socket.on('data', function(data) {
    if (self.encryptionEnabled) data = new Buffer(self.decipher.update(data), 'binary');
    incomingBuffer = Buffer.concat([incomingBuffer, data]);
    if (incomingBuffer.length > MAX_INCOMING_BUFFER) {
      // Не рвём соединение (это вызывает бесконечный реконнект) — просто
      // сбрасываем мусорный буфер и продолжаем с того, что придёт дальше.
      incomingBuffer = Buffer.alloc(0);
      resyncCount = 0;
    }

    var parsed, packet;
    while (true) {
      parsed = parsePacket(incomingBuffer, self.isServer);
      if (!parsed) break;
      if (!self.isServer && parsed.results && parsed.results.id === 0x18 &&
          (parsed.error || !plausible(parsed.results.id, parsed.size))) {
        const alt = parseSpawnMobAlt(incomingBuffer);
        if (alt && !alt.error && plausible(alt.results.id, alt.size)) parsed = alt;
      }

      var bad = !!parsed.error || !plausible(parsed.results && parsed.results.id, parsed.size);
      // Пакет 0x01 (Login) приходит только один раз в начале. Повторный 0x01
      // внутри игрового потока — это мусор из бинарника модового пакета.
      if (!bad && parsed.results && parsed.results.id === 0x01) {
        if (loginSeen) bad = true;
        else loginSeen = true;
      }
      // LAN-сервер присылает 0xFF с MOTD (список серверов): там есть \0,
      // поэтому sane() его отвергает. Пакет тем не менее физически корректен —
      // просто выбрасываем его по длине, не сбрасывая синхронизацию.
      var dropOnly = false;
      if (!bad && !sane(parsed.results)) {
        // Packet framing is valid, only the payload is insane: dropping it is
        // strictly better than byte-shift resync (0xff MOTD, garbage 0x08).
        if (parsed.results && (parsed.results.id === 0xff || parsed.results.id === 0x08)) dropOnly = true;
        else bad = true;
      }
      if (bad) {
        if (process.env.BOT_DIAG) {
          try {
            require('fs').appendFileSync('resync.log', Date.now()
              + ' err=' + (parsed.error ? parsed.error.message : 'implausible size')
              + ' first=' + incomingBuffer.slice(0, 64).toString('hex')
              + ' prev=' + rawRecent.slice(-96).toString('hex')
              + ' recent=' + recent.map(function(p) {
                return p.id.toString(16) + '/' + p.size;
              }).join(',') + '\n');
          } catch (_) {}
        }
        if (Date.now() - resyncWindowStart > 60000) {
          resyncWindowStart = Date.now();
          resyncCount = 0;
        }
        resyncCount++;
        // Раньше здесь была принудительная перезагрузка сокета после нескольких
        // расхождений. На этом сервере она приводила к бесконечному циклу
        // «переподключение → умер → переподключение», поэтому убрана.
        // Мусорный 0x09 разбирается полностью и имеет правильную длину:
        // пропускаем его целиком. Покадровый перебор внутри 60 КБ давал
        // фальшивые 0x00/0x01 и разрезал следующий 0x38 (zlib "unexpected end").
        var at = (!parsed.error && parsed.results && parsed.results.id === 0x09)
          ? parsed.size
          : findResync(incomingBuffer, self.isServer);
        incomingBuffer = at >= 0 ? incomingBuffer.slice(at) : incomingBuffer.slice(1);
        continue;
      }

      packet = parsed.results;
      rawRecent = Buffer.concat([rawRecent, incomingBuffer.slice(0, parsed.size)]);
      if (rawRecent.length > 128) rawRecent = rawRecent.slice(-128);
      recent.push({ id: packet.id, size: parsed.size });
      if (recent.length > 16) recent.shift();
      if (process.env.BOT_DIAG_PACKET) {
        try {
          require('fs').appendFileSync('packets.log', Date.now() + ' '
            + packet.id.toString(16) + ' ' + parsed.size + '\n');
          if (parsed.size > 10000) {
            require('fs').appendFileSync('bigpackets.log', Date.now() + ' '
              + packet.id.toString(16) + ' ' + parsed.size + ' '
              + incomingBuffer.slice(0, 160).toString('hex') + '\n');
          }
        } catch (_) {}
      }

      if (packet.id === 0x44 && process.env.BOT_DIAG) {
        try {
          require('fs').appendFileSync('packets-44.log', Date.now() + ' '
            + parsed.size + ' ' + incomingBuffer.slice(0, Math.min(parsed.size, 2048)).toString('hex') + '\n');
        } catch (_) {}
      }
      incomingBuffer = incomingBuffer.slice(parsed.size);
      if (dropOnly) continue;
      self.emit(packet.id, packet);
      self.emit('packet', packet);
    }
  });

  self.socket.on('connect', function() {
    clientConnectedAt = Date.now();
    resyncWindowStart = clientConnectedAt;
    resyncCount = 0;
    self.emit('connect');
  });

  self.socket.on('error', onError);
  self.socket.on('close', endSocket);
  self.socket.on('end', endSocket);
  self.socket.on('timeout', endSocket);

  function onError(err) {
    self.emit('error', err);
    endSocket();
  }

  var ended = false;
  function endSocket() {
    if (ended) return;
    ended = true;
    self.socket.removeListener('close', endSocket);
    self.socket.removeListener('end', endSocket);
    self.socket.removeListener('timeout', endSocket);
    self.emit('end', self._endReason);
  }
};

Client.prototype.connect = function(port, host) {
  var self = this;
  if (port == 25565) {
    dns.resolveSrv("_minecraft._tcp." + host, function(err, addresses) {
      if (addresses) {
        self.setSocket(net.connect(addresses[0].port, addresses[0].name));
      } else {
        self.setSocket(net.connect(port, host));
      }
    });
  } else {
    self.setSocket(net.connect(port, host));
  }
};

Client.prototype.end = function(reason) {
  this._endReason = reason;
  this.socket.end();
};

Client.prototype.write = function(packetId, params) {
  var buffer = createPacketBuffer(packetId, params, this.isServer);
  debug("writing packetId " + packetId + " (0x" + packetId.toString(16) + ")");
  debug(params);
  var out = this.encryptionEnabled ? new Buffer(this.cipher.update(buffer), 'binary') : buffer;
  this.socket.write(out);
};

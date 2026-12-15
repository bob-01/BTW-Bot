'use strict';

/*
 * Патч для minecraft-protocol 0.11.6.
 *
 * BTW CE 3.1.1 ставит Legacy Fabric, который шлёт кастомные пакеты:
 *   0xA8 — список модов/каналов (MODLIST);
 *   0xA9 — геймрулы ("commandBlockOutput" = "true" и т.п.).
 * Старый парсер не знает эти id, падает с "Unrecognized packetId" и рвёт
 * соединение — бот попадает в бесконечный реконнект.
 *
 * Патч добавляет описания этих пакетов в таблицу protocol.js. Идемпотентен,
 * вызывается автоматически через postinstall.
 */

const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, 'node_modules', 'minecraft-protocol', 'lib', 'protocol.js');
const clientFile = path.join(__dirname, 'node_modules', 'minecraft-protocol', 'lib', 'client.js');
const chatFile = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'chat.js');
const windowsFile = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'windows.js');
const blocksFile = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'blocks.js');
const itemFile = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'item.js');
const entitiesFile = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'entities.js');
const inventoryFile = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'inventory.js');

if (!fs.existsSync(file)) {
  console.error('Не найден node_modules/minecraft-protocol — сначала npm install');
  process.exit(1);
}

let source = fs.readFileSync(file, 'utf8');
let applied = 0;

if (source.indexOf('  0xa8: [') === -1) {
  // --- 1. Читатель кастомного списка модов -------------------------------
  const readerSource = [
    'function readForgeModList (buffer, offset) {',
    '  var start = offset;',
    '  function need (n) { return offset + n <= buffer.length; }',
    '  function readString16 () {',
    '    if (! need(2)) return null;',
    '    var length = buffer.readInt16BE(offset);',
    '    offset += 2;',
    '    if (length < 0 || ! need(length * 2)) return null;',
    '    var value = \'\';',
    '    for (var i = 0; i < length; ++i) {',
    '      value += String.fromCharCode(buffer.readUInt16BE(offset));',
    '      offset += 2;',
    '    }',
    '    return value;',
    '  }',
    '  if (! need(9)) return null;',
    '  offset += 8; // два int-поля',
    '  var count = buffer.readUInt8(offset);',
    '  offset += 1;',
    '  var mods = [];',
    '  for (var i = 0; i < count; ++i) {',
    '    var name = readString16();',
    '    if (name === null) return null;',
    '    if (! need(1)) return null;',
    '    offset += 1; // тип мода после имени',
    '    mods.push(name);',
    '  }',
    '  var channel = readString16();',
    '  if (channel === null) return null;',
    '  if (! need(3)) return null;',
    '  offset += 3;',
    '  return { value: { mods: mods, channel: channel }, size: offset - start };',
    '}',
    '',
  ].join('\n');

  const typesAnchor = 'var types = {\n';
  if (source.indexOf(typesAnchor) === -1) {
    console.error('Не найдена таблица типов в protocol.js');
    process.exit(1);
  }
  source = source.replace(typesAnchor, readerSource + typesAnchor);

  source = source.replace(
    "  'byteArray16': [readByteArray16, writeByteArray16, sizeOfByteArray16],\n",
    "  'byteArray16': [readByteArray16, writeByteArray16, sizeOfByteArray16],\n" +
    "  'forgeModList': [readForgeModList, null, null],\n",
  );

  // --- 3. Тип метаданных 7 (модовый, 1 байт) ---------------------------
  source = source.replace(
    "  5: 'slot',\n  6: 'intVector'\n};",
    "  5: 'slot',\n  6: 'intVector',\n  7: 'byte'\n};",
  );

  // --- 4. Описания пакетов ------------------------------------------------
  const packetAnchor = '  0xcd: [\n    { name: "payload", type: "byte" }\n  ],\n';
  if (source.indexOf(packetAnchor) === -1) {
    console.error('Не найдена точка патча в protocol.js (другая версия?)');
    process.exit(1);
  }

  const addition = [
    '  0xa8: [',
    '     { name: "forgeModList", type: "forgeModList" }',
    '   ],',
    '  0xa9: [',
    '     { name: "channel", type: "byteArray16" },',
    '     { name: "data", type: "byteArray16" }',
    '   ],',
    '',
  ].join('\n');

  source = source.replace(packetAnchor, packetAnchor + addition);
  fs.writeFileSync(file, source);
  applied++;
}

// --- 4a. Защита от отрицательных размеров полей -------------------------
// Модовые пакеты могут давать отрицательную длину; без guards парсер падает
// с ERR_OUT_OF_RANGE внутри readEntityMetadata.
source = fs.readFileSync(file, 'utf8');
source = source.replace(
  '  function readPacketField(fieldInfo) {',
  '  function readPacketField(fieldInfo) {',
);
source = source.replace(
  '    var readResults = read(buffer, size);',
  '    var readResults;\n    try { readResults = read(buffer, size); } catch (err) { return { error: err }; }',
);
source = source.replace(
  '    if (readResults.error) return { error: readResults.error };\n\n    return readResults;\n  }',
  "    if (readResults.error) return { error: readResults.error };\n" +
  "    if (readResults.size < 0) return { error: new Error('negative field size: ' + fieldInfo.type) };\n\n" +
  '    return readResults;\n  }',
);
source = source.replace(
  'function readEntityMetadata(buffer, offset) {\n  var cursor = offset;',
  "function readEntityMetadata(buffer, offset) {\n" +
  "  if (offset < 0 || offset > buffer.length) return { value: [], size: 0 };\n" +
  '  var cursor = offset;',
);
source = source.replace(
  '    if (cursor + 1 > buffer.length) return null;\n    item = buffer.readUInt8(cursor);',
  '    if (cursor < 0 || cursor + 1 > buffer.length) return { value: metadata, size: Math.max(0, cursor - offset) };\n    item = buffer.readUInt8(cursor);',
);
fs.writeFileSync(file, source);

// --- 5. client.js: не рвать соединение на незнакомых (модовых) пакетах ---
// Ищем следующий байт, с которого начинается валидный пакет, и выбрасываем
// всё до него. Так кастомные пакеты BTW/Legacy Fabric не ломают поток.
if (fs.existsSync(clientFile)) {
  let client = fs.readFileSync(clientFile, 'utf8');
  const oldError = [
    '      if (parsed.error) {',
    '          this.emit(\'error\', parsed.error);',
    '          this.end("ProtocolError");',
    '          return;',
    '      }',
  ].join('\n');
  const newError = [
    '      if (parsed.error) {',
    '          // Modded packet: drop bytes until the next parseable packet.',
    '          var skipped = false;',
    '          for (var probe = 1; probe < incomingBuffer.length; ++probe) {',
    '            var candidate = parsePacket(incomingBuffer.slice(probe), self.isServer);',
    '            if (candidate && !candidate.error && candidate.size > 0) {',
    '              incomingBuffer = incomingBuffer.slice(probe);',
    '              skipped = true;',
    '              break;',
    '            }',
    '          }',
    '          if (! skipped) incomingBuffer = new Buffer(0);',
    '          continue;',
    '      }',
  ].join('\n');
  if (client.indexOf(oldError) !== -1) {
    fs.writeFileSync(clientFile, client.replace(oldError, newError));
    applied++;
  }
}

// --- 4e. Защита confirmTransaction от модовых packet-ов -----------------
if (fs.existsSync(inventoryFile)) {
  let inv = fs.readFileSync(inventoryFile, 'utf8');
  const oldConfirm = [
    '    var click = windowClickQueue.shift();',
    '    assert.ok(click.id <= actionId);',
  ].join('\n');
  const newConfirm = [
    '    var click = windowClickQueue.shift();',
    '    if (! click) return;',
    '    if (click.id > actionId) { windowClickQueue.unshift(click); return; }',
    '    assert.ok(click.id <= actionId);',
  ].join('\n');
  if (inv.indexOf(oldConfirm) !== -1) {
    fs.writeFileSync(inventoryFile, inv.replace(oldConfirm, newConfirm));
    applied++;
  }
}

// --- 4d. Защита entity effects от модовых пакетов -----------------------
if (fs.existsSync(entitiesFile)) {
  let e = fs.readFileSync(entitiesFile, 'utf8');
  const oldEffect = [
    '    var entity = fetchEntity(packet.entityId);',
    '    var effect = entity.effects[packet.effectId];',
    '    delete entity.effects[effect.id];',
  ].join('\n');
  const newEffect = [
    '    var entity = fetchEntity(packet.entityId);',
    '    if (! entity || ! entity.effects) return;',
    '    var effect = entity.effects[packet.effectId];',
    '    if (! effect) return;',
    '    delete entity.effects[effect.id];',
  ].join('\n');
  if (e.indexOf(oldEffect) !== -1) {
    fs.writeFileSync(entitiesFile, e.replace(oldEffect, newEffect));
    applied++;
  }
}

// --- 4c. Модовые предметы с неизвестным id ------------------------------
// Старый mineflayer ассертит на любой предмет, которого нет в его enum.
if (fs.existsSync(itemFile)) {
  let it = fs.readFileSync(itemFile, 'utf8');
  const oldItem = "  var itemEnum = items[type] || blocks[type];\n  assert.ok(itemEnum);";
  const newItem = "  var itemEnum = items[type] || blocks[type] || { name: 'modded_' + type, displayName: 'Modded item ' + type, stackSize: 64 };";
  if (it.indexOf(oldItem) !== -1 && it.indexOf('modded_') === -1) {
    fs.writeFileSync(itemFile, it.replace(oldItem, newItem));
    applied++;
  }
}

// --- 4b. Расширенные ID блоков Forge (>255) -----------------------------
// BTW CE использует старшие 4 бита ID блока из add-массива чанка. Старый
// mineflayer их игнорирует и падает при block type = 1043.
if (fs.existsSync(blocksFile)) {
  let b = fs.readFileSync(blocksFile, 'utf8');
  const oldBite = '    var blockType = bite(column.blockType);';
  const newBite = '    var blockType = bite(column.blockType) | (nib(column.add) << 8);';
  if (b.indexOf(oldBite) !== -1 && b.indexOf(newBite) === -1) {
    b = b.replace(oldBite, newBite);
  }
  const oldWrite = [
    '    blockTypeBuffer.writeUInt8(type, loc.blockIndex);',
    '    var metadataBuffer = column.metadata[loc.chunkYIndex];',
  ].join('\n');
  const newWrite = [
    '    blockTypeBuffer.writeUInt8(type & 0xff, loc.blockIndex);',
    '    var addBuffer = column.add[loc.chunkYIndex];',
    '    if (! addBuffer) {',
    '      addBuffer = new Buffer(2048);',
    '      addBuffer.fill(0);',
    '      column.add[loc.chunkYIndex] = addBuffer;',
    '    }',
    '    var addNibble = (loc.blockIndex % 2 === 0) ? ((type >> 8) & 0x0f) : ((type >> 8) & 0x0f) << 4;',
    '    var oldAdd = addBuffer.readUInt8(nibbleIndex);',
    '    var mergedAdd = (loc.blockIndex % 2 === 0) ? (oldAdd & 0x0f) | addNibble : (oldAdd & 0xf0) | addNibble;',
    '    addBuffer.writeUInt8(mergedAdd, nibbleIndex);',
    '    var metadataBuffer = column.metadata[loc.chunkYIndex];',
  ].join('\n');
  if (b.indexOf(oldWrite) !== -1 && b.indexOf('addNibble') === -1) {
    b = b.replace(oldWrite, newWrite);
  }
  // nib() использует nibbleIndex/lowNibble — они должны быть объявлены ДО
  // вызова nib(column.add), иначе старшие 4 бита ID теряются (дверь BTW
  // с ID 1036 читается как песок #12).
  const oldOrder = [
    '    var blockType = bite(column.blockType) | (nib(column.add) << 8);',
    '',
    '    var nibbleIndex = loc.blockIndex >> 1;',
    '    var lowNibble = loc.blockIndex % 2 === 1;',
  ].join('\n');
  const newOrder = [
    '    var nibbleIndex = loc.blockIndex >> 1;',
    '    var lowNibble = loc.blockIndex % 2 === 1;',
    '',
    '    var blockType = bite(column.blockType) | (nib(column.add) << 8);',
  ].join('\n');
  if (b.indexOf(oldOrder) !== -1) {
    b = b.replace(oldOrder, newOrder);
  }
  // BTW/1.6.4 хранит чётный индекс в МЛАДШЕМ полубайте. Без этой правки
  // старшие 4 бита ID не читаются: дверь #1036 выглядит как песок #12,
  // а метаданные/освещение читаются из неверного полубайта.
  if (b.indexOf('var lowNibble = loc.blockIndex % 2 === 1;') !== -1) {
    b = b.replace(/var lowNibble = loc\.blockIndex % 2 === 1;/g,
      'var lowNibble = loc.blockIndex % 2 === 0;');
  }
  fs.writeFileSync(blocksFile, b);
}

// --- 5a. mineflayer: неизвестный тип окна (модовые GUI) ------------------
if (fs.existsSync(windowsFile)) {
  let w = fs.readFileSync(windowsFile, 'utf8');
  const oldCreate = 'function createWindow(id, type, title, slotCount) {\n  return new windows[type](id, title, slotCount);\n}';
  const newCreate = 'function createWindow(id, type, title, slotCount) {\n  var Constructor = windows[type] || ChestWindow;\n  return new Constructor(id, title, slotCount);\n}';
  if (w.indexOf(oldCreate) !== -1) {
    fs.writeFileSync(windowsFile, w.replace(oldCreate, newCreate));
    applied++;
  }
}

// --- 5a. mineflayer: чат модового сервера -------------------------------
if (fs.existsSync(chatFile)) {
  let chat = fs.readFileSync(chatFile, 'utf8');
  const oldHandler = [
    '  bot.client.on(0x03, function(packet) {',
    '    var jsonMsg, username, content;',
    '    jsonMsg = JSON.parse(packet.message);',
    '    bot.emit(\'message\', jsonMsg);',
    '    if (jsonMsg.translate && jsonMsg.translate.match(/^chat\\./)) {',
    '      username = jsonMsg.using[0];',
    '      content = jsonMsg.using[1].replace(incomingFilter, \'\');',
    '      bot.emit(\'chat\', username, content, jsonMsg.translate, jsonMsg);',
    '    }',
    '    if (jsonMsg.translate === "commands.message.display.incoming") {',
    '      username = jsonMsg.using[0];',
    '      content = jsonMsg.using[1].replace(incomingFilter, \'\');',
    '      bot.emit(\'whisper\', username, content, jsonMsg.translate, jsonMsg);',
    '    }',
    '  });',
  ].join('\n');
  const newHandler = [
    '  bot.client.on(0x03, function(packet) {',
    '    var jsonMsg, username, content;',
    '    try { jsonMsg = JSON.parse(packet.message); } catch (err) { return; }',
    '    if (! jsonMsg || typeof jsonMsg !== \'object\') return;',
    '    bot.emit(\'message\', jsonMsg);',
    '    if (jsonMsg.translate && jsonMsg.translate.match(/^chat\\./) && jsonMsg.using && jsonMsg.using.length > 1) {',
    '      username = jsonMsg.using[0];',
    '      content = String(jsonMsg.using[1]).replace(incomingFilter, \'\');',
    '    } else if (jsonMsg.translate === "commands.message.display.incoming" && jsonMsg.using && jsonMsg.using.length > 1) {',
    '      username = jsonMsg.using[0];',
    '      content = String(jsonMsg.using[1]).replace(incomingFilter, \'\');',
    '      bot.emit(\'whisper\', username, content, jsonMsg.translate, jsonMsg);',
    '      return;',
    '    } else if (typeof jsonMsg.text === \'string\') {',
    '      var match = jsonMsg.text.match(/^<([^>]+)>\\s*(.*)$/);',
    '      if (! match) return;',
    '      username = match[1];',
    '      content = match[2].replace(incomingFilter, \'\');',
    '    } else return;',
    '    bot.emit(\'chat\', username, content, jsonMsg.translate, jsonMsg);',
    '  });',
  ].join('\n');
  const handlerRegex = /  bot\.client\.on\(0x03, function\(packet\) \{[\s\S]*?\n  \}\);/;
  if (chat.indexOf('try { jsonMsg') === -1 && handlerRegex.test(chat)) {
    fs.writeFileSync(chatFile, chat.replace(handlerRegex, newHandler));
    applied++;
  }
}

// --- 6. Возврат стандартного читателя метаданных, если был loose-патч ---
if (source.indexOf('readEntityMetadataLoose') !== -1) {
  source = source.replace(/function readEntityMetadataLoose \(buffer, offset\) \{[\s\S]*?\n\}\n\n/, '');
  source = source.replace(
    "  'entityMetadata': [readEntityMetadataLoose, writeEntityMetadata, sizeOfEntityMetadata],\n",
    "  'entityMetadata': [readEntityMetadata, writeEntityMetadata, sizeOfEntityMetadata],\n",
  );
  fs.writeFileSync(file, source);
  applied++;
}

// --- 7. Тип метаданных 7 в 1.6.4 — byteArray16 (short-длина + байты) -----
if (source.indexOf("  7: 'byteArray16'") === -1) {
  source = source.replace(
    "  5: 'slot',\n  6: 'intVector',\n  7: 'byte'\n};",
    "  5: 'slot',\n  6: 'intVector',\n  7: 'byteArray16'\n};",
  );
  source = source.replace(
    "  5: 'slot',\n  6: 'intVector',\n  7: 'int'\n};",
    "  5: 'slot',\n  6: 'intVector',\n  7: 'byteArray16'\n};",
  );
  source = source.replace(
    "  5: 'slot',\n  6: 'intVector'\n};",
    "  5: 'slot',\n  6: 'intVector',\n  7: 'byteArray16'\n};",
  );
  fs.writeFileSync(file, source);
  applied++;
}

// --- 8. Точные описания кастомных пакетов BTW CE ------------------------
// ID и форматы взяты прямо из btwce-3.1.1.jar (BTWPacketManager):
//   0x15 PlayerSyncPacket      — string playerName
//   0xA7 TimerSpeedPacket      — float timerSpeed
//   0xA8 HardcoreSpawnPacket   — long timeOfLastSpawnAssignment
//   0xA9 GameruleSyncPacket    — string gameRuleName, string gameRuleValue
//   0xAA DebugInfoPacket       — byte hasData (+480 байт, если hasData == 1)
// Раньше 0xA8 считался списком модов, а 0xA9 — двумя byteArray16. Из-за
// неверных длин поток пакетов разъезжался: бот «слышал» мусорный чат и
// в итоге падал по памяти. Здесь ошибочные описания заменяются точными.
{
  let p = fs.readFileSync(file, 'utf8');
  let changed = false;

  const before = p;
  // Узкий матч: удаляем ТОЛЬКО readForgeModList (до следующей top-level
  // function или var types). Прежний жадный regex съедал заодно
  // readEntityProperties44 и readBTWDebugInfo, guard'ы ниже добавляли их
  // обратно, и строки type-таблицы накапливались при каждом прогоне.
  p = p.replace(/function readForgeModList \(buffer, offset\) \{[\s\S]*?\n\}\n\n?(?=(?:function |var types = \{))/, '');
  p = p.replace("  'forgeModList': [readForgeModList, null, null],\n", '');
  p = p.replace(
    /  0xa8: \[\n     \{ name: "forgeModList", type: "forgeModList" \}\n   \],\n  0xa9: \[\n     \{ name: "channel", type: "byteArray16" \},\n     \{ name: "data", type: "byteArray16" \}\n   \],\n/,
    '',
  );
  if (p !== before) changed = true;

  if (p.indexOf('function readBTWDebugInfo') === -1) {
    const reader = [
      'function readBTWDebugInfo (buffer, offset) {',
      '  if (offset + 1 > buffer.length) return null;',
      '  var hasData = buffer.readUInt8(offset);',
      '  var size = hasData === 1 ? 481 : 1;',
      '  if (offset + size > buffer.length) return null;',
      '  return { value: { hasData: hasData }, size: size };',
      '}',
      '',
    ].join('\n');
    p = p.replace('var types = {\n', reader + 'var types = {\n');
    if (p.indexOf("'btwDebugInfo': [readBTWDebugInfo") === -1) {
      p = p.replace(
        "  'byteArray16': [readByteArray16, writeByteArray16, sizeOfByteArray16],\n",
        "  'byteArray16': [readByteArray16, writeByteArray16, sizeOfByteArray16],\n" +
        "  'btwDebugInfo': [readBTWDebugInfo, null, null],\n",
      );
    }
    changed = true;
  }

  if (p.indexOf('// BTW CE custom packets') === -1) {
    const packets = [
      '  // BTW CE custom packets',
      '  0x15: [',
      '    { name: "playerName", type: "string" }',
      '  ],',
      '  0xa7: [',
      '    { name: "timerSpeed", type: "float" }',
      '  ],',
      '  0xa8: [',
      '    { name: "timeOfLastSpawnAssignment", type: "long" }',
      '  ],',
      '  0xa9: [',
      '    { name: "gameRuleName", type: "string" },',
      '    { name: "gameRuleValue", type: "string" }',
      '  ],',
      '  0xaa: [',
      '    { name: "debugInfo", type: "btwDebugInfo" }',
      '  ],',
      '',
    ].join('\n');
    p = p.replace('  0xce: [', packets + '  0xce: [');
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(file, p);
    applied++;
  }
}

// --- 9. Ограничение буфера и ускорение ресинхронизации -------------------
// Если поток всё же разъедется, буфер не должен расти до OOM, а перебор
// кандидатов — дёргать parsePacket на каждом байте (это очень дорого).
if (fs.existsSync(clientFile)) {
  let client = fs.readFileSync(clientFile, 'utf8');
  let changed = false;

  if (client.indexOf('MAX_INCOMING_BUFFER') === -1) {
    client = client.replace(
      '    incomingBuffer = Buffer.concat([incomingBuffer, data]);',
      '    var MAX_INCOMING_BUFFER = 4 * 1024 * 1024;\n' +
      '    incomingBuffer = Buffer.concat([incomingBuffer, data]);\n' +
      '    if (incomingBuffer.length > MAX_INCOMING_BUFFER) {\n' +
      '      incomingBuffer = incomingBuffer.slice(incomingBuffer.length - 1024 * 1024);\n' +
      '    }',
    );
    changed = true;
  }

  if (client.indexOf('protocol.get(incomingBuffer.readUInt8(probe)') === -1) {
    client = client.replace(
      '          for (var probe = 1; probe < incomingBuffer.length; ++probe) {',
      '          for (var probe = 1; probe < incomingBuffer.length; ++probe) {\n' +
      '            if (! protocol.get(incomingBuffer.readUInt8(probe), self.isServer)) continue;',
    );
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(clientFile, client);
    applied++;
  }
}

// --- 10. Пакет 0x44 (Entity Properties) ----------------------------------
// В таблице 0.11.6 его нет, хотя сервер 1.6.4 шлёт его при логине и при
// изменении атрибутов (BTW добавляет generic.armorWeight, hungerCost, ...).
// Без описания ресинхронизация находила внутри NBT байт 0xFF, «кикала»
// бота мусорным reason и выкидывала его из игры (в т.ч. после смерти).
{
  let p = fs.readFileSync(file, 'utf8');
  let changed = false;

  if (p.indexOf('function readEntityProperties44') === -1) {
    const reader = [
      'function readEntityProperties44 (buffer, offset) {',
      '  var start = offset;',
      '  function need (n) { return offset + n <= buffer.length; }',
      '  if (! need(4)) return null;',
      '  var count = buffer.readInt32BE(offset);',
      '  offset += 4;',
      '  if (count < 0 || count > 1024) return { value: [], size: offset - start };',
      '  var props = [];',
      '  for (var i = 0; i < count; ++i) {',
      '    if (! need(2)) return null;',
      '    var nameLength = buffer.readInt16BE(offset);',
      '    offset += 2;',
      '    if (nameLength < 0 || ! need(nameLength * 2)) return null;',
      '    var name = \'\';',
      '    for (var j = 0; j < nameLength; ++j) {',
      '      name += String.fromCharCode(buffer.readUInt16BE(offset));',
      '      offset += 2;',
      '    }',
      '    if (! need(10)) return null;',
      '    var value = buffer.readDoubleBE(offset);',
      '    offset += 8;',
      '    var modifierCount = buffer.readInt16BE(offset);',
      '    offset += 2;',
      '    if (modifierCount < 0 || modifierCount > 1024) return null;',
      '    if (! need(modifierCount * 25)) return null;',
      '    offset += modifierCount * 25; // UUID(16) + double(8) + byte(1)',
      '    props.push({ name: name, value: value });',
      '  }',
      '  return { value: props, size: offset - start };',
      '}',
      '',
    ].join('\n');
    p = p.replace('function readBTWDebugInfo ', reader + 'function readBTWDebugInfo ');
    if (p.indexOf("'entityProperties44': [readEntityProperties44") === -1) {
      p = p.replace(
        "  'btwDebugInfo': [readBTWDebugInfo, null, null],\n",
        "  'btwDebugInfo': [readBTWDebugInfo, null, null],\n" +
        "  'entityProperties44': [readEntityProperties44, null, null],\n",
      );
    }
    changed = true;
  }

  if (p.indexOf('// 0x44: Entity Properties (BTW patch)') === -1) {
    const packet = [
      '  // 0x44: Entity Properties (BTW patch)',
      '  0x44: [',
      '    { name: "entityId", type: "int" },',
      '    { name: "properties", type: "entityProperties44" }',
      '  ],',
      '',
    ].join('\n');
    p = p.replace('  // BTW CE custom packets', packet + '  // BTW CE custom packets');
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(file, p);
    applied++;
  }
}

// --- 11. Диагностика рассинхронизации (BOT_DIAG=1) ------------------------
if (fs.existsSync(clientFile)) {
  let client = fs.readFileSync(clientFile, 'utf8');
  if (client.indexOf('BOT_DIAG') === -1) {
    client = client.replace(
      '      if (parsed.error) {\n',
      '      if (parsed.error) {\n' +
      '        if (process.env.BOT_DIAG) {\n' +
      '          try { require(\'fs\').appendFileSync(\'resync.log\', Date.now() + \' err=\' + parsed.error.message + \' first=\' + incomingBuffer.slice(0, 64).toString(\'hex\') + \'\\n\'); } catch (_) {}\n' +
      '        }\n',
    );
    fs.writeFileSync(clientFile, client);
    applied++;
  }
  if (client.indexOf('BOT_DIAG_PACKET') === -1) {
    client = client.replace(
      '      packet = parsed.results;\n',
      '      packet = parsed.results;\n' +
      '      if (process.env.BOT_DIAG_PACKET) {\n' +
      '        try { require(\'fs\').appendFileSync(\'packets.log\', Date.now() + \' \' + packet.id.toString(16) + \' \' + parsed.size + \'\\n\'); } catch (_) {}\n' +
      '      }\n',
    );
    fs.writeFileSync(clientFile, client);
    applied++;
  }
}

// --- 12. Фактический формат 0xA8/0xA9 на проводе --------------------------
// По дампам реального LAN-мира: 0xA8 — список модов Legacy Fabric,
// 0xA9 — два byteArray16 (НЕ строки!). Чтение 0xA9 как строк съедало
// ~59 КБ following-пакетов (длина в байтах читалась как длина в символах).
{
  let p = fs.readFileSync(file, 'utf8');
  let changed = false;

  if (p.indexOf('function readForgeModList') === -1) {
    const reader = [
      'function readForgeModList (buffer, offset) {',
      '  var start = offset;',
      '  function need (n) { return offset + n <= buffer.length; }',
      '  function readString16 () {',
      '    if (! need(2)) return null;',
      '    var length = buffer.readInt16BE(offset);',
      '    offset += 2;',
      '    if (length < 0 || ! need(length * 2)) return null;',
      '    var value = \'\';',
      '    for (var i = 0; i < length; ++i) {',
      '      value += String.fromCharCode(buffer.readUInt16BE(offset));',
      '      offset += 2;',
      '    }',
      '    return value;',
      '  }',
      '  if (! need(9)) return null;',
      '  offset += 8; // два int-поля',
      '  var count = buffer.readUInt8(offset);',
      '  offset += 1;',
      '  var mods = [];',
      '  for (var i = 0; i < count; ++i) {',
      '    var name = readString16();',
      '    if (name === null) return null;',
      '    if (! need(1)) return null;',
      '    offset += 1; // тип мода после имени',
      '    mods.push(name);',
      '  }',
      '  var channel = readString16();',
      '  if (channel === null) return null;',
      '  if (! need(3)) return null;',
      '  offset += 3;',
      '  return { value: { mods: mods, channel: channel }, size: offset - start };',
      '}',
      '',
    ].join('\n');
    p = p.replace('function readEntityProperties44 ', reader + 'function readEntityProperties44 ');
    if (p.indexOf("'forgeModList': [readForgeModList") === -1) {
      p = p.replace(
        "  'entityProperties44': [readEntityProperties44, null, null],\n",
        "  'entityProperties44': [readEntityProperties44, null, null],\n" +
        "  'forgeModList': [readForgeModList, null, null],\n",
      );
    }
    changed = true;
  }

  const oldPackets = [
    '  0xa8: [',
    '    { name: "timeOfLastSpawnAssignment", type: "long" }',
    '  ],',
    '  0xa9: [',
    '    { name: "gameRuleName", type: "string" },',
    '    { name: "gameRuleValue", type: "string" }',
    '  ],',
  ].join('\n');
  const newPackets = [
    '  0xa8: [',
    '    { name: "forgeModList", type: "forgeModList" }',
    '  ],',
    '  0xa9: [',
    '    { name: "channel", type: "byteArray16" },',
    '    { name: "data", type: "byteArray16" }',
    '  ],',
  ].join('\n');
  if (p.indexOf(oldPackets) !== -1) {
    p = p.replace(oldPackets, newPackets);
    changed = true;
  }

  // Схлопываем накопленные дубликаты type-строк (старый жадный regex
  // пере-добавлял их каждый прогон — в живом файле были сотни копий).
  // Остаётся ровно одна строка каждого типа.
  const beforeDedupe = p;
  for (const typeLine of [
    "  'btwDebugInfo': [readBTWDebugInfo, null, null],\n",
    "  'entityProperties44': [readEntityProperties44, null, null],\n",
    "  'forgeModList': [readForgeModList, null, null],\n",
  ]) {
    while (p.split(typeLine).length - 1 > 1) p = p.replace(typeLine, '');
  }
  if (p !== beforeDedupe) changed = true;

  if (changed) {
    fs.writeFileSync(file, p);
    applied++;
  }
}

// --- 13. Надёжная синхронизация потока (заменяет client.js целиком) ------
// Инкрементальные патчи выше оставляли перебор по каждому байту: внутри
// модового пакета он находил случайный 0xff и «кикал» бота мусорным reason.
const robustClient = path.join(__dirname, 'client-patched.js');
const respawnGuardMarker = 'BTW PATCH: respawn guard (0x09)';
const countRespawnGuards = (text) => text.split(respawnGuardMarker).length - 1;
if (fs.existsSync(robustClient)) {
  let current = '';
  try { current = fs.readFileSync(clientFile, 'utf8'); } catch (_) {}
  const wanted = fs.readFileSync(robustClient, 'utf8');
  // client-patched.js копируется целиком: вставка в node_modules не делается,
  // поэтому повторный прогон не может продублировать проверку 0x09. Маркер
  // фиксирует это явно и защищает от случайной второй копии в исходнике.
  if (countRespawnGuards(wanted) !== 1) {
    throw new Error('client-patched.js: respawn guard (0x09) должен быть ровно в одном экземпляре');
  }
  if (current !== wanted || countRespawnGuards(current) !== 1) {
    fs.copyFileSync(robustClient, clientFile);
    current = wanted;
    applied++;
  }
  if (countRespawnGuards(current) !== 1) {
    throw new Error('node_modules/minecraft-protocol/lib/client.js: respawn guard (0x09) дублируется');
  }
}

// --- 14. Чаты: не вырезать кириллицу -------------------------------------
// mineflayer 1.0.0 фильтрует весь "нелегальный" ASCII из исходящих сообщений:
// ответы бота на русском превращались в ": 0. : 247.46... : a.".
if (fs.existsSync(chatFile)) {
  let chat = fs.readFileSync(chatFile, 'utf8');
  let changed = false;
  const inOld = 'var incomingFilter = new RegExp("([^" + quotedLegalChars + "]|§.)", \'g\');';
  const outOld = 'var outgoingFilter = new RegExp("([^" + quotedLegalChars + "])", \'g\');';
  if (chat.indexOf(inOld) !== -1) {
    chat = chat.replace(inOld, 'var incomingFilter = /(?!)/g; // BTW patch: кириллица разрешена');
    changed = true;
  }
  if (chat.indexOf(outOld) !== -1) {
    chat = chat.replace(outOld, 'var outgoingFilter = /(?!)/g; // BTW patch: кириллица разрешена');
    changed = true;
  }
  if (changed) {
    fs.writeFileSync(chatFile, chat);
    applied++;
  }
}

// --- 15. Защита от "Illegal stance" --------------------------------------
// Если сервер не прислал 0x0D, bot.entity.height остаётся 0 и stance == y.
// Сервер BTW за это кикает. Подставляем разумную высоту глаз.
const physicsFile = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'physics.js');
if (fs.existsSync(physicsFile)) {
  let phys = fs.readFileSync(physicsFile, 'utf8');
  if (phys.indexOf('BTW patch: stance') === -1) {
    phys = phys.replace(
      '      stance: entity.position.y + entity.height,',
      '      // BTW patch: stance всегда должен быть выше ног.\n' +
      '      stance: entity.position.y + (entity.height > 0 ? entity.height : 1.62),',
    );
    fs.writeFileSync(physicsFile, phys);
    applied++;
  }
}

// --- 16. Экспорт clickWindow для ручного крафта BTW ----------------------
if (fs.existsSync(path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'inventory.js'))) {
  const invFile = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'inventory.js');
  let inv = fs.readFileSync(invFile, 'utf8');
  if (inv.indexOf('bot.clickWindow = clickWindow;') === -1) {
    inv = inv.replace('  bot.activateBlock = activateBlock;',
      '  bot.activateBlock = activateBlock;\n  bot.clickWindow = clickWindow;');
    fs.writeFileSync(invFile, inv);
    applied++;
  }
}

// --- 17. mineflayer-navigate: незагруженные чанки ------------------------
const navFile = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
if (fs.existsSync(navFile)) {
  let nav = fs.readFileSync(navFile, 'utf8');
  let changed = false;
  if (nav.indexOf('return !!block && block.boundingBox') === -1) {
    nav = nav.replace(
      '    return block.boundingBox === \'empty\' &&',
      '    return !!block && block.boundingBox === \'empty\' &&',
    );
    changed = true;
  }
  if (nav.indexOf('if (faceBlock && (faceBlock.type') === -1) {
    nav = nav.replace(
      '      if (faceBlock.type === 0x08 || faceBlock.type === 0x09) {',
      '      if (faceBlock && (faceBlock.type === 0x08 || faceBlock.type === 0x09)) {',
    );
    changed = true;
  }
  if (changed) {
    fs.writeFileSync(navFile, nav);
    applied++;
  }
}

// --- 18. Запуск физики без пакета 0x0D (BTW) ------------------------------
const physicsFile18 = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'physics.js');
if (fs.existsSync(physicsFile18)) {
  let phys = fs.readFileSync(physicsFile18, 'utf8');
  if (phys.indexOf('BTW patch: physics fallback') === -1) {
    phys = phys.replace(
      "  bot.on('mount', stopPhysics);",
      "  // BTW patch: physics fallback — сервер не шлёт 0x0D, без него бот не ходит.\n" +
      "  bot.on('spawn', function() {\n" +
      "    if (positionUpdateTimer == null) {\n" +
      "      positionUpdateTimer = setInterval(sendPosition, POSITION_UPDATE_INTERVAL_MS);\n" +
      "    }\n" +
      "    if (doPhysicsTimer == null) {\n" +
      "      lastSentYaw = math.euclideanMod(bot.entity.yaw, PI_2);\n" +
      "      lastPositionSentTime = new Date();\n" +
      "      lastPhyicsFrameTime = new Date();\n" +
      "      doPhysicsTimer = setInterval(doPhysics, PHYSICS_INTERVAL_MS);\n" +
      "    }\n" +
      "  });\n" +
      "\n" +
      "  bot.on('mount', stopPhysics);",
    );
    fs.writeFileSync(physicsFile18, phys);
    applied++;
  }
}

// --- 19. Навигация: опасные блоки не должны быть «полом» -----------------
if (fs.existsSync(navFile)) {
  let nav19 = fs.readFileSync(navFile, 'utf8');
  if (nav19.indexOf('BTW patch: dangerous not physical') === -1) {
    nav19 = nav19.replace(
      "      function properties(point) {\n" +
      "        var block = bot.blockAt(point);\n" +
      "        return block ? {\n" +
      "          safe: isSafe(block),\n" +
      "          physical: block.boundingBox === 'block',\n" +
      "        } : {\n" +
      "          safe: false,\n" +
      "          physical: false,\n" +
      "        };\n" +
      "      }",
      "      function properties(point) {\n" +
      "        var block = bot.blockAt(point);\n" +
      "        if (!block) return { safe: false, physical: false };\n" +
      "        // BTW patch: опасные not physical — иначе A* прыгает на костёр/шипы,\n" +
      "        // потому что у них boundingBox === 'block'.\n" +
      "        if (bot.navigate.blocksToAvoid[block.type]) {\n" +
      "          return { safe: false, physical: false };\n" +
      "        }\n" +
      "        return {\n" +
      "          safe: isSafe(block),\n" +
      "          physical: block.boundingBox === 'block',\n" +
      "        };\n" +
      "      }",
    );
    fs.writeFileSync(navFile, nav19);
    applied++;
  }
}

// --- 21. 0xA6 StartBlockHarvestPacket ------------------------------------
// Сервер шлёт его всем игрокам, когда кто-то начинает ломать блок. Без
// описания парсер срывался на этом пакете и «находил» внутри него
// фальшивые 0x01/0x09, из-за чего очищались чанки и бот падал в пустоту.
{
  let p = fs.readFileSync(file, 'utf8');
  if (p.indexOf('  0xa6: [') === -1) {
    p = p.replace(
      '  0xa7: [',
      '  // StartBlockHarvestPacket: int x, byte y, int z, byte face, short speed\n' +
      '  0xa6: [\n' +
      '    { name: "posX", type: "int" },\n' +
      '    { name: "posY", type: "byte" },\n' +
      '    { name: "posZ", type: "int" },\n' +
      '    { name: "face", type: "byte" },\n' +
      '    { name: "miningSpeedModifier", type: "short" }\n' +
      '  ],\n' +
      '  0xa7: [',
    );
    fs.writeFileSync(file, p);
    applied++;
  }
}

// --- 23. Возрождение: подстраховка health.js ------------------------------
// Эмпирически на этом сервере (protocol 78) возрождение вызывает payload 1.
// Патч сохраняет исходное поведение mineflayer 1.0.0 и добавляет повтор
// запроса из index.js (если пакет потерялся при расшатанном соединении).
const healthFile = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'health.js');
if (fs.existsSync(healthFile)) {
  let hp = fs.readFileSync(healthFile, 'utf8');
  if (hp.indexOf('BTW patch: respawn payload') === -1) {
    hp = hp.replace(
      '      bot.client.write(0xcd, { payload: 1 });',
      '      // BTW patch: respawn payload — проверено на этом сервере.\n' +
      '      bot.client.write(0xcd, { payload: 1 });',
    );
    fs.writeFileSync(healthFile, hp);
    applied++;
  }
}

// --- 22. 0x18 Spawn Mob: возвращаем ванильный byte -------------------------
// Попытка превратить type в short ломала часть пакетов. client.js теперь
// сам пробует альтернативный разбор, если обычный не удался.
{
  let p = fs.readFileSync(file, 'utf8');
  const wrong = '  0x18: [\n    { name: "entityId", type: "int" },\n    { name: "type", type: "short" },';
  if (p.indexOf(wrong) !== -1) {
    p = p.replace(wrong,
      '  0x18: [\n    { name: "entityId", type: "int" },\n    { name: "type", type: "byte" },');
    fs.writeFileSync(file, p);
    applied++;
  }
}

// --- 23. 0x18 Spawn Mob BTW CE: лишнее int-поле после type --------------
// Без него метаданные моба читаются со сдвигом на 4 байта, длина пакета
// получается 300 КБ и поток пакетов расходится.
{
  let p = fs.readFileSync(file, 'utf8');
  const oldFields = [
    '  0x18: [',
    '    { name: "entityId", type: "int" },',
    '    { name: "type", type: "byte" },',
    '    { name: "x", type: "int" },',
  ].join('\n');
  const newFields = [
    '  0x18: [',
    '    { name: "entityId", type: "int" },',
    '    { name: "type", type: "byte" },',
    '    { name: "btwExtra", type: "int" },',
    '    { name: "x", type: "int" },',
  ].join('\n');
  if (p.indexOf(oldFields) !== -1) {
    p = p.replace(oldFields, newFields);
    fs.writeFileSync(file, p);
    applied++;
  }
}

// --- 24. 0x1A Spawn Experience Orb BTW CE: лишний байт в конце -----------
// Без него следующий за пакетом байт 0x01 читается как Login, и поток
// окончательно расходится.
{
  let p = fs.readFileSync(file, 'utf8');
  const oldFields = [
    '  0x1a: [',
    '    { name: "entityId", type: "int" },',
    '    { name: "x", type: "int" },',
    '    { name: "y", type: "int" },',
    '    { name: "z", type: "int" },',
    '    { name: "count", type: "short" }',
    '  ],',
  ].join('\n');
  const newFields = [
    '  0x1a: [',
    '    { name: "entityId", type: "int" },',
    '    { name: "x", type: "int" },',
    '    { name: "y", type: "int" },',
    '    { name: "z", type: "int" },',
    '    { name: "count", type: "short" },',
    '    { name: "btwExtra", type: "byte" }',
    '  ],',
  ].join('\n');
  if (p.indexOf(oldFields) !== -1) {
    p = p.replace(oldFields, newFields);
    fs.writeFileSync(file, p);
    applied++;
  }
}

// --- 25. 0x0F: курсор читается сервером как short/32000 (6 байт) ---------
// minecraft-protocol объявляет cursorX/Y/Z как byte (3 байта). BTW/1.6.4
// читает их как short и делит на 32000. Из-за 3 непрочитанных байт сервер
// сдвигается и падает с «Bad packet id 4» при первом же ПКМ.
{
  let p = fs.readFileSync(file, 'utf8');
  const oldCursor = [
    '    { name: "cursorX", type: "byte" },',
    '    { name: "cursorY", type: "byte" },',
    '    { name: "cursorZ", type: "byte" }',
  ].join('\n');
  const newCursor = [
    '    { name: "cursorX", type: "short" },',
    '    { name: "cursorY", type: "short" },',
    '    { name: "cursorZ", type: "short" }',
  ].join('\n');
  if (p.indexOf(oldCursor) !== -1) {
    p = p.replace(oldCursor, newCursor);
    fs.writeFileSync(file, p);
    applied++;
  }
}

// --- 26. mineflayer-navigate: цель и узлы по XZ, а не по 3D --------------
// Старый A* считает расстояние вместе с Y. После ступеньки бот стоит на
// y=64.001/65.001, до узла с целым Y никогда не «доходит», и через 1.5 с
// навигация падает с obstructed. Сравниваем только горизонталь.
{
  const navFile = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile)) {
    let n = fs.readFileSync(navFile, 'utf8');
    let changed = 0;
    const oldNode = 'if (currentPosition.distanceTo(nextPoint) <= 0.2) {';
    const newNode = [
      'var flatDelta = Math.hypot(currentPosition.x - nextPoint.x,',
      '  currentPosition.z - nextPoint.z);',
      'if (flatDelta <= 0.25) {',
    ].join('\n');
    if (n.indexOf(oldNode) !== -1 && n.indexOf('flatDelta') === -1) {
      n = n.replace(oldNode, newNode);
      changed++;
    }
    if (n.indexOf('lastNodeTime > 1500') !== -1) {
      n = n.replace('lastNodeTime > 1500', 'lastNodeTime > 2500');
      changed++;
    }
    // Выравнивание Y промежуточных узлов УДАЛЕНО: оно заводило узел под
    // молдинг #231 и давало ползучую скорость ~0.4 блока/с. A* строит узлы
    // на реальной высоте полублоков. XZ-сравнение и допуск Y=1.5 остаются.
    if (n.indexOf('bot.lookAt(lookAtPoint);') !== -1) {
      n = n.replace('bot.lookAt(lookAtPoint);',
        'bot.lookAt(lookAtPoint, true);');
      changed++;
    }
    if (n.indexOf("bot.setControlState('jump', gottaJump);") !== -1) {
      n = n.replace("bot.setControlState('jump', gottaJump);", [
        '// BTW patch: игра сама поднимает на ступеньку — прыжок мешает.',
        "bot.setControlState('jump', false);",
      ].join('\n'));
      changed++;
    }
    const oldEmit = "        bot.navigate.emit('obstructed');";
    const newEmit = [
      "        bot.navigate.emit('obstructed', {",
      '          nextPoint: nextPoint, position: currentPosition,',
      '          horizontalDelta: horizontalDelta, deltaY: delta.y, gottaJump: gottaJump,',
      '        });',
    ].join('\n');
    if (n.indexOf(oldEmit) !== -1) {
      n = n.replace(oldEmit, newEmit);
      changed++;
    }
    const oldEnd = [
      'function createIsEndWithRadius(end, radius) {',
      '  return function(node) {',
      '    return node.point.distanceTo(end) <= radius;',
      '  };',
      '}',
    ].join('\n');
    const newEnd = [
      'function createIsEndWithRadius(end, radius) {',
      '  return function(node) {',
      '    return Math.hypot(node.point.x - end.x, node.point.z - end.z) <= radius &&',
      '      Math.abs(node.point.y - end.y) <= 1.5;',
      '  };',
      '}',
    ].join('\n');
    if (n.indexOf(oldEnd) !== -1) {
      n = n.replace(oldEnd, newEnd);
      changed++;
    }
    if (changed > 0) {
      fs.writeFileSync(navFile, n);
      applied += changed;
    }
  }
}

// --- 27. mineflayer-navigate: микропрыжок при реальном застревании --------
// Постоянный jump сбивал onGround, а его полное отсутствие не позволяло
// подняться на ступеньку/молдинг BTW. Импульс 100 мс только если за 350 мс
// бот не сдвинулся по XZ при включённом forward.
{
  const navFile = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile)) {
    let n = fs.readFileSync(navFile, 'utf8');
    let changed = 0;
    const oldInit = [
      '    var lastNodeTime = new Date().getTime();',
      '    var monitorInterval = setInterval(monitorMovement, MONITOR_INTERVAL);',
    ].join('\n');
    const newInit = [
      '    var lastNodeTime = new Date().getTime();',
      '    var lastCheckPos = bot.entity.position.clone();',
      '    var lastCheckTime = Date.now();',
      '    var jumpPulseUntil = 0;',
      '    var lastXZSpeed = 0;',
      '    var monitorInterval = setInterval(monitorMovement, MONITOR_INTERVAL);',
    ].join('\n');
    if (n.indexOf(oldInit) !== -1 && n.indexOf('jumpPulseUntil') === -1) {
      n = n.replace(oldInit, newInit);
      changed++;
    }
    if (n.indexOf('flatDelta <= 0.25') !== -1) {
      n = n.replace('flatDelta <= 0.25', 'flatDelta <= 0.35');
      changed++;
    }
    const oldJump = [
      '      // BTW patch: не прыгаем — игра сама поднимает на ступеньку при движении',
      '      // вперёд. Непрерывный jump сбивает onGround и вызывает obstructed.',
      "      bot.setControlState('jump', false);",
    ].join('\n');
    const newJump = [
      '      // BTW patch: микропрыжок только если за 350 мс нет сдвига по XZ.',
      '      var nowTick = Date.now();',
      '      if (nowTick - lastCheckTime >= 350) {',
      '        lastXZSpeed = Math.hypot(currentPosition.x - lastCheckPos.x,',
      '          currentPosition.z - lastCheckPos.z);',
      '        if (lastXZSpeed < 0.03) jumpPulseUntil = nowTick + 100;',
      '        lastCheckPos = currentPosition.clone();',
      '        lastCheckTime = nowTick;',
      '      }',
      "      bot.setControlState('jump', nowTick < jumpPulseUntil);",
    ].join('\n');
    if (n.indexOf(oldJump) !== -1) {
      n = n.replace(oldJump, newJump);
      changed++;
    }
    if (n.indexOf('onGround: bot.entity.onGround, velocity: bot.entity.velocity,') !== -1 &&
        n.indexOf('xzSpeed:') === -1) {
      n = n.replace('onGround: bot.entity.onGround, velocity: bot.entity.velocity,',
        'onGround: bot.entity.onGround, velocity: bot.entity.velocity,\n' +
        '          xzSpeed: lastXZSpeed, jumpPulse: Date.now() < jumpPulseUntil,');
      changed++;
    }
    if (changed > 0) {
      fs.writeFileSync(navFile, n);
      applied += changed;
    }
  }
}

// --- 29. mineflayer/block.js: полублоки и ступени BTW высотой 0.5 ---------
// Все модовые молдинги/сайдинги/плиты/ступени из btw-block-names.json —
// это не полный куб. Без высоты 0.5 физика считает их кубом и лезет в бок.
{
  const blockJs = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'block.js');
  const namesFile = path.join(__dirname, 'btw-block-names.json');
  if (fs.existsSync(blockJs) && fs.existsSync(namesFile)) {
    let b = fs.readFileSync(blockJs, 'utf8');
    const names = JSON.parse(fs.readFileSync(namesFile, 'utf8'));
    const ids = Object.keys(names).filter((id) => /молдинг|сайдинг|плит|ступен|лестниц|slab|stair|mould|siding|half/i.test(names[id]))
      .map(Number).sort((x, y) => x - y);
    if (ids.length) {
      let changed = 0;
      if (b.indexOf('BTW_HALF_BLOCKS') === -1) {
        const marker = 'module.exports = Block;\n';
        b = b.replace(marker, marker + '\nvar BTW_HALF_BLOCKS = new Set([' + ids.join(',') + ']);\n');
        changed++;
      }
      if (b.indexOf('BTW_PASSABLE_TORCH') === -1) {
        const marker = 'module.exports = Block;\n';
        b = b.replace(marker, marker + '\nvar BTW_PASSABLE_TORCH = new Set([1033,1057]);\n');
        changed++;
      }
      const oldElse = '    this.boundingBox = "empty"\n    this.diggable = false;';
      const newElse = [
        '    this.boundingBox = "empty"',
        '    this.diggable = false;',
        '    if (BTW_PASSABLE_TORCH.has(type)) { /* keep empty/passable */ }',
        '    else if (BTW_HALF_BLOCKS.has(type)) { this.boundingBox = "block"; this.height = 0.5; }',
      ].join('\n');
      if (b.indexOf(oldElse) !== -1) {
        if (b.indexOf('BTW_PASSABLE_TORCH.has(type)') === -1) {
          b = b.replace(oldElse, newElse);
          changed++;
        }
      }
      if (changed) { fs.writeFileSync(blockJs, b); applied += changed; }
    }
  }
}

// --- 30. vitals: скорость при низких HP/сытости и таймаут узла -----------
{
  const physFile = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'physics.js');
  const navFile = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(physFile)) {
    let p = fs.readFileSync(physFile, 'utf8');
    const oldMark = '    physics.surfaceSpeed = surfaceMult;\n';
    const newMark = [
      '    // BTW patch: сервер режет скорость при низких HP/сытости.',
      '    if (bot.health != null && bot.health <= 6) surfaceMult *= 0.5;',
      '    if (bot.food != null && bot.food <= 20) surfaceMult *= 0.7;',
      '    physics.surfaceSpeed = surfaceMult;\n',
    ].join('\n');
    if (p.indexOf(oldMark) !== -1 && p.indexOf('bot.health <= 6') === -1) {
      p = p.replace(oldMark, newMark);
      fs.writeFileSync(physFile, p);
      applied++;
    }
  }
  if (fs.existsSync(navFile)) {
    let n = fs.readFileSync(navFile, 'utf8');
    const oldCheck = '      if (new Date().getTime() - lastNodeTime > 2500) {';
    const newCheck = [
      '      var surface = bot.physics && bot.physics.surfaceSpeed ? bot.physics.surfaceSpeed : 1;',
      '      var nodeTimeout = 2500 / Math.max(0.25, surface);',
      '      if (nowTick - lastNodeTime > nodeTimeout) {',
    ].join('\n');
    if (n.indexOf(oldCheck) !== -1) {
      n = n.replace(oldCheck, newCheck);
      if (n.indexOf('nodeTimeout: nodeTimeout') === -1) {
        n = n.replace('jumpPulse: nowTick < jumpPulseUntil,',
          'jumpPulse: nowTick < jumpPulseUntil, nodeTimeout: nodeTimeout, surfaceSpeed: surface,');
      }
      fs.writeFileSync(navFile, n);
      applied++;
    }
  }
}

// --- 31. physics.js: stepHeight 0.5, скорости поверхностей, vitals --------
{
  const f = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'physics.js');
  if (fs.existsSync(f)) {
    let p = fs.readFileSync(f, 'utf8');
    let changed = 0;
    const oldCfg = '    sprintSpeed: 1.3, // correct\n  };';
    const newCfg = [
      '    sprintSpeed: 1.3, // correct',
      '    // BTW patch: автоподъём на ступеньку 0.5 без прыжка.',
      '    stepHeight: 0.5,',
      '    surfaceSpeeds: { 30: 0.25, 18: 0.6 },',
      '    surfaceSpeed: 1,',
      '  };',
    ].join('\n');
    if (p.indexOf(oldCfg) !== -1 && p.indexOf('stepHeight') === -1) {
      p = p.replace(oldCfg, newCfg); changed++;
    }
    const oldWater = '    physics.surfaceSpeed = surfaceMult;\n';
    const newWater = [
      '    physics.surfaceSpeed = surfaceMult;',
      '    var bodyBlock = bot.blockAt(new Vec3(Math.floor(pos.x), Math.floor(pos.y + 0.5), Math.floor(pos.z)));',
      '    var inWater = bodyBlock && (bodyBlock.type === 8 || bodyBlock.type === 9);',
      '    physics.inWater = !!inWater;\n',
    ].join('\n');
    if (p.indexOf(oldWater) !== -1 && p.indexOf('physics.inWater') === -1) {
      p = p.replace(oldWater, newWater);
      changed++;
    }
    const oldGrav = '    acceleration.y -= physics.gravity;';
    const newGrav = [
      '    acceleration.y -= physics.gravity;',
      '    if (inWater) {',
      '      acceleration.y += physics.gravity;',
      '      if (controlState.forward || controlState.jump) vel.y = Math.max(vel.y, 2.0);',
      '      else vel.y = Math.max(vel.y, -0.5);',
      '    }',
    ].join('\n');
    if (p.indexOf(oldGrav) !== -1 && p.indexOf('if (inWater)') === -1) {
      p = p.replace(oldGrav, newGrav);
      changed++;
    }
    const oldPos = '    var pos = bot.entity.position;\n    var vel = bot.entity.velocity;';
    const newPos = [
      '    var pos = bot.entity.position;',
      '    var vel = bot.entity.velocity;',
      '',
      '    // BTW patch: скорость зависит от блока под ногами и состояния игрока.',
      '    var underBlock = bot.blockAt(new Vec3(Math.floor(pos.x), Math.floor(pos.y - 0.5), Math.floor(pos.z)));',
      '    var surfaceMult = underBlock && physics.surfaceSpeeds[underBlock.type] != null',
      '      ? physics.surfaceSpeeds[underBlock.type] : 1;',
      '    if (bot.health != null && bot.health <= 6) surfaceMult *= 0.5;',
      '    if (bot.food != null && bot.food <= 20) surfaceMult *= 0.7;',
      '    physics.surfaceSpeed = surfaceMult;',
    ].join('\n');
    if (p.indexOf(oldPos) !== -1 && p.indexOf('var surfaceMult') === -1) {
      p = p.replace(oldPos, newPos); changed++;
    }
    const oldSpeed = '    // calculate new speed\n    vel.add(acceleration.scaled(deltaSeconds))';
    const newSpeed = [
      '    acceleration.x *= surfaceMult;',
      '    acceleration.z *= surfaceMult;',
      '',
      '    // calculate new speed',
      '    vel.add(acceleration.scaled(deltaSeconds))',
    ].join('\n');
    if (p.indexOf(oldSpeed) !== -1 && p.indexOf('acceleration.x *= surfaceMult') === -1) {
      p = p.replace(oldSpeed, newSpeed); changed++;
    }
    const oldLimit = [
      '    var groundSpeedSquared = calcGroundSpeedSquared();',
      '    if (groundSpeedSquared > physics.maxGroundSpeed * physics.maxGroundSpeed) {',
      '      var groundSpeed = Math.sqrt(groundSpeedSquared);',
      '      var correctionScale = physics.maxGroundSpeed / groundSpeed;',
    ].join('\n');
    const newLimit = [
      '    var groundSpeedSquared = calcGroundSpeedSquared();',
      '    var maxGroundSpeed = physics.maxGroundSpeed * surfaceMult;',
      '    if (groundSpeedSquared > maxGroundSpeed * maxGroundSpeed) {',
      '      var groundSpeed = Math.sqrt(groundSpeedSquared);',
      '      var correctionScale = maxGroundSpeed / groundSpeed;',
    ].join('\n');
    if (p.indexOf(oldLimit) !== -1 && p.indexOf('var maxGroundSpeed') === -1) {
      p = p.replace(oldLimit, newLimit); changed++;
    }
    const oldCollide = '    // calculate new positions and resolve collisions\n    var boundingBox = getBoundingBox();';
    const newCollide = [
      '    // BTW patch: автоподъём на 0.5 без прыжка.',
      '    function tryStepUp(min, max) {',
      '      if (bot.entity.velocity.y > 0.1) return false;',
      '      var oldY = pos.y;',
      '      pos.y += physics.stepHeight;',
      '      var bb = getBoundingBox();',
      '      var upMin = new Vec3(min.x, bb.min.y, min.z);',
      '      var upMax = new Vec3(max.x, bb.max.y, max.z);',
      '      if (!collisionInRange(upMin, upMax)) return true;',
      '      pos.y = oldY;',
      '      return false;',
      '    }',
      '',
      '    // calculate new positions and resolve collisions',
      '    var boundingBox = getBoundingBox();',
    ].join('\n');
    if (p.indexOf(oldCollide) !== -1 && p.indexOf('function tryStepUp') === -1) {
      p = p.replace(oldCollide, newCollide); changed++;
    }
    const oldX = [
      '      if (collisionInRange(boundingBoxMin, boundingBoxMax)) {',
      '        pos.x = blockX + (vel.x < 0 ? 1 + physics.playerApothem : -physics.playerApothem) * 1.001;',
    ].join('\n');
    const newX = [
      '      if (collisionInRange(boundingBoxMin, boundingBoxMax) &&',
      '          tryStepUp(boundingBoxMin, boundingBoxMax)) {',
      '        boundingBox = getBoundingBox();',
      '        boundingBoxMin = new Vec3(blockX, boundingBox.min.y, boundingBox.min.z);',
      '        boundingBoxMax = new Vec3(blockX, boundingBox.max.y, boundingBox.max.z);',
      '      }',
      '      if (collisionInRange(boundingBoxMin, boundingBoxMax)) {',
      '        pos.x = blockX + (vel.x < 0 ? 1 + physics.playerApothem : -physics.playerApothem) * 1.001;',
    ].join('\n');
    if (p.indexOf(oldX) !== -1 && p.indexOf('tryStepUp(boundingBoxMin, boundingBoxMax))') === -1) {
      p = p.replace(oldX, newX); changed++;
    }
    const oldZ = [
      '      if (collisionInRange(boundingBoxMin, boundingBoxMax)) {',
      '        pos.z = blockZ + (vel.z < 0 ? 1 + physics.playerApothem : -physics.playerApothem) * 1.001;',
    ].join('\n');
    const newZ = [
      '      if (collisionInRange(boundingBoxMin, boundingBoxMax) &&',
      '          tryStepUp(boundingBoxMin, boundingBoxMax)) {',
      '        boundingBox = getBoundingBox();',
      '        boundingBoxMin = new Vec3(boundingBox.min.x, boundingBox.min.y, blockZ);',
      '        boundingBoxMax = new Vec3(boundingBox.max.x, boundingBox.max.y, blockZ);',
      '      }',
      '      if (collisionInRange(boundingBoxMin, boundingBoxMax)) {',
      '        pos.z = blockZ + (vel.z < 0 ? 1 + physics.playerApothem : -physics.playerApothem) * 1.001;',
    ].join('\n');
    if (p.indexOf(oldZ) !== -1 && p.indexOf('tryStepUp(boundingBoxMin, boundingBoxMax))') === -1) {
      p = p.replace(oldZ, newZ); changed++;
    }
    if (changed) { fs.writeFileSync(f, p); applied += changed; }
  }
}

// --- 32. A*: не падать в ямы и не идти по воде -----------------------------
{
  const navFile = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile)) {
    let n = fs.readFileSync(navFile, 'utf8');
    let changed = 0;
    for (const cond of [
      'if (blockI.safe && blockJ.safe && blockK.safe && blockL.physical) {',
      'if (blockJ.safe && blockK.safe && blockL.safe && blockM.physical) {',
      'if (blockK.safe && blockL.safe && blockM.safe && blockN.physical) {',
    ]) {
      if (n.indexOf(cond) !== -1) {
        n = n.replace(cond, 'if (false && ' + cond.slice(4));
        changed++;
      }
    }
    // Воду НЕ запрещаем: с плавучестью в physics.js бот переплывает её,
    // а жёсткий запрет делал !come «Путь не найдён» у водоёма.
    if (changed) { fs.writeFileSync(navFile, n); applied += changed; }
  }
}

// --- 33. A*: отсечь спуски >=2 блоков и тупиковые ямы в графе соседей ------
// Не трогает патчи №26/№32 и не останавливает навигацию: опасные рёбра просто
// не добавляются в граф, поэтому A* сразу ищет обходной путь.
{
  const navFile = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile)) {
    let n = fs.readFileSync(navFile, 'utf8');
    let changed = 0;

    // 1) рёбра со спуском 2 и 3 блока — не добавляем в граф
    for (const [oldS, newS] of [
      ['if (blockF.physical) {', 'if (false && blockF.physical) {'],
      ['if (blockG.physical) {', 'if (false && blockG.physical) {'],
      ['if (!canLandOnM && blockR.safe && blockS.safe && blockT.physical) {',
        'if (false && !canLandOnM && blockR.safe && blockS.safe && blockT.physical) {'],
    ]) {
      if (n.indexOf(oldS) !== -1) { n = n.replace(oldS, newS); changed++; }
    }

    // 2) helper: вход/выход точки — ход или спуск на 1 блок. Подъём на 1 блок
    //    не считается проходимым: jump отключён патчем №26.
    if (n.indexOf('function hasExitFrom') === -1) {
      const safeFn = [
        '  function isSafe(block) {',
        '    return !!block && block.boundingBox === \'empty\' &&',
        '      !bot.navigate.blocksToAvoid[block.type];',
        '  }',
      ].join('\n');
      const helper = safeFn + [
        '',
        '  // BTW patch 33: из точки есть выход — ровный ход или спуск на 1 блок.',
        '  function hasExitFrom(bot, pt) {',
        '    var dirs = [vec3(-1, 0, 0), vec3(1, 0, 0), vec3(0, 0, -1), vec3(0, 0, 1)];',
        '    for (var i = 0; i < dirs.length; i++) {',
        '      var side = pt.offset(dirs[i].x, 0, dirs[i].z);',
        '      var floor = bot.blockAt(side.offset(0, -1, 0));',
        '      if (isSafe(bot.blockAt(side)) && floor && floor.boundingBox === \'block\' &&',
        '          !bot.navigate.blocksToAvoid[floor.type]) return true;',
        '      var lower = side.offset(0, -1, 0);',
        '      var lowerFloor = bot.blockAt(side.offset(0, -2, 0));',
        '      if (isSafe(bot.blockAt(lower)) && lowerFloor && lowerFloor.boundingBox === \'block\' &&',
        '          !bot.navigate.blocksToAvoid[lowerFloor.type]) return true;',
        '    }',
        '    return false;',
        '  }',
      ].join('\n');
      if (n.indexOf(safeFn) !== -1) { n = n.replace(safeFn, helper); changed++; }
    }

    // 3) ступенька вниз pointD — только если из неё есть выход дальше
    // Цель сама по себе не обязана иметь выход: в неё можно спуститься.
    if (n.indexOf('isGoalPoint') === -1) {
      const helperEnd = [
        '    return false;',
        '  }',
      ].join('\n');
      const helperWithGoal = [
        '    return false;',
        '  }',
        '',
        '  function isGoalPoint(bot, pt) {',
        '    var goal = bot.navigate._goalPoint;',
        '    return !!goal && Math.hypot(pt.x - goal.x, pt.z - goal.z) <= 0.1 &&',
        '      Math.abs(pt.y - goal.y) <= 1.5;',
        '  }',
      ].join('\n');
      if (n.indexOf(helperEnd) !== -1 && n.indexOf('function hasExitFrom') !== -1) {
        n = n.replace(helperEnd, helperWithGoal);
        changed++;
      }
    }
    if (n.indexOf('bot.navigate._goalPoint = end;') === -1) {
      const mark = '    var actualIsEnd = params.isEnd || createIsEndWithRadius(end, endRadius);';
      if (n.indexOf(mark) !== -1) {
        n = n.replace(mark, mark + '\n    bot.navigate._goalPoint = end;');
        changed++;
      }
    }
    if (n.indexOf('hasExitFrom(bot, pointD) || isGoalPoint') === -1 &&
        n.indexOf('if (hasExitFrom(bot, pointD)) result.push(pointD);') !== -1) {
      n = n.replace('if (hasExitFrom(bot, pointD)) result.push(pointD);',
        'if (hasExitFrom(bot, pointD) || isGoalPoint(bot, pointD)) result.push(pointD);');
      changed++;
    }
    if (n.indexOf('hasExitFrom(bot, pointD) || isGoalPoint') === -1 &&
        n.indexOf('          result.push(pointD);') !== -1) {
      n = n.replace('          result.push(pointD);',
        '          if (hasExitFrom(bot, pointD)) result.push(pointD);');
      changed++;
    }
    // Normalize fresh one-pass output even if an earlier insertion added hasExitFrom first.
    if (n.indexOf('if (hasExitFrom(bot, pointD)) result.push(pointD);') !== -1) {
      n = n.replace('if (hasExitFrom(bot, pointD)) result.push(pointD);',
        'if (hasExitFrom(bot, pointD) || isGoalPoint(bot, pointD)) result.push(pointD);');
      changed++;
    }
    const oldR = 'if (!canLandOnL && blockQ.safe && blockR.safe && blockS.physical) {';
    const newR = 'if (!canLandOnL && blockQ.safe && blockR.safe && blockS.physical && hasExitFrom(bot, pointR)) {';
    if (n.indexOf(oldR) !== -1 && n.indexOf('hasExitFrom(bot, pointR)') === -1) {
      n = n.replace(oldR, newR); changed++;
    }
    if (n.indexOf('hasExitFrom(bot, pointR) || isGoalPoint') === -1 &&
        n.indexOf('blockS.physical && hasExitFrom(bot, pointR)) {') !== -1) {
      n = n.replace('blockS.physical && hasExitFrom(bot, pointR)) {',
        'blockS.physical && (hasExitFrom(bot, pointR) || isGoalPoint(bot, pointR))) {');
      changed++;
    }

    // 4) partial path: конечный узел не должен быть ямой без выхода
    const oldEnd = 'return node.water === 0 && start.distanceTo(node.point) >= 100;';
    const newEnd = 'return node.water === 0 && start.distanceTo(node.point) >= 100 && hasExitFrom(bot, node.point);';
    if (n.indexOf(oldEnd) !== -1) { n = n.replace(oldEnd, newEnd); changed++; }

    if (changed) { fs.writeFileSync(navFile, n); applied += changed; }
  }
}

// --- 34. mineflayer-navigate: штраф за мобов в цене ребра A* --------------
// Патч 33 отсекает опасные перепады на этапе построения графа. Здесь цена
// входа в узел дополнительно растёт, если рядом враждебный моб из
// bot.navigate.threatPoints (массив обновляется monitor-циклом index.js).
// a-star зовёт distance(nodeA, neighborData), поэтому штраф берётся из nodeB.
// Node.toString() НЕ трогаем: это hash A*, а штраф однозначен по точке.
{
  const navFile34 = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile34)) {
    let n = fs.readFileSync(navFile34, 'utf8');
    let changed = 0;

    const initAnchor = '  bot.navigate.blocksToAvoid = {\n';
    if (n.indexOf('bot.navigate.threatPoints') === -1 && n.indexOf(initAnchor) !== -1) {
      n = n.replace(initAnchor,
        '  // BTW patch 34: точки враждебных мобов (обновляются из index.js).\n' +
        '  bot.navigate.threatPoints = bot.navigate.threatPoints || [];\n' +
        initAnchor);
      changed++;
    }

    const distanceAnchor = 'function distanceFunc(nodeA, nodeB) {';
    if (n.indexOf('function calcThreatPenalty(') === -1 && n.indexOf(distanceAnchor) !== -1) {
      const helper = [
        'function calcThreatPenalty(points, pt) {',
        '  var list = points || [];',
        '  var penalty = 0;',
        '  for (var i = 0; i < list.length; i++) {',
        '    var t = list[i];',
        '    if (!t || typeof t.x !== \'number\' || typeof t.y !== \'number\' ||',
        '        typeof t.z !== \'number\') continue;',
        '    var dx = pt.x - t.x, dy = pt.y - t.y, dz = pt.z - t.z;',
        '    if (dx * dx + dy * dy + dz * dz <= 64) {',
        '      penalty += 8;',
        '      if (penalty >= 30) return 30;',
        '    }',
        '  }',
        '  return penalty;',
        '}',
        '',
      ].join('\n');
      n = n.replace(distanceAnchor, helper + distanceAnchor);
      changed++;
    }

    const oldCtor = 'function Node(point, water) {\n  this.point = point;\n  this.water = water;\n}';
    const newCtor = 'function Node(point, water, threatPenalty) {\n  this.point = point;\n  this.water = water;\n  this.threatPenalty = threatPenalty || 0;\n}';
    if (n.indexOf('function Node(point, water, threatPenalty)') === -1 && n.indexOf(oldCtor) !== -1) {
      n = n.replace(oldCtor, newCtor);
      changed++;
    }

    const oldDistance = '  return nodeA.point.distanceTo(nodeB.point);';
    if (n.indexOf('(nodeB.threatPenalty || 0)') === -1 && n.indexOf(oldDistance) !== -1) {
      n = n.replace(oldDistance,
        '  return nodeA.point.distanceTo(nodeB.point) + (nodeB.threatPenalty || 0);');
      changed++;
    }

    const oldNeighbor = '      return new Node(point, water);';
    if (n.indexOf('new Node(point, water, threatPenalty)') === -1 && n.indexOf(oldNeighbor) !== -1) {
      n = n.replace(oldNeighbor,
        '      // BTW patch 34: штраф за вход в клетку рядом со враждебным мобом.\n' +
        '      var threatPenalty = calcThreatPenalty(bot.navigate.threatPoints, point);\n' +
        '      return new Node(point, water, threatPenalty);');
      changed++;
    }

    if (changed) { fs.writeFileSync(navFile34, n); applied += changed; }
  }
}

// --- 35. mineflayer-navigate: объявить nowTick в monitorMovement ------------
// Патч №30 подставляет `if (nowTick - lastNodeTime > nodeTimeout)`, но сам
// `var nowTick` внутри monitorMovement нигде не объявляется: патч №27 должен
// был его вставить, но его точка привязки больше не совпадает после патча №26.
// Без объявления `nowTick` ReferenceError внутри setInterval(monitorMovement)
// роняет процесс — после !come бот выкидывается из игры.
// Гарантируем `var nowTick = Date.now();` первой строкой тела monitorMovement,
// если его там ещё нет. Идемпотентно (не дублирует объявление при повторном
// запуске). Контракт патча №30 сохранён: nodeTimeout = 2500/surfaceSpeed и
// сравнение `nowTick - lastNodeTime > nodeTimeout` не меняются.
// Не трогаем match.js/A* (getNeighbors/distanceFunc/Node), hasExitFrom,
// isGoalPoint, fall guard / запрет drop>=2 (патчи №26/№32/№33), threatPenalty
// (патч №34), дверь #1036, патч №25, патчи №26/№27/№30 и остальные.
{
  const navFile = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile)) {
    let n = fs.readFileSync(navFile, 'utf8');
    const anchor = 'function monitorMovement() {';
    const decl = 'var nowTick = Date.now();';
    const idx = n.indexOf(anchor);
    if (idx !== -1) {
      // Тело monitorMovement: ищем объявление внутри сбалансированных скобок.
      let depth = 1;
      let i = idx + anchor.length;
      const bodyStart = i;
      for (; i < n.length; i++) {
        const ch = n.charAt(i);
        if (ch === '{') { depth++; } else if (ch === '}') { depth--; if (depth === 0) break; }
      }
      const body = n.slice(bodyStart, i);
      if (body.indexOf(decl) === -1) {
        const insertAt = idx + anchor.length;
        n = n.slice(0, insertAt) + '\n      ' + decl + n.slice(insertAt);
        fs.writeFileSync(navFile, n);
        applied++;
      }
    }
  }
}

// --- 36. mineflayer-navigate: расширение A* (passable, diagonals, drop, jump, trails)
// Атомарный патч №36. Старые патчи не переписываем. Пользователь явно разрешил:
// - спуск до 3 блоков только при наличии выхода (hasExitFrom/isGoalPoint);
// - точечный jump только для +1 или stuck, непрерывный jump запрещён;
// - отменяется ограничение патча №26 jump=false в пользу правила патча №36.
// Остальные инварианты: drop>=4 запрещён, max climb +1, water rescue, #33 exits,
// threatPenalty #34, дверь #1036, home.json, #231, !eat, BTW-хендшейк не тронуты.
{
  const navFile36 = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile36)) {
    let n = fs.readFileSync(navFile36, 'utf8');
    let changed36 = 0;

    function apply36(anchor, replacement, marker) {
      if (n.indexOf(marker || replacement) === -1 && n.indexOf(anchor) !== -1) {
        n = n.replace(anchor, replacement);
        changed36++;
      }
    }

    // 1. Blocks with no collision. blocksToAvoid still wins (lava/fire/spikes/etc.).
    apply36(
      '  function isSafe(block) {\n' +
        '    return !!block && block.boundingBox === \'empty\' &&\n' +
        '      !bot.navigate.blocksToAvoid[block.type];\n' +
        '  }',
      [
        '  // BTW patch 36: визуальные блоки без коллизии.',
        '  var BTW_PASSABLE_IDS = {',
        '    31: true, 37: true, 38: true, 39: true, 40: true,',
        '    6: true, 78: true, 50: true, 106: true, 111: true,',
        '    1033: true, 1057: true',
        '  };',
        '  function isSafe(block) {',
        '    if (!block || bot.navigate.blocksToAvoid[block.type]) return false;',
        '    if (BTW_PASSABLE_IDS[block.type]) return true;',
        '    return block.boundingBox === \'empty\';',
        '  }',
      ].join('\n'),
      'BTW patch 36: визуальные блоки без коллизии.'
    );

    // Correct horizontal magnitude. Original Math.abs(delta.x + delta.z) is wrong diagonally.
    apply36(
      'var horizontalDelta = Math.abs(delta.x + delta.z);',
      'var horizontalDelta = Math.hypot(delta.x, delta.z);',
      'var horizontalDelta = Math.hypot(delta.x, delta.z);'
    );

    // 2. Conditional jump: only target +1 or ~0 horizontal speed with remaining distance.
    apply36(
      'bot.setControlState(\'jump\', false);',
      [
        '      // BTW patch 36: conditional jump for +1 target or bot stuck.',
        '      var btwHorizontalDist = Math.hypot(delta.x, delta.z);',
        '      var btwTargetUpOne = (nextPoint.y - Math.floor(currentPosition.y) === 1) && btwHorizontalDist < 1.9;',
        '      var checkEveryMs = 250;',
        '      if (nowTick - lastCheckTime >= checkEveryMs) {',
        '        var elapsedS = ((nowTick - lastCheckTime) / 1000) || 1;',
        '        var movedXZ = Math.hypot(',
        '          currentPosition.x - lastCheckPos.x,',
        '          currentPosition.z - lastCheckPos.z',
        '        );',
        '        lastXZSpeed = movedXZ / elapsedS;',
        '        lastCheckPos = currentPosition.clone();',
        '        lastCheckTime = nowTick;',
        '        lastSpeedCheckValid = true;',
        '      }',
        '      var btwStuck = lastSpeedCheckValid && btwHorizontalDist > 0.1 && lastXZSpeed < 0.05;',
        '      bot.setControlState(\'jump\', btwTargetUpOne || btwStuck);',
      ].join('\n'),
      'BTW patch 36: conditional jump for +1 target or bot stuck.'
    );

    // The matching flag must live across monitor ticks, inside walk(), not reset per tick.
    apply36(
      '    var jumpPulseUntil = 0;\n    var lastXZSpeed = 0;',
      '    var jumpPulseUntil = 0;\n    var lastXZSpeed = 0;\n    var lastSpeedCheckValid = false;',
      'var lastSpeedCheckValid = false;'
    );

    // Original comment no longer says jump is absolutely disabled.
    n = n.replace(
      '// BTW patch: игра сама поднимает на ступеньку — прыжок мешает.\n',
      '// BTW patch 36: авто-шаг сохранён; jump только по условию +1/stuck.\n'
    );

    // Safe descent 2–3. We keep drop>=4 disabled and gate shorter drops on an exit.
    apply36(
      'if (false && blockF.physical) {',
      'if (blockF.physical && (hasExitFrom(bot, pointE) || isGoalPoint(bot, pointE))) {',
      'if (blockF.physical && (hasExitFrom(bot, pointE)'
    );
    n = n.replace('// can drop onto f', '// can drop onto lower cell when safe drop 2-3 and exit');

    apply36(
      'if (false && blockG.physical) {',
      'if (blockG.physical && (hasExitFrom(bot, pointF) || isGoalPoint(bot, pointF))) {',
      'if (blockG.physical && (hasExitFrom(bot, pointF)'
    );
    n = n.replace('// can drop onto g', '// can drop onto lower cell when safe drop 2-3 and exit');

    // 3. Diagonal moves. Require both orthogonal neighbors; preserve climb/drop checks.
    apply36(
      '    return result.map(function(point) {',
      [
        '    // BTW patch 36: diagonal moves require both orthogonal cells free.',
        '    var diagonalDirectionVectors = [',
        '      vec3(1, 0, 1), vec3(1, 0, -1),',
        '      vec3(-1, 0, 1), vec3(-1, 0, -1),',
        '    ];',
        '    diagonalDirectionVectors.forEach(function(dv) {',
        '      var orthX = point.offset(dv.x, 0, 0);',
        '      var orthZ = point.offset(0, 0, dv.z);',
        '',
        '      function safeCell(pt) { return isSafe(bot.blockAt(pt)); }',
        '      function physicalFloor(pt) {',
        '        var floor = bot.blockAt(pt.offset(0, -1, 0));',
        '        return !!floor && floor.boundingBox === \'block\' &&',
        '          !bot.navigate.blocksToAvoid[floor.type];',
        '      }',
        '      function diagPoint(dy) { return point.offset(dv.x, dy, dv.z); }',
        '      function canPushDiagonalDy(dy, requireExit) {',
        '        var target = diagPoint(dy);',
        '        if (!safeCell(orthX) || !safeCell(orthZ)) return false;',
        '        if (!safeCell(target) || !safeCell(target.offset(0, 1, 0))) return false;',
        '        if (!physicalFloor(target)) return false;',
        '        if (requireExit && !(hasExitFrom(bot, target) || isGoalPoint(bot, target))) return false;',
        '        return true;',
        '      }',
        '',
        '      // Flat diagonal.',
        '      if (canPushDiagonalDy(0, false)) { result.push(diagPoint(0)); return; }',
        '      // Diagonal +1, with headroom.',
        '      if (isSafeA && canPushDiagonalDy(1, false)) { result.push(diagPoint(1)); return; }',
        '      // Safe diagonal descent 1..3.',
        '      if (canPushDiagonalDy(-1, false)) { result.push(diagPoint(-1)); return; }',
        '      if (canPushDiagonalDy(-2, true)) { result.push(diagPoint(-2)); return; }',
        '      if (canPushDiagonalDy(-3, true)) { result.push(diagPoint(-3)); return; }',
        '    });',
        '',
        '    return result.map(function(point) {',
      ].join('\n'),
      'BTW patch 36: diagonal moves require both orthogonal cells free.'
    );

    // 4. Successfully walked trails. Cost multiplier 0.3 on incoming edge to a known cell.
    apply36(
      'function inject(bot) {',
      'var currentBot = null;\nfunction inject(bot) {\n  currentBot = bot;',
      'var currentBot = null;'
    );

    apply36(
      'function distanceFunc(nodeA, nodeB) {',
      [
        'function btwTrailKey(pt) {',
        '  return Math.floor(pt.x) + \',\' + Math.floor(pt.y) + \',\' + Math.floor(pt.z);',
        '}',
        'function btwPointTouchesWaterOrLava(pt) {',
        '  if (!currentBot || typeof currentBot.blockAt !== \'function\' || !pt || typeof pt.offset !== \'function\') return false;',
        '  var waterLava = { 8: true, 9: true, 10: true, 11: true };',
        '  function typeAt(p) { var b = currentBot.blockAt(p); return b ? b.type : -1; }',
        '  if (waterLava[typeAt(pt)]) return true;',
        '  if (waterLava[typeAt(pt.offset(0, 1, 0))]) return true;',
        '  if (waterLava[typeAt(pt.offset(0, -1, 0))]) return true;',
        '  return false;',
        '}',
        'function distanceFuncWithTrails(nodeA, nodeB) {',
        '  var btwDistance = nodeA.point.distanceTo(nodeB.point);',
        '  var btwTrails = currentBot && currentBot.navigate ? currentBot.navigate.trails : null;',
        '  if (btwTrails && btwTrails[btwTrailKey(nodeB.point)]) btwDistance *= 0.3;',
        '  if (btwPointTouchesWaterOrLava(nodeB.point)) btwDistance = 10000;',
        '  return btwDistance + (nodeB.threatPenalty || 0);',
        '}',
        'function distanceFunc(nodeA, nodeB) {',
      ].join('\n'),
      'function btwTrailKey(pt) {'
    );

    apply36(
      'distance: distanceFunc,',
      'distance: distanceFuncWithTrails,',
      'distance: distanceFuncWithTrails,'
    );

    // tooFar must not recursively restart when A* returned only the start node.
    apply36(
      '} else if (results.status === \'tooFar\') {\n' +
        '      // it\'s too far, just walk in the general direction and restart the search\n' +
        '      bot.navigate.emit("pathPartFound", results.path);\n' +
        '      walk(results.path, function() {\n' +
        '        navigateTo(end, params);\n' +
        '      });',
      [
        '} else if (results.status === \'tooFar\') {',
        '      // BTW patch 36: tooFar requires at least one walkable step.',
        '      if (!results.path || results.path.length <= 1) {',
        '        bot.navigate.emit("cannotFind", results.path || []);',
        '        return;',
        '      }',
        '      // it\'s too far, just walk in the general direction and restart the search',
        '      bot.navigate.emit("pathPartFound", results.path);',
        '      var partialStartPosition = bot.entity.position.clone();',
        '      walk(results.path, function(reason) {',
        '        if (reason !== \'arrived\') return;',
        '        var currentPosition = bot.entity.position;',
        '        var movedXZ = Math.hypot(',
        '          currentPosition.x - partialStartPosition.x,',
        '          currentPosition.z - partialStartPosition.z',
        '        );',
        '        if (movedXZ < 0.25) {',
        '          bot.navigate.emit("cannotFind", results.path);',
        '          return;',
        '        }',
        '        navigateTo(end, params);',
        '      });',
      ].join('\n'),
      'BTW patch 36: tooFar requires at least one walkable step.'
    );

    if (changed36) { fs.writeFileSync(navFile36, n); applied += changed36; }
  }
}

// --- 37. Avoid Jungle / poisonous JungleSpider, not merely hostile density. ----
// BTW: JungleSpiderEntity = fcJungleSpider, id 240; poison + hunger;
// doesLightAffectAggessiveness=false. Jungle + JungleHills exist in mineflayer.
// Keep as cost penalties, not hard bans; shortest route remains fallback.
{
  const navFile37 = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile37)) {
    let n = fs.readFileSync(navFile37, 'utf8');
    let changed37 = 0;

    function apply37(anchor, replacement, marker) {
      if (n.indexOf(marker || replacement) === -1 && n.indexOf(anchor) !== -1) {
        n = n.replace(anchor, replacement);
        changed37++;
      }
    }

    apply37(
      'function distanceFuncWithTrails(nodeA, nodeB) {',
      [
        'var BTW_JUNGLE_PENALTY = 12;',
        'var BTW_POISON_SPIDER_PENALTY = 24;',
        'var BTW_POISON_SPIDER_RADIUS = 12;',
        '',
        'function btwIsJunglePoint(pt) {',
        '  try {',
        '    var block = currentBot && typeof currentBot.blockAt === \'function\' ? currentBot.blockAt(pt) : null;',
        '    var biome = block && block.biome ? block.biome : null;',
        '    if (!biome) return false;',
        '    var name = String(biome.name || biome.displayName || \'\').toLowerCase();',
        '    var compact = name.replace(/[ _-]/g, \'\');',
        '    return /jungle|tropic/.test(name) || compact.indexOf(\'jungle\') !== -1;',
        '  } catch (_) { return false; }',
        '}',
        '',
        'function btwIsPoisonousSpider(entity) {',
        '  if (!entity || entity.type !== \'mob\' || !entity.position) return false;',
        '  if (Number(entity.mobTypeId) === 240) return true;',
        '  var name = String(entity.mobType || entity.mobName || entity.name || \'\').toLowerCase();',
        '  return name === \'fcjunglespider\' || name === \'junglespider\' ||',
        '    name === \'jungle spider\' || name === \'jungle_spider\';',
        '}',
        '',
        'function btwPoisonousSpiderNear(pt, radius) {',
        '  if (!currentBot || !currentBot.entities || !pt) return false;',
        '  var entities = currentBot.entities;',
        '  for (var id in entities) {',
        '    var e = entities[id];',
        '    if (!btwIsPoisonousSpider(e)) continue;',
        '    var p = e.position;',
        '    var dx = pt.x - p.x;',
        '    var dy = pt.y - p.y;',
        '    var dz = pt.z - p.z;',
        '    if (dx * dx + dy * dy + dz * dz <= radius * radius) return true;',
        '  }',
        '  return false;',
        '}',
        '',
        'function distanceFuncWithTrails(nodeA, nodeB) {',
      ].join('\n'),
      'function btwPoisonousSpiderNear(pt, radius) {'
    );

    apply37(
      '  return btwDistance + (nodeB.threatPenalty || 0);',
      [
        '  var btwJunglePenalty = btwIsJunglePoint(nodeB.point) ? BTW_JUNGLE_PENALTY : 0;',
        '  var btwPoisonSpiderPenalty =',
        '    btwPoisonousSpiderNear(nodeB.point, BTW_POISON_SPIDER_RADIUS) ? BTW_POISON_SPIDER_PENALTY : 0;',
        '  return btwDistance + (nodeB.threatPenalty || 0) + btwJunglePenalty + btwPoisonSpiderPenalty;',
      ].join('\n'),
      'var btwJunglePenalty = btwIsJunglePoint(nodeB.point)'
    );

    if (changed37) { fs.writeFileSync(navFile37, n); applied += changed37; }
  }
}

// --- 38. Navigation diagnostic: actual jump press + physics state. ------------
{
  const navFile38 = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile38)) {
    let n = fs.readFileSync(navFile38, 'utf8');
    let changed38 = 0;

    function replace38(anchor, replacement, marker) {
      if (n.indexOf(marker || replacement) === -1 && n.indexOf(anchor) !== -1) {
        n = n.replace(anchor, replacement);
        changed38++;
      }
    }

    replace38(
      '      bot.setControlState(\'jump\', btwTargetUpOne || btwStuck);',
      [
        '      var pressJump = btwTargetUpOne || btwStuck;',
        '      bot.setControlState(\'jump\', pressJump);',
      ].join('\n'),
      'var pressJump = btwTargetUpOne || btwStuck;'
    );

    replace38(
      '          horizontalDelta: horizontalDelta, deltaY: delta.y, gottaJump: gottaJump,',
      [
        '          horizontalDelta: horizontalDelta, deltaY: delta.y, gottaJump: gottaJump,',
        '          pressJump: typeof pressJump === \'boolean\' ? pressJump : null,',
        '          targetUpOne: typeof btwTargetUpOne === \'boolean\' ? btwTargetUpOne : null,',
        '          stuck: typeof btwStuck === \'boolean\' ? btwStuck : null,',
        '          onGround: bot.entity.onGround == null ? null : bot.entity.onGround,',
        '          xzSpeed: typeof lastXZSpeed === \'number\' ? lastXZSpeed : null,',
        '          velocity: bot.entity.velocity || null,',
        '          jumpPulse: typeof jumpPulseUntil === \'number\' ? Math.max(0, jumpPulseUntil - nowTick) : null,',
      ].join('\n'),
      'pressJump: typeof pressJump'
    );

    if (changed38) { fs.writeFileSync(navFile38, n); applied += changed38; }
  }
}

// --- 39. mineflayer blocks: loaded column + null biome must not crash blockAt. ---
// Verified source: mineflayer/lib/plugins/blocks.js addColumn creates
// `new Column()` with `biome=null`; `blockAt` reads `column.biome.readUInt8`.
// Only a null/missing biome guard is added; no chunk key, packet, block type,
// patch1-38, safety, home, #1036, #231, drop/jump/trails invariant is changed.
{
  const blocksFile39 = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'blocks.js');
  if (fs.existsSync(blocksFile39)) {
    let b39 = fs.readFileSync(blocksFile39, 'utf8');
    let changed39 = 0;
    if (b39.indexOf('if (!column || !column.biome) return null;') === -1) {
      const oldGuard39 = '    if (! column) return null;';
      const newGuard39 = '    if (!column || !column.biome) return null;';
      if (b39.indexOf(oldGuard39) !== -1) { b39 = b39.replace(oldGuard39, newGuard39); changed39++; }
      else if (b39.indexOf('    if (!column) return null;') !== -1) { b39 = b39.replace('    if (!column) return null;', newGuard39); changed39++; }
    }
    if (changed39) { fs.writeFileSync(blocksFile39, b39); applied += changed39; }
  }
}

// --- 40. mineflayer-navigate: per-call tooFar restart budget + progress. ----
// Verified source: navigateTo tooFar walk callback recursively calls navigateTo
// after movedXZ>=0.25; patch36 checks results.path len + arrived reason. Add a
// per-call `maxTooFarRestarts` safe finite budget (default 100), per-call
// `visitedStartKey`, `startKey`, `remainingBefore`, `remainingAfter`,
// `noProgressCount`, `reason`, `resultsPathLength`, `movedXZ`, `hasExitFrom`,
// `drop`, `jump` diagnostics. NO match.js / trails / patch33 / patch34 / patch36
// / hasExitFrom / drop / jump / patch1-38 change; no global cap.
{
  const navFile40 = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile40)) {
    let n40 = fs.readFileSync(navFile40, 'utf8');
    let changed40 = 0;

    function replace40(anchor, replacement, marker) {
      if (n40.indexOf(marker || replacement) === -1 && n40.indexOf(anchor) !== -1) {
        n40 = n40.replace(anchor, replacement); changed40++;
      }
    }

    const helpers40 = [
      '  // BTW patch 40: per-call tooFar restart budget + progress diagnostics.',
      '  function btwPointKey(point) {',
      '    var floored = point && typeof point.floored === \'function\' ? point.floored() : (point || {});',
      '    return Math.floor(floored.x || 0) + \',\' + Math.floor(floored.y || 0) + \',\' + Math.floor(floored.z || 0);',
      '  }',
      '  function btwRemainingXZ(end, point) {',
      '    return Math.hypot(end.x - point.x, end.z - point.z);',
      '  }',
      '  function btwMaxDrop(path) {',
      '    var maxDrop = 0;',
      '    if (!path || path.length < 2) return maxDrop;',
      '    for (var i = 1; i < path.length; i++) {',
      '      var drop = path[i - 1].y - path[i].y;',
      '      if (drop > maxDrop) maxDrop = drop;',
      '    }',
      '    return maxDrop;',
      '  }',
      '  function btwStopTooFar(reason, results, state, extra) {',
      '    var info = extra || {};',
      '    var path = results && results.path ? results.path : [];',
      '    var diagnostic = {',
      '      reason: reason || \'tooFar\',',
      '      resultsPathLength: path.length,',
      '      resultPathLength: path.length,',
      '      movedXZ: info.movedXZ == null ? null : info.movedXZ,',
      '      hasExitFrom: info.hasExitFrom == null ? null : info.hasExitFrom,',
      '      drop: info.drop == null ? btwMaxDrop(path) : info.drop,',
      '      jump: info.jump == null ? \'preserved\' : info.jump,',
      '      matchJs: \'unchanged\', trails: \'unchanged\',',
      '      maxTooFarRestarts: state ? state.maxTooFarRestarts : null,',
      '      tooFarRestarts: state ? state.tooFarRestarts : null,',
      '      noProgressCount: state ? state.noProgressCount : null,',
      '      startKey: info.startKey == null ? (state ? state.startKey : null) : info.startKey,',
      '      visitedStartKeys: state ? state.visitedStartKeys : {},',
      '      remainingBefore: info.remainingBefore == null ? (state ? state.remainingBefore : null) : info.remainingBefore,',
      '      remainingAfter: info.remainingAfter == null ? (state ? state.remainingAfter : null) : info.remainingAfter,',
      '    };',
      '    bot.navigate.emit("tooFarDiagnostic", diagnostic);',
      '    bot.navigate.emit("cannotFind", path);',
      '  }',
      '',
    ].join('\n');

    replace40(
      '  // publicly exposed\n  function navigateTo(end, params) {\n    params = params || {};',
      helpers40 + [
        '  // publicly exposed',
        '  function navigateTo(end, params, tooFarState) {',
        '    params = params || {};',
        '    if (!tooFarState) {',
        '      var maxTooFarRestartsRaw = params.maxTooFarRestarts;',
        '      var maxTooFarRestarts = maxTooFarRestartsRaw == null ? 100 : Number(maxTooFarRestartsRaw);',
        '      if (!isFinite(maxTooFarRestarts) || maxTooFarRestarts < 0) maxTooFarRestarts = 100;',
        '      maxTooFarRestarts = Math.floor(maxTooFarRestarts);',
        '      tooFarState = {',
        '        maxTooFarRestarts: maxTooFarRestarts,',
        '        tooFarRestarts: 0,',
        '        noProgressCount: 0,',
        '        visitedStartKeys: {},',
        '        visitedStartKey: {},',
        '        startKey: null,',
        '        lastDiagnostic: null,',
        '        remainingBefore: null,',
        '        remainingAfter: null,',
        '      };',
        '      tooFarState.visitedStartKey = tooFarState.visitedStartKeys;',
        '    }',
      ].join('\n'),
      'BTW patch 40: per-call tooFar restart budget + progress diagnostics.'
    );

    const oldTooFar40 = `} else if (results.status === 'tooFar') {
      // BTW patch 36: tooFar requires at least one walkable step.
      if (!results.path || results.path.length <= 1) {
        bot.navigate.emit("cannotFind", results.path || []);
        return;
      }
      // it's too far, just walk in the general direction and restart the search
      bot.navigate.emit("pathPartFound", results.path);
      var partialStartPosition = bot.entity.position.clone();
      walk(results.path, function(reason) {
        if (reason !== 'arrived') return;
        var currentPosition = bot.entity.position;
        var movedXZ = Math.hypot(
          currentPosition.x - partialStartPosition.x,
          currentPosition.z - partialStartPosition.z
        );
        if (movedXZ < 0.25) {
          bot.navigate.emit("cannotFind", results.path);
          return;
        }
        navigateTo(end, params);
      });`;

    const newTooFar40 = `} else if (results.status === 'tooFar') {
      // BTW patch 36: tooFar requires at least one walkable step.
      if (!results.path || results.path.length <= 1) {
        bot.navigate.emit("cannotFind", results.path || []);
        return;
      }
      // BTW patch 40: bounded tooFar restarts + actual remaining progress.
      if (tooFarState.tooFarRestarts >= tooFarState.maxTooFarRestarts) {
        btwStopTooFar('maxTooFarRestarts', results, tooFarState, tooFarState.lastDiagnostic || {});
        return;
      }
      // it's too far, just walk in the general direction and restart the search
      bot.navigate.emit("pathPartFound", results.path);
      var partialStartPosition = bot.entity.position.clone();
      var remainingBefore = btwRemainingXZ(end, partialStartPosition);
      var startKey = btwPointKey(partialStartPosition);
      tooFarState.startKey = startKey;
      tooFarState.remainingBefore = remainingBefore;
      tooFarState.visitedStartKeys[startKey] = (tooFarState.visitedStartKeys[startKey] || 0) + 1;
      walk(results.path, function(reason) {
        if (reason !== 'arrived') return;
        var currentPosition = bot.entity.position;
        var movedXZ = Math.hypot(
          currentPosition.x - partialStartPosition.x,
          currentPosition.z - partialStartPosition.z
        );
        var remainingAfter = btwRemainingXZ(end, currentPosition);
        var hasExitFromCurrent = false;
        try { hasExitFromCurrent = !!hasExitFrom(bot, currentPosition.floored()); } catch (_) { hasExitFromCurrent = false; }
        var diagnostic = {
          movedXZ: movedXZ,
          remainingBefore: remainingBefore,
          remainingAfter: remainingAfter,
          startKey: startKey,
          hasExitFrom: hasExitFromCurrent,
          drop: btwMaxDrop(results.path),
          jump: 'preserved',
        };
        tooFarState.lastDiagnostic = diagnostic;
        tooFarState.remainingAfter = remainingAfter;
        if (movedXZ < 0.25) { tooFarState.noProgressCount++; btwStopTooFar('movedXZ', results, tooFarState, diagnostic); return; }
        if (remainingAfter >= remainingBefore - 0.05) tooFarState.noProgressCount++;
        else tooFarState.noProgressCount = 0;
        if (tooFarState.noProgressCount >= tooFarState.maxTooFarRestarts) { btwStopTooFar('noProgressCount', results, tooFarState, diagnostic); return; }
        if (tooFarState.tooFarRestarts >= tooFarState.maxTooFarRestarts) { btwStopTooFar('maxTooFarRestarts', results, tooFarState, diagnostic); return; }
        tooFarState.tooFarRestarts++;
        navigateTo(end, params, tooFarState);
      });`;

    replace40(oldTooFar40, newTooFar40, 'BTW patch 40: bounded tooFar restarts + actual remaining progress.');
    // Idempotently amend an already-patched runtime without reverting patch40.
    replace40(
      "btwStopTooFar('maxTooFarRestarts', results, tooFarState, {});",
      "btwStopTooFar('maxTooFarRestarts', results, tooFarState, tooFarState.lastDiagnostic || {});",
      'tooFarState.lastDiagnostic || {}'
    );
    replace40(
      "          jump: 'preserved',\n        };\n        tooFarState.remainingAfter = remainingAfter;",
      "          jump: 'preserved',\n        };\n        tooFarState.lastDiagnostic = diagnostic;\n        tooFarState.remainingAfter = remainingAfter;",
      'tooFarState.lastDiagnostic = diagnostic;'
    );
    replace40(
      '        startKey: null,\n        remainingBefore: null,',
      '        startKey: null,\n        lastDiagnostic: null,\n        remainingBefore: null,',
      'lastDiagnostic: null,'
    );
    if (changed40) { fs.writeFileSync(navFile40, n40); applied += changed40; }
  }
}

// --- 41. mineflayer blocks: verified in-memory column cache pruning. --------
// Verified source: columns keys are columnKeyXZ(x,z) = "x,z"; addColumn uses
// columnCorner=Vec3(args.x*16,0,args.z*16); blockAt uses Location.chunkCorner;
// `dimension` is numeric set by packet 0x01; respawn packet 0x09 clears columns
// only on dimension change in vanilla. Keys are WORLD-XZ chunk corners, not
// chunk indices. `columnCorner` preserved. Nothing is sent to server; only
// mineflayer's `columns` cache entries are removed. Current chunk, home/
// safePoint, passed protected points (incl. door #1036), verified safety,
// patch1-38, #231/drop/jump/#1036/home/!eat/BTW handshake are untouched.
// If not provable, leave entry. No `clearBlocks` server reset; no chunk reload
// invented. `clearBlocks`, `getLoadedChunks`, `pruneFarColumns`, `btwClearBlocks`.
{
  const blocksFile41 = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'blocks.js');
  if (fs.existsSync(blocksFile41)) {
    let b41 = fs.readFileSync(blocksFile41, 'utf8');
    let changed41 = 0;

    function replace41(anchor, replacement, marker) {
      if (b41.indexOf(marker || replacement) === -1 && b41.indexOf(anchor) !== -1) { b41 = b41.replace(anchor, replacement); changed41++; }
    }

    replace41(
      'function inject(bot) {\n  var columns = {};',
      'function inject(bot) {\n  var columns = {};\n  var btwClearBlocks = function() { columns = {}; return true; }; // patch41 local clear helper',
      'var btwClearBlocks'
    );

    // `columnKeyXZ` is verified global `x + "," + z`; don't guess other schemas.
    replace41(
      'function columnKeyXZ(x, z) {\n  return x + \',\' + z;\n}',
      `function columnKeyXZ(x, z) {
  return x + ',' + z;
}

function btwChunkKeyForPoint(point) { // patch41
  if (!point || !isFinite(point.x) || !isFinite(point.z)) return null;
  var worldX = Math.floor(point.x / 16) * 16;
  var worldZ = Math.floor(point.z / 16) * 16;
  return columnKeyXZ(worldX, worldZ);
}`,
      'function btwChunkKeyForPoint(point)'
    );

    const apiAnchor41 = '  bot.blockAt = blockAt;\n  bot._updateBlock = updateBlock;';
    const apiReplacement41 = `  bot.blockAt = blockAt;
  bot._updateBlock = updateBlock;

  // patch41 verified cache-only diagnostic + conservative pruning. No server
  // packets; no clearing server chunks; no touching home/current/protected.
  bot.clearBlocks = btwClearBlocks;
  bot.getLoadedChunks = function() {
    var loaded = [];
    for (var key in columns) {
      if (!Object.prototype.hasOwnProperty.call(columns, key)) continue;
      var parts = String(key).split(',').map(Number);
      if (parts.length !== 2 || !isFinite(parts[0]) || !isFinite(parts[1])) continue;
      loaded.push({
        key: key,
        columnCorner: new Vec3(parts[0], 0, parts[1]),
        x: parts[0], z: parts[1],
        chunkX: parts[0] / 16, chunkZ: parts[1] / 16,
        dimension: dimension == null ? null : dimension,
      });
    }
    return loaded;
  };
  bot.pruneFarColumns = function(maxRadius, center, protectPoints) {
    var radius = Number(maxRadius); if (!isFinite(radius) || radius < 0) return 0;
    var actualCenter = center || (bot.entity && bot.entity.position); if (!actualCenter || !isFinite(actualCenter.x) || !isFinite(actualCenter.z)) return 0;
    var protectedChunkKeys = {};
    function protectPoint(point) { var key = btwChunkKeyForPoint(point); if (key) protectedChunkKeys[key] = true; }
    protectPoint(actualCenter); protectPoint(bot.entity && bot.entity.position);
    protectPoint(bot.home); protectPoint(bot.safePoint); protectPoint(bot.homePoint); protectPoint(bot.safePoint);
    protectPoint(bot.forageDoor && bot.forageDoor.position ? bot.forageDoor.position : bot.forageDoor); // door #1036 if exposed
    protectPoint(bot.door && bot.door.position ? bot.door.position : bot.door);
    var extraProtected = Array.isArray(protectPoints) ? protectPoints : (protectPoints ? [protectPoints] : []);
    extraProtected.forEach(protectPoint); // home/#1036/user protected chunks
    var removed = 0;
    for (var key in columns) {
      if (!Object.prototype.hasOwnProperty.call(columns, key)) continue;
      if (protectedChunkKeys[key]) continue;
      var parts = String(key).split(',').map(Number);
      if (parts.length !== 2 || !isFinite(parts[0]) || !isFinite(parts[1])) continue; // unknown key: leave it
      if (parts[0] % 16 !== 0 || parts[1] % 16 !== 0) continue; // verified keys are 16-block world corners
      var chunkMinX = parts[0]; var chunkMaxX = parts[0] + 15;
      var chunkMinZ = parts[1]; var chunkMaxZ = parts[1] + 15;
      var closestX = Math.max(chunkMinX, Math.min(actualCenter.x, chunkMaxX));
      var closestZ = Math.max(chunkMinZ, Math.min(actualCenter.z, chunkMaxZ));
      var distance = Math.hypot(closestX - actualCenter.x, closestZ - actualCenter.z);
      if (distance > radius) { delete columns[key]; removed++; }
    }
    return removed;
  };`;

    replace41(apiAnchor41, apiReplacement41, 'bot.pruneFarColumns = function(maxRadius, center, protectPoints)');
    if (changed41) { fs.writeFileSync(blocksFile41, b41); applied += changed41; }
  }
}

// --- 42. mineflayer blocks: replace the target Add nibble, keep the other. ---
// Verified in node_modules/mineflayer/lib/plugins/blocks.js:
//   blockAt: lowNibble = loc.blockIndex % 2 === 0; nibble(byte, low) =
//     low ? byte & 0x0f : byte >> 4; blockType = type | (add << 8).
//   updateBlock merged Add with SWAPPED masks: `(oldAdd & 0x0f) | addNibble`
//   for EVEN (low nibble) and `(oldAdd & 0xf0) | addNibble` for ODD (high).
//   The OLD target nibble therefore survived by OR: server Block Change 0x35
//   type=17 (add nibble 0) on chewed oak #1010 left add=3 and blockAt returned
//   #785 = 0x311 = 17 | (3 << 8) instead of #17.
// Fix ONLY that merge: replace the target nibble, preserve the other:
//   even (low):  (oldAdd & 0xf0) | (addNibble & 0x0f)
//   odd (high):  (oldAdd & 0x0f) | ((addNibble & 0x0f) << 4)
// NOT touched: the separate metadata-nibble inconsistency at
// metadataBuffer.writeUInt8 (noted only), digBlockOnce, patch1-41.
{
  const blocksFile42 = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'blocks.js');
  if (fs.existsSync(blocksFile42)) {
    let b42 = fs.readFileSync(blocksFile42, 'utf8');
    const marker42 = 'patch42: replace the TARGET Add nibble';
    const anchor42 = `    var addNibble = (loc.blockIndex % 2 === 0) ? ((type >> 8) & 0x0f) : ((type >> 8) & 0x0f) << 4;
    var oldAdd = addBuffer.readUInt8(nibbleIndex);
    var mergedAdd = (loc.blockIndex % 2 === 0) ? (oldAdd & 0x0f) | addNibble : (oldAdd & 0xf0) | addNibble;`;
    const replacement42 = `    // patch42: replace the TARGET Add nibble, preserve the OTHER one.
    // Verified blockAt: even blockIndex = low nibble, odd blockIndex = high.
    var addNibble = (type >> 8) & 0x0f;
    var oldAdd = addBuffer.readUInt8(nibbleIndex);
    var mergedAdd = (loc.blockIndex % 2 === 0) ? (oldAdd & 0xf0) | (addNibble & 0x0f) : (oldAdd & 0x0f) | ((addNibble & 0x0f) << 4);`;
    if (b42.indexOf(marker42) === -1 && b42.indexOf(anchor42) !== -1) {
      b42 = b42.replace(anchor42, replacement42);
      fs.writeFileSync(blocksFile42, b42);
      applied++;
    }
  }
}

// --- 43. mineflayer-navigate: pulse jump (150 ms ON / 400 ms OFF) -------------
// Continuous jump (pressJump = targetUpOne || stuck) never leaves the ground and
// sticks at ledges. Pulse it instead: 150 ms ON, then 400 ms OFF. Patch36
// invariants (conditional jump only for +1/stuck, no drop/jump rollback) stay.
// jumpPulseUntil was declared but never assigned; jumpNextAt schedules the pulse.
{
  const navFile43 = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile43)) {
    let n43 = fs.readFileSync(navFile43, 'utf8');
    let changed43 = 0;
    const replace43 = (anchor, replacement, marker) => {
      if (n43.indexOf(marker) === -1 && n43.indexOf(anchor) !== -1) { n43 = n43.replace(anchor, replacement); changed43++; }
    };
    replace43(
      '    var jumpPulseUntil = 0;\n',
      '    var jumpPulseUntil = 0;\n    var jumpNextAt = 0; // patch43: jump pulse scheduler\n',
      'var jumpNextAt = 0; // patch43'
    );
    replace43(
      `      var pressJump = btwTargetUpOne || btwStuck;
      bot.setControlState('jump', pressJump);`,
      `      // BTW patch43: pulse jump 150 ms ON / 400 ms OFF, never continuous.
      var btwWantJump = btwTargetUpOne || btwStuck;
      if (!btwWantJump) { jumpPulseUntil = 0; jumpNextAt = 0; }
      else if (nowTick >= jumpNextAt) { jumpPulseUntil = nowTick + 150; jumpNextAt = nowTick + 150 + 400; }
      var pressJump = btwWantJump && nowTick < jumpPulseUntil;
      bot.setControlState('jump', pressJump);`,
      'BTW patch43: pulse jump'
    );
    if (changed43) { fs.writeFileSync(navFile43, n43); applied += changed43; }
  }
}

// --- 44. mineflayer-navigate: jump penalty (a jump costs more than a detour) --
// Jumping consumes hunger, so a +1 real jump must cost more than a flat detour.
// Not applied to descents/flat, not to half-block auto-steps (height 0.5,
// patch29), never in the heuristic, and water/lava 10000 stays untouched.
// Applied AFTER the trails x0.3 discount, alongside threat/jungle penalties.
{
  const navFile44 = path.join(__dirname, 'node_modules', 'mineflayer-navigate', 'index.js');
  if (fs.existsSync(navFile44)) {
    let n44 = fs.readFileSync(navFile44, 'utf8');
    let changed44 = 0;
    const replace44 = (anchor, replacement, marker) => {
      if (n44.indexOf(marker) === -1 && n44.indexOf(anchor) !== -1) { n44 = n44.replace(anchor, replacement); changed44++; }
    };
    replace44(
      'function distanceFuncWithTrails(nodeA, nodeB) {',
      'var BTW_JUMP_PENALTY = 1.0; // patch44: real jump costs more than a flat detour (hunger)\nfunction distanceFuncWithTrails(nodeA, nodeB) {',
      'var BTW_JUMP_PENALTY = 1.0; // patch44'
    );
    replace44(
      '  return btwDistance + (nodeB.threatPenalty || 0) + btwJunglePenalty + btwPoisonSpiderPenalty;',
      `  // BTW patch44: real +1 jump penalty AFTER the trails discount; half-block
  // floors (height 0.5) are auto-steps and stay free; descent/flat unchanged.
  if (btwDistance < 10000 && nodeB.point.y - nodeA.point.y > 0) {
    var btwFloorBlock = currentBot && typeof currentBot.blockAt === 'function' ? currentBot.blockAt(nodeB.point.floored()) : null;
    var btwFloorHeight = btwFloorBlock && btwFloorBlock.height != null ? Number(btwFloorBlock.height) : 1;
    if (btwFloorHeight > 0.5) btwDistance += BTW_JUMP_PENALTY;
  }
  return btwDistance + (nodeB.threatPenalty || 0) + btwJunglePenalty + btwPoisonSpiderPenalty;`,
      'BTW patch44: real +1 jump penalty'
    );
    if (changed44) { fs.writeFileSync(navFile44, n44); applied += changed44; }
  }
}

// --- 45. mineflayer blocks: BTW IDs default to FULL, explicit exception sets --
// Vanilla blocks.json ends at 158, so every BTW block is unknown: block.js sets
// boundingBox="empty", diggable=false. Marking solidity one ID at a time in
// index.js whack-a-moled (#1035, #1034, #1163...). Flip the default for the
// verified BTW ID ranges to FULL and keep exception sets.
// Precedence: NEVER_SOLID (empty) > HALF (block + height 0.5) > PASS (empty)
// > default FULL. Door #1036 stays non-solid and is handled specially.
{
  const blockJs45 = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'block.js');
  if (fs.existsSync(blockJs45)) {
    let b45 = fs.readFileSync(blockJs45, 'utf8');
    let changed45 = 0;

    if (b45.indexOf('BTW_DEFAULT_FULL') === -1) {
      const constSrc = [
        'var BTW_DEFAULT_FULL_RANGES = [[175,255],[1000,1163],[1165,1180],[1200,1230],[3031,3033],[3206,3208],[3307,3308]];',
        'var BTW_NEVER_SOLID = new Set([1036,1037,1051,1052,1177,1178,1157,247,177,245,1001,1040,193,194,227,1084,1085,1086,1058,1059,1060,1061,1062,1063,1064]);',
        'var BTW_PASS = new Set([181,213,235,236,241,251,1025,1026,1033,1046,1057,1068,1069,1089,1090,1091,1093,1094,1095,1096,1097,1098,1099,1100,1101,1102,1103,1104,1105,1106,1107,1108,1109,1110,1111,1112,1113,1158,1159,1160,1161,1173,1174,1175,1176,1224]);',
        'var BTW_HALF_EXTRA = new Set([208,217,1031,1200,1201,1202,1203]);',
        'function btwDefaultFull(type) {',
        '  for (var i = 0; i < BTW_DEFAULT_FULL_RANGES.length; i++) {',
        '    if (type >= BTW_DEFAULT_FULL_RANGES[i][0] && type <= BTW_DEFAULT_FULL_RANGES[i][1]) return true;',
        '  }',
        '  return false;',
        '}',
        '',
      ].join('\n');
      const fnAnchor = 'function Block(type, biomeId) {';
      if (b45.indexOf(fnAnchor) !== -1) {
        b45 = b45.replace(fnAnchor, constSrc + fnAnchor);
        changed45++;
      }
    }

    if (b45.indexOf('BTW_NEVER_SOLID.has(type)') === -1) {
      const policySrc = [
        '    if (BTW_PASSABLE_TORCH.has(type)) { /* keep empty/passable */ }',
        '    else if (BTW_NEVER_SOLID.has(type)) { this.boundingBox = "empty"; this.height = undefined; }',
        '    else if (BTW_HALF_BLOCKS.has(type) || BTW_HALF_EXTRA.has(type)) { this.boundingBox = "block"; this.height = 0.5; }',
        '    else if (!BTW_PASS.has(type) && btwDefaultFull(type)) { this.boundingBox = "block"; }',
      ].join('\n');
      const oneLiner = '    if (BTW_HALF_BLOCKS.has(type)) { this.boundingBox = "block"; this.height = 0.5; }';
      const torchThenHalf = '    if (BTW_PASSABLE_TORCH.has(type)) { /* keep empty/passable */ }\n    else if (BTW_HALF_BLOCKS.has(type)) { this.boundingBox = "block"; this.height = 0.5; }';
      if (b45.indexOf(torchThenHalf) !== -1) {
        b45 = b45.replace(torchThenHalf, policySrc);
        changed45++;
      } else if (b45.indexOf(oneLiner) !== -1) {
        b45 = b45.replace(oneLiner, policySrc);
        changed45++;
      } else {
        // Fallback for a block.js where patch29 could not insert its one-liner.
        // Requires the BTW_HALF_BLOCKS constant, otherwise patch29 will add
        // both on the next run.
        const elseAnchor = '    this.diggable = false;\n';
        if (b45.indexOf('var BTW_HALF_BLOCKS') !== -1 && b45.indexOf(elseAnchor) !== -1) {
          b45 = b45.replace(elseAnchor, elseAnchor + policySrc + '\n');
          changed45++;
        }
      }
    }

    if (changed45) { fs.writeFileSync(blockJs45, b45); applied += changed45; }
  }
}

// --- 38. physics.js: water ledge assist (unstuck in water) -----------------
{
  const f = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'physics.js');
  if (fs.existsSync(f)) {
    let p = fs.readFileSync(f, 'utf8');
    let changed = 0;
    if (p.indexOf('BTW patch: water ledge assist') === -1) {
      const oldJump = "  var jumpQueued = false;\n";
      const newJump = "  var jumpQueued = false;\n  // BTW patch: water ledge assist\n  var waterAssistTicks = 0;\n  var waterAssistLastPos = null;\n";
      if (p.indexOf(oldJump) !== -1) {
        p = p.replace(oldJump, newJump);
        changed++;
      }
    }
    if (p.indexOf('BTW patch: water ledge assist (tick)') === -1) {
      const oldInWater = "    physics.inWater = !!inWater;\n";
      const newInWater = [
        "    physics.inWater = !!inWater;",
        "    // BTW patch: water ledge assist (tick)",
        "    if (!inWater) { waterAssistTicks = 0; waterAssistLastPos = null; }",
        "    else {",
        "      var hasHoriz = controlState.forward || controlState.back || controlState.left || controlState.right;",
        "      if (hasHoriz) {",
        "        if (waterAssistLastPos) {",
        "          var wdx = pos.x - waterAssistLastPos.x, wdz = pos.z - waterAssistLastPos.z;",
        "          if (Math.sqrt(wdx*wdx + wdz*wdz) < 0.02) waterAssistTicks++;",
        "          else waterAssistTicks = 0;",
        "        } else { waterAssistTicks = 0; }",
        "        waterAssistLastPos = new Vec3(pos.x, pos.y, pos.z);",
        "        if (waterAssistTicks >= 2) { vel.y = Math.max(vel.y, 0.35); waterAssistTicks = 0; }",
        "      } else { waterAssistTicks = 0; waterAssistLastPos = null; }",
        "    }",
        ""
      ].join("\n");
      if (p.indexOf(oldInWater) !== -1) {
        p = p.replace(oldInWater, newInWater);
        changed++;
      }
    }
    if (changed) { fs.writeFileSync(f, p); applied += changed; }
  }
}

// --- 46. physics.js: inWater по блоку ног (подъём у бортика воды) ----------
// Вода #8/#9 определяется только телом (pos.y + 0.5): у бортика, когда тело
// выходит в воздух y=63, подъём vel.y = 2.0 прекращается и бот упирается в
// бортик высотой 1 блок. Учитываем блок на уровне ног (floor(pos.y)).
{
  const f = path.join(__dirname, 'node_modules', 'mineflayer', 'lib', 'plugins', 'physics.js');
  if (fs.existsSync(f)) {
    let p = fs.readFileSync(f, 'utf8');
    let changed = 0;
    const oldDetect = [
      '    var bodyBlock = bot.blockAt(new Vec3(Math.floor(pos.x), Math.floor(pos.y + 0.5), Math.floor(pos.z)));',
      '    var inWater = bodyBlock && (bodyBlock.type === 8 || bodyBlock.type === 9);',
    ].join('\n');
    const newDetect = [
      '    var bodyBlock = bot.blockAt(new Vec3(Math.floor(pos.x), Math.floor(pos.y + 0.5), Math.floor(pos.z)));',
      '    // BTW patch 46: inWater учитывает блок на уровне ног.',
      '    var feetBlock = bot.blockAt(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)));',
      '    var inWater = !!(bodyBlock && (bodyBlock.type === 8 || bodyBlock.type === 9))',
      '      || !!(feetBlock && (feetBlock.type === 8 || feetBlock.type === 9));',
    ].join('\n');
    if (p.indexOf(oldDetect) !== -1) {
      p = p.replace(oldDetect, newDetect);
      changed++;
    }
    if (changed) { fs.writeFileSync(f, p); applied += changed; }
  }
}

if (applied === 0) {
  console.log('Все патчи уже применены.');
} else {
  console.log(`Применено патчей: ${applied}. Пакеты BTW (0x15, 0xA7-0xAA) и чат модов теперь разбираются корректно.`);
}

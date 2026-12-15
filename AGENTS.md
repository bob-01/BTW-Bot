# BTWBot — автономный бот для Minecraft 1.6.4 / BTW CE 3.1.1

Краткие правила для агента, работающего с этим проектом.

## Дисциплина работы агента (Anti-Hallucination & Safety)

1. **Сначала чтение кода, потом выводы:** запрещено предполагать устройство функций в `node_modules` или сервере BTW. Перед предложением правки агент обязан прочитать целевой файл и указать точные строки/имена функций, на которых основан план.
2. **Гипотеза ≠ факт:** любые предположения об ID блоков/мобов, метаданных или физике BTW помечать как гипотезу и проверять одним безопасным диагностическим шагом (`!near`, лог `watch-*.log`, `dumps/`) до изменения боевой логики.
3. **Принцип одного атомарного шага:** не внедрять сложные режимы целиком за один проход. Разбивать задачу на проверяемые шаги: чтение данных -> движение -> одиночное действие -> цикл.
4. **Проверка побочных эффектов:** перед любой правкой явно перечислить, какие из уже работающих функций (ступени/молдинги `#231`, дверь `#1036`, возврат в `home.json`, `!eat`, BTW-хендшейк) она может задеть и как это предотвращено.
5. Любой скрипт или утилита диагностики при сохранении логов/дампов обязаны писать в logs/ или dumps/, даже если по умолчанию скрипт сохранял файл в текущую директорию

## Контекст и стек

- Бот подключается к LAN-миру UltimMC (инстанс `BTW3.1.1`) как `BTWBot`.
- Стек: `minecraft-protocol@0.11.6`, `mineflayer@1.0.0`, `mineflayer-navigate`.
  Это устаревшие версии; после `npm install` обязательно выполняется
  `postinstall → node patch.js`. **Без патчей бот не работает.**
- Цель — автономность: дневной выход/возврат через дверь и обход с сбором лута
  (этапы 1–2 сделаны). Радиус обхода `BOT_FORAGE_RADIUS` = 30.

## Жёсткие запреты

- **НЕ использовать API современного `mineflayer`** (1.8+ / Netty / VarInt).
  Протокол 78 — строго бинарный Big-Endian.
- **НЕ откатывать исправления из раздела «Что уже исправлено»**.
- **НЕ править `node_modules` вручную** без фиксации изменений в `patch.js`.
- **НЕ использовать `bot.writeRaw()`** для игровых пакетов — она обходит
  сериализатор и шифрование. Всегда использовать `bot.client.write()`.
- **НЕ менять логику пакетов «наугад»** при `disconnect.genericReason` и не
  выдумывать структуру неизвестных пакетов BTW (`0x90`, `0xA7`, `0xA9`, `0xFA` `btw|*`).

## Протокол защиты от регрессий (ОБЯЗАТЕЛЬНО перед любой правкой)

1. **Запрет на изменение контрактов старых патчей без явного разрешения:**
   - Перед изменением любого существующего патча (`patch.js`) агент ОБЯЗАН прочитать его описание в разделе «Что уже исправлено» и явно указать в ответе, какой инвариант мог бы пострадать и как он сохранён.
   - **Инвариант ступеней и полублоков (Патч №26):** на промежуточных узлах с перепадом `|ΔY| <= 1.0` (ступеньки, полублоки, молдинги `#231`) допуск по Y НЕ должен блокировать переход к следующему узлу при подъёме/спуске шагом. Проверка `|ΔY|` допустима только при спуске `> 1.0` блока или при падении.
   - **Запрет на «тупиковый стоп» вместо обхода в A*:** запрещено прерывать навигацию (`fall guard` / `stop`), если A* построил маршрут с обрывом. Опасные перепады (`drop >= 4` блоков) должны отсекаться **на этапе построения графа соседей A*** (не добавлять ребро в граф), чтобы A* сразу строил обходной путь, а не вёл бота к краю обрыва и бросал там. Safe drop `2–3` разрешён только патчем №36 при `hasExitFrom` / `isGoalPoint`.

2. **Правило локализации правок (Minimal Diff):**
   - Запрещено переписывать соседние патчи (`сужен патч №32` и т.п.) без запроса пользователя. Каждая новая правка оформляется отдельным атомарным патчем в конце `patch.js`.

3. **Обязательный регрессионный чек-лист после каждой правки:**
   - Агент не имеет права писать «Готово», пока не проверил по коду и логам сохранность всех базовых сценариев:
     1) Авто-шаг вверх и вниз по ступеням/молдингам (`!come` по лестнице без остановки);
     2) Обход обрывов > 3 блоков без обрыва маршрута; safe drop `1–3` + `drop>=4` check;
     3) Выход и возврат в укрытие `home.json` через дверь `#1036` (не вставая на крышу);
     4) Поедание еды `!eat` без кика.

4. **Обязательный прогон автотестов:**
   - После любой правки кода или `patch.js` запускать `npm test`
     (`node patch.js && node --test tests`). Задача не считается
     выполненной, если упал хотя бы один тест.
   - При добавлении любого нового патча или исправлении нового бага в будущем
     обязательно добавлять соответствующий тест-кейс в `tests/`, чтобы
     зафиксировать поведение навсегда.

## Артель субагентов (`.opencode/agents/`) — ОБЯЗАТЕЛЬНЫЙ КОНВЕЙЕР

При любой задаче на диагностику, багфикс или новую фичу главный агент в режиме `Build` **обязан** сам делегировать работу по цепочке субагентов (не правя код напрямую в обход конвейера):
1. **`@scout`** — диагностика логов и кода с цитатами и планом (без изменения файлов).
2. **`@builder`** — минимальная правка по отчёту `@scout`, новый тест в `tests/` и прогон `npm test`.
3. **`@reviewer`** — независимый аудит по `AGENTS.md` и запуск `npm test`. При вердикте `ВОЗВРАТ НА ДОРАБОТКУ` главный агент автоматически возвращает задачу `@builder` до получения статуса `ПРИНЯТО`.
   - **Проверка заглушек в тестах:** «Если в тесте используется заглушка, которая возвращает успех без проверки реальных ID пакетов/слотов из btwdec — отклоняй патч». `ok()`/моки/фейковые `client.write`/`clickWindow`/`equip`/`findSlot` не засчитываются, если тест не фиксирует правильные ID пакетов и слотов против `btwdec` / runtime-реестра (`btw-*.json`, `dumps/registry`, `mc164-protocol` / `btw-patches-and-packets`); source-ID BTW не считаются runtime-ID. Вердикт `ВОЗВРАТ НА ДОРАБОТКУ`.
4. **Живая проверка двери/навигации обязательна, мок-тестов недостаточно.** После любой правки навигации, двери `#1036`, укрытия `home.json` или огорода `@builder` обязан перезапустить `node watch.js`, а `@reviewer` — запустить `node scripts/verify-door-live.js` и приложить его вывод к вердикту:
   - код `0` (реальный проход «наружу → обратно» подтверждён статусом бота) — обязательное условие для `ПРИНЯТО`;
   - код `1` (провал в игре) — **`ПРИНЯТО` запрещено**, задача автоматически возвращается `@builder` вместе с выводом последних строк актуального `watch-*.log`;
   - код `2` (бот оффлайн) — `@reviewer` обязан честно написать: «Код и юнит-тесты проверены, но живой прогон `verify-door-live.js` не выполнен (бот оффлайн)», и не выдавать живое подтверждение за состоявшееся.

## Скиллы OpenCode (`.opencode/skills/`)

- При реализации сбора лута и автономных вылазок (Этап 2) загружай `btw-loot-foraging`.
- При правке пакетов, `patch.js`, `index.js` и работе с ID предметов/блоков загружай `btw-patches-and-packets`.
- При разборе логов `watch-*.log`, дампов `dumps/` и серверных ошибок загружай `btw-jvm-diagnostics`.
- При реализации и отладке режима выживания, планировщика (`scheduler.js`), контроля здоровья/голода, выбора еды, защиты от Gloom, фаз луны (`skills/moon.js`) и эвакуации в укрытие загружай `btw-survival`.

## Телеметрия и самодиагностика

- `telemetry.js` пишет JSON Lines в `logs/telemetry.jsonl` (append). При старте
  процесса (первый `startBot()`, до `createBot`) прошлый лог ротируется в
  `logs/telemetry_prev.jsonl` с перезаписью, затем начинается новый файл.
  Модуль стартует выключенным и включается только `sessionStart()` из
  `index.js`, поэтому `npm test` и юнит-тесты навыков боевой лог не трогают.
- Формат строки: `{ ts, session, type: "ACTION_START"|"ACTION_RESULT"|"EVENT",
  action, ok, reason, durationMs, stateDiff, ctx }`; у `ACTION_RESULT` есть ещё
  `state` — снапшот после действия (инвентарь id/count/name, food,
  saturation из `bot.foodSaturation`, health, position, timeOfDay/night,
  мобы в 15 блоках: name/distance/coords).
- `STATE_DIFF` содержит только реальные изменения: `added`/`removed`/
  `changed` (id, count, from/to/delta) и `food`/`saturation`/`health`.
  `{"empty": true}` = действие не изменило состояние (no progress).
- Обёрнуты реальные функции: `goTo`, `navigate.to`, `findApproachPos`,
  `digBlockFull`, `digBlockOnce` (обёртка на уровне вызова),
  `craft2x2`/`craftPointedStick`/`craftPointedStone`, `equipById`, `eat`,
  `fishOnce`, `collectLootOnce`. Обёртки сохраняют возврат `{ok,reason,data}`,
  async/callback-поведение и пробрасывают исключения; сам модуль телеметрии
  `patch.js` и `node_modules` не меняет (nav changes внесены отдельным patch36).
- EVENT `death`/`kicked`/`error`/`end` несут последние 10 действий
  (ring buffer), координаты, HP/еду/насыщение, время суток, мобов в 15 блоках,
  режим (auto/survival/forage), safePoint и autoGoal.
- **После каждого изменения кода или просьбы проверить бота:** сначала читать
  `logs/telemetry.jsonl` (при необходимости `logs/telemetry_prev.jsonl`),
  искать `ACTION_RESULT` с `ok:false`, `stateDiff.empty:true` и `reason`,
  затем чинить failed/no-progress сценарии. `watch-*.log` остаётся источником
  правды по кикам и рассинхрону парсера; телеметрия его не заменяет.

## Что уже исправлено (не откатывать!)

1. `patch.js`, патч №25: в схеме `0x0f` поля `cursorX/Y/Z` — `short`, не `byte`.
   Сервер читает `short / 32000` (6 байт); при 3 байтах был `Bad packet id 4`
   и кик при любом ПКМ.
2. `patch.js`, патч №26 (`mineflayer-navigate`):
   - промежуточные узлы A* сравниваются только по XZ (дробный Y после
     ступеньки иначе мешал «дойти» до узла → `obstructed`);
   - финальная цель учитывает Y с допуском 1.5 (иначе бот встаёт на крышу
     над подземным укрытием и говорит «Прибыл»);
   - `jump` отключён — игра сама поднимает на полублок/ступеньку при движении
     вперёд; непрерывный jump сбивал `onGround`;
   - `lookAt(..., true)` — мгновенный поворот;
   - таймаут узла 1500 → 2500 мс, событие `obstructed` несёт диагностику.
3. `index.js`: BTW-хендшейк — перехват `0xcc`, `difficulty + 10` (иначе
   `logged in without BTW installed`); `MC|Brand = vanilla` без ручного
   префикса длины (`byteArray16` сам пишет длину).
4. `mineflayer/lib/plugins/blocks.js`: чётный индекс полубайта = младший —
   дверь BTW читается как `#1036`, а не `#12 sand`.
5. `eatFood()` отправляет `0x10` и `0x0f` через `bot.client.write()`, а не
   `bot.writeRaw()`. `buildUseItem()` тоже исправлен на 6 байт курсора.
   `!eat` проверен: съел `Рыбная похлёбка ×2`, кика нет.
6. Карты ID/имен (`btw-item-names.json`, `btw-item-ids.json`,
   `btw-block-names.json`, `btw-food-ids.json`) получены из **рантайм-реестра**
   игры через java-агент `registrydump.jar` (дамп `dumps/registry-dump.txt`):
   839 предметов, 463 блока, 95 ID еды. Константы в JAR не совпадают с
   рантайм-ID (човдер: 22256 в JAR, 22512 в игре) — источник истины дамп/EMI.
7. Пакет `0x04` может приходить с `time=[-1,-1]` (long -1) — это «время не
   задано», а не `-23297`. Обработчик в `index.js` обнуляет `bot.time.day`,
   поэтому `state.night=false` и бот не застревает в «ночи» при солнце.
8. `patch.js`, патч №29: модовые ступени/молдинги BTW (в т.ч. `#231`) из
   `btw-block-names.json` получают `boundingBox = "block"` и `height = 0.5`
   в `mineflayer/lib/block.js`. Патч идемпотентен — строка вставляется один раз
   (иначе при повторных запусках `patch.js` копии накапливались).
9. `patch.js`, патч №30: скорость падает при низких HP/сытости, таймаут узла
   навигации 2500 мс делится на `physics.surfaceSpeed`.
10. `patch.js`, патч №31: `stepHeight = 0.5` (подъём без прыжка), плавучесть
    в воде `#8/#9`, множители скорости по блоку под ногами и vitals.
11. `patch.js`, патч №32: в A* отключены рёбра со спуском >1 блока при
    горизонтальном offset 2; вода в графе **разрешена** (бота спасает
    плавучесть, жёсткий запрет давал «Путь не нашёл» у водоёма).
12. `patch.js`, патч №33: защита от падений и тупиков в графе A*:
    - рёбра со спуском `drop >= 2` блоков (`pointE`, `pointF`, `pointS`)
      **не добавляются в граф** — A* сразу строит обход, без `fall guard`/`stop`;
    - спуск строго на 1 блок (`pointD`, `pointR`) разрешён только если из точки
      есть проходимый выход (`hasExitFrom`: ровный ход или спуск на 1 блок);
      исключение — сама конечная цель (`isGoalPoint`), в неё спускаться можно;
    - partial path (`tooFar`) не заканчивается в яме без выхода;
    - патч идемпотентен: все вставки защищены `indexOf(...) === -1`, повторный
      `npm test` не дублирует маркеры.
13. `patch.js`, патч №34: штраф за враждебных мобов в цене ребра A*.
    - `getNeighbors()` считает `threatPenalty` из `bot.navigate.threatPoints`
      (8 бл., +8 за моба, cap 30) и передаёт его в `new Node(point, water,
      penalty)`; `distanceFunc()` добавляет штраф **соседа** (`nodeB`), как того
      требует `a-star/index.js:59`;
    - `Node.toString()` не меняется — это hash A*, а не цена;
    - `index.js` обновляет `threatPoints` раз за monitor-тик из уже посчитанного
      `scanThreats`, только враждебные (через `isHostileMob`), без угроз — `[]`;
    - `lootDeps.isSafe` пересчитывается на вызов (`skills/nav-threat.js`), фильтр
      срабатывает в `skills/forage.js:73`;
    - `entityMoved`/`entitySpawn` перестраивают путь с дебаунсом 1.5 с, сохраняя
      `autoGoal.key` и цель через `stopAuto()` → `startAuto()`;
    - патч 33 (`hasExitFrom`/`isGoalPoint`/false-рёбра) и дверь `#1036` не тронуты.
14. `patch.js`, патч №36: расширение A* без отката патчей №26/32/33/34.
    - Проходимые без коллизии IDs: `31` tall grass, `37/38` flowers,
      `39/40` mushrooms, `6` saplings, `78` snow, `50` torches, `106` vines,
      `111` lily pads; `blocksToAvoid`, floor physical и head-clear checks
      сохраняются.
    - Диагональ `(dx,dz)` разрешена только если свободны оба ортогональных
      блока `(x+dx,z)` и `(x,z+dz)`; проверяются flat, +1 и safe drop 1–3.
    - Max climb `+1`. Safe descent `2–3` (отдельно от drop-1) добавлен по
      явному разрешению; `drop >= 4` запрещён. Патчи №32/№33 не откатываются:
      safe drop `2–3` требует `hasExitFrom(...)` или `isGoalPoint(...)`.
      Ограничение патча №33 «drop >= 2 не добавляются» действует только для
      неподтверждённых рёбер; добавленные патчем №36 safe drop 2–3 — исключение.
    - Движение: `nodeCenterOffset` уже ставит `x+0.5,z+0.5`, `forward` держится,
      `horizontalDelta` исправлен на `Math.hypot`. Патч №26 `jump=false`
      отменяется только патчем №36 по явному разрешению: jump только если
      цель `+1`, либо bot stuck (`horizontalDist > 0.1`, `lastXZSpeed < 0.05`,
      sample каждые 250 мс); непрерывный jump запрещён.
    - `trails.js` пишет `trails.json` (`version`, `points: [[x,y,z],...]`;
      key `x,floor(y),z`, x/z клеточные, сохраняются успешно пройденные
      клетки бота + всех мобов/животных; запись из monitor tick, flush раз в
      5 с; cap 50000; повреждённый JSON и fs-ошибки не роняют бота).
    - В A* `distanceFuncWithTrails` умножает стоимость ребра в уже пройденную
      клетку `nodeB` на `0.3`; вода/лава (`#8/#9/#10/#11` в клетке, над или
      под ней) дают максимальный штраф `10000`. Лава/огонь также может быть
      явно запрещена через `blocksToAvoid`. Базовый `distanceFunc`, `Node.toString`,
      threatPenalty #34 и `hasExitFrom` не меняются; hash `Node.toString` не
      зависит от цены. `patch.js` применяется к `node_modules` идемпотентно.
15. `patch.js`, патч №37: минимизировать jungle / poisonous JungleSpider.
    - BTW `JungleSpiderEntity` / `fcJungleSpider`, `entityType=240`, display
      name `Jungle Spider`; attack adds poison + hunger; `doesLightAffectAggessiveness=false`
      (день не защищает); `AreJungleSpidersNeutral` зависит от difficulty и не
      означает daytime safety. Spawn через leaf blocks.
    - `Jungle` / `JungleHills`, `Jungle` / `Jungle Edge`-style jungle/tropic
      names (`Jungle`, `JungleHills` подтверждены vanilla; дополнительные BTW
      названия матчатся `/jungle|tropic/`, без утверждения отдельного BTW biome):
      стоимость клетки `+12`.
    - `JungleSpider` (`mobTypeId===240`, `fcJungleSpider` / `jungleSpider`)
      в радиусе `12`: `+24`. Не `blocksToAvoid`, не hard reject; маршрут через
      jungle остаётся fallback, если дешевле нет. `trails` discount применяется
      только к base distance; `threatPenalty`, water/lava, patch33/34/36 не отменяются.
    - BTW `BTWBeaconEffects.JUNGLE_SPIDER_REPELLENT` существует; бот его не строит.
      Отдельный `!light`, освещение, защита от poison и recipe маяка не добавлены.
    - `collectLootOnce` (forage) конвертирует plain `floorPoint` `{x,y,z}` в
      `Vec3`, потому что `mineflayer-navigate` требует `end.floored()`; output
      `findNearestLoot`, `pointCtx`, blacklist keys и `{ok,reason,data}` не меняются.
    - `ensureWithinReach` (bootstrap) после `goTo` ждёт реальный `reachXZ <= maxReach`
      (`4.5`) до `reachTimeoutMs` (`15000`, injectable; `reachPollMs=100`, `sleep`),
      не проверяет reach мгновенно после synchronous `navigate.to`. `no_navigation`
      / `out_of_reach` остаются honest failures; `digBlockOnce`, `digBlockFull`,
      match.js/A*, `findApproachPos`, `goTo`, packet contracts не меняются.
16. `skills/movement.js`, патч №47: `findDryShore()` +1.
    - Поиск берега дополнительно сканирует `shorePy=py+1`, сохраняя `shorePy=py`;
      XZ-кольца `r=1..4` не меняются. `shorePy=py` выигрывает при равных
      `dist`, `fx`, `fz`; `shorePy=py+1` добавляется, `shorePy=py` не заменяется.
    - `below=(fx,shorePy-1,fz)`, `feet=(fx,shorePy,fz)`, `head=(fx,shorePy+1,fz)`;
      фильтры `boundingBox`, `WATER/LAVA`, `below/feet/head`, `no_dry_shore` сохранены.
    - `point=Vec3(fx+0.5, shorePy, fz+0.5)`; `point.y=shorePy`, не `py`.
      Output `fx`, `fz`, `py`, `point`, `ok/reason/data`, сортировка существующих
      кандидатов не ломаются; `shorePy=py`-кандидаты не удаляются.
    - `findDryShore` вызывается только из `obstructed` (water-escape ветка),
      затем вызывается `attemptJumpOutOfWater`; `waterEscape` — лог-префикс
      внутри `attemptJumpOutOfWater`, а не отдельная функция. Не переписывать
      `findDryShoreNearPlayer`, `!come`, `obstructed`, `attemptJumpOutOfWater`,
      `placeBlock`, `inWater`, `velY`, `stepHeight`,
      `tryStepUp`, `hasExitFrom`, `isGoalPoint`, patch26/31/32/33/34/36/38/45/46,
      match.js/A*, `BTW_PASSABLE_IDS`, `boundingBox`, `height`, `#231`, `#1036`,
      `home.json`, `!eat`, BTW handshake.
    - Тест `tests/patch47-find-dry-shore-plus-one.test.js`; `npm test`.
    - Живое подтверждение чистого shore +1 не выполнено; patch47 сам по себе
      не заявляется как полный фикс `water_escape_failed`. Patch48+49 отдельно
      дают живой shore +1 confirmed, но patch47 как самостоятельный патч так не
      заявляется.
17. `index.js`, патч №48: `waterEscape` trigger +1.
    - `obstructed` входит в water-escape, если `info.stuck`, либо
      `feet.type===8 || feet.type===9`, а `info.targetUpOne`. `stuck=false`
      + water + `targetUpOne` + shore +1 не блокируется отсутствием `stuck`.
    - Остальное сохранено: `stuck=true`, `stuck=false`, `feet`, `findDryShore`,
      `attemptJumpOutOfWater`, `shoreCenter`, `no_dry_shore`, `fallback`,
      `water_escape`, `water_escape_force`, `water_escape_fallback`,
      `obstructed_escape`, `obstructed_escape_water`, `water_escape_failed`,
      `trapped_no_exit`, `obstructedEscape`, `stuckKey`, `navTarget`, `autoGoal`,
      `navRoute`, `stopAuto`, `goTo`, `bot.lookAt`, `bot.clearControlStates`.
    - Не менять `findDryShore`, `attemptJumpOutOfWater`, `motionY`, `motionY=0.3`,
      `inWater`, `velY`, `stepHeight`, `tryStepUp`, `hasExitFrom`, `isGoalPoint`,
      `BTW_PASSABLE_IDS`, `placeBlock`, `match.js/A*`, `physics`, `mineflayer`.
    - Тест `tests/patch48-water-escape-trigger.test.js`; `npm test`.
18. `skills/movement.js`, патч №49: `Vec3` для `bot.lookAt`.
    - `attemptJumpOutOfWater.computeLookTarget` возвращает
      `new Vec3(lt.x, lt.y, lt.z)`, не plain `{x,y,z}`.
    - Реальный `mineflayer.bot.lookAt` требует `point.minus`; plain object
      бросает `point.minus is not a function`, `catch` пропускает `forward+jump`.
      `Vec3` уже импортирован; `x/y/z`, `yaw`, `pitch`, `shoreCenter`,
      `navTarget`, no-shore, `lt`, `lt2`, output `{ok,reason,data}` сохранены.
    - Не править `fallback`, `lt2`, `placeBlock`, `motionY`, `motionY=0.3`,
      `velY`, `inWater`, `xzSpeed`, `onGround`, `stepHeight`, `tryStepUp`,
      `hasExitFrom`, `isGoalPoint`, `bot.writeRaw`, packets.
    - Тест `tests/patch49-lookat-vec3.test.js`; `npm test`.
    - **Живой clean shore +1 test confirmed.** `!go 2095 63 1018`, `feet=#9`,
      `under=#12`, `targetUpOne`, `stuck=false`, `nextPoint=(2095,63,1018)`.
      `findDryShore` выбрал `(2096,63,1018)`; `waterEscape` attempt 1:
      `xzSpeed=4.270`, `onGround`/`feetIsDry`, no `water_escape_failed`,
      no `trapped_no_exit`, no `point.minus`, no `kicked`, no `no_chunk`;
      `waterEscape` success + `obstructed` outside-water. no `water_escape_failed`.
      `waterEscape diag` `f1`, `velY`, `xzSpeed`, `yaw`, `feetIsDry`,
      `onGround` проверялись в прогоне; `xzSpeed=4.270`. `pitch`, `inWater`
      отдельно не печатаются в `waterEscape diag`; подтверждён `feetIsDry`,
      `pitch` передаётся real `bot.lookAt`, а patch46 `inWater` не меняется.
      `verify-door-live` не нужен: дверь `#1036`, `home`, `safePoint`,
      `home.json`, shelter/forage не затронуты; `!eat`, `!come`, `!walk`, `!stop`,
      `!shelter`, `!forage`, `!invdump`, `!setsafe`, `!autoeat` не часть patch48/49.
      `#231`, `#1033`, `#1057`, `#12`, `#0`, `#9`, `#1`, `#3`, `#8`, `#10`, `#11`,
      safe drop `1–3`, `drop>=4`, cliffs `>3`, auto-step `+0.5`, `+1`,
      patch26/31/32/33/34/36/38/45/46/47, patch1-45 saved. `motionX`, `motionY`,
      `motionZ`, `var9`, `isOffsetPositionInLiquid`, `isCollidedHorizontally`,
      `motionY=0.3`, `end.floored`, `tempSafePoint`, BTW `Gloom`, `Injured`,
      `FatStatus`, `HungerStatus`, `HealthStatus`, `StatusEffect` separate.

## Структура важных файлов

- `index.js` — логика, команды, авто-режимы, хендшейк, дамп инвентаря.
- `patch.js` — постоянные патчи (`node_modules` перезаписываются при `npm install`).
- `client-patched.js` — устойчивый разбор входящих пакетов.
- `config.js`, `lan-port.js` — подключение и поиск LAN-порта.
- `home.json` — точка укрытия (`!setsafe`, задаётся внутри укрытия на нужной Y).
- `bot-command.txt` — канал команд через файл (**только UTF-8**, иначе кириллица
  доходит как `?..`); надёжнее — команды в игровой чат.
- `bot-heartbeat.json` — состояние, перезаписывается каждые 2 с в monitor loop.
- `bot-inventory.txt` / `bot-inventory.json` — полный дамп инвентаря по
  `!invdump` / `!инв` (в чат ничего не пишется).
- `dumps/` — MITM-дампы, stderr со stacktrace, `registry-dump.txt`.
- `watch-*.log` — логи запусков (последний актуальный).

## Команды

- `!eat` — поесть из любого слота (через `client.write`); `!autoeat` — переключает;
  `BOT_AUTO_EAT=1` включает авто-поедание.
- `!invdump` / `!инв` — записать инвентарь в файлы с ID, количеством и русскими именами.
- `!вкл` / `!выкл` / `!обход [вкл|выкл|статус]` — дневной выход из укрытия.
- `!огород` / `!garden [x y z|иди|N|статус|сброс]` — центр и радиус огорода
  (`garden.json`). `bot.players[username].entity` в 1.0.0 пусто, поэтому
  координаты задаются явно (из F3); `!огород иди` ведёт бота туда и сам ищет
  контейнер. ID семян из сундука у огорода — `garden-seeds.json`.
- `!честдамп [x y z]` / `!clickraw x y z dir` — дамп сундука в `bot-container.txt`.
  В mineflayer@1.0.0 слоты окна имеют поле `.type`, не `.id`; слоты 0–26 — сундук,
  36–44 — инвентарь игрока (не путать с содержимым сундука).
- `!help` — простой однострочный список.
- Диагностика: `!at <x y z>`, `!near [р]`, `!door [р]`, `!click`, `!clickraw`,
  `!air`, `!slot <n>`, `!hook`. `!send` / `!pkm` / `!setraw` raw modes disabled;
   game packets only `bot.client.write(id, params)`.

## Запуск и тест

```bat
node watch.js        # супервизор: ждёт LAN, запускает index.js, переподключает
npm run patch        # после npm install / при изменении node_modules
npm run check        # ping сервера
```

Для теста «дня» — `run-forage-test.cmd` (`BOT_SHELTER_DUSK=24000`,
`BOT_FORAGE_RETURN=24000`, `BOT_FORAGE_OUTSIDE_MS=12000`).

## Особые моменты

- A* `mineflayer-navigate` не умеет модовую дверь: выход/возврат идут прямым
  движением `lookAt + forward` на 1.6–1.8 с; дверь трогаем только если бот
  реально не сдвинулся (watchdog 200 мс / 700 мс).
- Перезапуск игры меняет LAN-порт — `lan-port.js` и `watch.js` подхватывают его сам.
- Приоритет ручных команд: `manualUntil` приостанавливает авто-режим на 30–60 с.

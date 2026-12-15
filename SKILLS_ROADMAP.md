# Карта навыков BTWBot

Документ фиксирует, какие навыки уже вынесены в атомарные модули, какие
остаются в зоне «дверь/A*», и какие модули планируются следующими.
Все функции навыков возвращают **единый контракт**
`{ ok: boolean, reason?: string, data?: any }`. `reason` обязателен при
`ok: false`; `data` — при `ok: true`.

## Группа А — реализовано в этом проходе

| Навык | Файл | Функции / контракт | Потребитель в `index.js` |
| --- | --- | --- | --- |
| survival | `skills/survival.js` | `classify`, `isHostileMob`, `scanThreats(bot, options)` → `data.threats / nearest / entities / approach / lastDist`. Житель `entityType=120`: profession 0..4 + без оружия + сближение < 2 циклов = мирный; profession ≥ 5, оружие в руке или 2 цикла сближения = враг. Неизвестные BTW-ID — враги. | Алиас `isHostileMob` в `onCommand`; `monitorTimer` (`dy <= 10`, радиус `DANGER_RADIUS`), `survivalTimer` (`dy <= 4`, `SURVIVAL_THREAT_RADIUS`, `trackApproach: true`). |
| inventory | `skills/inventory.js` | `isFood`, `equipById(bot, itemId)`, `hasFreeSlots(bot, minFree)`, `eatBestFood(bot, deps)`. ID еды — `btw-food-ids.json`; слоты `.type`; только `bot.client.write()` (`0x10` → `0x0f`, курсор 6 байт). | Алиасы `isFood` / `eatFood` в `onCommand`; `!eat`, `!autoeat`, авто-поедание в обоих таймерах, `!pkm`, `!invdump`. Гонки `eating`, `lastWarn.eat` остаются в `index.js` и передаются через `deps`. |
| blocks | `skills/blocks.js` | `findNearestBlock(bot, ids, radius, options)`, `useBlock(bot, pos, face, deps)`, `digBlockOnce(bot, pos, deps)`. `useBlock`: дистанция XZ ≤ 4.5, `0x0f` через `client.write`, `cursorX/Y/Z` = short/32000 (6 байт), анализируется `0x12`. | Прибытие к контейнеру (`pendingOpen`), огород, верстак для `!knit`, поиск сундука для `!честдамп`, `!open`. |
| chest | `skills/chest.js` | `readChestSlots(window, options)`, `storeItems(bot, chestPos, keepItemIds, deps)`. Слоты `0..26` — сундук, `36..44` — инвентарь (или `inventorySlotStart` окна); поле `.type`; сундук `#1035`. | Дампы `!честдамп` / огорода, поиск и перекладывание в `!take` / `!put`. |

### Документирующие навыки OpenCode (Группа А)

- `.opencode/skills/btw-survival/SKILL.md` — пороги HP/сытости, эвакуация, классификация `entityType=120`.
- `.opencode/skills/btw-actions/SKILL.md` — механики BTW, 20 TPS, конечные автоматы.
- `.opencode/skills/btw-resource-bot/SKILL.md` — стек 1.6.4 / protocol 78 и авто-reconnect.
- `.opencode/skills/mc164-protocol/SKILL.md` — Big-Endian, бинарные структуры пакетов.
- `.opencode/skills/btw-patches-and-packets/SKILL.md` — инварианты патчей №25/26/29–33, рантайм-ID.
- `.opencode/skills/btw-jvm-diagnostics/SKILL.md`, `.opencode/skills/mitm-debug/SKILL.md` — логи, дампы, `disconnect.genericReason`.

## Диагностические навыки — охота и рыбалка (авто-ветка НЕ включена)

| Навык | Файл | Функции / контракт | Потребитель в `index.js` |
| --- | --- | --- | --- |
| hunting | `skills/hunting.js` | `findPrey(bot, radius, homePos, options)` — ближайший `mobTypeId` 90..93 по XZ и dy; 95/120 и враждебные из `scanThreats`/`isHostileMob` отсекаются. **ГИПОТЕЗА: 90..93 и 95/120 — ванильные типы из `mineflayer/lib/plugins/entities.js:67-70`, НЕ ID рантайм-реестра (дамп содержит предметы/блоки, `mob-types.json` пуст); проверить `!mobs` / `!near` в игре.** `huntOnce(bot, options)` — `goTo`+`waitForArrival`, `equipById`, до 8 ударов `0x07 {user,target,leftClick:true}` с интервалом 550 мс, перед каждым ударом `scanThreats` → `ok:false reason:'угроза'`, подбор через `collectLootOnce`. Экспортирует `waitForArrival` (переиспользуется рыбалкой). | `huntDeps` и команды `!охота` / `!hunt` после `!loot`; `manualUntil` 30 с. |
| fishing | `skills/fishing.js` | `fishOnce(bot, waterStandPos, options)` — вода 8/9, `goTo` к stand-off и отказ при неподтверждённом прибытии, удочка #346 (`options.baitRodId` #22541 — ГИПОТЕЗА, по умолчанию выключена), заброс `0x10`+`0x0f` (курсор short, 6 байт), поплавок по `0x17 type===90` / `objectType==='fishingFloat'`, рывок по `0x1c raw×5/32000`, таймаут 35 с, подсечка (ГИПОТЕЗА) через `0x07` (`hookMode:'useEntity'`, `hookLeftClick` по умолчанию true) или через повторный `0x0f` (`'useItem'`), подбор улова, `dispose()` подписок и таймера во всех путях. | `fishingDeps` и команды `!рыбалка` / `!fish [x y z]`; `manualUntil` 35 с. |

ГИПОТЕЗЫ (не применяются как факты, нужна живая проверка):
1. Типы мобов 90..93 (и 95/120) как свинья/овца/корова/курица/волк/житель — ванильные значения из `entities.js`, в BTW не подтверждены; проверить `!mobs` / `!near` в игре.
2. Отдельный bait-предмет и «удочка с наживкой» #22541 как обязательное условие.
3. Порог рывка `biteVelocityThreshold` (дефолт 0.05 бл./тик) — эвристика без живой проверки.
4. **Подсечка:** ни сам факт, что это `0x07`, ни значение `leftClick` в BTW не доказаны. В этом стеке `useOn()`/`mount()` = `useEntity(target,false)`, `attack()` = `useEntity(target,true)` (`entities.js:345-348`, `:367-372`); дефолт `hookLeftClick:true` — лишь отправная точка, переопределяется параметром. Повторный `0x0f` (`hookMode:'useItem'`) — тоже альтернатива-гипотеза.

## Группа Б — НЕ трогать в этом проходе

| Область | Файл / строки | Контракт (сохраняется без изменений) |
| --- | --- | --- |
| Дверь `#1036` | `door-controller.js` целиком; `index.js` 653–891, команда `!door` | `createDoorTransit`, `forageExit`, `doorGeometry`, `sideOfDoor`, `DOOR_OPEN_REACH`: проход через дверь прямым движением, watchdog 200/700 мс, A* в проём не пускать. |
| A* | `patch.js` патчи №26/32/33; `mineflayer-navigate` | Промежуточные узлы сравниваются по XZ, допуск финальной цели по Y 1.5; рёбра `drop >= 2` не добавляются в граф; спуск на 1 блок только при наличии выхода; water разрешена. |
| Навигация | `index.js` 456–466 (`navBlacklist`), обёртка `bot.navigate.to` | `blockNavGoal` / `isNavGoalBlocked`; `lastNavStopReason` подавляет ложный `arrived`. |
| Корм/лут | `index.js` 2471–2615 | `lootNear`, `randomForagePoint`, фазы `forage_*`, возврат до сумерек. |
| Документация | `.opencode/skills/btw-loot-foraging/SKILL.md` | Этап 2: поиск `EntityItem` и возврат в укрытие. |

## Планируемые навыки (пока НЕ созданы)

| Навык | Файл | Планируемые функции | Контракт / зависимость |
| --- | --- | --- | --- |
| farming | `skills/farming.js` | `planGarden(garden)`, `tillAndPlant(bot, plot)`, `harvestPlot(bot, plot)` | Проверка `#1035` и семян из `garden-seeds.json`; движения только через Группу Б; результат `{ok, reason, data:{planned, done, remaining}}`. |
| crafting | `skills/crafting.js` | `findRecipe(bot, itemId)`, `craftOnce(bot, recipeId)` | Расширяет текущий `craftKnitting` (спицы `22321` + шерсть `2295` → `22322`); использует `skills/inventory.js` и окно верстака. |
| entities | `skills/entities.js` | `describeEntity(entity)`, `pickUpNearest(bot, radius)` | Расширяет `skills/survival.js`: `EntityItem` не угроза; уникальные ID BTW только из рантайм-реестра. |
| gathering | `skills/gathering.js` | `scanResources(bot, ids, radius)`, `harvestOnce(bot, target)` | Использует `skills/blocks.js` (`findNearestBlock`, `digBlockOnce`), `maxReach = 4.5`, без `writeRaw`. |
| social | `skills/social.js` | `say(bot, text)`, `replyTo(player, command)` | Буфер чата без спама (канал `bot-command.txt` только UTF-8), приоритет `manualUntil`. |

Каждый новый модуль добавляется с тестом в `tests/*.test.js` и проверяется
через `npm test` (`node patch.js && node --test tests`).

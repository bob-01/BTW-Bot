# BTW CE 3.1.1 / Minecraft 1.6.4 — findings

Дата: 2026-12-08. Источники: декомпиляция `btwce-3.1.1.jar` (`btwdec`), runtime-реестры
(`btw-item-ids.json`, `btw-item-names.json`, `btw-block-names.json`), живой `watch`-лог,
телеметрия. Метки: **Verified** = подтверждено кодом/логом; **Hypothesis** = не доказано.

## 1. Runtime IDs (source of truth)

| ID | Registry name | Meaning |
|---:|---|---|
| 17 | Дерево | vanilla log block; metadata 0-3 species, 12-15 stumps |
| 18 | Листва | vanilla leaves |
| 211 | Кровавая листва | blood wood leaves |
| 212 | Кровавое дерево | blood wood log |
| 280 | Древко | Shaft (`class_1069.field_4212`) |
| 275 | Каменный топор | Stone Axe (`field_4363`) |
| 271 | Деревянный топор | Wooden Axe |
| 22565 | Кол | Pointy Stick (ChiselItemWood) |
| 22566 | Камень | loose rock / `BTWItems.stone`, meta 0-2 |
| 22567 | Резец | Sharp Stone (ChiselItemStone) |
| 22613 | Loose White Stone Rock | `BTWItems.whiteStone` |
| 287 | Нить | vanilla String |
| 22606 | Жила | Sinew |
| 486 | Пенька | Hemp Fiber |
| 22569 | Ручное сверло | Hand Drill (`firePlough`) |
| 22570 | Лучковое сверло | Bow Drill (needs strings) |
| 259 | Огниво | Flint and Steel |

**Verified:** BTW source IDs are internal IDs; runtime IDs differ (e.g. `BTWItems.pointyStick`
= source `22309`, runtime `22565`; block item registration uses `blockID - 256`). Always use
the runtime registry for the bot.

## 2. Tree blocks

**Verified:**
- Natural trunks: `#17` metadata 0-3 and blood wood `#212` (`BTWTags.logs`,
  `TreeGrowers.java:20-24`). `#17` metadata 12-15 are stumps, not full logs.
- Leaves: `#18` metadata 0-3 and `#211` (`BTWTags.leaves`).
- `#17` metadata 4-7 (and 8-11) are the same wood species with variant bits
  (`SawRecipeList.java:21-24`), but conversion to chewed log / Shaft for 4-7 is
  **Hypothesis** (not proven); the Shaft filter stays 0-3.
- `#212` blood wood has no chewed-log counterpart, so it cannot yield Shaft
  (`BTWBlocks.java:700-704`). Do not use it as a Shaft source.
- `#1163` `LooseSparseGrassBlock extends FallingFullBlock` — a solid block. The 1.6.4
  client table gives it `boundingBox = "empty"` because it is not registered, so
  client physics has no support. `#1794` is unknown (not in any registry).

## 3. Early-game Shaft/tool chain

**Verified source facts:**
- `ChewedLogBlock.convertBlock` ejects 1 Shaft at damage 1 and 1 at damage 3; damage 2
  ejects sawdust; a stump-chewed-log gives only sawdust (`ChewedLogBlock.java:148-175`).
  So one chewed log can give **two Shafts**.
- Pointy Stick: shapeless `1x Shaft -> 1` (`CraftingRecipeList.java:111`).
- Sharp Stone: shapeless `1x loose rock -> 1` (`:112`).
- Loose rocks: `#22566` meta 0-2 + `#22613` (`BTWTags.java:369`).
- Pointy Stick on stone yields loose stone (`RoughStoneBlock.java:79-83`;
  EMI also lists `#1` stone).
- Stone Axe `#275`: `1 handle + 2 loose rocks + optional strings`; strings are required
  only when `CanMakeEasyStoneTools == false` (`CraftingRecipeList.java:153,157`).
  Default is `false` (`DifficultyParam.java:18`); Classic sets `true`. The server value
  can be read from the `btw|DF` custom payload (not implemented by the bot yet).
- Strings = `String #287` + `Sinew #22606` + `Hemp Fiber #486` (`BTWTags.java:402-403`).
- Durability: Pointy Stick = 2 uses (`ChiselItemWood.java:16`), Sharp Stone = 8 uses
  (`ChiselItemStone.java:22`).
- Campfire: 4 Shafts (`CraftingRecipeList.java:120`). Hand Drill `#22569` = 2 Shafts
  (`firePlough`, `:118`). Bow Drill `#22570` also needs strings (`:119`).

**Live/user-verified:**
- Holding LMB continuously on a trunk converts `#17:meta` -> chewed log and drops bark,
  sawdust and Shaft. After bark, keep holding about 12 s more.
- Empty hand is sufficient for the whole sequence; one block can give two Shafts.
- The bot collected Shafts live with long continuous holds (~50 s per block until a
  Shaft), e.g. `drops=bark:1,shaft:1`.

**Bot fix (`collectShaftsFromLog`, patchless `skills/bootstrap.js`, tested):**
- The empty-hand hold no longer waits out `noProgressMs=30 s` once the trunk is a
  chewed log (`#1010`/`#3206-#3208`). If a verified chisel is still usable
  (Sharp Stone `#22567` `toolUsesLeft>0`, else Pointy Stick `#22565`), the observer
  stops immediately with `stopReason='chewed_ready'`; the existing chewed-log
  phase equips the best chisel and works the SAME point. With no chisel, the
  original no-progress behavior is unchanged. Regression test:
  `tests/bootstrap-chewed-log-sequence.test.js`. Full `npm test`: 413/413.

**Hypothesis / open:**
- The exact condition that advances chewed-log damage 0 -> 1 -> 3 is not proven. Our
  hand-rolled hold, long holds, swing, side face and `bot.dig` did not advance damage
  past 0 in tests; a later long hold did yield Shafts. More stage logging is needed.
- Whether `status 2` between stages, swing animation, or face is the deciding factor
  is still unproven.

## 4. Client / parser findings

- **`#785 = 0x311 = 17 | (3 << 8)`** was a stale Add-nibble merge in mineflayer
  `updateBlock`: it OR-ed the old nibble instead of replacing the target nibble.
  Patch 42 fixes it. Chunk masks and offsets were correct; it was not a shifted buffer.
- **Verified:** `0x35 Block Change` carries block ID as `short` (`protocol.js:289-295`).
- **Open:** metadata nibble write/read inconsistency in the same `updateBlock`
  (writes high nibble for even index, reads low).
- **Verified:** `0x08` is Update Health; absolute position is `0x0D`.

## 5. Known open issues

- Chunk stream desync: `noChunkMs > 0`, `под ногами #?`, repeated «чанки не загружены
  (расхождение потока)». Scout: first desync follows death/respawn, correlated with a
  garbage `0x08` HP (`1.6e-42`), empty-reason `0xFF` kicks and a thousands-block
  `0x0D` position jump. `client-patched.js` does not validate `0x08`; `0x09` clears
  columns only on dimension change; `chunkCount` never decreases on unload. Proposed:
  validate/drop garbage `0x08` (no resync), guard huge `0x0D` jumps until the target
  chunk loads, and add packet-ring diagnostics. Restart temporarily resyncs.
- `goTo` returns `ok:true` immediately after launch (`movement.js:340`), not after
  arrival; `arrived` can be a partial path. `goToWithTimeout` is the honest variant,
  but it still trusts `arrived` without checking final distance.
- Item pickup: nearby object entities are tracked, but `collectLootOnce` often takes
  none; item entity fields are not exposed in logs.
- Position rubber-band / HP drops: `0x0D` corrections or entity packets are a hypothesis;
  raw packet logging is needed.
- `blocksToAvoid` includes leaves; target-block checks must not reuse the navigation
  avoid list blindly.

## 6. Safety notes

- Never treat unknown extended IDs as passable just because `boundingBox === "empty"`;
  that is the default for unknown blocks.
- Campfire (`#1013` unlit, `#1014` small, `#1015` medium, `#1016` large): only
  medium/large (`fireLevel > 1`) spread fire, 5% per tick via
  `checkForFireSpreadFromLocation` (`CampfireTileEntity.java:108-109`). The exact
  radius is **not provable**: `class_137` (FireBlock) is missing from `btwdec`.
  Conservative rule: non-flammable floor/walls/roof; no wood, leaves, planks,
  cloth, crops or wicker within 4 blocks horizontally and none above. Dirt
  shelter IDs `[3,1011,1012,206]` are non-flammable by their BTW classes; wooden
  door `#1036`, wooden mouldings, chest, workbench and bed are flammable
  (`5,20`), leaves are `30,60`, wicker/crops are extreme/high. Rain prevents
  ignition and can extinguish. An unlit campfire is safe as an item; placed
  unlit it can still catch fire from nearby fire (60% chance,
  `CampfireBlock.java:241-246`). A pre-light scan must reject any flammable or
  unknown block and report coordinates/IDs.
- Fall safety: `drop >= 4` is not added to the A* graph; safe drop 2-3 only with an exit
  or as the goal.

## 7. Live chain status (2026-12-08)

**Verified live:**
- Empty-hand continuous hold on `#17` converts it to a chewed log and drops bark; long
  holds (~50 s) produced Shafts. Three Shafts were collected from a trunk column.
- Sharp Stone (`#22567`, chisel, 8 uses) on a chewed log produced an additional Shaft:
  `chewed: tool=22567 ... shafts=0->1`.
- Pointy Stick (`#22565`, 2 uses) and Sharp Stone were both present in the bot inventory
  at different points.
- `#1` smooth stone did **not** convert in a 10 s Sharp Stone hold. `#1027` Rough Stone
  is the source-verified `convertBlock` target; live `#1027` conversion is still pending.
- The inventory 2x2 crafting grid works manually with the ingredient in the bottom-left
  slot; the result is taken by shift-click or LMB drag.
- `!slot 36` used to crash (`setQuickBarSlot` assert `< 9`); fixed.

**Not yet working end-to-end:**
- Full chain to Stone Axe / work stump / campfire is not complete.
- `out_of_reach` on stone targets, a second Shaft from the same block, and loot on the
  far side of a trunk were intermittent.
- `gatherStoneAxeMaterials` is wired behind `BOT_MATERIAL_CHAIN=1` but has not completed
  a live run.

## 8. Crafting window notes

- Window 0 slots: `0` result, `1` TL, `2` TR, `3` BL, `4` BR.
- mineflayer's inventory cache is predictive; server `0x67/0x68` is authoritative. A
  placement can be accepted locally and then reverted by the server.
- `clickWindow` waits for `0x6A`; the transaction queue can mark older clicks accepted
  without their own confirmation.
- Do not probe the result slot without evidence; if probing, bound it to one click and
  check cursor/slot0 through `0x67`.
- Shift-click on the result (button 0, mode 1) is the manual method and should be tried
  first.

## 9. `!come` into a pit (2026-12-08)

**Verified from a live log:**
- `!come` path reported `макс. спуск 0`; the bot then fell physically to `y=63.8` while the
  next node was `y=67` (`dY=3.23`, `jump=true`, `stuck=true`, `onGround=false`,
  `velY=-4.78`), got `obstructed` and could not leave the pit.
- `isGoalPoint` bypasses `hasExitFrom` for descents 1-3 (`patch.js:1450/1473/1687/1724`),
  contradicting the agreement "never descend where you cannot climb out", even for the
  goal.
- `hasExitFrom` only checks a horizontal exit; it does not prove the bot can climb back
  to the original level.

**Fix plan:** require a verified exit/climb-back for the goal too; bounded BFS (<=24)
from the exit that can reach `y >= original`; a trapped guard on `obstructed` with
`velY<0`/`onGround=false`; log the floor blocks. Regression tests: 3-deep pit goal gets
no edge, a pit with stairs gets an edge, `#231`/safe drop behavior preserved.

## 10. BTW block registry и политика solidity (patch45, 2026-12-08)

**Verified by source + runtime registry:**
- `BTWBlocks.instantiateModBlocks()` (`BTWBlocks.java:604-894`) assigns exactly **300**
  runtime block IDs, and they match `btw-block-names.json` for IDs `>=175` one-to-one:
  `[[175,255],[1000,1163],[1165,1180],[1200,1230],[3031,3033],[3206,3208],[3307,3308]]`.
  Unused IDs: `1164`, `1181-1199`, `1231-3030`, `3034-3205`, `3209-3306`, `3309+`.
  IDs `<175` are vanilla; they are not part of the BTW policy.
- `mineflayer/lib/enums/blocks.json` ends at vanilla ID **158**. Every BTW block used to
  hit the unknown branch in `block.js` and get `boundingBox = "empty"`, `diggable=false`.
  The old `BTW_HALF_BLOCKS` was a name heuristic, so missing IDs surfaced one by one
  (`#1035`, `#1034`, `#1163`, ...).
- Fixed in **patch45**: for the BTW ranges the default is now `boundingBox = "block"`
  (FULL). Explicit exceptions:
  - `NEVER_SOLID` (keep empty): `#1036` wooden door, `#1037` web, `#1051/#1052` ladders,
    `#1177/#1178/#1157` bed/bedrolls, `#247` axle, `#177` axle power source, `#245` rope,
    `#1001` placed shaft, `#1040` placed tool, `#193/#194` stakes, `#227` platform,
    `#1084-1086` panes, `#1058-1062` placed buckets, `#1063/#1064` milk fluids;
  - `HALF` (block + height 0.5): existing patch29 set plus `#208`, `#217`, `#1031`,
    `#1200-1203`;
  - `PASS` (keep empty): crops/plants/saplings `#241`, `#1089-1096`, `#1158-1161`,
    `#1173`, torches `#181`, `#1025`, `#1026`, `#1033`, `#1057`, `#251`, ash `#1046`,
    rails `#235/#236`, ore chunks `#1068/#1069`, candles `#1097-1113`, placed pebbles
    `#1174-1176`, `#1224`; `#213` aesthetic vegetation.
- `#1035` chest is fully solid enough for navigation (vanilla chest height 0.875);
  `#1034` workbench full; both also forced solid by `index.js` `BTW_SOLID_HAZARDS`.
- Campfires `#1013-1016`: `CampfireBlock.method_454()` returns `null`, i.e. **no
  collision**; the bot still marks them solid in `BTW_SOLID_HAZARDS` deliberately as a
  hazard-avoidance hack. Do not stand in a lit campfire; patch45 does not change this.
- `#785` is a legitimate `redMushroomCap` (`BTWBlocks.java:785`); the old `#17 | (3<<8)`
  reading was a stale Add-nibble bug, fixed by patch42, not a fake block.
- `PlacedStoneBlock` (`#1174-1176`, `#1224`) is a `ClusterBlock` with height 0.1875
  (`PlacedStoneBlock.java:148-150`) and has no full collision; it stays PASS.
- **Live pit survey** (`!near 8`, bot at `2097,66,1032`): `#1163` = `bbox=block`,
  `#1057` torch = `bbox=empty`, water `#8/#9` = `empty`. A base survey at
  `home 704,65,-2651` is still pending.

**Hypothesis / open:** ~40 `FULL?` classes without explicit bounds overrides (turntable,
saw, pulley, millstone, ...) are treated as FULL; the live base survey is the check.
Metadata-dependent `AestheticOpaque/NonOpaque` (`#215/#216`) shapes are not proven.

# BTW CE 3.1.1 achievements

Источник: `btwdec/btw/achievement/BTWAchievements.java`, `api/achievement/AchievementProvider.java`,
`AchievementEvents`, `AchievementEventDispatcher`, `AchievementHandler`, `DataSyncManager`.
Метки: **Verified** по коду; порядок шагов зависит от дерева `parents`.

## Как устроены

- Каждое достижение — ванильный `class_814` с `name = btw:<id>`, иконкой, GUI-координатами,
  классом события, предикатом и `parents` (`BTWAchievements.java:255-257`,
  `AchievementProvider.java:30-97`).
- Табы: `getting_started`, `iron_age`, `automation`, `end_game`, `extras`
  (`BTWAchievements.java:69-73`).
- События проверяются диспетчером; при срабатывании предикат проверяется и достижение
  пишется в данные игрока (`AchievementEventDispatcher.java:37-53`).
- **Хранение серверное:** `AchievementHandler.java:19-23`; синк клиенту через
  `btw|PDS` (`DataSyncManager.java:32,182-199`) и ванильный statistic `0xC8`.
- **Бот пока достижения не видит:** `index.js:439` слушает `0xFA`, но парсит только
  `|VC`-каналы (`index.js:399-440`). Нужен разбор `btw|PDS` и/или `0xC8`.

## Эпохи и ключевая цепочка

### Early Game (`getting_started`)

`find_shaft` → `craft_pointy_stick` → `craft_sharp_stone` → `find_string` →
`craft_stone_axe` → `find_logs` → `craft_gear` → `craft_stone_pickaxe` →
`craft_iron_ingot` → `iron_age`.

Параллельные ветки: `craft_wooden_club`, `craft_fire_plough` → `craft_campfire` →
`cook_meat`; `craft_knitting_needles` → `craft_wool_knit` → `equip_wool_armor`;
`craft_bow_drill`; `craft_stone_shovel` → `craft_wet_bricks` → `dry_bricks` →
`craft_oven` → `smelt_iron` → `craft_iron_chisel` → `make_work_stump`.

### Mechanical (`iron_age`)

`iron_age` → железные инструменты → `craft_planks` → `craft_sail` → `craft_windmill`
→ `craft_saw`; параллельно `craft_cauldron` + `find_dung` → `craft_tanned_leather`;
далее `craft_hopper`, `craft_turntable` → `craft_bellows`, `spin_pottery`.

### Nether / Crucible

`find_obsidian` → `enter_nether` → `find_blaze_rod` / `make_hellfire_dust` →
`craft_hibachi` → `stoke_fire` → `craft_crucible` → `craft_urn` → `craft_soul_urn`.

### Automation / End Game

`craft_piston` → `make_packed_earth`; `cure_villager` → торговля → черепа →
`summon_wither` → `killed_wither` → `crafted_beacon`; `find_dormant_soulforge` →
`convert_soulforge` → `convert_eyes_of_ender` → `enter_end` → `killed_dragon` →
`craft_steel` → `craft_infernal_enchanter` → `max_steel_beacon`.

### Extras

Отдельное дерево possession (`possess_entity` и производные) и секретные достижения;
в автономную цепочку не входят.

## Текущий прогресс

Живой прогон: **2 Shaft, кора**, нет Pointy Stick / Sharp Stone / Stone Axe.
Следующий достижимый шаг по дереву:

1. `craft_pointy_stick` (`1 Shaft -> 1 Pointy Stick`).
2. `craft_sharp_stone` (`1 loose rock -> 1 Sharp Stone`).
3. `find_string` (паутина + Sharp Stone).
4. `craft_stone_axe` (`1 handle + 2 loose rocks [+1 string]`).
5. `find_logs`.

## Что нужно боту

- [ ] Парсить `btw|PDS` (zlib NBT) и/или `0xC8`, отдавать `getUnlocked()`.
- [ ] Маппинг achievement id → читаемое имя/условие.
- [ ] Сверять текущее дерево с `docs/btw-findings.md` и логировать следующий достижимый шаг.

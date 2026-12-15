# TODO

## In progress
- [ ] `@builder` (fresh session, current model): fix `@reviewer` gaps for `collectShaftsFromLog` — tests for `maxLegs` default 8 / explicit Infinity, `hand_not_empty` + `unequip`, `shafts_not_collected`; minor comment/`shaftsTarget`/`exploreForWood` fixes; run `npm test`.
- [ ] `@scout`: verified sources for String / Sinew / Hemp Fiber for `Stone Axe`.

## Ready designs (scout completed, implementation queued)
- [ ] Bounded exploration for `searchResource`: finite start-chain budget (suggest `8` legs / `90 s`, explicit values win), no-progress detector with sector shift, skip blocked water/lava waypoints. Keep `logRadius` behavior.
- [x] Jump-hunger penalty: `BTW_JUMP_PENALTY=1.0`, only real upward jumps, after `trails` discount (patch44; tests in `jump-penalty.test.js`).
- [ ] String for Stone Axe: prefer cobweb (`#30` legacy / `#1037` BTW) + Sharp Stone (`#22567`) → String `#287`; add `#1037` to the block enum and a dig timeout before using `bot.dig` (otherwise hang); verify exact drop. Spider kill / sinew / hemp are later fallbacks.

## Queued
- [x] `#1163` (`LooseSparseGrassBlock extends FallingFullBlock`) marked solid (`BTW_SOLID_HAZARDS`); live `!near 8` confirms `bbox=block`. Still to do: live `!come` from the pit on the new code.
- [ ] Safe unequip for `!start` when the hand holds food/bowl: move to an empty hotbar/inventory slot, never toss; then retry shaft collection.
- [ ] Melon retry throttle/early-exit: stop repeating `melon: арбузный цикл в navBlacklist` every ~10 s when no garden/saw is configured.
- [ ] Persist `!autoeat` across restarts via config/state file (or `BOT_AUTO_EAT`), with tests.
- [ ] Bounded stuck watchdog: on `obstructed`/`noPath`, blacklist node/edge and rebuild once; max 2–3 retries, then honest `no_progress`; no blind jump/dig.
- [ ] World snapshot in telemetry/heartbeat: nearby blocks, mobs, water/lava, compact inventory.
- [ ] `digVerified(bot, point, expectedDropIds)`: post-action check by block change + expected inventory delta; micro-pickup around the point before reporting success; `no_state_change` otherwise.
- [ ] Audit remaining plain-object `bot.blockAt({x,y,z})` calls (builder flagged `isSafeSpotCell`) → `Vec3`, with regression tests.
- [ ] Trunk access through leaves: if a trunk is found but `#18` leaves block the approach, clear only the blocking leaves by hand (bounded, safe), never treat leaves as a Shaft source and never make leaves globally passable.
- [ ] Shaft pickup: `!near 8` tracks 5 object entities near the tree but `collectLootOnce` takes none. Expose `objectType`/item id/count/position and rejection reason; use arrival-checked navigation (not launch-ok `goTo`); consider loot radius 8.
- [ ] Craft root cause: fix diagnostic field names (`q.action`, `params.action`, `params.item`), never probe slot 0 blindly (only with `0x67` evidence), distinguish `probe_took_result`, verify source slot against last server `0x67/0x68` before clicking, and add tests for stale source / probe-take / revert.
- [ ] Chewed-log two-shaft guard test: after 1st Shaft loot, return to the same target point, do NOT `tried.add`, stop at the 2nd Shaft, and assert no extra hold after 2.
- [ ] Durability-aware tool chain: `gatherStoneAxeMaterials` wired behind `BOT_MATERIAL_CHAIN=1`; unit tests green. Live full chain (2 Shafts -> Pointy Stick -> stone -> Sharp Stone -> Stone Axe) still not demonstrated; previous stall: `#1027` 15–16 blocks away gave `out_of_reach`/`no_navigation`.
- [ ] Night campfire in shelter: 4 Shafts -> campfire (`CraftingRecipeList.java:120` verified); 2 Shafts -> Hand Drill `#22569` (`firePlough` `:118`); use Hand Drill to light. Verify in-game ignition and never light an open fire.
- [ ] Campfire fire-spread safety: analysis DONE (see `docs/btw-findings.md`). Implement the pre-light scan: 4-block conservative clearance, reject flammable/unknown blocks, require non-flammable floor/walls/roof, abort with coordinates/IDs.
- [ ] `updateBlock` Add-nibble merge: target nibble is replaced, the other one kept (patch42, `patch42-add-nibble.test.js`; `#785` is a real `redMushroomCap`, not an artifact).
- [ ] Audit the metadata nibble write/read inconsistency (source vs Add) separately.
- [ ] `socket.write` intercept logs encrypted buffers and false-matches `data[0] === 0x0f` (1/256 of writes). Move the `blockPlaceOverride` check to `client.write` (pre-encryption) or drop the socket-level override; the log noise (`[intercept] socket.write 0x0f raw`) is not a real use-block.
- [ ] BTW solidity policy (patch45 in progress): full `BTW_IDS` = 300 IDs from `BTWBlocks.instantiateModBlocks()` = `[[175,255],[1000,1163],[1165,1180],[1200,1230],[3031,3033],[3206,3208],[3307,3308]]`, matches `btw-block-names.json` exactly. Default FULL with explicit NEVER_SOLID/HALF/PASS sets; `!near` now prints `bbox/height`. Live pit survey: `#1163 block`, `#1057 empty`; base survey still needed. Never mark `#1036`/`#1037`/plants as solid.
- [ ] Chunk desync after respawn: validate/drop garbage `0x08` without resync (builder in progress), guard `0x0D` jumps >512 blocks until the target chunk loads, add packet-ring diagnostics and chunk-unload logging.

## Audits
- [ ] Death/respawn: confirm every transient saved place / nav cache is cleared; keep `home`, `safePoint`, `home.json`.

## Live verification (bot online, `watch.js` + `index.js` restarted 21:56 with `!near` bbox code)
- [ ] `!start` trunk/Shaft chain; `!come` from the `#1163` pit; `!go`; `!eat`; `verify-door-live.js` must exit `0` before any `ПРИНЯТО`.
- [ ] Base `!near 8` survey on the új patch45 code (bootstrap at `home 704,65,-2651`) and check `#1036` stays `bbox=empty`.

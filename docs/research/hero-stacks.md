# Research: hero and item stacks survey (`#38` follow-up)

**Date:** 2026-11-29 · **Source:** standard 6v6 reference replay `129738985.dem` (build `6839`, 2,640 s; 12 heroes), probed with `crates/replay/examples/stack_probe.rs` and cross-referenced against local pack `6864-upgrades` (`pack.json` + `data/abilities.json`), `crates/replay/src/parse_hero.rs` (`OwnStacks`, `effects`), and `crates/replay/src/modifiers.rs` (`ICON_MODIFIERS`, 450 tokens from client `6860`).

## Summary

- `stack_probe` emitted **149 rows** with `max_stack > 0`: **126 `side == "on"`** rows (28 distinct modifiers) and **23 `side == "by"`** rows (13 distinct modifiers).
- Because `stack_probe.rs` records `side == "on"` whenever a modifier's `parent` is a hero pawn regardless of `caster`, those 126 rows split cleanly into:
  - **24 self-applied rows (15 distinct modifiers)** across **3 hero signature abilities**, **8 shop items**, and **1 generic engine modifier** (`modifier_speed_boost`, `ability == 0`).
  - **102 target-received rows (13 distinct modifiers)** matching the exact 13 modifiers in `side == "by"`.
- **Coverage by `parse_hero.rs::OwnStacks` (`Player.stacks`, format 10):** captures **all 11 gameplay self-stacking abilities/items** (3 hero abilities + 8 shop items). The only dropped `side == "on"` self-modifier is `modifier_speed_boost` (`3201350425`, `ability == 0`). Paired watcher+buff modifiers on the same item (`Escalating Resilience`, `Siphon Bullets`, `Spirit Snatch`) collapse cleanly to one `stacks` series via `OwnStacks`'s per-`(player, ability)` live max.
- **Coverage by `parse_hero.rs` `effects` (`ICON_MODIFIERS`):** captures **8 of 13** target-applied (`side == "by"`) stacking modifiers as peak-only intervals (`TD-47`). The other **5** are hidden (`!ICON_MODIFIERS`) and untracked (`Rat Swarm` linger, `Card Trick` diamond debuff, `Spirit Rend` debuff, `Spirit Snatch` debuff, and internal `modifier_delayed_apply`).
- **Backlog heroes played in `129738985.dem` with zero stacking modifiers:** both **Apollo** (`77`, `Flawless Advance`) and **Mirage** (`52`, `Fire Scarabs`) played in `129738985.dem` and emitted zero `stack_count > 0` modifiers for those abilities. The remaining **11** backlog heroes (out of **32** playable release heroes absent from `129738985.dem`) still need replays where they are played.

## 1. Roster of `129738985.dem` (12 of 44 release heroes)

| Hero ID | Hero | Signature abilities (pack `6864-upgrades`) |
|---:|---|---|
| 1 | Infernus | Napalm (`491391007`), Flame Dash (`3516947824`), Afterburn (`1593133799`), Concussive Combustion (`1142270357`) |
| 6 | Abrams | Siphon Life (`4072270083`), Shoulder Charge (`2824119765`), Infernal Resilience (`715762406`), Seismic Impact (`509856396`) |
| 7 | Wraith | Card Trick (`1999680326`), Project Mind (`4147641675`), Full Auto (`1842576017`), Telekinesis (`2981692841`) |
| 13 | Haze | Sleep Dagger (`2948410412`), Smoke Bomb (`2414191464`), Fixation (`1080948381`), Bullet Dance (`731943444`) |
| 35 | Viscous | Splatter (`3247040238`), The Cube (`3788152387`), Puddle Punch (`1020817390`), Goo Ball (`4206531918`) |
| 52 | Mirage | Fire Scarabs (`3733594387`), Dust Devil (`1336069669`), Djinn's Mark (`2221949202`), Traveler (`2604653402`) |
| 65 | Venator | Consecrating Grenade (`911307831`), Gutshot (`1764146857`), Hex-Lined Snap Trap (`11154161`), Ira Domini (`2918874166`) |
| 77 | Apollo | Disengaging Sigil (`725153709`), Riposte (`2006773718`), Flawless Advance (`147493976`), Itani Lo Sahn (`494112189`) |
| 78 | Deadman Danny | Strix Salvo (`2603013853`), Chimera Mk1 (`1904698842`), Jettison Fuel (`374042410`), Close The Deal (`1026127931`) |
| 81 | Celeste | Light Eater (`3443575800`), Dazzling Trick (`1950738949`), Radiant Daggers (`1011349580`), Shining Wonder (`2590796390`) |
| 84 | Rat King | Scrap Grenade (`3002308408`), Rat Swarm (`3681399397`), Royal Pestments (`690412829`), Rule, Ratannia! (`1627989937`) |
| 87 | Nurse Harrow | Leech Therapy (`267712790`), Wretched Vapors (`3621314027`), Healing Needles (`683490631`), Lurking Terrors (`3427093887`) |

## 2. Self-applied (`side == "on"`) stacking modifiers

`parse_hero.rs::OwnStacks` records any `ActiveModifiers` entry with `ability_subclass != 0` and `caster == parent` (regardless of `ICON_MODIFIERS`), taking the maximum live `stack_count` per `(player, ability_subclass)`.

### 2.1 Hero signature abilities (3 of 3 captured in `stacks`)

| Hero | Ability (`token`) | Modifier (`token`) | Applied | Max / Cap | Minute samples | In `ICON_MODIFIERS` | Captured by mapcro |
|---|---|---|---:|---:|---:|:---:|---|
| Nurse Harrow (`87`) | Leech Therapy (`267712790`) | `ability_nurse_leech_therapy/modifier_nurse_leech_therapy_stack_bonus` (`2546652437`) | 1 | 18 / 0 | 44 | No | **Yes (`stacks`)** — permanent hidden modifier |
| Celeste (`81`) | Radiant Daggers (`1011349580`) | `ability_unicorn_luminousstrike/luminous_strike_buff` (`3069008640`) | 19 | 6 / 6 | 40 | No | **Yes (`stacks`)** |
| Rat King (`84`) | Royal Pestments (`690412829`) | `ability_ratking_ratarmor/ratking_armor_caster` (`1002816744`) | 50 | 7 / 0 | 39 | No | **Yes (`stacks`)** |

### 2.2 Shop items (8 of 8 items / 11 modifiers captured in `stacks`)

| Item (`token`) | Modifier (`token`) | Heroes (`applied`, `max/cap`, `mins`) | In `ICON_MODIFIERS` | Captured by mapcro |
|---|---|---|:---:|---|
| Berserker (`1414319208`) | `upgrade_berserker/.../modifier_berserker_damage_stack` (`385019051`) | Abrams (`8`, `10/10`, `8`), Apollo (`21`, `10/10`, `11`), Rat King (`28`, `10/10`, `21`) | No | **Yes (`stacks`)** |
| Spellslinger (`2221211450`) | `upgrade_enchanted_holsters/.../modifier_enchanted_holsters_buff` (`1558222561`) | Venator (`7`, `6/6`, `5`), Celeste (`9`, `6/6`, `13`) | No | **Yes (`stacks`)** |
| Glass Cannon (`365620721`) | `upgrade_glass_cannon/modifier_glass_cannon_kill_bonus` (`3487517232`) | Rat King (`1`, `1/8`, `5`) | No | **Yes (`stacks`)** |
| Mystic Regeneration (`1439347412`) | `upgrade_mystic_regeneration/notification` (`4127390711`) | Mirage (`50`, `3/6`, `44`) | No | **Yes (`stacks`)** |
| Escalating Resilience (`2463960640`) | `upgrade_reinforcing_casings/modifier_reinforcing_casings` (`1192802906`) | Rat King (`1`, `30/30`, `23`) | No | **Yes (`stacks`)** — paired watcher + armor stack collapsed by max |
| Escalating Resilience (`2463960640`) | `upgrade_reinforcing_casings/.../armor_stack_modifier` (`4236863800`) | Rat King (`11`, `30/30`, `21`) | No | **Yes (`stacks`)** (same item token) |
| Siphon Bullets (`1282141666`) | `upgrade_siphon_bullets/.../modifier_siphon_bullets_watcher` (`3935045565`) | Haze (`1`, `847/0`, `2`), Mirage (`1`, `369/0`, `2`), Venator (`2`, `728/0`, `10`), Rat King (`1`, `806/0`, `15`) | No | **Yes (`stacks`)** — values are health gained, not hit count; collapsed with `health_gain` |
| Siphon Bullets (`1282141666`) | `upgrade_siphon_bullets/.../modifier_siphon_bullets_health_gain` (`4254461659`) | Haze (`5`, `847/9999`, `4`), Mirage (`7`, `369/9999`, `3`), Venator (`28`, `728/9999`, `14`), Rat King (`35`, `806/9999`, `15`) | **Yes** (`siphon_bullets`) | **Yes (`stacks` + `effects`)** |
| Spirit Snatch (`3190916303`) | `upgrade_spirit_snatch/modifier_spirit_snatch` (`854783055`) | Viscous (`1`, `500/0`, `30`) | No | **Yes (`stacks`)** — values are spirit power units (`100` per proc), collapsed with `buff` |
| Spirit Snatch (`3190916303`) | `upgrade_spirit_snatch/.../modifier_upgrade_spirit_snatch_buff` (`3314975800`) | Viscous (`30`, `500/600`, `22`) | No | **Yes (`stacks`)** (same item token) |
| Split Shot (`3647584222`) | `upgrade_split_shot/modifier_splitshot_weapon_damage` (`574169640`) | Deadman Danny (`1`, `2/5`, `0`) | No | **Yes (`stacks`)** |

### 2.3 Dropped or probe-artifact `side == "on"` entries

- **`modifier_speed_boost` (`3201350425`, `ability == 0`)** on Rat King (`applied 1`, `max 2 / 0`, `0` minute ticks): **dropped** by `OwnStacks` because `ability_subclass == 0` (no owning ability or item), and absent from `ICON_MODIFIERS`.
- **`modifier_delayed_apply` (`2450912777`)**: appears on all 12 heroes on `side == "on"` with `max = 2, max_max = 6`, showing `ability = 2678489038` (`Hollow Point`) on 7 heroes and `800008313` (`Crushing Fists`) on 5 heroes. This is a `stack_probe` key-collision artifact: `stack_probe.rs` keys by `(side, hero, mod_id)` and latches the first `ability_subclass` observed, whereas `modifier_delayed_apply` is an engine delay wrapper shared by `Hollow Point` (0-stack self-modifier) and `Crushing Fists` (target-applied debuff with `max_max = 6`, confirmed by `side == "by"` having only `Crushing Fists`). `parse_hero.rs::OwnStacks` ignores enemy-applied `Crushing Fists` (`caster != parent`) and emits nothing for 0-stack `Hollow Point`.

## 3. Target-applied (`side == "by"`) stacking modifiers

`parse_hero.rs` records a target-applied modifier only if its token is in `ICON_MODIFIERS`, storing it in `Player.effects` with the **peak** `stack_count` reached during that application (`TD-47`, not the count at time `t`). Hidden target-applied modifiers (`!ICON_MODIFIERS`) are not stored anywhere.

### 3.1 Hero signature abilities (7 modifiers; 5 tracked in `effects`, 2 untracked)

| Caster | Ability (`token`) | Modifier (`token`) | Applied | Max / Cap | In `ICON_MODIFIERS` | Tracking status |
|---|---|---|---:|---:|:---:|---|
| Haze (`13`) | Fixation (`1080948381`) | `ability_stacking_damage/modifier_passive_haze_stacking_damage` (`637809255`) | 121 | 80 / 80 | **Yes** (`fixated`) | `effects` (peak-only, `TD-47`) |
| Mirage (`52`) | Djinn's Mark (`2221949202`) | `mirage_sand_phantom/.../modifier_mirage_sand_phantom_passive_victim` (`498235616`) | 48 | 4 / 5 | **Yes** (`sand_phantom_passive_victim`) | `effects` (peak-only, `TD-47`) |
| Deadman Danny (`78`) | Jettison Fuel (`374042410`) | `ability_deadpack_flamethrower/resist_reduction` (`661977342`) | 40 | 25 / 25 | **Yes** (`bullet_armor_down`) | `effects` (peak-only, `TD-47`) |
| Deadman Danny (`78`) | Strix Salvo (`2603013853`) | `ability_deadpack_chargeblast/coated` (`4020660910`) | 74 | 3 / 0 | **Yes** (`deadpack_coated`) | `effects` (peak-only, `TD-47`) |
| Rat King (`84`) | Rat Swarm (`3681399397`) | `ability_ratking_ratnibble/.../ratking_nibble_armor_total` (`4282781372`) | 74 | 68 / 68 | **Yes** (pack icon) | `effects` (peak-only, `TD-47`) |
| Rat King (`84`) | Rat Swarm (`3681399397`) | `ability_ratking_ratnibble/.../ratking_nibble_enemy_linger` (`2631319695`) | 64 | 34 / 34 | No | **Hidden / untracked** |
| Wraith (`7`) | Card Trick (`1999680326`) | `citadel_ability_card_toss/diamond_card_debuff` (`706019578`) | 17 | 1 / 20 | No | **Hidden / untracked** |

### 3.2 Shop items (6 modifiers across 16 caster rows; 3 tracked in `effects`, 3 untracked)

| Item (`token`) | Modifier (`token`) | Casters (`applied`, `max/cap`) | In `ICON_MODIFIERS` | Tracking status |
|---|---|---|:---:|---|
| Escalating Exposure (`3005970438`) | `upgrade_escalating_exposure/.../modifier_debuff` (`3916934033`) | Infernus (`31`, `12/12`), Wraith (`16`, `6/12`), Mirage (`13`, `12/12`), Celeste (`27`, `10/12`) | **Yes** (`escalating_exposure`) | `effects` (peak-only, `TD-47`) |
| Crushing Fists (`800008313`) | `upgrade_crushing_fists/.../modifier_crushing_fists_debuff` (`897434492`) | Abrams (`7`, `6/6`), Viscous (`43`, `6/6`), Apollo (`31`, `6/6`) | **Yes** (`bullet_armor_reduction`) | `effects` (peak-only, `TD-47`) |
| Crushing Fists (`800008313`) | `modifier_delayed_apply` (`2450912777`) | Abrams (`7`, `2/6`), Viscous (`43`, `2/6`), Apollo (`31`, `2/6`) | No | **Hidden / untracked** (internal delay wrapper) |
| Siphon Bullets (`1282141666`) | `upgrade_siphon_bullets/.../modifier_siphon_bullets_health_loss` (`2951084240`) | Haze (`14`, `410/9999`), Mirage (`8`, `267/9999`), Venator (`38`, `518/9999`), Rat King (`34`, `806/9999`) | **Yes** (`siphon_bullets`) | `effects` (peak-only, `TD-47`; values are health lost) |
| Spirit Rend (`4075861416`) | `upgrade_spellslinger_headshots/modifier_spellslinger_headshots_debuff` (`2283592999`) | Infernus (`28`, `3/4`) | No | **Hidden / untracked** |
| Spirit Snatch (`3190916303`) | `upgrade_spirit_snatch/.../modifier_upgrade_spirit_snatch_debuff` (`767603304`) | Viscous (`53`, `100/600`) | No | **Hidden / untracked** (values are spirit stolen) |

## 4. Remaining gaps from `docs/backlog.md` ("Own stacks: the rest")

### 4.1 Played in `129738985.dem` with no `stack_count > 0` modifier

Both heroes below were present for the full 44-minute match in `129738985.dem`, yet `stack_probe` recorded **no** `stack_count > 0` modifier (neither `on` nor `by`) for their flagged abilities:

- **Apollo (`77`) — `Flawless Advance` (`147493976`, `ability_fencer_lunge`)**: pack `abilities.json` defines `dashmodifier` (`226781735`) and `uirecast` (`1502130995`), neither carrying a `stack_count > 0` in `ActiveModifiers`. If Flawless Advance tracks stacks/charges at runtime, it does not do so via `CModifierTableEntry.stack_count` (likely an ability entity field or `m_iRemainingCharges`).
- **Mirage (`52`) — `Fire Scarabs` (`3733594387`, `mirage_fire_beetles`)**: pack `abilities.json` defines `mirage_fire_beetles/modifier_mirage_fire_scarabs_health_loss` (`4190723746`), which never reported `stack_count > 0` in `129738985.dem` (likely separate 0-stack modifier instances per scarab or an ability counter).

### 4.2 Backlog candidates absent from `129738985.dem` (11 heroes)

Run `examples/stack_probe.rs` on standard 6v6 replays containing these heroes to verify whether each keeps its counter in a self-applied modifier's `stack_count` (already captured by `OwnStacks`) or in an ability/stat-viewer field (missed today):

| Hero ID | Hero | Ability / properties to verify (`docs/backlog.md`) | Ability token(s) |
|---:|---|---|---|
| 3 | Vindicta | Assassinate (per-kill bonus) | `775377419` (`citadel_ability_hornet_snipe`) |
| 10 | Paradox | Kinetic Carbine (charge / stacks) | `1128670012` (`citadel_ability_chrono_kinetic_carbine`) |
| 16 | Calico | Ava | `1009029159` (`ability_nano_catform`) |
| 17 | Grey Talon | Guided Owl (per-kill spirit bonus) | `3242902780` (`ability_guided_arrow`) |
| 25 | Warden | Last Stand (per-kill bonus) | `2702908623` (`ability_warden_riot_protocol`) |
| 31 | Lash | Death Slam (lock-on count) | `397010810` (`citadel_ability_lash_ultimate`) |
| 63 | Mina | Rake (per-kill bonus), Nox Nostra (`BonusBatsCurrent_label`) | `193508101` (`ability_vampirebat_steallife`), `3379486147` (`ability_vampirebat_batswarm`) |
| 80 | Silver | Slam Fire, Lycan Curse | `1385849824` (`ability_werewolf_unloadgun`), `515791019` (`ability_werewolf_transformation`) |
| 85 | Solomon | Develop Queen | `1389230689` (`ability_chessmaster_queen`) |
| 86 | Violet | Still Life ("Sketches Collected:"), Living Ink | `3612874202` (`ability_artist_tether`), `836615329` (`ability_artist_homingbrush`) |
| 88 | Baba | Threadsap, Feed The Birds | `1282689113` (`ability_baba_bubbling_brew`), `299875845` (`ability_baba_ultimate_2`) |

### 4.3 Other playable release heroes absent from `129738985.dem` (21 heroes)

Not yet surveyed by `stack_probe` (including known target-stackers from `docs/backlog.md` such as Lady Geist, Vyper, Graves, Shiv, and Pocket, plus Bebop's Sticky Bomb stacks if present):

Bebop (`15`), Billy (`72`), Drifter (`64`), Dynamo (`11`), Graves (`76`), Holliday (`14`), Ivy (`20`), Kelvin (`12`), Lady Geist (`4`), McGinnis (`8`), Mo & Krill (`18`), Paige (`67`), Pocket (`50`), Rem (`79`), Seven (`2`), Shiv (`19`), Sinclair (`60`), The Doorman (`69`), Victor (`66`), Vyper (`58`), Yamato (`27`).

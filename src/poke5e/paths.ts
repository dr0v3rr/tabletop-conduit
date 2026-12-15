// poke5e trainer paths — what each one actually does to the trainer and their Pokémon.
//
// poke5e stores only a standard path's NAME and the current count of its resource (`path_resource`);
// it applies none of the effects (no proficiencies, speeds, STAB or roll bonuses) and doesn't store
// the choices some features ask for. So Conduit works them out here from the trainer row, the rules
// edition and the player's choices (kept in Conduit's own store), and the sheet folds them into rolls.
//
// Effects come in kinds:
//   - always on: folded into the numbers (Ace Trainer's +1 attack/damage, Type Master's STAB …)
//   - chosen once: same, after the player picks (Researcher 2018's WIS or INT, Max Potential …)
//   - spend a use: the path's resource, written back to poke5e (Battle Dice, Shadow Points …)
//   - per roll / per turn: actions and short-lived boosts the sheet offers (Cheerleader, Spirit …)
//   - stat changes poke5e leaves to the player: proficiencies are raised to at least what the path
//     grants (safe to repeat); additive ones (speed, +1 ability, STAB) are skipped when the player
//     says they've already entered them on poke5e (`statsOnPoke5e`).
// Story-only features (breeding, Disciplined Strikes …) are shown as text and nothing else.

import { PATHS_2018, PATHS_2024, type PathDef, type PathStats } from "./path-data";
import { SPEC_TYPES } from "./specializations";

export type Edition = "2018" | "2024";
export const PATH_LEVELS = [2, 5, 9, 15] as const;
type Lvl = (typeof PATH_LEVELS)[number];
type Ab = "str" | "dex" | "con" | "int" | "wis" | "cha";

/** Choices a path asks for that poke5e doesn't store, kept per trainer by Conduit. */
export type PathChoices = {
  statsOnPoke5e?: boolean; // the path's additive stat changes are already entered on poke5e
  researcherStat?: "wis" | "int"; // Researcher 2018 (2): add WIS or INT to Pokémon skill checks
  maxPotential?: "speed" | "str" | "dex" | "con"; // Ace Trainer 2018 (9)
  tacticalMastery?: Ab; // Ace Trainer 2024 (9)
  storingPowerType?: string; // Type Master (9): the specialization type its Pokémon resist
  partnerPokemonId?: number; // Ranger 2024 (9): today's partner Pokémon
  manyFaces?: string; // Hobbyist 2018 (9): "<path name>|<2|5|9>" borrowed from another path
  skillSwitchFeat?: string; // Hobbyist 2018 (15): today's feat for every Pokémon
};

export const ABILITY_KEYS: Ab[] = ["str", "dex", "con", "int", "wis", "cha"];
const COL: Record<Ab, string> = { str: "strength", dex: "dexterity", con: "constitution", int: "intelligence", wis: "wisdom", cha: "charisma" };
const modOf = (score: unknown) => Math.floor(((Number(score) || 10) - 10) / 2);
const pbFor = (level: number) => 2 + Math.floor((Math.max(1, level) - 1) / 4);

/** Every path under an edition. */
export function pathList(edition: Edition): PathDef[] {
  return edition === "2018" ? PATHS_2018 : PATHS_2024;
}

/** The standard path a trainer row names, or undefined (no path, or a custom one). */
export function pathDef(name: string, edition: Edition): PathDef | undefined {
  const n = String(name || "").trim().toLowerCase();
  return n ? pathList(edition).find((p) => p.name.toLowerCase() === n) : undefined;
}

/** The trainer numbers a path reads (level, proficiency bonus, ability modifiers). */
export function trainerStats(row: any): PathStats {
  const level = Math.max(1, Number(row?.level) || 1);
  const out = { level, pb: pbFor(level) } as PathStats;
  for (const a of ABILITY_KEYS) out[a] = modOf(row?.[COL[a]]);
  return out;
}

/** The features the trainer has: their own path's features up to their level, plus a feature
 *  borrowed through Hobbyist 2018's Many Faces. Keys are "<path name>|<level>". */
export function activeFeatures(row: any, edition: Edition, choices: PathChoices = {}): Set<string> {
  const out = new Set<string>();
  const def = pathDef(row?.path_name, edition);
  if (!def) return out;
  const level = Number(row?.level) || 1;
  for (const l of PATH_LEVELS) if (level >= l) out.add(`${def.name}|${l}`);
  if (edition === "2018" && def.name === "Hobbyist" && level >= 9 && choices.manyFaces) {
    const [p = "", l = ""] = choices.manyFaces.split("|");
    const borrowed = pathDef(p, edition);
    if (borrowed && borrowed.name !== "Hobbyist" && ["2", "5", "9"].includes(l)) out.add(`${borrowed.name}|${l}`);
  }
  return out;
}

/** The path's resource: name, maximum and the count poke5e has stored. Null when the path has none
 *  or the trainer hasn't reached the level that grants it. */
export function pathResource(row: any, edition: Edition): { name: string; max: number; current: number } | null {
  const def = pathDef(row?.path_name, edition);
  const r = def?.resource;
  if (!r || (Number(row?.level) || 1) < r.at) return null;
  const max = Math.max(0, r.max(trainerStats(row)));
  return { name: r.name, max, current: Math.max(0, Number(row?.path_resource) || 0) };
}

/** poke5e's long-rest refill: back up to the maximum, never down (RestorePathResource). */
export function restedResource(row: any, edition: Edition): number | null {
  const r = pathResource(row, edition);
  return r ? Math.max(r.current, r.max) : null;
}

/** The path as Features entries: the path itself (its level-2 feature and resource), then each named
 *  feature the trainer has unlocked. A custom path shows the text the player entered on poke5e. */
export function pathFeatureEntries(row: any, edition: Edition, choices: PathChoices = {}): { name: string; description: string }[] {
  const name = String(row?.path_name || "").trim();
  if (!name) return [];
  const def = pathDef(name, edition);
  if (!def) {
    // Custom path: poke5e keeps its text in path_rank_1..4 (levels 2, 5, 9, 15).
    const out: { name: string; description: string }[] = [];
    const level = Number(row?.level) || 1;
    PATH_LEVELS.forEach((l, i) => {
      const rn = String(row?.[`path_rank_${i + 1}_name`] || "").trim();
      const rd = String(row?.[`path_rank_${i + 1}_desc`] || "").trim();
      if ((rn || rd) && level >= l) out.push({ name: i === 0 ? `Path — ${name}` : `${name} — ${rn || `Level ${l}`}`, description: rd });
    });
    if (!out.length) out.push({ name: `Path — ${name}`, description: "A custom path — its features are the ones written on poke5e." });
    return out;
  }
  const res = pathResource(row, edition);
  const resLine = res ? ` ${res.name}: ${res.current}/${res.max}.` : "";
  const out = [{ name: `Path — ${def.name}`, description: def.features[2].text + resLine }];
  for (const key of activeFeatures(row, edition, choices)) {
    const [p = "", l = ""] = key.split("|");
    const lvl = Number(l) as Lvl;
    if (lvl === 2 && p === def.name) continue; // already the path's own entry
    const f = pathDef(p, edition)!.features[lvl];
    out.push({ name: `${p} — ${f.name || `Level ${lvl}`}${p === def.name ? "" : " (Many Faces)"}`, description: f.text });
  }
  return out;
}

const specTypes = (row: any): string[] => SPEC_TYPES.filter((t) => Number(row?.[`special_${t}`]) > 0);

export type Mod = { value: number; label: string };
export type PokemonPathMods = {
  attack: Mod[]; // added to every move's attack roll
  damage: Mod[]; // added to every damaging move's damage
  stab: Mod[]; // added to this Pokémon's STAB value
  stabAnyMove: string | null; // label when STAB applies to every damaging move (Releasing Power)
  skillAll: Mod[]; // added to every skill check
  skillUnproficient: Mod | null; // added to skill checks it isn't proficient in (Generalist)
  saveAll: Mod[]; // added to every saving throw (2018 Loyalty)
  saveProf: { ability: string; label: string }[]; // saves it becomes proficient in (Guru's Mind)
  abilities: { ability: Ab; value: number; label: string }[]; // ability score increases
  speed: Mod | null; // added to every movement speed
  resist: { type: string; label: string }[]; // damage types it resists (Storing Power)
  moveAdvantageTypes: { types: string[]; label: string } | null; // moves of these types attack with advantage
  feats: string[]; // feats it has for the day (Skill Switch)
  notes: string[]; // reminders the sheet can't turn into numbers
};

/** Everything the trainer's path (and 2018 Loyalty) does to one of their Pokémon. */
export function pokemonPathMods(
  row: any,
  edition: Edition,
  choices: PathChoices,
  pk: { id: number; types: string[]; bondLevel?: number; level?: number },
  partnerTypes: string[] = [],
): PokemonPathMods {
  const m: PokemonPathMods = { attack: [], damage: [], stab: [], stabAnyMove: null, skillAll: [], skillUnproficient: null, saveAll: [], saveProf: [], abilities: [], speed: null, resist: [], moveAdvantageTypes: null, feats: [], notes: [] };
  const t = trainerStats(row);
  const has = activeFeatures(row, edition, choices);
  const f = (p: string, l: Lvl) => has.has(`${p}|${l}`);
  const additive = !choices.statsOnPoke5e;
  const types = (pk.types || []).map((x) => String(x).toLowerCase());

  if (f("Ace Trainer", 2)) { m.attack.push({ value: 1, label: "Ace Trainer" }); m.damage.push({ value: 1, label: "Ace Trainer" }); }
  if (f("Ace Trainer", 9)) {
    if (edition === "2018") {
      const c = choices.maxPotential;
      if (!c) m.notes.push("Max Potential: choose speed, STR, DEX or CON on the trainer's Path panel.");
      else if (additive) {
        if (c === "speed") m.speed = { value: 10, label: "Max Potential" };
        else m.abilities.push({ ability: c, value: 1, label: "Max Potential" });
      }
    } else {
      const c = choices.tacticalMastery;
      if (!c) m.notes.push("Tactical Mastery: choose an ability score on the trainer's Path panel.");
      else if (additive) m.abilities.push({ ability: c, value: 1, label: "Tactical Mastery" });
    }
  }
  if (f("Researcher", 2) && edition === "2018") {
    const c = choices.researcherStat;
    if (c) m.skillAll.push({ value: Math.max(1, t[c]), label: `Researcher (${c.toUpperCase()})` });
    else m.notes.push("Researcher: choose WIS or INT on the trainer's Path panel to add it to this Pokémon's skill checks.");
  }
  if (f("Hobbyist", 9) && edition === "2024" && Math.floor(t.pb / 2) > 0) m.skillUnproficient = { value: Math.floor(t.pb / 2), label: "Generalist" };
  if (f("Hobbyist", 15) && edition === "2018" && choices.skillSwitchFeat) m.feats.push(choices.skillSwitchFeat);

  // Type Master — "the same type as your specialization(s)".
  const specs = specTypes(row);
  const matching = types.filter((x) => specs.includes(x));
  if (matching.length) {
    if (f("Type Master", 2) && additive) m.stab.push({ value: Math.min(2, matching.length), label: "Type Master" });
    if (f("Type Master", 5)) m.attack.push({ value: 2, label: "Drawing Power" });
    if (f("Type Master", 9)) {
      const c = choices.storingPowerType;
      if (c && specs.includes(c)) m.resist.push({ type: c, label: "Storing Power" });
      else m.notes.push("Storing Power: choose which specialization type your Pokémon resist on the trainer's Path panel.");
    }
    if (f("Type Master", 15)) m.stabAnyMove = "Releasing Power";
  }

  if (f("Guru", 5)) {
    m.saveProf.push({ ability: "WIS", label: "Guru — Mind" });
    m.notes.push(edition === "2018" ? "Guru — Mind: advantage on the roll to avoid failing from confusion." : "Guru — Mind: when confused, roll twice on the confusion table and take the higher result.");
  }

  if (edition === "2024" && f("Ranger", 9) && choices.partnerPokemonId != null && Number(choices.partnerPokemonId) === Number(pk.id) && t.wis) {
    m.skillAll.push({ value: t.wis, label: "Ranger partner" });
    m.notes.push(`Ranger partner: ${t.wis >= 0 ? "+" : ""}${t.wis} (WIS) to attack rolls against wild Pokémon — turn it on from the Path panel.`);
  }
  if (edition === "2024" && f("Ranger", 15) && partnerTypes.length) m.moveAdvantageTypes = { types: partnerTypes.map((x) => x.toLowerCase()), label: "Poké Assist" };

  if (edition === "2024" && f("Nurse", 15)) m.notes.push("Tip-top Shape: advantage on saving throws against gaining a negative status condition.");

  // 2018 Loyalty (stored as the Pokémon's bond level): Content and up +1 to saves, Upset and down −1.
  // Commander doubles the positive bonus.
  if (edition === "2018" && pk.bondLevel) {
    const b = Number(pk.bondLevel) || 0;
    if (b >= 1) m.saveAll.push({ value: f("Commander", 2) ? 2 : 1, label: f("Commander", 2) ? "Loyalty (Commander)" : "Loyalty" });
    else if (b <= -1) m.saveAll.push({ value: -1, label: "Loyalty" });
    // Pleased raises max HP by half the level (rounded up), Loyal by the level; Commander doubles it.
    // HP is stored on poke5e, so it's a reminder rather than a change.
    if (b >= 2) {
      const lvl = Math.max(1, Number(pk.level) || 1);
      const hp = (b >= 3 ? lvl : Math.ceil(lvl / 2)) * (f("Commander", 2) ? 2 : 1);
      m.notes.push(`${b >= 3 ? "Loyal" : "Pleased"}: max HP +${hp}${f("Commander", 2) ? " (doubled by Commander)" : ""} — included in its max HP on poke5e?`);
    }
  }
  return m;
}

export type TrainerPathMods = {
  skillFloor: { skill: string; rank: 1 | 2; label: string }[]; // proficiency (1) / expertise (2) at least
  skillUnproficient: Mod | null; // Generalist
  speeds: { type: string; value: number }[] | null; // the trainer's movement modes, when a path changes them
  catchBonus: Mod[]; // added to catch rolls
  notes: string[];
};

/** Everything the trainer's path does to the trainer themself. `walk` is their stored speed. */
export function trainerPathMods(row: any, edition: Edition, choices: PathChoices = {}): TrainerPathMods {
  const m: TrainerPathMods = { skillFloor: [], skillUnproficient: null, speeds: null, catchBonus: [], notes: [] };
  const t = trainerStats(row);
  const has = activeFeatures(row, edition, choices);
  const f = (p: string, l: Lvl) => has.has(`${p}|${l}`);
  if (f("Pokémon Collector", 2)) m.skillFloor.push({ skill: "animal-handling", rank: 2, label: "Pokémon Collector" });
  if (f("Nurse", 2)) m.skillFloor.push({ skill: "medicine", rank: 1, label: "Nurse" });
  if (f("Guru", 2) && edition === "2018") m.skillFloor.push({ skill: "persuasion", rank: 1, label: "Guru" });
  if (f("Ranger", 2)) {
    m.skillFloor.push({ skill: "nature", rank: 1, label: "Ranger" }, { skill: "survival", rank: 1, label: "Ranger" });
    if (edition === "2018") m.notes.push("Ranger: if you were already proficient in Nature or Survival when you took the path, that skill becomes expertise — set it on poke5e.");
    const stored = Number(row?.speed) || 30;
    const walk = choices.statsOnPoke5e ? stored : stored + (edition === "2018" ? 5 : 10);
    const other = edition === "2018" ? walk : Math.floor(walk / 2);
    m.speeds = [{ type: "walking", value: walk }, { type: "climbing", value: other }, { type: "swimming", value: other }];
  }
  if (f("Hobbyist", 9) && edition === "2024" && Math.floor(t.pb / 2) > 0) m.skillUnproficient = { value: Math.floor(t.pb / 2), label: "Generalist" };
  if (f("Pokémon Collector", 9) && edition === "2018" && t.cha) m.catchBonus.push({ value: t.cha, label: "Catching Expert (CHA)" });
  if (f("Guru", 2) && edition === "2024") m.notes.push("Guru: the Max SR you can control is 1 higher.");
  return m;
}

/** What healing rolls gain from the path: a flat bonus on item/ability heals (Nurse 2024), rolling
 *  twice and keeping the higher (Nurse 2018's Healing Spirit), and the Pokéchef treat's dice. */
export function pathHealing(row: any, edition: Edition, choices: PathChoices = {}): { itemBonus: Mod | null; rollTwice: string | null; treat: string | null } {
  const t = trainerStats(row);
  const has = activeFeatures(row, edition, choices);
  const f = (p: string, l: Lvl) => has.has(`${p}|${l}`);
  const itemBonus = edition === "2024" && f("Nurse", 2) ? { value: Math.max(1, t.wis), label: "Nurse (WIS)" } : null;
  const rollTwice = edition === "2018" && f("Nurse", 9) ? "Healing Spirit" : null;
  const treatPath = edition === "2018" ? "Poké Mentor" : "Nurse";
  let treat: string | null = null;
  if (f(treatPath, 5)) treat = f(treatPath, 15) ? "4d12+10" : f(treatPath, 9) ? "3d10+6" : "2d4+2";
  return { itemBonus, rollTwice, treat };
}

/** A TM can be used twice before it breaks (Poké Mentor). */
export function tmUsesTwice(row: any, edition: Edition, choices: PathChoices = {}): boolean {
  return activeFeatures(row, edition, choices).has("Poké Mentor|2");
}

/** The battle / skill die size: d6, growing to d8 at 9 and d10 at 15 under 2024. */
function pathDie(level: number, edition: Edition): number {
  return edition === "2018" ? 6 : level >= 15 ? 10 : level >= 9 ? 8 : 6;
}

export type PathAction = {
  id: string;
  label: string; // button text
  title: string; // what it does (tooltip / card wording)
  cost: number | "n"; // uses of the path resource it spends ("n" = the player picks how many)
  maxN?: number; // the most a variable cost may spend at once
  die?: number; // a die it rolls (battle / skill dice)
  dice?: string; // healing dice it rolls (Pokéchef treat)
  value?: number; // a flat amount it adds
  boost?: PathBoost; // a short-lived roll modifier it switches on
  needsPokemon?: boolean; // applies to the Pokémon on screen
};
/** A temporary roll modifier for the trainer's Pokémon (until the player ends it). */
export type PathBoost = {
  id: string;
  label: string;
  attack?: number;
  damage?: number;
  ac?: number;
  advantage?: boolean;
  doubleDice?: boolean; // once: the next damaging move doubles its damage dice
  rollDamageTwice?: boolean; // once: the next damaging move rolls damage twice, keep the higher
  once?: boolean; // ends after the next move
  onlyPokemonId?: number; // just this Pokémon (Ranger partner)
  choose?: ("attack" | "damage" | "ac")[]; // the player picks one of these when switching it on
};

/** The buttons the path offers: spending its resource, rolling its dice, and short-lived boosts. */
export function pathActions(row: any, edition: Edition, choices: PathChoices = {}): PathAction[] {
  const t = trainerStats(row);
  const has = activeFeatures(row, edition, choices);
  const f = (p: string, l: Lvl) => has.has(`${p}|${l}`);
  const level = t.level;
  const a: PathAction[] = [];
  const heal = pathHealing(row, edition, choices);
  if (f("Ace Trainer", 5)) { const d = pathDie(level, edition); a.push({ id: "battle-die", label: `🎲 Battle die (d${d})`, title: "Add to one of your Pokémon's attack or damage rolls, after the roll.", cost: 1, die: d }); }
  if (f("Hobbyist", 5)) { const d = pathDie(level, edition); a.push({ id: "skill-die", label: `🎲 Skill die (d${d})`, title: "Add to one of your Pokémon's skill checks or saving throws, after the roll.", cost: 1, die: d }); }
  if (heal.treat) a.push({ id: "treat", label: `🍖 Pokéchef treat (${heal.treat})`, title: "An edible treat that heals the Pokémon on screen.", cost: 1, dice: heal.treat, needsPokemon: true });
  if (f("Poké Mentor", 9)) {
    const v = Math.max(1, t.cha);
    a.push({ id: "cheerleader", label: `📣 Cheerleader (+${v})`, title: `Until your next turn, all allied Pokémon add +${v} (CHA) to attack rolls, damage, or AC — once per short rest.`, cost: edition === "2024" ? 1 : 0, boost: { id: "cheerleader", label: "Cheerleader", choose: ["attack", "damage", "ac"], attack: v, damage: v, ac: v } });
  }
  if (f("Researcher", 2) && edition === "2024") { const v = Math.max(1, t.int); a.push({ id: "understanding", label: `🧠 Understanding (+${v})`, title: `Add +${v} (INT) to a skill check one of your Pokémon makes.`, cost: 1, value: v }); }
  if (f("Researcher", 5)) a.push({ id: "analyst", label: "🔎 Analyst", title: edition === "2018" ? "Bonus action: a DC 12 Investigation check to learn a Pokémon's level and one of its abilities." : `${level >= 15 && f("Researcher", 15) ? "Bonus action" : "Action"}: Investigation contested by the target's Deception — learn its ability and one random move${f("Researcher", 15) ? ", plus one more ability or move" : ""}.`, cost: 0 });
  if (f("Researcher", 15) && edition === "2018") a.push({ id: "professor", label: "🎓 Professor (+2 attacks)", title: "Bonus action: learn a target's moves and call out its weak spots — allied Pokémon within 60 ft get +2 to attack rolls until the end of your next turn.", cost: 1, boost: { id: "professor", label: "Professor", attack: 2 } });
  if (f("Pokémon Collector", 5)) a.push({ id: "collector-adv", label: "🎯 Gotta Catch 'Em All", title: "Once per long rest: an Animal Handling check with advantage (also offered when catching).", cost: 1 });
  if (f("Nurse", 5) && edition === "2018") a.push({ id: "pure-heart", label: "💗 Pure Heart…", title: "Heal the Pokémon on screen with any number of hit points from your pool.", cost: "n", needsPokemon: true });
  if (f("Nurse", 15) && edition === "2018") a.push({ id: "joy", label: "🏥 Joy", title: "Once per long rest, after an hour: up to six of your Pokémon are fully healed and cured of all status.", cost: 0 });
  if (f("Nurse", 9) && edition === "2024") a.push({ id: "field-medic", label: "🩹 Field Medic", title: "Action: a DC 12 Medicine check to cure the Pokémon on screen of a non-volatile status.", cost: 0, needsPokemon: true });
  if (f("Commander", 9) && edition === "2018") a.push({ id: "show-me", label: "💥 Show Me What You've Got", title: "Once per short rest: one of your Pokémon doubles all the damage dice of its next move.", cost: 1, boost: { id: "show-me", label: "Show Me What You've Got", doubleDice: true, once: true } });
  if (f("Commander", 15) && edition === "2018") a.push({ id: "team", label: "🤝 We're a Team", title: `Bonus action: until the end of your next turn, allied Pokémon within 60 ft have advantage on attacks (${Math.max(1, 1 + t.cha)} per long rest).`, cost: 0, boost: { id: "team", label: "We're a Team", advantage: true } });
  if (f("Grunt", 2)) a.push({ id: "sabotage", label: "🕶 Sabotage…", title: "Reaction: lower an attack roll that hit your Pokémon by the points spent, if it then misses (not a natural 20).", cost: "n", maxN: level });
  if (f("Grunt", 5)) a.push({ id: "dark-advantage", label: "🕶 Dark Advantage (3)", title: "Advantage on a skill check, attack roll or saving throw by you or your Pokémon.", cost: 3 });
  if (f("Grunt", 9)) a.push({ id: "sinister-dodge", label: "🕶 Sinister Dodge (4)", title: "Reaction: one more level of resistance against a move damaging your Pokémon (vulnerable → neutral → resistant → immune).", cost: 4 });
  if (f("Grunt", 15)) a.push(edition === "2018"
    ? { id: "copy-meowth", label: "🕶 Copy Meowth (5)", title: "One of your Pokémon uses the Me First reaction.", cost: 5 }
    : { id: "nefarious-stagger", label: "🕶 Nefarious Stagger (2)", title: "When your Pokémon inflicts Flinched, it inflicts Stunned instead.", cost: 2 });
  if (f("Tactician", 2)) a.push({ id: "tactician-heal", label: "➕ Extra healing…", title: "When a Pokémon regains hit points from an item or move, add 1d4 per point spent.", cost: "n" });
  if (f("Tactician", 5)) a.push({ id: "directed-strike", label: "🎯 Directed Strike (2)", title: "Your Pokémon's next damaging move rolls its damage twice — take the higher.", cost: 2, boost: { id: "directed-strike", label: "Directed Strike", rollDamageTwice: true, once: true } });
  if (f("Tactician", 9)) { const n = edition === "2018" ? 3 : 5; a.push({ id: "raise-defenses", label: "🛡 Raise Your Defenses…", title: `Reaction: add up to ${n} to a Pokémon's AC${edition === "2024" ? " or saving throw" : ""}, if that makes the attack miss${edition === "2024" ? " or the save succeed" : ""}.`, cost: "n", maxN: n }); }
  if (f("Tactician", 15)) a.push({ id: "not-this-time", label: "⚔ Not This Time…", title: "After a target saves against your Pokémon's move: raise the DC by up to 5 (a point each) if that makes it fail.", cost: "n", maxN: 5 });
  if (f("Ranger", 5) && edition === "2018") a.push({ id: "deep-connection", label: "🗣 Deep Connection", title: "Cast Speak with Animals on a willing Pokémon.", cost: 1 });
  if (f("Ranger", 9) && edition === "2024" && t.wis && choices.partnerPokemonId != null) a.push({ id: "partner-wild", label: `🌿 Partner vs wild (+${t.wis})`, title: "Your partner Pokémon adds your WIS modifier to attack rolls against wild Pokémon.", cost: 0, boost: { id: "partner-wild", label: "Partner vs wild", attack: t.wis, onlyPokemonId: choices.partnerPokemonId } });
  if (f("Guru", 15)) { const v = t.wis; if (v > 0) a.push({ id: "spirit", label: `🌀 Spirit (+${v})`, title: `Start of your turn: your Pokémon add +${v} (WIS) to all attack rolls OR damage rolls until the start of your next turn.`, cost: 1, boost: { id: "spirit", label: "Spirit", choose: ["attack", "damage"], attack: v, damage: v } }); }
  if (f("Ace Trainer", 15) && edition === "2018") a.push({ id: "rapid-switch", label: "🔁 Rapid Switching", title: `Recall and release a Pokémon as a bonus action (${Math.max(1, 1 + t.wis)} per long rest).`, cost: 0 });
  // A feature borrowed through Many Faces would spend the OTHER path's pool, which poke5e doesn't keep
  // for this trainer — so it's offered without spending the Hobbyist's own Skill Dice.
  const own = pathDef(row?.path_name, edition)?.name;
  return a.map((x) => (ACTION_PATH[x.id] && own && !ACTION_PATH[x.id]!.includes(own) && x.cost !== 0
    ? { ...x, cost: 0, title: `${x.title} (Many Faces — its uses aren't tracked here.)` } : x));
}

// Which path each action comes from (for Many Faces, above).
const ACTION_PATH: Record<string, string[]> = {
  "battle-die": ["Ace Trainer"], "rapid-switch": ["Ace Trainer"], "skill-die": ["Hobbyist"], treat: ["Poké Mentor", "Nurse"],
  cheerleader: ["Poké Mentor"], understanding: ["Researcher"], analyst: ["Researcher"], professor: ["Researcher"],
  "collector-adv": ["Pokémon Collector"], "pure-heart": ["Nurse"], joy: ["Nurse"], "field-medic": ["Nurse"],
  "show-me": ["Commander"], team: ["Commander"], sabotage: ["Grunt"], "dark-advantage": ["Grunt"], "sinister-dodge": ["Grunt"],
  "copy-meowth": ["Grunt"], "nefarious-stagger": ["Grunt"], "tactician-heal": ["Tactician"], "directed-strike": ["Tactician"],
  "raise-defenses": ["Tactician"], "not-this-time": ["Tactician"], "deep-connection": ["Ranger"], "partner-wild": ["Ranger"], spirit: ["Guru"],
};

/** The choices this trainer's path needs, for the Path panel. */
export function pathChoiceFields(row: any, edition: Edition, choices: PathChoices = {}, team: { id: number; name: string }[] = []): { key: keyof PathChoices; label: string; options: { value: string; label: string }[] }[] {
  const def = pathDef(row?.path_name, edition);
  if (!def) return [];
  const has = activeFeatures(row, edition, choices);
  const f = (p: string, l: Lvl) => has.has(`${p}|${l}`);
  const out: { key: keyof PathChoices; label: string; options: { value: string; label: string }[] }[] = [];
  const ab = (xs: string[]) => xs.map((x) => ({ value: x, label: x.toUpperCase() }));
  if (f("Researcher", 2) && edition === "2018") out.push({ key: "researcherStat", label: "Researcher adds", options: ab(["wis", "int"]) });
  if (f("Ace Trainer", 9) && edition === "2018") out.push({ key: "maxPotential", label: "Max Potential", options: [{ value: "speed", label: "+10 speed" }, ...ab(["str", "dex", "con"]).map((o) => ({ ...o, label: `+1 ${o.label}` }))] });
  if (f("Ace Trainer", 9) && edition === "2024") out.push({ key: "tacticalMastery", label: "Tactical Mastery", options: ab(ABILITY_KEYS).map((o) => ({ ...o, label: `+1 ${o.label}` })) });
  if (f("Type Master", 9)) out.push({ key: "storingPowerType", label: "Storing Power resists", options: specTypes(row).map((x) => ({ value: x, label: x.charAt(0).toUpperCase() + x.slice(1) })) });
  if (f("Ranger", 9) && edition === "2024") out.push({ key: "partnerPokemonId", label: "Today's partner", options: team.map((p) => ({ value: String(p.id), label: p.name })) });
  if (def.name === "Hobbyist" && edition === "2018" && (Number(row?.level) || 1) >= 9) {
    const opts: { value: string; label: string }[] = [];
    for (const p of pathList(edition)) if (p.name !== "Hobbyist") for (const l of [2, 5, 9] as const) opts.push({ value: `${p.name}|${l}`, label: `${p.name} — ${p.features[l].name || `level ${l}`}` });
    out.push({ key: "manyFaces", label: "Many Faces", options: opts });
  }
  if (f("Hobbyist", 15) && edition === "2018") out.push({ key: "skillSwitchFeat", label: "Skill Switch feat (today)", options: [] }); // free text
  const additive = f("Ace Trainer", 9) || f("Type Master", 2) || f("Ranger", 2);
  if (additive) out.push({ key: "statsOnPoke5e", label: "Speed / ability / STAB changes already entered on poke5e", options: [{ value: "", label: "No — Conduit adds them" }, { value: "1", label: "Yes — don't add them again" }] });
  return out;
}

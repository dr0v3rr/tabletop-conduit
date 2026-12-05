// poke5e level-up, as poke5e's own Level Up wizard does it (src/lib/poke5e/level-up): every level
// adds 1 to the level and to the hit dice (current and max), and adds max(1, hit-die roll + CON
// modifier + feat bonus) to BOTH current and max HP. The feat bonus is Tough's +2 per level.
// Everything else a level brings is either automatic (STAB, move dice tiers) or a player choice
// (ASI or feat, trainer path, specializations, Trainer's Resolve) that Conduit leaves to poke5e.

import type { Poke5eEdition } from "./pokemon.js";

export const LEVEL_CAP = 20;

/** "d8" / "1d8" / 8 → 8; null when it isn't a die. */
export function dieSize(raw: unknown): number | null {
  const n = parseInt(String(raw ?? "").replace(/^\s*\d*d/i, ""), 10);
  return Number.isFinite(n) && n > 1 ? n : null;
}

/** A Pokémon's hit die: its custom size if set on poke5e, else its species' (d6 if neither is known). */
export function pokemonHitDie(row: any, speciesHitDice?: string | null): number {
  return dieSize(row?.hit_dice_size) ?? dieSize(speciesHitDice) ?? 6;
}

/** A trainer's hit die: a custom size if set, else d8 under 2018 rules and d6 under 2024. */
export function trainerHitDie(row: any, edition: Poke5eEdition): number {
  return dieSize(row?.hit_dice_size) ?? (edition === "2018" ? 8 : 6);
}

/** Tough adds 2 HP per level (poke5e's only feat with an hpIncrease). */
export function featHpBonus(featNames: string[]): number {
  return featNames.some((n) => String(n || "").trim().toLowerCase() === "tough") ? 2 : 0;
}

/** The flat part of a level's HP: CON modifier + feat bonus. */
export function levelHpMod(conScore: number, featNames: string[] = []): { conMod: number; featBonus: number; mod: number } {
  const conMod = Math.floor(((Number(conScore) || 10) - 10) / 2);
  const featBonus = featHpBonus(featNames);
  return { conMod, featBonus, mod: conMod + featBonus };
}

/** HP gained from a roll of the hit die plus `mod` (never less than 1). */
export function hpGainFromTotal(total: number): number {
  return Math.max(1, Math.round(Number(total) || 0));
}

/** poke5e's default when you don't roll: ⌈½ + die/2⌉ + mod, at least 1 (d6 → 4, d8 → 5). */
export function averageHpGain(die: number, mod: number): number {
  return Math.max(1, Math.ceil(0.5 + die / 2) + mod);
}

/** Whether `gain` is a result a hit-die roll could actually produce. */
export function isPossibleGain(gain: number, die: number, mod: number): boolean {
  return Number.isInteger(gain) && gain >= Math.max(1, 1 + mod) && gain <= Math.max(1, die + mod);
}

/** The columns a level-up changes, from the row's current values. */
export function levelUpOverrides(row: any, gain: number): Record<string, number> {
  const level = Number(row?.level) || 1;
  const hpMax = Number(row?.hp_max) || 0;
  const hpCur = row?.hp_cur != null ? Number(row.hp_cur) : hpMax;
  return {
    _level: level + 1,
    _hp_max: hpMax + gain,
    _hp_cur: hpCur + gain,
    _hit_dice_cur: (Number(row?.hit_dice_cur) || 0) + 1,
    _hit_dice_max: (Number(row?.hit_dice_max) || 0) + 1,
  };
}

/** What else reaching `level` brings a Pokémon that the player does on poke5e (STAB and move dice
 *  go up by themselves — Conduit works those out from the level). */
export function pokemonLevelNotes(level: number): string[] {
  const notes: string[] = [];
  if ([2, 6, 10, 14, 18].includes(level)) notes.push("New moves join the list it can know — edit its moveset on poke5e.");
  if ([4, 8, 12, 16].includes(level)) notes.push("Ability Score Improvement or a feat — add it on poke5e.");
  if (level === 20) notes.push("Peak Power: an Ability Score Improvement or a feat — add it on poke5e.");
  return notes;
}

/** What else reaching `level` brings a trainer. Pokémon Tracker (13) is applied with the level-up. */
export function trainerLevelNotes(level: number, edition: Poke5eEdition): string[] {
  const notes: string[] = [];
  if (level === 2) notes.push("Choose a trainer path on poke5e.");
  if ([4, 8, 12, 16].includes(level) || (level === 19 && edition === "2018")) notes.push("Ability Score Improvement or a feat — add it on poke5e.");
  if (level === 19 && edition === "2024") notes.push("An Epic Boon feat — add it on poke5e.");
  if ([5, 9, 15].includes(level)) notes.push("Your trainer path gains a feature (see poke5e).");
  if ([5, 10, 15].includes(level)) notes.push("One more Pokémon in your active party (Pokéslots).");
  if ([3, 6, 8, 11, 14, 17].includes(level)) notes.push("Max SR goes up — you can control more powerful Pokémon.");
  if ([7, 18].includes(level)) notes.push("Another specialization — add it on poke5e.");
  if (level === 10) notes.push("Trainer's Resolve: immune to frightened, and proficiency in a second saving throw — add it on poke5e.");
  if (level === 13) notes.push("Pokémon Tracker: search for wild Pokémon once per long rest, and expertise in Animal Handling (applied).");
  if (level === 20) notes.push("Master Trainer: twice per long rest, you or a Pokémon may turn a failed saving throw into a success.");
  return notes;
}

/** Extra trainer columns a level sets with no choice involved (Pokémon Tracker's expertise). */
export function trainerAutoOverrides(row: any, level: number): Record<string, number> {
  if (level !== 13) return {};
  return { _rank_animal_handling: Math.max(2, Number(row?.rank_animal_handling) || 0) };
}

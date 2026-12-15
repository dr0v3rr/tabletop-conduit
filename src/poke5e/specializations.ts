// poke5e trainer specializations — the part that affects a Pokémon's rolls.
//
// A specialization is tied to a Pokémon type and is stackable (poke5e caps each type at 5). Its
// TRAINER-side effect (an ability-score bump or a skill proficiency/expertise) is already baked into
// the trainer's stored stats by poke5e, so we never re-apply that. The Pokémon-side effect is the
// universal rider: "+1 to all skill checks made by any of your <type>-type Pokémon", per stack,
// summed across the Pokémon's types (matching poke5e's skillModifiersFromSpecializations). It applies
// to skill checks only — never to saving throws, attack rolls, or raw ability checks.

/** The 18 Pokémon types that can carry a trainer specialization (stored as `special_<type>`). */
export const SPEC_TYPES = [
  "normal", "fighting", "flying", "poison", "ground", "rock", "bug", "ghost", "steel",
  "fire", "water", "grass", "electric", "psychic", "ice", "dragon", "dark", "fairy",
] as const;

/** The trainer's specialization counts, read off the raw get_trainer row (per type, capped at 5). */
export function specCounts(trainerRow: any): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of SPEC_TYPES) {
    const n = Number(trainerRow?.[`special_${t}`]) || 0;
    if (n > 0) out[t] = Math.min(5, n);
  }
  return out;
}

/** The flat skill-check bonus a Pokémon gets from its trainer's specializations: +1 per stack for
 *  each of the Pokémon's types, summed. 0 when nothing matches. */
export function specSkillBonus(counts: Record<string, number>, pokemonTypes: string[]): number {
  const types = new Set((pokemonTypes || []).map((t) => String(t).toLowerCase()));
  return Object.entries(counts).reduce((sum, [type, n]) => sum + (types.has(type) ? (Number(n) || 0) : 0), 0);
}

// Each specialization's TRAINER-side effect, as poke5e defines it per rules edition
// (src/lib/trainers/specializations/{2018,2024}/SpecializationList.ts). An ASI or proficiency is
// chosen when it's taken and already written into the trainer's stats; an "other" effect isn't stored
// anywhere, so Conduit applies it (2018 Swimmer's swim speed) or lists it (2018 Psychic's Telepathy).
type SpecEffect = { asi: string[] } | { proficiency: string[] } | { other: string };
type SpecDef = { name: string; effect: SpecEffect[] };
type Edition = "2018" | "2024";

const SPECS_2018: Record<string, SpecDef> = {
  normal: { name: "Team Player", effect: [{ asi: ["str", "dex", "con", "int", "wis", "cha"] }] },
  fighting: { name: "Martial Artist", effect: [{ asi: ["str", "dex", "con"] }] },
  flying: { name: "Bird Keeper", effect: [{ proficiency: ["perception"] }] },
  poison: { name: "Alchemist", effect: [{ proficiency: ["medicine", "deception"] }] },
  ground: { name: "Camper", effect: [{ proficiency: ["survival"] }] },
  rock: { name: "Mountaineer", effect: [{ asi: ["str", "dex", "con"] }] },
  bug: { name: "Bug Maniac", effect: [{ proficiency: ["nature"] }] },
  ghost: { name: "Mystic", effect: [{ proficiency: ["arcana"] }] },
  steel: { name: "Steel Worker", effect: [{ asi: ["str", "con"] }] },
  fire: { name: "Pyromaniac", effect: [{ asi: ["con"] }] },
  water: { name: "Swimmer", effect: [{ other: "You gain a swim speed equal to your movement speed." }] },
  grass: { name: "Gardener", effect: [{ proficiency: ["nature"] }] },
  electric: { name: "Engineer", effect: [{ asi: ["int"] }] },
  psychic: { name: "Psychic", effect: [{ other: "You gain the ability to target one of your Pokémon with the Telepathy spell once per day, ignoring components." }] },
  ice: { name: "Ice Skater", effect: [{ proficiency: ["performance", "persuasion"] }] },
  dragon: { name: "Dragon Tamer", effect: [{ asi: ["wis"] }] },
  dark: { name: "Shadow", effect: [{ proficiency: ["deception", "stealth"] }] },
  fairy: { name: "Charmer", effect: [{ asi: ["cha"] }] },
};

const SPECS_2024: Record<string, SpecDef> = {
  normal: { name: "Poké Fan", effect: [{ asi: ["cha"] }] },
  fighting: { name: "Black Belt", effect: [{ proficiency: ["athletics"] }] },
  flying: { name: "Bird Keeper", effect: [{ proficiency: ["perception"] }] },
  poison: { name: "Punk", effect: [{ proficiency: ["sleight of hand"] }] },
  ground: { name: "Camper", effect: [{ proficiency: ["survival"] }] },
  rock: { name: "Hiker", effect: [{ asi: ["con"] }] },
  bug: { name: "Bug Maniac", effect: [{ proficiency: ["nature"] }] },
  ghost: { name: "Mystic", effect: [{ proficiency: ["religion"] }] },
  steel: { name: "Worker", effect: [{ asi: ["str"] }] },
  fire: { name: "Kindler", effect: [{ proficiency: ["intimidation"] }] },
  water: { name: "Swimmer", effect: [{ asi: ["dex"] }] },
  grass: { name: "Gardener", effect: [{ proficiency: ["medicine"] }] },
  electric: { name: "Engineer", effect: [{ asi: ["int"] }] },
  psychic: { name: "Psychic", effect: [{ proficiency: ["arcana"] }] },
  ice: { name: "Skier", effect: [{ proficiency: ["acrobatics"] }] },
  dragon: { name: "Dragon Tamer", effect: [{ asi: ["wis"] }] },
  dark: { name: "Delinquent", effect: [{ proficiency: ["stealth"] }] },
  fairy: { name: "Actor", effect: [{ proficiency: ["performance"] }] },
};

const capWord = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const orList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")}${xs.length > 2 ? "," : ""} or ${xs[xs.length - 1]}`);

/** The specialization a type maps to under an edition (name + effects), or undefined. */
export function specializationFor(type: string, edition: Edition): SpecDef | undefined {
  return (edition === "2018" ? SPECS_2018 : SPECS_2024)[type];
}

/** poke5e's own wording for a specialization (specializationDescription), with the stack count in the
 *  Pokémon rider: "Increase your STR or CON by 1, to a maximum of 20. Add a +2 bonus to …". */
export function specializationText(type: string, edition: Edition, count = 1): string {
  const spec = specializationFor(type, edition);
  if (!spec) return "";
  const out: string[] = [];
  for (const e of spec.effect) {
    if ("asi" in e) out.push(`Increase your ${orList(e.asi.map((a) => a.toUpperCase()))} by 1, to a maximum of 20.`);
    else if ("proficiency" in e) out.push(`You gain proficiency in ${orList(e.proficiency.map((p) => p.split(" ").map(capWord).join(" ")))}, or if you already had proficiency, you gain expertise.`);
    else out.push(e.other);
  }
  out.push(`Add a +${count} bonus to all skill checks made by any of your ${capWord(type)}-type Pokémon.`);
  return out.join(" ");
}

/** The trainer's movement modes once specializations apply: 2018 Swimmer adds a swim speed equal to
 *  the walking speed. Nothing else a specialization grants changes how a trainer moves. */
export function trainerSpecSpeeds(trainerRow: any, walk: number, edition: Edition): { type: string; value: number }[] | undefined {
  if (edition !== "2018" || !(Number(trainerRow?.special_water) > 0)) return undefined;
  return [{ type: "walking", value: walk }, { type: "swimming", value: walk }];
}

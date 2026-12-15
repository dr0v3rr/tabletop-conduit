import { describe, it, expect } from 'vitest';
import { extractReadKey, trainerToRollModel, trainerExtras, buildAddPokemonParams, scaledHp, buildParams, POKEMON_PARAMS, heldItemFromRow } from '../src/poke5e/source';

describe('poke5e heldItemFromRow', () => {
  const items = {
    leftovers: { name: 'Leftovers', type: 'held item', description: 'Heals a little each turn.' },
    'focus-sash': { name: 'Focus Sash', type: 'held item' },
  };
  it('maps a standard held-item row via the catalogue', () => {
    const h = heldItemFromRow({ id: 12, item_id: 'leftovers' }, items);
    expect(h).toMatchObject({ rowId: 12, itemId: 'leftovers', name: 'Leftovers', type: 'held item', standard: true });
    expect(h.note).toMatch(/each turn/);
  });
  it('falls back to the id when the item is not in the catalogue, defaulting the type', () => {
    const h = heldItemFromRow({ id: 5, item_id: 'mystery-orb' }, items);
    expect(h).toMatchObject({ rowId: 5, itemId: 'mystery-orb', name: 'mystery-orb', type: 'held item', standard: true, note: '' });
  });
  it('maps a custom held item from its own name/description', () => {
    const h = heldItemFromRow({ id: 7, item_id: null, custom_name: 'Lucky Charm', description: 'A keepsake.' }, items);
    expect(h).toMatchObject({ rowId: 7, itemId: null, name: 'Lucky Charm', type: 'custom', standard: false, note: 'A keepsake.' });
  });
});

describe('poke5e buildParams _status coercion', () => {
  // poke5e crashes its trainer page on a Pokémon whose _status is "" (empty string) — it must be a
  // real status id or null. Every full-row update_pokemon write carries the row's status through, so
  // buildParams must never let "" (or any blank) reach the wire.
  it('coerces an empty-string status to null', () => {
    const p = buildParams(POKEMON_PARAMS, { status: '' }, {});
    expect(p._status).toBeNull();
  });
  it('coerces a null/undefined status to null', () => {
    expect(buildParams(POKEMON_PARAMS, { status: null }, {})._status).toBeNull();
    expect(buildParams(POKEMON_PARAMS, {}, {})._status).toBeNull();
  });
  it('preserves a real status id from the row', () => {
    expect(buildParams(POKEMON_PARAMS, { status: 'Poisoned' }, {})._status).toBe('Poisoned');
  });
  it('coerces an empty override to null and preserves a real override', () => {
    expect(buildParams(POKEMON_PARAMS, { status: 'Burned' }, { _status: '' })._status).toBeNull();
    expect(buildParams(POKEMON_PARAMS, { status: '' }, { _status: 'Paralysis' })._status).toBe('Paralysis');
    expect(buildParams(POKEMON_PARAMS, { status: 'Burned' }, { _status: null })._status).toBeNull();
  });
});

describe('poke5e extractReadKey', () => {
  it('pulls id from a share URL', () => {
    expect(extractReadKey('https://poke5e.app/trainers?id=abc123DEF456')).toBe('abc123DEF456');
  });
  it('accepts a bare key', () => {
    expect(extractReadKey('  abc123DEF456  ')).toBe('abc123DEF456');
  });
  it('rejects empty', () => {
    expect(extractReadKey('')).toBeNull();
  });
});

describe('poke5e trainerToRollModel', () => {
  const row = {
    name: 'Ash', level: 5, hp_max: 40, hp_cur: 31,
    strength: 12, dexterity: 16, constitution: 14, intelligence: 10, wisdom: 13, charisma: 15,
    save_dex: true, save_cha: true,
    prof_acrobatics: true, prof_perception: true,
  };
  const { model, hp } = trainerToRollModel(row);
  it('computes profBonus + ability mods', () => {
    expect(model.level).toBe(5);
    expect(model.profBonus).toBe(3); // level 5
    expect(model.abilities.DEX).toEqual({ score: 16, mod: 3 });
    expect(model.initiative).toBe(3); // DEX mod
  });
  it('applies save/skill proficiency', () => {
    expect(model.saves.DEX).toEqual({ mod: 6, proficient: true }); // 3 + 3
    expect(model.saves.STR).toEqual({ mod: 1, proficient: false }); // STR 12 → +1
    expect(model.skills.acrobatics.mod).toBe(6); // DEX 3 + prof 3
    expect(model.skills.perception.proficient).toBe(true);
    expect(model.passives.perception).toBe(10 + model.skills.perception.mod);
  });
  it('maps HP', () => {
    expect(hp).toEqual({ current: 31, max: 40, temp: 0, removed: 9 });
  });
  it('reads proficiency RANK for expertise (rank 2 doubles the bonus)', () => {
    const m = trainerToRollModel({ ...row, level: 5, rank_stealth: 2, prof_stealth: true }).model;
    expect(m.skills.stealth.expertise).toBe(true);
    expect(m.skills.stealth.mod).toBe(m.abilities.DEX.mod + m.profBonus * 2); // DEX + 2×prof
  });
});

describe('poke5e trainerExtras (Path + Specialisation)', () => {
  it('reads path_name and a taken specialization off the row (e.g. Guru + Dragon Tamer)', () => {
    const row = { path_name: 'Guru', path_resource: 0, special_dragon: 1 };
    const out = trainerExtras(row);
    expect(out[0]!.name).toBe('Path — Guru');
    const spec = out.find((e) => e.name.startsWith('Specialisation'))!;
    expect(spec.name).toBe('Specialisation — Dragon Tamer');
    expect(spec.description).toContain('Increase your WIS by 1, to a maximum of 20.');
    expect(spec.description).toContain('Add a +1 bonus to all skill checks made by any of your Dragon-type Pokémon.');
  });
  it('shows the stack count, and a custom path\'s own text from poke5e', () => {
    const row = { level: 6, path_name: 'Bird Whisperer', special_psychic: 2, path_rank_1_name: '', path_rank_1_desc: 'Talks to birds.', path_rank_2_name: 'Flock', path_rank_2_desc: 'Calls a flock.' };
    const out = trainerExtras(row);
    expect(out[0]).toEqual({ name: 'Path — Bird Whisperer', description: 'Talks to birds.' });
    expect(out[1]).toEqual({ name: 'Bird Whisperer — Flock', description: 'Calls a flock.' });
    const spec = out.find((e) => e.name.includes('Psychic'))!;
    expect(spec.name).toBe('Specialisation — Psychic ×2');
    expect(spec.description).toContain('Add a +2 bonus to all skill checks');
  });
  it('shows a standard path\'s real features up to the trainer\'s level, with its resource', () => {
    const out = trainerExtras({ level: 9, path_name: 'Guru', wisdom: 14 }, '2024').map((e) => e.name);
    expect(out).toEqual(['Path — Guru', 'Guru — Mind', 'Guru — Body']);
    const grunt = trainerExtras({ level: 5, path_name: 'Grunt', path_resource: 3 }, '2024');
    expect(grunt[0]!.description).toContain('Shadow Points: 3/5.');
    expect(grunt[0]!.description).not.toContain('Mind / Body / Spirit');
  });
  it('names and describes specializations by the rules edition', () => {
    const row = { special_poison: 1, special_water: 1 };
    const y24 = trainerExtras(row, '2024').map((e) => e.name);
    expect(y24).toEqual(['Specialisation — Punk', 'Specialisation — Swimmer']);
    const y18 = trainerExtras(row, '2018');
    expect(y18.map((e) => e.name)).toEqual(['Specialisation — Alchemist', 'Specialisation — Swimmer']);
    expect(y18[0]!.description).toContain('proficiency in Medicine or Deception');
    expect(y18[1]!.description).toContain('swim speed equal to your movement speed');
    expect(trainerExtras({ special_psychic: 1 }, '2018')[0]!.description).toContain('Telepathy spell once per day');
  });
  it('gives a 2018 Swimmer a swim speed equal to their walking speed (not under 2024)', () => {
    const row = { name: 'Misty', level: 3, speed: 30, special_water: 1 };
    expect(trainerToRollModel(row, '2018').model.speeds).toEqual([{ type: 'walking', value: 30 }, { type: 'swimming', value: 30 }]);
    expect(trainerToRollModel(row, '2024').model.speeds).toBeUndefined();
    expect(trainerToRollModel({ ...row, special_water: 0 }, '2018').model.speeds).toBeUndefined();
  });
  it('is empty when the trainer has no path or specialization', () => {
    expect(trainerExtras({ path_name: '' })).toEqual([]);
  });
});

describe('poke5e add_pokemon params (catch → add to team)', () => {
  const ralts = {
    id: 'ralts', name: 'Ralts', types: ['psychic', 'fairy'], ac: 11, hp: 16, hitDice: 'd6', minLevel: 1,
    stats: { STR: 9, DEX: 12, CON: 10, INT: 10, WIS: 12, CHA: 10 },
    saves: ['WIS'], skillIds: ['insight'],
    abilities: [{ id: 'synchronize', hidden: false }, { id: 'telepathy', hidden: true }],
  };
  it('scales HP from base by level (base + per-level hit-die avg + CON mod)', () => {
    expect(scaledHp(ralts, 1)).toBe(16);      // at min level = base
    expect(scaledHp(ralts, 5)).toBe(16 + 4 * 4); // d6 avg 4 + CON mod 0 = 4/level
  });
  it('maps species, level, stats, and the caught level into add_pokemon params', () => {
    const p = buildAddPokemonParams('WKEY', ralts, 5);
    expect(p._write_key).toBe('WKEY');
    expect(p._species).toBe('ralts');
    expect(p._level).toBe(5);
    expect(p._hp_max).toBe(32);
    expect(p._hit_dice_max).toBe(5);
    expect(p._strength).toBe(9);
    // poke5e's live signature has no `_type` (species implies type) and no `_abilities`.
    expect(p._type).toBeUndefined();
    expect(p._abilities).toBeUndefined();
  });
  it('sets proficient skills/saves to the species defaults as booleans (`_prof_*`, not `_rank_*`)', () => {
    const p = buildAddPokemonParams('WKEY', ralts, 3);
    expect(p._prof_insight).toBe(true);
    expect(p._prof_athletics).toBe(false);
    expect(p._rank_insight).toBeUndefined(); // old param name is gone
    expect(p._save_wis).toBe(true);
    expect(p._save_str).toBe(false);
  });
});

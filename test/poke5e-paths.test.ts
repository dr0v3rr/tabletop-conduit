import { describe, it, expect } from 'vitest';
import { PATHS_2018, PATHS_2024 } from '../src/poke5e/path-data';
import {
  pathDef, activeFeatures, pathResource, restedResource, pokemonPathMods, trainerPathMods, pathHealing,
  pathActions, tmUsesTwice, pathChoiceFields,
} from '../src/poke5e/paths';
import { pokemonToCharacter } from '../src/poke5e/pokemon';
import { trainerToRollModel } from '../src/poke5e/source';

const trainer = (o: any = {}) => ({ level: 9, strength: 10, dexterity: 14, constitution: 10, intelligence: 16, wisdom: 14, charisma: 12, ...o });

describe('poke5e path data', () => {
  it('has all 13 paths in both editions, each with features at 2, 5, 9 and 15', () => {
    for (const list of [PATHS_2018, PATHS_2024]) {
      expect(list.map((p) => p.name)).toEqual(['Ace Trainer', 'Hobbyist', 'Poké Mentor', 'Researcher', 'Pokémon Collector', 'Nurse', 'Type Master', 'Commander', 'Grunt', 'Tactician', 'Ranger', 'Guru', 'Pokémon Breeder']);
      for (const p of list) for (const l of [2, 5, 9, 15] as const) expect(p.features[l].text.length).toBeGreaterThan(20);
    }
  });
  it('finds a path by its stored name, case-insensitively; a custom name is not a standard path', () => {
    expect(pathDef('ace trainer', '2024')?.name).toBe('Ace Trainer');
    expect(pathDef('Custom', '2024')).toBeUndefined();
  });
});

describe('poke5e path features by level', () => {
  it('unlocks features at 2, 5, 9 and 15', () => {
    expect([...activeFeatures(trainer({ level: 4, path_name: 'Grunt' }), '2024')]).toEqual(['Grunt|2']);
    expect([...activeFeatures(trainer({ level: 15, path_name: 'Grunt' }), '2024')]).toEqual(['Grunt|2', 'Grunt|5', 'Grunt|9', 'Grunt|15']);
  });
  it('Hobbyist 2018 Many Faces borrows a level 2/5/9 feature from another path', () => {
    const f = activeFeatures(trainer({ path_name: 'Hobbyist' }), '2018', { manyFaces: 'Ace Trainer|2' });
    expect(f.has('Ace Trainer|2')).toBe(true);
    expect(activeFeatures(trainer({ path_name: 'Hobbyist' }), '2018', { manyFaces: 'Ace Trainer|15' }).has('Ace Trainer|15')).toBe(false);
    expect(activeFeatures(trainer({ path_name: 'Hobbyist' }), '2024', { manyFaces: 'Ace Trainer|2' }).has('Ace Trainer|2')).toBe(false);
  });
});

describe('poke5e path resources', () => {
  it('uses each edition\'s formula and only once the feature is unlocked', () => {
    expect(pathResource(trainer({ path_name: 'Ace Trainer', path_resource: 2 }), '2024')).toEqual({ name: 'Battle Dice', max: 3, current: 2 }); // 1 + DEX(+2)
    expect(pathResource(trainer({ path_name: 'Ace Trainer' }), '2018')!.max).toBe(3); // 1 + WIS(+2)
    expect(pathResource(trainer({ level: 4, path_name: 'Ace Trainer' }), '2024')).toBeNull(); // at level 5
    expect(pathResource(trainer({ level: 6, path_name: 'Nurse' }), '2018')!.max).toBe(30); // level × 5
    expect(pathResource(trainer({ level: 2, path_name: 'Researcher' }), '2024')!.max).toBe(2); // proficiency bonus
    expect(pathResource(trainer({ level: 15, path_name: 'Guru' }), '2024')!.max).toBe(3); // 1 + WIS, per the feature text
    expect(pathResource(trainer({ path_name: 'Type Master' }), '2024')).toBeNull();
  });
  it('a long rest refills to the maximum, never lowering a higher count', () => {
    expect(restedResource(trainer({ path_name: 'Grunt', path_resource: 2 }), '2024')).toBe(9);
    expect(restedResource(trainer({ path_name: 'Grunt', path_resource: 12 }), '2024')).toBe(12);
  });
});

describe('poke5e path effects on Pokémon', () => {
  const pk = { id: 7, types: ['fire'] };
  it('Ace Trainer: +1 attack and damage from level 2', () => {
    const m = pokemonPathMods(trainer({ level: 2, path_name: 'Ace Trainer' }), '2024', {}, pk);
    expect(m.attack).toEqual([{ value: 1, label: 'Ace Trainer' }]);
    expect(m.damage).toEqual([{ value: 1, label: 'Ace Trainer' }]);
  });
  it('Ace Trainer 9: the chosen increase, unless already entered on poke5e', () => {
    expect(pokemonPathMods(trainer({ path_name: 'Ace Trainer' }), '2018', { maxPotential: 'speed' }, pk).speed).toEqual({ value: 10, label: 'Max Potential' });
    expect(pokemonPathMods(trainer({ path_name: 'Ace Trainer' }), '2024', { tacticalMastery: 'wis' }, pk).abilities).toEqual([{ ability: 'wis', value: 1, label: 'Tactical Mastery' }]);
    expect(pokemonPathMods(trainer({ path_name: 'Ace Trainer' }), '2024', { tacticalMastery: 'wis', statsOnPoke5e: true }, pk).abilities).toEqual([]);
    expect(pokemonPathMods(trainer({ path_name: 'Ace Trainer' }), '2024', {}, pk).notes.join(' ')).toMatch(/Tactical Mastery: choose/);
  });
  it('Type Master: STAB +1 per specialized type, Drawing Power, Storing Power, Releasing Power', () => {
    const row = trainer({ level: 15, path_name: 'Type Master', special_fire: 1, special_flying: 1 });
    const one = pokemonPathMods(row, '2024', { storingPowerType: 'flying' }, { id: 1, types: ['fire', 'normal'] });
    expect(one.stab).toEqual([{ value: 1, label: 'Type Master' }]);
    expect(one.attack).toEqual([{ value: 2, label: 'Drawing Power' }]);
    expect(one.resist).toEqual([{ type: 'flying', label: 'Storing Power' }]);
    expect(one.stabAnyMove).toBe('Releasing Power');
    expect(pokemonPathMods(row, '2024', {}, { id: 2, types: ['fire', 'flying'] }).stab[0]!.value).toBe(2);
    const off = pokemonPathMods(row, '2024', {}, { id: 3, types: ['water'] });
    expect(off.stab).toEqual([]); expect(off.attack).toEqual([]); expect(off.stabAnyMove).toBeNull();
  });
  it('Researcher 2018: the chosen WIS or INT (min 1) on every skill check; nothing under 2024', () => {
    expect(pokemonPathMods(trainer({ path_name: 'Researcher' }), '2018', { researcherStat: 'int' }, pk).skillAll).toEqual([{ value: 3, label: 'Researcher (INT)' }]);
    expect(pokemonPathMods(trainer({ path_name: 'Researcher', intelligence: 8 }), '2018', { researcherStat: 'int' }, pk).skillAll[0]!.value).toBe(1);
    expect(pokemonPathMods(trainer({ path_name: 'Researcher' }), '2024', { researcherStat: 'int' }, pk).skillAll).toEqual([]);
  });
  it('Hobbyist 2024 Generalist: half the trainer\'s proficiency bonus on unproficient skills', () => {
    expect(pokemonPathMods(trainer({ path_name: 'Hobbyist' }), '2024', {}, pk).skillUnproficient).toEqual({ value: 2, label: 'Generalist' });
    expect(pokemonPathMods(trainer({ path_name: 'Hobbyist' }), '2018', {}, pk).skillUnproficient).toBeNull();
  });
  it('Guru 5: proficiency in WIS saves', () => {
    expect(pokemonPathMods(trainer({ path_name: 'Guru' }), '2024', {}, pk).saveProf).toEqual([{ ability: 'WIS', label: 'Guru — Mind' }]);
  });
  it('Ranger 2024: the partner adds WIS to skill checks; Poké Assist gives advantage to moves of its types', () => {
    const row = trainer({ level: 15, path_name: 'Ranger' });
    expect(pokemonPathMods(row, '2024', { partnerPokemonId: 7 }, pk).skillAll).toEqual([{ value: 2, label: 'Ranger partner' }]);
    expect(pokemonPathMods(row, '2024', { partnerPokemonId: 8 }, pk).skillAll).toEqual([]);
    expect(pokemonPathMods(row, '2024', { partnerPokemonId: 8 }, pk, ['Grass']).moveAdvantageTypes).toEqual({ types: ['grass'], label: 'Poké Assist' });
  });
  it('2018 Loyalty: +1 to saves when Content or better (+2 with Commander), −1 when Upset or worse', () => {
    expect(pokemonPathMods(trainer(), '2018', {}, { ...pk, bondLevel: 2 }).saveAll).toEqual([{ value: 1, label: 'Loyalty' }]);
    expect(pokemonPathMods(trainer({ path_name: 'Commander' }), '2018', {}, { ...pk, bondLevel: 1 }).saveAll[0]!.value).toBe(2);
    expect(pokemonPathMods(trainer(), '2018', {}, { ...pk, bondLevel: -1 }).saveAll[0]!.value).toBe(-1);
    expect(pokemonPathMods(trainer(), '2024', {}, { ...pk, bondLevel: 3 }).saveAll).toEqual([]);
  });
});

describe('poke5e path effects on the Pokémon sheet', () => {
  const pk = { id: 7, species: 'charmander', type: ['fire'], level: 5, strength: 14, dexterity: 16, constitution: 12, intelligence: 10, wisdom: 10, charisma: 10, hp_max: 30, hp_cur: 30 };
  const tackle = { id: 'tackle', name: 'Tackle', type: 'normal', power: ['str', 'dex'], attack: { scope: 'melee' }, damage: { dice: { '1': '1d6' }, modifier: 'MOVE', type: ['normal'] } };
  const moves = { tackle };
  const moveset = [{ id: 1, move_id: 'tackle', pp_cur: 10, pp_max: 10 }];
  it('folds Ace Trainer\'s +1 into the attack bonus and damage, with the source in the tooltip', () => {
    const plain = pokemonToCharacter(pk, moveset, moves).spellcasting.spells[0];
    const pm = pokemonPathMods(trainer({ level: 2, path_name: 'Ace Trainer' }), '2024', {}, { id: 7, types: ['fire'] });
    const ace = pokemonToCharacter(pk, moveset, moves, [], [], '', {}, '2024', pm).spellcasting.spells[0];
    expect(ace.attackBonus).toBe(plain.attackBonus + 1);
    expect(ace.damageDice).toBe(`${plain.damageDice} + 1`);
    expect(ace.attackTip).toContain('+1 Ace Trainer');
  });
  it('Releasing Power adds STAB to an off-type damaging move', () => {
    const pm = pokemonPathMods(trainer({ level: 15, path_name: 'Type Master', special_fire: 1 }), '2024', { statsOnPoke5e: true }, { id: 7, types: ['fire'] });
    const t = pokemonToCharacter(pk, moveset, moves, [], [], '', {}, '2024', pm).spellcasting.spells[0];
    expect(t.damageTip).toContain('STAB');
  });
  it('raises an ability score, and makes WIS saves proficient', () => {
    const pm = pokemonPathMods(trainer({ path_name: 'Guru' }), '2024', {}, { id: 7, types: ['fire'] });
    pm.abilities.push({ ability: 'wis', value: 2, label: 'test' });
    const { model } = pokemonToCharacter(pk, [], {}, [], [], '', {}, '2024', pm);
    expect(model.abilities.WIS.score).toBe(12);
    expect(model.saves.WIS.proficient).toBe(true);
    expect(model.saves.WIS.mod).toBe(1 + 3);
  });
});

describe('poke5e path effects on the trainer', () => {
  it('raises path proficiencies to at least what the path grants', () => {
    const { model } = trainerToRollModel(trainer({ level: 2, path_name: 'Pokémon Collector' }), '2024');
    expect(model.skills['animal-handling'].expertise).toBe(true);
    const nurse = trainerToRollModel(trainer({ level: 2, path_name: 'Nurse' }), '2024').model;
    expect(nurse.skills.medicine.proficient).toBe(true);
  });
  it('Ranger: faster walking, and climbing and swimming speeds (2018: equal; 2024: half)', () => {
    expect(trainerPathMods(trainer({ level: 2, path_name: 'Ranger', speed: 30 }), '2018').speeds).toEqual([{ type: 'walking', value: 35 }, { type: 'climbing', value: 35 }, { type: 'swimming', value: 35 }]);
    expect(trainerPathMods(trainer({ level: 2, path_name: 'Ranger', speed: 30 }), '2024').speeds).toEqual([{ type: 'walking', value: 40 }, { type: 'climbing', value: 20 }, { type: 'swimming', value: 20 }]);
    expect(trainerPathMods(trainer({ level: 2, path_name: 'Ranger', speed: 40 }), '2024', { statsOnPoke5e: true }).speeds![0]!.value).toBe(40);
  });
  it('Generalist: half proficiency on the trainer\'s unproficient skills', () => {
    const m = trainerToRollModel(trainer({ path_name: 'Hobbyist' }), '2024').model;
    expect(m.skills.history.mod).toBe(3 + 2); // INT +3, half of PB 4
  });
  it('Catching Expert (2018): CHA on catch rolls', () => {
    expect(trainerPathMods(trainer({ path_name: 'Pokémon Collector' }), '2018').catchBonus).toEqual([{ value: 1, label: 'Catching Expert (CHA)' }]);
  });
});

describe('poke5e path healing, actions and choices', () => {
  it('Pokéchef treat: Poké Mentor under 2018, Nurse under 2024, growing at 9 and 15', () => {
    expect(pathHealing(trainer({ level: 5, path_name: 'Poké Mentor' }), '2018').treat).toBe('2d4+2');
    expect(pathHealing(trainer({ level: 9, path_name: 'Nurse' }), '2024').treat).toBe('3d10+6');
    expect(pathHealing(trainer({ level: 15, path_name: 'Nurse' }), '2024').treat).toBe('4d12+10');
    expect(pathHealing(trainer({ level: 9, path_name: 'Nurse' }), '2018').treat).toBeNull();
  });
  it('Nurse: +WIS on heals (2024), Healing Spirit rolls twice (2018)', () => {
    expect(pathHealing(trainer({ level: 2, path_name: 'Nurse' }), '2024').itemBonus).toEqual({ value: 2, label: 'Nurse (WIS)' });
    expect(pathHealing(trainer({ level: 9, path_name: 'Nurse' }), '2018').rollTwice).toBe('Healing Spirit');
  });
  it('Poké Mentor TMs last two uses', () => {
    expect(tmUsesTwice(trainer({ level: 2, path_name: 'Poké Mentor' }), '2024')).toBe(true);
    expect(tmUsesTwice(trainer({ level: 2, path_name: 'Nurse' }), '2024')).toBe(false);
  });
  it('battle and skill dice grow to d8 and d10 under 2024 only', () => {
    const die = (lvl: number, ed: '2018' | '2024') => pathActions(trainer({ level: lvl, path_name: 'Ace Trainer' }), ed).find((a) => a.id === 'battle-die')!.die;
    expect([die(5, '2024'), die(9, '2024'), die(15, '2024'), die(15, '2018')]).toEqual([6, 8, 10, 6]);
  });
  it('Grunt spends Shadow Points: Sabotage (any), Dark Advantage 3, Sinister Dodge 4, edition-specific 15', () => {
    const a = pathActions(trainer({ level: 15, path_name: 'Grunt' }), '2024');
    expect(a.map((x) => [x.id, x.cost])).toEqual([['sabotage', 'n'], ['dark-advantage', 3], ['sinister-dodge', 4], ['nefarious-stagger', 2]]);
    expect(pathActions(trainer({ level: 15, path_name: 'Grunt' }), '2018').at(-1)!.id).toBe('copy-meowth');
  });
  it('asks only for the choices the trainer\'s features need', () => {
    expect(pathChoiceFields(trainer({ level: 2, path_name: 'Researcher' }), '2018').map((c) => c.key)).toEqual(['researcherStat']);
    expect(pathChoiceFields(trainer({ level: 2, path_name: 'Researcher' }), '2024')).toEqual([]);
    expect(pathChoiceFields(trainer({ path_name: 'Ranger' }), '2024', {}, [{ id: 7, name: 'Vulpix' }]).map((c) => c.key)).toEqual(['partnerPokemonId', 'statsOnPoke5e']);
  });
});

describe('poke5e path checks found on review', () => {
  it('offers Partner vs wild only once a partner is chosen', () => {
    const row = trainer({ path_name: 'Ranger' });
    expect(pathActions(row, '2024').some((a) => a.id === 'partner-wild')).toBe(false);
    expect(pathActions(row, '2024', { partnerPokemonId: 7 }).find((a) => a.id === 'partner-wild')!.boost!.onlyPokemonId).toBe(7);
  });
  it('a Many Faces feature doesn\'t spend the Hobbyist\'s Skill Dice', () => {
    const a = pathActions(trainer({ path_name: 'Hobbyist' }), '2018', { manyFaces: 'Ace Trainer|5' });
    expect(a.find((x) => x.id === 'battle-die')!.cost).toBe(0);
    expect(a.find((x) => x.id === 'skill-die')!.cost).toBe(1);
  });
  it('2018 Loyalty reminds about its max HP increase, doubled by Commander', () => {
    const n = pokemonPathMods(trainer({ path_name: 'Commander' }), '2018', {}, { id: 1, types: [], bondLevel: 3, level: 6 }).notes.join(' ');
    expect(n).toContain('Loyal: max HP +12 (doubled by Commander)');
  });
});

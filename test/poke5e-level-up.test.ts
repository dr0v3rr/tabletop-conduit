import { describe, it, expect } from 'vitest';
import {
  dieSize, pokemonHitDie, trainerHitDie, featHpBonus, levelHpMod, hpGainFromTotal, averageHpGain,
  isPossibleGain, levelUpOverrides, pokemonLevelNotes, trainerLevelNotes, trainerAutoOverrides,
} from '../src/poke5e/level-up';

describe('poke5e level-up: hit dice', () => {
  it('reads die sizes in any of poke5e\'s spellings', () => {
    expect(dieSize('d8')).toBe(8);
    expect(dieSize('1d10')).toBe(10);
    expect(dieSize(12)).toBe(12);
    expect(dieSize(null)).toBeNull();
    expect(dieSize('')).toBeNull();
  });
  it('a Pokémon uses its custom hit die, else its species\'', () => {
    expect(pokemonHitDie({ hit_dice_size: 'd12' }, 'd6')).toBe(12);
    expect(pokemonHitDie({ hit_dice_size: null }, 'd10')).toBe(10);
    expect(pokemonHitDie({}, null)).toBe(6);
  });
  it('a trainer uses d8 under 2018 rules, d6 under 2024, or a custom size', () => {
    expect(trainerHitDie({}, '2018')).toBe(8);
    expect(trainerHitDie({}, '2024')).toBe(6);
    expect(trainerHitDie({ hit_dice_size: 'd10' }, '2024')).toBe(10);
  });
});

describe('poke5e level-up: HP', () => {
  it('adds the CON modifier, plus 2 for Tough', () => {
    expect(levelHpMod(14)).toEqual({ conMod: 2, featBonus: 0, mod: 2 });
    expect(levelHpMod(8, ['Alert', 'Tough'])).toEqual({ conMod: -1, featBonus: 2, mod: 1 });
    expect(featHpBonus(['tough '])).toBe(2);
  });
  it('a level always gives at least 1 HP', () => {
    expect(hpGainFromTotal(-1)).toBe(1);
    expect(hpGainFromTotal(7)).toBe(7);
  });
  it('the average is poke5e\'s ⌈½ + die/2⌉ + mod (d6 → 4, d8 → 5), at least 1', () => {
    expect(averageHpGain(6, 0)).toBe(4);
    expect(averageHpGain(8, 2)).toBe(7);
    expect(averageHpGain(6, -5)).toBe(1);
  });
  it('only accepts gains a roll could produce', () => {
    expect(isPossibleGain(3, 8, 2)).toBe(true);
    expect(isPossibleGain(10, 8, 2)).toBe(true);
    expect(isPossibleGain(11, 8, 2)).toBe(false);
    expect(isPossibleGain(2, 8, 2)).toBe(false);
    expect(isPossibleGain(1, 6, -3)).toBe(true); // a low roll still gives 1
    expect(isPossibleGain(2.5, 8, 0)).toBe(false);
  });
  it('raises level, hit dice and both current and max HP', () => {
    const row = { level: 5, hp_max: 30, hp_cur: 22, hit_dice_cur: 3, hit_dice_max: 5 };
    expect(levelUpOverrides(row, 6)).toEqual({ _level: 6, _hp_max: 36, _hp_cur: 28, _hit_dice_cur: 4, _hit_dice_max: 6 });
  });
});

describe('poke5e level-up: what else a level brings', () => {
  it('Pokémon: new moves at 2/6/10/14/18, ASI or feat at 4/8/12/16, Peak Power at 20', () => {
    expect(pokemonLevelNotes(6).join(' ')).toMatch(/moves/);
    expect(pokemonLevelNotes(8).join(' ')).toMatch(/Ability Score Improvement/);
    expect(pokemonLevelNotes(20).join(' ')).toMatch(/Peak Power/);
    expect(pokemonLevelNotes(3)).toEqual([]); // STAB rises by itself
  });
  it('trainer: path at 2, Epic Boon at 19 under 2024 but an ASI under 2018', () => {
    expect(trainerLevelNotes(2, '2024').join(' ')).toMatch(/trainer path/);
    expect(trainerLevelNotes(19, '2024').join(' ')).toMatch(/Epic Boon/);
    expect(trainerLevelNotes(19, '2018').join(' ')).toMatch(/Ability Score Improvement/);
    expect(trainerLevelNotes(10, '2024').join(' ')).toMatch(/Trainer's Resolve/);
  });
  it('Pokémon Tracker (13) sets Animal Handling to expertise without lowering it', () => {
    expect(trainerAutoOverrides({ rank_animal_handling: 1 }, 13)).toEqual({ _rank_animal_handling: 2 });
    expect(trainerAutoOverrides({ rank_animal_handling: 0 }, 12)).toEqual({});
  });
});

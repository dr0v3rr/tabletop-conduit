import { describe, it, expect } from 'vitest';
import { moveStat, pokemonToCharacter, statusMoveMods, moveWording } from '../src/poke5e/pokemon';

const pk = { species: 'charmander', nickname: 'Blaze', type: ['fire'], level: 5,
  strength: 14, dexterity: 16, constitution: 12, intelligence: 10, wisdom: 10, charisma: 10,
  hp_max: 30, hp_cur: 22, save_dex: true, prof_athletics: true };

const flamethrower = { id: 'flamethrower', name: 'Flamethrower', type: 'fire', power: ['str', 'dex'],
  damage: { dice: { '1': '2d8', '5': '2d10', '10': '3d10', '17': '4d12' }, modifier: 'MOVE', type: ['fire'] },
  save: { attribute: ['dex'], dc: 'MOVE' } };
const tackle = { id: 'tackle', name: 'Tackle', type: 'normal', power: ['str', 'dex'],
  attack: { scope: 'melee' }, damage: { dice: { '1': '1d6' }, modifier: 'MOVE', type: ['normal'] } };

describe('poke5e moveWording (for "Display in VTT")', () => {
  it('returns a plain-string description unchanged', () => {
    expect(moveWording('Puts the target to sleep.')).toBe('Puts the target to sleep.');
  });
  it('joins an array of prose lines', () => {
    expect(moveWording(['First line.', 'Second line.'])).toBe('First line. Second line.');
  });
  it('flattens a structured table element to "cell: cell" pairs (Fling-style)', () => {
    const desc = ['Throw your held item.', { type: 'table', headers: ['Item', 'Effect'], rows: [['Flame Orb', 'Burns'], ['Toxic Orb', 'Badly Poisons']] }];
    expect(moveWording(desc)).toBe('Throw your held item. Flame Orb: Burns Toxic Orb: Badly Poisons');
  });
  it('is empty for nullish input (so no button/card is produced)', () => {
    expect(moveWording(undefined)).toBe('');
    expect(moveWording(null)).toBe('');
  });
});

describe('poke5e moveStat', () => {
  it('carries the move wording + range through for "Display in VTT"', () => {
    const withDesc = { ...tackle, description: ['A full-body charge.'], range: '5ft' };
    const s = moveStat(withDesc, pk);
    expect(s.description).toBe('A full-body charge.');
    expect(s.range).toBe('5ft');
  });
  it('save move: DC = 8 + PB + best ability mod, level-scaled dice', () => {
    const s = moveStat(flamethrower, pk);
    expect(s.casting).toBe('save');
    expect(s.saveAbility).toBe('DEX');
    expect(s.saveDc).toBe(14); // 8 + PB(3) + DEXmod(3)
    expect(s.damageDice).toBe('2d10 + 6'); // level 5 -> 2d10, MOVE +3 + STAB +3 (Fire move on a Fire Pokémon)
    expect(s.damageType).toBe('fire');
  });
  it('attack move: to-hit = PB + best ability mod', () => {
    const s = moveStat(tackle, pk);
    expect(s.casting).toBe('attack');
    expect(s.attackBonus).toBe(6); // PB(3) + 3
    expect(s.damageDice).toBe('1d6 + 3');
  });
  it('OHKO move (Sheer Cold): prose "roll a d20" surfaces a d20 roll, no to-hit/damage', () => {
    const sheerCold = { id: 'sheer-cold', name: 'Sheer Cold', type: 'ice', power: 'none',
      description: ['Choose a target in range and roll a d20. On a 20, the target faints.'] };
    const s = moveStat(sheerCold, pk);
    expect(s.casting).toBe('utility');
    expect(s.rollDie).toBe('1d20');
    expect(s.damageDice).toBeUndefined();
    expect(s.attackBonus).toBeUndefined();
  });
  it('Metronome → d100, Acupressure → d6 from prose', () => {
    expect(moveStat({ id: 'metronome', name: 'Metronome', type: 'normal', power: 'varies', description: ['roll a d100. The resulting number is the TM number'] }, pk).rollDie).toBe('1d100');
    expect(moveStat({ id: 'acupressure', name: 'Acupressure', type: 'normal', power: 'none', description: ['roll a d6 and gain the following boost'] }, pk).rollDie).toBe('1d6');
  });
  it('auto-hit damage move (Swift): damage, no attack/save → autoHit, still rolls damage', () => {
    const swift = { id: 'swift', name: 'Swift', type: 'normal', power: ['dex'],
      damage: { dice: { '1': '1d4' }, modifier: 'MOVE', type: ['normal'] },
      description: ['Each hit for 1d4 normal damage. This move is guaranteed to hit.'] };
    const s = moveStat(swift, pk);
    expect(s.casting).toBe('utility');
    expect(s.autoHit).toBe(true);
    expect(s.damageDice).toBe('1d4 + 3'); // still has a damage roll
    expect(s.rollDie).toBeUndefined(); // not a bare-die move
  });
  it('charge / recharge moves get a reminder from their time field', () => {
    const solar = { id: 'solar-beam', name: 'Solar Beam', type: 'grass', power: ['wis'], time: '1 action, charge', description: ['charge up'] };
    const hyper = { id: 'hyper-beam', name: 'Hyper Beam', type: 'normal', power: ['str'], time: '1 action, recharge', damage: { dice: { '1': '3d8' }, modifier: 'MOVE', type: ['normal'] }, save: { attribute: ['dex'], dc: 'MOVE' } };
    expect(moveStat(solar, pk).note).toMatch(/charges now/i);
    expect(moveStat(hyper, pk).note).toMatch(/recharge/i);
    expect(moveStat({ id: 'tackle2', name: 'Tackle', type: 'normal', power: ['str'], time: '1 action', attack: { scope: 'melee' } }, pk).note).toBeUndefined();
  });
  it('status conditions produce move mods: poison/flinch disadvantage on attacks, burn damage note', () => {
    const atk = statusMoveMods('attack', true, false);
    expect(atk.find((m) => /poison/i.test(m.ability))).toMatchObject({ cond: { status: 'poison' }, attackDisadvantage: true });
    expect(atk.find((m) => /flinch/i.test(m.ability))).toMatchObject({ cond: { status: 'flinch' }, attackDisadvantage: true });
    expect(atk.find((m) => /burn/i.test(m.ability))).toMatchObject({ cond: { status: 'burn' }, note: expect.stringMatching(/lower/i) });
  });
  it('Guts negates the burn/poison move penalties (flinch still applies)', () => {
    const atk = statusMoveMods('attack', true, /*hasGuts*/ true);
    expect(atk.find((m) => /poison/i.test(m.ability))).toBeUndefined();
    expect(atk.find((m) => /burn/i.test(m.ability))).toBeUndefined();
    expect(atk.find((m) => /flinch/i.test(m.ability))).toBeDefined(); // flinch is not negated by Guts
  });
  it('a non-attack, non-damage move gets no roll-changing status mods — only the can-it-act reminders', () => {
    const mods = statusMoveMods('utility', false, false);
    expect(mods.some((m) => m.attackDisadvantage || m.attackAdvantage)).toBe(false);
    expect(mods.map((m) => m.ability).sort()).toEqual(['⚠ Asleep', '⚠ Confused', '⚠ Frozen', '⚠ Paralysis']);
  });
  it('Confused follows the rules edition (2018 d20 before acting, 2024 d8 at the start of the turn)', () => {
    const conf = (ed: '2018' | '2024') => statusMoveMods('utility', false, false, ed).find((m) => m.ability === '⚠ Confused')!.note;
    expect(conf('2018')).toMatch(/d20/);
    expect(conf('2024')).toMatch(/d8/);
  });
  it('Flinched gives the targets of a save move advantage', () => {
    expect(statusMoveMods('save', true, false).find((m) => /flinch/i.test(m.ability))?.note).toMatch(/advantage/);
  });
  it('a plain no-roll utility move stays a no-dice announcement', () => {
    const harden = { id: 'harden', name: 'Harden', type: 'normal', power: 'none', description: ['You tense your body, raising your AC by 1 until the end of your next turn.'] };
    const s = moveStat(harden, pk);
    expect(s.rollDie).toBeUndefined();
    expect(s.autoHit).toBeUndefined();
    expect(s.damageDice).toBeUndefined();
  });
});

describe('poke5e pokemonToCharacter', () => {
  const moves = { flamethrower, tackle };
  const moveset = [{ move_id: 'flamethrower', pp_cur: 10, pp_max: 10 }, { move_id: 'tackle', pp_cur: 20, pp_max: 20 }];
  const { model, hp, spellcasting } = pokemonToCharacter(pk, moveset, moves);
  it('builds a roll model with saves/skills and HP', () => {
    expect(model.name).toBe('Blaze');
    expect(model.profBonus).toBe(3);
    expect(model.saves.DEX).toEqual({ mod: 6, proficient: true });
    expect(hp).toEqual({ current: 22, max: 30, temp: 0, removed: 8 });
  });
  it('reads skills from poke5e\'s rank columns (expertise doubles), falling back to the old prof flag', () => {
    const ranked = { ...pk, prof_athletics: true, rank_stealth: 2, rank_perception: 1, prof_perception: false };
    const { model: m } = pokemonToCharacter(ranked, [], {});
    expect(m.skills.athletics).toMatchObject({ mod: 5, proficient: true, expertise: false }); // no rank → prof flag: STR +2 + PB 3
    expect(m.skills.stealth).toMatchObject({ mod: 9, proficient: true, expertise: true }); // DEX +3 + 2×PB 3
    expect(m.skills.perception).toMatchObject({ mod: 3, proficient: true }); // rank 1 wins over a stale false flag
  });
  it('exposes moves as rollable spells (plus the universal Struggle)', () => {
    expect(spellcasting.spells.map((s: any) => s.name)).toEqual(['Flamethrower', 'Tackle', 'Struggle']);
    expect(spellcasting.spells[1]).toMatchObject({ casting: 'attack', attackBonus: 6, damageDice: '1d6 + 3' });
    expect(spellcasting.spells[2]).toMatchObject({ name: 'Struggle', casting: 'attack', damageType: 'typeless' });
  });
});

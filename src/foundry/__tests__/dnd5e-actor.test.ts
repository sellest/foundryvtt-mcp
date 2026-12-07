import { describe, expect, it } from 'vitest';
import {
  deriveDnd5eArmorClass,
  deriveDnd5eCharacter,
  dnd5eAbilityModifier,
} from '../dnd5e-actor.js';
import type { WorldActor } from '../types.js';

function character(): WorldActor {
  return {
    _id: 'FYZEx1CBntDUFsvV',
    name: 'Character',
    type: 'character',
    system: {
      attributes: { hp: { value: 181, max: null, bonuses: { level: '', overall: '39' } } },
      abilities: { con: { value: 16 } },
    },
    items: [
      {
        _id: 'class',
        name: 'Class',
        type: 'class',
        system: {
          levels: 14,
          hd: { denomination: 'd10' },
          advancement: {
            hp: {
              type: 'HitPoints',
              value: Object.fromEntries(
                Array.from({ length: 14 }, (_, n) => [String(n + 1), n === 0 ? 'max' : 10]),
              ),
            },
          },
        },
      },
    ],
  };
}

describe('dnd5e source character data', () => {
  it('derives positive, negative, and zero ability modifiers; preserves prepared modifiers', () => {
    expect(dnd5eAbilityModifier({ value: 27 })).toBe(8);
    expect(dnd5eAbilityModifier({ value: 9 })).toBe(-1);
    expect(dnd5eAbilityModifier({ value: 10 })).toBe(0);
    expect(dnd5eAbilityModifier({ value: 16, mod: 4 })).toBe(4);
  });
  it('calculates heavy armor, shield and active bonuses without inactive/template effects', () => {
    const actor = character();
    actor.system.abilities = { dex: { value: 16 } };
    actor.system.attributes = { ac: { calc: 'default', flat: null, formula: '' } };
    actor.items = [
      {
        _id: 'armor',
        name: 'Armor',
        type: 'equipment',
        system: { equipped: true, type: { value: 'heavy' }, armor: { value: 18, dex: 0 } },
      },
      {
        _id: 'shield',
        name: 'Shield',
        type: 'equipment',
        system: { equipped: true, type: { value: 'shield' }, armor: { value: 2 } },
      },
      {
        _id: 'medal',
        name: 'Medal',
        type: 'equipment',
        system: { equipped: true },
        effects: [
          {
            transfer: true,
            disabled: false,
            system: { changes: [{ key: 'system.attributes.ac.bonus', type: 'add', value: '+1' }] },
          } as never,
        ],
      },
      {
        _id: 'inactive',
        name: 'Inactive',
        type: 'equipment',
        system: { equipped: false },
        effects: [
          {
            transfer: true,
            system: { changes: [{ key: 'system.attributes.ac.bonus', type: 'add', value: 100 }] },
          } as never,
        ],
      },
      {
        _id: 'spell',
        name: 'Spell',
        type: 'spell',
        system: {},
        effects: [
          {
            transfer: false,
            system: { changes: [{ key: 'system.attributes.ac.bonus', type: 'add', value: 100 }] },
          } as never,
        ],
      },
    ];
    actor.effects = [
      {
        disabled: false,
        system: { changes: [{ key: 'system.attributes.ac.bonus', type: 'add', value: 2 }] },
      } as never,
    ];
    expect(deriveDnd5eArmorClass(actor)).toBe(23);
  });
  it('respects dexterity caps, natural/flat AC, and custom arithmetic formulas', () => {
    const actor = character();
    actor.system.abilities = { dex: { value: 18 }, wis: { value: 16 } };
    actor.items = [
      {
        _id: 'armor',
        name: 'Armor',
        type: 'equipment',
        system: { equipped: true, type: { value: 'medium' }, armor: { value: 14, dex: 2 } },
      },
    ];
    actor.system.attributes = { ac: { calc: 'default' } };
    expect(deriveDnd5eArmorClass(actor)).toBe(16);
    actor.system.attributes = { ac: { calc: 'unarmoredMonk' } };
    expect(deriveDnd5eArmorClass(actor)).toBe(17);
    actor.system.attributes = {
      ac: { calc: 'custom', formula: '(10 + @abilities.dex.mod) + 2 * 3' },
    };
    expect(deriveDnd5eArmorClass(actor)).toBe(20);
    actor.system.attributes = { ac: { calc: 'flat', flat: 0 } };
    expect(deriveDnd5eArmorClass(actor)).toBe(0);
    actor.system.attributes = { ac: { calc: 'natural', flat: 19 } };
    expect(deriveDnd5eArmorClass(actor)).toBe(19);
  });
  it('preserves prepared AC and leaves unsupported formulas unknown', () => {
    const actor = character();
    actor.system.attributes = { ac: { value: 25 } };
    expect(deriveDnd5eArmorClass(actor)).toBe(25);
    actor.system.attributes = { ac: { calc: 'custom', formula: '1d20' } };
    expect(deriveDnd5eArmorClass(actor)).toBeUndefined();
    actor.system.attributes = { ac: { calc: 'custom', formula: '@missing.field + 10' } };
    expect(deriveDnd5eArmorClass(actor)).toBeUndefined();
  });
  it('reconstructs the reported character from class advancements and CON', () => {
    expect(deriveDnd5eCharacter(character())).toEqual({ level: 14, hpMax: 221 });
  });
  it('handles multiclass, average rolls, and array advancements', () => {
    const actor = character();
    actor.items = [
      {
        _id: 'a',
        name: 'A',
        type: 'class',
        system: {
          levels: 2,
          hd: { denomination: 'd10' },
          advancement: [{ type: 'HitPoints', value: { 1: 'max', 2: 'avg' } }],
        },
      },
      {
        _id: 'b',
        name: 'B',
        type: 'class',
        system: { levels: 1, hitDice: 'd6', advancement: [{ type: 'HitPoints', value: { 1: 4 } }] },
      },
    ];
    expect(deriveDnd5eCharacter(actor)).toEqual({ level: 3, hpMax: 68 });
  });
  it('preserves an explicit HP override of zero', () => {
    const actor = character();
    (actor.system.attributes as { hp: { max: number } }).hp.max = 0;
    expect(deriveDnd5eCharacter(actor)).toEqual({ level: 14 });
  });
  it('does not guess missing advancement values or custom bonus formulas', () => {
    const actor = character();
    actor.items![0]!.system.advancement = [];
    expect(deriveDnd5eCharacter(actor)).toEqual({ level: 14 });
    const formulaActor = character();
    (
      formulaActor.system.attributes as { hp: { bonuses: { overall: string } } }
    ).hp.bonuses.overall = '1d4';
    expect(deriveDnd5eCharacter(formulaActor)).toEqual({ level: 14 });
  });
  it('does not apply character calculations to NPCs', () => {
    const actor = character();
    actor.type = 'npc';
    expect(deriveDnd5eCharacter(actor)).toEqual({});
  });
});

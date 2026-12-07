import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import type { FoundryClient } from '../../../foundry/client.js';
import type { WorldActor } from '../../../foundry/types.js';
import { getAllTools } from '../../definitions.js';
import { routeToolRequest } from '../../router.js';
import { handleGetActorItems } from '../actor-items.js';

const ID = 'FYZEx1CBntDUFsvV';
const actor: WorldActor = {
  _id: ID,
  name: 'Hero',
  type: 'character',
  system: {},
  items: [
    {
      _id: 'weapon',
      name: 'Sword',
      type: 'weapon',
      system: { quantity: 0, equipped: false, description: { value: '<p>A sword</p>' } },
    },
    {
      _id: 'feat',
      name: 'Feature',
      type: 'feat',
      system: { description: { value: '<p>Feature rules</p>' } },
    },
    { _id: 'class', name: 'Class', type: 'class', system: { levels: 14 } },
    { _id: 'race', name: 'Race', type: 'race', system: {} },
    { _id: 'background', name: 'Background', type: 'background', system: {} },
    {
      _id: 'spell',
      name: 'Cantrip',
      type: 'spell',
      system: { level: 0, prepared: 2, method: 'spell', school: 'evo', description: 'Spell rules' },
    },
  ],
};
const clientFor = (value: WorldActor | undefined, connected = true) =>
  ({
    getWorldData: () => (connected ? {} : null),
    getRawActor: (id: string) => (id === ID ? value : undefined),
  }) as unknown as FoundryClient;

describe('get_actor_items', () => {
  it('is advertised and routed, and groups embedded items with their IDs and stored fields', async () => {
    expect(
      getAllTools().find((tool) => tool.name === 'get_actor_items')?.inputSchema.required,
    ).toEqual(['actor_id']);
    const result = await routeToolRequest(
      'get_actor_items',
      { actor_id: ID },
      clientFor(actor),
      undefined as never,
      undefined as never,
    );
    const data = JSON.parse(result.content[0]!.text!);
    expect(data.actor_id).toBe(ID);
    expect(data.counts).toEqual({ inventory: 1, features: 4, spells: 1 });
    expect(data.inventory[0]).toMatchObject({
      item_id: 'weapon',
      name: 'Sword',
      quantity: 0,
      equipped: false,
      description: '<p>A sword</p>',
    });
    expect(data.spells[0]).toMatchObject({
      item_id: 'spell',
      level: 0,
      prepared: 2,
      method: 'spell',
    });
    expect(data.features.map((item: { item_id: string }) => item.item_id)).toEqual([
      'feat',
      'class',
      'race',
      'background',
    ]);
  });
  it('accepts an actor UUID and supports a compact roster', async () => {
    const result = await handleGetActorItems(
      { actor_id: `Actor.${ID}`, include_descriptions: false },
      clientFor(actor),
    );
    const data = JSON.parse(result.content[0]!.text);
    expect(data.actor_id).toBe(ID);
    expect(data.inventory[0]).not.toHaveProperty('description');
    expect(data.features[0]).not.toHaveProperty('description');
    expect(data.spells[0]).not.toHaveProperty('description');
  });
  it('returns empty groups when an actor has no items', async () => {
    const result = await handleGetActorItems(
      { actor_id: ID },
      clientFor({ ...actor, items: undefined }),
    );
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      inventory: [],
      features: [],
      spells: [],
    });
  });
  it('summarizes NPC attacks and spells, preserving activity IDs and actual roll inputs', async () => {
    const npc: WorldActor = {
      ...actor,
      name: 'Monster',
      type: 'npc',
      items: [
        {
          _id: 'claw',
          name: 'Claw',
          type: 'weapon',
          system: {
            weight: 0,
            price: { value: 0, denomination: 'gp' },
            rarity: '',
            container: null,
            quantity: 1,
            equipped: false,
            uses: { spent: 0, max: '', recovery: [] },
            description: {
              value:
                '<div class="ve-rd__b ve-rd__b--3"><p data-roll-name-ancestor="Claw">Hit &amp; slash.</p><p>Deal &#x32;d6 damage.</p></div>',
            },
            activities: {
              attackKey: {
                _id: 'differentId',
                type: 'attack',
                attack: { bonus: '7', flat: true },
                damage: {
                  parts: [{ number: 2, denomination: 6, bonus: '4', types: ['slashing'] }],
                },
              },
              saveKey: {
                type: 'save',
                save: { ability: ['dex'], dc: { calculation: '', formula: '15' } },
              },
            },
          },
        },
        {
          _id: 'slow',
          name: 'Slow',
          type: 'spell',
          system: {
            level: 3,
            method: 'innate',
            properties: ['v', 's', 'm'],
            materials: { value: 'molasses' },
            target: { template: { type: 'cube', size: 40 } },
            description: 'Long spell description',
            activities: { castKey: { type: 'save', damage: { parts: [] } } },
          },
        },
      ],
    };
    const { content } = await handleGetActorItems({ actor_id: ID }, clientFor(npc));
    const text = content[0]!.text;
    expect(text).toContain('claw · Claw · weapon');
    expect(text).toContain('Hit & slash. Deal 2d6 damage.');
    expect(text).toContain('activity_id=attackKey attack');
    expect(text).toContain('attack=+7 {"flat":true}');
    expect(text).toContain('damage=2d6+4 slashing');
    expect(text).toContain('activity_id=saveKey save');
    expect(text).toContain('"formula":"15"');
    expect(text).toContain(
      'slow · Slow · spell · level=3 · method=innate · activity_id=castKey save',
    );
    for (const omitted of [
      'weight=',
      'price=',
      'rarity=',
      'container=',
      'quantity=',
      'equipped=',
      'uses=',
      '<div',
      '<p',
      'data-roll',
      'differentId',
      'molasses',
      'template',
      'Long spell description',
      'properties=',
    ]) {
      expect(text).not.toContain(omitted);
    }
    expect(npc.items?.[0]?.system.description).toEqual({
      value:
        '<div class="ve-rd__b ve-rd__b--3"><p data-roll-name-ancestor="Claw">Hit &amp; slash.</p><p>Deal &#x32;d6 damage.</p></div>',
    });
  });
  it('omits default NPC inventory fields but retains meaningful values and feature uses', async () => {
    const defaults = {
      weight: { value: 0, units: 'lb' },
      price: { value: 0, denomination: 'gp' },
      rarity: 'common',
      container: '',
      quantity: 1,
      equipped: false,
      uses: { value: 0, max: 0, per: '' },
    };
    const npc: WorldActor = {
      ...actor,
      type: 'npc',
      items: [
        { _id: 'empty', name: 'Empty', type: 'loot', system: defaults },
        {
          _id: 'gem',
          name: 'Gem',
          type: 'loot',
          system: {
            weight: { value: 2, units: 'lb' },
            price: { value: 100, denomination: 'gp' },
            rarity: 'rare',
            container: 'bag',
            quantity: 0,
            equipped: true,
          },
        },
        {
          _id: 'feat',
          name: 'Breath',
          type: 'feat',
          system: {
            ...defaults,
            uses: { spent: 0, max: '3', recovery: [] },
            description: '<p>Fire</p>',
            activities: {
              fire: {
                type: 'save',
                uses: { spent: 0, max: '', recovery: [{ period: 'recharge', formula: '5' }] },
              },
            },
          },
        },
        {
          _id: 'cantrip',
          name: 'Cantrip',
          type: 'spell',
          system: { level: 0, preparation: { mode: 'atwill' } },
        },
      ],
    };
    const { content } = await handleGetActorItems(
      { actor_id: ID, include_descriptions: false },
      clientFor(npc),
    );
    const text = content[0]!.text;
    expect(text.split('\n').find((line) => line.startsWith('empty ·'))).toBe(
      'empty · Empty · loot',
    );
    expect(text).toContain('weight={"value":2,"units":"lb"}');
    expect(text).toContain('price={"value":100,"denomination":"gp"}');
    expect(text).toContain('rarity="rare" · container="bag" · quantity=0 · equipped=true');
    expect(text).toContain('3/3');
    expect(text).toContain('recharge 5–6');
    expect(text).not.toContain('Fire');
    expect(text).toContain('cantrip · Cantrip · spell · level=0 · method=atwill');
  });
  it('returns NPC empty counts and leaves other actor types in JSON format', async () => {
    const npc = await handleGetActorItems(
      { actor_id: ID },
      clientFor({ ...actor, type: 'npc', items: [] }),
    );
    expect(npc.content[0]!.text).toBe(
      `actor_id=${ID} · Hero · npc\ninventory (0)\nfeatures (0)\nspells (0)`,
    );
    const other = await handleGetActorItems(
      { actor_id: ID },
      clientFor({ ...actor, type: 'vehicle' }),
    );
    expect(JSON.parse(other.content[0]!.text).inventory[0].quantity).toBe(0);
  });
  it('recursively removes empty damage and consumption defaults and formats multiple damage parts', async () => {
    const emptyPart = {
      number: null,
      denomination: null,
      bonus: '',
      types: [],
      custom: { enabled: false, formula: '' },
      scaling: { mode: '', number: 1, formula: '' },
    };
    const npc: WorldActor = {
      ...actor,
      type: 'npc',
      items: [
        {
          _id: 'mace',
          name: 'Mace',
          type: 'weapon',
          system: {
            damage: { base: emptyPart, versatile: emptyPart },
            activities: {
              hit: {
                type: 'attack',
                attack: { bonus: '0', flat: false, type: { classification: '', value: 'melee' } },
                damage: {
                  critical: {},
                  includeBase: true,
                  parts: [
                    {
                      ...emptyPart,
                      number: 2,
                      denomination: 8,
                      bonus: '@mod',
                      types: ['bludgeoning'],
                    },
                    { ...emptyPart, number: 2, denomination: 8, types: ['force'] },
                  ],
                },
                consumption: { scaling: { allowed: false }, spellSlot: true, targets: [] },
                save: { ability: [], dc: { calculation: '', formula: '0', override: false } },
              },
            },
          },
        },
      ],
    };
    const before = JSON.stringify(npc);
    const result = await handleGetActorItems({ actor_id: ID }, clientFor(npc));
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('damage=2d8+@mod bludgeoning; 2d8 force');
    expect(text).toContain('attack=melee +0');
    expect(text).toContain('save={"dc":{"formula":"0"}}');
    for (const omitted of [
      'base=',
      'versatile=',
      'consumption=',
      'critical',
      'custom',
      'scaling',
      'includeBase',
      'classification',
      'override',
      'flat',
      'false',
      'parts',
    ]) {
      expect(text).not.toContain(omitted);
    }
    expect(JSON.stringify(npc)).toBe(before);
    expect(text.match(/damage=/g)).toHaveLength(1);
  });
  it('preserves meaningful base/versatile damage, custom formulas, scaling and resource targets', async () => {
    const npc: WorldActor = {
      ...actor,
      type: 'npc',
      items: [
        {
          _id: 'weapon',
          name: 'Weapon',
          type: 'weapon',
          system: {
            damage: {
              base: { number: 1, denomination: 6, bonus: '-2', types: ['piercing'] },
              versatile: { number: 1, denomination: 8, bonus: '0', types: ['piercing'] },
            },
            activities: {
              hit: {
                type: 'attack',
                damage: {
                  critical: { bonus: '1d6' },
                  parts: [
                    {
                      custom: { enabled: true, formula: '(@mod + 2) * 2' },
                      types: ['fire'],
                      scaling: { mode: 'whole', number: 2 },
                    },
                    { number: 2, denomination: 4, bonus: '+3', types: ['cold'] },
                    { unknownFormula: 'external', types: ['force'] },
                  ],
                },
                consumption: {
                  scaling: { allowed: true },
                  spellSlot: true,
                  targets: [
                    {
                      type: 'itemUses',
                      target: 'resource',
                      value: '1',
                      scaling: { mode: '', formula: '' },
                    },
                  ],
                },
                check: { dc: { value: 0 }, flags: { empty: {}, off: false } },
              },
            },
          },
        },
      ],
    };
    const result = await handleGetActorItems({ actor_id: ID }, clientFor(npc));
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('damage=base=1d6-2 piercing; versatile=1d8 piercing');
    expect(text).toContain('critical={"bonus":"1d6"}');
    expect(text).toContain('(@mod + 2) * 2 fire {"scaling":{"mode":"whole","number":2}}');
    expect(text).toContain('2d4+3 cold');
    expect(text).toContain('{"unknownFormula":"external","types":["force"]}');
    expect(text).toContain(
      'consumption={"scaling":{"allowed":true},"targets":[{"type":"itemUses","target":"resource","value":"1"}]}',
    );
    expect(text).toContain('check={"dc":{"value":0}}');
  });
  it('advertises and routes full_json, returning unpruned NPC system data', async () => {
    const system = {
      description: { value: '<p>Raw</p>' },
      damage: { base: { types: [], custom: { enabled: false } } },
      activities: {
        hit: {
          type: 'attack',
          damage: {
            critical: {},
            includeBase: true,
            parts: [{ number: 2, denomination: 8, bonus: '@mod', types: ['bludgeoning'] }],
          },
          consumption: { scaling: { allowed: false }, spellSlot: true, targets: [] },
        },
      },
    };
    const npc: WorldActor = {
      ...actor,
      type: 'npc',
      items: [{ _id: 'mace', name: 'Mace', type: 'weapon', system }],
    };
    expect(
      getAllTools().find((tool) => tool.name === 'get_actor_items')?.inputSchema.properties,
    ).toHaveProperty('full_json');
    const result = await routeToolRequest(
      'get_actor_items',
      { actor_id: ID, full_json: true },
      clientFor(npc),
      undefined as never,
      undefined as never,
    );
    expect(JSON.parse(result.content[0]?.text ?? '').inventory[0].system).toEqual(system);
    const withoutDescription = await handleGetActorItems(
      { actor_id: ID, full_json: true, include_descriptions: false },
      clientFor(npc),
    );
    const { description: _description, ...expected } = system;
    expect(JSON.parse(withoutDescription.content[0]?.text ?? '').inventory[0].system).toEqual(
      expected,
    );
    expect(system.description.value).toBe('<p>Raw</p>');
    const pc = await handleGetActorItems({ actor_id: ID, full_json: true }, clientFor(actor));
    expect(JSON.parse(pc.content[0]?.text ?? '').inventory[0]).toMatchObject({
      quantity: 0,
      equipped: false,
    });
  });
  it.each([
    [
      'uses',
      { spent: 0, max: '1', recovery: [{ period: 'recharge', formula: '5', type: 'recoverAll' }] },
      'recharge 5–6, 1/1',
    ],
    ['range', { value: 20, long: 60, units: 'ft' }, 'range=20/60 ft'],
    ['range', { value: 5, long: null, units: 'ft', override: false }, 'range=5 ft'],
    ['range', { value: 0, units: 'ft', special: 'touch' }, 'range=0 ft {"special":"touch"}'],
    ['range', { units: 'self' }, 'range=self'],
    ['attack', { type: { value: 'melee' }, ability: 'str', bonus: '2' }, 'attack=melee str +2'],
    [
      'attack',
      {
        type: { value: 'ranged', classification: 'spell' },
        ability: 'dex',
        bonus: '-2',
        flat: true,
      },
      'attack=ranged dex -2 {"type":{"classification":"spell"},"flat":true}',
    ],
    ['attack', { bonus: '@prof' }, 'attack=+@prof'],
    ['activation', { type: 'action', value: 1 }, 'action'],
    [
      'activation',
      { type: 'bonus', value: '1', condition: 'while hidden' },
      'bonus {"condition":"while hidden"}',
    ],
    ['activation', { type: 'legendary', value: 2 }, '2 legendary'],
    ['activation', { type: 'special', value: 0 }, '0 special'],
    [
      'uses',
      { spent: 0, max: '1', recovery: [{ period: 'recharge', formula: '5' }] },
      'recharge 5–6, 1/1',
    ],
    [
      'uses',
      { spent: 1, max: 1, recovery: [{ period: 'recharge', formula: '6' }] },
      'recharge 6, 0/1',
    ],
    ['uses', { value: 2, max: 3, per: 'day' }, '2/3 {"per":"day"}'],
    [
      'uses',
      { spent: 1, max: 3, recovery: [{ period: 'day', type: 'recoverAll' }] },
      '2/3 {"recovery":[{"period":"day","type":"recoverAll"}]}',
    ],
    [
      'uses',
      {
        spent: 0,
        max: '@prof',
        recovery: [{ period: 'recharge', formula: '1d6 >= 5', type: 'custom' }],
      },
      'recharge 1d6 >= 5 {"spent":0,"max":"@prof","recovery":[{"type":"custom"}]}',
    ],
    ['uses', { spent: 0, max: '@prof' }, 'uses={"spent":0,"max":"@prof"}'],
  ])('compacts NPC %s from %j to %s at item and activity level', async (key, value, expected) => {
    const npc: WorldActor = {
      ...actor,
      type: 'npc',
      items: [
        {
          _id: 'feature',
          name: 'Feature',
          type: 'feat',
          system: {
            [key as string]: value,
            activities: { active: { type: 'utility', [key as string]: value } },
          },
        },
      ],
    };
    const before = JSON.stringify(npc);
    const result = await handleGetActorItems(
      { actor_id: ID, include_descriptions: false },
      clientFor(npc),
    );
    const text = result.content[0]?.text ?? '';
    expect(text).toContain(expected as string);
    // Attack parameters live on activities; activity ranges require override=true.
    if (key === 'range') {
      expect(text.split(expected as string)).toHaveLength(2);
      expect(text.split('activity_id=active')[1]).not.toContain('range=');
    } else if (key !== 'attack') {
      expect(text.split(expected as string)).toHaveLength(3);
    }
    const full = await handleGetActorItems({ actor_id: ID, full_json: true }, clientFor(npc));
    expect(JSON.parse(full.content[0]?.text ?? '').features[0].system).toEqual(
      npc.items?.[0]?.system,
    );
    expect(JSON.stringify(npc)).toBe(before);
  });
  it.each([
    [{ units: 'self' }, undefined],
    [{ units: 'self', override: false }, undefined],
    [{ value: 30, units: 'ft', override: false }, undefined],
    [{ value: 30, units: 'ft', override: true }, 'range=30 ft {"override":true}'],
    [{ units: 'self', override: true }, 'range=self {"override":true}'],
  ])('only shows an explicitly overridden NPC activity range %j', async (range, expected) => {
    const npc: WorldActor = {
      ...actor,
      type: 'npc',
      items: [
        {
          _id: 'bolt',
          name: 'Force Bolt',
          type: 'weapon',
          system: {
            range: { value: 120, units: 'ft' },
            activities: { bolt: { type: 'attack', range } },
          },
        },
      ],
    };
    const result = await handleGetActorItems({ actor_id: ID }, clientFor(npc));
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('range=120 ft');
    const activity = text.split('activity_id=bolt')[1] ?? '';
    if (expected === undefined) {
      expect(activity).not.toContain('range=');
    } else {
      expect(activity).toContain(expected);
    }
    const full = await handleGetActorItems({ actor_id: ID, full_json: true }, clientFor(npc));
    expect(
      JSON.parse(full.content[0]?.text ?? '').inventory[0].system.activities.bolt.range,
    ).toEqual(range);
  });
  it.each([
    {},
    { actor_id: '../actor' },
    { actor_id: ID, include_descriptions: 'false' },
    { actor_id: ID, full_json: 'true' },
  ])('rejects invalid input %j', async (args) => {
    await expect(handleGetActorItems(args, clientFor(actor))).rejects.toThrow(McpError);
  });
  it('reports missing actors and unavailable world data instead of returning an empty roster', async () => {
    await expect(handleGetActorItems({ actor_id: ID }, clientFor(undefined))).rejects.toThrow(
      'Actor not found',
    );
    await expect(handleGetActorItems({ actor_id: ID }, clientFor(actor, false))).rejects.toThrow(
      'require loaded Socket.IO world data',
    );
  });
});

describe('get_actor_items NPC description sanitizing', () => {
  it('leaves no tag behind when markup is nested to survive a single pass', async () => {
    const npc: WorldActor = {
      _id: ID,
      name: 'Cultist',
      type: 'npc',
      system: {},
      items: [
        {
          _id: 'feat',
          name: 'Dark Rite',
          type: 'feat',
          system: {
            description:
              '<p>Before</p><scr<script>x</script>ipt>alert(1)</script><!<!-- -->-- hidden --><b>After</b>',
          },
        },
      ],
    };
    const { content } = await handleGetActorItems({ actor_id: ID }, clientFor(npc));
    const text = content[0]?.text ?? '';
    expect(text).toContain('Before');
    expect(text).toContain('After');
    expect(text).not.toMatch(/<\s*\/?\s*script/i);
    expect(text).not.toContain('<!--');
    expect(text).not.toMatch(/<[a-z!/][^>]*>/i);
  });
});

import { McpError } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it, vi } from 'vitest';
import { FoundryClient } from '../../../foundry/client.js';
import type { FoundryItem } from '../../../foundry/types.js';
import { getAllTools } from '../../definitions.js';
import { routeToolRequest } from '../../router.js';
import {
  handleCreateActorItem,
  handleDeleteActorItem,
  handleUpdateActorItem,
} from '../item-mutations.js';

const VALID_ACTOR_ID = 'abcdefABCDEF0123';
const VALID_ITEM_ID = '0123456789abcdef';

const sampleItem: FoundryItem = {
  _id: VALID_ITEM_ID,
  name: 'Longsword',
  type: 'weapon',
};

const featWithActivity: FoundryItem = {
  _id: VALID_ITEM_ID,
  name: 'Action Surge',
  type: 'feat',
};

const createMockClient = (overrides: Partial<FoundryClient> = {}): FoundryClient => {
  return {
    createActorItem: vi.fn(async () => sampleItem),
    updateActorItem: vi.fn(async () => sampleItem),
    deleteActorItem: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as FoundryClient;
};

describe('item mutation handlers', () => {
  describe('handleCreateActorItem', () => {
    it('creates an item from an inline source', async () => {
      const mockClient = createMockClient();
      const result = await handleCreateActorItem(
        {
          actorId: VALID_ACTOR_ID,
          source: { type: 'inline', item: { type: 'weapon', name: 'Longsword' } },
        },
        mockClient,
      );

      expect(result.content[0].type).toBe('text');
      expect(result.content[0].text).toContain('Item Created');
      expect(result.content[0].text).toContain('Longsword');
      expect(result.content[0].text).toContain('D&D 5e v4+ activity schema');
      expect(mockClient.createActorItem).toHaveBeenCalledWith(VALID_ACTOR_ID, {
        type: 'inline',
        item: { type: 'weapon', name: 'Longsword' },
      });
    });

    it('creates an item from a compendium source (passes ids through)', async () => {
      const mockClient = createMockClient();
      const result = await handleCreateActorItem(
        {
          actorId: VALID_ACTOR_ID,
          source: { type: 'compendium', compendiumId: 'dnd5e.items', itemId: VALID_ITEM_ID },
        },
        mockClient,
      );

      expect(result.content[0].text).toContain('compendium dnd5e.items');
      expect(mockClient.createActorItem).toHaveBeenCalledWith(VALID_ACTOR_ID, {
        type: 'compendium',
        compendiumId: 'dnd5e.items',
        itemId: VALID_ITEM_ID,
      });
    });

    it('rejects an empty actorId with InvalidParams', async () => {
      const mockClient = createMockClient();
      await expect(
        handleCreateActorItem(
          { actorId: '', source: { type: 'inline', item: { name: 'x', type: 'weapon' } } },
          mockClient,
        ),
      ).rejects.toThrow(McpError);
    });

    it('rejects a missing source with InvalidParams', async () => {
      const mockClient = createMockClient();
      await expect(
        handleCreateActorItem(
          {
            actorId: VALID_ACTOR_ID,
            source: undefined as unknown as { type: 'inline'; item: Partial<FoundryItem> },
          },
          mockClient,
        ),
      ).rejects.toThrow(McpError);
    });

    it('rejects an unknown source type with InvalidParams', async () => {
      const mockClient = createMockClient();
      await expect(
        handleCreateActorItem(
          {
            actorId: VALID_ACTOR_ID,
            source: { type: 'bogus' } as unknown as { type: 'inline'; item: Partial<FoundryItem> },
          },
          mockClient,
        ),
      ).rejects.toThrow(McpError);
    });

    it('propagates a not-found error from the client', async () => {
      const mockClient = createMockClient({
        createActorItem: vi.fn(async () => {
          throw new Error('Actor not found: abcdefABCDEF0123');
        }),
      });
      await expect(
        handleCreateActorItem(
          {
            actorId: VALID_ACTOR_ID,
            source: { type: 'inline', item: { name: 'x', type: 'weapon' } },
          },
          mockClient,
        ),
      ).rejects.toThrow(McpError);
    });

    it('surfaces the write-disabled guard error', async () => {
      const mockClient = createMockClient({
        createActorItem: vi.fn(async () => {
          throw new Error(
            'Write operations are disabled. Set FOUNDRY_WRITE_ENABLED=true to allow game-state mutation.',
          );
        }),
      });
      await expect(
        handleCreateActorItem(
          {
            actorId: VALID_ACTOR_ID,
            source: { type: 'inline', item: { name: 'x', type: 'weapon' } },
          },
          mockClient,
        ),
      ).rejects.toThrow('FOUNDRY_WRITE_ENABLED');
    });
  });

  describe('handleUpdateActorItem', () => {
    it('advertises and routes top-level name/img without requiring a system patch', async () => {
      const schema = getAllTools().find((tool) => tool.name === 'update_actor_item')?.inputSchema;
      expect(schema?.required).toEqual(['actorId', 'itemId']);
      expect(schema?.properties).toHaveProperty('name');
      expect(schema?.properties).toHaveProperty('img');
      expect(schema?.anyOf).toEqual([
        { required: ['patch'] },
        { required: ['name'] },
        { required: ['img'] },
      ]);
      const mockClient = createMockClient({
        updateActorItem: vi.fn(async () => ({ ...sampleItem, name: 'Force Bolt' })),
      });
      const result = await routeToolRequest(
        'update_actor_item',
        {
          actorId: VALID_ACTOR_ID,
          itemId: VALID_ITEM_ID,
          name: 'Force Bolt',
          img: 'icons/magic/bolt.webp',
        },
        mockClient,
        undefined as never,
        undefined as never,
      );
      expect(mockClient.updateActorItem).toHaveBeenCalledWith(
        VALID_ACTOR_ID,
        VALID_ITEM_ID,
        undefined,
        { name: 'Force Bolt', img: 'icons/magic/bolt.webp' },
      );
      expect(result.content[0]?.text).toContain('Force Bolt');
      expect(result.content[0]?.text).toContain('**Patched keys:** name, img');
    });

    it('combines metadata with a system patch in one call', async () => {
      const mockClient = createMockClient();
      const patch = { activities: { hit: { attack: { bonus: '3' } } } };
      const result = await handleUpdateActorItem(
        {
          actorId: VALID_ACTOR_ID,
          itemId: VALID_ITEM_ID,
          name: 'New Sword',
          img: 'icons/sword.svg',
          patch,
        },
        mockClient,
      );
      expect(mockClient.updateActorItem).toHaveBeenCalledWith(
        VALID_ACTOR_ID,
        VALID_ITEM_ID,
        patch,
        { name: 'New Sword', img: 'icons/sword.svg' },
      );
      expect(result.content[0]?.text).toContain('name, img, system.activities');
    });

    it.each([
      {},
      { name: '' },
      { name: '  ' },
      { name: 42 },
      { name: null },
      { img: 42 },
      { img: null },
      { patch: [] },
      { name: 'Valid', patch: null },
    ])('rejects invalid item updates before calling the client: %j', async (fields) => {
      const mockClient = createMockClient();
      await expect(
        handleUpdateActorItem(
          { actorId: VALID_ACTOR_ID, itemId: VALID_ITEM_ID, ...fields } as Parameters<
            typeof handleUpdateActorItem
          >[0],
          mockClient,
        ),
      ).rejects.toThrow(McpError);
      expect(mockClient.updateActorItem).not.toHaveBeenCalled();
    });
    it('updates an item with a system patch', async () => {
      const mockClient = createMockClient();
      const result = await handleUpdateActorItem(
        { actorId: VALID_ACTOR_ID, itemId: VALID_ITEM_ID, patch: { equipped: true } },
        mockClient,
      );

      expect(result.content[0].text).toContain('Item Updated');
      expect(result.content[0].text).toContain('equipped');
      expect(mockClient.updateActorItem).toHaveBeenCalledWith(VALID_ACTOR_ID, VALID_ITEM_ID, {
        equipped: true,
      });
    });

    it('round-trips adding an activity to an existing feat (nested merge patch)', async () => {
      const mockClient = createMockClient({
        updateActorItem: vi.fn(async () => featWithActivity),
      });
      const patch = {
        activities: {
          dnd5eactivity01: {
            consumption: { targets: [{ type: 'itemUses', value: '1' }] },
          },
        },
      };
      const result = await handleUpdateActorItem(
        { actorId: VALID_ACTOR_ID, itemId: VALID_ITEM_ID, patch },
        mockClient,
      );

      expect(result.content[0].text).toContain('Action Surge');
      expect(result.content[0].text).toContain('activities');
      expect(mockClient.updateActorItem).toHaveBeenCalledWith(VALID_ACTOR_ID, VALID_ITEM_ID, patch);
    });

    it('rejects an empty itemId with InvalidParams', async () => {
      const mockClient = createMockClient();
      await expect(
        handleUpdateActorItem(
          { actorId: VALID_ACTOR_ID, itemId: '', patch: { equipped: true } },
          mockClient,
        ),
      ).rejects.toThrow(McpError);
    });

    it('rejects a non-object patch with InvalidParams', async () => {
      const mockClient = createMockClient();
      await expect(
        handleUpdateActorItem(
          {
            actorId: VALID_ACTOR_ID,
            itemId: VALID_ITEM_ID,
            patch: null as unknown as Record<string, unknown>,
          },
          mockClient,
        ),
      ).rejects.toThrow(McpError);
    });

    it('propagates a not-found error from the client', async () => {
      const mockClient = createMockClient({
        updateActorItem: vi.fn(async () => {
          throw new Error('Item not found: 0123456789abcdef');
        }),
      });
      await expect(
        handleUpdateActorItem(
          { actorId: VALID_ACTOR_ID, itemId: VALID_ITEM_ID, patch: { equipped: true } },
          mockClient,
        ),
      ).rejects.toThrow(McpError);
    });

    it('surfaces the write-disabled guard error', async () => {
      const mockClient = createMockClient({
        updateActorItem: vi.fn(async () => {
          throw new Error(
            'Write operations are disabled. Set FOUNDRY_WRITE_ENABLED=true to allow game-state mutation.',
          );
        }),
      });
      await expect(
        handleUpdateActorItem(
          { actorId: VALID_ACTOR_ID, itemId: VALID_ITEM_ID, patch: { equipped: true } },
          mockClient,
        ),
      ).rejects.toThrow('FOUNDRY_WRITE_ENABLED');
    });
  });

  describe('handleDeleteActorItem', () => {
    it('deletes an item', async () => {
      const mockClient = createMockClient();
      const result = await handleDeleteActorItem(
        { actorId: VALID_ACTOR_ID, itemId: VALID_ITEM_ID },
        mockClient,
      );

      expect(result.content[0].text).toContain('Item Deleted');
      expect(result.content[0].text).toContain(VALID_ITEM_ID);
      expect(mockClient.deleteActorItem).toHaveBeenCalledWith(VALID_ACTOR_ID, VALID_ITEM_ID);
    });

    it('rejects an empty actorId with InvalidParams', async () => {
      const mockClient = createMockClient();
      await expect(
        handleDeleteActorItem({ actorId: '', itemId: VALID_ITEM_ID }, mockClient),
      ).rejects.toThrow(McpError);
    });

    it('rejects an empty itemId with InvalidParams', async () => {
      const mockClient = createMockClient();
      await expect(
        handleDeleteActorItem({ actorId: VALID_ACTOR_ID, itemId: '' }, mockClient),
      ).rejects.toThrow(McpError);
    });

    it('propagates a not-found error from the client', async () => {
      const mockClient = createMockClient({
        deleteActorItem: vi.fn(async () => {
          throw new Error('Item not found: 0123456789abcdef');
        }),
      });
      await expect(
        handleDeleteActorItem({ actorId: VALID_ACTOR_ID, itemId: VALID_ITEM_ID }, mockClient),
      ).rejects.toThrow(McpError);
    });

    it('surfaces the write-disabled guard error', async () => {
      const mockClient = createMockClient({
        deleteActorItem: vi.fn(async () => {
          throw new Error(
            'Write operations are disabled. Set FOUNDRY_WRITE_ENABLED=true to allow game-state mutation.',
          );
        }),
      });
      await expect(
        handleDeleteActorItem({ actorId: VALID_ACTOR_ID, itemId: VALID_ITEM_ID }, mockClient),
      ).rejects.toThrow('FOUNDRY_WRITE_ENABLED');
    });
  });
});

// ----------------------------------------------------------------------------
// Client-level: exercises the real createActorItem/updateActorItem/
// deleteActorItem over a mocked Socket.IO socket (modifyDocument protocol).
// ----------------------------------------------------------------------------
describe('FoundryClient item mutations (modifyDocument)', () => {
  type SocketEmitMock = (event: string, payload: unknown, cb: (response: unknown) => void) => void;

  const buildClient = (opts: { writeEnabled?: boolean; connected?: boolean } = {}) => {
    const client = new FoundryClient({
      baseUrl: 'http://localhost:30000',
      writeEnabled: opts.writeEnabled ?? true,
    });
    // The ack echoes the first created/updated document (or empty for delete).
    const emit = vi.fn(((_event, payload, cb) => {
      const op = (
        payload as {
          operation?: { data?: unknown[]; updates?: unknown[] };
        }
      ).operation;
      const echoed = op?.data?.[0] ?? op?.updates?.[0];
      cb({ result: echoed ? [echoed] : [] });
    }) as SocketEmitMock);
    if (opts.connected !== false) {
      (client as unknown as { socket: { connected: boolean; emit: SocketEmitMock } }).socket = {
        connected: true,
        emit,
      };
    }
    return client;
  };

  const lastRequest = (client: FoundryClient) => {
    const emitMock = (client as unknown as { socket: { emit: ReturnType<typeof vi.fn> } }).socket
      .emit;
    return emitMock.mock.calls[0];
  };

  it('creates an inline item as an embedded Item modifyDocument request', async () => {
    const client = buildClient();
    await client.createActorItem(VALID_ACTOR_ID, {
      type: 'inline',
      item: { name: 'Divine Smite', type: 'feat' },
    });
    const [event, body] = lastRequest(client);
    expect(event).toBe('modifyDocument');
    expect(body).toMatchObject({
      type: 'Item',
      action: 'create',
      operation: {
        data: [{ name: 'Divine Smite', type: 'feat' }],
        parentUuid: `Actor.${VALID_ACTOR_ID}`,
        broadcast: true,
        pack: null,
      },
    });
  });

  it('rejects a compendium-source create over Socket.IO', async () => {
    const client = buildClient();
    await expect(
      client.createActorItem(VALID_ACTOR_ID, {
        type: 'compendium',
        compendiumId: 'dnd5e.spells',
        itemId: VALID_ITEM_ID,
      }),
    ).rejects.toThrow(/compendium source is not yet supported/);
  });

  it('updates an item with a nested system merge patch', async () => {
    const client = buildClient();
    const patch = { activities: { abc: { type: 'damage' } } };
    await client.updateActorItem(VALID_ACTOR_ID, VALID_ITEM_ID, patch);
    const [, body] = lastRequest(client);
    expect(body).toMatchObject({
      type: 'Item',
      action: 'update',
      operation: {
        updates: [{ _id: VALID_ITEM_ID, system: patch }],
        parentUuid: `Actor.${VALID_ACTOR_ID}`,
        recursive: true,
      },
    });
  });

  it('makes acknowledged item writes immediately visible in actor reads without broadcasts', async () => {
    const client = buildClient();
    const world = {
      system: { id: 'dnd5e' },
      actors: [
        {
          _id: VALID_ACTOR_ID,
          name: 'Guard',
          type: 'npc',
          system: { attributes: { hp: { value: 20, max: 20 } } },
          items: [
            { _id: VALID_ITEM_ID, name: 'Sword', type: 'weapon', system: { equipped: true } },
          ],
        },
      ],
    };
    (client as unknown as { worldData: unknown }).worldData = world;
    await client.updateActorItem(
      VALID_ACTOR_ID,
      VALID_ITEM_ID,
      { activities: { hit: { attack: { bonus: '2' } } } },
      { name: 'Force Bolt', img: 'icons/bolt.webp' },
    );
    expect(client.getRawActor(VALID_ACTOR_ID)?.items?.[0]).toMatchObject({
      _id: VALID_ITEM_ID,
      name: 'Force Bolt',
      img: 'icons/bolt.webp',
      system: { equipped: true, activities: { hit: { attack: { bonus: '2' } } } },
    });
    const emit = (client as unknown as { socket: { emit: ReturnType<typeof vi.fn> } }).socket.emit;
    emit.mockImplementationOnce((_event, _payload, cb) => cb({ result: [VALID_ITEM_ID] }));
    await client.deleteActorItem(VALID_ACTOR_ID, VALID_ITEM_ID);
    expect(client.getRawActor(VALID_ACTOR_ID)?.items).toHaveLength(0);
  });

  it('makes acknowledged dot-path actor updates visible on the very next read', async () => {
    const client = buildClient();
    (client as unknown as { worldData: unknown }).worldData = {
      system: { id: 'dnd5e' },
      actors: [
        {
          _id: VALID_ACTOR_ID,
          name: 'Guard',
          type: 'npc',
          system: { attributes: { hp: { value: 20, max: 20 } } },
        },
      ],
    };
    await client.updateActorAttribute(VALID_ACTOR_ID, { 'attributes.hp.value': 12 });
    expect((await client.getActor(VALID_ACTOR_ID)).hp).toEqual({ value: 12, max: 20 });
    expect((await client.searchActors({ query: 'Guard' })).actors[0]?.hp?.value).toBe(12);
  });

  it.each([
    { name: 'Renamed' },
    { img: 'icons/bolt.webp' },
    { img: '' },
    { name: 'Renamed', img: 'icons/bolt.webp' },
  ])(
    'updates document fields without touching system or recreating the item: %j',
    async (fields) => {
      const client = buildClient();
      const result = await client.updateActorItem(VALID_ACTOR_ID, VALID_ITEM_ID, undefined, fields);
      const [event, body] = lastRequest(client);
      expect(event).toBe('modifyDocument');
      expect(body).toMatchObject({
        type: 'Item',
        action: 'update',
        operation: {
          updates: [{ _id: VALID_ITEM_ID, ...fields }],
          parentUuid: `Actor.${VALID_ACTOR_ID}`,
          diff: true,
          recursive: true,
        },
      });
      expect(body.operation.updates[0]).not.toHaveProperty('system');
      expect(result).toEqual({ _id: VALID_ITEM_ID, ...fields });
      expect(
        (client as unknown as { socket: { emit: ReturnType<typeof vi.fn> } }).socket.emit,
      ).toHaveBeenCalledTimes(1);
    },
  );

  it('sends name, img and a nested system patch in one update, preserving patch semantics', async () => {
    const client = buildClient();
    const patch = {
      activities: { hit: { damage: { parts: [{ number: 2, denomination: 8 }] }, old: null } },
    };
    const before = JSON.stringify(patch);
    await client.updateActorItem(VALID_ACTOR_ID, VALID_ITEM_ID, patch, {
      name: 'Force Bolt',
      img: 'icons/bolt.webp',
    });
    const [, body] = lastRequest(client);
    expect(body.operation.updates).toEqual([
      { _id: VALID_ITEM_ID, name: 'Force Bolt', img: 'icons/bolt.webp', system: patch },
    ]);
    expect(JSON.stringify(patch)).toBe(before);
  });

  it.each([{ name: '' }, { name: '  ' }, { name: 42 }, { img: false }])(
    'validates document fields even when called directly: %j',
    async (fields) => {
      const client = buildClient();
      await expect(
        client.updateActorItem(
          VALID_ACTOR_ID,
          VALID_ITEM_ID,
          undefined,
          fields as Partial<Pick<FoundryItem, 'name' | 'img'>>,
        ),
      ).rejects.toThrow(/must be/);
      expect(
        (client as unknown as { socket: { emit: ReturnType<typeof vi.fn> } }).socket.emit,
      ).not.toHaveBeenCalled();
    },
  );

  it.each([{ writeEnabled: false }, { connected: false }])(
    'keeps write guards for metadata-only updates: %j',
    async (options) => {
      const client = buildClient(options);
      await expect(
        client.updateActorItem(VALID_ACTOR_ID, VALID_ITEM_ID, undefined, { name: 'Renamed' }),
      ).rejects.toThrow(/FOUNDRY_WRITE_ENABLED|Socket\.IO connection/);
    },
  );

  it('deletes an item by id with parentUuid', async () => {
    const client = buildClient();
    await client.deleteActorItem(VALID_ACTOR_ID, VALID_ITEM_ID);
    const [, body] = lastRequest(client);
    expect(body).toMatchObject({
      type: 'Item',
      action: 'delete',
      operation: { ids: [VALID_ITEM_ID], parentUuid: `Actor.${VALID_ACTOR_ID}` },
    });
  });

  it('rejects writes when FOUNDRY_WRITE_ENABLED is false', async () => {
    const client = buildClient({ writeEnabled: false });
    await expect(client.deleteActorItem(VALID_ACTOR_ID, VALID_ITEM_ID)).rejects.toThrow(
      /FOUNDRY_WRITE_ENABLED/,
    );
  });

  it('rejects writes when the socket is not connected', async () => {
    const client = buildClient({ connected: false });
    await expect(client.deleteActorItem(VALID_ACTOR_ID, VALID_ITEM_ID)).rejects.toThrow(
      /Socket\.IO connection/,
    );
  });

  it('rejects a malformed itemId before emitting', async () => {
    const client = buildClient();
    await expect(client.updateActorItem(VALID_ACTOR_ID, 'short', {})).rejects.toThrow(
      /Invalid itemId/,
    );
  });
});

/**
 * @fileoverview Actor item mutation tool handlers (create / update / delete)
 *
 * WRITE operations — require FOUNDRY_WRITE_ENABLED=true and an active Socket.IO
 * connection (mutations use the core `modifyDocument` protocol). The canonical
 * mutation target is the D&D 5e v4+ activity schema; item `system` patches
 * honour JSON-merge-patch semantics on nested paths such as
 * `activities.{id}.consumption.targets`.
 */

import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { FoundryClient } from '../../foundry/client.js';
import type { ActorItemCreateSource } from '../../foundry/types.js';
import { withToolError } from './utils.js';

/**
 * Handles creating an item on an actor from a compendium reference or an inline
 * item document.
 */
export async function handleCreateActorItem(
  args: {
    actorId: string;
    source: ActorItemCreateSource;
  },
  foundryClient: FoundryClient,
) {
  const { actorId, source } = args;

  if (!actorId || typeof actorId !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'actorId is required and must be a string');
  }
  if (!source || typeof source !== 'object') {
    throw new McpError(ErrorCode.InvalidParams, 'source is required and must be an object');
  }
  if (source.type === 'compendium') {
    if (typeof source.compendiumId !== 'string' || typeof source.itemId !== 'string') {
      throw new McpError(
        ErrorCode.InvalidParams,
        'compendium source requires compendiumId and itemId strings',
      );
    }
  } else if (source.type === 'inline') {
    if (!source.item || typeof source.item !== 'object') {
      throw new McpError(ErrorCode.InvalidParams, 'inline source requires an item object');
    }
  } else {
    throw new McpError(ErrorCode.InvalidParams, 'source.type must be "compendium" or "inline"');
  }

  return withToolError('create item', async () => {
    const newItem = await foundryClient.createActorItem(actorId, source);

    const origin =
      source.type === 'compendium'
        ? `compendium ${source.compendiumId} / ${source.itemId}`
        : 'inline definition';

    return {
      content: [
        {
          type: 'text',
          text: `⚔️ **Item Created**
**Actor:** ${actorId}
**Item:** ${newItem.name} (${newItem.type})
**Item ID:** ${newItem._id}
**Source:** ${origin}

_Canonical target: D&D 5e v4+ activity schema._`,
        },
      ],
    };
  });
}

/**
 * Updates document-level name/img and/or applies a JSON merge patch to an
 * item's `system` data (e.g. `activities.{id}.consumption.targets`).
 */
export async function handleUpdateActorItem(
  args: {
    actorId: string;
    itemId: string;
    patch?: Record<string, unknown>;
    name?: string;
    img?: string;
  },
  foundryClient: FoundryClient,
) {
  const { actorId, itemId, patch, name, img } = args;

  if (!actorId || typeof actorId !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'actorId is required and must be a string');
  }
  if (!itemId || typeof itemId !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'itemId is required and must be a string');
  }
  if (patch !== undefined && (!patch || typeof patch !== 'object' || Array.isArray(patch))) {
    throw new McpError(ErrorCode.InvalidParams, 'patch must be an object');
  }
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    throw new McpError(ErrorCode.InvalidParams, 'name must be a non-empty string');
  }
  if (img !== undefined && typeof img !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'img must be a string');
  }
  if (patch === undefined && name === undefined && img === undefined) {
    throw new McpError(ErrorCode.InvalidParams, 'Provide at least one of patch, name or img');
  }

  return withToolError('update item', async () => {
    const fields: { name?: string; img?: string } = {};
    if (name !== undefined) {
      fields.name = name;
    }
    if (img !== undefined) {
      fields.img = img;
    }
    const updatedItem = Object.keys(fields).length
      ? await foundryClient.updateActorItem(actorId, itemId, patch, fields)
      : await foundryClient.updateActorItem(actorId, itemId, patch);
    const patchedKeys = [
      ...Object.keys(fields),
      ...Object.keys(patch ?? {}).map((key) => `system.${key}`),
    ];

    return {
      content: [
        {
          type: 'text',
          text: `⚔️ **Item Updated**
**Actor:** ${actorId}
**Item:** ${updatedItem.name} (${updatedItem.type})
**Item ID:** ${updatedItem._id}
**Patched keys:** ${patchedKeys.join(', ') || '(none)'}

_name/img update the item document; patch is a JSON merge patch applied to item.system. Canonical target: D&D 5e v4+ activity schema (e.g. activities.{id}.consumption.targets)._`,
        },
      ],
    };
  });
}

/**
 * Handles deleting an item owned by an actor.
 */
export async function handleDeleteActorItem(
  args: {
    actorId: string;
    itemId: string;
  },
  foundryClient: FoundryClient,
) {
  const { actorId, itemId } = args;

  if (!actorId || typeof actorId !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'actorId is required and must be a string');
  }
  if (!itemId || typeof itemId !== 'string') {
    throw new McpError(ErrorCode.InvalidParams, 'itemId is required and must be a string');
  }

  return withToolError('delete item', async () => {
    await foundryClient.deleteActorItem(actorId, itemId);

    return {
      content: [
        {
          type: 'text',
          text: `🗑️ **Item Deleted**
**Actor:** ${actorId}
**Item ID:** ${itemId}

_Canonical target: D&D 5e v4+ activity schema._`,
        },
      ],
    };
  });
}

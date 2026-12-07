import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { FoundryClient } from '../../foundry/client.js';
import type { WorldItem } from '../../foundry/types.js';
import { withToolError } from './utils.js';

const FEATURE_TYPES = new Set(['feat', 'class', 'subclass', 'race', 'species', 'background']);
const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function summarizeItem(item: WorldItem, includeDescriptions: boolean) {
  const system = item.system ?? {};
  const result: Record<string, unknown> = {
    item_id: item._id,
    name: item.name,
    type: item.type,
  };
  // Preserve raw system values: prepared is numeric in dnd5e 5.x, not a boolean.
  for (const key of [
    'quantity',
    'equipped',
    'rarity',
    'weight',
    'price',
    'container',
    'uses',
    'levels',
    'level',
    'school',
    'method',
    'prepared',
    'preparation',
    'activation',
    'duration',
    'range',
    'target',
    'materials',
    'properties',
  ]) {
    if (system[key] !== undefined) {
      result[key] = system[key];
    }
  }
  if (includeDescriptions) {
    const description =
      typeof system.description === 'string'
        ? system.description
        : asRecord(system.description).value;
    if (typeof description === 'string') {
      result.description = description;
    }
  }
  return result;
}

/** Apply `pattern` → `replacement` until the text stops changing. */
function removeUntilStable(input: string, pattern: RegExp, replacement: string): string {
  let text = input;
  let previous: string;
  do {
    previous = text;
    text = text.replace(pattern, replacement);
  } while (text !== previous);
  return text;
}

/** Strip importer markup while preserving text and paragraph boundaries. */
function plainText(html: string): string {
  const entities: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '–',
    mdash: '—',
    rsquo: '’',
    lsquo: '‘',
    rdquo: '”',
    ldquo: '“',
  };
  // Each removal repeats until stable: one pass can leave markup behind when it
  // is nested (e.g. "<scr<script>…</script>ipt>").
  let text = removeUntilStable(html, /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  text = removeUntilStable(text, /<!--[\s\S]*?-->/g, '');
  text = removeUntilStable(text, /<\/?(?:p|div|br|li|h[1-6]|tr|td|th)\b[^>]*>/gi, ' ');
  text = removeUntilStable(text, /<[^>]*>/g, '');
  // Entities are decoded last, so escaped text such as "&lt;b&gt;" stays literal.
  return text
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, key: string) => {
      if (!key.startsWith('#')) {
        return entities[key.toLowerCase()] ?? entity;
      }
      const code =
        key[1]?.toLowerCase() === 'x' ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function hasUses(value: unknown): boolean {
  return Object.entries(asRecord(value)).some(([key, field]) => {
    if (key === 'spent' || key === 'value' || key === 'max') {
      return field !== undefined && field !== null && field !== '' && field !== 0 && field !== '0';
    }
    if (Array.isArray(field)) {
      return field.length > 0;
    }
    return field !== undefined && field !== null && field !== '' && field !== false;
  });
}

function isDefaultInventoryField(key: string, value: unknown): boolean {
  if (value === undefined || value === null || value === '') {
    return true;
  }
  switch (key) {
    case 'quantity':
      return value === 1 || value === '1';
    case 'equipped':
      return value === false;
    case 'rarity':
      return value === 'common';
    case 'container':
      return false;
    default: {
      const amount = typeof value === 'object' ? asRecord(value).value : value;
      return (
        amount === 0 || amount === '0' || amount === undefined || amount === null || amount === ''
      );
    }
  }
}

/** Presentation-only pruning. Keep zero: it can be a real DC, count or modifier. */
function compactValue(value: unknown, path: string[] = []): unknown {
  if (value === undefined || value === null || value === false || value === '') {
    return undefined;
  }
  if (Array.isArray(value)) {
    const entries = value
      .map((entry) => compactValue(entry, path))
      .filter((entry) => entry !== undefined);
    return entries.length ? entries : undefined;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(asRecord(value)).flatMap(([key, field]) => {
      if (
        (key === 'includeBase' && field === true) ||
        (path.at(-1) === 'consumption' && key === 'spellSlot' && field === true) ||
        (path.at(-1) === 'scaling' && key === 'number' && field === 1)
      ) {
        return [];
      }
      const cleaned = compactValue(field, [...path, key]);
      return cleaned === undefined ? [] : [[key, cleaned]];
    });
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value;
}

function damagePart(value: unknown): string | undefined {
  // Older systems use [formula, type] instead of structured damage parts.
  if (Array.isArray(value)) {
    return value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'string'
      ? `${value[0]} ${value[1]}`.trim()
      : undefined;
  }
  const data = asRecord(compactValue(value));
  const custom = asRecord(data.custom);
  let formula: string | undefined;
  if (custom.enabled === true && typeof custom.formula === 'string') {
    formula = custom.formula;
  } else {
    if (
      typeof data.number === 'number' &&
      data.number > 0 &&
      typeof data.denomination === 'number' &&
      data.denomination > 0
    ) {
      formula = `${data.number}d${data.denomination}`;
    }
    if (typeof data.bonus === 'string' || typeof data.bonus === 'number') {
      const bonus = String(data.bonus).trim();
      if (bonus && bonus !== '0') {
        formula = formula ? `${formula}${/^[+-]/.test(bonus) ? '' : '+'}${bonus}` : bonus;
      }
    }
  }
  if (!formula) {
    return undefined;
  }
  const extras = { ...data };
  for (const key of ['number', 'denomination', 'bonus', 'types']) {
    delete extras[key];
  }
  if (custom.enabled === true) {
    const customExtras = { ...custom };
    delete customExtras.enabled;
    delete customExtras.formula;
    extras.custom = customExtras;
  }
  const remaining = compactValue(extras);
  const types = Array.isArray(data.types) ? data.types.join('/') : '';
  return `${formula}${types ? ` ${types}` : ''}${remaining ? ` ${JSON.stringify(remaining)}` : ''}`;
}

function damageSummary(value: unknown): string | undefined {
  const cleaned = compactValue(value, ['damage']);
  if (cleaned === undefined) {
    return undefined;
  }
  const data = asRecord(cleaned);
  const sections: string[] = [];
  for (const [key, field] of Object.entries(data)) {
    if (key === 'parts' && Array.isArray(field)) {
      sections.push(...field.map((part) => damagePart(part) ?? JSON.stringify(part)));
    } else if (key === 'base' || key === 'versatile') {
      sections.push(`${key}=${damagePart(field) ?? JSON.stringify(field)}`);
    } else {
      sections.push(`${key}=${JSON.stringify(field)}`);
    }
  }
  return sections.length ? sections.join('; ') : JSON.stringify(cleaned);
}

function withExtras(summary: string, extras: Record<string, unknown>): string {
  const remaining = compactValue(extras);
  return `${summary}${remaining ? ` ${JSON.stringify(remaining)}` : ''}`;
}

function shortRange(data: Record<string, unknown>): string | undefined {
  const extras = { ...data };
  const parts: string[] = [];
  if (typeof data.value === 'number' || typeof data.value === 'string') {
    let distance = String(data.value);
    delete extras.value;
    if (typeof data.long === 'number' || typeof data.long === 'string') {
      distance += `/${data.long}`;
      delete extras.long;
    }
    parts.push(distance);
  }
  if (typeof data.units === 'string') {
    parts.push(plainText(data.units));
    delete extras.units;
  }
  return parts.length ? withExtras(parts.join(' '), extras) : undefined;
}

function shortAttack(data: Record<string, unknown>): string | undefined {
  const extras = { ...data };
  const parts: string[] = [];
  const type = { ...asRecord(data.type) };
  if (typeof type.value === 'string') {
    parts.push(plainText(type.value));
    delete type.value;
    extras.type = type;
  }
  if (typeof data.ability === 'string') {
    parts.push(plainText(data.ability));
    delete extras.ability;
  }
  if (typeof data.bonus === 'number' || typeof data.bonus === 'string') {
    const bonus = String(data.bonus).trim();
    parts.push(`${/^[+-]/.test(bonus) ? '' : '+'}${bonus}`);
    delete extras.bonus;
  }
  return parts.length ? withExtras(parts.join(' '), extras) : undefined;
}

function shortActivation(data: Record<string, unknown>): string | undefined {
  if (typeof data.type !== 'string') {
    return undefined;
  }
  const extras = { ...data };
  delete extras.type;
  let count = '';
  if (typeof data.value === 'number' || typeof data.value === 'string') {
    count = data.value === 1 || data.value === '1' ? '' : `${data.value} `;
    delete extras.value;
  }
  return withExtras(`${count}${plainText(data.type)}`, extras);
}

function shortUses(data: Record<string, unknown>): string | undefined {
  const extras = { ...data };
  const parts: string[] = [];
  if (Array.isArray(data.recovery)) {
    const remaining = data.recovery.flatMap((raw) => {
      const recovery = { ...asRecord(raw) };
      if (
        recovery.period !== 'recharge' ||
        (typeof recovery.formula !== 'string' && typeof recovery.formula !== 'number')
      ) {
        return [raw];
      }
      const formula = String(recovery.formula).trim();
      const threshold = Number(formula);
      const range = /^[1-6]$/.test(formula) ? `${threshold}${threshold < 6 ? '–6' : ''}` : formula;
      parts.push(`recharge ${range}`);
      delete recovery.period;
      delete recovery.formula;
      if (recovery.type === 'recoverAll') {
        delete recovery.type;
      }
      const rest = compactValue(recovery);
      return rest === undefined ? [] : [rest];
    });
    extras.recovery = remaining;
  }
  const max =
    typeof data.max === 'number' || (typeof data.max === 'string' && data.max.trim() !== '')
      ? Number(data.max)
      : NaN;
  const spent =
    data.spent === undefined
      ? 0
      : typeof data.spent === 'number' ||
          (typeof data.spent === 'string' && data.spent.trim() !== '')
        ? Number(data.spent)
        : NaN;
  const available =
    data.value === undefined
      ? max - spent
      : typeof data.value === 'number' ||
          (typeof data.value === 'string' && data.value.trim() !== '')
        ? Number(data.value)
        : NaN;
  if (
    Number.isFinite(max) &&
    Number.isFinite(available) &&
    max >= 0 &&
    available >= 0 &&
    available <= max
  ) {
    parts.push(`${available}/${max}`);
    delete extras.max;
    if (data.value === undefined) {
      delete extras.spent;
    } else {
      delete extras.value;
    }
  }
  return parts.length ? withExtras(parts.join(', '), extras) : undefined;
}

function npcField(key: string, value: unknown): string | undefined {
  if (key === 'damage') {
    const damage = damageSummary(value);
    return damage === undefined ? undefined : `damage=${damage}`;
  }
  const cleaned = compactValue(value, [key]);
  if (cleaned === undefined) {
    return undefined;
  }
  const data = asRecord(cleaned);
  const formatters: Record<string, (data: Record<string, unknown>) => string | undefined> = {
    range: shortRange,
    attack: shortAttack,
    activation: shortActivation,
    uses: shortUses,
  };
  const summary = formatters[key]?.(data);
  if (summary !== undefined) {
    return key === 'activation' || key === 'uses' ? summary : `${key}=${summary}`;
  }
  return `${key}=${JSON.stringify(cleaned)}`;
}

function summarizeNpcItem(item: WorldItem, includeDescriptions: boolean): string {
  const system = item.system ?? {};
  const activities = Object.entries(asRecord(system.activities));
  const parts = [plainText(item._id), plainText(item.name), plainText(item.type)];
  if (item.type === 'spell') {
    if (system.level !== undefined) {
      parts.push(`level=${system.level}`);
    }
    const method = system.method ?? asRecord(system.preparation).mode;
    if (method) {
      parts.push(`method=${plainText(String(method))}`);
    }
  } else {
    const attack =
      item.type === 'weapon' || activities.some(([, value]) => asRecord(value).type === 'attack');
    if (!attack) {
      for (const key of ['weight', 'price', 'rarity', 'container', 'quantity', 'equipped']) {
        const value = system[key];
        if (!isDefaultInventoryField(key, value)) {
          const field = npcField(key, value);
          if (field) {
            parts.push(field);
          }
        }
      }
    }
    if (hasUses(system.uses)) {
      const field = npcField('uses', system.uses);
      if (field) {
        parts.push(field);
      }
    }
    for (const key of ['levels', 'activation', 'duration', 'range', 'damage', 'save']) {
      const field = npcField(key, system[key]);
      if (field) {
        parts.push(field);
      }
    }
    if (includeDescriptions) {
      const description =
        typeof system.description === 'string'
          ? system.description
          : asRecord(system.description).value;
      if (typeof description === 'string' && description) {
        parts.push(plainText(description));
      }
    }
  }
  for (const [id, raw] of activities) {
    const activity = asRecord(raw);
    const fields = [`activity_id=${id}`, String(activity.type ?? 'activity')];
    if (activity.name) {
      fields.push(plainText(String(activity.name)));
    }
    // Summarize stored inputs only; the full JSON option preserves every raw field.
    if (item.type !== 'spell') {
      for (const key of [
        'attack',
        'damage',
        'save',
        'healing',
        'check',
        'activation',
        'range',
        'consumption',
      ]) {
        // Activity ranges inherit the item unless explicitly overridden. The
        // schema's default units="self" does not mean this targets the caster.
        if (key === 'range' && asRecord(activity.range).override !== true) {
          continue;
        }
        const field = npcField(key, activity[key]);
        if (field) {
          fields.push(field);
        }
      }
      if (hasUses(activity.uses)) {
        const field = npcField('uses', activity.uses);
        if (field) {
          fields.push(field);
        }
      }
    }
    parts.push(fields.join(' '));
  }
  return parts.join(' · ');
}

function npcRoster(
  actor: { _id: string; name: string; items?: WorldItem[] },
  descriptions: boolean,
): string {
  const groups: Record<string, string[]> = { inventory: [], features: [], spells: [] };
  for (const item of actor.items ?? []) {
    const group =
      item.type === 'spell' ? 'spells' : FEATURE_TYPES.has(item.type) ? 'features' : 'inventory';
    groups[group]?.push(summarizeNpcItem(item, descriptions));
  }
  return [
    `actor_id=${actor._id} · ${plainText(actor.name)} · npc`,
    ...Object.entries(groups).flatMap(([name, rows]) => [`${name} (${rows.length})`, ...rows]),
  ].join('\n');
}

/** Read the actor's embedded items, never the world's unowned item collection. */
export async function handleGetActorItems(args: Record<string, unknown>, client: FoundryClient) {
  if (typeof args.actor_id !== 'string' || !/^(?:Actor\.)?[A-Za-z0-9]{16}$/.test(args.actor_id)) {
    throw new McpError(
      ErrorCode.InvalidParams,
      'actor_id must be a 16-character actor ID or Actor.<id> UUID',
    );
  }
  if (args.include_descriptions !== undefined && typeof args.include_descriptions !== 'boolean') {
    throw new McpError(ErrorCode.InvalidParams, 'include_descriptions must be a boolean');
  }
  if (args.full_json !== undefined && typeof args.full_json !== 'boolean') {
    throw new McpError(ErrorCode.InvalidParams, 'full_json must be a boolean');
  }
  const actorId = args.actor_id.replace(/^Actor\./, '');
  return withToolError('get actor items', async () => {
    if (!client.getWorldData()) {
      throw new Error(
        'Actor items require loaded Socket.IO world data; connect with FOUNDRY_API_KEY unset',
      );
    }
    const actor = client.getRawActor(actorId);
    if (!actor) {
      throw new Error(`Actor not found: ${actorId}`);
    }
    if (actor.type === 'npc' && args.full_json !== true) {
      return {
        content: [{ type: 'text', text: npcRoster(actor, args.include_descriptions !== false) }],
      };
    }
    const inventory: Record<string, unknown>[] = [];
    const features: Record<string, unknown>[] = [];
    const spells: Record<string, unknown>[] = [];
    for (const item of actor.items ?? []) {
      const group =
        item.type === 'spell' ? spells : FEATURE_TYPES.has(item.type) ? features : inventory;
      if (actor.type === 'npc') {
        const system = { ...item.system };
        if (args.include_descriptions === false) {
          delete system.description;
        }
        group.push({ item_id: item._id, name: item.name, type: item.type, system });
      } else {
        group.push(summarizeItem(item, args.include_descriptions !== false));
      }
    }
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              actor_id: actor._id,
              name: actor.name,
              type: actor.type,
              counts: {
                inventory: inventory.length,
                features: features.length,
                spells: spells.length,
              },
              inventory,
              features,
              spells,
            },
            null,
            2,
          ),
        },
      ],
    };
  });
}

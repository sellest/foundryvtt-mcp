import type { WorldActor } from './types.js';

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function dnd5eAbilityModifier(ability: unknown): number | undefined {
  const data = record(ability);
  if (typeof data.mod === 'number' && Number.isFinite(data.mod)) {
    return data.mod;
  }
  return typeof data.value === 'number' && Number.isFinite(data.value)
    ? Math.floor((data.value - 10) / 2)
    : undefined;
}

/** Active actor effects and transferred effects from equipped items only. */
function activeEffects(actor: WorldActor): Record<string, unknown>[] {
  return [
    ...(actor.effects ?? []),
    ...(actor.items ?? []).flatMap((item) =>
      item.system.equipped === false
        ? []
        : (item.effects ?? []).filter((effect) => record(effect).transfer === true),
    ),
  ]
    .map(record)
    .filter((effect) => effect.disabled !== true && effect.isSuppressed !== true);
}

/** Evaluate deterministic arithmetic without executing source-document code. */
function arithmetic(value: unknown, variables: Record<string, number>): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (value === undefined || value === null || value === '') {
    return 0;
  }
  if (typeof value !== 'string') {
    return undefined;
  }
  const input = value
    .replace(/@([\w.]+)/g, (_, path: string) =>
      variables[path] === undefined ? 'unknown' : `(${variables[path]})`,
    )
    .replace(/\s/g, '');
  const tokens = input.match(/\d+(?:\.\d+)?|[()+*/-]/g) ?? [];
  if (tokens.join('') !== input) {
    return undefined;
  }
  let position = 0;
  function atom(): number {
    const token = tokens[position++];
    if (token === '+') {
      return atom();
    }
    if (token === '-') {
      return -atom();
    }
    if (token === '(') {
      const result = sum();
      if (tokens[position++] !== ')') {
        throw new Error('Missing parenthesis');
      }
      return result;
    }
    if (!token || !/^\d/.test(token)) {
      throw new Error('Missing number');
    }
    return Number(token);
  }
  function product(): number {
    let result = atom();
    while (tokens[position] === '*' || tokens[position] === '/') {
      const op = tokens[position++];
      const rhs = atom();
      result = op === '*' ? result * rhs : result / rhs;
    }
    return result;
  }
  function sum(): number {
    let result = product();
    while (tokens[position] === '+' || tokens[position] === '-') {
      const op = tokens[position++];
      const rhs = product();
      result = op === '+' ? result + rhs : result - rhs;
    }
    return result;
  }
  try {
    const result = sum();
    return position === tokens.length && Number.isFinite(result) ? result : undefined;
  } catch {
    return undefined;
  }
}

export function deriveDnd5eArmorClass(actor: WorldActor): number | undefined {
  const ac = { ...record(record(actor.system.attributes).ac) };
  if (typeof ac.value === 'number') {
    return ac.value;
  }
  const variables: Record<string, number> = {};
  for (const [key, ability] of Object.entries(record(actor.system.abilities))) {
    const mod = dnd5eAbilityModifier(ability);
    if (mod !== undefined) {
      variables[`abilities.${key}.mod`] = mod;
    }
  }
  const dex = variables['abilities.dex.mod'];
  const equipment = (actor.items ?? []).filter(
    (item) => item.type === 'equipment' && item.system.equipped === true,
  );
  const armor = equipment.find((item) =>
    ['light', 'medium', 'heavy', 'natural'].includes(String(record(item.system.type).value)),
  );
  const shield = equipment.find((item) => record(item.system.type).value === 'shield');
  const armorData = record(armor?.system.armor);
  ac.armor = armorData.value ?? 10;
  ac.shield = record(shield?.system.armor).value ?? 0;
  ac.bonus ??= 0;
  ac.min ??= 0;
  ac.cover ??= 0;
  const effects = activeEffects(actor);
  const changes = effects
    .flatMap((effect) => {
      const raw = effect.changes ?? record(effect.system).changes;
      return Array.isArray(raw) ? raw.map(record) : [];
    })
    .filter(
      (change) =>
        typeof change.key === 'string' &&
        (change.key.startsWith('system.attributes.ac.') ||
          change.key.startsWith('system.abilities.')),
    )
    .sort((a, b) => Number(a.priority ?? 20) - Number(b.priority ?? 20));
  for (const change of changes) {
    const key = String(change.key).replace('system.attributes.ac.', '');
    if (
      String(change.key).startsWith('system.abilities.') ||
      !['armor', 'shield', 'bonus', 'min', 'cover', 'flat'].includes(key) ||
      (change.phase !== undefined && change.phase !== 'initial')
    ) {
      return undefined;
    }
    const value = arithmetic(change.value, variables);
    const current = arithmetic(ac[key], variables);
    if (value === undefined || current === undefined) {
      return undefined;
    }
    const mode = change.type ?? change.mode;
    if (mode === 'add' || mode === 2) {
      ac[key] = current + value;
    } else if (mode === 'override' || mode === 5) {
      ac[key] = value;
    } else if (mode === 'multiply' || mode === 1) {
      ac[key] = current * value;
    } else if (mode === 'upgrade' || mode === 4) {
      ac[key] = Math.max(current, value);
    } else if (mode === 'downgrade' || mode === 3) {
      ac[key] = Math.min(current, value);
    } else {
      return undefined;
    }
  }
  const calc = ac.calc ?? 'default';
  if (calc === 'custom' && (typeof ac.formula !== 'string' || !ac.formula.trim())) {
    return undefined;
  }
  if (calc === 'flat') {
    return arithmetic(ac.flat, variables);
  }
  if (dex !== undefined) {
    ac.dex =
      record(armor?.system.type).value === 'heavy'
        ? 0
        : Math.min(typeof armorData.dex === 'number' ? armorData.dex : Infinity, dex);
  }
  for (const key of ['armor', 'dex', 'flat', 'shield', 'bonus', 'min', 'cover']) {
    const value = arithmetic(ac[key], variables);
    if (value !== undefined) {
      variables[`attributes.ac.${key}`] = value;
    }
  }
  const formulas: Record<string, string> = {
    default: '@attributes.ac.armor + @attributes.ac.dex',
    natural: '@attributes.ac.flat',
    mage: '13 + @abilities.dex.mod',
    draconic: '13 + @abilities.dex.mod',
    unarmoredMonk: '10 + @abilities.dex.mod + @abilities.wis.mod',
    unarmoredBarb: '10 + @abilities.dex.mod + @abilities.con.mod',
    unarmoredBard: '10 + @abilities.dex.mod + @abilities.cha.mod',
  };
  if (calc === 'default' && dex === undefined && record(armor?.system.type).value !== 'heavy') {
    return undefined;
  }
  const base = arithmetic(calc === 'custom' ? ac.formula : formulas[String(calc)], variables);
  if (base === undefined || (calc !== 'custom' && !formulas[String(calc)])) {
    return undefined;
  }
  const shieldValue = arithmetic(ac.shield, variables);
  const bonus = arithmetic(ac.bonus, variables);
  const min = arithmetic(ac.min, variables);
  const cover = arithmetic(ac.cover, variables);
  if (
    shieldValue === undefined ||
    bonus === undefined ||
    min === undefined ||
    cover === undefined
  ) {
    return undefined;
  }
  return Math.max(min, base + shieldValue + bonus + cover);
}

/** Derive values omitted from Socket.IO source documents, rather than prepared Actors. */
export function deriveDnd5eCharacter(actor: WorldActor): { level?: number; hpMax?: number } {
  if (actor.type !== 'character') {
    return {};
  }
  const classes = actor.items?.filter((item) => item.type === 'class');
  if (!classes?.length) {
    return {};
  }
  const levels = classes.map((item) => item.system.levels);
  if (
    !levels.every(
      (level): level is number =>
        typeof level === 'number' && Number.isInteger(level) && level >= 0,
    )
  ) {
    return {};
  }
  const level = levels.reduce((total, value) => total + value, 0);
  const hp = record(record(actor.system.attributes).hp);
  if (typeof hp.max === 'number') {
    return { level };
  }

  // Custom effects/formulas need Foundry's preparation engine. Leave those unknown
  // rather than claiming an incorrect computed maximum.
  const effects = [
    ...(actor.effects ?? []),
    ...(actor.items ?? []).flatMap((item) => item.effects ?? []),
  ];
  if (
    effects.some((effect) => {
      const raw = record(effect);
      if (raw.disabled === true) {
        return false;
      }
      const changes = raw.changes ?? record(raw.system).changes;
      return (
        Array.isArray(changes) &&
        changes.some((change) => {
          const key = record(change).key;
          return (
            typeof key === 'string' &&
            (key.startsWith('system.attributes.hp') || key.startsWith('system.abilities.con'))
          );
        })
      );
    })
  ) {
    return { level };
  }
  const con = record(record(actor.system.abilities).con);
  const mod =
    typeof con.mod === 'number'
      ? con.mod
      : typeof con.value === 'number'
        ? Math.floor((con.value - 10) / 2)
        : undefined;
  if (mod === undefined) {
    return { level };
  }
  const bonuses = record(hp.bonuses);
  const numericBonus = (value: unknown): number | undefined => {
    if (value === undefined || value === null || value === '') {
      return 0;
    }
    if (typeof value !== 'number' && typeof value !== 'string') {
      return undefined;
    }
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  };
  const perLevel = numericBonus(bonuses.level);
  const overall = numericBonus(bonuses.overall);
  if (perLevel === undefined || overall === undefined) {
    return { level };
  }
  let total = 0;
  for (const item of classes) {
    const advancements = Array.isArray(item.system.advancement)
      ? item.system.advancement
      : Object.values(record(item.system.advancement));
    const advancement = advancements.map(record).find((entry) => entry.type === 'HitPoints');
    if (!advancement) {
      return { level };
    }
    const values = record(advancement.value);
    const die = record(item.system.hd).denomination ?? item.system.hitDice;
    const faces = typeof die === 'string' && /^d\d+$/.test(die) ? Number(die.slice(1)) : undefined;
    for (let n = 1; n <= Number(item.system.levels); n++) {
      const value = values[String(n)];
      const rolled =
        value === 'max' ? faces : value === 'avg' && faces !== undefined ? faces / 2 + 1 : value;
      if (typeof rolled !== 'number' || !Number.isFinite(rolled)) {
        return { level };
      }
      total += Math.max(rolled + mod, 1);
    }
  }
  total += perLevel * level + overall;
  if (
    effects.some((effect) => {
      const raw = record(effect);
      return (
        raw.disabled !== true && Array.isArray(raw.statuses) && raw.statuses.includes('halfHealth')
      );
    })
  ) {
    total *= 0.5;
  }
  return { level, hpMax: Math.floor(total) };
}

import { runJson } from './sessions.js';

/**
 * Splits an OpenCode model reference into its base id and optional variant.
 * OpenCode accepts `provider/model#variant`; the variant controls reasoning
 * effort (displayed in Telegram as the model's thinking level).
 */
export function parseModelRef(value) {
  const text = String(value ?? '').trim();
  if (!text) return { base: null, variant: null };
  const index = text.indexOf('#');
  if (index === -1) return { base: text, variant: null };
  const base = text.slice(0, index).trim();
  const variant = text.slice(index + 1).trim();
  return { base: base || null, variant: variant || null };
}

export function buildModelRef(base, variant) {
  const model = String(base ?? '').trim();
  const level = String(variant ?? '').trim();
  if (!model) return '';
  return level ? `${model}#${level}` : model;
}

/** Normalizes the raw `/api/model` payload into a compact catalog entry. */
export function normalizeModel(raw) {
  const providerID = String(raw?.providerID ?? '').trim();
  const modelID = String(raw?.modelID ?? raw?.id ?? '').trim();
  const costs = Array.isArray(raw?.cost) ? raw.cost : [];
  const free =
    costs.length > 0 &&
    costs.every(
      (cost) => Number(cost?.input) === 0 && Number(cost?.output) === 0,
    );
  return {
    id: providerID && modelID ? `${providerID}/${modelID}` : modelID,
    providerID,
    modelID,
    name: String(raw?.name ?? modelID).trim() || modelID,
    variants: Array.isArray(raw?.variants)
      ? raw.variants.map((variant) => String(variant?.id ?? '').trim()).filter(Boolean)
      : [],
    reasoning: Boolean(raw?.compatibility?.reasoningField),
    free,
    enabled: raw?.enabled !== false,
    status: String(raw?.status ?? '').trim(),
    tools: raw?.capabilities?.tools !== false,
    inputs: Array.isArray(raw?.capabilities?.input)
      ? raw.capabilities.input.map((item) => String(item).trim()).filter(Boolean)
      : [],
    outputs: Array.isArray(raw?.capabilities?.output)
      ? raw.capabilities.output.map((item) => String(item).trim()).filter(Boolean)
      : [],
    context: Number(raw?.limit?.context) || 0,
  };
}

/**
 * Chooses the model for the next run from live data only.
 *
 * Priority: an explicit selection made in this process, the model recorded in
 * the linked OpenCode session, a configured preference, then a currently
 * available free model. The last step matters because free model names come and
 * go; when the previous free model disappears, another one is picked instead of
 * sending a stale `--model` that OpenCode will reject.
 */
export function resolveModelChoice({
  models = [],
  selected = null,
  selectedVariant = null,
  session = null,
  configured = null,
  autoFree = true,
  exclude = null,
} = {}) {
  const catalog = Array.isArray(models) ? models : [];
  const selectedBase = typeof selected === 'string' ? selected : selected?.base ?? null;
  const selectedLevel =
    selectedVariant ?? (typeof selected === 'object' ? selected?.variant : null) ?? null;

  if (!catalog.length) {
    // Without a live catalog there is nothing to validate against. Keep an
    // explicit choice made in this process; otherwise let OpenCode choose.
    return {
      base: selectedBase,
      variant: selectedBase ? selectedLevel : null,
      source: selectedBase ? 'selected' : 'default',
    };
  }

  const candidates = [
    { base: selectedBase, variant: selectedLevel, source: 'selected' },
    { base: session?.base ?? session?.id ?? null, variant: session?.variant ?? null, source: 'session' },
    { base: configured?.base ?? null, variant: configured?.variant ?? null, source: 'configured' },
  ];

  for (const candidate of candidates) {
    if (!candidate.base || candidate.base === exclude) continue;
    const info = findModel(catalog, candidate.base);
    if (!info) continue;
    let variant = candidate.variant ?? null;
    if (variant && !info.variants.includes(variant)) variant = null;
    return { base: info.id, variant, source: candidate.source };
  }

  if (autoFree) {
    const usable = catalog.filter(
      (model) => model.id !== exclude && model.free && model.enabled && model.status !== 'disabled',
    );
    const free = usable.find((model) => model.tools) ?? usable[0] ?? null;
    if (free) return { base: free.id, variant: null, source: 'auto-free' };
  }

  return { base: null, variant: null, source: 'default' };
}

/** Lists every model configured in OpenCode, including its thinking variants. */
export async function listModels({ command, workspace, timeoutMs = 20_000 }) {
  const value = await runJson({
    command,
    workspace,
    timeoutMs,
    args: ['api', 'get', '/api/model'],
  });
  const data = Array.isArray(value?.data) ? value.data : Array.isArray(value) ? value : [];
  return data.map(normalizeModel).filter((model) => model.id);
}

/** Finds a catalog entry by `provider/model` (a `#variant` suffix is ignored). */
export function findModel(models, ref) {
  const { base } = parseModelRef(ref);
  if (!base) return null;
  return models.find((model) => model.id === base) ?? null;
}

/**
 * Reads the model actually selected in an OpenCode session. The session record
 * is the source of truth for the default thinking variant.
 */
export async function getSessionModel({ command, workspace, sessionId, timeoutMs = 15_000 }) {
  const value = await runJson({
    command,
    workspace,
    timeoutMs,
    args: ['api', 'get', `/api/session/${encodeURIComponent(sessionId)}`],
  });
  const model = value?.data?.model ?? value?.model ?? null;
  const modelID = model?.modelID ?? model?.id;
  if (!model?.providerID || !modelID) return null;
  return {
    id: `${model.providerID}/${modelID}`,
    providerID: model.providerID,
    modelID,
    variant: typeof model.variant === 'string' ? model.variant : null,
  };
}

/** Reads cumulative cost and token usage for a session. */
export async function getSessionStats({ command, workspace, sessionId, timeoutMs = 15_000 }) {
  const value = await runJson({
    command,
    workspace,
    timeoutMs,
    args: ['api', 'get', `/api/session/${encodeURIComponent(sessionId)}`],
  });
  const data = value?.data ?? value ?? {};
  const tokens = data.tokens && typeof data.tokens === 'object' ? data.tokens : null;
  return {
    cost: Number(data.cost) || 0,
    tokens: tokens
      ? {
          input: Number(tokens.input) || 0,
          output: Number(tokens.output) || 0,
          reasoning: Number(tokens.reasoning) || 0,
          cache: {
            read: Number(tokens.cache?.read) || 0,
            write: Number(tokens.cache?.write) || 0,
          },
        }
      : null,
  };
}

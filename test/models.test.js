import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildModelRef,
  findModel,
  normalizeModel,
  parseModelRef,
  resolveModelChoice,
} from '../src/models.js';

test('parseModelRef splits the provider/model and the thinking variant', () => {
  assert.deepEqual(parseModelRef('opencode/big-pickle'), {
    base: 'opencode/big-pickle',
    variant: null,
  });
  assert.deepEqual(parseModelRef('opencode/deepseek-v4.1-flash-free#high'), {
    base: 'opencode/deepseek-v4.1-flash-free',
    variant: 'high',
  });
  assert.deepEqual(parseModelRef(' opencode/model# '), {
    base: 'opencode/model',
    variant: null,
  });
  assert.deepEqual(parseModelRef(''), { base: null, variant: null });
});

test('buildModelRef round-trips a base and variant', () => {
  assert.equal(buildModelRef('opencode/model', 'max'), 'opencode/model#max');
  assert.equal(buildModelRef('opencode/model', null), 'opencode/model');
  assert.equal(buildModelRef(null, 'low'), '');
});

test('normalizeModel exposes variants and reasoning support', () => {
  const model = normalizeModel({
    providerID: 'opencode',
    modelID: 'deepseek',
    name: 'DeepSeek',
    compatibility: { reasoningField: 'reasoning_content' },
    variants: [{ id: 'low' }, { id: 'high' }, {}],
    cost: [{ input: 0, output: 0 }],
    enabled: true,
    status: 'active',
    capabilities: { tools: true },
    limit: { context: 200000 },
  });
  assert.equal(model.id, 'opencode/deepseek');
  assert.equal(model.name, 'DeepSeek');
  assert.equal(model.reasoning, true);
  assert.deepEqual(model.variants, ['low', 'high']);
  assert.equal(model.free, true);
  assert.equal(model.tools, true);
  assert.equal(model.context, 200000);

  const paid = normalizeModel({
    providerID: 'acme',
    modelID: 'paid',
    cost: [{ input: 3, output: 15 }],
    capabilities: { tools: false },
  });
  assert.equal(paid.free, false);
  assert.equal(paid.tools, false);
});

function model(id, { free = false, variants = [], tools = true } = {}) {
  return {
    id,
    name: id,
    variants,
    free,
    enabled: true,
    status: 'active',
    tools,
    context: 100000,
  };
}

test('the live resolver prefers an explicit selection, then session, then config', () => {
  const models = [model('a/free', { free: true }), model('a/session'), model('a/config')];

  assert.equal(
    resolveModelChoice({
      models,
      selected: { base: 'a/free' },
      session: { base: 'a/session' },
      configured: { base: 'a/config' },
    }).source,
    'selected',
  );

  assert.deepEqual(
    resolveModelChoice({
      models,
      session: { base: 'a/session' },
      configured: { base: 'a/config' },
    }),
    { base: 'a/session', variant: null, source: 'session' },
  );

  assert.deepEqual(
    resolveModelChoice({ models, configured: { base: 'a/config' } }),
    { base: 'a/config', variant: null, source: 'configured' },
  );
});

test('the live resolver drops stale models and picks a current free model', () => {
  const models = [model('a/gone'), model('a/free-without-tools', { free: true, tools: false }), model('a/free', { free: true })];

  assert.deepEqual(
    resolveModelChoice({
      models,
      selected: { base: 'a/removed-free-model' },
      session: { base: 'a/also-gone' },
      configured: { base: 'a/gone-again' },
    }),
    { base: 'a/free', variant: null, source: 'auto-free' },
  );

  assert.equal(
    resolveModelChoice({ models, exclude: 'a/free', autoFree: true }).base,
    'a/free-without-tools',
  );
});

test('the live resolver drops a variant the live model no longer lists', () => {
  const models = [model('a/model', { variants: ['low', 'high'] })];
  assert.deepEqual(resolveModelChoice({ models, selected: { base: 'a/model', variant: 'max' } }), {
    base: 'a/model',
    variant: null,
    source: 'selected',
  });
  assert.deepEqual(resolveModelChoice({ models, selected: { base: 'a/model', variant: 'high' } }), {
    base: 'a/model',
    variant: 'high',
    source: 'selected',
  });
});

test('without a catalog the resolver keeps only an explicit selection', () => {
  assert.deepEqual(resolveModelChoice({ models: [], selected: { base: 'a/model' } }), {
    base: 'a/model',
    variant: null,
    source: 'selected',
  });
  assert.deepEqual(
    resolveModelChoice({ models: [], configured: { base: 'a/model' }, session: { base: 'a/session' } }),
    { base: null, variant: null, source: 'default' },
  );
});

test('findModel ignores a variant suffix and needs an exact base', () => {
  const models = [normalizeModel({ providerID: 'opencode', modelID: 'big', name: 'Big' })];
  assert.equal(findModel(models, 'opencode/big#high')?.name, 'Big');
  assert.equal(findModel(models, 'opencode/other'), null);
  assert.equal(findModel(models, ''), null);
});

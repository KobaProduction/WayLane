import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { boundaryRule, boundaryViolation, internalTarget } from './fsd-boundaries.mjs'
import { inspectGraph } from './fsd-graph.mjs'

test('downward public FSD imports and relative intra-slice imports are the only application edges', () => {
  const ui = 'features/admins/ui/admin-form.tsx'
  for (const specifier of ['../model/form', '@/entities/administrator', '@/shared/ui/form-save-actions', 'react']) {
    assert.equal(boundaryViolation(ui, specifier), null)
  }
  for (const [specifier, message] of [
    ['@/features/admins/model/form', 'relative'],
    ['../index', 'self'],
    ['@/features/admin-roles', 'direction'],
    ['../../admin-roles/ui/role-form', 'direction'],
    ['@/pages/admins', 'direction'],
    ['@/entities/administrator/model/password', 'public'],
    ['../../../entities/administrator/index', 'public'],
    ['@/shared/ui/internal/button', 'public'],
    ['@/utils/subscription-config', 'legacy'],
    ['@/service/api', 'public'],
  ]) assert.equal(boundaryViolation(ui, specifier), message)
  assert.equal(boundaryViolation(ui, '@/entities/administrator/types', true), null)
  assert.equal(boundaryViolation(ui, '@/entities/administrator/types'), 'public')
})

test('app and shared are checked, and only the generator boundary may access Orval output', () => {
  assert.equal(boundaryViolation('app/router.tsx', '@/pages/admins'), null)
  assert.equal(boundaryViolation('app/router.tsx', '@/pages/admins/ui/admins-page'), 'public')
  assert.equal(boundaryViolation('shared/lib/save.tsx', '@/entities/administrator'), 'direction')
  assert.equal(boundaryViolation('shared/lib/save.tsx', '@/service/api'), 'public')
  assert.equal(boundaryViolation('shared/api/generated.ts', '@/service/api'), null)
  assert.equal(boundaryViolation('service/http.ts', '@/shared/api/http'), null)
})

test('Core Editor is fully enrolled in the same architecture as every other area', () => {
  assert.equal(boundaryViolation('app/router.tsx', '@/pages/core-editor'), null)
  assert.equal(boundaryViolation('app/router.tsx', '@/pages/_dashboard.nodes.cores'), 'public')
  assert.equal(boundaryViolation('app/shell/editor-command-items.tsx', '@/features/core-editor'), null)
  assert.equal(boundaryViolation('app/shell/editor-command-items.tsx', '@/features/core-editor/model/core-editor-store'), 'public')
  assert.equal(boundaryViolation('features/core-editor/ui/blaze/editor.tsx', '@/features/apply-core-profile'), 'direction')
  assert.equal(boundaryViolation('features/core-editor/ui/blaze/editor.tsx', '../../lib/native-preset-slots'), null)
  assert.equal(boundaryViolation('features/core-editor/ui/blaze/editor.tsx', '@/entities/core-config'), null)
  assert.equal(boundaryViolation('app/router.tsx', '@/utils/rbac'), 'legacy')
})

test('AST checks lazy, CJS, type and re-export edges, including statically spelled aliases', () => {
  const linter = new Linter()
  const messages = linter.verify([
    "import { x } from '@/entities/administrator/model/x'",
    "export { y } from '@/features/admin-roles'",
    "export type Entity = import('@/entities/administrator/model/private').Entity",
    "const lazy = import('@/pages/admins')",
    'const opaque = import(input)',
    "const routes = import.meta.glob('../../pages/**/*.tsx')",
    "const cjs = require('/src/widgets/admins-table')",
  ].join('\n'), [{
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { architecture: { rules: { boundaries: boundaryRule } } },
    rules: { 'architecture/boundaries': 'error' },
  }], { filename: 'src/features/admins/ui/form.ts' })
  assert.deepEqual(messages.map(x => x.messageId), ['public', 'direction', 'public', 'direction', 'dynamic', 'dynamic', 'direction'])
  assert.equal(internalTarget('features/admins/ui/form.ts', '../model/types.ts#query'), 'features/admins/model/types.ts')
})

test('the graph rejects missing public entries, misplaced sources and unresolved modules', () => {
  const graph = new Map([
    ['features/create-report/components/dialog.tsx', new Set(['entities/report'])],
    ['entities/report/model/report.ts', new Set()],
    ['shared/widgets/foo.ts', new Set()],
    ['utils/new-module.ts', new Set()],
  ])
  assert.deepEqual(inspectGraph(graph), [
    'Missing public index: entities/report',
    'Missing public index: features/create-report',
    'Source outside FSD layers: utils/new-module.ts',
    'Unexpected shared segment: shared/widgets/foo.ts',
    'Unexpected slice segment: features/create-report/components/dialog.tsx',
    'Unresolved source import in features/create-report/components/dialog.tsx: entities/report',
  ])
})

test('cycles across re-exports and all editor modules are errors', () => {
  const graph = new Map([
    ['features/create-report/index.ts', new Set(['features/create-report/ui/new'])],
    ['features/create-report/ui/new.tsx', new Set(['shared/ui/button'])],
    ['shared/ui/button.tsx', new Set(['features/create-report'])],
  ])
  assert.deepEqual(inspectGraph(graph), [
    'Cyclic dependency between: features/create-report/index.ts, features/create-report/ui/new.tsx, shared/ui/button.tsx',
  ])
  graph.get('shared/ui/button.tsx').clear()
  assert.deepEqual(inspectGraph(graph), [])
})

test('UI consumes its slice contracts, not the reverse even for types', () => {
  const ui = 'features/core-editor/ui/form.tsx'
  const model = 'features/core-editor/model/preview.ts'
  assert.equal(boundaryViolation(ui, '../model/preview'), null)
  assert.equal(boundaryViolation(model, '../ui/form'), 'segmentDirection')
  assert.equal(boundaryViolation(model, '../ui/form', true), 'segmentDirection')
  assert.equal(boundaryViolation('features/core-editor/model/preview.test.ts', '../ui/form'), null)
  assert.equal(boundaryViolation('entities/node/api/registry.ts', '../ui/catalog'), 'segmentDirection')
})

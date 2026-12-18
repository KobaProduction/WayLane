import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { basename, dirname, join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { Linter } from 'eslint'
import { qualityConfig } from '../eslint.quality.config.mjs'
import { withStagedFrontend } from './frontend-staged-source.mjs'

const examplePath = 'src/features/quality-fixture/ui/example.tsx'
const ruleId = 'quality/line-budget'

function verify(source, filename = examplePath) {
  return new Linter().verify(source, qualityConfig, { filename, allowInlineConfig: false })
}

function budgets(source, filename) {
  const messages = verify(source, filename)
  assert.ok(messages.every(message => !message.fatal), JSON.stringify(messages))
  return messages.filter(message => message.ruleId === ruleId).map(message => message.messageId)
}

function block(open, count, close = '}', beforeClose = [], newline = '\n') {
  return [open, ...Array(count - beforeClose.length - 2).fill('  void 0'), ...beforeClose, close].join(newline)
}

test('20 lines are accepted per callable; the 21st is rejected across supported syntax', () => {
  for (const [open, close] of [
    ['export function helper() {', '}'],
    ['export const helper = function helper() {', '}'],
    ['export const helper = async () => {', '}'],
    ['export const service = { async read() {', '} }'],
    ['export class Service { public read() {', '} }'],
    ['export function usePanel() {', '}'],
  ]) {
    assert.deepEqual(budgets(block(open, 20, close)), [], open)
    assert.deepEqual(budgets(block(open, 21, close)), ['functionLength'], open)
  }
})

test('only actual callable code lines consume budget, regardless of CRLF or comments', () => {
  const open = 'function helper() {'
  const code = [
    open,
    '',
    '  // full-line comment',
    '  /* block comment',
    '  * still only comment */',
    '  void "// this is a string, not a comment" // trailing comment',
    ...Array(17).fill('  void 0'),
    '} // closing brace is code',
  ]
  assert.deepEqual(budgets(code.join('\r\n')), [])
  code.splice(-1, 0, '  void 0 // 21st code line')
  assert.deepEqual(budgets(code.join('\r\n')), ['functionLength'])
})

test('100 lines are available to named, default, memo, forwardRef and typed render functions', () => {
  const cases = [
    ['', 'export function Card() {', '}', '  return <section />'],
    ['', 'export default function () {', '}', '  return <section />'],
    ['', 'export const Card = () => {', '}', '  return <section />'],
    ["import { memo } from 'react'\n", 'export const Card = memo(() => {', '})', '  return <section />'],
    ["import * as React from 'react'\n", 'export const Card = React.forwardRef((_props, _ref) => {', '})', '  return <section />'],
    ["import * as React from 'react'\n", 'export const Card: React.FC = () => {', '}', '  return null'],
    ["import { memo as wrap } from 'react'\n", 'export const Card = wrap(() => {', '})', '  return null'],
    ["import { Component } from 'react'\n", 'export class Card extends Component { render() {', '} }', '  return <section />'],
  ]
  for (const [prefix, open, close, render] of cases) {
    assert.deepEqual(budgets(prefix + block(open, 100, close, [render])), [], open)
    assert.deepEqual(budgets(prefix + block(open, 101, close, [render])), ['componentLength'], open)
  }
})

test('an uppercase helper, a JSX-using helper, and a JSX-returning lowercase callback are not components', () => {
  for (const [open, body, close = '}'] of [
    ['export function NotARenderer() {', '  return { active: true }'],
    ['export function UsesMarkup() {', '  return consume(<section />)'],
    ['export const callback = () => {', '  return <section />'],
    ['const memo = (value: unknown) => value; export const Card = memo(() => {', '  return null', '})'],
  ]) {
    assert.deepEqual(budgets(block(open, 20, close, [body])), [], open)
    assert.deepEqual(budgets(block(open, 21, close, [body])), ['functionLength'], open)
  }
})

test('a React JSX handler retains its independent 20-line cap inside its component', () => {
  const source = count => block(
    'export const Card = () => <button onClick={async () => {',
    count,
    '}}>Check</button>',
  )
  assert.deepEqual(budgets(source(20)), [])
  assert.deepEqual(budgets(source(21)), ['functionLength'])
  const withOuterBody = count => [
    'export const Card = () => {',
    ...Array(count - 22).fill('  void 0'),
    block('  return <button onClick={() => {', 20, '  }}>Check</button>'),
    '}',
  ].join('\n')
  assert.deepEqual(budgets(withOuterBody(100)), [])
  assert.deepEqual(budgets(withOuterBody(101)), ['componentLength'])
})

test('an inline suppression cannot bypass the production line budget', () => {
  const source = '/* eslint-disable quality/line-budget */\n' + block('function helper() {', 21)
  assert.deepEqual(budgets(source), ['functionLength'])
})

test('application code cannot suppress true cognitive complexity through Biome pragmas', () => {
  for (const pragma of [
    '// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: try to bypass',
    '// biome-ignore lint/complexity: try to bypass',
    '// biome-ignore-all lint: try to bypass',
    '// biome-ignore-start lint/complexity/noExcessiveCognitiveComplexity: try to bypass',
  ]) {
    assert.deepEqual(budgets(pragma + '\nexport function helper() {}'), ['cognitiveSuppression'])
  }
})

const sourcePath = 'src/features/quality-fixture/model/logic.ts'
const generatedPath = 'src/service/api/index.ts'
const supportPath = 'src/features/quality-fixture/model/logic.test-support.ts'
const fixturePath = 'src/features/quality-fixture/model/__tests__/fixture.ts'
const facadePath = 'src/shared/api/generated.ts'
const biomeConfig = fileURLToPath(new URL('../biome.quality.json', import.meta.url))
const biomeBin = fileURLToPath(new URL('../node_modules/@biomejs/biome/bin/biome', import.meta.url))

function withTemporaryFrontend(run) {
  const parent = realpathSync(tmpdir())
  const frontend = mkdtempSync(join(parent, 'waylane-quality-'))
  try {
    copyFileSync(biomeConfig, join(frontend, 'biome.quality.json'))
    return run(frontend)
  } finally {
    const owned = realpathSync(frontend)
    assert.equal(dirname(owned), parent)
    assert.match(basename(owned), /^waylane-quality-[A-Za-z0-9]+$/)
    rmSync(owned, { recursive: true })
  }
}

function writeFixture(frontend, filename, source) {
  const path = join(frontend, filename)
  assert.equal(relative(frontend, path).replaceAll('\\', '/'), filename)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, source, 'utf8')
}

function runNode(frontend, args) {
  const result = spawnSync(process.execPath, args, {
    cwd: frontend,
    env: { ...process.env, NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  return [result.status, result.stderr, result.stdout]
}

function lintCognitive(source, filename = sourcePath) {
  return withTemporaryFrontend(frontend => {
    writeFixture(frontend, filename, source)
    return runNode(frontend, [biomeBin, 'lint', '--config-path=biome.quality.json', '--no-errors-on-unmatched', 'src'])
  })
}

function cognitionSource(extra = '') {
  return [
    'export function calculate(a: boolean, b: boolean, c: boolean, d: boolean, e: boolean, f: boolean) {',
    '  if (a) { if (b) { if (c) { if (d) { if (e) { return 1 } } } } }',
    extra,
    '  return 0',
    '}',
  ].join('\n')
}

test('true cognitive budget accepts 15 and rejects 16 without conflating cyclomatic complexity', () => {
  // Five nested decisions cost 1 + 2 + 3 + 4 + 5. A sixth, flat decision costs 1.
  // Both examples have low cyclomatic complexity and at most five lines of code.
  const [allowed, allowedOutput] = lintCognitive(cognitionSource())
  assert.equal(allowed, 0, allowedOutput)
  const [rejected, rejectedOutput] = lintCognitive(cognitionSource('  if (f) { return 2 }'))
  assert.equal(rejected, 1, rejectedOutput)
  assert.equal(rejectedOutput.match(/lint\/complexity\/noExcessiveCognitiveComplexity/g)?.length, 1, rejectedOutput)
  assert.match(rejectedOutput, /\b16\b/)
})

test('generated, test-only and fixture sources are excluded while application facades remain covered', () => {
  const long = block('export function helper() {', 21)
  const complex = cognitionSource('  if (f) { return 2 }')
  for (const filename of [generatedPath, supportPath, fixturePath]) {
    assert.deepEqual(budgets(long, filename), [], filename)
    const [exit, output] = lintCognitive(complex, filename)
    assert.equal(exit, 0, output)
  }
  assert.deepEqual(budgets(long, facadePath), ['functionLength'])
  const [exit, output] = lintCognitive(complex, facadePath)
  assert.equal(exit, 1, output)
  assert.match(output, /lint\/complexity\/noExcessiveCognitiveComplexity/)
})

test('nested callables get independent cognitive budgets', () => {
  const parent = cognitionSource()
  // Biome starts a locally nested function's first decision at 2 rather than 1.
  // Four nested decisions cost 2 + 3 + 4 + 5 = 14; one more flat decision costs 2.
  const child = cognitionSource()
    .replace('export function calculate', 'function calculateChild')
    .replace('if (e) { return 1 }', 'return 1')
  const withChild = parent.replace('\n  return 0', '\n' + child + '\n  return 0')
  const [allowed, output] = lintCognitive(withChild)
  assert.equal(allowed, 0, output)
  const overBudgetChild = child.replace('\n  return 0', '\n  if (f) { return 2 }\n  return 0')
  const [rejected, rejectedOutput] = lintCognitive(withChild.replace(child, overBudgetChild))
  assert.equal(rejected, 1, rejectedOutput)
  assert.equal(rejectedOutput.match(/lint\/complexity\/noExcessiveCognitiveComplexity/g)?.length, 1, rejectedOutput)
  assert.match(rejectedOutput, /complexity of 16\b/)
  assert.match(rejectedOutput, /calculateChild/)
})

function fixtureGitEnvironment(inherited) {
  const result = spawnSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const repositoryVariables = new Set(result.stdout.trim().split(/\r?\n/).map(name => name.toUpperCase()))
  assert.ok(repositoryVariables.has('GIT_DIR'))
  return Object.fromEntries(Object.entries(inherited).filter(([name]) => !repositoryVariables.has(name.toUpperCase())))
}

test('staged quality scan uses Git index bytes, not the working copy', async () => {
  const repository = mkdtempSync(join(realpathSync(tmpdir()), 'waylane-quality-'))
  try {
    // From a linked worktree hook, inherited Git variables point at the caller.
    const foreign = join(repository, 'foreign-git')
    const env = fixtureGitEnvironment({
      ...process.env,
      GIT_DIR: join(foreign, '.git'),
      GIT_WORK_TREE: foreign,
      GIT_INDEX_FILE: join(foreign, 'index'),
      GIT_COMMON_DIR: foreign,
    })
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd: repository, encoding: 'utf8', env })
      assert.equal(result.status, 0, result.stderr)
    }
    const frontend = join(repository, 'services/frontend')
    git('init', '-q')
    mkdirSync(frontend, { recursive: true })
    copyFileSync(biomeConfig, join(frontend, 'biome.quality.json'))
    writeFixture(frontend, sourcePath, 'export const staged = "ё";\n')
    writeFixture(frontend, supportPath, 'export const ignored = true;\n')
    git('add', '--', 'services/frontend')
    writeFixture(frontend, sourcePath, 'export const unstaged = true;\n')
    writeFixture(frontend, 'src/shared/session.ts', 'export const untracked = true;\n')
    let temporary
    await withStagedFrontend(frontend, (scanRoot, files) => {
      temporary = scanRoot
      assert.deepEqual(files, [sourcePath])
      assert.equal(readFileSync(join(scanRoot, sourcePath), 'utf8'), 'export const staged = "ё";\n')
      assert.equal(existsSync(join(scanRoot, supportPath)), false)
      assert.equal(existsSync(join(scanRoot, 'src/shared/session.ts')), false)
    }, env)
    assert.equal(existsSync(temporary), false)
    assert.equal(existsSync(foreign), false)
  } finally {
    assert.match(basename(realpathSync(repository)), /^waylane-quality-[A-Za-z0-9]+$/)
    rmSync(repository, { recursive: true })
  }
})

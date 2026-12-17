import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import { qualityConfig } from '../eslint.quality.config.mjs'
import { qualityFiles, sourceChunks } from './frontend-quality-scope.mjs'
import { withStagedFrontend } from './frontend-staged-source.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
const staged = args.includes('--staged')
const requested = args.filter(value => value !== '--staged')
if (requested.length && (requested.length !== 2 || requested[0] !== '--report' || !requested[1])) {
  throw new Error('Usage: bun run lint:quality [--staged] [--report <output.json>]')
}
const reportPath = requested.length ? resolve(requested[1]) : null
const slash = value => String(value).replaceAll(String.fromCharCode(92), '/')
async function check(scanRoot, files) {
  if (!files.length) {
    console.log('Frontend quality: no staged application source files.')
    return
  }
  const lint = new ESLint({ cwd: scanRoot, overrideConfigFile: true, overrideConfig: qualityConfig, allowInlineConfig: false })
  const eslintResults = await lint.lintFiles(files)
  const infrastructure = []
  const actual = new Set(eslintResults.map(result => slash(relative(scanRoot, result.filePath))))
  if (actual.size !== files.length || files.some(file => !actual.has(file))) {
    infrastructure.push('ESLint did not examine exactly the expected application files.')
  }

  const biomePath = createRequire(import.meta.url).resolve('@biomejs/biome/bin/biome')
  const biomeChunks = []
  const biomeDiagnostics = []
  const biomeRule = 'lint/complexity/noExcessiveCognitiveComplexity'
  for (const chunk of sourceChunks(files)) {
    const run = spawnSync(process.execPath, [
      biomePath, 'lint', '--config-path=biome.quality.json', '--reporter=json',
      '--max-diagnostics=none', '--error-on-warnings', ...chunk,
    ], { cwd: scanRoot, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
    let output
    try { output = JSON.parse(run.stdout) } catch {
      infrastructure.push('Biome failed to produce its pinned JSON report: ' + (run.error?.message ?? run.stderr ?? '').trim())
      continue
    }
    const { summary, diagnostics } = output
    if (!summary || !Array.isArray(diagnostics)) {
      infrastructure.push('Biome JSON report has an unexpected schema.')
      continue
    }
    biomeChunks.push({ expected: chunk.length, status: run.status, summary })
    biomeDiagnostics.push(...diagnostics)
    if (summary.unchanged !== chunk.length || summary.changed !== 0 || summary.skipped !== 0 ||
      summary.diagnosticsNotPrinted !== 0 || summary.errors + summary.warnings + summary.infos !== diagnostics.length) {
      infrastructure.push('Biome did not report complete, unmodified coverage for its ' + chunk.length + ' requested files.')
    }
    if (run.error || ![0, 1].includes(run.status) ||
      ((run.status === 1) !== (summary.errors + summary.warnings > 0))) {
      infrastructure.push('Biome result did not match its lint summary: ' + (run.error?.message ?? run.stderr ?? '').trim())
    }
    const expectedFiles = new Set(chunk)
    for (const diagnostic of diagnostics) {
      const path = slash(diagnostic.location?.path ?? '')
      if (diagnostic.category === biomeRule && (diagnostic.severity !== 'error' || !expectedFiles.has(path))) {
        infrastructure.push('Biome cognitive diagnostic has unexpected path or severity: ' + path)
      }
    }
  }

  const messages = [
    ...eslintResults.flatMap(result => result.messages.map(message => ({
      file: slash(relative(scanRoot, result.filePath)),
      line: message.line ?? 0,
      column: message.column ?? 0,
      rule: message.messageId ?? message.ruleId ?? 'eslint/parser',
      text: message.message,
    }))),
    ...biomeDiagnostics.map(diagnostic => ({
      file: slash(diagnostic.location?.path ?? ''),
      line: diagnostic.location?.start?.line ?? 0,
      column: diagnostic.location?.start?.column ?? 0,
      rule: diagnostic.category,
      text: diagnostic.message,
    })),
  ].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column || String(a.rule).localeCompare(String(b.rule)))

  const counts = Object.fromEntries([...new Set(messages.map(item => item.rule))]
    .map(rule => [rule, messages.filter(item => item.rule === rule).length]))

  if (reportPath) {
    const report = { files, counts, messages, infrastructure, biomeChunks, biomeDiagnostics,
      eslint: eslintResults.map(({ filePath, messages }) => ({ file: slash(relative(scanRoot, filePath)), messages })) }
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
  }
  for (const issue of infrastructure) console.error(issue)
  for (const item of messages) console.error(`${item.file || 'application'}:${item.line}:${item.column} [${item.rule}] ${item.text}`)
  console.log(`Frontend quality: ${files.length} files, ${messages.length} diagnostics, ${infrastructure.length} coverage/tool errors.`)
  if (reportPath) console.log('Full JSON: ' + reportPath)
  if (infrastructure.length || messages.length) process.exitCode = 1
}

if (staged) await withStagedFrontend(root, check)
else await check(root, qualityFiles(root))

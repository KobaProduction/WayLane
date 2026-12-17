import { ESLint } from 'eslint'
import { architectureConfig } from '../eslint.fsd.config.mjs'
import { inspectGraph } from './fsd-graph.mjs'

const graph = new Map()
const lint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: architectureConfig(graph),
  allowInlineConfig: false,
})
const results = await lint.lintFiles(['src'])
const failed = ESLint.getErrorResults(results)
if (failed.length) console.error((await lint.loadFormatter('stylish')).format(failed))
if (!graph.size) throw new Error('Architecture gate did not scan any source modules')
const violations = inspectGraph(graph)
for (const issue of violations) console.error('FSD: ' + issue)
if (failed.length || violations.length) process.exitCode = 1
else console.log('Strict FSD boundaries and graph passed (' + graph.size + ' source modules; no deferred editor paths).')

import { isGenerated, isTooling, locate, moduleName } from './fsd-boundaries.mjs'

const sourceExt = /\.(?:[cm]?[jt]sx?)$/
const segment = /^(ui|model|api|config|lib)$/

function resolveImport(modules, target) {
  const name = target.replace(sourceExt, '').replace(/\/$/, '')
  return modules.get(name) ?? modules.get(name + '/index')
}

// A single strongly-connected component may involve an otherwise unguarded
// legacy bridge. Only fail if one of its members belongs to a migrated slice.
function reportCycles(edges, issues) {
  const order = new Map()
  const low = new Map()
  const stack = []
  const active = new Set()

  function visit(file) {
    order.set(file, order.size)
    low.set(file, order.get(file))
    stack.push(file)
    active.add(file)

    for (const target of edges.get(file)) {
      if (!order.has(target)) {
        visit(target)
        low.set(file, Math.min(low.get(file), low.get(target)))
      } else if (active.has(target)) {
        low.set(file, Math.min(low.get(file), order.get(target)))
      }
    }

    if (order.get(file) !== low.get(file)) return
    const component = []
    let member
    do {
      member = stack.pop()
      active.delete(member)
      component.push(member)
    } while (member !== file)

    if (component.length === 1 && !edges.get(file).has(file)) return
    if (component.some(path => locate(path)?.active)) {
      issues.add('Cyclic dependency between: ' + component.sort().join(', '))
    }
  }

  for (const file of edges.keys()) if (!order.has(file)) visit(file)
}

export function inspectGraph(graph) {
  const issues = new Set()
  const modules = new Map()
  const edges = new Map()
  for (const file of graph.keys()) {
    const key = file.replace(sourceExt, '')
    if (modules.has(key) && locate(file)?.active) issues.add('Ambiguous module: ' + key)
    modules.set(key, file)
  }

  for (const [file, imports] of graph) {
    const path = moduleName(file)
    const source = locate(file)
    if (!source && !isGenerated(path) && !isTooling(path)) {
      issues.add('Source outside FSD layers: ' + file)
    }
    if (source?.active && source.layer === 'shared' && !/^(?:api|ui|lib|config)$/.test(source.path.split('/')[1])) {
      issues.add('Unexpected shared segment: ' + file)
    }
    if (source?.active && source.slice) {
      const root = source.layer + '/' + source.slice
      if (!/^[a-z][a-z\d]*(?:-[a-z\d]+)*$/.test(source.slice)) issues.add('Invalid slice name: ' + root)
      const part = source.path.split('/')[2]
      if (!modules.has(root + '/index')) issues.add('Missing public index: ' + root)
      if (!segment.test(part) && !['index', 'types'].includes(part)) {
        issues.add('Unexpected slice segment: ' + file)
      }
    }

    const targets = new Set()
    edges.set(file, targets)
    for (const target of imports) {
      const resolved = resolveImport(modules, target)
      if (resolved) targets.add(resolved)
      else if (!isGenerated(moduleName(target)) && !/\.(?:css|json|svg|png|woff2?)$/.test(target)) {
        issues.add('Unresolved source import in ' + file + ': ' + target)
      }
    }
  }

  reportCycles(edges, issues)
  return [...issues].sort()
}

import { posix } from 'node:path'

const layers = { app: 5, pages: 4, widgets: 3, features: 2, entities: 1, shared: 0 }
const slash = value => value.replaceAll(String.fromCharCode(92), '/')
export const moduleName = value => slash(value).replace(/\.(?:[cm]?[jt]sx?)$/, '')

export const isGenerated = path => path === 'service/api' || path.startsWith('service/api/')
export const isTooling = path => ['vite-env.d', 'service/http'].includes(path)

export function locate(sourcePath) {
  const cleanPath = moduleName(sourcePath)
  const [layer, top, part] = cleanPath.split('/')
  if (!Object.hasOwn(layers, layer)) return null
  return {
    layer, slice: ['app', 'shared'].includes(layer) ? '' : top, part,
    rank: layers[layer], active: true, path: cleanPath,
  }
}

function reversesSegment(from, to) {
  return ['model', 'api', 'lib'].includes(from.part) && to.part === 'ui' && !/[.](?:test|spec)$/.test(from.path)
}

function layerName(source) {
  return source?.slice || source?.layer || 'external'
}

export function internalTarget(importer, rawSpecifier) {
  const specifier = slash(rawSpecifier).split(/[?#]/, 1)[0].replace(/\/+$/, '')
  if (specifier.startsWith('@/')) return posix.normalize(specifier.slice(2))
  if (specifier.startsWith('src/')) return posix.normalize(specifier.slice(4))
  if (specifier.startsWith('/src/')) return posix.normalize(specifier.slice(5))
  if (specifier.startsWith('.')) return posix.normalize(posix.join(posix.dirname(slash(importer)), specifier))
  return null
}

export function boundaryViolation(sourcePath, specifier, typeOnly = false) {
  const importer = moduleName(sourcePath)
  const from = locate(importer)
  const resolved = internalTarget(sourcePath, specifier)
  if (resolved === null) {
    if (from?.active && /^(?:[a-z]:[\\/]|\/|file:)/i.test(specifier)) return 'public'
    return null // npm dependencies
  }
  const path = moduleName(resolved)
  if (isGenerated(importer)) return null
  if (importer === 'service/http' && specifier === '@/shared/api/http') return null
  if (isGenerated(path)) return importer === 'shared/api/generated' && specifier === '@/service/api' ? null : 'public'
  const to = locate(path)
  if (!from || !to) return 'legacy'
  if (from.layer === to.layer && from.slice === to.slice) {
    if (!from.slice) return null
    if (!specifier.startsWith('.')) return 'relative'
    if (reversesSegment(from, to)) return 'segmentDirection'
    const root = from.layer + '/' + from.slice
    return path === root || path === root + '/index' ? 'self' : null
  }
  if (from.rank <= to.rank) return 'direction'

  if (to.layer === 'shared') {
    // Shared segments may expose independent module entry points, not descendants.
    return /^@\/shared\/(?:api|ui|lib|config)\/[a-z\d][a-z\d-]*$/i.test(specifier) ? null : 'public'
  }
  if (!/^[a-z][a-z\d]*(?:-[a-z\d]+)*$/.test(to.slice)) return 'public'
  const base = `@/${to.layer}/${to.slice}`
  return specifier === base || (typeOnly && specifier === base + '/types') ? null : 'public'
}

function literalString(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked
  return null
}

function staticTypeDeclaration(node) {
  if (node.importKind === 'type' || node.exportKind === 'type') return true
  return !!node.specifiers?.length && node.specifiers.every(spec => spec.importKind === 'type' || spec.exportKind === 'type')
}

export const boundaryRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      direction: 'FSD: "{{from}}" may not depend on a higher layer or peer slice ({{target}}).',
      public: 'FSD: consume the public API rather than a private entry ({{target}}).',
      relative: 'FSD: import modules in the same slice relatively ({{target}}).',
      segmentDirection: 'FSD: model, API and lib cannot consume UI ({{target}}); extract the shared contract or pure logic.',
      legacy: 'FSD: unapproved legacy dependency ({{target}}); extract a lower-level contract or compose higher.',
      self: 'FSD: a slice must not import its own public barrel ({{target}}).',
      dynamic: 'FSD: imports must name a static module.',
    },
  },
  create(context) {
    return inspectModule(context)
  },
}

// A fresh collector per lint invocation keeps editor checks stateless.
export function inspectModule(context, graph) {
  const filename = slash(context.physicalFilename ?? context.filename)
  const start = filename.lastIndexOf('/src/')
  if (start === -1 && !filename.startsWith('src/')) return {}
  const importer = start === -1 ? filename.slice('src/'.length) : filename.slice(start + '/src/'.length)
  const from = locate(importer)
  const imports = new Set()
  graph?.set(importer, imports)
  const inspect = (node, typeOnly = false) => {
    if (!node) return
    const value = literalString(node)
    if (value === null) {
      if (from?.active) context.report({ node, messageId: 'dynamic' })
      return
    }
    const target = internalTarget(importer, value)
    if (target !== null) imports.add(target)
    const violation = boundaryViolation(importer, value, typeOnly)
    if (violation) context.report({ node, messageId: violation, data: { from: layerName(from), target: value } })
  }

  return {
    ImportDeclaration: node => inspect(node.source, staticTypeDeclaration(node)),
    ExportNamedDeclaration: node => inspect(node.source, staticTypeDeclaration(node)),
    ExportAllDeclaration: node => inspect(node.source, staticTypeDeclaration(node)),
    ImportExpression: node => inspect(node.source),
    TSImportType: node => inspect(node.source?.literal ?? node.source ?? node.argument?.literal ?? node.argument, true),
    TSExternalModuleReference: node => inspect(node.expression),
    CallExpression: node => {
      const call = node.callee
      if (call.type === 'Identifier' && call.name === 'require') inspect(node.arguments[0])
      if (from?.active && call.type === 'MemberExpression' && call.object.type === 'MetaProperty' &&
          call.object.meta.name === 'import' && (call.property.name === 'glob' || literalString(call.property) === 'glob')) {
        context.report({ node, messageId: 'dynamic' })
      }
    },
  }
}

const callableTypes = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'])
const componentTypes = new Set(['FC', 'FunctionComponent', 'ComponentType', 'StatelessComponent', 'ExoticComponent',
  'NamedExoticComponent', 'ForwardRefExoticComponent'])
const unwrapTypes = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion',
  'TSInstantiationExpression', 'ChainExpression'])

function unwrap(node) {
  while (node && unwrapTypes.has(node.type)) node = node.expression
  return node
}

function nameOf(node) {
  if (node?.type === 'Identifier') return node.name
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
}

function findBinding(source, node) {
  let scope = source.getScope(node)
  while (scope) {
    const binding = scope.set.get(node.name)
    if (binding) return binding
    scope = scope.upper
  }
  return undefined
}

function reactImport(source, node) {
  if (node?.type !== 'Identifier') return undefined
  const binding = findBinding(source, node)
  const def = binding?.defs.find(definition => definition.type === 'ImportBinding')
  if (def?.parent?.source?.value !== 'react') return undefined
  const spec = def.node
  if (spec.type === 'ImportDefaultSpecifier' || spec.type === 'ImportNamespaceSpecifier') return 'namespace'
  if (spec.type === 'ImportSpecifier') return nameOf(spec.imported)
}

function reactMember(source, node) {
  node = unwrap(node)
  if (node?.type === 'Identifier') return reactImport(source, node)
  if (node?.type === 'MemberExpression' && (!node.computed || node.property.type === 'Literal')) {
    if (reactImport(source, node.object) === 'namespace') return nameOf(node.property)
  }
  if (node?.type === 'TSQualifiedName' && reactImport(source, node.left) === 'namespace') return nameOf(node.right)
}

function reactTyped(source, annotation) {
  return annotation?.typeAnnotation?.type === 'TSTypeReference' &&
    componentTypes.has(reactMember(source, annotation.typeAnnotation.typeName))
}

function callableContainer(node) {
  let current = node
  while (current.parent && unwrapTypes.has(current.parent.type) && current.parent.expression === current) {
    current = current.parent
  }
  return current
}

function isReactClassRender(source, node) {
  const prop = node.parent
  if (!['MethodDefinition', 'PropertyDefinition'].includes(prop?.type) ||
    prop.value !== node || prop.static || (prop.computed && prop.key.type !== 'Literal') || nameOf(prop.key) !== 'render') return false
  return ['Component', 'PureComponent'].includes(reactMember(source, prop.parent?.parent?.superClass))
}

function returnsReactNode(source, expression, seen = new Set()) {
  const node = unwrap(expression)
  if (!node || seen.has(node)) return false
  seen.add(node)
  if (node.type === 'JSXElement' || node.type === 'JSXFragment') return true
  if (node.type === 'CallExpression') return reactMember(source, node.callee) === 'createElement'
  if (node.type === 'ConditionalExpression') {
    return returnsReactNode(source, node.consequent, seen) || returnsReactNode(source, node.alternate, seen)
  }
  if (node.type === 'LogicalExpression') {
    return returnsReactNode(source, node.right, seen) || returnsReactNode(source, node.left, seen)
  }
  if (node.type === 'SequenceExpression') return returnsReactNode(source, node.expressions.at(-1), seen)
  if (node.type === 'ArrayExpression') return node.elements.some(item => returnsReactNode(source, item, seen))
  if (node.type === 'Identifier') {
    const def = findBinding(source, node)?.defs[0]
    return def?.type === 'Variable' && def.parent?.kind === 'const' && returnsReactNode(source, def.node.init, seen)
  }
  return false
}

function hasRenderingReturn(source, fn) {
  if (fn.body.type !== 'BlockStatement') return returnsReactNode(source, fn.body)
  const pending = [fn.body]
  while (pending.length) {
    const node = pending.pop()
    if (callableTypes.has(node.type) || node.type.startsWith('Class')) continue
    if (node.type === 'ReturnStatement' && returnsReactNode(source, node.argument)) return true
    for (const key of source.visitorKeys[node.type] ?? []) {
      const child = node[key]
      if (Array.isArray(child)) {
        for (const entry of child) if (entry?.type) pending.push(entry)
      } else if (child?.type) pending.push(child)
    }
  }
  return false
}

function component(source, node) {
  if (isReactClassRender(source, node)) return true
  const current = callableContainer(node)
  const parent = current.parent
  if (parent?.type === 'CallExpression' && parent.arguments[0] === current &&
    ['memo', 'forwardRef'].includes(reactMember(source, parent.callee))) return true
  if (parent?.type === 'VariableDeclarator' && parent.init === current && reactTyped(source, parent.id.typeAnnotation)) return true
  const name = parent?.type === 'VariableDeclarator' ? nameOf(parent.id) : nameOf(node.id)
  return (parent?.type === 'ExportDefaultDeclaration' || /^[A-Z]/.test(name ?? '')) && hasRenderingReturn(source, node)
}

/** A line is counted once if a non-comment lexer token occupies any nonblank text there. */
export function callableLines(source, node) {
  const lines = new Set()
  for (const token of source.getTokens(node)) {
    const start = token.loc.start.line, end = token.loc.end.line - Number(token.loc.end.column === 0)
    for (let line = start; line <= end; line++) {
      if (source.lines[line - 1].trim()) lines.add(line)
    }
  }
  return lines.size
}

function hidesCognitiveRule(comment) {
  for (const [, target] of comment.matchAll(/\bbiome-ignore(?:-all|-start|-end)?\s+([^:\r\n]+)/g)) {
    if (/(?:^|[\s,])(?:lint(?:\/complexity(?:\/noExcessiveCognitiveComplexity)?)?)(?=[\s,(]|$)/.test(target)) return true
  }
  return false
}

export const lineBudgetRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      functionLength: 'Function is {{lines}} source lines; maximum is 20.',
      componentLength: 'React component is {{lines}} source lines; maximum is 100.',
      cognitiveSuppression: 'Do not suppress the cognitive-complexity gate.',
    },
  },
  create(context) {
    const source = context.sourceCode
    const inspect = node => {
      const lines = callableLines(source, node)
      if (lines <= 20) return
      const isComponent = component(source, node)
      if (isComponent && lines <= 100) return
      context.report({ node, messageId: isComponent ? 'componentLength' : 'functionLength', data: { lines } })
    }
    return {
      Program() {
        for (const comment of source.getAllComments()) {
          if (hidesCognitiveRule(comment.value)) context.report({ loc: comment.loc, messageId: 'cognitiveSuppression' })
        }
      },
      ArrowFunctionExpression: inspect,
      FunctionExpression: inspect,
      FunctionDeclaration: inspect,
    }
  },
}

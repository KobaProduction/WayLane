import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createInstance } from 'i18next'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const namespaces = new Set(['navigationUX', 'commandPalette', 'subscriptionsTable', 'subscriptionOperator', 'subscriptionBrowse', 'subscriptionActions', 'subscriptionLinks', 'catalogFeedback', 'managementReview', 'groupCatalog', 'hostBalancer', 'trafficHistory', 'listControls', 'draftExit', 'adminRoles', 'workersHealth', 'nodeReleaseOperation', 'adminSubscriptionPreview'])
const nestedNamespaces = ['nodes.infrastructure', 'nodes.controlJournal', 'nodes.subscriptionSync']
const languages = ['en', 'ru', 'fa', 'zh']
const operatorCopyPath = /^src\/(?:widgets\/admins-table|features\/(?:admins|register-node)|pages\/(?:admins|settings-general))\//
const blazeOperatorPrefixes = ['nodes.blazecore.releaseCatalog', 'nodes.blazecore.archiveReplacement']
const isBlazeOperatorKey = key => blazeOperatorPrefixes.some(prefix => key.startsWith(prefix))
const sourceKey = /^[\w-]+(?:\.[\w-]+)*$/

function* sources(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!['generated', 'service'].includes(entry.name)) yield* sources(path)
    } else if (/\.tsx?$/.test(entry.name) && !/\.(?:test|spec)(?:[.-])/.test(entry.name)) yield path
  }
}

export function codeKeys(path, code) {
  const keys = new Set()
  const file = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true)
  const visit = node => {
    if (ts.isStringLiteralLike(node) && sourceKey.test(node.text)) {
      const first = node.text.split('.')[0]
      if ((node.text.includes('.') && namespaces.has(first)) || nestedNamespaces.some(prefix => node.text.startsWith(prefix + '.'))
          || isBlazeOperatorKey(node.text)) keys.add(node.text)
      if (operatorCopyPath.test(path) && ts.isCallExpression(node.parent) &&
          node.parent.arguments[0] === node && /(?:^|\.)t$/.test(node.parent.expression.getText(file))) keys.add(node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return keys
}

function dictionaryKeys(value, prefix, keys) {
  if (typeof value === 'string') {
    // Locale-specific plural suffixes resolve via the application's plural rules.
    keys.add(prefix.replace(/_(one|two|few|many|zero|other)$/, ''))
  } else if (value && typeof value === 'object') {
    for (const [part, child] of Object.entries(value)) dictionaryKeys(child, prefix + '.' + part, keys)
  }
}

export async function inspectLocales(dictionaries, sourceKeys) {
  const keys = new Set(sourceKeys)
  for (const name of namespaces) dictionaryKeys(dictionaries.en[name], name, keys)
  for (const name of nestedNamespaces) {
    const group = name.split('.').reduce((value, part) => value?.[part], dictionaries.en)
    dictionaryKeys(group, name, keys)
  }
  for (const [part, text] of Object.entries(dictionaries.en.nodes?.blazecore ?? {})) {
    const key = 'nodes.blazecore.' + part
    if (isBlazeOperatorKey(key)) dictionaryKeys(text, key, keys)
  }
  const resources = Object.fromEntries(languages.map(lng => [lng, { translation: dictionaries[lng] }]))
  const i18n = createInstance()
  await i18n.init({ resources, showSupportNotice: false, fallbackLng: false, lng: 'en', interpolation: { skipOnVariables: true } })
  const broken = []
  for (const lng of languages) {
    for (const key of keys) {
      // Keep explicitly different singular/plural categories, including Russian and Persian.
      for (const count of [0, 1, 2, 5]) {
        const options = { lng, count, returnObjects: true }
        const text = i18n.t(key, options)
        if (!i18n.exists(key, options) || typeof text !== 'string' || !text.trim() || text === key) {
          broken.push(lng + ': ' + key)
          break
        }
      }
    }
  }
  return { broken, checked: keys.size }
}

async function main() {
  const dictionaries = Object.fromEntries(languages.map(lng => [lng,
    JSON.parse(readFileSync(join(root, 'public/statics/locales', lng + '.json'), 'utf8'))]))
  const keys = new Set()
  for (const path of sources(join(root, 'src'))) {
    for (const key of codeKeys(relative(root, path).replaceAll('\\', '/'), readFileSync(path, 'utf8'))) keys.add(key)
  }
  const { broken, checked } = await inspectLocales(dictionaries, keys)
  if (broken.length) throw new Error('Untranslated operator UI keys:\n' + broken.join('\n'))
  console.log('Operator localization: ' + checked + ' labels verified in ' + languages.length + ' languages.')
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main()

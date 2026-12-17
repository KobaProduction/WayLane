import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const codeExt = /\.(?:js|jsx|ts|tsx|cjs|mjs|cts|mts)$/
const testExt = /\.(?:test|spec|test-support)\.(?:js|jsx|ts|tsx|cjs|mjs|cts|mts)$/
export const sourceExtensions = '{js,jsx,ts,tsx,cjs,mjs,cts,mts}'

export function isQualitySource(relativePath) {
  return relativePath.startsWith('src/') && codeExt.test(relativePath) &&
    !testExt.test(relativePath) && !relativePath.split('/').includes('__tests__') &&
    !relativePath.startsWith('src/service/api/')
}

/** Enumerate the working source, not a Git diff and not a suppression baseline. */
export function qualityFiles(root) {
  const files = []
  function scan(relativeDir) {
    for (const entry of readdirSync(join(root, relativeDir), { withFileTypes: true })) {
      const file = relativeDir + '/' + entry.name
      if (file === 'src/service/api' || entry.name === '__tests__') continue
      if (entry.isSymbolicLink()) throw new Error('Unscannable source link: ' + file)
      if (entry.isDirectory()) scan(file)
      else if (entry.isFile() && isQualitySource(file)) files.push(file)
    }
  }
  scan('src')
  if (!files.length) throw new Error('The quality gate did not find any application source files')
  return files.sort()
}

/** Keep both Node's and Biome's process command lines within the Windows limit. */
export function sourceChunks(files, maxCharacters = 12000) {
  const chunks = []
  let current = [], length = 0
  for (const file of files) {
    const size = file.length + 4
    if (length + size > maxCharacters && current.length) {
      chunks.push(current)
      current = []
      length = 0
    }
    current.push(file)
    length += size
  }
  if (current.length) chunks.push(current)
  return chunks
}

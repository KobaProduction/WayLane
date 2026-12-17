import tseslint from 'typescript-eslint'
import { boundaryRule, inspectModule } from './scripts/fsd-boundaries.mjs'

// The normal ESLint pass is file-local. The dedicated gate also validates
// the whole graph in the same scan, with no global cross-run state.
export function architectureConfig(graph) {
  const boundaries = graph
    ? { ...boundaryRule, create: context => inspectModule(context, graph) }
    : boundaryRule
  return [{
    files: ['src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'],
    languageOptions: { parser: tseslint.parser },
    plugins: { architecture: { rules: { boundaries } } },
    rules: { 'architecture/boundaries': 'error' },
  }]
}

export default architectureConfig()

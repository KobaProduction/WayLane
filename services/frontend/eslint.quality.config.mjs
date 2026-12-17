import tseslint from 'typescript-eslint'
import { lineBudgetRule } from './scripts/frontend-line-budget.mjs'

import { sourceExtensions } from './scripts/frontend-quality-scope.mjs'

export const qualityConfig = [
  {
    ignores: [
      'src/service/api/**',
      'src/**/__tests__/**',
      `src/**/*.{test,spec,test-support}.${sourceExtensions}`,
    ],
  },
  {
    files: [`src/**/*.${sourceExtensions}`],
    languageOptions: { parser: tseslint.parser },
    plugins: { quality: { rules: { 'line-budget': lineBudgetRule } } },
    rules: { 'quality/line-budget': 'error' },
  },
]
export default qualityConfig

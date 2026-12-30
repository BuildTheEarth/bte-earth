import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
	{ ignores: ['**/dist/', '**/build/', 'data/'] },
	js.configs.recommended,
	tseslint.configs.recommended,
	{
		languageOptions: { globals: { ...globals.node, ...globals.browser } },
		rules: {
			'one-var': ['error', 'never'],
			'prefer-const': 'error',
			'object-shorthand': 'error',
			eqeqeq: ['error', 'always', { null: 'ignore' }],
			'@typescript-eslint/no-unused-vars': [
				'error',
				{ argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' },
			],
		},
	},
	{
		// these run code inside the page, where the map's own objects are global
		files: ['tools/**/*.mjs'],
		languageOptions: { globals: { bteEarth: 'readonly' } },
	},
)

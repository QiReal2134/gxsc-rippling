const sharedWebGlobals = {
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  atob: 'readonly',
  btoa: 'readonly',
  clearInterval: 'readonly',
  clearTimeout: 'readonly',
  console: 'readonly',
  crypto: 'readonly',
  fetch: 'readonly',
  FormData: 'readonly',
  Headers: 'readonly',
  Request: 'readonly',
  Response: 'readonly',
  setInterval: 'readonly',
  setTimeout: 'readonly',
  TextDecoder: 'readonly',
  TextEncoder: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  structuredClone: 'readonly'
};

const nodeGlobals = {
  ...sharedWebGlobals,
  Buffer: 'readonly',
  process: 'readonly',
  globalThis: 'readonly'
};

const workerGlobals = {
  ...sharedWebGlobals,
  caches: 'readonly',
  WebSocketPair: 'readonly'
};

const browserGlobals = {
  ...sharedWebGlobals,
  alert: 'readonly',
  confirm: 'readonly',
  CustomEvent: 'readonly',
  document: 'readonly',
  Event: 'readonly',
  FileReader: 'readonly',
  history: 'readonly',
  HTMLElement: 'readonly',
  Image: 'readonly',
  IntersectionObserver: 'readonly',
  localStorage: 'readonly',
  location: 'readonly',
  MutationObserver: 'readonly',
  navigator: 'readonly',
  Notification: 'readonly',
  prompt: 'readonly',
  ResizeObserver: 'readonly',
  sessionStorage: 'readonly',
  WebSocket: 'readonly',
  window: 'readonly'
};

const baseRules = {
  'no-var': 'error',
  'prefer-const': 'warn',
  'no-unused-vars': ['warn', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
  'no-undef': 'error',
  eqeqeq: ['error', 'always', { null: 'ignore' }]
};

export default [
  {
    ignores: ['vendor/**', '.data/**', 'coverage/**', '.coverage-tmp/**', 'node_modules/**']
  },
  {
    files: ['server.mjs', 'scripts/**/*.mjs', 'test/**/*.mjs', 'eslint.config.mjs', 'commitlint.config.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: nodeGlobals
    },
    rules: baseRules
  },
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...workerGlobals,
        process: 'readonly',
        Buffer: 'readonly'
      }
    },
    rules: baseRules
  },
  {
    files: ['js/**/*.js', 'components/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: browserGlobals
    },
    rules: baseRules
  }
];

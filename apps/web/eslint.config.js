import base from '@sealdoc/config/eslint/base';
import nextVitals from 'eslint-config-next/core-web-vitals';

// Next's rules first, then the shared config so its TypeScript parser and rules take effect.
const config = [...nextVitals, ...base];

export default config;

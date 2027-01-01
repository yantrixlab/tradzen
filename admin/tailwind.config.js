/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: '#060a10', panel: '#0c1420', panel2: '#09101a', line: '#18283a', fg: '#e6eef7', mut: '#8697ac',
        acc: '#17a8ff', acc2: '#0a74d9', up: '#3ddc1f', down: '#ef4444', warn: '#c2f23a',
      },
      fontFamily: { sans: ['Inter', 'Segoe UI', 'system-ui', '-apple-system', 'sans-serif'], mono: ['ui-monospace', 'Consolas', 'monospace'] },
    },
  },
  plugins: [],
};

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: {
          50: '#f4f6f9',
          100: '#e6ebf1',
          200: '#c9d3e0',
          300: '#a3b3ca',
          400: '#7a91ad',
          500: '#5b7391',
          600: '#475b77',
          700: '#374760',
          800: '#2a364b',
          900: '#1c2536',
          950: '#111826',
        },
        accent: {
          DEFAULT: '#22d3ee',
          dim: '#0e7490',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'monospace'],
      },
    },
  },
  plugins: [],
};

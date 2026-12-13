/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      boxShadow: {
        '2xs': '0 1px 2px 0 rgba(15, 23, 42, 0.04)',
        xs: '0 1px 2px 0 rgba(15, 23, 42, 0.05)',
        elevated:
          '0 10px 30px -6px rgba(15, 23, 42, 0.10), 0 4px 12px -2px rgba(15, 23, 42, 0.05)',
        'glow-blue': '0 0 0 3px rgba(11, 87, 208, 0.14)',
      },
      backdropBlur: {
        xs: '2px',
      },
      borderRadius: {
        xs: '2px',
      },
    },
  },
  plugins: [],
};

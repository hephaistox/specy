/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './layouts/**/*.html',
    './content/**/*.{html,md}',
  ],
  theme: {
    extend: {
      colors: {
        'specy-dark-blue': '#1B2A35',
      },
    },
  },
  plugins: [],
}

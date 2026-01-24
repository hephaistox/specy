# Specy.ai

A modern static landing page built with Hugo and Tailwind CSS.

## Prerequisites

- [Hugo](https://gohugo.io/installation/) (v0.112.0 or later)
- [Node.js](https://nodejs.org/) (v16 or later)
- npm or yarn

## Getting Started

1. Clone the repository:
```bash
git clone https://github.com/yourusername/specy.ai.git
cd specy.ai
```

2. Install dependencies:
```bash
npm install
```

3. Run the development server:
```bash
npm run dev
```

This will start the Hugo server with hot reload and Tailwind CSS compilation in watch mode.

The site will be available at `http://localhost:1313/`

## Build for Production

To build the site for production:

```bash
npm run build
```

This will:
1. Compile and minify Tailwind CSS
2. Build the Hugo site to the `/public` directory

## Project Structure

```
.
├── assets/
│   └── css/
│       └── main.css          # Tailwind CSS entry point
├── content/
│   └── _index.md             # Homepage content
├── layouts/
│   ├── _default/
│   │   └── baseof.html       # Base template
│   ├── partials/
│   │   ├── head.html         # HTML head
│   │   ├── header.html       # Site header/navigation
│   │   └── footer.html       # Site footer
│   └── index.html            # Homepage template
├── static/
│   └── css/                  # Generated CSS (auto-generated)
├── hugo.toml                 # Hugo configuration
├── tailwind.config.js        # Tailwind configuration
└── package.json              # Node dependencies
```

## Customization

- Edit `hugo.toml` to update site configuration
- Modify layouts in `layouts/` directory
- Update styling in `assets/css/main.css` and `tailwind.config.js`
- Add content in `content/` directory

## License

MIT

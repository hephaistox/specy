# specy.ai

Hugo-based website for Specy AI.

## Prerequisites

- [Hugo](https://gohugo.io/installation/) (extended version recommended)
- [Go](https://golang.org/dl/) (for Hugo modules)

## Setup

After cloning the repository, initialize the Hugo modules:

```bash
hugo mod init github.com/defsquare/specy.ai
hugo mod get
```

This will download the PaperMod theme as a Hugo module.

## Development

Run the development server:

```bash
hugo server -D
```

The site will be available at `http://localhost:1313/`

## Building

Build the static site:

```bash
hugo
```

The built site will be in the `public/` directory.

## Theme

This site uses the [PaperMod](https://github.com/adityatelange/hugo-PaperMod) theme via Hugo modules.

## Project Structure

- `content/` - Markdown content files
- `static/` - Static assets (images, CSS, JS)
- `layouts/` - Custom Hugo templates
- `data/` - Data files
- `archetypes/` - Content templates
- `assets/` - Assets to be processed by Hugo Pipes
- `hugo.toml` - Hugo configuration file

## Troubleshooting

If you encounter theme errors:

1. Make sure Go is installed: `go version`
2. Initialize Hugo modules: `hugo mod init github.com/defsquare/specy.ai`
3. Download theme: `hugo mod get`
4. Clean module cache if needed: `hugo mod clean`

## License

[Add your license here]

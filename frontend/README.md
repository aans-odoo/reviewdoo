# Reviewdoo — Frontend

React/Vite single-page application with Tailwind CSS and shadcn/ui.

## Setup

Run everything from the repository root; see the [main README](../README.md#develop). `npm run dev -- --frontend` starts only this app.

The frontend runs on http://localhost:5173 and proxies `/api` and `/mcp` to the backend (`VITE_API_URL`, default http://localhost:3000).

## Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start Vite dev server with HMR |
| `npm run build` | Type-check and build for production |
| `npm run preview` | Preview production build locally |
| `npm run test` | Run tests (vitest) |

## Structure

- `src/App.tsx`: routes. Public pages (login, about, how-to-use, shared checklist detail) and authenticated ones; admin pages sit behind `AdminRoute`.
- `src/pages/`: one component per route.
- `src/components/ui/`: shadcn/ui primitives. `src/components/shared/`: app-level building blocks.
- `src/lib/api.ts`: HTTP client that attaches the JWT.

## Theming

The frontend uses **Tailwind CSS** with **shadcn/ui** components and **CSS custom properties** for theming.

### How it works

1. **CSS variables** define the color palette in `src/styles/globals.css` as RGB channels (`192 85 165`). The app has one dark palette, under `:root`.

2. **Tailwind config** (`tailwind.config.ts`) maps semantic color names (`primary`, `secondary`, `destructive`, `muted`, `accent`, etc.) to these CSS variables via `rgb(var(--name) / <alpha-value>)`, plus a `theme-*` palette used by app pages.

3. **shadcn/ui components** use these semantic color names, so all components automatically respect the theme.

### Key design tokens

| Token | Usage |
|-------|-------|
| `primary` | Main actions, active states |
| `secondary` | Secondary actions, subtle backgrounds |
| `destructive` | Delete actions, error states |
| `muted` | Disabled states, subtle text |
| `accent` | Hover states, highlights |
| `card` | Card backgrounds |
| `border` | Borders and dividers |
| `input` | Form input borders |

### Customizing

To change the color scheme, edit the CSS variables in `src/styles/globals.css`. The values flow through Tailwind into all shadcn/ui components automatically.

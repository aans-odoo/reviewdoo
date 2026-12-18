<div align="center">

# Reviewdoo

**Fix the common stuff before review.**

The team's review checklists, built from real PR feedback,<br>
checked against your diff by your AI IDE before you open a pull request.

**[Open Reviewdoo ↗](https://reviewdoo.vercel.app/)** · [About](https://reviewdoo.vercel.app/about) · [How to use](https://reviewdoo.vercel.app/how-to-use)

![Reviewdoo about page](.github/assets/about.png)

</div>

---

## Why

Good review comments get buried in PR history, so the same issues come back on the next PR, flagged by the next reviewer. Reviewdoo keeps them in one place and puts them in front of your AI IDE.

| | |
|---|---|
| **A team knowledge base** | Checklist items written by the team from real PR feedback, each linked to the PRs it came from. |
| **Scoped to your diff** | Each item says what it applies to (code, comments, commit messages), and for which languages, file patterns and Odoo versions. |
| **Plugged into your AI IDE** | Over MCP: run `@reviewdoo init` in Claude Code, Codex, Kiro or Antigravity, and it checks your changes against the items that match. |
| **Easy to keep tidy** | Search by meaning and duplicate warnings, powered by Gemini embeddings. |

It's a self-check against the team's own standards: **not an AI reviewer**, and not a replacement for human review.

## Use it

1. Sign in at [reviewdoo.vercel.app](https://reviewdoo.vercel.app/) and open **MCP Config**.
2. Add the snippet shown there to your AI IDE.
3. Before opening a PR, run `@reviewdoo init`. Fix what it finds, then add new review feedback back as checklist items.

## Develop

You need Node.js 20.12+ and PostgreSQL with the [pgvector](https://github.com/pgvector/pgvector) extension.

```bash
npm run setup                # install both apps, create .env files from the examples
# edit backend/.env: DATABASE_URL, JWT_SECRET, ENCRYPTION_KEY
npm run dev -- --migrate     # apply migrations + seed, then start both apps
```

The app runs at http://localhost:5173. Sign in as `admin@example.com` / `password123` (seed data), then add a Gemini key on the **AI Keys** page for search and duplicate detection.

| Command | What it does |
|---|---|
| `npm run dev` | Start backend and frontend together. Flags: `--migrate`, `--backend`, `--frontend`, `--help` |
| `npm run dev:migrate` | Same as `npm run dev -- --migrate` |
| `npm run db:new -- --name <name>` | Create and apply a new migration after editing `backend/prisma/schema.prisma` |
| `npm run db:deploy` | Apply pending migrations and seed, without starting anything |
| `npm run build` / `npm test` | Build or test both apps |

## Stack

| Folder | What's in it |
|---|---|
| [`backend/`](backend) | Express REST API and MCP server (`/mcp`), Prisma, PostgreSQL + pgvector, Gemini embeddings. [API and config reference](backend/README.md) |
| [`frontend/`](frontend) | React 19, Vite, Tailwind, Radix UI |

Both deploy to Vercel as separate projects, with their root directory set to `backend` and `frontend`. Migrations run on each backend deploy.

<sub>Working with an AI agent? Start with [AGENTS.md](AGENTS.md).</sub>

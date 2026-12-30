# gh-star

A dependency-free CLI to find GitHub repositories by **stars**, **name**, and **time**, printed as coloured cards or exported as a JSON/Markdown report.

Requires Node.js 18+ (uses the built-in `fetch`).

```bash
git clone https://github.com/2tsoftwareapp/gh-star.git
cd gh-star
chmod +x gh-star.mjs
ln -sf "$PWD/gh-star.mjs" ~/.local/bin/gh-star   # optional: run it from anywhere
```

## Usage

```
gh-star [query] [options]
```

### Filters

| Option | Description |
|---|---|
| `-n, --name <text>` | Repository name contains every given word (repeatable) |
| `-s, --stars <range>` | `100`, `">100"`, `">=100"`, `"<5000"`, `100..500`, `100..` |
| `-t, --time <span>` | Pushed within `12h` `7d` `2w` `6m` `1y` `30` (days) or `2025-01-01` |
| `--field <f>` | Time field to filter on: `pushed` (default), `created`, `updated` |
| `-l, --lang <lang>` | Language, e.g. `typescript` |
| `--topic <topic>` | Topic, e.g. `mcp` |

### Ordering and paging

| Option | Description |
|---|---|
| `--sort <key>` | `stars` (default), `forks`, `updated`, `best-match` |
| `--order <dir>` | `desc` (default), `asc` |
| `--limit <n>` | Results per run, 1-100 (default 10) |
| `--page <n>` | Result page (default 1) |

### Output

| Option | Description |
|---|---|
| `-f, --format <fmt>` | `cli` (default), `json`, `md` |
| `-o, --out <path>` | Write the report to a file; format is guessed from `.json` / `.md`. If the path is a directory, a `github-repos-<timestamp>.<ext>` file is created inside it |
| `--json` | Shorthand for `--format json` |
| `--token <token>` | GitHub token (or `GITHUB_TOKEN` / `GH_TOKEN`) |
| `--no-color` | Disable colours |
| `-h, --help` | Show help |

Quote `>` and `<` in the shell: `--stars ">10000"`.

## Examples

```bash
# Most starred repositories overall
gh-star --stars ">50000" --limit 5

# Name contains "agent", 1k+ stars, pushed in the last year, most recently updated first
gh-star --name agent --stars 1000 --time 1y --sort updated --limit 8

# MCP servers written in TypeScript with 500+ stars
gh-star mcp --name server -l typescript --stars 500.. --limit 10

# Repositories created in the last week, sorted by stars
gh-star --time 7d --field created --sort stars --limit 20

# Next page of the same search
gh-star --stars ">100000" --limit 10 --page 2

# Feed the result to jq
gh-star --name cli --stars ">10000" --json | jq '.repos[].full_name'

# Save reports (format is inferred from the extension)
gh-star --name agent --stars 5000 --limit 20 --out ~/reports/agents.md
gh-star --stars ">100000" --limit 100 --out ~/reports/top100.json

# Force a format that differs from the extension
gh-star --stars ">50000" --format md --out /tmp/top.md
```

## Report formats

`--format json` produces a compact object for further processing:

```json
{
  "query": "stars:>200000",
  "filters": { "name": [], "stars": ">200000", "time": null, "field": "pushed", "language": null, "topic": null },
  "sort": { "key": "stars", "order": "desc" },
  "page": 1,
  "limit": 2,
  "total_count": 35,
  "returned": 2,
  "generated_at": "2026-11-30T06:47:38.545Z",
  "repos": [
    {
      "name": "build-your-own-x",
      "full_name": "codecrafters-io/build-your-own-x",
      "url": "https://github.com/codecrafters-io/build-your-own-x",
      "description": "Master programming by recreating your favorite technologies from scratch.",
      "stars": 566457,
      "forks": 52901,
      "language": "Markdown",
      "license": null,
      "topics": ["awesome-list", "programming"],
      "archived": false,
      "fork": false,
      "created_at": "2018-05-09T12:03:18Z",
      "updated_at": "2026-11-30T06:47:16Z",
      "pushed_at": "2026-11-19T05:32:02Z"
    }
  ]
}
```

`--format md` produces a Markdown table that can go straight into a PR, wiki page, or issue:

```markdown
# GitHub repositories

- **Query:** `in:name cli stars:>=20000`
- **Matches:** 19 (showing 3, page 1)
- **Sort:** stars desc
- **Generated:** 2026-11-30T06:47:34.117Z

| # | Repository | ★ | Language | Updated | Description |
|---:|---|---:|---|---|---|
| 1 | [google-gemini/gemini-cli](https://github.com/google-gemini/gemini-cli) | ★ 109,398 | TypeScript | 2026-11-30 | An open-source AI agent that brings the power of Gemini directly into your terminal. |
```

`--format cli --out <file>` writes exactly what the terminal shows, without colours or hyperlinks.

## Web dashboard

A live view of the same search: star counts per range, a ranked repository list that updates in place, sparklines, top movers and an activity feed. Pick a style (Classic, Crazy, Beautiful or Cute), each with day and night colours.

```bash
GITHUB_TOKEN=<your token> node web/server.mjs   # then open http://localhost:4173
```

- One server polls GitHub for all open tabs and pushes changes over Server-Sent Events. Identical views share the same requests, and hidden tabs cost nothing.
- Requests are paced by GitHub's rate-limit headers. The result list is re-checked about every 10 seconds, less often when many different views are open.
- With a token, the star counts on screen are also re-checked one repository at a time, so with 25 rows each one is checked roughly every 20 seconds. Without a token you get slower list refresh only.
- Only public repositories are searched. The server listens on `127.0.0.1`; `PORT` and `HOST` change that. It has no authentication, so do not expose it to an untrusted network.
- Behind an HTTP proxy, run it with `NODE_USE_ENV_PROXY=1` (Node 22.21+ or 24+).

Tests: `node --test`.

### GitHub Pages

The dashboard also runs without a server. Set **Settings → Pages → Source** to **GitHub Actions** once; every push to `main` then deploys it to `https://2tsoftwareapp.github.io/gh-star/`.

On Pages each visitor's browser asks GitHub directly. Without a token that is 10 searches a minute per IP address and no per-repo live stars, so the range counts take about a minute to fill in. A visitor can add their own token with the key button; it is kept in that browser tab only. Never build a token into the site.

Build it locally with `node scripts/build-pages.mjs` (output in `dist/`).

## Notes

- Unauthenticated GitHub search allows 10 requests per minute; with `GITHUB_TOKEN` it is 30.
- When `--name` is combined with a free-text query, the name filter is applied client-side (up to 5 pages × 100 results are scanned) so that it keeps the meaning "name contains every word" without narrowing the free-text query.
- Links in cards are OSC 8 hyperlinks: clickable in terminals that support it (iTerm2, WezTerm, Ghostty, kitty, Windows Terminal).

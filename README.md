# GitHub Action - NEAR Update README

Automatically update sections of your README.md with dynamic content using customizable templates.

## Description

This action lets you inject dynamic content into your README by replacing tagged sections. Keep your documentation fresh with automated updates on every push or schedule.

## Inputs

| Input | Description | Required | Default |
|-------|-------------|----------|---------|
| `github-token` | GitHub token for pushing changes | Yes | `${{ github.token }}` |
| `template` | Template type to use (`stats`, `activity`, `custom`) | No | `custom` |
| `readme-path` | Path to README file | No | `README.md` |
| `commit-message` | Commit message for the update | No | `docs: update README` |
| `branch` | Target branch to push changes | No | `main` |
| `content` | Custom content to inject | No | `""` |
| `section-tag` | Tag name wrapping the section to update | No | `NEAR_UPDATE` |

## Outputs

| Output | Description |
|--------|-------------|
| `updated` | Whether the README was modified (`true`/`false`) |
| `commit-sha` | SHA of the commit created |

## README Template Tags

Wrap any section in your README with matching tags:

<!-- NEAR_UPDATE:START -->
Content here will be auto-replaced.
<!-- NEAR_UPDATE:END -->

## Usage Example

name: Update README

on:
  push:
    branches: [main]
  schedule:
    - cron: '0 0 * * *'

jobs:
  update-readme:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: near-actions/update-readme@v1
        with:
          github-token: ${{ secrets.GITHUB_TOKEN }}
          template: stats
          readme-path: README.md
          section-tag: NEAR_UPDATE
          commit-message: 'docs: auto-update README stats'

## Templates

- **`stats`** — Injects repo statistics
- **`activity`** — Recent commit activity
- **`custom`** — Inject your own content via `content` input
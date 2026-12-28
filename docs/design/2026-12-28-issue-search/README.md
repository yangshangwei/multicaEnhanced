# Issue search UI preview

Review-only mockup for title and issue identifier search on Issues and My Issues.
It follows the current shared light-theme tokens and uses demonstration data.

- `issues-title-search.png`: title search in Issues board view.
- `my-issues-number-search.png`: partial identifier search in My Issues table view.
- `search-empty.png`: no matches; the search field stays available.
- `search-default.png`: empty search field and unfiltered demonstration data.
- `index.html`: interactive preview with search, clearing, scope and view switching, and status filters.

The preview uses local demonstration data. It is not connected to the application's API.
Opening `index.html` directly retains access to the repository's shared token file.

Regenerate screenshots from the repository root:

```sh
node docs/design/2026-12-28-issue-search/render.mjs
```

The `implemented/` directory contains screenshots captured from the implemented
production Web application by `e2e/issue-search.spec.ts`. These include Chinese
Issues/My Issues, narrow-window, identifier-search, and empty-result states.
See `verification.md` for implementation choices and executed checks.

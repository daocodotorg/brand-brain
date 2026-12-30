# Frontend

## Keep rows and sections borderless

- In `src/web`, use alignment, spacing and heading weight to group content. Leave lists, settings, review rules, toolbars and dialog sections free of horizontal dividers, including above the first item and below the last.
- Keep related text close together. Give each clickable row comfortable padding and a subtle hover or selected background. Keep keyboard focus visible. See `src/web/playbooks.css`.
- Avoid `border-top`, `border-bottom`, `border-block`, `divide-y` and equivalent inline styles. Don't recreate a line with a shadow, pseudo-element, `<hr>` or a border around every row.
- Preserve useful boundaries such as form controls, focus rings, selected tabs and calendar grids. A visible horizontal rule needs a specific purpose that spacing cannot serve. Document any exception at its exact selector in `tests/frontend-dividers.test.ts`.
- Run `bun run lint:dividers` after changing frontend styles. It also runs in `bun run check`. Check affected layouts in light and dark themes at desktop and mobile widths.

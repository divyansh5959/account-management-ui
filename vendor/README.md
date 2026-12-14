# Vendored libraries

Pinned copies, served from this site so the app works offline. Each folder holds the library's licence.
Files are unmodified copies from the npm packages (fetched via jsDelivr).

| Folder | Package | Version | Files |
|---|---|---|---|
| `tabler/` | @tabler/core | 1.8.2 | `dist/css/tabler.min.css`, `dist/js/tabler.min.js` |
| `tabler-icons/` | @tabler/icons-webfont | 3.58.0 | `dist/tabler-icons.min.css`, the `.woff2` fonts it references |
| `ag-grid-community/` | ag-grid-community | 37.0.0 | `dist/ag-grid-community.min.js` (includes the Theming API and the Quartz theme) |

To upgrade one, replace its files, update this table and the README, run `npm run precache`, and bump `APP_VERSION`.

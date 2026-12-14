# Hisaab: account management UI

A desktop web app for keeping track of money in and money out, using a CSV file you keep as the database.
Open your CSV and you get your totals and an Excel-like grid. Every row you add, edit or delete is written
straight back to that file. The app works offline after the first visit and can be installed in Chrome or Edge.

**Live app:** https://divyansh5959.github.io/account-management-ui/

It is built for Chrome and Edge on Windows, and also works in Chrome on macOS. It uses [Tabler](https://tabler.io)
for the page and [Tabulator](https://tabulator.info) for the grid, and has no build step.

## The screen

- **Totals**: Total in, Total out and Balance (in − out), for the rows the filters show, plus "Showing N of M rows".
- **Filters**, in one row: a date range (From and To), a search over description and note, a Person list, and Clear.
- **Grid**: Date, Description, Person, In, Out and Note. Click a column header to sort.
  Use **Add row** (or press **N**) to add a row, and the bin icon to delete one (it asks you to confirm first).

### Editing with the keyboard

Click a cell to edit it. **Enter** saves, **Esc** cancels, and **Tab** / **Shift+Tab** save and move to the next or
previous cell. Press **N** anywhere outside a field to add a row dated today. If you press **Esc** on a new row
before typing anything, the row is removed. Each change is written to the file straight away. The header shows
**Saving…** and then **Saved**.

## Privacy

- The app is static HTML, CSS and JavaScript served by GitHub Pages. There is no server and no database.
- Your CSV is read and written **only on your computer**, through the browser's File System Access API.
  It is never uploaded, and the page sends no network requests with your data. There are no analytics or trackers.
  All the libraries are bundled in `vendor/`, and the Content-Security-Policy in `index.html` blocks requests to
  any other site.
- The service worker that makes the app work offline **never caches or intercepts CSV files**.
- To reopen your file in one click, the browser keeps a *handle* to it in this site's IndexedDB on your computer.
  The handle is a pointer to the file, not a copy of your data. **Forget this file** on the start screen removes it.
- The only other thing the app stores is your light or dark theme choice, in `localStorage`.
- This repository ignores every `*.csv` except `sample.csv`, which holds made-up data only.
  Keep your real file outside the repository folder anyway.

## Browser support

| Browser | How it works |
|---|---|
| Edge, Chrome (Windows, macOS) | **Live file.** Open a CSV or a folder, and every change is saved to the file. Next time, a **Reopen** button opens the same file again. |
| Firefox, Safari | **Copy mode.** A small banner explains it: open the CSV, make your changes, then press **Download updated CSV** and replace your old file. The page warns you before you leave if you have changes you haven't downloaded. |

If the file changes on disk while it is open here (for example, you edited it in Excel), the next save asks
whether to overwrite it or reload it. **Close the file in Excel before you edit it here.** Excel locks open files on
Windows, so the save would fail. If a save does fail, the app tells you and offers **Download updated CSV**, so
nothing is lost.

## Offline use and installing

After the first visit, the app loads without an internet connection. To install it, use **Install app** in the
Chrome or Edge address bar or browser menu. The installed app opens in its own window, uses the same saved file
handle, and works offline in the same way.

When a new version is published, the app downloads it in the background and shows
**Update available: v1.0.0 → v1.0.1** with a **Reload** button. It never reloads by itself, so it never
interrupts an edit in progress.

## CSV format

```csv
date,description,person,in,out,note
2026-10-01,Salary,,85000,,October salary
2026-10-06,Lent to Rohan,Rohan Mehta,,15000,For his bike repair
```

| Column | Meaning |
|---|---|
| `date` | Required. `YYYY-MM-DD`. Also reads `DD/MM/YYYY`, `DD-MM-YYYY`, `5-Jan-2026` and `Jan 5, 2026`. Ambiguous dates such as `03/04/2026` are read day first. Saved back as `YYYY-MM-DD`. |
| `description` | What the money was for. |
| `person` | Optional: who the money came from or went to. |
| `in` | Money received. A positive number; `₹1,25,000.50` and `Rs. 300/-` are fine. Leave it blank if the row is money out. |
| `out` | Money paid out. Same format as `in`. |
| `note` | Free text. Commas, quotes and line breaks are fine; they are quoted when the file is saved. |

A file needs a `date` column and at least one of `in` / `out`. Balance is the sum of `in` minus the sum of `out`.

### Excel and other spreadsheets

- **Encoding and line endings.** The app reads UTF-8 files with or without a byte-order mark, and falls back to
  Windows-1252 for files that Excel saved as "CSV" (ANSI). It reads CRLF and LF line endings. It **writes UTF-8
  with a byte-order mark and CRLF line endings**, so Excel on Windows opens the file with ₹ and accented letters
  intact.
- **Column names** are matched without regard to case, and common bank and spreadsheet names work too. For example:
  - `Particulars` or `Details` for description
  - `Name` or `Party` for person
  - `Credit`, `Received` or `Deposit` for in
  - `Debit`, `Paid`, `Spent` or `Withdrawal` for out
  - `Notes`, `Memo` or `Remarks` for note
- **One signed `amount` column** also works: positive amounts become `in`, and negative or `(bracketed)` amounts
  become `out`.
- **Extra columns** are kept as they are and written back after the standard ones.
- **Values the app can't read** (a bad date, or text in an amount) are kept exactly as they were. The row is
  highlighted, with the problem shown on hover, and the value counts as zero in the totals.

Saving writes the standard header row and ISO dates, so the first save may reformat those two things.

## Folders

**Open folder** lists the CSV files in a folder so you can pick one. It can also create a new CSV with just the
header row, and it won't overwrite a file that already exists. **New CSV** creates a new file wherever you choose.

## Releasing a new version

1. Change `APP_VERSION` in [`js/version.js`](js/version.js), for example from `1.0.0` to `1.0.1`.
   This is the only place the version is set; the service worker's cache name (`amui-v1.0.1`) comes from it.
2. If you added, removed or renamed app files, run `npm run precache` to refresh `precache.js`.
   (`npm test` fails if the list is out of date.)
3. Commit and push to `main`. GitHub Pages publishes the change, and any open copies of the app show
   **Update available**.

## Run it locally

There's no build step. Serve the folder on your own machine and open it:

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Then open http://127.0.0.1:8000/. The File System Access API and service workers need `https://`, or
`localhost` / `127.0.0.1`.

## Tests

```sh
npm test
```

Node's built-in test runner covers:

- **CSV reading and writing:** quoting, header mapping, dates, amounts, BOM, CRLF and Windows-1252 input, and a
  read → write → read round trip on `sample.csv`.
- **Totals and filters.**
- **The service worker's precache list.**

There are no dependencies to install. GitHub Actions runs the same tests on every push.

## Files

- `index.html`: the page.
- `js/app.js`: the interface (totals, filters, grid, saving).
- `js/csv.js`: CSV reading, column mapping and writing.
- `js/ledger.js`: totals, filters and the list of people.
- `js/storage.js`: file access, the saved file handle, and the download fallback.
- `js/pwa.js`, `sw.js`, `precache.js`, `manifest.webmanifest`, `icons/`: offline support, installing and updates.
- `js/version.js`: the app version.
- `vendor/`: pinned copies of the libraries, with their licences.
- `sample.csv`: made-up data for trying the app.

## Licences

The app's own code is MIT licensed (see `LICENSE`). The bundled libraries keep their own licences, which are
included in `vendor/`:

| Library | Version | Licence |
|---|---|---|
| @tabler/core | 1.8.2 | MIT |
| @tabler/icons-webfont | 3.58.0 | MIT |
| tabulator-tables | 6.7.1 | MIT |

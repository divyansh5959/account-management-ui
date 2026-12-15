# Hisaab: account management UI

A desktop web app for tracking money in and out across your accounts, using a CSV file you keep as the database.
Open your CSV to see totals per account and a sortable, filterable table of entries. Every entry you add, edit
or delete is written straight back to that file. The app works offline after the first visit and can be installed
in Chrome or Edge.

**Live app:** https://divyansh5959.github.io/account-management-ui/

It is built for Chrome and Edge on Windows, and also works in Chrome on macOS. It uses stock
[Tabler](https://tabler.io) components for the page (navbar, tabs, cards, modals, forms) and
[AG Grid Community](https://www.ag-grid.com) with its default Quartz theme for the table. There is **no custom
CSS**: the look comes from the two libraries' defaults. There is no build step.

## The screen

- **Account tabs**: one tab per account, plus **All**. The totals, the filters and "Showing N of M entries" apply
  to the selected tab. The All tab adds an Account column to the table.
- **Totals**: Total in, Total out and Balance (in − out) for the rows the filters show.
  In the **All** tab, transfers between your own accounts are left out, because they cancel out.
  Each account's own tab includes its transfers.
- **Filters**: a date range (From and To), a search over description and note, a Person list, and Clear.
  Each column header also has AG Grid's built-in sort and filter.
- **Table**: read-only. Edit an entry with its pencil button, or by double-clicking the row.
  Delete it with the bin button.

### Adding and editing entries

**Add entry** (or press **N**) opens a form. Choose **Money in**, **Money out** or **Transfer**.

- **Money in / Money out**: Account, Date, Amount and Person are required; Description and Note are optional.
  The Account list has the existing accounts plus **+ New account…**. You can have up to 10 accounts, and the
  form remembers the last account you used.
- **Transfer**: From account, To account (which must be different), Date and Amount are required, and Note is
  optional. A transfer is saved as **two rows** that share a `transfer_id`: money out of the From account, and
  money in to the To account. Editing either row edits both, and deleting either row deletes both.
- **Amounts** must be more than 0 and use numbers only, with at most 2 decimals (for example `1250` or
  `1250.50`).
- **Saving** is blocked until the form is valid. Each problem is shown under its field, and the cursor moves to
  the first one. **Enter** saves and **Esc** closes the form.
- **Editing** an entry, its date included, asks you to confirm and shows what changes (before → after).
  Nothing is written until you confirm. **Deleting** an entry also asks first.

### Undo

**Undo** (or **Ctrl+Z**) reverts the last add, edit, delete or transfer you made since opening the file. A transfer is
undone as one change, both rows together. It first shows what will be reverted and asks you to confirm, and then
saves the same way any change is saved (with a backup in folder mode). The last 20 changes can be undone, one at a
time. The list is kept in memory only: it is cleared when you open another file, restore a backup or reload the page.
Inside a text box, Ctrl+Z is the browser's own text undo.

## Backups

Backups are on when you open your CSV through **Open folder** (the browser asks for permission to edit the folder):

- **Before every save**, the app copies the CSV as it is on disk at that moment into a `backups` folder next to it,
  named `<csv name>-YYYY-MM-DD-HHmmss.csv` (your local time), for example `money-2026-12-15-093012.csv`.
  The `backups` folder is created the first time. Only after the copy is written does the save go ahead.
- **If the backup can't be written** (for example, the disk is full), nothing is saved: a red alert says why,
  your change stays on screen, and you can press **Try again** or **Download updated CSV**.
- **The newest 20 backups of each CSV are kept**; older ones are deleted. Only files whose names match that exact
  pattern for that CSV are ever deleted. Anything else you put in `backups` is left alone.
- **Backups** lists them with the time and size. **Restore** asks you to confirm, backs up the file as it is now,
  then replaces it with the backup and reloads the table.
- Next time, one **Reconnect** button on the start screen asks for the folder permission again and reopens the file.

Backups are real files in your folder. Nothing is stored in the browser. With **Open CSV** (a single file) the
browser can't write next to the file, so a banner says **Backups are off — use Open folder to turn them on**, with
a button that opens the folder picker.

## Privacy

- The app is static HTML, CSS and JavaScript served by GitHub Pages. There is no server and no database.
- Your CSV is read and written **only on your computer**, through the browser's File System Access API.
  It is never uploaded, and the page sends no network requests with your data. There are no analytics or trackers.
  All the libraries are bundled in `vendor/`, and the Content-Security-Policy in `index.html` blocks requests to
  any other site.
- The service worker that makes the app work offline **never caches or intercepts CSV files**.
- To reopen your file in one click, the browser keeps a *handle* to it in this site's IndexedDB on your computer.
  The handle is a pointer to the file, not a copy of your data. **Forget this file** on the start screen removes it.
- The only other things the app stores are your light or dark theme choice and the name of the account you last
  used, in `localStorage`.
- This repository ignores every `*.csv` except `sample.csv`, which holds made-up data only.
  Keep your real file outside the repository folder anyway.

## Browser support

| Browser | How it works |
|---|---|
| Edge, Chrome (Windows, macOS) | **Live file.** Open a CSV or a folder, and every change is saved to the file. Next time, one button (**Reopen** for a file, **Reconnect** for a folder) opens the same file again. |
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
**Update available: v1.1.1 → v1.2.0** with a **Reload** button. It never reloads by itself, so it never
interrupts an edit in progress.

## CSV format

```csv
account,date,description,person,in,out,note,transfer_id
Personal,2026-10-01,Salary,Acme Labs,85000,,October salary,
Personal,2026-10-10,Monthly saving,→ Savings,,20000,,t7k2m9q
Savings,2026-10-10,Monthly saving,← Personal,20000,,,t7k2m9q
```

| Column | Meaning |
|---|---|
| `account` | The account the row belongs to, such as Personal or Business. A file **without** this column (from v1.0.0) loads with every row in **Personal**, and the column is added the next time the file is saved. A blank cell also means Personal. |
| `date` | Required. `YYYY-MM-DD`. Also reads `DD/MM/YYYY`, `DD-MM-YYYY`, `5-Jan-2026` and `Jan 5, 2026`. Ambiguous dates such as `03/04/2026` are read day first. Saved back as `YYYY-MM-DD`. |
| `description` | What the money was for. Transfers default to "Transfer". |
| `person` | Who the money came from or went to. For a transfer it reads `→ <To account>` on the money-out row and `← <From account>` on the money-in row. |
| `in` | Money received, as a positive number. `₹1,25,000.50` and `Rs. 300/-` are read fine. Leave it blank if the row is money out. |
| `out` | Money paid out. Same format as `in`. |
| `note` | Free text. Commas, quotes and line breaks are fine; they are quoted when the file is saved. |
| `transfer_id` | Blank for normal rows. The two rows of a transfer share one short id, such as `t7k2m9q`. If only one row with an id is in the file (for example after a hand edit), it shows a warning badge and is treated as a normal entry. |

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
  - `Acct`, `Wallet` or `Bank` for account, and `Transfer ID` for transfer_id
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

1. Change `APP_VERSION` in [`js/version.js`](js/version.js), for example from `1.2.0` to `1.2.1`.
   This is the only place the version is set; the service worker's cache name (`amui-v1.2.0`) comes from it.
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
- **Totals and filters:** per-account totals, and the All tab leaving out transfers.
- **Accounts:** the `account` column, the Personal default for v1.0.0 files, and the 10-account limit.
- **The Add/Edit form's rules** (required fields, amounts) and **transfers:** creating, editing and deleting both rows together, and a transfer with one side missing.
- **The service worker's precache list.**
- **Backups:** file names, which old backups rotation deletes (and that it never touches other files).
- **Undo:** push, pop, the 20-step limit, clear, and undoing a transfer as both rows.
- **No custom CSS:** no style blocks, style attributes or own stylesheets.

There are no dependencies to install. GitHub Actions runs the same tests on every push.

`npm run e2e` drives the app in headless Chromium (backups before saves, rotation, restore, a failed backup, undo,
the single-file banner, Reconnect, offline use and the update prompt). The file and folder pickers are simulated.
It needs `playwright-core` and a Chromium, which this repo doesn't install:

```sh
PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core CHROME=/path/to/chrome npm run e2e
```

## Files

- `index.html`: the page, in stock Tabler markup.
- `js/app.js`: the interface (tabs, totals, filters, the grid, the Add/Edit form, saving, backups, undo).
- `js/csv.js`: CSV reading, column mapping and writing.
- `js/ledger.js`: totals, filters, accounts, form validation and transfers.
- `js/storage.js`: file access, the saved file handle, backups, and the download fallback.
- `js/backups.js`: backup names and which backups to keep.
- `js/undo.js`: the undo list.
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
| ag-grid-community | 37.0.0 | MIT |

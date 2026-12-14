# Hisaab: account management UI

A desktop web app for tracking money you lend, borrow, earn and spend, using a CSV file you keep as the database.
Open your CSV, and every entry you add, edit or delete is written straight back to that file.
It works offline after the first visit and can be installed as an app in Chrome or Edge.

**Live app:** https://divyansh5959.github.io/account-management-ui/

Built for Chrome and Edge on Windows (also works in Chrome on macOS), with
[Tabler](https://tabler.io) for the layout, [Tabulator](https://tabulator.info) for the entries grid and
[ApexCharts](https://apexcharts.com) for the charts. No build step.

## What it shows

- **Net balance**: what people owe you minus what you owe.
- **People owe you** and **You owe**, summed across people.
- **Last payment** overall (the latest repayment in either direction), and money in and out this month.
- **Charts**: money in and out per month for the last 12 months, who owes whom, and balances over time.
- **People**: balance, lent, borrowed, got back, paid back and the last repayment, per person.
- **Recent entries**, and an **Entries** grid with sorting, a filter under every column header, and editing in place.

### Editing with the keyboard

Click a cell to edit it. **Enter** saves, **Esc** cancels, **Tab** and **Shift+Tab** save and move to the next or
previous cell. Press **N** anywhere outside a field to add an entry. Each change is written to the file at once.

## Privacy

- The app is static HTML, CSS and JavaScript served by GitHub Pages. There is no server and no database.
- Your CSV is read and written **only on your computer**, through the browser's File System Access API.
  It is never uploaded, and the page makes no network requests with your data. There are no analytics or trackers.
  All libraries are bundled in `vendor/`, and a Content-Security-Policy in `index.html` blocks requests to any
  other site.
- The service worker that makes the app work offline **never caches or intercepts CSV files**.
- To reopen your file in one click, the browser keeps a *handle* to it in this site's IndexedDB on your computer.
  That is a pointer, not a copy of the data. Use **Forget this file** on the start screen to remove it.
- Your currency and theme choices are kept in `localStorage`. Nothing else is stored.
- This repository ignores every `*.csv` except `sample.csv`, which holds made-up data only.
  Keep your real ledger outside the repository folder anyway.

## Browser support

| Browser | How it works |
|---|---|
| Edge, Chrome (Windows, macOS) | **Live file.** Open a CSV or a folder; every change is saved to the file. Next time you get a **Reopen** button. |
| Firefox, Safari | **Copy mode.** A small banner explains it: open the CSV, make changes, then press **Download updated CSV** and replace your old file. The page warns you before you leave with changes not downloaded. |

If the file changes on disk while it is open here (for example, you edited it in Excel), the next save asks whether
to overwrite it or reload it. **Close the file in Excel before editing it here**: Excel locks open files on Windows,
so the save would fail. When a save fails, the app says so and offers **Download updated CSV** so nothing is lost.

## Offline use and installing

After the first visit, the app loads without an internet connection. To install it, use **Install app** in the
Chrome or Edge address bar (or the browser menu). The installed app opens in its own window, uses the same saved
file handle, and works offline the same way.

When a new version is published, the app downloads it in the background and shows
**Update available (v1.0.0 → v1.0.1)** with a **Reload** button. It never reloads by itself, so an edit in
progress is never interrupted.

## CSV format

One row per entry, with this header:

```csv
id,date,type,person,category,amount,note
s004,2026-07-06,lent,Rohan Mehta,Loan,15000,For his bike repair
```

| Column | Required | Meaning |
|---|---|---|
| `id` | no | Any unique text. Filled in automatically when blank. |
| `date` | yes | `YYYY-MM-DD`. Also reads `DD/MM/YYYY`, `DD-MM-YYYY`, `5-Jan-2026` and `Jan 5, 2026`. Ambiguous dates such as `03/04/2026` are read day first. Saved back as `YYYY-MM-DD`. |
| `type` | yes | One of the six types below. |
| `person` | for loans and repayments | Who the money went to or came from. Matched without regard to case. |
| `category` | no | Free text, such as Rent or Groceries. |
| `amount` | yes | A positive number. `₹1,25,000.50`, `Rs. 300` and `(450)` are read as plain amounts; the sign is ignored, because the type says which way the money moved. |
| `note` | no | Free text. Commas, quotes and line breaks are fine; they are quoted on save. |

### How each type affects the figures

| `type` | Cash | Person's balance | Use it when |
|---|---|---|---|
| `income` | in | none | You were paid: salary, freelance, a refund. |
| `expense` | out | none | You spent money. |
| `lent` | out | they owe you more | You gave someone a loan. |
| `borrowed` | in | you owe them more | Someone gave you a loan. |
| `repayment_received` | in | they owe you less | Someone paid you back. |
| `repayment_paid` | out | you owe them less | You paid someone back. |

A person's balance is `lent − repayment_received − borrowed + repayment_paid`.
Positive means they owe you, negative means you owe them.
**People owe you** adds up the positive balances, **You owe** adds up the negative ones, and
**Net balance** is the difference. **Cash flow** is all money in minus all money out.

### Excel and other spreadsheets

- **Encoding and line endings.** The app reads UTF-8 files with or without a byte-order mark, and falls back to
  Windows-1252 for files Excel saved as "CSV" (ANSI). It reads CRLF and LF line endings. It **writes UTF-8 with a
  byte-order mark and CRLF line endings**, so Excel on Windows opens the file with ₹ and accented letters intact.
- **Column names** are matched loosely, for example `Date`/`Txn Date`, `Type`/`Kind`, `Name`/`Party`/`With`,
  `Amt`/`Value`, `Notes`/`Description`/`Remarks`.
- **Type names** have synonyms: `Loan given` and `Gave` mean `lent`; `Loan taken` means `borrowed`;
  `Got back` means `repayment_received`; `Paid back` and `Repaid` mean `repayment_paid`; `Spent` and `Debit` mean
  `expense`; `Salary` and `Credit` mean `income`. A `direction` column with `in`/`out` is used when the type is blank.
- **Extra columns** are kept as they are and written back after the standard ones.
- **Rows the app cannot read** (a bad date, an unknown type) are kept in the file unchanged, highlighted in the
  grid with what is wrong, and left out of the figures until you fix them.

Saving writes the standard header row and ISO dates, so the first save may reformat those two things.

## Folders

**Open a folder** lists the CSV files in it so you can pick one, and can create a new CSV from the template
(it will not overwrite an existing file).

## Releasing a new version

1. Change `APP_VERSION` in [`js/version.js`](js/version.js), for example from `1.0.0` to `1.0.1`.
   It is the only place the version lives; the service worker's cache name (`amui-v1.0.1`) comes from it.
2. If you added, removed or renamed app files, run `npm run precache` to refresh `precache.js`.
   (`npm test` fails if the list is out of date.)
3. Commit and push to `main`. GitHub Pages publishes it, and open copies of the app show **Update available**.

## Run it locally

No build step. Serve the folder on your own machine and open it:

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Then open http://127.0.0.1:8000/. The File System Access API and service workers need `https://` or
`localhost`/`127.0.0.1`.

## Tests

```sh
npm test
```

Node's built-in test runner covers the CSV reader and writer (quoting, header mapping, dates, amounts, BOM, CRLF and
Windows-1252 input, and a read, write, read round trip on `sample.csv`), the balance math, and the service worker's
precache list. There are no dependencies to install. GitHub Actions runs the same tests on every push.

## Files

- `index.html`: the page (Tabler layout).
- `js/app.js`: the interface: grid, charts, dashboard.
- `js/csv.js`: CSV reading, column mapping and writing.
- `js/ledger.js`: balances and analytics.
- `js/storage.js`: file access, the saved file handle, and the download fallback.
- `js/pwa.js`, `sw.js`, `precache.js`, `manifest.webmanifest`, `icons/`: offline support, installing and updates.
- `js/version.js`: the app version.
- `vendor/`: pinned copies of the libraries, with their licences.
- `sample.csv`: made-up data for trying the app.

## Licences

The app's own code is MIT licensed (see `LICENSE`). Bundled libraries keep their own licences, included in `vendor/`:

| Library | Version | Licence |
|---|---|---|
| @tabler/core | 1.8.2 | MIT |
| @tabler/icons-webfont | 3.58.0 | MIT |
| tabulator-tables | 6.7.1 | MIT |
| apexcharts | 4.7.0 | MIT |

ApexCharts is pinned to 4.7.0 because releases from 5.0 on use a dual commercial licence.

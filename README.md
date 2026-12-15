# Hisaab: account management UI

A desktop web app for tracking money in and out across your accounts, using one CSV file, `money.csv`, in a folder
you choose. Open the folder to see totals per account and a sortable, filterable table of entries. Every entry you
add, edit or delete is written straight back to that file, with a backup made first. The app works offline after the first visit and can be installed
in Chrome or Edge.

**Live app:** https://divyansh5959.github.io/account-management-ui/

It needs **Google Chrome or Microsoft Edge on a computer** (built for Windows; Chrome on macOS works too). It uses stock
[Tabler](https://tabler.io) components for the page (navbar, tabs, cards, modals, forms) and
[AG Grid Community](https://www.ag-grid.com) with its default Quartz theme for the table. There is **no custom
CSS**: the look comes from the two libraries' defaults. There is no build step.

## How to use

The start screen shows the same seven steps in a **How to use** card under the Open folder card:

1. Make one folder on your computer (for example `Documents\Hisaab`) and open it here.
2. No `money.csv` in it? The app will make one for you. All your entries are saved in this file only.
3. Before every save, a copy goes in the `backups` folder. The last 20 copies are kept.
4. Make separate accounts — like Personal, Shop 1, Shop 2.
5. Add Money in or Money out in any account, or use Transfer to move money from one account to another.
6. Click People to see each person's total in, out and balance. Click a name to see their entries.
7. Nothing goes on the internet. Your data stays on your computer.

## Getting started

1. Make a folder for your accounts, for example `Documents\Hisaab`. Keep it outside any synced or shared folder
   you don't trust, and outside this repository.
2. Open the app and press **Open folder**. Pick that folder, and allow the browser to edit it.
3. The app looks for **`money.csv`** in the folder (the letter case doesn't matter) and opens it. Other files in the
   folder are ignored.
4. If there is no `money.csv`, a window says so and offers:
   - **Check again**: if you already have a `money.csv` from this app (for example from another computer, or a
     backup), copy it into the folder first, then press this.
   - **Create new money.csv**: writes an empty one with just the header row, then opens it.
   - **Choose another folder**.
5. **First run.** When the file has no rows (just made, or an empty `money.csv`), the **Set up your first account**
   form opens, with the name **Personal** and an opening balance of 0 filled in. Change them if you like and press
   **Add account**. If you cancel, a hint says to add an account first, and **Add entry** stays turned off (its
   tooltip says **Add an account first**) until you do.

To bring an existing file from somewhere else, copy it into the folder and rename it to `money.csv` before you
open the folder. The header shows the folder name and `money.csv`.

Next time, the start screen puts a large **Reconnect "&lt;folder name&gt;"** button first: the browser asks for
permission to the folder again, and `money.csv` opens, with no need to pick it. Under it, **Open a different
folder** picks another one, which then becomes the remembered folder. If permission is refused, or the folder was
moved or deleted, an alert says so and Open a different folder still works. **Forget this folder** removes the
remembered folder, leaving just **Open folder**.

In other browsers (Firefox, Safari, phones), the app shows **This app needs Google Chrome or Microsoft Edge on a
computer** and Open folder is turned off: they can't write to a file on your computer.

## The screen

- **Account tabs**: one tab per account, plus **All**. The totals, the filters and "Showing N of M entries" apply
  to the selected tab. The All tab adds an Account column to the table.
- **Totals**: Total in, Total out and **Balance (opening + in − out)** for the rows the filters show.
  Opening balances are not counted in Total in or Total out; they only add to (or, for money you owe, take from)
  the Balance, and the Balance card shows **includes opening ₹X** when they are not zero.
  In the **All** tab, transfers between your own accounts are left out, because they cancel out.
  Each account's own tab includes its transfers.
- **Filters**: a date range (From and To), a search over description and note, a Person list, and Clear.
  Each column header also has AG Grid's built-in sort and filter.
- **Table**: read-only, newest first (by date; on the same date, the last-added row first). Click a header to sort
  another way; that sort stays until you next open a file.
  Edit an entry with its pencil button, or by double-clicking the row.
  Delete it with the bin button. An account's opening balance row shows an **Opening** badge; its pencil opens the
  opening balance form, and it has no bin button (set it to 0 instead).

### People

The Entries card has an **Entries | People** switch. **People** shows one row per person in the selected account
tab (All covers every account): how many entries, Total in, Total out, **Balance** (money in from them − money out
to them; green when they have paid you more, red when you have paid them more) and the date of their last entry.
The biggest balance, either way, comes first.

- Transfers and opening balances are left out: a transfer's "person" is one of your own accounts.
- The **From/To** dates and **Search** apply to People too, so you can see, say, who owes what for this month.
  The Person list is hidden there, because People already lists everyone.
- Click a person (or the **View entries** icon) to go to Entries, filtered to that person. While the Person filter
  is set, **See all people** next to it goes back to People.
- The view you pick stays when you change account tab; opening a file starts on Entries.
- A row with no person (only possible if the file was edited by hand) is shown as **(no name)**.

### Accounts and opening balances

**Accounts** (next to Backups) lists every account with its opening balance and date, and its current balance.

- **Add account** asks for a name, an opening balance and an opening date (today by default). The name is required,
  at most 40 characters, and must not match an existing account (letter case doesn't matter). You can have up to
  10 accounts; at 10, the form says so and won't add another.
- **Opening balance** is what the account had, or owed, when you started using the app. Choose **Money I have** or
  **Money I owe**. Leave it at 0 if the account starts empty. It must be 0 or more, with at most 2 decimals.
- **Set opening balance** (or **Edit opening balance** if it has one) changes it later, in the same form without
  the name. Saving shows what changes (before → after) and asks you to confirm.
- Each account has at most one opening balance row. Adding an account and changing an opening balance are saved
  like any other change, with a backup first, and **Undo** can revert them.

New accounts are made here only: the Account lists in the entry and Transfer forms just pick an existing one.

### Adding and editing entries

**Add entry** (or press **N**) opens a form. Choose **Money in**, **Money out** or **Transfer**. A quiet colour
cue shows which: green for in, red for out, blue for a transfer, on the selected type button, the thin strip at the
top of the form, the icon by the title, and the Save button. Editing an entry shows its own type the same way.

- **Money in / Money out**: Account, Date, Amount and Person are required; Description and Note are optional.
  The Account list has your existing accounts (add new ones in **Accounts**), and the form remembers the last
  account you used.
- **Transfer**: From account, To account (which must be different), Date and Amount are required, and Note is
  optional. A transfer is saved as **two rows** that share a `transfer_id`: money out of the From account, and
  money in to the To account. Editing either row edits both, and deleting either row deletes both.
- **Amounts** must be more than 0 and use numbers only, with at most 2 decimals (for example `1250` or
  `1250.50`). The Amount field only lets you type digits and one `.`, and stops at 2 decimals. Pasting
  `1,000` or ` 42.5 ` gives `1000` and `42.5`, but a paste that isn't an amount (such as `12.345`, `-5`, `1e3` or
  `abc`) is refused whole and the field says why, so a number is never silently changed into another one. The
  amount is checked again when you save.
- **Saving** is blocked until the form is valid. Each problem is shown under its field, and the cursor moves to
  the first one. **Enter** saves and **Esc** closes the form.
- **Editing** an entry, its date included, asks you to confirm and shows what changes (before → after).
  Nothing is written until you confirm. **Deleting** an entry also asks first.

### Undo

**Undo** (or **Ctrl+Z**) reverts the last add, edit, delete, transfer, new account or opening balance change you made since opening the file. A transfer is
undone as one change, both rows together. It first shows what will be reverted and asks you to confirm, and then
saves the same way any change is saved, with a backup first. The last 20 changes can be undone, one at a
time. The list is kept in memory only: it is cleared when you open a folder again, restore a backup or reload the page.
Inside a text box, Ctrl+Z is the browser's own text undo.

## Backups

Backups are always on:

- **Before every save**, the app copies `money.csv` as it is on disk at that moment into a `backups` folder next to
  it, named `money-YYYY-MM-DD-HHmmss.csv` (your local time), for example `money-2026-12-15-093012.csv`.
  The `backups` folder is created the first time. Only after the copy is written does the save go ahead.
- **If the backup can't be written** (for example, the disk is full), nothing is saved: a red alert says why,
  your change stays on screen, and you can press **Try again**.
- **The newest 20 backups are kept**; older ones are deleted. Only files whose names match that exact pattern are
  ever deleted. Anything else you put in `backups` is left alone.
- **Backups** lists them with the time and size. **Restore** asks you to confirm, backs up the file as it is now,
  then replaces it with the backup and reloads the table.

Backups are real files in your folder. Nothing is stored in the browser. A backup is also a full `money.csv`: to use
one on another computer, copy it into that folder as `money.csv`.

## Privacy

- The app is static HTML, CSS and JavaScript served by GitHub Pages. There is no server and no database.
- Your CSV is read and written **only on your computer**, through the browser's File System Access API.
  It is never uploaded, and the page sends no network requests with your data. There are no analytics or trackers.
  All the libraries are bundled in `vendor/`, and the Content-Security-Policy in `index.html` blocks requests to
  any other site.
- The service worker that makes the app work offline **never caches or intercepts CSV files**.
- To reconnect in one click, the browser keeps a *handle* to the folder in this site's IndexedDB on your computer.
  The handle is a pointer to the folder, not a copy of your data. **Forget this folder** on the start screen removes it.
- The only other things the app stores are your light or dark theme choice and the name of the account you last
  used, in `localStorage`.
- This repository ignores every `*.csv` except `sample.csv`, which holds made-up data only.
  Keep your real file outside the repository folder anyway.

## Editing the file elsewhere

If the file changes on disk while it is open here (for example, you edited it in Excel), the next save asks
whether to overwrite it or reload it. **Close the file in Excel before you edit it here.** Excel locks open files on
Windows, so the save would fail. If a save does fail, `money.csv` is left as it was and your change is kept on
screen: an alert says **Not saved — close money.csv in Excel, then click Try again**, and **Try again** runs the save
again (backup first, then the write). Until it is saved, the browser asks before you leave the page, and opening
another folder asks whether to discard the change.

## Offline use and installing

After the first visit, the app loads without an internet connection. To install it, use **Install app** in the
Chrome or Edge address bar or browser menu. The installed app opens in its own window, uses the same saved file
handle, and works offline in the same way.

When a new version is published, the app downloads it in the background and shows
**Update available: v1.2.0 → v1.3.0** with a **Reload** button. It never reloads by itself, so it never
interrupts an edit in progress.

## CSV format

```csv
account,date,description,person,in,out,note,transfer_id,kind
Personal,2026-09-30,Opening balance,,10000,,,,opening
Savings,2026-09-30,Opening balance,,,,,,opening
Personal,2026-10-01,Salary,Acme Labs,85000,,October salary,,
Personal,2026-10-10,Monthly saving,→ Savings,,20000,,t7k2m9q,
Savings,2026-10-10,Monthly saving,← Personal,20000,,,t7k2m9q,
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
| `kind` | Blank for normal rows. `opening` marks an account's opening balance row: description `Opening balance`, no person, the amount in `in` (money you have) or `out` (money you owe), or both blank for 0. A file **without** this column (v1.3 and earlier) loads fine, and the column is added the next time the file is saved. |

A file needs a `date` column and at least one of `in` / `out`. The accounts are all the distinct `account` values,
opening rows included. Balance is the opening balance plus the sum of `in` minus the sum of `out`; Total in and
Total out leave opening rows out.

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

## What's new

### 2.1.0

- **People view:** a new **People** switch in the Entries card shows each person's entries, total in, total out
  and balance, biggest balance first. Click a name to see their entries; **See all people** brings you back.
  It follows the account tab, the dates and Search, and leaves out transfers and opening balances.

### 2.0.0

Everything since 1.0:

- **Accounts and opening balances:** separate accounts (up to 10) in tabs, managed in **Accounts**, each with an
  optional opening balance (money you have or owe) that the Balance includes. A first-run form sets up the first
  account.
- **Transfers** between your own accounts, saved as two linked rows and left out of the All tab's totals.
- **Folder-only `money.csv`:** open a folder once, reconnect in one click next time; the app makes `money.csv` if
  the folder has none.
- **Backups and restore:** a copy in `backups/` before every save, the newest 20 kept, any of them restorable.
- **Undo** (Ctrl+Z) for the last 20 changes, through the same save path.
- **Numbers-only amounts:** the Amount field takes digits and one `.` with at most 2 decimals, and refuses bad pastes.
- **Type colour cue:** green for Money in, red for Money out, blue for a Transfer, in the Add/Edit form.
- **Offline app:** works without a connection after the first visit, installs in Chrome or Edge, and offers an
  update when a new version is out.
- A failed save keeps your change on screen with **Try again**; the table opens newest first; the start screen is
  wider, with a How to use card.

## Releasing a new version

1. Change `APP_VERSION` in [`js/version.js`](js/version.js), for example from `1.3.0` to `1.3.1`.
   This is the only place the version is set; the service worker's cache name (`amui-v1.3.0`) comes from it.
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
- **Accounts:** the `account` column, the Personal default for v1.0.0 files, an empty file having no accounts,
  and the 10-account limit.
- **Opening balances:** the `kind` column (and v1.3 files without it), opening rows in the totals and balance,
  the Add account and opening balance rules (unique names, amounts, dates), and the before → after list.
- **The Add/Edit form's rules** (required fields, amounts) and **transfers:** creating, editing and deleting both rows together, and a transfer with one side missing.
- **The service worker's precache list.**
- **The Amount field:** what typing keeps, and which pastes are cleaned or refused.
- **Backups:** file names, which old backups rotation deletes (and that it never touches other files).
- **Undo:** push, pop, the 20-step limit, clear, and undoing a transfer as both rows.
- **No custom CSS:** no style blocks, style attributes or own stylesheets.

There are no dependencies to install. GitHub Actions runs the same tests on every push.

`npm run e2e` drives the app in headless Chromium (opening a folder with or without `money.csv`, Check again,
Create new and first-run setup, the How to use card, Accounts, opening balances, backups before saves, rotation, restore, a failed backup, undo, the Amount field, the type cue, the
unsupported-browser alert, Reconnect, offline use and the update prompt). `E2E_URL=<url>` runs it against a deployed
copy instead. The file and folder pickers are simulated.
It needs `playwright-core` and a Chromium, which this repo doesn't install:

```sh
PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core CHROME=/path/to/chrome npm run e2e
```

## Files

- `index.html`: the page, in stock Tabler markup.
- `js/app.js`: the interface (opening the folder, tabs, totals, filters, the grid, the Add/Edit form, Accounts and opening balances, saving, backups, undo).
- `js/amount.js`: what the Amount field accepts.
- `js/csv.js`: CSV reading, column mapping and writing.
- `js/ledger.js`: totals, filters, accounts, opening balances, form validation and transfers.
- `js/storage.js`: folder and file access, the saved folder handle, and backups.
- `js/backups.js`: backup names and which backups to keep.
- `js/undo.js`: the undo list.
- `js/pwa.js`, `sw.js`, `precache.js`, `manifest.webmanifest`, `icons/`: offline support, installing and updates.
- `js/version.js`: the app version.
- `vendor/`: pinned copies of the libraries, with their licences.
- `sample.csv`: made-up data, used by the tests. To try the app with it, copy it into a folder as `money.csv`.

## Licences

The app's own code is MIT licensed (see `LICENSE`). The bundled libraries keep their own licences, which are
included in `vendor/`:

| Library | Version | Licence |
|---|---|---|
| @tabler/core | 1.8.2 | MIT |
| @tabler/icons-webfont | 3.58.0 | MIT |
| ag-grid-community | 37.0.0 | MIT |

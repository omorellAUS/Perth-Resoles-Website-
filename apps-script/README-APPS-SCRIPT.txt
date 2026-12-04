PERTH RESOLES - APPS SCRIPT (paid orders -> Orders Tracking + yearly backup)
=============================================================================
For every PAID order the website sends, this script:
  - checks the shared secret,
  - adds ONE row to 'Orders Tracking', skipping a duplicate Order ID,
  - copies that same row onto the yearly backup tab,
  - never writes column O (List Price) or column S (Due Date). Those stay formulas.
    A #REF! in either formula header does not stop the order row from being written.
  - keeps the confirmation email as it is now: a Gmail draft unless AUTO_SEND is on,
    skipped for non-Urban-Jungle drop-off, and blocked when the text hits a blocked word.

Backup tab (Australia/Perth dates):
  - before 1 January 2027: 'Backup 2026' (already on the sheet)
  - from 1 January 2027: 'Backup' plus that Perth calendar year ('Backup 2027', then 'Backup 2028', ...)
  If that year's tab is missing, the script creates it and copies the Orders Tracking
  header row, including the O and S array formulas. It does not overwrite backup rows.
  If the order is already on Orders Tracking, a retry still copies it to the backup
  when that Order ID is missing there, and does not add a second tracking row or email.

There is no test tab. Every order goes to Orders Tracking.

UPDATE THE LIVE SCRIPT (do not change the website or the Worker)
  1. Open the Google Sheet "Order Tracker and Status Updates".
  2. Extensions > Apps Script.
  3. Select everything in Code.gs, delete it, and paste the whole of apps-script/Code.gs.
     Save (disk icon).
  4. Deploy > Manage deployments > pencil (Edit) > Version: New version > Deploy.
     That keeps the same web app URL.
  5. Project Settings (gear) > Script properties:
       - Delete TEST_MODE if it is still listed. The script does not read it.
       - Leave SHARED_SECRET, BLOCKED_WORDS, CREATE_DRAFTS, and AUTO_SEND as they are.
       - Do not add a property for the backup year. The script chooses the tab from the
         order's paid time in Australia/Perth.

The script still creates an 'Automation Log' tab when it records an order or a blocked
email, which is the same logging as before.

Columns written on Orders Tracking and on the backup (same 22 headers):
  Order ID | Customer Name | Email | Phone | Order Date | Service (matched from Price List col A)
  | Rubber | Thickness | Rand Repair | Rand Coverage | Pairs | Shoe Model | Size | Amount (AUD)
  | List Price (x Pairs) [formula, not written] | Drop-off / Pick-up | Status = Paid
  | Shoes Received Date (blank) | Due Date [formula, not written] | Returned Date (blank)
  | Square Receipt | Notes ("Website order via ... Square order ..., payment ...")
The email is built only from fixed template fields (first name, order number, service, pairs,
shoe model, size, amount, receipt link). It never uses the Notes column.

Testing without Google (for developers): node --test apps-script/test/*.test.mjs

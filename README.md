# Portfolio (Next.js)

A responsive personal portfolio with dark/light theming, an AI-powered chat assistant, OAuth authentication, visitor analytics, and an interactive floating toolkit.

## Stack

- Next.js 16 (App Router) + React 19
- Plain CSS (`app/globals.css`) + `next/font/google` (Manrope, DM Serif Display)
- Google Gemini AI (`@google/genai`) — AI portfolio chat assistant
- NextAuth v5 — OAuth authentication (GitHub / Google)
- MySQL2 — visitor analytics, admin panel, and private finance tracker
- Resend — contact form email delivery
- html2canvas — sketch-to-image for the floating toolkit

## Project structure

- `app/layout.js` — global layout, metadata, font setup, and persistent widgets
- `app/page.js` — main portfolio page and sidebar
- `app/data/portfolio.js` — all editable content: skills, projects, timeline
- `app/components/portfolio/` — section components (Hero, About, Work, Education, Skills, Projects)
- `app/components/chat/ChatWidget.js` — Gemini-powered AI chat assistant
- `app/components/auth/` — NextAuth OAuth sign-in flow and feature gating
- `app/components/floating-toolbar/` — floating toolkit (sketch overlay, magnifier, calculator, virtual keyboard)
- `app/api/` — API routes: contact, analytics, chat, auth, sketch-share, admin
- `app/admin/` — admin panel for visit and chat logs
- `app/finance/` — private owner-only finance tracker
- `app/globals.css` — theme, layout, responsive behavior, and animations
- `.env.example` — every environment variable this app reads, grouped by feature
- `docker-compose.yml` — local MySQL for analytics/finance (see "Run locally")

## Run locally

Every feature past the portfolio itself (analytics, admin, chat, finance)
degrades gracefully when its own config is missing — the site still
renders and those routes just report "not configured" or redirect to a login
page instead of erroring. So step 1 already gets you a working site; the rest
is opt-in per feature, cheapest first.

### 1. Zero-config quick start

```powershell
npm install
npm run dev
```

Open `http://localhost:3000`. The portfolio, chat widget UI, and contact form
all render; `/admin` returns 503 (no admin token yet) and `/finance`
redirects to its login page (no database or auth yet) — all
expected, not bugs.

Copy `.env.example` to `.env.local` as you enable pieces below — it documents
every variable this app reads, grouped by feature, with the same guidance as
this section.

### 2. Local database (analytics, admin panel, finance)

These features share one MySQL database via `DATABASE_URL`. `docker-compose.yml`
starts one with Docker:

```powershell
npm run db:up
```

Then in `.env.local`:

```env
DATABASE_URL=mysql://root:devpassword@localhost:3306/portfolio
```

Restart `npm run dev`, then create the finance tables (safe to re-run):

```powershell
npm run db:init:finance          # add -- --seed for sample bills/goals
```

`npm run db:down` stops the container; the data stays in a named Docker
volume until you `docker compose down -v`. No local MySQL install needed —
if you'd rather point at an existing MySQL instance, skip `db:up` and just
set `DATABASE_URL` to that instead.

Without a database at all, analytics silently reports zero visits and the
admin panel's underlying data stays empty, but visitor counting itself never
throws.

### 3. Admin panel (`/admin`)

Needs only a token, no database:

```env
ANALYTICS_ADMIN_TOKEN=dev-admin-token
```

Sign in at `/admin/login` with that string as the password.
`GET /api/analytics/identified` also accepts it as
`Authorization: Bearer ANALYTICS_ADMIN_TOKEN`.

### 4. Finance tracker (`/finance`)

The tracker requires an allowed owner email (`FINANCE_ALLOWED_EMAILS`,
defaulting to `laurenceburce@gmail.com`) and verified email proof from Google,
GitHub, or LinkedIn. Microsoft sign-in remains available for the public portfolio;
its email claim alone does not authorize private finance access. Existing signed
Google/GitHub owner sessions keep their access until re-login or expiry. New
sign-ins verify the email; if verification fails, verify the address at the provider
and sign in again. For local testing, skip OAuth
entirely with a dev-only bypass instead of registering an OAuth app (it is
ignored whenever `NODE_ENV=production`):

```env
FINANCE_DEV_BYPASS=true
```

The planner uses the MySQL connection from step 2. Its new table is created
automatically on the first authorized visit; existing monthly salary and bill
records are imported once, and the previous tables are retained. Without a
database, the interface loads with saving disabled.

The finance workspace separates recorded activity from your plans:

The desktop sidebar groups daily activity, planning, and settings. On phones,
the navigation menu stays in the top bar as you scroll; select the current screen
name to switch sections. All screens share readable controls and responsive cards.
The spending plan summarizes income, commitments, and money left each payday.
Bank accounts appear before the expandable connection setup. Annual bills open
with the essential funding columns; **Show payment & target details** reveals the
additional schedule and savings-target columns.

- **Overview:** net worth, recorded income, spending, and net cash flow; a
  six-month income/spending graph; a planned allocation chart; dated bills
  and recent activity. Select a month and display amounts in USD or PHP.
- **Bills:** monthly and annual bills, native payment currency, due day,
  optional payment method/autopay, annual installments, and a monthly annual-bill reserve.
  Choose **Every payday** for a bill paid on your salary schedule. Enter the
  amount of each payment, such as ₱19,000 per payday, rather than a monthly total.
  It follows the first payday and frequency under salary settings automatically;
  biweekly months can have three payments. The monthly view and overview chart
  show its average monthly cost (per-pay amount × 26 or 24 ÷ 12); spending plans
  deduct the full per-pay amount, and budget plans use the actual payday dates.
  Monthly bills retain their combined monthly total and fixed date rules.
  Monthly bills can split their total across two due days. Annual bills show a
  **Target saved by now**, prorated between the previous and next payment dates;
  the target is not a recorded bank or savings balance. Undated annual bills
  need a due date before a savings target can be calculated.
  Each annual bill also has a manually entered **Saved so far** balance in its
  payment currency, with **Still to fund** shown separately from the suggested target.
  Changing that balance recalculates the item's monthly contribution, reserve
  totals, overview allocation chart, spending plan, and budget forecasts.
  Contributions use each bill's next payment or installment, less its saved
  funds, divided across salary paydays from today through its due date. Same-day
  paydays can fund that day's payment. Contributions round up to cents; the final
  planned set-aside is capped at the remaining shortfall. The monthly allocation
  is the equivalent of this per-pay contribution. Extra savings on one bill do
  not cover another bill. A funded next installment needs no contribution until
  it is paid. The calendar progress target and full annual cost stay separate;
  meeting today's target still allows ongoing funding for future payments.
  Bills without a date or salary schedule show an estimate. A payment with no
  eligible payday remaining shows its immediate cash shortfall separately.
- **Spending plan:** automatic per-pay income, USD/PHP bills, annual reserves,
  and custom savings or expense allocations. Twice-monthly pay uses 24 periods;
  every-two-weeks pay uses 26. The annual row highlights the total monthly
  funding and lists the per-payday deduction beneath it. Remaining funds and
  payday allocations use that deduction. The expanded annual breakdown shows
  both units for each bill. Select the schedule and first payday under salary;
  the next four paydays preview before saving. New planners default to every
  two weeks, anchored exactly 14 days from the first payday. Twice-monthly pay
  deliberately uses two fixed calendar dates instead.
- **Live planner:** one ongoing planner is available automatically, with no plan
  creation, switching, or deletion step. The requested reset runs once on the
  next authorized load: it captures known native account balances as a dated
  **Starting balances** row and retains a backup of the previous planner.
  Existing bank and manual transaction history stays in **Transactions**.
  Future entries, active recurring schedules, bills, salary, allocations, and
  account assignments are retained. Automatic schedules resume after the start
  day so activity already covered by the opening balances is not replayed.
  New transactions entered on the start day still work normally. Refreshes and
  later days do not repeat the reset or replace its captured opening values.
  The transactions table appears first, followed by refresh/settings controls,
  balance summaries, reference rates, and supporting details. Use **Show** above
  the table for **Current month**, **Previous month**, **Current year**,
  **Previous year**, or upcoming date presets. Expand **Custom dates** for
  **From / Through** dates. Presets before this planner's start are unavailable;
  overlapping periods begin at the captured starting balances.
  These dates change only the view and can be shared in the URL;
  they never trim saved entries, change account balances, or record a payment.
  Projection ranges can extend up to two years. New transactions can be dated
  outside the current view, and recurring entries can continue without an end date.
  The USD and PHP summaries compare **Current balance** with **Projected balance**
  through the selected end date, including changes and a trend. Native asset balances
  stay separate from card/loan balances. Expand **Balances by account** for individual
  comparisons. Projections start with today's live values and remaining future flows;
  past-only ranges show history and live current balances without inventing past
  running balances. Unknown account values remain unavailable.
  Without saved column choices, the table opens in its compact view: date,
  description and status, USD, PHP, and running balances. Small text, tight rows, and narrower account columns
  keep more activity in view; the current row carries the latest-activity label.
  Account funds and credit card totals sit side by side,
  each with USD and PHP amounts arranged horizontally. Positive card totals are
  owed; negative totals are credit. Known recorded balances and future estimates
  both appear row by row. Loans remain in their individual account columns.
  **Expand accounts** in the balance column
  reveals individual account columns across the whole table; **Collapse accounts**
  returns to the compact view. Under **Filters → Columns**, you can
  show or hide **USD** and **PHP** balance columns, find an account by name, currency,
  or type, and choose individual accounts. This section also has separate
  **Checking**, **Savings**, and **Credit cards** controls. Individual accounts,
  currency/type choices, and expanded/collapsed mode are saved in this browser
  and restored after refresh. Missing or invalid preferences use compact running
  balances. Running totals and transaction rows stay the same.
  Under **Totals**, turn **Running balance** off to remove that column and reclaim
  its width. This preference is saved in this browser and works in both compact
  and expanded views, including full screen.
  Selecting an individual account restores its currency and type if hidden;
  **Show all accounts** restores every account column and clears the account search;
  it keeps your Running balance preference.
  Expanded columns place **Running balance** at the far right. USD account groups
  use light blue shading and PHP groups light green. Readable account labels use
  **(US)** or **(PH)**; masked digits appear only when needed to distinguish accounts
  with the same name. Automatic payments show the specific card name, and the
  assigned accounts appear beneath transaction descriptions.
  Each transaction's menu includes **Move up** and **Move down** for rows dated
  the same day. The saved order is shared across devices, and running balances
  follow that sequence. Clear search and status filters before reordering;
  the starting balances row stays first and dates stay chronological.
  Imported transfer pairs appear before same-day withdrawals by default, so
  incoming funding is included before spending. A saved same-day order takes
  precedence. Transfers whose two sides post on different dates retain each
  side's actual date when reconstructing earlier balances.
  Open the draggable **Planner tools** button for **Add transaction** and **Filters**.
  Its floating panel has **Transactions**, **Columns**, and **Timeline** tabs,
  and stays available in full screen. A fixed footer shows the matching transaction
  count and a **Done** button. Switching tabs or closing the panel preserves your choices.
  Search by transaction name, category, merchant, or account. Under **Transactions →
  Accounts**, select multiple accounts to show activity involving any of them,
  including either side of a transfer. Transfers appear once even when both
  accounts are selected. Add **Unassigned accounts** to include activity without an
  account, or choose **All accounts** to clear the account restriction. The account
  search narrows the available choices without changing your selections. **Transactions** groups
  status, inclusive dates, category, currency, and repeating or one-time activity within the
  loaded timeline. Use the dates above the table (or **Timeline** in full screen)
  to load a different date range, or **Clear filters** to
  reset rows while keeping account column choices. Calculated balances stay intact.
  **Reserves & planning notes**
  below the table contains statement, reserve, conversion, and matching evidence.
  Each transaction's menu sits beside its description and includes recording,
  editing, and deletion where available. It stays on screen beside its button,
  including near table edges and in the zoomed full-screen view.
  The table scrolls within a fixed-height viewport and initially positions the
  highlighted latest row for today (or the nearest activity). **Jump to current**
  returns there without moving the page; refreshes preserve your browsing position.
  Expanded account columns use a horizontally scrollable grid on desktop and
  mobile, labeled by account name, currency, and balance owed for credit/loan accounts.
  On mobile, the table scrolls inside its own viewport to keep the horizontal
  balances readable. Portrait and landscape are supported.
  Future rows show projections. With a captured opening and complete history,
  linked checking and savings use that opening and dated activity for past days.
  A new bank balance alone cannot shift earlier balances. Corrections or late
  postings can still update history from their effective date. Other accounts
  use current values and later recorded activity. Same-day rows follow table order.
  Today's running balances include earlier planned movements even on subsequent
  recorded rows, so a planned savings transfer remains in later running balances.
  These combined balances are projections. The summary retains actual current
  account balances, and the affected account cells show their recorded balance
  in the tooltip. Past recorded history keeps its dated bank anchors.
  Remaining plans, including partially recorded transfers, carry into
  future projections once. Compact totals use the expanded account balances.
  Incomplete history stays unavailable. Text, status chips, and amount colors use
  stronger contrast, with labels as well as color to distinguish states.
  Manual accounts retain their known values at the new starting point. Assigned
  planner activity after the cutover updates the balance automatically through
  today. This includes
  existing entries, recurring occurrences, salary, bills, savings, and annual reserves.
  Future activity stays projected. Editing, deleting, or moving a planner entry corrects
  its generated account movements without duplicating them on refresh. Manual-only
  entries show their balance source instead of a separate recording choice.
  An existing manual transaction that uniquely matches a planner entry follows that
  entry too: edits update the same movement, and deleting it or moving it into the
  future removes its current balance effect. Unrelated transaction history is retained.
  Linked-account entries can be **Planned** or **Recorded · already happened**.
  Connected account balances come directly from the bank. Recorded planner entries
  awaiting a bank match do not adjust those reported balances; a unique posted match
  replaces the generated record once. Known recorded entries remain in the dated
  transaction history while awaiting that match. Use **Record payment** or **Record receipt**
  to enter the actual date and amount, including early or partial payments.
  Future rows offer **Record early**. Enter when the transaction actually happened;
  conversions also accept the actual amount received in the destination currency.
  Recording an occurrence keeps its original schedule identity and later recurring
  dates. Its linked bank withdrawal can replace matching **Other pending bank funds**,
  so the held funds and the original future occurrence do not deduct money twice.
  **Mark done** also records the scheduled account movements for an occurrence
  through today, including savings and annual reserve transfers. Linked movements
  show **Awaiting bank match** with their running balances until a unique bank
  transaction replaces each recorded movement. Reopening an unmatched occurrence
  removes its provisional movements; imported bank transactions remain intact.
  Conversion rows support **Amount received** in the destination currency. Use
  the row's **Edit** action to enter its actual exchanged amount; recurring rows
  keep this change on that occurrence. Leave the field blank to use the reference
  rate, or use **Edit recurring entry** to change the series default. Editing a
  completed conversion preserves its completion and updates its recorded manual
  movements while imported bank amounts remain authoritative.
  A linked bank may update its balance before sending deposit details. With
  complete history from the opening, the planner compares the bank balance with
  recorded activity. If the unexplained increase covers all outstanding deposits
  due today and carried pending credits on that account, **Bank feed catching up**
  flags today's salary and pending deposits. They stay out of projections to avoid
  counting them twice. This estimate can include unrelated deposits. It never
  creates transactions, marks a receipt as posted or changes future paydays.
  To confirm a received salary before it arrives in the feed, use
  **Record receipt** on that salary occurrence. This keeps
  the deposit on its actual date, restores earlier balances, and prevents the same
  salary being projected again. Editing the planned amount alone does not record
  its receipt; the bank transaction replaces the recorded receipt when it arrives.
  A uniquely matched pending bank charge stays on its original planner row with a
  **Pending** label and bank merchant details. It is excluded from recorded spending
  and posted balance history, while its outstanding amount is projected once.
  The **Pending** filter finds those rows. Bank settlement completes the same
  transaction; a removed authorization is marked for review instead of as paid.
  Matching bills use a one-cent rounding tolerance consistently: a $1.99 posted
  charge can complete a $2 bill without creating another $0.01 payment or adding
  that cent to a projected card payoff. The recorded charge keeps its actual amount.
  ChatGPT bills also recognize the bank merchant names **OpenAI** and **Open AI**
  when the account, currency, amount, and payment dates match.
  Posted bill charges up to three days outside the selected dates can still
  complete their matching occurrence. Those receipts remain matching evidence;
  their money is not counted again inside the viewing window.
  Early payments stay attached to the same bill when the viewing dates change,
  and appear once across the history and future sections of the planner.
  **Credit card payment / Live remaining card balance** follows new charges and earlier
  payments, while recorded payments keep their actual amounts. Statement balances and
  optional autopay timing remain configurable under **Bank accounts**. No action sends
  a bank payment. Removing a recorded custom row reverses generated manual transactions;
  imported bank records are retained.
  Issued card statements keep their reported due date, original scheduled payment
  date, and unpaid amount. An unrecorded payment whose schedule has passed remains
  in the active forecast; carrying it forward does not record a payment. The row
  distinguishes a missed schedule from an actual past-due statement and shows the
  statement total, confirmed payments, pending bank matches, and remaining amount.
  Future monthly card payments are explicitly estimated from known closing/due dates
  and scheduled purchases or refunds. Completed purchases awaiting a bank match also
  count toward the card's estimated payment, using their original purchase dates
  and that card's statement cycle and autopay settings. The reported bank balance
  stays unchanged; a pending or posted bank replacement counts the purchase once.
  This applies to linked USD/PHP cards, while manual cards use their updated balances.
  Partial bank responses preserve coherent
  last-known statement details as stale; a new cycle never inherits an old amount.
  A statement's projected debt reduction uses only its assigned funding. If a
  reserve covers part of a payment and no account funds the rest, the remaining
  debt stays owed. Later full-balance payments use that remaining amount.
  **Planner settings** contains income, allocation, reserve, and optional account
  assignments. A new workspace starts with no assumed salary. Salary and bill schedules
  still drive payday allocations and annual reserves. Repeating transactions and
  payment setup details are available below the table. Balances and transaction matches
  refresh on open, focus, and every five minutes while visible; **Refresh** checks now.
  Use **Full screen** above the table to fill the phone screen in portrait or
  landscape. **Filters** reveals search, status, and account column controls.
  **Exit full screen** returns to the planner with filters, columns, and table
  scroll position preserved. Browsers that support native fullscreen also hide
  browser controls; other browsers fill the available viewport.
  Full-screen tables start at **75%** zoom to show more at once. Use the
  **Zoom out** / **Zoom in** buttons, slider, or a two-finger pinch on the table
  to adjust between 25% and 200%; **Reset** restores 75%. Your zoom choice is
  remembered on this device. The toolbar stays at its regular size.
- **Transactions:** quickly record one-time income or expenses from any view.
  Amount and description come first; date, category, note, and account are optional
  details. Search and filter history, edit manual entries, and view bank imports.
  Connected banks sync when you open the workspace, return to it, and every five
  minutes while visible. **Refresh activity** checks connected banks before
  reloading history. Pending and posted transactions are imported when available;
  some banks supply posted transactions only. Plaid's bank feed can lag behind
  the bank's own app, so refreshing cannot import a charge the provider has not
  received yet. Pending charges stay out of posted spending totals and become
  one posted record when the bank settles them.
  Live planner bills can match a unique bank charge within three days of their
  due date when its account, currency, merchant, and payment direction agree.
  Bank amounts may differ from the bill estimate by up to 10%, capped at $5 USD
  or ₱300 PHP. For example, a $10.84 Railway charge can settle a $10 Railway bill;
  the planner uses the bank amount and shows both amounts. Ambiguous or larger
  differences remain separate for review. A pending bill match stays pending
  until the bank supplies its posted transaction. The saved bill estimate stays
  unchanged for future months.
  Custom purchases also match a unique posted bank charge within three days
  when its account, currency, direction, and merchant agree, using the same
  amount limits. The planner shows the actual posting date and bank amount
  with the original estimate, completes the existing entry, and counts the
  purchase once in card balances. Competing purchases remain separate for review.
- **Bank accounts:** connect US accounts through Plaid, view native balances,
  and sync transactions. Production and sandbox connections are clearly labeled.
  Accounts are grouped into Checking, Savings, Credit cards, and Others. Credit
  cards show their reported statement balance and next payment due date.
  Use **Update accounts** on an existing connection when adding another bank
  account. Account identities and masked account numbers keep confirmed copies
  from a re-link together while distinct savings accounts stay separate.
  **Find duplicate accounts** previews confirmed identity matches before merging;
  merged accounts retain their transaction history and planner assignments.
  Cross-connection copies are excluded from totals without deleting their source
  rows. Removing an account hides it from active tracking and future syncs;
  unlinking a connection revokes access and retains its historical transactions.
  Add a manual USD/PHP account for cash or a bank without a connected provider;
  its native starting balance and live planner activity are tracked in the app.
  Balances refresh on open, focus, and every five minutes while visible, including
  when the Accounts or Overview screen stays open overnight.
  Use **Edit account** on a manual account or card to change its name, type,
  or current native balance. Balance corrections adjust the starting balance and retain transaction history;
  card statement details and automatic payment settings stay separate.
  A card can report receipt before its funding bank reports the withdrawal.
  **Funding pending** shows that received payment and commits its outstanding
  withdrawal once in the Live planner. Both reported bank balances stay intact;
  the card is not credited again and annual savings are not withdrawn without
  a corresponding transfer. Matching the posted bank debit clears the pending
  commitment. Reported payment observations are retained across statement cycles
  so a delayed transaction feed cannot erase their historical effect.
  Linked checking and savings show **Available at bank** prominently, with their
  posted balance shown separately. The planner starts from posted balances and
  projects each pending withdrawal once. Pending conversion funding stays linked
  to its original occurrence and retains any recorded receiving amount. Bank
  authorizations replace their matching local commitments; unmatched holds appear
  separately. Any remaining held funds without transaction details are labeled
  **Other bank pending funds** until the bank supplies those details.
  If the bank updates its balances before its pending transaction feed catches
  up, the planner reconciles those pending deductions against the bank's known
  held funds. It retains the transaction details for review and counts the
  confirmed hold once, so stale authorizations cannot deduct the same money
  again. Historical balances are reconstructed from the captured starting
  balances and complete transaction history. When a unique set of pending
  withdrawals exactly reconciles that history to the bank balance, those
  withdrawals are included once in the dated history. **≈** marks estimated
  historical values until posted transaction dates arrive. Unrelated and
  unrecorded past rows carry their existing balances forward. Current bank
  balances and future projections stay separate; genuinely unknown or
  incomplete history remains unavailable.
  Statement reconciliation entries appear as read-only **Balance adjustments**.
  They correct tracked card debt without counting as income, spending, or a card
  payment. Purchases outside the issued statement remain part of current debt.
  Credit cards separate the current balance owed from the closed statement,
  due date, minimum payment, and automatic payment date. **Charges to this card**
  shows assigned bills with their next native charge amounts and dates; those
  purchase dates do not establish the card's payment due date.
  **Add statement / Edit statement** opens a compact editor with saved details
  prefilled. **Use current balance** fills only the amount, after an explicit
  choice; use it only when the tracked debt matches the statement. Saving a
  statement schedules its unpaid amount without changing the current debt.
  For a card without statement details, **Plan full payment** opens an editable
  payment with the card and available funding account selected. Choose its date;
  the amount follows the remaining card balance. Existing planned payments are
  shown separately with a shortcut back to the Live planner.
  Archiving an account keeps already recorded transactions, including both sides
  of a recorded transfer. Advancing a card to its next statement also retains
  the previous cycle's recorded payments.
  For older manual statements without a closing date, advancing the due date
  by at least 28 days is treated as a new cycle and preserves the prior payment.
  Smaller date corrections remain part of the current cycle.
- **Salary & settings:** monthly salary with instant USD/PHP conversion and
  the first payday used by forecasts.
  Choose the account receiving salary. Each bill can select a payment account;
  annual bills can also select a reserve savings account and funding source.
  Payday savings select a destination account and optional source (defaulting
  to the salary account in the same currency). Account cards show annual funds
  reserved, planned payday savings, and any reserve balance exceeding bank funds.
  Budget plans project native account balances and transfers alongside available
  funds. Selected live starting accounts use their latest percentage allocation;
  already-posted history is excluded from that account forecast. Manual transfers
  preserve total funds. Moving general savings into a spending account releases
  those funds into the available balance, and the reverse sets them aside.
  Transfers within the same pocket stay neutral. Cross-currency
  moves require an explicit conversion. Assignments and projections never move
  bank funds or change synced balances.

Finance number fields preserve partial editing text, validate values on save,
and accept unambiguous pasted USD/PHP amounts. Backdrop gestures do not dismiss
edit dialogs; explicit close/Escape remain available, and Enter in text fields
does not accidentally submit the form.
Phone layouts use compact navigation, summaries, and a table with expandable
account columns. Status labels distinguish recorded, planned, and past-due rows.
Refresh and planner settings are above the timeline; account comparisons and
supporting details are expandable. Edit dialogs follow the keyboard viewport and
restore the page's scroll position when closed.

Overview income/spending totals exclude pending and future-dated transactions,
bank transfers, and loan-payment categories. Planned salary, recurring bills,
and allocations are not counted as posted activity. Bank account balances stay
provider-reported; one-time entries assigned to a manually tracked account
update its balance in that account's native currency. Imported records remain
read-only so a sync cannot silently replace your edits. Avoid manually recording
transactions that your bank already imports.

Plaid requires `PLAID_CLIENT_ID`, `PLAID_SECRET`, and `PLAID_ENV`, plus
`FINANCE_TOKEN_SECRET` or the existing `AUTH_SECRET` for encrypted token storage.
For OAuth banks, register an HTTPS `PLAID_REDIRECT_URI` ending at `/finance`
in your Plaid dashboard. The app resumes bank redirects on the accounts view.
New and updated links request additional consent for Liabilities, then retrieve
statement data only for linked credit accounts. Enable the Liabilities product
for the Plaid application to receive this data; existing links may need **Update
accounts** to grant the additional consent. Unsupported banks and failed
Liabilities requests keep balance and transaction syncing available. Previously
reported statement details are retained and marked stale. The implementation
retries Link token creation without additional statement consent if the Plaid
credentials are not enabled for Liabilities, preserving existing bank linking.
It follows Plaid's [personal finance product initialization guidance](https://plaid.com/docs/link/initializing-products/)
and [Liabilities field definitions](https://plaid.com/docs/api/products/liabilities/).
Philippine bank authorization through Brankas requires a configured
`BRANKAS_LINK_URL`; this existing integration saves authorization only and does
not import balances or transactions. Its callback verifies a short-lived,
one-use state tied to the current browser.

The exchange rate comes from Frankfurter's daily USD/PHP reference feed,
cached for an hour with a manual refresh. It is not a bank's executable exchange
quote; provider failures show a clearly marked last-known rate or estimate.
Concurrent changes on another device are rejected instead of silently overwritten.

For a starting point, choose **Use workbook example** under **Salary & settings**.
It adds editable sample bills from the reference workbook; it does not record
payments or move money. Future projections recalculate when salary, bills, or
reference rates change. Assigned manual account activity through today updates
tracked balances; future activity stays projected.

For phone access, deploy this app to your existing HTTPS host with the same
MySQL, `AUTH_SECRET`, and OAuth settings. Open `/finance` on your phone and sign in with the
owner account. The **On your phone** control explains installation (Safari:
Share → Add to Home Screen; Android: browser menu → Install app). Saved changes
share the same database across devices. The home-screen **Quick transaction**
shortcut opens the entry form directly. The finance app requires a connection;
its service worker caches only public icons and shows a generic offline screen.

The installed web app supports portrait and landscape. Turn on Auto-rotate
(Android) or turn off Portrait Orientation Lock (iPhone), then turn your phone.
Older installations can retain the previous portrait-only app settings even
when the browser rotates. Close and reopen the app; if it remains locked,
remove the home-screen app and install it again from `/finance` in Safari or
Chrome. Sign in again to access your saved data in the same database.
The app also requests unrestricted rotation where the platform supports the
Screen Orientation API. Browsers control whether this request is allowed.

Run the finance calculation and validation checks with `npm run test:finance`.
`npm run build` also runs these checks before compiling, so a failed finance
regression prevents a new production build from being deployed.

### 5. Contact form (Resend)

```env
RESEND_API_KEY=re_your_api_key
RESEND_FROM=Portfolio Contact <onboarding@resend.dev>
CONTACT_TO=your_destination_email@example.com
```

Use a verified sender/domain for `RESEND_FROM` in production. Resend's
`onboarding@resend.dev` sender works for local testing without one.

### 6. AI portfolio chat assistant (Gemini + sign-in)

Sending a chat message needs both a Gemini key and a signed-in NextAuth
session (any provider — this gate is "any visitor," not the owner-only one
above, so there's no dev-bypass flag for it). Add a key:

```env
GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-3.5-flash
```

Then to actually sign in locally, the fastest path is a free GitHub OAuth
App (Settings → Developer settings → OAuth Apps → New, at
`https://github.com/settings/developers`) with:

- Homepage URL: `http://localhost:3000`
- Authorization callback URL: `http://localhost:3000/api/auth/callback/github`

```env
AUTH_GITHUB_ID=...
AUTH_GITHUB_SECRET=...
```

Google, LinkedIn, and Microsoft Entra ID work the same way (see
`.env.example`) — NextAuth only registers a provider once its own ID+secret
pair is set (`auth.js`).

### Production

On Railway, set `DATABASE_URL` as a reference variable to
`${{MySQL.MYSQL_URL}}`. The sidebar displays total and unique visit counts.
Visitor emails are stored only after a successful contact form submission and
can be read from the protected `/api/analytics/identified` endpoint using
`Authorization: Bearer ANALYTICS_ADMIN_TOKEN`.

Build and run the production server the same way Railway does:

```powershell
npm run build
npm start
```

## Customize quickly

1. Update your name, role, and copy in `app/data/portfolio.js` and `app/page.js`.
2. Edit arrays in `app/data/portfolio.js`:
   - `skillGroups`
   - `projects`
   - `timeline`
3. Adjust colors and spacing in `app/globals.css` under `:root`.

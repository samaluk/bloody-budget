# Bloody Budget

A headless Blood library and CLI for [Actual Budget](https://actualbudget.org/). Download a budget once, work against a local SQLite cache and sync incremental changes. Both interfaces support Actual’s end-to-end encryption, accounts, transactions, payees, categories, import rules and monthly allocations. They run without Node, external commands or a system SQLite library.

## Try it locally

Use [mise](https://mise.jdx.dev/) on Linux. From the repository root, run the native suite with Blood 0.0.28.

```sh
mise trust
mise install
mise run check
mise run build
.build/bloody-budget --help
```

To see a round trip through a real server, run the isolated rehearsal from the same checkout.

```sh
cd bench
mise trust
mise install
mise exec -- npm ci --ignore-scripts --no-audit --no-fund
mise exec -- npm run test:cli
mise exec -- npm run test:encrypted
mise exec -- npm run test:api
mise exec -- npm test
mise exec -- npm run test:recovery
```

Each run starts Actual 26.12.0 on a random loopback port with a generated password and a temporary budget. The harness checks SQLite integrity and compares the cached Merkle tree with `@actual-app/crdt`. It shuts down the server and removes its temporary data on exit.

CLI rehearsals ask Blood for a frozen development build each time. Blood can print `ok: built` when it reuses the executable. The CLI preparation line reports whether the binary changed and how long package verification and build preparation took. Benchmarks use a separate release binary.

`test:cli` previews an import, checks the saved purchase with a fresh official client and receives an edit in the next CLI process. It compares envelope and tracking budgets and typed queries with Actual, exercises edits and deletions, then drops a write receipt to verify recovery. The entire run downloads one ZIP.

`test:encrypted` repeats the CLI rehearsal with a budget encrypted by the official client. It checks outgoing nonces, wrong passwords, a damaged ZIP, an invalid message tag and a missing key ID during a retry.

`test:api` imports the same purchase through Blood and `@actual-app/api` and compares the result after applying rules from both clients. Fresh official clients verify the edits, split transactions, transfers, merges, deletions and reimports. Each new Blood process reuses the original download.

In `npm test`, the official client creates an account, uploads the snapshot and renames the account. Blood downloads one ZIP, reads the renamed account and sends seven changes for a single synthetic bank transaction. A fresh official client verifies the transaction and edits the notes. A new Blood process receives the edit without a second ZIP, skips the duplicate import and finishes with zero changes in either direction.

`test:recovery` withholds a successful write receipt, checks that the same timestamps survive a restart and delivers an older edit behind the saved cursor.

The test commands fetch package provenance before frozen Blood commands. The native suite uses a stub HTTP service and real SQLite files. Node is only needed inside `bench/`.

## Use the CLI

Run `.build/bloody-budget` from this checkout or put the binary on your path. Use a throwaway server on `127.0.0.1` and synthetic data while testing. The CLI needs the server URL and one password source. All commands except `login` also need the sync ID from Actual's settings.

| Flag | Environment variable | Purpose |
| --- | --- | --- |
| `--server` | `BLOODY_BUDGET_SERVER` | Actual server URL |
| `--sync-id` | `BLOODY_BUDGET_SYNC_ID` | Budget sync ID |
| `--data-dir` | `BLOODY_BUDGET_DATA_DIR` | Cache location, defaults to `$XDG_DATA_HOME/bloody-budget` or `$HOME/.local/share/bloody-budget` |
| `--password-file` | `BLOODY_BUDGET_PASSWORD_FILE` | Private regular file with one password line, mode 0600 |
| `--encryption-password-file` | `BLOODY_BUDGET_ENCRYPTION_PASSWORD_FILE` | Separate private file for an encrypted budget |

Flags override their corresponding environment variables. You can also supply `BLOODY_BUDGET_PASSWORD` alone. Combining it with a password file fails. The CLI rejects symlinks, multiply linked files and group or other access. It preserves spaces and strips one final LF or CRLF. There is no password argument. Each invocation authenticates in memory.

For an encrypted budget, also supply `BLOODY_BUDGET_ENCRYPTION_PASSWORD` or its private file. The same file and input restrictions apply. Leave both unset for a plaintext budget. The `login` command checks only the server password.

```sh
bb=.build/bloody-budget
"$bb" login
"$bb" download
"$bb" accounts --json
"$bb" transactions --account "$ACCOUNT" --start 2026-06-01 --end 2026-06-30
printf '%s\n' '[{"date":"2026-06-05","amount":-1234,"imported_id":"bank-1","payee_name":"CAFÉ ÑANDÚ"}]' |
  "$bb" import --account "$ACCOUNT" --dry-run
printf '%s\n' '{"cleared":true,"max_amount":-1}' | "$bb" query group --by month --file - --json
"$bb" budget months
"$bb" budget month --month "$MONTH"
```

Use the account ID from `accounts` for `ACCOUNT` and a month from `budget months` for `MONTH`. Each budget command opens the cache and syncs before it runs. Successful edits also sync afterward. If a write is saved locally and the exchange fails, run `sync` to resend the original changes. Repeating an `add` or `create` command can produce duplicates.

| Command | Subcommands |
| --- | --- |
| `accounts` | `create`, `update`, `balance`, `close`, `reopen`, `delete` |
| `transactions` | `add`, `update`, `delete` |
| `payees` | `create`, `update`, `merge`, `delete` |
| `categories` | `groups`, `create`, `update`, `delete` |
| `rules` | `create`, `update`, `delete` |
| `budget` | `months`, `month`, `set-amount`, `set-carryover`, `hold`, `reset-hold` |
| `query` | `totals`, `group` |

Use `--help` at any level. `import` and `transactions add` read a JSON array. Account, transaction and category updates take an ID and a JSON patch. Rule writes take a whole rule, including its ID for updates. These commands read stdin by default or a path supplied with `--file`. Queries take an optional JSON filter with `--file PATH` or `--file -` and return all matches by default.

`--json` writes one result to stdout. Errors go to stderr and include `saved_locally: true` when a committed change needs another sync. Exit codes are 0 for success, 1 for operational failures and 2 for usage or input errors.

## Use the library

Pin a reviewed commit in the consuming Blood project's `package.blood`. Replace `REV` with its full Git SHA. With Blood 0.0.28, the HTTP package declares the process capability transitively. The library never starts a process.

SQLite now seeds every connection, so callers of budget reads and writes need `std.sys.Random` alongside the filesystem and clock. `std.sys.Host` supplies all three. The example uses `tls.Disabled` for its loopback server. The CLI selects `tls.Unaudited` to retain experimental HTTPS support.

```blood
Package {
    name: "consumer"
    entry: "consumer.main"
    deps: [
        Dep { name: "actual", source: .Git { url: "https://github.com/samaluk/bloody-budget.git", rev: "REV", path: "actual" }, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio] }
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "sql", source: .Blood, caps: [.Clock] }
        Dep { name: "tls", source: .Blood, caps: [.Fs] }
    ]
    grants: [
        Grant { source: .Blood, via: ["http", "schedule"], caps: [.Clock] }
        Grant { source: .Blood, via: ["http", "tls.io"], caps: [.Fs, .Net] }
        Grant { source: .Blood, via: ["actual", "sql.sqlite"], caps: [.Clock, .Fs, .Random, .Stdio] }
        Grant { source: .Blood, via: ["actual", "sql.sqlite", "bsqlite"], caps: [.Clock, .Fs, .Random, .Stdio] }
    ]
}
```

Save the example as `main.blood`, run `blood pkg lock` in the consumer and commit its lockfile. The program takes the same `BLOODY_BUDGET_TRIAL` JSON as the rehearsal. Supply a disposable loopback port, generated password, sync ID in `group` and a private cache directory.

```blood
namespace consumer

@derive(std.Json)
struct Fixture { port: u16, password: str, group: str, directory: str, encryption_password: Option<str> = .None }

pub fn main() fails { actual.Error, sql.Error, std.sys.IoError, std.os.Errno, std.json.Bad } {
    provide {
        std.sys.Host, tls.Disabled, http.DnsLookup,
        http.ClientFetch(http.ClientFetchConfig { allow_http: true, allow_private_ips: true }),
    } {
        let .Some(input) = std.sys.Env.var("BLOODY_BUDGET_TRIAL") else { fail .InvalidConfiguration }
        let fixture = std.json.decode<Fixture>(input)?
        let session = actual.init(actual.Config {
            server_url: "http://127.0.0.1:${fixture.port}", password: fixture.password, data_dir: fixture.directory,
        })?
        defer session.shutdown()
        let budget = session.download_budget(fixture.group, fixture.encryption_password)?
        defer budget.shutdown()
        let accounts = budget.get_accounts()?
        if accounts.is_empty() { fail actual.Error.NotFound }
        let rows = [actual.ImportTransaction {
            date: "2026-06-05", amount: -1234, imported_id: .Some("bank-1"), payee_name: .Some("CAFÉ ÑANDÚ"),
        }]
        let result = budget.import_transactions(accounts[0].id, rows)?
        let _ = budget.sync()?
        std.sys.Stdio.write_out("${std.json.encode(result)}\n")?
    }
}
```

`download_budget` takes Actual's **sync ID**. It resolves the active file, installs the database atomically on first use and syncs before returning. Later calls with the same server, sync ID and directory reopen the cache. Use `let (budget, opened) = session.open_budget(sync_id)?` to inspect `opened.downloaded` and `opened.sync` for that exchange. The session keeps the authentication token in memory. File handles and database connections close within each operation.

`sync` reports the number of cells sent, newly received and HTTP rounds used. Writes keep their original hybrid logical timestamps until the server's Merkle tree agrees with the local log. If the trees differ, the client retries from the earliest differing time range. An interrupted write can be retried by reopening the budget. A conflicting timestamp or a changed remote file identity fails without silently replacing the cache.

### Encrypted budgets

Use `session.download_budget(sync_id, .Some(password))?` or pass the same second argument to `open_budget`. The library verifies the budget password locally on every open, including cached opens. The server receives the login credential and the public key ID. The budget password and derived key stay local. Use `defer budget.shutdown()` and `defer session.shutdown()` to wipe the in-memory cipher and session tokens.

Blood derives a 32-byte key with PBKDF2-HMAC-SHA512 using Actual’s salt text and 10,000 iterations. It authenticates the ZIP and each encrypted sync message with AES-256-GCM. Each outgoing message gets a fresh 12-byte nonce, including on retries. If an encrypted cache loses its key ID or the ID changes, the client refuses to send pending data.

**The SQLite cache is plaintext.** Use a private directory on a protected disk. Configure or rotate encryption in Actual. Older budgets without Actual’s key verification record are unsupported.

## Working with a budget

Use integer amounts in the budget's smallest currency unit and ISO dates (`YYYY-MM-DD`). Transaction ranges include both endpoints. The default balance cutoff and opening balance date use the UTC calendar day. Mutations commit locally with their sync messages in a single transaction. Call `budget.sync()` to exchange them with the server.

| Operation | Methods on `Budget` |
| --- | --- |
| Accounts | `get_accounts`, `create_account`, `update_account`, `close_account`, `reopen_account`, `delete_account`, `get_account_balance` |
| Transactions | `get_transactions`, `add_transactions`, `import_transactions`, `update_transaction`, `delete_transaction` |
| Transaction queries | `query_transactions`, `transaction_totals`, `group_transactions` |
| Payees | `get_payees`, `create_payee`, `update_payee`, `merge_payees`, `delete_payee` |
| Categories | `get_category_groups`, `get_categories`, `create_category`, `update_category`, `delete_category` |
| Rules | `get_rules`, `create_rule`, `update_rule`, `delete_rule` |
| Monthly budgets | `get_budget_months`, `get_budget_month`, `set_budget_amount`, `set_budget_carryover`, `hold_budget_for_next_month`, `reset_budget_hold` |

`add_transactions` adds rows without matching and preserves the supplied payee names. `import_transactions` runs rules, reserves exact bank IDs within the account, then matches by amount within seven days, preferring the same payee. Split children and starting balances are excluded from fuzzy matching. A reconciled match stays untouched. The result lists added, updated and protected IDs and counts ignored inputs. Split children have their own IDs.

Pass `actual.ImportOptions { dry_run: true }` as the third argument to preview changes without saving them. Preview IDs for new rows are temporary. Set `reimport_deleted` to `.Some(false)` to respect a bank ID's deletion or `.Some(true)` to allow it again. Omitting it uses the account preference, which defaults to allowing reimport. Set `payee_name_normalization` to `"original"` to preserve capitalization.

Patches distinguish omitted fields, `.Set(value)` and `.Clear`. For example, `budget.update_transaction(id, .{ notes: .Clear, cleared: .Set(true) })?` clears a note and marks the transaction cleared. Patch a split child by its own ID to retain its other fields. Replacing `subtransactions` creates new child IDs.

Rules use Actual's public field names. Imports apply pre, default and post rules in specificity order. The engine supports text, regex, tag, amount, calendar and recurring date comparisons, field assignments, simple template substitutions, note edits, schedule links, exclusions and fixed, percentage or remainder splits. Spreadsheet formulas, arbitrary Handlebars helpers and moving an import to a different account through a rule are unsupported. An unsupported action encountered during import fails the batch.

### Monthly budgets

Choose a `YYYY-MM` month from `budget.get_budget_months()?`. The calendar uses the current UTC month and expands with transaction history and future allocations. The cache recalculates the range on each call. Clearing a future allocation can shrink it immediately.

```blood
budget.set_budget_amount(month, category_id, 40000)?
budget.set_budget_carryover(month, category_id, true)?
let summary = budget.get_budget_month(month)?
let _ = budget.sync()?
```

In an envelope budget, positive balances roll forward automatically. A negative balance reduces next month's available funds unless you enable carryover for that expense category. The flag applies through the last planning month. A hold reserves at most the unallocated funds and returns `false` if none are available.

Tracking budgets use separate allocations and only roll balances forward when carryover is enabled. Summary fields specific to envelopes, such as `to_budget`, are optional. Monthly JSON uses Actual's field names, including `categoryGroups` and `totalBudgeted`.

### Typed transaction queries

```blood
let filter = actual.TransactionQuery {
    account: .Some(account_id.clone()), start: .Some("2026-06-01"), end: .Some("2026-06-30"),
    cleared: .Some(true), max_amount: .Some(-1),
}
let purchases = budget.query_transactions(filter, .{ order: .AmountAsc, limit: .Some(20) })?
let totals = budget.transaction_totals(filter)?
let categories = budget.group_transactions(.Category, filter)?
```

This is a typed subset of ActualQL for live transactions. Filters combine with AND and bind values as SQLite parameters. The default order is Actual's ledger order. Explicit date and amount sorts break ties by ID. Group by account, payee, category, month or date to get counts and sums in ascending key order. Totals use the whole filter, independent of row pagination.

| `splits` | Rows | Totals |
| --- | --- | --- |
| `.Inline` (default) | Individual parts replace their parent | Each part once |
| `.None` | Parents without their parts | Each parent once |
| `.Grouped` | Whole purchases with nested parts. A match on one part includes its siblings and marks unmatched rows. | Same as inline |
| `.All` | Parents and parts as separate rows | Includes both, so a split counts twice |

Arbitrary ActualQL expressions, joins and user-supplied SQL are outside this interface.

## Loopback benchmarks

Six paired runs on 2026-12-30 used an Intel Core i7-8700K, Debian 13 x86-64, Blood 0.0.26 in release mode, Node 24.24.0 and Actual 26.12.0. Each row shows the median elapsed time and the highest client RSS across six runs. The [raw samples](bench/results.json) include request counts. These measurements describe this host and workload.

| Operation | Blood ms | Actual API ms | Blood peak MiB | Actual API peak MiB |
| --- | ---: | ---: | ---: | ---: |
| Cold start and login | 69.2 | 359.5 | 5.9 | 150.0 |
| Initial download and sync | 182.7 | 727.5 | 12.2 | 159.0 |
| Import and sync 1,000 rows | 768.9 | 1,864.2 | 21.8 | 249.8 |
| Cached sync, one remote edit | 112.3 | 583.7 | 14.6 | 158.3 |
| Cached sync, no changes | 89.2 | 411.3 | 13.8 | 160.2 |
| Import and sync 10,000 more | 6,386.9 | 18,762.7 | 71.8 | 1,109.9 |

For 1,000 rows, Bloody Budget processed **1,301 rows/s** and the official client processed **536 rows/s**. For the next 10,000 rows, the rates were **1,566 rows/s** and **533 rows/s** respectively.

The stripped CLI was **8.6 MiB**. The official client and its installed dependencies used **182.2 MiB**, or **303.3 MiB** including the Node executable. These are file sizes, excluding the server, build tools, caches and system libraries.

### Reproduce the run

From the repository root on Linux with mise installed, run

```sh
mise trust
mise install
cd bench
mise trust
mise install
mise exec -- npm ci --ignore-scripts --no-audit --no-fund
mkdir -p ../.build
mise exec -- npm run --silent benchmark -- --runs 6 --json > ../.build/benchmark.json
```

Omit `--json` and the redirection for a table, or use `mise exec -- npm run benchmark -- --smoke` for a short correctness check. The harness fetches Blood dependencies and builds the release binary before timing begins.

Each client gets a fresh unencrypted loopback server, an empty cache and the same synthetic inputs. The starting client alternates each round. Each timed operation starts a new process, logs in and shuts down. Cold start means a fresh process with no local budget. The harness leaves the operating system’s file cache alone. GNU Time 1.10 records the client’s peak RSS. Wall time includes the GNU Time wrapper, file input, JSON output and network exchanges. Server setup and verification run outside the timer.

Both clients download a one-account snapshot and sync an account rename. After the first import, a fresh official client verifies every row and edits one note. The timed clients receive that edit, sync again while idle and import another 10,000 rows. The harness checks that each client downloads exactly one ZIP and that all 11,000 bank IDs, dates, amounts, imported payee names and cleared flags survive an independent official read-back.

The Node adapter uses `api.init`, `api.downloadBudget` for first and cached opens, `api.importTransactions`, `api.sync` after imports and `api.shutdown`. It yields to Node’s event loop once after each import so pending socket closures can be processed before sync. The measured interval includes this step.

## Scope

Use synthetic loopback data while the project is experimental. The tests cover the schema produced by Actual 26.12.0. The library adds its own cache tables and does not migrate arbitrary historical Actual schemas. Blood's TLS implementation is experimental and unaudited.

This library does not manage bank connections.

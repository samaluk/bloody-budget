# Bloody Budget

A headless Blood library for syncing [Actual Budget](https://actualbudget.org/) data. The first release in development supports password login, downloading an unencrypted budget, reading accounts and exchanging incremental changes. The library uses Blood's HTTP, ZIP, protobuf and SQLite packages. It runs without Node, external commands or a system SQLite library.

## Try it locally

Use [mise](https://mise.jdx.dev/) on Linux. From the repository root, run the native suite with Blood 0.0.26.

```sh
mise trust
mise install
mise run check
```

To see a round trip through a real server, run the isolated rehearsal from the same checkout.

```sh
cd bench
mise trust
mise install
mise exec -- npm ci --ignore-scripts --no-audit --no-fund
mise exec -- npm test
mise exec -- npm run test:recovery
```

The rehearsal starts Actual 26.12.0 on a random loopback port and generates a password and a temporary budget. The official client creates an account, uploads the snapshot and renames the account. Blood downloads one ZIP, reads the renamed account and sends seven changes for a single synthetic bank transaction. A fresh official client verifies the transaction and edits the notes. A new Blood process receives the edit without a second ZIP, skips the duplicate import and finishes with zero changes in either direction.

The recovery run withholds a successful write receipt, checks that the same timestamps survive a restart and delivers an older edit behind the saved cursor. The harness checks SQLite integrity and compares the cached Merkle tree with `@actual-app/crdt`. It shuts down the server and removes its temporary data on exit.

Both entry points fetch package provenance before frozen Blood commands. The native suite uses a stub HTTP service and real SQLite files. Node is only needed inside `bench/`.

## Use the library

Pin a reviewed commit in the consuming Blood project's `package.blood`. Replace `REV` with its full Git SHA. With Blood 0.0.26, the HTTP package declares the process capability transitively. The library never starts a process.

```blood
Package {
    name: "consumer"
    entry: "consumer.main"
    deps: [
        Dep { name: "actual", source: .Git { url: "https://github.com/samaluk/bloody-budget.git", rev: "REV", path: "actual" }, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio] }
        Dep { name: "http", source: .Blood, caps: [.Clock, .Fs, .Net, .Process, .Random, .Scheduler] }
        Dep { name: "sql", source: .Blood, caps: [.Clock] }
    ]
    grants: [
        Grant { via: ["http", "schedule"], caps: [.Clock] }
        Grant { via: ["http", "tls"], caps: [.Fs] }
        Grant { via: ["http", "tls.io"], caps: [.Fs, .Net] }
        Grant { via: ["actual", "sql.sqlite"], caps: [.Clock, .Fs, .Stdio] }
        Grant { via: ["actual", "sql.sqlite", "bsqlite"], caps: [.Clock, .Fs, .Stdio] }
    ]
}
```

Save the example as `main.blood`, run `blood pkg lock` in the consumer and commit its lockfile. The program takes the same `BLOODY_BUDGET_TRIAL` JSON as the rehearsal. Supply a disposable loopback port, generated password, sync ID in `group` and a private cache directory.

```blood
namespace consumer

@derive(std.Json)
struct Fixture { port: u16, password: str, group: str, directory: str }

pub fn main() fails { actual.Error, sql.Error, std.sys.IoError, std.os.Errno, std.json.Bad } {
    provide {
        std.sys.Host, http.DnsLookup,
        http.ClientFetch(http.ClientFetchConfig { allow_http: true, allow_private_ips: true }),
    } {
        let .Some(input) = std.sys.Env.var("BLOODY_BUDGET_TRIAL") else { fail .InvalidConfiguration }
        let fixture = std.json.decode<Fixture>(input)?
        let session = actual.init(actual.Config {
            server_url: "http://127.0.0.1:${fixture.port}", password: fixture.password, data_dir: fixture.directory,
        })?
        let budget = session.download_budget(fixture.group)?
        let _ = budget.sync()?
        let accounts = budget.get_accounts()?
        std.sys.Stdio.write_out("${std.json.encode(accounts)}\n")?
    }
}
```

`download_budget` takes Actual's **sync ID**. It resolves the active file, installs the database atomically on first use and syncs before returning. Later calls with the same server, sync ID and directory reopen the cache. The session keeps the authentication token in memory. File handles and database connections close within each operation.

`sync` reports the number of cells sent, newly received and HTTP rounds used. Writes keep their original hybrid logical timestamps until the server's Merkle tree agrees with the local log. If the trees differ, the client retries from the earliest differing time range. An interrupted write can be retried by reopening the budget. A conflicting timestamp or a changed remote file identity fails without silently replacing the cache.

## Scope

Use synthetic loopback data while the project is experimental. The cache holds plaintext financial data. The tests cover the schema produced by Actual 26.12.0. The library adds its own cache tables and does not migrate arbitrary historical Actual schemas. Encrypted budgets are rejected. Blood's TLS implementation is experimental and unaudited.

The exact-ID import in the rehearsal is a test fixture. General transaction import, matching, rules, other account and budget operations, the CLI and performance benchmarks are still ahead.

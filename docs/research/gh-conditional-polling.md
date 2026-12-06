# Can gh make conditional requests that skip the rate limit?

Research for ticket #1167 (P11 on map #1157). It answers whether Quay's
existing `gh` integration can poll the selected project's GitHub views
cheaply, and records what a direct HTTP client would need instead. It does
not choose between `gh` and direct HTTP; ticket #1168 makes that choice.

Checked on 2026-12-06 with gh 2.106.1 on Windows 11 (AMD Ryzen 9 5950X),
against this public repository (Quay 2 on GitHub) and origin/master
`597c7c1f`.

## Answer in brief

- **Yes, `gh api` can make conditional requests.** Pass the saved ETag with
  `-H "If-None-Match: <etag>"`. GitHub answers `304 Not Modified` with an
  empty body. `gh` exits with code 1 and prints `gh: HTTP 304` on stderr, the
  same exit code as a real failure, so the caller must read the status line
  that `--include` prints.
- **An authorized 304 does not use the primary rate limit.** GitHub's
  documentation says so, and a measurement confirmed it: two 304s left the
  `core` count unchanged, and one 200 spent one request.
- **This helps only REST reads. Quay's list views read GraphQL.** Conditional
  requests do not exist for GraphQL `POST`s. Today's issue and pull request
  lists go through `gh api graphql`, so they would gain nothing until a REST
  change probe runs first.
- **`gh api --cache` is a local TTL cache, not revalidation.** It replays the
  saved response without contacting GitHub until the TTL ends, which hides
  changes. It is wrong for polling.
- **A `gh` call costs about 60 ms of process start-up.** One `gh api` round
  trip took about 275 ms in total, and a conditional 304 took about 420 ms.
  At one or two calls every 15 s, process start-up is under 1% of wall
  time, and the whole wait is under 6%, spent on a background thread.
- **Backoff:** obey `retry-after` first. If the response has
  `x-ratelimit-remaining: 0`, wait until `x-ratelimit-reset`. Otherwise wait
  at least one minute, and back off exponentially on repeated secondary-limit
  errors.

## 1. Conditional requests through `gh api`

### What GitHub promises

GitHub's
[REST best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)
page says that most endpoints return an `etag` header and many return
`last-modified`. A client sends the saved value back in `if-none-match` (or
`if-modified-since`), and "If the data has not changed, you will receive a
`304 Not Modified` response". It also says: "Making a conditional request
does not count against your primary rate limit if a `304` response is
returned and the request was made while correctly authorized with an
`Authorization` header." `gh` always sends that header for an authenticated
host.

The
[rate limits page](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
is silent about 304s, and the free 304 applies to the **primary** limit only.
Every request, 304 or not, still counts toward the secondary limits
described in section 3.

### What `gh` does with the header and the 304

The `gh api` manual (`gh api --help`) documents
`-H, --header key:value` ("Add a HTTP request header") and
`-i, --include` ("Include HTTP response status line and headers in the
output"). In the `gh` source (`cli/cli` `pkg/cmd/api/api.go`,
`processResponse`), any status above 299 becomes the error `HTTP <code>` and
the command fails with `cmdutil.SilentError`. `gh help exit-codes` lists 0
for success, 1 for any failure, 2 for cancel, and 4 for "requires
authentication".

### Measured

The first call was `gh api -i "repos/{owner}/{repo}/issues?per_page=1&state=open"`.

- It returned `HTTP/2.0 200 OK` with `Etag: W/"8301…e861"`,
  `Cache-Control: private, max-age=60, s-maxage=60`, and
  `Vary: Accept, Authorization, Cookie, …`. It had no `Last-Modified` header,
  so list endpoints need the ETag.

The second call was the same request with `-H "If-None-Match: <that etag>"`,
sent three times.

- Each returned `HTTP/2.0 304 Not Modified` with an empty body, exit code 1,
  and stderr `gh: HTTP 304`.
- The weak `W/"…"` ETag from the 200 matched. The 304 echoed the strong form.
- The `x-ratelimit-*` headers are present on the 304.

The third check measured the quota around the calls with
`gh api rate_limit --jq '.resources.core'`, which is itself free (see
section 3). Other agents were using the same account at the time, so the
check also read the counter three times in a row with no calls in between as
a control.

| Step | `core` used | `core` remaining |
| --- | --- | --- |
| Control, three reads in a row | 297, 297, 297 | 4703, 4703, 4703 |
| After a conditional 304 | 297 | 4703 |
| After a second conditional 304 | 297 | 4703 |
| After an unconditional 200 | 298 | 4702 |

The `x-ratelimit-remaining` header on a 304 reports the account's current
count, which other clients also move. Read the quota from the headers, not
from a count of your own calls.

### Consequences for a `gh`-based poller

- **Exit code 1 means two things.** A 304 and a real failure both exit 1.
  Call with `--include` and parse the first stdout line
  (`HTTP/2.0 304 Not Modified`) before treating exit 1 as an error.
  Today's `gh_api` in `src-tauri/src/slices/github/gh.rs` turns every
  non-success into an error string through `api_error`. A conditional call
  needs its own result type that keeps the status and the headers.
- **Send the same `Accept` header every time.** The response carries
  `Vary: Accept, Authorization`, so the ETag belongs to that exact request.
- **Store the ETag per URL.** This includes query parameters and page.

### Why this does not reach Quay's list views today

GitHub's
[GraphQL rate limit page](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)
says nothing about ETags or 304s. GraphQL requests are `POST`s with a body,
and conditional `GET` semantics do not apply to them.

In Quay on origin/master, the issue and pull request lists go through
GraphQL. `list_github_issues` and `list_github_prs` call `run_page_query`,
and `fetch_issue_relations` calls `gh api graphql`; all are in
`src-tauri/src/slices/github/commands.rs`. So do `count_open_github_prs`, the
issue status and choices reads (`src-tauri/src/slices/github/issue.rs`), PR
readiness (`pull_request.rs`) and the PR detail reads
(`pull_request_detail.rs`).

GraphQL uses a separate budget: 5,000 points per hour per user, at least 1
point per query, reported as `x-ratelimit-resource: graphql`. A poller gets
the free-304 benefit only if it first asks a REST endpoint whether anything
changed, then runs the GraphQL query only when the answer is "yes". An
example is `repos/{owner}/{repo}/issues?state=all&sort=updated&per_page=1`
with `If-None-Match`; GitHub's issues endpoint also returns pull requests.
Whether that probe covers everything each view shows (checks, reviews,
blockers) is a design question for the tick-contents decision on the map,
not settled here.

## 2. What `gh api --cache` does

The manual says only `--cache duration  Cache the response, e.g. "3600s",
"60m", "1h"`. The source fills in the rest.

- `cli/cli` `pkg/cmd/api/api.go` (`apiRun`) passes `CacheTTL` and
  `EnableCache: opts.CacheTTL > 0` to the HTTP client.
- `cli/go-gh` `pkg/api/cache.go` sets the rules:
  - `isCacheableRequest`: it caches `GET` and `HEAD`, and `POST` only to
    `/graphql`.
  - `isCacheableResponse`: it caches any status below 500 except 403. That
    includes 404 and 429, and would include a 304.
  - `cacheKey`: the key is a SHA-256 of the method, the full URL, `Accept`,
    `Authorization` and the body. It does **not** include `If-None-Match`.
  - `fileStorage.read`: it serves an entry while its age is within the TTL.
    It never revalidates with ETag or `If-None-Match`.

Measured: two `gh api -i --cache 120s` calls in a row returned the identical
`X-Github-Request-Id` and `Date`. The second never reached GitHub and spent
no quota.

So `--cache` hides changes for the whole TTL. It can replay a cached 429 or
404 as if it were new. Because the key ignores `If-None-Match`, combining it
with a conditional header can return a stale 200 or 304 for a different
ETag. A poller must not use `--cache`.

## 3. Rate-limit signals that should drive backoff

All of the following come from the
[rate limits page](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)
and the
[best practices page](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api).

### Primary limits

- A user token gets 5,000 REST requests per hour (the `core` resource) and,
  separately, 5,000 GraphQL points per hour.
- Each response carries these headers:
  - `x-ratelimit-limit`
  - `x-ratelimit-remaining`
  - `x-ratelimit-used`
  - `x-ratelimit-reset`, in UTC epoch seconds
  - `x-ratelimit-resource`, such as `core` or `graphql`

### Secondary limits

- At most 100 concurrent requests, shared by REST and GraphQL.
- At most 900 points per minute for REST. `GET`, `HEAD` and `OPTIONS` cost 1
  point; `POST`, `PATCH`, `PUT` and `DELETE` cost 5. Some endpoints cost
  amounts GitHub does not publish.
- At most 2,000 points per minute for GraphQL. A query costs 1 point and a
  mutation costs 5.
- At most 90 s of CPU time per 60 s of real time.
- At most 80 content-creating requests per minute.

### When a limit is hit

- The response is 403 or 429.
- A primary limit sets `x-ratelimit-remaining: 0`.
- A secondary limit carries an error message naming the secondary rate
  limit, and may carry `retry-after`.

### GitHub's prescribed handling

GitHub prescribes these steps, in this order:

1. If `retry-after` is present, do not retry until that many seconds have
   passed.
2. Else, if `x-ratelimit-remaining` is `0`, do not retry until
   `x-ratelimit-reset`.
3. Else, wait at least one minute.
4. If secondary-limit errors repeat, wait exponentially longer each time,
   and give up after a set number of retries.

GitHub warns that "Continuing to make requests while you are rate limited
may result in the banning of your integration."

### Pacing rules from the same pages

- Make requests serially, not concurrently.
- When a response carries `x-poll-interval`, wait at least that many seconds
  between polls.
- Webhooks are preferred to polling. The map defers `gh webhook forward`, so
  this only explains why polling must stay cheap.
- `GET /rate_limit` "does not count against your primary rate limit, but it
  can count against your secondary rate limit". It is a cheap status check
  but not free.

### For a `gh`-based poller

`gh` exposes all these signals only through `--include`. On exit 1 it prints
the status line and headers on stdout and the error message on stderr, and
the backoff decision needs both. A 403 with a non-zero
`x-ratelimit-remaining` and no rate-limit message is a permission error, not
a rate limit, and should not trigger backoff.

## 4. Cost of a `gh` process on Windows

All timings used PowerShell `Measure-Command`, five runs each except where
noted, with `C:\Program Files\GitHub CLI\gh.exe`.

| Command | Runs (ms) | Median |
| --- | --- | --- |
| `gh --version` (process start, no network) | 70, 57, 57, 60, 58 | 58 ms |
| `gh api rate_limit --jq .rate.remaining` | 300, 248, 271, 274, 278 | 274 ms |
| Conditional issues read (304), three runs | 444, 391, 429 | 429 ms |

The conditional read was
`gh api -H "If-None-Match: …" "repos/{owner}/{repo}/issues?per_page=1&state=open"`.

Process start-up is about 60 ms. The split of the rest was not measured. It
covers reading the token from the Windows keyring (`gh auth status` reports
`(keyring)`), a fresh TLS connection (a new process cannot reuse one), and
GitHub's response time.

The map polls every 15 s while Quay is in front and every 60 s in the
background. At one or two calls per 15 s tick, process start-up costs
0.06–0.12 s per tick (under 1% of wall time). The whole wait, network
included, is up to about 0.9 s per tick (under 6%). A direct client would
still pay the network part, less the TLS handshake. The calls run off the
async runtime through `blocking`, so the UI thread does not wait. Every `gh`
call in the github slice already runs under a kill timeout through
`output_within` (`src-tauri/src/slices/github/commands.rs`), most of them
`GH_TIMEOUT` (20 s). A 15 s tick with a 20 s timeout can overlap the next
tick, so the poller must skip a tick while a call is still running.

## 5. A direct HTTP client that reuses `gh`'s token

This section records what direct HTTP would need, for comparison. It is not
a recommendation.

### What exists today

- `src-tauri/Cargo.toml` lists no `reqwest` or `ureq`. It does list
  `hyper` and `hyper-util` with the client and http1 features but no TLS,
  and the opencode watchers use them for local plain-HTTP calls.
- `src-tauri/Cargo.lock` already carries `reqwest` 0.13.5 through
  `tauri-plugin-updater`, with `hyper-rustls` and `rustls`. It also carries
  `reqwest` 0.12.28 through the vendored `aiws-sdk`, with the `blocking` and
  `rustls-tls` features. A direct dependency on `reqwest` with
  `rustls` would add little to the build.

### Getting the token without a new credential store

- `gh auth token` prints the token for the active account on the default
  host, or for `--hostname`. It refreshes a near-expiry token unless given
  `--no-refresh`.
- `gh help environment` says `GH_TOKEN`, then `GITHUB_TOKEN`, take precedence
  over stored credentials for `github.com`. `gh auth token` returns the same
  token that `gh api` would use.
- Rules for reusing it:
  - Run `gh auth token` as a child process, capture stdout into memory, and
    keep it in memory only. Never write it to disk, settings or the Quay
    data folder, and never send it to the webview.
  - Re-read it on a 401, at most once per failure, so a `gh auth login` or
    refresh takes effect without restarting Quay.
  - Do not read gh's keyring entry directly. That couples Quay to gh's
    internal storage format, and it is a second reader of the credential,
    not a reuse of gh.

### Security rules the client would have to meet

These come from map #1157's constraints and the security checklist.

- **Fixed host.** Build every URL from the constant
  `https://api.github.com` and a path built from parsed owner and name.
  `repo_slug` in `gh.rs` already restricts these to
  `[A-Za-z0-9._-]` and refuses `.` and `..`. Never take a URL from a
  response body or a `Link` header without checking that its scheme and host
  are the same constant. Accept HTTPS only (`https_only(true)` in
  `reqwest`).
- **Redirects off.** Use `redirect::Policy::none()`, so the
  `Authorization` header can never follow a redirect to another host.
  GitHub's best-practices page says clients should follow redirects; a 301
  happens when a repository is renamed or transferred. With redirects off,
  treat a 3xx as a visible error ("repository moved"). Do not follow it
  silently.
- **Timeout.** Set a connect timeout and a total request timeout no longer
  than today's `GH_TIMEOUT` of 20 s, and skip overlapping ticks.
- **No token in logs.**
  - Hold the token in a newtype whose `Debug` and `Display` print a
    placeholder.
  - Set the header with `HeaderValue::set_sensitive(true)`.
  - Never log request headers.
  - Never put the token or a full request into the error strings that reach
    the UI or the error log.
  - Today `api_error` surfaces `stderr` text; a direct client must build its
    errors from status and the GitHub `message` only.
- **No new credential store.** The only source of the token is `gh` (or
  `GH_TOKEN` and `GITHUB_TOKEN` as `gh` reads them).

### What direct HTTP gains for conditional requests

A 304 is an ordinary status rather than exit 1, the headers come back as
typed values, connections are kept alive across ticks (no per-call TLS
handshake), and no process starts. It does not change the GraphQL point
above: conditional requests still help only REST reads.

## Sources

- GitHub Docs,
  [Best practices for using the REST API](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api):
  conditional requests, the free 304, serial requests, rate-limit handling,
  redirects, polling.
- GitHub Docs,
  [Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api):
  primary and secondary limits, headers, point costs, `retry-after`,
  `/rate_limit`.
- GitHub Docs,
  [Rate limits and query limits for the GraphQL API](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api):
  the point budget and the `graphql` resource.
- gh 2.106.1 manual, run locally: `gh api --help`, `gh help exit-codes`,
  `gh help environment`, `gh auth token --help`.
- gh source:
  [`cli/cli` `pkg/cmd/api/api.go`](https://github.com/cli/cli/blob/trunk/pkg/cmd/api/api.go)
  (`apiRun`, `processResponse`) and
  [`cli/go-gh` `pkg/api/cache.go`](https://github.com/cli/go-gh/blob/trunk/pkg/api/cache.go)
  (`isCacheableRequest`, `isCacheableResponse`, `cacheKey`,
  `fileStorage.read`).
- Quay origin/master `597c7c1f`:
  - `src-tauri/src/slices/github/gh.rs` (`GH_TIMEOUT`, `run_gh`, `gh_api`,
    `api_error`, `repo_slug`, `blocking`)
  - `src-tauri/src/slices/github/commands.rs` (`create_gh_command`,
    `output_within`, `run_page_query`, `fetch_issue_relations`,
    `count_open_github_prs`)
  - `src-tauri/Cargo.toml`
  - `src-tauri/Cargo.lock`
- Measurements in sections 1, 2 and 4, made on 2026-12-06 with read-only
  calls against this public repository.

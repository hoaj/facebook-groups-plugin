---
name: facebook-groups
description: Use when the user or a job wants the newest posts of a public Facebook group (a housing group, a buy-and-sell group), given its link or name. Reads the group signed out in Chrome: the posts a visitor sees before Facebook's sign-in wall, then the feed's next pages past it (30 posts a reading by default, up to 100, or back to --since), and returns each post in the Apify facebook-groups-scraper item's shape: id, link, time, text, author, photos, the shared post, link and counts. Read only.
---
<!-- version: 0.2.0 -->

# facebook-groups

- `bin/facebook-groups` (`bin/facebook-groups.exe` on Windows) in this skill's folder is a CLI for https://www.facebook.com; below, `facebook-groups` means that path. Every command prints exactly one JSON document on stdout; progress goes to stderr.
- Write commands (marked in the table) print a dry run without `--confirm`. Show the user the dry run and get an explicit yes before rerunning with `--confirm`.
- A Task that spans several logins or sites is never one command: chain commands from each CLI skill.
- Session, network and input failures are handled here. Only Drift, bugs (a bot block that keeps happening is one), and missing Tasks go to the `facebook-groups-feedback` skill.

## Commands

<!-- commands:start -->
| Command | Flags | Does |
|---|---|---|
| `facebook-groups post list` | `--group <group>` the group: its link (https://www.facebook.com/groups/kollektiverikobenhavn), its name in the address, or its number<br>`[--since <since>]` only posts written after this time, ISO 8601 (2026-12-06T10:00:00Z); the reading stops paging once it reaches it<br>`[--limit <n>]` at most this many posts (default 30); each 3–7 past the first dozen cost one more call | The newest posts of a public Facebook group, read signed out, newest first (up to --limit, default 30: the 9–13 Facebook shows before its sign-in wall, then the feed's own next pages past it, until --since), in the Apify facebook-groups-scraper item's shape: legacyId, url, time, text, author, photos, the shared post, link and counts; reachedSince says whether the reading went back to --since |
<!-- commands:end -->

Built-ins: `help` (commands, flags, exit codes as JSON; `<command> --help` prints one command's flags), `check [--op <name>] [--writes]`, `doctor`, `version`, and `login` when the site needs one. Global flags: `--account <id>`, `--confirm`.

Run the command the user's question needs. There is no setup step; recover only on failure.

## When it fails

A failure is `{"error": {"kind", "message", "next", ...}}` with a fixed exit code. Do what `next` says:

| Exit / case | kind | Do |
|---|---|---|
| `bin/facebook-groups` missing | | Run `bash <this skill's folder>/install.sh` once (Git Bash on Windows), then retry |
| 1 | bug | Tell the user and offer to file it with `facebook-groups-feedback`, passing the envelope. File only on a yes |
| 2 | input | Fix the flags (see `facebook-groups help`) |
| 2, error lists accounts | input | Ask the user which account, then pass `--account <id>` on this and later calls |
| 3 | drift | Stop. Offer to file it with `facebook-groups-feedback`, passing the envelope. File only on a yes |
| 4 | session | Run `facebook-groups login`; the user signs in in the Chrome window; rerun the command (only skills with `login` exit 4) |
| 5 | network | Tell the user the site isn't responding, and stop |
| 5, error has `blocked` | network | Tell the user the site refused the request as automated traffic, and stop; do not retry to find out. Ask the user whether it happens every time; if so, offer a bug report with `facebook-groups-feedback` (the site blocks the CLI). File only on a yes |
| 5, `blocked` is `sign-in-wall` | network | Tell the user the site showed its sign-in page instead, as it does to busy signed-out visitors, and stop; do not retry now or work around it. Try again in a few hours; offer a bug report only if it still happens after a day |
| The CLI can't do what the user asked | | Offer a feature request with `facebook-groups-feedback` |
| The user asks whether it works, or a failure looks odd | | Run `facebook-groups check` and report what it prints |

On Drift the site has changed away from what the CLI understands. Stop the task there. Answer only from what the CLI returns: never work around Drift with `curl`, raw API calls or the browser, because that answer would rest on a response nobody has checked.

## When NOT to use

- Signing in, private or closed groups, a user's own feed, comments, or more than 100 posts a reading: the skill reads signed out, the posts before Facebook's sign-in wall and then the next pages the feed's own pagination query answers past it, never with an account.
- Finding groups or searching Facebook: the user names the group.
- Reading one group more often than about once an hour, or many groups from one address: Facebook then shows the sign-in wall to every reading for hours. Spread the readings, or give the CLI several addresses through `SITE_CLI_PROXY`.
- Anything the Commands table does not list: offer a feature request instead of improvising, except what the lines at the end of this list name, which the user always does on the site.
<!-- never:start -->
- Posting, reacting, commenting, joining a group or changing anything on Facebook: the skill only reads public groups signed out. The CLI never sends `PUT /*`; the user does it on the site.
- Posting, reacting, commenting, joining a group or changing anything on Facebook: the skill only reads public groups signed out. The CLI never sends `PATCH /*`; the user does it on the site.
- Posting, reacting, commenting, joining a group or changing anything on Facebook: the skill only reads public groups signed out. The CLI never sends `DELETE /*`; the user does it on the site.
- Posting, reacting, commenting, joining a group or changing anything on Facebook: the skill only reads public groups signed out. The CLI never sends `POST /ajax/*`; the user does it on the site.
<!-- never:end -->

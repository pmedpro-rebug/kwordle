# Kwordle

An invite-only daily five-letter word game with a leaderboard. It needs only Node.js 18 or newer: no packages to install and no database to set up.

## Run it

```bash
npm start
```

The first time it starts, the console prints a **one-time admin setup link**. Open it to create the admin account. Only one person can use that link. If you lose it, restart the server and it prints the link again; it keeps doing this until an admin account exists.

## Settings (environment variables)

| Variable    | Default                  | Purpose |
|-------------|--------------------------|---------|
| `PORT`      | `3000`                   | Port to listen on |
| `BASE_URL`  | `http://localhost:PORT`  | Your public address, used to build invite links. **Set this when hosting**, e.g. `https://kwordle.example.com` |
| `PUZZLE_TZ` | `UTC`                    | Time zone in which the daily puzzle changes at midnight, e.g. `Asia/Dhaka` |
| `DATA_DIR`  | `./data`                 | Where `db.json` (accounts, invites, scores) is stored. Back up this folder. |
| `TRUST_PROXY` | unset                  | Set to `1` if running behind a reverse proxy, so login rate-limiting sees real visitor IPs |

When hosting, serve the app over HTTPS. If `BASE_URL` starts with `https://`, login cookies are marked secure.

## How it works

- **Accounts:** an invite link leads to a sign-up form asking only for a moniker, a one-word hint and the hint's answer. People log in by typing their hint and its answer. Each hint can be used by only one person. Answers are stored as salted scrypt hashes and are not case-sensitive.
- **Invites:** members request a link from the **Invite** page. The admin approves or declines requests on the **Admin** page, and an approved link appears on the requester's Invite page. The admin can also generate a link directly, revoke an unused link, or remove a member. Each link works once.
- **Game:** there is one shared puzzle per day. You get six guesses. Letters turn grey (not in the word), orange (in the word, wrong place) or green (right place). If a guess isn't in the word list or is too short, the row shakes for 1 second. A correct guess flashes green for 1 second.
- **Leaderboard:** the all-time view ranks players by wins, then by fewest average guesses. The today view shows who solved the puzzle and in how many tries.

## Word lists

- `words/answers.txt`: 826 common words used as daily answers, hand-picked for this app. The order is shuffled using a secret stored in `db.json`, so the upcoming words can't be read from the code.
- `words/valid.txt`: accepted guesses, the five-letter words from the MIT-licensed [`word-list`](https://www.npmjs.com/package/word-list) package (see `words/LICENSE-word-list.txt`).

To change the answers, edit `answers.txt`. Changing it reshuffles which word falls on which day.

## Limits

- Data lives in one JSON file. That suits a friends-and-family group, but not thousands of players.
- Run a single server process. Running several copies against the same data folder would corrupt it.
- A one-word hint plus its answer is weaker than a real password. Login attempts are rate-limited, 8 failures per 15 minutes per IP and per hint, but encourage people to choose answers that aren't easy to guess.

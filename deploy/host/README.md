# Griffin, host install

Griffin runs on the machine itself, as the owner's own Unix user, under systemd, with no Docker.
Use it when the assistant has to work as the owner works: full Claude Code whose Bash sees their ssh
keys, kubectl, git credentials, their repos at their real paths and their Claude Code login folder
(CLAUDE.md, hooks, skills). The Docker install (`deploy/compose.yaml`, or `docs/install.sh`) is
unchanged and remains the default. Nothing below changes an install that does not set these keys.

Every setting is read as `GRIFFIN_<KEY>` (for example `GRIFFIN_OWNER_CHAT_TOOLS=on`,
`GRIFFIN_CLAUDE_CODE=on`). Compose maps a few short names in `deploy/.env` (`GRIFFIN_PORT` → `PORT`,
`GRIFFIN_PROXY` → `CURSOR_PROXY` …); a systemd unit gets no such mapping, so write the names the
server reads. Settings with `live: true` can also be set without a restart in Settings → Configuration.

## What differs from the container

| container assumption | image value | host install |
|---|---|---|
| data folder | `GRIFFIN_DATA=/data` | a folder of Griffin's own, e.g. `~/.griffin/data` |
| workspace | `GRIFFIN_WORKSPACE=/workspace` | e.g. `~/.griffin/workspace` |
| repos | `<workspace>/repos` | `GRIFFIN_REPOS_ROOT`, e.g. `~/git-repos` |
| HOME | `HOME=/data/home` (Dockerfile) | the user's real home (the unit sets it) |
| Claude login | key in Griffin's secret store | `GRIFFIN_CLAUDE_LOGIN=claude-code`: the login in `CLAUDE_CONFIG_DIR` (base account only) |
| Claude Code binary | the SDK's bundled one | optional `GRIFFIN_CLAUDE_BIN` |
| MCP servers page | `~/.claude.json` | `$CLAUDE_CONFIG_DIR/.claude.json` when that is set (the file Claude Code reads) |
| broker | socket `/run/griffin/broker.sock` | optional; `GRIFFIN_BROKER_SOCKET` (see below) |
| sandbox | `127.0.0.1:2222` | `GRIFFIN_SANDBOX_HOST` / `GRIFFIN_SANDBOX_PORT` / `GRIFFIN_SANDBOX_KEY`, only if one runs (see below) |
| egress | the compose proxy through `CURSOR_PROXY` / `HTTPS_PROXY` | empty means direct. Set them only if the host needs a proxy |
| awk | mawk in the image | the state guard handles mawk and gawk (Ubuntu ships gawk) |
| chrome | not used by the server | none needed |
| listen | `HOST=0.0.0.0` | `HOST=127.0.0.1` behind the reverse proxy |

## Broker

The broker holds the vault token and serves the typed infrastructure tools (kube, vCenter,
MikroTik, …) over a Unix socket. **It is optional on a host install.** Without it, Griffin
logs `[tools] broker unavailable` and runs. Those typed tools are missing, and full Claude Code
reaches the same systems with the user's own ssh and kubectl. To run one anyway, start
`node apps/broker/src/server.mjs` as a second unit under the same user, with the broker's own env
(`GRIFFIN_BAO_URL`, `GRIFFIN_BAO_TOKEN_AGE`, `GRIFFIN_AGE_IDENTITY`, `GRIFFIN_REPOS_ROOT`,
`GRIFFIN_BROKER_DATA`), and give both units the same `GRIFFIN_BROKER_SOCKET`. A Unix socket path
may be at most 107 bytes long, so use a short one under the data owner's home, such as
`/home/ubuntu/.griffin/broker.sock`. Do not use `/run/user/<uid>`: logind removes it at logout.

## Sandbox

The sandbox is optional. It is a throwaway SSH box that the broker's `debug_exec` tool uses. On
loopback its host key is not checked, because the container regenerates the key on every rebuild.
At any other address the key is pinned on first use, in
`GRIFFIN_SSH_TOFU_KNOWN_HOSTS` (default `/tmp/griffin_tofu_known_hosts`). After the sandbox is
rebuilt there, delete its line from that file, or the broker refuses the new key.

## Memory: why `OOMPolicy=continue`

Every Claude Code process, its Bash, and anything that Bash starts (a build, a test suite) live in
the unit's single cgroup. With systemd's default `OOMPolicy=stop`, one OOM-killed child stops the
whole unit, and every running chat dies with it. The template uses:

- `MemoryHigh=5G`, `MemoryMax=6G`. The kernel throttles and reclaims memory first. At the cap it
  kills the largest process in the cgroup, which is almost always the runaway child.
- `OOMPolicy=continue`. The service stays up, and only the killed child's turn fails.
- `Restart=always`. If the kernel does pick Griffin's own process, systemd restarts it within 5 s.

Size the cap to the host. Leave room for whatever else runs there.

## Install

```bash
git clone --single-branch -b main https://github.com/paziresh24/Griffin.git ~/griffin/src
cd ~/griffin/src && npm ci && npm run build                # node >= 24
mkdir -p ~/.griffin/data ~/.griffin/workspace && chmod 700 ~/.griffin
cp deploy/host/env.example ~/.griffin/griffin.env && chmod 600 ~/.griffin/griffin.env   # fill it in
sed -e "s#@USER@#$USER#g" -e "s#@HOME@#$HOME#g" -e "s#@SRC@#$HOME/griffin/src#g" -e "s#@NODE@#$(command -v node)#g" \
  deploy/host/griffin.service > /tmp/griffin.service
sudo install -m 0644 /tmp/griffin.service /etc/systemd/system/griffin.service
sudo systemctl daemon-reload && sudo systemctl enable --now griffin
curl -s 127.0.0.1:<PORT>/healthz        # {"ok":true,...}
```

The owner token is created on first start at `$GRIFFIN_DATA/owner.token` (mode 0600). Read it on
the host and never paste it into a chat.

Turn on two-step sign-in in Settings after the first login: from the network a sign-in
then needs the token plus an authenticator code (or a one-time recovery code), and the token as a Bearer
header works only from the machine itself (loopback, not through a proxy). Lost phone: a recovery code, or on
the host `curl -X POST -H "Authorization: Bearer $(cat <data>/owner.token)" http://127.0.0.1:<port>/api/auth/2fa/disable`.
Passkeys (same page): Windows Hello, Touch ID or a phone signs in alone; only on the public name over HTTPS
(the RP ID is the hostname), never on a bare IP.

## Updates

`griffin-update` (in this folder) updates a host install in place, beside the running version:

1. It builds the new commit of the chosen branch into `~/griffin/versions/<commit>-<time>`. The
   running version keeps serving during the build. A failed build changes nothing.
2. It waits until `/healthz` reports `workingRuns: 0` (a chat parked on a question does not count), for at most `GRIFFIN_UPDATE_WAIT_IDLE` seconds
   (default 1800), and then goes ahead anyway. A chat that the restart cuts continues by itself
   after the boot (restart resume).
3. It stops the unit, copies `griffin.sqlite` with its `-wal` and `-shm` files to
   `~/griffin/db-before-update`, points `~/griffin/current` at the new tree, writes
   `~/.griffin/version.env` (`GRIFFIN_VERSION=<commit>`), and starts the unit.
4. It checks that the unit's process runs from the new tree and that `/healthz` answers `ok` with
   the new commit, and still does so `GRIFFIN_UPDATE_SETTLE` seconds later (default 15). If it does
   not, the database copy and the previous tree go back and the unit is started again. If even that
   fails, `update-status.json` says `"state":"broken"`, and a person must look. The database copy is
   left intact. Before a restore, live database files are moved aside into `.before-restore-<time>` in the data folder, never deleted. The newest three of these folders, and of `db-at-rollback-<time>`, are kept and older ones removed; `update-status.json` lists the kept ones under `dbCopies`. Before anything is built, the updater refuses to run if the running version does not answer as itself, if the unit is stopped (unless `--force`), or if no database file is found.
5. It keeps the running version and the one before it, and removes older ones. The last outcome is
   in `~/griffin/update-status.json`, and every run is logged to `~/griffin/update.log`.
6. From the stop on, the updater ignores TERM, INT, HUP and PIPE (a `systemctl stop`, a shutdown,
   an SSH hangup), so the switch completes or rolls back. Before the stop it writes
   `~/griffin/switching`; if a run is killed anyway, the next run (the timer too, even with automatic
   update off) puts the previous version and its database copy back first and records
   `"state":"rolled_back"`. "Already on this commit" and "skipping this commit" count as success only
   while the running version answers as itself; otherwise the state is `broken` and the exit code 1.
   When another update holds the lock, the exit code is 11.

Neither an update nor a rollback needs root. The unit runs one of two ways:

- **System unit** (the template above, `GRIFFIN_UNIT_SCOPE=system`, the default). One sudoers line
  lets the user stop and start `griffin` and nothing else: `griffin-update.sudoers`.
- **User unit** (`GRIFFIN_UNIT_SCOPE=user`). Install `griffin.service` without its `User=` line under
  `~/.config/systemd/user/`, with `WantedBy=default.target`. Then run `loginctl enable-linger $USER`
  once, so it runs without a login session. No sudo is needed after that.

Set up once (system unit; `@SRC@` is now `~/griffin/current`):

```bash
mkdir -p ~/griffin/versions
# An existing checkout becomes the first version:
c=$(git -C ~/griffin/src rev-parse HEAD); v=versions/${c:0:12}-adopted
mv ~/griffin/src ~/griffin/$v && echo "$c" > ~/griffin/$v/.griffin-commit && ln -sfn $v ~/griffin/current
echo "GRIFFIN_VERSION=${c:0:12}" > ~/.griffin/version.env   # /healthz must name the commit that runs
cp ~/griffin/current/deploy/host/griffin-update ~/.griffin/griffin-update
d=$(mktemp -d); for f in griffin.service griffin-update.service griffin-update.timer griffin-update.sudoers; do
  sed -e "s#@USER@#$USER#g" -e "s#@HOME@#$HOME#g" -e "s#@SRC@#$HOME/griffin/current#g" -e "s#@NODE@#$(command -v node)#g" \
    ~/griffin/current/deploy/host/$f > $d/$f; done
sudo install -m 0644 $d/griffin.service $d/griffin-update.service $d/griffin-update.timer /etc/systemd/system/
sudo visudo -cf $d/griffin-update.sudoers && sudo install -m 0440 $d/griffin-update.sudoers /etc/sudoers.d/griffin-update
sudo systemctl daemon-reload && sudo systemctl restart griffin
```

Then, as the user and without sudo:

```bash
~/.griffin/griffin-update --check      # running vs. newest commit; exit 10 = an update is waiting
~/.griffin/griffin-update              # update now
~/.griffin/griffin-update --rollback   # back to the previous version (add --restore-db to also undo the database)
```

Do not run it from a Griffin chat's Bash. Stopping the unit kills everything in it. When it is started
from there, it moves itself into a transient user unit of its own first.

Settings go in `~/.griffin/update.env` (`KEY=VALUE`; see the header of `griffin-update`):
`GRIFFIN_UPDATE_BRANCH` (default `main`), `GRIFFIN_UPDATE_REMOTE` (default
`https://github.com/paziresh24/Griffin.git`; point it at your fork to follow that), `GRIFFIN_UNIT`,
`GRIFFIN_UNIT_SCOPE`, `GRIFFIN_UPDATE_WAIT_IDLE`, `GRIFFIN_UPDATE_BUILD`. If `GRIFFIN_UNIT` is not
`griffin`, change the sudoers line to match.

**Automatic update is off by default.** Each install opts in on its own. Set
`GRIFFIN_AUTO_UPDATE=on` (and the branch to follow) in `~/.griffin/update.env`, then run
`sudo systemctl enable --now griffin-update.timer`. Every 15 minutes the timer runs
`griffin-update --auto`. A run does nothing when the branch has no new commit, or when
`GRIFFIN_AUTO_UPDATE` is not `on`.

## Rollback

- To roll back a version: `~/.griffin/griffin-update --rollback`. The database stays as it is now,
  unless you add `--restore-db`. That puts back the copy taken by the update from the previous
  version to this one, and is refused for any other copy. Today's database is saved first, in
  `~/griffin/db-at-rollback-<time>`. If the previous version does not come up, the current one is
  put back. On an install without the updater: `git checkout <previous commit> && npm ci &&
  npm run build && sudo systemctl restart griffin`.
- To go back to the Docker install: `sudo systemctl disable --now griffin`, then start the compose
  stack again. Never run both against the same Telegram session or data at once: every job would
  fire twice.

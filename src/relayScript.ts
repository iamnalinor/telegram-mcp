/**
 * The relay's installer, served at /relay/install.sh. One command on an
 * always-on Linux or macOS machine:
 *
 *   curl -fsSL https://<worker>/relay/install.sh | RELAY_TOKEN=relay_... RELAY_AGENT=<claude|codex> bash
 *
 * A relay serves one assistant, named on the first install — RELAY_AGENT=claude
 * passes messages into Claude Code cloud sessions, RELAY_AGENT=codex runs the
 * Codex CLI there — and without one it says so and stops: nothing is assumed.
 * Run again without RELAY_TOKEN or RELAY_AGENT, it updates the relay and keeps
 * the ones it has. It installs curl, jq and that assistant if missing — Claude
 * Code, or Codex (from npm) — writes ~/.tg-relay/relay.sh and sets up
 * a systemd service on Linux or a LaunchAgent on macOS,
 * and starts it. The relay only asks the Worker for work, so it needs no open
 * port, domain or public address. The assistant must be signed in once on that
 * machine (`claude`, then /login; or `codex login`): the relay works as that
 * account. Codex needs no sign-in to the bot: each run is handed a token of its
 * own with its job, bound to its session (src/relay.ts), and gets it in an
 * environment variable — never on a command line, never in the log.
 *
 * The relay says what it runs — and `codex-sandbox` after testing its sandbox —
 * and runs each job by its runner: Claude's in turn, Codex's in the
 * background — a few at a time, one per session — while it keeps asking for
 * work, which keeps it online.
 *
 * The shell's own `${…}` would clash with the template, so the scripts do
 * without it (where it must, it is spelled ${"$"}{…}).
 */

/**
 * The user's Codex login, into a box and out of it (see the relay below);
 * apart, so a test can run it. Wants $DIR and $CODEX_AUTH.
 */
export const BOX_LOGIN = String.raw`# The user's Codex login, into a box for one run, and out after it. A run that refreshed it spent the
# refresh token the user's file holds, so the new tokens go back: those alone, merged into that file,
# and only when they are newer than its own and name the ChatGPT account and email it does. All else
# there stays the user's — their API key, their auth mode. In the box the relay follows no link: one
# the run left is replaced, never written through, and never read.
# What this cannot tell: the tokens' signatures go unchecked here, and the refresh token is opaque, so
# a run that forged matching claims could still hand the user tokens of another account. And runs at
# once share one login: each takes a copy, and the first to refresh spends the token the others hold.
# A lock keeps each copy and merge whole and an older refresh never replaces a newer one, but a run
# whose own refresh then fails, or the user's Codex refreshing at the same time, is beyond it.
login_locked() { # command…: runs it holding the relay's lock on the user's Codex login
  (flock -w 60 8 && "$@") 8>"$DIR/codex-login.lock"
}
box_login() { # box directory
  [ -f "$CODEX_AUTH" ] && [ -d "$1/codex" ] && ! [ -L "$1/codex" ] || return 1
  login_locked box_login_in "$1/codex/auth.json"
}
box_login_in() { # where in the box
  local tmp
  # Whatever the last run left by that name goes; a fresh file, the relay's own, is renamed over it.
  if [ -d "$1" ] && ! [ -L "$1" ]; then rm -rf -- "$1"; fi
  tmp=$(umask 077 && mktemp "$(dirname "$1")/.auth.XXXXXX") || return 1
  if ! { cp -- "$CODEX_AUTH" "$tmp" && mv -fT -- "$tmp" "$1"; }; then
    rm -f -- "$tmp"
    return 1
  fi
}
box_logout() { # box directory
  local new="$1/codex/auth.json"
  [ -d "$1/codex" ] && ! [ -L "$1/codex" ] || return 1
  if [ -f "$new" ] && ! [ -L "$new" ] && [ -f "$CODEX_AUTH" ]; then
    login_locked box_login_out "$new"
  fi
  rm -rf -- "$new"
}
box_login_out() { # the box's login
  local merged tmp
  merged=$(head -c 65536 -- "$1" | jq -ce --argjson now "$(date +%s)" --slurpfile user "$CODEX_AUTH" '
    def claims: try (split(".")[1] | gsub("-"; "+") | gsub("_"; "/") | . + "==="[:(4 - length % 4) % 4]
      | @base64d | fromjson) catch null;
    def account: claims | .["https://api.openai.com/auth"].chatgpt_account_id? // null;
    def email: claims | (.email? // .["https://api.openai.com/profile"].email?) // null;
    def when: try (sub("\\.[0-9]+"; "") | fromdateiso8601) catch null;
    $user[0] as $u | .tokens as $t | .last_refresh as $at
    | select([$t.id_token, $t.access_token, $t.refresh_token] | all(type == "string" and length > 0))
    | select(($u.tokens.id_token | account) as $a | $a != null and ($t.id_token | account) == $a)
    | select(($u.tokens.id_token | email) as $e | $e != null and ($t.id_token | email) == $e)
    | select(($u.tokens.access_token | account) == ($t.access_token | account))
    | select(($at | when) as $n | $n != null and $n <= $now + 300 and $n > (($u.last_refresh | when) // 0))
    | $u | .tokens.id_token = $t.id_token | .tokens.access_token = $t.access_token
    | .tokens.refresh_token = $t.refresh_token | .last_refresh = $at' 2>/dev/null) || return 0
  tmp=$(umask 077 && mktemp "$CODEX_AUTH.XXXXXX") || return 0
  if ! { printf '%s\n' "$merged" >"$tmp" && chmod 600 "$tmp" && mv -f -- "$tmp" "$CODEX_AUTH"; }; then
    rm -f -- "$tmp"
  fi
}
`;

export const MAC_SUPERVISOR = String.raw`import os
import signal
import subprocess
import sys
import time

# A session covers process groups created by Codex and its helpers. Keep its
# leader alive until cleanup completes so the session ID cannot be reused.
os.setsid()
session = os.getpid()
interrupted = False

def stop(signum, frame):
    global interrupted
    interrupted = True

def members():
    rows = subprocess.check_output(["/bin/ps", "-ax", "-o", "pid=", "-o", "stat="], text=True)
    for row in rows.splitlines():
        pid_text, state = row.split()
        pid = int(pid_text)
        if pid == session or state.startswith("Z"):
            continue
        try:
            if os.getsid(pid) == session:
                yield pid
        except (ProcessLookupError, PermissionError):
            pass

def notify(pids, sig):
    for pid in pids:
        try:
            if os.getsid(pid) == session:
                os.kill(pid, sig)
        except ProcessLookupError:
            pass

for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    signal.signal(sig, stop)

try:
    os.fstat(3)
    descriptors = (3,)
except OSError:
    descriptors = ()

if interrupted:
    sys.exit(143)

child = subprocess.Popen(sys.argv[2:], pass_fds=descriptors)
deadline = time.monotonic() + int(sys.argv[1])
while child.poll() is None and not interrupted and time.monotonic() < deadline:
    time.sleep(0.1)

status = child.poll()
code = 143 if interrupted else 124 if status is None else status
grace = time.monotonic() + 5
notify(members(), signal.SIGTERM)
while True:
    child.poll()
    remaining = list(members())
    if not remaining:
        break
    if time.monotonic() >= grace:
        notify(remaining, signal.SIGKILL)
    time.sleep(0.1)

sys.exit(code if code >= 0 else 128 - code)
`;

const relayLoop = (retentionDays: number) => String.raw`#!/usr/bin/env bash
# Passes messages from the Telegram bot into Claude Code cloud sessions, or runs Codex here: the one
# assistant it was installed for (RELAY_AGENT).
set -uo pipefail
DIR="$HOME/.tg-relay"
if [ "${"$"}{1:-}" = --launch-agent ]; then
  [ -r "$DIR/env" ] || { echo 'Cannot read the relay env file' >&2; exit 1; }
  RELAY_TOKEN=$(sed -n 's/^RELAY_TOKEN=//p' "$DIR/env")
  RELAY_ORIGIN=$(sed -n 's/^RELAY_ORIGIN=//p' "$DIR/env")
  RELAY_AGENT=$(sed -n 's/^RELAY_AGENT=//p' "$DIR/env")
  # launchd only appends to its log, so the relay writes the log itself and keeps it short.
  LOG="$DIR/relay.log"
  exec >>"$LOG" 2>&1
fi
# Past 5 MB the log moves to relay.log.1, replacing the one before. A run already going keeps
# writing to the old file until it ends.
log_rotate() {
  [ -n "${"$"}{LOG:-}" ] && [ "$(wc -c <"$LOG" 2>/dev/null || echo 0)" -gt 5242880 ] || return 0
  mv -f "$LOG" "$LOG.1" && exec >>"$LOG" 2>&1
}
API="$RELAY_ORIGIN/relay"
# The one assistant it serves, from the install: without it, it does not guess.
case "${"$"}{RELAY_AGENT:-}" in
  claude | codex) ;;
  *)
    echo "RELAY_AGENT is not claude or codex in $DIR/env: run the installer again with RELAY_AGENT=claude or RELAY_AGENT=codex" >&2
    exit 1
    ;;
esac
# The token goes to curl from a file, never on its command line, where ps would show it.
AUTH=$(umask 077 && mktemp "$DIR/.relay-auth.XXXXXX") || exit 1
trap 'rm -f "$AUTH"' EXIT
printf 'Authorization: Bearer %s\n' "$RELAY_TOKEN" >"$AUTH"
# Then out of the environment: nothing the relay runs, Codex least of all, inherits it. The file
# stays readable to this user, and so to an unsandboxed run, which can do all this user can.
unset RELAY_TOKEN

report() { # job id, JSON[, path after the id]
  printf '%s' "$2" | curl -fsS --max-time 30 -X POST -H @"$AUTH" -H 'Content-Type: application/json' --data-binary @- "$API/jobs/$1${"$"}{3:-}" >/dev/null || true
}

# A message into a Claude Code cloud session.
claude_continue() { # job JSON
  local job=$1 id session err out code result files='' pid='' launching='' previous_pid=''
  id=$(printf '%s' "$job" | jq -r .id)
  session=$(printf '%s' "$job" | jq -r .session)
  if [ "$RELAY_OS" = Darwin ]; then
    if ! files=$(mktemp -d "$DIR/.job.XXXXXX"); then
      report "$id" '{"ok":false,"error":"could not create relay job files"}'
      return
    fi
    err="$files/stderr"
    printf '%s' "$job" | jq -r .text >"$files/prompt"
    trap '
      trap "" TERM INT HUP
      if [ -n "$launching" ] && [ "${"$"}{!:-}" != "$previous_pid" ]; then pid=$!; fi
      if [ -n "$pid" ]; then
        kill -TERM "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null
      fi
      rm -rf -- "$files"
      exit 143
    ' TERM INT HUP
    previous_pid="${"$"}{!:-}"
    launching=1
    mac_timed 300 claude -p --cloud "$session" --output-format json <"$files/prompt" >"$files/stdout" 2>"$err" &
    pid=$!
    launching=
    wait "$pid"
    code=$?
    pid=
    out=$(cat "$files/stdout")
  else
    err=$(mktemp)
    out=$(printf '%s' "$job" | jq -r .text | timeout 300 claude -p --cloud "$session" --output-format json 2>"$err")
    code=$?
  fi
  if [ "$code" -eq 0 ] && [ "$(printf '%s' "$out" | jq -rs '.[0].ok // false' 2>/dev/null)" = "true" ]; then
    result='{"ok":true}'
  else
    [ "$code" -eq 124 ] && echo "timed out after 300 s" >>"$err"
    result=$(jq -cn --arg out "$out" --arg err "$(cat "$err")" --arg code "$code" \
      '{ok:false, error:((($out|fromjson?).error) // (($err + " " + $out) | if test("^\\s*$") then "claude exited with " + $code else . end))}')
  fi
  if [ -n "$files" ]; then rm -rf -- "$files"; else rm -f "$err"; fi
  report "$id" "$result"
  echo "$(date -u +%FT%TZ) $id -> $session: $result"
}

# Each session keeps its workspace and Codex state in its own box. The outer sandbox
# covers Codex itself and its children, including MCP, even without a nested Codex sandbox.
RELAY_OS=$(uname -s)
CODEX_AUTH="${"$"}{CODEX_HOME:-$HOME/.codex}/auth.json"
BOX_INNER=
BOX_ERROR=
BOX_BINDS=()
BOX_READS=()
BOX_PATH=/usr/local/bin:/usr/bin:/bin
BOX_CODEX=

box_runtime_path() { # source, Linux destination, Seatbelt filter
  local source protected quoted
  source=$(readlink -f -- "$1") && [ -e "$source" ] && [ "$source" != / ] || return 1
  # Check host paths before publishing any alias inside the box.
  for protected in "$HOME" "$DIR" "$HOME/.ssh" "$(dirname "$CODEX_AUTH")" "$CODEX_AUTH"; do
    protected=$(readlink -m -- "$protected") || return 1
    case "$protected/" in "$source/"*)
      printf 'runtime path contains protected host data: %s\n' "$source" >&2
      return 1 ;;
    esac
  done
  for protected in "$DIR" "$HOME/.ssh" "$CODEX_AUTH"; do
    protected=$(readlink -m -- "$protected") || return 1
    case "$source/" in "$protected/"*)
      printf 'runtime path is inside protected host data: %s\n' "$source" >&2
      return 1 ;;
    esac
  done
  if [ "$RELAY_OS" = Linux ]; then
    BOX_BINDS+=(--ro-bind "$source" "$2")
  else
    quoted=$(jq -Rn --arg path "$source" '$path') || return 1
    BOX_READS+=("($3 $quoted)")
  fi
}

box_runtime() {
  local command real bin package scope node node_dir node_prefix platform dep
  command=$(command -v codex) && real=$(readlink -f -- "$command") && [ -x "$real" ] || return 1
  bin=$(dirname "$real")
  case "$real" in
    *.js)
      command=$(command -v node) && node=$(readlink -f -- "$command") && [ -x "$node" ] || return 1
      package=$(dirname "$bin")
      scope=$(dirname "$package")
      if [ "$(basename "$bin")" != bin ] || ! jq -e '.name == "@openai/codex"' "$package/package.json" >/dev/null; then
        printf 'Codex JS launcher is outside an @openai/codex package: %s\n' "$real" >&2
        return 1
      fi
      BOX_CODEX=/opt/tg-relay-codex/node_modules/@openai/codex/bin/$(basename "$real")
      box_runtime_path "$package" "$(dirname "$(dirname "$BOX_CODEX")")" subpath || return 1
      platform=$("$node" -p process.arch) || return 1
      case "$platform" in x64 | arm64) ;; *) printf 'unsupported Codex npm architecture: %s\n' "$platform" >&2; return 1 ;; esac
      case "$RELAY_OS" in
        Darwin) platform=darwin-$platform ;;
        Linux) platform=linux-$platform ;;
      esac
      # npm can hoist the platform package next to the JS package. A nested dependency
      # or the older vendored binaries are already included in the package mount.
      dep="$scope/codex-$platform"
      if [ -d "$dep" ]; then
        box_runtime_path "$dep" "/opt/tg-relay-codex/node_modules/@openai/codex-$platform" subpath || return 1
      fi
      if [ "$RELAY_OS" = Linux ]; then
        node_dir=$(dirname "$node")
        node_prefix=$(dirname "$node_dir")
        case "$node/" in
          "$(readlink -m -- "$HOME")/"*)
            box_runtime_path "$node" /opt/tg-relay-node/node literal || return 1
            ;;
          *)
            box_runtime_path "$node" "$node" literal || return 1
            # Keep the loader's original path and adjacent libraries for external Node installs.
            case "$node_prefix/" in
              // | /usr/*) ;; # system libraries are already mounted
              *)
                for dep in "$node_prefix/lib" "$node_prefix/lib64"; do
                  [ ! -d "$dep" ] || box_runtime_path "$dep" "$dep" subpath || return 1
                done
                ;;
            esac
            BOX_BINDS+=(--symlink "$node" /opt/tg-relay-node/node)
            ;;
        esac
        BOX_PATH="/opt/tg-relay-node:$BOX_PATH"
      else
        node_dir=$(dirname "$command")
        box_runtime_path "$node" '' literal || return 1
        BOX_PATH="$node_dir:$BOX_PATH"
      fi
      ;;
    */packages/standalone/releases/*/bin/codex)
      BOX_CODEX=/opt/tg-relay-codex/codex
      box_runtime_path "$bin" /opt/tg-relay-codex subpath || return 1
      ;;
    *)
      BOX_CODEX=/opt/tg-relay-codex/$(basename "$real")
      box_runtime_path "$real" "$BOX_CODEX" literal || return 1
      for dep in codex-exec-server codex-code-mode-host; do
        if [ -f "$bin/$dep" ]; then
          box_runtime_path "$bin/$dep" "/opt/tg-relay-codex/$dep" literal || return 1
        fi
      done
      ;;
  esac
  if [ "$RELAY_OS" = Darwin ]; then BOX_CODEX=$real; fi
}

box_linux() {
  local box=$1 seconds=$2
  shift 2
  exec timeout --kill-after=5s "$seconds" "$BWRAP" --die-with-parent --new-session --unshare-pid --unshare-ipc --unshare-uts --clearenv \
    --setenv PATH "$BOX_PATH" --setenv HOME "$HOME" --setenv CODEX_HOME "$HOME/.codex" \
    --setenv LANG "${"$"}{LANG:-C.UTF-8}" \
    --ro-bind /usr /usr --ro-bind-try /bin /bin --ro-bind-try /sbin /sbin \
    --ro-bind-try /lib /lib --ro-bind-try /lib64 /lib64 --ro-bind-try /lib32 /lib32 \
    --ro-bind-try /etc/ssl /etc/ssl --ro-bind-try /etc/ca-certificates /etc/ca-certificates \
    --ro-bind-try /etc/pki /etc/pki --ro-bind-try /etc/resolv.conf /etc/resolv.conf \
    --ro-bind-try /etc/hosts /etc/hosts --ro-bind-try /etc/nsswitch.conf /etc/nsswitch.conf \
    --ro-bind "$DIR/sandbox/passwd" /etc/passwd --ro-bind "$DIR/sandbox/group" /etc/group \
    --proc /proc --dev /dev --tmpfs /tmp --tmpfs "$HOME" "${"$"}{BOX_BINDS[@]}" \
    --bind "$box/codex" "$HOME/.codex" --bind "$box/work" "$HOME/work" --chdir "$HOME/work" \
    --ro-bind-data 3 /run/tg-relay/token \
    /bin/sh -c 'TG_MCP_TOKEN=$(cat /run/tg-relay/token) && export TG_MCP_TOKEN && exec "$@"' sh "$@"
}

# The supervisor stays outside Seatbelt and waits for the job's process session.
mac_timed() {
  exec python3 -I -c "$(cat <<'SUPERVISOR'
${MAC_SUPERVISOR}SUPERVISOR
)" "$@"
}

box_mac() {
  local box=$1 seconds=$2 profile
  shift 2
  # Restrict file contents and writes, host process inspection, Mach services and
  # Unix sockets. IP connections remain available for Codex, DNS and the bot.
  profile="(version 1)
    (deny default)
    (allow process-fork process-exec)
    (allow process-info* signal (target same-sandbox))
    (allow sysctl-read)
    (allow network-outbound (remote ip))
    (allow system-socket (socket-domain AF_UNIX))
    (allow system-socket (require-all (socket-domain AF_SYSTEM) (socket-protocol 2)))
    (allow network-bind (local unix-socket (subpath (param \"BOX\"))))
    (allow network-outbound (remote unix-socket (subpath (param \"BOX\"))))
    (allow mach-lookup
      (global-name \"com.apple.system.opendirectoryd.libinfo\")
      (global-name \"com.apple.system.opendirectoryd.membership\")
      (global-name \"com.apple.mDNSResponder\")
      (global-name \"com.apple.SystemConfiguration.configd\")
      (global-name \"com.apple.SystemConfiguration.DNSConfiguration\")
      (global-name \"com.apple.networkd\")
      (global-name \"com.apple.ocspd\")
      (global-name \"com.apple.trustd\")
      (global-name \"com.apple.trustd.agent\")
      (global-name \"com.apple.TrustEvaluationAgent\"))
    (allow file-read-metadata)
    (allow file-read*
      (subpath \"/System/Library\") (subpath \"/usr/lib\") (subpath \"/usr/libexec\")
      (subpath \"/usr/share\") (subpath \"/usr/bin\") (subpath \"/bin\")
      (subpath \"/Library/Developer/CommandLineTools\")
      (subpath \"/opt/homebrew/Cellar\") (subpath \"/usr/local/Cellar\")
      (subpath \"/private/etc/ssl\") (subpath \"/private/var/db/dyld\")
      (literal \"/private/etc/resolv.conf\") (literal \"/private/etc/hosts\")
      (literal \"/private/etc/passwd\") (literal \"/private/etc/group\")
      (literal \"/dev/null\") (literal \"/dev/urandom\") (literal \"/dev/random\")
      (subpath (param \"BOX\")) ${"$"}{BOX_READS[*]})
    (allow file-write* (subpath (param \"BOX\")) (literal \"/dev/null\"))
    (allow file-ioctl (literal \"/dev/null\"))"
  # Read the token after entering Seatbelt, pass it only in Codex's environment,
  # and close the descriptor before exec.
  mac_timed "$seconds" /usr/bin/env -i PATH="$BOX_PATH" HOME="$box" CODEX_HOME="$box/codex" \
    TMPDIR="$box/tmp" LANG=en_US.UTF-8 /usr/bin/sandbox-exec -D "BOX=$box" -p "$profile" \
    /bin/bash -c '
      cd "$HOME/work" || exit 1
      IFS= read -r TG_MCP_TOKEN <&3 || :
      export TG_MCP_TOKEN
      exec 3<&-
      exec "$@"
    ' bash "$@"
}

boxed() {
  case "$RELAY_OS" in
    Linux) box_linux "$@" ;;
    Darwin) box_mac "$@" ;;
    *) return 1 ;;
  esac
}

box_make() { # box directory
  ! [ -L "$1" ] && ! [ -L "$1/codex" ] && ! [ -L "$1/work" ] && ! [ -L "$1/tmp" ] &&
    (umask 077 && mkdir -p "$1/codex" "$1/work" "$1/tmp")
}

box_failure() { # stage, optional stderr
  BOX_ERROR="sandboxed Codex unavailable: $1"
  [ -z "${"$"}{2:-}" ] || BOX_ERROR="$BOX_ERROR: $2"
  printf '%s\n' "$BOX_ERROR" >&2
}

box_probe() { # box, command…
  (boxed "$1" 60 "${"$"}{@:2}" </dev/null 3</dev/null) >/dev/null
}

box_check() {
  local box err detail
  BOX_INNER=
  case "$RELAY_OS" in
    Linux)
      BWRAP=$(command -v bwrap) || { box_failure 'bubblewrap is missing'; return; }
      printf 'root:x:0:0::/root:/bin/sh\n%s:x:%s:%s::%s:/bin/sh\n' "$(id -un)" "$(id -u)" "$(id -g)" "$HOME" >"$DIR/sandbox/passwd"
      printf 'root:x:0:\n%s:x:%s:\n' "$(id -gn)" "$(id -g)" >"$DIR/sandbox/group"
      ;;
    Darwin)
      [ -x /usr/bin/sandbox-exec ] || { box_failure 'sandbox-exec is missing'; return; }
      command -v python3 >/dev/null || { box_failure 'Python 3 is missing'; return; }
      ;;
    *) box_failure "unsupported platform $RELAY_OS"; return ;;
  esac
  # Runtime discovery builds the mount/profile arrays in this shell.
  err=$(mktemp "$DIR/.runtime-stderr.XXXXXX") || { box_failure 'could not create runtime diagnostics'; return; }
  if ! box_runtime 2>"$err"; then
    box_failure 'could not resolve a safe Codex runtime' "$(tail -c 350 "$err")"
    rm -f -- "$err"
    return
  fi
  rm -f -- "$err"
  # A fresh probe box: its contents and workspace never come from a job.
  box=$(mktemp -d "$DIR/sandbox/check.XXXXXX") || { box_failure 'could not create probe box'; return; }
  box=$(readlink -f -- "$box")
  err="$box/stderr"
  if ! box_make "$box" || ! printf 'outside sandbox\n' >"$box.outside"; then
    box_failure 'could not prepare isolation probe'
  elif ! box_probe "$box" "$BOX_CODEX" --version 2>"$err"; then
    box_failure 'Codex --version inside the sandbox failed' "$(tail -c 350 "$err")"
  elif ! box_probe "$box" /bin/sh -c '
    ln -s "$1" ./outside-link || exit 1
    for path in "$@" ./outside-link; do
      if ( : <"$path" ) 2>/dev/null; then
        printf "can read protected path: %s\n" "$path" >&2; exit 1
      fi
    done
    if (printf "unexpected write\n" >>"$1") 2>/dev/null; then
      printf "can write outside the sandbox: %s\n" "$1" >&2; exit 1
    fi
    printf "workspace probe\n" >./probe && [ "$(cat ./probe)" = "workspace probe" ]
  ' sh "$box.outside" "$DIR/env" "$HOME/.ssh" 2>"$err"; then
    box_failure 'sandbox isolation probe failed' "$(tail -c 350 "$err")"
  elif box_probe "$box" "$BOX_CODEX" sandbox -c 'sandbox_mode="read-only"' -- /bin/true 2>"$err"; then
    BOX_INNER=read-only
  else
    detail=$(tail -c 350 "$err")
    printf 'Codex inner sandbox probe failed; using the verified outer %s sandbox: %s\n' "$RELAY_OS" "$detail" >&2
    BOX_INNER=danger-full-access
  fi
  rm -rf -- "$box" "$box.outside"
}

box_cwd() {
  if [ "$RELAY_OS" = Darwin ]; then printf '%s\n' "$1/work"; else printf '%s\n' "$HOME/work"; fi
}

# Boxes no run touched for as long as the bot keeps messages: nothing can carry their threads on.
BOX_DAYS=${retentionDays}
box_sweep() {
  local box
  find "$DIR/sandbox" -mindepth 1 -maxdepth 1 -type d -name 'cx_*' -mtime +"$BOX_DAYS" -print0 2>/dev/null |
    while IFS= read -r -d '' box; do
      # Restore permissions on directories only, leaving links alone. Keep lock inodes stable.
      (flock -n 9 && { find "$box" -type d -exec chmod u+rwx -- {} \; 2>/dev/null; rm -rf -- "$box"; }) 9>"$DIR/locks/${"$"}{box##*/}"
    done
}

${BOX_LOGIN}
unboxed() {
  local cwd=$1 token=$2
  shift 2
  cd "$cwd" || return 1
  export TG_MCP_TOKEN=$token
  if [ "$RELAY_OS" = Darwin ]; then
    mac_timed 3000 codex "$@" 3<&-
  else
    exec timeout --kill-after=5s 3000 codex "$@"
  fi
}

# A Codex thread started or carried on here; run in the background, one at a time per session.
# Sandboxed: in its box, above. Otherwise it has the machine, from the job's directory.
CODEX_MAX=3
codex_run() { # job JSON
  local job=$1 id runner session thread model sandbox cwd token out err prompt pid='' code told='' msg result box='' files=''
  local previous_pid='' launching=''
  id=$(printf '%s' "$job" | jq -r .id)
  runner=$(printf '%s' "$job" | jq -r .runner)
  session=$(printf '%s' "$job" | jq -r .session)
  thread=$(printf '%s' "$job" | jq -r '.thread // empty')
  model=$(printf '%s' "$job" | jq -r '.model // empty')
  sandbox=$(printf '%s' "$job" | jq -r '.sandbox // empty')
  cwd=$(printf '%s' "$job" | jq -r '.cwd // empty')
  # The run's own token to the bot, bound to its session: it goes to Codex in its environment only.
  token=$(printf '%s' "$job" | jq -r '.token // empty')
  if [ "$sandbox" = danger-full-access ]; then
    case "$cwd" in
      "" | "~") cwd=$HOME ;;
      "~/"*) cwd="$HOME/$(printf '%s' "$cwd" | cut -c3-)" ;;
    esac
    if [ ! -d "$cwd" ]; then
      report "$id" "$(jq -cn --arg d "$cwd" '{ok:false, error:("no such directory: " + $d)}')"
      return
    fi
  elif [ -z "$BOX_INNER" ]; then
    report "$id" "$(jq -cn --arg e "$BOX_ERROR" '{ok:false, error:$e}')"
    return
  elif ! [[ $session =~ ^cx_[0-9a-f]{24}$ ]]; then
    report "$id" '{"ok":false,"error":"not a session this relay can box"}'
    return
  else
    box="$BOX_ROOT/$session"
    sandbox=$BOX_INNER
    cwd=$(box_cwd "$box")
  fi
  # The bot hands out one job of a session at a time; the lock is the second guard. Codex does not
  # get its descriptor (9>&-): whatever it leaves running must not hold the session's lock.
  local lock="$DIR/locks/$session"
  exec 9>"$lock"
  if ! flock -w 60 9; then
    exec 9>&-
    report "$id" '{"ok":false,"error":"another run of this session still holds its lock on the relay"}'
    return
  fi
  # Touched by each run: box_sweep leaves it for as long as the bot keeps the session's messages.
  if [ -n "$box" ] && ! { box_make "$box" && touch -- "$box"; }; then
    exec 9>&-
    report "$id" '{"ok":false,"error":"the session'"'"'s box on the relay is not a directory of its own"}'
    return
  fi
  if [ "$RELAY_OS" = Darwin ]; then
    trap '
      trap "" TERM INT HUP
      if [ -n "$launching" ] && [ "${"$"}{!:-}" != "$previous_pid" ]; then pid=$!; fi
      if [ -n "$pid" ]; then
        kill -TERM "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null
      fi
      [ -z "$box" ] || box_logout "$box"
      [ -z "$files" ] || rm -rf -- "$files"
      exit 143
    ' TERM INT HUP
  fi
  if [ -n "$box" ] && ! box_login "$box"; then
    exec 9>&-
    report "$id" "$(jq -cn --arg f "$CODEX_AUTH" '{ok:false, error:("no Codex login in " + $f + " for a sandboxed run: run codex login on the relay machine, with its credentials kept in a file")}')"
    return
  fi
  # The sandbox goes as config on a resume too: Codex applies it to the turn (checked with 0.167).
  local args=(--json --skip-git-repo-check -c 'approval_policy="never"' -c "sandbox_mode=\"$sandbox\"")
  [ -z "$box" ] || args+=(-c 'cli_auth_credentials_store="file"')
  [ -n "$model" ] && args+=(-m "$model")
  # The bot's tools, with this run's token, going without asking. The server's name is the relay's
  # own: a "telegram" of the user's in their Codex config stays as it is.
  [ -n "$token" ] && args+=(
    -c "mcp_servers.tg_relay.url=\"$RELAY_ORIGIN/\""
    -c 'mcp_servers.tg_relay.bearer_token_env_var="TG_MCP_TOKEN"'
    -c 'mcp_servers.tg_relay.default_tools_approval_mode="approve"'
  )
  if [ "$runner" = codex-start ]; then
    args=(exec "${"$"}{args[@]}" -C "$cwd" -- -)
  else
    args=(exec resume "${"$"}{args[@]}" -- "$thread" -)
  fi
  if ! files=$(mktemp -d "$DIR/.job.XXXXXX"); then
    [ -z "$box" ] || box_logout "$box"
    exec 9>&-
    report "$id" '{"ok":false,"error":"could not create relay job files"}'
    return
  fi
  out="$files/stdout"
  err="$files/stderr"
  prompt="$files/prompt"
  printf '%s' "$job" | jq -r .text >"$prompt"
  previous_pid="${"$"}{!:-}"
  launching=1
  if [ -n "$box" ]; then
    boxed "$box" 3000 "$BOX_CODEX" "${"$"}{args[@]}" <"$prompt" 3<<<"$token" 9>&- >"$out" 2>"$err" &
  else
    unboxed "$cwd" "$token" "${"$"}{args[@]}" <"$prompt" 9>&- >"$out" 2>"$err" &
  fi
  pid=$!
  launching=
  # The thread's id comes first: the bot holds messages for it until it has it.
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$runner" = codex-start ] && [ -z "$told" ]; then
      thread=$(jq -rR 'fromjson? | select(.type == "thread.started") | .thread_id' "$out" 2>/dev/null | head -n 1)
      if [ -n "$thread" ]; then
        told=1
        report "$id" "$(jq -cn --arg t "$thread" '{thread:$t}')" /started
      fi
    fi
    sleep 2
  done
  wait "$pid"
  code=$?
  pid=
  [ -z "$thread" ] && thread=$(jq -rR 'fromjson? | select(.type == "thread.started") | .thread_id' "$out" 2>/dev/null | head -n 1)
  if [ "$code" -eq 0 ] && grep -q '"type":"turn.completed"' "$out"; then
    result=$(jq -cn --arg t "$thread" '{ok:true, thread:$t}')
  else
    [ "$code" -eq 124 ] && echo "timed out after 50 min" >>"$err"
    msg=$(jq -rR 'fromjson? | select(.type == "turn.failed" or .type == "error") | (.error.message // .message)' "$out" 2>/dev/null | tail -n 1)
    result=$(jq -cn --arg m "$msg" --arg err "$(tail -c 400 "$err")" --arg code "$code" --arg t "$thread" \
      '{ok:false, thread:$t, error:(if $m != "" then $m elif ($err | test("^\\s*$")) then "codex exited with " + $code else $err end)}')
  fi
  [ -n "$box" ] && box_logout "$box"
  rm -rf -- "$files"
  exec 9>&-
  report "$id" "$result"
  echo "$(date -u +%FT%TZ) $id -> $session: $result"
}

# What this relay runs, its one assistant's jobs: the Worker hands out only those.
mkdir -p "$DIR/sandbox" "$DIR/locks"
RUNNERS=$RELAY_AGENT
if [ "$RELAY_OS" = Darwin ]; then
  trap 'pids=$(jobs -pr); if [ -n "$pids" ]; then kill -TERM $pids 2>/dev/null; wait; fi; exit 0' TERM INT HUP
fi
if [ "$RUNNERS" = codex ]; then
  BOX_ROOT=$(readlink -f -- "$DIR/sandbox")
  box_check
  [ -n "$BOX_INNER" ] && RUNNERS="$RUNNERS,codex-sandbox"
fi
START=1
SWEPT=0
while true; do
  log_rotate
  # Old boxes go at the start, and then once a day.
  if [ "$RELAY_AGENT" = codex ] && [ $(($(date +%s) - SWEPT)) -ge 86400 ]; then
    box_sweep
    SWEPT=$(date +%s)
  fi
  # With as many Codex runs as it takes going, it asks for no more until one ends.
  BUSY=
  [ "$(jobs -rp | wc -l)" -ge "$CODEX_MAX" ] && BUSY=codex
  MODELS=
  if [ "$RELAY_AGENT" = codex ] && [ -z "$BUSY" ]; then
    # Codex refreshes this catalog for its current sign-in. Send only public model ids.
    MODELS=$(jq -r '[.models[]?.slug | strings | select(test("^gpt-[0-9]{1,3}([.][0-9]{1,3})?-(luna|terra|sol|astra)$"))] | unique | join(",")' "$(dirname "$CODEX_AUTH")/models_cache.json" 2>/dev/null) || MODELS=
  fi
  # The Worker holds the request until a job comes, up to 25 s: no busy polling, no delay.
  ASKED=$(date +%s)
  JOBS=$(curl -fsS --max-time 40 -H @"$AUTH" "$API/jobs?wait=25&start=$START&runners=$RUNNERS&busy=$BUSY&models=$MODELS") || { sleep 20; continue; }
  START=0
  COUNT=$(printf '%s' "$JOBS" | jq 'length' 2>/dev/null || echo 0)
  for ((i = 0; i < COUNT; i++)); do
    JOB=$(printf '%s' "$JOBS" | jq -c ".[$i]")
    case "$(printf '%s' "$JOB" | jq -r '.runner // "claude-continue"')" in
      claude-continue)
        if [ "$RELAY_OS" = Darwin ]; then
          claude_continue "$JOB" & wait $!
        else
          claude_continue "$JOB"
        fi ;;
      codex-start | codex-resume) codex_run "$JOB" & ;;
      *) report "$(printf '%s' "$JOB" | jq -r .id)" '{"ok":false,"error":"this relay cannot run that job; update it"}' ;;
    esac
  done
  # An empty answer that came at once means the Worker did not wait (signed out, say): slow down.
  if ! [ "$COUNT" -gt 0 ] 2>/dev/null && [ $(($(date +%s) - ASKED)) -lt 5 ]; then sleep 10; fi
done
`;

export function installScript(origin: string, retentionDays: number): string {
  return String.raw`#!/usr/bin/env bash
# Installs the Telegram bot's relay, for one assistant: it passes messages into Claude Code cloud
# sessions (RELAY_AGENT=claude), or runs Codex here (RELAY_AGENT=codex).
# Everything is inside main, run on the last line: a download cut short runs nothing.
set -euo pipefail
main() {
ORIGIN='${origin.replaceAll("'", "")}'
# Run again without a token or an agent, it updates the relay and keeps the ones it has.
if [ -f "$HOME/.tg-relay/env" ]; then
  [ -z "${"$"}{RELAY_TOKEN:-}" ] && RELAY_TOKEN=$(sed -n 's/^RELAY_TOKEN=//p' "$HOME/.tg-relay/env")
  if [ -z "${"$"}{RELAY_AGENT:-}" ]; then
    RELAY_AGENT=$(sed -n 's/^RELAY_AGENT=//p' "$HOME/.tg-relay/env")
  fi
fi
if [ -z "${"$"}{RELAY_TOKEN:-}" ]; then
  echo "Run it as: curl -fsSL $ORIGIN/relay/install.sh | RELAY_TOKEN=relay_... RELAY_AGENT=<claude|codex> bash" >&2
  echo "(the bot's menu gives you the command with your token)" >&2
  exit 1
fi
# The relay serves one assistant, the one named: nothing is assumed.
AGENT="${"$"}{RELAY_AGENT:-}"
if [ "$AGENT" != claude ] && [ "$AGENT" != codex ]; then
  echo "Say which assistant this relay serves, one of:" >&2
  echo "  RELAY_AGENT=claude   passes messages into your Claude Code cloud sessions (installs Claude Code)" >&2
  echo "  RELAY_AGENT=codex    runs the Codex CLI on this machine (installs Codex if needed)" >&2
  echo "The install command in the bot's menu has it: copy it from the screen of the one you want." >&2
  exit 1
fi
BOX=
OS=$(uname -s)
have() { command -v "$1" >/dev/null 2>&1; }
packages() { # names…: installs them with the system's package manager, if it knows one
  if have apt-get; then sudo apt-get update -qq </dev/null && sudo apt-get install -y -qq "$@" </dev/null
  elif have dnf; then sudo dnf install -y -q "$@" </dev/null
  elif have yum; then sudo yum install -y -q "$@" </dev/null
  else return 1; fi
}
export PATH="$HOME/.local/bin:$PATH"
case "$OS" in
  Linux) ;;
  Darwin)
    for prefix in /opt/homebrew /usr/local; do
      if [ -x "$prefix/bin/brew" ]; then export PATH="$PATH:$prefix/bin"; fi
    done
    have brew || { echo 'Install Homebrew (https://brew.sh), then run this again.' >&2; exit 1; }
    # Installs what is missing and leaves installed formulas at their versions on a re-run.
    export HOMEBREW_NO_INSTALL_UPGRADE=1
    brew install jq coreutils python </dev/null
    PYTHON_BIN="$(brew --prefix)/bin"
    [ -x "$PYTHON_BIN/python3" ] || { echo 'Homebrew python3 is missing after installation.' >&2; exit 1; }
    if [ "$AGENT" = codex ]; then
      brew install flock </dev/null
      export PATH="$(brew --prefix flock)/bin:$PATH"
    fi
    GNU_BIN="$(brew --prefix coreutils)/libexec/gnubin"
    export PATH="$GNU_BIN:$(brew --prefix jq)/bin:$PATH"
    ;;
  *) echo "Unsupported relay platform: $OS" >&2; exit 1 ;;
esac
if ! have curl || ! have jq; then
  packages curl jq || { echo "Install curl and jq, then run this again." >&2; exit 1; }
fi
if [ "$AGENT" = codex ]; then
  if ! have codex; then
    if [ "$OS" = Darwin ]; then
      brew install --cask codex </dev/null
    else
      if ! have npm; then
        echo "Codex comes from npm: install Node.js 18 or newer with npm (https://nodejs.org), then run this again." >&2
        exit 1
      fi
      npm install -g @openai/codex </dev/null || sudo npm install -g @openai/codex </dev/null
    fi
    have codex || { echo 'Codex was installed but is not on PATH. Add its bin directory and run this again.' >&2; exit 1; }
  fi
  # Sandboxed runs go inside bubblewrap. Without a working one the relay refuses them, never runs
  # them unsandboxed: what is wrong is said at the end.
  if [ "$OS" = Linux ]; then
    have bwrap || packages bubblewrap || true
    if ! have bwrap; then
      BOX=missing
    elif ! bwrap --ro-bind / / true 2>/dev/null; then
      if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ]; then BOX=apparmor; else BOX=broken; fi
    fi
  fi
elif ! have claude; then
  # Its installer from a file: piped into bash, the </dev/null that keeps it off the terminal would replace it.
  CLAUDE_SETUP=$(mktemp)
  curl -fsSL https://claude.ai/install.sh -o "$CLAUDE_SETUP"
  bash "$CLAUDE_SETUP" </dev/null
  rm -f "$CLAUDE_SETUP"
fi
# The service sees only these: where its assistant and node are, and the usual.
RUN_PATH=/usr/local/bin:/usr/bin:/bin
for tool in curl jq flock node "$AGENT"; do
  if have "$tool"; then RUN_PATH="$(dirname "$(command -v "$tool")"):$RUN_PATH"; fi
done
if [ "$OS" = Darwin ]; then
  RUN_PATH="$PYTHON_BIN:$GNU_BIN:$RUN_PATH"
fi

DIR="$HOME/.tg-relay"
mkdir -p "$DIR" && chmod 700 "$DIR"
printf 'RELAY_TOKEN=%s\nRELAY_ORIGIN=%s\nRELAY_AGENT=%s\n' "$RELAY_TOKEN" "$ORIGIN" "$AGENT" >"$DIR/env"
chmod 600 "$DIR/env"
cat >"$DIR/relay.sh" <<'RELAY'
${relayLoop(retentionDays)}RELAY
chmod 700 "$DIR/relay.sh"

if [ "$OS" = Darwin ]; then
  LABEL=dev.tg-relay
  DOMAIN="gui/$(id -u)"
  PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
  RESTART="launchctl kill SIGTERM $DOMAIN/$LABEL"
  printf -v LOGS 'tail -F %q' "$DIR/relay.log"
  mkdir -p "$HOME/Library/LaunchAgents"
  xml() { jq -rn --arg text "$1" '$text | @html | gsub("&#39;"; "&apos;")'; }
  (
    umask 077
    cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$(xml "$DIR/relay.sh")</string><string>--launch-agent</string>
  </array>
  <key>WorkingDirectory</key><string>$(xml "$HOME")</string>
  <key>EnvironmentVariables</key><dict>
    <key>HOME</key><string>$(xml "$HOME")</string>
    <key>PATH</key><string>$(xml "$RUN_PATH")</string>
  </dict>
  <key>StandardOutPath</key><string>$(xml "$DIR/relay.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$DIR/relay.log")</string>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>90</integer>
</dict></plist>
PLIST
  )
  plutil -lint "$PLIST" >/dev/null
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  launchctl enable "$DOMAIN/$LABEL"
  launchctl bootstrap "$DOMAIN" "$PLIST"
else
  RESTART='sudo systemctl restart tg-relay'
  LOGS='journalctl -u tg-relay -f'
  sudo tee /etc/systemd/system/tg-relay.service >/dev/null <<UNIT
[Unit]
Description=Telegram bot relay to Claude Code sessions and Codex
After=network-online.target
Wants=network-online.target

[Service]
User=$(id -un)
WorkingDirectory=$HOME
EnvironmentFile=$DIR/env
Environment=PATH=$RUN_PATH
ExecStart=/bin/bash $DIR/relay.sh
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT
  sudo systemctl daemon-reload
  sudo systemctl enable --now tg-relay >/dev/null
  sudo systemctl restart tg-relay
fi

echo
echo "Relay service installed. Logs: $LOGS"
if [ "$AGENT" = claude ]; then
  if ! claude auth status 2>/dev/null | grep -q '"loggedIn": true'; then
    echo "Now sign Claude Code in once: run claude, then /login. Then: $RESTART"
  else
    echo "Claude Code is signed in. After any new /login, run: $RESTART"
  fi
fi
if [ "$AGENT" = codex ]; then
  # Each run gets a sign-in of its own from the bot, under a name of the relay's: the user's own
  # Codex config is left as it is, a "telegram" server in it included.
  if codex mcp get telegram >/dev/null 2>&1; then
    echo "Your Codex config has an MCP server named telegram (an older version of this installer set it up)."
    echo "The relay no longer uses it: each run gets its own. Keep it for your own use, or: codex mcp remove telegram"
  fi
  echo
  echo "Sign Codex in once, here, if it is not yet:"
  echo "  codex login                (without a browser: codex login --device-auth)"
  echo "  For sandboxed runs, keep the login in a file: codex -c 'cli_auth_credentials_store=\"file\"' login"
  echo "  $RESTART"
fi
case "$BOX" in
  missing)
    echo
    echo "bubblewrap (bwrap) is not installed, and this could not install it. Until it is, sandboxed Codex"
    echo "runs are refused (with the sandbox policy None nothing needs it). Install it, then run this again."
    ;;
  apparmor)
    echo
    echo "bubblewrap is installed, but AppArmor keeps it from making a sandbox here"
    echo "(kernel.apparmor_restrict_unprivileged_userns=1). Until that is fixed, sandboxed Codex runs are refused."
    echo "Allow it for bwrap alone, with this profile:"
    echo
    cat <<PROFILE
sudo tee /etc/apparmor.d/bwrap >/dev/null <<'EOF'
abi <abi/4.0>,
include <tunables/global>

profile bwrap $(command -v bwrap) flags=(unconfined) {
  userns,

  include if exists <local/bwrap>
}
EOF
sudo apparmor_parser -r /etc/apparmor.d/bwrap
sudo systemctl restart tg-relay
PROFILE
    echo
    echo "(Or allow it for every program: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0)"
    ;;
  broken)
    echo
    echo "bubblewrap is installed but cannot make a sandbox here (bwrap --ro-bind / / true fails): unprivileged"
    echo "user namespaces are likely off (sysctl user.max_user_namespaces, or kernel.unprivileged_userns_clone on"
    echo "Debian). Until it works, sandboxed Codex runs are refused (with the sandbox policy None nothing needs it)."
    echo "Then: sudo systemctl restart tg-relay"
    ;;
esac
}
main "$@"
`;
}

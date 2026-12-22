#!/bin/sh
# Griffin: install or update on a Linux server with one command.
#
#   curl -fsSL https://griffin.paziresh24.com/install.sh | sh
#
# It asks how people will open Griffin, installs Docker if it is missing, starts Griffin behind HTTPS
# (a free Let's Encrypt certificate, or your CDN's) and ends with a one-time sign-in link. Running the
# same command again is the update: your answers are kept in /etc/griffin/install.conf, the database
# is copied aside first, and if the new version does not come up healthy the previous one and its
# database are put straight back.
#
# Options: flags after `sh -s --` (curl … | sh -s -- --uninstall), or variables before `sh`.
#   --yes                  GRIFFIN_YES=1            no questions: saved answers, else the defaults
#   --access MODE          GRIFFIN_ACCESS           domain | ip | proxy | local
#        domain  your domain, HTTPS from Let's Encrypt
#        ip      https://<your-ip>.sslip.io, HTTPS from Let's Encrypt (no domain needed)
#        proxy   your domain behind a CDN or reverse proxy (Cloudflare, ArvanCloud, NSIN…)
#        local   only this machine: http://127.0.0.1:3100
#   --domain NAME          GRIFFIN_DOMAIN           e.g. griffin.example.com (domain, proxy)
#   --email ADDRESS        GRIFFIN_EMAIL            optional, Let's Encrypt's expiry notices
#   --trusted-proxies L    GRIFFIN_TRUSTED_PROXIES  proxy mode: the CDN's ranges (CIDR,CIDR…) or
#                                                   cloudflare | arvancloud | nsin | any
#   --cdn-firewall on|off  GRIFFIN_CDN_FIREWALL     proxy mode with known ranges: port 443 answers only
#                                                   the CDN (default on; refreshed daily)
#   --proxy URL            GRIFFIN_PROXY            outgoing proxy (http://, https://, socks5://) when
#                                                   ghcr.io, GitHub or api.anthropic.com are blocked
#   --auto-update on|off   GRIFFIN_AUTO_UPDATE      nightly update, only while no chat is working (or by
#                                                   day when nobody uses it; at most GRIFFIN_WAIT_IDLE_MAX
#                                                   seconds of waiting for chats, default 7200)
#   --reconfigure          ask the questions again (another domain or access mode)
#   --uninstall            remove Griffin, keep its data;   --purge   delete the data too
#   GRIFFIN_PORT, GRIFFIN_BIND   local mode: port (3100) and address (127.0.0.1; 0.0.0.0 on a LAN)
#   GRIFFIN_PUBLIC_URL     local mode: the https address of your own reverse proxy in front
#   GRIFFIN_TAG            tag of both images (default latest)
#   GRIFFIN_IMAGE, GRIFFIN_BROKER_IMAGE, GRIFFIN_STATUS_IMAGE, GRIFFIN_CADDY_IMAGE   other images
#   GRIFFIN_NAME           container name (default griffin)
#   GRIFFIN_FORCE=1        update even while a chat is working (it is marked failed)
#   GRIFFIN_BROKER=off     no broker (the second container, which keeps tool secrets)
#   GRIFFIN_STATUS=off     no status page (the small container that is up when Griffin is not: /_status/)
#   ANTHROPIC_API_KEY, OPENAI_API_KEY (+ GRIFFIN_OPENAI_BASE_URL), CURSOR_API_KEY
#                          an engine key up front; otherwise the setup wizard asks in the browser
#
# GRIFFIN_INSTALLER_V2 (the nightly update keeps a copy of this file; this line marks it)

# Everything is inside functions run by the last line, so a download cut halfway runs nothing.
main() {
  set -eu
  # shellcheck disable=SC3040 # pipefail only where the shell has it (dash: no; bash, busybox: yes)
  (set -o pipefail) 2>/dev/null && set -o pipefail

  ETC=/etc/griffin
  LIB=/usr/local/lib/griffin
  INSTALL_URL=${GRIFFIN_INSTALL_URL:-https://griffin.paziresh24.com/install.sh}
  SUDO=""
  YES=${GRIFFIN_YES:-0}
  AUTO=0 UNINSTALL=0 PURGE=0 RECONFIGURE=0 WATCH=0
  A_ACCESS=${GRIFFIN_ACCESS:-} A_DOMAIN=${GRIFFIN_DOMAIN:-} A_EMAIL=${GRIFFIN_EMAIL:-}
  A_TRUSTED=${GRIFFIN_TRUSTED_PROXIES:-} A_PROXY=${GRIFFIN_PROXY:-} A_AUTO_UPDATE=${GRIFFIN_AUTO_UPDATE:-}
  A_CDN_FIREWALL=${GRIFFIN_CDN_FIREWALL:-}
  while [ $# -gt 0 ]; do
    case "$1" in
      -y|--yes) YES=1 ;;
      --auto) AUTO=1; YES=1 ;;
      --watch) WATCH=1 ;;
      --uninstall) UNINSTALL=1 ;;
      --purge) UNINSTALL=1; PURGE=1 ;;
      --reconfigure) RECONFIGURE=1 ;;
      --access) A_ACCESS=${2:-}; shift ;;
      --domain) A_DOMAIN=${2:-}; shift ;;
      --email) A_EMAIL=${2:-}; shift ;;
      --trusted-proxies) A_TRUSTED=${2:-}; shift ;;
      --proxy) A_PROXY=${2:-}; shift ;;
      --auto-update) A_AUTO_UPDATE=${2:-}; shift ;;
      --cdn-firewall) A_CDN_FIREWALL=${2:-}; shift ;;
      -h|--help) sed -n '2,37p' "$0" 2>/dev/null || echo "Options: https://github.com/paziresh24/Griffin/blob/main/docs/configuration.md#install"; return 0 ;;
      *) echo "Unknown option: $1 (see --help)" >&2; return 2 ;;
    esac
    shift
  done

  # --- how it talks -------------------------------------------------------------------------
  if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
    B=$(printf '\033[1m') DIM=$(printf '\033[2m') RED=$(printf '\033[31m') GRN=$(printf '\033[32m')
    YEL=$(printf '\033[33m') CYN=$(printf '\033[36m') R0=$(printf '\033[0m')
  else
    B="" DIM="" RED="" GRN="" YEL="" CYN="" R0=""
  fi
  case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
    *UTF-8*|*utf-8*|*UTF8*|*utf8*) OK="✓" NO="✗" BAR="│" TOP="┌─" BOT="└─" SPIN="⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏" WIDE=3 FRAMES=10 ;;
    *) OK="ok" NO="x" BAR="|" TOP="+-" BOT="+-" SPIN="|/-\\" WIDE=1 FRAMES=4 ;;
  esac
  STEP=0 SOFT=0
  SDIR=${GRIFFIN_STATUS_DIR:-/var/lib/griffin/status}
  if [ "$WATCH" = 1 ]; then watch; return 0; fi
  LOG=$(mktemp "${TMPDIR:-/tmp}/griffin-install.XXXXXX")
  TMPF=""
  trap 'rm -f "$TMPF" "$TMPF.2"' EXIT

  if [ "$AUTO" != 1 ]; then
    printf '\n%s' "$B"
    cat <<'BANNER'
    ___     _  __  __ _
   / __|_ _(_)/ _|/ _(_)_ _
  | (_ | '_| |  _|  _| | ' \
   \___|_| |_|_| |_| |_|_||_|
BANNER
    printf '%s  %sA small team of AI agents, on your own server.%s\n' "$R0" "$DIM" "$R0"
  fi

  # --- the machine ---------------------------------------------------------------------------
  [ "$(uname -s)" = Linux ] || die "This installer is for Linux servers." "On macOS or Windows, install Docker Desktop and run:
  docker run -d --name griffin -p 127.0.0.1:3100:3100 -v griffin-data:/data -v griffin-workspace:/workspace ghcr.io/paziresh24/griffin:latest"
  if [ "$(id -u)" -ne 0 ]; then
    have sudo || die "This needs root." "Run it as root, or install sudo first."
    SUDO=sudo
    # shellcheck disable=SC2024 # sudo asks for the password on the terminal
    { sudo -v </dev/tty; } 2>/dev/null || sudo -n true 2>/dev/null || die "sudo did not work for this user." "Run it as root:  curl -fsSL $INSTALL_URL | sudo sh"
  fi
  have curl || die "curl is missing." "Install it (Ubuntu/Debian: apt install curl) and run this again."

  # One run at a time: a manual run and the nightly update never overlap.
  if have flock; then
    LOCKF=/run/griffin-install.lock
    as_root sh -c "touch $LOCKF && chmod 666 $LOCKF"
    exec 9>>"$LOCKF"
    flock -n 9 || { [ "$AUTO" = 1 ] && exit 0; die "Another Griffin install or update is running right now." "Wait for it to finish, then run this again."; }
  fi

  # Saved answers first; flags and the environment win.
  ACCESS="" DOMAIN="" EMAIL="" TRUSTED="" CDN="" CDN_FIREWALL="" PROXY="" AUTO_UPDATE="" PORT="" BIND="" PUBLIC_URL=""
  IMAGE="" BROKER_IMAGE="" STATUS_IMAGE="" NAME="" BROKER="" STATUS="" CONFIGURED=0
  if as_root test -f "$ETC/install.conf"; then
    TMPF=$(mktemp); as_root cat "$ETC/install.conf" >"$TMPF"
    while IFS= read -r line; do
      key=${line%%=*} value=${line#*=}
      case "$key" in
        ACCESS) ACCESS=$value ;; DOMAIN) DOMAIN=$value ;; EMAIL) EMAIL=$value ;; TRUSTED) TRUSTED=$value ;; CDN) CDN=$value ;; CDN_FIREWALL) CDN_FIREWALL=$value ;;
        PROXY) PROXY=$value ;; AUTO_UPDATE) AUTO_UPDATE=$value ;; PORT) PORT=$value ;; BIND) BIND=$value ;;
        PUBLIC_URL) PUBLIC_URL=$value ;; IMAGE) IMAGE=$value ;; BROKER_IMAGE) BROKER_IMAGE=$value ;;
        NAME) NAME=$value ;; BROKER) BROKER=$value ;; STATUS) STATUS=$value ;; STATUS_IMAGE) STATUS_IMAGE=$value ;;
      esac
    done <"$TMPF"
    rm -f "$TMPF"
    CONFIGURED=1
  fi
  # A first-generation install (no ACCESS saved) keeps listening as it did unless someone answers anew.
  if [ "$CONFIGURED" = 1 ] && [ -z "$ACCESS" ] && ! can_ask; then ACCESS=local; fi
  # Saved before CDN was remembered: a trust-everything list is "any", anything else pasted ranges.
  if [ "$ACCESS" = proxy ] && [ -z "$CDN" ] && [ -n "$TRUSTED" ]; then case "$TRUSTED" in *0.0.0.0/0*) CDN=any ;; *) CDN=custom ;; esac; fi
  if [ "$RECONFIGURE" = 1 ]; then ACCESS="" DOMAIN="" TRUSTED="" CDN="" CDN_FIREWALL=""; fi
  [ -z "$A_ACCESS" ] || ACCESS=$A_ACCESS
  [ -z "$A_DOMAIN" ] || DOMAIN=$A_DOMAIN
  [ -z "$A_EMAIL" ] || EMAIL=$A_EMAIL
  [ -z "$A_TRUSTED" ] || { TRUSTED=$A_TRUSTED; CDN=""; }
  [ -z "$A_CDN_FIREWALL" ] || CDN_FIREWALL=$A_CDN_FIREWALL
  [ -z "$A_PROXY" ] || PROXY=$A_PROXY
  [ -z "$A_AUTO_UPDATE" ] || AUTO_UPDATE=$A_AUTO_UPDATE
  PORT=${GRIFFIN_PORT:-${PORT:-3100}}
  BIND=${GRIFFIN_BIND:-${BIND:-127.0.0.1}}
  PUBLIC_URL=${GRIFFIN_PUBLIC_URL:-$PUBLIC_URL}
  NAME=${GRIFFIN_NAME:-${NAME:-griffin}}
  TAG=${GRIFFIN_TAG:-latest}
  IMAGE=${GRIFFIN_IMAGE:-${IMAGE:-ghcr.io/paziresh24/griffin:$TAG}}
  BROKER_IMAGE=${GRIFFIN_BROKER_IMAGE:-${BROKER_IMAGE:-ghcr.io/paziresh24/griffin-broker:$TAG}}
  STATUS_IMAGE=${GRIFFIN_STATUS_IMAGE:-${STATUS_IMAGE:-ghcr.io/paziresh24/griffin-status:$TAG}}
  if [ -n "${GRIFFIN_TAG:-}" ]; then
    [ -n "${GRIFFIN_IMAGE:-}" ] || IMAGE=ghcr.io/paziresh24/griffin:$TAG
    [ -n "${GRIFFIN_BROKER_IMAGE:-}" ] || BROKER_IMAGE=ghcr.io/paziresh24/griffin-broker:$TAG
    [ -n "${GRIFFIN_STATUS_IMAGE:-}" ] || STATUS_IMAGE=ghcr.io/paziresh24/griffin-status:$TAG
  fi
  CADDY_IMAGE=${GRIFFIN_CADDY_IMAGE:-caddy:2-alpine}
  BROKER=${GRIFFIN_BROKER:-${BROKER:-on}}
  case "$BROKER" in off|0|no|false) BROKER=off ;; *) BROKER=on ;; esac
  STATUS=${GRIFFIN_STATUS:-${STATUS:-on}}
  case "$STATUS" in off|0|no|false) STATUS=off ;; *) STATUS=on ;; esac
  FORCE=${GRIFFIN_FORCE:-0}
  BNAME="$NAME-broker" CNAME="$NAME-caddy" SNAME="$NAME-status" NET=griffin
  case "$PORT" in ''|*[!0-9]*) die "GRIFFIN_PORT must be a number." ;; esac

  if [ "$UNINSTALL" = 1 ]; then
    uninstall
    return 0
  fi

  step "Checking this server"
  ARCH=$(uname -m)
  case "$ARCH" in
    x86_64|amd64|aarch64|arm64) ;;
    *) die "This CPU ($ARCH) is not supported." "Griffin runs on x86_64 and arm64 servers." ;;
  esac
  free_kb=$(df -Pk /var/lib 2>/dev/null | awk 'NR==2 {print $4}' || true)
  if [ -n "$free_kb" ] && [ "$free_kb" -lt 3000000 ]; then
    die "Less than 3 GB free on /var/lib (Docker keeps Griffin there)." "Free some space and run this again."
  fi
  mem_kb=$(awk '/MemTotal/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)
  [ "${mem_kb:-0}" -ge 900000 ] || warn "Less than 1 GB of memory; Griffin may be slow."
  # shellcheck disable=SC1091
  say_ok "$(. /etc/os-release 2>/dev/null && printf '%s' "${PRETTY_NAME:-Linux}" || echo Linux), $ARCH, $((mem_kb / 1000000)) GB memory, $((${free_kb:-0} / 1000000)) GB free disk"

  if [ -n "$PROXY" ]; then use_proxy; fi

  # This server's public IPv4 address as the internet sees it (also behind 1:1 NAT).
  PUBLIC_IP=""
  for u in https://api.ipify.org https://ifconfig.me/ip https://icanhazip.com; do
    PUBLIC_IP=$(curl -4 -fsS --noproxy '*' --max-time 5 "$u" 2>/dev/null | tr -d ' \r\n' || true)
    case "$PUBLIC_IP" in *[!0-9.]*|'') PUBLIC_IP="" ;; *.*.*.*) break ;; *) PUBLIC_IP="" ;; esac
  done
  if [ -n "$PUBLIC_IP" ]; then say_ok "Public address $PUBLIC_IP"; else [ "$AUTO" = 1 ] || note "No public IPv4 address found (a private network, or no internet)"; fi

  # --- Docker --------------------------------------------------------------------------------
  step "Docker"
  if ! have docker; then
    if ! run "Installing Docker (a few minutes)" install_docker || ! have docker; then
      die "Docker did not install." "Install Docker yourself (https://docs.docker.com/engine/install/) and run this again."
    fi
  fi
  if ! D info >/dev/null 2>&1; then
    run "Starting Docker" start_docker || die "Docker is installed but does not start." "Check:  sudo systemctl status docker"
  fi
  say_ok "Docker $(D version --format '{{.Server.Version}}' 2>/dev/null || echo '?') is running"

  # --- how people reach it ---------------------------------------------------------------------
  [ "$AUTO" = 1 ] || { step "How people will open Griffin"; choose_access; }
  case "$ACCESS" in domain|ip|proxy|local) ;; *) die "Unknown access mode: $ACCESS" "Use one of: domain, ip, proxy, local." ;; esac
  if [ "$ACCESS" = ip ] && [ -n "$PUBLIC_IP" ]; then DOMAIN=$(printf '%s' "$PUBLIC_IP" | tr . -).sslip.io; fi
  DOMAIN=$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]' | sed 's|^https*://||; s|/.*$||')
  case "$ACCESS" in
    domain|proxy) [ -n "$DOMAIN" ] || die "This access mode needs a domain." "Run again with --domain griffin.example.com (or without --yes to be asked)." ;;
    ip) [ -n "$DOMAIN" ] || die "No public IPv4 address was found, so there is no sslip.io name." "Use your own domain (--access domain) or local mode (--access local)." ;;
  esac
  case "$DOMAIN" in *[!a-z0-9.-]*) die "\"$DOMAIN\" is not a domain name." "Give only the name, like griffin.example.com." ;; esac
  if [ "$ACCESS" = proxy ]; then
    case "$TRUSTED" in *[!0-9a-fA-F.:/,]*|'') die "The CDN's addresses must be IP ranges separated by commas (got: $TRUSTED)." "Example: --trusted-proxies 173.245.48.0/20,2400:cb00::/32  (or cloudflare, arvancloud, any)" ;; esac
  fi
  if [ "$ACCESS" = local ]; then
    URL=$PUBLIC_URL
    if [ -z "$URL" ] && [ "$BIND" = 127.0.0.1 ]; then URL="http://127.0.0.1:$PORT"
    elif [ -z "$URL" ]; then
      lan_ip=$(ip -4 -o route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)
      URL="http://${lan_ip:-$BIND}:$PORT"
    fi
  else
    URL="https://$DOMAIN"
    PUBLIC_URL=$URL
  fi
  # The status page: under /_status/ behind Caddy; in local mode on its own port beside Griffin's.
  if [ "$ACCESS" = local ]; then STATUS_URL="$(printf '%s' "$URL" | sed 's|:[0-9]*$||'):${GRIFFIN_STATUS_PORT:-3199}/"; else STATUS_URL="$URL/_status/"; fi
  if [ -z "$AUTO_UPDATE" ]; then
    if can_ask && ! yesno "Update Griffin automatically at night, only while nobody is using it?" Y; then AUTO_UPDATE=off; else AUTO_UPDATE=on; fi
  fi
  case "$AUTO_UPDATE" in on|1|yes|true) AUTO_UPDATE=on ;; *) AUTO_UPDATE=off ;; esac
  [ "$AUTO" = 1 ] || check_egress

  # A proxy on this machine's loopback is reachable from the containers only on the host network.
  HOSTNET=0
  case "$PROXY" in *://127.*|*://localhost*|*://\[::1\]*) HOSTNET=1 ;; esac

  # --- images --------------------------------------------------------------------------------
  step "Downloading Griffin"
  BUILT=0
  case "$ARCH" in
    aarch64|arm64)
      if [ "$IMAGE" = "ghcr.io/paziresh24/griffin:$TAG" ]; then
        IMAGE=griffin-app:local BROKER_IMAGE=griffin-broker:local BUILT=1
        run "Building Griffin for $ARCH from source (10-20 minutes)" D build -q --target app -t "$IMAGE" "https://github.com/paziresh24/Griffin.git#main" \
          || die "The build did not finish." "If GitHub or npm is blocked here, run again with an outgoing proxy:  --proxy http://<host>:<port>"
        if [ "$BROKER" = on ]; then
          run "Building the broker" D build -q --target broker -t "$BROKER_IMAGE" "https://github.com/paziresh24/Griffin.git#main" \
            || { warn "The broker did not build; Griffin runs without it (tool secrets stay off)."; BROKER=off; }
        fi
      fi
      ;;
  esac
  if [ "$BUILT" = 0 ]; then
    fetch_image "$IMAGE" "Griffin" || die "Griffin's image could not be downloaded ($IMAGE)." "$(pull_help)"
    if [ "$BROKER" = on ] && ! fetch_image "$BROKER_IMAGE" "the broker"; then
      warn "The broker's image could not be downloaded; Griffin runs without it (tool secrets stay off)."
      BROKER=off
    fi
  fi
  if [ "$STATUS" = on ] && [ "$BUILT" = 0 ] && ! fetch_image "$STATUS_IMAGE" "the status page"; then
    warn "The status page's image could not be downloaded; Griffin runs without it."
    STATUS=off
  elif [ "$STATUS" = on ] && [ "$BUILT" = 1 ]; then
    STATUS_IMAGE=griffin-status:local
    run "Building the status page" D build -q --target status -t "$STATUS_IMAGE" "https://github.com/paziresh24/Griffin.git#main" \
      || { warn "The status page did not build; Griffin runs without it."; STATUS=off; }
  fi
  if [ "$ACCESS" != local ]; then
    fetch_image "$CADDY_IMAGE" "the HTTPS server (Caddy)" || die "The HTTPS server's image could not be downloaded ($CADDY_IMAGE)." "$(pull_help)"
  fi

  # --- Griffin -------------------------------------------------------------------------------
  step "Starting Griffin"
  as_root mkdir -p "$ETC"
  as_root chmod 700 "$ETC"
  if [ "$HOSTNET" = 1 ]; then SUBNET="127.0.0.1,::1"
  else
    D network inspect "$NET" >/dev/null 2>&1 || D network create "$NET" >>"$LOG" 2>&1 || die "Docker could not create the network \"$NET\"."
    SUBNET=$(D network inspect -f '{{range .IPAM.Config}}{{.Subnet}},{{end}}' "$NET" | sed 's/,$//')
  fi
  write_env
  if [ "$STATUS" = on ]; then update_status; else D rm -f "$SNAME" >/dev/null 2>&1 || true; fi
  APP_SPEC=$( (D image inspect -f '{{.Id}}' "$IMAGE"; as_root cat "$ETC/griffin.env"; echo "$HOSTNET $ACCESS $BIND $PORT $STATUS") | sha)
  update_app
  if [ "$BROKER" = on ]; then update_broker; else D rm -f "$BNAME" >/dev/null 2>&1 || true; fi

  # --- HTTPS ---------------------------------------------------------------------------------
  if [ "$ACCESS" = local ]; then
    D rm -f "$CNAME" >/dev/null 2>&1 || true
  else
    step "HTTPS for $DOMAIN"
    update_caddy
  fi

  cdn_firewall

  # --- nightly update, and remember ----------------------------------------------------------
  step "Finishing"
  [ "$AUTO" = 1 ] || setup_timer
  [ "$AUTO" = 1 ] || setup_watch
  OWN_URL=""
  [ "$ACCESS" != local ] || OWN_URL=$PUBLIC_URL
  printf 'ACCESS=%s\nDOMAIN=%s\nEMAIL=%s\nTRUSTED=%s\nCDN=%s\nCDN_FIREWALL=%s\nPROXY=%s\nAUTO_UPDATE=%s\nPORT=%s\nBIND=%s\nPUBLIC_URL=%s\nIMAGE=%s\nBROKER_IMAGE=%s\nNAME=%s\nBROKER=%s\nSTATUS=%s\nSTATUS_IMAGE=%s\n' \
    "$ACCESS" "$DOMAIN" "$EMAIL" "$TRUSTED" "$CDN" "$CDN_FIREWALL" "$PROXY" "$AUTO_UPDATE" "$PORT" "$BIND" \
    "$OWN_URL" "$IMAGE" "$BROKER_IMAGE" "$NAME" "$BROKER" "$STATUS" "$STATUS_IMAGE" | put 600 "$ETC/install.conf"
  D image prune -f --filter "label=org.opencontainers.image.source=https://github.com/paziresh24/Griffin" >/dev/null 2>&1 || true
  if [ "$AUTO" = 1 ]; then rm -f "$LOG"; return 0; fi
  say_ok "Settings saved in $ETC/install.conf"
  summary
}

# ============================================================================================
# Helpers (they share main's variables).

step() { [ "$AUTO" = 1 ] && return 0; STEP=$((STEP + 1)); printf '\n%s%s.%s %s%s%s\n' "$CYN" "$STEP" "$R0" "$B" "$*" "$R0"; }
ok() { printf '  %s%s%s %s\n' "$GRN" "$OK" "$R0" "$*"; }
say_ok() { [ "$AUTO" = 1 ] || ok "$@"; }
note() { printf '    %s%s%s\n' "$DIM" "$*" "$R0"; }
warn() { printf '  %s!%s %s\n' "$YEL" "$R0" "$*" >&2; }
# die "what went wrong" ["how to fix it"]
die() {
  printf '\n  %s%s %s%s\n' "$RED" "$NO" "$1" "$R0" >&2
  [ -z "${2:-}" ] || printf '\n%s\n' "$2" | sed 's/^/    /' >&2
  printf '\n    %sThe full log: %s%s\n\n' "$DIM" "$LOG" "$R0" >&2
  exit 1
}
have() { command -v "$1" >/dev/null 2>&1; }
# run "label" command…: the output goes to the log; a spinner while it works, then ✓ or ✗.
run() {
  _label=$1; shift
  printf '\n## %s\n' "$_label" >>"$LOG"
  if [ -t 1 ]; then
    "$@" >>"$LOG" 2>&1 &
    _pid=$! _n=0
    while kill -0 "$_pid" 2>/dev/null; do
      _c=$(printf '%s' "$SPIN" | cut -c$((_n * WIDE + 1))-$((_n * WIDE + WIDE)))
      printf '\r  %s%s%s %s ' "$CYN" "$_c" "$R0" "$_label"
      _n=$(((_n + 1) % FRAMES))
      sleep 0.15 2>/dev/null || sleep 1
    done
    printf '\r\033[K'
    if wait "$_pid"; then ok "$_label"; return 0; fi
  elif "$@" >>"$LOG" 2>&1; then
    ok "$_label"; return 0
  fi
  [ "${SOFT:-0}" = 1 ] || printf '  %s%s%s %s\n' "$RED" "$NO" "$R0" "$_label"
  return 1
}
# Questions come from the terminal, even under `curl | sh` (stdin is the script there).
can_ask() { [ "$YES" != 1 ] && { : </dev/tty; } 2>/dev/null; }
ask() { # ask VAR "question" "default"
  if [ -n "${3:-}" ]; then printf '  %s?%s %s %s[%s]%s ' "$CYN" "$R0" "$2" "$DIM" "$3" "$R0" >/dev/tty
  else printf '  %s?%s %s ' "$CYN" "$R0" "$2" >/dev/tty; fi
  IFS= read -r _reply </dev/tty || _reply=""
  [ -n "$_reply" ] || _reply=${3:-}
  eval "$1=\$_reply"
}
yesno() { # yesno "question" Y|N → 0 for yes
  _yn=""
  if [ "$2" = Y ]; then ask _yn "$1" "Y/n"; else ask _yn "$1" "y/N"; fi
  case "$_yn" in Y/n|[Yy]*) return 0 ;; *) return 1 ;; esac
}
# sudo drops the environment; the proxy has to reach apt, curl and the Docker installer.
as_root() { if [ -n "$SUDO" ]; then sudo --preserve-env=http_proxy,https_proxy,HTTP_PROXY,HTTPS_PROXY,no_proxy,NO_PROXY "$@"; else "$@"; fi; }
D() { as_root docker "$@"; }
put() { # put MODE FILE: stdin → FILE (root-owned), written whole
  TMPF=$(mktemp); cat >"$TMPF"
  as_root install -m "$1" -o root -g root "$TMPF" "$2"; rm -f "$TMPF"
}
sha() { sha256sum | cut -c1-16; }
use_proxy() {
  case "$PROXY" in http://*|https://*|socks5://*|socks5h://*) ;; *) die "The proxy must start with http://, https:// or socks5:// (got: $PROXY)." ;; esac
  export http_proxy="$PROXY" https_proxy="$PROXY" HTTP_PROXY="$PROXY" HTTPS_PROXY="$PROXY"
  export no_proxy="localhost,127.0.0.1,::1" NO_PROXY="localhost,127.0.0.1,::1"
  say_ok "Outgoing traffic goes through $(printf '%s' "$PROXY" | sed 's|//[^@]*@|//***@|')"
}

# ============================================================================================
# Steps.

install_docker() {
  # The official script first; it is refused from some regions (403), so the distribution's own
  # package is the fallback.
  if curl -fsSL --max-time 60 https://get.docker.com -o /tmp/get-docker.sh && as_root sh /tmp/get-docker.sh; then
    rm -f /tmp/get-docker.sh
    start_docker
    return
  fi
  rm -f /tmp/get-docker.sh
  echo "the official Docker installer did not work; trying this system's package."
  if have apt-get; then
    as_root rm -f /etc/apt/sources.list.d/docker.list /etc/apt/sources.list.d/docker.sources
    as_root env DEBIAN_FRONTEND=noninteractive apt-get update -qq || true
    as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io ca-certificates curl
  elif have dnf; then as_root dnf install -y -q moby-engine || as_root dnf install -y -q docker
  elif have yum; then as_root yum install -y -q docker
  elif have zypper; then as_root zypper --non-interactive install docker
  elif have pacman; then as_root pacman -Sy --noconfirm docker
  elif have apk; then as_root apk add --no-cache docker
  else return 1
  fi
  start_docker
}

start_docker() {
  if have systemctl && [ -d /run/systemd/system ]; then
    as_root systemctl enable --now docker || as_root systemctl start docker
  elif have rc-service; then
    as_root rc-update add docker default || true
    as_root rc-service docker start
  elif have service; then
    as_root service docker start
  else
    return 1
  fi
  _i=0
  while [ $_i -lt 30 ]; do D info >/dev/null 2>&1 && return 0; _i=$((_i + 1)); sleep 1; done
  return 1
}

choose_access() {
  if [ -z "$ACCESS" ]; then
    if [ -n "$DOMAIN" ]; then ACCESS=domain
    elif ! can_ask; then if [ -n "$PUBLIC_IP" ]; then ACCESS=ip; else ACCESS=local; fi
    else
      _def=4 _sslip="an sslip.io name (needs a public IP; none was found)"
      if [ -n "$PUBLIC_IP" ]; then _def=2 _sslip="https://$(printf '%s' "$PUBLIC_IP" | tr . -).sslip.io"; fi
      printf '\n    %s1%s  My own domain, like griffin.example.com      %sfree HTTPS certificate%s\n' "$B" "$R0" "$DIM" "$R0"
      printf '    %s2%s  No domain yet: %s   %sfree HTTPS certificate%s\n' "$B" "$R0" "$_sslip" "$DIM" "$R0"
      printf '    %s3%s  My domain is behind a CDN or proxy           %sCloudflare, ArvanCloud, NSIN…%s\n' "$B" "$R0" "$DIM" "$R0"
      printf '    %s4%s  Only on this computer                        %shttp://127.0.0.1:%s%s\n\n' "$B" "$R0" "$DIM" "$PORT" "$R0"
      _pick=""
      while [ -z "$ACCESS" ]; do
        ask _pick "How will people open Griffin?" "$_def"
        case "$_pick" in
          1) ACCESS=domain ;; 3) ACCESS=proxy ;; 4) ACCESS=local ;;
          2) if [ -n "$PUBLIC_IP" ]; then ACCESS=ip; else printf '    This server has no public IP; choose 1, 3 or 4.\n' >/dev/tty; fi ;;
          *) printf '    Please type 1, 2, 3 or 4.\n' >/dev/tty ;;
        esac
      done
    fi
  fi
  if [ "$ACCESS" = domain ] || [ "$ACCESS" = proxy ]; then
    while [ -z "$DOMAIN" ] && can_ask; do ask DOMAIN "Domain name (like griffin.example.com):" ""; done
  fi
  if [ "$ACCESS" = domain ]; then
    if [ -z "$EMAIL" ] && [ "$CONFIGURED" = 0 ] && can_ask; then ask EMAIL "Email for certificate notices (optional, Enter skips):" ""; fi
    check_dns
  fi
  if [ "$ACCESS" = proxy ] && [ -z "$TRUSTED" ]; then
    _cdn=5
    if can_ask; then
      printf '\n    Which CDN or proxy is in front?  %sGriffin needs its addresses to see who really signs in.%s\n' "$DIM" "$R0"
      printf '    %s1%s  Cloudflare\n    %s2%s  ArvanCloud\n    %s3%s  NSIN\n    %s4%s  Another one: I will paste its IP ranges\n    %s5%s  Another one: I do not know its ranges\n\n' "$B" "$R0" "$B" "$R0" "$B" "$R0" "$B" "$R0" "$B" "$R0"
      ask _cdn "Which one?" "5"
    fi
    case "$_cdn" in
      1) TRUSTED=cloudflare ;; 2) TRUSTED=arvancloud ;; 3) TRUSTED=nsin ;;
      4) while [ -z "$TRUSTED" ]; do ask TRUSTED "IP ranges, separated by commas (like 173.245.48.0/20,2400:cb00::/32):" ""; done ;;
      *) TRUSTED=any ;;
    esac
  fi
  if [ "$ACCESS" = proxy ]; then
    case "$TRUSTED" in
      cloudflare|arvancloud|nsin)
        CDN=$TRUSTED
        TRUSTED=$(cdn_ranges "$(cdn_urls "$CDN")" | tr '\n' ',' | sed 's/,$//')
        [ -n "$TRUSTED" ] || die "$(cdn_label "$CDN")'s address list could not be downloaded ($(cdn_urls "$CDN"))." "Run again with --trusted-proxies <ranges>, or --trusted-proxies any." ;;
      any)
        CDN=any
        TRUSTED="0.0.0.0/0,::/0"
        note "Every address may say who the visitor is. Someone who reaches this server directly (not through"
        note "the CDN) could then dodge the per-address sign-in limit; the overall limit still holds. Better:"
        note "allow port 443 only from the CDN in your firewall, or re-run with --trusted-proxies <ranges>." ;;
      *) [ -n "$CDN" ] || CDN=custom ;;
    esac
    # Known ranges: port 443 can answer only the CDN (asked once; default yes).
    if [ "$CDN" != any ] && [ -z "$CDN_FIREWALL" ]; then
      if can_ask && ! yesno "Let only $(cdn_label "$CDN")'s addresses reach port 443 on this server (recommended)?" Y; then CDN_FIREWALL=off; else CDN_FIREWALL=on; fi
    fi
  fi
  case "$ACCESS" in
    domain) ok "https://$DOMAIN, with a free Let's Encrypt certificate" ;;
    ip) ok "https://$(printf '%s' "$PUBLIC_IP" | tr . -).sslip.io, with a free Let's Encrypt certificate" ;;
    proxy) ok "https://$DOMAIN through your CDN; this server answers it on port 443"
      note "In the CDN, send $DOMAIN to ${PUBLIC_IP:-this server} on port 443 over HTTPS, without checking the"
      note "origin's certificate (Cloudflare: SSL mode \"Full\")." ;;
    local) ok "Only on this machine, port $PORT" ;;
  esac
}

# The domain must point here before Let's Encrypt can issue its certificate.
check_dns() {
  [ -n "$PUBLIC_IP" ] || return 0
  _a=$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' || true)
  case " $_a " in *" $PUBLIC_IP "*) ok "$DOMAIN points to this server"; return 0 ;; esac
  if [ -z "$_a" ]; then
    _why="$DOMAIN does not resolve yet."
    _fix="At your DNS provider, add an A record:  $DOMAIN  ->  $PUBLIC_IP
DNS changes can take a few minutes. Then run this command again."
  else
    _why="$DOMAIN points to ${_a% }, not to this server ($PUBLIC_IP)."
    _fix="If it is behind a CDN or proxy (Cloudflare's orange cloud, ArvanCloud, NSIN…), choose option 3.
Otherwise change its A record to $PUBLIC_IP and run this command again."
  fi
  warn "$_why"
  if can_ask; then
    if [ -n "$_a" ] && yesno "Is $DOMAIN behind a CDN or proxy (switch to that mode)?" Y; then ACCESS=proxy; return 0; fi
    if yesno "Continue anyway (the certificate fails until DNS is right)?" N; then return 0; fi
  fi
  die "$_why" "$_fix"
}

# Can this server reach what it needs? If not, offer an outgoing proxy.
check_egress() {
  _bad=""
  for _h in ghcr.io api.anthropic.com; do
    _code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 8 "https://$_h/" 2>/dev/null || true)
    case "$_code" in ''|000) _bad="$_bad $_h" ;; esac
  done
  if [ -z "$_bad" ]; then ok "This server reaches ghcr.io and api.anthropic.com"; return 0; fi
  warn "This server cannot reach:$_bad"
  if [ -z "$PROXY" ] && can_ask; then
    note "Some regions block them. An outgoing proxy (http://, https:// or socks5://) fixes it; Enter skips."
    ask PROXY "Proxy URL:" ""
    if [ -n "$PROXY" ]; then use_proxy; fi
  fi
  return 0
}

# A CDN's published address lists, and its name.
cdn_urls() {
  case "$1" in
    cloudflare) echo "https://www.cloudflare.com/ips-v4 https://www.cloudflare.com/ips-v6" ;;
    arvancloud) echo "https://www.arvancloud.ir/en/ips.txt" ;;
    nsin) echo "https://nsin.ir/ips.txt" ;;
  esac
}
cdn_label() { case "$1" in cloudflare) echo Cloudflare ;; arvancloud) echo ArvanCloud ;; nsin) echo NSIN ;; *) echo "the CDN" ;; esac; }
# cdn_ranges "URL…": one CIDR per line, from every list (anything that is not a CIDR is dropped).
cdn_ranges() {
  for _u in $1; do curl -fsS --max-time 15 "$_u" 2>/dev/null || true; echo; done | tr -s ' ,\r' '\n' | grep -E '^[0-9a-fA-F.:]+/[0-9]+$' || true
}

pull_help() {
  if [ -n "$PROXY" ]; then echo "Check that the proxy works:  curl -x '$PROXY' -I https://ghcr.io"
  else echo "If this server is in a region that blocks ghcr.io, run again with an outgoing proxy:
  curl -fsSL $INSTALL_URL | sh -s -- --proxy http://<host>:<port>"; fi
}

# Docker pulls through its daemon, which does not see this shell's proxy.
docker_proxy() {
  have systemctl && [ -d /run/systemd/system ] || return 1
  _conf=/etc/systemd/system/docker.service.d/griffin-proxy.conf
  _want=$(printf '[Service]\nEnvironment="HTTP_PROXY=%s" "HTTPS_PROXY=%s" "NO_PROXY=localhost,127.0.0.1,::1"' "$PROXY" "$PROXY")
  # Already pointed there: the pull that just failed went through it, a restart would not help.
  [ "$(as_root cat "$_conf" 2>/dev/null || true)" != "$_want" ] || return 1
  as_root mkdir -p /etc/systemd/system/docker.service.d
  printf '%s\n' "$_want" | put 644 "$_conf"
  as_root systemctl daemon-reload
  as_root systemctl restart docker
  start_docker
}

pull() { # pull IMAGE TRIES
  _t=1
  while [ $_t -le "$2" ]; do
    D pull -q "$1" && return 0
    [ $_t -ge "$2" ] || sleep $((_t * 3))
    _t=$((_t + 1))
  done
  return 1
}

# fetch_image IMAGE LABEL: pull (through the daemon proxy if needed); an image that exists only on
# this machine (a local test build) is used as it is.
fetch_image() {
  _have=0
  D image inspect "$1" >/dev/null 2>&1 && _have=1
  SOFT=$_have
  if run "Downloading $2  $DIM$1$R0" pull "$1" $((3 - 2 * _have)); then SOFT=0; return 0; fi
  SOFT=0
  if [ -n "$PROXY" ] && run "Pointing Docker's downloads at the proxy (restarts Docker)" docker_proxy \
    && run "Downloading $2 through the proxy" pull "$1" 3; then return 0; fi
  if [ "$_have" = 1 ]; then ok "Using $2 already on this machine  $DIM$1$R0"; return 0; fi
  return 1
}

# The container's environment, mode 600. Keys the installer manages are rewritten; anything else
# (engine keys, settings added by hand) is kept.
write_env() {
  TMPF=$(mktemp); chmod 600 "$TMPF"
  if as_root test -f "$ETC/griffin.env"; then
    as_root cat "$ETC/griffin.env" | grep -Ev '^(GRIFFIN_PROXY|GRIFFIN_PUBLIC_URL|GRIFFIN_TRUSTED_PROXIES|GRIFFIN_STATUS_URL|HTTPS_PROXY|HTTP_PROXY|NO_PROXY)=' >"$TMPF" || true
  fi
  [ -z "$PUBLIC_URL" ] || printf 'GRIFFIN_PUBLIC_URL=%s\n' "$PUBLIC_URL" >>"$TMPF"
  # Where the web app sends people when it cannot reach Griffin (the status page).
  [ "$STATUS" != on ] || printf 'GRIFFIN_STATUS_URL=%s\n' "$STATUS_URL" >>"$TMPF"
  # Caddy is the proxy in front (its network); behind a CDN, the CDN's edges too.
  if [ "$ACCESS" = proxy ]; then printf 'GRIFFIN_TRUSTED_PROXIES=%s,%s\n' "$SUBNET" "$TRUSTED" >>"$TMPF"
  elif [ "$ACCESS" != local ]; then printf 'GRIFFIN_TRUSTED_PROXIES=%s\n' "$SUBNET" >>"$TMPF"; fi
  if [ -n "$PROXY" ]; then
    printf 'HTTPS_PROXY=%s\nHTTP_PROXY=%s\nNO_PROXY=localhost,127.0.0.1,::1,%s,%s,%s\n' "$PROXY" "$PROXY" "$NAME" "$CNAME" "$SNAME" >>"$TMPF"
  fi
  for _v in ANTHROPIC_API_KEY OPENAI_API_KEY GRIFFIN_OPENAI_BASE_URL CURSOR_API_KEY GRIFFIN_DEMO; do
    eval "_val=\${$_v:-}"
    if [ -n "$_val" ]; then
      grep -v "^$_v=" "$TMPF" >"$TMPF.2" || true
      mv -f "$TMPF.2" "$TMPF"
      printf '%s=%s\n' "$_v" "$_val" >>"$TMPF"
    fi
  done
  as_root install -m 600 -o root -g root "$TMPF" "$ETC/griffin.env"
  rm -f "$TMPF"
}

# /healthz, asked from inside the container (works with or without a port on the host).
healthz() {
  D exec "$1" node -e 'const h=process.env.HOST;fetch("http://"+(h&&h!=="0.0.0.0"&&h!=="::"?h:"127.0.0.1")+":"+(process.env.PORT||3100)+"/healthz",{signal:AbortSignal.timeout(10000)}).then(r=>r.text()).then(t=>process.stdout.write(t),()=>process.exit(1))' 2>/dev/null
}
# Running, and not in a crash loop (a restarting container also reports Running).
running() { [ "$(D container inspect -f '{{.State.Running}} {{.State.Restarting}}' "$1" 2>/dev/null)" = "true false" ]; }
spec_of() { D container inspect -f '{{index .Config.Labels "griffin.spec"}}' "$1" 2>/dev/null || true; }
wait_healthy() {
  _i=0
  while [ $_i -lt 150 ]; do
    healthz "$NAME" | grep -q '"ok":true' && return 0
    running "$NAME" || return 1
    sleep 2; _i=$((_i + 1))
  done
  return 1
}

run_app() {
  set -- -d --name "$NAME" --restart unless-stopped --label "griffin.spec=$APP_SPEC" \
    --env-file "$ETC/griffin.env" -v griffin-data:/data -v griffin-workspace:/workspace -v griffin-run:/run/griffin \
    --log-opt max-size=20m --log-opt max-file=3
  # The folder it shares with the status page (owner.sha256, watchdog.key), inside its data folder.
  [ "$STATUS" != on ] || set -- "$@" -v "$SDIR:/data/status"
  if [ "$HOSTNET" = 1 ]; then
    set -- "$@" --network host -e "PORT=$PORT"
    if [ "$ACCESS" = local ]; then set -- "$@" -e "HOST=$BIND"; else set -- "$@" -e HOST=127.0.0.1; fi
  else
    set -- "$@" --network "$NET" --add-host=host.docker.internal:host-gateway
    [ "$ACCESS" != local ] || set -- "$@" -p "$BIND:$PORT:3100"
  fi
  D run "$@" "$IMAGE"
}

# The database files, copied aside inside the data volume before a new version migrates them.
# shellcheck disable=SC2016 # $f expands in the container's shell
db_copy() { # db_copy save|restore
  if [ "$1" = save ]; then
    _cmd='set -e; rm -rf /data/.pre-update; mkdir -p /data/.pre-update; for f in /data/griffin.sqlite /data/griffin.sqlite-wal /data/griffin.sqlite-shm; do if [ -f "$f" ]; then cp -p "$f" /data/.pre-update/; fi; done'
  else
    _cmd='set -e; [ -d /data/.pre-update ]; rm -f /data/griffin.sqlite-wal /data/griffin.sqlite-shm; for f in /data/.pre-update/*; do if [ -f "$f" ]; then cp -p "$f" /data/; fi; done'
  fi
  D run --rm --user 0 --entrypoint sh --network none -v griffin-data:/data "$IMAGE" -c "$_cmd"
}

update_app() {
  if ! D container inspect "$NAME" >/dev/null 2>&1; then
    run "Starting Griffin" run_app || die "Griffin's container did not start." "See:  sudo docker logs $NAME"
    if ! run "Waiting for Griffin to answer" wait_healthy; then
      D logs --tail 60 "$NAME" >>"$LOG" 2>&1 || true
      die "Griffin started but does not answer." "Its log:  sudo docker logs $NAME"
    fi
    return 0
  fi
  if running "$NAME" && [ "$(spec_of "$NAME")" = "$APP_SPEC" ] && healthz "$NAME" | grep -q '"ok":true'; then
    say_ok "Griffin is up to date and running"
    return 0
  fi
  # An update. Never under someone mid-conversation: /healthz workingRuns (a chat parked on a
  # question to a person does not count).
  if running "$NAME" && [ "$FORCE" != 1 ]; then
    _waited=0 _max=${GRIFFIN_WAIT_IDLE:-600}
    while :; do
      _w=$(healthz "$NAME" | sed -n 's/.*"workingRuns":\([0-9]*\).*/\1/p' || true)
      [ "${_w:-0}" = 0 ] && break
      # Unattended: wait (the minute watcher retries as soon as no chat works), but never longer than the cap.
      if [ "$AUTO" = 1 ]; then
        _since=$(ustate_field since)
        [ "$(ustate_field state)" = waiting ] && [ -n "$_since" ] || _since=$(date +%s)
        if [ "$(idle_decision "$_w" "$_since" "$(date +%s)" "${GRIFFIN_WAIT_IDLE_MAX:-7200}")" = force ]; then
          ulog "installing anyway: $_w chat(s) still working after $((($(date +%s) - _since) / 60)) minutes of waiting (they are marked failed)"
          break
        fi
        ustate waiting "$_since" "$_w"
        ulog "update waits: $_w chat(s) working"
        echo "griffin: $_w chat(s) working; the update waits (the watcher retries every minute)."
        exit 0
      fi
      [ "$_waited" != 0 ] || note "A chat is working; waiting for it to finish (up to $((_max / 60)) minutes; GRIFFIN_FORCE=1 skips this)"
      [ "$_waited" -lt "$_max" ] || die "Chats are still working after $((_max / 60)) minutes." "Run again later, or with GRIFFIN_FORCE=1 (the working chats are marked failed)."
      sleep 10; _waited=$((_waited + 10))
    done
  fi
  D rm -f "$NAME-previous" >/dev/null 2>&1 || true
  ustate installing "$(date +%s)" 0
  ulog "installing $IMAGE"
  run "Stopping the running version" D stop -t 30 "$NAME" || true
  D rename "$NAME" "$NAME-previous"
  if ! run "Copying the database aside" db_copy save; then
    D rename "$NAME-previous" "$NAME"
    D start "$NAME" >/dev/null 2>&1 || true
    die "The database could not be copied aside (is the disk full?), so nothing was changed." "Free some space and run this again."
  fi
  if run "Starting the new version" run_app && run "Waiting for it to answer" wait_healthy; then
    D rm -f "$NAME-previous" >/dev/null
    ustate idle "$(date +%s)" 0
    ulog "installed $(healthz "$NAME" | sed -n 's/.*"commit":"\([^"]*\)".*/\1/p' | cut -c1-12)"
    return 0
  fi
  D logs --tail 60 "$NAME" >>"$LOG" 2>&1 || true
  D rm -f "$NAME" >/dev/null 2>&1 || true
  run "Putting the database back" db_copy restore || warn "The database copy is in the griffin-data volume, folder .pre-update."
  D rename "$NAME-previous" "$NAME"
  run "Starting the previous version again" D start "$NAME" || true
  ustate failed "$(date +%s)" 0
  ulog "the new version did not come up healthy; rolled back"
  die "The new version did not come up healthy, so it was rolled back: Griffin runs the previous version." "Please report it, with the log below: https://github.com/paziresh24/Griffin/issues"
}

# The broker keeps tool secrets in its own volume and talks to Griffin over a unix socket on the
# shared griffin-run volume. It is replaced only after the new Griffin answered.
run_broker() {
  set -- -d --name "$BNAME" --restart unless-stopped --label "griffin.spec=$BROKER_SPEC" \
    -v griffin-run:/run/griffin -v griffin-broker-data:/broker-data -v griffin-workspace:/workspace \
    -e GRIFFIN_REPOS_ROOT=/workspace/repos --log-opt max-size=20m --log-opt max-file=3
  if as_root test -f "$ETC/site.json"; then set -- "$@" -v "$ETC/site.json:/config/site.json:ro" -e GRIFFIN_SITE_CONFIG=/config/site.json; fi
  if [ -n "$PROXY" ]; then set -- "$@" -e "HTTPS_PROXY=$PROXY" -e "HTTP_PROXY=$PROXY" -e NODE_USE_ENV_PROXY=1 -e "NO_PROXY=localhost,127.0.0.1,::1"; fi
  [ "$HOSTNET" = 0 ] || set -- "$@" --network host
  D run "$@" "$BROKER_IMAGE" || return 1
  _i=0
  while [ $_i -lt 20 ]; do
    running "$BNAME" || return 1
    D exec "$BNAME" test -S /run/griffin/broker.sock 2>/dev/null && return 0
    sleep 1; _i=$((_i + 1))
  done
  return 1
}
update_broker() {
  BROKER_SPEC=$( (D image inspect -f '{{.Id}}' "$BROKER_IMAGE"; as_root cat "$ETC/site.json" 2>/dev/null || true; echo "$PROXY $HOSTNET") | sha)
  if running "$BNAME" && [ "$(spec_of "$BNAME")" = "$BROKER_SPEC" ]; then
    say_ok "The broker is up to date and running"
    return 0
  fi
  D rm -f "$BNAME-previous" >/dev/null 2>&1 || true
  if D container inspect "$BNAME" >/dev/null 2>&1; then
    D stop -t 10 "$BNAME" >/dev/null 2>&1 || true
    D rename "$BNAME" "$BNAME-previous"
  fi
  if run "Starting the broker" run_broker; then
    D rm -f "$BNAME-previous" >/dev/null 2>&1 || true
    return 0
  fi
  D logs --tail 20 "$BNAME" >>"$LOG" 2>&1 || true
  D rm -f "$BNAME" >/dev/null 2>&1 || true
  if D container inspect "$BNAME-previous" >/dev/null 2>&1; then
    D rename "$BNAME-previous" "$BNAME"
    D start "$BNAME" >/dev/null 2>&1 || true
    warn "The new broker did not come up; the previous one runs again."
  else
    warn "The broker did not come up; Griffin runs without it (tool secrets stay off)."
    BROKER=off
  fi
}

# The status page (apps/status): a small container of its own that is up when Griffin is not. It asks
# Griffin's /healthz, reads this machine's numbers, and shares $SDIR with the app (mounted there at
# /data/status: the owner token's hash for its sign-in, the watchdog key) and with this installer
# (updater.json and updater.log written here; hung.json and window.json written there).
run_status() {
  set -- -d --name "$SNAME" --restart unless-stopped --label "griffin.spec=$STATUS_SPEC" \
    --memory 128m --pids-limit 64 --read-only --cap-drop ALL --security-opt no-new-privileges \
    -v "$SDIR:/data" -e "STATUS_APP_PUBLIC_URL=$URL" --log-opt max-size=5m --log-opt max-file=2
  if [ "$HOSTNET" = 1 ]; then
    set -- "$@" --network host -e "STATUS_APP_URL=http://127.0.0.1:$PORT" -e "STATUS_PORT=${GRIFFIN_STATUS_PORT:-3199}"
    if [ "$ACCESS" = local ]; then set -- "$@" -e "STATUS_HOST=$BIND"; else set -- "$@" -e STATUS_HOST=127.0.0.1; fi
  else
    set -- "$@" --network "$NET" -e "STATUS_APP_URL=http://$NAME:3100"
    [ "$ACCESS" != local ] || set -- "$@" -p "$BIND:${GRIFFIN_STATUS_PORT:-3199}:3199"
  fi
  D run "$@" "$STATUS_IMAGE"
}
update_status() {
  as_root mkdir -p "$SDIR"
  as_root chown 1000:1000 "$SDIR"
  as_root chmod 750 "$SDIR"
  STATUS_SPEC=$( (D image inspect -f '{{.Id}}' "$STATUS_IMAGE"; echo "$HOSTNET $ACCESS $BIND $PORT $URL $SDIR") | sha)
  if running "$SNAME" && [ "$(spec_of "$SNAME")" = "$STATUS_SPEC" ]; then
    say_ok "The status page is up to date and running"
    return 0
  fi
  D rm -f "$SNAME" >/dev/null 2>&1 || true
  run "Starting the status page" run_status || { warn "The status page did not start; Griffin runs without it."; STATUS=off; }
}

# updater.json, for the status page: what the update is doing. ustate STATE SINCE(epoch) WORKING
ustate() {
  [ -d "$SDIR" ] || return 0
  printf '{"state":"%s","since":"%s","at":"%s","target":"%s","working":%s,"capSec":%s}\n' "$1" \
    "$(date -u -d "@$2" +%FT%TZ 2>/dev/null || date -u +%FT%TZ)" "$(date -u +%FT%TZ)" "${IMAGE:-}" "${3:-0}" "${GRIFFIN_WAIT_IDLE_MAX:-7200}" \
    | wput "$SDIR/updater.json"
}
# wput FILE: stdin → FILE in the status folder, whole, readable by the status page.
wput() {
  _t=$(mktemp); cat >"$_t"; chmod 644 "$_t"
  as_root cp "$_t" "$1.tmp" 2>/dev/null && as_root mv -f "$1.tmp" "$1" 2>/dev/null || true
  rm -f "$_t"
}
# One field of updater.json (since comes back as epoch seconds).
ustate_field() {
  _v=$(as_root sed -n "s/.*\"$1\":\"\\([^\"]*\\)\".*/\\1/p" "$SDIR/updater.json" 2>/dev/null || true)
  if [ "$1" = since ] && [ -n "$_v" ]; then date -d "$_v" +%s 2>/dev/null || true; else printf '%s' "$_v"; fi
}
# A line in the update log the status page shows (the last 500 are kept).
ulog() {
  [ -d "$SDIR" ] || return 0
  { as_root tail -n 499 "$SDIR/updater.log" 2>/dev/null || true; printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; } | wput "$SDIR/updater.log"
}

# idle_decision WORKING SINCE NOW CAP → install | wait | force: an update waits for working chats, at most CAP seconds.
idle_decision() {
  if [ "${1:-0}" = 0 ]; then echo install
  elif [ $(($3 - $2)) -ge "$4" ]; then echo force
  else echo wait; fi
}

# What the minute watcher does now, from what it read (one word):
#   watch_decide HUNG HANDLED AUTO UPD_STATE WORKING SINCE NOW CAP WINDOW_OK NEW_RELEASE TRIED_RECENTLY
# restart | force-install | install | none. A hang is handled even with updates off; the rest only with them on.
watch_decide() {
  if [ "$1" = 1 ] && [ "$2" = 0 ]; then
    if [ "$4" = waiting ]; then echo force-install; else echo restart; fi
    return 0
  fi
  [ "$3" = on ] || { echo none; return 0; }
  if [ "$4" = waiting ]; then
    case "$(idle_decision "$5" "$6" "$7" "$8")" in install) echo install ;; force) echo force-install ;; *) echo none ;; esac
    return 0
  fi
  if [ "$9" = 1 ] && [ "${10}" = 1 ] && [ "${11}" = 0 ]; then echo install; return 0; fi
  echo none
}

# host.json, for the status page: the state of each container (it has no Docker socket).
host_json() {
  _rows=""
  for _pair in "app:$NAME" "broker:$NAME-broker" "proxy:$NAME-caddy" "status:$NAME-status"; do
    _role=${_pair%%:*} _c=${_pair#*:}
    _i=$(D container inspect -f '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{.RestartCount}}|{{.State.StartedAt}}' "$_c" 2>/dev/null) || continue
    IFS='|' read -r _st _he _rc _sa <<EOT
$_i
EOT
    _rows="$_rows${_rows:+,}{\"role\":\"$_role\",\"name\":\"$_c\",\"state\":\"$_st\",\"health\":\"$_he\",\"restarts\":${_rc:-0},\"startedAt\":\"$_sa\"}"
  done
  printf '{"at":"%s","containers":[%s]}\n' "$(date -u +%FT%TZ)" "$_rows" | wput "$SDIR/host.json"
}

# A file written less than $2 seconds ago.
fresh() { [ -f "$1" ] && [ $(($(date +%s) - $(stat -c %Y "$1" 2>/dev/null || echo 0))) -lt "$2" ]; }

# install.sh --watch, every minute (griffin-watch.timer).
watch() {
  ETC=${GRIFFIN_ETC:-$ETC}
  [ -d "$SDIR" ] || return 0
  NAME=griffin AUTO_UPDATE=off
  if [ -r "$ETC/install.conf" ]; then
    NAME=$(sed -n 's/^NAME=//p' "$ETC/install.conf"); NAME=${NAME:-griffin}
    AUTO_UPDATE=$(sed -n 's/^AUTO_UPDATE=//p' "$ETC/install.conf")
  fi
  # Never beside a running install or update; the install takes this lock itself.
  LOCKF=${GRIFFIN_LOCK:-/run/griffin-install.lock}
  if have flock && { [ -w "$LOCKF" ] || touch "$LOCKF" 2>/dev/null; } && [ -w "$LOCKF" ]; then
    exec 9>>"$LOCKF"
    flock -n 9 || return 0
  fi
  host_json
  _now=$(date +%s)
  _hung=0 _handled=0
  if fresh "$SDIR/hung.json" 180; then
    _hung=1
    _since=$(sed -n 's/.*"since":"\([^"]*\)".*/\1/p' "$SDIR/hung.json")
    # Each hang once; a hang a restart did not cure is tried again after 15 minutes.
    [ "$(cat "$SDIR/hung.handled" 2>/dev/null)" = "$_since" ] && fresh "$SDIR/hung.handled" 900 && _handled=1
  fi
  _state=$(ustate_field state)
  _wsince=$(ustate_field since)
  _working=0
  [ "$_state" != waiting ] || _working=$(healthz "$NAME" | sed -n 's/.*"workingRuns":\([0-9]*\).*/\1/p' || true)
  _win=0 _new=0 _tried=0
  if fresh "$SDIR/window.json" 180 && grep -q '"ok":true' "$SDIR/window.json"; then _win=1; fi
  _avail=$(sed -n 's/.*"available":"\([0-9a-f]*\)".*/\1/p' "$SDIR/window.json" 2>/dev/null || true)
  if [ -n "$_avail" ]; then
    _cur=$(healthz "$NAME" | sed -n 's/.*"commit":"\([^"]*\)".*/\1/p' || true)
    case "$_avail" in "$_cur"*|"") ;; *) _new=1 ;; esac
  fi
  # A daytime try that found nothing to install (the image is not published yet) waits half an hour.
  fresh "$SDIR/window.tried" 1800 && _tried=1
  _do=$(watch_decide "$_hung" "$_handled" "$AUTO_UPDATE" "$_state" "${_working:-0}" "${_wsince:-$_now}" "$_now" "${GRIFFIN_WAIT_IDLE_MAX:-7200}" "$_win" "$_new" "$_tried")
  [ "$_do" != none ] || return 0
  # The install below takes the lock itself.
  exec 9>&-
  _install=${GRIFFIN_WATCH_INSTALL:-"sh $0 --auto"}
  case "$_do" in
    restart)
      printf '%s' "$_since" >"$SDIR/hung.handled"
      ustate restarting "$_now" 0
      ulog "Griffin has not answered since $_since; restarting it"
      D restart -t 10 "$NAME" >/dev/null 2>&1 || ulog "the restart failed"
      ;;
    force-install)
      [ "$_hung" = 0 ] || printf '%s' "$_since" >"$SDIR/hung.handled"
      ulog "installing the waiting update now (hung or waited too long; working chats are marked failed)"
      # shellcheck disable=SC2086 # the command is words
      GRIFFIN_FORCE=1 $_install
      ;;
    install)
      [ "$_state" = waiting ] || { touch "$SDIR/window.tried"; ulog "daytime window: nobody is using Griffin; taking the new release"; }
      # shellcheck disable=SC2086
      $_install
      ;;
  esac
  return 0
}

# Caddy in front: HTTPS (Let's Encrypt, or an origin certificate behind a CDN), streams kept live.
update_caddy() {
  if [ "$HOSTNET" = 1 ]; then _up="127.0.0.1:$PORT"; else _up="$NAME:3100"; fi
  {
    echo "# Written by the Griffin installer; re-run it to change this (curl -fsSL $INSTALL_URL | sh -s -- --reconfigure)."
    echo "{"
    [ -z "$EMAIL" ] || echo "	email $EMAIL"
    if [ "$ACCESS" = proxy ]; then
      echo "	skip_install_trust"
      echo "	default_sni $DOMAIN"
      echo "	servers {"
      echo "		trusted_proxies static $(printf '%s' "$TRUSTED" | tr ',' ' ')"
      echo "	}"
    fi
    echo "}"
    echo "$DOMAIN {"
    [ "$ACCESS" != proxy ] || echo "	tls internal"
    if [ "$STATUS" = on ]; then
      if [ "$HOSTNET" = 1 ]; then _st="127.0.0.1:${GRIFFIN_STATUS_PORT:-3199}"; else _st="$SNAME:3199"; fi
      # The status page, and the answer to a page load when Griffin is down or hung (no answer in 20 s).
      echo "	handle /_status* {"
      echo "		reverse_proxy $_st"
      echo "	}"
      echo "	@page {"
      echo "		method GET"
      echo "		header Accept *text/html*"
      echo "		not path /api/* /mcp* /peer/* /healthz /p/*"
      echo "	}"
      echo "	handle @page {"
      echo "		reverse_proxy $_up {"
      echo "			transport http {"
      echo "				response_header_timeout 20s"
      echo "			}"
      echo "		}"
      echo "	}"
      echo "	handle {"
      echo "		reverse_proxy $_up {"
      echo "			flush_interval -1"
      echo "		}"
      echo "	}"
      echo "	handle_errors 502 503 504 {"
      echo "		@page_err {"
      echo "			header Accept *text/html*"
      echo "			not path /api/* /mcp* /peer/* /healthz /_status*"
      echo "		}"
      echo "		handle @page_err {"
      echo "			rewrite * /_status/?fallback=1"
      echo "			reverse_proxy $_st"
      echo "		}"
      echo "	}"
    else
      echo "	reverse_proxy $_up {"
      echo "		flush_interval -1"
      echo "	}"
    fi
    echo "}"
  } | put 644 "$ETC/Caddyfile"
  _spec=$( (as_root cat "$ETC/Caddyfile"; D image inspect -f '{{.Id}}' "$CADDY_IMAGE"; echo "$HOSTNET") | sha)
  # A running Caddy takes a new Caddyfile without dropping connections.
  if running "$CNAME" && [ "$(spec_of "$CNAME")" != "$_spec" ] && [ "$(D image inspect -f '{{.Id}}' "$CADDY_IMAGE" 2>/dev/null)" = "$(D container inspect -f '{{.Image}}' "$CNAME" 2>/dev/null)" ]; then
    D exec "$CNAME" caddy reload --config /etc/caddy/Caddyfile >>"$LOG" 2>&1 || true
  fi
  if running "$CNAME" && [ "$(spec_of "$CNAME")" = "$_spec" ]; then
    say_ok "The HTTPS server is up to date and running"
  else
    D container inspect "$CNAME" >/dev/null 2>&1 || check_ports
    set -- -d --name "$CNAME" --restart unless-stopped --label "griffin.spec=$_spec" \
      -v "$ETC/Caddyfile:/etc/caddy/Caddyfile:ro" -v griffin-caddy-data:/data -v griffin-caddy-config:/config \
      --log-opt max-size=10m --log-opt max-file=3
    if [ "$HOSTNET" = 1 ]; then set -- "$@" --network host
    else set -- "$@" --network "$NET" -p 80:80 -p 443:443 -p 443:443/udp; fi
    D rm -f "$CNAME" >/dev/null 2>&1 || true
    run "Starting the HTTPS server (Caddy)" D run "$@" "$CADDY_IMAGE" || die "The HTTPS server did not start." "See:  sudo docker logs $CNAME"
  fi
  open_firewall
  [ "$AUTO" != 1 ] || return 0
  if [ "$ACCESS" = proxy ]; then
    run "Checking that this server answers HTTPS for $DOMAIN" wait_https -k || die "The HTTPS server does not answer on this machine." "See:  sudo docker logs $CNAME"
    if curl -fsS --max-time 15 -o /dev/null "https://$DOMAIN/healthz" 2>>"$LOG"; then ok "https://$DOMAIN answers through the CDN"
    else
      warn "https://$DOMAIN does not answer through the CDN yet."
      note "In the CDN: send $DOMAIN to ${PUBLIC_IP:-this server}, port 443, over HTTPS, origin certificate not checked."
      note "And make sure your cloud provider's firewall lets the CDN reach port 443."
    fi
  elif ! run "HTTPS certificate from Let's Encrypt" wait_https; then
    D logs --tail 30 "$CNAME" >>"$LOG" 2>&1 || true
    _dns=""
    [ "$ACCESS" != domain ] || _dns="
- Check that $DOMAIN points to ${PUBLIC_IP:-this server} (an A record), with no CDN in between."
    die "The certificate for $DOMAIN could not be issued yet." "Let's Encrypt must reach this server from the internet on ports 80 and 443.
- Open ports 80 and 443 in your cloud provider's firewall (security group), if it has one.$_dns
Caddy keeps trying by itself; once it works, $URL opens. Or run this command again.
Details:  sudo docker logs $CNAME"
  fi
  return 0
}
# HTTPS from this machine to Caddy under the real name; the certificate is checked unless -k.
wait_https() {
  _i=0
  while [ $_i -lt 60 ]; do
    # shellcheck disable=SC2086 # ${1:-} is an optional flag
    curl -fsS --noproxy '*' --max-time 5 ${1:-} --resolve "$DOMAIN:443:127.0.0.1" -o /dev/null "https://$DOMAIN/healthz" && return 0
    sleep 3; _i=$((_i + 1))
  done
  return 1
}
check_ports() {
  have ss || return 0
  for _p in 80 443; do
    if as_root ss -Hltn "sport = :$_p" 2>/dev/null | grep -q .; then
      _who=$(as_root ss -Hltnp "sport = :$_p" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | head -1)
      die "Port $_p is already in use on this server${_who:+ (by $_who)}." "Griffin's HTTPS server needs ports 80 and 443. Either stop ${_who:-that program}, or keep it:
run this again with --access local and point your web server at http://127.0.0.1:$PORT
(also set GRIFFIN_PUBLIC_URL=https://<your-domain>)."
    fi
  done
  return 0
}
open_firewall() {
  if have ufw && as_root ufw status 2>/dev/null | grep -q "Status: active"; then
    if as_root ufw allow 80/tcp >>"$LOG" 2>&1 && as_root ufw allow 443/tcp >>"$LOG" 2>&1 && as_root ufw allow 443/udp >>"$LOG" 2>&1; then
      say_ok "Ports 80 and 443 are open in ufw"
    fi
  elif have firewall-cmd && as_root firewall-cmd --state >/dev/null 2>&1; then
    if as_root firewall-cmd -q --permanent --add-service=http --add-service=https >>"$LOG" 2>&1 && as_root firewall-cmd -q --reload >>"$LOG" 2>&1; then
      say_ok "Ports 80 and 443 are open in firewalld"
    fi
  fi
  return 0
}

# Behind a CDN with known ranges: port 443 answers only the CDN. A small script (kept in $LIB) builds a
# GRIFFIN-CDN chain (the ranges RETURN, everything else DROPs) and jumps to it for port 443 only — from
# DOCKER-USER, since Docker's published ports never pass ufw's rules, or from INPUT when Caddy is on
# the host network. SSH and every other port are never touched; an empty list is refused. A daily
# timer refreshes the ranges (a failed download keeps the last good list); it also runs at boot.
cdn_firewall() {
  _fw=/etc/systemd/system/griffin-cdn-firewall
  if [ "$ACCESS" != proxy ] || [ "$CDN_FIREWALL" != on ] || [ "$CDN" = any ]; then
    if as_root test -f "$LIB/cdn-firewall.sh"; then
      as_root sh "$LIB/cdn-firewall.sh" remove >>"$LOG" 2>&1 || true
      if have systemctl; then as_root systemctl disable --now griffin-cdn-firewall.timer griffin-cdn-firewall.service >>"$LOG" 2>&1 || true; fi
      as_root rm -f "$LIB/cdn-firewall.sh" "$ETC/cdn-firewall.conf" "$ETC/cdn-ranges.txt" "$_fw.service" "$_fw.timer"
      if have systemctl; then as_root systemctl daemon-reload || true; fi
      say_ok "Port 443 is no longer limited to the CDN's addresses"
    fi
    return 0
  fi
  if ! have iptables; then warn "iptables is missing, so port 443 is not limited to the CDN's addresses."; return 0; fi
  _if=$(ip route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") {print $(i + 1); exit}}' || true)
  as_root mkdir -p "$LIB"
  printf 'URLS="%s"
IFACE="%s"
HOSTNET=%s
' "$(cdn_urls "$CDN")" "$_if" "$HOSTNET" | put 644 "$ETC/cdn-firewall.conf"
  # The ranges in use now; the script refreshes them from the CDN's list (pasted ranges have none).
  printf '%s\n' "$TRUSTED" | tr ',' '\n' | put 644 "$ETC/cdn-ranges.txt"
  put 755 "$LIB/cdn-firewall.sh" <<'FIREWALL'
#!/bin/sh
# Griffin: port 443 answers only the CDN in front (written by the Griffin installer).
#   cdn-firewall.sh apply    refresh the ranges (when the CDN publishes them), then (re)build the rules
#   cdn-firewall.sh remove   take every rule out
set -eu
CONF=/etc/griffin/cdn-firewall.conf LIST=/etc/griffin/cdn-ranges.txt CHAIN=GRIFFIN-CDN
URLS="" IFACE="" HOSTNET=0
# shellcheck disable=SC1090
[ ! -f "$CONF" ] || . "$CONF"
CIDR='^[0-9a-fA-F.:]+/[0-9]+$'
# jumps iptables|ip6tables -I|-D|-C HOSTNET: the jumps to our chain for port 443 (TCP, and UDP for
# HTTP/3) on the internet-facing interface: from DOCKER-USER (Docker's published ports never pass
# INPUT or ufw), or from INPUT when Caddy runs on the host network.
jumps() {
  _in=""
  [ -z "$IFACE" ] || _in="-i $IFACE"
  for _p in tcp udp; do
    if [ "$3" = 1 ]; then
      # shellcheck disable=SC2086
      "$1" -w "$2" INPUT $_in -p "$_p" --dport 443 -j "$CHAIN" || return 1
    else
      # shellcheck disable=SC2086
      "$1" -w "$2" DOCKER-USER $_in -p "$_p" -m conntrack --ctorigdstport 443 --ctdir ORIGINAL -j "$CHAIN" || return 1
    fi
  done
}
unhook() { # every jump of either kind, then the chain
  for _h in 0 1; do
    _n=0
    while [ $_n -lt 20 ] && jumps "$1" -D "$_h" 2>/dev/null; do _n=$((_n + 1)); done
  done
  "$1" -w -F "$CHAIN" 2>/dev/null || true
  "$1" -w -X "$CHAIN" 2>/dev/null || true
}
if [ "${1:-}" = remove ]; then
  for t in iptables ip6tables; do if command -v "$t" >/dev/null 2>&1; then unhook "$t"; fi; done
  exit 0
fi
if [ -n "$URLS" ]; then
  new=$(for u in $URLS; do curl -fsS --max-time 20 "$u" || exit 1; echo; done | tr -s ' ,\r' '\n' | grep -E "$CIDR" || true)
  if [ -n "$new" ]; then printf '%s\n' "$new" >"$LIST"; else echo "griffin: the CDN's list could not be downloaded or is empty; keeping the last good one"; fi
fi
if ! grep -qE "$CIDR" "$LIST" 2>/dev/null; then
  echo "griffin: no CDN ranges in $LIST; refusing to limit port 443 (nothing changed)" >&2
  exit 1
fi
for t in iptables ip6tables; do
  command -v "$t" >/dev/null 2>&1 || continue
  if [ "$HOSTNET" != 1 ] && ! "$t" -w -S DOCKER-USER >/dev/null 2>&1; then echo "griffin: $t has no DOCKER-USER chain; skipped"; continue; fi
  if [ "$t" = iptables ]; then fam='\.'; else fam=':'; fi
  # A mode change (Caddy moved to or from the host network) leaves no stale jump behind.
  _other=1
  [ "$HOSTNET" != 1 ] || _other=0
  while jumps "$t" -D "$_other" 2>/dev/null; do :; done
  "$t" -w -N "$CHAIN" 2>/dev/null || true
  "$t" -w -F "$CHAIN"
  # IPv6 with no v6 ranges: the CDN does not come over IPv6, so nobody does.
  grep -E "$CIDR" "$LIST" | grep -E "$fam" | while read -r cidr; do "$t" -w -A "$CHAIN" -s "$cidr" -j RETURN; done
  "$t" -w -A "$CHAIN" -j DROP
  jumps "$t" -C "$HOSTNET" 2>/dev/null || jumps "$t" -I "$HOSTNET"
done
echo "griffin: port 443 answers only the $(grep -cE "$CIDR" "$LIST") CDN ranges in $LIST"
FIREWALL
  if ! as_root sh "$LIB/cdn-firewall.sh" apply >>"$LOG" 2>&1; then
    warn "Port 443 could not be limited to the CDN's addresses (details in $LOG)."
    return 0
  fi
  if have systemctl && [ -d /run/systemd/system ]; then
    printf '[Unit]\nDescription=Griffin: port 443 answers only the CDN\nAfter=docker.service network-online.target\nWants=network-online.target\n\n[Service]\nType=oneshot\nExecStart=/bin/sh %s/cdn-firewall.sh apply\n\n[Install]\nWantedBy=multi-user.target\n' "$LIB" \
      | put 644 "$_fw.service"
    printf '[Unit]\nDescription=Griffin: refresh the CDN address list daily\n\n[Timer]\nOnCalendar=daily\nRandomizedDelaySec=1h\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n' \
      | put 644 "$_fw.timer"
    as_root systemctl daemon-reload
    as_root systemctl enable griffin-cdn-firewall.service >>"$LOG" 2>&1 || true
    as_root systemctl enable --now griffin-cdn-firewall.timer >>"$LOG" 2>&1 || true
  else
    warn "Without systemd the CDN-only rule is not restored after a reboot; run this installer again then."
  fi
  say_ok "Port 443 answers only $(cdn_label "$CDN")'s $(as_root grep -cE '/[0-9]+$' "$ETC/cdn-ranges.txt") address ranges (SSH untouched; refreshed daily)"
}

# A nightly systemd timer runs a saved copy of this installer with --auto: it updates only when a
# new image exists and no chat is working.
setup_timer() {
  if [ "$AUTO_UPDATE" != on ] || ! have systemctl || [ ! -d /run/systemd/system ]; then
    if as_root test -f /etc/systemd/system/griffin-update.timer; then
      as_root systemctl disable --now griffin-update.timer >>"$LOG" 2>&1 || true
      as_root rm -f /etc/systemd/system/griffin-update.timer /etc/systemd/system/griffin-update.service
      as_root systemctl daemon-reload || true
    fi
    if [ "$AUTO_UPDATE" = on ]; then warn "Nightly updates need systemd; update by running the install command again."
    else ok "Nightly updates are off; update by running the install command again"; fi
    return 0
  fi
  save_installer || { warn "Nightly updates are off: the installer could not be saved from $INSTALL_URL."; return 0; }
  printf '[Unit]\nDescription=Griffin nightly update (only while no chat is working)\nAfter=docker.service network-online.target\nWants=network-online.target\n\n[Service]\nType=oneshot\nExecStart=/bin/sh %s/install.sh --auto\n' "$LIB" \
    | put 644 /etc/systemd/system/griffin-update.service
  printf '[Unit]\nDescription=Griffin nightly update\n\n[Timer]\nOnCalendar=*-*-* 03:00\nRandomizedDelaySec=2h\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n' \
    | put 644 /etc/systemd/system/griffin-update.timer
  as_root systemctl daemon-reload
  if as_root systemctl enable --now griffin-update.timer >>"$LOG" 2>&1; then ok "Nightly updates are on (only while nobody is using Griffin)"
  else warn "The nightly update timer could not be turned on (systemctl status griffin-update.timer)."; fi
  return 0
}

# The copy of this installer the timers run.
save_installer() {
  as_root mkdir -p "$LIB"
  if [ -f "$0" ] && grep -q GRIFFIN_INSTALLER_V2 "$0" 2>/dev/null; then
    [ "$(cd "$(dirname "$0")" && pwd)/$(basename "$0")" = "$LIB/install.sh" ] || put 755 "$LIB/install.sh" <"$0"
    return 0
  fi
  _dl=$(mktemp)
  if curl -fsSL --max-time 30 "$INSTALL_URL" -o "$_dl" && grep -q GRIFFIN_INSTALLER_V2 "$_dl"; then put 755 "$LIB/install.sh" <"$_dl"; rm -f "$_dl"; return 0; fi
  rm -f "$_dl"
  return 1
}

# The minute watcher (install.sh --watch): restarts a hung Griffin, finishes an update that waited for
# chats, and takes a release by day when nobody is using Griffin. Needs systemd and the status page.
setup_watch() {
  if [ "$STATUS" != on ] || ! have systemctl || [ ! -d /run/systemd/system ] || ! save_installer; then
    if as_root test -f /etc/systemd/system/griffin-watch.timer; then
      as_root systemctl disable --now griffin-watch.timer >>"$LOG" 2>&1 || true
      as_root rm -f /etc/systemd/system/griffin-watch.timer /etc/systemd/system/griffin-watch.service
      as_root systemctl daemon-reload || true
    fi
    return 0
  fi
  printf '[Unit]\nDescription=Griffin watcher: restart when hung, finish waiting updates, daytime update window\nAfter=docker.service\n\n[Service]\nType=oneshot\nExecStart=/bin/sh %s/install.sh --watch\nTimeoutStartSec=2h\n' "$LIB" \
    | put 644 /etc/systemd/system/griffin-watch.service
  printf '[Unit]\nDescription=Griffin watcher, every minute\n\n[Timer]\nOnBootSec=2min\nOnUnitActiveSec=1min\n\n[Install]\nWantedBy=timers.target\n' \
    | put 644 /etc/systemd/system/griffin-watch.timer
  as_root systemctl daemon-reload
  if as_root systemctl enable --now griffin-watch.timer >>"$LOG" 2>&1; then ok "The status page and its watcher are on ($STATUS_URL)"
  else warn "The watcher timer could not be turned on (systemctl status griffin-watch.timer)."; fi
}

summary() {
  _link=""
  _code=$(D exec "$NAME" griffin login-link --minutes 60 2>>"$LOG" | sed -n 's/.*#login=\([A-Za-z0-9_-]*\).*/\1/p' | head -1 || true)
  [ -z "$_code" ] || _link="$URL/#login=$_code"
  _sudo=""
  [ -z "$SUDO" ] || _sudo="sudo "
  _ver=$(healthz "$NAME" | sed -n 's/.*"commit":"\([^"]*\)".*/\1/p' | cut -c1-7 || true)
  line() { printf '  %s%s%s  %s%-10s%s %s\n' "$GRN" "$BAR" "$R0" "$DIM" "$1" "$R0" "$2"; }
  printf '\n  %s%s%s %sGriffin is ready%s %s\n' "$GRN" "$TOP" "$R0" "$B" "$R0" "${_ver:+${DIM}version $_ver$R0}"
  printf '  %s%s%s\n' "$GRN" "$BAR" "$R0"
  line "Open" "$B$URL$R0"
  if [ -n "$_link" ]; then
    line "Sign in" "$_link"
    line "" "${DIM}one click, works once, for 60 minutes; then the setup wizard connects your AI engine$R0"
  else
    line "Sign in" "with the token that this prints:  ${_sudo}docker exec $NAME cat /data/owner.token"
  fi
  printf '  %s%s%s\n' "$GRN" "$BAR" "$R0"
  line "New link" "${_sudo}docker exec $NAME griffin login-link"
  if [ "$AUTO_UPDATE" = on ]; then line "Update" "nightly by itself, or now:  curl -fsSL $INSTALL_URL | sh"
  else line "Update" "curl -fsSL $INSTALL_URL | sh"; fi
  line "Change" "curl -fsSL $INSTALL_URL | sh -s -- --reconfigure"
  line "Uninstall" "curl -fsSL $INSTALL_URL | sh -s -- --uninstall   ${DIM}(keeps your data)$R0"
  line "Logs" "${_sudo}docker logs -f $NAME"
  [ "$STATUS" != on ] || line "Status" "$STATUS_URL  ${DIM}(up even when Griffin is not)$R0"
  printf '  %s%s%s\n\n' "$GRN" "$BOT" "$R0"
  if [ "$ACCESS" = local ] && [ -z "$PUBLIC_URL" ] && [ "$BIND" = 127.0.0.1 ] && [ -n "$PUBLIC_IP" ]; then
    note "Griffin answers only on this machine. To open it from anywhere with HTTPS: … | sh -s -- --reconfigure"
  fi
  rm -f "$LOG"
}

uninstall() {
  printf '\n  %sUninstalling Griffin%s\n' "$B" "$R0"
  if [ "$PURGE" = 1 ] && [ "$YES" != 1 ]; then
    can_ask || die "--purge deletes every chat, agent and secret." "Add --yes to confirm."
    _sure=""
    ask _sure "This deletes ALL of Griffin's data: chats, agents, secrets, certificates. Type DELETE to confirm:" ""
    [ "$_sure" = DELETE ] || die "Nothing was deleted."
  fi
  for _c in "$CNAME" "$NAME" "$NAME-previous" "$BNAME" "$BNAME-previous" "$SNAME"; do
    if D container inspect "$_c" >/dev/null 2>&1; then D rm -f "$_c" >/dev/null && ok "Removed the container $_c"; fi
  done
  D network rm "$NET" >/dev/null 2>&1 || true
  if as_root test -f /etc/systemd/system/griffin-update.timer; then
    as_root systemctl disable --now griffin-update.timer >/dev/null 2>&1 || true
    as_root rm -f /etc/systemd/system/griffin-update.timer /etc/systemd/system/griffin-update.service
    as_root systemctl daemon-reload || true
    ok "Removed the nightly update"
  fi
  if as_root test -f /etc/systemd/system/griffin-watch.timer; then
    as_root systemctl disable --now griffin-watch.timer >/dev/null 2>&1 || true
    as_root rm -f /etc/systemd/system/griffin-watch.timer /etc/systemd/system/griffin-watch.service
    as_root systemctl daemon-reload || true
    ok "Removed the minute watcher"
  fi
  CDN_FIREWALL=off
  cdn_firewall
  as_root rm -rf "$LIB"
  if [ "$PURGE" = 1 ]; then
    for _v in griffin-data griffin-workspace griffin-run griffin-broker-data griffin-caddy-data griffin-caddy-config; do
      if D volume inspect "$_v" >/dev/null 2>&1; then D volume rm "$_v" >/dev/null && ok "Deleted the volume $_v"; fi
    done
    as_root rm -rf "$ETC" "$SDIR"
    ok "Deleted $ETC and $SDIR"
  else
    note "Your data is kept: the Docker volumes griffin-data, griffin-workspace and griffin-broker-data, and $ETC."
    note "The same install command brings Griffin back with it; --purge deletes it all."
  fi
  note "Firewall rules for ports 80 and 443, if the installer added any, are left in place."
  rm -f "$LOG"
}

# GRIFFIN_INSTALL_LIB=1: define the functions only (tests source this file).
[ -n "${GRIFFIN_INSTALL_LIB:-}" ] || main "$@"

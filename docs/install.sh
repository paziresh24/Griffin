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
#   --auto-update on|off   GRIFFIN_AUTO_UPDATE      nightly update, only while no chat is working
#   --reconfigure          ask the questions again (another domain or access mode)
#   --uninstall            remove Griffin, keep its data;   --purge   delete the data too
#   GRIFFIN_PORT, GRIFFIN_BIND   local mode: port (3100) and address (127.0.0.1; 0.0.0.0 on a LAN)
#   GRIFFIN_PUBLIC_URL     local mode: the https address of your own reverse proxy in front
#   GRIFFIN_TAG            tag of both images (default latest)
#   GRIFFIN_IMAGE, GRIFFIN_BROKER_IMAGE, GRIFFIN_CADDY_IMAGE   other images (e.g. a test build)
#   GRIFFIN_NAME           container name (default griffin)
#   GRIFFIN_FORCE=1        update even while a chat is working (it is marked failed)
#   GRIFFIN_BROKER=off     no broker (the second container, which keeps tool secrets)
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
  AUTO=0 UNINSTALL=0 PURGE=0 RECONFIGURE=0
  A_ACCESS=${GRIFFIN_ACCESS:-} A_DOMAIN=${GRIFFIN_DOMAIN:-} A_EMAIL=${GRIFFIN_EMAIL:-}
  A_TRUSTED=${GRIFFIN_TRUSTED_PROXIES:-} A_PROXY=${GRIFFIN_PROXY:-} A_AUTO_UPDATE=${GRIFFIN_AUTO_UPDATE:-}
  A_CDN_FIREWALL=${GRIFFIN_CDN_FIREWALL:-}
  while [ $# -gt 0 ]; do
    case "$1" in
      -y|--yes) YES=1 ;;
      --auto) AUTO=1; YES=1 ;;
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
  IMAGE="" BROKER_IMAGE="" NAME="" BROKER="" CONFIGURED=0
  if as_root test -f "$ETC/install.conf"; then
    TMPF=$(mktemp); as_root cat "$ETC/install.conf" >"$TMPF"
    while IFS= read -r line; do
      key=${line%%=*} value=${line#*=}
      case "$key" in
        ACCESS) ACCESS=$value ;; DOMAIN) DOMAIN=$value ;; EMAIL) EMAIL=$value ;; TRUSTED) TRUSTED=$value ;; CDN) CDN=$value ;; CDN_FIREWALL) CDN_FIREWALL=$value ;;
        PROXY) PROXY=$value ;; AUTO_UPDATE) AUTO_UPDATE=$value ;; PORT) PORT=$value ;; BIND) BIND=$value ;;
        PUBLIC_URL) PUBLIC_URL=$value ;; IMAGE) IMAGE=$value ;; BROKER_IMAGE) BROKER_IMAGE=$value ;;
        NAME) NAME=$value ;; BROKER) BROKER=$value ;;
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
  if [ -n "${GRIFFIN_TAG:-}" ]; then
    [ -n "${GRIFFIN_IMAGE:-}" ] || IMAGE=ghcr.io/paziresh24/griffin:$TAG
    [ -n "${GRIFFIN_BROKER_IMAGE:-}" ] || BROKER_IMAGE=ghcr.io/paziresh24/griffin-broker:$TAG
  fi
  CADDY_IMAGE=${GRIFFIN_CADDY_IMAGE:-caddy:2-alpine}
  BROKER=${GRIFFIN_BROKER:-${BROKER:-on}}
  case "$BROKER" in off|0|no|false) BROKER=off ;; *) BROKER=on ;; esac
  FORCE=${GRIFFIN_FORCE:-0}
  BNAME="$NAME-broker" CNAME="$NAME-caddy" NET=griffin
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
  APP_SPEC=$( (D image inspect -f '{{.Id}}' "$IMAGE"; as_root cat "$ETC/griffin.env"; echo "$HOSTNET $ACCESS $BIND $PORT") | sha)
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
  OWN_URL=""
  [ "$ACCESS" != local ] || OWN_URL=$PUBLIC_URL
  printf 'ACCESS=%s\nDOMAIN=%s\nEMAIL=%s\nTRUSTED=%s\nCDN=%s\nCDN_FIREWALL=%s\nPROXY=%s\nAUTO_UPDATE=%s\nPORT=%s\nBIND=%s\nPUBLIC_URL=%s\nIMAGE=%s\nBROKER_IMAGE=%s\nNAME=%s\nBROKER=%s\n' \
    "$ACCESS" "$DOMAIN" "$EMAIL" "$TRUSTED" "$CDN" "$CDN_FIREWALL" "$PROXY" "$AUTO_UPDATE" "$PORT" "$BIND" \
    "$OWN_URL" "$IMAGE" "$BROKER_IMAGE" "$NAME" "$BROKER" | put 600 "$ETC/install.conf"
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
    as_root cat "$ETC/griffin.env" | grep -Ev '^(GRIFFIN_PROXY|GRIFFIN_PUBLIC_URL|GRIFFIN_TRUSTED_PROXIES|HTTPS_PROXY|HTTP_PROXY|NO_PROXY)=' >"$TMPF" || true
  fi
  [ -z "$PUBLIC_URL" ] || printf 'GRIFFIN_PUBLIC_URL=%s\n' "$PUBLIC_URL" >>"$TMPF"
  # Caddy is the proxy in front (its network); behind a CDN, the CDN's edges too.
  if [ "$ACCESS" = proxy ]; then printf 'GRIFFIN_TRUSTED_PROXIES=%s,%s\n' "$SUBNET" "$TRUSTED" >>"$TMPF"
  elif [ "$ACCESS" != local ]; then printf 'GRIFFIN_TRUSTED_PROXIES=%s\n' "$SUBNET" >>"$TMPF"; fi
  if [ -n "$PROXY" ]; then
    printf 'HTTPS_PROXY=%s\nHTTP_PROXY=%s\nNO_PROXY=localhost,127.0.0.1,::1,%s,%s\n' "$PROXY" "$PROXY" "$NAME" "$CNAME" >>"$TMPF"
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
  D exec "$1" node -e 'const h=process.env.HOST;fetch("http://"+(h&&h!=="0.0.0.0"&&h!=="::"?h:"127.0.0.1")+":"+(process.env.PORT||3100)+"/healthz").then(r=>r.text()).then(t=>process.stdout.write(t),()=>process.exit(1))' 2>/dev/null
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
      if [ "$AUTO" = 1 ]; then echo "griffin: $_w chat(s) working; the update waits for another night."; exit 0; fi
      [ "$_waited" != 0 ] || note "A chat is working; waiting for it to finish (up to $((_max / 60)) minutes; GRIFFIN_FORCE=1 skips this)"
      [ "$_waited" -lt "$_max" ] || die "Chats are still working after $((_max / 60)) minutes." "Run again later, or with GRIFFIN_FORCE=1 (the working chats are marked failed)."
      sleep 10; _waited=$((_waited + 10))
    done
  fi
  D rm -f "$NAME-previous" >/dev/null 2>&1 || true
  run "Stopping the running version" D stop -t 30 "$NAME" || true
  D rename "$NAME" "$NAME-previous"
  if ! run "Copying the database aside" db_copy save; then
    D rename "$NAME-previous" "$NAME"
    D start "$NAME" >/dev/null 2>&1 || true
    die "The database could not be copied aside (is the disk full?), so nothing was changed." "Free some space and run this again."
  fi
  if run "Starting the new version" run_app && run "Waiting for it to answer" wait_healthy; then
    D rm -f "$NAME-previous" >/dev/null
    return 0
  fi
  D logs --tail 60 "$NAME" >>"$LOG" 2>&1 || true
  D rm -f "$NAME" >/dev/null 2>&1 || true
  run "Putting the database back" db_copy restore || warn "The database copy is in the griffin-data volume, folder .pre-update."
  D rename "$NAME-previous" "$NAME"
  run "Starting the previous version again" D start "$NAME" || true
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
    echo "	reverse_proxy $_up {"
    echo "		flush_interval -1"
    echo "	}"
    echo "}"
  } | put 644 "$ETC/Caddyfile"
  _spec=$( (as_root cat "$ETC/Caddyfile"; D image inspect -f '{{.Id}}' "$CADDY_IMAGE"; echo "$HOSTNET") | sha)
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
  as_root mkdir -p "$LIB"
  if [ -f "$0" ] && grep -q GRIFFIN_INSTALLER_V2 "$0" 2>/dev/null; then put 755 "$LIB/install.sh" <"$0"
  else
    _dl=$(mktemp)
    if curl -fsSL --max-time 30 "$INSTALL_URL" -o "$_dl" && grep -q GRIFFIN_INSTALLER_V2 "$_dl"; then put 755 "$LIB/install.sh" <"$_dl"; rm -f "$_dl"
    else rm -f "$_dl"; warn "Nightly updates are off: the installer could not be saved from $INSTALL_URL."; return 0; fi
  fi
  printf '[Unit]\nDescription=Griffin nightly update (only while no chat is working)\nAfter=docker.service network-online.target\nWants=network-online.target\n\n[Service]\nType=oneshot\nExecStart=/bin/sh %s/install.sh --auto\n' "$LIB" \
    | put 644 /etc/systemd/system/griffin-update.service
  printf '[Unit]\nDescription=Griffin nightly update\n\n[Timer]\nOnCalendar=*-*-* 03:00\nRandomizedDelaySec=2h\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n' \
    | put 644 /etc/systemd/system/griffin-update.timer
  as_root systemctl daemon-reload
  if as_root systemctl enable --now griffin-update.timer >>"$LOG" 2>&1; then ok "Nightly updates are on (only while nobody is using Griffin)"
  else warn "The nightly update timer could not be turned on (systemctl status griffin-update.timer)."; fi
  return 0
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
  for _c in "$CNAME" "$NAME" "$NAME-previous" "$BNAME" "$BNAME-previous"; do
    if D container inspect "$_c" >/dev/null 2>&1; then D rm -f "$_c" >/dev/null && ok "Removed the container $_c"; fi
  done
  D network rm "$NET" >/dev/null 2>&1 || true
  if as_root test -f /etc/systemd/system/griffin-update.timer; then
    as_root systemctl disable --now griffin-update.timer >/dev/null 2>&1 || true
    as_root rm -f /etc/systemd/system/griffin-update.timer /etc/systemd/system/griffin-update.service
    as_root systemctl daemon-reload || true
    ok "Removed the nightly update"
  fi
  CDN_FIREWALL=off
  cdn_firewall
  as_root rm -rf "$LIB"
  if [ "$PURGE" = 1 ]; then
    for _v in griffin-data griffin-workspace griffin-run griffin-broker-data griffin-caddy-data griffin-caddy-config; do
      if D volume inspect "$_v" >/dev/null 2>&1; then D volume rm "$_v" >/dev/null && ok "Deleted the volume $_v"; fi
    done
    as_root rm -rf "$ETC"
    ok "Deleted $ETC"
  else
    note "Your data is kept: the Docker volumes griffin-data, griffin-workspace and griffin-broker-data, and $ETC."
    note "The same install command brings Griffin back with it; --purge deletes it all."
  fi
  note "Firewall rules for ports 80 and 443, if the installer added any, are left in place."
  rm -f "$LOG"
}

main "$@"

#!/usr/bin/env bash
# Checks .env before you start the stack for the first time, or after changing it.
#
# Most of what goes wrong in a new install is a configuration mistake that nothing
# complains about at runtime: a payout address for the wrong network, a pool key file
# left world-readable, or a placeholder never replaced. The worst of them is silent --
# an address the pool cannot parse is not an error, it just pays POOL_PAYOUT_ADDRESS
# instead, and you find out when a block goes somewhere you did not expect.
#
# Usage: scripts/preflight.sh [path/to/.env]
set -uo pipefail

cd "$(dirname "$0")/.."
env_file=${1:-.env}
errors=0
warnings=0

red()   { printf '  \033[31mERROR\033[0m %s\n' "$1"; errors=$((errors + 1)); }
amber() { printf '  \033[33mWARN \033[0m %s\n' "$1"; warnings=$((warnings + 1)); }
green() { printf '  \033[32mok   \033[0m %s\n' "$1"; }

if [ ! -f "$env_file" ]; then
  echo "No $env_file. Copy .env.example to .env and fill it in."
  exit 1
fi

# Read the file without executing it: values may contain spaces or shell characters.
get() {
  sed -n "s/^[[:space:]]*$1=//p" "$env_file" | tail -1 | sed 's/[[:space:]]*$//; s/^"//; s/"$//'
}

echo "Reading $env_file"

# --- Payout address -------------------------------------------------------------------
payout=$(get POOL_PAYOUT_ADDRESS)
network=${NETWORK:-mainnet}

# Core itself is the only authority on whether an address is valid. Use the running node
# when there is one; otherwise fall back to checking the prefix belongs to the network.
validate_with_node() {
  docker exec bitcoin-v2solo-node bitcoin-cli -datadir=/data validateaddress "$1" 2>/dev/null \
    | grep -q '"isvalid": true'
}
node_running=$(docker ps -q --filter name=bitcoin-v2solo-node 2>/dev/null)

echo "Payout address"
if [ -z "$payout" ]; then
  red "POOL_PAYOUT_ADDRESS is empty"
elif [ "$payout" = "replace-with-your-mainnet-bitcoin-address" ]; then
  red "POOL_PAYOUT_ADDRESS is still the placeholder from .env.example"
elif [ -n "$node_running" ]; then
  if validate_with_node "$payout"; then
    green "$payout accepted by the node"
  else
    red "the node rejects $payout -- wrong network, or a typo"
  fi
else
  case "$payout" in
    bc1q*|bc1p*) [ ${#payout} -ge 42 ] && green "$payout looks like a mainnet address" || red "$payout is too short to be a bech32 address" ;;
    1*|3*)       green "$payout looks like a mainnet address (legacy)" ;;
    tb1*|2*|m*|n*) red "$payout is a testnet address, but this is the mainnet configuration" ;;
    bcrt1*)      red "$payout is a regtest address, but this is the mainnet configuration" ;;
    *)           red "$payout does not look like a Bitcoin address" ;;
  esac
  amber "start the node and re-run this to have Core check the address properly"
fi

# A username the pool cannot parse falls back to this address, so it is worth saying
# plainly whose it is.
echo "  note: blocks from a miner whose username has no valid address pay $payout"

# --- Pool authority keys --------------------------------------------------------------
echo "Pool authority keys"
pool_env=$(get POOL_ENV_FILE)
if [ -z "$pool_env" ]; then
  red "POOL_ENV_FILE is not set; generate the keys (README step 2)"
elif [ ! -f "$pool_env" ]; then
  red "$pool_env does not exist; generate the keys (README step 2)"
else
  green "$pool_env exists"
  grep -q '^POOL__AUTHORITY_SECRET_KEY=' "$pool_env" || red "$pool_env has no POOL__AUTHORITY_SECRET_KEY"
  if grep -q '^POOL__AUTHORITY_PUBLIC_KEY=' "$pool_env"; then
    green "public key $(sed -n 's/^POOL__AUTHORITY_PUBLIC_KEY=//p' "$pool_env" | tail -1)"
    echo "         (this is what each miner is configured with)"
  else
    red "$pool_env has no POOL__AUTHORITY_PUBLIC_KEY"
  fi

  mode=$(stat -c '%a' "$pool_env" 2>/dev/null || stat -f '%OLp' "$pool_env" 2>/dev/null || echo "")
  case "$mode" in
    600|400) green "permissions $mode" ;;
    "")      ;;
    *)       amber "permissions $mode; chmod 600 $pool_env" ;;
  esac

  # Absolute on Linux (/opt/secrets/...) or under Docker Desktop on Windows (C:/...).
  case "$pool_env" in
    /*|[A-Za-z]:/*|[A-Za-z]:\*) : ;;
    *) amber "$pool_env is a relative path; use an absolute one outside the repository" ;;
  esac
  if [ -z "${pool_env##"$PWD"/*}" ]; then
    amber "$pool_env is inside the repository; move it somewhere a git clean cannot reach"
  fi
fi

# --- Bind addresses --------------------------------------------------------------------
echo "Bind addresses"
for name in POOL_BIND_ADDRESS DASHBOARD_BIND_ADDRESS; do
  value=$(get "$name")
  if [ -z "$value" ]; then
    red "$name is not set"
  elif [ "$value" = "0.0.0.0" ]; then
    green "$name=0.0.0.0 (every interface -- limit access with a firewall)"
  elif [ "$value" = "192.168.1.10" ]; then
    amber "$name is still the example address from .env.example; set your host's own IP"
  elif ip -o addr 2>/dev/null | grep -qw "$value" || ipconfig 2>/dev/null | grep -qw "$value"; then
    green "$name=$value is an address on this host"
  else
    amber "$name=$value was not found on this host; Docker will refuse to publish the port"
  fi
done

# --- Dashboard -------------------------------------------------------------------------
echo "Dashboard"
auth=$(get DASHBOARD_AUTH)
case "${auth:-on}" in
  off) amber "DASHBOARD_AUTH=off: anyone who can reach port 8080 sees payout addresses and worker data" ;;
  *)   green "sign-in is on" ;;
esac
if [ "$(get DASHBOARD_TRUST_PROXY)" = "1" ]; then
  amber "DASHBOARD_TRUST_PROXY=1: only correct if port 8080 cannot be reached directly"
else
  green "DASHBOARD_TRUST_PROXY is off"
fi

# --- Coinbase signature ------------------------------------------------------------------
signature=$(get POOL_SIGNATURE)
echo "Coinbase signature"
if [ ${#signature} -gt 32 ]; then
  amber "POOL_SIGNATURE is ${#signature} characters; keep it short, it goes in every block"
else
  green "\"${signature:-SV2 Solo}\" (${#signature} characters)"
fi

echo
if [ "$errors" -gt 0 ]; then
  echo "$errors problem(s) to fix before starting, and $warnings warning(s)."
  exit 1
fi
if [ "$warnings" -gt 0 ]; then
  echo "No blocking problems, $warnings warning(s) worth a look."
  exit 0
fi
echo "Everything checks out."

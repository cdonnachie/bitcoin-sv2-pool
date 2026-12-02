# Bridges this app's POOL_STRATUM_PORT setting into the host port its miners connect to.
#
# umbrelOS can put a value from App settings into a service's *environment*, but a
# published host port is set in the compose file's `ports:`, which Docker Compose fills by
# interpolating the *shell* environment. umbreld's user-settings override cannot reach it
# (regenerateUserSettingsCompose only ever writes `environment:` and `volumes:`), so the
# saved value is read here instead: umbreld's app script sources every app's exports.sh
# before it runs docker compose, so what is exported here is what `ports:` interpolates.
#
# The setting is read from the file umbreld saves it in. That file's layout is umbreld's
# own, so every step below is guarded and any surprise falls back to the default port
# rather than failing the app: the worst case is that the app keeps listening on 3333.

SV2_POOL_DEFAULT_STRATUM_PORT="3333"
APP_SV2_POOL_STRATUM_PORT="${SV2_POOL_DEFAULT_STRATUM_PORT}"

{
	SV2_POOL_SETTINGS_FILE="${EXPORTS_APP_DIR}/settings.yml"
	if [[ -f "${SV2_POOL_SETTINGS_FILE}" ]]; then
		# settings.yml holds `environment: [{name: ..., value: ...}]`.
		sv2_pool_port=$(
			yq e '.environment[]? | select(.name == "POOL_STRATUM_PORT") | .value' \
				"${SV2_POOL_SETTINGS_FILE}" 2>/dev/null | head -1
		)
		if [[ "${sv2_pool_port}" =~ ^[0-9]+$ ]] && ((sv2_pool_port >= 1 && sv2_pool_port <= 65535)); then
			APP_SV2_POOL_STRATUM_PORT="${sv2_pool_port}"
		elif [[ -n "${sv2_pool_port}" ]] && [[ "${sv2_pool_port}" != "null" ]]; then
			echo "Warning (${EXPORTS_APP_ID}): POOL_STRATUM_PORT is '${sv2_pool_port}', which is not a port number between 1 and 65535. Using ${SV2_POOL_DEFAULT_STRATUM_PORT}." >&2
		fi
	fi
} > /dev/null || true

export APP_SV2_POOL_STRATUM_PORT

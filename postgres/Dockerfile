FROM postgres:17.12-trixie@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57

# Reuse Debian's privilege-drop utility instead of shipping gosu's embedded Go runtime.
# Fail the build if the pinned upstream entrypoint changes its privilege-drop call.
RUN set -eu; \
    entrypoint=/usr/local/bin/docker-entrypoint.sh; \
    test "$(grep -Fc 'exec gosu postgres "$BASH_SOURCE" "$@"' "$entrypoint")" = 1; \
    command -v setpriv; \
    sed -i 's/exec gosu postgres /exec setpriv --reuid=postgres --regid=postgres --init-groups -- /' "$entrypoint"; \
    bash -n "$entrypoint"; \
    rm /usr/local/bin/gosu

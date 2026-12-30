# Read by bash before each command of a session, through BASH_ENV. The host runs as plain Node, and its own helpers must too. But
# an Electron program that a session starts would become plain Node as well and never open. `bin/node` sets this again for itself.
unset ELECTRON_RUN_AS_NODE BASH_ENV
if [ -n "${FISHBALL_BASH_ENV+x}" ]; then
  export BASH_ENV="$FISHBALL_BASH_ENV"
  unset FISHBALL_BASH_ENV
  [ -r "$BASH_ENV" ] && . "$BASH_ENV"
fi

#!/bin/bash
set -Eeuo pipefail
umask 077
ulimit -c 0
[[ $EUID == 0 && ${SULMATE_PROJECT:-} == any && -z ${SULMATE_STAGE:-} ]]
[[ /proc/$$/fd/9 -ef /opt/sulmate/locks/project-any.lock ]]
cd /opt/sulmate/apps/any
[[ $PWD == "$(pwd -P)" && $(stat -c '%u:%g:%a' .) == 0:0:700 ]]
for f in host_update.py verify.py; do
    [[ -f $f && ! -L $f && $(stat -c '%u:%g:%a:%h' "$f") == 0:0:600:1 ]]
done
exec /usr/bin/python3 -I -B ./host_update.py "$@"

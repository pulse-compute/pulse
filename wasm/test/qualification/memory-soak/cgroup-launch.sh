#!/bin/sh
# Enter the fresh leaf before exec: Node initialization must be charged there.
set -eu
cgroup_leaf=$1
node_binary=$2
shift 2
printf '%s\n' "$$" > "$cgroup_leaf/cgroup.procs"
exec "$node_binary" "$@"

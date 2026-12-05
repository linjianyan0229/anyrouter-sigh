#!/usr/bin/env bash
set -Eeuo pipefail

project_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_dir"
exec 9>"$project_dir/.docker-update.lock"
flock -n 9 || exit 0

compose=(docker compose --project-directory "$project_dir" -f "$project_dir/docker-compose.yml")
image="$("${compose[@]}" config --images anyrouter)"
if [[ "$image" == "anyrouter-insights:local" ]]; then
  printf '%s\n' '请先在 .env 中设置 ANYROUTER_IMAGE 为发布的镜像地址。' >&2
  exit 1
fi

# Web settings and the companion updater own scheduled installation.
if [[ "${1:-}" == "--scheduled" || -n "${INVOCATION_ID:-}" ]]; then
  printf '%s\n' '定时更新由管理台设置及 updater 容器执行。'
  exit 0
fi

container_id="$("${compose[@]}" ps -aq anyrouter)"
previous_image=""
if [[ -n "$container_id" ]]; then
  previous_image="$(docker inspect --format '{{.Image}}' "$container_id")"
fi

"${compose[@]}" pull anyrouter
new_image="$(docker image inspect --format '{{.Id}}' "$image")"
if [[ "$previous_image" == "$new_image" ]] && [[ "$(docker inspect --format '{{.State.Health.Status}}' "$container_id")" == "healthy" ]]; then
  "${compose[@]}" up -d --no-build --pull never --wait --wait-timeout 120 updater
  printf '%s\n' '镜像已是当前版本。'
  exit 0
fi

if "${compose[@]}" up -d --no-build --pull never --wait --wait-timeout 120 anyrouter; then
  "${compose[@]}" up -d --no-build --pull never --wait --wait-timeout 120 updater
  printf '%s\n' 'AnyRouter 已更新，健康检查通过。'
  exit 0
fi

if [[ -n "$previous_image" ]]; then
  rollback_file="$(mktemp "$project_dir/.docker-rollback.XXXXXX.yml")"
  trap 'rm -f -- "$rollback_file"' EXIT
  printf 'services:\n  anyrouter:\n    image: "%s"\n' "$previous_image" >"$rollback_file"
  "${compose[@]}" -f "$rollback_file" up -d --no-build --pull never --wait --wait-timeout 120 anyrouter
  printf '%s\n' '新版本健康检查失败，已恢复更新前的镜像。' >&2
fi
exit 1

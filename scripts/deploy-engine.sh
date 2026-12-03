#!/usr/bin/env bash
set -euo pipefail

lane=$1
migration=$2
before=$3
case "$lane" in
  staging) name=doctorcre-engine-staging; env=staging ;;
  production) name=doctorcre-engine; env= ;;
  *) exit 2 ;;
esac
cfg=(--env "$env" --name "$name")
wrangler=./node_modules/.bin/wrangler
out="$RUNNER_TEMP/$name.jsonl"
version=
live="https://$name.joe-bookout-carr-us.workers.dev"
log() { echo "$1" | tee -a "$RUNNER_TEMP/deploy.log"; }
hide() { sed -E 's#[a-z0-9.-]+\.workers\.dev#<hidden>.workers.dev#g'; }
active() {
  "$wrangler" deployments status "${cfg[@]}" --json |
    jq -er '.versions | select(length == 1 and .[0].percentage == 100) | .[0].version_id'
}
capture() {
  local baseline=$1 current metadata tag health
  current=$(active)
  [[ "$current" =~ ^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]]
  metadata=$("$wrangler" versions view "$current" "${cfg[@]}" --json)
  tag=$(jq -er --arg id "$current" 'select(.id == $id) | .annotations["workers/tag"] // ""' <<< "$metadata")
  if [[ "$tag" =~ ^[0-9a-f]{40}$ ]]; then
    git merge-base --is-ancestor "$tag" "$SOURCE_SHA"
    # A failed migration can leave health down while the provider still proves the active source.
    if health=$(curl -fsS --max-time 15 "$live/health") && jq -e '.ok == true' <<< "$health" >/dev/null; then
      jq -e --arg version "$current" --arg tag "$tag" '.version == $version and .release == $tag' <<< "$health" >/dev/null
    else
      log "$name: public health unavailable; active provider source $tag permits a forward deploy"
    fi
  else
    if [ -n "$tag" ]; then [[ "$tag" =~ ^[0-9a-f]{7}$ && "$baseline" == "$tag"* ]]; fi
    healthy "$live" "$current" 1 "$tag"
  fi
  echo "$lane=$current" >> "$GITHUB_OUTPUT"
}
healthy() {
  for _ in $(seq "$3"); do
    if curl -fsS --max-time 10 "$1/health" |
       jq -e --arg version "$2" --arg release "$4" \
         '.ok == true and .version == $version and ($release == "" or .release == $release)' >/dev/null; then
      return 0
    fi
    sleep 5
  done
  return 1
}
restore() {
  log "$name: $1"
  if [ "$migration" = true ]; then
    log "$name: migration recovery is forward only"
  else
    current=$(active) || current=
    if [ "$current" = "$before" ]; then
      log "$name: traffic still serves $before"
    elif [ "$current" = "$version" ] &&
         "$wrangler" rollback "$before" "${cfg[@]}" --yes --message "$1 for $SOURCE_SHA" 2>&1 | hide &&
         healthy "$live" "$before" 12 ""; then
      log "$name: restored $before"
    else
      log "ROLLBACK FAILED for $name: inspect live traffic before restoring $before"
    fi
  fi
  exit 1
}
promote() {
  for attempt in 1 2 3 4 5 6; do
    [ "$(active)" = "$before" ] || return 1
    "$wrangler" versions deploy "$version@100" "${cfg[@]}" --yes --message "$SOURCE_SHA" 2>&1 |
      tee "$RUNNER_TEMP/promote.out" | hide && return 0
    grep -q 'code: 100146' "$RUNNER_TEMP/promote.out" || return 1
    [ "$attempt" -lt 6 ] || return 1
    sleep 10
  done
}
direct_deploy() {
  [ "$(active)" = "$before" ] || exit 1
  # Keep relative paths while leaving existing crons in place until health passes.
  deploy_config=$(mktemp "$PWD/.deploy.XXXXXX.jsonc")
  trap 'rm -f -- "$deploy_config"' EXIT
  node --input-type=module <<'NODE' > "$deploy_config"
import { experimental_readRawConfig } from "wrangler";
const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });
delete rawConfig.triggers?.crons;
delete rawConfig.env?.staging?.triggers?.crons;
console.log(JSON.stringify(rawConfig));
NODE
  if ! WRANGLER_OUTPUT_FILE_PATH="$out" "$wrangler" deploy "${cfg[@]}" --config "$deploy_config" \
       --tag "$SOURCE_SHA" --message "$SOURCE_SHA" 2>&1 | hide; then
    version=$(jq -er 'select(.type == "deploy") | .version_id' "$out" 2>/dev/null) || version=
    restore "direct deploy failed"
  fi
  version=$(jq -er 'select(.type == "deploy") | .version_id' "$out") || restore "direct deploy returned no version"
}

if [ "$migration" = capture ]; then
  capture "$before"
  exit 0
fi

[ "$(active)" = "$before" ] || { log "$name: captured version changed before deployment"; exit 1; }
log "$name: prior version $before"
if [ "$migration" = true ]; then
  log "$name: direct deploy (migration)"
  direct_deploy
else
  WRANGLER_OUTPUT_FILE_PATH="$out" "$wrangler" versions upload "${cfg[@]}" \
    --tag "$SOURCE_SHA" --message "$SOURCE_SHA" 2>&1 | hide
  version=$(jq -er 'select(.type == "version-upload") | .version_id' "$out")
  if preview=$(jq -er 'select(.type == "version-upload") | .preview_url | strings | select(length > 0)' "$out"); then
    healthy "$preview" "$version" 12 "$SOURCE_SHA" || { log "$name: preview health failed"; exit 1; }
    promote || restore "promotion failed"
  else
    log "$name: no preview URL; deploying directly"
    direct_deploy
  fi
fi
healthy "$live" "$version" 12 "$SOURCE_SHA" || restore "live health failed"
"$wrangler" triggers deploy "${cfg[@]}" 2>&1 | hide || restore "trigger update failed"
healthy "$live" "$version" 12 "$SOURCE_SHA" || restore "health failed after trigger update"
log "$name: verified $SOURCE_SHA at $version"
echo "version=$version" >> "$GITHUB_OUTPUT"

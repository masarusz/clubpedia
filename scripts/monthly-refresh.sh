#!/bin/bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPORT_DIR="$REPO_ROOT/reports"
RUN_DATE="$(date +%F)"
LOG_PATH="$REPORT_DIR/monthly-refresh-$RUN_DATE.log"
GUARD_PATH="$REPORT_DIR/refresh-guard.txt"
DRY_RUN=0
FORCE_HOLD=0
CURRENT_STEP="startup"
TARGET_VERSION="unknown"
PREFLIGHT_PASSED=0
START_BRANCH=""
START_HEAD=""
RUN_DIR=""
RUN_GUARD=""
SAVED_GUARD=""
GUARD_PUBLISHED=0
FAILURE_COPY=""
CLEANUP_STATUS=""
OUTSIDE_PATHS=""
REF_STATE=""
OLD_COPIES=""
TAG_PUSHED=no
COMMIT_COMPLETED=0

for argument in "$@"; do
  case "$argument" in
    --dry-run) DRY_RUN=1 ;;
    --force-hold) FORCE_HOLD=1 ;;
    *) echo "usage: $0 [--dry-run | --force-hold]" >&2; exit 1 ;;
  esac
done
if [[ $DRY_RUN -eq 1 && $FORCE_HOLD -eq 1 ]]; then
  echo "--dry-run and --force-hold are mutually exclusive" >&2
  exit 1
fi
if [[ -z "${NOTIFY_DIR:-}" ]]; then
  echo "NOTIFY_DIR is required" >&2
  exit 1
fi

mkdir -p "$REPORT_DIR" "$NOTIFY_DIR"
: > "$LOG_PATH"
cd "$REPO_ROOT"

# /usr/bin/git may be blocked by an unaccepted Xcode licence. Match deploy.sh.
if ! git --version >/dev/null 2>&1; then
  git() { /Library/Developer/CommandLineTools/usr/bin/git "$@"; }
fi

timestamp() { date '+%Y-%m-%d %H:%M:%S%z'; }
log() { printf '[%s] %s\n' "$(timestamp)" "$*" | tee -a "$LOG_PATH"; }
run_logged() {
  log "START $CURRENT_STEP"
  if "$@" >> "$LOG_PATH" 2>&1; then
    log "PASS  $CURRENT_STEP"
    return 0
  else
    local code=$?
    log "FAIL  $CURRENT_STEP (exit $code)"
    return "$code"
  fi
}

current_version() {
  node -e 'const fs=require("fs");const s=fs.readFileSync(process.argv[1],"utf8");const m=s.match(/VERSION\s*=\s*'"'"'(\d+\.\d+\.\d+)'"'"'/);if(!m)process.exit(1);process.stdout.write(m[1])' "$REPO_ROOT/public/js/version.js"
}

write_status() {
  local outcome="$1"
  local detail_source="$2"
  local report_path="${3:-$GUARD_PATH}"
  local status_path="$NOTIFY_DIR/clubpedia-refresh-status.md"
  {
    printf '# Clubpedia refresh %s\n\n' "$outcome"
    printf -- '- Date: %s\n' "$RUN_DATE"
    printf -- '- Version: %s\n' "$TARGET_VERSION"
    printf -- '- Guard report: `%s`\n' "$report_path"
    printf -- '- Log: `%s`\n' "$LOG_PATH"
    printf -- '- Step: %s\n\n' "$CURRENT_STEP"
    if [[ -n "$CLEANUP_STATUS" ]]; then
      printf -- '- Failure copy: %s; %s\n' "${FAILURE_COPY:-unavailable}" "$CLEANUP_STATUS"
    fi
    if [[ -n "$REF_STATE" ]]; then printf '%s\n' "$REF_STATE"; fi
    if [[ -n "$OUTSIDE_PATHS" ]]; then printf -- '- Paths left in place:%s\n' "$OUTSIDE_PATHS"; fi
    if [[ -n "$OLD_COPIES" ]]; then printf -- '- Older failure copies:%s\n' "$OLD_COPIES"; fi
    if [[ "$detail_source" == "$GUARD_PATH" && -f "$report_path" ]]; then
      printf '## Guard report (first 40 lines)\n\n```text\n'
      sed -n '1,40p' "$report_path"
    else
      printf '## Failing step (last 40 log lines)\n\n```text\n'
      tail -40 "$LOG_PATH"
    fi
    printf '```\n'
  } > "$status_path"
  log "STATUS $status_path"
}

notify_failure() {
  local outcome="$1"
  command -v osascript >/dev/null 2>&1 || return 0
  osascript -e "display notification \"See the monthly refresh status file.\" with title \"Clubpedia refresh $outcome\"" >/dev/null 2>&1 || true
}

make_run_dir() {
  if [[ -z "$RUN_DIR" ]]; then
    RUN_DIR="$(mktemp -d "$REPORT_DIR/.monthly-refresh.XXXXXXXX")" || return 1
  fi
}

run_guard() {
  local code=0
  make_run_dir || return 1
  RUN_GUARD="$RUN_DIR/refresh-guard.txt"
  node "$REPO_ROOT/tools/refresh-guard.mjs" --report "$RUN_GUARD" "$@" || code=$?
  if [[ -f "$RUN_GUARD" ]]; then
    cp "$RUN_GUARD" "$GUARD_PATH" || return 1
    GUARD_PUBLISHED=1
  fi
  return "$code"
}

copy_verified() {
  local source="$1" destination="$2" original copied
  cp -pP "$source" "$destination" || return 1
  if [[ -L "$source" ]]; then
    original="$(readlink "$source" && printf .)" || return 1
    copied="$(readlink "$destination" && printf .)" || return 1
    [[ "$original" == "$copied" ]]
  else
    cmp -s "$source" "$destination"
  fi
}

writable_by_refresh() {
  case "$1" in
    public/*|tools/sources.lock.json|curated/clubs.json|README.md|tests/ui.test.mjs) return 0 ;;
    # writeAtomic in tools/lib/source-api.mjs can leave this file on failure.
    tools/sources.lock.json.tmp-*)
      [[ "$1" =~ ^tools/sources[.]lock[.]json[.]tmp-[0-9]+-[0-9a-f]*$ ]] ;;
    *) return 1 ;;
  esac
}

record_ref_state() {
  local head="$1" origin tag contains=unknown paths
  origin="$(git rev-parse --verify refs/remotes/origin/main 2>/dev/null)" || origin=unknown
  if [[ "$origin" != unknown ]]; then
    git merge-base --is-ancestor "$head" "$origin"
    case $? in 0) contains=yes ;; 1) contains=no ;; esac
  fi
  tag="$(git rev-parse --verify "refs/tags/v$TARGET_VERSION" 2>/dev/null)" || tag=absent
  paths="$(git status --porcelain=v1 --no-renames --untracked-files=all | paste -sd ';' -)" || paths=unknown
  printf -v REF_STATE '%s\n%s\n%s\n%s' \
    "- HEAD: $head (started at $START_HEAD)" \
    "- origin/main contains HEAD: $contains (tip $origin)" \
    "- Tag v$TARGET_VERSION: $tag (tag push completed: $TAG_PUSHED)" \
    "- Uncommitted paths: ${paths:-none}"
}

safe_parents() {
  local path="$1"
  while [[ "$path" == */* ]]; do
    path="${path%/*}"
    if [[ -L "$path" || ( -e "$path" && ! -d "$path" ) ]]; then return 1; fi
  done
  return 0
}

snapshot_and_restore() {
  local stamp candidate offset=0 entry path quoted head branch code
  local -a copies
  CLEANUP_STATUS="not restored (copy or verification failed)"
  head="$(git rev-parse HEAD)" || head=unknown
  if [[ "$head" != "$START_HEAD" || "$COMMIT_COMPLETED" -eq 1 ]]; then record_ref_state "$head"; fi
  make_run_dir || return 1

  stamp="$(date +%s)" || return 1
  while :; do
    candidate="$NOTIFY_DIR/failed-$(date -r "$((stamp + offset))" +%Y-%m-%d-%H%M%S)" || return 1
    if mkdir "$candidate" 2>/dev/null; then break; fi
    [[ -e "$candidate" || -L "$candidate" ]] || return 1
    offset=$((offset + 1))
  done
  FAILURE_COPY="$candidate"
  copies=( "$NOTIFY_DIR"/failed-????-??-??-??????/ )
  for ((offset=0; offset<${#copies[@]}-6; offset++)); do
    printf -v quoted '%q' "${copies[offset]%/}"
    OLD_COPIES="$OLD_COPIES $quoted"
  done

  git status --porcelain=v1 -z --no-renames --untracked-files=all > "$RUN_DIR/changed-paths.z" || return 1
  git diff --binary --no-ext-diff --no-textconv --no-renames "$START_HEAD" -- > "$RUN_DIR/changes.patch" || return 1
  git diff --cached --binary --no-ext-diff --no-textconv --no-renames "$START_HEAD" -- > "$RUN_DIR/index.patch" || return 1
  git diff --name-only -z --no-renames "$START_HEAD" "$head" -- > "$RUN_DIR/committed-paths.z" || return 1
  copy_verified "$LOG_PATH" "$candidate/${LOG_PATH##*/}" || return 1
  if [[ -n "$RUN_GUARD" && -f "$RUN_GUARD" ]]; then
    copy_verified "$RUN_GUARD" "$candidate/refresh-guard.txt" || return 1
    SAVED_GUARD="$candidate/refresh-guard.txt"
  fi

  : > "$RUN_DIR/restore-tracked" || return 1
  : > "$RUN_DIR/remove-new" || return 1
  : > "$RUN_DIR/copy-paths" || return 1
  while IFS= read -r -d '' entry; do
    path="${entry:3}"
    printf '%s\0' "$path" >> "$RUN_DIR/copy-paths" || return 1
    if [[ "${entry:0:2}" == '??' ]]; then
      [[ -f "$path" || -L "$path" ]] || return 1
      git diff --binary --no-ext-diff --no-textconv --no-index -- /dev/null "$path" >> "$RUN_DIR/changes.patch"
      code=$?
      [[ "$code" -eq 1 ]] || return 1
    fi
    if writable_by_refresh "$path"; then
      if [[ "${entry:0:2}" == '??' ]]; then
        printf '%s\0' "$path" >> "$RUN_DIR/remove-new" || return 1
      else
        printf '%s\0' "$path" >> "$RUN_DIR/restore-tracked" || return 1
      fi
    else
      printf -v quoted '%q' "$path"
      OUTSIDE_PATHS="$OUTSIDE_PATHS $quoted"
    fi
  done < "$RUN_DIR/changed-paths.z"

  for path in changed-paths.z committed-paths.z changes.patch index.patch; do
    copy_verified "$RUN_DIR/$path" "$candidate/$path" || return 1
  done
  # Copy both uncommitted paths and files changed by a completed commit.
  cat "$RUN_DIR/committed-paths.z" >> "$RUN_DIR/copy-paths" || return 1
  while IFS= read -r -d '' path; do
    safe_parents "$path" || continue
    if [[ -L "$path" || -f "$path" ]]; then
      mkdir -p "$candidate/files/${path%"${path##*/}"}" || return 1
      # A path can appear in both lists or as both deleted and re-created.
      if [[ ! -e "$candidate/files/$path" && ! -L "$candidate/files/$path" ]]; then
        copy_verified "./$path" "$candidate/files/$path" || return 1
      fi
    elif [[ -e "$path" && ! -d "$path" ]]; then
      return 1
    fi
  done < "$RUN_DIR/copy-paths"

  branch="$(git branch --show-current)" || branch=unknown
  head="$(git rev-parse HEAD)" || head=unknown
  if [[ "$head" != "$START_HEAD" || "$branch" != "$START_BRANCH" ]]; then
    if [[ "$head" != "$START_HEAD" ]]; then record_ref_state "$head"; fi
    CLEANUP_STATUS="not restored (branch or HEAD changed, branch ${branch:-detached})"
    return 0
  fi

  if [[ "$COMMIT_COMPLETED" -eq 1 ]]; then
    CLEANUP_STATUS="not restored (refresh commit completed)"
    return 0
  fi

  # A regular path replaced by a directory or a symlinked parent needs manual
  # resolution. Passing a directory pathspec to Git can affect its descendants.
  while IFS= read -r -d '' path; do
    if [[ -d "$path" && ! -L "$path" ]]; then
      CLEANUP_STATUS="not restored (a tracked file was replaced by a directory)"
      return 0
    fi
    if ! safe_parents "$path"; then
      CLEANUP_STATUS="not restored (a parent path is no longer a directory)"
      return 0
    fi
  done < "$RUN_DIR/restore-tracked"

  if ! git status --porcelain=v1 -z --no-renames --untracked-files=all > "$RUN_DIR/latest-status" ||
     ! cmp -s "$RUN_DIR/changed-paths.z" "$RUN_DIR/latest-status"; then
    CLEANUP_STATUS="not restored (working tree or index changed during the copy)"
    return 0
  fi
  CLEANUP_STATUS="not restored (restore failed or was incomplete)"
  while IFS= read -r -d '' path; do
    rm -f -- "$path" || return 1
  done < "$RUN_DIR/remove-new"
  if [[ -s "$RUN_DIR/restore-tracked" ]]; then
    git --literal-pathspecs restore --source="$START_HEAD" --staged --worktree \
      --pathspec-from-file="$RUN_DIR/restore-tracked" --pathspec-file-nul || return 1
  fi
  git status --porcelain=v1 -z --no-renames --untracked-files=all > "$RUN_DIR/latest-status" || return 1
  while IFS= read -r -d '' entry; do
    if writable_by_refresh "${entry:3}"; then return 1; fi
  done < "$RUN_DIR/latest-status"
  if [[ -s "$RUN_DIR/latest-status" ]]; then
    CLEANUP_STATUS="not restored (paths outside the refresh scope remain; refresh paths restored)"
  else
    CLEANUP_STATUS="restored"
  fi
}

finalize() {
  local outcome="$1" source="$2" report="$GUARD_PATH"
  trap '' INT TERM HUP
  trap - EXIT
  set +eu
  if [[ "$outcome" == BROKE || "$outcome" == HOLD ]]; then
    CLEANUP_STATUS="not restored (preflight did not pass)"
    if [[ "$PREFLIGHT_PASSED" -eq 1 ]]; then
      snapshot_and_restore || true
      if [[ -n "$SAVED_GUARD" && ( "$outcome" == HOLD || "$GUARD_PUBLISHED" -eq 0 ) ]]; then
        report="$SAVED_GUARD"
      elif [[ "$GUARD_PUBLISHED" -eq 0 ]]; then
        report="unavailable"
      fi
    fi
  fi
  write_status "$outcome" "$source" "$report"
  if [[ "$outcome" != DEPLOYED && "$outcome" != "DRY RUN PASS" ]]; then notify_failure "$outcome"; fi
  if [[ -n "$RUN_DIR" ]]; then
    rm -f -- "$RUN_DIR/"{refresh-guard.txt,changed-paths.z,committed-paths.z,changes.patch,index.patch,restore-tracked,remove-new,copy-paths,latest-status}
    rmdir "$RUN_DIR"
  fi
}

finish() {
  local outcome="$1" code="$2" source="$3"
  finalize "$outcome" "$source"
  log "OUTCOME $outcome"
  if [[ -n "$FAILURE_COPY" ]]; then cp -pP "$LOG_PATH" "$FAILURE_COPY/${LOG_PATH##*/}" || true; fi
  exit "$code"
}

unexpected_exit() {
  local code="$1"
  [[ "$code" -ne 0 ]] || return 0
  trap '' INT TERM HUP
  set +e
  log "BROKE: unexpected exit $code during $CURRENT_STEP"
  finalize BROKE "$LOG_PATH"
  log "OUTCOME BROKE"
  if [[ -n "$FAILURE_COPY" ]]; then cp -pP "$LOG_PATH" "$FAILURE_COPY/${LOG_PATH##*/}" || true; fi
  exit "$code"
}
trap 'unexpected_exit "$?"' EXIT
trap 'unexpected_exit 130' INT
trap 'unexpected_exit 143' TERM
trap 'unexpected_exit 129' HUP

CURRENT_STEP="preflight: main, clean, origin/main, no iCloud conflicts"
TARGET_VERSION="$(current_version 2>/dev/null || printf unknown)"
log "Clubpedia monthly refresh $RUN_DATE"

START_BRANCH="$(git branch --show-current)"
START_HEAD="$(git rev-parse HEAD)"
if [[ "$START_BRANCH" != "main" ]]; then
  log "BROKE: current branch is not main"
  finish "BROKE" 1 "$LOG_PATH"
fi
PREFLIGHT_STATUS="$(git status --porcelain --no-renames --untracked-files=all)"
if [[ -n "$PREFLIGHT_STATUS" ]]; then
  log "BROKE: working tree is not clean"
  finish "BROKE" 1 "$LOG_PATH"
fi
CONFLICTS=()
while IFS= read -r path; do CONFLICTS+=( "$path" ); done < <(find "$REPO_ROOT" -path "$REPO_ROOT/.cache" -prune -o -name '* [0-9]*' -print)
if [[ ${#CONFLICTS[@]} -gt 0 ]]; then
  printf '%s\n' "${CONFLICTS[@]}" >> "$LOG_PATH"
  log "BROKE: iCloud conflict copies found"
  finish "BROKE" 1 "$LOG_PATH"
fi
if ! run_logged git fetch origin main; then finish "BROKE" 1 "$LOG_PATH"; fi
if ! git show-ref --verify --quiet refs/remotes/origin/main || [[ "$START_HEAD" != "$(git rev-parse refs/remotes/origin/main)" ]]; then
  log "BROKE: main is not exactly up to date with origin/main"
  finish "BROKE" 1 "$LOG_PATH"
fi

if [[ "$(git branch --show-current)" != "$START_BRANCH" || "$(git rev-parse HEAD)" != "$START_HEAD" ]]; then
  log "BROKE: branch or HEAD changed during preflight"
  finish "BROKE" 1 "$LOG_PATH"
fi
PREFLIGHT_PASSED=1

if [[ $FORCE_HOLD -eq 1 ]]; then
  CURRENT_STEP="refresh guard (forced HOLD)"
  set +e
  run_guard --synthetic-hold >> "$LOG_PATH" 2>&1
  GUARD_CODE=$?
  set -e
  if [[ $GUARD_CODE -ne 2 ]]; then
    log "BROKE: forced guard returned $GUARD_CODE instead of 2"
    finish "BROKE" 1 "$LOG_PATH"
  fi
  log "HOLD: synthetic guard rule triggered"
  finish "HOLD" 2 "$GUARD_PATH"
fi

CURRENT_STEP="fetch refreshed sources with pinned openfootball SHA"
OPENFOOTBALL_SHA="$(node -e 'const x=require(process.argv[1]);if(!/^[0-9a-f]{40}$/i.test(x.openfootball?.sha||""))process.exit(1);process.stdout.write(x.openfootball.sha)' "$REPO_ROOT/tools/sources.lock.json")" \
  || { log "BROKE: current lock has no valid openfootball SHA"; finish "BROKE" 1 "$LOG_PATH"; }
if ! run_logged node "$REPO_ROOT/tools/fetch-sources.mjs" --refresh --openfootball-sha "$OPENFOOTBALL_SHA"; then finish "BROKE" 1 "$LOG_PATH"; fi

CURRENT_STEP="build data"
if ! run_logged node "$REPO_ROOT/tools/build-data.mjs"; then finish "BROKE" 1 "$LOG_PATH"; fi

CURRENT_STEP="refresh guard"
set +e
run_guard >> "$LOG_PATH" 2>&1
GUARD_CODE=$?
set -e
if [[ $GUARD_CODE -eq 2 ]]; then log "HOLD: refresh guard found protected changes"; finish "HOLD" 2 "$GUARD_PATH"; fi
if [[ $GUARD_CODE -ne 0 ]]; then log "BROKE: refresh guard failed with exit $GUARD_CODE"; finish "BROKE" 1 "$LOG_PATH"; fi
log "PASS  $CURRENT_STEP"

CURRENT_STEP="test suite before version bump"
if ! run_logged node "$REPO_ROOT/tests/run.mjs"; then finish "BROKE" 1 "$LOG_PATH"; fi

CURRENT_STEP="audit before push"
if [[ ! -x "$REPO_ROOT/audit-before-push" ]]; then
  log "BROKE: audit-before-push is absent or not executable"
  finish "BROKE" 1 "$LOG_PATH"
fi
if ! run_logged "$REPO_ROOT/audit-before-push"; then finish "BROKE" 1 "$LOG_PATH"; fi

if [[ $DRY_RUN -eq 1 ]]; then
  finish "DRY RUN PASS" 0 "$GUARD_PATH"
fi

CURRENT_STEP="patch version bump and README changelog"
OLD_VERSION="$(current_version)"
TARGET_VERSION="$(node -e 'const p=process.argv[1].split(".").map(Number);p[2]+=1;process.stdout.write(p.join("."))' "$OLD_VERSION")"
if ! run_logged node -e '
  const fs = require("fs"); const path = require("path");
  const [root, oldVersion, nextVersion, date] = process.argv.slice(1);
  function replaceFile(file, transform) { const before=fs.readFileSync(file,"utf8"); const after=transform(before); if(after===before) throw new Error(`expected replacement absent: ${file}`); fs.writeFileSync(file,after); }
  function walk(dir) { for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())walk(file);else {const before=fs.readFileSync(file,"utf8");const after=before.replaceAll(`?v=${oldVersion}`,`?v=${nextVersion}`);if(after!==before)fs.writeFileSync(file,after);}} }
  replaceFile(path.join(root,"public/js/version.js"),s=>s.replaceAll(oldVersion,nextVersion));
  walk(path.join(root,"public"));
  replaceFile(path.join(root,"tests/ui.test.mjs"),s=>s.replaceAll(oldVersion,nextVersion));
  replaceFile(path.join(root,"README.md"),s=>{s=s.replace(`> Status: v${oldVersion}`,`> Status: v${nextVersion}`);return s.replace("## Changelog\n",`## Changelog\n\n- **v${nextVersion}** — Monthly data refresh (${date}).\n`);});
' "$REPO_ROOT" "$OLD_VERSION" "$TARGET_VERSION" "$RUN_DATE"; then finish "BROKE" 1 "$LOG_PATH"; fi

CURRENT_STEP="test suite after version bump"
if ! run_logged node "$REPO_ROOT/tests/run.mjs"; then finish "BROKE" 1 "$LOG_PATH"; fi

CURRENT_STEP="commit monthly refresh"
GUARD_SUMMARY="$(sed -n '1,40p' "$GUARD_PATH")"
if ! run_logged git add -- "$REPO_ROOT/public" "$REPO_ROOT/tools/sources.lock.json" "$REPO_ROOT/curated" "$REPO_ROOT/README.md" "$REPO_ROOT/tests"; then finish "BROKE" 1 "$LOG_PATH"; fi
if ! run_logged git commit -m "v$TARGET_VERSION: monthly data refresh $RUN_DATE" -m "$GUARD_SUMMARY"; then finish "BROKE" 1 "$LOG_PATH"; fi

COMMIT_COMPLETED=1
CURRENT_STEP="push main"
if ! run_logged git push origin main; then finish "BROKE" 1 "$LOG_PATH"; fi
CURRENT_STEP="deploy site"
if ! run_logged "$REPO_ROOT/scripts/deploy.sh"; then finish "BROKE" 1 "$LOG_PATH"; fi
CURRENT_STEP="tag release"
if ! run_logged git tag "v$TARGET_VERSION"; then finish "BROKE" 1 "$LOG_PATH"; fi
if ! run_logged git push origin "v$TARGET_VERSION"; then finish "BROKE" 1 "$LOG_PATH"; fi
TAG_PUSHED=yes
CURRENT_STEP="audit after push"
if ! run_logged "$REPO_ROOT/audit-before-push"; then finish "BROKE" 1 "$LOG_PATH"; fi

finish "DEPLOYED" 0 "$GUARD_PATH"

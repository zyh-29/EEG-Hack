#!/bin/bash
# Claude Code Stop hook: commit all changes and push the current branch.
# Set AUTOPUSH_DRY_RUN=1 to print what would happen without committing/pushing.
# Disable via /hooks or by removing the Stop entry in .claude/settings.local.json.

set -u
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0

msg() { printf '{"systemMessage": "autopush: %s"}\n' "$1"; }

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0
branch=$(git symbolic-ref --short -q HEAD) || { msg "skipped (detached HEAD)"; exit 0; }

gitdir=$(git rev-parse --git-dir)
if [ -e "$gitdir/MERGE_HEAD" ] || [ -d "$gitdir/rebase-merge" ] || [ -d "$gitdir/rebase-apply" ]; then
  msg "skipped (merge or rebase in progress)"; exit 0
fi

dry=${AUTOPUSH_DRY_RUN:-0}

git add -A

# Never commit large files (GitHub rejects >100 MB; model weights live locally).
big=""
while IFS= read -r f; do
  [ -f "$f" ] || continue
  if [ "$(wc -c < "$f")" -gt 52428800 ]; then git reset -q -- "$f"; big="$big $f"; fi
done < <(git diff --cached --name-only --diff-filter=AM)
[ -n "$big" ] && msg "skipped large files:$big"

staged=$(git diff --cached --name-only)

# Refuse to commit anything that looks like a secret.
secrets=$(printf '%s\n' "$staged" | grep -E '(^|/)(\.env(\..*)?|credentials\.json|settings\.local\.json|.*\.pem)$' | grep -vE '\.example$' || true)
if [ -n "$secrets" ]; then
  git reset -q
  msg "BLOCKED: refusing to commit possible secrets: $(echo $secrets | tr '\n' ' ')"
  exit 0
fi

if [ -n "$staged" ]; then
  count=$(printf '%s\n' "$staged" | wc -l | tr -d ' ')
  areas=$(printf '%s\n' "$staged" | awk -F/ '{print (NF>1 ? $1 : "root")}' | sort -u | paste -sd, - | sed 's/,/, /g')
  subject="autopush: update $areas ($count files)"
  if [ "$dry" = "1" ]; then
    git reset -q
    echo "[dry run] would commit: $subject"
    printf '%s\n' "$staged" | sed 's/^/  /' | head -40
  else
    git commit -q -m "$subject" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" \
      || { msg "commit failed"; exit 0; }
  fi
fi

if [ "$dry" = "1" ]; then
  echo "[dry run] would push $branch to origin"
  exit 0
fi

# Push only if there is something the remote doesn't have.
if git rev-parse -q --verify "@{u}" >/dev/null 2>&1 && [ -z "$(git log --oneline @{u}..HEAD)" ]; then
  exit 0
fi

if out=$(git push -q -u origin "$branch" 2>&1); then
  msg "pushed $branch ($(git rev-parse --short HEAD))"
else
  msg "push failed: $(echo "$out" | tail -1 | tr -d '"\\')"
fi
exit 0

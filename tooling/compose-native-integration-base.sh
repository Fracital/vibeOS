#!/usr/bin/env bash
# Reproduce the shared integration tree without rerunning hand conflict edits.
# Uses the recorded two-parent merge and canonical root contract corrections.
set -euo pipefail
repo="${1:-.}"
branch="${2:-claude/native-integration-base}"
kernel=28d1ae34
vgtk=f0986494
merge=9654ba42
canonical=38f70206
git -C "$repo" cat-file -e "$canonical^{commit}"
test "$(git -C "$repo" rev-parse "$merge^1")" = "$(git -C "$repo" rev-parse "$kernel")"
test "$(git -C "$repo" rev-parse "$merge^2")" = "$(git -C "$repo" rev-parse "$vgtk")"
git -C "$repo" merge-base --is-ancestor c41f9a9 "$canonical"
git -C "$repo" merge-base --is-ancestor "$merge" "$canonical"
test -z "$(git -C "$repo" diff --name-only --diff-filter=U)"
if git -C "$repo" show-ref --verify --quiet "refs/heads/$branch"; then
  git -C "$repo" merge-base --is-ancestor "$canonical" "$branch"
else
  git -C "$repo" branch "$branch" "$canonical"
fi
git -C "$repo" rev-parse "$branch"

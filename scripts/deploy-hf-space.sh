#!/usr/bin/env bash
# Publish the backend (committed files in backend/ only) to a Hugging Face
# Docker Space. Nothing ignored by git (.env, data/, models/) is ever sent.
#
#   HF_TOKEN=hf_... scripts/deploy-hf-space.sh <hf-username>/<space-name>
#
# Create the Space first on huggingface.co (SDK: Docker, hardware: CPU basic
# (free)), and set its secrets there (see README, "Deploying").
set -euo pipefail

SPACE="${1:?usage: HF_TOKEN=... $0 <hf-username>/<space-name>}"
: "${HF_TOKEN:?set HF_TOKEN to a Hugging Face access token with write access}"
ROOT="$(git rev-parse --show-toplevel)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

if [ -n "$(git -C "$ROOT" status --porcelain -- backend)" ]; then
  echo "backend/ has uncommitted changes; commit them first (only committed files are deployed)." >&2
  exit 1
fi

git -C "$ROOT" archive HEAD:backend | tar -x -C "$WORK"
cat > "$WORK/README.md" <<'MD'
---
title: Recall Backend
emoji: 📷
colorFrom: gray
colorTo: indigo
sdk: docker
app_port: 7860
pinned: false
---

Recall backend (FastAPI). Requests require a Supabase sign-in token.
MD

AUTH="Authorization: Basic $(printf 'user:%s' "$HF_TOKEN" | base64 | tr -d '\n')"
cd "$WORK"
git init -q -b main
git add -A
git -c user.name="Recall deploy" -c user.email="deploy@localhost" commit -q -m "Deploy $(git -C "$ROOT" rev-parse --short HEAD)"
git -c http.extraHeader="$AUTH" push -q --force "https://huggingface.co/spaces/$SPACE" main
echo "Pushed. Build progress: https://huggingface.co/spaces/$SPACE (backend URL: https://${SPACE/\//-}.hf.space)"

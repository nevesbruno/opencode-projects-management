#!/usr/bin/env bash
set -euo pipefail

DIR="${1:-$HOME/.local/share/opencode/backups/projects-panel}"
CONFIRM="${2:-}"

if [[ ! -d "$DIR" ]]; then
  echo "Directory not found: $DIR"
  exit 1
fi

echo "Scanning: $DIR"
echo

mapfile -t dbs < <(find "$DIR" -maxdepth 1 -type f -name 'merge-*.db' | sort)
mapfile -t tmps < <(find "$DIR" -maxdepth 1 -type f -name 'merge-*.tmp' | sort)

# orphan journals: journal whose backup file referenced is missing AND no matching .backup.json/.db? 
# Spec: "lista backups legados (.db, journals órfãos) e só remove com --yes explícito"
# We'll list .db files and journals that have no backup.json and no db and are not useful? 
# Simpler: list legacy .db and any *.json journal that has no matching .backup.json and is v1-style orphan? 
# We'll be explicit.
orphans=()
while IFS= read -r j; do
  base_name=$(basename "$j" .json)
  if [[ ! -f "$DIR/$base_name.backup.json" && ! -f "$DIR/$base_name.db" ]]; then
    orphans+=("$j")
  fi
done < <(find "$DIR" -maxdepth 1 -type f -name 'merge-*.json' | sort)

echo "Legacy .db backups: ${#dbs[@]}"
for f in "${dbs[@]}"; do
  size=$(stat -c '%s' "$f" 2>/dev/null || stat -f '%z' "$f" 2>/dev/null || echo '?')
  echo "  DB  $size  $f"
done

echo
echo "Orphan journals (no .backup.json and no .db): ${#orphans[@]}"
for f in "${orphans[@]}"; do
  size=$(stat -c '%s' "$f" 2>/dev/null || stat -f '%z' "$f" 2>/dev/null || echo '?')
  echo "  JSON $size  $f"
done

echo
echo "Temp files: ${#tmps[@]}"
for f in "${tmps[@]}"; do
  echo "  TMP $f"
done

total=0
for f in "${dbs[@]}" "${orphans[@]}" "${tmps[@]}"; do
  if [[ -f "$f" ]]; then
    size=$(stat -c '%s' "$f" 2>/dev/null || stat -f '%z' "$f" 2>/dev/null || echo 0)
    total=$((total + size))
  fi
done
echo
echo "Total listed bytes: $total"

if [[ "$CONFIRM" != "--yes" ]]; then
  echo
  echo "Dry run only. Nothing removed."
  echo "To remove the listed files, run:"
  echo "  bash $0 "$DIR" --yes"
  exit 0
fi

echo
echo "Removing listed files..."
for f in "${dbs[@]}" "${orphans[@]}" "${tmps[@]}"; do
  if [[ -f "$f" ]]; then
    rm -f -- "$f"
    echo "  removed $f"
  fi
done
echo "Done."

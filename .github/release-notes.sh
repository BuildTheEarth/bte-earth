#!/usr/bin/env bash
# Writes the notes of a release: the commits that changed that part since its last version.
# Usage: release-notes.sh PART VERSION IMAGE
set -euo pipefail

part=$1 version=$2 image=$3
case "$part" in
	frontend) paths=(apps/frontend apps/api tools/setup) ;;
	# the versions of the Java libraries that are in these images; the plugin has none
	receiver | converter) paths=("apps/$part" packages gradle/libs.versions.toml) ;;
	plugin) paths=(apps/plugin packages/sync) ;;
esac

# the notes of 1.2.3 also cover its pre-releases
last=$(git tag --list "$part-[0-9]*" | { [[ "$version" == *-* ]] && cat || grep -vE '[0-9]-' || true; } | sed 's/\([0-9]\)-/\1~/' | sort -V | tail -1 | sed 's/~/-/')

if [[ "$part" != plugin ]]; then
	printf 'Image: `%s:%s`\n\n' "$image" "$version"
fi
echo '## Changes'
echo
git log --no-merges --format='- %s (%h)' "${last:-v0.3.19}..HEAD" -- "${paths[@]}"
echo
echo "Read [upgrading](https://github.com/${GITHUB_REPOSITORY:-BuildTheEarth/bte-earth}/blob/main/docs/upgrading.md) first: it says what needs work by hand."

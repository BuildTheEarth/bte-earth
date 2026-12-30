#!/usr/bin/env bash
# Checks that a version follows https://semver.org and is newer than those on standard input.
# Usage: check-version.sh VERSION < VERSIONS
set -euo pipefail

version=$1
number='(0|[1-9][0-9]*)'
semver="^$number\.$number\.$number(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$"

if ! [[ "$version" =~ $semver ]]; then
	echo "::error::$version is not a semantic version such as 1.2.3 or 1.2.3-rc.1"
	exit 1
fi

# sort puts 1.2.3~rc.1 before 1.2.3, but 1.2.3-rc.1 after it
newest() { sed 's/-/~/' | sort -V | tail -1 | sed 's/~/-/'; }

last=$( (grep -E "$semver" || true) | newest)
if [[ "$version" == "$last" || "$(printf '%s\n' "$last" "$version" | newest)" != "$version" ]]; then
	echo "::error::$version is not newer than $last"
	exit 1
fi
echo "$version comes after ${last:-nothing}"

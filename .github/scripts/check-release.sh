#!/usr/bin/env bash
# Checks what the `prepare` job of the release workflow built, then writes the tarball to publish.
# Usage: TAG=v1.2.3 GITHUB_SHA=<base commit> check-release.sh <release dir> <output tarball>
set -euo pipefail

release_dir="$1"
output="$2"

fail() {
  echo "::error::$1"
  exit 1
}

[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Unexpected tag name"
version="${TAG#v}"

git fetch --no-tags "$release_dir/release.bundle" "refs/tags/$TAG:refs/tags/$TAG"
commit="$(git rev-parse "refs/tags/$TAG^{commit}")"

[ "$(git rev-list --parents -n 1 "$commit")" = "$commit $GITHUB_SHA" ] ||
  fail "The release is not a single commit on top of $GITHUB_SHA"

while IFS= read -r file; do
  case "$file" in
    package.json | CHANGELOG.md | src/constants/version.ts) ;;
    *) fail "The release commit changes $file" ;;
  esac
done < <(git diff --no-renames --name-only "$GITHUB_SHA" "$commit")

expected_package="$(git show "$GITHUB_SHA:package.json" | jq --arg version "$version" '.version = $version')"
[ "$(git show "$commit:package.json" | jq .)" = "$expected_package" ] ||
  fail "The release commit changes more than the version in package.json"

expected_version_file="$(git show "$GITHUB_SHA:src/constants/version.ts" |
  sed "s/SDK_VERSION = \".*\"/SDK_VERSION = \"$version\"/")"
[ "$(git show "$commit:src/constants/version.ts")" = "$expected_version_file" ] ||
  fail "The release commit changes more than the version in src/constants/version.ts"

tarballs=("$release_dir"/*.tgz)
[ "${#tarballs[@]}" -eq 1 ] || fail "Expected one tarball, found ${#tarballs[@]}"

work_dir="$(mktemp -d)"
package_dir="$work_dir/package"
mkdir "$package_dir"
tar -xzf "${tarballs[0]}" -C "$package_dir" --strip-components=1

[ -z "$(find "$package_dir" ! -type f ! -type d)" ] || fail "The tarball contains links or special files"

# npm obeys the `publishConfig` of the package it publishes, and could send the token to another host.
rm -rf "$package_dir/package.json"
git show "$commit:package.json" > "$package_dir/package.json"

# A tarball and not the directory: npm runs the `prepare` script of a directory even with --ignore-scripts.
tar -czf "$output" -C "$work_dir" package

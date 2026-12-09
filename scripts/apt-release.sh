#!/usr/bin/env bash
# Makes the release's own files an apt repository (docs/development.md "The apt repository"):
# signs the Packages index in <dir> as InRelease and writes the yarc.sources that users install.
set -euo pipefail
cd "$1"
GNUPGHOME=$(mktemp -d)
export GNUPGHOME
gpg --batch --quiet --import <<<"$APT_SIGNING_KEY"
{
  echo 'Origin: YARC'
  echo 'Label: YARC'
  echo 'Suite: latest/download'
  echo "Date: $(date -Ru)"
  echo 'SHA256:'
  echo " $(sha256sum Packages | cut -d' ' -f1) $(stat -c%s Packages) Packages"
} | gpg --batch --clearsign --output InRelease
{
  echo 'Types: deb'
  echo 'URIs: https://github.com/yenebeb/yarc/releases/'
  echo 'Suites: latest/download/'
  echo 'Signed-By:'
  gpg --export --armor | sed -e 's/^$/./' -e 's/^/ /'
} > yarc.sources

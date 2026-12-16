#!/bin/sh
set -eu

src=$(dirname "$0")
app=${1:?usage: build-outbox-app.sh output-directory}/DoctorCREOutbox.app
mkdir -p "$app/Contents/MacOS"
cp "$src/Info.plist" "$app/Contents/Info.plist"
/usr/bin/clang -Wall -Wextra -O2 "$src/DoctorCREOutbox.c" -o "$app/Contents/MacOS/DoctorCREOutbox"
/usr/bin/codesign --force --sign - --identifier com.doctorcre.outlook-outbox "$app"
/usr/bin/codesign --verify --strict "$app"

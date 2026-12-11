#!/bin/sh
set -eu
cd "$(dirname "$0")"

for size in 16 32 180 192 512 1024; do
  magick -background none icon.svg -resize "${size}x${size}" -strip "icon-${size}.png"
done
magick icon-1024.png -define icon:auto-resize=256,128,64,48,32,16 icon.ico
magick icon-1024.png -define icon:auto-resize=48,32,16 favicon.ico
magick icon-1024.png -resize 824x824 -background none -gravity center -extent 1024x1024 icon-macos.png

#!/usr/bin/env bash

for i in 16 32 64 128 256 512; do
 sips -z $i $i keestore.png --out icon.iconset/icon_${i}x${i}.png &&
 sips -z $((i*2)) $((i*2)) keestore.png --out icon.iconset/icon_${i}x${i}@2x.png;
done
iconutil -c icns -o ../../build/icon.icns icon.iconset

# Linux: the sizes icon themes look for (hicolor has no 1024x1024), named as electron-builder expects.
mkdir -p ../../build/icons
for i in 16 24 32 48 64 128 256 512; do
 sips -z $i $i keestore.png --out ../../build/icons/${i}x${i}.png
done

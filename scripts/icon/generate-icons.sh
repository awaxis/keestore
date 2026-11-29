#!/usr/bin/env bash

for i in 16 32 64 128 256 512; do
 sips -z $i $i keestore-3.png --out icon.iconset/icon_${i}x${i}.png &&
 sips -z $((i*2)) $((i*2)) keestore-3.png --out icon.iconset/icon_${i}x${i}@2x.png;
done
iconutil -c icns -o ../../build/icon.icns icon.iconset

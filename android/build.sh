#!/usr/bin/env bash
# Builds and signs the Spicy Numbers Android app without Android Studio.
#
# Needs (Ubuntu): sudo apt install openjdk-17-jdk aapt dalvik-exchange zipalign apksigner android-sdk-platform-23 librsvg2-bin imagemagick
# Usage:
#   KEYSTORE=/path/release.jks KS_PASS='your-keystore-password' ./android/build.sh
# Output: app/spicy-numbers.apk  (served by the website at /app/spicy-numbers.apk)
#
# Keep release.jks and its password safe: every future update of the app MUST be
# signed with the same key, or phones will refuse to install it over the old one.
set -euo pipefail
cd "$(dirname "$0")"
: "${KEYSTORE:?Set KEYSTORE to your release.jks path}"
: "${KS_PASS:?Set KS_PASS to your keystore password}"
ALIAS="${KS_ALIAS:-lotteryinsights}"
SDK_JAR=/usr/lib/android-sdk/platforms/android-23/android.jar
B=build
rm -rf "$B" && mkdir -p "$B"/{gen,obj,res,apk}

# Icons from the site's artwork
cp -r res/. "$B/res/"
ICON_SRC=../assets/icons/icon-source.png
for d in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
  n=${d%%:*}; s=${d##*:}
  mkdir -p "$B/res/mipmap-$n" "$B/res/drawable-$n"
  convert "$ICON_SRC" -resize "${s}x${s}" "$B/res/mipmap-$n/ic_launcher.png"
  # adaptive icon foreground: 108dp canvas, badge at 72% so it sits inside the safe zone
  fg=$((s * 9 / 4)); inner=$((fg * 72 / 100))
  convert -size "${fg}x${fg}" xc:none \( "$ICON_SRC" -resize "${inner}x${inner}" \) -gravity center -composite "$B/res/mipmap-$n/ic_launcher_fg.png"
  rsvg-convert -w "$((s/2))" -h "$((s/2))" ../assets/icons/notify.svg -o "$B/res/drawable-$n/ic_notify.png"
done
convert "$ICON_SRC" -resize 144x144 "$B/res/drawable-xxhdpi/splash_logo.png"

# 1. resources -> R.java
aapt package -f -m -J "$B/gen" -M AndroidManifest.xml -S "$B/res" -I "$SDK_JAR"
# 2. compile (Java 8 bytecode, no lambdas, so the classic dex tool can convert it)
javac -source 8 -target 8 -bootclasspath "$SDK_JAR" -Xlint:-options -encoding UTF-8 -d "$B/obj" \
  $(find src -name '*.java') "$B"/gen/com/spiceisle/lotteryinsights/R.java
# 3. dex
dalvik-exchange --dex --min-sdk-version=23 --output="$B/apk/classes.dex" "$B/obj"
# 4. package resources + assets + code
aapt package -f -M AndroidManifest.xml -S "$B/res" -A assets -I "$SDK_JAR" -F "$B/unsigned.apk"
( cd "$B/apk" && aapt add ../unsigned.apk classes.dex >/dev/null )
# 5. align and sign (v1 + v2 + v3 signatures)
zipalign -f -p 4 "$B/unsigned.apk" "$B/aligned.apk"
mkdir -p ../app
apksigner sign --ks "$KEYSTORE" --ks-key-alias "$ALIAS" --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
  --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true \
  --out ../app/spicy-numbers.apk "$B/aligned.apk"
apksigner verify --verbose ../app/spicy-numbers.apk | head -5
echo "Built app/spicy-numbers.apk ($(du -h ../app/spicy-numbers.apk | cut -f1))"

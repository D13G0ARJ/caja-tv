#!/usr/bin/env bash
# Compila src/lector.jar (lector de pantalla que corre dentro del Android).
# Uso, en Git Bash: JAVA_HOME=<jdk 17+> tools/lector/compilar.sh
set -e
cd "$(dirname "$0")"
SDK="${ANDROID_SDK_ROOT:-$LOCALAPPDATA/Android/Sdk}"
ANDROID="$SDK/platforms/android-36/android.jar"
D8=$(ls -d "$SDK"/build-tools/*/lib/d8.jar | sort -V | tail -1)
SALIDA=$(mktemp -d)
"$JAVA_HOME/bin/javac" --release 11 -encoding UTF-8 -cp "$ANDROID" -d "$SALIDA" Lector.java
"$JAVA_HOME/bin/java" -cp "$D8" com.android.tools.r8.D8 --release --min-api 34 --lib "$ANDROID" --output ../../src/lector.jar "$SALIDA"/*.class

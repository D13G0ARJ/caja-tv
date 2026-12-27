<p align="center"><img src="docs/banner.png" alt="Caja TV" width="100%"></p>

<p align="center">
  <b>English</b> · <a href="README.es.md">Español</a>
</p>

# Caja TV

**Run Android TV apps on your Windows PC inside an isolated box, and control them from your phone.**

Most Android emulators for PC are full of ads and can't be driven from a phone. Caja TV takes a different route: it drives Google's **official Android emulator** and the **official Android TV system image**, locks down the virtual device's network, and gives you a remote control in your phone's browser. Scan a QR code and you're done.

It was built for one job: installing an `.apk` you don't fully trust and watching it on the big screen, **without letting it touch your PC or your home network**.

<p align="center">
  <img src="docs/app.png" alt="Main window" width="68%">
  &nbsp;
  <img src="docs/control.png" alt="Phone remote" width="24%">
</p>

## Features

- **Drag & drop APK install.** Shows the app name, package and SHA-256 before installing it inside the box.
- **Phone remote over Wi-Fi.** D-pad, OK, Back, Home, Menu, volume, play/pause, channel up/down and a text box for typing logins and searches. It pairs with a QR code that carries a secret token.
- **Fullscreen** with a button, with `F11` or from the phone.
- **One click to watch.** Choose which app opens when the TV turns on, and whether it goes fullscreen.
- **Power and sleep timer from the phone.** With Caja TV open on the PC, turn the TV on from the couch or have it turn itself off in 30, 60 or 90 minutes.
- **Pick the monitor.** The phone shows a map of your monitors: tap one and the TV moves there, and it is remembered.
- **Fast start.** About 10 seconds after the first boot, thanks to emulator snapshots. If a snapshot ever comes back as a black screen, Caja TV repairs it and cold-boots on its own.
- **Built-in isolation test.** From *inside* Android it tries to reach your PC and your LAN over TCP and UDP, while listeners on the PC record anything that gets through. The results are shown honestly.
- **Factory reset.** One click wipes the box back to a clean Android.
- **No accidental pauses.** Like a real TV, the box has no touchscreen: stray mouse clicks on its window (for example from a remote touchpad app) never reach Android. Use the phone remote or the keyboard.
- **Sound recovery.** If you switch Windows' audio output while the TV is on, the emulator goes silent. Caja TV notices and offers a **Recover sound** button on the PC and on the phone remote.

## How the isolation works

| Layer | What it does |
|---|---|
| Virtual machine | Android runs in the emulator's hypervisor-backed VM. It can't see your disks, files or programs. |
| Network filter | Every TCP connection from Android goes through a local filtering proxy (`-http-proxy`). Apps can't bypass it. Only public **IPv4** internet is allowed. Your PC (`10.0.2.2` → `127.0.0.1`), private and reserved ranges, your LAN, this PC's own addresses and your home's public IP (hairpin NAT) are refused. All IPv6 destinations are refused too, so tricks like `::ffff:7f00:1` don't work. The proxy resolves names with its own resolver (no hosts file, no LAN name lookups), refuses single-label names like `router`, and connects to the IP it verified, so DNS-rebinding tricks fail. If the proxy stops, Android loses its connection: it never falls back to direct access. |
| DNS | Android resolves through `1.1.1.1` / `8.8.8.8`, never through your router. |
| Hardware | Camera, microphone, GPS, sensors, SD card, virtual Wi-Fi and Bluetooth are disabled. Host clipboard sharing is turned off while the box runs and restored afterwards. Emulator features that aren't needed for TV are switched off to shrink what Android can talk to on the PC: host-side video decoder, modem simulator, UWB, GNSS, netsim UI, usage metrics. |
| APK files | The APK is **never opened or parsed on the PC**. The PC only computes its SHA-256; package name, version and TV support are read from Android after the install, inside the box. |
| Phone remote | Sends key presses and taps *into* Android. The only thing that comes back is the text and artwork on the TV screen, shown on your phone (Explore tab). The "Seguir viendo" (continue watching) list is stored only on your PC. It listens only on your home network address (not on every network card), requires the secret code from the QR, checks the `Host` header, serves a strict CSP, and the code can be regenerated with one click. |
| UDP shield (optional) | UDP doesn't go through the proxy, so one click (one UAC prompt) adds Windows Firewall rules for Caja TV's **private copy** of the emulator. Other emulators on your PC are not affected. The elevated commands are passed encoded on the command line, so there is no script file another program could swap during the UAC prompt. Caja TV asks before starting without it. |

### Known limitation (stated plainly)

With the UDP shield on, UDP to **other devices on your network** (router, TV, phones) is blocked. However, **Windows does not filter loopback traffic**, so a malicious app could still send UDP packets to services **on this same PC** that listen on UDP. Your files and all TCP traffic stay blocked. The isolation test reports this as a yellow warning.

The other honest caveat: Caja TV relies on the official Android emulator as its security boundary. An exploit that escapes the emulator itself (a bug in QEMU or in host-side graphics) would run with your Windows user's permissions. That kind of attack is rare and expensive, but it is not impossible. Keep the Android SDK emulator up to date.

Also keep in mind: whatever you type *inside* an app (usernames, passwords) is visible to that app. Don't reuse important passwords there.

## Requirements

- Windows 10/11 x64 with hardware virtualization (the emulator uses WHPX).
- The Android SDK emulator and platform-tools. Installing [Android Studio](https://developer.android.com/studio) or the command-line tools is enough. Caja TV looks in `%LOCALAPPDATA%\Android\Sdk` or `ANDROID_SDK_ROOT`. `build-tools` is optional and is used to read APK names.
- About 1 GB for the Android TV image (x86_64, Android 16). Caja TV downloads it from Google on first run and verifies its checksum.
- 4 GB of free RAM while the box is running.

## Install

Download `CajaTV-Setup-x.y.z.exe` from [Releases](../../releases) and run it. It installs for your user only (no admin rights) and creates a desktop shortcut.

The installer isn't code-signed, so Windows SmartScreen may warn you the first time.

## Use

1. Open **Caja TV** and press the power button. The TV window opens next to the app.
2. Drag an `.apk` onto the app, or use **Install APK…**, then press **Open**.
3. Scan the QR code with your phone (same Wi-Fi). If Windows asks about the firewall, allow **Private networks**.
4. Optional: turn on the **UDP shield**, start the TV and press **Test now**.

Prefer the **TV build** of an app when there is one (D-pad navigation). Apps that only ship 32-bit x86 code may not run.

## Build from source

```bash
npm install
npm start          # run in development
npm run dist       # build the NSIS installer into dist/
```

`npx electron tools/capturas.js` regenerates the screenshots in `docs/` using demo data.

## Project layout

```
main.js            Electron main process, IPC, F11 shortcut
preload.js         Safe bridge to the UI
renderer/          App UI
src/motor.js       Emulator lifecycle, AVD, APKs, UDP shield, isolation test
src/proxy.js       Filtering proxy (public internet only)
src/control.js     Phone remote HTTP server (token-protected)
src/remote.html    Phone remote page
src/teclas.js      Key injection via a persistent adb shell
src/ventana.ps1    Borderless fullscreen for the emulator window
```

## Disclaimer

Caja TV is an independent project and is not affiliated with Google or with any app you install in it. Only install apps and watch content you have the right to use.

## License

[MIT](LICENSE)

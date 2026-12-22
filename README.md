# VoiceRejoin

[![version](https://img.shields.io/badge/version-1.6.0-blue)](VoiceRejoin.plugin.js)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows-lightgrey)](https://betterdiscord.app)

A BetterDiscord plugin. It remembers your last voice channel and rejoins it after Discord restarts, crashes, or gets killed. It also fixes a stuck "Reconnect" banner: when Discord shows you in a channel but the real voice connection is dead, the plugin leaves and rejoins the channel.

## Установка (2 шага)

1. Нажмите **Win + R**, вставьте команду ниже и нажмите **Enter**:

```
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/CyberNatasha/VoiceRejoin/main/install.ps1 | iex"
```

2. Закройте Discord полностью, запустите его снова. Откройте настройки BetterDiscord → **Plugins** → включите **VoiceRejoin**.

Скрипт скачивает только файл `VoiceRejoin.plugin.js` из этого репозитория и кладёт его в `%APPDATA%\BetterDiscord\plugins`. Код скрипта открыт: [install.ps1](install.ps1).

## Install (manual)

1. Download `VoiceRejoin.plugin.js` (button **Raw** → save file, or the [direct link](https://raw.githubusercontent.com/CyberNatasha/VoiceRejoin/main/VoiceRejoin.plugin.js)), or download the [zip archive](../../releases/latest).
2. Put `VoiceRejoin.plugin.js` in `%APPDATA%\BetterDiscord\plugins`.
3. Start Discord and enable **VoiceRejoin** in BetterDiscord settings → Plugins.

## Features

- Rejoins the last voice channel after a crash or restart (within a configurable time window, 10 minutes by default).
- Forgets the channel when you leave voice on purpose.
- Checks the real voice connection, not just the channel name.
- Repairs a stuck "Reconnect" banner by leaving and rejoining.
- Settings panel: change all delays and stuck thresholds without editing code.

## Settings

BetterDiscord settings → Plugins → VoiceRejoin → gear icon.

- **Reconnect:** rejoin window (minutes), delay after start, pause between join attempts, max join attempts.
- **Connection watchdog:** stuck threshold (ms), stuck threshold while connecting (ms), pause between leave and join (ms), pause between forced reconnects (ms), max forced attempts, wait after a forced reconnect (ms).
- **Other:** check interval (ms, applies immediately), saved-channel refresh interval (ms).

Settings are saved to `VoiceRejoin.config.json` in the BetterDiscord plugins folder.

## How it works

- While you are in voice, the plugin saves the channel ID, guild ID (or `null` for DM calls) and a timestamp.
- On start, if the saved channel is fresh and you are not in voice, the plugin joins it. If Discord already shows the channel but the real connection is dead, it reconnects right away.
- A watchdog checks the real connection state. If it stays broken longer than the stuck threshold, the plugin leaves the channel and joins it again (a limited number of times).
- Data is stored locally only. The plugin sends nothing anywhere.

## Disclaimer

This plugin was written with help from an AI coding agent. BetterDiscord publishing guidelines require that the codebase is mainly written by the plugin author and prohibit AI-generated plugins, so the addon library may reject this submission. Use at your own risk.

## License

MIT

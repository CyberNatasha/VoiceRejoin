# VoiceRejoin installer for Windows (PowerShell 5+)
# Downloads VoiceRejoin.plugin.js into the BetterDiscord plugins folder.

$ErrorActionPreference = "Stop"
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$pluginUrl = "https://raw.githubusercontent.com/CyberNatasha/VoiceRejoin/main/VoiceRejoin.plugin.js"
$dir = Join-Path $env:APPDATA "BetterDiscord\plugins"

if (-not (Test-Path $dir)) {
    Write-Host ""
    Write-Host "BetterDiscord not found: $dir"
    Write-Host "Install BetterDiscord first: https://betterdiscord.app"
    Write-Host ""
    Read-Host "Press Enter to close"
    exit 1
}

$dest = Join-Path $dir "VoiceRejoin.plugin.js"
Write-Host "Downloading VoiceRejoin..."
Invoke-WebRequest -Uri $pluginUrl -OutFile $dest -UseBasicParsing

$version = (Select-String -Path $dest -Pattern "@version" | Select-Object -First 1)
$verText = if ($version) { $version.Line.Trim() } else { "" }
Write-Host "Saved to: $dest"
Write-Host $verText

if (Get-Process -Name Discord -ErrorAction SilentlyContinue) {
    Write-Host ""
    Write-Host "Discord is running."
    Write-Host "Close Discord completely and start it again to load the plugin."
    Write-Host "Then open BetterDiscord settings -> Plugins and turn ON VoiceRejoin."
} else {
    Write-Host ""
    Write-Host "Start Discord, then open BetterDiscord settings -> Plugins and turn ON VoiceRejoin."
}
Write-Host ""
Read-Host "Press Enter to close"

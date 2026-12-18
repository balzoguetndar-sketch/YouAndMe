# Script de démarrage local du Backend PHP pour YouAndMe
$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

$envFile = Join-Path (Split-Path -Parent $scriptDir) '.env.local'
$localEnvKeys = @('RESEND_API_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'METERED_TURN_ICE_SERVERS', 'METERED_APP_NAME', 'METERED_API_KEY')
if (Test-Path $envFile) {
    $envContent = Get-Content $envFile -Raw
    foreach ($key in $localEnvKeys) {
        if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($key, 'Process'))) {
            if ($key -eq 'METERED_TURN_ICE_SERVERS') {
                $envPattern = '(?ms)^[ \t]*' + [regex]::Escape($key) + '[ \t]*=[ \t]*(?:"(?<double>.*?)"|''(?<single>.*?)''|(?<bare>[^\r\n#]+))[ \t]*(?:\r?$|\z)'
                $envMatch = [regex]::Match($envContent, $envPattern)
                if ($envMatch.Success) {
                    $value = $envMatch.Groups['double'].Value
                    if (-not $value) { $value = $envMatch.Groups['single'].Value }
                    if (-not $value) { $value = $envMatch.Groups['bare'].Value.Trim() }
                    [Environment]::SetEnvironmentVariable($key, $value, 'Process')
                }
            } else {
                $envPattern = '^\s*' + [regex]::Escape($key) + '\s*=\s*(?:"([^"]*)"|''([^'']*)''|([^#\s]+))'
                $envLine = Get-Content $envFile | Where-Object { $_ -match ('^\s*' + [regex]::Escape($key) + '\s*=') } | Select-Object -First 1
                if ($envLine) {
                    $envMatch = [regex]::Match($envLine, $envPattern)
                    if ($envMatch.Success) {
                        $value = $envMatch.Groups[1].Value
                        if (-not $value) { $value = $envMatch.Groups[2].Value }
                        if (-not $value) { $value = $envMatch.Groups[3].Value }
                        [Environment]::SetEnvironmentVariable($key, $value, 'Process')
                    }
                }
            }
        }
    }
}

$phpExe = "C:\Users\adiop\AppData\Local\Microsoft\WinGet\Packages\PHP.PHP.8.3_Microsoft.Winget.Source_8wekyb3d8bbwe\php.exe"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "   DÉMARRAGE DU BACKEND LOCAL YOUANDME (PHP 8.3)          " -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "`nBase de données locale connectée : storage/yam_local.sqlite" -ForegroundColor Yellow
Write-Host ">>> Votre API PHP locale est prête sur http://0.0.0.0:8005 (accessible en local et sur votre Wi-Fi) <<<" -ForegroundColor Green
Write-Host "Appuyez sur Ctrl+C pour arrêter le serveur.`n" -ForegroundColor Gray

& $phpExe -c php.ini -S 0.0.0.0:8005 index.php

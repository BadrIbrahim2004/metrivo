# Starts the Metrivo API in a detached background window.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-api.ps1
$apiDir = Join-Path $PSScriptRoot '..\apps\api'
$envFile = Join-Path $apiDir '.env'

# Load DATABASE_URL etc. from apps/api/.env (no secrets printed)
Get-Content $envFile | ForEach-Object {
    if ($_ -match '^\s*([A-Z_]+)\s*=\s*(.*)\s*$') {
        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
    }
}

# Dev JWT secret for local runs only (production sets a real one in .env.production)
if (-not $env:AUTH_ACCESS_TOKEN_SECRET) {
    $env:AUTH_ACCESS_TOKEN_SECRET = 'MetrivoLocalDevSecretKey_ChangeMe_0123456789abcdef'
}
if (-not $env:AUTH_ACCESS_TOKEN_ISSUER)   { $env:AUTH_ACCESS_TOKEN_ISSUER = 'metrivo.api' }
if (-not $env:AUTH_ACCESS_TOKEN_AUDIENCE) { $env:AUTH_ACCESS_TOKEN_AUDIENCE = 'metrivo.app' }

Set-Location $apiDir
if (-not $env:AUTH_ACCESS_TOKEN_ISSUER)   { $env:AUTH_ACCESS_TOKEN_ISSUER = 'metrivo.api' }
if (-not $env:AUTH_ACCESS_TOKEN_AUDIENCE) { $env:AUTH_ACCESS_TOKEN_AUDIENCE = 'metrivo.app' }

Set-Location $apiDir
node dist/src/main.js

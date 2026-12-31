param(
    [string]$Version = "1.0.6",
    [string]$Owner = "Sh1lka",
    [string]$Repo = "AuraDesk",
    [string]$ReleaseNotes = "AuraDesk v1.0.6: погодные предупреждения в стиле Windows 11, фильтр БПЛА/ракет по выбранному региону, OTA-обновления по воздуху (включая приватные каналы), адаптивная иконка, стабильный веб-сервер, бесплатный поиск в интернете (web_search) и усиление микрофона для дальней речи."
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$token = $env:GITHUB_TOKEN
if ([string]::IsNullOrWhiteSpace($token)) {
    throw "Set GITHUB_TOKEN environment variable before running publish_public_release.ps1"
}

$headers = @{
    "Authorization" = "Bearer $token"
    "User-Agent"    = "AuraDesk-Public-Publisher"
    "Accept"        = "application/vnd.github+json"
}

$repoRoot = "C:\Antigravity\Mi9ClockWidget"
$apiBase = "https://api.github.com/repos/$Owner/$Repo"

$repoInfo = Invoke-RestMethod -Uri $apiBase -Headers $headers -Method Get
Write-Output "Target repo $Owner/$Repo (private=$($repoInfo.private))"

$seedPath = "$repoRoot\android\app\src\main\assets\config.seed.json"
$seedBackup = if (Test-Path $seedPath) { [System.IO.File]::ReadAllBytes($seedPath) } else { $null }

try {
    # Sync clean web assets and seed config.seed.json strictly from config.example.json (NO personal keys!)
    Copy-Item -Path "$repoRoot\web\*" -Destination "$repoRoot\android\app\src\main\assets\web" -Recurse -Force
    Copy-Item -Path "$repoRoot\config.example.json" -Destination $seedPath -Force

    # Build clean public APK
    $apkPath = "$repoRoot\android\app\build\outputs\apk\debug\app-debug.apk"
    Push-Location "$repoRoot\android"
    & .\gradlew.bat assembleDebug --no-daemon
    if ($LASTEXITCODE -ne 0) { Pop-Location; throw "Gradle build failed" }
    Pop-Location

    $defaultBranch = if ($repoInfo.default_branch) { $repoInfo.default_branch } else { "main" }
    $refInfo = Invoke-RestMethod -Uri "$apiBase/git/ref/heads/$defaultBranch" -Headers $headers -Method Get
    $parentSha = $refInfo.object.sha

    # Strictly exclude config.json, tuya_session.json, build/, .gradle/, model-ru/, and APKs
    $files = Get-ChildItem $repoRoot -Recurse -File | Where-Object {
        $_.FullName -notmatch '\\(\.gradle|build|\.idea|\.git|model-ru)\\' -and
        $_.Name -notmatch '^(config\.json|tuya_session\.json|.*\.apk|.*\.aab)$'
    }

    Write-Output ("Uploading " + $files.Count + " clean files (zero personal keys) to $Owner/$Repo ($defaultBranch)...")
    $treeItems = New-Object System.Collections.ArrayList
    foreach ($f in $files) {
        $rel = $f.FullName.Substring($repoRoot.Length + 1).Replace('\', '/')
        $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
        $b64 = [Convert]::ToBase64String($bytes)
        $blobBody = @{ content = $b64; encoding = "base64" } | ConvertTo-Json
        $blob = Invoke-RestMethod -Uri "$apiBase/git/blobs" -Headers $headers -Method Post -Body $blobBody -ContentType "application/json"
        [void]$treeItems.Add(@{
            path = $rel
            mode = "100644"
            type = "blob"
            sha  = $blob.sha
        })
    }

    $treeBody = @{ tree = $treeItems } | ConvertTo-Json -Depth 5
    $tree = Invoke-RestMethod -Uri "$apiBase/git/trees" -Headers $headers -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($treeBody)) -ContentType "application/json; charset=utf-8"

    $commitBody = @{
        message = "Release v$Version"
        tree    = $tree.sha
        parents = @($parentSha)
    } | ConvertTo-Json
    $commit = Invoke-RestMethod -Uri "$apiBase/git/commits" -Headers $headers -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($commitBody)) -ContentType "application/json; charset=utf-8"

    $updateRefBody = @{ sha = $commit.sha; force = $true } | ConvertTo-Json
    Invoke-RestMethod -Uri "$apiBase/git/refs/heads/$defaultBranch" -Headers $headers -Method Patch -Body $updateRefBody -ContentType "application/json" | Out-Null

    $tagName = "v$Version"
    try {
        $existingRel = Invoke-RestMethod -Uri "$apiBase/releases/tags/$tagName" -Headers $headers -Method Get
        Invoke-RestMethod -Uri "$apiBase/releases/$($existingRel.id)" -Headers $headers -Method Delete | Out-Null
    } catch {}

    $relBody = @{
        tag_name         = $tagName
        target_commitish = $defaultBranch
        name             = "AuraDesk $tagName"
        body             = $ReleaseNotes
        draft            = $false
        prerelease       = $false
        make_latest      = "true"
    } | ConvertTo-Json
    $release = Invoke-RestMethod -Uri "$apiBase/releases" -Headers $headers -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($relBody)) -ContentType "application/json; charset=utf-8"

    $assetName = "AuraDesk-v$Version.apk"
    $uploadUrl = $release.upload_url -replace '\{\?name,label\}', "?name=$assetName"
    $apkBytes = [System.IO.File]::ReadAllBytes($apkPath)
    $uploadHeaders = @{
        "Authorization" = "Bearer $token"
        "User-Agent"    = "AuraDesk-Public-Publisher"
        "Content-Type"  = "application/vnd.android.package-archive"
    }
    $asset = Invoke-RestMethod -Uri $uploadUrl -Headers $uploadHeaders -Method Post -Body $apkBytes
    Write-Output "DONE! Public release $tagName published to https://github.com/$Owner/$Repo/releases/tag/$tagName (asset: $($asset.name))"
} finally {
    # Restore local family config.seed.json so local workspace remains ready for family builds
    if ($null -ne $seedBackup) {
        [System.IO.File]::WriteAllBytes($seedPath, $seedBackup)
    }
}

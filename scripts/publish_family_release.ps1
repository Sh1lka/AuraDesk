param(
    [string]$Version = "1.0.3",
    [string]$Owner = "Sh1lka",
    [string]$Repo = "AuraDesk-Family",
    [string]$ReleaseNotes = "Семейная сборка AuraDesk v1.0.3 с преднастроенными ключами, новой иконкой, стабильным сервером и OTA-обновлениями по воздуху.",
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$token = $env:GITHUB_TOKEN
if ([string]::IsNullOrWhiteSpace($token)) {
    throw "Set GITHUB_TOKEN environment variable before running publish_family_release.ps1"
}

$headers = @{
    "Authorization" = "Bearer $token"
    "User-Agent"    = "AuraDesk-Family-Publisher"
    "Accept"        = "application/vnd.github+json"
}

$repoRoot = "C:\Antigravity\Mi9ClockWidget"
$apiBase = "https://api.github.com/repos/$Owner/$Repo"

# 1. Ensure PRIVATE repository exists
$repoInfo = $null
try {
    $repoInfo = Invoke-RestMethod -Uri $apiBase -Headers $headers -Method Get
    Write-Output "Repo $Owner/$Repo already exists (private=$($repoInfo.private))"
} catch {
    Write-Output "Creating PRIVATE repository $Owner/$Repo..."
    $createBody = @{
        name        = $Repo
        description = "AuraDesk Family — приватная семейная версия настольных часов с преднастроенными ключами и OTA"
        private     = $true
        auto_init   = $true
    } | ConvertTo-Json
    $repoInfo = Invoke-RestMethod -Uri "https://api.github.com/user/repos" -Headers $headers -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($createBody)) -ContentType "application/json; charset=utf-8"
    Start-Sleep -Seconds 2
}

if (-not $repoInfo.private) {
    throw "SAFETY ABORT: Repository $Owner/$Repo is NOT private! Refusing to upload family keys."
}

# 2. Seed config.seed.json from config.json (with family keys + private OTA channel)
$cfgObj = Get-Content "$repoRoot\config.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $cfgObj.updates) {
    $cfgObj | Add-Member -NotePropertyName "updates" -NotePropertyValue ([pscustomobject]@{ repo = "$Owner/$Repo"; token = "" }) -Force
} else {
    $cfgObj.updates.repo = "$Owner/$Repo"
}
$seedPath = "$repoRoot\android\app\src\main\assets\config.seed.json"
[System.IO.File]::WriteAllText($seedPath, ($cfgObj | ConvertTo-Json -Depth 10), [System.Text.UTF8Encoding]::new($false))

# Sync web assets
Copy-Item -Path "$repoRoot\web\*" -Destination "$repoRoot\android\app\src\main\assets\web" -Recurse -Force

# 3. Build APK if needed
$apkPath = "$repoRoot\android\app\build\outputs\apk\debug\app-debug.apk"
if (-not $SkipBuild) {
    Push-Location "$repoRoot\android"
    & .\gradlew.bat assembleDebug --no-daemon
    if ($LASTEXITCODE -ne 0) { Pop-Location; throw "Gradle build failed" }
    Pop-Location
}
if (-not (Test-Path $apkPath)) {
    throw "APK not found: $apkPath"
}

# 4. Commit all source files (including config.json & config.seed.json) via Git Data API
$defaultBranch = if ($repoInfo.default_branch) { $repoInfo.default_branch } else { "main" }
$refInfo = Invoke-RestMethod -Uri "$apiBase/git/ref/heads/$defaultBranch" -Headers $headers -Method Get
$parentSha = $refInfo.object.sha

$files = Get-ChildItem $repoRoot -Recurse -File | Where-Object {
    $_.FullName -notmatch '\\(\.gradle|build|\.idea|\.git|model-ru)\\' -and
    $_.Name -notmatch '^(.*\.apk|.*\.aab)$'
}

Write-Output ("Uploading " + $files.Count + " files to private $Owner/$Repo ($defaultBranch)...")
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
    message = "Release v$Version (Family private build)"
    tree    = $tree.sha
    parents = @($parentSha)
} | ConvertTo-Json
$commit = Invoke-RestMethod -Uri "$apiBase/git/commits" -Headers $headers -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($commitBody)) -ContentType "application/json; charset=utf-8"

$updateRefBody = @{ sha = $commit.sha; force = $true } | ConvertTo-Json
Invoke-RestMethod -Uri "$apiBase/git/refs/heads/$defaultBranch" -Headers $headers -Method Patch -Body $updateRefBody -ContentType "application/json" | Out-Null

# 5. Create/Update Release v$Version and attach APK
$tagName = "v$Version"
try {
    $existingRel = Invoke-RestMethod -Uri "$apiBase/releases/tags/$tagName" -Headers $headers -Method Get
    Invoke-RestMethod -Uri "$apiBase/releases/$($existingRel.id)" -Headers $headers -Method Delete | Out-Null
} catch {}

$relBody = @{
    tag_name         = $tagName
    target_commitish = $defaultBranch
    name             = "AuraDesk Family $tagName"
    body             = $ReleaseNotes
    draft            = $false
    prerelease       = $false
    make_latest      = "true"
} | ConvertTo-Json
$release = Invoke-RestMethod -Uri "$apiBase/releases" -Headers $headers -Method Post -Body ([Text.Encoding]::UTF8.GetBytes($relBody)) -ContentType "application/json; charset=utf-8"

$assetName = "AuraDesk-Family-v$Version.apk"
$uploadUrl = $release.upload_url -replace '\{\?name,label\}', "?name=$assetName"
$apkBytes = [System.IO.File]::ReadAllBytes($apkPath)
$uploadHeaders = @{
    "Authorization" = "Bearer $token"
    "User-Agent"    = "AuraDesk-Family-Publisher"
    "Content-Type"  = "application/vnd.android.package-archive"
}
$asset = Invoke-RestMethod -Uri $uploadUrl -Headers $uploadHeaders -Method Post -Body $apkBytes
Write-Output "DONE! Private release $tagName published to https://github.com/$Owner/$Repo/releases/tag/$tagName (asset: $($asset.name))"

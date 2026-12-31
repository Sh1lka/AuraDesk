param(
    [int]$Port = 8787
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Web
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$WebDir = Join-Path $RootDir 'web'
$ConfigPath = Join-Path $RootDir 'config.json'
$ExampleConfigPath = Join-Path $RootDir 'config.example.json'
$TuyaSessionPath = Join-Path $RootDir 'tuya_session.json'
$script:AppVersion = '1.0.1'
$script:GitHubRepo = 'Sh1lka/AuraDesk'

if (-not (Test-Path $ConfigPath) -and (Test-Path $ExampleConfigPath)) {
    Copy-Item -Path $ExampleConfigPath -Destination $ConfigPath
}

Add-Type -TypeDefinition @'
using System;
using System.Security.Cryptography;
using System.Text;

public static class TuyaGcmCrypto {
    private static byte[] AesEcbBlock(Aes aes, byte[] block) {
        using (var enc = aes.CreateEncryptor()) {
            byte[] outB = new byte[16];
            enc.TransformBlock(block, 0, 16, outB, 0);
            return outB;
        }
    }
    private static void XorBlock(byte[] a, byte[] b, int bOff, int len) {
        for (int i = 0; i < len; i++) a[i] ^= b[bOff + i];
    }
    private static byte[] GfMult(byte[] X, byte[] Y) {
        byte[] Z = new byte[16];
        byte[] V = (byte[])Y.Clone();
        for (int i = 0; i < 128; i++) {
            if (((X[i >> 3] >> (7 - (i & 7))) & 1) != 0) XorBlock(Z, V, 0, 16);
            bool lsb = (V[15] & 1) != 0;
            for (int j = 15; j > 0; j--) V[j] = (byte)((V[j] >> 1) | ((V[j - 1] & 1) << 7));
            V[0] >>= 1;
            if (lsb) V[0] ^= 0xE1;
        }
        return Z;
    }
    private static byte[] GHash(byte[] H, byte[] data) {
        byte[] Y = new byte[16];
        for (int off = 0; off < data.Length; off += 16) {
            int len = Math.Min(16, data.Length - off);
            XorBlock(Y, data, off, len);
            Y = GfMult(Y, H);
        }
        byte[] lenBlock = new byte[16];
        ulong bitLen = (ulong)data.Length * 8;
        for (int i = 0; i < 8; i++) lenBlock[15 - i] = (byte)((bitLen >> (i * 8)) & 0xFF);
        XorBlock(Y, lenBlock, 0, 16);
        return GfMult(Y, H);
    }
    private static void Inc32(byte[] ctr) {
        for (int i = 15; i >= 12; i--) if (++ctr[i] != 0) break;
    }
    public static string Encrypt(string plainText, string secret, string nonceStr) {
        byte[] key = Encoding.UTF8.GetBytes(secret);
        byte[] nonce = Encoding.UTF8.GetBytes(nonceStr);
        byte[] plain = Encoding.UTF8.GetBytes(plainText);
        using (var aes = Aes.Create()) {
            aes.Mode = CipherMode.ECB;
            aes.Padding = PaddingMode.None;
            aes.Key = key;
            byte[] H = AesEcbBlock(aes, new byte[16]);
            byte[] J0 = new byte[16];
            Buffer.BlockCopy(nonce, 0, J0, 0, 12);
            J0[15] = 1;
            byte[] ctr = (byte[])J0.Clone();
            byte[] cipher = new byte[plain.Length];
            for (int off = 0; off < plain.Length; off += 16) {
                Inc32(ctr);
                byte[] ks = AesEcbBlock(aes, ctr);
                int len = Math.Min(16, plain.Length - off);
                for (int i = 0; i < len; i++) cipher[off + i] = (byte)(plain[off + i] ^ ks[i]);
            }
            int padLen = (16 - (cipher.Length % 16)) % 16;
            byte[] ghashIn = new byte[cipher.Length + padLen];
            Buffer.BlockCopy(cipher, 0, ghashIn, 0, cipher.Length);
            byte[] S = GHash(H, ghashIn);
            byte[] tagMask = AesEcbBlock(aes, J0);
            XorBlock(S, tagMask, 0, 16);
            byte[] combined = new byte[cipher.Length + 16];
            Buffer.BlockCopy(cipher, 0, combined, 0, cipher.Length);
            Buffer.BlockCopy(S, 0, combined, cipher.Length, 16);
            return Convert.ToBase64String(nonce) + Convert.ToBase64String(combined);
        }
    }
    public static string Decrypt(string b64, string secret) {
        byte[] raw = Convert.FromBase64String(b64);
        byte[] nonce = new byte[12];
        Buffer.BlockCopy(raw, 0, nonce, 0, 12);
        int cipherLen = raw.Length - 12 - 16;
        byte[] cipher = new byte[cipherLen];
        Buffer.BlockCopy(raw, 12, cipher, 0, cipherLen);
        byte[] key = Encoding.UTF8.GetBytes(secret);
        using (var aes = Aes.Create()) {
            aes.Mode = CipherMode.ECB;
            aes.Padding = PaddingMode.None;
            aes.Key = key;
            byte[] J0 = new byte[16];
            Buffer.BlockCopy(nonce, 0, J0, 0, 12);
            J0[15] = 1;
            byte[] ctr = (byte[])J0.Clone();
            byte[] plain = new byte[cipherLen];
            for (int off = 0; off < cipherLen; off += 16) {
                Inc32(ctr);
                byte[] ks = AesEcbBlock(aes, ctr);
                int len = Math.Min(16, cipherLen - off);
                for (int i = 0; i < len; i++) plain[off + i] = (byte)(cipher[off + i] ^ ks[i]);
            }
            return Encoding.UTF8.GetString(plain);
        }
    }
}
'@

if (-not (Test-Path $WebDir)) {
    New-Item -ItemType Directory -Path $WebDir | Out-Null
}

function Get-MimeType([string]$Path) {
    switch ([System.IO.Path]::GetExtension($Path).ToLowerInvariant()) {
        '.html' { 'text/html; charset=utf-8' }
        '.css'  { 'text/css; charset=utf-8' }
        '.js'   { 'application/javascript; charset=utf-8' }
        '.json' { 'application/json; charset=utf-8' }
        '.svg'  { 'image/svg+xml' }
        '.png'  { 'image/png' }
        '.ico'  { 'image/x-icon' }
        default { 'application/octet-stream' }
    }
}

function Send-Json($Response, $Obj, [int]$Status = 200) {
    $json = if ($Obj -is [string]) { $Obj } else { $Obj | ConvertTo-Json -Depth 10 }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $Response.StatusCode = $Status
    $Response.ContentType = 'application/json; charset=utf-8'
    $Response.Headers.Add('Access-Control-Allow-Origin', '*')
    $Response.Headers.Add('Cache-Control', 'no-store')
    $Response.ContentLength64 = $bytes.Length
    $Response.OutputStream.Write($bytes, 0, $bytes.Length)
    $Response.Close()
}

function Extract-JsonValue($Obj, [string]$KeyPath) {
    if ($null -eq $Obj -or [string]::IsNullOrWhiteSpace($KeyPath)) { return $null }
    $curr = $Obj
    foreach ($part in $KeyPath.Split('.')) {
        if ($null -eq $curr) { return $null }
        if ($curr.PSObject.Properties.Match($part).Count -gt 0) {
            $curr = $curr.$part
        } else {
            return $null
        }
    }
    return $curr
}

function Get-Crc32([byte[]]$Bytes) {
    [uint32]$crc = 0xFFFFFFFF
    foreach ($b in $Bytes) {
        $crc = $crc -bxor $b
        for ($i = 0; $i -lt 8; $i++) {
            if (($crc -band 1) -ne 0) {
                $crc = ($crc -shr 1) -bxor 0xEDB88320
            } else {
                $crc = $crc -shr 1
            }
        }
    }
    return [uint32]($crc -bxor 0xFFFFFFFF)
}

function Invoke-TuyaAesEcb([byte[]]$Data, [byte[]]$KeyBytes, [bool]$Encrypt) {
    $aes = [System.Security.Cryptography.Aes]::Create()
    $aes.Mode = [System.Security.Cryptography.CipherMode]::ECB
    $aes.Padding = [System.Security.Cryptography.PaddingMode]::PKCS7
    $aes.Key = $KeyBytes
    $transform = if ($Encrypt) { $aes.CreateEncryptor() } else { $aes.CreateDecryptor() }
    $ms = New-Object System.IO.MemoryStream
    $cs = New-Object System.Security.Cryptography.CryptoStream($ms, $transform, [System.Security.Cryptography.CryptoStreamMode]::Write)
    $cs.Write($Data, 0, $Data.Length)
    $cs.FlushFinalBlock()
    $res = $ms.ToArray()
    $cs.Dispose()
    $ms.Dispose()
    $aes.Dispose()
    return $res
}

function Get-TuyaLocalDps([string]$Ip, [int]$Port, [string]$DeviceId, [string]$LocalKey) {
    $keyBytes = [System.Text.Encoding]::UTF8.GetBytes($LocalKey)
    if ($keyBytes.Length -ne 16) {
        throw "Local Key должен быть длиной ровно 16 символов (сейчас $($keyBytes.Length))"
    }
    $payloadJson = "{`"gwId`":`"$DeviceId`",`"devId`":`"$DeviceId`"}"
    $encPayload = Invoke-TuyaAesEcb ([System.Text.Encoding]::UTF8.GetBytes($payloadJson)) $keyBytes $true
    $pktLen = $encPayload.Length + 8

    $ms = New-Object System.IO.MemoryStream
    $bw = New-Object System.IO.BinaryWriter($ms)
    $bw.Write([byte[]]@(0x00, 0x00, 0x55, 0xAA))
    $bw.Write([byte[]]@(0x00, 0x00, 0x00, 0x01)) # seq
    $bw.Write([byte[]]@(0x00, 0x00, 0x00, 0x0A)) # cmd 0x0a = DP_QUERY
    $lenBytes = [BitConverter]::GetBytes([uint32]$pktLen)
    [Array]::Reverse($lenBytes)
    $bw.Write($lenBytes)
    $bw.Write($encPayload)
    $bw.Flush()

    $crc = Get-Crc32 ($ms.ToArray())
    $crcBytes = [BitConverter]::GetBytes([uint32]$crc)
    [Array]::Reverse($crcBytes)
    $bw.Write($crcBytes)
    $bw.Write([byte[]]@(0x00, 0x00, 0xAA, 0x55))
    $bw.Flush()
    $packet = $ms.ToArray()
    $bw.Dispose()
    $ms.Dispose()

    $tcp = New-Object System.Net.Sockets.TcpClient
    $iar = $tcp.BeginConnect($Ip, $Port, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne(1500, $false)) {
        $tcp.Close()
        throw "Таймаут подключения к $Ip`:$Port"
    }
    $tcp.EndConnect($iar)
    $tcp.ReceiveTimeout = 2000
    $stream = $tcp.GetStream()
    $stream.Write($packet, 0, $packet.Length)
    $buf = New-Object byte[] 4096
    $read = $stream.Read($buf, 0, $buf.Length)
    $tcp.Close()

    if ($read -lt 28) { throw "Пустой или слишком короткий ответ от Tuya ($read байт)" }
    # Strip 16-byte header, 4-byte retcode (if present) and 8-byte footer
    $startIdx = 20
    if ($read -gt 35 -and $buf[20] -eq 0x33 -and $buf[21] -eq 0x2E -and $buf[22] -eq 0x33) {
        $startIdx = 35
    }
    $encLen = ($read - 8) - $startIdx
    if ($encLen -le 0) { throw "Некорректная длина ответа Tuya" }
    $encResp = New-Object byte[] $encLen
    [Array]::Copy($buf, $startIdx, $encResp, 0, $encLen)
    $decBytes = Invoke-TuyaAesEcb $encResp $keyBytes $false
    $decText = [System.Text.Encoding]::UTF8.GetString($decBytes)
    return ($decText | ConvertFrom-Json)
}

$script:TuyaClientId = 'HA_3y9q4ak7g4ephrvke'
$script:TuyaLoginBase = 'https://apigw.iotbing.com'
$script:TuyaCache = @{ at = 0; data = $null }

function Get-Md5Hex([string]$Text) {
    $md5 = [System.Security.Cryptography.MD5]::Create()
    $bytes = $md5.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Text))
    $md5.Dispose()
    return ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
}

function Get-HmacSha256Hex([string]$Key, [string]$Message) {
    $hmac = New-Object System.Security.Cryptography.HMACSHA256
    $hmac.Key = [System.Text.Encoding]::UTF8.GetBytes($Key)
    $bytes = $hmac.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Message))
    $hmac.Dispose()
    return ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
}

function New-TuyaNonce([int]$Length = 12) {
    $chars = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678'
    $rng = New-Object System.Random
    $sb = New-Object System.Text.StringBuilder
    for ($i = 0; $i -lt $Length; $i++) {
        [void]$sb.Append($chars[$rng.Next($chars.Length)])
    }
    return $sb.ToString()
}

function Invoke-TuyaSharingApi($Session, [string]$Method, [string]$Path, $Params = $null) {
    $rid = [guid]::NewGuid().ToString()
    $sid = ''
    $hashKey = Get-Md5Hex ($rid + $Session.refreshToken)
    $secret = (Get-HmacSha256Hex $rid $hashKey).Substring(0, 16)

    $queryEnc = ''
    $url = ($Session.endpoint.TrimEnd('/') + $Path)
    if ($Params) {
        $pJson = ($Params | ConvertTo-Json -Compress)
        $queryEnc = [TuyaGcmCrypto]::Encrypt($pJson, $secret, (New-TuyaNonce 12))
        $url += '?encdata=' + [System.Uri]::EscapeDataString($queryEnc)
    }

    $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString()
    $signStr = "X-appKey=$($script:TuyaClientId)||X-requestId=$rid||X-time=$t"
    if ($Session.accessToken) {
        $signStr += "||X-token=$($Session.accessToken)"
    }
    if ($queryEnc) { $signStr += $queryEnc }
    $sign = Get-HmacSha256Hex $hashKey $signStr

    $headers = @{
        'X-appKey'    = $script:TuyaClientId
        'X-requestId' = $rid
        'X-sid'       = $sid
        'X-time'      = $t
        'X-sign'      = $sign
    }
    if ($Session.accessToken) { $headers['X-token'] = $Session.accessToken }

    $resp = Invoke-WebRequest -Uri $url -Method $Method -Headers $headers -TimeoutSec 12 -UseBasicParsing
    $root = $resp.Content | ConvertFrom-Json
    if (-not $root.success) {
        throw "Tuya Sharing ($($root.code)): $($root.msg)"
    }
    if ($root.result -is [string] -and $root.result.Length -gt 0) {
        $plain = [TuyaGcmCrypto]::Decrypt($root.result, $secret)
        return ($plain | ConvertFrom-Json)
    }
    return $root.result
}

function Get-TuyaSharingSession {
    if (-not (Test-Path $TuyaSessionPath)) { return $null }
    $s = Get-Content -Path $TuyaSessionPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $s.endpoint -or -not $s.accessToken -or -not $s.refreshToken) { return $null }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ([long]$s.expireAtMs - 60000 -le $now) {
        $res = Invoke-TuyaSharingApi $s 'GET' "/v1.0/m/token/$($s.refreshToken)"
        if ($res) {
            if ($res.accessToken) { $s.accessToken = $res.accessToken }
            elseif ($res.access_token) { $s.accessToken = $res.access_token }
            if ($res.refreshToken) { $s.refreshToken = $res.refreshToken }
            elseif ($res.refresh_token) { $s.refreshToken = $res.refresh_token }
            $expSec = if ($res.expireTime) { [long]$res.expireTime } elseif ($res.expire_time) { [long]$res.expire_time } else { 7200 }
            $s.expireAtMs = $now + $expSec * 1000
            [System.IO.File]::WriteAllText($TuyaSessionPath, ($s | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
        }
    }
    return $s
}

$listener = New-Object System.Net.HttpListener
$lanPrefix = "http://+:$Port/"
$localPrefix = "http://localhost:$Port/"

$startedOnLan = $false
try {
    $listener.Prefixes.Add($lanPrefix)
    $listener.Start()
    $startedOnLan = $true
} catch {
    $listener = New-Object System.Net.HttpListener
    $listener.Prefixes.Add($localPrefix)
    $listener.Start()
}

$localIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notmatch '^127\.' -and $_.IPAddress -notmatch '^169\.254\.' } |
    Select-Object -First 1 -ExpandProperty IPAddress)

Write-Host "========================================" -ForegroundColor Cyan
Write-Host " Mi 9 Lite Clock & Weather Server" -ForegroundColor Green
Write-Host " Widget:   http://localhost:$Port/" -ForegroundColor White
Write-Host " Settings: http://localhost:$Port/settings.html" -ForegroundColor White
if ($startedOnLan -and $localIp) {
    Write-Host " LAN URL:  http://${localIp}:$Port/" -ForegroundColor Yellow
} elseif (-not $startedOnLan) {
    Write-Host " (Listening on localhost only; run as Admin for LAN access)" -ForegroundColor DarkGray
}
Write-Host " Press Ctrl+C to stop" -ForegroundColor DarkGray
Write-Host "========================================" -ForegroundColor Cyan

try {
    while ($listener.IsListening) {
        $ctx = $listener.GetContext()
        $req = $ctx.Request
        $res = $ctx.Response

        try {
            $path = $req.Url.AbsolutePath

            if ($req.HttpMethod -eq 'OPTIONS') {
                $res.Headers.Add('Access-Control-Allow-Origin', '*')
                $res.Headers.Add('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
                $res.Headers.Add('Access-Control-Allow-Headers', 'Content-Type')
                $res.StatusCode = 204
                $res.Close()
                continue
            }

            if ($path -eq '/api/config') {
                if ($req.HttpMethod -eq 'GET') {
                    if (Test-Path $ConfigPath) {
                        $raw = Get-Content -Path $ConfigPath -Raw -Encoding UTF8
                        Send-Json $res $raw
                    } else {
                        Send-Json $res '{}'
                    }
                    continue
                }
                if ($req.HttpMethod -eq 'POST') {
                    $reader = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
                    $body = $reader.ReadToEnd()
                    $reader.Close()
                    $parsed = $body | ConvertFrom-Json
                    $formatted = $parsed | ConvertTo-Json -Depth 10
                    [System.IO.File]::WriteAllText($ConfigPath, $formatted, [System.Text.UTF8Encoding]::new($false))
                    Send-Json $res @{ ok = $true }
                    continue
                }
            }

            if ($path -eq '/api/version') {
                Send-Json $res @{ version = $script:AppVersion; repo = $script:GitHubRepo }
                continue
            }

            if ($path -eq '/api/network') {
                $ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                    Where-Object { $_.IPAddress -notmatch '^127\.' -and $_.IPAddress -notmatch '^169\.254\.' } |
                    Select-Object -First 1 -ExpandProperty IPAddress)
                $hostPart = if ($ip) { $ip } else { 'localhost' }
                Send-Json $res @{
                    ok          = $true
                    lanIp       = $hostPart
                    port        = $Port
                    widgetUrl   = "http://${hostPart}:${Port}/"
                    settingsUrl = "http://${hostPart}:${Port}/settings.html"
                    lanEnabled  = $startedOnLan
                }
                continue
            }

            if ($path -eq '/api/update-check') {
                try {
                    $ghHeaders = @{
                        'User-Agent' = "AuraDesk/$($script:AppVersion)"
                        'Accept'     = 'application/vnd.github.v3+json'
                    }
                    $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$($script:GitHubRepo)/releases/latest" -Headers $ghHeaders -TimeoutSec 8
                    $latestTag = ($rel.tag_name + '').Trim().TrimStart('v', 'V')
                    $curVer = [version]$script:AppVersion
                    $latVer = [version]$latestTag
                    $hasUpdate = ($latVer -gt $curVer)
                    Send-Json $res @{
                        ok              = $true
                        currentVersion  = $script:AppVersion
                        latestVersion   = $latestTag
                        updateAvailable = $hasUpdate
                        releaseUrl      = $rel.html_url
                        releaseName     = $rel.name
                        publishedAt     = $rel.published_at
                    }
                } catch {
                    Send-Json $res @{
                        ok              = $false
                        currentVersion  = $script:AppVersion
                        updateAvailable = $false
                        error           = $_.Exception.Message
                    }
                }
                continue
            }

            if ($path -eq '/api/gemini/models') {
                $cfg = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
                $qs = [System.Web.HttpUtility]::ParseQueryString($req.Url.Query)
                $apiKey = if ($qs['key']) { $qs['key'].Trim() } elseif ($cfg.gemini -and $cfg.gemini.apiKey) { $cfg.gemini.apiKey.Trim() } else { '' }
                if (-not $apiKey) {
                    Send-Json $res @{ ok = $false; error = 'Укажите Gemini API Key' } 400
                    continue
                }
                $allowed = @('gemini-3.8-live', 'gemini-4-live', 'gemini-3.1-flash-live-preview', 'gemini-flash-lite-latest', 'gemini-3-flash-preview')
                try {
                    $mResp = Invoke-WebRequest -Uri "https://generativelanguage.googleapis.com/v1beta/models?key=$apiKey&pageSize=100" -TimeoutSec 10 -UseBasicParsing
                    $mJson = $mResp.Content | ConvertFrom-Json
                    $models = @($mJson.models | ForEach-Object {
                        $mid = ($_.name -replace '^models/', '')
                        if ($allowed -contains $mid) {
                            @{ id = $mid; name = $_.displayName }
                        }
                    } | Where-Object { $_ -ne $null })
                    Send-Json $res @{ ok = $true; models = $models }
                } catch {
                    Send-Json $res @{ ok = $false; error = $_.Exception.Message } 502
                }
                continue
            }

            if ($path -eq '/api/gemini/tts') {
                $cfg = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
                $apiKey = if ($cfg.gemini -and $cfg.gemini.apiKey) { $cfg.gemini.apiKey.Trim() } else { '' }
                if (-not $apiKey) { Send-Json $res @{ ok = $false; error = 'Не задан Gemini API Key' } 400; continue }
                $reader = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
                $payload = ($reader.ReadToEnd() | ConvertFrom-Json)
                $reader.Close()
                $voice = if ($payload.voice) { $payload.voice } elseif ($cfg.gemini.voice) { $cfg.gemini.voice } else { 'Aoede' }
                $ttsReq = @{
                    contents = @(@{ parts = @(@{ text = ($payload.text + '') }) })
                    generationConfig = @{
                        responseModalities = @('AUDIO')
                        speechConfig = @{ voiceConfig = @{ prebuiltVoiceConfig = @{ voiceName = $voice } } }
                    }
                } | ConvertTo-Json -Depth 10 -Compress
                $reqBytes = [System.Text.Encoding]::UTF8.GetBytes($ttsReq)
                $sent = $false
                foreach ($tm in @('gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts')) {
                    try {
                        $tr = Invoke-WebRequest -Uri "https://generativelanguage.googleapis.com/v1beta/models/${tm}:generateContent?key=$apiKey" -Method POST -Body $reqBytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 12 -UseBasicParsing
                        $tj = $tr.Content | ConvertFrom-Json
                        $wavBytes = [Convert]::FromBase64String($tj.candidates[0].content.parts[0].inlineData.data)
                        $res.StatusCode = 200
                        $res.ContentType = 'audio/wav'
                        $res.Headers.Add('Access-Control-Allow-Origin', '*')
                        $res.ContentLength64 = $wavBytes.Length
                        $res.OutputStream.Write($wavBytes, 0, $wavBytes.Length)
                        $res.Close()
                        $sent = $true
                        break
                    } catch {}
                }
                if (-not $sent) { Send-Json $res @{ ok = $false; error = 'Gemini TTS error' } 502 }
                continue
            }

            if ($path -eq '/api/gemini') {
                if ($req.HttpMethod -ne 'POST') {
                    Send-Json $res @{ ok = $false; error = 'Method Not Allowed' } 405
                    continue
                }
                $cfg = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
                $apiKey = if ($cfg.gemini -and $cfg.gemini.apiKey) { $cfg.gemini.apiKey.Trim() } else { '' }
                $model = if ($cfg.gemini -and $cfg.gemini.model) { $cfg.gemini.model.Trim() } else { 'gemini-2.5-flash' }
                if (-not $apiKey) {
                    Send-Json $res @{ ok = $false; error = 'Не задан Gemini API Key. Укажите его в настройках (вкладка Gemini).' } 400
                    continue
                }
                $reader = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
                $bodyRaw = $reader.ReadToEnd()
                $reader.Close()
                $payload = $bodyRaw | ConvertFrom-Json

                $geminiUrl = "https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}"
                $reqObj = @{
                    system_instruction = @{
                        parts = @(@{ text = ($payload.systemPrompt + '') })
                    }
                    contents = @($payload.contents)
                }
                $reqJson = $reqObj | ConvertTo-Json -Depth 10 -Compress
                $reqBytes = [System.Text.Encoding]::UTF8.GetBytes($reqJson)
                try {
                    $gResp = Invoke-WebRequest -Uri $geminiUrl -Method POST -Body $reqBytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 25 -UseBasicParsing
                    $gJson = $gResp.Content | ConvertFrom-Json
                    $replyText = $gJson.candidates[0].content.parts[0].text
                    Send-Json $res @{ ok = $true; reply = $replyText }
                } catch {
                    $errMsg = $_.Exception.Message
                    if ($_.Exception.Response) {
                        try {
                            $sr = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
                            $errMsg = $sr.ReadToEnd()
                            $sr.Close()
                        } catch {}
                    }
                    Send-Json $res @{ ok = $false; error = $errMsg } 502
                }
                continue
            }

            if ($path -eq '/api/radar') {
                try {
                    $headers = @{
                        'User-Agent' = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
                        'Referer'    = 'https://radar-russia.ru/'
                        'Origin'     = 'https://radar-russia.ru'
                    }
                    $resp = Invoke-WebRequest -Uri 'https://radar-russia.ru/api/state?protocol=3' -Headers $headers -TimeoutSec 8 -UseBasicParsing
                    Send-Json $res $resp.Content
                } catch {
                    Send-Json $res @{ ok = $false; error = $_.Exception.Message; active = @() } 502
                }
                continue
            }

            if ($path -eq '/api/tuya/status') {
                $s = if (Test-Path $TuyaSessionPath) { Get-Content -Path $TuyaSessionPath -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
                if ($s -and $s.accessToken) {
                    Send-Json $res @{ connected = $true; username = $s.username; endpoint = $s.endpoint; userCode = $s.userCode }
                } else {
                    Send-Json $res @{ connected = $false }
                }
                continue
            }

            if ($path -eq '/api/tuya/logout') {
                if (Test-Path $TuyaSessionPath) { Remove-Item $TuyaSessionPath -Force }
                $script:TuyaCache = @{ at = 0; data = $null }
                Send-Json $res @{ ok = $true }
                continue
            }

            if ($path -eq '/api/tuya/qr') {
                $qs = [System.Web.HttpUtility]::ParseQueryString($req.Url.Query)
                $uc = ($qs['userCode'] + '').Trim()
                if (-not $uc) { Send-Json $res @{ ok = $false; error = 'Введите Код пользователя (User Code)' } 400; continue }
                $u = "$($script:TuyaLoginBase)/v1.0/m/life/home-assistant/qrcode/tokens?clientid=$($script:TuyaClientId)&usercode=$([System.Uri]::EscapeDataString($uc))&schema=haauthorize"
                $r = Invoke-WebRequest -Uri $u -Method POST -Body '' -ContentType 'application/json' -TimeoutSec 10 -UseBasicParsing
                $j = $r.Content | ConvertFrom-Json
                if (-not $j.success) {
                    Send-Json $res @{ ok = $false; error = "Tuya ($($j.code)): $($j.msg)" } 400
                    continue
                }
                $tok = $j.result.qrcode
                Send-Json $res @{ ok = $true; qrToken = $tok; qrContent = "tuyaSmart--qrLogin?token=$tok" }
                continue
            }

            if ($path -eq '/api/tuya/poll') {
                $qs = [System.Web.HttpUtility]::ParseQueryString($req.Url.Query)
                $uc = ($qs['userCode'] + '').Trim()
                $tok = ($qs['qrToken'] + '').Trim()
                $u = "$($script:TuyaLoginBase)/v1.0/m/life/home-assistant/qrcode/tokens/$([System.Uri]::EscapeDataString($tok))?clientid=$($script:TuyaClientId)&usercode=$([System.Uri]::EscapeDataString($uc))"
                $r = Invoke-WebRequest -Uri $u -Method GET -TimeoutSec 10 -UseBasicParsing
                $j = $r.Content | ConvertFrom-Json
                if (-not $j.success -or -not $j.result) {
                    Send-Json $res @{ ok = $true; confirmed = $false }
                    continue
                }
                $sr = $j.result
                $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                $exp = if ($sr.expire_time) { [long]$sr.expire_time } else { 7200 }
                $sess = @{
                    userCode     = $uc
                    endpoint     = ($sr.endpoint + '').TrimEnd('/')
                    terminalId   = $sr.terminal_id
                    uid          = $sr.uid
                    accessToken  = $sr.access_token
                    refreshToken = $sr.refresh_token
                    expireAtMs   = $nowMs + $exp * 1000
                    username     = $sr.username
                }
                [System.IO.File]::WriteAllText($TuyaSessionPath, ($sess | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
                $script:TuyaCache = @{ at = 0; data = $null }
                Send-Json $res @{ ok = $true; confirmed = $true; username = $sr.username; endpoint = $sess.endpoint }
                continue
            }

            if ($path -eq '/api/sensor') {
                $cfg = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
                $qs = [System.Web.HttpUtility]::ParseQueryString($req.Url.Query)
                $mode = if ($qs['mode']) { $qs['mode'] } elseif ($cfg.sensor.mode) { $cfg.sensor.mode } else { 'http' }

                if ($mode -eq 'tuya-sharing') {
                    $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                    if ($script:TuyaCache.data -and ($nowMs - $script:TuyaCache.at) -lt 10000) {
                        Send-Json $res $script:TuyaCache.data
                        continue
                    }
                    try {
                        $sess = Get-TuyaSharingSession
                        if (-not $sess) {
                            Send-Json $res @{ ok = $false; mode = 'tuya-sharing'; error = 'Tuya Sharing не подключён. Отсканируйте QR-код в настройках.' }
                            continue
                        }
                        $homes = Invoke-TuyaSharingApi $sess 'GET' '/v1.0/m/life/users/homes'
                        $targetId = if ($qs['deviceId']) { $qs['deviceId'] } else { $cfg.sensor.deviceId }
                        $matched = $null
                        $fallbackDev = $null

                        foreach ($h in @($homes)) {
                            if (-not $h.ownerId) { continue }
                            $devs = Invoke-TuyaSharingApi $sess 'GET' '/v1.0/m/life/ha/home/devices' @{ homeId = [string]$h.ownerId }
                            foreach ($d in @($devs)) {
                                if ($targetId -and $d.id -eq $targetId) { $matched = $d; break }
                                if (-not $fallbackDev -and $d.status) {
                                    foreach ($st in @($d.status)) {
                                        if ($st.code -in @('va_temperature', 'temp_current')) { $fallbackDev = $d; break }
                                    }
                                }
                            }
                            if ($matched) { break }
                        }

                        $dev = if ($matched) { $matched } else { $fallbackDev }
                        if (-not $dev) {
                            Send-Json $res @{ ok = $false; mode = 'tuya-sharing'; error = 'Датчик температуры не найден в аккаунте Tuya.' }
                            continue
                        }

                        $temp = $null
                        $hum = $null
                        foreach ($st in @($dev.status)) {
                            if ($st.code -in @('va_temperature', 'temp_current') -and $null -ne $st.value) {
                                $rawT = [double]$st.value
                                $temp = if ($rawT -gt 80 -or $rawT -lt -40) { $rawT / 10.0 } else { $rawT }
                            } elseif ($st.code -in @('va_humidity', 'humidity_value') -and $null -ne $st.value) {
                                $hum = [double]$st.value
                            }
                        }

                        $out = @{
                            ok          = ($null -ne $temp)
                            mode        = 'tuya-sharing'
                            deviceId    = $dev.id
                            deviceName  = $dev.name
                            online      = [bool]$dev.online
                            temperature = $temp
                            humidity    = $hum
                        }
                        $script:TuyaCache = @{ at = $nowMs; data = $out }
                        Send-Json $res $out
                    } catch {
                        Send-Json $res @{ ok = $false; mode = 'tuya-sharing'; error = $_.Exception.Message }
                    }
                    continue
                }

                if ($mode -eq 'tuya-local') {
                    $ip = if ($qs['ip']) { $qs['ip'] } else { $cfg.sensor.ip }
                    $port = if ($qs['port']) { [int]$qs['port'] } elseif ($cfg.sensor.port) { [int]$cfg.sensor.port } else { 6668 }
                    $devId = if ($qs['deviceId']) { $qs['deviceId'] } else { $cfg.sensor.deviceId }
                    $locKey = if ($qs['localKey']) { $qs['localKey'] } else { $cfg.sensor.localKey }

                    if ([string]::IsNullOrWhiteSpace($devId) -or [string]::IsNullOrWhiteSpace($locKey)) {
                        $reachable = $false
                        try {
                            $tcp = New-Object System.Net.Sockets.TcpClient
                            $iar = $tcp.BeginConnect($ip, $port, $null, $null)
                            if ($iar.AsyncWaitHandle.WaitOne(500, $false)) { $tcp.EndConnect($iar); $reachable = $true }
                            $tcp.Close()
                        } catch {}
                        Send-Json $res @{
                            ok = $false
                            mode = 'tuya-local'
                            reachable = $reachable
                            hasKey = $false
                            error = if ($reachable) { "Порт $port открыт на $ip, но не заданы Tuya Device ID и Local Key." } else { "Датчик Tuya $ip`:$port не отвечает." }
                        }
                        continue
                    }

                    try {
                        $tuyaResp = Get-TuyaLocalDps -Ip $ip -Port $port -DeviceId $devId -LocalKey $locKey
                        $dps = $tuyaResp.dps
                        $temp = $null
                        $hum = $null
                        if ($dps) {
                            foreach ($tk in @($cfg.sensor.tempKey, '1', '101', 'va_temperature', 'temp_current')) {
                                if ($tk -and $dps.PSObject.Properties.Match($tk).Count -gt 0) {
                                    $rawT = [double]$dps.$tk
                                    $temp = if ($rawT -gt 80 -or $rawT -lt -40) { $rawT / 10.0 } else { $rawT }
                                    break
                                }
                            }
                            foreach ($hk in @($cfg.sensor.humidityKey, '2', '102', 'va_humidity', 'humidity_value')) {
                                if ($hk -and $dps.PSObject.Properties.Match($hk).Count -gt 0) {
                                    $hum = [double]$dps.$hk
                                    break
                                }
                            }
                        }
                        Send-Json $res @{
                            ok = ($null -ne $temp)
                            mode = 'tuya-local'
                            temperature = $temp
                            humidity = $hum
                            raw = ($tuyaResp | ConvertTo-Json -Compress)
                        }
                    } catch {
                        Send-Json $res @{
                            ok = $false
                            mode = 'tuya-local'
                            error = $_.Exception.Message
                        }
                    }
                    continue
                }

                $customUrl = $qs['url']
                $tempKey = if ($qs['tempKey']) { $qs['tempKey'] } else { $cfg.sensor.tempKey }
                $humKey = if ($qs['humidityKey']) { $qs['humidityKey'] } else { $cfg.sensor.humidityKey }

                if (-not $customUrl) {
                    $sPath = if ($cfg.sensor.path.StartsWith('/')) { $cfg.sensor.path } else { '/' + $cfg.sensor.path }
                    $portPart = if ($cfg.sensor.port -and [int]$cfg.sensor.port -ne 80) { ":$($cfg.sensor.port)" } else { "" }
                    $customUrl = "http://$($cfg.sensor.ip)${portPart}${sPath}"
                }

                try {
                    $resp = Invoke-WebRequest -Uri $customUrl -TimeoutSec 3 -UseBasicParsing
                    $content = $resp.Content
                    $temp = $null
                    $hum = $null

                    try {
                        $jsonObj = $content | ConvertFrom-Json
                        $tVal = Extract-JsonValue $jsonObj $tempKey
                        if ($null -eq $tVal) {
                            foreach ($fallbackKey in @('temperature', 'temp', 't', 'main.temp', 'val', 'value')) {
                                $tVal = Extract-JsonValue $jsonObj $fallbackKey
                                if ($null -ne $tVal) { break }
                            }
                        }
                        if ($null -ne $tVal) { $temp = [double]$tVal }

                        $hVal = Extract-JsonValue $jsonObj $humKey
                        if ($null -eq $hVal) {
                            foreach ($fallbackH in @('humidity', 'hum', 'h', 'rh')) {
                                $hVal = Extract-JsonValue $jsonObj $fallbackH
                                if ($null -ne $hVal) { break }
                            }
                        }
                        if ($null -ne $hVal) { $hum = [double]$hVal }
                    } catch {
                        if ($content -match '(-?\d+(?:[.,]\d+)?)') {
                            $temp = [double]($Matches[1] -replace ',', '.')
                        }
                    }

                    Send-Json $res @{
                        ok = $true
                        url = $customUrl
                        temperature = $temp
                        humidity = $hum
                        raw = $content.Substring(0, [Math]::Min(400, $content.Length))
                    }
                } catch {
                    Send-Json $res @{
                        ok = $false
                        url = $customUrl
                        error = $_.Exception.Message
                    }
                }
                continue
            }

            if ($path -eq '/' -or $path -eq '') { $path = '/index.html' }
            if ($path -eq '/settings') { $path = '/settings.html' }

            $relPath = $path.TrimStart('/').Replace('/', [System.IO.Path]::DirectorySeparatorChar)
            $fullPath = [System.IO.Path]::GetFullPath((Join-Path $WebDir $relPath))

            if (-not $fullPath.StartsWith($WebDir) -or -not (Test-Path $fullPath -PathType Leaf)) {
                $res.StatusCode = 404
                $bytes = [System.Text.Encoding]::UTF8.GetBytes('Not Found')
                $res.OutputStream.Write($bytes, 0, $bytes.Length)
                $res.Close()
                continue
            }

            $fileBytes = [System.IO.File]::ReadAllBytes($fullPath)
            $res.StatusCode = 200
            $res.ContentType = Get-MimeType $fullPath
            $res.Headers.Add('Cache-Control', 'no-cache')
            $res.ContentLength64 = $fileBytes.Length
            $res.OutputStream.Write($fileBytes, 0, $fileBytes.Length)
            $res.Close()
        } catch {
            try {
                Send-Json $res @{ ok = $false; error = $_.Exception.Message } 500
            } catch {}
        }
    }
} finally {
    $listener.Stop()
    $listener.Close()
}

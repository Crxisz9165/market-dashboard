# Serves the dashboard at http://localhost:8765 (local only). Ctrl+C to stop.
param([switch]$NoBrowser)
# A background worker downloads every feed listed in feeds.json every 10 minutes
# into .\data, which the page reads as data/<id>.xml (same layout as the GitHub site).
$root = $PSScriptRoot
$port = 8765
$cache = Join-Path $root 'data'
New-Item -ItemType Directory -Force $cache | Out-Null

# ---- background feed refresher (own runspace so the web server stays responsive)
$worker = [powershell]::Create()
[void]$worker.AddScript({
  param($root, $cache)
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  while ($true) {
    $feeds = Get-Content (Join-Path $root 'feeds.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $status = @()
    foreach ($f in $feeds) {
      $out = Join-Path $cache ($f.id + '.xml')
      try {
        $wc = New-Object System.Net.WebClient
        $wc.Headers.Add('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MarketDashboard/1.0')
        $bytes = $wc.DownloadData($f.url)
        [System.IO.File]::WriteAllBytes($out, $bytes)
        $status += @{ id = $f.id; ok = $true; at = (Get-Date).ToString('o') }
      } catch {
        $status += @{ id = $f.id; ok = $false; at = (Get-Date).ToString('o'); err = $_.Exception.Message }
      }
    }
    $json = ConvertTo-Json @($status) -Compress
    [System.IO.File]::WriteAllText((Join-Path $cache 'status.json'), $json, [System.Text.Encoding]::UTF8)
    Start-Sleep -Seconds 600
  }
}).AddArgument($root).AddArgument($cache)
$null = $worker.BeginInvoke()

# ---- web server
$types = @{ '.html' = 'text/html; charset=utf-8'; '.json' = 'application/json; charset=utf-8'; '.xml' = 'application/xml' }
$l = New-Object System.Net.HttpListener
$l.Prefixes.Add("http://localhost:$port/")
$l.Start()
Write-Host "Dashboard running at http://localhost:$port/  (Ctrl+C to stop)"
if (-not $NoBrowser) { Start-Process "http://localhost:$port/" }
try {
  while ($l.IsListening) {
    $ctx = $l.GetContext()
    $path = $ctx.Request.Url.AbsolutePath.TrimStart('/')
    if ($path -eq '') { $path = 'index.html' }
    $file = [System.IO.Path]::GetFullPath((Join-Path $root $path))
    if ($file.StartsWith($root) -and (Test-Path $file -PathType Leaf)) {
      $bytes = [System.IO.File]::ReadAllBytes($file)
      $ext = [System.IO.Path]::GetExtension($file)
      $ctx.Response.ContentType = if ($types[$ext]) { $types[$ext] } else { 'application/octet-stream' }
      $ctx.Response.Headers.Add('Cache-Control', 'no-store')
      try { $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length) } catch {}
    } else { $ctx.Response.StatusCode = 404 }
    $ctx.Response.Close()
  }
} finally { $l.Stop(); $worker.Stop(); $worker.Dispose() }

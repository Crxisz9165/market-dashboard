# Serves the dashboard at http://localhost:8765 (local only). Ctrl+C to stop.
param([switch]$NoBrowser)
# A background worker runs scripts/fetch-feeds.mjs (Node.js) every 10 minutes. It downloads
# every feed in feeds.json into .\data and builds data/items.json with Chinese translations,
# the same files the GitHub site serves. New translations (translations/zh.json) are committed and
# pushed to GitHub, where the free translator is blocked.
$root = $PSScriptRoot
$port = 8765
New-Item -ItemType Directory -Force (Join-Path $root 'data') | Out-Null

# ---- background feed refresher (own runspace so the web server stays responsive)
$worker = [powershell]::Create()
[void]$worker.AddScript({
  param($root)
  $script = Join-Path $root 'scripts\fetch-feeds.mjs'
  $log = Join-Path $root 'data\fetch.log'
  while ($true) {
    try { & node $script *> $log } catch { "node failed: $_" | Out-File $log }
    # push new translations to GitHub so the online site shows them too
    try {
      Push-Location $root
      git add translations/zh.json 2>$null
      git diff --cached --quiet
      if ($LASTEXITCODE -ne 0) {
        git commit -q -m "Update Chinese translations" 2>&1 | Out-Null
        git pull -q --rebase 2>&1 | Out-Null
        git push -q 2>&1 | Out-File -Append $log
        "pushed translations $(Get-Date -Format o)" | Out-File -Append $log
      }
    } catch { "push failed: $_" | Out-File -Append $log } finally { Pop-Location }
    Start-Sleep -Seconds 600
  }
}).AddArgument($root)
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

# Instala el .exe recién creado en silencio, arranca la app instalada y comprueba que responde y trae el ayudante.
$ErrorActionPreference = 'Stop'
$setup = Get-ChildItem release\Clean-Assistant-Setup-*.exe | Select-Object -First 1
$p = Start-Process $setup.FullName -ArgumentList '/S' -PassThru
if (-not $p.WaitForExit(120000)) { throw 'El instalador no termina.' }
$exe = Get-ChildItem "$env:LOCALAPPDATA\Programs", "$env:ProgramFiles" -Recurse -Filter 'Clean Assistant.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $exe) { throw 'No encuentro la app instalada.' }
$helper = Join-Path $exe.DirectoryName 'resources\native\CleanAssistantHelper.exe'
if (-not (Test-Path $helper)) { throw 'Falta el ayudante nativo.' }
Get-Process 'Clean Assistant' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep 1
Start-Process $exe.FullName -ArgumentList '--remote-debugging-port=9555'
$ok = $false
foreach ($i in 1..40) {
  Start-Sleep -Milliseconds 500
  try { if ((Invoke-RestMethod 'http://127.0.0.1:9555/json' -TimeoutSec 2) | Where-Object { $_.url -like '*widget*' }) { $ok = $true; break } } catch { }
}
if (-not $ok) { throw 'La app instalada no arranca.' }
Start-Sleep 3
$running = [bool](Get-Process CleanAssistantHelper -ErrorAction SilentlyContinue)
$mb = [math]::Round($setup.Length / 1MB, 1)
Write-Output "::notice title=Instalador::$($setup.Name) ($mb MB) instalado en $($exe.DirectoryName); la app arranca; ayudante en marcha: $running"
if (-not $running) { throw 'La app arranca, pero el ayudante nativo no.' }
Get-Process 'Clean Assistant' -ErrorAction SilentlyContinue | Stop-Process -Force

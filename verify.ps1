# あなた演技派ね。 合格判定（仕様 docs/01_spec.md §7）。試験を足したら Invoke-Step を足す
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$results = @()
function Invoke-Step($name, [scriptblock]$block) {
  Write-Host "== $name" -ForegroundColor Cyan
  & $block
  $ok = ($LASTEXITCODE -eq 0)
  $script:results += [pscustomobject]@{ 項目 = $name; 判定 = $(if ($ok) { 'pass' } else { 'FAIL' }) }
}
Invoke-Step 'ビルド' { node build.cjs }
Invoke-Step 'HTML 検査（外部参照なし・構文・🏠）' { node tests/check_html.cjs }
Invoke-Step 'お題データ（55個・8場面）' { node --test tests/odai.test.cjs }
Invoke-Step '進行の再生（得点・表彰・時間切れ・同時押し）' { node --test tests/engine.test.cjs }
Invoke-Step 'ルール（模擬RTDB・全ゲーム分）' { node --experimental-eventsource --test tests/rules.test.cjs }
Invoke-Step '統合（模擬RTDB・3人/10人の通し・取り合い）' { node --experimental-eventsource --test tests/integration.test.cjs }
Invoke-Step '画面の通し試験（DOM代役・3人）' { node --experimental-eventsource --test tests/ui_smoke.test.cjs }
$results | Format-Table -AutoSize
if ($results.判定 -contains 'FAIL') { Write-Host 'verify: FAIL' -ForegroundColor Red; exit 1 }
Write-Host 'verify: PASS' -ForegroundColor Green
exit 0

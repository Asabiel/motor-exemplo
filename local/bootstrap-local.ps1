[CmdletBinding()]
param(
    [string]$ControlPlaneUrl = 'http://localhost:8080',
    [string]$TenantId = 'default',
    [string]$EngineKey = 'motor-credito-exemplo'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$RepoDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$RulesPath = Join-Path $RepoDir "rules\$EngineKey.json"
$ScenariosPath = Join-Path $RepoDir 'scenarios\regressao.json'
$Headers = @{
    'X-Tenant-Id'  = $TenantId
    'Content-Type' = 'application/json'
}

Write-Output "=== Bootstrap local do motor '$EngineKey' (tenant='$TenantId') ==="

$enginePayload = @{
    engineKey    = $EngineKey
    name         = 'Motor de Crédito Exemplo (GitOps)'
    description  = 'Motor declarativo provisionado via local/bootstrap-local.ps1'
    inputFields  = @(
        @{ name = 'score'; type = 'NUMBER'; required = $true; description = 'Score de crédito (0-1000)' }
        @{ name = 'rendaMensal'; type = 'NUMBER'; required = $true; description = 'Renda mensal em BRL' }
        @{ name = 'idade'; type = 'NUMBER'; required = $true; description = 'Idade em anos' }
        @{ name = 'restricaoCadastral'; type = 'BOOLEAN'; required = $true; description = 'Restrição ativa em bureau' }
        @{ name = 'cpf'; type = 'STRING'; required = $false; pii = $true; description = 'CPF (mascarado na auditoria)' }
    )
    outputFields = @(
        @{ name = 'decisao'; type = 'STRING'; description = 'APROVADO ou NEGADO' }
        @{ name = 'limiteAprovado'; type = 'NUMBER'; description = 'Limite em BRL' }
        @{ name = 'motivo'; type = 'STRING'; description = 'Justificativa resumida' }
    )
} | ConvertTo-Json -Depth 10

$exists = $false
try {
    Invoke-RestMethod -Uri "$ControlPlaneUrl/api/v1/engines/$EngineKey" -Method GET -Headers @{ 'X-Tenant-Id' = $TenantId } | Out-Null
    $exists = $true
} catch {
    $exists = $false
}

if (-not $exists) {
    $created = Invoke-RestMethod -Uri "$ControlPlaneUrl/api/v1/engines" -Method POST -Headers $Headers -Body $enginePayload
    Write-Output "  [OK] Motor criado (version=$($created.version))"
} else {
    Write-Output "  [OK] Motor já existente"
}

$rulesJson = Get-Content $RulesPath -Raw -Encoding UTF8 | ConvertFrom-Json
$existingDraft = $null
try {
    $existingDraft = Invoke-RestMethod -Uri "$ControlPlaneUrl/api/v1/engines/$EngineKey/draft" -Method GET -Headers @{ 'X-Tenant-Id' = $TenantId }
} catch {}

$draftPayload = @{
    ruleType      = 'DECISION_TABLE'
    hitPolicy     = $rulesJson.hitPolicy
    rules         = $rulesJson.rules
    defaultOutput = $rulesJson.defaultOutput
    version       = if ($existingDraft) { $existingDraft.version } else { $null }
} | ConvertTo-Json -Depth 15

$savedDraft = Invoke-RestMethod -Uri "$ControlPlaneUrl/api/v1/engines/$EngineKey/draft" -Method PUT -Headers $Headers -Body $draftPayload
Write-Output "  [OK] Draft salvo (version=$($savedDraft.version))"

Invoke-RestMethod -Uri "$ControlPlaneUrl/api/v1/engines/$EngineKey/draft/analyze" -Method POST -Headers $Headers -Body '{}' | Out-Null
Write-Output '  [OK] Análise estática concluída'

$scenarios = Get-Content $ScenariosPath -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($sc in $scenarios) {
    try {
        Invoke-RestMethod -Uri "$ControlPlaneUrl/api/v1/engines/$EngineKey/scenarios" -Method POST -Headers $Headers -Body ($sc | ConvertTo-Json -Depth 10) | Out-Null
        Write-Output "  [OK] Cenário cadastrado: $($sc.name)"
    } catch {
        Write-Output "  [SKIP] Cenário já existe ou erro ignorado: $($sc.name)"
    }
}

$run = Invoke-RestMethod -Uri "$ControlPlaneUrl/api/v1/engines/$EngineKey/scenarios/run" -Method POST -Headers $Headers -Body '{"target":"DRAFT"}'
Write-Output "  [OK] Suíte de regressão: passed=$($run.passedCount), failed=$($run.failedCount)"
if ($run.failedCount -gt 0) {
    throw "Falha na suíte de regressão ($($run.failedCount) cenários falharam)."
}

$pubHeaders = $Headers.Clone()
$pubHeaders['Idempotency-Key'] = "bootstrap-$EngineKey-$([Guid]::NewGuid().ToString('N'))"
$pubBody = @{
    expectedDraftVersion = $savedDraft.version
    releaseNotes         = 'Publicação inicial via bootstrap-local.ps1'
} | ConvertTo-Json
$pub = Invoke-RestMethod -Uri "$ControlPlaneUrl/api/v1/engines/$EngineKey/publish" -Method POST -Headers $pubHeaders -Body $pubBody
Write-Output "  [OK] Versão publicada: v$($pub.versionNumber)"
Write-Output '=== Concluído! Suba o pod local com: docker compose -f local/docker-compose.yml up -d ==='

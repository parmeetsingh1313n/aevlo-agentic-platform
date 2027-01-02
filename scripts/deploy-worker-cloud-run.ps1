#Requires -Version 5.1
<#
.SYNOPSIS
Preview the dedicated Aevlo worker deployment. Only -Deploy builds, pushes and deploys.
.DESCRIPTION
Requires Docker with linux/amd64 support and gcloud authenticated to the target project.
Enable Cloud Run, Artifact Registry and Secret Manager, create the regional Docker
repository and configure Docker authentication for REGION-docker.pkg.dev beforehand.
Create a dedicated runtime service account and grant it access to the nine secrets
named below. The deployer needs permission to push, deploy, allow public HTTPS and
act as that account. Use a dedicated service because its environment and secret
references are replaced. App configuration and Inngest registration are separate.
.EXAMPLE
./scripts/deploy-worker-cloud-run.ps1 -ProjectId my-project -ImageTag v1.0.0
.EXAMPLE
./scripts/deploy-worker-cloud-run.ps1 -ProjectId my-project -ImageTag (git rev-parse HEAD) -SecretVersion 2 -Deploy
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('(?-i)^[a-z][a-z0-9-]{4,28}[a-z0-9]\z')]
    [string]$ProjectId,

    [Parameter(Mandatory)]
    [ValidatePattern('^(?:[a-fA-F0-9]{7,64}|(?=[a-zA-Z0-9_.-]*[0-9])[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127})\z')]
    [string]$ImageTag,

    [ValidatePattern('(?-i)^[a-z]+-[a-z]+[0-9]+\z')]
    [string]$Region = 'asia-south1',
    [ValidatePattern('(?-i)^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?\z')]
    [string]$Repository = 'aevlo',
    [ValidatePattern('(?-i)^[a-z](?:[a-z0-9-]{0,47}[a-z0-9])?\z')]
    [string]$Service = 'aevlo-worker',
    [ValidatePattern('(?-i)^[a-z][a-z0-9-]{4,28}[a-z0-9]\z')]
    [string]$ServiceAccountId = 'aevlo-worker',
    [ValidatePattern('^[1-9][0-9]*\z')]
    [string]$SecretVersion = '1',
    [switch]$Deploy
)

$ErrorActionPreference = 'Stop'
$image = "$Region-docker.pkg.dev/$ProjectId/$Repository/${Service}:$ImageTag"
$account = "$ServiceAccountId@$ProjectId.iam.gserviceaccount.com"
$secretNames = @(
    'DATABASE_URL', 'INNGEST_EVENT_KEY', 'INNGEST_SIGNING_KEY', 'APIXU_API_KEY',
    'STEEL_API_KEY', 'COMPOSIO_API_KEY', 'BROWSER_SESSION_ENCRYPTION_KEY',
    'AI_SERVICE_URL', 'AEVLO_AI_TOKEN'
)
$references = ($secretNames | ForEach-Object { "$_=${_}:$SecretVersion" }) -join ','
$settings = 'AEVLO_INNGEST_OWNER=worker,AEVLO_WORKER_SCHEDULE=compact,INNGEST_DEV=0,BROWSER_LOCAL_ENABLED=0'
$buildArguments = @('build', '--target', 'cloud', '--platform', 'linux/amd64', '--load', '--tag', $image, '.')
$deployArguments = @(
    'run', 'deploy', $Service, "--project=$ProjectId", "--region=$Region", "--image=$image",
    "--service-account=$account", '--port=3001', '--timeout=1300s', '--cpu=1', '--memory=2Gi',
    '--min=0', '--max=5', '--concurrency=1', '--cpu-throttling', '--ingress=all', '--allow-unauthenticated',
    "--set-env-vars=$settings", "--set-secrets=$references", '--quiet'
)

if (-not $Deploy) {
    Write-Output 'Dry run only. Add -Deploy to build, push and deploy the worker from the project root.'
    Write-Output "docker $($buildArguments -join ' ')"
    Write-Output "docker push $image"
    Write-Output "gcloud $($deployArguments -join ' ')"
    return
}

# Resolve both CLIs before changing the registry. Pass each comma-separated
# mapping as a single native argument on Windows PowerShell and PowerShell 7.
$docker = (Get-Command -Name docker -CommandType Application -ErrorAction Stop).Source
$gcloud = (Get-Command -Name gcloud -CommandType Application -ErrorAction Stop).Source
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    & $docker @buildArguments
    if ($LASTEXITCODE -ne 0) { throw "Docker build failed with exit code $LASTEXITCODE." }
    & $docker push $image
    if ($LASTEXITCODE -ne 0) { throw "Docker push failed with exit code $LASTEXITCODE." }
    & $gcloud @deployArguments
    if ($LASTEXITCODE -ne 0) { throw "Cloud Run deployment failed with exit code $LASTEXITCODE." }
}
finally {
    Pop-Location
}

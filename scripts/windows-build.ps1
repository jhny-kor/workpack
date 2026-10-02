# 인터넷이 되는 Windows x64 개발 PC에서 실행합니다. 설치 대상 PC에는 개발 도구가 필요 없습니다.
[CmdletBinding()]
param(
    [string]$CrtDirectory,
    [switch]$DownloadModels,
    [switch]$Offline,
    [switch]$SkipDependencies
)
$ErrorActionPreference = 'Stop'
if ($DownloadModels -and $Offline) { throw '-DownloadModels와 -Offline은 함께 사용할 수 없습니다.' }
if (-not $IsWindows -and $env:OS -ne 'Windows_NT') { throw 'Windows x64 개발 PC에서 실행하세요.' }
$projectDirectory = Split-Path -Parent $PSScriptRoot
$previousInputEncoding = [Console]::InputEncoding
$previousOutputEncoding = [Console]::OutputEncoding
$previousPipeEncoding = $OutputEncoding
$locationPushed = $false
try {
    # 파일 BOM은 PowerShell 5.1의 한글 해석을, 아래 설정은 Node/npm 입출력을 보호합니다.
    $utf8Encoding = [System.Text.UTF8Encoding]::new($false)
    [Console]::InputEncoding = $utf8Encoding
    [Console]::OutputEncoding = $utf8Encoding
    $OutputEncoding = $utf8Encoding
    Push-Location $projectDirectory
    $locationPushed = $true
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw '빌드 PC에는 Node 24 이상이 필요합니다.' }
    & node -e "if(process.platform!=='win32'||process.arch!=='x64'||Number(process.versions.node.split('.')[0])<24)process.exit(1)"
    if ($LASTEXITCODE -ne 0) { throw 'Windows x64 Node 24 이상을 사용하세요.' }
    if (-not $SkipDependencies) {
        & npm.cmd ci
        if ($LASTEXITCODE -ne 0) { throw '개발 의존성 설치에 실패했습니다.' }
    }
    # 기본 실행도 누락 모델을 자동 준비합니다. 이전 옵션은 명시적 새로 받기로 전달합니다.
    $buildArguments = @('run','make:windows')
    $forwardedArguments = @()
    if ($DownloadModels) { $forwardedArguments += '--refresh-models' }
    if ($Offline) { $forwardedArguments += '--offline' }
    if ($CrtDirectory) { $forwardedArguments += @('--crt-dir',$CrtDirectory) }
    if ($forwardedArguments.Count -gt 0) { $buildArguments += @('--') + $forwardedArguments }
    & npm.cmd @buildArguments
    if ($LASTEXITCODE -ne 0) { throw '설치 파일 검증 또는 생성에 실패했습니다.' }
    Write-Host 'out/make 아래 설치 EXE, 보조 ZIP과 검증 기록을 확인하세요. 실제 폐쇄망 인수시험은 별도입니다.'
} finally {
    try {
        if ($locationPushed) { Pop-Location }
    } finally {
        [Console]::InputEncoding = $previousInputEncoding
        [Console]::OutputEncoding = $previousOutputEncoding
        $OutputEncoding = $previousPipeEncoding
    }
}

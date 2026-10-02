# 인터넷이 되는 Windows x64 개발 PC에서 실행합니다. 설치 대상 PC에는 개발 도구가 필요 없습니다.
[CmdletBinding()]
param([string]$CrtDirectory,[switch]$DownloadModels,[switch]$SkipDependencies)
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -and $env:OS -ne 'Windows_NT') { throw 'Windows x64 개발 PC에서 실행하세요.' }
$projectDirectory = Split-Path -Parent $PSScriptRoot
Push-Location $projectDirectory
try {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw '빌드 PC에는 Node 24 이상이 필요합니다.' }
    & node -e "if(process.platform!=='win32'||process.arch!=='x64'||Number(process.versions.node.split('.')[0])<24)process.exit(1)"
    if ($LASTEXITCODE -ne 0) { throw 'Windows x64 Node 24 이상을 사용하세요.' }
    if (-not $SkipDependencies) {
        & npm.cmd ci
        if ($LASTEXITCODE -ne 0) { throw '개발 의존성 설치에 실패했습니다.' }
    }
    if ($DownloadModels) {
        & npm.cmd run prepare:models -- --download
        if ($LASTEXITCODE -ne 0) { throw '동봉 모델 준비에 실패했습니다.' }
    }
    $buildArguments = @('run','make:windows')
    if ($CrtDirectory) { $buildArguments += @('--','--crt-dir',$CrtDirectory) }
    & npm.cmd @buildArguments
    if ($LASTEXITCODE -ne 0) { throw '설치 파일 검증 또는 생성에 실패했습니다.' }
    Write-Host 'out/make 아래 설치 EXE, 보조 ZIP과 검증 기록을 확인하세요. 실제 폐쇄망 인수시험은 별도입니다.'
} finally { Pop-Location }

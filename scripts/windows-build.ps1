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
$previousSystemCa = [Environment]::GetEnvironmentVariable('NODE_USE_SYSTEM_CA','Process')
$locationPushed = $false
try {
    # 파일 BOM은 PowerShell 5.1의 한글 해석을, 아래 설정은 Node/npm 입출력을 보호합니다.
    $utf8Encoding = [System.Text.UTF8Encoding]::new($false)
    [Console]::InputEncoding = $utf8Encoding
    [Console]::OutputEncoding = $utf8Encoding
    $OutputEncoding = $utf8Encoding
    # Node/npm이 Windows에 등록된 인증서도 신뢰하도록 이 실행에만 적용합니다.
    $env:NODE_USE_SYSTEM_CA = '1'
    Push-Location $projectDirectory
    $locationPushed = $true
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw '빌드 PC에는 Node 24 이상이 필요합니다.' }
    & node -e "if(process.platform!=='win32'||process.arch!=='x64'||Number(process.versions.node.split('.')[0])<24)process.exit(1)"
    if ($LASTEXITCODE -ne 0) { throw 'Windows x64 Node 24 이상을 사용하세요.' }
    if (-not $SkipDependencies) {
        # npm은 각 다운로드를 재시도하고, 설치 명령은 최대 두 번만 실행합니다.
        # 승인된 설치 스크립트 출력도 표시하여 바이너리 준비 상황을 확인합니다.
        $dependencyArguments = @('ci','--include=dev','--include=optional','--ignore-scripts=false','--foreground-scripts','--fetch-retries=3','--fetch-retry-factor=2','--fetch-retry-mintimeout=2000','--fetch-retry-maxtimeout=10000','--fetch-timeout=120000')
        for ($dependencyAttempt = 1; $dependencyAttempt -le 2; $dependencyAttempt++) {
            Write-Host "개발 의존성과 승인된 설치 구성요소를 준비합니다 ($dependencyAttempt/2)."
            & npm.cmd @dependencyArguments
            if ($LASTEXITCODE -eq 0) { break }
            if ($dependencyAttempt -eq 2) { throw '개발 의존성 설치에 실패했습니다. 위 npm 오류와 네트워크 연결을 확인하세요.' }
            Write-Host '의존성 준비가 완료되지 않아 캐시를 활용해 한 번 더 시도합니다.'
        }
    } else {
        Write-Host '기존 개발 의존성을 사용합니다. 누락된 빌드 구성요소는 다음 단계에서 확인합니다.'
    }
    # 기본 실행도 누락 모델을 자동 준비합니다. 이전 옵션은 명시적 새로 받기로 전달합니다.
    $buildArguments = @('run','make:windows')
    $forwardedArguments = @()
    if ($DownloadModels) { $forwardedArguments += '--refresh-models' }
    if ($Offline) { $forwardedArguments += '--offline' }
    if ($CrtDirectory) { $forwardedArguments += @('--crt-dir',$CrtDirectory) }
    if ($forwardedArguments.Count -gt 0) { $buildArguments += @('--') + $forwardedArguments }
    Write-Host '모델, 런타임과 설치 도구를 확인하고 Windows 설치 파일을 생성합니다.'
    & npm.cmd @buildArguments
    if ($LASTEXITCODE -ne 0) { throw '설치 파일 검증 또는 생성에 실패했습니다. 바로 앞의 첫 오류를 확인하세요. 시험 단계의 원본 로그는 out\build-logs에 저장됩니다.' }
    Write-Host 'out/make 아래 설치 EXE, 보조 ZIP과 검증 기록을 확인하세요. 실제 폐쇄망 인수시험은 별도입니다.'
} finally {
    try {
        if ($locationPushed) { Pop-Location }
    } finally {
        [Console]::InputEncoding = $previousInputEncoding
        [Console]::OutputEncoding = $previousOutputEncoding
        $OutputEncoding = $previousPipeEncoding
        [Environment]::SetEnvironmentVariable('NODE_USE_SYSTEM_CA',$previousSystemCa,'Process')
    }
}

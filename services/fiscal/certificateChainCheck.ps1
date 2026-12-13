$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$certificate = $null
$chain = $null
$sha256 = $null
$phase = "read_input"

try {

    # =================================
    # RECEBER SOMENTE CERTIFICADO PUBLICO
    # =================================

    $encoded = [Console]::In.ReadToEnd().Trim()

    if (
        [string]::IsNullOrWhiteSpace($encoded) -or
        $encoded.Length -gt 90000
    ) {
        throw "INVALID_INPUT"
    }

    $bytes = [Convert]::FromBase64String($encoded)

    if (
        $bytes.Length -eq 0 -or
        $bytes.Length -gt 65536
    ) {
        throw "INVALID_CERTIFICATE_SIZE"
    }

    $phase = "load_certificate"

    $contentType = [System.Security.Cryptography.X509Certificates.X509Certificate2]::GetCertContentType([byte[]]$bytes)

    if ($contentType.ToString() -ne "Cert") {
        throw "INVALID_CERTIFICATE_CONTENT"
    }

    $certificate = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new([byte[]]$bytes)

    if ($certificate.HasPrivateKey) {
        throw "PRIVATE_KEY_NOT_ALLOWED"
    }

    # =================================
    # CONFIGURAR CADEIA DE CONFIANCA
    # =================================

    $phase = "configure_chain"

    $chain = New-Object -TypeName System.Security.Cryptography.X509Certificates.X509Chain

    $chain.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::Online

    $chain.ChainPolicy.RevocationFlag = [System.Security.Cryptography.X509Certificates.X509RevocationFlag]::ExcludeRoot

    $chain.ChainPolicy.VerificationFlags = [System.Security.Cryptography.X509Certificates.X509VerificationFlags]::NoFlag

    $chain.ChainPolicy.UrlRetrievalTimeout = [TimeSpan]::FromSeconds(10)

    # =================================
    # VALIDAR CADEIA E REVOGACAO
    # =================================

    $phase = "build_chain"

    $valid = $chain.Build($certificate)

    $flags = 0
    $statuses = @()

    foreach ($status in $chain.ChainStatus) {

        $flags = $flags -bor [int]$status.Status

        $statuses += $status.Status.ToString()
    }

    # =================================
    # CONFIRMAR CERTIFICADO ANALISADO
    # =================================

    $phase = "identify_chain"

    $count = $chain.ChainElements.Count

    $leafMatches = $false

    $rootFingerprint256 = $null

    if ($count -gt 0) {

        $leaf = $chain.ChainElements[0].Certificate

        $leafMatches = (
            [Convert]::ToBase64String(
                $leaf.RawData
            ) -ceq $encoded
        )
    }

    # =================================
    # CALCULAR HASH DA RAIZ
    # =================================

    if ($count -ge 2) {

        $root = $chain.ChainElements[$count - 1].Certificate

        $sha256 = [System.Security.Cryptography.SHA256]::Create()

        $rootFingerprint256 = [BitConverter]::ToString(
            $sha256.ComputeHash($root.RawData)
        ).Replace("-", "")
    }

    # =================================
    # RESPOSTA CONTROLADA
    # =================================

    $phase = "serialize_result"

    $result = [ordered]@{

        ok = $true

        chainValid = [bool]$valid

        chainElements = [int]$count

        statusFlags = [int]$flags

        statuses = [object[]]@($statuses)

        leafMatches = [bool]$leafMatches

        privateKeyPresent = [bool]$certificate.HasPrivateKey

        revocationMode = $chain.ChainPolicy.RevocationMode.ToString()

        revocationScope = $chain.ChainPolicy.RevocationFlag.ToString()

        verificationFlags = $chain.ChainPolicy.VerificationFlags.ToString()

        rootFingerprint256 = $rootFingerprint256
    }

    [Console]::WriteLine(
        ($result | ConvertTo-Json -Compress -Depth 5)
    )

    exit 0

} catch {

    $result = [ordered]@{

        ok = $false

        phase = $phase
    }

    [Console]::WriteLine(
        ($result | ConvertTo-Json -Compress)
    )

    exit 1

} finally {

    if ($sha256) {
        $sha256.Dispose()
    }

    if ($chain) {
        $chain.Dispose()
    }

    if ($certificate) {
        $certificate.Dispose()
    }
}

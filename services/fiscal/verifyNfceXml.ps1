$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$phase = "input"

try {

    Add-Type -AssemblyName System.Security

    $encoded = [Console]::In.ReadToEnd()

    $json = [Text.Encoding]::UTF8.GetString(
        [Convert]::FromBase64String($encoded)
    )

    $inputData = ConvertFrom-Json -InputObject $json

    $phase = "parse"

    $settings = New-Object System.Xml.XmlReaderSettings

    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $settings.MaxCharactersInDocument = 262144

    $document = New-Object System.Xml.XmlDocument

    $document.PreserveWhitespace = $true
    $document.XmlResolver = $null

    $stringReader = New-Object System.IO.StringReader(
        [string]$inputData.xml
    )

    $reader = [System.Xml.XmlReader]::Create(
        $stringReader,
        $settings
    )

    try {

        $document.Load($reader)

    } finally {

        $reader.Dispose()
        $stringReader.Dispose()
    }

    $phase = "structure"

    $ns = New-Object System.Xml.XmlNamespaceManager(
        $document.NameTable
    )

    $ns.AddNamespace(
        "n",
        "http://www.portalfiscal.inf.br/nfe"
    )

    $ns.AddNamespace(
        "ds",
        "http://www.w3.org/2000/09/xmldsig#"
    )

    $roots = $document.SelectNodes("/n:NFe", $ns)

    if ($roots.Count -ne 1) {

        throw "Invalid root"
    }

    $infos = $document.SelectNodes(
        "/n:NFe/n:infNFe",
        $ns
    )

    $signatures = $document.SelectNodes(
        "//ds:Signature",
        $ns
    )

    if (

        $infos.Count -ne 1 -or
        $signatures.Count -ne 1

    ) {

        throw "Invalid signature structure"
    }

    $info = $infos.Item(0)

    $signature = $signatures.Item(0)

    if ($signature.ParentNode -ne $document.DocumentElement) {

        throw "Invalid signature position"
    }

    $expectedId = "NFe" + $inputData.accessKey

    if ($info.GetAttribute("Id") -ne $expectedId) {

        throw "Invalid document ID"
    }

    $idNodes = @(
        $document.SelectNodes("//*[@Id or @id or @ID]") |
            Where-Object {

                $_.GetAttribute("Id") -eq $expectedId -or
                $_.GetAttribute("id") -eq $expectedId -or
                $_.GetAttribute("ID") -eq $expectedId
            }
    )

    if ($idNodes.Count -ne 1) {

        throw "Duplicate document ID"
    }

    function Require-Value($xpath, $expected) {

        $nodes = $info.SelectNodes($xpath, $ns)

        if (

            $nodes.Count -ne 1 -or
            $nodes.Item(0).InnerText -ne $expected

        ) {

            throw "Document field mismatch"
        }
    }

    Require-Value "n:ide/n:tpAmb" "2"
    Require-Value "n:ide/n:mod" "65"

    Require-Value "n:emit/n:CNPJ" (
        $inputData.accessKey.Substring(6, 14)
    )

    Require-Value "n:total/n:ICMSTot/n:vNF" (
        $inputData.total
    )

    $protocol = $document.SelectNodes(
        "//n:protNFe | //n:nfeProc",
        $ns
    )

    if ($protocol.Count -ne 0) {

        throw "Unexpected authorization protocol"
    }

    $phase = "reference"

    $signedXml = New-Object System.Security.Cryptography.Xml.SignedXml(
        $document
    )

    $signedXml.LoadXml($signature)

    $references = $signedXml.SignedInfo.References

    if ($references.Count -ne 1) {

        throw "Invalid reference count"
    }

    $reference = $references.Item(0)

    if ($reference.Uri -ne ("#" + $expectedId)) {

        throw "Unexpected reference"
    }

    $canonical = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315"

    $enveloped = "http://www.w3.org/2000/09/xmldsig#enveloped-signature"

    if (

        $reference.TransformChain.Count -ne 2 -or

        $reference.TransformChain.Item(0).Algorithm -ne $enveloped -or

        $reference.TransformChain.Item(1).Algorithm -ne $canonical

    ) {

        throw "Unexpected transforms"
    }

    if (

        $signedXml.SignedInfo.CanonicalizationMethod -ne $canonical

    ) {

        throw "Unexpected canonicalization"
    }

    $signatureAlgorithms = @(

        "http://www.w3.org/2000/09/xmldsig#rsa-sha1",

        "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"
    )

    $digestAlgorithms = @(

        "http://www.w3.org/2000/09/xmldsig#sha1",

        "http://www.w3.org/2001/04/xmlenc#sha256"
    )

    if (

        $signedXml.SignedInfo.SignatureMethod -notin $signatureAlgorithms -or

        $reference.DigestMethod -notin $digestAlgorithms

    ) {

        throw "Unexpected algorithm"
    }

    $phase = "certificate"

    $certNodes = $signature.SelectNodes(
        "ds:KeyInfo/ds:X509Data/ds:X509Certificate",
        $ns
    )

    if ($certNodes.Count -ne 1) {

        throw "Invalid embedded certificate"
    }

    $raw = [Convert]::FromBase64String(
        $certNodes.Item(0).InnerText
    )

    $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2(
        ,$raw
    )

    $sha256 = [Security.Cryptography.SHA256]::Create()

    try {

        $fingerprint = [BitConverter]::ToString(
            $sha256.ComputeHash($cert.RawData)
        ).Replace("-", ":")

    } finally {

        $sha256.Dispose()
    }

    if ($fingerprint -cne $inputData.fingerprint256) {

        throw "Certificate mismatch"
    }

    $phase = "signature"

    try {

        # Verificacao criptografica.
        # A cadeia ICP-Brasil ja foi validada
        # pelo servico protegido de assinatura.

        $valid = $signedXml.CheckSignature(
            $cert,
            $true
        )

        if (-not $valid) {

            throw "Invalid digital signature"
        }

    } finally {

        $cert.Dispose()
    }

    $qr = $document.SelectNodes(
        "/n:NFe/n:infNFeSupl/n:qrCode",
        $ns
    )

    $qrPresent = (

        $qr.Count -eq 1 -and

        -not [string]::IsNullOrWhiteSpace(
            $qr.Item(0).InnerText
        )
    )

    [PSCustomObject]@{

        signatureVerified = $true

        qrCodePresent = $qrPresent

    } | ConvertTo-Json -Compress

    exit 0

} catch {

    # Nunca imprimir o XML ou dados do certificado.

    [Console]::WriteLine("FAIL:" + $phase)

    exit 1
}

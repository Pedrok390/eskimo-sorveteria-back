
$ErrorActionPreference = 'Stop'

$temporary = $null

try {

    $encoded = [Console]::In.ReadToEnd().Trim()

    $json = [Text.Encoding]::UTF8.GetString(
        [Convert]::FromBase64String($encoded)
    )

    $inputData = $json | ConvertFrom-Json

    $sourceDirectory = [IO.Path]::GetFullPath(
        [string]$inputData.schemaDirectory
    )

    $temporary = Join-Path `
        ([IO.Path]::GetTempPath()) `
        ('eskimo-invalidation-' + [Guid]::NewGuid().ToString('N'))

    [void][IO.Directory]::CreateDirectory($temporary)

    $copied = @{}

    function Copy-LocalSchema([string]$name) {

        if ($name -notmatch '^[A-Za-z0-9_.-]+\.xsd$') {

            throw 'Referencia de schema externa proibida'
        }

        if ($copied.ContainsKey($name)) {

            return
        }

        $copied[$name] = $true

        $source = Join-Path $sourceDirectory $name

        if (-not [IO.File]::Exists($source)) {

            throw ('Schema ausente: ' + $name)
        }

        $settings = New-Object System.Xml.XmlReaderSettings

        $settings.DtdProcessing = `
            [System.Xml.DtdProcessing]::Prohibit

        $settings.XmlResolver = $null

        $reader = [System.Xml.XmlReader]::Create(
            $source,
            $settings
        )

        $document = New-Object System.Xml.XmlDocument

        $document.XmlResolver = $null

        try {

            $document.Load($reader)

        } finally {

            $reader.Dispose()
        }

        foreach ($reference in $document.SelectNodes('//@schemaLocation')) {

            Copy-LocalSchema ([string]$reference.Value)
        }

        [IO.File]::Copy(
            $source,
            (Join-Path $temporary $name)
        )
    }

    function Assert-ValidXml(

        [string]$xml,

        [string]$schemaName

    ) {

        Copy-LocalSchema $schemaName

        $schemas = New-Object System.Xml.Schema.XmlSchemaSet

        $schemas.XmlResolver = New-Object System.Xml.XmlUrlResolver

        [void]$schemas.Add(

            'http://www.portalfiscal.inf.br/nfe',

            (Join-Path $temporary $schemaName)
        )

        $schemas.Compile()

        $settings = New-Object System.Xml.XmlReaderSettings

        $settings.DtdProcessing = `
            [System.Xml.DtdProcessing]::Prohibit

        $settings.XmlResolver = $null

        $settings.ValidationType = `
            [System.Xml.ValidationType]::Schema

        $settings.Schemas = $schemas

        $stringReader = New-Object System.IO.StringReader($xml)

        $reader = [System.Xml.XmlReader]::Create(

            $stringReader,

            $settings
        )

        try {

            while ($reader.Read()) {}

        } finally {

            $reader.Dispose()

            $stringReader.Dispose()
        }
    }

    Assert-ValidXml `
        ([string]$inputData.requestXml) `
        'inutNFe_v4.00.xsd'

    Assert-ValidXml `
        ([string]$inputData.responseXml) `
        'retInutNFe_v4.00.xsd'

    # Confirmar que o schema rejeita
    # um campo obrigatorio ausente.

    $negativeRejected = $false

    try {

        $invalidXml = ([string]$inputData.requestXml) -replace `
            '<nNFIni>[^<]+</nNFIni>', ''

        Assert-ValidXml `
            $invalidXml `
            'inutNFe_v4.00.xsd'

    } catch {

        $negativeRejected = $true
    }

    if (-not $negativeRejected) {

        throw 'Schema aceitou XML incompleto'
    }

    @{

        requestStructureValidated = $true

        responseStructureValidated = $true

        invalidStructureRejected = $true

        signatureVerified = $false

        transmitted = $false

    } | ConvertTo-Json -Compress

} catch {

    [Console]::Error.WriteLine(
        $_.Exception.Message
    )

    exit 1

} finally {

    if ($temporary -and [IO.Directory]::Exists($temporary)) {

        Remove-Item -LiteralPath $temporary -Recurse -Force
    }
}

param(
    [Parameter(Mandatory=$true)][string]$App,
    [Parameter(Mandatory=$true)][string]$Fixture,
    [Parameter(Mandatory=$true)][string]$Bin,
    [int]$Timeout = 15000
)
# Invoke the same method as the installed launcher, without ever reading
# the user's desktop profile or running the launcher startup path.
$ErrorActionPreference = "Stop"
$hostType = [Reflection.Assembly]::LoadFrom($App).GetType("LocalServer", $true)
$stop = $hostType.GetMethod("StopAt", [Reflection.BindingFlags]"Static,NonPublic")
if (!$stop) { throw "Missing desktop stop control" }
try {
    $result = $stop.Invoke($null, @($Fixture, $Bin, $Timeout))
    exit $result
} catch {
    $reason = $_.Exception.GetBaseException()
    if ($reason -is [IO.IOException]) { exit 3 }
    throw
}

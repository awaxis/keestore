/**
 * The native messaging host on Windows. Electron can't be one there: before any of our code
 * runs it writes a line break to stdout, which breaks the message framing, and process.stdin
 * ends at once. The browser starts a script instead, run by the PowerShell that comes with
 * Windows. It does what host.ts does on the other systems, and decrypts nothing either.
 */

/** Started by the browser. It holds no path, so the encoding of the user's folder doesn't matter. */
export const RELAY_CMD = [
  '@echo off',
  '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0keestore-host.ps1"',
  ''
].join('\r\n')

/** A PowerShell string. PowerShell takes the typographic quotes for plain ones. */
const psQuote = (s: string): string => `'${s.replace(/['\u2018-\u201b]/g, '$&$&')}'`

/** The relay for a pipe, given as \\.\pipe\name. */
export function relayScript(pipePath: string, maxBytes: number): string {
  const name = pipePath.replace(/^\\\\\.\\pipe\\/, '')
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    `$name = ${psQuote(name)}`,
    `$max = ${maxBytes}`,
    '$in = [Console]::OpenStandardInput()',
    '$out = [Console]::OpenStandardOutput()',
    '$pipe = $null',
    '',
    'function New-Reader($stream) {',
    '  $r = @{ Stream = $stream; Buffer = (New-Object byte[] 4); Count = 0; Task = $null }',
    '  $r.Task = $stream.ReadAsync($r.Buffer, 0, 4)',
    '  return $r',
    '}',
    '',
    '# Takes the finished read. Returns a whole message, with its length, or nothing yet.',
    'function Step-Reader($r) {',
    '  $n = $r.Task.GetAwaiter().GetResult()',
    '  if ($n -eq 0) { exit 0 }',
    '  $r.Count += $n',
    '  $message = $null',
    '  if ($r.Count -eq 4 -and $r.Buffer.Length -eq 4) {',
    '    $length = [BitConverter]::ToUInt32($r.Buffer, 0)',
    '    if ($length -gt $max) { exit 0 }',
    '    if ($length -gt 0) { $b = New-Object byte[] (4 + $length); [Array]::Copy($r.Buffer, $b, 4); $r.Buffer = $b }',
    '  }',
    '  if ($r.Count -eq $r.Buffer.Length) { $message = $r.Buffer; $r.Buffer = New-Object byte[] 4; $r.Count = 0 }',
    '  $r.Task = $r.Stream.ReadAsync($r.Buffer, $r.Count, $r.Buffer.Length - $r.Count)',
    '  if ($message) { return ,$message }',
    '}',
    '',
    'try {',
    '  $browser = $null',
    '  while ($true) {',
    '    # Before the first read: the first message of the extension must not be dropped.',
    '    if (-not $pipe) {',
    "      $p = New-Object IO.Pipes.NamedPipeClientStream('.', $name, [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::Asynchronous)",
    '      try { $p.Connect(100); $pipe = $p; $app = New-Reader $pipe } catch { $p.Dispose() }',
    '    }',
    '    if (-not $browser) { $browser = New-Reader $in }',
    '    if ($pipe) { $done = [Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($browser.Task, $app.Task)) }',
    '    else { $done = [Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($browser.Task), 1000) }',
    '    if ($done -eq 0) {',
    '      $m = Step-Reader $browser',
    '      if ($m -and $pipe) { $pipe.Write($m, 0, $m.Length); $pipe.Flush() }',
    '    } elseif ($done -eq 1) {',
    '      $m = Step-Reader $app',
    '      if ($m) { $out.Write($m, 0, $m.Length); $out.Flush() }',
    '    }',
    '  }',
    '} catch { exit 0 }',
    ''
  ]
  // With a byte order mark: without it, Windows PowerShell reads the file in the system's code page.
  return '\ufeff' + lines.join('\r\n')
}

$ErrorActionPreference = 'Stop'
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('llmchat-workers-' + [guid]::NewGuid().ToString('N'))
$publish = Join-Path $PSScriptRoot 'prepare-workers.ps1'
try {
    $distribution = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'package-distribution.ps1'))
    $allowlist = [regex]::Match($distribution, '(?s)\$files\s*=\s*@\((.*?)\)').Groups[1].Value
    if (!$allowlist.Contains("'resources/worker-bundle.json'")) { throw 'Missing workers in distribution' }
    $path = & $publish -Destination $fixture
    if ($path -ne (Join-Path $fixture 'resources/worker-bundle.json')) { throw 'Missing worker bundle' }
    if (& $publish -Destination $fixture) { throw 'Unexpected rewrite' }
    [IO.File]::WriteAllText($path, 'corrupt')
    if ((& $publish -Destination $fixture) -ne $path) { throw 'Failed to replace damaged bundle' }
    if (@(Get-ChildItem -LiteralPath (Split-Path -Parent $path) -Force).Count -ne 1) { throw 'Unclaimed files' }
    @'
import hashlib, json, re, sys
from pathlib import Path
path, root = map(Path, sys.argv[1:])
data = json.loads(path.read_text(encoding='utf8'))
assert data['version'] == 1
files = data['files']
for name, item in files.items():
    raw = item['source'].encode()
    assert raw == (root / name).read_bytes().removeprefix(b'\xef\xbb\xbf')
    assert hashlib.sha256(raw).hexdigest() == item['sha256']
    if name.endswith('.py'):
        compile(raw, name, 'exec')
    else:
        json.loads(raw)
src = root / 'frontend/src-tauri/src'
bootstrap = re.search(r'const REDRAW_BOOTSTRAP: &str = r#"(.*?)"#;', (src/'style_redraw.rs').read_text(encoding='utf8'), re.S)[1]
import io
def frame(raw):
    return str(len(raw)).encode() + b'\n' + raw
geometry, worker = [files['frontend/src-tauri/src/'+n+'.py']['source'].encode() for n in ('redraw_geometry','style_redraw')]
body = frame(geometry) + frame(worker) + b'{"mode":"test"}'
sys.stdin = io.TextIOWrapper(io.BytesIO(body))
namespace = {'__name__': 'fixture'}
exec(bootstrap, namespace)
assert namespace['mosaic_worker_digest']() == hashlib.sha256(worker + b'\0' + geometry).hexdigest()
assert namespace['mosaic_mask_margin']([(0,0,10,10)]) == (2,3,7)
assert json.load(sys.stdin.buffer)['mode'] == 'test'
print('Worker bundle and framed bootstrap OK')
'@ | python -B -X utf8 - $path (Split-Path -Parent $PSScriptRoot)
    if ($LASTEXITCODE) { throw 'Worker bootstrap failed' }
} finally {
    if ([IO.Directory]::Exists($fixture)) { [IO.Directory]::Delete($fixture,$true) }
}

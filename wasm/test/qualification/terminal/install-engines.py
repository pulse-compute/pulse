#!/usr/bin/env python3
"""Extract hash-pinned Linux amd64 engines; never install/start a system service."""
import hashlib, json, pathlib, subprocess, sys, time, urllib.error, urllib.request
pins = json.loads(pathlib.Path(__file__).with_name('engines.json').read_text())
root = pathlib.Path(sys.argv[1]).resolve()
root.mkdir(parents=True, exist_ok=True)
def fetch_pinned(url, name, digest):
    # A pinned archive can outlive a cached error. Keep the origin, path and
    # expected bytes fixed while requesting a fresh cache entry on retry.
    for attempt in range(3):
        source = url if not attempt else f'{url}?sha256={digest}&retry={attempt}'
        request = urllib.request.Request(source, headers={'User-Agent': 'Pulse-Terminal-Qualification/1'})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            error.close()
            retryable = error.code in (408, 429, 500, 502, 503, 504)
            if attempt == 2 or not (retryable or (error.code == 400 and url == pins['pushpin']['archive'])):
                raise
            print(f'{name}: HTTP {error.code}, retrying pinned download', flush=True)
            time.sleep(2 ** attempt)


def download(url, name, digest):
    target = root / name
    data = target.read_bytes() if target.exists() else fetch_pinned(url, name, digest)
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(name + ': digest mismatch')
    if not target.exists():
        target.write_bytes(data)
    return str(target)


def deb(url, name, digest):
    subprocess.run(['dpkg-deb', '-x', download(url, name, digest), str(root/'pushpin')], check=True)
v = pins['viceroy']
(root/'viceroy').mkdir(exist_ok=True)
subprocess.run(['tar', '--no-same-owner', '-xzf', download(v['archive'], 'viceroy.tar.gz', v['archiveSha256']), '-C', str(root/'viceroy')], check=True)
p = pins['pushpin']
deb(p['archive'], 'pushpin.deb', p['archiveSha256'])
for dep in p['dependencies']:
    directory = 'universe/libb/libb2/' if dep['file'].startswith('libb2') else 'universe/q/qt6-base/'
    deb(p['dependencySource']+'/pool/'+directory+dep['file'], dep['file'], dep['sha256'])
print('Extracted engines. The local runner verifies executable hashes before execution.')

"""Package exact retained artifacts; no compilation, annotations or activation."""
import argparse, gzip, hashlib, io, json, os, pathlib, re, subprocess, tarfile
p = argparse.ArgumentParser()
p.add_argument('bundle'); p.add_argument('cli'); p.add_argument('output')
a = p.parse_args()
bundle, cli, out = map(lambda x: pathlib.Path(x).resolve(), (a.bundle, a.cli, a.output))
out.mkdir(parents=True, exist_ok=True)
assert not list(out.iterdir()), 'Use a fresh package directory'
sha = lambda b: hashlib.sha256(b).hexdigest()
assert sha(cli.read_bytes()) == '56bdd56d086d419ba335488fb3ed814050c75e2b16741c5676af2163bc40bbc1'
receipt_bytes = (bundle/'installed.json').read_bytes()
receipt = json.loads(receipt_bytes)
assert receipt['status'] == 'built' and receipt['packageClosureVerified'] is True
env = {k: v for k, v in os.environ.items() if k not in ('FASTLY_API_TOKEN', 'FASTLY_API_KEY')}
rows = []
for cell in receipt['cells']:
    build = bundle/cell['id']/'build'
    wasm = (build/'bin/main.wasm').read_bytes()
    assert sha(wasm) == cell['sha256']
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w', format=tarfile.USTAR_FORMAT) as t:
        for name in ['fastly.toml', 'bin/main.wasm']:
            data = (build/name).read_bytes(); info = tarfile.TarInfo('package/'+name)
            info.size, info.mode, info.mtime = len(data), 0o644, 0
            t.addfile(info, io.BytesIO(data))
    file = out/(cell['id']+'.tar.gz')
    file.write_bytes(gzip.compress(buf.getvalue(), mtime=0))
    result = subprocess.check_output([str(cli), 'compute', 'hash-files', '--package', str(file), '--skip-build'], env=env, text=True, timeout=30)
    hashes = re.findall(r'\b[a-f0-9]{128}\b', result); assert len(hashes) == 1
    rows.append({'id': cell['id'], 'file': file.name, 'archiveSha256': sha(file.read_bytes()), 'filesHash': hashes[0], 'wasmSha256': sha(wasm)})
(out/'packages.json').write_text(json.dumps({'version': 'pulse.composition-packages.v1', 'bundleSha256': sha(receipt_bytes),
    'cliSha256': sha(cli.read_bytes()), 'cells': rows, 'compilation': False, 'annotations': False}, indent=2)+'\n')
print(json.dumps({'status': 'packaged', 'cells': len(rows)}))

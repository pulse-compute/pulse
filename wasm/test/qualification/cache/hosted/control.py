"""Provision only fresh service IDs and retire only this run's recorded IDs."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tarfile
import threading
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

root = Path(sys.argv[2]).resolve()
journal = root / 'resources.json'
lock = threading.RLock()
state = json.loads(journal.read_text()) if journal.exists() else None
token = os.environ['FASTLY_API_TOKEN']
ids = ('origin', 'live', 'prepared', 'simple', 'transaction', 'driver')


def save():
    with lock:
        tmp = journal.with_suffix('.tmp')
        tmp.write_text(json.dumps(state, indent=2) + '\n')
        tmp.replace(journal)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def api(route, method='GET', fields=None, binary=None, absent=False):
    headers = {'Fastly-Key': token, 'Accept': 'application/json'}
    data = None
    if binary:
        boundary = secrets.token_hex(20)
        headers['Content-Type'] = 'multipart/form-data; boundary=' + boundary
        data = (('--' + boundary + '\r\nContent-Disposition: form-data; name="package"; filename="package.tar.gz"\r\n'
                 'Content-Type: application/gzip\r\n\r\n').encode() + binary + ('\r\n--' + boundary + '--\r\n').encode())
    elif fields:
        if route.startswith('/resources/'):
            headers['Content-Type'] = 'application/json'
            data = json.dumps(fields).encode()
        else:
            data = urllib.parse.urlencode(fields).encode()
    req = urllib.request.Request('https://api.fastly.com' + route, data=data, method=method, headers=headers)
    try:
        with urllib.request.build_opener(NoRedirect).open(req, timeout=45) as resp:
            body = resp.read()
            if absent == 'service':
                result = json.loads(body)
                check(result.get('deleted_at') and not result.get('active_version'), 'Service still active')
                return result['deleted_at']
            if absent:
                raise RuntimeError('Resource still present')
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as error:
        if absent and error.code == 404:
            return 404
        raise RuntimeError(f'Fastly {method} {route.split("?")[0]} returned {error.code}') from None


def check(ok, why):
    if not ok:
        raise RuntimeError(why)


def ident(value):
    check(re.fullmatch('[A-Za-z0-9]+', value), 'Invalid resource ID')
    return value


def package(name, artifact):
    wasm = Path(artifact['file']).read_bytes()
    check(hashlib.sha256(wasm).hexdigest() == artifact['sha256'], 'Wasm changed')
    config = f'manifest_version = 3\nname = "{name}"\nlanguage = "other"\nauthors = []\ndescription = "Synthetic CACHE-04B"\n'
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode='w') as tar:
        for file, data in [('fastly.toml', config.encode()), ('bin/main.wasm', wasm)]:
            info = tarfile.TarInfo('package/' + file)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return gzip.compress(buf.getvalue(), mtime=0)


def parallel(fn, roles):
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(fn, roles))


def create(role, kind='wasm'):
    name = state['prefix'] + '-' + role
    result = api('/service', 'POST', {'name': name, 'type': kind})
    row = {'id': ident(result['id']), 'version': 1, 'name': name, 'domain': name+'.edgecompute.app'}
    if kind == 'vcl':
        row['domain'] = name+'.global.ssl.fastly.net'
    with lock:
        state['services'][role] = row
        save()
    print('created', role, row['id'], flush=True)


def deploy(role):
    row = state['services'][role]
    v = '/service/' + ident(row['id']) + '/version/1'
    artifact = config['files'][role]
    api(v+'/domain', 'POST', {'name': row['domain']})
    if role in ('origin','driver'):
        api(v+'/resource', 'POST', {'name': 'receipts', 'resource_id': state['kv']})
    else:
        host = state['services']['origin']['domain']
        api(v+'/backend', 'POST', {'name': 'origin', 'address': host, 'port': 443, 'use_ssl': 1,
            'ssl_check_cert': 1, 'ssl_sni_hostname': host, 'ssl_cert_hostname': host, 'override_host': host,
            'first_byte_timeout': 5000, 'between_bytes_timeout': 5000, 'connect_timeout': 3000})
    if role == 'driver':
        for target in (ids[:-1] if state.get('launch') else ids[1:-1]):
            host = state['services'][target]['domain']
            api(v+'/backend','POST',{'name':target,'address':host,'port':443,'use_ssl':1,
                'ssl_check_cert':1,'ssl_sni_hostname':host,'ssl_cert_hostname':host,'override_host':host,
                'first_byte_timeout':5000,'between_bytes_timeout':5000,'connect_timeout':3000})
    activate(role, artifact)


def activate(role, artifact):
    row = state['services'][role]
    v = '/service/' + ident(row['id']) + '/version/' + str(row['version'])
    data = package(row['name'], artifact)
    row.update(wasmSha256=artifact['sha256'], packageSha512=hashlib.sha512(data).hexdigest())
    meta = api(v+'/package', 'PUT', binary=data)['metadata']
    check(meta['hashsum'] == row['packageSha512'], 'Uploaded package mismatch')
    row['filesHash'] = meta['files_hash']
    check(re.fullmatch('[0-9a-f]{128}', row['filesHash']), 'Malformed files hash')
    check(api(v+'/validate')['status'] == 'ok', 'Invalid version')
    row['activationAttempted'] = True
    save()
    api(v+'/activate', 'PUT')
    row['activated'] = True
    save()
    print('activated', role, flush=True)


def inspect(role):
    row = state['services'][role]
    s = '/service/' + ident(row['id'])
    active = api(s+'/details')['active_version']
    check(active['active'] and active['number'] == row['version'], 'Unexpected active version')
    check([d['name'] for d in active['domains']] == [row['domain']], 'Unexpected domain')
    driver_targets = ids[:-1] if state.get('launch') else ids[1:-1]
    targets = driver_targets if role == 'driver' else () if role == 'origin' else ('origin',)
    check(sorted((b['name'], b['address']) for b in active['backends']) ==
          sorted((t, state['services'][t]['domain']) for t in targets), 'Unexpected backend')
    meta = api(s+'/version/'+str(row['version'])+'/package')['metadata']
    check((meta['hashsum'], meta['files_hash']) == (row['packageSha512'], row['filesHash']), 'Deployment changed')
    row[command] = True
    save()


# CACHE-05B only. Shield labels request routes. Application and origin
# observations, not these settings, establish where requests ran.
shields = {'iad': 'iad-va-us', 'lhr': 'london-uk'}


def relay(role):
    target = state['services']['driver']
    check(target['activated'] and target['domain'] == state['prefix']+'-driver.edgecompute.app', 'Invalid target')
    guard = config['relay']
    check(re.fullmatch('[a-f0-9]{48}', guard), 'Missing relay guard')
    snippets = {
        'access': ('recv', 'if (req.method != "GET" || req.http.x-probe != "'+guard+'") { error 403; }'),
        'private': ('fetch', 'set beresp.ttl = 0s; set beresp.http.Cache-Control = "private, no-store"; return(pass);')
    }
    if command == 'relays':
        create(role, 'vcl')
    row = state['services'][role]
    service = '/service/'+ident(row['id'])
    check(row['name'] == state['prefix']+'-'+role == api(service)['name'], 'Unexpected relay')
    v = service+'/version/1'
    if command == 'relays':
        host = target['domain']
        api(v+'/domain', 'POST', {'name': row['domain']})
        api(v+'/backend', 'POST', {'name': 'run', 'address': host, 'port': 443, 'use_ssl': 1,
            'ssl_check_cert': 1, 'ssl_sni_hostname': host, 'ssl_cert_hostname': host, 'override_host': host,
            'shield': shields[role], 'first_byte_timeout': 15000, 'between_bytes_timeout': 15000})
        for name, (kind, text) in snippets.items():
            api(v+'/snippet', 'POST', {'name': name, 'type': kind, 'priority': 10, 'dynamic': 0, 'content': text})
        check(api(v+'/validate')['status'] == 'ok', 'Relay validation failed')
        row['activationAttempted'] = True
        save()
        api(v+'/activate', 'PUT')
        row['activated'] = True
        save()
    active = api(service+'/details')['active_version']
    check(active['active'] and active['number'] == 1, 'Unexpected relay version')
    check([d['name'] for d in active['domains']] == [row['domain']], 'Unexpected relay domain')
    backends = api(v+'/backend')
    check([(b['address'], b['shield']) for b in backends] == [(target['domain'], shields[role])], 'Unexpected route')
    check({s['name']: (s['type'], s['content'].strip()) for s in api(v+'/snippet')} == snippets, 'Relay guard changed')
    row['shield'] = shields[role]
    row[command] = True
    save()


def retire(role):
    row = state['services'][role]
    if row.get('absent'):
        return
    s = '/service/' + ident(row['id'])
    if not row.get('deleted'):
        check(api(s)['name'] == state['prefix']+'-'+role == row['name'], 'Service ownership mismatch')
        if row.get('activationAttempted') and not row.get('deactivated'):
            active = api(s+'/details').get('active_version')
            if active and active['active']:
                check(active['number'] in [1, row['version']], 'Unexpected active version')
                api(s+'/version/'+str(active['number'])+'/deactivate', 'PUT')
            row['deactivated'] = True
            save()
        api(s, 'DELETE')
        row['deleted'] = True
        save()
    row['absent'] = api(s+'/details', absent='service')
    save()
    print('retired', role, flush=True)


command = sys.argv[1]
os.umask(0o077)
if command == 'deploy':
    check(state is None, 'Use a fresh run directory')
    config = json.loads((root/'private.json').read_text())
    check(set(config['files']) == set(ids), 'Missing fixture')
    state = {'prefix': 'pulse-04b-'+secrets.token_hex(10), 'services': {}, 'receipt': config['digest']}
    if config.get('launch') is True:
        state['launch'] = True
    save()
    state['kv'] = ident(api('/resources/stores/kv', 'POST', {'name': state['prefix']+'-events'})['id'])
    save()
    create('origin')
    deploy('origin')
    def provision(role):
        create(role)
        deploy(role)
    parallel(provision, ids[1:-1])
    provision("driver")
elif command == 'stress':
    # The second budget reuses only the four fresh test services.
    config = json.loads((root/'private.json').read_text())
    check(state['receipt'] == config['digest'] == '4e6f51f2057e96b9c385110d6f0686483bcad4c11c47d8686627a9cfafd237b7',
          'Unexpected BOUND-05 input')
    check(re.fullmatch('pulse-04b-[0-9a-f]{20}', state['prefix']), 'Unrecognized run')
    check(set(config['versions']['1000']) == set(ids[1:-1]), 'Invalid stress roles')
    def stress(role):
        row = state['services'][role]
        s = '/service/' + ident(row['id'])
        check(row['version'] == 1 and row['before'] and row['after'] and
              api(s)['name'] == state['prefix']+'-'+role == row['name'], 'Unexpected version or owner')
        inspect(role)
        check(api(s+'/version/1/clone', 'PUT')['number'] == 2, 'Unexpected clone')
        row.update(version=2, before=False, after=False, activated=False)
        save()
        activate(role, config['versions']['1000'][role])
    parallel(stress, ids[1:-1])
elif command == 'relays':
    config = json.loads((root/'private.json').read_text())
    check(state['receipt'] == config['digest'] and set(state['services']) == set(ids), 'Unexpected fixtures')
    check(re.fullmatch('pulse-04b-[0-9a-f]{20}', state['prefix']), 'Unrecognized run')
    parallel(relay, shields)
elif command in ('before','after'):
    parallel(inspect, ids)
    if any(k in state['services'] for k in shields):
        config = json.loads((root/'private.json').read_text())
        parallel(relay, shields)
elif command == 'retire':
    check(re.fullmatch('pulse-04b-[0-9a-f]{20}', state['prefix']), 'Unrecognized run')
    parallel(retire, [role for role in shields if role in state['services']])
    parallel(retire, [role for role in ids[1:] if role in state['services']])
    if 'kv' in state and not state.get('kvDeleted'):
        path = '/resources/stores/kv/' + ident(state['kv'])
        check(api(path)['name'] == state['prefix']+'-events', 'KV ownership mismatch')
        # The driver normally drains in bounded batches before retirement.
        # On a partial run remove only receipt/state keys in the new store.
        for attempt in range(120):
            keys = api(path+'/keys?consistency=strong&limit=1000')['data']
            if not keys:
                break
            check(all(re.match(r'^[rs]!\d{4}!', k) for k in keys), 'Unexpected KV item')
            parallel(lambda k: api(path+'/keys/'+urllib.parse.quote(k,safe=''),'DELETE'), keys)
        check(not keys, 'KV cleanup incomplete')
        state['empty'] = True
        save()
    if 'origin' in state['services']:
        retire('origin')
    if 'kv' in state:
        path = '/resources/stores/kv/' + ident(state['kv'])
        if not state.get('kvDeleted'):
            api(path, 'DELETE')
            state['kvDeleted'] = True
            save()
        state['kvAbsent'] = api(path, absent=True)
        save()
else:
    raise RuntimeError('Unknown operation')

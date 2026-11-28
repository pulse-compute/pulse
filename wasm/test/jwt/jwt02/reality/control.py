"""Explicitly authorized, isolated proof resources only. No implicit retries.

Do not run with a credential until its use is authorized. Read the prepared
package manifest and resource plan first. Every mutation records intent/results;
an uncertain create requires reconciliation, never re-running provision.
"""
import argparse, base64, datetime, hashlib, json, pathlib, urllib.error, urllib.parse, urllib.request, uuid
p = argparse.ArgumentParser()
p.add_argument('action', choices=['provision', 'activate', 'cleanup'])
p.add_argument('--auth-dir', required=True); p.add_argument('--packages', required=True)
a = p.parse_args()
private, root = pathlib.Path(a.auth_dir).resolve(), pathlib.Path(a.packages).resolve()
token = (private/'api-token').read_text().strip()
statefile = root/'resources.json'
state = json.loads(statefile.read_text()) if statefile.exists() else {}
def save(): statefile.write_text(json.dumps(state, indent=2)+'\n')
def api(route, method='GET', data=None, raw=None, content_type=None, form=False, absent=False):
    headers = {'Fastly-Key': token, 'Accept': 'application/json'}
    if raw is not None:
        body = raw; headers['Content-Type'] = content_type
    elif data is not None:
        body = urllib.parse.urlencode(data).encode() if form else json.dumps(data).encode()
        headers['Content-Type'] = 'application/x-www-form-urlencoded' if form else 'application/json'
    else: body = None
    row = {'time': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'method': method, 'path': route}
    try:
        with urllib.request.urlopen(urllib.request.Request('https://api.fastly.com'+route, data=body, headers=headers, method=method), timeout=40) as r:
            row['status'] = r.status; result = r.read()
            return json.loads(result) if result else {}
    except urllib.error.HTTPError as e:
        row['status'] = e.code
        if absent and e.code == 404: return {'absent': True}
        raise RuntimeError(f'Fastly {method} {route}: HTTP {e.code}') from None
    except Exception:
        row['outcome'] = 'unknown' if method != 'GET' else 'unavailable'
        raise RuntimeError(f'Fastly {method} {route}: transport failure; do not retry mutation') from None
    finally:
        with (root/'api-audit.jsonl').open('a') as f: f.write(json.dumps(row)+'\n')
packages = json.loads((root/'packages.json').read_text())
if a.action == 'provision':
    assert not state, 'Inspect/clean up an existing attempt; never recreate automatically'
    state = {'name': 'pulse-composition-'+uuid.uuid4().hex[:10], 'stores': [], 'services': [], 'bindings': {}, 'provisionAttempted': True}; save()
    for name, kind in [('app_secrets','secret'), ('app_config','config'), ('commands','kv'), ('views','kv'), ('static','kv')]:
        route = '/resources/stores/'+kind
        state['pendingCreate'] = {'kind': kind, 'name': state['name']+'-'+name}; save()
        created = api(route, 'POST', {'name': state['pendingCreate']['name']})
        state['stores'].append({'id': created['id'], 'name': name, 'kind': kind})
        state['bindings'][name] = created['id']; state.pop('pendingCreate'); save()
    keys = json.loads((private/'proof.json').read_text())
    for name in ['INGRESS_KEY', 'WORKER_KEY']:
        api('/resources/stores/secret/'+state['bindings']['app_secrets']+'/secrets', 'POST', {'name': name, 'secret': base64.b64encode(keys[name].encode()).decode()})
    api('/resources/stores/config/'+state['bindings']['app_config']+'/item', 'POST', {'item_key': 'VIEW_PREFIX', 'item_value': 'qualified'}, form=True)
    api('/resources/stores/kv/'+state['bindings']['static']+'/keys/%2Findex.html', 'PUT', raw=b'<html><body>composed consumer</body></html>', content_type='text/html')
    for cell in packages['cells']:
        name = state['name']+'-'+cell['id']
        state['pendingCreate'] = {'kind': 'service', 'name': name}; save()
        service = api('/service', 'POST', {'name': name, 'type': 'wasm', 'comment': 'Temporary generic Native composition proof'}, form=True)
        row = {'id': cell['id'], 'serviceId': service['id'], 'serviceVersion': 1, 'url': 'https://'+name+'.edgecompute.app/', 'package': cell}
        state['services'].append(row); state.pop('pendingCreate'); save()
        base = '/service/'+service['id']+'/version/1'
        api(base+'/domain', 'POST', {'name': name+'.edgecompute.app'}, form=True)
        for binding, identity in state['bindings'].items(): api(base+'/resource', 'POST', {'name': binding, 'resource_id': identity}, form=True)
    state['provisioned'] = True; save()
elif a.action == 'activate':
    assert state.get('provisioned') and not state.get('activationAttempted')
    state['activationAttempted'] = True; save()
    for row in state['services']:
        package = row['package']; archive = (root/package['file']).read_bytes()
        assert hashlib.sha256(archive).hexdigest() == package['archiveSha256']
        base = '/service/'+row['serviceId']+'/version/'+str(row['serviceVersion'])
        boundary = 'pulse'+uuid.uuid4().hex
        body = ('--'+boundary+'\r\nContent-Disposition: form-data; name="package"; filename="composition.tar.gz"\r\nContent-Type: application/gzip\r\n\r\n').encode()+archive+('\r\n--'+boundary+'--\r\n').encode()
        uploaded = api(base+'/package', 'PUT', raw=body, content_type='multipart/form-data; boundary='+boundary)
        assert uploaded['metadata']['hashsum'] == hashlib.sha512(archive).hexdigest()
        assert uploaded['metadata']['files_hash'] == package['filesHash']
        assert api(base+'/validate').get('status') == 'ok'
        api(base+'/activate', 'PUT'); row['activated'] = True; save()
    (root/'hosted-config.json').write_text(json.dumps({'version': 'pulse.native-composition-hosted-config.v1', 'bindings': state['bindings'], 'cells': state['services']}, indent=2)+'\n')
elif a.action == 'cleanup':
    assert state and 'pendingCreate' not in state, 'Reconcile uncertain create before cleanup'
    for row in state['services']:
        if row.get('deleted'): continue
        base = '/service/'+row['serviceId']
        version = api(base+'/version/'+str(row['serviceVersion']))
        if version.get('active'): api(base+'/version/'+str(row['serviceVersion'])+'/deactivate', 'PUT')
        api(base, 'DELETE'); row['deleted'] = True; save()
    for store in state['stores']:
        if store.get('deleted'): continue
        route = '/resources/stores/'+store['kind']+'/'+store['id']
        if store['kind'] == 'kv':
            listing = api(route+'/keys?consistency=strong&limit=100')
            assert len(listing['data']) < 100 and not listing.get('meta', {}).get('next_cursor'), 'Unexpected store size'
            for key in listing['data']: api(route+'/keys/'+urllib.parse.quote(key, safe=''), 'DELETE')
            assert api(route+'/keys?consistency=strong')['data'] == []
        api(route, 'DELETE'); store['deleted'] = True; save()
    checks = []
    for route in ['/service/'+r['serviceId'] for r in state['services']] + ['/resources/stores/'+s['kind']+'/'+s['id'] for s in state['stores']]:
        r = api(route, absent=True)
        assert r.get('absent') or (route.startswith('/service/') and r.get('deleted_at') and all(not v['active'] for v in r['versions']))
        checks.append({'path': route, 'absentOrDeletedInactive': True})
    (private/'proof.json').unlink(missing_ok=True)
    (root/'cleanup.json').write_text(json.dumps({'status': 'passed', 'checks': checks, 'privateFixtureKeysRemoved': True, 'managementTokenRevoked': False}, indent=2)+'\n')
print(json.dumps({'action': a.action, 'status': 'completed'}))

"""Test the two relay plans with a fake management API. No credentials or network."""
import json
import os
from pathlib import Path
import runpy
import sys
import tempfile
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

controller = Path(__file__).resolve().parents[1]/'hosted'/'control.py'
prefix = 'pulse-04b-'+'a'*20
target = prefix+'-driver.edgecompute.app'
services = {}


class Fake:
    def open(self, req, timeout):
        u = urlsplit(req.full_url)
        assert u.hostname == 'api.fastly.com' and timeout == 45
        fields = {k: v[0] for k, v in parse_qs((req.data or b'').decode()).items()}
        data = self.call(u.path, req.method, fields)
        from io import BytesIO
        return BytesIO(json.dumps(data).encode())

    def call(self, route, method, fields):
        if route == '/service' and method == 'POST':
            assert fields['type'] == 'vcl'
            key = fields['name'].split('-')[-1]
            assert key in ('iad','lhr') and key not in services
            services[key] = dict(name=fields['name'], domains=[], backends=[], snippets=[])
            return {'id': key}
        _, service, key, *rest = route.split('/')
        assert service == 'service' and key in ('iad', 'lhr')
        row = services[key]
        if not rest and method == 'GET':
            return {'name': row['name']}
        if rest == ['details'] and method == 'GET':
            return {'active_version': row}
        assert rest[:2] == ['version','1']
        op = rest[-1]
        if method == 'POST' and op in ('domain','snippet','backend'):
            row[op+'s'].append(fields)
        elif method == 'GET' and op in ('backend','snippet'):
            return row[op+'s']
        elif method == 'GET' and op == 'validate':
            assert len(row['snippets']) == 2 and len(row['backends']) == 1
            return {'status': 'ok'}
        elif method == 'PUT' and op == 'activate':
            row.update({'active': True, 'number': 1})
        else:
            raise AssertionError((route, method))
        return {}


def test(root):
    fixtures = {k:{} for k in ['prepared','live','simple','origin','transaction','driver']}
    fixtures['driver'] = dict(activated=True, domain=target)
    journal = root/'resources.json'
    journal.write_text(json.dumps(dict(prefix=prefix, services=fixtures, receipt='a')))
    (root/'private.json').write_text(json.dumps(dict(digest='a', relay='b'*48)))
    def run():
        with patch.dict(os.environ, FASTLY_API_TOKEN='offline'), patch.object(sys,'argv',[str(controller),'relays',str(root)]), \
                patch('urllib.request.build_opener', return_value=Fake()):
            runpy.run_path(str(controller), run_name='__main__')
    run()
    assert set(services) == {'iad','lhr'}
    for k, shield in [('iad','iad-va-us'),('lhr','london-uk')]:
        row = services[k]
        assert row['active'] and row['backends'][0]['address'] == target
        assert row['backends'][0]['shield'] == shield
        assert row['backends'][0]['ssl_check_cert'] == '1'
        snippets = {s['type']:s['content'] for s in row['snippets']}
        assert 'error 403' in snippets['recv'] and 'x-probe' in snippets['recv']
        assert 'no-store' in snippets['fetch'] and 'return(pass)' in snippets['fetch']
    try:
        run()
    except RuntimeError as e:
        assert 'Unexpected fixtures' in str(e)
    else:
        raise AssertionError('Existing relay accepted for a fresh deployment')


with tempfile.TemporaryDirectory() as tmp:
    test(Path(tmp))
print('ok - isolated relay planning, guards and replay refusal')

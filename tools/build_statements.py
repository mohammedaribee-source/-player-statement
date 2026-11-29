"""Collect the encrypted statements exported from the ledger's database into statements.json.
Usage: python3 build_statements.py <dir with statements/*.json> <output statements.json>"""
import json, pathlib, sys
src, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
items = []
for f in sorted(src.glob('*.json')):
    d = json.loads(f.read_text())
    d = d.get('data', d)
    if all(k in d for k in ('salt', 'iv', 'ct')):
        items.append({'v': d.get('v', 1), 'salt': d['salt'], 'iv': d['iv'], 'ct': d['ct']})
new = json.dumps(items, separators=(',', ':'))
old = out.read_text() if out.exists() else ''
if new != old:
    out.write_text(new); print('updated', len(items))
else:
    print('unchanged', len(items))

"""Replay windows and verify metric totals. Retain frame-free records only."""
import csv, subprocess, json
from pathlib import Path
ROOT=Path(__file__).resolve().parent
OUT=ROOT/'results'
OUT.mkdir(exist_ok=True)
rows=list(csv.DictReader((ROOT/'reference.csv').open(encoding='utf-8-sig')))
jobs=[dict(id=r['id'],exercise=r['exercise'],start=float(r['start_s']),
           end=float(r['end_s']) if r['end_s'] else None) for r in rows]
refs={r['id']:int(r['ref_reps']) for r in rows if r['ref_reps']}
assert len(set(r['id'] for r in rows))==len(rows)==27 and len(refs)==20
catalog=json.loads((ROOT/'video-list.json').read_text(encoding='utf8'))
audit=[]
for item in catalog:
    key=item['id']
    data=json.loads((ROOT/'cache'/(key+'.json')).read_text(encoding='utf8'))
    assert item['sha256']==data['sha256'] and data['key']==key
    audit.append(dict(id=key,decoded=len(data['frames']),reported=data['reported_n'],
                      fps=round(data['fps'],6),use='scored' if any(r['id']==key for r in rows) else 'screen_only'))
def save(name,records):
    with (OUT/(name+'.csv')).open('w',encoding='utf8',newline='') as f:
        w=csv.DictWriter(f,list(records[0]))
        w.writeheader()
        w.writerows(records)
save('screening',sorted(audit,key=lambda r:r['id']))
res=json.loads(subprocess.check_output(['node',str(ROOT/'replay.cjs')],input=json.dumps(jobs).encode()))
(OUT/'details.json').write_text(json.dumps(res,indent=2),encoding='utf8')
p,h,m=[],[],[]
for r in res:
    k=r['id']
    basic=dict(id=k,frames=r['frames'],valid_frames=r['valid'])
    if k in refs:
        v=refs[k]
        p.append(dict(**basic,method=r['method'],reference=v,reps=r['reps'],
                      error=r['reps']-v,partial=r['partial'],frames_at_150=r['ready']))
    else:
        t=r['total']
        h.append(dict(**basic,first_ms=round(r['first_ms'],6),last_ms=round(r['last_ms'],6),
                visible=round(r['duration'],9),**{n:round(t[n],9) for n in t},
                difference=round(r['duration']-t['held'],9),percent=round(100*t['held']/r['duration'],4)))
for method in ('B0','B1','ours','fast','low','both'):
    sub=[a for a in p if a['method']==method]
    err=[a['error'] for a in sub]
    m.append(dict(method=method,n=len(err),reference=sum(refs.values()),reps=sum(a['reps'] for a in sub),
          exact=err.count(0),under=sum(v<0 for v in err),over=sum(v>0 for v in err),
          within_one=sum(abs(v)<=1 for v in err),mae=sum(map(abs,err))/len(err),bias=sum(err)/len(err)))
assert len(p)==120 and len(h)==7
save('pushup',p)
save('plank',h)
save('comparison',m)
acc={k:sum(r[k] for r in h) for k in ['visible','held','quality','hip','knee','waiting','difference']}
acc.update(weighted_percent=100*acc['held']/acc['visible'],equal_percent=sum(r['percent'] for r in h)/len(h),
           mean_gap=acc['difference']/len(h),total_frames=sum(r['decoded'] for r in audit))
(OUT/'summary.json').write_text(json.dumps(acc,indent=2),encoding='utf8')
print(m,acc)

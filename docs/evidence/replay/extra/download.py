"""Fetch public category files, verify raw byte counts and SHA-256 against v5."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen
import hashlib, io, json, re, time, zipfile

ROOT=Path(__file__).resolve().parent
SOURCE="hasyimabdillah/workoutfitness-video"
BLOCK=4_000_000

def fetch(url):
    body=bytearray()
    total=None
    while total is None or len(body)<total:
        start=len(body)
        end=min(start+BLOCK, total or 300_000_000)-1
        for retry in range(4):
            try:
                req=Request(url,headers={'Range':f'bytes={start}-{end}',
                    'User-Agent':'kaggle-api-v1.7.4.5', 'Accept-Encoding':'identity'})
                with urlopen(req,timeout=90) as r:
                    if r.status==200:
                        return r.read(300_000_001)
                    m=re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)',r.headers.get('Content-Range',''))
                    if not m or r.status!=206:
                        raise ValueError('Missing content range')
                    first,last,size=map(int,m.groups())
                    if first!=start or last<start or last>end or (total and size!=total) or size>300_000_000:
                        raise ValueError('Unexpected byte range')
                    buf=r.read()
                    if len(buf)!=last-start+1:
                        raise ValueError('Incomplete download')
                    total=size
                    body.extend(buf)
                break
            except Exception:
                if retry==3: raise
                time.sleep(1+retry)
    return bytes(body)

def get(row):
    path=ROOT/'video'/row['file']
    def valid(b):
        return len(b)==row['bytes'] and hashlib.sha256(b).hexdigest()==row['sha256']
    if path.is_file():
        if valid(path.read_bytes()):
            return row['id']
        raise ValueError('Local source differs from v5. Check file '+row['file'])
    path.parent.mkdir(parents=True,exist_ok=True)
    for prefix in ['https://api.kaggle.com/v1/','https://www.kaggle.com/api/v1/']:
        try:
            data=fetch(prefix+'datasets/download/'+SOURCE+'/'+quote(row['file'],safe=''))
            if data.startswith(b'PK'):
                with zipfile.ZipFile(io.BytesIO(data)) as z:
                    info,=[i for i in z.infolist() if not i.is_dir()]
                    if info.file_size!=row['bytes']: raise ValueError('Archive changed')
                    data=z.read(info)
            if not valid(data): raise ValueError('Size or hash mismatch')
            tmp=path.with_suffix('.part')
            tmp.write_bytes(data)
            tmp.replace(path)
            return row['id']
        except Exception as exc:
            last_error=exc
    raise RuntimeError('Check Kaggle v5 file '+row['file']) from last_error

if __name__=='__main__':
    rows=json.loads((ROOT/'video-list.json').read_text(encoding='utf8'))
    with ThreadPoolExecutor(4) as pool:
        print('Verified',len(list(pool.map(get,rows))),'files')

"""Read all available Kaggle clips without loading labels or running counting rules."""
import concurrent.futures as cf
import hashlib
import json
import os
import sys
import time
from pathlib import Path

ROOT=Path(__file__).resolve().parent
REPO=Path(os.environ.get('FITMIRROR_REPO',ROOT.parent.parent/'FitMirror-Final')).resolve()
sys.path.insert(0,str(REPO/'Server'))
os.environ['FITMIRROR_MODEL_PATH']=str(REPO/'Server/models/pose_landmarker_lite.task')
os.environ['OMP_NUM_THREADS']='1'
os.environ['OPENBLAS_NUM_THREADS']='1'
os.environ['OPENCV_FFMPEG_THREADS']='1'
OUT=ROOT/'cache'
def one(row):
    from evaluation.predict import read_frames
    import cv2
    cv2.setNumThreads(1)
    path=ROOT/'video'/row['file']
    key=row['id']
    checksum=hashlib.sha256(path.read_bytes()).hexdigest()
    if row.get('sha256'):assert row['sha256']==checksum
    dest=OUT/(key+'.json')
    if dest.exists():
        prev=json.loads(dest.read_text(encoding='utf8'))
        if prev.get('sha256')==checksum:return key
    start=time.perf_counter()
    cap=cv2.VideoCapture(str(path))
    assert cap.isOpened(), key
    fps=cap.get(5)
    expected=int(cap.get(7))
    cap.release()
    frames=list(read_frames({'video_path':path.name,'id':key},path.parent))
    assert len(frames)>0 and abs(len(frames)-expected)<=1,(key,len(frames),expected)
    data={'fps':fps,'key':key,'frames':frames,'sha256':checksum,'reported_n':expected}
    temp=dest.with_suffix('.tmp')
    temp.write_text(json.dumps(data,separators=(',',':'),allow_nan=False),encoding='utf8')
    temp.replace(dest)
    print(key,len(frames),expected,fps,round(time.perf_counter()-start,1),flush=True)
    return key
if __name__=='__main__':
    OUT.mkdir(exist_ok=True)
    rows=json.loads((ROOT/'video-list.json').read_text())
    for row in rows:
        if not (ROOT/'video'/row['file']).exists():
            raise FileNotFoundError('Run extra/download.py first')
    with cf.ProcessPoolExecutor(max_workers=5) as pool:
        finished=list(pool.map(one,rows))
    print('Finished',len(finished))

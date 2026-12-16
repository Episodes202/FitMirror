from pathlib import Path
import cv2, numpy as np, sys, json,math
from concurrent.futures import ThreadPoolExecutor
cv2.setNumThreads(1)
base=Path(__file__).resolve().parent
out=base/'review'
out.mkdir(exist_ok=True)
def read(job):
 row,start,end,dt,w,h=job
 path=base/'video'/row['file']
 c=cv2.VideoCapture(str(path))
 n=int(c.get(7));fps=c.get(5)
 if n<=0 or fps<=0:return None
 duration=n/fps
 if dt==0:
    times=np.linspace(0,(n-1)/fps,5)
 else:
    times=np.arange(start,min(duration,end),dt)
    if (duration<end and times[-1]<(n-1)/fps-dt*.30):times=np.append(times,(n-1)/fps)
 idx={round(t*fps) for t in times}
 frames=[]
 for i in range(n):
    if not c.grab():break
    if i not in idx: continue
    ok,im=c.retrieve()
    if not ok:break
    ih,iw=im.shape[:2]
    r=min(w/iw,h/ih);a,b=round(iw*r),round(ih*r)
    img=np.zeros((h+16,w,3),np.uint8)
    img[:b,:a]=cv2.resize(im,(a,b),interpolation=cv2.INTER_AREA)
    label=row['id']+' '+str(round(i/fps,2))
    cv2.putText(img,label,(3,h+12),0,.39,(180,240,249),1,cv2.LINE_AA)
    frames.append(img)
 c.release()
 return (row['id'],duration,n,fps,frames)
def render(items,file,cols):
 a=[img for row in items for img in row[-1]]
 if not a:return
 while len(a)%cols:a.append(np.zeros_like(a[0]))
 img=np.vstack([np.hstack(a[i:i+cols]) for i in range(0,len(a),cols)])
 cv2.imwrite(str(out/(file+'.jpg')),img,[cv2.IMWRITE_JPEG_QUALITY,90])
if __name__=='__main__':
 a=sorted((r for r in json.loads((base/'video-list.json').read_text()) if (base/'video'/r['file']).exists()),key=lambda r:r['id'])
 key=sys.argv[1]
 if key=='all':
    with ThreadPoolExecutor(5) as pool:data=list(pool.map(read,[(r,0,0,0,146,91) for r in a]))
    data=[r for r in data if r]
    for i in range(0,len(data),12):render(data[i:i+12],'list'+str(i//12),5)
    print(' '.join(f'{k}:{d:.1f}' for k,d,*_ in data))
 else:
    rows=[r for r in a if r['id'] in key.split(',')]
    with ThreadPoolExecutor(5) as pool:data=list(pool.map(read,[(r,float(sys.argv[4]) if len(sys.argv)>4 else 0,float(sys.argv[5]) if len(sys.argv)>5 else 1e4,float(sys.argv[2]),int(sys.argv[6]) if len(sys.argv)>6 else 114,int(sys.argv[7]) if len(sys.argv)>7 else 78) for r in rows]))
    render(data,'detail',int(sys.argv[3]))
    print(' '.join(f'{k}:{d:.2f}' for k,d,*_ in data))

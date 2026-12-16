"""Plot the frame-free result tables. Set FITMIRROR_FONT for another CJK font."""
import csv,os
from pathlib import Path
from matplotlib import font_manager
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
p=Path(__file__).resolve().parent/'results'
out=p/'figures'
out.mkdir(exist_ok=True)
font=os.environ.get('FITMIRROR_FONT','C:/Windows/Fonts/msyh.ttc')
if Path(font).exists():
    font_manager.fontManager.addfont(font)
    plt.rcParams['font.family']=font_manager.FontProperties(fname=font).get_name()
ink='#123739'
green='#08776A'
rust='#BD521B'
plt.rcParams.update({'font.size':11,'text.color':ink,'xtick.color':ink,'ytick.color':ink,
                    'axes.labelcolor':ink,'axes.spines.top':False,'axes.spines.right':False,
                    'axes.spines.left':False,'axes.edgecolor':'#CCD9D8','axes.axisbelow':True,
                    'xtick.major.size':0,'ytick.major.size':0})
def read(name):
    return list(csv.DictReader((p/(name+'.csv')).open(encoding='utf8')))
q=read('pushup')
a=[r for r in q if r['method']=='ours']
b=[r for r in q if r['method']=='fast']
x=np.arange(len(a))
fig,ax=plt.subplots(figsize=(10.4,3.2))
ax.bar(x,[int(r['reference']) for r in a],width=.68,color='#C8DDD9',label='画面复核次数')
ax.scatter(x,[int(r['reps']) for r in a],s=93,edgecolor=green,lw=2,facecolor='white',label='原版计数',zorder=3)
ax.scatter(x,[int(r['reps']) for r in b],s=36,color=rust,lw=1.8,marker='x',label='确认时间缩短至 0.08 秒（探索）',zorder=4)
ax.set(xticks=x,xticklabels=[r['id'] for r in a],yticks=range(3),ylim=(-.2,2.27),xlim=(-.6,len(a)-.4),ylabel='完整起落（次）')
ax.grid(axis='y',color='#D9E3E2',lw=.75)
ax.legend(loc='lower center',bbox_to_anchor=(.5,1.02),ncol=3,frameon=False)
fig.tight_layout(pad=.5)
fig.savefig(out/'pushup.png',dpi=220)
plt.close(fig)
h=read('plank')
fig,ax=plt.subplots(figsize=(10.4,3.65))
x=np.arange(len(h))
left=np.zeros(len(h))
for k,color,label in [('held',green,'累计保持'),('hip','#DD8C4D','髋部偏移超限'),('waiting','#A4BAC7','等待确认'),('quality','#3D445B','画面质量未通过')]:
    val=np.array([100*float(r[k])/float(r['visible']) for r in h])
    ax.barh(x,val,height=.65,left=left,color=color,label=label)
    left+=val
assert np.allclose(left,100)
for i,row in enumerate(h):
    ax.text(102,i,'%.1f%%'%float(row['percent']),ha='left',va='center',color=green,fontweight='bold')
ax.set(yticks=x,yticklabels=[r['id'] for r in h],xticks=np.arange(0,101,20),
       xticklabels=[str(i)+'%' for i in range(0,101,20)],xlim=(0,113),ylim=(6.6,-.6))
ax.legend(loc='lower center',bbox_to_anchor=(.50,1.025),ncol=4,frameon=False)
ax.grid(axis='x',color='#DFEAE8')
fig.tight_layout(pad=.45)
fig.savefig(out/'plank.png',dpi=220)

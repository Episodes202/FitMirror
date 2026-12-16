'use strict';
// Replay only the specified windows. The engine sees no reference counts.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const repo = path.resolve(process.env.FITMIRROR_REPO || path.join(__dirname,'../../FitMirror-Final'));
const { AnalysisEngine, METHOD_VERSION, RULE_VERSION } = require(path.join(repo,'MiniProgram/utils/local-analysis'));
const rows = JSON.parse(fs.readFileSync(0,'utf8'));
const results=[];
for (const {id,exercise,start,end} of rows) {
  const data=JSON.parse(fs.readFileSync(path.join(__dirname,'cache',id+'.json'),'utf8'));
  const set=data.frames.filter(f=>f.timestamp>=1000*start && (end==null || f.timestamp<=1000*end));
  assert(set.length>1);
  const initial=set[0].timestamp, duration=(set.at(-1).timestamp-initial)/1000;
  for (const method of exercise==='plank'?['ours']:['B0','B1','ours','fast','low','both']) {
    const e=new AnalysisEngine({exercise,method:['fast','low','both'].includes(method)?'ours':method,view:'side'});
    // Post-hoc sensitivity runs, without changing the published engine or the main scores.
    if (['fast','both'].includes(method)) e.parameters.confirmation_seconds=0.08;
    if (['low','both'].includes(method)) e.parameters.ready_angle=147;
    let last=0, total={held:0,quality:0,hip:0,knee:0,waiting:0}, angles=[],ready=0;
    let phases={}, reasons={};
    for(const [i,f] of set.entries()){
      assert.equal(f.synthetic,false);
      const frame={...f,frame_id:i,timestamp:f.timestamp-initial};
      const t=frame.timestamp/1000, dt=t-last;
      if(i) assert(dt>0 && dt<0.65);
      const before=e.hold_seconds;
      const x=e.processFrame(frame);
      last=t;
      phases[x.phase]=(phases[x.phase]||0)+1;
      if(!x.quality.valid) {
        const reason=x.quality.reason||'unknown';
        reasons[reason]=(reasons[reason]||0)+1;
      }
      if(x.quality.valid&&x.features){
        angles.push(x.features.angle);
        if(x.features.angle>=150)ready++;
      }
      if(exercise==='plank'){
        const bin=e.hold_seconds>before?'held':!x.quality.valid?'quality':
          Math.abs(x.features.hip_offset)>0.065?'hip':x.features.knee_angle<150?'knee':'waiting';
        total[bin]+=dt;
      }
    }
    const r=e.finish(), s=r.summary;
    assert.equal(s.frames,set.length);
    if(exercise==='plank'){
      assert(Math.abs(total.held-s.hold_seconds)<0.00051);
      assert(Math.abs(Object.values(total).reduce((a,b)=>a+b,0)-duration)<1e-6);
    }
    results.push({id,method,exercise,duration,first_ms:initial,last_ms:set.at(-1).timestamp,
      frames:s.frames,valid:s.valid_frames,reps:s.reps,partial:s.partial_reps,seconds:s.hold_seconds,
      ready,angles:angles.length?[Math.min(...angles),Math.max(...angles)]:[],phases,reasons,total,
      cycles:r.cycles.map(c=>[c.start_time,c.end_time,c.complete,c.reason]),
      version:METHOD_VERSION,rules:RULE_VERSION});
  }
}
process.stdout.write(JSON.stringify(results));

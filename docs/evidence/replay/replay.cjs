'use strict';
// The engine receives no judge labels, counts, filenames or participant identifiers.
const fs = require('node:fs');
const path = require('node:path');
const root = process.env.FITMIRROR_REPO || path.resolve(__dirname,'../FitMirror-Final');
const { AnalysisEngine, METHOD_VERSION, RULE_VERSION } = require(path.join(root,'MiniProgram/utils/local-analysis'));
const jobs = JSON.parse(fs.readFileSync(0,'utf8'));
const results = [];
for(const {key,view} of jobs) {
  const {frames,fps}=JSON.parse(fs.readFileSync(path.join(__dirname,'derived',key+'.json'),'utf8'));
  for(const method of ['B0','B1','ours','short','lower','both']){
    // Separate post-hoc sensitivity analysis, never used for the frozen scores.
    const exploratory = ['short','lower','both'].includes(method);
    const engine = new AnalysisEngine({exercise:'squat',view,method:exploratory?'ours':method});
    if (method==='short'||method==='both')engine.parameters.confirmation_seconds=0.08;
    if (method==='lower'||method==='both')engine.parameters.ready_angle=158;
    let invalid={},trace=[];
    for(const frame of frames){
      if(frame.synthetic !== false)throw new Error('Non-video input');
      const x=engine.processFrame(frame);
      if(!x.quality.valid) {
        const code=x.quality.reason||'unspecified';
        invalid[code]=(invalid[code]||0)+1;
      }
      if(method==='ours') trace.push([x.quality.valid,x.features?.angle??null,x.phase,x.reps,x.partial_reps]);
    }
    const report = engine.finish();
    const cycles=report.cycles.map(c=>({start:c.start_time,end:c.end_time,complete:c.complete,reason:c.reason,labels:c.labels,min:c.minimum_angle}));
    results.push({key,view,method,js_version:METHOD_VERSION,rules:RULE_VERSION,fps,summary:report.summary,cycles,invalid,trace});
  }
}
process.stdout.write(JSON.stringify(results));

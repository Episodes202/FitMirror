# FitMirror integration contract

> Legacy Python/Web contract. The current mini program uses in-process local routes for training; it does not send these training requests over HTTP. Optional multi-user cloud APIs live under `/api/cloud`; see [local/cloud architecture](LOCAL_CLOUD.md) and [server documentation](../Server/README.md). The cloud-only application intentionally does not expose the legacy single-user routes below.

Python FastAPI backend: http://127.0.0.1:8000, JSON UTF-8. API returns plain JSON objects; failures `{detail: ...}`. IDs are opaque strings. Frame `timestamp` is strictly increasing milliseconds (epoch or video-relative); responses preserve it. Evidence, cycle and state-log times are seconds since the first frame. Record `created_at`/`finished_at` use epoch milliseconds. Exercise values: `squat`, `pushup`, `plank`; view values `side`, `front` (front only squat). All conclusions computed on server. No remote paid service required.

This is a single-user anonymous local instance. Optional `FITMIRROR_API_TOKEN` requires `Authorization: Bearer ...` except health. Browser origins must be explicitly allowed; native WeChat requests without Origin are supported. Exact schema and constraints are available in `/docs` and `Server/fitmirror/schemas.py`.

## HTTP
- GET `/api/health` -> `{status,version,pose_available,model_status}`
- GET `/api/config` -> `{exercises:[{id,name,views,description,targets}],method_version,...}`
- GET/PATCH `/api/profile` -> `{id,nickname,consent,retain_video,created_at}` local anonymous profile
- GET `/api/dashboard` -> `{total_sessions,total_reps,total_hold_seconds,recent_sessions,weekly:[...]}`
- POST `/api/sessions` body `{exercise,view,target_reps:5,target_seconds:30,source:"camera"|"demo"|"video",calibration_id:null,baseline_session_id:null,purpose:"training"|"calibration",calibration_stage:null|"standing"|"motion"|"hold"}` -> session `{id,exercise,view,status,...}`. Real media requires prior profile consent. Standing calibration uses squat/side.
- GET `/api/sessions?exercise=&limit=50` -> `{items:[session]}`
- GET `/api/sessions/{id}` -> full session with `summary`, `feedback`, `cycles`, `state_log`, `metrics`, `comparison`, `method_version`, `calibration_version`
- POST `/api/sessions/{id}/frames` body `{frame_id,timestamp,width,height,landmarks?:[{x,y,z,visibility}],image_base64?:string,image_format?:"jpeg"|"png"|"rgba"}` -> FrameResult. Provide exactly one image or landmarks. Server computes real landmarks from pixels; client landmarks are accepted only in synthetic demo sessions. RGBA requires exact width × height × 4 bytes before Base64.
- POST `/api/sessions/{id}/telemetry` body `{frame_id,capture_to_display_ms,transport_ms?,dropped_frames?}` -> `{recorded,display_samples}`. Only processed frame IDs, once per frame; client same-clock capture to completed display measurement.
- POST `/api/sessions/{id}/finish` -> full session report
- DELETE `/api/sessions/{id}` -> `{deleted:true}`
- GET `/api/sessions/{id}/export` -> downloadable JSON
- POST `/api/sessions/{id}/video` multipart file -> full session report (local media upload)
- POST `/api/sessions/{id}/demo` body `{scenario,speed:1}` -> full session report from deterministic fixtures. Scenarios: `standard`, `errors`, `interruption`, `half`, `mixed`, `bottom_jitter`, `pause`, `calibration_standing`, `calibration_cycles`, `calibration_hold`, `plank_high`, `plank_sag`. Explicitly synthetic in UI/data.
- GET `/api/demo/{exercise}?scenario=&view=side` -> `{frames:[{frame_id,timestamp,width,height,landmarks}],synthetic:true}` for animated playback through normal frame API.
- GET `/api/calibrations?exercise=&view=` -> `{items:[...]}`
- POST `/api/calibrations` body `{exercise,view,session_ids:[...],standing_seconds:3,hold_seconds:10}` -> `{id,status:"valid"|"fallback",parameters,bounds,reason,version}`. Validate calibration sessions on server, user-entered durations never sufficient evidence.
- POST `/api/calibrations/{id}/activate` -> calibration. Reset through `PATCH /api/settings {"active_calibration_id":null}`.
- DELETE `/api/calibrations/{id}` -> `{deleted:true}`
- GET `/api/knowledge?exercise=&view=` -> `{items:[{label,title,exercise,view,phase,body_part,evidence,advice,retest_metric,review_status}]}`
- GET `/api/settings` and PATCH `/api/settings` -> user settings `{voice_enabled,mirror,reminder_seconds,target_reps,target_seconds,active_calibration_id}` (algorithm normative bounds not user editable)
- DELETE `/api/data` -> delete user's records and calibrations, raw uploads and profile consent reset

## WebSocket
`/ws/sessions/{id}` accepts `{type:"frame", ...frameBody}` -> `{type:"result",...FrameResult}`; `{type:"finish"}` -> `{type:"summary",...report}`; `{type:"ping"}` -> `{type:"pong"}`. One inflight frame client-side; no unbounded buffer. HTTP alternative works offline local network.

## FrameResult
`{session_id,frame_id,timestamp,exercise,view,quality:{valid,score,reason},status:"evaluating"|"unassessable"|"ready",phase,phase_name,reps,partial_reps,hold_seconds,landmarks,features,feedback:[],active_labels:[],method_version,calibration_version,processing_ms,cycle?:object}`. Live feedback remains visible while a confirmed condition persists; report feedback is deduplicated per relevant event/cycle.
Feedback `{label,title,exercise,phase,body_part,evidence:{metric,value,threshold,unit,time},advice,retest_metric,severity,review_status}`. `summary` includes `{reps,partial_reps,hold_seconds,target_reps,target_seconds,target_achieved,coverage,duration_seconds,frames,valid_frames,average_latency_ms,p95_latency_ms,fps,posture_labels,task_completion,...}`. `comparison` is null or `{baseline_session_id,comparable,reason,metrics:[{key,name,before,after,delta,improved,unit}]}`.

## Analysis module contract (internal Python)
`fitmirror.analysis.engine.AnalysisEngine(exercise='squat',view='side',target_seconds=30,parameters=None,method='ours')`
`.process_frame(frame:dict)->dict` containing FrameResult analysis fields; `.finish()->dict` with summary, feedback, cycles,state_log,metrics. Stateful per session. `.calibration_data()` if useful. Coordinates MediaPipe 33 normalized landmarks; width/height used for aspect correction. `.process_frame` timestamps ms, ascending.
`fitmirror.analysis.fixtures.generate_demo(exercise,view='side',scenario='standard',speed=1.0)->list[dict]`
`fitmirror.analysis.calibration.calibrate(exercise,view,sessions:list[dict])->dict`
`fitmirror.analysis.knowledge.KNOWLEDGE` list.
`fitmirror.pose.PoseEstimator` backend-owned, `.estimate(image_bgr,timestamp_ms)->list`.

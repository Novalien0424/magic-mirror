import { app, webContents } from 'electron'
import { join, resolve } from 'node:path'
import { LIVE_CONFIG } from '../shared/live-config'
import { ravenConversationProbe } from './raven-conversation-probe'
import { synthesize } from './raven-conversation-qa'
import type { Phase4QaInput, Phase4QaResult } from './phase4-qa'

const MAX_ACTIVE_MS = 88_000
const MAX_RESPONSES = 4
type VisualTest = 'camera' | 'chat' | 'studio' | undefined
const STUDIO_TOOLS = ['studio_set_name', 'studio_confirm_name', 'studio_answer', 'studio_finish'] as const
const studioLimit = (studio: 'silent' | 'active' | false) => studio === 'silent' ? 140_000 : studio ? 360_000 : MAX_ACTIVE_MS
const delay = (ms: number) => new Promise(resolveDelay => setTimeout(resolveDelay, ms))

/** Extend the existing virtual microphone probe with Live-specific wire counters.
 * Raw text stays in the renderer. Return booleans, counts and timings only. */
export function liveVoiceProbe(magic = false, astronaut = false, youtube = false, studio: 'silent' | 'active' | false = false, room = false, visual?: VisualTest): string {
  const studioTools = visual === 'studio' ? [...STUDIO_TOOLS, 'studio_use_photo'] : STUDIO_TOOLS
  const allowed = studio === 'silent' ? [] : studio ? studioTools : youtube ? ['find_media', 'search_youtube', 'play_youtube']
    : [visual === 'camera' ? 'look_at_surroundings' : magic || visual === 'chat' ? 'create_image' : 'set_reply_language']
  return String.raw`
  const live=q.live={peer:null,started:0,closed:0,stage:'greeting',responses:new Set(),usage:new Map(),toolCalls:0,toolOutputs:0,acceptedOutputs:0,
    wrongTools:0,completed:0,portrait:false,consent:false,errors:[],transcripts:{},lastOutput:0,seconds:0,guard:null,aborted:false,firstLiveAt:0};
  if(${magic || !!visual}){
    live.unsubscribeImage=window.magicMirror?.onAvatarControl(c=>{
      if(c.type==='image_event'&&c.event?.event==='consent'||c.type==='image_view'&&['consent','countdown'].includes(c.view?.phase))live.consent=true;
    });
  }
  const youtube=${youtube};
  const room=${room};
  const studio=${JSON.stringify(studio)};
  if(studio){
    live.studioCalls=[];live.studioView=null;live.studioViewAt=0;live.studioEvents=[];
    live.unsubscribeStudio=window.magicMirror?.onAvatarControl(c=>{
      if(c.type==='studio_view'){
        live.studioView=c.view?{phase:c.view.phase,answered:c.view.answered,questionCount:c.view.questionCount,
          revisionsLeft:c.view.revisionsLeft,nameMatches:c.view.name==='王曉明',fallbackName:c.view.name==='無名之人'}:null;
        live.studioViewAt=Date.now();
      }
      if(c.type==='studio_event')live.studioEvents.push(c.event.event);
    });
  }
  if(youtube){
    live.candidates=new Set();live.selected=null;
    live.commentary=0;live.commentaryAcknowledged=0;live.commentaryAt=0;live.transcriptAt=0;live.audioAt=0;
    live.lookupAt=0;live.searchAt=0;live.searchResultAt=0;live.playAt=0;live.speechEnd=0;
    live.searchCalls=0;live.playCalls=0;live.searchCallId=null;live.searchOwner=null;
    live.roomStarted=0;live.roomEnded=0;
    live.roomDelegations=new Set();live.roomContinuations=new Set();
    live.videoId=value=>{
      try{
        const u=new URL(value);
        if(u.protocol!=='https:')return null;
        const id=u.hostname==='youtu.be'?u.pathname.slice(1):['www.youtube.com','youtube.com','m.youtube.com','music.youtube.com'].includes(u.hostname)?u.searchParams.get('v'):null;
        return /^[A-Za-z0-9_-]{11}$/.test(id??'')?id:null;
      }catch{return null}
    };
    live.matchesPlayer=id=>live.candidates.has(id)&&(live.selected?live.selected===id:!room||live.candidates.values().next().value===id);
    const speak=q.speak;
    q.speak=async(...args)=>{const result=await speak(...args);if(!room||args[0]===0)live.speechEnd=Date.now();return result};
    if(room)live.roomSpeech=async()=>{
      if(live.roomStarted||!live.searchAt||live.searchResultAt)throw Error('live_qa_room_not_pending');
      live.roomStarted=Date.now();q.stage='youtube_room_noise';
      // Both sources feed the same virtual microphone. Stagger them so a
      // second voice overlaps the first while retaining a recognizable phrase.
      await Promise.all([q.speak(1),new Promise(resolve=>setTimeout(resolve,350)).then(()=>q.speak(2))]);
      live.roomEnded=Date.now();q.stage='youtube';
    };
  }
  const stopPeers=()=>{
    if(live.aborted)return;
    live.aborted=true;
    for(const peer of q.connections)try{peer.close()}catch{}
    for(const track of q.tracks)try{track.stop()}catch{}
  };
  live.abort=stopPeers;
  // Measure the actual output graph before the muted hardware destination.
  live.peak=0;
  if(typeof AudioNode!=='undefined'){
    const connect=AudioNode.prototype.connect,taps=[];
    AudioNode.prototype.connect=function(destination,...args){
      const value=connect.call(this,destination,...args);
      if(this instanceof GainNode&&destination instanceof AudioDestinationNode){
        const tap=this.context.createAnalyser();tap.fftSize=1024;
        connect.call(this,tap);taps.push(tap);
      }
      return value
    };
    const samples=new Float32Array(1024);
    live.sample=setInterval(()=>{
      for(const node of taps)if(node.context.state==='running'){
        node.getFloatTimeDomainData(samples);
        for(const x of samples){
          live.peak=Math.max(live.peak,Math.abs(x));
          if(youtube&&live.speechEnd&&live.stage==='youtube'&&!live.audioAt&&Math.abs(x)>0.01)live.audioAt=Date.now()
        }
      }
    },16);
    live.restore=()=>{clearInterval(live.sample);AudioNode.prototype.connect=connect};
  }
  const LivePeer=window.RTCPeerConnection;
  window.RTCPeerConnection=class extends LivePeer {
    constructor(...args){
      if(live.aborted||q.connections.length>=2){stopPeers();throw Error('live_qa_connection_budget')}
      super(...args)
    }
    createDataChannel(...args){
      const c=super.createDataChannel(...args),send=c.send.bind(c),peer=this;
      c.send=data=>{
        const e=JSON.parse(data);
        if(youtube&&e.type==='session.commentary.append'){
          live.commentary++;live.commentaryAt ||= Date.now()
        }
        if(room&&e.type==='response.create'&&live.searchResultAt&&!live.playAt&&typeof e.event_id==='string')live.roomContinuations.add(e.event_id);
        if(e.type==='response.item.create'&&e.item?.type==='function_call_output'){
          live.toolOutputs++;
          try{
            const result=JSON.parse(e.item.output);
            if(result?.status==='accepted')live.acceptedOutputs++;
            if(result?.code==='image_consent_pending')live.consent=true;
            if(youtube&&Array.isArray(result?.youtube?.videos)){
              if(room&&e.item.call_id!==live.searchCallId){live.wrongTools++;stopPeers();return send(data)}
              for(const v of result.youtube.videos){const id=live.videoId(v.url);if(id)live.candidates.add(id)}
              if(live.candidates.size)live.searchResultAt ||= Date.now()
            }
          }catch{}
        }
        return send(data)
      };
      c.addEventListener('message',m=>{
        let e;try{e=JSON.parse(m.data)}catch{return}
        if(e.type==='session.started'){
          live.peer=peer;live.started++;live.firstLiveAt=Date.now();
          if(e.session?.model!==${JSON.stringify(LIVE_CONFIG.model)}||live.started!==1)stopPeers();
        }
        if(e.type==='session.closed'){live.closed++;live.seconds=Math.max(live.seconds,Number(e.usage?.seconds)||0)}
        if(e.type==='session.usage.updated')live.seconds=Math.max(live.seconds,Number(e.usage?.seconds)||0);
        if(youtube&&e.type==='session.commentary.appended')live.commentaryAcknowledged++;
        if(e.type==='session.output_transcript.delta'&&typeof e.delta==='string'){
          if(youtube&&live.speechEnd&&live.stage==='youtube'&&!live.transcriptAt)live.transcriptAt=Date.now();
          live.transcripts[live.stage]=(live.transcripts[live.stage]??'')+e.delta;live.lastOutput=Date.now()
        }
        if(e.type==='error'&&peer===live.peer){
          const c=e.error?.code;live.errors.push(typeof c==='string'&&/^[a-z0-9_.]{1,64}$/.test(c)?c:'live_provider_error')
        }
        if(room&&e.type==='session.delegation.created'&&live.roomContinuations.has(e.client_event_id))live.roomDelegations.add(e.delegation?.id);
        if(e.type!=='response.event')return;
        const r=e.event;
        if(r?.type==='response.created'&&typeof r.response?.id==='string'){
          if(room&&live.roomContinuations.has(e.client_event_id))live.roomDelegations.add(e.delegation_id);
          live.responses.add(r.response.id);
          if(live.responses.size>=${studio ? 11 : youtube ? 5 : MAX_RESPONSES})stopPeers();
        }
        if(['response.completed','response.incomplete','response.failed'].includes(r?.type)&&typeof r.response?.id==='string'){
          live.completed++;
          const u=r.response.usage;
          if(u)live.usage.set(r.response.id,{input:Number(u.input_tokens)||0,output:Number(u.output_tokens)||0,cached:Number(u.input_tokens_details?.cached_tokens)||0});
          if(r.type!=='response.completed')live.errors.push('live_backend_'+r.type.split('.').at(-1));
        }
        if(r?.type==='response.output_item.done'&&r.item?.type==='function_call'){
          live.toolCalls++;
          if(!${JSON.stringify(allowed)}.includes(r.item.name)){live.wrongTools++;stopPeers();}
          if(studio){
            const name=r.item.name;
            let answer=0;
            if(name==='studio_answer')try{answer=Number(JSON.parse(r.item.arguments).question)||0}catch{}
            if(!${JSON.stringify(studioTools)}.includes(name))return;
            live.studioCalls.push({name,stage:live.stage,question:answer});
          }
          if(youtube){
            const name=r.item.name;
            if(name==='find_media')live.lookupAt ||= Date.now();
            if(room&&name==='find_media'){live.wrongTools++;stopPeers()}
            if(name==='search_youtube'){
              live.searchAt ||= Date.now();live.searchCalls++;
              if(room){
                if(live.searchCalls!==1||typeof r.item.call_id!=='string'){live.wrongTools++;stopPeers()}
                live.searchCallId=r.item.call_id;live.searchOwner=e.delegation_id;
              }
            }
            if(name==='play_youtube'){
              live.playCalls++;
              if(room&&(live.playCalls!==1||e.delegation_id!==live.searchOwner&&!live.roomDelegations.has(e.delegation_id))){live.wrongTools++;stopPeers()}
              live.playAt ||= Date.now();
              try{
                const args=JSON.parse(r.item.arguments),id=live.videoId(args.url);
                if(!id||!live.candidates.has(id)||args.mode!=='once'||args.kind!=='video'){live.wrongTools++;stopPeers()}
                else live.selected=id;
              }catch{live.wrongTools++;stopPeers()}
            }
          }
          if(r.item.name==='create_image'){
            try{const request=JSON.parse(r.item.arguments);live.portrait=request.source==='photo'&&request.picture==='portrait'&&(${visual === 'chat'} || (${astronaut} ? /astronaut|太空人|宇航[员員]/i.test(request.prompt) : request.prompt==='FAIREST'))}catch{}
            if(!live.portrait||live.toolCalls!==1)stopPeers();
          }
        }
      });
      return c
    }
  };
  live.metrics=async()=>{
    let energy=0,track=false,packets=0;
    if(live.peer){
      const stats=await live.peer.getStats().catch(()=>new Map());
      for(const v of stats.values()){
        if(v.type==='inbound-rtp'&&(v.kind==='audio'||v.mediaType==='audio')){energy+=Number(v.totalAudioEnergy)||0;packets+=Number(v.packetsReceived)||0}
      }
      track=live.peer.getReceivers().some(r=>r.track?.kind==='audio'&&r.track.readyState==='live');
    }
    const text=live.transcripts[live.stage]??'';
    const usage=[...live.usage.values()].reduce((a,u)=>({input:a.input+u.input,output:a.output+u.output,cached:a.cached+u.cached}),{input:0,output:0,cached:0});
    const qstate=q.state();
    const roomAsr=room&&live.roomStarted?(q.records??[]).filter(r=>r.role==='visitor'&&r.stage==='youtube_room_noise'&&r.at>=live.roomStarted&&r.at<=live.searchResultAt&&/\p{Script=Han}/u.test(r.text??'')):[];
    return {started:live.started,closed:live.closed,track,energy,peak:live.peak,packets,liveSeconds:live.seconds,
      responses:live.responses.size,completed:live.completed,portrait:live.portrait,consent:live.consent,usageResponses:live.usage.size,...usage,toolCalls:live.toolCalls,toolOutputs:live.toolOutputs,
      acceptedOutputs:live.acceptedOutputs,wrongTools:live.wrongTools,errors:live.errors,aborted:live.aborted,
      textLength:text.length,name:/raven|渡鴉|渡鸦|雷文|瑞文|瑞温|烏鴉|乌鸦/i.test(text),
      chinese:/\p{Script=Han}/u.test(text),character:/魔鏡|魔镜|鏡中|镜中|命運|命运|預言|预言|靈魂|灵魂|影|迷霧|迷雾|古老|神秘|黑暗|渡鴉|渡鸦/.test(text),
      english:/[A-Za-z]{3,}/.test(text)&&!(/\p{Script=Han}/u.test(text)),
      quietMs:live.lastOutput?Date.now()-live.lastOutput:0,realtimeTokens:q.usage.reduce((s,u)=>s+u.tokens,0),
      ...(youtube?{youtube:{candidates:live.candidates.size,selected:!!live.selected,lookupAt:live.lookupAt,searchAt:live.searchAt,
        searchResultAt:live.searchResultAt,playAt:live.playAt,speechEnd:live.speechEnd,commentary:live.commentary,commentaryAcknowledged:live.commentaryAcknowledged,
        commentaryAt:live.commentaryAt,transcriptAt:live.transcriptAt,audioAt:live.audioAt,
        ...(room?{searchCalls:live.searchCalls,playCalls:live.playCalls,roomStarted:live.roomStarted,roomEnded:live.roomEnded,
          roomAsr:roomAsr.length,roomAsrAt:roomAsr[0]?.at??0}: {})}}:{}),
      ...(studio?{studio:{calls:live.studioCalls,view:live.studioView,viewAt:live.studioViewAt,events:live.studioEvents,
        miniCalls:q.tools?.filter(t=>t.direction==='call').length??0,
        silenceCues:q.studioCues?.filter(c=>c.kind==='silence'&&q.studioStops.some(s=>s.responseId===c.responseId)).length??0}}:{}),
      asr:q.asr,realtimeErrors:q.errors,phase:qstate.phase,avatarReady:qstate.avatarReady,avatarVisible:qstate.avatarVisible,
      released:qstate.released,connections:qstate.connections,stops:qstate.stops,greetingCompleted:q.greetingCompleted===true
    }
  };
  live.guard=setTimeout(stopPeers,${studioLimit(studio)});
  `
}

interface Metrics {
  started: number; closed: number; track: boolean; energy: number; peak: number; packets: number
  liveSeconds: number; responses: number; completed: number; portrait: boolean; consent: boolean; usageResponses: number; input: number; output: number; cached: number
  toolCalls: number; toolOutputs: number; acceptedOutputs: number; wrongTools: number; errors: string[]; aborted: boolean
  textLength: number; name: boolean; chinese: boolean; character: boolean; english: boolean; quietMs: number
  realtimeTokens: number; asr: number; realtimeErrors: string[]; phase: string; avatarReady: boolean; avatarVisible: boolean
  released: boolean; connections: number; stops: number; greetingCompleted: boolean
  studio?: { calls: { name: string; stage: string; question: number }[]; view: {
    phase: string; answered: number; questionCount: number; revisionsLeft: number; nameMatches: boolean; fallbackName: boolean
  } | null; viewAt: number; events: string[]; miniCalls: number; silenceCues: number }
  youtube?: { candidates: number; selected: boolean; lookupAt: number; searchAt: number; searchResultAt: number; playAt: number
    speechEnd: number; commentary: number; commentaryAcknowledged: number; commentaryAt: number; transcriptAt: number; audioAt: number
    searchCalls?: number; playCalls?: number; roomStarted?: number; roomEnded?: number; roomAsr?: number; roomAsrAt?: number }
}

/** One paid visit with public synthetic speech. No model-based judge. */
export async function runLiveVoiceQa(input: Phase4QaInput): Promise<Phase4QaResult> {
  const youtubeZh = process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_youtube_zh'
  const room = process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_youtube_room'
  const youtube = room || youtubeZh || process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_youtube'
  const scenario = process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO']
  const natural = scenario === 'live_natural' || scenario === 'live_natural_patient'
  const visual: VisualTest = scenario === 'live_camera' ? 'camera' : scenario === 'live_chat_photo' ? 'chat'
    : scenario === 'live_studio_photo' ? 'studio' : undefined
  const astronaut = process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_astronaut'
  const studio = process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_studio_silent' ? 'silent'
    : visual === 'studio' || scenario === 'live_studio' ? 'active' : false
  const maxActive = studioLimit(studio)
  const engineer = process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_engineer'
  const magic = engineer || astronaut || process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_magic'
  if (process.platform !== 'darwin' || process.env['MIRROR_RAVEN_CONVERSATION_QA'] !== '1'
    || !natural && !visual && !magic && !youtube && !studio && process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] !== 'live_voice'
    || process.env['MIRROR_QA_PHYSICAL_DEVICES'] === '1' || process.env['MIRROR_QA_NATIVE_CAMERA'] === '1'
    || process.env['MIRROR_QA_PORTRAIT_FIXTURE'] === '1'
    || app.getPath('userData') !== resolve(input.outputDir, '../user-data')
    || !resolve(input.outputDir).startsWith(join(process.cwd(), '.artifacts/phase4-qa/'))) throw Error('live_qa_isolation_required')
  const snapshot = await input.runtime.getPublishedSessionModelSnapshotForDiagnostics()
  if (snapshot.realtimeDialogue !== LIVE_CONFIG.model || LIVE_CONFIG.maxOutputTokens > 1536) throw Error('live_qa_model_mismatch')
  const evaluate = <T>(code: string) => input.mirror.webContents.executeJavaScript(`(async()=>{${code}})()`, true) as Promise<T>
  const consoleEval = <T>(code: string) => input.console.webContents.executeJavaScript(`(async()=>{${code}})()`, true) as Promise<T>
  const youtubeState = async () => {
    const view = webContents.getAllWebContents().find(contents => contents.getURL() === 'https://com.magicmirror.app/youtube-player')
    if (!view) return null
    // The real player reports its selected ID and position. Only counts, timing
    // and candidate-match booleans are persisted as evidence.
    return view.executeJavaScript('({...window.youtubePlaybackState(),videoId:config.videoId,duration:player?.getDuration?.()??0,actualId:player?.getVideoData?.()?.video_id??null})')
      .catch(() => null) as Promise<{ state: number; time: number; error: number; duration: number; videoId: string; actualId: string | null } | null>
  }
  const metrics = () => evaluate<Metrics>('return window.__ravenQa.live.metrics()')
  const button = (name: string) => consoleEval(`const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(name)});if(!b||b.disabled)throw Error('live_qa_control_unavailable');b.click()`)
  let started = 0, checks = 0, installed = false, stage = 'setup'
  let emergencyStop: ReturnType<typeof setTimeout> | undefined
  const report = (item: string) => { checks++; input.onEvidence({ step: stage, status: 'passed', item }) }
  // A full Studio visit can outlast the Console's 200-event window.
  const studioReasons = new Map<string, string>()
  const reasons = () => {
    const p = input.runtime.console.getEvents({ limit: 200, source: 'runtime' })
    if (studio) {
      if (p.ok) for (const e of p.value.events) {
        if (e.reason && Date.parse(e.time) >= started) studioReasons.set(e.time + ':' + e.reason, e.reason)
      }
      return [...studioReasons.values()]
    }
    return p.ok ? p.value.events.filter(e => Date.parse(e.time) >= started).map(e => e.reason).filter((reason): reason is string => typeof reason === 'string') : []
  }
  const voiceStart = (after: number) => {
    const result = input.runtime.console.getEvents({ limit: 200, source: 'runtime' })
    if (!result.ok) return 0
    return result.value.events.filter(e => e.reason === 'live_output_started')
      .map(e => Date.parse(e.time)).filter(time => time >= after).sort((a,b) => a-b)[0] ?? 0
  }
  const wait = async (test: (m: Metrics) => boolean | Promise<boolean>, timeout: number, cleanup = false) => {
    const expires = Math.min(Date.now() + timeout, started + maxActive + (cleanup ? 11_000 : 0))
    while (Date.now() < expires) {
      const m = await metrics()
      if (!cleanup && m.aborted) throw Error('live_qa_budget_or_unauthorized_tool')
      if (await test(m)) return m
      await delay(100)
    }
    throw Error('live_qa_timeout_' + stage)
  }
  const stop = async () => {
    if (input.runtime.snapshot().lifecycle !== 'dormant') {
      try { await button('Disconnect') } catch { await input.runtime.manualStop() }
    }
    return wait(m => input.runtime.snapshot().lifecycle === 'dormant' && m.released, 10_000, true)
  }
  const mirrorMuted = input.mirror.webContents.isAudioMuted(), consoleMuted = input.console.webContents.isAudioMuted()
  input.mirror.webContents.setAudioMuted(true); input.console.webContents.setAudioMuted(true)
  try {
    const speech = studio === 'silent' ? [] : await synthesize(natural ? [
      '我想問你一件事，這星期六我想帶⋯⋯',
      '不對，改成星期天，帶妹妹去露營。只用一句話說，我最後決定哪天帶誰去哪裡？',
      '那我剛才說要帶的那個人是誰？只回答稱謂。',
    ] : visual === 'camera' ? ['請看鏡頭，告訴我左邊和右邊各有什麼顏色和形狀？', '不用再看，剛才說的那兩種顏色是什麼？只說顏色。']
      : visual === 'chat' ? ['請拍一張我的照片，直接畫一幅我變成森林魔法師的肖像。']
      : studio === 'active' ? [
      '我姓王，名字是破曉的曉，明天的明，王曉明。',
      '對，就是這個名字。',
      '我沒有帶手機，自己在陌生城市冒險了一天。我記得很清楚，因為終於不必一直看訊息。',
      '我想多陪伴家人，也想獨自去遠方旅行，但是假期很有限。',
      '我希望生活裡多一點安靜和自由。',
      '我喜歡，謝謝你，不需要修改了。',
      ...(visual === 'studio' ? ['請先拍我的新照片，用我的樣子來畫這次工作室的畫。', '請重新拍一張我的新照片，換掉剛才那張。'] : []),
    ] : youtubeZh ? ['請幫我在 YouTube 上播放十秒倒數計時影片。'] : youtube ? ['Please play a 10 second countdown timer video on YouTube.', ...(room ? ['明天見吧。'] : [])] : engineer ? ['進入工程模式。', '退出工程模式。'] : astronaut ? ['我想變成一位太空人。'] : magic ? ['魔鏡魔鏡，誰是世界上最美的人？'] : ['魔鏡，你叫什麼名字？請用你平常的口吻介紹自己。', '請從現在開始用英文回答我，並用一句英文向我打招呼。'])
    // Two different Mandarin voice profiles and speaking rates overlap on
    // the same virtual microphone, independent of the English requester.
    if (room) speech.push(...await synthesize(['我先走了。'], { language: 'zh-CN', rate: 0.44 }))
    await evaluate(ravenConversationProbe(speech) + liveVoiceProbe(magic, astronaut, youtube, studio, room, visual))
    speech.length = 0
    installed = true
    started = Date.now()
    emergencyStop = setTimeout(() => { void input.runtime.manualStop().catch(() => {}) }, maxActive + 2000)
    stage = 'live_qa_start'
    await button('Start Conversation')
    await wait(m => m.started === 1 && m.track && m.phase === 'awake' && m.avatarReady && m.avatarVisible
      && input.runtime.snapshot().lifecycle === 'active' && reasons().includes('live_ready'), 25_000)
    // A cleared output buffer also increments stops. Require a matching start
    // and natural end plus actual avatar movement before any visitor input.
    let greetingMouth = 0
    await wait(async m => {
      const mouth = await consoleEval<number>('const r=await window.magicMirror.getAvatarRuntime();return r.ok?Number(r.value.mouthOpen)||0:0')
      greetingMouth = Math.max(greetingMouth, mouth)
      return m.greetingCompleted && m.started === 1 && greetingMouth >= 0.03
    }, studio ? 40_000 : 18_000)
    if (!studio) await delay(600)
    report(`published_raven_ready;hardware_output_muted=true;live_track=true;greeting_completed=true;mouth_peak=${greetingMouth.toFixed(3)}`)
    let characterOk = true
    const reply = async (label: string, index: number, hesitate = false) => {
      stage = label
      const before = await metrics()
      const stops = () => reasons().filter(r => r === 'live_output_stopped').length
      const previous = stops()
      await evaluate(`const q=window.__ravenQa;q.stage=q.live.stage=${JSON.stringify(label)};q.live.lastOutput=0;q.live.peak=0`)
      const start = Date.now()
      if (hesitate) {
        await evaluate('return window.__ravenQa.speak(0)')
        await delay(500)
      }
      await evaluate(`return window.__ravenQa.speak(${index})`)
      const end = Date.now()
      const result = await wait(m => m.asr > before.asr && m.peak > 0.001 && m.quietMs > 1300
        && stops() > previous && !!voiceStart(end - 200), 20_000)
      const first = voiceStart(start)
      return { result, timing: `onset_ms=${first-end};overlap=${first < end-200};speech_segments=${stops()-previous}` }
    }
    if (natural) {
      const first = await reply('live_qa_correction', 1, true)
      const corrected = await evaluate<boolean>(`const t=window.__ravenQa.live.transcripts.live_qa_correction??'';
        return /星期(日|天)|週日|周日|禮拜(日|天)|礼拜(日|天)/.test(t)&&/妹/.test(t)&&/露[營营]/.test(t)`)
      if (!corrected || first.result.toolCalls) throw Error('live_qa_correction_failed')
      report(`eagerness=${scenario === 'live_natural_patient' ? 'low' : LIVE_CONFIG.speechEagerness};pause_ms=500;correction=true;${first.timing}`)
      const follow = await reply('live_qa_recall', 2)
      if (follow.result.toolCalls || !await evaluate<boolean>(`const t=window.__ravenQa.live.transcripts.live_qa_recall??'';
        return /妹/.test(t)&&t.length<=20`)) throw Error('live_qa_recall_failed')
      report(`concise_recall=true;tools=0;${follow.timing}`)
    } else if (studio) {
      const count = (reason: string) => reasons().filter(r => r === reason).length
      const silenceElapsed = (reason: string) => {
        const page = input.runtime.console.getEvents({ limit: 200, source: 'runtime' })
        if (!page.ok) return 0
        const list = page.value.events.map(e => ({ reason: e.reason, at: Date.parse(e.time) }))
          .filter(e => e.at >= started).sort((a, b) => a.at - b.at)
        const timeout = list.findLast(e => e.reason === reason)
        const armed = timeout && list.findLast(e => e.reason === 'studio_wait_started' && e.at <= timeout.at)
        return timeout && armed ? timeout.at - armed.at : 0
      }
      const stepReady = (phase: string, answered: number) => wait(m => {
        if (m.studio?.view?.phase !== phase || m.studio.view.answered !== answered) return false
        const page = input.runtime.console.getEvents({ limit: 200, source: 'runtime' })
        return page.ok && page.value.events.some(e => e.reason === 'studio_wait_started' && Date.parse(e.time) >= m.studio!.viewAt)
      }, 65_000)
      const mark = async (next: string) => {
        stage = next
        await evaluate(`const q=window.__ravenQa;q.stage=${JSON.stringify(next)};q.live.stage=q.stage`)
      }
      const turn = async (next: string, index: number, tool: string, phase: string, answered: number, question = 0) => {
        await mark(next)
        const before = (await metrics()).asr
        await delay(450)
        await evaluate(`return window.__ravenQa.speak(${index})`)
        const state = await stepReady(phase, answered)
        if (state.asr <= before || count('live_tool_stale') || count('studio_confirm_timeout')
          || !state.studio?.calls.some(c => c.stage === next && c.name === tool && c.question === question))
          throw Error('live_qa_studio_tool_missing_' + next)
        report(`phase=${phase};answered=${answered};live_tool=${tool};visitor_asr=true`)
        return state
      }
      await mark('live_qa_studio_name')
      const named = await stepReady('name', 0)
      if (named.studio?.view?.questionCount !== 4 || !reasons().includes('studio_started_session_default')) throw Error('live_qa_studio_start_missing')
      report('name_question_played=true;question_count=4')
      if (studio === 'silent') {
        await mark('live_qa_studio_silent_name')
        const startedName = Date.now()
        const first = await stepReady('question', 0)
        if (!first.studio?.view?.fallbackName || silenceElapsed('studio_name_timeout') < 29_900 || !count('studio_name_timeout') || first.asr !== 0 || first.toolCalls !== 0)
          throw Error('live_qa_studio_name_timeout_missing')
        report(`fallback_name=true;elapsed_ms=${Date.now()-startedName};timeout_ms=${silenceElapsed('studio_name_timeout')};visitor_asr=0;live_calls=0`)
        await mark('live_qa_studio_abandoned')
        const startedQuestion = Date.now()
        const abandoned = await wait(m => m.released && input.runtime.snapshot().lifecycle === 'dormant', 65_000)
        if (abandoned.asr !== 0 || abandoned.toolCalls !== 0 || count('studio_question_timeout') !== 1
          || silenceElapsed('studio_question_timeout') < 29_900 || !count('studio_abandoned') || !count('studio_abandoned_ended') || count('studio_painting_started') || count('studio_image_ready')
          || !count('sleep_farewell_completed')) throw Error('live_qa_studio_abandonment_flow')
        report(`abandoned=true;elapsed_ms=${Date.now()-startedQuestion};timeout_ms=${silenceElapsed('studio_question_timeout')};painted=false;farewell=true;visitor_asr=0`)
      } else {
        const confirmation = await turn('live_qa_studio_readback', 0, 'studio_set_name', 'confirm', 0)
        if (!confirmation.studio?.view?.nameMatches) throw Error('live_qa_studio_name_spelling')
        const confirmed = await turn('live_qa_studio_confirm', 1, 'studio_confirm_name', 'question', 0)
        if (!confirmed.studio?.view?.nameMatches || count('studio_name_confirmed') !== 1) throw Error('live_qa_studio_unconfirmed_name')
        if (visual === 'studio') {
          for (let n = 1; n <= 2; n++) {
            await mark(n === 1 ? 'live_qa_studio_photo' : 'live_qa_studio_retake')
            const before = await metrics()
            await delay(450)
            await evaluate(`return window.__ravenQa.speak(${5 + n})`)
            const m = await wait(m => m.acceptedOutputs > before.acceptedOutputs && count('studio_photo_attached') >= n, 20_000)
            if (m.consent || m.studio?.view?.phase !== 'question' || m.studio.view.answered !== 0
              || m.studio.calls.filter(c => c.stage === stage && c.name === 'studio_use_photo').length !== 1
              || count('image_photo_captured') !== n || count('studio_photo_attached') !== n) throw Error('live_qa_studio_photo_invalid')
            report(`attachments=${n};captures=${n};same_question=true;permission=false`)
          }
        }
        if (visual === 'studio') {
          await mark('live_qa_studio_answer_1')
          const before = await metrics()
          await evaluate('return window.__ravenQa.speak(2)')
          await wait(async m => m.studio?.view?.answered === 1 && m.asr > before.asr && await evaluate<boolean>(`
            const q=window.__ravenQa,c=q.studioCues.filter(c=>c.kind==='question').at(-1);
            return q.audio&&!!c&&q.audibleResponses.has(c.responseId)&&!q.studioStops.some(s=>s.responseId===c.responseId)`), 35_000)
          if (count('studio_answer_recorded') !== 1) throw Error('live_qa_studio_answer_count')
          report('answered=1;next_question_audible=true')
          await turn('live_qa_studio_early_answer', 3, 'studio_answer', 'question', 2, 2)
          if (count('studio_question_interrupted') !== 1 || count('studio_answer_recorded') !== 2)
            throw Error('live_qa_studio_early_answer_count')
          report('interrupted=1;answers=2;next_question_played=true')
        } else await turn('live_qa_studio_answer_1', 2, 'studio_answer', 'question', 1, 1)
        if (visual !== 'studio') {
          await mark('live_qa_studio_silent_answer_2')
          const before = await metrics()
          const at = Date.now()
          const advanced = await stepReady('question', 2)
          if (!advanced.studio || advanced.asr !== before.asr || advanced.toolCalls !== before.toolCalls
            || count('studio_answer_unanswered') !== 1 || count('studio_question_timeout') !== 1 || silenceElapsed('studio_question_timeout') < 29_900
            || advanced.studio.silenceCues <= (before.studio?.silenceCues ?? 0)) throw Error('live_qa_studio_silence_flow')
          report(`unanswered=1;elapsed_ms=${Date.now()-at};timeout_ms=${silenceElapsed('studio_question_timeout')};silence_cue=true;visitor_asr_unchanged=true;live_calls_unchanged=true`)
          await turn('live_qa_studio_answer_3', 3, 'studio_answer', 'question', 3, 3)
          await mark('live_qa_studio_answer_4')
          await evaluate('return window.__ravenQa.speak(4)')
          const painted = await wait(m => ['painting', 'reveal'].includes(m.studio?.view?.phase ?? '') && count('studio_painting_started') === 1, 50_000)
          if (!painted.studio?.calls.some(c => c.stage === stage && c.name === 'studio_answer' && c.question === 4)
            || count('studio_answer_recorded') !== 3 || count('studio_answer_unanswered') !== 1) throw Error('live_qa_studio_answers_missing')
          report('answered=3;unanswered=1;painting_started=true')
          await mark('live_qa_studio_reveal')
          await wait(async m => m.studio?.view?.phase === 'reveal' && count('studio_image_ready') === 1
            && await evaluate<boolean>(`const image=document.querySelector('.portrait-studio__image');return !!image?.complete&&image.naturalWidth>0&&image.getBoundingClientRect().width>0`), 190_000)
          const revealed = await stepReady('reveal', 4)
          if (!revealed.studio?.events.includes('ready')) throw Error('live_qa_studio_reveal_missing')
          report('provider_image_ready=true;image_displayed=true;preference_question_played=true')
          await mark('live_qa_studio_finish')
          await evaluate('return window.__ravenQa.speak(5)')
          const finished = await wait(m => m.released && input.runtime.snapshot().lifecycle === 'dormant', 60_000)
          if (!finished.studio?.calls.some(c => c.stage === stage && c.name === 'studio_finish')
            || !finished.studio.events.includes('keepsake_done') || !count('studio_completed')
            || !count('studio_transfer_completed') || !count('sleep_farewell_completed')) throw Error('live_qa_studio_finish_missing')
          report(`finished=true;keepsake=true;farewell=true;dormant=true;live_voice_reactions=${count('live_output_started')}`)
        }
      }
      if ((await metrics()).studio?.miniCalls || count('memory_saved') || count('studio_revision_started')
        || count('studio_answer_replaced') || count('studio_speech_failed') || count('studio_speech_skipped')) throw Error('live_qa_studio_unexpected_side_effect')
    } else if (youtube) {
      stage = 'live_qa_youtube'
      await evaluate("const q=window.__ravenQa;q.stage='youtube';q.live.stage='youtube';q.live.peak=0")
      await evaluate('return window.__ravenQa.speak(0)')
      let firstProgressAt = 0, firstPosition = 0, progress = 0, actualPlayerMatch = false, lastPlayerError = 0
      try {
        if (room) {
          stage = 'live_qa_youtube_room_pending'
          await wait(m => !!m.youtube?.searchAt && !m.youtube.searchResultAt && m.asr > 0, 20_000)
          await evaluate('return window.__ravenQa.live.roomSpeech()')
          stage = 'live_qa_youtube_room_playback'
        }
        const playback = await wait(async m => {
          const remote = await youtubeState()
          if (!remote) return false
          if (remote.error) {lastPlayerError = remote.error; throw Error('live_qa_youtube_player_failed')}
          if (remote.state !== 1 || !Number.isFinite(remote.time) || remote.time <= 0) return false
          if (!firstProgressAt) {firstProgressAt = Date.now(); firstPosition = remote.time}
          progress = Math.max(progress, remote.time - firstPosition)
          actualPlayerMatch ||= remote.actualId === remote.videoId && await evaluate<boolean>(`return window.__ravenQa.live.matchesPlayer(${JSON.stringify(remote.videoId)})`)
          return actualPlayerMatch && progress >= 2 && reasons().includes('media_playing')
            && input.runtime.snapshot().lifecycle === 'dormant' && m.released && m.closed === 1
        }, 65_000)
        const timings = playback.youtube
        if (!timings?.speechEnd || !timings.candidates || !timings.searchResultAt || !playback.asr
          || (!timings.selected && !reasons().includes('media_online_autoplay'))) throw Error('live_qa_youtube_selection_missing')
        const events = reasons()
        if (events.some(reason => reason.startsWith('media_discovery_'))) throw Error('live_qa_youtube_local_lookup')
        if (room) {
          if (!timings.roomStarted || !timings.roomEnded || !timings.roomAsr || !timings.roomAsrAt
            || timings.roomStarted < timings.searchAt || timings.roomAsrAt >= timings.searchResultAt
            || timings.searchCalls !== 1 || events.filter(r => r === 'youtube_search_results').length !== 1
            || events.filter(r => r === 'media_requested').length !== 1
            || (timings.playCalls ?? 0) > 1 || playback.wrongTools || playback.asr < 2) throw Error('live_qa_room_work_not_preserved')
          const fallback = events.includes('media_online_autoplay')
          if (fallback && timings.selected || !fallback && !timings.selected) throw Error('live_qa_room_playback_owner')
          report(`room_asr_pending=true;single_search=true;single_playback=true;owner=${fallback ? 'original_fallback' : 'original_selection'}`)
        }
        report(`candidate_match=true;position_progress_ms=${Math.round(progress * 1000)};dormant=true;released=true;local_lookup=false`)
        // Let a short result finish naturally. A longer selected video only needs the progress check.
        const duration = (await youtubeState())?.duration
        if (room || duration && duration <= 20) {
          stage = 'live_qa_youtube_end'
          await wait(m => m.released && input.runtime.snapshot().lifecycle === 'dormant'
            && reasons().includes('media_completed'), 25_000)
          report('completed=true;dormant=true')
        }
      } finally {
        const timing = (await metrics().catch(() => null))?.youtube
        if (timing) {
          const elapsed = (at: number) => at && timing.speechEnd ? at - timing.speechEnd : null
          input.onEvidence({ step: 'live_qa_youtube_timing', status: 'info', item: JSON.stringify({
            candidates: timing.candidates, selected: timing.selected, localToolMs: elapsed(timing.lookupAt),
            searchToolMs: elapsed(timing.searchAt), searchResultMs: elapsed(timing.searchResultAt),
            playToolMs: elapsed(timing.playAt), firstProgressMs: elapsed(firstProgressAt),
            playbackProgressMs: Math.round(progress * 1000), commentary: timing.commentary,
            commentaryAck: timing.commentaryAcknowledged, commentaryMs: elapsed(timing.commentaryAt),
            firstTranscriptMs: elapsed(timing.transcriptAt), firstAudioMs: elapsed(timing.audioAt),
            playerMatched: actualPlayerMatch, playerError: lastPlayerError,
            ...(room ? { searchCalls: timing.searchCalls, playCalls: timing.playCalls, roomSpeechStartMs: elapsed(timing.roomStarted ?? 0),
              roomSpeechEndMs: elapsed(timing.roomEnded ?? 0), roomAsrPending: timing.roomAsr, roomAsrMs: elapsed(timing.roomAsrAt ?? 0),
              fallback: reasons().includes('media_online_autoplay') } : {}),
            voiceStartMs: elapsed(voiceStart(timing.speechEnd))
          }) })
        }
      }
    } else if (visual === 'camera' || visual === 'chat') {
      stage = visual === 'camera' ? 'live_qa_camera' : 'live_qa_chat_photo'
      const before = await metrics()
      await evaluate('const q=window.__ravenQa;q.stage=q.live.stage="visual";return q.speak(0)')
      await wait(async m => {
        const events = reasons()
        if (m.consent || m.toolCalls > 1) throw Error('live_qa_unexpected_permission_or_tool')
        if (!m.acceptedOutputs || m.asr <= before.asr || m.stops <= before.stops) return false
        if (visual === 'camera') {
          return events.includes('camera_frame_captured') && await evaluate<boolean>(`const q=window.__ravenQa;
            return q.images.length===1 && !q.audio && q.records.some(r=>r.stage==='visual' && r.role==='avatar'
              && q.audibleResponses.has(r.responseId) && /藍|蓝|blue/i.test(r.text) && /黃|黄|yellow/i.test(r.text))`)
        }
        if (events.includes('image_camera_unavailable') || events.includes('image_auth_required') || events.includes('image_unavailable'))
          throw Error('live_qa_chat_photo_unavailable')
        return m.portrait && events.includes('image_photo_ready') && await evaluate<boolean>(`const q=window.__ravenQa;
          const img=document.querySelector('.image-skill__art img');return img?.complete && img.naturalWidth>0
            && q.imageReveals.length===1 && q.audibleResponses.has(q.imageReveals[0]) && !q.audio`)
      }, visual === 'camera' ? 30_000 : 75_000)
      const events = reasons()
      if (events.filter(r => r === (visual === 'camera' ? 'camera_frame_captured' : 'image_photo_captured')).length !== 1)
        throw Error('live_qa_capture_count')
      report(`visual=${visual};calls=1;captures=1;permission=false;answer_played=true`)
      if (visual === 'camera') {
        await delay(700)
        const follow = await reply('live_qa_camera_recall', 1)
        if (follow.result.toolCalls !== 1 || reasons().filter(r => r === 'camera_frame_captured').length !== 1
          || !await evaluate<boolean>(`const t=window.__ravenQa.live.transcripts.live_qa_camera_recall??'';
            return /藍|蓝|blue/i.test(t)&&/黃|黄|yellow/i.test(t)`)) throw Error('live_qa_camera_recall_failed')
        report(`colors_recalled=true;recaptured=false;${follow.timing}`)
      }
    } else if (engineer) {
      stage = 'live_qa_engineer_enter'
      const baseline = await metrics()
      const visible = () => evaluate<boolean>(`const el=document.querySelector('.developer-preview[data-ready="true"] canvas')
        return !!el && el.width>0 && el.height>0 && el.getBoundingClientRect().width>0`)
      await evaluate('return window.__ravenQa.speak(0)')
      const entered = await wait(async m => m.asr > baseline.asr && await visible(), 15_000)
      report('preview=true;synthetic_camera=true')
      stage = 'live_qa_engineer_hold'
      for (let n = 0; n < 10; n++) {
        await delay(1000)
        if (!await visible()) throw Error('live_qa_engineer_preview_lost')
      }
      report('preview_continuous_ms=10000')
      stage = 'live_qa_engineer_exit'
      await evaluate('return window.__ravenQa.speak(1)')
      const exited = await wait(async m => m.asr > entered.asr && await evaluate<boolean>("return !document.querySelector('.developer-preview')"), 15_000)
      if (exited.toolCalls || exited.consent || reasons().includes('image_photo_captured')) throw Error('live_qa_engineer_unexpected_action')
      report('preview=false;session_active=true;portrait_calls=0')
    } else if (magic) {
      stage = 'live_qa_portrait'
      const baseline = await metrics()
      await evaluate('return window.__ravenQa.speak(0)')
      const asked = await wait(m => m.portrait && m.toolCalls === 1 && m.acceptedOutputs === 1 && m.asr > baseline.asr, 30000)
      if (asked.consent) throw Error('live_qa_unexpected_permission')
      stage = 'live_qa_synthetic_portrait'
      await wait(async m => {
        if (m.consent || m.toolCalls !== 1) throw Error('live_qa_unexpected_permission_or_tool')
        return evaluate<boolean>(`const layer=document.querySelector('.image-skill[data-magic="true"][data-phase="painting"]')
          return !!layer&&!layer.textContent.trim()&&!!layer.querySelector('.magic-portrait__shimmer')`)
      }, 6000)
      report(`${astronaut ? 'astronaut' : 'fairest'}=true;calls=1;shimmer=true;permission=false`)
      await wait(async m => {
        const events = reasons()
        if (m.consent || m.toolCalls !== 1 || events.includes('image_photo_approved')) throw Error('live_qa_unexpected_permission_or_tool')
        if (!events.includes('image_photo_ready') || m.stops <= baseline.stops) return false
        return evaluate<boolean>(`const layer=document.querySelector('.image-skill[data-phase="ready"][data-revealed="true"]')
          const art=layer?.querySelector('img')
          return !!art&&!layer.textContent.trim()&&art.complete&&art.naturalWidth===1024&&art.naturalHeight===1536
            &&art.getBoundingClientRect().width>0&&Number(getComputedStyle(art.parentElement).opacity)>.98`)
      }, 65_000)
      const events = reasons()
      if (events.filter(r => r === 'image_photo_captured').length !== 1) throw Error('live_qa_capture_count')
      if (!events.includes('image_best_frame_selected')) throw Error('live_qa_portrait_selection')
      report('synthetic_face=true;best_frame=true;capture_count=1;rendered=1024x1536;no_text=true')
    } else {
      stage = 'live_qa_character'
      await evaluate("const q=window.__ravenQa;q.stage='character';q.live.stage='character';q.live.lastOutput=0;q.live.peak=0")
      const before = await metrics()
      await evaluate('void window.__ravenQa.speak(0)')
      let maxMouthOpen = 0
      const character = await wait(async m => {
        const mouth = await consoleEval<number>('const r=await window.magicMirror.getAvatarRuntime();return r.ok?Number(r.value.mouthOpen)||0:0')
        maxMouthOpen = Math.max(maxMouthOpen, mouth)
        return m.asr > before.asr && m.textLength > 0 && m.quietMs > 2000 && reasons().includes('live_output_stopped')
      }, 22_000)
      characterOk = character.name && character.chinese && character.character && maxMouthOpen >= 0.03
        && character.peak > 0.001 && reasons().includes('live_output_started')
      const proof = `raven_name=${character.name};mandarin=${character.chinese};character_marker=${character.character};mouth_peak=${maxMouthOpen.toFixed(3)};live_audio_energy_delta=${(character.energy-before.energy).toFixed(5)};output_peak=${character.peak.toFixed(4)}`
      if (characterOk) report(proof)
      else input.onEvidence({ step: stage, status: 'failed', item: proof })
      stage = 'live_qa_language'
      await evaluate("const q=window.__ravenQa;q.stage='language';q.live.stage='language';q.live.lastOutput=0;q.live.peak=0")
      const beforeSwitch = await metrics()
      await evaluate('return window.__ravenQa.speak(1)')
      const language = await wait(m => m.toolCalls === 1 && m.toolOutputs === 1 && m.acceptedOutputs === 1 && m.english
        && m.asr > beforeSwitch.asr && m.peak > 0.001 && m.quietMs > 1200 && reasons().filter(r => r === 'live_output_started').length >= 2
        && reasons().filter(r => r === 'reply_language_changed').length === 1 && m.completed >= 2
        && m.responses === m.completed && reasons().filter(r => r === 'live_output_stopped').length >= 2, 22_000)
      report(`tool_calls=${language.toolCalls};accepted=${language.acceptedOutputs};english=${language.english};language_metadata=1`)
    }
    stage = 'live_qa_sleep'
    const asleep = await stop()
    if (asleep.closed !== 1 || asleep.wrongTools || asleep.responses >= (studio ? 11 : youtube ? 5 : MAX_RESPONSES) || asleep.errors.length) throw Error('live_qa_close_or_protocol_failed')
    report('dormant=true;live_close_confirmed=true;transports_released=true')
    if (!characterOk) throw Error('live_qa_character_failed')
    return { motionCount: 0, expressionCount: 0, sceneCount: 0, screenshotCount: 0, musicAnalyser: 'not_executed', visualCount: 0, consoleCheckCount: checks }
  } finally {
    if (installed) {
      if (input.runtime.snapshot().lifecycle !== 'dormant') await stop().catch(async () => {
        await evaluate('window.__ravenQa.live.abort()').catch(() => {})
        await input.runtime.manualStop().catch(() => {})
      })
      const m = await metrics().catch(() => null)
      if (m) {
        input.onEvidence({ step: 'live_qa_usage', status: 'info', item: JSON.stringify({ elapsedMs: Date.now() - started, liveSeconds: m.liveSeconds,
          astraResponses: m.responses, astraUsageResponses: m.usageResponses, astraInput: m.input, astraOutput: m.output, astraCached: m.cached,
          realtimeTokens: m.realtimeTokens, closed: m.closed, released: m.released, guard: m.aborted }) })
        input.onEvidence({ step: 'live_qa_diagnostics', status: 'info', item: JSON.stringify({ stage, starts: m.started, track: m.track, packets: m.packets,
          peak: m.peak, phase: m.phase, name: m.name, chinese: m.chinese, english: m.english, character: m.character, textLength: m.textLength,
          completed: m.completed, portrait: m.portrait, consent: m.consent, asr: m.asr, toolCalls: m.toolCalls, toolOutputs: m.toolOutputs, accepted: m.acceptedOutputs, wrongTools: m.wrongTools,
          errors: m.errors, realtimeErrors: m.realtimeErrors, ...(m.studio ? { studio: m.studio } : {}),
          reasons: [...new Set(reasons().filter(r => /^(?:live|realtime|reply_language|tool|image|media|youtube|studio|sleep)_[a-z0-9_]+$/.test(r)))] }) })
      }
      await evaluate('clearTimeout(window.__ravenQa.live.guard);window.__ravenQa.live.restore?.();window.__ravenQa.live.unsubscribeStudio?.();window.__ravenQa.live.unsubscribeImage?.();window.__ravenQa.dispose()').catch(() => {})
    }
    clearTimeout(emergencyStop)
    input.mirror.webContents.setAudioMuted(mirrorMuted); input.console.webContents.setAudioMuted(consoleMuted)
  }
}

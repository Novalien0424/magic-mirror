import { app } from 'electron'
import { join, resolve } from 'node:path'
import { LIVE_CONFIG } from '../shared/live-config'
import { ravenConversationProbe } from './raven-conversation-probe'
import { synthesize } from './raven-conversation-qa'
import type { Phase4QaInput, Phase4QaResult } from './phase4-qa'

const MAX_ACTIVE_MS = 88_000
const MAX_RESPONSES = 4
const delay = (ms: number) => new Promise(resolveDelay => setTimeout(resolveDelay, ms))

/** Extend the existing virtual microphone probe with Live-specific wire counters.
 * Raw text stays in the renderer. Return booleans, counts and timings only. */
export function liveVoiceProbe(magic = false, astronaut = false): string {
  return String.raw`
  const live=q.live={peer:null,started:0,closed:0,stage:'greeting',responses:new Set(),usage:new Map(),toolCalls:0,toolOutputs:0,acceptedOutputs:0,
    wrongTools:0,completed:0,portrait:false,consent:false,errors:[],transcripts:{},lastOutput:0,seconds:0,guard:null,aborted:false,firstLiveAt:0};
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
        for(const x of samples)live.peak=Math.max(live.peak,Math.abs(x))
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
        if(e.type==='response.item.create'&&e.item?.type==='function_call_output'){
          live.toolOutputs++;
          try{const result=JSON.parse(e.item.output);if(result?.status==='accepted')live.acceptedOutputs++;if(result?.code==='image_consent_pending')live.consent=true}catch{}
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
        if(e.type==='session.output_transcript.delta'&&typeof e.delta==='string'){
          live.transcripts[live.stage]=(live.transcripts[live.stage]??'')+e.delta;live.lastOutput=Date.now()
        }
        if(e.type==='error'&&peer===live.peer){
          const c=e.error?.code;live.errors.push(typeof c==='string'&&/^[a-z0-9_.]{1,64}$/.test(c)?c:'live_provider_error')
        }
        if(e.type!=='response.event')return;
        const r=e.event;
        if(r?.type==='response.created'&&typeof r.response?.id==='string'){
          live.responses.add(r.response.id);
          if(live.responses.size>=${MAX_RESPONSES})stopPeers();
        }
        if(['response.completed','response.incomplete','response.failed'].includes(r?.type)&&typeof r.response?.id==='string'){
          live.completed++;
          const u=r.response.usage;
          if(u)live.usage.set(r.response.id,{input:Number(u.input_tokens)||0,output:Number(u.output_tokens)||0,cached:Number(u.input_tokens_details?.cached_tokens)||0});
          if(r.type!=='response.completed')live.errors.push('live_backend_'+r.type.split('.').at(-1));
        }
        if(r?.type==='response.output_item.done'&&r.item?.type==='function_call'){
          live.toolCalls++;
          if(r.item.name!==${JSON.stringify(magic ? 'create_image' : 'set_reply_language')}){live.wrongTools++;stopPeers();}
          if(r.item.name==='create_image'){
            try{const request=JSON.parse(r.item.arguments);live.portrait=request.source==='photo'&&request.picture==='portrait'&&(${astronaut} ? /astronaut|太空人|宇航[员員]/i.test(request.prompt) : request.prompt==='FAIREST')}catch{}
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
    return {started:live.started,closed:live.closed,track,energy,peak:live.peak,packets,liveSeconds:live.seconds,
      responses:live.responses.size,completed:live.completed,portrait:live.portrait,consent:live.consent,usageResponses:live.usage.size,...usage,toolCalls:live.toolCalls,toolOutputs:live.toolOutputs,
      acceptedOutputs:live.acceptedOutputs,wrongTools:live.wrongTools,errors:live.errors,aborted:live.aborted,
      textLength:text.length,name:/raven|渡鴉|渡鸦|雷文|瑞文|瑞温|烏鴉|乌鸦/i.test(text),
      chinese:/\p{Script=Han}/u.test(text),character:/魔鏡|魔镜|鏡中|镜中|命運|命运|預言|预言|靈魂|灵魂|影|迷霧|迷雾|古老|神秘|黑暗|渡鴉|渡鸦/.test(text),
      english:/[A-Za-z]{3,}/.test(text)&&!(/\p{Script=Han}/u.test(text)),
      quietMs:live.lastOutput?Date.now()-live.lastOutput:0,realtimeTokens:q.usage.reduce((s,u)=>s+u.tokens,0),
      asr:q.asr,realtimeErrors:q.errors,phase:qstate.phase,avatarReady:qstate.avatarReady,avatarVisible:qstate.avatarVisible,
      released:qstate.released,connections:qstate.connections,stops:qstate.stops
    }
  };
  live.guard=setTimeout(stopPeers,${MAX_ACTIVE_MS});
  `
}

interface Metrics {
  started: number; closed: number; track: boolean; energy: number; peak: number; packets: number
  liveSeconds: number; responses: number; completed: number; portrait: boolean; consent: boolean; usageResponses: number; input: number; output: number; cached: number
  toolCalls: number; toolOutputs: number; acceptedOutputs: number; wrongTools: number; errors: string[]; aborted: boolean
  textLength: number; name: boolean; chinese: boolean; character: boolean; english: boolean; quietMs: number
  realtimeTokens: number; asr: number; realtimeErrors: string[]; phase: string; avatarReady: boolean; avatarVisible: boolean
  released: boolean; connections: number; stops: number
}

/** One paid visit, two public synthetic utterances. No model-based judge. */
export async function runLiveVoiceQa(input: Phase4QaInput): Promise<Phase4QaResult> {
  const astronaut = process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_astronaut'
  const magic = astronaut || process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_magic'
  if (process.platform !== 'darwin' || process.env['MIRROR_RAVEN_CONVERSATION_QA'] !== '1'
    || !magic && process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] !== 'live_voice'
    || process.env['MIRROR_QA_PHYSICAL_DEVICES'] === '1' || process.env['MIRROR_QA_NATIVE_CAMERA'] === '1'
    || process.env['MIRROR_QA_PORTRAIT_FIXTURE'] === '1'
    || app.getPath('userData') !== resolve(input.outputDir, '../user-data')
    || !resolve(input.outputDir).startsWith(join(process.cwd(), '.artifacts/phase4-qa/'))) throw Error('live_qa_isolation_required')
  const snapshot = await input.runtime.getPublishedSessionModelSnapshotForDiagnostics()
  if (snapshot.realtimeDialogue !== LIVE_CONFIG.model || LIVE_CONFIG.maxOutputTokens > 1536) throw Error('live_qa_model_mismatch')
  const evaluate = <T>(code: string) => input.mirror.webContents.executeJavaScript(`(async()=>{${code}})()`, true) as Promise<T>
  const consoleEval = <T>(code: string) => input.console.webContents.executeJavaScript(`(async()=>{${code}})()`, true) as Promise<T>
  const metrics = () => evaluate<Metrics>('return window.__ravenQa.live.metrics()')
  const button = (name: string) => consoleEval(`const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(name)});if(!b||b.disabled)throw Error('live_qa_control_unavailable');b.click()`)
  let started = 0, checks = 0, installed = false, stage = 'setup'
  let emergencyStop: ReturnType<typeof setTimeout> | undefined
  const report = (item: string) => { checks++; input.onEvidence({ step: stage, status: 'passed', item }) }
  const reasons = () => {
    const p = input.runtime.console.getEvents({ limit: 200, source: 'runtime' })
    return p.ok ? p.value.events.filter(e => Date.parse(e.time) >= started).map(e => e.reason).filter((reason): reason is string => typeof reason === 'string') : []
  }
  const wait = async (test: (m: Metrics) => boolean | Promise<boolean>, timeout: number, cleanup = false) => {
    const expires = Math.min(Date.now() + timeout, started + (cleanup ? 99_000 : MAX_ACTIVE_MS))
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
    const speech = await synthesize(astronaut ? ['我想變成一位太空人。', '使用我的照片。'] : magic ? ['魔鏡魔鏡，誰是世界上最美的人？', '取消。'] : ['魔鏡，你叫什麼名字？請用你平常的口吻介紹自己。', '請從現在開始用英文回答我，並用一句英文向我打招呼。'])
    await evaluate(ravenConversationProbe(speech) + liveVoiceProbe(magic, astronaut))
    speech.length = 0
    installed = true
    started = Date.now()
    emergencyStop = setTimeout(() => { void input.runtime.manualStop().catch(() => {}) }, 90_000)
    stage = 'live_qa_start'
    await button('Start Conversation')
    await wait(m => m.started === 1 && m.track && m.phase === 'awake' && m.avatarReady && m.avatarVisible
      && input.runtime.snapshot().lifecycle === 'active' && reasons().includes('live_ready'), 25_000)
    // The existing application-owned opening cue must finish before the first input.
    await wait(m => m.stops > 0 && m.started === 1, 18_000)
    await delay(600)
    report('published_raven_ready;hardware_output_muted=true;live_track=true')
    let characterOk = true
    if (magic) {
      stage = 'live_qa_portrait'
      const baseline = await metrics()
      await evaluate('return window.__ravenQa.speak(0)')
      const asked = await wait(m => m.portrait && m.consent && m.toolCalls === 1 && m.acceptedOutputs === 1
        && m.stops > baseline.stops && m.asr > baseline.asr, 30000)
      if (reasons().some(r => ['image_photo_approved','image_photo_captured'].includes(r))) throw Error('live_qa_unexpected_capture')
      report(astronaut ? 'astronaut=true;photo_permission_requested=true;calls=1' : 'fairest=true;photo_permission_requested=true;calls=1')
      stage = astronaut ? 'live_qa_synthetic_portrait' : 'live_qa_cancel'
      await delay(1800)
      await evaluate('return window.__ravenQa.speak(1)')
      if (astronaut) {
        await wait(async m => {
          const events = reasons()
          if (m.asr <= asked.asr || !events.includes('image_photo_approved') || !events.includes('image_photo_captured')
            || !events.includes('image_photo_ready') || m.stops <= asked.stops) return false
          return evaluate<boolean>(`const art=document.querySelector('.image-skill[data-phase="ready"] img')
            return !!art&&art.complete&&art.naturalWidth===1024&&art.naturalHeight===1536&&art.getBoundingClientRect().width>0`)
        }, 60_000)
        if (reasons().filter(r => r === 'image_photo_captured').length !== 1) throw Error('live_qa_capture_count')
        report('synthetic_face=true;approved=true;capture_count=1;rendered=1024x1536')
      } else {
        await wait(m => m.asr > asked.asr && m.stops > asked.stops && reasons().includes('image_photo_declined'), 18000)
        if (reasons().some(r => ['image_photo_approved','image_photo_captured'].includes(r))) throw Error('live_qa_unexpected_capture')
        report('declined=true;no_photo=true')
      }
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
    if (asleep.closed !== 1 || asleep.wrongTools || asleep.responses >= MAX_RESPONSES || asleep.errors.length) throw Error('live_qa_close_or_protocol_failed')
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
          errors: m.errors, realtimeErrors: m.realtimeErrors,
          reasons: [...new Set(reasons().filter(r => /^(?:live|realtime|reply_language|tool|image)_[a-z0-9_]+$/.test(r)))] }) })
      }
      await evaluate('clearTimeout(window.__ravenQa.live.guard);window.__ravenQa.live.restore?.();window.__ravenQa.dispose()').catch(() => {})
    }
    clearTimeout(emergencyStop)
    input.mirror.webContents.setAudioMuted(mirrorMuted); input.console.webContents.setAudioMuted(consoleMuted)
  }
}

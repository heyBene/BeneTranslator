import { Timeline } from './timeline.js'

const $ = selector => document.querySelector(selector)
const home = $('#home'), stage = $('#stage'), hint = $('#hint'), input = $('#code')
const start = $('#start'), stop = $('#stop'), status = $('#status')
const participants = $('#participants'), voices = $('#voices')
voices.onchange = () => { participants.disabled = !voices.checked }
const download = $('#download')
function clearDownload() {
  if (download.href) URL.revokeObjectURL(download.href)
  download.removeAttribute('href')
  download.hidden = true
}

const idleMessage = hint.textContent
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let meeting

function canvas(id) {
  const el = $(id), w = el.clientWidth, h = el.clientHeight, scale = devicePixelRatio
  if (el.width !== Math.round(w * scale) || el.height !== Math.round(h * scale)) {
    el.width = w * scale
    el.height = h * scale
  }
  const ctx = el.getContext('2d')
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  ctx.clearRect(0, 0, w, h)
  return { ctx, w, h }
}

function art() {
  const {ctx, w, h} = canvas('#art')
  const mobile = w < 800
  const length = mobile ? w : w * .304
  const step = Math.max(5, Math.min(11, w / 162))
  const peak = (x, center, width) => Math.exp(-(((x - center) / width) ** 2))
  for (const side of [-1, 1]) {
    ctx.save()
    ctx.translate(side < 0 ? 0 : w, mobile ? h * (side < 0 ? .207 : .79) : h * .5)
    ctx.scale(-side, 1)
    const grad = ctx.createLinearGradient(0, 0, length, 0)
    grad.addColorStop(0, '#ffae76')
    grad.addColorStop(.43, '#ff5526')
    grad.addColorStop(.82, '#ff8851')
    grad.addColorStop(1, '#ffad7300')
    ctx.strokeStyle = grad
    ctx.lineCap = 'round'
    ctx.lineWidth = step * .55
    for (let i = 0; i * step < length; i++) {
      const x = i * step / length
      const envelope = .24 * peak(x, .075, .083) + .86 * peak(x, .36 + side * .05, .128)
        + .49 * peak(x, .57 + side * .06, .08) + .12 * peak(x, .77, .067)
      const amp = envelope * (.79 + .16 * Math.sin(i * 1.48 + side) + .09 * Math.cos(i * .78))
        * (mobile ? Math.min(56, h * .066) : h * .25)
      ctx.beginPath()
      ctx.moveTo(i * step, -amp - 1)
      ctx.lineTo(i * step, amp + 1)
      ctx.stroke()
    }
    ctx.restore()
  }
}
async function api(action, data = {}) {
  const res = await fetch('/' + action, {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify(data), signal:AbortSignal.timeout(18000), keepalive:action === 'stop'})
  if (!res.ok) throw Object.assign(new Error(), {status:res.status})
  return res.status === 204 ? {} : res.json()
}

function present(m) {
  document.body.classList.add('live')
  home.hidden = true
  stage.hidden = false
  status.textContent = '翻译中'
  if (!m.timeline) clearDownload()
  m.timeline ??= new Timeline(stage)
  m.timeline.connected()
  if (m.lock && !m.lock.released) return
  navigator.wakeLock?.request('screen').then(lock => {
    if (meeting === m) m.lock = lock
    else lock.release()
  }).catch(() => {})
}

async function finish(m) {
  const ws = m.socket
  if (!m.live || ws.readyState !== WebSocket.OPEN) return false
  const done = new Promise(resolve => {
    ws.onmessage = ({data}) => {
      const msg = JSON.parse(data)
      if (msg.finished) resolve(true)
      else m.timeline.caption(msg)
    }
    ws.onclose = () => resolve(false)
  })
  // Drain queued frames and the last partial microphone frame before final ASR.
  const port = m.node.port
  await Promise.race([sleep(250), new Promise(resolve => {
    port.onmessage = ({data}) => {
      if (data.byteLength && ws.readyState === WebSocket.OPEN) ws.send(data)
      if (data.byteLength < 2560) resolve()
    }
    port.postMessage('finish')
  })])
  port.onmessage = null
  if (ws.readyState === WebSocket.OPEN) ws.send('finish')
  return Promise.race([done, sleep(13500)])
}

async function end(message = idleMessage) {
  const m = meeting
  if (!m) return
  meeting = null
  clearInterval(m.timer)
  stop.hidden = true
  status.textContent = '正在结束'
  m.mic?.getTracks().forEach(track => track.stop())
  const finished = await finish(m)
  m.socket?.close()
  m.audio?.close()
  m.lock?.release()
  document.body.className = ''
  stage.hidden = true
  home.hidden = false
  art()
  const text = m.timeline?.transcript(m.voices && m.limit === 1)
  m.timeline?.destroy()
  if (text) {
    download.download = 'BeneTranslator-' + new Date().toISOString().replace(/[:.]/g,'-') + '.txt'
    download.href = URL.createObjectURL(new Blob(['\uFEFF',text], {type:'text/plain;charset=utf-8'}))
    download.hidden = false
    if (message === idleMessage) message = finished
      ? '会议已结束，请在刷新或开始下一场前下载'
      : '连接已中断，记录可能不完整，请及时下载'
  } else if (m.timeline && message === idleMessage) message = '会议已结束，未识别到语音'
  hint.textContent = message
  if (m.requested) {
    try {
      await m.started?.catch(() => {})
      await api('stop', {sid:m.sid})
    } catch {
      hint.textContent = '已关闭麦克风，未收到服务端的结束确认。'
    }
  }
  status.textContent = '未开始'
  start.disabled = false
}

function connection(m) {
  return new Promise(resolve => {
    const stream = new URL('/stream', location.origin.replace(/^http/, 'ws'))
    if (!m.voices) stream.searchParams.set('speakers','0')
    else if (m.limit) stream.searchParams.set('participants',m.limit)
    const ws = m.socket = new WebSocket(stream)
    const timeout = setTimeout(() => ws.close(), 9000)
    ws.onopen = () => ws.send(m.ticket)
    ws.onmessage = ({data}) => {
      if (meeting !== m || m.socket !== ws) return
      const msg = JSON.parse(data)
      if (msg.ready) {
        clearTimeout(timeout)
        resolve(true)
      } else m.timeline?.caption(msg)
    }
    ws.onclose = event => {
      clearTimeout(timeout)
      if (event.code === 4009 && meeting === m) end('已有会议在使用，请稍后重试。')
      resolve(false)
      if (meeting === m && m.socket === ws && m.live) {
        m.live = false
        m.timeline.disconnected()
        status.textContent = '重连中'
        connect(m)
      }
    }
  })
}
async function connect(m) {
  const deadline = Date.now() + 180000
  while (meeting === m && Date.now() < deadline) {
    if (await connection(m)) {
      if (meeting !== m) return
      if (!m.node) {
        m.node = new AudioWorkletNode(m.audio, 'microphone')
        m.node.port.onmessage = ({data}) => {
          if (meeting !== m || !m.live || m.socket.readyState !== WebSocket.OPEN) return
          if (m.socket.bufferedAmount > 64000) return m.socket.close()
          m.socket.send(data)
          m.timeline.audio(new Int16Array(data))
        }
        m.audio.createMediaStreamSource(m.mic).connect(m.node).connect(m.audio.destination)
      }
      m.live = true
      present(m)
      return
    }
    await sleep(2400)
  }
  if (meeting === m) end('模型连接超时，已结束。请检查网络后重试。')
}

async function begin() {
  if (meeting || start.disabled) return
  const m = meeting = {voices:voices.checked, limit:participants.valueAsNumber, sid:crypto.randomUUID().replaceAll('-', '')}
  start.disabled = true
  status.textContent = '准备中'
  document.body.classList.add('busy')
  try {
    if (!input.hidden) {
      await api('login', {password:input.value.trim()})
      input.value = ''
      input.hidden = true
    } else await api('auth')
    hint.textContent = '请允许浏览器使用麦克风'
    m.audio = new AudioContext({sampleRate:16000})
    await m.audio.resume()
    await m.audio.audioWorklet.addModule('/mic.js')
    const mic = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1, echoCancellation:true, noiseSuppression:true}})
    if (meeting !== m) return mic.getTracks().forEach(track => track.stop())
    m.mic = mic
    mic.getAudioTracks()[0].onended = () => { if (meeting === m) end('麦克风已断开，会议已结束。') }
    stop.hidden = false
    status.textContent = '正在启动'
    hint.textContent = '正在连接翻译服务…'
    m.requested = true
    const retryUntil = Date.now() + 600000
    while (Date.now() < retryUntil) {
      try {
        m.started = api('start', {sid:m.sid})
        const session = await m.started
        if (meeting !== m) return
        if (session.warming) {
          if (meeting !== m) return
          hint.textContent = '模型正在预热，就绪后自动开始转录…'
          await sleep(2400)
          continue
        }
        m.ticket = session.ticket
        hint.textContent = '正在连接音频…'
        break
      } catch (error) {
        if (error.status !== 425) throw error
        hint.textContent = '上次会议正在停机，可能需要几分钟。完成后自动启动…'
        await sleep(6000)
        if (meeting !== m) return
      }
    }
    if (meeting !== m) return
    if (!m.ticket) return end('翻译服务尚未就绪，请稍后重试。')
    m.lastBeat = Date.now()
    m.timer = setInterval(async () => {
      try {
        m.ticket = (await api('beat', {sid:m.sid})).ticket
        m.lastBeat = Date.now()
      } catch (error) {
        if (meeting === m && (error.status === 409 || Date.now() - m.lastBeat > 60000)) end('会话已断开，请重新启动。')
      }
    }, 20000)
    await connect(m)
  } catch (error) {
    if (meeting !== m) return
    if (error.status === 401) {
      hint.textContent = input.hidden ? '首次使用，请输入会议访问码' : '访问码不正确，请重新输入'
      input.hidden = false
      input.focus()
      return end(hint.textContent)
    }
    if (error.status === 409) return end('已有会议在使用，请稍后重试。')
    if (error.name === 'NotAllowedError') return end('麦克风未获授权，请允许访问后重试。')
    if (error.name === 'NotFoundError') return end('未检测到麦克风，请连接后重试。')
    end('启动失败，请检查设备和网络后重试。')
  }
}

$('form').onsubmit = event => {event.preventDefault(); begin()}
stop.onclick = () => end()
$('#full').onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()
if (!document.fullscreenEnabled) $('#full').hidden = true
document.onfullscreenchange = () => {
  const btn = $('#full')
  btn.title = btn.ariaLabel = document.fullscreenElement ? '退出全屏' : '全屏'
  btn.querySelector('path').setAttribute('d', document.fullscreenElement ?
    'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5' : 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5')
}
window.onresize = () => { if (!home.hidden) art() }
window.onpagehide = () => {
  clearDownload()
  if (meeting?.requested) navigator.sendBeacon('/stop', new Blob([JSON.stringify({sid:meeting.sid})], {type:'application/json'}))
  meeting?.mic?.getTracks().forEach(track => track.stop())
  meeting?.socket?.close()
}
window.onpageshow = event => { if (event.persisted) location.reload() }
art()

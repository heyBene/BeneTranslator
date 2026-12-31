// All coordinates use seconds of PCM actually sent. Each new socket starts
// counting samples from zero, while the local meeting clock keeps advancing.
const RATE = 16000
const BIN = 640
const HZ = RATE / BIN
const zoomSteps = [5, 8, 12, 18, 26, 40, 60]
const clamp = (x, min, max) => Math.max(min, Math.min(max, x))

function clock(t) {
  const pad = n => String(Math.floor(n)).padStart(2, '0')
  return (t >= 3600 ? pad(t / 3600) + ':' : '') + pad(t / 60 % 60) + ':' + pad(t % 60)
}

// One byte per 40 ms, ~704 KiB at the 8-hour meeting limit. Never keep PCM.
class Envelope {
  levels = new Uint8Array(8192)
  length = 0
  get now() { return this.length / HZ }

  append(pcm) {
    for (let i = 0; i < pcm.length; i += BIN) {
      if (this.length === this.levels.length) {
        const grown = new Uint8Array(this.length * 2)
        grown.set(this.levels)
        this.levels = grown
      }
      let power = 0
      for (let j = i; j < i + BIN; j++) power += pcm[j] ** 2
      this.levels[this.length++] = Math.round(255 * Math.tanh(Math.sqrt(power / BIN) / 9000))
    }
  }

  // ASR endpoints include the trailing silence used to split sentences.
  // Attach the dot to the closest preceding voiced bin, within that phrase.
  anchor(end, floor) {
    const limit = Math.max(floor, end - 1.6)
    for (let i = Math.min(this.length, Math.round(end * HZ)); i / HZ > limit; i--) {
      if (this.levels[i - 1] >= 4) return i / HZ
    }
    return end
  }
}

class Transcript {
  rows = []
  byId = new Map()
  envelope = new Envelope()
  offset = 0
  identities = new Map()

  reconnect() {
    const last = this.rows.at(-1)
    if (last && !last.final) last.interrupted = true
    this.offset = this.envelope.now
    this.byId.clear()
    this.identities.clear()
  }

  speaker({id,speaker}) {
    const row = this.byId.get(id)
    if (!row || !Number.isInteger(speaker) || speaker < -1 || speaker > 7) return
    if (!this.identities.has(speaker)) {
      this.identities.set(speaker, {index:speaker, name:'', shown:speaker === -1})
    }
    row.person = this.identities.get(speaker)
    row.version++
    if (this.identities.size >= 2) {
      for (const person of this.identities.values()) {
        if (person.shown) continue
        person.shown = true
        for (const item of this.byId.values()) if (item.person === person) item.version++
      }
    }
  }

  update(msg) {
    const end = this.offset + msg.end
    let row = this.byId.get(msg.id)
    if (!row) {
      const previous = this.rows.at(-1)
      row = {floor: Math.max(this.offset, previous?.end ?? 0), end:-1, translatedEnd:-1, version:0}
      this.byId.set(msg.id, row)
      this.rows.push(row)
    }
    const revision = msg.revision ?? 0
    if (revision < (row.revision ?? 0)) return
    if (revision > (row.revision ?? 0)) {
      Object.assign(row, {revision, end:-1, translatedEnd:-1, translation:'', translatedAt:null,
                          translatedSource:null, sourceFinal:false, final:false})
    }
    const anchor = this.envelope.anchor(end, row.floor)
    if (end >= row.end && !row.sourceFinal) {
      if (row.source !== msg.source) row.sourceAt = anchor
      row.source = msg.source
      row.lang = msg.lang
      row.sourceFinal = msg.final
      row.end = end
    }
    if (msg.translation && end >= row.translatedEnd && !row.final) {
      if (msg.source !== row.translatedSource) row.translatedAt = anchor
      row.translatedSource = msg.source
      row.translation = msg.translation
      row.translatedEnd = end
      row.final = msg.final
    }
    row.at = row.translatedAt ?? row.sourceAt
    row.version++
  }

  // Binary search keeps replay cost independent of total meeting length.
  visible(from, to) {
    let lo = 0, hi = this.rows.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.rows[mid].at < from) lo = mid + 1
      else hi = mid
    }
    const items = []
    for (let i = lo; i < this.rows.length && this.rows[i].at <= to; i++) items.push(this.rows[i])
    return items
  }
}

function cue() {
  const el = document.createElement('article')
  const target = document.createElement('div'), source = document.createElement('div')
  target.className = 'target'
  source.className = 'source'
  const badge = document.createElement('button')
  badge.className = 'speaker'
  badge.append(document.createElement('b'), document.createElement('span'))
  el.append(badge,target,source)
  return {el,target,source,badge}
}

function speakerName({index, name}) {
  return index < 0 ? '多人同时发言' : name || '发言人'
}

function render(view, row, current, available) {
  const {el, target, source} = view
  const {badge} = view
  badge.hidden = !row.person?.shown
  if (!badge.hidden) {
    const {index} = row.person
    badge.disabled = index < 0
    badge.dataset.voice = index
    badge.firstChild.textContent = 'ABCDEFGH'[index] || ''
    badge.lastChild.textContent = speakerName(row.person)
    badge.title = index < 0 ? '' : '点击修改本场显示名'
  }
  view.version = row.version
  view.current = current
  el.className = 'cue' + (current ? ' current' : '') + (row.translation ? '' : ' pending')
  if (current) {
    source.id = 'original'
    target.id = 'translated'
  } else {
    source.removeAttribute('id')
    target.removeAttribute('id')
  }
  el.dataset.at = row.at.toFixed(2)
  target.lang = row.lang === 'zh' ? 'en' : 'zh-CN'
  source.lang = row.lang === 'zh' ? 'zh-CN' : 'en'
  if (source.textContent !== row.source) source.textContent = row.source
  const result = row.translation || '…'
  if (target.textContent !== result) target.textContent = result
  // Measure only on text/width changes, not during scrolling.
  el.style.fontSize = ''
  let size = parseFloat(getComputedStyle(el).fontSize)
  while (el.offsetHeight > available * .86 && size > 12) {
    size = Math.max(12, size * .93)
    el.style.fontSize = size + 'px'
  }
  view.height = el.offsetHeight
  view.targetY = (target.offsetHeight - view.height) / 2
  view.sourceY = (view.height - source.offsetHeight) / 2
}

export class Timeline {
  data = new Transcript()
  views = new Map()
  events = new AbortController()
  motion = matchMedia('(prefers-reduced-motion: reduce)')
  seconds = 12
  zoom = null
  playhead = 0
  review = null
  previous = performance.now()

  constructor(stage) {
    this.stage = stage
    this.canvas = stage.querySelector('#rail')
    this.g = this.canvas.getContext('2d')
    this.list = stage.querySelector('#captions')
    this.follow = stage.querySelector('#follow')
    this.label = stage.querySelector('time')
    this.direction = stage.querySelector('#direction')
    this.empty = stage.querySelector('#listening')
    this.controls()
    this.resize = new ResizeObserver(() => {
      this.w = this.canvas.clientWidth
      this.h = this.canvas.clientHeight
      this.bottom = this.h - 46
      const ratio = devicePixelRatio
      this.canvas.width = this.w * ratio
      this.canvas.height = this.h * ratio
      this.g.setTransform(ratio, 0, 0, ratio, 0, 0)
      for (const view of this.views.values()) view.version = -1
    })
    this.resize.observe(this.canvas)
    this.frame = requestAnimationFrame(this.draw)
  }

  connected() {
    this.data.reconnect()
    this.online = true
  }

  disconnected() {
    this.online = false
  }

  audio(pcm) {
    this.data.envelope.append(pcm)
    this.received = performance.now()
  }

  caption(msg) {
    if ('speaker' in msg) return this.data.speaker(msg)
    if (Number.isFinite(msg.end)) this.data.update(msg)
  }

  transcript(singleSpeaker = false) {
    return this.data.rows.filter(row => row.source).map(row => {
      const person = row.person
      const speaker = person
        ? speakerName(person) + (person.index < 0 || person.name ? '' : ' ' + 'ABCDEFGH'[person.index])
        : singleSpeaker ? '发言人 A' : '发言人未识别'
      const translation = row.translatedSource === row.source ? row.translation : '（译文未返回）'
      return `[${clock(row.sourceAt)}] ${speaker}\r\n原文：${row.source}\r\n译文：${translation}`
    }).join('\r\n\r\n')
  }

  destroy() {
    this.editor.close()
    this.editor.querySelector('input').value = ''
    this.events.abort()
    this.resize.disconnect()
    cancelAnimationFrame(this.frame)
    this.list.replaceChildren()
    this.g.clearRect(0, 0, this.w, this.h)
    this.follow.hidden = true
  }

  controls() {
    const on = (node, event, handler) => node.addEventListener(event, handler, {signal:this.events.signal})
    const dialog = this.editor = document.querySelector('#rename')
    const input = dialog.querySelector('input')
    let editing
    on(this.list,'click', e => {
      const button = e.target.closest('.speaker')
      if (!button || button.disabled) return
      for (const [row,view] of this.views) if (view.badge === button) editing = row.person
      if (!editing) return
      dialog.querySelector('b').textContent = 'ABCDEFGH'[editing.index]
      input.value = editing.name
      dialog.showModal()
      input.select()
    })
    on(dialog.querySelector('[value=cancel]'),'click', () => dialog.close())
    on(dialog.querySelector('form'),'submit', () => {
      editing.name = input.value.trim()
      for (const row of this.data.rows) if (row.person === editing) row.version++
    })
    on(dialog, 'close', () => { input.value = ''; editing = null })
    const plus = document.querySelector('#in'), minus = document.querySelector('#out')
    const auto = document.querySelector('#auto')
    const zoom = value => {
      this.zoom = value
      auto.textContent = value === null ? '自动' : value + ' s'
      auto.setAttribute('aria-pressed', value === null)
      minus.disabled = value === zoomSteps.at(-1)
      plus.disabled = value === zoomSteps[0]
    }
    const adjust = out => {
      const value = this.zoom ?? this.seconds
      const steps = out ? zoomSteps : [...zoomSteps].reverse()
      zoom(steps.find(n => out ? n > value + .2 : n < value - .2) ?? steps.at(-1))
    }
    zoom(null)
    on(plus,'click', () => adjust(false))
    on(minus,'click', () => adjust(true))
    on(auto,'click', () => zoom(null))
    on(this.follow,'click', () => { this.review = null })
    const pan = delta => {
      const t = (this.review ?? this.playhead) + delta * this.seconds / this.bottom
      const oldest = this.data.rows[0]?.at ?? 0
      this.review = t >= this.playhead ? null : Math.max(Math.min(this.playhead, oldest), t)
    }
    on(this.stage,'wheel', e => {
      if (e.ctrlKey || e.metaKey) return
      e.preventDefault()
      pan(e.deltaY * (e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? this.bottom : 1))
    })
    let last
    on(this.stage,'pointerdown', e => {
      if (!e.isPrimary || e.target.closest('button')) return
      this.stage.setPointerCapture(e.pointerId)
      last = e.clientY
    })
    on(this.stage,'pointermove', e => {
      if (last === undefined || !this.stage.hasPointerCapture(e.pointerId)) return
      pan(last - e.clientY)
      last = e.clientY
    })
    on(this.stage,'lostpointercapture', () => { last = undefined })
    on(document,'keydown', e => {
      if (e.ctrlKey || e.altKey || e.metaKey) return
      if (e.key === 'End') this.review = null
      if (e.key === 'PageUp' || e.key === 'PageDown') {
        e.preventDefault()
        pan((e.key === 'PageUp' ? -1 : 1) * this.bottom * .7)
      }
    })
  }

  draw = now => {
    this.frame = requestAnimationFrame(this.draw)
    if (!this.bottom || this.bottom <= 0) return
    const dt = Math.max(0, now - this.previous) / 1000
    if (this.motion.matches && dt < .12) return
    this.previous = now
    const ease = duration => this.motion.matches ? 1 : 1 - Math.exp(-dt / duration)
    const {envelope, rows} = this.data
    // Interpolate between PCM callbacks and never move beyond captured samples.
    const head = Math.max(0, envelope.now - Math.max(0, .08 - (now - (this.received ?? now)) / 1000))
    this.playhead += (head - this.playhead) * ease(.075)
    const latest = rows.at(-1)
    const live = this.review === null
    const end = this.review ?? this.playhead
    const lag = latest ? Math.max(0, head - latest.at) : 0
    // Zoom out for a late translation, but let silence scroll off naturally.
    if (latest && !latest.final && this.online && !latest.interrupted) {
      this.lag = Math.min(18, lag)
    } else if (!latest || lag > 6) this.lag = 0
    const desired = clamp((this.lag ?? 0) * 2.6 + 4, 12, 48)
    const goal = this.zoom ?? (live ? desired : this.seconds)
    this.seconds += (goal - this.seconds) * ease(this.zoom ? .19 : goal > this.seconds ? .65 : 2.4)
    const scale = this.bottom / this.seconds
    const visible = this.data.visible(end - this.seconds - 1, live ? envelope.now : end)
    const current = visible.at(-1)
    if (this.follow.hidden !== live) this.follow.hidden = live
    const quiet = !current || current.at < end - this.seconds
    if (this.empty.hidden !== (!quiet || !live)) this.empty.hidden = !quiet || !live
    const time = clock(Math.max(0, end))
    if (this.label.textContent !== time) this.label.textContent = time
    const direction = current?.lang === 'zh' ? '中文 → English' : current ? 'English → 中文' : '中文 ⇄ English'
    if (this.direction.textContent !== direction) this.direction.textContent = direction
    this.paintRail(end, scale, current, live)
    this.layout(visible, current, end, scale, ease(.13), live)
  }

  layout(rows, current, end, scale, smooth, live) {
    const screenY = time => this.bottom - Math.max(0, end - time) * scale
    const visible = new Set(rows)
    for (const [row, view] of this.views) {
      if (!visible.has(row)) {
        view.el.remove()
        this.views.delete(row)
      }
    }
    // Reserve each block's final position first. Ease adjacent blocks as a
    // group so inserting a new sentence never pushes its predecessor instantly.
    const gap = clamp(this.h * .053, 18, 80)
    let limit = this.bottom - 12
    let next = null
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]
      const focused = row === current
      let view = this.views.get(row)
      if (!view) {
        view = cue()
        this.list.insertBefore(view.el, next)
        this.views.set(row, view)
      }
      next = view.el
      if (view.version !== row.version || view.current !== focused) {
        const demoted = view.current && !focused
        render(view, row, focused, this.bottom)
        if (demoted && !this.motion.matches) {
          view.el.animate([{scale:1.12},{scale:1}], {duration:280, easing:'ease-out'})
        }
      }
      const anchor = screenY(row.at)
      const half = view.height / 2
      const goal = Math.min(limit - half, anchor, focused ? this.bottom * .73 : Infinity)
      const prior = this.views.get(rows[i - 1])
      if (view.y === undefined && live && focused && prior && !this.motion.matches) {
        view.y = Math.min(this.bottom + half, Math.max(goal, prior.y + prior.height / 2 + gap + half))
        view.el.animate([{opacity:0},{opacity:1}], {duration:240, easing:'ease-out'})
      }
      const old = view.y ?? goal
      view.y = old + (goal - old) * smooth
      limit = goal - half - gap - (view.badge.hidden ? 0 : view.badge.offsetHeight)
      view.el.style.transform = 'translate3d(0,' + (view.y - half) + 'px,0)'
      view.el.style.opacity = anchor < 0 || view.y < 0 ? '0' : '1'
      if (anchor < 0 || view.y <= 0) continue
      // A lagging translation and a newer transcript can occupy different
      // points on the waveform. Merge the two markers once they agree.
      const split = row.sourceAt - row.at > .36 && row.translation
      if (split) this.link(screenY(row.sourceAt), view.y + view.sourceY, '#aabcc4')
      this.link(anchor, view.y + (split ? view.targetY : 0), focused ? '#ff895b' : '#656c70', focused)
    }
  }

  link(at, y, color, current = false) {
    const {g,w} = this
    const x = w * .77
    g.strokeStyle = g.fillStyle = color
    g.lineWidth = current ? 1.8 : 1.2
    g.beginPath()
    g.arc(x, at, current ? 4 : 2.8, 0, Math.PI * 2)
    g.fill()
    g.beginPath()
    g.moveTo(x, at)
    g.bezierCurveTo(w * .9, at, w * .84, y, w - 2, y)
    g.stroke()
  }

  paintRail(end, scale, current, live) {
    const {g,w,h,bottom} = this
    const {levels,length} = this.data.envelope
    g.clearRect(0,0,w,h)
    g.lineCap = 'round'
    const tick = w * .38, mid = w * .59
    const step = scale > 43 ? 1 : scale > 19 ? 2 : scale > 8 ? 5 : 10
    g.textAlign = 'right'
    g.textBaseline = 'middle'
    g.font = clamp(w * .066, 10, 18) + 'px ui-monospace, monospace'
    for (let n = Math.floor(end * 5 / step); n >= 0; n--) {
      const t = n * step / 5, y = bottom - (end - t) * scale
      if (y < 0) break
      g.fillStyle = n % 5 ? '#454a4c' : '#8b9295'
      g.fillRect(tick, y, n % 5 ? 3 : 7, 1)
      if (n % 5 === 0 && y > 7 && y < bottom - 9) g.fillText(clock(t),tick - 4,y,tick - 6)
    }
    // Aggregate peaks between strokes at wide zoom levels without skipping speech.
    const stride = Math.max(1, Math.ceil(3.7 * HZ / scale))
    g.lineWidth = clamp(stride * scale / HZ * .6, 1.5, 4)
    for (let i = Math.floor((end - this.seconds) * HZ / stride) * stride; i < Math.min(length,end * HZ); i += stride) {
      if (i < 0) continue
      let peak = 0
      for (let j = i; j < Math.min(length, i + stride); j++) peak = Math.max(peak, levels[j])
      const t = (i + stride / 2) / HZ, y = bottom - (end - t) * scale
      const a = peak / 255 * w * .13
      const incoming = current && t > current.at + .08
      g.strokeStyle = peak < 4 ? '#414749' : incoming ? '#b8c6cb' : '#ff895b'
      g.beginPath()
      g.moveTo(mid - a, y)
      g.lineTo(mid + a + .2, y)
      g.stroke()
    }
    g.fillStyle = live ? '#ff8255' : '#abb0b2'
    g.fillRect(0,bottom,w * .76,1.5)
  }
}

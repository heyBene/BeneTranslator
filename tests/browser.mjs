import {chromium} from 'playwright-core'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'

const mode = process.argv[2] || 'home'
const browser = await chromium.launch({channel:'chrome',args:[
  '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
  '--use-file-for-fake-audio-capture=' + resolve('.local/mic.wav')
]})
const base = process.env.URL || 'http://localhost:8765'
const page = await browser.newPage({viewport:{width:1440,height:900}})
const screenshot = name => page.screenshot({path:'.local/'+name+'.png'})
let start, frames = 0
const lines = [], voices = new Map()
page.on('pageerror', e => console.log('page error',e.message))
page.on('response', r => { if (!r.ok()) console.log(r.status(),r.url()) })
page.on('websocket', ws => {
  // Compare with the last voiced frame in the same chunk range. A new
  // utterance may already be in flight when its predecessor is finalized.
  const voiced = []
  ws.on('framesent', ({payload}) => {
    if (typeof payload === 'string') return
    frames++
    const pcm = new Int16Array(payload.buffer, payload.byteOffset, payload.length / 2)
    if (pcm.some(sample => Math.abs(sample) > 400)) voiced.push({at: Date.now(), end: frames * .08})
  })
  ws.on('framereceived', ({payload}) => {
    let msg = JSON.parse(payload)
    if (msg.finished) return
    if (msg.ready) { start = Date.now(); return }
    if (Number.isInteger(msg.speaker)) {
      voices.set(msg.id,msg.speaker)
      console.log('speaker',msg.id,msg.speaker)
      return
    }
    const {id,source,translation,end,final,lang}=msg
    console.log(((Date.now()-start)/1000).toFixed(2),end,id,source,translation||'',final?'final':'')
    if (translation) lines.push({id,source,translation,lang,at:Date.now()})
    if (translation && final) {
      // Only enabled for this synthetic microphone test.
      page.screenshot({path:'.local/final-' + lang + '-' + id + '.png'}).catch(()=>{})
      const last = voiced.findLast(frame => frame.end <= end + .001)
      const first = lines.find(line => line.id === id && line.translation === translation)
      if (last) console.log('ms after speech: matching translation', first.at - last.at, 'final', Date.now() - last.at)
    }
  })
})
try {
  const initial = await page.goto(base, {waitUntil:'networkidle'})
  assert.equal(initial.status(),200)
  if (mode === 'speakers') {
    await page.fill('#participants','2')
    page.on('websocket', socket => assert.equal(new URL(socket.url()).searchParams.get('participants'),'2'))
  }
  await screenshot('home')
  await page.click('#start')
  await page.waitForSelector('#code:visible')
  if (mode === 'home') {
    await page.setViewportSize({width:390,height:844})
    await screenshot('mobile')
    await page.fill('#code','incorrect')
    await page.click('#start')
    await page.waitForSelector('#start:enabled')
    assert.match(await page.innerText('#hint'),/不正确/)
  } else {
    await page.fill('#code',readFileSync('.local/access.txt','utf8').trim())
    const before = Date.now()
    await page.click('#start')
    await page.waitForSelector('#stage:visible',{timeout:820000})
    console.log('startup ms',Date.now()-before)
    const ink = await page.locator('#listening').evaluate(el => getComputedStyle(el).color)
    assert.equal(ink,'rgb(148, 153, 155)')
    await page.click('#full')
    await page.waitForFunction(()=>document.fullscreenElement !== null)
    for (const [delay,name] of [[5200,'first'],[6100,'second'],[5600,'third'],[4900,'last']]) {
      await page.waitForTimeout(delay)
      await screenshot(name)
    }
    // Catch every phrase from its beginning even when startup time offsets the loop.
    if (mode === 'live') await page.waitForTimeout(13000)
    if (mode === 'speakers') {
      assert.deepEqual([...voices.values()].slice(0,4),[0,1,0,1])
      assert(await page.locator('.speaker:visible').count() >= 2)
      await screenshot('live-speakers')
    }
    console.log('frames',frames)
    if (mode === 'crash') {
      await page.context().setOffline(true)
      await browser.close()
    } else {
      const ended = page.waitForResponse(r=>r.url() === base + '/stop')
      await page.click('#stop')
      assert.equal((await ended).ok(),true)
      await page.waitForSelector('#start:enabled')
      const file = page.waitForEvent('download')
      await page.click('#download')
      const text = readFileSync(await (await file).path(),'utf8')
      assert(text.includes(lines[0].source.slice(0,1)))
      assert(text.includes(lines.at(-1).translation))
      assert(!text.includes('译文未返回'))
      assert.match(await page.innerText('#hint'),/会议已结束/)
      console.log('Downloaded',text)
      console.log('ended', await page.innerText('#hint'))
    }
    assert(lines.some(x=>x.lang === 'zh' && /[a-z]/i.test(x.translation)))
    assert(lines.some(x=>x.lang === 'en' && /[一-龥]/u.test(x.translation)))
    assert(frames>230)
    assert(!lines.some(line => /请参考原文|上下午信息|额外解释/.test(line.translation)))
    for (const line of lines.filter(line => line.source.includes('下午三点'))) {
      assert.match(line.translation, /afternoon|p\.?m\.?|15:00/i)
    }
  }
} finally {
  if (!page.isClosed()) {
    console.log('last state',await page.innerText('#status'),await page.innerText('#hint'))
    if (await page.isVisible('#stop')) await page.click('#stop')
  }
  await browser.close()
}

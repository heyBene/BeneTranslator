// Use the actual browser microphone path with a fixture WAV, without leasing
// the room or sending audio to the model. Optional deployed site smoke test.
import {chromium} from 'playwright-core'
import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import {createServer} from 'node:http'
import assert from 'node:assert/strict'

export async function display(run) {
  const browser = await chromium.launch({channel:'chrome', args:[
    '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
    '--use-file-for-fake-audio-capture=' + resolve('.local/mic.wav')
  ]})
  const server = createServer((req, res) => {
    const assets = {'/':'text/html','/app.js':'text/javascript','/timeline.js':'text/javascript',
      '/mic.js':'text/javascript','/style.css':'text/css'}
    if (Object.hasOwn(assets,req.url)) {
      res.setHeader('Content-Type',assets[req.url])
      res.end(readFileSync('web' + (req.url === '/' ? '/index.html' : req.url)))
    } else res.writeHead(404).end()
  })
  await new Promise(ok => server.listen(0,'127.0.0.1',ok))
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900}})
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const base = process.env.DISPLAY_URL || 'http://127.0.0.1:' + server.address().port
    await page.route('**/*', route => route.request().method() === 'GET'
      ? route.continue() : route.fulfill({json:{ticket:'test'}}))
    let socket, frames = 0, connections = 0
    await page.routeWebSocket('**/stream', ws => ws.onMessage(data => {
      if (data === 'test') {
        socket = ws
        connections++
        ws.send(JSON.stringify({ready:true}))
      } else if (data === 'finish') {
        ws.send(JSON.stringify({finished:true}))
      } else frames++
    }))
    await page.goto(base)
    await page.click('#start')
    await page.waitForSelector('#stage:visible',{timeout:12000})
    const wait = async ready => {
      for (let i = 0; i < 500; i++) {
        if (ready()) return
        await page.waitForTimeout(50)
      }
      throw Error('Audio timeout at frame ' + frames)
    }
    const check = await run(page, {
      send: event => socket.send(JSON.stringify(event)),
      until: t => wait(() => frames * .08 >= t),
      reconnect: async () => {
        const before = connections
        await socket.close()
        await wait(() => connections > before)
      }
    })
    await page.click('#stop')
    await page.waitForSelector('#start:enabled')
    assert.equal(await page.locator('.cue').count(),0)
    if (check) await check()
    assert.deepEqual(errors,[])
  } finally {
    server.close()
    await browser.close()
  }
}

import assert from 'node:assert/strict'
import {display} from './display.mjs'

await display(async (page, {send}) => {
  send({id:1, lang:'zh',end:0,final:true,
      source:'我们需要在下周五之前完成全部产品的外观设计，并与所有供应商核实样品的交货时间。请大家在明天下午三点之前提交修改建议，我们会在周一早上统一讨论。',
      translation:'We need to finish the product design by next Friday and confirm sample delivery dates with all suppliers. Please submit your changes by three tomorrow afternoon so that we can review them together on Monday morning.'})
  await page.waitForSelector('#translated')
  for (const [width,height] of [[1920,1080],[1280,720],[390,844],[844,390],[375,667]]) {
    await page.setViewportSize({width,height})
    await page.waitForTimeout(350)
    const metrics = await page.evaluate(() => {
      const box = document.querySelector('#captions')
      const text = document.querySelector('#translated')
      return [box.scrollHeight-box.clientHeight, box.scrollWidth-box.clientWidth,
        parseFloat(getComputedStyle(text).fontSize), text.innerText.slice(0,7)]
    })
    console.log(width,height,metrics)
    await page.screenshot({path:'.local/long-'+width+'.png'})
    assert.equal(metrics[3],'We need')
    assert.match(await page.innerText('#original'),/^我们需要/)
    assert(metrics[0]<=1 && metrics[1]<=1)
  }
})
